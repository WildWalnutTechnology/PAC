import type { EnvironmentId } from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useRouter, useRouterState } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { useComposerDraftStore } from "../../composerDraftStore";
import { useShownThreadRouteTarget } from "../../hooks/useShownThreadRouteTarget";
import { selectActiveRightPanelSurface, useRightPanelStore } from "../../rightPanelStore";
import { shownLocation, pacPageOfPath, pacPagePath } from "../pages.logic";
import { selectPacComputer, usePacComputer } from "../usePacApi";
import { usePacWorkspaceId } from "../workspaceScope";
import { pacThreadAppComputer } from "../workspace/computers.logic";
import { APP_DESKTOP_SURFACE } from "../workspace/panelSurfaces";

/** The thumbnail and Dock both act on the computer shown in this workspace. */
export function useAppComputerDesktop() {
  const gt = useGT();
  const router = useRouter();
  const page = useRouterState({
    select: (state) => {
      const { pathname } = shownLocation(state);
      const id = pacPageOfPath(pathname)?.id;
      return id && id !== "desktop" ? "other" : id;
    },
  });
  const target = useShownThreadRouteTarget().shownTarget;
  const draft = useComposerDraftStore((store) =>
    target?.kind === "draft" ? store.getDraftSession(target.draftId) : null,
  );
  const ref =
    target?.kind === "server"
      ? target.threadRef
      : draft && scopeThreadRef(draft.environmentId, draft.threadId);
  const { computer: selected, computers } = usePacComputer();
  const workspaceId = usePacWorkspaceId();
  const chatHost =
    page === undefined && ref
      ? pacThreadAppComputer(computers, ref.environmentId, workspaceId)
      : null;
  const panelThread = chatHost ? ref : null;
  const computer = chatHost ?? selected;
  const panelVisible = useRightPanelStore((store) => {
    const surface = selectActiveRightPanelSurface(store.byThreadKey, panelThread);
    return surface?.kind === "pac-app" && surface.appId === APP_DESKTOP_SURFACE;
  });
  const openPage = (id: EnvironmentId) => {
    if (workspaceId !== null && id !== workspaceId) return;
    selectPacComputer(id);
    if (page !== "desktop") return router.navigate({ to: pacPagePath("desktop") });
  };
  const open = (environmentId?: EnvironmentId) => {
    const id = environmentId ?? computer?.environmentId;
    if (!id) return;
    if (panelThread?.environmentId === id) {
      useRightPanelStore.getState().openPacApp(panelThread, {
        appId: APP_DESKTOP_SURFACE,
        title: gt({ context: "PAC section name: the app desktop" })`Desktop`,
      });
    } else {
      void openPage(id);
    }
  };
  const collapsePanel =
    panelVisible && panelThread
      ? () => useRightPanelStore.getState().close(panelThread)
      : undefined;
  return {
    computer,
    panelThread,
    open,
    openPage,
    openPerformance: (id: EnvironmentId) => {
      if (workspaceId !== null && id !== workspaceId) return;
      selectPacComputer(id);
      return router.navigate({ to: pacPagePath("settings", "performance") });
    },
    collapsePanel,
    visible: page === "desktop" || panelVisible,
  };
}
