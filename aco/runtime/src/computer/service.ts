// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers, effecttsgo/global-date -- Desktop sessions use host files, polling timers and wall time outside Effect.
/**
 * 07 Agent 电脑, runtime side, on top of a `DesktopBridge` (desktop.ts by default): status, the
 * desktop-level control lease, screenshot / input / window tools, UTF-8 clipboard, settings
 * (resolution, Chrome) and the activity list.
 */
import * as NodeDns from "node:dns";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeZlib from "node:zlib";

import type {
  ComputerActivity,
  ComputerControlState,
  ComputerEvent,
  ComputerFocusBrowserRequest,
  ComputerOpenSiteRequest,
  ComputerSettings,
  ComputerStatus,
} from "@t3tools/pac-contracts";
import { COMPUTER_RESOLUTIONS, DEFAULT_COMPUTER_DESKTOP_ID } from "@t3tools/pac-contracts";
import { isPublicFaviconHost } from "@t3tools/shared/hostClassification";

import { checkAgentScreenDispatch } from "../computer-link/computerUse.ts";
import type { PacCaller, PacLogger } from "../module.ts";
import { isRecord, nowIso, PacHttpError, randomId, sleep } from "../util.ts";
import { browserProgram } from "./browserProgram.ts";
import {
  ControlChangedError,
  CONTROL_CHANGED_MESSAGE,
  DesktopControl,
  HUMAN_CONTROL_MESSAGE,
} from "./control.ts";
import { charKeysym, KeyParseError, MODIFIER_KEYSYMS, parseCombo } from "./keys.ts";
import { insertChromeText } from "./desktopChrome.ts";
import {
  findStableChrome,
  parseDownloadDir,
  parseHomePage,
  parseResolution,
  setDesktopOverrides,
} from "./overrides.ts";
import { clampRegion, crop, downscale, encodePng } from "./png.ts";
import {
  BUTTON,
  pointerPixel,
  RfbClient,
  XVFB_POLL_MS,
  type Framebuffer,
  type FrameRegion,
} from "./rfb.ts";
import { X11Tools, type SessionEnv } from "./x11.ts";

export interface DesktopSessionInfo extends SessionEnv {
  /** Private RFB Unix socket for local screenshots and input. */
  socket: string;
  /** Optional x11vnc front end for noVNC viewers of this same X display. */
  viewerSocket?: string;
  displayBackend?: "Xtigervnc" | "Xvfb";
}

export interface BridgeStatus {
  state: "idle" | "starting" | "running" | "failed" | "unsupported";
  phase?: string;
  message?: string;
  setupCommand?: string;
}

/** Desktop operations used by the computer service. */
export interface DesktopBridge {
  /** Current state; never starts the desktop. */
  status(): Promise<BridgeStatus>;
  /** The started desktop: the processes that keep it up, and its session once it is ready. */
  running?(): { scope?: string; pids: number[]; session?: DesktopSessionInfo } | undefined;
  /** Starts the desktop when needed and waits for it (up to ~20 s, then PacHttpError 503 computer_starting). */
  ensure(): Promise<DesktopSessionInfo>;
  /** Stops the desktop; the next ensure() starts it again with the current settings. */
  restart(): Promise<void>;
  /** Stops the desktop cleanly to free memory while keeping its profile on disk. */
  stop?(): Promise<void>;
  /** True only when the already running desktop has no user windows or browser work. */
  isEmpty?(): Promise<boolean>;
  /** Explicit browser requests only. A desktop, its preview image and status need no browser. */
  ensureBrowser?(): Promise<void>;
  /** Opens a page in the Agent 电脑's Chrome. */
  openUrl?(
    url: string,
    assertCurrent?: () => void,
  ): Promise<void | { waitForPaint(): Promise<boolean> }>;
  /** Current supervised browser process, for distinguishing other Chrome profiles on X11. */
  browserPid?(): number | undefined;
  /** Restore a closed Chrome window only after confirming that there are no open pages. */
  restoreBrowserWindow?(assertCurrent: () => void): Promise<void>;
  /** Chrome's DevTools endpoint while the desktop runs (preview_* drive this Chrome, 7.5). */
  devToolsEndpoint?(): string | undefined;
  /** Chrome's egress (server proxy settings). */
  egress?(): Promise<{ enabled: boolean; label?: string; timezone?: string }>;
}

type RfbConnection = Pick<RfbClient, "width" | "height" | "capture" | "pointer" | "key" | "close"> &
  Partial<Pick<RfbClient, "reusable" | "refresh">>;

interface PendingPaint {
  at: number;
  before: PaintSample | undefined;
  burst: boolean;
  click: boolean;
  browser: Promise<boolean> | undefined;
}

interface IdleRfb {
  socket: string;
  caller: string;
  rfb: RfbConnection;
  paint: PendingPaint | undefined;
  timer: ReturnType<typeof setTimeout>;
}

export type RfbConnect = (socket: string) => Promise<RfbConnection>;

export interface ComputerServiceOptions {
  dataDir: string;
  /** Desktop instance identifier ("default" or "bot:<botId>"). */
  desktopId?: string;
  /** Override per-desktop storage directory (snapshots, settings). */
  storageDir?: string;
  /** When false, do not mutate process-wide desktop overrides (used for per-bot desktops). */
  applyGlobalOverrides?: boolean;
  /** Inherit host settings (resolution, Chrome kind, homePage) from the default computer service. */
  sharedSettings?: () => ComputerSettings;
  /** Downloads go below it (default: the system home folder). */
  homeDir?: string;
  log: PacLogger;
  bridge?: DesktopBridge;
  screenSupport?: () => Promise<NonNullable<ComputerStatus["stream"]> | null>;
  ensureSession?: (bridge: DesktopBridge, warmup?: boolean) => Promise<DesktopSessionInfo>;
  x11?: X11Tools;
  connect?: RfbConnect;
  /** Pause between synthetic key/mouse events (ms). */
  inputDelayMs?: number;
  clipboardPollMs?: number;
  controlTask?: (change?: ComputerControlState) => ComputerControlState["task"];
  handoffGeneration?: (threadId: string) => number;
}

export const DEFAULT_SETTINGS: ComputerSettings = {
  resolution: "1920x1080",
  chrome: "stable",
  homePage: "about:blank",
  downloadDir: "Downloads",
  separateLoginBots: [],
};

type Point = { x: number; y: number };
interface SeenView {
  consumed?: boolean;
  socket: string;
  screen: { width: number; height: number };
  image: { width: number; height: number };
  sample: PaintSample | undefined;
  imageCrc: number;
  generation: number;
  handoffGeneration: number;
  revision: number;
  /** snapshot pixel -> screen pixel */
  scale: number;
  offsetX: number;
  offsetY: number;
}

export type InputAction =
  | {
      type: "click";
      x: number;
      y: number;
      button?: "left" | "right" | "middle";
      count?: number;
      modifiers?: string[];
    }
  | { type: "move"; x: number; y: number }
  | {
      type: "drag";
      x: number;
      y: number;
      toX: number;
      toY: number;
      button?: "left" | "right" | "middle";
    }
  | {
      type: "mouse_down" | "mouse_up";
      x?: number;
      y?: number;
      button?: "left" | "right" | "middle";
    }
  | {
      type: "scroll";
      x: number;
      y: number;
      direction: "up" | "down" | "left" | "right";
      amount?: number;
    }
  | { type: "type"; text: string }
  | { type: "key"; keys: string; repeat?: number }
  | { type: "wait"; ms: number };

const SNAPSHOT_KEEP = 20;
const MAX_ACTIONS = 50;
const MAX_TEXT = 5000;
const TEXT_BURST = 16;
const RFB_IDLE_MS = 8_000;

// A moving 32px pointer can affect four sample positions at its old location
// and four at its new one. A longer run along either axis (e.g. a short, wide
// notification) can end the wait without requiring a tall repaint as well.
const PAINT_STEP = 8;
const PAINT_LANES = 12;
const PAINT_HITS = 9;
interface PaintSample {
  region: FrameRegion | undefined;
  full: number;
  rows: Uint32Array;
  columns: Uint32Array;
}

function samplePaint(
  { width, height, rgba }: Framebuffer,
  region: FrameRegion | undefined,
): PaintSample {
  // Fold interleaved rows and columns into a bounded set of fingerprints.
  // Use a denser grid for very small crops. Only checksums survive the capture.
  const step = Math.max(1, Math.min(PAINT_STEP, Math.floor(Math.max(width, height) / PAINT_HITS)));
  const nx = Math.max(1, Math.floor(width / step));
  const ny = Math.max(1, Math.floor(height / step));
  const columns = new Uint32Array(Math.min(nx, PAINT_LANES));
  const rows = new Uint32Array(Math.min(ny, PAINT_LANES));
  const pixels = new DataView(rgba.buffer, rgba.byteOffset, rgba.byteLength);
  const left = Math.floor((width - (nx - 1) * step) / 2);
  const top = Math.floor((height - (ny - 1) * step) / 2);
  for (let y = 0; y < ny; y++) {
    const row = y % PAINT_LANES;
    let offset = ((top + y * step) * width + left) * 4;
    for (let x = 0; x < nx; x++, offset += step * 4) {
      const column = x % PAINT_LANES;
      const rgb = pixels.getUint32(offset) >>> 8;
      rows[row] = Math.imul(rows[row]! ^ rgb, 0x01000193);
      columns[column] = Math.imul(columns[column]! ^ rgb, 0x01000193);
    }
  }
  return { region, rows, columns, full: NodeZlib.crc32(rgba) };
}

function hasRepainted(before: PaintSample, after: PaintSample) {
  if (before.full === after.full) return false;
  const needed = Math.min(PAINT_HITS, Math.max(after.rows.length, after.columns.length));
  const changed = (a: Uint32Array, b: Uint32Array) => {
    let hits = 0;
    for (let i = 0; i < b.length; i++) {
      if (a[i] !== b[i] && ++hits >= needed) return true;
    }
    return false;
  };
  return changed(before.rows, after.rows) || changed(before.columns, after.columns);
}

const callerKey = (caller: PacCaller) =>
  JSON.stringify([caller.kind, caller.botId, caller.threadId ?? caller.label]);

function readOsName(): string {
  try {
    const text = NodeFS.readFileSync("/etc/os-release", "utf8");
    const pretty = /^PRETTY_NAME="?([^"\n]+)"?/m.exec(text)?.[1];
    if (pretty) return pretty.replace(/ LTS$/, "");
  } catch {
    // not Linux
  }
  return `${NodeOS.type()} ${NodeOS.release()}`;
}

interface SnapshotOptions {
  maxWidth?: number;
  region?: FrameRegion;
  waitForChangeMs?: number;
}

/** Check observation parameters before any action in an input-and-capture call. */
export function snapshotOptions({
  maxWidth,
  region,
  waitForChangeMs,
}: {
  maxWidth?: unknown;
  region?: unknown;
  waitForChangeMs?: unknown;
}): SnapshotOptions {
  const result: SnapshotOptions = {};
  if (waitForChangeMs !== undefined) {
    if (
      typeof waitForChangeMs !== "number" ||
      !Number.isInteger(waitForChangeMs) ||
      waitForChangeMs < 1 ||
      waitForChangeMs > 1500
    )
      throw new PacHttpError(
        400,
        "invalid_argument",
        "waitForChangeMs 应为 1 到 1500 之间的整数。",
      );
    result.waitForChangeMs = waitForChangeMs;
  }
  if (maxWidth !== undefined) {
    if (
      typeof maxWidth !== "number" ||
      !Number.isInteger(maxWidth) ||
      maxWidth < 320 ||
      maxWidth > 3840
    )
      throw new PacHttpError(400, "invalid_argument", "截图宽度应为 320 到 3840 之间的整数。");
    result.maxWidth = maxWidth;
  }
  if (region !== undefined) {
    const valid = (value: unknown, min: number): value is number =>
      typeof value === "number" && Number.isFinite(value) && value >= min;
    if (
      !isRecord(region) ||
      Object.keys(region).some((key) => !["x", "y", "width", "height"].includes(key)) ||
      !valid(region.x, 0) ||
      !valid(region.y, 0) ||
      !valid(region.width, 1) ||
      !valid(region.height, 1)
    )
      throw new PacHttpError(400, "invalid_argument", "请提供有效的截屏区域。");
    result.region = { x: region.x, y: region.y, width: region.width, height: region.height };
  }
  return result;
}

export class ComputerService {
  readonly control = new DesktopControl();
  private bridge: DesktopBridge | undefined;
  private readonly screenSupport: ComputerServiceOptions["screenSupport"];
  private readonly ensureSession: (
    bridge: DesktopBridge,
    warmup?: boolean,
  ) => Promise<DesktopSessionInfo>;
  private activeOperations = 0;
  private readonly x11: X11Tools;
  private focusingBrowser:
    | { generation: number; existingOnly: boolean; done: Promise<void> }
    | undefined;
  private readonly connect: RfbConnect;
  private rfbGeneration = 0;
  private idleRfb: IdleRfb | undefined;
  private readonly log: PacLogger;
  readonly desktopId: string;
  private readonly dir: string;
  private readonly homeDir: string;
  private readonly applyGlobalOverrides: boolean;
  private readonly sharedSettings: (() => ComputerSettings) | undefined;
  private lastActivityAt = Date.now();
  private readonly inputDelayMs: number;
  private readonly clipboardPollMs: number;
  private current: ComputerSettings;
  private viewRevision = 0;
  // A null entry is explicitly invalidated. No entry preserves the legacy
  // direct input path for callers that have never needed an observation.
  private readonly seen = new Map<string, SeenView | null>();
  private readonly previewSeen = new Map<string, { generation: number; dialogOnly: boolean }>();
  private readonly controlTask: ComputerServiceOptions["controlTask"];
  private readonly handoffGeneration: (threadId: string) => number;
  private readonly activity: ComputerActivity[] = [];
  private readonly listeners = new Set<(event: ComputerEvent, connectionId?: string) => void>();
  private readonly os = readOsName();
  private lastScreen = { width: 0, height: 0 };
  private clipboardTimer: ReturnType<typeof setInterval> | undefined;
  private lastClipboard: string | undefined;
  private unsubscribeControl: () => void;

  constructor(options: ComputerServiceOptions) {
    this.log = options.log;
    this.bridge = options.bridge;
    this.screenSupport = options.screenSupport;
    this.ensureSession = options.ensureSession ?? ((bridge) => bridge.ensure());
    this.x11 = options.x11 ?? new X11Tools();
    this.connect = options.connect ?? ((socket) => RfbClient.connect(socket, 5000, false));
    this.inputDelayMs = options.inputDelayMs ?? 12;
    this.clipboardPollMs = options.clipboardPollMs ?? 1000;
    this.desktopId = options.desktopId ?? DEFAULT_COMPUTER_DESKTOP_ID;
    this.dir = options.storageDir ?? NodePath.join(options.dataDir, "computer");
    this.homeDir = options.homeDir ?? NodeOS.homedir();
    this.applyGlobalOverrides = options.applyGlobalOverrides ?? true;
    this.sharedSettings = options.sharedSettings;
    NodeFS.mkdirSync(NodePath.join(this.dir, "snapshots"), { recursive: true });
    this.current = this.loadSettings();
    if (this.applyGlobalOverrides) this.applyOverrides();
    const size = parseResolution(this.current.resolution)!;
    this.lastScreen = size;
    this.controlTask = options.controlTask;
    this.handoffGeneration = options.handoffGeneration ?? (() => 0);
    let generation = this.control.generation;
    this.unsubscribeControl = this.control.subscribe((control, only) => {
      const changed = generation !== control.generation;
      generation = control.generation;
      if (changed) {
        this.previewSeen.clear();
        this.dropRfb();
      }
      const task = this.controlTask?.(changed ? control : undefined);
      this.emit({ type: "control", control: task ? { ...control, task } : control }, only);
      this.syncClipboardWatch();
    });
  }

  close() {
    this.dropRfb();
    this.unsubscribeControl();
    if (this.clipboardTimer) clearInterval(this.clipboardTimer);
    this.listeners.clear();
  }

  attachBridge(bridge: DesktopBridge | undefined) {
    this.dropRfb();
    if (this.bridge !== bridge) this.invalidateViews();
    this.bridge = bridge;
  }

  get hasBridge() {
    return this.bridge !== undefined;
  }

  private settingsFile() {
    return NodePath.join(this.dir, "settings.json");
  }

  private loadSettings(): ComputerSettings {
    try {
      const raw = JSON.parse(NodeFS.readFileSync(this.settingsFile(), "utf8")) as unknown;
      if (isRecord(raw)) return this.validate(raw, DEFAULT_SETTINGS);
    } catch {
      // first start
    }
    return { ...DEFAULT_SETTINGS };
  }

  private validate(input: Record<string, unknown>, base: ComputerSettings): ComputerSettings {
    const next = { ...base };
    if (input.resolution !== undefined) {
      if (typeof input.resolution !== "string" || !parseResolution(input.resolution)) {
        throw new PacHttpError(
          400,
          "invalid_argument",
          PacHttpError.text`resolution must look like 1920x1080 (common: ${COMPUTER_RESOLUTIONS.join(", ")}).`,
        );
      }
      next.resolution = input.resolution;
    }
    if (input.chrome !== undefined) {
      if (input.chrome !== "testing" && input.chrome !== "stable") {
        throw new PacHttpError(400, "invalid_argument", "chrome must be testing or stable.");
      }
      next.chrome = input.chrome;
    }
    if (input.homePage !== undefined) {
      const page = typeof input.homePage === "string" ? parseHomePage(input.homePage) : undefined;
      if (page === undefined) {
        throw new PacHttpError(400, "invalid_argument", "homePage must be a web address.");
      }
      next.homePage = page;
    }
    if (input.downloadDir !== undefined) {
      const dir =
        typeof input.downloadDir === "string" ? parseDownloadDir(input.downloadDir) : undefined;
      if (dir === undefined) {
        throw new PacHttpError(
          400,
          "invalid_argument",
          "downloadDir must be a folder inside the home folder.",
        );
      }
      next.downloadDir = dir;
    }
    if (input.separateLoginBots !== undefined) {
      const bots = input.separateLoginBots;
      if (
        !Array.isArray(bots) ||
        bots.length > 500 ||
        !bots.every((id): id is string => typeof id === "string" && /^[\w.-]{1,80}$/.test(id))
      ) {
        throw new PacHttpError(400, "invalid_argument", "separateLoginBots must list Bot ids.");
      }
      next.separateLoginBots = [...new Set(bots)];
    }
    return next;
  }

  touch() {
    this.lastActivityAt = Date.now();
  }

  get lastActiveAt(): number {
    return this.lastActivityAt;
  }

  get viewerCount(): number {
    return this.control.state().viewers;
  }

  /** An operation is running or a person holds the input. */
  get busy(): boolean {
    return this.activeOperations > 0 || this.control.controller !== null;
  }

  get inUse(): boolean {
    return this.busy || this.viewerCount > 0;
  }

  async whileActive<A>(run: () => Promise<A>): Promise<A> {
    this.activeOperations++;
    try {
      return await run();
    } finally {
      this.activeOperations--;
      this.touch();
    }
  }

  private effectiveSettings(): ComputerSettings {
    return this.sharedSettings ? this.sharedSettings() : this.current;
  }

  private applyOverrides() {
    if (!this.applyGlobalOverrides) return;
    const size = parseResolution(this.current.resolution) ?? { width: 1920, height: 1080 };
    const stable = this.current.chrome === "stable" ? findStableChrome() : undefined;
    setDesktopOverrides({
      ...size,
      ...(stable ? { chromeExecutable: stable } : {}),
      homePage: this.current.homePage,
      downloadDir: NodePath.join(this.homeDir, this.current.downloadDir),
    });
  }

  settings(): ComputerSettings & { stableChromeInstalled: boolean } {
    return { ...this.current, stableChromeInstalled: findStableChrome() !== undefined };
  }

  /** Saves settings. Resolution and Chrome take effect when the Agent 电脑 restarts. */
  updateSettings(
    input: Record<string, unknown>,
  ): ComputerSettings & { restartNeeded: boolean; stableChromeInstalled: boolean } {
    const next = this.validate(input, this.current);
    const restartNeeded =
      next.resolution !== this.current.resolution ||
      next.chrome !== this.current.chrome ||
      next.homePage !== this.current.homePage ||
      next.downloadDir !== this.current.downloadDir;
    this.current = next;
    NodeFS.writeFileSync(this.settingsFile(), `${JSON.stringify(next, null, 2)}\n`);
    this.applyOverrides();
    return { ...this.settings(), restartNeeded };
  }

  private requireBridge(): DesktopBridge {
    if (!this.bridge) {
      throw new PacHttpError(
        503,
        "computer_unavailable",
        "The Agent 电脑 is not available on this runtime (no server desktop).",
      );
    }
    return this.bridge;
  }

  controlState() {
    const task = this.controlTask?.();
    return { ...this.control.state(), ...(task ? { task } : {}) };
  }

  async status(): Promise<ComputerStatus> {
    const bridge = this.bridge;
    const support = bridge && this.screenSupport?.().catch(() => null);
    const state: BridgeStatus = bridge
      ? await bridge
          .status()
          .catch((error: unknown) => ({ state: "failed" as const, message: errorText(error) }))
      : { state: "unsupported", message: "这台云电脑的运行时没有虚拟桌面。" };
    const egress = bridge?.egress ? await bridge.egress().catch(() => undefined) : undefined;
    const stream = await support;
    const settings = this.effectiveSettings();
    return {
      desktopId: this.desktopId,
      state: state.state,
      ...(state.phase ? { phase: state.phase } : {}),
      ...(state.message ? { message: state.message } : {}),
      ...(state.setupCommand ? { setupCommand: state.setupCommand } : {}),
      os: this.os,
      screen:
        this.lastScreen.width > 0
          ? this.lastScreen
          : (parseResolution(settings.resolution) ?? { width: 0, height: 0 }),
      control: this.controlState(),
      settings: { ...settings },
      ...(stream ? { stream } : {}),
      ...(egress ? { egress } : {}),
    };
  }

  async start(warmup = false): Promise<ComputerStatus> {
    try {
      await this.session(warmup);
    } catch (error) {
      if (!(error instanceof PacHttpError) || error.code !== "computer_starting") throw error;
    }
    const status = await this.status();
    this.emit({ type: "status", status });
    return status;
  }

  async restart(): Promise<ComputerStatus> {
    this.dropRfb();
    await this.requireBridge().restart();
    this.invalidateViews();
    const status = await this.status();
    this.emit({ type: "status", status });
    return status;
  }

  async session(warmup = false): Promise<DesktopSessionInfo> {
    if (!warmup) this.touch();
    return this.ensureSession(this.requireBridge(), warmup);
  }

  /** `phase` tells the windows still open on this desktop why it stopped. */
  async sleep(phase?: string): Promise<void> {
    if (!this.bridge) return;
    this.dropRfb();
    if (this.bridge.stop) await this.bridge.stop();
    else await this.bridge.restart();
    this.invalidateViews();
    const status = await this.status();
    this.emit({ type: "status", status: phase ? { ...status, phase } : status });
  }

  subscribe(listener: (event: ComputerEvent, connectionId?: string) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** `only`: deliver to one viewer connection (the clipboard goes to the controller only). */
  private emit(event: ComputerEvent, only?: string) {
    for (const listener of this.listeners) {
      try {
        listener(event, only);
      } catch {
        // ignore broken listeners
      }
    }
  }

  /** SSE for one viewer. The open stream is the viewer's presence (7.6 你掉线了). */
  eventStream(
    viewerId: string,
    signal?: AbortSignal,
    activity?: { after: string | null },
    sessionId?: string,
  ): ReadableStream<Uint8Array> {
    const encoder = new TextEncoder();
    const connectionId = randomId(9);
    let unsubscribe: (() => void) | undefined;
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    let closed = false;
    const cleanup = () => {
      if (closed) return;
      closed = true;
      unsubscribe?.();
      if (heartbeat) clearInterval(heartbeat);
      this.control.disconnect(connectionId);
      if (!this.viewerCount) this.touch();
    };
    return new ReadableStream<Uint8Array>({
      start: async (controller) => {
        let sentStatus = false;
        const write = (text: string) => {
          try {
            controller.enqueue(encoder.encode(text));
          } catch {
            cleanup();
          }
        };
        const forConnection = (control: ComputerControlState) => ({
          ...control,
          canControl: this.control.canControl(viewerId, connectionId, control.generation),
        });
        const send = (event: ComputerEvent, only?: string) => {
          if (only !== undefined && only !== connectionId) return;
          if (event.type === "control") {
            event = { type: "control", control: forConnection(event.control) };
          } else if (event.type === "status") {
            sentStatus = true;
            event = {
              type: "status",
              status: { ...event.status, control: forConnection(event.status.control) },
            };
          }
          // Only server-generated activity ids may advance the reconnect cursor.
          let prefix = "";
          if (activity && event.type === "activity") prefix = `id: ${event.item.id}\n`;
          if (activity && event.type === "hello")
            prefix = `id: ${this.activity.at(-1)?.id ?? ""}\n`;
          write(`${prefix}data: ${JSON.stringify(event)}\n\n`);
        };
        write("retry: 2000\n\n");
        // Snapshot and subscribe without awaiting anything. A concurrent record will land
        // in the snapshot or the live stream, never in a gap during the status probe.
        const index = activity ? this.activity.findIndex((item) => item.id === activity.after) : -1;
        send({
          type: "hello",
          connectionId,
          viewerId,
          ...(activity
            ? { activity: { reset: index < 0, items: this.activity.slice(index + 1) } }
            : {}),
        });
        unsubscribe = this.subscribe(send);
        this.touch();
        this.control.connect(viewerId, connectionId, sessionId);
        const abort = () => {
          cleanup();
          try {
            controller.close();
          } catch {
            // already closed
          }
        };
        if (signal?.aborted) return abort();
        signal?.addEventListener("abort", abort, { once: true });
        const status = await this.status();
        if (closed) return;
        // A concurrent start may have broadcast a newer status while the probe was running.
        if (!sentStatus) send({ type: "status", status });
        if (!activity) {
          for (const item of this.activity.slice(-30)) send({ type: "activity", item });
        }
        heartbeat = setInterval(() => write(": ping\n\n"), 15_000);
        heartbeat.unref?.();
      },
      cancel: () => cleanup(),
    });
  }

  private syncClipboardWatch() {
    const holder = this.control.state().controller;
    if (holder === null) {
      if (this.clipboardTimer) clearInterval(this.clipboardTimer);
      this.clipboardTimer = undefined;
      this.lastClipboard = undefined;
      return;
    }
    if (this.clipboardTimer || !this.bridge) return;
    this.clipboardTimer = setInterval(() => void this.pollClipboard(), this.clipboardPollMs);
    this.clipboardTimer.unref?.();
  }

  private polling = false;
  private async pollClipboard() {
    if (this.polling || !this.bridge) return;
    this.polling = true;
    try {
      const status = await this.bridge.status();
      if (status.state !== "running") return;
      const session = await this.session();
      const text = await this.x11.getClipboard(session);
      if (this.lastClipboard === undefined) {
        this.lastClipboard = text;
        return;
      }
      if (text !== this.lastClipboard) {
        this.lastClipboard = text;
        // 7.4: copied text goes to the controller's own clipboard; view-only viewers get nothing.
        const connection = this.control.holderConnection();
        if (connection) this.emit({ type: "clipboard", text }, connection);
      }
    } catch {
      // xclip missing or desktop restarting: try again next tick
    } finally {
      this.polling = false;
    }
  }

  /** Viewer pastes: only the viewer in control may write the Agent 电脑's clipboard. */
  async viewerSetClipboard(viewerId: string, text: string): Promise<void> {
    if (this.control.controller !== viewerId) {
      throw new PacHttpError(403, "not_in_control", "只有控制 Agent 电脑的人可以粘贴。");
    }
    const session = await this.session();
    await this.x11.setClipboard(session, text);
    this.lastClipboard = text;
  }

  async viewerGetClipboard(viewerId: string): Promise<string> {
    if (this.control.controller !== viewerId) {
      throw new PacHttpError(403, "not_in_control", "只有控制 Agent 电脑的人可以读取剪贴板。");
    }
    return this.x11.getClipboard(await this.session());
  }

  activityList(): ComputerActivity[] {
    return [...this.activity];
  }

  record(tool: string, summary: string, status: ComputerActivity["status"], caller: PacCaller) {
    const item: ComputerActivity = {
      id: randomId(8),
      at: nowIso(),
      tool,
      summary,
      status,
      ...(caller.threadId ? { threadId: caller.threadId } : {}),
      ...(caller.botId ? { botId: caller.botId } : {}),
    };
    this.activity.push(item);
    if (this.activity.length > 200) this.activity.splice(0, this.activity.length - 200);
    this.emit({ type: "activity", item });
  }

  /** Runs an agent tool and records it in the activity list. */
  async tracked<A>(
    tool: string,
    summary: string,
    caller: PacCaller,
    run: () => Promise<A>,
  ): Promise<A> {
    try {
      const value = await this.whileActive(run);
      this.record(tool, summary, "ok", caller);
      return value;
    } catch (error) {
      const denied = error instanceof ControlChangedError;
      this.record(tool, summary, denied ? "denied" : "error", caller);
      throw error;
    }
  }

  private dropRfb() {
    this.rfbGeneration++;
    const idle = this.idleRfb;
    if (!idle) return;
    this.idleRfb = undefined;
    clearTimeout(idle.timer);
    void idle.rfb.close().catch(() => undefined);
  }

  /** x11vnc idles between clients. Keep one socket warm, never a frame or an input lease. */
  private async acquireRfb(caller: PacCaller, session: DesktopSessionInfo) {
    const { socket } = session;
    const key = callerKey(caller);
    const idle = this.idleRfb;
    let cached: IdleRfb | undefined;
    if (idle && idle.caller === key && idle.socket === socket && idle.rfb.reusable) {
      this.idleRfb = undefined;
      clearTimeout(idle.timer);
      cached = idle;
    } else if (idle) {
      this.dropRfb();
    }
    const generation = this.rfbGeneration;
    const rfb = cached?.rfb ?? (await this.connect(socket));
    return {
      rfb,
      paint: cached?.paint,
      release: async (success: boolean, paint?: PendingPaint) => {
        if (
          !success ||
          !rfb.reusable ||
          this.idleRfb ||
          generation !== this.rfbGeneration ||
          this.control.controller !== null
        ) {
          return rfb.close();
        }
        const timer = setTimeout(() => this.dropRfb(), RFB_IDLE_MS);
        timer.unref?.();
        this.idleRfb = { rfb, timer, socket, caller: key, paint };
      },
    };
  }

  async snapshot(caller: PacCaller, options: SnapshotOptions = {}) {
    try {
      const frame = await this.captureFrame(caller, options);
      const path = NodePath.join(this.dir, "snapshots", `${Date.now()}-${randomId(4)}.png`);
      NodeFS.writeFileSync(path, frame.png);
      this.pruneSnapshots();
      return { ...frame, path };
    } catch (cause) {
      this.requireNewView(caller);
      throw cause;
    }
  }

  /** Capture for a live view without writing the viewer's screen history to disk. */
  async captureFrame(
    caller: PacCaller,
    options: SnapshotOptions & { afterBrowserLaunch?: boolean } = {},
  ) {
    const { region: rect, maxWidth = 1280, waitForChangeMs } = snapshotOptions(options);
    const session = await this.session();
    checkAgentScreenDispatch();
    const { rfb, release, paint } = await this.acquireRfb(caller, session);
    const region = rect ? clampRegion(rfb, rect) : undefined;
    const capture = async () => {
      const raw = await rfb.capture(undefined, region);
      // Bridges that only return full frames must also compare the requested
      // crop, so an animation outside that area cannot end a repaint wait.
      return region && (raw.width !== region.width || raw.height !== region.height)
        ? crop(raw, region)
        : raw;
    };
    let frame: Framebuffer;
    let sample: PaintSample | undefined;
    let complete = false;
    const generation = this.control.generation;
    const handoffGeneration = caller.threadId ? this.handoffGeneration(caller.threadId) : 0;
    const revision = this.viewRevision;
    try {
      // A reused socket can answer before the X server repaints. Wait only for
      // the remaining paint interval, outside the input lease so takeover is immediate.
      const presented = paint?.browser && (await paint.browser);
      const remaining = (paint?.at ?? 0) - performance.now();
      // After Chrome confirms paint, the same Xtigervnc crop can be checked
      // immediately against its prior pixels. New crops and Xvfb still need time.
      const prior = paint?.before?.region;
      const ready =
        presented &&
        !paint.burst &&
        session.displayBackend === "Xtigervnc" &&
        region &&
        prior &&
        region.x === prior.x &&
        region.y === prior.y &&
        region.width === prior.width &&
        region.height === prior.height;
      // Chrome's paint acknowledgement precedes the copy into x11vnc's
      // framebuffer. Allow two polling intervals from that acknowledgement.
      const copyMs = presented && session.displayBackend === "Xvfb" ? 2 * XVFB_POLL_MS : 0;
      const settleMs = ready ? 0 : Math.max(copyMs, remaining + (region && paint ? 16 : 0));
      if (settleMs > 0) await sleep(settleMs);
      const current = () =>
        generation === this.control.generation &&
        revision === this.viewRevision &&
        (!caller.threadId || handoffGeneration === this.handoffGeneration(caller.threadId));
      checkAgentScreenDispatch();
      const started = performance.now();
      frame = await capture();
      const readMs = performance.now() - started;
      // CDP confirms Chromium's paint, but the X11 compositor may still be showing
      // the previous tab. Take pending damage on this same frame. A title bar or
      // pointer update can precede the page, so bound both the wait and the count.
      if (options.afterBrowserLaunch && session.displayBackend === "Xtigervnc" && rfb.refresh) {
        const until = performance.now() + 180;
        for (let n = 0; n < 4 && rfb.reusable && current(); n++) {
          const left = until - performance.now();
          if (left <= 0) break;
          checkAgentScreenDispatch();
          frame = await rfb.refresh(frame, region, left);
        }
      }
      // Chromium can still be painting a long run of keys. Check for a stable
      // image before encoding it. Bound the work even if the screen is animated.
      if (paint?.burst && remaining > -100) {
        for (let attempt = 0; attempt < 2; attempt++) {
          await sleep(32);
          if (!current()) break;
          checkAgentScreenDispatch();
          const next = await capture();
          const unchanged = Buffer.compare(frame.rgba, next.rgba) === 0;
          frame = next;
          if (unchanged) break;
        }
      } else if (copyMs > 0 && readMs >= 3 * XVFB_POLL_MS && rfb.reusable && current()) {
        // A delayed Xvfb read can still contain the click preceding the edit.
        // Recheck once on this connection without sending any more input.
        checkAgentScreenDispatch();
        frame = await capture();
      }
      if (rfb.reusable && this.inputDelayMs > 0 && caller.kind !== "user") {
        sample = samplePaint(frame, region);
        if (
          paint?.before &&
          (waitForChangeMs !== undefined || (!paint.burst && remaining > -100))
        ) {
          // No fixed sleep when the new view is already visible. Only patch
          // the frame obtained above, never a previous call's observation.
          const refresh = session.displayBackend === "Xtigervnc" && rfb.refresh;
          // Under load a second full read can queue behind the same stale
          // image. Substitute one update for that read only on a slow, identical
          // click. Silent updates retire the socket, so keep ordinary edits warm.
          const slowClick =
            waitForChangeMs === undefined &&
            refresh &&
            paint.click &&
            readMs >= 32 &&
            sample.full === paint.before.full;
          const budget = waitForChangeMs ?? (slowClick ? Math.min(240, 32 + 2 * readMs) : 64);
          const until = performance.now() + budget;
          for (let attempt = 0; attempt < 8 && current() && rfb.reusable; attempt++) {
            if (hasRepainted(paint.before, sample)) break;
            const left = until - performance.now();
            if (left <= 0) break;
            if (refresh && (waitForChangeMs !== undefined || slowClick)) {
              checkAgentScreenDispatch();
              frame = await refresh.call(rfb, frame, region, left);
            } else {
              if (attempt && waitForChangeMs === undefined) break;
              await sleep(Math.min(left, 32 * 2 ** attempt));
              if (!current()) break;
              checkAgentScreenDispatch();
              frame = await capture();
            }
            sample = samplePaint(frame, region);
            if (slowClick) break;
          }
        }
      }
      checkAgentScreenDispatch();
      complete = true;
    } finally {
      await release(complete);
    }
    this.lastScreen = { width: rfb.width, height: rfb.height };
    const scaled = downscale(frame, maxWidth);
    const scale = frame.width / scaled.width;
    const png = encodePng(scaled);
    this.seen.set(callerKey(caller), {
      socket: session.socket,
      screen: this.lastScreen,
      image: { width: scaled.width, height: scaled.height },
      imageCrc: NodeZlib.crc32(png),
      sample,
      generation,
      handoffGeneration,
      revision,
      scale,
      offsetX: region?.x ?? 0,
      offsetY: region?.y ?? 0,
    });
    return {
      width: scaled.width,
      height: scaled.height,
      screen: { ...this.lastScreen },
      scale,
      ...(region ? { region } : {}),
      generation,
      controller: this.control.controller,
      note:
        "Use this image's pixels for mouse coordinates. " +
        (this.control.controller
          ? "A person controls the Agent 电脑 now; input is refused until they give it back."
          : ""),
      png,
    };
  }

  private pruneSnapshots() {
    const dir = NodePath.join(this.dir, "snapshots");
    try {
      const files = NodeFS.readdirSync(dir)
        .filter((name) => name.endsWith(".png"))
        .sort();
      for (const name of files.slice(0, Math.max(0, files.length - SNAPSHOT_KEEP)))
        NodeFS.rmSync(NodePath.join(dir, name), { force: true });
    } catch {
      // best effort
    }
  }

  /** Invalidate other threads' snapshots, including frames captured during a partial or failed action. */
  async withDesktopChange<T>(caller: PacCaller, run: () => Promise<T>): Promise<T> {
    const advance = () => {
      const own = this.seen.get(callerKey(caller));
      if (own?.revision === this.viewRevision) own.revision++;
      this.viewRevision++;
    };
    advance();
    try {
      return await run();
    } finally {
      advance();
    }
  }

  private requireNewView(caller: PacCaller) {
    const key = callerKey(caller);
    const seen = this.seen.get(key);
    if (seen) seen.consumed = true;
    else this.seen.set(key, null);
  }

  private invalidateViews() {
    // Forget the old display's coordinates without treating the next input
    // from a previous observer as a first, unobserved direct call.
    this.viewRevision++;
    for (const key of this.seen.keys()) this.seen.set(key, null);
  }

  private assertFreshView(caller: PacCaller, seen: SeenView | null | undefined) {
    if (this.control.controller !== null)
      throw new ControlChangedError("human_control", HUMAN_CONTROL_MESSAGE);
    if (
      (seen?.generation ?? 0) !== this.control.generation ||
      (caller.threadId &&
        (seen?.handoffGeneration ?? 0) !== this.handoffGeneration(caller.threadId))
    ) {
      throw new ControlChangedError("control_changed", CONTROL_CHANGED_MESSAGE);
    }
    if (seen && seen.revision !== this.viewRevision) {
      throw new PacHttpError(
        409,
        "snapshot_required",
        "桌面已被其他操作更改。请重新截图后再继续。",
      );
    }
  }

  private assertTaskRunning() {
    if (this.controlTask?.()?.paused) {
      throw new PacHttpError(409, "draft_paused", "用户选择仅保留草稿，请等待用户明确要求继续。", {
        nextAction: "wait_for_user",
      });
    }
  }

  async preview<T>(
    threadId: string,
    action: () => Promise<T>,
    access: "read" | "write" | "interrupt" | undefined,
    operation: string | undefined,
    tabId?: string,
  ): Promise<T> {
    const generation = this.control.generation;
    const handoffGeneration = this.handoffGeneration(threadId);
    const needsObservation = generation > 0 || handoffGeneration > 0;
    const key = JSON.stringify([threadId, tabId]);
    if (access === "read") {
      const result = await action();
      // A modal prevents preview_snapshot. Observing it in preview_status only permits answering it.
      const dialogOnly = operation === "status" && isRecord(result) && Boolean(result.dialog);
      if (
        needsObservation &&
        (operation === "snapshot" || dialogOnly) &&
        this.control.generation === generation &&
        !this.control.controller &&
        this.handoffGeneration(threadId) === handoffGeneration
      ) {
        const observedTab =
          isRecord(result) && typeof result.tabId === "string" ? result.tabId : tabId;
        this.previewSeen.set(JSON.stringify([threadId, observedTab]), {
          generation: handoffGeneration,
          dialogOnly,
        });
      }
      return result;
    }
    return this.control.agent(() => {
      this.assertTaskRunning();
      const seen = this.previewSeen.get(key);
      if (
        this.handoffGeneration(threadId) !== handoffGeneration ||
        (needsObservation &&
          !(operation === "open" && tabId === undefined) &&
          (seen?.generation !== handoffGeneration || (seen.dialogOnly && operation !== "dialog")))
      ) {
        throw new ControlChangedError(
          "control_changed",
          "控制权已变更，请先用 preview_snapshot 重新观察当前标签页。若有弹窗，请先用 preview_status 核对。",
        );
      }
      if (operation === "close" || operation === "dialog") this.previewSeen.delete(key);
      return this.withDesktopChange({ kind: "thread", threadId }, action);
    }, access === "interrupt");
  }

  private assertAgentControl(lease: { isCurrent(): boolean }) {
    if (!lease.isCurrent())
      throw new ControlChangedError("control_changed", CONTROL_CHANGED_MESSAGE);
    this.assertTaskRunning();
    checkAgentScreenDispatch();
  }

  private async agentChange<T>(
    caller: PacCaller,
    run: (
      session: DesktopSessionInfo,
      lease: { generation: number; isCurrent(): boolean },
    ) => Promise<T>,
  ): Promise<T> {
    const seen = this.seen.get(callerKey(caller));
    this.assertFreshView(caller, seen);
    const session = await this.session();
    return this.control.agent((lease) => {
      checkAgentScreenDispatch();
      this.assertFreshView(caller, seen);
      if (seen && seen.socket !== session.socket) {
        this.requireNewView(caller);
        throw new PacHttpError(409, "snapshot_required", "桌面已重启，请重新截图。");
      }
      this.assertTaskRunning();
      return this.withDesktopChange(caller, () => run(session, lease));
    });
  }

  async inputAndSnapshot(caller: PacCaller, actions: InputAction[], options: SnapshotOptions = {}) {
    const next = snapshotOptions(options);
    const key = callerKey(caller);
    const previous = this.seen.get(key);
    const input = await this.input(caller, actions, "snapshot", true);
    try {
      const shot = await this.snapshot(caller, next);
      // Advisory only. An identical picture cannot tell us whether an
      // application handled the click. Do not give the model a reason to replay it.
      const current = this.seen.get(key);
      if (
        previous &&
        current &&
        previous.imageCrc === current.imageCrc &&
        previous.scale === current.scale &&
        previous.offsetX === current.offsetX &&
        previous.offsetY === current.offsetY
      ) {
        return {
          input,
          ...shot,
          unchanged: true,
          note:
            shot.note +
            "No visible change. Do not replay the input. Use pac_computer_use({}) to check again if needed.",
        };
      }
      return { input, ...shot };
    } catch (cause) {
      // captureFrame may have succeeded before persisting the PNG failed.
      this.requireNewView(caller);
      throw new PacHttpError(
        502,
        "snapshot_after_input_failed",
        "Your input was applied. Call pac_computer_use with {} to check the result before sending more actions.",
        { input, reason: cause instanceof Error ? cause.message : String(cause) },
      );
    }
  }

  async input(
    caller: PacCaller,
    actions: InputAction[],
    space: "snapshot" | "screen" = "snapshot",
    requireSnapshot = false,
  ) {
    if (!Array.isArray(actions) || actions.length === 0)
      throw new PacHttpError(400, "invalid_argument", "actions must be a non-empty list.");
    if (actions.length > MAX_ACTIONS)
      throw new PacHttpError(
        400,
        "invalid_argument",
        PacHttpError.text`At most ${MAX_ACTIONS} actions per call.`,
      );
    const key = callerKey(caller);
    const seen = this.seen.get(key);
    const checkInputView = () => {
      if (
        seen === null ||
        seen?.consumed ||
        (requireSnapshot && !seen) ||
        this.seen.get(key) !== seen
      )
        throw new PacHttpError(
          409,
          "snapshot_required",
          "Call pac_computer_use with {} to see the desktop first.",
        );
    };
    this.assertFreshView(caller, seen);
    checkInputView();
    const bounds = space === "snapshot" ? seen?.image : seen?.screen;
    for (const action of actions) validateAction(action, bounds, space);
    const toScreen = (point: Point): Point =>
      space === "snapshot" && seen
        ? { x: seen.offsetX + point.x * seen.scale, y: seen.offsetY + point.y * seen.scale }
        : point;
    return this.agentChange(caller, async (session, lease) => {
      // A launch, focus change or previous input may have invalidated the
      // observation while this call waited its turn. Raw coordinates only change
      // which bounds apply, never whether an invalidated image is usable.
      checkInputView();
      if (requireSnapshot && seen) seen.consumed = true;
      const { rfb, release } = await this.acquireRfb(caller, session);
      const held = new Set<number>();
      let buttons = 0;
      let at: Point = toScreen({ x: 0, y: 0 });
      let done = 0;
      let started = false;
      let paint: PendingPaint | undefined;
      let nextSelectionCheck = 0;
      const checkControl = (beforeAction = false) => {
        if (!lease.isCurrent()) {
          throw new ControlChangedError("control_changed", CONTROL_CHANGED_MESSAGE, done);
        }
        this.assertFreshView(caller, seen);
        // Re-read the active turn before each step and during long key runs.
        // Avoid a database query for every pointer move or character.
        if (beforeAction || performance.now() >= nextSelectionCheck) {
          checkAgentScreenDispatch();
          nextSelectionCheck = performance.now() + 100;
        }
        if (seen && (seen.screen.width !== rfb.width || seen.screen.height !== rfb.height)) {
          throw new PacHttpError(409, "snapshot_required", "屏幕尺寸已变更，请重新截图。");
        }
      };
      const pause = async (ms = this.inputDelayMs) => {
        await sleep(ms);
        checkControl();
      };
      const keyDown = (keysym: number) => {
        rfb.key(keysym, true);
        held.add(keysym);
      };
      const keyUp = (keysym: number) => {
        rfb.key(keysym, false);
        held.delete(keysym);
      };
      const move = async (point: Point, delayMs = this.inputDelayMs) => {
        at = point;
        rfb.pointer(point.x, point.y, buttons);
        if (caller.kind !== "user") {
          this.emit({
            type: "pointer",
            generation: lease.generation,
            x: pointerPixel(point.x, rfb.width) / rfb.width,
            y: pointerPixel(point.y, rfb.height) / rfb.height,
          });
        }
        await pause(delayMs);
      };
      const buttonBit = (name: string | undefined) =>
        name === "right" ? BUTTON.right : name === "middle" ? BUTTON.middle : BUTTON.left;
      try {
        if (!bounds) for (const action of actions) validateAction(action, rfb, "screen");
        started = true;
        for (const action of actions) {
          // 7.6: stop between steps when someone takes over; what is pressed gets released below.
          checkControl(true);
          let inserted: Awaited<ReturnType<typeof insertChromeText>> = false;
          switch (action.type) {
            case "move":
              await move(toScreen(action));
              break;
            case "click": {
              const modifiers = (action.modifiers ?? []).flatMap((name) => parseCombo(name));
              const interval = Math.min(this.inputDelayMs, 4);
              await move(toScreen(action), interval);
              for (const keysym of modifiers) keyDown(keysym);
              const bit = buttonBit(action.button);
              for (let index = 0; index < Math.min(Math.max(action.count ?? 1, 1), 3); index++) {
                buttons |= bit;
                rfb.pointer(at.x, at.y, buttons);
                await pause(interval);
                buttons &= ~bit;
                rfb.pointer(at.x, at.y, buttons);
                await pause();
              }
              for (const keysym of [...modifiers].reverse()) keyUp(keysym);
              break;
            }
            case "drag": {
              const bit = buttonBit(action.button);
              const from = toScreen(action);
              const to = toScreen({ x: action.toX, y: action.toY });
              await move(from);
              buttons |= bit;
              rfb.pointer(from.x, from.y, buttons);
              await pause();
              const steps = 12;
              for (let step = 1; step <= steps; step++) {
                await move({
                  x: from.x + ((to.x - from.x) * step) / steps,
                  y: from.y + ((to.y - from.y) * step) / steps,
                });
              }
              buttons &= ~bit;
              rfb.pointer(to.x, to.y, buttons);
              await pause();
              break;
            }
            case "mouse_down":
            case "mouse_up": {
              if (action.x !== undefined && action.y !== undefined)
                await move(toScreen({ x: action.x, y: action.y }));
              const bit = buttonBit(action.button);
              buttons = action.type === "mouse_down" ? buttons | bit : buttons & ~bit;
              rfb.pointer(at.x, at.y, buttons);
              await pause();
              break;
            }
            case "scroll": {
              await move(toScreen(action));
              const bit =
                action.direction === "up"
                  ? BUTTON.wheelUp
                  : action.direction === "down"
                    ? BUTTON.wheelDown
                    : action.direction === "left"
                      ? BUTTON.wheelLeft
                      : BUTTON.wheelRight;
              for (let index = 0; index < Math.min(Math.max(action.amount ?? 3, 1), 30); index++) {
                rfb.pointer(at.x, at.y, buttons | bit);
                rfb.pointer(at.x, at.y, buttons);
                await pause();
              }
              break;
            }
            case "type": {
              // Preserve key semantics for Tab, Enter and shortcuts. For a text
              // field avoid per-character X11 keymap changes and round trips.
              if (
                (action.text.length >= TEXT_BURST || /[^\x00-\x7f]/u.test(action.text)) &&
                !/[\x00-\x1f\x7f]/u.test(action.text)
              ) {
                inserted = await insertChromeText(
                  this.bridge,
                  session,
                  this.x11,
                  action.text,
                  () => checkControl(true),
                  requireSnapshot && done === actions.length - 1,
                );
                checkControl();
                if (inserted) break;
              }
              let pending = 0;
              for (const char of action.text) {
                if (char === "\r") continue;
                const keysym = charKeysym(char);
                const control = char === "\n" || char === "\t" || char === "\b";
                if (control && pending > 0) await pause();
                keyDown(keysym);
                keyUp(keysym);
                // Keep key pairs together. Yield between small runs and around focus changes.
                pending++;
                if (control || pending === TEXT_BURST) {
                  await pause();
                  pending = 0;
                }
              }
              if (pending > 0) await pause();
              break;
            }
            case "key": {
              const combo = parseCombo(action.keys);
              for (let index = 0; index < Math.min(Math.max(action.repeat ?? 1, 1), 50); index++) {
                for (const keysym of combo) keyDown(keysym);
                await pause();
                for (const keysym of [...combo].reverse()) keyUp(keysym);
                await pause();
              }
              break;
            }
            case "wait":
              await new Promise<void>((resolve) => {
                const timeout = setTimeout(finish, Math.min(action.ms, 5000));
                const unsubscribe = this.control.subscribe(() => {
                  if (!lease.isCurrent()) finish();
                });
                function finish() {
                  clearTimeout(timeout);
                  unsubscribe();
                  resolve();
                }
              });
              checkControl();
              break;
          }
          if (this.inputDelayMs > 0 && action.type !== "wait") {
            // Allow a compositor frame, a second for Xvfb polling, and extra
            // time for Chromium to process bursts of text. Explicit waits count.
            const frameMs = session.displayBackend === "Xvfb" || inserted ? 32 : 16;
            const burst = !inserted && action.type === "type" && action.text.length >= TEXT_BURST;
            const at = performance.now() + (burst ? 72 : frameMs);
            paint = {
              at: Math.max(at, paint?.at ?? 0),
              burst: burst || !!paint?.burst,
              click: action.type === "click",
              browser: inserted ? inserted.paint : undefined,
              before: requireSnapshot ? seen?.sample : undefined,
            };
          }
          done++;
        }
      } finally {
        // Never leave a key or button pressed (7.6 正在做的那一下).
        let released = false;
        try {
          for (const keysym of [...held].reverse()) rfb.key(keysym, false);
          if (held.size > 0) for (const keysym of MODIFIER_KEYSYMS) rfb.key(keysym, false);
          if (buttons !== 0) rfb.pointer(at.x, at.y, 0);
          released = true;
        } finally {
          const success = released && done === actions.length;
          if (started && !success) this.requireNewView(caller);
          await release(success, paint);
        }
      }
      return {
        ok: true,
        actions: done,
        pointer: { x: Math.round(at.x), y: Math.round(at.y) },
        generation: lease.generation,
      };
    });
  }

  async windows() {
    const session = await this.session();
    return this.x11.windows(session);
  }

  async focus(caller: PacCaller, target: { id?: string; title?: string }) {
    return this.agentChange(caller, (session, lease) =>
      this.x11.focus(session, target, () => {
        this.assertAgentControl(lease);
        this.requireNewView(caller);
      }),
    );
  }

  async launchAndSnapshot(
    caller: PacCaller,
    program: string,
    args: string[],
    cwd: string | undefined,
    allowed: () => Promise<boolean>,
  ) {
    if (!(await allowed()))
      throw new PacHttpError(
        403,
        "snapshot_not_allowed",
        "未获直接截图权限，尚未启动。请先请求截图授权，或仅打开应用。",
      );
    const generation = this.control.generation;
    const handoff = caller.threadId ? this.handoffGeneration(caller.threadId) : 0;
    const launch = await this.launch(caller, program, args, cwd, true);
    const verify = async () => {
      if (
        !(await allowed()) ||
        this.control.generation !== generation ||
        (caller.threadId && this.handoffGeneration(caller.threadId) !== handoff)
      )
        return false;
      checkAgentScreenDispatch();
      return true;
    };
    try {
      if (await verify()) {
        const frame = await this.captureFrame(caller, {
          afterBrowserLaunch: "url" in launch && !launch.loading,
        });
        if (await verify()) {
          if ("loading" in launch && launch.loading) {
            this.requireNewView(caller);
            return {
              ...launch,
              ...frame,
              note: "The new page may still be loading. Call pac_computer_use({}) again before input. Do not relaunch.",
            };
          }
          return { ...launch, ...frame };
        }
      }
    } catch {
      // No automatic relaunch or fallback to another desktop.
    }
    this.requireNewView(caller);
    throw new PacHttpError(
      502,
      "snapshot_after_launch_failed",
      "应用已启动，未能确认画面。仅重新截图，不要重复启动。",
    );
  }

  async launch(
    caller: PacCaller,
    program: string,
    args: string[] = [],
    cwd?: string,
    observe = false,
  ) {
    const known: Record<string, string[]> = {
      terminal: ["xfce4-terminal", "x-terminal-emulator", "xterm"],
      files: ["nemo", "pcmanfm"],
    };
    const candidates = known[program.toLowerCase()];
    if (browserProgram(program)) {
      if (!this.bridge?.openUrl)
        throw new PacHttpError(
          501,
          "unsupported",
          "This runtime cannot open the Agent 电脑's Chrome.",
        );
      const url = args[0] ?? "about:blank";
      const opened = await this.agentChange(caller, async (_, lease) => {
        this.requireNewView(caller);
        return this.openUrl(url, () => this.assertAgentControl(lease));
      });
      const loading = observe && opened && !(await opened.waitForPaint().catch(() => false));
      return {
        ok: true,
        desktopId: this.desktopId,
        program: "chrome",
        url,
        ...(loading ? { loading: true } : {}),
      };
    }
    const command = candidates ? (candidates.find(onPath) ?? candidates[0]!) : program;
    return this.agentChange(caller, (session, lease) => {
      this.requireNewView(caller);
      return this.launchWindow(session, command, args, cwd, () => this.assertAgentControl(lease));
    });
  }

  async launchFile(caller: PacCaller, abs: string, openedBy: "user" | "agent") {
    return openedBy === "user"
      ? this.withDesktopChange(caller, async () =>
          this.launchWindow(await this.session(), "xdg-open", [abs]),
        )
      : this.agentChange(caller, (session, lease) => {
          this.requireNewView(caller);
          return this.launchWindow(session, "xdg-open", [abs], undefined, () =>
            this.assertAgentControl(lease),
          );
        });
  }

  private async launchWindow(
    session: DesktopSessionInfo,
    command: string,
    args: string[],
    cwd?: string,
    assertCurrent?: () => void,
  ) {
    const before = new Map((await this.x11.windows(session)).map((window) => [window.id, window]));
    assertCurrent?.();
    const pid = this.x11.launch(session, command, args, cwd);
    if (pid === undefined)
      throw new PacHttpError(400, "launch_failed", PacHttpError.text`Could not start ${command}.`);
    // Desktop apps can reuse an existing window for the requested document.
    for (let attempt = 0; attempt < 22; attempt++) {
      // Catch fast local opens on the first frames, back off for slow apps.
      await sleep(Math.min(250, 32 * 2 ** attempt));
      assertCurrent?.();
      const fresh = (await this.x11.windows(session)).filter((window) => {
        const previous = before.get(window.id);
        return (
          !previous || (window.active && (!previous.active || previous.title !== window.title))
        );
      });
      if (fresh.length > 0) return { ok: true, desktopId: this.desktopId, pid, windows: fresh };
    }
    throw new PacHttpError(
      502,
      "window_unconfirmed",
      "进程已启动，但在这台 Agent 电脑上未确认有窗口打开。请查看桌面后再报告结果。",
      { pid, desktopId: this.desktopId },
    );
  }

  private assertBrowserControl({
    viewerId,
    connectionId,
    expectedGeneration,
  }: ComputerFocusBrowserRequest) {
    if (
      this.desktopId !== DEFAULT_COMPUTER_DESKTOP_ID ||
      !this.control.canControl(viewerId, connectionId, expectedGeneration)
    )
      throw new ControlChangedError("control_changed", "请先接管这台 Agent 电脑。");
  }

  async browserWindow(session: DesktopSessionInfo) {
    const pid = this.requireBridge().browserPid?.();
    const target = pid && (await this.x11.browserWindow(session, pid));
    if (!target || !/^0x[0-9a-f]+$/i.test(target.id))
      throw new PacHttpError(503, "browser_unavailable", "Chrome window unavailable.");
    return { session, id: target.id };
  }

  async viewerFocusBrowser(request: ComputerFocusBrowserRequest) {
    const assertCurrent = () => this.assertBrowserControl(request);
    assertCurrent();
    const { expectedGeneration: generation, existingOnly = false } = request;
    if (
      this.focusingBrowser?.generation === generation &&
      this.focusingBrowser.existingOnly === existingOnly
    )
      return this.focusingBrowser.done;
    const done = this.withDesktopChange({ kind: "user" }, async () => {
      const bridge = this.requireBridge();
      const session = existingOnly ? bridge.running?.()?.session : await this.session();
      assertCurrent();
      if (!existingOnly) await bridge.ensureBrowser?.();
      // The desktop stream can be ready before Chrome restores its windows.
      for (let attempt = 0; session && attempt < 40; attempt++) {
        assertCurrent();
        const pid = bridge.browserPid?.();
        if (
          ((!existingOnly && !bridge.browserPid) || pid !== undefined) &&
          (await this.x11.focusBrowser(session, assertCurrent, pid))
        )
          return;
        if (existingOnly) break;
        if (attempt === 10) {
          assertCurrent();
          await bridge.restoreBrowserWindow?.(assertCurrent);
        }
        await sleep(200);
      }
      assertCurrent();
      throw new PacHttpError(503, "browser_unavailable", "这台 Agent 电脑的 Chrome 窗口尚未就绪。");
    });
    this.focusingBrowser = { generation, existingOnly, done };
    try {
      await done;
    } finally {
      if (this.focusingBrowser?.done === done) this.focusingBrowser = undefined;
    }
  }

  async viewerOpenSite(request: ComputerOpenSiteRequest) {
    const { origin } = request;
    const assertCurrent = () => this.assertBrowserControl(request);
    assertCurrent();
    const addresses = await NodeDns.promises
      .lookup(new URL(origin).hostname, { all: true })
      .catch(() => []);
    const local = new Set(
      Object.values(NodeOS.networkInterfaces())
        .flat()
        .map((entry) => entry?.address),
    );
    if (
      !addresses.length ||
      addresses.some(({ address }) => local.has(address) || !isPublicFaviconHost(address))
    )
      throw new PacHttpError(400, "invalid_argument", "请选择可访问的公网网站。");
    assertCurrent();
    await this.session();
    assertCurrent();
    await this.withDesktopChange({ kind: "user" }, () => this.openUrl(origin, assertCurrent));
  }

  async openUrl(url: string, assertCurrent?: () => void) {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new PacHttpError(400, "invalid_argument", "url must be a valid http(s) address.");
    }
    if (!["http:", "https:"].includes(parsed.protocol) && parsed.href !== "about:blank") {
      throw new PacHttpError(
        400,
        "invalid_argument",
        "Only http and https pages open in the Agent 电脑 (7.5).",
      );
    }
    if (parsed.username || parsed.password)
      throw new PacHttpError(
        400,
        "invalid_argument",
        "Addresses with a user name or password are refused.",
      );
    const bridge = this.requireBridge();
    if (!bridge.openUrl)
      throw new PacHttpError(
        501,
        "unsupported",
        "This runtime cannot open pages in the Agent 电脑.",
      );
    return bridge.openUrl(parsed.href, assertCurrent);
  }

  async agentGetClipboard() {
    return this.x11.getClipboard(await this.session());
  }

  async agentSetClipboard(caller: PacCaller, text: string) {
    return this.agentChange(caller, async (session) => {
      await this.x11.setClipboard(session, text);
      this.lastClipboard = text;
      return { ok: true, length: text.length };
    });
  }
}

function onPath(command: string): boolean {
  return (process.env.PATH ?? "")
    .split(":")
    .some((dir) => dir.length > 0 && NodeFS.existsSync(NodePath.join(dir, command)));
}

function validateAction(
  action: InputAction,
  image: SeenView["image"] | undefined,
  space: "snapshot" | "screen",
) {
  if (!isRecord(action) || typeof action.type !== "string")
    throw new PacHttpError(400, "invalid_argument", "Each action needs a type.");
  const number = (value: unknown, name: string) => {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
      throw new PacHttpError(
        400,
        "invalid_argument",
        PacHttpError.text`${action.type}.${name} must be a non-negative number.`,
      );
    }
    if (image && name !== "ms") {
      const bound = name === "x" || name === "toX" ? image.width : image.height;
      if (value > bound - 1)
        throw new PacHttpError(
          400,
          "invalid_argument",
          space === "screen" ? "坐标超出当前屏幕。" : "坐标超出上一张截图，请用图内的像素坐标。",
        );
    }
  };
  switch (action.type) {
    case "click":
    case "move":
    case "scroll":
      number(action.x, "x");
      number(action.y, "y");
      if (action.type === "scroll" && !["up", "down", "left", "right"].includes(action.direction)) {
        throw new PacHttpError(
          400,
          "invalid_argument",
          "scroll.direction must be up, down, left or right.",
        );
      }
      if (action.type === "click") {
        try {
          for (const name of action.modifiers ?? []) parseCombo(name);
        } catch (error) {
          throw new PacHttpError(400, "invalid_argument", errorText(error));
        }
      }
      break;
    case "drag":
      number(action.x, "x");
      number(action.y, "y");
      number(action.toX, "toX");
      number(action.toY, "toY");
      break;
    case "mouse_down":
    case "mouse_up":
      if ((action.x === undefined) !== (action.y === undefined))
        throw new PacHttpError(400, "invalid_argument", "请同时提供 x 和 y 坐标。");
      if (action.x !== undefined) number(action.x, "x");
      if (action.y !== undefined) number(action.y, "y");
      break;
    case "type":
      if (typeof action.text !== "string" || action.text.length === 0)
        throw new PacHttpError(400, "invalid_argument", "type.text is required.");
      if (action.text.length > MAX_TEXT)
        throw new PacHttpError(
          400,
          "invalid_argument",
          PacHttpError.text`type.text is limited to ${MAX_TEXT} characters.`,
        );
      break;
    case "key":
      if (typeof action.keys !== "string")
        throw new PacHttpError(
          400,
          "invalid_argument",
          "key.keys is required, e.g. ctrl+l or Return.",
        );
      try {
        parseCombo(action.keys);
      } catch (error) {
        if (error instanceof KeyParseError)
          throw new PacHttpError(400, "invalid_argument", error.message);
        throw error;
      }
      break;
    case "wait":
      number(action.ms, "ms");
      break;
    default:
      throw new PacHttpError(
        400,
        "invalid_argument",
        PacHttpError.text`Unknown action type ${(action as { type: string }).type}.`,
      );
  }
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));
