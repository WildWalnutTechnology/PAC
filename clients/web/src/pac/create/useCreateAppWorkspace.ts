import { appUsage } from "../analytics";
import {
  scopedProjectKey,
  scopedThreadKey,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import {
  deriveLogicalProjectKeyFromSettings,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type ScopedProjectRef,
} from "@t3tools/contracts";
import { useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";

import {
  DraftId,
  readComposerDraftPrompt,
  useComposerDraftStore,
  type ComposerThreadTarget,
} from "~/composerDraftStore";
import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { getClientSettings } from "~/hooks/useSettings";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { readThreadShell } from "~/state/entities";
import { primaryEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { readEnvironmentScope } from "~/state/session";
import { useEnvironmentShellStatus } from "~/state/shell";
import { isPacApiError } from "../api";
import { pacApiFor } from "../usePacApi";
import { addWorkspaceToast } from "../workspace/workspaceToast";
import { readPacWorkspaceId, selectPacComputer } from "../workspaceScope";
import { createAppPrompt, hasCreateAppMention } from "./appDraft";
import { openAppProject, useAppProjectOpening } from "./appProject";

export function attachCreateApp(target: ComposerThreadTarget, label: string) {
  const prompt = readComposerDraftPrompt(target) ?? "";
  if (!hasCreateAppMention(prompt)) {
    useComposerDraftStore.getState().setPrompt(target, createAppPrompt(label) + prompt);
  }
}

/** Opening a second draft unmaps the first one without discarding its contents. */
export function findCreateAppDraft(ref: ScopedProjectRef, logicalKey: string): DraftId | null {
  const store = useComposerDraftStore.getState();
  const key = scopedProjectKey(ref);
  let latest: { draftId: DraftId; createdAt: string } | undefined;
  for (const [id, draft] of Object.entries(store.draftThreadsByThreadKey)) {
    if (
      draft.environmentId !== ref.environmentId ||
      draft.projectId !== ref.projectId ||
      (draft.logicalProjectKey !== key && draft.logicalProjectKey !== logicalKey) ||
      draft.group ||
      draft.promotedTo ||
      !hasCreateAppMention(store.draftsByThreadKey[id]?.prompt ?? "")
    )
      continue;
    const thread = scopeThreadRef(ref.environmentId, draft.threadId);
    if (store.backgroundSubmissionThreadKeys[scopedThreadKey(thread)] || readThreadShell(thread))
      continue;
    if (!latest || draft.createdAt >= latest.createdAt) {
      latest = { draftId: DraftId.make(id), createdAt: draft.createdAt };
    }
  }
  return latest?.draftId ?? null;
}

const currentWorkspace = () => readPacWorkspaceId(appAtomRegistry.get(primaryEnvironmentIdAtom));

export function useCreateAppWorkspace(environmentId: EnvironmentId | null) {
  const gt = useGT();
  const router = useRouter();
  const openDraft = useNewThreadHandler();
  const status = useEnvironmentShellStatus(environmentId);
  const opening = useAppProjectOpening(environmentId);

  const start = async () => {
    if (opening) return;
    const api = environmentId && pacApiFor(environmentId);
    if (!environmentId || status !== "live" || !api) {
      addWorkspaceToast({ type: "error", title: gt`No computer connected` });
      return;
    }
    if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) {
      addWorkspaceToast({ type: "error", title: gt`This connection cannot add projects.` });
      return;
    }
    const workspace = currentWorkspace();
    if (workspace !== null && workspace !== environmentId) return;
    appUsage(environmentId).action("app_create_requested");
    selectPacComputer(environmentId);
    const location = router.state.location;
    const name = gt`My apps`;
    await openAppProject(environmentId, name, api, async (ref, project, commitError) => {
      if (environmentId !== currentWorkspace() || router.state.location !== location) return;
      if (commitError) {
        addWorkspaceToast({
          type: "warning",
          title: gt`Created ${{ name }} without a first commit`,
          description: commitError,
        });
      }
      const draftId = findCreateAppDraft(
        ref,
        deriveLogicalProjectKeyFromSettings(
          project,
          selectProjectGroupingSettings(getClientSettings()),
        ),
      );
      if (draftId) {
        await router.navigate({ to: "/draft/$draftId", params: { draftId } });
      } else {
        await openDraft(ref, { prompt: createAppPrompt(gt`Create app`) });
      }
    }).catch((cause: unknown) => {
      if (environmentId !== currentWorkspace() || router.state.location !== location) return;
      const oldAco = isPacApiError(cause) && (cause.status === 404 || cause.status === 405);
      addWorkspaceToast({
        type: "error",
        title: gt`Failed to open project`,
        description: oldAco
          ? gt`Update ACO to create apps in this workspace.`
          : cause instanceof Error
            ? cause.message
            : String(cause),
      });
    });
  };
  return { opening, start };
}
