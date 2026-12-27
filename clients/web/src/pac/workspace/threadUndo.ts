import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import * as ThreadUndo from "@t3tools/client-runtime/state/thread-undo";
import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { primaryEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { isPacProduct } from "../product";
import { readPacWorkspaceId, subscribePacWorkspaceChange } from "../workspaceScope";

// A reply from before an A → B → A round trip still belongs to the old visit.
let visit = 0;
const unsubscribe = subscribePacWorkspaceChange(() => {
  visit++;
});
if (import.meta.hot) import.meta.hot.dispose(unsubscribe);

export function captureThreadWorkspace() {
  const started = visit;
  return (target?: { readonly environmentId: EnvironmentId | undefined }) =>
    !isPacProduct() ||
    (started === visit &&
      (!target ||
        readPacWorkspaceId(appAtomRegistry.get(primaryEnvironmentIdAtom)) ===
          target.environmentId));
}

/** Keep the upstream per-thread invalidation rules, including when two actions race. */
export function beginThreadUndo(
  kind: string,
  target:
    | ScopedThreadRef
    | { readonly environmentId: EnvironmentId | undefined; readonly draftKey: string },
) {
  const inWorkspace = captureThreadWorkspace();
  if (!inWorkspace(target)) return null;
  const claim = ThreadUndo.begin(
    kind,
    "draftKey" in target ? target.draftKey : scopedThreadKey(target),
  );
  return {
    ...claim,
    isCurrent: () => inWorkspace(target) && claim.isCurrent(),
    result<A, E>(result: AtomCommandResult<A, E>) {
      return inWorkspace(target) ? result : AsyncResult.failure(Cause.interrupt());
    },
  };
}
