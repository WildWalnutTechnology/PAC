import { useWorkCategories } from "./WorkCategories";
import { PacWorkspaceSidebar } from "./PacWorkspaceSidebar";
import { usePacWorkspaceSidebarStore } from "./workspaceSidebarStore";
import { usePacCompact } from "./pacPhone";
import { PhoneWork } from "../touch/PhoneWork";

/** The Work list: the workspaces of the computer, sorted into the person's groups. */
export function WorkProjectSidebar() {
  const groups = useWorkCategories(usePacWorkspaceSidebarStore((state) => state.userKey));
  const compact = usePacCompact();
  return (
    <PacWorkspaceSidebar
      projectsOnly
      workGroups={groups}
      {...(compact ? { panel: PhoneWork } : {})}
    />
  );
}
