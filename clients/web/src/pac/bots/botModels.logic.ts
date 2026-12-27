/**
 * The one model list a bot is set up with: every model of the Harnesses this computer has, the
 * Harness implied by the model. Built from upstream's provider snapshots, as the composer's
 * model picker is.
 */
import {
  isReasoningControl,
  selectableProviderOptionChoices,
} from "@t3tools/client-runtime/model-traits";
import type { ServerProvider, ServerProviderModel, ServerSettings } from "@t3tools/contracts";
import { DEFAULT_VARIANT_CHOICE_ID, getProviderOptionCurrentValue } from "@t3tools/shared/model";

import { welcomeAgentState } from "~/onboarding/welcomePage.logic";
import { withoutPacliDefaultModel } from "../pacli.logic";
import { resolveProjectDefaultProviderModelSelection } from "~/providerInstances";

/** Why a model cannot run on this computer now. */
export type BotModelBlock = "install" | "signIn" | "checking" | "unavailable";

export interface BotEffortChoice {
  readonly value: string;
  readonly label: string;
}

export interface BotReasoningControl {
  readonly kind: "select" | "boolean";
  readonly choices: ReadonlyArray<BotEffortChoice>;
  readonly defaultValue?: string;
  readonly defaultLabel?: string;
}

/**
 * A model's speed control: a fastMode boolean (Claude, Cursor) or a serviceTier select (Codex).
 * Choice values are normalized tiers: "standard" / "fast" / "ultrafast".
 */
export interface BotSpeedControl {
  readonly kind: "select" | "boolean";
  readonly choices: ReadonlyArray<BotEffortChoice>;
  readonly defaultValue?: string;
  readonly defaultLabel?: string;
}

export interface BotModelOption {
  readonly key: string;
  /** Provider instance id, stored on the bot as `harness`. */
  readonly harness: string;
  readonly model: string;
  readonly name: string;
  /** The Harness, shown second. */
  readonly provider: string;
  readonly blocked?: BotModelBlock;
  readonly reasoning?: BotReasoningControl;
  readonly speed?: BotSpeedControl;
}

export interface BotModelChoices {
  readonly options: ReadonlyArray<BotModelOption>;
  /** The computer's default model for a new session; null when nothing can run. */
  readonly defaultKey: string | null;
}

export const botModelKey = (harness: string, model: string): string => `${harness}\n${model}`;

const SYNTHETIC_DEFAULT_IDS = new Set(["default", DEFAULT_VARIANT_CHOICE_ID]);

export function botModelReasoning(model: ServerProviderModel): BotReasoningControl | undefined {
  const descriptor = (model.capabilities?.optionDescriptors ?? []).find(isReasoningControl);
  if (!descriptor) return undefined;
  if (descriptor.type === "boolean") {
    const defaultValue =
      typeof descriptor.currentValue === "boolean" ? String(descriptor.currentValue) : undefined;
    return {
      kind: "boolean",
      choices: [
        { value: "true", label: "true" },
        { value: "false", label: "false" },
      ],
      ...(defaultValue ? { defaultValue } : {}),
    };
  }
  const selectable = selectableProviderOptionChoices(descriptor);
  const currentId = getProviderOptionCurrentValue(descriptor);
  const defaultChoice =
    typeof currentId === "string" && !SYNTHETIC_DEFAULT_IDS.has(currentId)
      ? selectable.find((choice) => choice.id === currentId)
      : undefined;
  const choices = selectable
    .filter((choice) => !SYNTHETIC_DEFAULT_IDS.has(choice.id))
    .map((choice) => ({ value: choice.id, label: choice.label }));
  if (choices.length === 0) return undefined;
  return {
    kind: "select",
    choices,
    ...(defaultChoice ? { defaultValue: defaultChoice.id, defaultLabel: defaultChoice.label } : {}),
  };
}

/** The tier id a select option is stored as: the control's own default tier reads as "standard". */
const speedTierValue = (id: string): string => (id === "default" ? "standard" : id);

/**
 * The speed control of a model, normalized to tiers a bot stores: a fastMode boolean offers
 * "standard" / "fast"; a serviceTier select its own tiers ("default" becomes "standard").
 */
export function botModelSpeed(model: ServerProviderModel): BotSpeedControl | undefined {
  const descriptors = model.capabilities?.optionDescriptors ?? [];
  const fast = descriptors.find(
    (descriptor) => descriptor.id === "fastMode" && descriptor.type === "boolean",
  );
  if (fast) {
    const defaultValue = fast.currentValue === true ? "fast" : "standard";
    return {
      kind: "boolean",
      choices: [
        // oxlint-disable-next-line t3code/no-untranslated-copy -- fallback only; boolean tiers render via gt("Normal"/"Fast")
        { value: "standard", label: "Normal" },
        // oxlint-disable-next-line t3code/no-untranslated-copy -- fallback only; boolean tiers render via gt("Normal"/"Fast")
        { value: "fast", label: "Fast" },
      ],
      defaultValue,
    };
  }
  const tier = descriptors.find(
    (descriptor) => descriptor.id === "serviceTier" && descriptor.type === "select",
  );
  if (!tier || tier.type !== "select") return undefined;
  // Only a tier list with a fast tier is a speed control (mirrors the composer's TraitsSpeed).
  if (!tier.options.some((option) => option.label === "Fast" || option.label === "Ultrafast"))
    return undefined;
  const selectable = selectableProviderOptionChoices(tier);
  const choices = selectable.map((choice) => ({
    value: speedTierValue(choice.id),
    label: choice.label,
  }));
  if (choices.length === 0) return undefined;
  const currentId = getProviderOptionCurrentValue(tier);
  const defaultChoice =
    typeof currentId === "string"
      ? choices.find((choice) => choice.value === speedTierValue(currentId))
      : undefined;
  return {
    kind: "select",
    choices,
    ...(defaultChoice
      ? { defaultValue: defaultChoice.value, defaultLabel: defaultChoice.label }
      : {}),
  };
}

function blockOf(state: string): BotModelBlock | undefined {
  if (state === "ready") return undefined;
  if (state === "install" || state === "signIn" || state === "checking") return state;
  return "unavailable";
}

export function botModelChoices(
  providers: ReadonlyArray<ServerProvider>,
  settings: ServerSettings | null | undefined,
  nameOf: (provider: ServerProvider) => string,
): BotModelChoices {
  const ready: BotModelOption[] = [];
  const blocked: BotModelOption[] = [];
  for (const provider of providers) {
    const state = welcomeAgentState(provider, settings);
    // Turned off on purpose; the Harness page is where it comes back.
    if (state === "disabled") continue;
    const block = blockOf(state);
    const models = withoutPacliDefaultModel(provider, provider.models)
      .filter((model) => !model.isLegacy)
      .toSorted(
        (left, right) => Number(right.isDefault ?? false) - Number(left.isDefault ?? false),
      );
    for (const model of models) {
      const reasoning = botModelReasoning(model);
      const speed = botModelSpeed(model);
      (block ? blocked : ready).push({
        key: botModelKey(provider.instanceId, model.slug),
        harness: provider.instanceId,
        model: model.slug,
        name: model.name,
        provider: nameOf(provider),
        ...(block ? { blocked: block } : {}),
        ...(reasoning ? { reasoning } : {}),
        ...(speed ? { speed } : {}),
      });
    }
  }
  const options = [...ready, ...blocked];
  const fallback =
    settings === null || settings === undefined
      ? null
      : resolveProjectDefaultProviderModelSelection(providers, settings, null);
  const preferred = fallback ? botModelKey(fallback.instanceId, fallback.model) : null;
  const defaultKey = ready.find((option) => option.key === preferred)?.key ?? ready[0]?.key ?? null;
  return { options, defaultKey };
}

/**
 * The options with the bot's own model kept in the list even when the computer no longer has it,
 * so the picker never shows a different model than the bot runs with.
 */
export function withStoredModel(
  choices: BotModelChoices,
  stored: { readonly harness?: string | undefined; readonly model?: string | undefined },
): ReadonlyArray<BotModelOption> {
  if (!stored.harness || !stored.model) return choices.options;
  const key = botModelKey(stored.harness, stored.model);
  if (choices.options.some((option) => option.key === key)) return choices.options;
  return [
    {
      key,
      harness: stored.harness,
      model: stored.model,
      name: stored.model,
      provider: stored.harness,
      blocked: "unavailable",
    },
    ...choices.options,
  ];
}

/** The key the picker shows: the bot's own model, else the computer's default. */
export const chosenBotModelKey = (
  choices: BotModelChoices,
  stored: { readonly harness?: string | undefined; readonly model?: string | undefined },
): string | null =>
  stored.harness && stored.model ? botModelKey(stored.harness, stored.model) : choices.defaultKey;

export const botModelOfKey = (
  options: ReadonlyArray<BotModelOption>,
  key: string | null,
): BotModelOption | null => options.find((option) => option.key === key) ?? null;
