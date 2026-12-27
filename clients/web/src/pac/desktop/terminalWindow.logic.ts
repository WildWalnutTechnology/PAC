import {
  ThreadId,
  type EnvironmentId,
  type ScopedThreadRef,
  type TerminalSummary,
} from "@t3tools/contracts";
import { DESKTOP_TERMINAL_THREAD_ID, DEV_BROWSER_THREAD_ID } from "@t3tools/pac-contracts";
import { nextTerminalId } from "@t3tools/shared/terminalLabels";
import { resolveTerminalSessionLabel } from "@t3tools/shared/terminalLabelsCopy";
import type { MessageResolver } from "~/i18n/messages";

/**
 * Terminals belong to a thread; the desktop's terminal is its own, not tied to any conversation,
 * so every device showing this computer's desktop attaches to the same sessions.
 */
export const DESKTOP_TERMINAL_THREAD = ThreadId.make(DESKTOP_TERMINAL_THREAD_ID);
export const DESKTOP_DEV_BROWSER_THREAD = ThreadId.make(DEV_BROWSER_THREAD_ID);

/** The desktop terminal has no chat panel. A local chat can also host a different computer. */
export function desktopTerminalDevPreview(
  environmentId: EnvironmentId,
  host: ScopedThreadRef | undefined,
  showDevBrowser: () => void | Promise<void>,
) {
  return host?.environmentId === environmentId
    ? { threadId: host.threadId }
    : { threadId: DESKTOP_DEV_BROWSER_THREAD, reveal: showDevBrowser };
}

const LEGACY_DESKTOP_TERMINAL_ID = "desktop";
const LEGACY_DESKTOP_SESSION_RE = /^desktop-[a-z0-9]+$/i;

/** Allocates a fresh desktop terminal id that does not collide with live, local, or closing tabs. */
export function allocateDesktopTerminalId(input: {
  readonly knownIds: ReadonlyArray<string>;
  readonly localIds: ReadonlyArray<string>;
  readonly closingIds: ReadonlyArray<string>;
  readonly canReuse: boolean;
  readonly uniqueSuffix: string;
}): string {
  const used = new Set([...input.knownIds, ...input.localIds, ...input.closingIds]);
  return nextTerminalId([...used], input.canReuse ? undefined : input.uniqueSuffix);
}

/**
 * Label shown on a desktop terminal tab: running command name when active, translated numbered
 * label for `term-N`, and the translated "Terminal" name for legacy `desktop` sessions while idle.
 */
export function resolveDesktopTerminalTabLabel(
  terminalId: string,
  summary: Pick<TerminalSummary, "label" | "hasRunningSubprocess"> | null | undefined,
  resolve: MessageResolver,
  fallbackLabel: string,
): string {
  const isLegacyId =
    terminalId === LEGACY_DESKTOP_TERMINAL_ID || LEGACY_DESKTOP_SESSION_RE.test(terminalId);
  const trimmed = summary?.label.trim();
  if (isLegacyId && !summary?.hasRunningSubprocess && (!trimmed || trimmed === terminalId)) {
    return fallbackLabel;
  }
  return resolveTerminalSessionLabel(terminalId, summary, resolve);
}

/** Active tab id if still present; otherwise the first open tab, or null when none remain. */
export function resolveDesktopActiveTerminalId(
  terminalIds: ReadonlyArray<string>,
  activeTerminalId: string,
): string | null {
  if (terminalIds.length === 0) return null;
  return terminalIds.includes(activeTerminalId) ? activeTerminalId : (terminalIds[0] ?? null);
}

/**
 * Whether opening the Terminal window should create an initial shell tab: only when visible,
 * operable, nothing is open locally or on the server, and the user did not just close the last tab.
 */
export function shouldBootstrapDesktopTerminal(input: {
  readonly visible: boolean;
  readonly online: boolean;
  readonly canOperate: boolean;
  readonly hasServerConfig: boolean;
  readonly canRead: boolean;
  readonly metadataLoaded: boolean;
  readonly localTerminalCount: number;
  readonly serverTerminalCount: number;
  readonly userClosedAll: boolean;
}): boolean {
  if (!input.visible || !input.online || !input.canOperate || !input.hasServerConfig) {
    return false;
  }
  if (input.userClosedAll || input.localTerminalCount > 0) return false;
  if (!input.canRead) return true;
  return input.metadataLoaded && input.serverTerminalCount === 0;
}
