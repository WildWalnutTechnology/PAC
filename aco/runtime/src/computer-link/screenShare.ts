// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- The screen transport owns child processes and ticket expiry outside Effect.
import type * as NodeChildProcess from "node:child_process";
import {
  isScreenHostNonce,
  isPacScreenDriveId,
  isPacScreenDrivePayload,
  isScreenTargetId,
  PAC_SCREEN_FRAME,
  PAC_SCREEN_IMAGE,
  PAC_SCREEN_LIMITS,
  PAC_SCREEN_VIDEO_CODEC,
  type PacScreenDisplay,
  type PacScreenOpenOptions,
} from "@t3tools/pac-contracts";
import type { AuthSessionId } from "@t3tools/contracts";
import type { ComputerLinkService } from "./service.ts";
import { isRecord, PacHttpError, randomId } from "../util.ts";
import { isScreenControllerKey } from "./screenController.ts";
import {
  clipboardFilesMessage,
  controlObject,
  deviceMessage,
  encodeControlFrame,
  encodeFrame,
  FrameDecoder,
  imageAckMessage,
  inputMessage,
  jpegSize,
  legacyStream,
  pingMessage,
  readyMessage,
  ScreenProtocolError,
  settingsMessage,
  socketMessage,
  statsMessage,
  virtualDisplayMessage,
  utf8Text,
  videoHeader,
  wrapJpeg,
} from "./screenProtocol.ts";

export type ScreenShareMode = "view" | "control";
type Target = Awaited<ReturnType<ComputerLinkService["screenTarget"]>>;
export interface ShareAdmission {
  target: Target;
  mode: ScreenShareMode;
  sessionId: AuthSessionId;
  mediaToken: string;
  origin: string;
  controllerKey?: string;
  options?: Omit<PacScreenOpenOptions, "mode">;
}

export class ScreenShareTickets {
  private readonly tickets = new Map<string, ShareAdmission & { expires: number }>();

  issue(admission: ShareAdmission, now = Date.now()) {
    for (const [key, entry] of this.tickets) if (entry.expires <= now) this.tickets.delete(key);
    if (this.tickets.size >= 256) throw new PacHttpError(429, "busy", "待打开的屏幕过多。");
    const ticket = randomId(32);
    this.tickets.set(ticket, { ...admission, expires: now + 30_000 });
    return { ticket };
  }

  invalidateSession(sessionId: string) {
    for (const [key, entry] of this.tickets)
      if (entry.sessionId === sessionId) this.tickets.delete(key);
  }

  lookup(ticket: string, slug: string, origin: string, now = Date.now()) {
    const entry = this.tickets.get(ticket);
    if (!entry || entry.expires <= now || entry.target.slug !== slug || entry.origin !== origin) {
      throw new PacHttpError(403, "invalid_ticket", "屏幕会话凭据无效，请重新打开。");
    }
    return entry;
  }

  consume(ticket: string, slug: string, origin: string, now = Date.now()) {
    const entry = this.lookup(ticket, slug, origin, now);
    this.tickets.delete(ticket);
    return entry;
  }
}

const MAX_JPEG = 2 * 1024 * 1024;
const MAX_LINE = 4 * Math.ceil(MAX_JPEG / 3) + 512;
/** Queued bytes towards the device past which the controller is flooding it. */
const STDIN_LIMIT = { 1: 32 * 1024, 2: 2 * 1024 * 1024 } as const;
const RELAY_STATS_EVERY_MS = 1_000;
const JPEG_ACK_WINDOW = 2;
/** The most frames a device keeps unacknowledged under paint acknowledgements (frameAck). */
const FRAME_ACK_WINDOW = 24;
const invalidHost = () => new Error("这台设备上的 PAC 返回了无效的屏幕数据。");

async function* readLines(stdout: NodeChildProcess.ChildProcessWithoutNullStreams["stdout"]) {
  let parts: Buffer[] = [];
  let size = 0;
  for await (const bytes of stdout) {
    const chunk = bytes as Buffer;
    let start = 0;
    while (start < chunk.length) {
      const end = chunk.indexOf(10, start);
      const part = chunk.subarray(start, end === -1 ? chunk.length : end);
      size += part.length;
      if (size > MAX_LINE) throw invalidHost();
      parts.push(part);
      if (end === -1) break;
      yield Buffer.concat(parts, size).toString("utf8");
      parts = [];
      size = 0;
      start = end + 1;
    }
  }
  if (size !== 0) throw invalidHost();
}

async function* readFrames(stdout: NodeChildProcess.ChildProcessWithoutNullStreams["stdout"]) {
  const decoder = new FrameDecoder();
  for await (const bytes of stdout) yield* decoder.push(bytes as Buffer);
  if (decoder.pending) throw invalidHost();
}

export type ScreenShareProcess = Pick<
  NodeChildProcess.ChildProcessWithoutNullStreams,
  "stdin" | "stdout" | "stderr" | "kill" | "on"
>;

export interface ScreenShareSession {
  protocol: 1 | 2;
  /** The displays `screen info` reported, for a `ready` that does not carry them. */
  displays: PacScreenDisplay[];
  options: Omit<PacScreenOpenOptions, "mode">;
  /** Advertise the extra view only after this device has verified the controller. */
  allowSideView?: () => boolean;
  now?: () => number;
}

type Relay = {
  device: Target;
  main: NodeChildProcess.ChildProcessWithoutNullStreams;
  owner?: { sessionId: AuthSessionId; controllerKey: string };
  preview?: NodeChildProcess.ChildProcessWithoutNullStreams;
};

/** The host independently verifies each proof. Here we also bind both sockets to one ACO session. */
export class ScreenShareRelays {
  private readonly active = new Map<string, Relay>();

  open(
    { target, controllerKey, mode, sessionId }: ShareAdmission,
    session: ScreenShareSession,
    spawn: () => NodeChildProcess.ChildProcessWithoutNullStreams,
  ) {
    const current = this.active.get(target.slug);
    if (current) {
      if (
        current.preview ||
        current.main.killed ||
        session.protocol !== 2 ||
        mode !== "view" ||
        current.device.id !== target.id ||
        !current.owner ||
        current.owner.sessionId !== sessionId ||
        current.owner.controllerKey !== controllerKey
      ) {
        throw new PacHttpError(409, "screen_busy", "这台设备已有屏幕共享会话。");
      }
      const child = spawn();
      current.preview = child;
      child.once("close", () => {
        delete current.preview;
      });
      return { child, session };
    }
    const child = spawn();
    const entry: Relay = { device: target, main: child };
    this.active.set(target.slug, entry);
    child.once("close", () => {
      this.active.delete(target.slug);
      entry.preview?.kill();
    });
    if (session.protocol === 2 && isScreenControllerKey(controllerKey)) {
      session.allowSideView = () => {
        if (this.active.get(target.slug) !== entry || child.killed) return false;
        entry.owner = { sessionId, controllerKey };
        return true;
      };
    }
    return { child, session };
  }

  reconcile(keep: (device: Target) => boolean | undefined) {
    for (const entry of this.active.values()) {
      if (keep(entry.device)) continue;
      delete entry.owner;
      entry.preview?.kill();
      entry.main.kill();
    }
  }
}

/**
 * One relayed session. Protocol 2 devices speak `type | length | payload` frames on stdio;
 * protocol 1 devices speak NDJSON with base64 JPEG, which is turned into the same WebSocket
 * messages. Towards the device only what screen-protocol-v2.md 4 lists for the controller passes.
 */
export class ScreenShareStream {
  mode: ScreenShareMode | undefined;
  private finished = false;

  private readonly child: ScreenShareProcess;
  private readonly requested: ScreenShareMode;
  private readonly target?: string;
  private readonly session: ScreenShareSession;
  private readonly now: () => number;
  private proof: "idle" | "challenge" | "answered" | "skipped" = "idle";
  private jpegAck: "off" | "offered" | "requested" | "active" = "off";
  /**
   * Which acknowledgement the device offered or runs: "jpeg" (JPEG-only devices, window 2) or
   * "frame" (every codec, window sized by the device to the round trip). Both share `jpegAck`'s
   * states and counters; a session runs at most one.
   */
  private ackKind: "jpeg" | "frame" | null = null;
  private frameAckOffered = false;
  private limitsOffered = false;
  private preciseScrollOffered = false;
  private audioOffered = false;
  private audioRequested = false;
  private audioActive = false;
  private virtualOffered = false;
  private imagesOffered = false;
  private filesOffered = false;
  private foldersOffered = false;
  private av1Offered = false;
  private hdrOffered = false;
  private driveOffered = false;
  private driveShare: number | null = null;
  private jpegSent = 0;
  private jpegPainted = 0;
  private dropped = 0;
  private reportedAt = Number.NEGATIVE_INFINITY;
  private awaitingKeyframe = false;
  private keyframeAskedAt = Number.NEGATIVE_INFINITY;
  private legacySize: { width: number; height: number } | undefined;

  constructor(
    child: ScreenShareProcess,
    requested: ScreenShareMode,
    target?: string,
    session: ScreenShareSession = { protocol: 1, displays: [], options: {} },
  ) {
    this.child = child;
    this.requested = requested;
    this.session = session;
    this.now = session.now ?? Date.now;
    if (target) this.target = target;
    child.on("error", () => child.stdout.destroy());
    child.stdin.on("error", () => child.stdout.destroy());
    child.stderr.resume();
  }

  get protocol(): 1 | 2 {
    return this.session.protocol;
  }

  close() {
    this.finished = true;
    this.child.stdin.end();
    this.child.kill();
    this.child.stdout.destroy();
  }

  private toDevice(message: Record<string, unknown>): boolean {
    if (this.child.stdin.destroyed || this.child.stdin.writableLength > STDIN_LIMIT[this.protocol])
      return false;
    this.child.stdin.write(
      this.protocol === 2 ? encodeControlFrame(message) : JSON.stringify(message) + "\n",
    );
    return true;
  }

  /** Returns false to end the session. */
  fromViewer(wire: string | Uint8Array): boolean {
    if (this.finished) return false;
    if (typeof wire !== "string")
      return wire[0] === PAC_SCREEN_FRAME.image
        ? this.imageFromViewer(wire)
        : this.clipboardFromViewer(wire);
    if (Buffer.byteLength(wire) > PAC_SCREEN_LIMITS.control) return false;
    const command = controlObject(wire);
    if (!command) return false;
    switch (command.type) {
      case "controller_proof":
        if (
          this.mode ||
          this.proof !== "challenge" ||
          typeof command.signature !== "string" ||
          (command.signature !== "" && !/^[A-Za-z0-9_-]{86}$/u.test(command.signature))
        )
          return false;
        this.proof = command.signature === "" ? "skipped" : "answered";
        return this.toDevice({ type: "controller_proof", signature: command.signature });
      case "ping": {
        const ping = pingMessage(command);
        return ping !== null && this.toDevice(ping);
      }
      case "input": {
        if (this.mode !== "control") return false;
        const input = inputMessage(command);
        if (input === null || this.child.stdin.destroyed) return false;
        if (input.precise && !this.preciseScrollOffered) return false;
        // Motion and per-frame scrolling are replaceable. Leave space in the SSH pipe for key and
        // button transitions.
        if (
          (input.kind === "move" || input.precise) &&
          this.child.stdin.writableLength >= STDIN_LIMIT[this.protocol] / 2
        )
          return true;
        return this.toDevice(input);
      }
      case "settings": {
        if (!this.mode) return false;
        const settings = settingsMessage(command);
        if (!settings) return false;
        if (
          (settings.av1 !== undefined && !this.av1Offered) ||
          (settings.hdr !== undefined && !this.hdrOffered)
        )
          return false;
        if (settings.clipboardFolders !== undefined && !this.foldersOffered) return false;
        if (settings.limits !== undefined && !this.limitsOffered) return false;
        if (typeof settings.audio === "boolean") {
          // A concurrent local revocation must not close the screen session.
          if (!this.audioOffered) delete settings.audio;
          else {
            this.audioRequested = settings.audio;
            if (!this.audioRequested) this.audioActive = false;
          }
        }
        if (command.frameAck !== undefined) {
          if (command.frameAck !== true || !this.frameAckOffered) return false;
          if (this.ackKind === null) {
            settings.frameAck = true;
            this.ackKind = "frame";
            this.jpegAck = "requested";
          }
        } else if (command.jpegAck !== undefined) {
          if (command.jpegAck !== true || this.jpegAck === "off") return false;
          if (this.jpegAck === "offered" && this.ackKind === null) {
            settings.jpegAck = true;
            this.ackKind = "jpeg";
            this.jpegAck = "requested";
          }
        }
        if (settings.mode === "view") {
          this.mode = "view";
          this.driveShare = null;
        }
        return this.protocol === 1 || this.toDevice(settings);
      }
      case "jpeg_ack":
      case "frame_ack": {
        const { seq } = command;
        if (
          this.jpegAck !== "active" ||
          command.type !== `${this.ackKind}_ack` ||
          typeof seq !== "number" ||
          !Number.isSafeInteger(seq) ||
          seq <= 0 ||
          seq > this.jpegSent
        )
          return false;
        if (seq <= this.jpegPainted) return true;
        this.jpegPainted = seq;
        return this.toDevice({ type: command.type, seq });
      }
      case "virtual_display": {
        const change = virtualDisplayMessage(command);
        if (!change || !this.virtualOffered) return false;
        return this.mode !== "control" || this.toDevice(change);
      }
      case "drive_mount": {
        const { action, share } = command;
        if (
          !this.driveOffered ||
          !isPacScreenDriveId(share) ||
          (action !== "add" && action !== "remove")
        )
          return false;
        if (this.mode !== "control") return true;
        if (action === "add") {
          if (this.driveShare !== null) return this.driveShare === share;
          this.driveShare = share;
        } else {
          if (this.driveShare !== share) return true;
          this.driveShare = null;
        }
        return this.toDevice({ type: "drive_mount", action, share });
      }
      case "drive_reply": {
        const { share, request, payload } = command;
        if (
          !this.driveOffered ||
          !isPacScreenDriveId(share) ||
          !isPacScreenDriveId(request) ||
          !isPacScreenDrivePayload(payload)
        )
          return false;
        return (
          this.mode !== "control" ||
          this.driveShare !== share ||
          this.toDevice({ type: "drive_reply", share, request, payload })
        );
      }
      case "clipboard_pack": {
        const { offer } = command;
        if (
          !this.foldersOffered ||
          typeof offer !== "number" ||
          !Number.isInteger(offer) ||
          offer < 1 ||
          offer > 0xffff_ffff
        )
          return false;
        return this.mode !== "control" || this.toDevice({ type: "clipboard_pack", offer });
      }
      case "clipboard_files": {
        const files = clipboardFilesMessage(command);
        if (!files || !this.filesOffered || (files.batch !== undefined && !this.foldersOffered))
          return false;
        return this.mode !== "control" || this.toDevice(files);
      }
      case "image_ack": {
        const ack = imageAckMessage(command);
        if (!ack || !this.imagesOffered) return false;
        return this.toDevice(ack);
      }
      case "keyframe":
        if (!this.mode) return false;
        return this.protocol === 1 || this.toDevice({ type: "keyframe" });
      case "stats": {
        if (!this.mode) return false;
        const stats = statsMessage(command);
        if (!stats) return false;
        return this.protocol === 1 || this.toDevice(stats);
      }
      case "stop":
        return this.protocol === 2 && this.toDevice({ type: "stop" });
      default:
        return false;
    }
  }

  private clipboardFromViewer(wire: Uint8Array): boolean {
    if (wire.length < 1 || wire[0] !== PAC_SCREEN_FRAME.clipboard) return false;
    const text = wire.subarray(1);
    if (text.length > PAC_SCREEN_LIMITS.clipboard || utf8Text(text) === null) return false;
    // Not synced in view mode or with a protocol 1 device: dropped, the session goes on.
    if (this.protocol === 1 || this.mode !== "control") return true;
    if (this.child.stdin.destroyed || this.child.stdin.writableLength > STDIN_LIMIT[2])
      return false;
    this.child.stdin.write(encodeFrame(PAC_SCREEN_FRAME.clipboard, text));
    return true;
  }

  private imageFromViewer(wire: Uint8Array): boolean {
    const piece = wire.subarray(1);
    if (
      !this.imagesOffered ||
      piece.length <= PAC_SCREEN_IMAGE.header ||
      piece.length > PAC_SCREEN_LIMITS.image
    )
      return false;
    if (this.mode !== "control") return true;
    if (this.child.stdin.destroyed || this.child.stdin.writableLength > STDIN_LIMIT[2])
      return false;
    this.child.stdin.write(encodeFrame(PAC_SCREEN_FRAME.image, piece));
    return true;
  }

  /** At most once a second, tells a protocol 2 device how many frames the relay dropped. */
  private reportDrops(now: number) {
    if (this.protocol !== 2 || this.dropped === 0) return;
    if (now - this.reportedAt < RELAY_STATS_EVERY_MS) return;
    if (this.toDevice({ type: "relay_stats", dropped: this.dropped })) {
      this.reportedAt = now;
      this.dropped = 0;
    }
  }

  private challenge(message: Record<string, unknown>): string {
    if (
      this.mode ||
      this.proof !== "idle" ||
      !isScreenTargetId(this.target) ||
      message.target !== this.target ||
      message.mode !== this.requested ||
      !isScreenHostNonce(message.nonce)
    )
      throw invalidHost();
    this.proof = "challenge";
    return JSON.stringify({
      type: message.type,
      nonce: message.nonce,
      mode: this.requested,
      target: this.target,
    });
  }

  private ready(message: Record<string, unknown>): string {
    if (
      this.mode ||
      (message.mode !== "view" && !(message.mode === "control" && this.requested === "control"))
    )
      throw invalidHost();
    this.mode = message.mode;
    const ready = readyMessage(this.protocol, this.mode, message, {
      displays: this.session.displays,
      options: this.session.options,
    });
    if (ready.jpegAck) this.jpegAck = "offered";
    if (ready.frameAck) this.frameAckOffered = true;
    this.limitsOffered = ready.limits === true;
    this.preciseScrollOffered = ready.preciseScroll === true;
    this.audioOffered = ready.audio === true;
    this.virtualOffered = ready.virtualDisplay === true;
    this.imagesOffered = ready.clipboardImage === true;
    this.filesOffered = ready.clipboardFiles !== undefined;
    this.foldersOffered = ready.clipboardFolders === true;
    this.av1Offered = ready.av1 === true;
    this.hdrOffered = ready.hdr === true;
    if (this.proof !== "answered") delete ready.drive;
    this.driveOffered = ready.drive === true;
    if (ready.sideView && (this.proof !== "answered" || !this.session.allowSideView?.())) {
      delete ready.sideView;
    }
    return JSON.stringify(ready);
  }

  async *frames(congested: () => boolean): AsyncGenerator<string | Uint8Array> {
    try {
      if (this.protocol === 2) yield* this.framesV2(congested);
      else yield* this.framesV1(congested);
      if (!this.finished && !this.mode)
        throw new Error("未能打开屏幕。请确认设备在线，并已安装支持实时屏幕的 PAC。");
    } catch (cause) {
      if (!this.finished)
        yield JSON.stringify({
          type: "error",
          message:
            cause instanceof Error &&
            !(cause instanceof SyntaxError) &&
            !(cause instanceof ScreenProtocolError)
              ? cause.message.slice(0, 1024)
              : invalidHost().message,
        });
    }
  }

  private async *framesV2(congested: () => boolean): AsyncGenerator<string | Uint8Array> {
    for await (const frame of readFrames(this.child.stdout)) {
      if (this.finished) return;
      switch (frame.type) {
        case PAC_SCREEN_FRAME.control: {
          const message = controlObject(frame.payload);
          if (!message) throw invalidHost();
          if (message.type === "controller_challenge") yield this.challenge(message);
          else if (message.type === "ready") yield this.ready(message);
          else if (message.type === "jpeg_ack_start" || message.type === "frame_ack_start") {
            if (this.jpegAck !== "requested" || message.type !== `${this.ackKind}_ack_start`)
              throw invalidHost();
            this.jpegAck = "active";
            yield JSON.stringify({ type: message.type });
          } else if (message.type === "audio_state") {
            if (!this.audioOffered) break;
            this.audioOffered = message.available === true;
            this.audioActive = this.audioOffered && this.audioRequested && message.enabled === true;
            yield JSON.stringify({
              type: "audio_state",
              available: this.audioOffered,
              enabled: this.audioActive,
            });
          } else if (message.type === "error") {
            if (typeof message.message !== "string") throw invalidHost();
            const code =
              typeof message.code === "string" && /^[a-z0-9_]{1,64}$/u.test(message.code)
                ? message.code
                : undefined;
            yield JSON.stringify({
              type: "error",
              ...(code ? { code } : {}),
              message: message.message.slice(0, 1024),
            });
            return;
          } else if (this.mode || message.type === "pong") {
            if (
              (message.type === "clipboard_packed" || message.type === "clipboard_files_ack") &&
              (!this.foldersOffered || this.mode !== "control")
            )
              break;
            if (
              message.type === "clipboard_files" &&
              (!this.filesOffered || this.mode !== "control")
            )
              break;
            const relayed = deviceMessage(message);
            if (relayed?.type === "drive_request" || relayed?.type === "drive_state") {
              if (
                !this.driveOffered ||
                this.mode !== "control" ||
                relayed.share !== this.driveShare
              )
                break;
              if (relayed.type === "drive_state" && relayed.state !== "mounted")
                this.driveShare = null;
            }
            if (relayed) yield JSON.stringify(relayed);
          }
          break;
        }
        case PAC_SCREEN_FRAME.video: {
          const header = videoHeader(frame.payload);
          if (!this.mode || !header) throw invalidHost();
          if (this.jpegAck === "active") {
            // Both ends number every frame after the marker, including the final frame on an idle
            // desktop. The window bounds what is on its way, so the relay forwards every frame.
            if (
              this.ackKind === "jpeg"
                ? header.codec !== PAC_SCREEN_VIDEO_CODEC.jpeg ||
                  this.jpegSent - this.jpegPainted >= JPEG_ACK_WINDOW
                : this.jpegSent - this.jpegPainted >= FRAME_ACK_WINDOW
            )
              throw invalidHost();
            this.jpegSent++;
            yield socketMessage(PAC_SCREEN_FRAME.video, frame.payload);
            break;
          }
          const now = this.now();
          let forward = false;
          if (this.awaitingKeyframe && !header.key) {
            this.dropped += 1;
          } else if (congested()) {
            this.dropped += 1;
            // A dropped H.264 frame breaks every frame after it up to the next key frame.
            if (header.codec === PAC_SCREEN_VIDEO_CODEC.h264) this.awaitingKeyframe = true;
          } else {
            this.awaitingKeyframe = false;
            forward = true;
          }
          // Asked again each second while waiting: the key frame itself may be dropped too.
          if (this.awaitingKeyframe && now - this.keyframeAskedAt >= RELAY_STATS_EVERY_MS) {
            if (this.toDevice({ type: "keyframe" })) this.keyframeAskedAt = now;
          }
          this.reportDrops(now);
          if (forward) yield socketMessage(PAC_SCREEN_FRAME.video, frame.payload);
          break;
        }
        case PAC_SCREEN_FRAME.audio:
          if (
            this.audioActive &&
            frame.payload.length > 0 &&
            frame.payload.length % 2 === 0 &&
            !congested()
          )
            yield socketMessage(PAC_SCREEN_FRAME.audio, frame.payload);
          break;
        case PAC_SCREEN_FRAME.image:
          if (frame.payload.length <= PAC_SCREEN_IMAGE.header) throw invalidHost();
          if (this.mode === "control" && this.imagesOffered)
            yield socketMessage(PAC_SCREEN_FRAME.image, frame.payload);
          break;
        case PAC_SCREEN_FRAME.clipboard:
          if (utf8Text(frame.payload) === null) throw invalidHost();
          if (this.mode === "control")
            yield socketMessage(PAC_SCREEN_FRAME.clipboard, frame.payload);
          break;
      }
    }
  }

  private async *framesV1(congested: () => boolean): AsyncGenerator<string | Uint8Array> {
    for await (const line of readLines(this.child.stdout)) {
      const message: unknown = JSON.parse(line);
      if (this.finished) return;
      if (!isRecord(message)) throw invalidHost();
      switch (message.type) {
        case "controller_challenge":
          yield this.challenge(message);
          break;
        case "ready":
          yield this.ready(message);
          break;
        case "error": {
          if (typeof message.message !== "string") throw invalidHost();
          const code =
            typeof message.code === "string" && /^[a-z0-9_]{1,64}$/u.test(message.code)
              ? message.code
              : undefined;
          yield JSON.stringify({
            type: "error",
            ...(code ? { code } : {}),
            message: message.message.slice(0, 1024),
          });
          return;
        }
        case "frame": {
          if (!this.mode || typeof message.data !== "string") throw invalidHost();
          if (congested()) break;
          const receivedAt = this.now();
          const jpeg = Buffer.from(message.data, "base64");
          if (
            jpeg.length < 4 ||
            jpeg.length > MAX_JPEG ||
            jpeg.readUInt16BE(0) !== 0xffd8 ||
            jpeg.readUInt16BE(jpeg.length - 2) !== 0xffd9
          )
            throw invalidHost();
          const size = jpegSize(jpeg);
          if (!size) throw invalidHost();
          if (size.width !== this.legacySize?.width || size.height !== this.legacySize.height) {
            this.legacySize = size;
            yield JSON.stringify(legacyStream(size));
          }
          yield socketMessage(PAC_SCREEN_FRAME.video, wrapJpeg(jpeg, size, receivedAt));
          break;
        }
        default:
          throw invalidHost();
      }
    }
  }
}
