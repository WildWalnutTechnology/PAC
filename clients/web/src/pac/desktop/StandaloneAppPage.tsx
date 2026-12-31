import { isRemoteApp } from "../community";
import { appUsage } from "../analytics";
import { desktopChatThreadId } from "@t3tools/pac-contracts";
import { appName } from "../appNames";
import type { EnvironmentId } from "@t3tools/contracts";
import { Navigate, useRouter, useSearch } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { BotIcon, Minimize2Icon, MinimizeIcon, TerminalIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "~/components/ui/button";
import { toastManager } from "~/components/ui/toast";
import { isElectron } from "~/env";
import { cn, isMacPlatform } from "~/lib/utils";

import { allowAppFilePath } from "../files/fileActions";
import { PacPageFrame, PacPageMessage } from "../PacPageFrame";
import type { PacPageProps } from "../pages";
import { pacPagePath } from "../pages.logic";
import { PacComputerScope, selectPacComputer, usePacApiFor, usePacComputer } from "../usePacApi";
import { AppWindow } from "./AppWindow";
import {
  appWindowBridge,
  dockBackAppWindow,
  popOutDesktopWindow,
  REOPEN_BROWSER_MESSAGE,
  useStandaloneAppWindowLifecycle,
} from "./appWindows";
import { standaloneAppRouteTarget } from "./appWindows.logic";
import { useConnectionReadout } from "./ConnectionReadout";
import { buildDesktopIcons, entryKindOf, PAC_APP_IDS } from "./desktop.logic";
import {
  activeSpaceOf,
  reportSpaceLiveContext,
  useDesktopCache,
  useDesktopSync,
} from "./desktopStore";
import { ExternalMcpDialog } from "./ExternalMcpDialog";
import { DesktopGlyph, useEntryTitle } from "./glyphs";
import {
  ActivityWindow,
  ComputerWindow,
  CreateAppWindow,
  DesktopFilesWindow,
  MailWindow,
  NetworkWindow,
  RemoteBrowserWindow,
  SystemInfoWindow,
  TerminalWindow,
} from "./NativeWindows";

export function StandaloneAppPage(props: PacPageProps) {
  const gt = useGT();
  const search = useSearch({ strict: false }) as Record<string, unknown>;
  const { computer } = usePacComputer();
  const resolved = standaloneAppRouteTarget(props.subpath, search, computer?.environmentId ?? null);
  if (isRemoteApp(resolved.appId))
    return <Navigate to="/pac/$" params={{ _splat: "desktop" }} replace />;
  if (resolved.environmentId === null || resolved.appId === "") {
    return (
      <PacPageFrame nativeCaption="always">
        <PacPageMessage
          title={gt`No computer yet`}
          detail={gt`Computers you add to your account show up here.`}
        />
      </PacPageFrame>
    );
  }
  const environmentId = resolved.environmentId as EnvironmentId;
  return (
    <PacComputerScope value={environmentId}>
      <StandaloneAppWindow
        appId={resolved.appId}
        environmentId={environmentId}
        title={resolved.title}
        {...(resolved.target !== undefined ? { target: resolved.target } : {})}
      />
    </PacComputerScope>
  );
}

function StandaloneAppWindow(props: {
  readonly appId: string;
  readonly environmentId: EnvironmentId;
  readonly title: string | null;
  readonly target?: string;
}) {
  const gt = useGT();
  const router = useRouter();
  const entryTitle = useEntryTitle();
  const { computer } = usePacComputer();
  const online = computer?.status === "online";
  const rawApi = usePacApiFor(props.environmentId);
  const api = online ? rawApi : null;
  const { reloadApps } = useDesktopSync(api, props.environmentId);
  const cache = useDesktopCache(props.environmentId);
  const kind = entryKindOf(props.appId);
  const readout = useConnectionReadout(computer, kind === "network");
  const installed = cache.apps?.find((app) => app.id === props.appId);
  const resolvedTitle =
    kind === "app"
      ? appName(props.appId, installed?.title ?? props.title ?? props.appId)
      : props.target && (kind === "computer" || kind === "files")
        ? (props.title ?? entryTitle(kind, null))
        : entryTitle(kind, null);

  const isMacDesktop =
    typeof navigator !== "undefined" && isElectron && isMacPlatform(navigator.platform);
  const [nativeFullscreen, setNativeFullscreen] = useState(false);
  const [domFullscreen, setDomFullscreen] = useState(() => document.fullscreenElement !== null);
  const fullscreen = nativeFullscreen || domFullscreen;
  const personalBrowser = kind === "browser" && !props.target;
  const browserFullscreen = personalBrowser && fullscreen;
  const [browserActive, setBrowserActive] = useState(true);
  const [browserLaunch, setBrowserLaunch] = useState(0);
  const [externalMcpOpen, setExternalMcpOpen] = useState(false);
  const activeSpace = activeSpaceOf(cache);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follow this standalone browser's OS window and explicit launches from its opener
  useEffect(() => {
    if (!personalBrowser) return;
    const reopen = () => setBrowserLaunch((launch) => launch + 1);
    if (window.desktopBridge) {
      return window.desktopBridge.pac?.appWindows?.onEvent((event) => {
        if (event.type === "reopen-browser") reopen();
        if (event.type === "browser-window-state") {
          setBrowserActive(event.active);
          setNativeFullscreen(event.fullscreen);
        }
      });
    }
    const onMessage = (event: MessageEvent) => {
      if (
        window.opener &&
        event.source === window.opener &&
        event.origin === window.location.origin &&
        event.data?.type === REOPEN_BROWSER_MESSAGE &&
        event.data.environmentId === props.environmentId
      )
        reopen();
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [personalBrowser, props.environmentId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks Electron and DOM fullscreen changes to adjust macOS traffic light inset
  useEffect(() => {
    const syncDom = () => setDomFullscreen(document.fullscreenElement !== null);
    document.addEventListener("fullscreenchange", syncDom);
    const unsubscribe = window.desktopBridge?.onWindowFullscreenStateChange?.((next) => {
      setNativeFullscreen(next);
    });
    return () => {
      document.removeEventListener("fullscreenchange", syncDom);
      unsubscribe?.();
    };
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- grants the mounted Docs/Slides iframe read access to the file target this window explicitly opened
  useEffect(() => {
    if (api !== null && props.target !== undefined) {
      allowAppFilePath(api, props.appId, props.target);
    }
  }, [api, props.appId, props.target]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the native macOS window title aligned with the active app and computer
  useEffect(() => {
    const previous = document.title;
    document.title = computer ? `${resolvedTitle} · ${computer.label}` : resolvedTitle;
    return () => {
      document.title = previous;
    };
  }, [computer, resolvedTitle]);

  useStandaloneAppWindowLifecycle({
    environmentId: props.environmentId,
    appId: props.appId,
    ...(props.target !== undefined ? { target: props.target } : {}),
  });

  const handleDockBack = () => {
    if (appWindowBridge() !== null) {
      void dockBackAppWindow({
        environmentId: props.environmentId,
        appId: props.appId,
        ...(props.target !== undefined ? { target: props.target } : {}),
      }).then(() => {
        if (window.desktopBridge === undefined && !window.closed && window.opener === null) {
          selectPacComputer(props.environmentId);
          void router.navigate({ to: pacPagePath("desktop") });
        }
      });
      return;
    }
    selectPacComputer(props.environmentId);
    void router.navigate({ to: pacPagePath("desktop") });
  };

  const exitBrowserFullscreen = () => {
    if (document.fullscreenElement) {
      void document.exitFullscreen();
      return;
    }
    void window.desktopBridge?.pac?.appWindows?.open({
      environmentId: props.environmentId,
      appId: props.appId,
      title: props.title ?? resolvedTitle,
      fullscreen: false,
    });
  };

  const renderContent = () => {
    switch (kind) {
      case "computer":
        return (
          <ComputerWindow
            api={api}
            environmentId={props.environmentId}
            visible
            {...(props.target === undefined
              ? {}
              : { desktopId: props.target, title: resolvedTitle })}
          />
        );
      case "browser":
        return (
          <RemoteBrowserWindow
            environmentId={props.environmentId}
            active={!personalBrowser || browserActive}
            launch={personalBrowser ? browserLaunch : undefined}
            online={online}
            target={props.target}
            visible
          />
        );
      case "dev-browser":
        return (
          <RemoteBrowserWindow dev environmentId={props.environmentId} online={online} visible />
        );
      case "terminal":
        return (
          <TerminalWindow
            environmentId={props.environmentId}
            online={online}
            visible
            showDevBrowser={async () => {
              const appId = PAC_APP_IDS.devBrowser;
              const title = entryTitle("dev-browser", null);
              if (window.desktopBridge?.pac?.appWindows) {
                await popOutDesktopWindow({
                  api,
                  environmentId: props.environmentId,
                  appId,
                  title,
                  apps: cache.apps,
                });
                return;
              }
              await router.navigate({
                to: pacPagePath("app", appId),
                search: { environmentId: props.environmentId, title },
              });
            }}
          />
        );
      case "app":
        return (
          <AppWindow
            api={api}
            appId={props.appId}
            title={resolvedTitle}
            icon={installed?.icon}
            visible
            {...(props.target === undefined ? {} : { target: props.target })}
            onContextChange={
              activeSpace
                ? (ctx) => void reportSpaceLiveContext(api, activeSpace.spaceId, ctx)
                : undefined
            }
            onRequestExternalMcp={() => setExternalMcpOpen(true)}
          />
        );
      case "network":
        return <NetworkWindow key={props.environmentId} api={api} readout={readout} visible />;
      case "system":
        return (
          <SystemInfoWindow
            environmentId={props.environmentId}
            api={api}
            computerLabel={computer?.label ?? ""}
            readout={readout}
            apps={cache.apps ?? []}
            entries={buildDesktopIcons({ icons: cache.state?.icons, apps: cache.apps })}
            visible
            onOpenApp={(nextAppId, nextTitle) => {
              void popOutDesktopWindow({
                api,
                environmentId: props.environmentId,
                appId: nextAppId,
                title: nextTitle,
                apps: cache.apps,
              });
            }}
          />
        );
      case "mail":
        return <MailWindow key={props.environmentId} api={api} visible target={props.target} />;
      case "activity":
        return (
          <ActivityWindow api={api} environmentId={props.environmentId} apps={cache.apps} visible />
        );
      case "files":
        return <DesktopFilesWindow target={props.target} />;
      case "create-app":
        return (
          <CreateAppWindow
            api={api}
            apps={cache.apps ?? []}
            onChanged={reloadApps}
            onOpenApp={(nextApp) => {
              void popOutDesktopWindow({
                api,
                environmentId: props.environmentId,
                appId: nextApp.id,
                title: nextApp.title,
                apps: cache.apps,
              });
            }}
            onCreateWithAgent={(idea) => {
              appUsage(props.environmentId).action("app_create_requested");
              const trimmed = idea.trim();
              selectPacComputer(props.environmentId);
              void router.navigate({ to: "/" });
              if (trimmed) {
                toastManager.add({
                  type: "info",
                  title: entryTitle("create-app", null),
                  description: `/create-app ${trimmed}`,
                });
              }
            }}
          />
        );
      case "memory":
      case "app-center":
        return <PacPageMessage title={resolvedTitle} />;
    }
  };

  return (
    <div
      data-pac-standalone-app={props.appId}
      className="relative flex h-dvh min-h-0 min-w-0 flex-1 flex-col bg-background text-pac-fg"
    >
      <header
        data-pac-native-titlebar=""
        data-pac-standalone-app-header=""
        className={cn(
          "flex h-11 shrink-0 items-center justify-between gap-3 border-b border-border bg-pac-card pe-2.5 max-sm:h-13 max-sm:gap-1 max-sm:pe-1",
          isMacDesktop && !fullscreen ? "pl-21" : "ps-3",
          browserFullscreen &&
            "[-webkit-app-region:no-drag]! pointer-fine:absolute pointer-fine:inset-x-0 pointer-fine:top-0 pointer-fine:z-50 pointer-fine:-translate-y-full pointer-fine:after:absolute pointer-fine:after:inset-x-0 pointer-fine:after:top-full pointer-fine:after:h-1 pointer-fine:hover:translate-y-0 pointer-fine:focus-within:translate-y-0",
        )}
      >
        <div className="flex min-w-0 items-center gap-2">
          <DesktopGlyph
            kind={kind}
            appId={props.appId}
            icon={installed?.icon}
            size={18}
            className="shrink-0"
          />
          <div className="flex min-w-0 items-baseline gap-2 max-sm:flex-col max-sm:items-stretch max-sm:gap-0">
            <span className="truncate text-pac-sm/4.5 font-semibold">{resolvedTitle}</span>
            {computer ? (
              <span className="truncate text-xs text-pac-muted">
                <span className="max-sm:hidden">· </span>
                {computer.label}
              </span>
            ) : null}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1 max-sm:gap-0 max-sm:[&>button]:size-11 max-sm:[&>button]:p-0 max-sm:[&_svg]:size-5">
          {browserFullscreen ? (
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={exitBrowserFullscreen}
              aria-label={gt`Exit full screen`}
            >
              <MinimizeIcon className="size-3.5" />
            </Button>
          ) : null}
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              selectPacComputer(props.environmentId);
              appUsage(props.environmentId, props.appId).action("app_collaboration_requested");
              const boundThreadId = desktopChatThreadId(activeSpace);
              if (boundThreadId) {
                void router.navigate({
                  to: "/$environmentId/$threadId",
                  params: { environmentId: props.environmentId, threadId: boundThreadId },
                });
              } else {
                void router.navigate({ to: "/" });
              }
            }}
            aria-label={gt`Collaborate with Agent`}
          >
            <BotIcon className="size-3.5" />
            <span className="max-sm:hidden">
              <T>Agent</T>
            </span>
          </Button>
          {kind === "app" ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setExternalMcpOpen(true)}
              aria-label={gt`Connect external CLI`}
            >
              <TerminalIcon className="size-3.5" />
              <span className="max-sm:hidden">
                <T>CLI MCP</T>
              </span>
            </Button>
          ) : null}
          <Button
            variant="ghost"
            size="sm"
            onClick={handleDockBack}
            aria-label={gt`Return to main window`}
          >
            <Minimize2Icon className="size-3.5" />
            <span className="max-sm:hidden">
              <T>Return to main window</T>
            </span>
          </Button>
        </div>
      </header>
      <div className="relative flex min-h-0 flex-1 flex-col">{renderContent()}</div>
      <ExternalMcpDialog
        api={api}
        open={externalMcpOpen}
        appTitle={resolvedTitle}
        onClose={() => setExternalMcpOpen(false)}
      />
    </div>
  );
}
