/**
 * 能力包: one install that gives the Agents on this computer a service to work with. A pack
 * binds a connector (a preset from MCP_SERVER_PRESETS, which also names what you sign in with) to
 * a guide (a skill that tells Agents how to use it), so they are installed, turned off and removed
 * together. The connector and skill pages keep managing the parts on their own.
 */

export const PACKS = {
  /** GET -> { packs: PackInfo[] } */
  list: "/pac/packs",
  /**
   * POST -> PackInfo: installs the guide and records the pack; the connector is connected first
   * (TOOLKIT), since only you can sign in. DELETE -> { ok: true }: removes the connector, its
   * saved sign-in and the guide.
   */
  item: (id: string) => `/pac/packs/${encodeURIComponent(id)}`,
  /** PUT { enabled } -> PackInfo: turns the pack's tools and guide on or off together. */
  state: (id: string) => `/pac/packs/${encodeURIComponent(id)}/state`,
} as const;

export interface CapabilityPack {
  /** Also the connector's preset id and server name. */
  id: string;
  /** Name of the guide skill the pack installs (shared: every Agent and Bot). */
  skill: string;
}

/** One of each way to connect: signing in, pasting a key, nothing at all. */
export const CAPABILITY_PACKS: readonly CapabilityPack[] = [
  { id: "notion", skill: "pack-notion" },
  { id: "brave-search", skill: "pack-brave-search" },
  { id: "deepwiki", skill: "pack-deepwiki" },
];

export interface PackInfo {
  id: string;
  skill: string;
  installed: boolean;
  /** false: its tools are off and Agents do not find its guide. */
  enabled: boolean;
  /**
   * missing: not connected · pending: tool definitions wait for your confirmation ·
   * down: the service did not answer its last check.
   */
  connector: "missing" | "ok" | "pending" | "down";
  /** Tools the connector offers, and how many of them change data (they follow the permission mode). */
  tools: number;
  writeTools: number;
  /** missing: removed on the skills page, install again to put it back. */
  guide: "missing" | "on" | "off";
  /** Calls Agents and Bots made to its tools that went through (from the recent call log). */
  calls: number;
  lastUsedAt?: string;
  installedAt?: string;
}
