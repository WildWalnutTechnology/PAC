import type { EnvironmentId } from "@t3tools/contracts";
import { Navigate, useLocation, useParams } from "@tanstack/react-router";
import type { ReactNode } from "react";

import { useComposerDraftStore } from "~/composerDraftStore";
import { useThreadRouteTarget } from "~/hooks/useThreadRouteTarget";
import { UploadConflictHost } from "./files/UploadConflictHost";
import { pacPageOfPath } from "./pages.logic";
import { UpdateRestartOverlay } from "./updates/UpdateRestartOverlay";
import { WorkspaceAnalytics } from "./WorkspaceAnalytics";
import { PacWorkspaceScope } from "./workspaceScope";

/** Reject old history before a page can start reading a file or sending filters to the server. */
export function PacWorkspace({
  environmentId,
  children,
}: {
  readonly environmentId: EnvironmentId;
  readonly children: ReactNode;
}) {
  const target = useThreadRouteTarget();
  const draftId = target?.kind === "draft" ? target.draftId : null;
  const draftOwner = useComposerDraftStore((store) =>
    draftId === null
      ? null
      : (store.getDraftSession(draftId)?.environmentId ??
        store.getPromotedDraftRedirect(draftId)?.environmentId),
  );
  const via = useParams({ strict: false, select: (params) => params.viaEnvironmentId });
  const foreignPage = useLocation({
    select: ({ pathname, search }) => {
      // TanStack matches static route segments case-insensitively. Keep IDs in the splat intact.
      const path = pathname.replace(/\/+$/, "").replace(/^\/[^/]+/, (root) => root.toLowerCase());
      const foreign = (id: unknown) => typeof id === "string" && id !== environmentId;
      const foreignEntry = "pacWorkspace" in search && foreign(search.pacWorkspace);
      if (path === "/workflows") return foreign(search.env);
      if (path === "/issues" || path === "/pull-requests") {
        return (
          foreignEntry ||
          foreign(search.selectedEnvironmentId) ||
          (path === "/pull-requests" && foreign(search.environmentId))
        );
      }
      const page = pacPageOfPath(path);
      return (page?.id === "files" || page?.id === "space" || page?.id === "bots") && foreignEntry;
    },
  });
  const owner = target?.kind === "server" ? target.threadRef.environmentId : (draftOwner ?? via);
  const redirect = foreignPage || (!!owner && owner !== environmentId);
  return (
    <PacWorkspaceScope value={environmentId}>
      <WorkspaceAnalytics
        environmentId={environmentId}
        mode={redirect ? "redirect" : "workspace"}
      />
      {redirect ? (
        <Navigate to="/" search={{}} replace />
      ) : (
        <>
          {children}
          <UploadConflictHost />
          <UpdateRestartOverlay />
        </>
      )}
    </PacWorkspaceScope>
  );
}
