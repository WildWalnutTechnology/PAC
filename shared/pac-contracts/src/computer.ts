import type { DesktopHandback } from "./desktop.ts";

/**
 * 07 Agent 电脑: the picture (noVNC over COMPUTER.socket), startup state, who controls it, agent
 * activity, settings.
 */

/** The personal desktop opened from the Desktop icon. */
export const DEFAULT_COMPUTER_DESKTOP_ID = "default";

/** The desktop for workspace agents whose thread belongs to no Bot. */
export const WORKSPACE_COMPUTER_DESKTOP_ID = "workspace";

/** The dedicated Agent 电脑 desktop id for a bot. */
export const botComputerDesktopId = (botId: string): string => `bot:${botId}`;

/** The dedicated Agent 电脑 desktop id for a virtual desktop Space. */
export const spaceComputerDesktopId = (spaceId: string): string => `space:${spaceId}`;

/** Extracts the botId from a bot desktop id, or null for other desktops. */
export function botIdFromComputerDesktopId(desktopId: string | null | undefined): string | null {
  if (!desktopId || !desktopId.startsWith("bot:")) return null;
  const botId = desktopId.slice(4);
  return botId.length > 0 ? botId : null;
}

/** Extracts the spaceId from a space desktop id, or null for other desktops. */
export function spaceIdFromComputerDesktopId(desktopId: string | null | undefined): string | null {
  if (!desktopId || !desktopId.startsWith("space:")) return null;
  const spaceId = desktopId.slice(6);
  return spaceId.length > 0 ? spaceId : null;
}

export const COMPUTER = {
  status: "/pac/computer/status", // GET -> ComputerStatus (never starts the desktop)
  start: "/pac/computer/start", // POST -> ComputerStatus (starts it, waits up to ~20 s)
  restart: "/pac/computer/restart", // POST -> ComputerStatus
  stop: "/pac/computer/stop", // POST -> ComputerStatus. Ends Chrome and every program on it. The next open starts it again.
  focusBrowser: "/pac/computer/focus-browser", // POST ComputerFocusBrowserRequest -> { ok: true }
  openSite: "/pac/computer/open-site", // POST ComputerOpenSiteRequest -> { ok: true }
  events: "/pac/computer/events", // GET ?viewerId=&activity=sync text/event-stream: ComputerEvent. Activity resume is opt-in.
  control: "/pac/computer/control", // POST ComputerControlRequest -> ComputerControlState
  settings: "/pac/computer/settings", // GET -> ComputerSettings ; PUT Partial<ComputerSettings> -> ComputerSettings
  activity: "/pac/computer/activity", // GET -> { items: ComputerActivity[] }
  clipboard: "/pac/computer/clipboard", // GET -> { text } ; PUT { text } (only for the viewer in control)
  socket: "/pac/computer/vnc", // GET WebSocket (noVNC, binary RFB); media ticket ?wsTicket=. Starts the desktop.
  screen: "/pac/computer/screen", // GET WebSocket (screen protocol 2: H.264 video, input, cursor); media ticket ?wsTicket=. Starts the desktop. Only when status.stream is set.
} as const;

export type ComputerState = "idle" | "starting" | "running" | "failed" | "unsupported";

/** WebSocket query for COMPUTER.socket and COMPUTER.screen. Without a generation, watch only. */
export interface ComputerMediaViewer {
  readonly viewerId: string;
  readonly connectionId: string;
  readonly expectedGeneration?: number | undefined;
}

/** The current personal desktop controller can bring its Chrome window to the front. */
export interface ComputerFocusBrowserRequest extends ComputerMediaViewer {
  expectedGeneration: number;
  /** A reconnect can refocus a live window but must not start a desktop or reopen Chrome. */
  existingOnly?: boolean;
}

/** A viewer opens the site home page in the personal desktop, without sharing the original URL. */
export interface ComputerOpenSiteRequest extends Omit<ComputerFocusBrowserRequest, "existingOnly"> {
  origin: string;
}

/** Only a canonical HTTPS origin. ACO also checks resolved addresses before handing it to Chrome. */
export function isComputerSiteOrigin(value: unknown): value is string {
  if (typeof value !== "string" || !value.startsWith("https://") || value.length > 261)
    return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.origin !== value || url.port) return false;
  const host = url.hostname;
  return (
    /\.[a-z][a-z0-9-]+$/.test(host) &&
    host.split(".").every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) &&
    !/(?:^|\.)(?:localhost|local|localdomain|arpa|internal|lan|home|corp|intranet|private|ts\.net|onion|alt|example|invalid|test)$/.test(
      host,
    )
  );
}

export interface ComputerStatus {
  /** Thread used by the server to resolve this desktop, when requested. */
  threadId?: string;
  /** Which desktop instance answered ("default", "workspace" or "bot:<botId>"). */
  desktopId?: string;
  state: ComputerState;
  /** What the runtime is doing right now while starting, e.g. "正在启动桌面…". */
  phase?: string;
  /** Failure text or the command to run on the cloud computer. */
  message?: string;
  setupCommand?: string;
  /** "Ubuntu 24.04" etc. */
  os: string;
  screen: { width: number; height: number };
  control: ComputerControlState;
  settings: ComputerSettings;
  /**
   * The Agent 电脑 can be streamed as video over COMPUTER.screen (screen protocol 2); absent when
   * the cloud computer's pac-node cannot, and viewers use noVNC on COMPUTER.socket.
   */
  stream?: { codecs: string[] };
  /** Chrome egress (7.7 出口), from the runtime's proxy settings. */
  egress?: { enabled: boolean; label?: string; timezone?: string };
}

/** Desktop-level control (7.6). Agents act only while `controller` is null. */
export interface ComputerControlState {
  /** Viewer id of the person in control, or null when the agent may act. */
  controller: string | null;
  controllerLabel?: string;
  /** Only on connection-specific replies and events. True once prior agent actions have drained. */
  canControl?: boolean;
  /** Bumped on every hand-over; queued agent input from an older generation is dropped. */
  generation: number;
  /** Viewers waiting for control; the first one gets it when the controller leaves. */
  waiting: string[];
  /** Viewers currently connected (event streams). */
  viewers: number;
  /** A live Space owner, resolved on the server. Never infer it from recent activity. */
  task?: {
    spaceId: string;
    generation: number;
    title: string;
    paused: boolean;
    external?: boolean;
  };
}

export type ComputerControlRequest = { expectedGeneration?: number } & (
  | { viewerId: string; connectionId?: string; action: "take"; label?: string } // 接管: immediate, even from another viewer when force
  | { viewerId: string; connectionId?: string; action: "request"; label?: string } // wait for another viewer
  | ({
      viewerId: string;
      connectionId?: string;
      action: "release";
      taskGeneration?: number;
    } & Partial<DesktopHandback>)
);

export interface ComputerSettings {
  /**
   * "1920x1080" (default), up to "3840x2160"; see COMPUTER_RESOLUTIONS. Applies after a restart.
   * With the video stream the picture is sent 1:1 when the viewer's window is that large.
   */
  resolution: string;
  /** Prefer stable Google Chrome by default. Older images can fall back to their installed browser. */
  chrome: "testing" | "stable";
  /** The page Chrome opens when the Agent 电脑 starts: an http(s) address or about:blank. */
  homePage: string;
  /** Where Chrome saves downloads, relative to the home folder. */
  downloadDir: string;
  /**
   * Bots whose Agent 电脑 keeps its own website logins. Every other desktop shares one login.
   * Absent on servers where Bots never share.
   */
  separateLoginBots?: string[];
}

export const COMPUTER_RESOLUTIONS = [
  "3840x2160",
  "2560x1600",
  "2560x1440",
  "1920x1080",
  "1600x900",
  "1440x900",
  "1280x800",
  "1280x720",
] as const;

export interface ComputerActivity {
  id: string;
  at: string;
  tool: string;
  summary: string;
  status: "ok" | "error" | "denied";
  threadId?: string;
  botId?: string;
}

export type ComputerEvent =
  | {
      type: "hello";
      connectionId: string;
      viewerId: string;
      /** With activity=sync, the current history or its tail after Last-Event-ID. */
      activity?: { reset: boolean; items: ComputerActivity[] };
    }
  | { type: "control"; control: ComputerControlState }
  | { type: "status"; status: ComputerStatus }
  | { type: "activity"; item: ComputerActivity }
  /** Live agent input only. Fractions of the full framebuffer, never replayed with activity. */
  | { type: "pointer"; generation: number; x: number; y: number }
  /** Text copied inside the Agent 电脑; sent only to the viewer in control (7.4 剪贴板). */
  | { type: "clipboard"; text: string };
