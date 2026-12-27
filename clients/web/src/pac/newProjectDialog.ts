import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId } from "@t3tools/contracts";
import { create } from "zustand";
import type { PacNewProjectMode } from "./workspace/newProjectDialog.logic";

type OnWorkspaceCreated = (
  project: Pick<EnvironmentProject, "environmentId" | "id">,
) => Promise<void>;

/**
 * Opens the PAC "新建项目" dialog (choose a computer, then clone / open a folder / empty
 * project). The sidebar's "+" and the new-thread project picker call `open`; the dialog
 * component (mounted once at the app root) reads the state.
 */
interface PacNewProjectDialogState {
  readonly isOpen: boolean;
  readonly workspace: boolean;
  readonly initialMode: PacNewProjectMode | null;
  readonly onWorkspaceCreated: OnWorkspaceCreated | null;
  /** Computer preselected in step 1, when the caller already knows it. */
  readonly environmentId: EnvironmentId | null;
  /** Device preselected in step 2 ("where the work happens"), by slug. */
  readonly deviceSlug: string | null;
  /** A pending Work draft locks the destination to its own computer. */
  readonly onWorkProject: ((project: EnvironmentProject) => Promise<void>) | null;
  readonly onSpaceProject: ((project: EnvironmentProject) => void) | null;
  open(input?: {
    readonly workspace?: boolean;
    readonly initialMode?: PacNewProjectMode;
    readonly onWorkspaceCreated?: OnWorkspaceCreated;
    readonly environmentId?: EnvironmentId | null;
    readonly deviceSlug?: string | null;
    readonly onSpaceProject?: (project: EnvironmentProject) => void;
    readonly onWorkProject?: (project: EnvironmentProject) => Promise<void>;
  }): void;
  close(): void;
}

export const usePacNewProjectDialog = create<PacNewProjectDialogState>((set) => ({
  isOpen: false,
  workspace: false,
  initialMode: null,
  onWorkspaceCreated: null,
  environmentId: null,
  deviceSlug: null,
  onWorkProject: null,
  onSpaceProject: null,
  open: (input) =>
    set({
      isOpen: true,
      // Space shares the setup steps, then opens the project instead of a new chat.
      workspace: input?.workspace === true || !!input?.onSpaceProject,
      initialMode: input?.initialMode ?? null,
      onWorkspaceCreated: input?.onWorkspaceCreated ?? null,
      environmentId: input?.environmentId ?? null,
      deviceSlug: input?.deviceSlug ?? null,
      onWorkProject: input?.onWorkProject ?? null,
      onSpaceProject: input?.onSpaceProject ?? null,
    }),
  close: () =>
    set({
      isOpen: false,
      workspace: false,
      initialMode: null,
      onWorkspaceCreated: null,
      environmentId: null,
      deviceSlug: null,
      onWorkProject: null,
      onSpaceProject: null,
    }),
}));
