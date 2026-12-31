import type { ServerProvider, ServerSettings } from "@t3tools/contracts";
import { isSkillDisabled } from "@t3tools/shared/agentTools";
import { providerSkillSearchText } from "@t3tools/client-runtime/providerSkills";
import type { PacCapability } from "@t3tools/pac-contracts";

import type { ComposerCommandItem } from "~/components/chat/ComposerCommandMenu";
import { HARNESS_SOURCE_NAMES } from "../settings/harnessCapabilities.logic";
import { matchesPacMentionQuery } from "./mentionPicker.logic";

type CapabilityItem = Extract<ComposerCommandItem, { type: "pac-capability" }>;
type AppItem = Extract<ComposerCommandItem, { type: "pac-app" }>;

export function pacSlashQuery(raw: string) {
  const query = providerSkillSearchText(raw.trim());
  const prefix = /^(mcp|skill)(?:[:：](.*))?$/u.exec(query);
  return { kind: prefix?.[1], text: prefix ? (prefix[2] ?? "") : query };
}

/** Keep the provider's native invocation, including its decision to hide an agent-only skill. */
export function pacSlashItems(input: {
  readonly query: ReturnType<typeof pacSlashQuery>;
  readonly upstream: ComposerCommandItem[];
  readonly apps: readonly AppItem[];
  readonly capabilities: readonly PacCapability[];
  readonly settings: Pick<
    ServerSettings,
    "mcpServers" | "disabledSkills" | "disabledAgentMcpServers"
  >;
  readonly showSkills: boolean;
  readonly providerSkills: ServerProvider["skills"];
  readonly cwd: string | null;
}): ComposerCommandItem[] {
  const { kind, text } = input.query;
  const { mcpServers, disabledSkills, disabledAgentMcpServers } = input.settings;
  const native = input.upstream.filter((item) => {
    if (item.type === "skill") {
      return (
        kind !== "mcp" && input.showSkills && !isSkillDisabled(disabledSkills, item.skill.name)
      );
    }
    return !kind || (item.type === "provider-slash-command" && item.command.name === kind && !text);
  });
  const skills = new Map<string, CapabilityItem>();
  const servers = new Map<string, CapabilityItem>();
  const providerNames = new Set(
    input.providerSkills.map((skill) => providerSkillSearchText(skill.name)),
  );
  const add = (entry: PacCapability) => {
    if (!entry.enabled || (kind && entry.kind !== kind)) return;
    const name = entry.name.trim();
    if (!name) return;
    const normalized = providerSkillSearchText(name);
    const skill = entry.kind === "skill";
    const entries = skill ? skills : servers;
    if (skill) {
      if (
        !input.showSkills ||
        providerNames.has(normalized) ||
        isSkillDisabled(disabledSkills, name)
      )
        return;
    } else if (
      entry.managedBy === "harness" &&
      (disabledAgentMcpServers.includes(name) || Object.hasOwn(mcpServers, name))
    )
      return;
    const origins = entry.origins?.filter(
      (origin) =>
        !origin.disabled &&
        (origin.scope !== "project" || (!skill && origin.project === input.cwd)),
    );
    if (entry.managedBy === "harness" && !origins?.length) return;
    const source = origins?.length
      ? [...new Set(origins.map((origin) => HARNESS_SOURCE_NAMES[origin.source]))].join(" · ")
      : "PAC";
    if (!matchesPacMentionQuery(text, name, entry.description, source)) return;
    if (
      entries.has(normalized) &&
      (entry.managedBy === "harness" || !entry.key.startsWith("user:"))
    )
      return;
    entries.set(normalized, {
      id: `pac-${entry.kind}:${entry.key}`,
      type: "pac-capability",
      kind: entry.kind,
      key: skill ? entry.key : name,
      label: `/${entry.kind}:${name}`,
      description: entry.description ?? "",
      source,
    });
  };
  for (const [name, server] of Object.entries(mcpServers)) {
    add({ kind: "mcp", key: `settings:${name}`, managedBy: "aco", name, enabled: server.enabled });
  }
  for (const entry of input.capabilities) add(entry);

  const apps = kind === "skill" ? [] : input.apps;
  const extra = [...skills.values(), ...servers.values(), ...apps];
  if (!text || native.some((item) => providerSkillSearchText(item.label) === `/${text}`)) {
    return [...native, ...extra];
  }
  // An exact server or skill name takes precedence over a word in a command's description.
  const exact = (item: CapabilityItem | AppItem) =>
    providerSkillSearchText(item.label) ===
    (item.type === "pac-app" ? text : `/${item.kind}:${text}`);
  return [...extra.filter(exact), ...native, ...extra.filter((item) => !exact(item))];
}
