import { useLayoutEffect, type RefObject } from "react";
import { useStoreSource } from "@/state/store-select";
import { engineDisplayName, modelsAwaitEngine } from "@/lib/engine-rail";
import { modelOptionLabel } from "@/lib/model-label";
import { t } from "@/lib/i18n";
import type { InstanceInfo, ModelSelection } from "@/state/store";

type Model = InstanceInfo["models"]["options"][number];
type EffortLevel = NonNullable<ModelSelection["effort"]>;
type Picker = {
  instances: readonly InstanceInfo[];
  selection: ModelSelection;
  levels: readonly EffortLevel[];
  levelLabel: (level: EffortLevel) => string;
  variants: readonly { id: string; label: string }[] | null;
  pick: (instance: InstanceInfo, model: string) => void;
  writeEffort: (level?: EffortLevel) => void;
  writeVariant: (variant?: string) => void;
  refresh: () => void;
  manage?: () => void;
  follow?: () => void;
  follows?: boolean;
  botName: string;
  botModel: string;
};

function disabledReason(instance: InstanceInfo, model: Model) {
  if (instance.policy || model.orgBlocked) return t("model.orgBlocked");
  if (model.needsCliUpdate !== undefined) return t("chat.claudeUpdate.offer");
  if (instance.snapshot.state !== "available") return t("model.setupRequired");
  if (!model.custom && instance.snapshot.authenticated === false) return t("model.signInRequired");
  return null;
}

// This is the entire wire format. Never expose account records, credentials or CLI settings.
function catalog(picker: Picker) {
  const { selection, levels, variants } = picker;
  return {
    instanceId: selection.instanceId,
    model: selection.model,
    level: (variants ? selection.variant : selection.effort) ?? null,
    levelLabel: t("model.effort.label"),
    defaultLabel: t(variants ? "model.variant.session" : "model.simple.auto"),
    levels: variants ?? levels.map((id) => ({ id, label: picker.levelLabel(id) })),
    manage: !!picker.manage,
    follows: picker.follows ?? null,
    followLabel: t("model.useBotModel", { name: picker.botName }),
    botModel: picker.botModel,
    providers: picker.instances.map((instance) => ({
      id: instance.instanceId,
      // Existing PAC clients match non-default instances by their workspace driver.
      driver:
        instance.instanceId === "pacli" && instance.driverKind === "piAgent"
          ? "pi"
          : instance.driverKind,
      name: engineDisplayName(instance),
      installed: instance.snapshot.state === "available",
      authenticated: instance.snapshot.authenticated ?? null,
      models: instance.models.options.map((option) => ({
        id: option.id,
        name: modelOptionLabel(option),
        custom: !!option.custom,
        preferred: option.id === instance.models.default,
        disabled: disabledReason(instance, option),
      })),
    })),
  };
}

// The frame validates against the current thread again. A displayed choice may
// have gone stale, and only the original picker knows when to request approval.
function apply(picker: Picker, command: Record<string, unknown>) {
  const { selection, instances, levels, variants } = picker;
  if (command.fromInstance !== selection.instanceId || command.fromModel !== selection.model)
    return;
  switch (command.action) {
    case "refresh-models":
      picker.refresh();
      break;
    case "manage-models":
      picker.manage?.();
      break;
    case "follow-model":
      if (picker.follows === false) picker.follow?.();
      break;
    case "pick-model": {
      const provider = instances.find((item) => item.instanceId === command.provider);
      const model = provider?.models.options.find((item) => item.id === command.model);
      if (provider && model && !disabledReason(provider, model)) picker.pick(provider, model.id);
      break;
    }
    case "pick-level": {
      const provider = instances.find((item) => item.instanceId === selection.instanceId);
      const model = provider?.models.options.find((item) => item.id === selection.model);
      if (!provider || provider.policy || (model && disabledReason(provider, model))) return;
      if (variants) {
        const variant = variants.find((item) => item.id === command.level);
        if (variant || command.level === null) picker.writeVariant(variant?.id);
      } else if (levels.length) {
        const level = levels.find((item) => item === command.level);
        if (level || command.level === null) picker.writeEffort(level);
      }
      break;
    }
  }
}

const bridges = new WeakMap<Element, { state: ReturnType<typeof catalog>; picker: Picker }>();
export function pacModelBridge(shell: Element) {
  const root = shell.querySelector(".pac-bot-model");
  const entry = root && bridges.get(root);
  if (!entry) return null;
  return {
    state: entry.state,
    handle: (command: Record<string, unknown>) => apply(entry.picker, command),
  };
}

const refreshing = new WeakSet<ReturnType<typeof useStoreSource>>();

async function refreshCatalog(store: ReturnType<typeof useStoreSource>) {
  if (refreshing.has(store)) return;
  refreshing.add(store);
  try {
    // The instance may have been enabled since the last render. Empty catalogs
    // are absent from pickerInstances, so inspect the newly loaded raw list.
    await store.refreshInstances({ cached: true, reportErrors: true });
    const pacli = store
      .getState()
      .instances.find((item) => item.instanceId === "pacli" && item.driverKind === "piAgent");
    if (
      pacli &&
      !pacli.policy &&
      pacli.snapshot.state === "available" &&
      pacli.snapshot.authenticated !== false &&
      (!pacli.models.options.length || modelsAwaitEngine(pacli))
    ) {
      await store.refreshModels(pacli.instanceId);
    }
  } finally {
    refreshing.delete(store);
  }
}

export function usePacModelBridge(
  root: RefObject<HTMLDivElement | null>,
  input: Omit<Picker, "refresh">,
) {
  const store = useStoreSource();
  useLayoutEffect(() => {
    const el = root.current;
    if (!el?.classList.contains("pac-bot-model")) return;
    const picker = { ...input, refresh: () => void refreshCatalog(store).catch(() => {}) };
    bridges.set(el, { state: catalog(picker), picker });
    el.dispatchEvent(new Event("pac-model-change", { bubbles: true }));
    return () => {
      bridges.delete(el);
    };
  });
}
