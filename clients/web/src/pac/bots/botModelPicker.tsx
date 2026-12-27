import { isReasoningSelect } from "@t3tools/client-runtime/model-traits";
import type { ProviderInstanceId, ProviderOptionDescriptor } from "@t3tools/contracts";
import { DEFAULT_VARIANT_CHOICE_ID, getProviderOptionCurrentValue } from "@t3tools/shared/model";
import * as Schema from "effect/Schema";
import { CheckIcon } from "lucide-react";
import { PACLI_INSTANCE_ID } from "../PacliIcon";
import type { TraitsSelectionInput } from "~/components/chat/TraitsPicker";
import {
  isProviderInstancePickerReady,
  NO_PROVIDER_MODEL_SELECTION,
  type ProviderInstanceEntry,
} from "~/providerInstances";

// The frame describes what it can execute. The visible catalog comes from the
// computer's ordinary chat composer, including hidden models and favorites.
const BotCatalog = Schema.Struct({
  instanceId: Schema.String,
  model: Schema.String,
  level: Schema.NullOr(Schema.String),
  levelLabel: Schema.String,
  defaultLabel: Schema.String,
  levels: Schema.Array(Schema.Struct({ id: Schema.String, label: Schema.String })),
  manage: Schema.Boolean,
  follows: Schema.NullOr(Schema.Boolean),
  followLabel: Schema.String,
  botModel: Schema.String,
  providers: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      driver: Schema.String,
      name: Schema.String,
      installed: Schema.Boolean,
      authenticated: Schema.NullOr(Schema.Boolean),
      models: Schema.Array(
        Schema.Struct({
          id: Schema.String,
          name: Schema.String,
          custom: Schema.Boolean,
          preferred: Schema.Boolean,
          disabled: Schema.NullOr(Schema.String),
        }),
      ),
    }),
  ),
});
export const isBotCatalog = Schema.is(BotCatalog);
export type BotCatalog = typeof BotCatalog.Type;
type BotProvider = BotCatalog["providers"][number];
type Select = Extract<ProviderOptionDescriptor, { type: "select" }>;

// Only built-in instances have aliases. In particular, a second Codex account
// must never fall back to the default Codex login or the Bot's ChatGPT plan.
const builtins = new Map<string, readonly [string, string]>([
  ["claudeAgent", ["claude", "claudeAgent"]],
  ["cursor", ["grokBuild", "grokBuild"]],
  ["grok", ["grok", "grokAgent"]],
  ["opencode", ["opencodeGo", "opencodeGo"]],
  ["antigravity", ["antigravity", "antigravityAgent"]],
  ["kiro", ["kiro", "kiroAgent"]],
  ["pi", ["pi", "piAgent"]],
  ["muse", ["museCode", "museCode"]],
] as const);

const acpRegistryBuiltins = new Map<string, readonly [string, string]>([
  ["devin", ["devin", "devinAgent"]],
  ["kimi", ["kimi", "kimiAgent"]],
  ["droid", ["droid", "droidAgent"]],
  ["copilot", ["githubCopilot", "copilotAgent"]],
  ["github-copilot", ["githubCopilot", "copilotAgent"]],
  ["command-code", ["commandCode", "commandCodeAgent"]],
  ["qwen", ["qwen", "qwenAgent"]],
  ["qwen-code", ["qwen", "qwenAgent"]],
  ["hermes", ["hermes", "hermesAgent"]],
  ["cline", ["cline", "clineAgent"]],
  ["omp", ["omp", "ompAgent"]],
  ["mistral-vibe", ["mistralVibe", "mistralVibeAgent"]],
  ["qoder", ["qoderCli", "qoderAgent"]],
  ["minimax-code", ["minimaxCode", "minimaxCodeAgent"]],
  ["deepseek", ["deepseek", "deepseekAgent"]],
  ["gemini", ["gemini", "geminiAgent"]],
] as const);

function botProvider(entry: ProviderInstanceEntry, providers: BotCatalog["providers"]) {
  if (entry.driverKind === "acpRegistry") {
    const agentId = entry.acpRegistryAgentId;
    const mapped = agentId ? acpRegistryBuiltins.get(agentId) : undefined;
    if (mapped && entry.instanceId === `acpRegistry_${agentId}`) {
      return providers.find((item) => item.id === mapped[0] && item.driver === mapped[1]);
    }
    return undefined;
  }
  if (entry.instanceId === PACLI_INSTANCE_ID && entry.driverKind === "pi") {
    return providers.find(
      (item) =>
        item.id === PACLI_INSTANCE_ID && (item.driver === "piAgent" || item.driver === "pi"),
    );
  }
  const alias = entry.isDefault ? builtins.get(entry.driverKind) : undefined;
  const id = alias?.[0] ?? entry.instanceId;
  const driver = alias?.[1] ?? entry.driverKind;
  if (!entry.isDefault && builtins.get(driver)?.[0] === id) return undefined;
  return providers.find((item) => item.id === id && item.driver === driver);
}

// A Codex tier is a separate execution ID in OpenMausBot. Do not split
// custom endpoint IDs, which may themselves contain a plus sign.
function botModel(entry: ProviderInstanceEntry, provider: BotProvider, wire: string) {
  if (entry.driverKind === "cursor" && wire.endsWith("-fast")) {
    const model = wire.slice(0, -5);
    if (
      entry.models.some(
        (m) =>
          m.slug === model && m.capabilities?.optionDescriptors?.some((d) => d.id === "fastMode"),
      ) &&
      provider.models.some((m) => m.id === model)
    )
      return { model, tier: "fast" };
  }
  if (entry.driverKind === "codex" && !wire.includes("::")) {
    const tiered = /^(.+)\+([a-z][a-z0-9_-]*)$/i.exec(wire);
    if (tiered && provider.models.some((m) => m.id === tiered[1]))
      return { model: tiered[1]!, tier: tiered[2]! };
  }
  return { model: wire, tier: "default" };
}

export function botModelPicker(
  catalog: BotCatalog,
  entries: readonly ProviderInstanceEntry[],
  unavailable: string,
  send: (action: string, data: Record<string, unknown>) => void,
) {
  const command = (action: string, data?: Record<string, unknown>) =>
    send(action, { fromInstance: catalog.instanceId, fromModel: catalog.model, ...data });
  const targets = new Map<
    ProviderInstanceId,
    { id: string; reasons: Map<string, string | null>; preferred: string | undefined }
  >();
  let active: ProviderInstanceEntry | undefined;
  for (const entry of entries) {
    const target = botProvider(entry, catalog.providers);
    if (!target) continue;
    if (target.id === catalog.instanceId) active = entry;
    if (!isProviderInstancePickerReady(entry) || !target.installed) continue;
    const reasons = new Map<string, string | null>();
    for (const option of target.models) {
      reasons.set(
        option.id,
        option.disabled ?? (!option.custom && target.authenticated === false ? unavailable : null),
      );
    }
    // Pi's "default" is a UI shortcut. The Bot requires a concrete model ID.
    const preferred =
      target.id === PACLI_INSTANCE_ID && entry.driverKind === "pi" && !reasons.has("default")
        ? target.models.find((option) => option.preferred)?.id
        : undefined;
    if (preferred) reasons.set("default", reasons.get(preferred) ?? null);
    targets.set(entry.instanceId, { id: target.id, reasons, preferred });
  }
  const disabledReason = (id: ProviderInstanceId, slug: string) => {
    const reasons = targets.get(id)?.reasons;
    return reasons?.has(slug) ? (reasons.get(slug) ?? null) : unavailable;
  };
  const pick = (id: ProviderInstanceId, slug: string) => {
    const target = targets.get(id);
    if (target && disabledReason(id, slug) === null)
      command("pick-model", {
        provider: target.id,
        model: slug === "default" ? (target.preferred ?? slug) : slug,
      });
  };
  const current = catalog.providers.find((p) => p.id === catalog.instanceId);
  const { model, tier } =
    active && current
      ? botModel(active, current, catalog.model)
      : { model: catalog.model, tier: "default" };
  const choice = active?.models.find((m) => m.slug === model);
  const descriptors = choice?.capabilities?.optionDescriptors ?? [];
  const controls: ProviderOptionDescriptor[] = [];
  const level =
    descriptors.find(isReasoningSelect) ??
    descriptors.find((d): d is Select => d.type === "select" && d.id === "variant");
  const enabled = active && disabledReason(active.instanceId, catalog.model) === null;
  if (enabled && level && catalog.levels.length) {
    const options = level.options.filter(
      (o) =>
        catalog.levels.some((l) => l.id === o.id) ||
        o.id === "default" ||
        o.id === DEFAULT_VARIANT_CHOICE_ID,
    );
    const currentValue = catalog.level ?? getProviderOptionCurrentValue(level);
    if (options.length)
      controls.push({
        ...level,
        options,
        ...(typeof currentValue === "string" ? { currentValue } : {}),
      });
  }
  const speed = descriptors.find((d): d is Select => d.type === "select" && d.id === "serviceTier");
  const tierId = (value: string) => (value === "default" ? model : model + "+" + value);
  if (enabled && speed && active?.driverKind === "codex" && !model.includes("::")) {
    const options = speed.options.filter(
      (o) => disabledReason(active.instanceId, tierId(o.id)) === null,
    );
    if (options.length > 1 && options.some((o) => o.id === tier))
      controls.push({ ...speed, options, currentValue: tier });
  }
  const fast = descriptors.find((d) => d.id === "fastMode");
  if (
    enabled &&
    fast?.type === "boolean" &&
    active?.driverKind === "cursor" &&
    disabledReason(active.instanceId, model) === null &&
    disabledReason(active.instanceId, model + "-fast") === null
  ) {
    controls.push({ ...fast, currentValue: tier === "fast" });
  }
  const traits: TraitsSelectionInput | null =
    active && choice
      ? {
          provider: active.driverKind,
          instanceId: active.instanceId,
          model,
          allowPromptInjectedEffort: false,
          modelOptions:
            level?.id === "variant" && catalog.level
              ? [{ id: "variant", value: catalog.level }]
              : undefined,
          models: [{ ...choice, capabilities: { optionDescriptors: controls } }],
          onModelOptionsChange: (options) => {
            for (const control of controls) {
              const next = options?.find((o) => o.id === control.id)?.value;
              if (control.type === "boolean") {
                if (typeof next === "boolean" && next !== control.currentValue) {
                  pick(active.instanceId, next ? model + "-fast" : model);
                  break;
                }
                continue;
              }
              if (
                typeof next !== "string" ||
                !control.options.some((o) => o.id === next) ||
                next === getProviderOptionCurrentValue(control)
              )
                continue;
              if (control.id === "serviceTier") pick(active.instanceId, tierId(next));
              else
                command("pick-level", {
                  level:
                    next === DEFAULT_VARIANT_CHOICE_ID ||
                    (next === "default" && !catalog.levels.some((l) => l.id === next))
                      ? null
                      : next,
                });
              break;
            }
          },
        }
      : null;
  const activeSelection = active && choice ? { instanceId: active.instanceId, model } : null;
  return {
    selection: {
      activeInstanceId: activeSelection?.instanceId ?? NO_PROVIDER_MODEL_SELECTION.instanceId,
      model:
        activeSelection?.model ??
        current?.models.find((m) => m.id === catalog.model)?.name ??
        catalog.model,
    },
    activeSelection,
    traits,
    hasSpeed: controls.some((d) => d.id === "serviceTier" || d.id === "fastMode"),
    refresh: () => command("refresh-models"),
    disabledReason,
    pick,
    footer:
      catalog.follows === null ? null : (
        <div className="flex border-t border-border/70 bg-muted/40 px-3 py-2">
          <button
            type="button"
            aria-pressed={catalog.follows}
            className="flex h-7 min-w-0 items-center gap-2 rounded-md px-2 text-xs hover:bg-foreground/[0.09] focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            onClick={() => {
              if (!catalog.follows) command("follow-model");
            }}
          >
            {catalog.follows ? <CheckIcon className="size-4 shrink-0" /> : null}
            <span className="shrink-0">{catalog.followLabel}</span>
            <span className="truncate text-muted-foreground">{catalog.botModel}</span>
          </button>
        </div>
      ),
  };
}
export type BotModelPicker = NonNullable<ReturnType<typeof botModelPicker>>;
