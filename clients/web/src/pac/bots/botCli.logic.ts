/**
 * CLI-first selection logic for bots: groups models by Harness CLI (provider instance), resolves
 * each CLI's default model, and determines the highest automation permission mode a CLI offers.
 */
import type { RuntimeMode } from "@t3tools/contracts";
import type { PermissionMode } from "@t3tools/pac-contracts";

import {
  botModelKey,
  type BotModelBlock,
  type BotModelChoices,
  type BotModelOption,
} from "./botModels.logic";

export interface BotCliOption {
  readonly harness: string;
  readonly name: string;
  readonly blocked?: BotModelBlock;
  readonly models: ReadonlyArray<BotModelOption>;
  readonly defaultModel: BotModelOption | null;
}

export interface BotCliChoices {
  readonly clis: ReadonlyArray<BotCliOption>;
  /** The computer's default ready CLI, or null when no CLI is ready. */
  readonly defaultHarness: string | null;
}

export const FOLLOW_COMPUTER_DEFAULT = "__follow_default__";
export const CLI_DEFAULT_MODEL = "__cli_default__";
export const MODEL_DEFAULT_EFFORT = "__model_default__";
export const MODEL_DEFAULT_SPEED = "__model_default_speed__";

/** Keeps a chosen thinking level when the next model offers it; otherwise resets to model default. */
export function resolveEffortForModel(
  model: BotModelOption | null | undefined,
  effort: string | null | undefined,
): string | null {
  if (!effort) return null;
  return model?.reasoning?.choices.some((choice) => choice.value === effort) ? effort : null;
}

/** Keeps a chosen speed tier when the next model offers it; otherwise resets to model default. */
export function resolveSpeedForModel(
  model: BotModelOption | null | undefined,
  speed: string | null | undefined,
): string | null {
  if (!speed) return null;
  return model?.speed?.choices.some((choice) => choice.value === speed) ? speed : null;
}

function withStoredEffort(
  model: BotModelOption,
  effort: string | null | undefined,
): BotModelOption {
  if (!effort || model.reasoning?.choices.some((choice) => choice.value === effort)) return model;
  return {
    ...model,
    reasoning: {
      kind: model.reasoning?.kind ?? "select",
      ...(model.reasoning?.defaultValue ? { defaultValue: model.reasoning.defaultValue } : {}),
      ...(model.reasoning?.defaultLabel ? { defaultLabel: model.reasoning.defaultLabel } : {}),
      choices: [{ value: effort, label: effort }, ...(model.reasoning?.choices ?? [])],
    },
  };
}

function withStoredSpeed(model: BotModelOption, speed: string | null | undefined): BotModelOption {
  if (!speed || model.speed?.choices.some((choice) => choice.value === speed)) return model;
  return {
    ...model,
    speed: {
      kind: model.speed?.kind ?? "select",
      ...(model.speed?.defaultValue ? { defaultValue: model.speed.defaultValue } : {}),
      ...(model.speed?.defaultLabel ? { defaultLabel: model.speed.defaultLabel } : {}),
      choices: [{ value: speed, label: speed }, ...(model.speed?.choices ?? [])],
    },
  };
}

/** Applies a bot's stored thinking level and speed tier so the picker shows what the bot runs with. */
function withStoredTraits(
  model: BotModelOption,
  stored: {
    readonly effort?: string | null | undefined;
    readonly speed?: string | null | undefined;
  },
): BotModelOption {
  return withStoredSpeed(withStoredEffort(model, stored.effort), stored.speed);
}

export function botCliChoices(choices: BotModelChoices): BotCliChoices {
  const byHarness = new Map<
    string,
    { name: string; blocked?: BotModelBlock; models: BotModelOption[] }
  >();
  for (const option of choices.options) {
    let entry = byHarness.get(option.harness);
    if (!entry) {
      entry = {
        name: option.provider,
        ...(option.blocked ? { blocked: option.blocked } : {}),
        models: [],
      };
      byHarness.set(option.harness, entry);
    }
    entry.models.push(option);
  }

  const defaultPair = choices.defaultKey ? choices.defaultKey.split("\n") : null;
  const preferredHarness = defaultPair?.[0] ?? null;
  const preferredModel = defaultPair?.[1] ?? null;

  const ready: BotCliOption[] = [];
  const blocked: BotCliOption[] = [];
  for (const [harness, entry] of byHarness) {
    const preferred =
      harness === preferredHarness && preferredModel
        ? entry.models.find((m) => m.model === preferredModel)
        : undefined;
    const cli: BotCliOption = {
      harness,
      name: entry.name,
      ...(entry.blocked ? { blocked: entry.blocked } : {}),
      models: entry.models,
      defaultModel: preferred ?? entry.models[0] ?? null,
    };
    (entry.blocked ? blocked : ready).push(cli);
  }

  const clis = [...ready, ...blocked];
  const defaultHarness =
    ready.find((cli) => cli.harness === preferredHarness)?.harness ?? ready[0]?.harness ?? null;
  return { clis, defaultHarness };
}

/**
 * Keeps a bot's stored CLI and model visible even if the host computer no longer exposes them, so
 * the picker never misrepresents what the bot is configured to run with.
 */
export function withStoredCli(
  choices: BotCliChoices,
  stored: {
    readonly harness?: string | null | undefined;
    readonly model?: string | null | undefined;
    readonly effort?: string | null | undefined;
    readonly speed?: string | null | undefined;
  },
): ReadonlyArray<BotCliOption> {
  if (!stored.harness) {
    if (!stored.effort && !stored.speed) return choices.clis;
    return choices.clis.map((cli) =>
      cli.harness === choices.defaultHarness && cli.defaultModel
        ? {
            ...cli,
            defaultModel: withStoredTraits(cli.defaultModel, stored),
            models: cli.models.map((m) =>
              m.key === cli.defaultModel?.key ? withStoredTraits(m, stored) : m,
            ),
          }
        : cli,
    );
  }
  const existing = choices.clis.find((cli) => cli.harness === stored.harness);
  if (!existing) {
    const baseFallback: BotModelOption | null = stored.model
      ? {
          key: botModelKey(stored.harness, stored.model),
          harness: stored.harness,
          model: stored.model,
          name: stored.model,
          provider: stored.harness,
          blocked: "unavailable",
        }
      : stored.effort || stored.speed
        ? {
            key: botModelKey(stored.harness, "default"),
            harness: stored.harness,
            model: "default",
            name: stored.harness,
            provider: stored.harness,
            blocked: "unavailable",
          }
        : null;
    const fallbackModel = baseFallback ? withStoredTraits(baseFallback, stored) : null;
    return [
      {
        harness: stored.harness,
        name: stored.harness,
        blocked: "unavailable",
        models: fallbackModel && stored.model ? [fallbackModel] : [],
        defaultModel: fallbackModel,
      },
      ...choices.clis,
    ];
  }
  if (stored.model && !existing.models.some((m) => m.model === stored.model)) {
    const customModel = withStoredTraits(
      {
        key: botModelKey(existing.harness, stored.model),
        harness: existing.harness,
        model: stored.model,
        name: stored.model,
        provider: existing.name,
      },
      stored,
    );
    return choices.clis.map((cli) =>
      cli.harness === existing.harness ? { ...cli, models: [customModel, ...cli.models] } : cli,
    );
  }
  if (stored.effort || stored.speed) {
    return choices.clis.map((cli) => {
      if (cli.harness !== existing.harness) return cli;
      const targetModel = stored.model ?? cli.defaultModel?.model;
      if (!targetModel) return cli;
      return {
        ...cli,
        models: cli.models.map((m) => (m.model === targetModel ? withStoredTraits(m, stored) : m)),
        defaultModel:
          cli.defaultModel && cli.defaultModel.model === targetModel
            ? withStoredTraits(cli.defaultModel, stored)
            : cli.defaultModel,
      };
    });
  }
  return choices.clis;
}

const HIGHEST_ORDER: ReadonlyArray<PermissionMode> = [
  "full-access",
  "auto",
  "auto-accept-edits",
  "supervised",
];

/** Highest automation permission mode the active CLI supports (defaults to full-access). */
export function highestAutomationMode(
  supportedModes: ReadonlyArray<RuntimeMode> | undefined,
): PermissionMode {
  if (!supportedModes || supportedModes.length === 0) return "full-access";
  for (const mode of HIGHEST_ORDER) {
    const runtime: RuntimeMode = mode === "supervised" ? "approval-required" : mode;
    if (supportedModes.includes(runtime)) return mode;
  }
  return "supervised";
}

export function isFullAutoMode(
  runtimeMode: RuntimeMode,
  supportedModes: ReadonlyArray<RuntimeMode> | undefined,
): boolean {
  const highest = highestAutomationMode(supportedModes);
  const highestRuntime: RuntimeMode = highest === "supervised" ? "approval-required" : highest;
  return runtimeMode === highestRuntime && runtimeMode !== "approval-required";
}
