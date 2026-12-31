import { ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@t3tools/contracts";
import type { BotCatalog } from "./botModelPicker";

export const provider: ServerProvider = {
  instanceId: ProviderInstanceId.make("claudeAgent"),
  driver: ProviderDriverKind.make("claudeAgent"),
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-12-16T00:00:00Z",
  models: [
    {
      slug: "sonnet",
      name: "Claude Sonnet",
      isCustom: false,
      capabilities: {
        optionDescriptors: [
          {
            id: "effort",
            type: "select",
            label: "Reasoning",
            options: [
              { id: "high", label: "High" },
              { id: "low", label: "Low" },
            ],
          },
        ],
      },
    },
    { slug: "opus", name: "Claude Opus", isCustom: false, capabilities: null },
  ],
  skills: [],
  slashCommands: [],
};
export const catalog: BotCatalog = {
  instanceId: "claude",
  model: "sonnet",
  level: null,
  levelLabel: "Reasoning",
  defaultLabel: "Auto",
  levels: [
    { id: "high", label: "Bot high" },
    { id: "low", label: "Bot low" },
  ],
  manage: false,
  follows: null,
  followLabel: "Use Kiwi's model",
  botModel: "Claude Sonnet",
  providers: [
    {
      id: "claude",
      driver: "claudeAgent",
      name: "Claude",
      installed: true,
      authenticated: true,
      models: [
        { id: "sonnet", name: "Claude Sonnet", custom: false, preferred: true, disabled: null },
        { id: "opus", name: "Bot Opus", custom: false, preferred: false, disabled: null },
        { id: "extra", name: "Bot extra", custom: false, preferred: false, disabled: null },
      ],
    },
  ],
};

export const pacliId = ProviderInstanceId.make("pacli");
export const haiku = "pac-router/claude-haiku-5-5";
export const pacli: ServerProvider = {
  ...provider,
  instanceId: pacliId,
  driver: ProviderDriverKind.make("pi"),
  displayName: "Pacli",
  models: [
    { slug: "default", name: "Pi default", isCustom: false, capabilities: null },
    {
      slug: haiku,
      name: "claude-haiku-5-5",
      subProvider: "pac-router",
      isCustom: false,
      capabilities: null,
    },
  ],
};
export const pacliBot = {
  id: "pacli",
  driver: "piAgent",
  name: "Pacli",
  installed: true,
  authenticated: true,
  models: [{ id: haiku, name: "Haiku", custom: true, preferred: true, disabled: null }],
};
