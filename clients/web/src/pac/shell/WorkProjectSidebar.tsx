import { useWorkCategories } from "./WorkCategories";
import { PacWorkspaceSidebar } from "./PacWorkspaceSidebar";
import { usePacWorkspaceSidebarStore } from "./workspaceSidebarStore";

/** The Work list: the workspaces of the computer, sorted into the person's groups. */
export function WorkProjectSidebar() {
  const groups = useWorkCategories(usePacWorkspaceSidebarStore((state) => state.userKey));

  return (
    <PacWorkspaceSidebar
      projectsOnly
      workGroups={groups}
      {...(({}))}
    />
  );
}
