import {
  type EnvironmentId,
  type EnvironmentMachineKind,
  resolveEnvironmentMachineKind,
} from "@t3tools/contracts";
import { compareDisplayNames } from "../messages";

/** What the PAC workspace needs to know about one environment to show it as a computer. */
export interface PacComputerSource {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly connection: { readonly phase: string };
  readonly serverConfig: Parameters<typeof resolveEnvironmentMachineKind>[0];
  /** True only when the environment runs on the machine this App runs on. */
  readonly isLocal: boolean;
  /** A standalone PAC renderer can talk to an ACO on the same machine. */
  readonly localAppHost?: boolean;
}

export type PacComputerStatus = "online" | "connecting" | "offline";

export interface PacComputer {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly machine: EnvironmentMachineKind;
  readonly isLocal: boolean;
  readonly localAppHost?: boolean;
  readonly status: PacComputerStatus;
  /** "macOS", "Ubuntu"-style line; null until the computer has reported its platform. */
  readonly platform: string | null;
  /** "darwin" / "linux" / "windows"; null until the computer has reported its platform. */
  readonly os?: string | null;
}

export function pacComputerStatus(phase: string): PacComputerStatus {
  if (phase === "connected") return "online";
  if (phase === "connecting" || phase === "reconnecting") return "connecting";
  return "offline";
}

const PLATFORM_LABELS: Record<string, string> = {
  darwin: "macOS",
  linux: "Linux",
  windows: "Windows",
};

export function pacPlatformLabel(os: string | null | undefined): string | null {
  return os ? (PLATFORM_LABELS[os] ?? null) : null;
}

/** This machine first, then the ones that are online, then by name. */
export function buildPacComputers(sources: ReadonlyArray<PacComputerSource>): PacComputer[] {
  const computers = sources.map((source): PacComputer => ({
    environmentId: source.environmentId,
    label: source.label,
    machine: resolveEnvironmentMachineKind(source.serverConfig),
    isLocal: source.isLocal,
    ...(source.localAppHost ? { localAppHost: true } : {}),
    status: pacComputerStatus(source.connection.phase),
    platform: pacPlatformLabel(source.serverConfig?.environment.platform.os),
    os: source.serverConfig?.environment.platform.os ?? null,
  }));
  const rank = (computer: PacComputer) =>
    (computer.isLocal ? 0 : 2) + (computer.status === "online" ? 0 : 1);
  return computers.toSorted(
    (left, right) => rank(left) - rank(right) || compareDisplayNames(left.label, right.label),
  );
}

export function pacOnlineCount(computers: ReadonlyArray<Pick<PacComputer, "status">>): number {
  return computers.filter((computer) => computer.status === "online").length;
}

/** Thread apps and the Dock stay on the thread's ACO, even if another computer is online. */
export function pacThreadAppComputer(
  computers: readonly PacComputer[],
  threadEnvironmentId: EnvironmentId | null | undefined,
  workspaceId: EnvironmentId | null,
): PacComputer | null {
  if (threadEnvironmentId && workspaceId && threadEnvironmentId !== workspaceId) return null;
  const id = threadEnvironmentId ?? workspaceId;
  return (
    computers.find(
      (entry) => entry.environmentId === id && (!entry.isLocal || entry.localAppHost),
    ) ?? null
  );
}

/**
 * Whether an environment is the machine the App itself runs on. In the desktop App that is the
 * bundled server and its local backends; in a browser only a page served from localhost.
 */
export function isLocalPacComputer(input: {
  readonly isPrimary: boolean;
  readonly isDesktopLocal: boolean;
  readonly isDesktopApp: boolean;
  readonly pageHostname: string | null;
}): boolean {
  if (input.isDesktopLocal) return true;
  if (!input.isPrimary) return false;
  if (input.isDesktopApp) return true;
  return (
    input.pageHostname === "localhost" ||
    input.pageHostname === "127.0.0.1" ||
    input.pageHostname === "[::1]"
  );
}
