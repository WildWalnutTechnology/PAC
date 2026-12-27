import { lazy, Suspense } from "react";
import { useStore } from "zustand";

import { usePacComputer } from "../usePacApi";
import { matchesPacWorkspace, useSelectedComputer } from "../workspaceScope";
import { uploadsFor } from "./uploadSession";

const ConflictDialog = lazy(() =>
  import("./FileDialogs").then(({ ConflictDialog }) => ({ default: ConflictDialog })),
);

/** One dialog per active workspace. Parked desktop windows keep their uploads, never their portals. */
export function UploadConflictHost() {
  const { computer } = usePacComputer();
  const selection = useSelectedComputer();
  const id = computer?.environmentId ?? null;
  const session = uploadsFor(id);
  const conflict = useStore(session.store, (state) => state.conflict);
  if (id === null || !conflict) return null;
  return (
    <Suspense fallback={null}>
      <ConflictDialog
        key={JSON.stringify([id, conflict.itemId])}
        conflict={{
          ...conflict,
          resolve: (choice, forAll) => {
            if (
              !matchesPacWorkspace(id, selection) ||
              session.store.getState().conflict !== conflict
            )
              return;
            conflict.resolve(choice, forAll);
          },
        }}
      />
    </Suspense>
  );
}
