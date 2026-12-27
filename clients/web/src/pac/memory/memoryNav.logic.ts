/** Keep the original /pac/memory addresses for AIOS, including saved desktop shortcuts. */
import { type Msg, msg } from "gt-react";

export const MEMORY_VIEWS = [
  "overview",
  "activity",
  "extensions",
  "discover",
  "library",
  "instructions",
  "connectors",
  "cli",
  "skills",
  "plugins",
] as const;
export type MemoryView = (typeof MEMORY_VIEWS)[number];

export interface MemoryNavEntry {
  readonly id: MemoryView;
  readonly label: string | Msg;
}

export const MEMORY_NAV: ReadonlyArray<MemoryNavEntry> = [
  { id: "overview", label: msg({ context: "AI memory view" })`Overview` },
  { id: "activity", label: msg("Activity") },
  { id: "extensions", label: msg("My extensions") },
  { id: "discover", label: msg("Marketplace") },
  { id: "library", label: msg("Memory library") },
  { id: "instructions", label: msg("Global instructions") },
  {
    id: "connectors",
    label: msg({ context: "AI memory view, MCP stays English" })`MCP connectors`,
  },
  {
    id: "cli",
    label: msg({
      context: "PAC settings section: ordinary command-line tools on the computer, not AI",
    })`CLI tools`,
  },
  { id: "skills", label: msg({ context: "PAC settings section" })`Skills` },
  { id: "plugins", label: msg("Plugins") },
];

export const AIOS_SECTIONS = ["library", "extensions"] as const;
export type AiosSection = (typeof AIOS_SECTIONS)[number];

export function aiosSection(view: MemoryView): AiosSection {
  return view === "overview" || view === "library" || view === "instructions"
    ? "library"
    : "extensions";
}

const isView = (value: string): value is MemoryView =>
  (MEMORY_VIEWS as readonly string[]).includes(value);

/** `skills` to its view; an empty or unknown subpath opens the overview. */
export function resolveMemoryView(subpath: string): MemoryView {
  const head = subpath.split("/").find((part) => part.length > 0) ?? "";
  return isView(head) ? head : "overview";
}

export type MemoryDestination =
  | MemoryView
  | `extensions/${"mcp" | "skill" | "cli" | "manage"}`
  | "library/settings"
  | "library/graph"
  | "library/timeline";

/** The overview uses the bare `/pac/memory` address. */
export function memoryViewSubpath(view: MemoryDestination): string {
  return view === "overview" ? "" : view;
}
