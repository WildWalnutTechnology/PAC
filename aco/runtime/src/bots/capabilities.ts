import {
  BOT_DISCOVERY_TOOLS,
  CAPABILITY_PACKS,
  DEFAULT_BOT_TOOLS,
  botPackToolMatcher,
  resolveBotTools,
  type Bot,
  type BotPackTool,
  type BotToolPolicy,
  type BotUpdate,
  type BotCapabilitySelection,
} from "@t3tools/pac-contracts";

export const capabilityDiscoveryTools = new Set(BOT_DISCOVERY_TOOLS);

const LEGACY_COMPANION_TOOLS = [
  "pac_bot_create",
  "pac_group_list",
  "pac_group_create",
  "pac_group_invite",
  "pac_group_send",
] as const;

export function migratedToolPolicy(selected: readonly string[]): BotToolPolicy {
  const legacyRemoved = ["pac_bot_list", "pac_bot_send", "pac_task_assign"].every((name) =>
    selected.includes(name),
  )
    ? LEGACY_COMPANION_TOOLS.filter((name) => !selected.includes(name))
    : [];
  // Old pack IDs do not tell us which definitions the person reviewed.
  return {
    revision: 1,
    source: "legacy",
    denied: [],
    packTools: [],
    ...(legacyRemoved.length ? { legacyRemoved } : {}),
  };
}

export function updatedToolPolicy(
  bot: Bot,
  patch: BotUpdate,
  current: readonly BotPackTool[],
): BotToolPolicy {
  const previous = bot.toolPolicy ?? migratedToolPolicy(bot.selectedTools ?? DEFAULT_BOT_TOOLS);
  const denied = new Set(previous.denied);
  if (patch.selectedTools) {
    for (const name of bot.selectedTools ?? DEFAULT_BOT_TOOLS)
      if (!patch.selectedTools.includes(name) && !capabilityDiscoveryTools.has(name))
        denied.add(name);
    for (const name of patch.selectedTools) denied.delete(name);
  }
  for (const name of patch.revokeTools ?? []) denied.add(name);

  const packs = patch.selectedPacks ?? bot.selectedPacks ?? [];
  const packTools = previous.packTools.filter((tool) => packs.includes(tool.packId));
  const reviewed = patch.packPreview && botPackToolMatcher(patch.packPreview);
  for (const tool of current) {
    if (!packs.includes(tool.packId) || bot.selectedPacks?.includes(tool.packId)) continue;
    if (!reviewed || reviewed(tool)) packTools.push(tool);
  }
  const legacyRemoved = previous.legacyRemoved?.filter(
    (name) => !patch.selectedTools?.includes(name),
  );
  return {
    revision: previous.revision + 1,
    source: patch.selectedTools ? "explicit" : previous.source,
    denied: [...denied],
    packTools,
    ...(legacyRemoved?.length ? { legacyRemoved } : {}),
  };
}

export function effectiveBotCapabilities(
  selection: BotCapabilitySelection & { toolPolicy?: BotToolPolicy },
  current: readonly BotPackTool[] = [],
) {
  const packs = CAPABILITY_PACKS.filter((pack) => selection.selectedPacks?.includes(pack.id));
  const { tools, packTools } = resolveBotTools(selection, current);
  const appTargets = new Map<string, Set<string>>();
  for (const { name, packId } of packTools) {
    if (
      !packId.startsWith("app:") ||
      (name !== "pac_desktop_open" && name !== "pac_app_open") ||
      selection.selectedTools?.includes(name)
    )
      continue;
    const ids = appTargets.get(name) ?? new Set<string>();
    appTargets.set(name, ids.add(packId.slice(4)));
  }
  return {
    tools,
    ...(appTargets.size ? { appTargets } : {}),
    skills: [
      ...new Set([
        ...(selection.selectedSkills ?? []),
        ...packs.map((pack) => `shared:${pack.skill}`),
      ]),
    ],
    servers: selection.selectedServers ?? [],
  };
}

type BotCapabilities = ReturnType<typeof effectiveBotCapabilities>;
type Lookup = (threadId: string) => BotCapabilities | undefined;
let lookup: Lookup | undefined;
export function installBotCapabilityLookup(next: Lookup): () => void {
  lookup = next;
  return () => {
    if (lookup === next) lookup = undefined;
  };
}

export function botCapabilitiesForThread(threadId: string): BotCapabilities | undefined {
  return lookup?.(threadId);
}

const requestSelections = new WeakMap<
  object,
  {
    threadId: string;
    selection: BotCapabilities | undefined;
  }
>();
/** The same MCP request checks every registration. A new request must observe revocation. */
export function botCapabilitiesForRequest(threadId: string, request?: object) {
  if (!request) return botCapabilitiesForThread(threadId);
  const cached = requestSelections.get(request);
  if (cached?.threadId === threadId) return cached.selection;
  const selection = botCapabilitiesForThread(threadId);
  requestSelections.set(request, { threadId, selection });
  return selection;
}

export function botToolSelected(threadId: string | undefined, name: string, request?: object) {
  if (!threadId || !name.startsWith("pac_")) return false;
  const selected = botCapabilitiesForRequest(threadId, request)?.tools;
  return selected?.includes(name) === true;
}

export function botCapabilityContext(threadId: string) {
  const selection = botCapabilitiesForThread(threadId);
  if (!selection) return [];
  return [
    {
      key: "pac_bot_capabilities",
      text: [
        "This Bot's selected PAC tools: " + (selection.tools.join(", ") || "(none)"),
        "Selected skills: " + (selection.skills.join(", ") || "(none)"),
        "Selected Harness MCP servers: " + (selection.servers.join(", ") || "(none)"),
        "Use pac_skills_read for a selected skill's instructions. Search for other relevant skills with pac_skills_search, find installed Harness MCP servers with pac_servers_search, and look up tool names and schemas with pac_tools_search and pac_tools_describe. Use pac_call for a selected tool when it is not listed directly. If a needed tool has not been selected, ask the user to add it in the Bot's run settings.",
      ].join("\n"),
    },
  ];
}
