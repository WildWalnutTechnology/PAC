/**
 * 正在运行 and 活动管理器: what runs on a computer, grouped by what started it, because that is
 * also what ends it. An Agent 电脑 closes as a whole, an app stops with its containers, an AI
 * session ends through its conversation. Ending only one of their processes is a separate choice.
 */
import type { PacStopProcessesRequest } from "./system.ts";

export type PacActivityKind =
  /** An Agent 电脑 with every program on it. `target` is its desktop id. */
  | "desktop"
  /** An installed app with all its containers. `target` is the app id. */
  | "app"
  /** The process behind an AI conversation, with what it started. `target` is the thread id. */
  | "agent"
  /** `target` is the terminal id. */
  | "terminal"
  /** The headless Chrome behind the dev browser and local previews. */
  | "browser"
  /** A container of no installed app. `target` is its name. */
  | "container"
  /** Programs started outside PAC that the user may end. */
  | "other"
  /** ACO and the operating system. Nothing here can be ended. */
  | "system";

/** The processes of one program inside one item. */
export interface PacActivityProgram {
  /** What runs, never its arguments: "vite", "Chrome", "tsserver". */
  name: string;
  count: number;
  /** Memory that comes back when it ends. Files shared with other programs are left out. */
  memoryBytes: number;
  cpuPercent?: number;
  /** The SYSTEM.stopProcesses request that ends it. Absent: it only ends with its item. */
  stop?: Required<Pick<PacStopProcessesRequest, "name" | "pids" | "startIds">>;
}

export interface PacActivityWindow {
  title: string;
  /** Window class, e.g. "Xfce4-terminal". */
  app: string;
  chrome?: true;
}

export interface PacActivityItem {
  /** Stable for as long as it runs. */
  id: string;
  kind: PacActivityKind;
  target?: string;
  /** The task, Bot, app, conversation or container it belongs to, when it has a name. */
  title?: string;
  /** Agents: the Harness, e.g. "claude". */
  agent?: string;
  /** Terminals: the conversation that opened it. */
  threadId?: string;
  starting?: true;
  /** An AI works there or a command runs, so ending it interrupts something. */
  busy?: true;
  /** Absent where the computer cannot measure it. */
  memoryBytes?: number;
  /** Share of all cores together, 0–100. */
  cpuPercent?: number;
  /** Agent 电脑, with windows=1. */
  windows?: PacActivityWindow[];
  /** Pages open in the Chrome of an Agent 电脑, with windows=1. */
  tabs?: number;
  /** With programs=1, biggest first. */
  programs?: PacActivityProgram[];
}

export const PAC_ENERGY_IDLE_MS = { eco: 5 * 60_000, performance: 15 * 60_000 } as const;
export type PacEnergyMode = keyof typeof PAC_ENERGY_IDLE_MS;

export interface PacActivityReport {
  /** Absent on ACO versions without energy controls. */
  energyMode?: PacEnergyMode;
  /** Explicit desktop timeout override, in milliseconds. Zero disables automatic sleep. */
  idleSleepMs?: number;
  checkedAt: string;
  memory: { totalBytes: number; usedBytes: number };
  cpuPercent?: number;
  items: PacActivityItem[];
}
