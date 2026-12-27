import {
  getAddProjectInitialQuery,
  getCloneDestinationPath,
  getCloneDirectoryLeafName,
  getCloneDirectoryPath,
  getNewProjectPathPreview,
  normalizePastedCloneUrl,
} from "@t3tools/client-runtime/operations/projects";
import {
  inferProjectTitleFromPath,
  resolveProjectPathForDispatch,
} from "@t3tools/client-runtime/state/projects";
import type { EnvironmentId } from "@t3tools/contracts";

import { pacLinkProjectName, type PacWorkDevice } from "./computerLink.logic";
import type { PacComputer } from "./computers.logic";

export type PacNewProjectMode = "clone" | "folder" | "empty";

export const PAC_NEW_PROJECT_MODES: ReadonlyArray<PacNewProjectMode> = ["clone", "folder", "empty"];

/** `github.com/owner/repo` reads as a URL without its scheme; everything else goes through upstream's rules. */
export function normalizePacRepositoryInput(input: string): string {
  const trimmed = input.trim();
  if (trimmed.length === 0) return "";
  const isBareHostPath =
    !trimmed.includes("://") && !trimmed.includes("@") && /^[\w-]+(\.[\w-]+)+\/\S+$/.test(trimmed);
  return normalizePastedCloneUrl(isBareHostPath ? `https://${trimmed}` : trimmed);
}

/** Step 1's selection: the caller's computer when it can take a project, else the first that can. */
export function defaultPacComputerId(
  computers: ReadonlyArray<Pick<PacComputer, "environmentId" | "status">>,
  preferred: EnvironmentId | null,
): EnvironmentId | null {
  const online = computers.filter((computer) => computer.status === "online");
  return (
    online.find((computer) => computer.environmentId === preferred)?.environmentId ??
    online[0]?.environmentId ??
    null
  );
}

export type PacNewProjectBlocker =
  | "computer"
  | "offline"
  | "device"
  | "repository"
  | "folder"
  | "name";

export type PacNewProjectPlan =
  | { readonly ok: false; readonly blocker: PacNewProjectBlocker }
  | {
      readonly ok: true;
      readonly kind: "clone";
      readonly environmentId: EnvironmentId;
      readonly name: string;
      readonly remoteUrl: string;
      readonly destinationPath: string;
    }
  | {
      readonly ok: true;
      readonly kind: "folder";
      readonly environmentId: EnvironmentId;
      readonly name: string;
      readonly path: string;
    }
  | {
      /** A folder on one of the account's devices, worked on by the cloud computer over ssh. */
      readonly ok: true;
      readonly kind: "device";
      readonly environmentId: EnvironmentId;
      readonly slug: string;
      readonly name: string;
      readonly remotePath: string;
    }
  | {
      readonly ok: true;
      readonly kind: "empty";
      readonly environmentId: EnvironmentId;
      readonly name: string;
      /** Where upstream will put it; null when the computer has not said. */
      readonly pathPreview: string | null;
    };

export interface PacNewProjectForm {
  readonly mode: PacNewProjectMode;
  readonly computer:
    | (Pick<PacComputer, "environmentId" | "status"> & Partial<Pick<PacComputer, "platform">>)
    | null;
  /** The device to work on through the computer; null works on the computer itself. */
  readonly device?: Pick<PacWorkDevice, "slug" | "blocker"> | null;
  readonly repository: string;
  /** The parent folder picked with "Change"; null keeps the computer's default. */
  readonly destinationDirectory: string | null;
  readonly folderPath: string;
  readonly name: string;
  readonly baseDirectory: string | null | undefined;
  readonly ghqCloneLayout: boolean;
  readonly newProjectsRoot: string | null | undefined;
}

/** What "Create project" will do with the form as it stands, or the first thing still missing. */
export function resolvePacNewProjectPlan(form: PacNewProjectForm): PacNewProjectPlan {
  if (form.computer === null) return { ok: false, blocker: "computer" };
  if (form.computer.status !== "online") return { ok: false, blocker: "offline" };
  const environmentId = form.computer.environmentId;

  if (form.device) {
    if (form.device.blocker !== null) return { ok: false, blocker: "device" };
    const remotePath = form.folderPath.trim();
    const name = pacLinkProjectName(remotePath);
    if (name.length === 0) return { ok: false, blocker: "folder" };
    return { ok: true, kind: "device", environmentId, slug: form.device.slug, name, remotePath };
  }

  if (form.mode === "clone") {
    const remoteUrl = normalizePacRepositoryInput(form.repository);
    const picked = form.destinationDirectory?.trim() ?? "";
    // A picked folder is the parent, so only the repository's own folder name goes below it.
    const directoryName =
      picked.length > 0
        ? getCloneDirectoryLeafName(remoteUrl, form.ghqCloneLayout)
        : getCloneDirectoryPath(remoteUrl, form.ghqCloneLayout);
    if (remoteUrl.length === 0 || directoryName.length === 0) {
      return { ok: false, blocker: "repository" };
    }
    const destinationPath = resolveProjectPathForDispatch(
      getCloneDestinationPath(
        picked.length > 0 ? picked : getAddProjectInitialQuery(form.baseDirectory),
        directoryName,
      ),
      form.baseDirectory,
      form.computer.platform ?? "linux",
    );
    return {
      ok: true,
      kind: "clone",
      environmentId,
      name: inferProjectTitleFromPath(destinationPath),
      remoteUrl,
      destinationPath,
    };
  }

  if (form.mode === "folder") {
    const path = resolveProjectPathForDispatch(
      form.folderPath,
      form.baseDirectory,
      form.computer.platform ?? "linux",
    );
    if (path.length === 0) return { ok: false, blocker: "folder" };
    return { ok: true, kind: "folder", environmentId, name: inferProjectTitleFromPath(path), path };
  }

  const name = form.name.trim();
  if (name.length === 0) return { ok: false, blocker: "name" };
  return {
    ok: true,
    kind: "empty",
    environmentId,
    name,
    pathPreview: form.newProjectsRoot ? getNewProjectPathPreview(form.newProjectsRoot, name) : null,
  };
}

/** The path shown on the destination row before the form is complete. */
export function pacDestinationPreview(form: PacNewProjectForm): string {
  const plan = resolvePacNewProjectPlan({
    ...form,
    computer: form.computer ? { ...form.computer, status: "online" } : null,
  });
  if (plan.ok) {
    if (plan.kind === "clone") return plan.destinationPath;
    if (plan.kind === "folder") return plan.path;
    if (plan.kind === "device") return plan.remotePath;
    return plan.pathPreview ?? "";
  }
  if (form.device) return form.folderPath.trim();
  if (form.mode === "clone") {
    return form.destinationDirectory?.trim() || getAddProjectInitialQuery(form.baseDirectory);
  }
  if (form.mode === "empty") return form.newProjectsRoot ?? "";
  return "";
}

export function validWorkspaceFolderName(input: string): boolean {
  const name = input.trim();
  return name !== "" && name !== "." && name !== ".." && !/[/\\\0]/u.test(name);
}
