import type {
  EnvironmentId,
  ModelSelection,
  ProviderInstanceId,
  ProviderOptionSelection,
} from "@t3tools/contracts";
import type { ComposerThreadDraftState, DraftThreadState } from "~/composerDraftStore";
import { isPacProduct } from "../product";

export interface DraftModelPreferences {
  stickyModelSelectionByProvider: Partial<Record<ProviderInstanceId, ModelSelection>>;
  stickyOptionsByModelByProvider: Partial<
    Record<ProviderInstanceId, Partial<Record<string, ReadonlyArray<ProviderOptionSelection>>>>
  >;
  stickyActiveProvider: ProviderInstanceId | null;
}

export interface DraftModelPreferenceState extends DraftModelPreferences {
  pacModelsByEnvironment: Record<string, DraftModelPreferences>;
}

const EMPTY: DraftModelPreferences = {
  stickyModelSelectionByProvider: {},
  stickyOptionsByModelByProvider: {},
  stickyActiveProvider: null,
};

/** The old global preferences have no owner, so they cannot seed a new PAC computer. */
export function draftModelPreferences(
  state: DraftModelPreferenceState,
  environmentId: EnvironmentId | undefined,
): DraftModelPreferences {
  if (!isPacProduct()) return state;
  return environmentId && Object.hasOwn(state.pacModelsByEnvironment, environmentId)
    ? state.pacModelsByEnvironment[environmentId]!
    : EMPTY;
}

type ComposerModels = DraftModelPreferences & {
  draftsByThreadKey: Record<string, ComposerThreadDraftState>;
};

type ModelStore = ComposerModels &
  DraftModelPreferenceState & {
    draftThreadsByThreadKey: Record<string, DraftThreadState>;
  };

/**
 * Run the existing composer update with the owning computer's preferences.
 * Model picks and draft edits stay in the same store transaction, even for queued runs.
 */
export function createDraftModelSetter(
  set: (update: (state: ModelStore) => Partial<ModelStore>) => void,
  queuedThread: (id: string) => { readonly environmentId: EnvironmentId } | null,
) {
  return (
    target: string | { readonly environmentId: EnvironmentId | undefined },
    update: (state: ComposerModels) => Partial<ComposerModels>,
  ) => {
    if (!isPacProduct()) return set(update);
    set((state) => {
      const environmentId =
        typeof target === "string"
          ? (state.draftThreadsByThreadKey[target]?.environmentId ??
            queuedThread(target)?.environmentId)
          : target.environmentId;
      const preferences = draftModelPreferences(state, environmentId);
      const view = { ...preferences, draftsByThreadKey: state.draftsByThreadKey };
      const patch = update(view);
      if (patch === view) return state;
      const { draftsByThreadKey, ...changes } = patch;
      if (!environmentId || Object.keys(changes).length === 0) {
        return draftsByThreadKey ? { draftsByThreadKey } : state;
      }
      return {
        ...(draftsByThreadKey ? { draftsByThreadKey } : {}),
        pacModelsByEnvironment: {
          ...state.pacModelsByEnvironment,
          [environmentId]: { ...preferences, ...changes },
        },
      };
    });
  };
}
