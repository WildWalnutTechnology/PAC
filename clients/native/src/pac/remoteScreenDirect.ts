// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- Joins a socket to a MessagePort in the main process.
/**
 * Direct remote screen sessions (screen-protocol-v2 §6): the TCP connection to the device, through
 * the device node's SOCKS proxy, joined to the page's MessagePort. Frames are checked against the
 * protocol's limits; a bad frame ends the session with an `error` to both sides.
 */
import * as NodeNet from "node:net";
import type * as NodeStream from "node:stream";

import type { PacNodePath } from "@t3tools/pac-connection/pacNode";
import {
  PAC_SCREEN_ROUTES,
  type PacScreenPathReport,
  type PacScreenRoute,
} from "@t3tools/pac-contracts";
import * as Schema from "effect/Schema";

import {
  encodeScreenFrame,
  frameToPortMessage,
  portMessageToFrame,
  SCREEN_FRAME,
  ScreenFrameDecoder,
  ScreenFrameError,
} from "./remoteScreenFrames.ts";
import {
  localVolcHelper,
  spawnVolcHelper,
  subscribeVolc,
  type VolcStartupFailure,
} from "./remoteScreenVolc.ts";
import type { Socks5ConnectOptions } from "./socks5.ts";

/** The subset of Electron's `MessagePortMain` a session uses. */
export interface ScreenPort {
  postMessage(message: unknown): void;
  on(event: "message", listener: (event: { readonly data: unknown }) => void): unknown;
  on(event: "close", listener: () => void): unknown;
  start(): void;
  close(): void;
}

/** The port devices listen on for direct sessions in the account network. */
export const DIRECT_SCREEN_PORT = 3780;
/** How long a session ended for a bad frame waits for its `error` to reach the device. */
const CLOSE_GRACE_MS = 5_000;
/** The subscriber's own first-frame deadline starts only when the device hands off its ticket. */
const RTC_VIDEO_OFFER_MS = 12_000;
const DIRECT_DIAL_MS = 26_000;
/** Bytes the page may have queued for a device that does not read before the session ends. */
export const DIRECT_WRITE_LIMIT = 2 * 1024 * 1024;

export interface DirectSessionInput {
  readonly requestId: string;
  readonly computerId: string;
  readonly host: string;
  readonly port: number;
  readonly route?: PacScreenRoute;
  readonly dialTimeoutMs?: number;
  readonly waitForPing?: boolean;
  readonly reportPath?: boolean;
  readonly hello: Record<string, unknown>;
}

/** 100.64.0.0/10, where the account network gives out addresses (ACO checks `controllerIp` the same way). */
const isAccountNetworkAddress = (host: string): boolean => {
  if (!NodeNet.isIPv4(host)) return false;
  const [first, second] = host.split(".").map(Number);
  return first === 100 && second !== undefined && second >= 64 && second <= 127;
};

const isScreenRoute = Schema.is(Schema.Literals(PAC_SCREEN_ROUTES));

/**
 * What the page may ask for: only a device's screen port, by its address in the account network,
 * so the call cannot be used to reach anything else through the device node.
 */
export function parseDirectInput(input: unknown): DirectSessionInput {
  const value = (typeof input === "object" && input !== null ? input : {}) as Record<
    string,
    unknown
  >;
  const { requestId, computerId, host, port, hello, route, dialTimeoutMs } = value;
  if (typeof requestId !== "string" || !/^[A-Za-z0-9-]{1,64}$/u.test(requestId)) {
    throw new Error("Invalid request.");
  }
  if (typeof computerId !== "string" || computerId.length === 0) {
    throw new Error("Unknown cloud computer.");
  }
  if (typeof host !== "string" || !isAccountNetworkAddress(host)) {
    throw new Error("The device address is not in the account network.");
  }
  if (port !== DIRECT_SCREEN_PORT) {
    throw new Error(`Only port ${DIRECT_SCREEN_PORT} can be dialled.`);
  }
  if (route !== undefined && !isScreenRoute(route)) {
    throw new Error("Invalid screen route.");
  }
  if (
    dialTimeoutMs !== undefined &&
    (typeof dialTimeoutMs !== "number" || !Number.isSafeInteger(dialTimeoutMs) || dialTimeoutMs < 1)
  ) {
    throw new Error("Invalid connection timeout.");
  }
  if (typeof hello !== "object" || hello === null || Array.isArray(hello)) {
    throw new Error("The hello message is not an object.");
  }
  encodeScreenFrame(SCREEN_FRAME.control, Buffer.from(JSON.stringify(hello)));
  return {
    requestId,
    computerId,
    host,
    port,
    ...(route !== undefined ? { route } : {}),
    ...(dialTimeoutMs !== undefined
      ? { dialTimeoutMs: Math.min(dialTimeoutMs, DIRECT_DIAL_MS) }
      : {}),
    ...(value.waitForPing === true ? { waitForPing: true } : {}),
    ...(value.reportPath === true ? { reportPath: true } : {}),
    hello: hello as Record<string, unknown>,
  };
}

const isFrameError = Schema.is(ScreenFrameError);

function openingPing(data: unknown): string | null {
  if (typeof data !== "string" || data.length > 128) return null;
  try {
    const ping = JSON.parse(data);
    // Drop case variants and duplicates before Go's case-insensitive unmarshalling.
    return ping?.type === "ping" && Number.isFinite(ping.t)
      ? JSON.stringify({ type: "ping", t: ping.t })
      : null;
  } catch {
    return null;
  }
}

const errorMessage = (message: string) => JSON.stringify({ type: "error", message });

/**
 * Sends `hello` first, then relays both ways until either side ends; `onClose` runs once then.
 * Returns a closer. Video to the page has no flow control here: the page watches its own frame
 * rate and falls back to the relay when it lags (§6).
 */
export function startDirectSession(
  socket: NodeStream.Duplex,
  port: ScreenPort,
  hello: Record<string, unknown>,
  onClose: () => void = () => undefined,
  waitForPing = false,
  onStream?: (stream: Record<string, unknown>) => void,
  volcHelper?: string,
  launch?: (helper: string) => ReturnType<typeof spawnVolcHelper>,
  onRtcStartupFailure?: (failure: VolcStartupFailure) => void,
): () => void {
  let closed = false;
  const helper = localVolcHelper(hello, volcHelper);
  let rtc: ReturnType<typeof subscribeVolc> = null;
  let offerTimeout: ReturnType<typeof setTimeout> | undefined;
  let external = false;
  let inputOnly = false;
  let inputActive = false;
  const inputStatus = (active: boolean) => {
    if (closed || active === inputActive) return;
    inputActive = active;
    port.postMessage(JSON.stringify({ type: "rtc_input_status", active }));
  };
  let mayControl = false;
  let stopped = false;
  const close = (notice?: string) => {
    if (closed) return;
    closed = true;
    clearTimeout(offerTimeout);
    rtc?.close();
    if (notice === undefined) {
      socket.destroy();
    } else {
      try {
        port.postMessage(errorMessage(notice));
      } catch {
        // The page is already gone.
      }
      socket.end(encodeScreenFrame(SCREEN_FRAME.control, Buffer.from(errorMessage(notice))));
      // A device that stopped reading never takes the error: let the socket go regardless.
      setTimeout(() => socket.destroy(), CLOSE_GRACE_MS).unref();
    }
    port.close();
    onClose();
  };

  // A SOCKS dial can finish after the viewer has already moved to the relay. Only
  // the winning port sends an opening ping. Send both frames in one socket write.
  // Go also accepts case-insensitive JSON field names. Only main may opt in.
  const greetingFields = Object.fromEntries(
    Object.entries(hello).filter(
      ([field]) => !["volcrtc", "volcinput", "volcrenew"].includes(field.toLowerCase()),
    ),
  );
  if (helper) {
    greetingFields.volcRtc = true;
    greetingFields.volcInput = true;
    greetingFields.volcRenew = true;
  }
  const greeting = encodeScreenFrame(
    SCREEN_FRAME.control,
    Buffer.from(JSON.stringify(greetingFields)),
  );
  let pending = waitForPing;
  if (!pending) socket.write(greeting);

  const decoder = new ScreenFrameDecoder();
  // PCM is allowed only after a local start request and a matching host acknowledgement.
  // Both can change in flight, so discard late packets instead of closing the screen.
  let microphoneAllowed = false;
  let microphoneRequested = false;
  let playing = false;
  const fromDevice = (control: Record<string, unknown>) => {
    if (control.type === "error") stopped = true;
    if (control.type === "stream") {
      rtc?.stream(control);
      onStream?.(control);
    }
    if (control.type === "ready") {
      external =
        helper !== null &&
        (control.mode === "control" || control.mode === "view") &&
        control.protocol === 2 &&
        control.externalH264 === true &&
        control.codec === "h264" &&
        !control.frameAck;
      if (external && !rtc && offerTimeout === undefined) {
        offerTimeout = setTimeout(() => {
          onRtcStartupFailure?.({ reason: "offer-timeout" });
          close("RTC video unavailable.");
        }, RTC_VIDEO_OFFER_MS);
        offerTimeout.unref();
      }
      mayControl = control.protocol === 2 && control.mode === "control";
      if (!mayControl) {
        rtc?.revokeInput();
        inputStatus(false);
      }
      microphoneAllowed = mayControl && control.microphone === true;
      microphoneRequested = playing = false;
    }
    if (control.type === "microphone_state") {
      if (control.available !== true) microphoneAllowed = false;
      playing = microphoneAllowed && microphoneRequested && control.enabled === true;
    }
  };
  const fromPage = (control: Record<string, unknown>) => {
    if (control.type === "stop") stopped = true;
    if (
      (control.type === "settings" && control.display !== undefined) ||
      control.type === "virtual_display" ||
      control.type === "clipboard_files"
    ) {
      rtc?.input?.fence();
    }
    if (control.type === "stop" || (control.type === "settings" && control.mode === "view")) {
      mayControl = false;
      rtc?.revokeInput();
      inputStatus(false);
      microphoneAllowed = microphoneRequested = playing = false;
    }
    if (control.type === "settings" && control.microphone !== undefined) {
      microphoneRequested = microphoneAllowed && control.microphone === true;
      playing = false;
    }
  };
  socket.on("data", (chunk: Buffer) => {
    if (closed) return;
    if (pending) return close();
    try {
      decoder.push(chunk, (frame) => {
        if (closed) return;
        if (external && frame.type === SCREEN_FRAME.video) return close("Unexpected inline video.");
        let consumed = false;
        const message = frameToPortMessage(frame, (control) => {
          if (control.type === "external_h264_renew") {
            consumed = true;
            if (stopped || !external || !rtc?.renew(control.subscriber))
              close("Invalid RTC handoff.");
            return;
          }
          if (control.type === "external_h264_renewed") {
            consumed = true;
            return;
          }
          if (control.type === "external_input_closed" || control.type === "rtc_input_status") {
            consumed = true;
            if (control.type === "external_input_closed" && inputOnly) {
              rtc?.stopCopies();
              inputStatus(false);
            }
            return;
          }
          if (control.type !== "external_h264" && control.type !== "external_input") {
            if (
              Object.keys(control).some((key) =>
                ["subscriber", "inputkey", "token"].includes(key.toLowerCase()),
              )
            ) {
              consumed = true;
              return close("Invalid screen handoff.");
            }
            return fromDevice(control);
          }
          // A viewer token stays in main. Neither renderer IPC nor the error
          // or activity logs may contain the device's handoff packet.
          consumed = true;
          const optional = control.type === "external_input";
          // A local switch to view-only can cross an optional offer in flight.
          // Discard it without interrupting the ordinary PAC video stream.
          if (optional && !mayControl) return;
          if (stopped || !helper || !launch || rtc || external === optional)
            return close("Invalid RTC handoff.");
          inputOnly = optional;
          const fail = () => {
            if (!optional) return close("RTC video unavailable.");
            rtc?.stopCopies();
            inputStatus(false);
          };
          rtc = subscribeVolc(
            () => launch(helper),
            control.subscriber,
            {
              control(type, inputV1) {
                if (type === "external_h264_renewed" && (!external || stopped)) return fail();
                if (type === "external_input_ready" && !mayControl) return fail();
                if (!closed)
                  socket.write(
                    encodeScreenFrame(
                      SCREEN_FRAME.control,
                      Buffer.from(JSON.stringify(inputV1 ? { type, inputV1 } : { type })),
                    ),
                  );
                if (type === "external_input_ready") inputStatus(true);
              },
              frame: (video) => port.postMessage(video),
              fail,
              startupFailure: onRtcStartupFailure,
            },
            mayControl ? control.inputKey : undefined,
            optional,
          );
          if (!rtc) fail();
          else if (!optional) clearTimeout(offerTimeout);
        });
        if (!consumed && !closed) port.postMessage(message);
      });
    } catch (cause) {
      if (!isFrameError(cause)) throw cause;
      close(cause.message);
    }
  });
  socket.on("error", () => close());
  socket.on("close", () => close());
  socket.resume();

  port.on("message", ({ data }) => {
    if (closed) return;
    try {
      if (pending) {
        const ping = openingPing(data);
        if (!ping) return close();
        pending = false;
        socket.write(Buffer.concat([greeting, portMessageToFrame(ping)]));
      } else {
        // Only the native subscriber can release the host's first frame.
        let privateControl = false;
        let controlFrame: Record<string, unknown> | undefined;
        const frame = portMessageToFrame(data, (control) => {
          if (
            Object.entries(control).some(
              ([name, value]) =>
                (value === "external_h264_ready" ||
                  value === "external_input_ready" ||
                  value === "external_h264_renewed") &&
                name.toLowerCase() === "type",
            )
          ) {
            privateControl = true;
            return;
          }
          if (helper) {
            // Main owns the message type and input sequencing. Only send a
            // canonical object so Go cannot interpret duplicate fields differently.
            if (
              typeof control.type !== "string" ||
              Object.keys(control).some((k) => k !== "type" && k.toLowerCase() === "type")
            ) {
              privateControl = true;
              return;
            }
            controlFrame = control;
          }
          fromPage(control);
        });
        if (privateControl) return;
        // More than 60 ms of queued audio is already late. Reserve capacity for key releases.
        if (
          frame[0] === SCREEN_FRAME.microphone &&
          (!playing || socket.writableLength >= 3 * frame.length)
        )
          return;
        if (controlFrame?.type === "input" && rtc && !mayControl) return;
        if (controlFrame?.type === "input" && rtc?.input) {
          rtc.input.send(controlFrame, (primary) => socket.write(primary));
        } else if (controlFrame) {
          socket.write(
            encodeScreenFrame(SCREEN_FRAME.control, Buffer.from(JSON.stringify(controlFrame))),
          );
        } else {
          if (frame[0] === SCREEN_FRAME.clipboard || frame[0] === SCREEN_FRAME.image) {
            rtc?.input?.fence();
          }
          socket.write(frame);
        }
      }
    } catch (cause) {
      if (!isFrameError(cause)) throw cause;
      close(cause.message);
      return;
    }
    if (socket.writableLength > DIRECT_WRITE_LIMIT) close("The device stopped reading.");
  });
  port.on("close", () => close());
  port.start();
  return () => close();
}

/** The window a session's port is handed to. */
export interface DirectSessionSender {
  isDestroyed(): boolean;
  once(event: "destroyed", listener: () => void): unknown;
  removeListener(event: "destroyed", listener: () => void): unknown;
  postMessage(channel: string, message: unknown, transfer: ReadonlyArray<unknown>): void;
}

export interface DirectSessionsDeps {
  readonly platform: NodeJS.Platform;
  readonly volcHelper?: string | undefined;
  readonly onRtcStartupFailure?: (windowId: number, failure: VolcStartupFailure) => void;
  /** `127.0.0.1:<port>` of the device node's SOCKS proxy. */
  readonly socksAddress: () => Promise<string>;
  readonly devicePath: (host: string) => Promise<PacNodePath | null>;
  readonly connect: (options: Socks5ConnectOptions) => Promise<NodeNet.Socket>;
  readonly channel: () => { readonly port1: ScreenPort; readonly port2: unknown };
  readonly sender: (id: number) => DirectSessionSender | null;
  /** IPC channel the page's preload receives ports on. */
  readonly portChannel: string;
}

/** The direct sessions this App has open, each closed with the window it was opened for. */
export class DirectSessions {
  readonly #deps: DirectSessionsDeps;
  readonly #sessions = new Map<() => void, string>();
  readonly #pending = new Map<() => void, string>();
  readonly #generation = new Map<string, number>();

  closeFor(computerId: string) {
    this.#generation.set(computerId, (this.#generation.get(computerId) ?? 0) + 1);
    for (const [cancel, id] of this.#pending) if (id === computerId) cancel();
    for (const [close, id] of this.#sessions) if (id === computerId) close();
  }

  constructor(deps: DirectSessionsDeps) {
    this.#deps = deps;
  }

  get count(): number {
    return this.#sessions.size;
  }

  // Give ordinary ICE the first dial. Only after failure let dedicated TURN
  // race the warming peer. No lane owns a ticket or can send a greeting here.
  #dial(
    input: DirectSessionInput,
    sender: DirectSessionSender,
  ): Promise<{ socket: NodeNet.Socket; turnOnly: boolean }> {
    const retry = input.route === "normal" || input.route === "global";
    const budget = Math.min(input.dialTimeoutMs ?? DIRECT_DIAL_MS, DIRECT_DIAL_MS);
    const deadline = performance.now() + budget;
    const expired = () => new Error("PAC_SCREEN_DIAL_FAILED");
    return new Promise((resolve, reject) => {
      let settled = false;
      const timers = new Set<ReturnType<typeof setTimeout>>();
      const finish = () => {
        settled = true;
        for (const timer of timers) clearTimeout(timer);
        sender.removeListener("destroyed", onDestroyed);
        this.#pending.delete(onPolicy);
      };
      const fail = (error: unknown) => {
        if (settled) return;
        finish();
        reject(error);
      };
      const onDestroyed = () => fail(new Error("The window closed."));
      const onPolicy = () => fail(new Error("Connection policy changed."));
      const dial = async (
        proxy: Socks5ConnectOptions["proxy"],
        turnOnly: boolean,
        attempt: number,
      ) => {
        if (settled) return;
        if (sender.isDestroyed()) return onDestroyed();
        const remaining = Math.ceil(deadline - performance.now());
        if (remaining <= 0) return fail(expired());
        let socket: NodeNet.Socket;
        try {
          socket = await this.#deps.connect({
            proxy,
            host: turnOnly ? `_screen-turn.${input.host}.pac` : input.host,
            port: input.port,
            timeoutMs: Math.min(5_000, remaining),
          });
        } catch (error) {
          if (settled) return;
          if (!retry) return fail(error);
          if (sender.isDestroyed()) return onDestroyed();
          if (!turnOnly && attempt === 0) void dial(proxy, true, 0);
          // Space failed SOCKS requests even when the local node rejects immediately.
          const delay = Math.min(5_000, 1_000 * 2 ** attempt);
          if (!settled && performance.now() + delay < deadline) {
            timers.add(setTimeout(() => void dial(proxy, turnOnly, attempt + 1), delay));
          }
          return;
        }
        // A losing SOCKS request may still be in flight when its peer wins or
        // the window closes. Discard its socket without creating a MessagePort.
        if (settled) return socket.destroy();
        if (sender.isDestroyed() || performance.now() >= deadline) {
          socket.destroy();
          return sender.isDestroyed() ? onDestroyed() : fail(expired());
        }
        finish();
        resolve({ socket, turnOnly });
      };
      this.#pending.set(onPolicy, input.computerId);
      sender.once("destroyed", onDestroyed);
      timers.add(setTimeout(() => fail(expired()), budget));
      void this.#deps.socksAddress().then((address) => {
        if (settled) return;
        const separator = address.lastIndexOf(":");
        const proxy = {
          host: address.slice(0, separator),
          port: Number(address.slice(separator + 1)),
        };
        void dial(proxy, input.route === "weak", 0);
      }, fail);
    });
  }

  async open(senderId: number, input: DirectSessionInput): Promise<void> {
    const helper = input.route === "global" ? this.#deps.volcHelper : undefined;
    if (input.route === "global" && !localVolcHelper(input.hello, helper)) {
      throw new Error("Global acceleration is unavailable.");
    }
    const generation = this.#generation.get(input.computerId);
    const currentSender = (socket?: NodeNet.Socket) => {
      if (generation !== this.#generation.get(input.computerId)) {
        socket?.destroy();
        throw new Error("Connection policy changed.");
      }
      const sender = this.#deps.sender(senderId);
      if (sender === null || sender.isDestroyed()) {
        socket?.destroy();
        throw new Error("The window closed.");
      }
      return sender;
    };
    const { socket, turnOnly } = await this.#dial(input, currentSender());
    const sender = currentSender(socket);
    socket.setNoDelay(true);
    // A device that vanished from the network is noticed without the page's ping.
    socket.setKeepAlive(true, 15_000);
    const { port1, port2 } = this.#deps.channel();
    const onDestroyed = () => close();
    const onPolicy = () => {
      try {
        port1.postMessage(errorMessage("Connection policy changed."));
      } catch {
        // The page was already gone.
      }
      close();
    };
    // Port 3780 uses the peer's WebRTC connection. A generic relay entry can
    // just be the default for an online peer or an unrelated SSH connection.
    let reported: PacScreenPathReport["screenPath"] | null = null;
    let checking = false;
    const reportPath = async () => {
      if (checking) return;
      checking = true;
      try {
        const path = await this.#deps.devicePath(input.host);
        if (!this.#sessions.has(onPolicy)) return;
        const screenPath =
          path?.path === "direct"
            ? "p2p"
            : path?.path === "relay" && path.relay === "cloudflare-turn"
              ? "turn"
              : null;
        if (screenPath && reported !== screenPath) {
          reported = screenPath;
          port1.postMessage({ screenPath } satisfies PacScreenPathReport);
        }
      } catch {
        // Route diagnostics are optional and must not interrupt the picture.
      } finally {
        checking = false;
      }
    };
    // Only watch the route for modes whose bandwidth requires P2P.
    let pathWatch: ReturnType<typeof setInterval> | null = null;
    const onStream = ({ codec, fps, jpeg444 }: Record<string, unknown>) => {
      if (
        (codec === "h264" && typeof fps === "number" && fps > 60) ||
        (codec === "jpeg" && jpeg444 === true)
      ) {
        if (pathWatch === null) {
          void reportPath();
          pathWatch = setInterval(() => void reportPath(), 5_000);
          pathWatch.unref();
        }
      } else if (pathWatch !== null) {
        clearInterval(pathWatch);
        pathWatch = null;
      }
    };
    const observeRtcFailure = this.#deps.onRtcStartupFailure;
    const close = startDirectSession(
      socket,
      port1,
      input.hello,
      () => {
        if (pathWatch !== null) clearInterval(pathWatch);
        this.#sessions.delete(onPolicy);
        sender.removeListener("destroyed", onDestroyed);
      },
      input.waitForPing,
      input.reportPath && !turnOnly ? onStream : undefined,
      helper,
      (file) => spawnVolcHelper(file, this.#deps.platform),
      helper && observeRtcFailure ? (failure) => observeRtcFailure(senderId, failure) : undefined,
    );
    this.#sessions.set(onPolicy, input.computerId);
    sender.once("destroyed", onDestroyed);
    sender.postMessage(this.#deps.portChannel, input.requestId, [port2]);
    if (input.reportPath) {
      // The TURN-only endpoint checks its own ICE pair. The ordinary peer path can still be P2P.
      if (turnOnly) port1.postMessage({ screenPath: "turn" } satisfies PacScreenPathReport);
      else void reportPath();
    }
  }
}
