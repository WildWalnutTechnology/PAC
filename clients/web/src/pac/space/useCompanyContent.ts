import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { ProjectId, ThreadId } from "@t3tools/contracts";
import { DESKTOP, TOOLS, type DesktopState, type ToolCallRecord } from "@t3tools/pac-contracts";
import { useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { useRef } from "react";
import { toastManager } from "~/components/ui/toast";
import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { selectThreadRightPanelState, useRightPanelStore } from "~/rightPanelStore";
import { appName } from "../appNames";
import { usePacCachedRead } from "../cache/pacCache";
import { useWorkspaceItems } from "../workspace/workspaceItems";
import { selectPacComputer } from "../usePacApi";
import { openWorkspaceSession } from "../workspace/openWorkspaceConversation";
import {
  projectContent,
  projectItem,
  workspaceSession,
  type CompanyApp,
} from "./companyContent.logic";
import type { SpaceOverview, SpaceOverviewInput } from "./spaceOverview.types";

export function useCompanyContent(
  project: SpaceOverviewInput,
  overview: SpaceOverview,
  canWrite: boolean,
) {
  const { environmentId, api } = project;
  const threadId = canWrite ? workspaceSession(overview.nodes) : undefined;
  const desktop = usePacCachedRead<DesktopState>({
    scope: environmentId,
    api,
    path: threadId ? DESKTOP.state : null,
    persist: false,
  });
  // The current session can have saved receipts even while its turn output is withheld.
  const receipts = usePacCachedRead<{ calls: ToolCallRecord[] }>({
    scope: environmentId,
    api,
    path: threadId ? TOOLS.calls : null,
    persist: false,
    query: threadId ? { threadId, limit: 100 } : {},
  });
  const panels = useRightPanelStore((state) => state.byThreadKey);
  const recent = useWorkspaceItems(environmentId, canWrite ? project.projectId : null);
  const references = [...recent, ...(overview.projectItems ?? [])];
  for (const node of overview.nodes) {
    if (!canWrite || node.kind !== "session" || !node.threadId || !node.sessionRootId) continue;
    const ref = scopeThreadRef(environmentId, ThreadId.make(node.threadId));
    for (const surface of selectThreadRightPanelState(panels, ref).surfaces) {
      if (surface.kind !== "pac-app") continue;
      const item = projectItem(
        surface.appId,
        surface.target,
        surface.title,
        node.threadId,
        node.date,
      );
      if (item) references.push(item);
    }
  }
  return {
    items: projectContent(overview.nodes, references, desktop.data, receipts.data?.calls),
    loading: overview.timelineLoading || desktop.loading || receipts.loading,
    refresh() {
      if (threadId) {
        desktop.reload();
        receipts.reload();
      }
    },
  };
}

type Destination = { appId: CompanyApp; target?: string; threadId?: string } | { path: string };

export function useOpenCompanyContent(project: SpaceOverviewInput, overview: SpaceOverview) {
  const gt = useGT();
  const router = useRouter();
  const draft = useNewThreadHandler();
  const busy = useRef(false);
  const open = async (destination: Destination) => {
    const { environmentId, projectId, workspace } = project;
    try {
      const existing =
        "path" in destination
          ? workspaceSession(overview.nodes, undefined, workspace)
          : workspaceSession(overview.nodes, destination.threadId);
      selectPacComputer(environmentId);
      // An empty project can use its own unsent workspace draft. Opening an item
      // must not send a message, create an agent run or pick a different project.
      const id =
        existing ??
        (
          await draft(scopeProjectRef(environmentId, ProjectId.make(projectId)), {
            pacWorkEntry: true,
          })
        )?.threadId;
      if (!id) {
        toastManager.add({ type: "error", title: gt`Could not open workspace` });
        return;
      }
      const ref = scopeThreadRef(environmentId, ThreadId.make(id));
      const panel = useRightPanelStore.getState();
      if ("path" in destination) panel.openFile(ref, destination.path);
      else
        panel.openPacApp(ref, {
          appId: destination.appId,
          title: appName(destination.appId),
          ...(destination.target && { target: destination.target }),
        });
      if (existing) await openWorkspaceSession(router, environmentId, existing);
    } catch {
      toastManager.add({ type: "error", title: gt`Could not open workspace` });
    }
  };
  return async (destination: Destination) => {
    if (busy.current) return;
    busy.current = true;
    await open(destination).finally(() => {
      busy.current = false;
    });
  };
}
