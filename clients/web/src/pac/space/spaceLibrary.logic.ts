import type { SpaceSummary } from "@t3tools/pac-contracts";

export function isReceivedSpace(space: SpaceSummary): boolean {
  // A member on the host computer has a role but no remote origin.
  return Boolean(
    space.id.startsWith("remote.") ||
    space.sharedFrom ||
    space.role === "viewer" ||
    space.role === "editor",
  );
}

export function visibleSpaces(spaces: readonly SpaceSummary[], collaboration: boolean) {
  return collaboration ? spaces : spaces.filter((space) => !isReceivedSpace(space));
}

// A remote computer may use the same project id. Only local memberships
// can turn a project from this computer into a received project.
export function personalProjects<P extends { readonly id: string }>(
  projects: readonly P[],
  spaces: readonly SpaceSummary[],
) {
  const received = new Set(
    spaces
      .filter(
        (space) => !space.sharedFrom && !space.id.startsWith("remote.") && isReceivedSpace(space),
      )
      .map((space) => space.projectId),
  );
  return projects.filter((project) => !received.has(project.id));
}

type Result<Project> =
  | { name: string; project: Project; space: SpaceSummary | undefined }
  | { name: string; project: null; space: SpaceSummary };

export function spaceLibraryResults<
  Project extends { readonly id: string; readonly title: string },
>(
  projects: readonly Project[],
  spaces: readonly SpaceSummary[],
  query: string,
  shared: boolean,
): Result<Project>[] {
  const needle = query.trim().toLowerCase();
  const matches = (name: string) => name.toLowerCase().includes(needle);
  const results: Result<Project>[] = [];
  const { byProject, additionalSpaces } = spaceProjectLinks(projects, spaces);
  if (!shared) {
    for (const project of projects) {
      const space = byProject.get(project.id);
      if (!matches(project.title) && !(space && matches(space.name))) continue;
      results.push({ name: project.title, project, space });
    }
  }
  for (const space of shared ? spaces : additionalSpaces) {
    if (!matches(space.name)) continue;
    if (shared && !isReceivedSpace(space)) continue;
    results.push({ name: space.name, project: null, space });
  }
  return results;
}

export function spaceProjectLinks(
  projects: readonly { readonly id: string }[],
  spaces: readonly SpaceSummary[],
) {
  const projectIds = new Set(projects.map((project) => project.id));
  const byProject = new Map<string, SpaceSummary>();
  const additionalSpaces: SpaceSummary[] = [];
  for (const space of spaces) {
    if (!space.sharedFrom && space.projectId && projectIds.has(space.projectId)) {
      byProject.set(space.projectId, space);
    } else {
      additionalSpaces.push(space);
    }
  }
  return { byProject, additionalSpaces };
}
