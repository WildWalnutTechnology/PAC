import type { Category } from "./InstalledExtensions";
import type { AiosInventory } from "./useAiosInventory";

interface Source {
  readonly data: unknown;
  readonly error: unknown;
  readonly reload: () => void;
}

// Skills and connectors also include items installed outside PAC. Only
// publish a total once every applicable source has answered, even on a
// cold start before the resource's loading flag becomes true.
export function inventoryState(sources: readonly Source[]) {
  const failed = sources.filter((source) => source.error);
  if (failed.length) {
    return {
      phase: "error" as const,
      retry: () => {
        for (const source of failed) source.reload();
      },
    };
  }
  return {
    phase: sources.some((source) => source.data === undefined)
      ? ("loading" as const)
      : ("ready" as const),
  };
}

// A quick skills response can put live switches where slower tool rows will
// land. Reveal the active filter as a unit, including its initial sort order.
// A failed source has settled. A refresh with data can keep showing that data.
export function phoneInventoryView(
  sources: readonly Source[],
  ordering: readonly Source[],
  offline: boolean,
) {
  const state = inventoryState(sources);
  const waiting = [...sources, ...ordering].some(
    (source) => source.data === undefined && !source.error,
  );
  if (!offline && waiting) {
    return {
      phase: state.phase === "error" ? ("error" as const) : ("loading" as const),
      showRows: false,
    };
  }
  if (offline && state.phase === "loading") return { phase: "offline" as const, showRows: true };
  return { phase: state.phase, showRows: true };
}

export function inventorySources(data: AiosInventory, kind: Category): readonly Source[] {
  if (kind === "plugin") return [data.plugins];
  if (kind === "cli") return [data.cli];
  const primary = kind === "skill" ? data.skills : data.servers;
  const harness = data.harness[kind];
  return [primary, { data: harness.entries, error: harness.error, reload: harness.reload }];
}
