/** 用户自己加的能力: which Harness-added MCP servers and skills a settings page lists, and how. */
import {
  PAC_HARNESS_SOURCES,
  type PacCapability,
  type PacCapabilityCatalog,
  type PacHarnessMcpServer,
  type PacHarnessOrigin,
  type PacHarnessPlugin,
  type PacHarnessSkill,
  type PacHarnessSource,
} from "@t3tools/pac-contracts";

export const HARNESS_SOURCE_NAMES: Record<PacHarnessSource | PacHarnessPlugin["source"], string> = {
  claude: "Claude Code",
  codex: "Codex",
  grok: "Grok",
  gemini: "Gemini CLI",
  cursor: "Cursor",
  opencode: "OpenCode",
  agents: "~/.agents",
  pi: "Pi",
  qwen: "Qwen Code",
  copilot: "Copilot",
  goose: "Goose",
  kimi: "Kimi",
  kimiCode: "Kimi Code",
  windsurf: "Windsurf",
};

interface WithOrigins {
  readonly name: string;
  readonly origins: ReadonlyArray<PacHarnessOrigin>;
}

/** Off only when every Harness that has it turned it off. */
export const harnessEntryOff = (entry: WithOrigins): boolean =>
  entry.origins.length > 0 && entry.origins.every((origin) => origin.disabled === true);

/** The Harnesses that have it, once each, in a fixed order. */
export const harnessSources = (entry: WithOrigins): PacHarnessSource[] =>
  PAC_HARNESS_SOURCES.filter((source) => entry.origins.some((origin) => origin.source === source));

/** Entries not already listed by Pac itself (same name), optionally matching a search. */
export function harnessEntriesToShow<E extends WithOrigins & { readonly description?: string }>(
  entries: ReadonlyArray<E>,
  pacNames: ReadonlySet<string>,
  options: { readonly query?: string; readonly state?: "all" | "enabled" | "disabled" } = {},
): E[] {
  const query = options.query?.trim().toLowerCase() ?? "";
  const state = options.state ?? "all";
  return entries.filter((entry) => {
    if (pacNames.has(entry.name)) return false;
    if (state === "enabled" && harnessEntryOff(entry)) return false;
    if (state === "disabled" && !harnessEntryOff(entry)) return false;
    if (query.length === 0) return true;
    return [
      entry.name,
      entry.description ?? "",
      ...harnessSources(entry).map((s) => HARNESS_SOURCE_NAMES[s]),
    ]
      .join(" ")
      .toLowerCase()
      .includes(query);
  });
}

/** Names on, across Pac's own list and the Harnesses', each counted once (the nav badge). */
export function combinedOnCount(
  pacOn: ReadonlyArray<string>,
  harness: ReadonlyArray<WithOrigins> | undefined,
): number {
  const names = new Set(pacOn);
  for (const entry of harness ?? []) if (!harnessEntryOff(entry)) names.add(entry.name);
  return names.size;
}

/** One row of what a Harness was given outside Pac, whichever interface it was read from. */
export interface HarnessEntry {
  readonly name: string;
  readonly description?: string;
  /** A connector's command line or address. */
  readonly detail?: string;
  readonly origins: ReadonlyArray<PacHarnessOrigin>;
}

/** The Harnesses' own entries of one kind, from the one capability catalog. */
export function harnessEntriesOf(
  catalog: PacCapabilityCatalog | undefined,
  kind: PacCapability["kind"],
): HarnessEntry[] | undefined {
  return catalog?.capabilities
    .filter((entry) => entry.kind === kind && entry.managedBy === "harness")
    .map((entry) => ({
      name: entry.name,
      ...(entry.description ? { description: entry.description } : {}),
      ...(entry.detail ? { detail: entry.detail } : {}),
      origins: entry.origins ?? [],
    }));
}

/** The same rows from the per-kind lists of a computer whose ACO predates the catalog. */
export function legacyHarnessEntries(
  entries: ReadonlyArray<PacHarnessMcpServer | PacHarnessSkill> | undefined,
): HarnessEntry[] | undefined {
  return entries?.map((entry) => {
    const detail = "transport" in entry ? (entry.command ?? entry.url) : undefined;
    return {
      name: entry.name,
      ...("description" in entry && entry.description ? { description: entry.description } : {}),
      ...(detail ? { detail } : {}),
      origins: entry.origins,
    };
  });
}
