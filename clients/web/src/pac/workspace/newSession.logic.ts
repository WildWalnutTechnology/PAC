import type { EnvironmentId } from "@t3tools/contracts";

/** The picker row for "no project": a session in the chosen computer's scratch folder. */
export const PAC_UNATTACHED_VALUE = "pac:unattached";
export const PAC_NEW_PROJECT_VALUE = "pac:new-project";

/**
 * Which computer a new, unattached session starts on. Upstream's rule (this machine, then the
 * computer on screen, then the only one that offers a scratch folder) decides first; with
 * several remote computers and no local one it has no answer, so the first one online is used.
 */
export function pacNewSessionComputer(input: {
  readonly upstreamChoice: EnvironmentId | null;
  readonly computers: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly offersScratch: boolean;
  }>;
}): EnvironmentId | null {
  if (input.upstreamChoice !== null) return input.upstreamChoice;
  return input.computers.find((computer) => computer.offersScratch)?.environmentId ?? null;
}

/** What the project picker shows as selected. A draft in a scratch folder is "unattached". */
export function pacProjectPickerValue(input: {
  readonly isScratchDraft: boolean;
  readonly activeProjectKey: string | null;
}): string {
  return input.isScratchDraft || input.activeProjectKey === null
    ? PAC_UNATTACHED_VALUE
    : input.activeProjectKey;
}

export type PacProjectPick =
  | { readonly kind: "none" }
  | { readonly kind: "unattached" }
  | { readonly kind: "new-project" }
  | {
      readonly kind: "project";
      readonly projectKey: string;
      readonly environmentId: EnvironmentId;
    };

/**
 * What picking a row does. Picking a project moves the draft to that project, and with it to
 * the project's computer; picking the current row does nothing.
 */
export function resolvePacProjectPick(input: {
  readonly value: string;
  readonly currentValue: string;
  readonly projects: ReadonlyArray<{
    readonly projectKey: string;
    readonly environmentId: EnvironmentId;
  }>;
}): PacProjectPick {
  if (input.value === PAC_NEW_PROJECT_VALUE) return { kind: "new-project" };
  if (input.value === input.currentValue) return { kind: "none" };
  if (input.value === PAC_UNATTACHED_VALUE) return { kind: "unattached" };
  const project = input.projects.find((entry) => entry.projectKey === input.value);
  return project
    ? { kind: "project", projectKey: project.projectKey, environmentId: project.environmentId }
    : { kind: "none" };
}
