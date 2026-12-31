// oxlint-disable effecttsgo/global-timers, effecttsgo/global-fetch -- Each short-lived loopback exchange is bounded.
import { isRecord, PacHttpError, sleep } from "../util.ts";
import type { DesktopBridge } from "./service.ts";
import type { SessionEnv, X11Tools } from "./x11.ts";

type Command = (
  method: string,
  params?: Record<string, unknown>,
  sessionId?: string,
  receiptTimeoutMs?: number,
) => Promise<Record<string, unknown>>;

/** One serial exchange with the supervised browser. Ignore unrelated CDP events. */
async function withChrome<T>(
  endpoint: string,
  timeoutMs: number,
  run: (command: Command) => Promise<T>,
) {
  const socket = new WebSocket(endpoint);
  let next = Promise.withResolvers<Record<string, unknown>>();
  let id = -1;
  let stopped = false;
  const unavailable = new PacHttpError(
    502,
    "launch_failed",
    "这台 Agent 电脑的 Chrome 未确认操作。",
  );
  const fail = () => {
    stopped = true;
    next.reject(unavailable);
  };
  let timer = setTimeout(fail, timeoutMs);
  try {
    socket.onopen = () => next.resolve({});
    socket.onerror = socket.onclose = fail;
    socket.onmessage = (event) => {
      try {
        const reply: unknown = JSON.parse(String(event.data));
        if (!isRecord(reply) || reply.id !== id) return;
        if (!isRecord(reply.result)) return fail();
        next.resolve(reply.result);
      } catch {
        fail();
      }
    };
    await next.promise;
    return await run((method, params, sessionId, receiptTimeoutMs) => {
      if (stopped) throw unavailable;
      if (receiptTimeoutMs !== undefined) {
        clearTimeout(timer);
        timer = setTimeout(fail, receiptTimeoutMs);
      }
      next = Promise.withResolvers<Record<string, unknown>>();
      try {
        socket.send(JSON.stringify({ id: ++id, method, params, sessionId }));
      } catch {
        fail();
      }
      return next.promise;
    });
  } finally {
    // The caller may release the input lease after a confirmed edit while
    // the last (read-only) paint request is still pending. Keep its timeout.
    const close = () => {
      clearTimeout(timer);
      socket.close();
    };
    void next.promise.then(close, close);
  }
}

/** The number of open tabs, without attaching to one. */
export async function countChromeTabs(endpoint: string): Promise<number | undefined> {
  try {
    const list = new URL("/json/list", endpoint.replace(/^ws/, "http"));
    const response = await fetch(list, { signal: AbortSignal.timeout(1000) });
    const targets: unknown = await response.json();
    if (!Array.isArray(targets)) return undefined;
    return targets.filter((target) => isRecord(target) && target.type === "page").length;
  } catch {
    return undefined;
  }
}

/** An about:blank tab can still hold an editor. Inspect its structure, never its text. */
export async function isEmptyChrome(endpoint: string): Promise<boolean> {
  return withChrome(endpoint, 1500, async (command) => {
    const { targetInfos } = await command("Target.getTargets");
    if (!Array.isArray(targetInfos) || targetInfos.length !== 1) return false;
    const tab: unknown = targetInfos[0];
    if (
      !isRecord(tab) ||
      tab.type !== "page" ||
      tab.attached !== false ||
      tab.openerId ||
      tab.url !== "about:blank" ||
      typeof tab.targetId !== "string"
    )
      return false;
    const page = await isolatedPage(command, tab.targetId);
    if (!page) return false;
    const { result } = await command(
      "Runtime.evaluate",
      {
        contextId: page.executionContextId,
        expression:
          "location.href === 'about:blank' && history.length === 1 && document.readyState === 'complete' && document.head.childNodes.length === 0 && document.body.childNodes.length === 0",
        returnByValue: true,
      },
      page.sessionId,
    );
    return isRecord(result) && result.value === true;
  });
}

/** No URL means recovery only. An existing page can still be waiting for X11 to map its window. */
export async function openChromeTarget(
  endpoint: string,
  url: string | undefined,
  timeoutMs: number,
  assertCurrent?: () => void,
) {
  assertCurrent?.();
  return withChrome(endpoint, timeoutMs, async (command) => {
    assertCurrent?.();
    if (url === undefined) {
      const { targetInfos } = await command("Target.getTargets");
      if (!Array.isArray(targetInfos))
        throw new PacHttpError(502, "launch_failed", "无法确认 Chrome 的窗口状态。");
      if (targetInfos.some((info) => isRecord(info) && info.type === "page")) return;
    }
    assertCurrent?.();
    const { targetId } = await command(
      "Target.createTarget",
      url === undefined ? { url: "about:blank", newWindow: true } : { url, background: false },
    );
    if (typeof targetId !== "string")
      throw new PacHttpError(502, "launch_failed", "这台 Agent 电脑的 Chrome 未确认打开窗口。");
    if (url === undefined) return;
    assertCurrent?.();
    await command("Target.activateTarget", { targetId });
    return { waitForPaint: () => waitForPaint(endpoint, targetId, url !== "about:blank") };
  });
}

// Attach to a specific tab, never evaluate in the page's own script context.
async function isolatedPage(command: Command, targetId: string, navigating = false) {
  const { sessionId } = await command("Target.attachToTarget", { targetId, flatten: true });
  if (typeof sessionId !== "string") return;
  for (;;) {
    const { frameTree } = await command("Page.getFrameTree", {}, sessionId);
    if (
      !isRecord(frameTree) ||
      !isRecord(frameTree.frame) ||
      typeof frameTree.frame.id !== "string"
    )
      return;
    // A newly created target may still have its initial empty document.
    if (navigating && (!frameTree.frame.url || frameTree.frame.url === "about:blank")) {
      await sleep(32);
      continue;
    }
    const { executionContextId } = await command(
      "Page.createIsolatedWorld",
      { frameId: frameTree.frame.id, worldName: "pac-computer-focus" },
      sessionId,
    );
    if (typeof executionContextId === "number") return { sessionId, executionContextId };
    return;
  }
}

// The launch already succeeded. A slow site or a redirect must never replay it.
// Wait for first paint outside the input lease, without reading any page content.
async function waitForPaint(endpoint: string, targetId: string, navigating: boolean) {
  return withChrome(endpoint, 1200, async (command) => {
    const page = await isolatedPage(command, targetId, navigating);
    if (!page) return false;
    return painted(command, page);
  }).catch(() => false);
}

async function painted(
  command: Command,
  page: { executionContextId: number; sessionId: string },
  timeoutMs?: number,
) {
  const { result } = await command(
    "Runtime.evaluate",
    {
      contextId: page.executionContextId,
      expression: `new Promise(resolve => {
        const ready = () => requestAnimationFrame(() => requestAnimationFrame(() =>
          resolve(document.visibilityState === "visible" && document.hasFocus())));
        if (document.readyState === "loading")
          document.addEventListener("DOMContentLoaded", ready, {once: true});
        else ready();
      })`,
      awaitPromise: true,
      returnByValue: true,
    },
    page.sessionId,
    timeoutMs,
  );
  return isRecord(result) && result.value === true;
}

// Only inspect focus and editability, in an isolated world where the page cannot
// replace document.hasFocus(). Never interpolate input or read the field's value.
const EDITING = `(() => {
  const el = document.activeElement;
  return document.visibilityState === "visible" && document.hasFocus() &&
    (el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement &&
      ["text", "search", "email", "url", "tel"].includes(el.type))) &&
    !el.disabled && !el.readOnly;
})()`;

/** IME-style single-line text for the active managed Chrome field. No clipboard changes. */
export async function insertChromeText(
  bridge: DesktopBridge | undefined,
  session: SessionEnv,
  x11: X11Tools,
  text: string,
  assertCurrent: () => void,
  observe: boolean,
): Promise<false | { paint: Promise<boolean> | undefined }> {
  const pid = bridge?.browserPid?.();
  const endpoint = bridge?.devToolsEndpoint?.();
  if (!pid || !endpoint || !bridge) return false;
  let sent = false;
  const checkBrowser = () => {
    assertCurrent();
    if (bridge.browserPid?.() !== pid || bridge.devToolsEndpoint?.() !== endpoint)
      throw new PacHttpError(409, "snapshot_required", "浏览器已重启，请重新截图。");
  };
  let pendingWindow: number | undefined;
  const checkWindow = (activeId: number | undefined) => {
    checkBrowser();
    if (activeId === undefined || activeId !== pendingWindow)
      throw new PacHttpError(409, "snapshot_required", "前台窗口已变更，请重新截图。");
    pendingWindow = undefined;
  };
  try {
    const active = (await x11.windows(session)).find((win) => win.active && win.pid === pid);
    if (!active) return false;
    pendingWindow = Number(active.id);
    const inserted = await withChrome(endpoint, 1000, async (command) => {
      const { targetInfos } = await command("Target.getTargets");
      if (!Array.isArray(targetInfos)) return false;
      const pages = targetInfos
        .filter(isRecord)
        .filter(
          (info) =>
            info.type === "page" &&
            !info.subtype &&
            typeof info.url === "string" &&
            /^https?:\/\//.test(info.url) &&
            typeof info.title === "string" &&
            info.title &&
            (active.title === info.title || active.title.startsWith(info.title + " - ")),
        );
      const targetId = pages.length === 1 ? pages[0]?.targetId : undefined;
      if (typeof targetId !== "string") return false;
      const page = await isolatedPage(command, targetId);
      if (!page) return false;
      const { sessionId, executionContextId } = page;
      const [{ result }, activeId] = await Promise.all([
        command(
          "Runtime.evaluate",
          {
            expression: EDITING,
            contextId: executionContextId,
            returnByValue: true,
          },
          sessionId,
        ),
        x11.activeWindow(session),
      ]);
      checkWindow(activeId);
      if (!isRecord(result) || result.value !== true) return false;
      // A busy renderer may acknowledge a committed edit well after discovery.
      // Give that one reply its own budget. Never re-send on timeout.
      const receipt = command("Input.insertText", { text }, sessionId, 2000);
      sent = true;
      await receipt;
      // Only the last edit of a combined call needs to wait for presentation.
      // A tab closing after the receipt cannot turn it into a failed insert.
      return { paint: observe ? painted(command, page, 400).catch(() => false) : undefined };
    });
    if (inserted) return inserted;
  } catch (error) {
    if (sent) {
      throw new PacHttpError(
        502,
        "outcome_unknown",
        "无法确认文字是否已输入。请重新截图核对，不要重复输入。",
      );
    }
    if (error instanceof PacHttpError && error.code === "snapshot_required") throw error;
  }
  // A failed or ambiguous probe can outlive the window that prompted it.
  // Before falling back to keyboard events, verify that window is still in front.
  if (pendingWindow !== undefined)
    checkWindow(await x11.activeWindow(session).catch(() => undefined));
  else checkBrowser();
  return false;
}

/** Every cookie of the browser's default context, httpOnly ones included. */
export async function readChromeCookies(endpoint: string): Promise<Record<string, unknown>[]> {
  return withChrome(endpoint, 3000, async (command) => {
    const { cookies } = await command("Storage.getCookies");
    if (!Array.isArray(cookies)) throw new PacHttpError(502, "launch_failed", "无法读取 Cookie。");
    return cookies.filter(isRecord);
  });
}

/** CDP CookieParam values; an expiry in the past removes the cookie. */
export async function writeChromeCookies(
  endpoint: string,
  cookies: readonly Record<string, unknown>[],
): Promise<void> {
  if (cookies.length === 0) return;
  await withChrome(endpoint, 3000, async (command) => {
    await command("Storage.setCookies", { cookies });
  });
}
