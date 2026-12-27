import {
  ModelSelection,
  ProviderInstanceId,
  ProviderOptionSelections,
  type EnvironmentId,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import type { DraftModelPreferences, DraftModelPreferenceState } from "./draftModelPreferences";

const Models = Schema.Struct({
  stickyModelSelectionByProvider: Schema.Record(ProviderInstanceId, ModelSelection),
  stickyOptionsByModelByProvider: Schema.Record(
    ProviderInstanceId,
    Schema.Record(Schema.String, ProviderOptionSelections),
  ),
  stickyActiveProvider: Schema.NullOr(ProviderInstanceId),
});
const ByEnvironment = Schema.Record(Schema.String, Models);
const isByEnvironment = Schema.is(ByEnvironment);
type SavedModels = typeof Models.Type;
type SavedByEnvironment = typeof ByEnvironment.Type;
type SavedState = { readonly pacModelsByEnvironment?: SavedByEnvironment };
export const fields = { pacModelsByEnvironment: Schema.optionalKey(ByEnvironment) };

/** Compare each computer's edits with this tab's baseline, just like the drafts themselves. */
export function merge(
  stored: SavedState,
  local: SavedState,
  baseline: SavedState,
  mergeRecord: (
    stored: SavedByEnvironment | undefined,
    local: SavedByEnvironment,
    baseline: SavedByEnvironment,
  ) => SavedByEnvironment,
): SavedState {
  if (!local.pacModelsByEnvironment && !stored.pacModelsByEnvironment) return {};
  return {
    pacModelsByEnvironment: mergeRecord(
      stored.pacModelsByEnvironment,
      local.pacModelsByEnvironment ?? {},
      baseline.pacModelsByEnvironment ?? {},
    ),
  };
}

type Compact<Key extends keyof SavedModels> = (
  value: DraftModelPreferences[Key],
) => SavedModels[Key];

export function persist(
  state: DraftModelPreferenceState,
  compactSelections: Compact<"stickyModelSelectionByProvider">,
  compactOptions: Compact<"stickyOptionsByModelByProvider">,
): SavedState {
  const entries = Object.entries(state.pacModelsByEnvironment);
  if (!entries.length) return {};
  return {
    pacModelsByEnvironment: Object.fromEntries(
      entries.map(([id, models]) => [
        id,
        {
          stickyModelSelectionByProvider: compactSelections(models.stickyModelSelectionByProvider),
          stickyOptionsByModelByProvider: compactOptions(models.stickyOptionsByModelByProvider),
          stickyActiveProvider: models.stickyActiveProvider,
        },
      ]),
    ),
  };
}

export function normalize(state: SavedState): SavedState {
  return isByEnvironment(state.pacModelsByEnvironment)
    ? { pacModelsByEnvironment: state.pacModelsByEnvironment }
    : {};
}

export function restore(state?: SavedState) {
  return { pacModelsByEnvironment: state?.pacModelsByEnvironment ?? {} };
}

export function clear(state: DraftModelPreferenceState, environmentId: EnvironmentId) {
  const { [environmentId]: _removed, ...pacModelsByEnvironment } = state.pacModelsByEnvironment;
  return { pacModelsByEnvironment };
}
