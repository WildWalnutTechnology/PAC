import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { type EnvironmentId, ProjectId, type ScopedProjectRef } from "@t3tools/contracts";
import { APPS, type AppWorkspaceRequest, type AppWorkspaceResponse } from "@t3tools/pac-contracts";
import * as Schema from "effect/Schema";
import { create } from "zustand";

import { readLocalStorageValue } from "~/hooks/useLocalStorage";
import { waitForProject } from "~/state/entities";
import type { PacApi } from "../api";
import { subscribePacWorkspaceChange } from "../workspaceScope";

const legacyId = Schema.NullOr(Schema.String.check(Schema.isUUID(4)));

// The desktop launcher and the application sidebar mount independently.
const useOpening = create<ReadonlyMap<EnvironmentId, Promise<void>>>(() => new Map());

export function useAppProjectOpening(environmentId: EnvironmentId | null) {
  return useOpening((requests) => environmentId !== null && requests.has(environmentId));
}

export function openAppProject(
  environmentId: EnvironmentId,
  name: string,
  api: PacApi,
  open: (ref: ScopedProjectRef, project: EnvironmentProject, commitError?: string) => Promise<void>,
): Promise<void> {
  const running = useOpening.getState().get(environmentId);
  if (running) return running;
  const visit = new AbortController();
  const forget = () => {
    if (useOpening.getState().get(environmentId) !== request) return;
    const next = new Map(useOpening.getState());
    next.delete(environmentId);
    useOpening.setState(next, true);
  };
  // Invalidate this visit synchronously even on an A → B → A switch. A new visit can retry.
  const unsubscribe = subscribePacWorkspaceChange(() => {
    visit.abort();
    forget();
  });
  const resolve = async () => {
    const id = readLocalStorageValue(`pac:create-app-project:v1:${environmentId}`, null, legacyId);
    const input: AppWorkspaceRequest = { name, ...(id ? { legacyProjectId: id } : {}) };
    const result = await api.post<AppWorkspaceResponse>(APPS.workspace, input, {
      signal: visit.signal,
    });
    if (visit.signal.aborted) return;
    const ref = scopeProjectRef(environmentId, ProjectId.make(result.projectId));
    const project = await waitForProject(ref);
    if (!visit.signal.aborted && !project.archivedAt) await open(ref, project, result.commitError);
  };
  const request = resolve()
    .catch((error: unknown) => {
      if (!visit.signal.aborted) throw error;
    })
    .finally(() => {
      unsubscribe();
      forget();
    });
  useOpening.setState(new Map(useOpening.getState()).set(environmentId, request), true);
  return request;
}
