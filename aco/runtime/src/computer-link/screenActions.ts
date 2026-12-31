/**
 * One Agent's full screenshot defines its input coordinates. Keep only geometry and the
 * device's display fingerprint. A crop is a magnifier, never a new coordinate space.
 */
import type { PacCaller } from "../module.ts";
import { isRecord, PacHttpError } from "../util.ts";
import { SCREEN_DEFAULT_WIDTH, SCREEN_IMAGE_LIMIT, type ScreenRegion } from "./screen.ts";

export type ScreenActionRunner = (
  slug: string,
  command: "input" | "snapshot",
  args: readonly (string | number)[],
  options: {
    input?: string;
    timeoutMs: number;
    maxOutput?: number;
    expected?: string;
    binaryStdout?: boolean;
  },
) => Promise<{ target: string; reply: Record<string, unknown>; checkTarget: () => void }>;

interface View {
  slug: string;
  target: string;
  maxWidth: number;
  fingerprint: string | undefined;
  observed: number | undefined;
  binary: boolean;
  current: boolean;
}

interface DisplayOptions {
  display: number;
  maxWidth?: number;
  caller: PacCaller;
}

function viewKey(slug: string, { display, caller }: DisplayOptions): string {
  return JSON.stringify([
    slug,
    display,
    caller.kind,
    caller.botId,
    caller.threadId ?? caller.label,
  ]);
}

function confirmationFailed(slug: string, userActive = false): PacHttpError {
  return new PacHttpError(
    502,
    "snapshot_after_input_failed",
    `设备 ${slug} 已执行输入，但未能返回确认画面。只重新截图核对，不要重复输入。${userActive ? "期间有人也用了键鼠，下一步前先问用户。" : ""}`,
  );
}

export class ScreenActions {
  private readonly views = new Map<string, View>();
  private readonly busy = new Set<string>();

  private readonly run: ScreenActionRunner;

  constructor(run: ScreenActionRunner) {
    this.run = run;
  }

  /** An account/device change invalidates even the previously requested width. */
  forget(slug?: string) {
    for (const [key, view] of this.views) {
      if (slug === undefined || view.slug === slug) this.views.delete(key);
    }
  }

  /** Never queue a second click behind a change to the same physical screen. */
  async exclusive<T>(slug: string, action: () => Promise<T>): Promise<T> {
    if (this.busy.has(slug)) {
      throw new PacHttpError(
        409,
        "screen_busy",
        `设备 ${slug} 正在执行另一组屏幕操作。等待结束后重新截图。`,
      );
    }
    this.busy.add(slug);
    try {
      return await action();
    } finally {
      this.busy.delete(slug);
    }
  }

  invalidate(slug: string) {
    for (const view of this.views.values()) {
      if (view.slug === slug) view.current = false;
    }
  }

  private image(
    slug: string,
    options: DisplayOptions & { region?: ScreenRegion },
    maxWidth: number,
    target: string,
    reply: Record<string, unknown>,
  ) {
    const { data, inputView, inputAt, inputBinary, inputChannel, ...shot } = reply;
    if (
      typeof data !== "string" ||
      !data ||
      (shot.format !== "jpeg" && shot.format !== "png") ||
      (shot.display !== undefined && shot.display !== options.display) ||
      (inputView === undefined &&
        (inputAt !== undefined || inputBinary !== undefined || inputChannel !== undefined)) ||
      (inputAt !== undefined &&
        (typeof inputAt !== "number" || !Number.isSafeInteger(inputAt) || inputAt <= 0)) ||
      (inputView !== undefined &&
        (typeof inputView !== "string" ||
          !/^[0-9a-f]{32}$/u.test(inputView) ||
          shot.display !== options.display ||
          shot.maxWidth !== maxWidth ||
          typeof shot.width !== "number" ||
          !Number.isSafeInteger(shot.width) ||
          shot.width < 1 ||
          shot.width > maxWidth ||
          typeof shot.height !== "number" ||
          !Number.isSafeInteger(shot.height) ||
          shot.height < 1))
    ) {
      throw new PacHttpError(502, "screen_unavailable", `设备 ${slug} 没有返回有效的截图。`);
    }
    if (!options.region) {
      const key = viewKey(slug, options);
      this.views.delete(key);
      if (this.views.size >= 512) this.views.delete(this.views.keys().next().value!);
      this.views.set(key, {
        slug,
        target,
        maxWidth,
        fingerprint: inputView,
        observed: inputAt,
        binary: inputBinary === true,
        current: true,
      });
    }
    return { shot: { ...shot, device: slug }, data, mimeType: `image/${shot.format}` };
  }

  private async capture(
    slug: string,
    options: DisplayOptions & { region?: ScreenRegion },
    maxWidth: number,
    expected?: string,
  ) {
    const r = options.region;
    const region = r ? ["--region", `${r.x},${r.y},${r.width},${r.height}`] : [];
    const { target, reply } = await this.run(
      slug,
      "snapshot",
      ["--out", "-", "--display", options.display, "--max-width", maxWidth, ...region],
      {
        timeoutMs: 45_000,
        binaryStdout: true,
        maxOutput: SCREEN_IMAGE_LIMIT,
        ...(expected ? { expected } : {}),
      },
    );
    return this.image(slug, options, maxWidth, target, reply);
  }

  snapshot(slug: string, options: DisplayOptions & { region?: ScreenRegion }) {
    return this.exclusive(slug, () => {
      const last = this.views.get(viewKey(slug, options));
      if (!options.region && last) last.current = false;
      return this.capture(
        slug,
        options,
        options.maxWidth ?? (options.region ? last?.maxWidth : undefined) ?? SCREEN_DEFAULT_WIDTH,
        options.region ? last?.target : undefined,
      );
    });
  }

  input(
    slug: string,
    actions: readonly Record<string, unknown>[],
    options: DisplayOptions & { checkSnapshot?: () => Promise<boolean> },
  ) {
    return this.exclusive(slug, async () => {
      const { checkSnapshot } = options;
      const key = viewKey(slug, options);
      const last = this.views.get(key);
      const maxWidth = options.maxWidth ?? last?.maxWidth ?? SCREEN_DEFAULT_WIDTH;
      if (checkSnapshot && !(await checkSnapshot())) {
        throw new PacHttpError(
          403,
          "snapshot_not_allowed",
          "本次调用没有直接截图权限。未发送输入，请先单独请求截图授权。",
        );
      }
      // Separate approval changes what we may return, never which view we may act on.
      if (!last?.current || this.views.get(key) !== last || last.maxWidth !== maxWidth) {
        throw new PacHttpError(
          409,
          "snapshot_required",
          `请先用 pac_link_screen_snapshot 截取设备 ${slug} 这块显示器的整屏，坐标和 maxWidth 要与截图一致。`,
        );
      }
      const input = JSON.stringify(actions);
      if (Buffer.byteLength(input) > 1 << 20) {
        throw new PacHttpError(400, "invalid_argument", "一次输入最多 1 MiB。");
      }
      const waits = actions.reduce(
        (n, a) => n + (a.type === "wait" && typeof a.ms === "number" ? a.ms : 0),
        0,
      );
      const { fingerprint, observed } = last;
      const returnImage = checkSnapshot !== undefined && fingerprint !== undefined;
      const binary = returnImage && last.binary;
      if (fingerprint && !returnImage && !observed) {
        throw new PacHttpError(
          409,
          "unsupported",
          `设备 ${slug} 的截图没有采集时间，不能安全地单独输入。请更新该设备的 PAC。`,
        );
      }
      this.invalidate(slug);
      let response;
      try {
        response = await this.run(
          slug,
          "input",
          [
            "--display",
            options.display,
            "--max-width",
            maxWidth,
            ...(returnImage ? ["--snapshot"] : []),
            ...(fingerprint ? ["--view", fingerprint] : []),
            ...(fingerprint && observed ? ["--since", observed] : []),
            ...(binary ? ["--out", "-"] : []),
          ],
          {
            input,
            timeoutMs: 60_000 + waits,
            expected: last.target,
            ...(returnImage ? { maxOutput: SCREEN_IMAGE_LIMIT } : {}),
            ...(binary ? { binaryStdout: true } : {}),
          },
        );
      } catch (error) {
        if (error instanceof PacHttpError && error.code === "user_active") {
          return {
            result: { device: slug, done: false, error: "user_active", message: error.message },
          };
        }
        if (
          !(error instanceof PacHttpError) ||
          ["device_unreachable", "screen_unavailable", "internal_error"].includes(error.code)
        ) {
          throw new PacHttpError(
            502,
            "outcome_unknown",
            `未收到设备 ${slug} 的输入结果。先重新截图核对，不要重复输入。`,
          );
        }
        // The device checks a batch before its first event, so the picture still holds.
        if (error.code === "invalid_argument" && this.views.get(key) === last) last.current = true;
        throw error;
      }
      const { snapshot, snapshotError, ...done } = response.reply;
      const result = { ...done, device: slug };
      if (!checkSnapshot) return { result };
      // Old nodes advertise no fingerprint. Only the *read* runs separately in that case.
      // Once dispatched, never replay input, even if the connection or the picture was lost.
      try {
        if (snapshotError || !(await checkSnapshot()) || this.views.get(key) !== last)
          throw confirmationFailed(slug);
        response.checkTarget();
        if (fingerprint) {
          if (!isRecord(snapshot) || snapshot.inputView !== fingerprint)
            throw confirmationFailed(slug);
          return { result, image: this.image(slug, options, maxWidth, response.target, snapshot) };
        }
        const image = await this.capture(slug, options, maxWidth, response.target);
        if (!(await checkSnapshot())) throw confirmationFailed(slug);
        response.checkTarget();
        return { result, image };
      } catch {
        this.invalidate(slug);
        throw confirmationFailed(slug, done.userActive === true);
      }
    });
  }
}
