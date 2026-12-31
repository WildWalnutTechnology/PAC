import { useRouter, useRouterState } from "@tanstack/react-router";
import { SPACE, type SpaceSummary } from "@t3tools/pac-contracts";

import { spaceProjectLinks, visibleSpaces } from "./spaceLibrary.logic";
import { PAC_SPACE_COLLABORATION_ENABLED } from "../spaceFeature";
import { pacCacheKey, pacReadName, usePacCached } from "../cache/pacCache";
import { shownLocation, pacPagePath } from "../pages.logic";
import { openWorkspaceBot } from "../workspace/openWorkspaceConversation";
import { PacWorkspaceSidebar } from "../shell/PacWorkspaceSidebar";
import { pacProjectKey } from "../shell/workspaceSidebar.logic";
import { selectPacComputer, usePacComputer } from "../usePacApi";
import { SpaceAvatarStack } from "./SpaceAvatarStack";
import { useSpaceProjects } from "./projectSpace";

export function SpaceNavigation({ onNavigate }: { readonly onNavigate: () => void }) {
  const router = useRouter();
  const projects = useSpaceProjects();
  const { pathname, search } = useRouterState({ select: shownLocation });
  const { computer } = usePacComputer();
  // SpacePage refreshes this computer's list, including after joins and member changes.
  // A failed membership refresh clears the data but keeps the cache entry.
  const listing = usePacCached<{ spaces: SpaceSummary[] } | undefined>(
    computer ? pacCacheKey(computer.environmentId, pacReadName(SPACE.list)) : null,
  )?.data;
  const spaces = visibleSpaces(listing?.spaces ?? [], PAC_SPACE_COLLABORATION_ENABLED);
  const { byProject, additionalSpaces } = spaceProjectLinks(projects, spaces);
  const current = spaces.find((space) => pathname.endsWith("/space/" + space.id));
  const selectedKey =
    computer && !current?.sharedFrom && current?.projectId
      ? computer.environmentId + ":" + current.projectId
      : undefined;

  const openSpace = (id: string) => {
    void router.navigate({ to: pacPagePath("space", id), search: {} });
    onNavigate();
  };
  const openProject = (project: (typeof projects)[number]) => {
    selectPacComputer(project.environmentId);
    void router.navigate({
      to: pacPagePath("space"),
      search: { spaceProject: pacProjectKey(project) },
    });
    onNavigate();
  };

  return (
    <PacWorkspaceSidebar
      spaceProject={{
        ...(listing && { additionalSpaces }),
        selectedSpaceId: current?.id,
        onOpenSpace: openSpace,
        additionalComputerId: computer?.environmentId,
        selectedKey: search.spaceProject ?? selectedKey,
        renderCollaborators: (project) =>
          PAC_SPACE_COLLABORATION_ENABLED && project.environmentId === computer?.environmentId ? (
            <SpaceAvatarStack
              members={byProject.get(project.id)?.members}
              size="xs"
              maxVisible={4}
            />
          ) : null,
        onOpenBot: (project, botId) => {
          void openWorkspaceBot(router, project.environmentId, project.id, botId);
          onNavigate();
        },
        ...(PAC_SPACE_COLLABORATION_ENABLED && {
          onInvite: (project) => {
            selectPacComputer(project.environmentId);
            void router.navigate({
              to: pacPagePath("space"),
              search: {
                spaceProject: pacProjectKey(project),
                spaceView: "overview",
                spaceInvite: true,
              },
            });
            onNavigate();
          },
        }),
        onSearch: () => {
          void router.navigate({ to: pacPagePath("space"), search: { spaceSearch: true } });
          onNavigate();
        },
        onSelect: openProject,
      }}
    />
  );
}
