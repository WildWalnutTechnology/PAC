

import type { SpaceSummary } from "@t3tools/pac-contracts";
import { useDelegatedUnderParent, useQuietThreadShells } from "~/state/entities";
import { useStoredThreadOrders } from "../shell/usePacThreadOrders";
import { useWorkspaceTrees } from "../shell/useWorkspaceTrees";
import { useProjectOrganization } from "../shell/useProjectOrganization";
import { buildPacSidebarModel, projectListThreads } from "../shell/workspaceSidebar.logic";
import { usePacWorkspaceSidebarStore } from "../shell/workspaceSidebarStore";
import type { PacComputer } from "../workspace/computers.logic";
import type { useSpaceProjects } from "./projectSpace";
import { spaceProjectLinks } from "./spaceLibrary.logic";
import { useSpaceSections } from "./useSpaceSections";

// The sidebar can be hidden on phones. Derive the same groups without mounting a second sidebar.
export function useSpaceProjectGroups(
  computer: PacComputer,
  projects: ReturnType<typeof useSpaceProjects>,
  spaces: readonly SpaceSummary[],
) {
  const userKey = usePacWorkspaceSidebarStore((state) => state.userKey);
  const collapsed = usePacWorkspaceSidebarStore((state) => state.collapsedSections);
  const setCollapsed = usePacWorkspaceSidebarStore((state) => state.setSectionCollapsed);
  const { workOrder, setWorkOrder, projectByThread } = useProjectOrganization(userKey);
  const treeLayouts = useWorkspaceTrees(userKey, projects);

  const [threadOrderByProject] = useStoredThreadOrders(userKey);
  const threads = projectListThreads(
    useQuietThreadShells().filter(
      (thread) =>
        thread.environmentId === computer.environmentId && (true),
    ),
    useDelegatedUnderParent(),
  );
  const model = buildPacSidebarModel({
    projects,
    threads,
    computers: [
      {
        id: computer.environmentId,
        label: computer.label,
        isLocal: computer.isLocal,
        machine: computer.machine,
        phase: computer.status === "online" ? "connected" : "unverified",
        os: computer.os ?? null,
      },
    ],
    scratchProjectKeys: new Set(),
    grouping: "project",
    selectedComputerIds: null,
    pinnedPlacement: "first",
    treeLayouts,
    threadOrderByProject:
      ((undefined)),
    collapsedProjectKeys: {},
    projectOrder: workOrder,
    projectByThread,
    visibleCountByKey: {},
    activeThreadKey: null,
  });
  const { byProject, additionalSpaces } = spaceProjectLinks(projects, spaces);
  const { groups, sections, pinned, setPins } = useSpaceSections(
    userKey,
    model.projects,
    additionalSpaces,
    computer.environmentId,
    workOrder,
    (id) => collapsed[id] === true,
  );
  function toggle(section: (typeof sections)[number]) {
    if (section.kind !== "custom") return setCollapsed(section.id, !section.collapsed);
    groups.setCategories((current) =>
      current.map((group) =>
        group.id === section.id ? { ...group, collapsed: !group.collapsed } : group,
      ),
    );
  }
  return {
    byProject,
    sections,
    pinned,
    setPins,
    toggle,
    nodes: model.projects,
    groups,
    workOrder,
    setWorkOrder,
  };
}
