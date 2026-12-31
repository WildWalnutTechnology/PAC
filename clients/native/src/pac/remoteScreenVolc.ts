// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- Owns one native RTC process in Electron main.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodePath from "node:path";

import {
  encodeScreenFrame,
  frameToPortMessage,
  parseControl,
  SCREEN_FRAME,
  ScreenFrameDecoder,
} from "./remoteScreenFrames.ts";
import { createVolcInput } from "./remoteScreenVolcInput.ts";

/** A renderer or a remote host may never select an executable. */
export function localVolcHelper(hello: Record<string, unknown>, helper?: string): string | null {
  return helper &&
    NodePath.isAbsolute(helper) &&
    hello.protocol === 2 &&
    hello.quality === "high" &&
    // A WebCodecs-capable PAC viewer normally lets the host pick H.264.
    (hello.codec === undefined || hello.codec === "h264") &&
    !hello.window
    ? helper
    : null;
}

type VolcChild = Pick<
  NodeChildProcess.ChildProcessWithoutNullStreams,
  "stdin" | "stdout" | "exitCode" | "signalCode" | "kill"
> & {
  once(event: "error" | "close", listener: () => void): void;
};

export function spawnVolcHelper(helper: string, platform: NodeJS.Platform): VolcChild {
  if (!NodePath.isAbsolute(helper)) throw new Error("Invalid local RTC helper");
  const windows = platform === "win32";
  const systemRoot = process.env.SystemRoot ?? "C:\\Windows";
  return NodeChildProcess.spawn(helper, [], {
    windowsHide: true,
    ...(windows ? { cwd: NodePath.dirname(helper) } : {}),
    env: windows
      ? {
          SystemRoot: systemRoot,
          PATH: NodePath.join(systemRoot, "System32"),
          TEMP: process.env.TEMP,
          TMP: process.env.TMP,
        }
      : {
          PATH: "/usr/bin:/bin",
          HOME: process.env.HOME ?? "",
          TMPDIR: process.env.TMPDIR ?? "/tmp",
        },
    stdio: ["pipe", "pipe", "ignore"],
  });
}

export interface VolcStartupFailure {
  readonly reason:
    | "offer-timeout"
    | "invalid-ticket"
    | "helper-launch"
    | "helper-io"
    | "helper-exit"
    | "sdk-error"
    | "unpublished"
    | "invalid-frame"
    | "invalid-stream"
    | "first-video-timeout"
    | "renewal-timeout";
  readonly joined?: boolean;
  readonly subscribed?: boolean;
  readonly stream?: boolean;
  readonly packet?: boolean;
  readonly matchedSize?: boolean;
  readonly sdkOp?: string;
  readonly sdkCode?: number;
  readonly sdkWarning?: number;
}

interface SubscriberEvents {
  readonly control: (
    type: "external_h264_ready" | "external_h264_renewed" | "external_input_ready" | "keyframe",
    inputV1?: boolean,
  ) => void;
  readonly frame: (video: ArrayBuffer) => void;
  readonly fail: () => void;
  readonly startupFailure?: ((failure: VolcStartupFailure) => void) | undefined;
}

const sdkOps = new Set([
  "logs",
  "engine",
  "observer",
  "delegate",
  "join",
  "room",
  "decoder",
  "subscribe",
  "format",
]);
const sdkNumber = (value: unknown) =>
  typeof value === "number" && Number.isInteger(value) && value >= -32_768 && value <= 32_767
    ? value
    : undefined;

const ticketFields = [
  "role",
  "appId",
  "room",
  "uid",
  "peer",
  "profile",
  "width",
  "height",
  "fps",
  "kbps",
];
function subscriberTicket(value: unknown, inputOnly: boolean) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const ticket = value as Record<string, unknown>;
  if (
    ticket.role !== "subscribe" ||
    (ticket.inputOnly === undefined ? false : ticket.inputOnly) !== inputOnly ||
    Object.keys(ticket).some(
      (key) => key !== "token" && key !== "inputOnly" && !ticketFields.includes(key),
    ) ||
    typeof ticket.token !== "string" ||
    !ticket.token ||
    ticket.token.length > 4096 ||
    typeof ticket.appId !== "string" ||
    ticket.appId.length !== 24 ||
    ![ticket.room, ticket.uid, ticket.peer].every(
      (s) => typeof s === "string" && s.length > 0 && s.length <= 128,
    ) ||
    ticket.uid === ticket.peer ||
    (ticket.profile !== "low" &&
      ticket.profile !== "game-streaming" &&
      ticket.profile !== "default") ||
    ![ticket.width, ticket.height, ticket.fps, ticket.kbps].every(Number.isSafeInteger)
  )
    return null;
  return { identity: ticketFields.map((key) => ticket[key]), token: ticket.token };
}

/** Only main receives the short-lived subscriber grant. Forward H.264 through
 * the existing MessagePort after the associated PAC stream announcement. */
export function subscribeVolc(
  launch: () => VolcChild,
  value: unknown,
  events: SubscriberEvents,
  inputKey?: unknown,
  inputOnly = false,
) {
  const observe = inputOnly ? undefined : events.startupFailure;
  const ticket = subscriberTicket(value, inputOnly);
  if (!ticket) {
    observe?.({ reason: "invalid-ticket" });
    return null;
  }
  const { identity } = ticket;
  const fingerprint = (token: string) =>
    NodeCrypto.createHash("sha256").update(token).digest("hex");
  const used = new Set([fingerprint(ticket.token)]);
  let renewal: ReturnType<typeof setTimeout> | undefined;
  let child: VolcChild;
  try {
    child = launch();
  } catch {
    observe?.({ reason: "helper-launch" });
    return null;
  }
  let input: ReturnType<typeof createVolcInput> = null;
  const revokeInput = () => {
    // A downgrade may arrive before the native subscriber has joined.
    inputKey = undefined;
    input?.close();
    input = null;
  };
  let closed = false,
    subscribed = false,
    needKey = true,
    missed = false;
  let width = 0,
    height = 0;
  let keyframeRetry: ReturnType<typeof setInterval> | undefined;
  let joined = false;
  let packet = false;
  let matchedSize = false;
  let firstVideo = false;
  let sdkWarning: number | undefined;
  const fail = (reason: VolcStartupFailure["reason"], msg?: Record<string, unknown>) => {
    if (closed) return;
    if (!firstVideo && observe) {
      const sdkCode = sdkNumber(msg?.code);
      const sdkOp = typeof msg?.op === "string" && sdkOps.has(msg.op) ? msg.op : undefined;
      observe({
        reason,
        joined,
        subscribed,
        stream: width > 0 && height > 0,
        packet,
        matchedSize,
        ...(sdkOp === undefined ? {} : { sdkOp }),
        ...(sdkCode === undefined ? {} : { sdkCode }),
        ...(sdkWarning === undefined ? {} : { sdkWarning }),
      });
    }
    events.fail();
  };
  const shutdown = () => {
    if (closed) return;
    closed = true;
    clearTimeout(timeout);
    clearInterval(keyframeRetry);
    clearTimeout(renewal);
    child.stdin.end();
    if (child.exitCode === null && child.signalCode === null) {
      const timer = setTimeout(() => child.kill("SIGKILL"), 2000);
      timer.unref();
      child.once("close", () => clearTimeout(timer));
    }
  };
  const timeout = setTimeout(() => fail("first-video-timeout"), 12_000);
  timeout.unref();
  const ioError = () => fail("helper-io");
  child.once("error", ioError);
  child.once("close", () => fail("helper-exit"));
  child.stdin.on("error", ioError);
  child.stdout.on("error", ioError);
  const decoder = new ScreenFrameDecoder();
  child.stdout.on("data", (chunk: Buffer) => {
    if (closed) return;
    try {
      decoder.push(chunk, (frame) => {
        if (closed) return;
        if (frame.type === SCREEN_FRAME.control) {
          const msg = parseControl(frame.payload.toString("utf8"));
          if (msg.type === "error") return fail("sdk-error", msg);
          if (subscribed && msg.type === "unpublished") return fail("unpublished");
          if (msg.type === "joined") joined = true;
          if (msg.type === "warning") sdkWarning = sdkNumber(msg.code);
          if (msg.type === "token_updated") {
            if (renewal === undefined) return;
            clearTimeout(renewal);
            renewal = undefined;
            events.control("external_h264_renewed");
            return;
          }
          if (!inputOnly && msg.type === "video_gap" && subscribed) {
            // The helper discarded a stale GOP while the reader was busy.
            // Keep input live and request a fresh frame on the PAC connection.
            needKey = true;
            events.control("keyframe");
            return;
          }
          if (msg.type === (inputOnly ? "input_joined" : "subscribed")) {
            if (!subscribed && msg.inputV1 === true) {
              input = createVolcInput(inputKey, (packet) => {
                if (closed || !child.stdin.writable || child.stdin.writableLength > 4096) return;
                const cmd = JSON.stringify({
                  type: "sealed_input",
                  packet: packet.toString("base64"),
                });
                child.stdin.write(encodeScreenFrame(SCREEN_FRAME.control, Buffer.from(cmd)));
              });
            }
            inputKey = undefined;
            if (inputOnly) {
              if (!input) return events.fail();
              if (!subscribed) events.control("external_input_ready", true);
              clearTimeout(timeout);
            } else if (subscribed) events.control("keyframe");
            else {
              events.control("external_h264_ready", input !== null);
              // A subscription can start before RTC can deliver the encoder's only keyframe.
              keyframeRetry = setInterval(() => events.control("keyframe"), 2_000);
              keyframeRetry.unref();
            }
            subscribed = true;
          }
          return;
        }
        const b = frame.payload;
        if (
          inputOnly ||
          frame.type !== SCREEN_FRAME.video ||
          !subscribed ||
          b.length < 19 ||
          b[0] !== 1 ||
          b[1]! > 1 ||
          b.readBigUInt64BE(6) === 0n
        )
          return fail("invalid-frame");
        packet = true;
        if (width !== b.readUInt16BE(2) || height !== b.readUInt16BE(4)) {
          // Media can overtake the stream descriptor on a slow control path.
          missed = true;
          return;
        }
        matchedSize = true;
        if (needKey) {
          if (!b[1]) return;
          needKey = false;
          firstVideo = true;
          clearTimeout(timeout);
          clearInterval(keyframeRetry);
        }
        const data = frameToPortMessage(frame);
        if (typeof data !== "string") events.frame(data);
      });
    } catch {
      fail("invalid-frame");
    }
  });
  child.stdin.write(encodeScreenFrame(SCREEN_FRAME.control, Buffer.from(JSON.stringify(value))));
  return {
    revokeInput,
    renew(value: unknown) {
      if (closed || inputOnly || !subscribed || renewal !== undefined || !child.stdin.writable)
        return false;
      const next = subscriberTicket(value, false);
      if (!next || next.identity.some((field, index) => field !== identity[index])) return false;
      const hash = fingerprint(next.token);
      if (used.has(hash)) return false;
      used.add(hash);
      // Only the SDK's acknowledgement completes renewal. Never echo credentials to PAC.
      renewal = setTimeout(() => fail("renewal-timeout"), 8_000);
      renewal.unref();
      const cmd = JSON.stringify({ type: "update_token", token: next.token });
      child.stdin.write(encodeScreenFrame(SCREEN_FRAME.control, Buffer.from(cmd)));
      return true;
    },
    get input() {
      return input;
    },
    stream(msg: Record<string, unknown>) {
      if (inputOnly) return;
      if (
        msg.codec !== "h264" ||
        msg.hevc ||
        typeof msg.width !== "number" ||
        typeof msg.height !== "number"
      )
        return fail("invalid-stream");
      width = msg.width;
      height = msg.height;
      needKey = true;
      if (missed) {
        missed = false;
        events.control("keyframe");
      }
    },
    stopCopies() {
      // The host still expects a sequence on PAC after the optional room
      // goes away. A closed sender keeps assigning numbers, never mirrors.
      if (!inputOnly || closed) return;
      inputKey = undefined;
      input?.close();
      shutdown();
    },
    close() {
      revokeInput();
      shutdown();
    },
  };
}
