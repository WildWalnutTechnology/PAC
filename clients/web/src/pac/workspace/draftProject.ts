import { scopedProjectKey } from "@t3tools/client-runtime/environment";
import {
  deriveLogicalProjectKeyFromSettings,
  type ProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId, ScopedProjectRef } from "@t3tools/contracts";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { primaryEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { isPacProduct } from "../product";
import { readPacWorkspaceId } from "../workspaceScope";

/** A repository can be checked out on several computers. Only the upstream app shares a draft across them. */
export function draftProjectKey(
  ref: ScopedProjectRef,
  project: EnvironmentProject | undefined,
  settings: ProjectGroupingSettings,
): string {
  return project && !isPacProduct()
    ? deriveLogicalProjectKeyFromSettings(project, settings)
    : scopedProjectKey(ref);
}

/** Check both ends at dispatch time. Project and PR lookups can outlive the workspace. */
export function canTargetDraftWorkspace(
  target: { readonly environmentId: EnvironmentId },
  source?: { readonly environmentId: EnvironmentId },
): boolean {
  if (!isPacProduct()) return true;
  const current = readPacWorkspaceId(appAtomRegistry.get(primaryEnvironmentIdAtom));
  return current === target.environmentId && (!source || source.environmentId === current);
}

/** A stale mapping must never transfer another project's prompt or attachments. */
export function projectDraft<T extends ScopedProjectRef>(ref: ScopedProjectRef, draft: T | null) {
  return !isPacProduct() ||
    (draft?.environmentId === ref.environmentId && draft.projectId === ref.projectId)
    ? draft
    : null;
}
