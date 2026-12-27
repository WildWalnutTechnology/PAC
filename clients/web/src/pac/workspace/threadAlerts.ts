import type { EnvironmentId } from "@t3tools/contracts";
import type { AtomRegistry } from "effect/reactivity";
import { primaryEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { isPacProduct } from "../product";
import { readPacWorkspaceId, subscribePacWorkspaceChange } from "../workspaceScope";

/** Both alert services outlive the React workspace. Start a silent baseline on each entry. */
export function watchThreadWorkspace(
  registry: AtomRegistry.AtomRegistry,
  start: (includes: (environmentId: EnvironmentId) => boolean) => () => void,
): () => void {
  if (!isPacProduct()) return start(() => true);

  let current: string | null = null;
  let stop: (() => void) | undefined;
  const sync = () => {
    const next = readPacWorkspaceId(registry.get(primaryEnvironmentIdAtom));
    if (next === current) return;
    stop?.();
    current = next;
    if (next === null) {
      stop = undefined;
      return;
    }
    // Clicks and decoded sounds can arrive even after a round trip to the same computer.
    let active = true;
    const dispose = start((id) => active && id === next);
    stop = () => {
      active = false;
      dispose();
    };
  };
  const unsubscribeComputer = subscribePacWorkspaceChange(sync);
  const unsubscribePrimary = registry.subscribe(primaryEnvironmentIdAtom, sync);
  sync();
  return () => {
    unsubscribeComputer();
    unsubscribePrimary();
    stop?.();
  };
}
