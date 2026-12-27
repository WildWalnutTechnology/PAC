import { useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { ConfirmDialog } from "../files/FileDialogs";
import { runOp } from "../files/fileActions";
import { useFileMoves } from "../files/useFileMoves";
import { pacPagePath } from "../pages.logic";
import { selectPacComputer } from "../usePacApi";
import { useGT } from "gt-react";
import { useCreateAppWorkspace } from "../create/useCreateAppWorkspace";
import { toastManager } from "~/components/ui/toast";
import { useAppComputerDesktop } from "../shell/useAppComputerDesktop";
import { usePacApiFor } from "../usePacApi";
import { PAC_APP_IDS } from "./desktop.logic";
import {
  canPopOutAppWindows,
  closeAppAndDesktopWindow,
  dockBackAppWindow,
  focusPoppedOutWindowIfOpen,
  popOutDesktopWindow,
  usePoppedOutAppWindows,
  useDockBackDesktop,
} from "./appWindows";
import { DesktopDock } from "./DesktopDock";
import { launchDesktopApp, openAppCenter } from "./openDesktopApp";
import {
  activateDesktopTab,
  selectDesktopSpace,
  userActiveSpaceOf,
  userDesktopTabs,
  useDesktopCache,
} from "./desktopStore";

export function PacDesktopShortcuts(props: { onOpenMemory?: () => void }) {
  const gt = useGT();
  const desktop = useAppComputerDesktop();
  const key = desktop.computer?.environmentId ?? null;
  const api = usePacApiFor(key);
  const creator = useCreateAppWorkspace(key);
  const cache = useDesktopCache(key);
  const router = useRouter();
  const moves = useFileMoves(api, () => undefined);
  const [confirmEmpty, setConfirmEmpty] = useState(false);
  const poppedOutWindows = usePoppedOutAppWindows(key);
  // A detached app can return to its own desktop after the main window has switched computers.
  useDockBackDesktop((environmentId) => {
    if (environmentId === key) void desktop.openPage(key);
  });
  const canPopOut = canPopOutAppWindows();
  const activeSpace = userActiveSpaceOf(cache);
  const windows = userDesktopTabs(cache);
  if (key === null) return null;
  const onlineApi = desktop.computer?.status === "online" ? api : null;
  const ensureUserSpace = () => {
    if (
      activeSpace &&
      cache.state?.activeSpaceId &&
      cache.state.activeSpaceId !== activeSpace.spaceId
    ) {
      void selectDesktopSpace(onlineApi, key, activeSpace.spaceId).catch(() => undefined);
    }
  };
  const launch = (appId: string, title: string, target?: string) => {
    ensureUserSpace();
    void launchDesktopApp(
      {
        api: onlineApi,
        key,
        onCreateApp: creator.start,
        onOpenMemory: () => props.onOpenMemory?.(),
        onShowDesktop: () => {
          void desktop.openPage(key);
        },
      },
      appId,
      title,
      cache.apps,
      target,
    ).catch((error: unknown) =>
      toastManager.add({
        type: "error",
        title: gt`Could not open ${{ name: title }}`,
        description: String(error),
      }),
    );
  };
  return (
    <>
      <DesktopDock
        rail
        computerKey={key}
        spaceId={activeSpace?.spaceId}
        windows={windows}
        visibleWindows={cache.stack}
        poppedOutWindows={poppedOutWindows}
        apps={cache.apps}
        active={desktop.visible ? cache.active : undefined}
        onSelect={(id) => {
          ensureUserSpace();
          activateDesktopTab(key, id);
          void desktop.openPage(key);
        }}
        {...(canPopOut
          ? {
              onPopOut: (appId: string, title: string, target?: string, windowId?: string) => {
                void popOutDesktopWindow({
                  api: onlineApi,
                  environmentId: key,
                  appId,
                  title,
                  target,
                  apps: cache.apps,
                  windowId,
                }).catch((error: unknown) =>
                  toastManager.add({
                    type: "error",
                    title: gt`Could not open ${{ name: title }}`,
                    description: String(error),
                  }),
                );
              },
              onFocusPopOut: (appId: string, title: string, target?: string) => {
                void focusPoppedOutWindowIfOpen({
                  api: onlineApi,
                  environmentId: key,
                  appId,
                  title,
                  target,
                  apps: cache.apps,
                }).catch(() => undefined);
              },
              onDockBack: (appId: string, target?: string) => {
                void desktop.openPage(key);
                void dockBackAppWindow({
                  environmentId: key,
                  appId,
                  ...(target !== undefined ? { target } : {}),
                }).catch(() => undefined);
              },
            }
          : {})}
        onCloseWindow={(appId, target, windowId) => {
          void closeAppAndDesktopWindow({
            api: onlineApi,
            environmentId: key,
            appId,
            target,
            windowId,
          }).catch(() => undefined);
        }}
        onLaunch={(appId, title, target) => {
          if (appId === PAC_APP_IDS.appCenter) {
            openAppCenter(router, { computerKey: key, environmentId: key });
            return;
          }
          launch(appId, title, target);
        }}
        trash={{
          api,
          onOpen: () => {
            if (key) selectPacComputer(key);
            void router.navigate({ to: pacPagePath("files", ":trash") });
          },
          onEmpty: api ? () => setConfirmEmpty(true) : undefined,
          onDropFiles: api ? (entries) => void moves.trash(entries) : undefined,
        }}
      />
      {confirmEmpty && api ? (
        <ConfirmDialog
          title={gt`Are you sure you want to permanently erase the items in the Trash?`}
          detail={gt`You can’t undo this action.`}
          confirm={gt`Empty Trash`}
          onClose={() => setConfirmEmpty(false)}
          onConfirm={() => {
            setConfirmEmpty(false);
            void runOp(api, { op: "emptyTrash" }).catch((error: unknown) =>
              toastManager.add({
                type: "error",
                title: gt`Could not empty the Trash`,
                description: String(error),
              }),
            );
          }}
        />
      ) : null}
    </>
  );
}
