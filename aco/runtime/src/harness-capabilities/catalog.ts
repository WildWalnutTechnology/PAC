// oxlint-disable effecttsgo/node-builtin-import -- Path helpers outside Effect.
/**
 * The one list of connectors and skills on this computer: what ACO manages (toolkit servers, the
 * skill store) next to what each Harness was given directly (read from its own files, never
 * changed). 设置 and the Agents ask here to see everything a session can use and who owns it.
 */
import {
  PAC_HARNESS_SOURCES,
  type McpServerInfo,
  type PacCapability,
  type PacCapabilityCatalog,
  type PacHarnessOrigin,
  type PacHarnessSource,
  type SkillInfo,
} from "@t3tools/pac-contracts";

import * as NodePath from "node:path";

import type { PacRuntimeContext } from "../module.ts";
import { scanHarnessMcpServers, scanHarnessSkills } from "./scan.ts";

/** The slices of the toolkit and skills services the catalog reads. */
interface ToolkitLookup {
  servers?: { list(pendingOf: (server: string) => number): Promise<McpServerInfo[]> };
}
interface SkillsLookup {
  skills?: { list(): Promise<SkillInfo[]>; builtinSkillFiles?(): string[] };
}

/** The Harnesses that have the entry, once each, in the contract's fixed order. */
const harnessesOf = (origins: readonly PacHarnessOrigin[]): PacHarnessSource[] =>
  PAC_HARNESS_SOURCES.filter((source) => origins.some((origin) => origin.source === source));
/** Off only when every Harness that has it turned it off. */
const anyOn = (origins: readonly PacHarnessOrigin[]) =>
  origins.some((origin) => origin.disabled !== true);

const byKindThenName = (left: PacCapability, right: PacCapability) =>
  left.kind.localeCompare(right.kind) ||
  left.name.localeCompare(right.name) ||
  left.key.localeCompare(right.key);

/** A part that cannot be read (a module not running, an unreadable file) is left out, not fatal. */
const orEmpty = async <T>(task: () => Promise<T[]> | undefined): Promise<T[]> => {
  try {
    return (await task()) ?? [];
  } catch {
    return [];
  }
};

/**
 * Whether an Agent can load or be given the entry right now: on in ACO, or on for every project in
 * at least one Harness (an entry that only one project folder has is listed but not offered).
 */
export const capabilityUsable = (entry: PacCapability): boolean =>
  entry.managedBy === "aco"
    ? entry.enabled
    : (entry.origins ?? []).some((origin) => !origin.disabled && !origin.project);

export async function capabilityCatalog(ctx: PacRuntimeContext): Promise<PacCapabilityCatalog> {
  const scan = { home: ctx.homeDir, env: process.env };
  const [acoServers, acoSkills, harnessServers, harnessSkills] = await Promise.all([
    orEmpty(() => ctx.getService<ToolkitLookup>("toolkit")?.servers?.list(() => 0)),
    orEmpty(() => ctx.getService<SkillsLookup>("skills")?.skills?.list()),
    orEmpty(async () => (await scanHarnessMcpServers(scan)).servers),
    orEmpty(async () => (await scanHarnessSkills(scan)).skills),
  ]);
  const capabilities: PacCapability[] = [];
  for (const server of acoServers) {
    capabilities.push({
      kind: "mcp",
      key: `aco:${server.name}`,
      name: server.name,
      managedBy: "aco",
      ...(server.endpoint ? { detail: server.endpoint } : {}),
      enabled: server.disabled !== true,
      tools: server.toolCount,
    });
  }
  for (const server of harnessServers) {
    const detail = server.command ?? server.url;
    capabilities.push({
      kind: "mcp",
      key: `harness:${server.name}`,
      name: server.name,
      managedBy: "harness",
      harnesses: harnessesOf(server.origins),
      origins: server.origins,
      ...(detail ? { detail } : {}),
      enabled: anyOn(server.origins),
    });
  }
  for (const skill of acoSkills) {
    capabilities.push({
      kind: "skill",
      key: `${skill.shared ? "shared" : "user"}:${skill.name}`,
      name: skill.name,
      ...(skill.description ? { description: skill.description } : {}),
      managedBy: "aco",
      enabled: skill.enabled !== false,
    });
  }
  // Base skills are readable from pac-skills/ before the import at start has copied them in.
  const listedSkills = new Set(acoSkills.map((skill) => skill.shared && skill.name));
  for (const file of ctx.getService<SkillsLookup>("skills")?.skills?.builtinSkillFiles?.() ?? []) {
    const name = NodePath.basename(NodePath.dirname(file));
    if (listedSkills.has(name)) continue;
    capabilities.push({
      kind: "skill",
      key: `shared:${name}`,
      name,
      managedBy: "aco",
      enabled: true,
    });
  }
  for (const skill of harnessSkills) {
    capabilities.push({
      kind: "skill",
      key: `harness:${skill.name}`,
      name: skill.name,
      ...(skill.description ? { description: skill.description } : {}),
      managedBy: "harness",
      harnesses: harnessesOf(skill.origins),
      origins: skill.origins,
      enabled: anyOn(skill.origins),
    });
  }
  return { capabilities: capabilities.sort(byKindThenName) };
}
