import { useRouter } from "@tanstack/react-router";
import { Maximize2Icon } from "lucide-react";
import { pacPagePath } from "../pages.logic";
import { lazy, Suspense, useEffect } from "react";
import { PacLoaderBlock } from "../cache/PacLoading";
import { DeviceControlPanel } from "./DeviceControlPanel";
import { APP_DESKTOP_SURFACE, DEVICE_CONTROL_SURFACE } from "./panelSurfaces";
import { isPanelAppTab } from "./pacThreadApps.logic";
import { useGT } from "gt-react";
import type { ScopedThreadRef } from "@t3tools/contracts";
import {
  COMPUTER,
  spaceIdFromComputerDesktopId,
  type ComputerStatus,
} from "@t3tools/pac-contracts";

import { Button } from "~/components/ui/button";
import { toastManager } from "~/components/ui/toast";
import { useRightPanelStore, type RightPanelSurface } from "~/rightPanelStore";

import { PacComputerScope, selectPacComputer, usePacApiFor } from "../usePacApi";
import { WindowCover } from "../desktop/AppWindow";
import { KeptComputerWindow } from "../desktop/computerKeepAlive";
import { RemoteBrowserWindow } from "../desktop/RemoteBrowserWindow";
import { PAC_APP_IDS } from "../desktop/desktop.logic";
import { usePacCachedRead } from "../cache/pacCache";
import { computerDesktopForThread } from "./threadComputer";
import { useDesktopCache, userActiveSpaceOf, userDesktopSpacesOf } from "../desktop/desktopStore";
import { useDesktopLabel } from "../desktop/useDesktopOrder";
import { openThreadWindow } from "./threadDesktop";
import { usePacWorkspaceId } from "../workspaceScope";
import { pacThreadAppComputer } from "./computers.logic";
import { usePacComputers } from "./useComputers";

const Desktop = lazy(() =>
  import("../desktop").then((module) => ({ default: module.DesktopPage })),
);

/** Work hosts a live desktop and independent tools. The desktop owns all app content. */
export function PacAppSurface(props: {
  readonly threadRef: ScopedThreadRef;
  readonly surface: Extract<RightPanelSurface, { kind: "pac-app" }>;
  readonly visible: boolean;
  readonly previewOnly?: boolean;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const router = useRouter();
  const { surface } = props;
  const { environmentId, threadId } = props.threadRef;
  const computers = usePacComputers();
  const appComputer = pacThreadAppComputer(computers, environmentId, usePacWorkspaceId());
  const desktopSurface = surface.appId === APP_DESKTOP_SURFACE;
  // An app tab shows one window of the app computer's desktop.
  const appTab = isPanelAppTab(surface.appId);
  // A separately pinned screen keeps its explicit target across workspace switches.
  const appEnvironmentId =
    desktopSurface || appTab ? (appComputer?.environmentId ?? null) : environmentId;
  const api = usePacApiFor(appEnvironmentId);
  const desktopCache = useDesktopCache(appEnvironmentId);
  const current = userActiveSpaceOf(desktopCache);
  const desktopLabel = useDesktopLabel();
  const title = current
    ? desktopLabel(current, userDesktopSpacesOf(desktopCache).length > 1)
    : gt({ context: "PAC section name: the app desktop" })`Desktop`;
  const ready = !!desktopCache.state;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hand off one-shot chat launches to the resolved desktop and follow its space number.
  useEffect(() => {
    if (
      appEnvironmentId === null ||
      !(desktopSurface || appTab) ||
      !props.visible ||
      props.previewOnly
    )
      return;
    const nextTitle = desktopSurface ? title : surface.title;
    if (surface.pendingWindows && !ready) return;
    if (!surface.pendingWindows && surface.title === nextTitle) return;
    if (!useRightPanelStore.getState().syncPacDesktop(props.threadRef, surface, nextTitle)) return;
    for (const request of surface.pendingWindows ?? []) {
      void openThreadWindow(api, appEnvironmentId, threadId, request).catch((error: unknown) =>
        toastManager.add({
          type: "error",
          title: gt`Could not open ${{ name: request.title }}`,
          description: error instanceof Error ? error.message : String(error),
        }),
      );
    }
  }, [
    api,
    appEnvironmentId,
    appTab,
    desktopSurface,
    gt,
    props.previewOnly,
    props.threadRef,
    props.visible,
    ready,
    surface,
    threadId,
    title,
  ]);
  const computer = surface.appId === PAC_APP_IDS.computer;
  const taskDesktop =
    computer && spaceIdFromComputerDesktopId(surface.target) ? surface.target : undefined;
  const status = usePacCachedRead<ComputerStatus>({
    api,
    path: computer && !taskDesktop ? COMPUTER.status : null,
    scope: null,
    query: { threadId },
    persist: false,
  });
  if (appEnvironmentId === null) return props.visible ? <WindowCover title={gt`Offline`} /> : null;
  if (surface.appId === DEVICE_CONTROL_SURFACE) {
    return (
      <DeviceControlPanel
        environmentId={environmentId}
        threadRef={props.threadRef}
        target={surface.target}
        title={surface.title}
        visible={props.visible}
        previewOnly={props.previewOnly}
        onSelectTarget={(picked) => {
          const store = useRightPanelStore.getState();
          store.openPacApp(props.threadRef, {
            appId: DEVICE_CONTROL_SURFACE,
            target: picked.key,
            title: picked.label,
          });
          store.closeSurface(props.threadRef, surface.id);
        }}
        onClose={props.onClose}
      />
    );
  }
  if (appTab) {
    if (!props.visible) return null;
    return (
      <PacComputerScope value={appEnvironmentId}>
        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
          <Suspense
            fallback={<PacLoaderBlock className="h-full flex-1 items-center bg-pac-base" />}
          >
            <Desktop
              embedded
              subpath=""
              thread={props.threadRef}
              appTab={{
                appId: surface.appId,
                ...(surface.agentWindowId && { agentWindowId: surface.agentWindowId }),
                title: surface.title,
                ...(surface.target === undefined ? {} : { target: surface.target }),
              }}
            />
          </Suspense>
        </div>
      </PacComputerScope>
    );
  }
  if (desktopSurface) {
    if (!props.visible) return null;
    return (
      <PacComputerScope value={appEnvironmentId}>
        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
          <Suspense
            fallback={<PacLoaderBlock className="h-full flex-1 items-center bg-pac-base" />}
          >
            <Desktop embedded subpath="" thread={props.threadRef} />
          </Suspense>
          <Button
            variant="outline"
            size="icon-sm"
            className="absolute right-2 bottom-2 z-40"
            title={gt`Open full screen`}
            aria-label={gt`Open full screen`}
            onClick={() => {
              selectPacComputer(appEnvironmentId);
              void router.navigate({ to: pacPagePath("desktop") });
            }}
          >
            <Maximize2Icon />
          </Button>
        </div>
      </PacComputerScope>
    );
  }
  if (surface.appId === PAC_APP_IDS.browser) {
    return (
      <div className="relative flex min-h-0 flex-1 flex-col" hidden={!props.visible}>
        <RemoteBrowserWindow
          environmentId={appEnvironmentId}
          observeOnly={props.previewOnly === true}
          online={appComputer ? appComputer.status === "online" : api !== null}
          visible={props.visible}
          {...(surface.target ? { target: surface.target } : {})}
        />
      </div>
    );
  }
  if (computer) {
    const desktopId =
      taskDesktop ?? (status.data && computerDesktopForThread(status.data, props.threadRef));
    if (!desktopId) {
      return (
        <div className="relative min-h-0 flex-1" hidden={!props.visible}>
          <WindowCover
            title={
              api === null
                ? gt`Offline`
                : (status.error?.message ?? gt`Connecting to your computer…`)
            }
            busy={api !== null && status.error === null}
          />
        </div>
      );
    }
    const previewOnly = props.previewOnly === true;
    return (
      <KeptComputerWindow
        keepKey={JSON.stringify([appEnvironmentId, desktopId, previewOnly])}
        api={api}
        environmentId={appEnvironmentId}
        desktopId={desktopId}
        visible={props.visible}
        compact
        previewOnly={previewOnly}
      />
    );
  }
  return null;
}
