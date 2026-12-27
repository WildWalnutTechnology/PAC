import {
  APPS,
  appDisplayTitle,
  isAppSubdomainUrl,
  parseAppSelection,
  parseAppSource,
  type AppSourceReference,
  type AppOpenResponse,
  type InstalledApp,
  type SpaceLiveContext,
} from "@t3tools/pac-contracts";
import { T, useGT } from "gt-react";
import { type ReactNode, useContext, useEffect, useEffectEvent, useRef, useState } from "react";

import { Button } from "~/components/ui/button";
import { useStableCallback } from "~/hooks/useStableCallback";
import { LiveAppFrame } from "./LiveAppFrame";
import { useTheme } from "~/hooks/useTheme";

import { ensureLocalApi } from "~/localApi";

import { isPacApiError, type PacApi } from "../api";
import { currentPacApi, pacApiScope } from "../cache/pacCache";
import {
  canReadAppFile,
  offerFrameDownload,
  openFileMessage,
  sendOpenedFile,
} from "../files/fileActions";
import { openEverythingSelection } from "./everythingSelection";
import { usePacComputer } from "../usePacApi";
import { PhoneWindowNavigation } from "../touch/PhoneWindowNavigation";
import { AppLaunchScreen } from "./AppLaunch";
import { nativeAppMessage, preloadAppFrame, startingPollDelay, takeAppOpen } from "./appWarmup";
import { registerLoadedEditor } from "./closedAppWindows";
import { setAppStopped, useDesktopStore } from "./desktopStore";
import {
  appWindowPhase,
  hasAppTicket,
  IOS_EDITOR_APP_IDS,
  resolvesLocalhostSubdomains,
  selectAppFrameUrl,
} from "./desktop.logic";
import { PacLoader } from "../cache/PacLoading";

interface Opened {
  readonly url: string;
  readonly app: Pick<InstalledApp, "state" | "error"> | null;
  readonly error: string | null;
  /** Bumped on every open, so a reconnect reloads the page. */
  readonly load: number;
  /** A link app (an agent opened its window): `url` is the service's own address, shown as a button. */
  readonly external?: boolean;
  readonly nativeOnly?: boolean;
  readonly notInstalled?: boolean;
}

/**
 * A container app in a window (06 · 6.4): opens it on the runtime (starting a stopped container)
 * and shows its launch screen until the page has loaded. The frame gets the App's color-scheme,
 * which is what `prefers-color-scheme` answers inside. Offline keeps the last page visible with a status notice.
 */
export interface AppAskAgentEvent {
  readonly appId: string;
  readonly prompt?: string;
  readonly target?: string;
  readonly title?: string;
  readonly selection?: SpaceLiveContext["selection"];
}

interface AppWindowProps {
  readonly api: PacApi | null;
  readonly notInstalledFallback?: ReactNode;
  readonly loadingFallback?: ReactNode;
  /** A retained page whose editor announces pac.app.ready can recover on the next visit. */
  readonly retryUnreadyOnShow?: boolean;
  readonly preloadOnly?: boolean;
  readonly appId: string;
  readonly title: string;
  /** The manifest's icon name, for the launch screen of apps without a scene of their own. */
  readonly icon?: string | undefined;
  readonly target?: string;
  readonly windowId?: string | undefined;
  readonly desktop?: {
    environmentId: string;
    active: boolean;
    detached: boolean;
    onAgent: () => void;
  };
  /** A user-confirmed source opens alongside the original editor. Never nest further sources. */
  readonly sourceRef?: AppSourceReference;
  readonly visible: boolean;
  readonly onTouchActivate?: (() => void) | undefined;
  /** A recently closed page has no live window and must not dispatch commands or retry. */
  readonly parked?: { discard: () => void } | undefined;
  readonly onContextChange?: ((context: Omit<SpaceLiveContext, "updatedAt">) => void) | undefined;
  readonly onAskAgent?: ((request: AppAskAgentEvent) => void) | undefined;
  readonly onRequestExternalMcp?: ((appId: string) => void) | undefined;
}

export function AppWindow(props: AppWindowProps) {
  const gt = useGT();
  const computer = usePacComputer().computer;
  const key = pacApiScope(props.api) ?? props.desktop?.environmentId ?? computer?.environmentId;
  const stopped = useDesktopStore((store) =>
    key ? store.byComputer[key]?.stoppedApps?.includes(props.appId) : false,
  );
  // Unmount the entire live frame and its retry effects before accepting another open.
  if (!key || !stopped) return <RunningAppWindow {...props} computerKey={key} />;
  if (props.parked) return null;
  return (
    <div
      className="relative flex min-h-0 flex-1 flex-col bg-background"
      data-pac-app-window={props.appId}
      hidden={!props.visible}
    >
      <WindowCover
        title={gt`Stopped ${{ name: props.title }}`}
        action={
          <Button
            variant="outline"
            size="sm"
            disabled={!props.api}
            onClick={() => {
              if (props.api && currentPacApi(props.api) === props.api)
                setAppStopped(props.api, key, props.appId, false);
            }}
          >
            <T>Open</T>
          </Button>
        }
      />
    </div>
  );
}

function RunningAppWindow(props: AppWindowProps & { readonly computerKey: string | undefined }) {
  const gt = useGT();
  const { resolvedTheme } = useTheme();
  const { api, appId, computerKey } = props;
  const [source, setSource] = useState<{
    api: PacApi;
    computerKey: typeof computerKey;
    frame: string;
    target: AppSourceReference;
  } | null>(null);
  const [opened, setOpened] = useState<Opened | null>(null);
  /** The frame (url#load) whose page has finished loading. */
  const [loadedFrame, setLoadedFrame] = useState<string | null>(null);
  const phoneWindow = useContext(PhoneWindowNavigation);
  const [ownNavigation, setOwnNavigation] = useState<string | null>(null);
  // A gateway error page can also fire load. Only a live editor announces readiness.
  const [readyFrame, setReadyFrame] = useState<string | null>(null);
  /** Opens the app again (the error state's 重试); set while the effect is live. */
  const retryRef = useRef<(() => void) | null>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);
  /**
   * The target the frame was opened at. A page that announced `pac.app.ready` with `navigate`
   * follows later targets in place (`pac.app.navigate`), so switching documents skips the reload.
   */
  const [openTarget, setOpenTarget] = useState(props.target);
  const openTargetRef = useRef(props.target);
  /** The target on screen now: `openTarget`, or where the page was navigated since. */
  const shownTargetRef = useRef(props.target);
  const [nativeFailed, setNativeFailed] = useState(false);
  const frameKey = opened ? `${opened.url}#${opened.load}` : null;
  const navigableRef = useRef<{
    key: string | null;
    navigate: (target: string | null) => void;
  } | null>(null);
  const isPreloading = useStableCallback(() => props.preloadOnly === true);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens the app on the computer and waits for its container to become healthy
  useEffect(() => {
    if (api === null) return;
    const controller = new AbortController();
    let timer: number | null = null;
    let generation = 0;
    const clearPollTimer = () => {
      if (timer !== null) {
        window.clearTimeout(timer);
        timer = null;
      }
    };
    const fail = (gen: number) => (error: unknown) => {
      if (controller.signal.aborted || gen !== generation) return;
      setOpened((current) => ({
        url: current?.url ?? "",
        app: null,
        error: isPacApiError(error) ? error.message : String(error),
        nativeOnly: isPacApiError(error) && error.code === "native_app_required",
        notInstalled: isPacApiError(error) && error.code === "not_found",
        load: current?.load ?? 0,
      }));
    };
    const pickUrl = (response: Partial<AppOpenResponse>) => {
      const locationUrl = selectAppFrameUrl(response, api.connection?.baseUrl, location.href, {
        subdomains: resolvesLocalhostSubdomains(navigator.userAgent),
      });
      const source = props.sourceRef;
      if (!source || response.external || source.appId !== appId || !locationUrl)
        return locationUrl;
      // Only append validated parameters to the gateway-issued address, never to an app-provided URL.
      const url = new URL(locationUrl, location.href);
      url.searchParams.set("pac_target", source.id);
      if (source.sheetId) url.searchParams.set("sheet", source.sheetId);
      if (source.range) url.searchParams.set("range", source.range);
      return url.href;
    };
    const poll = (url: string, attempt: number, gen: number) => {
      clearPollTimer();
      timer = window.setTimeout(() => {
        timer = null;
        if (controller.signal.aborted || gen !== generation) return;
        void api
          .get<InstalledApp>(APPS.status(appId), { signal: controller.signal })
          .then((app) => {
            if (controller.signal.aborted || gen !== generation) return;
            if (app.state === "running" && hasAppTicket(url)) {
              // Refresh single-use gateway tickets after cold starts so slow boots never hit expiry.
              void api
                .post<AppOpenResponse>(
                  APPS.open(appId),
                  { warmup: true, ...(openTarget ? { target: openTarget } : {}) },
                  {
                    signal: controller.signal,
                  },
                )
                .then((fresh) => {
                  if (controller.signal.aborted || gen !== generation) return;
                  setOpened((current) => ({
                    url: pickUrl(fresh),
                    app,
                    error: null,
                    load: (current?.load ?? 0) + 1,
                    ...(fresh.external ? { external: true } : {}),
                  }));
                })
                .catch(() => {
                  // The fresh ticket is only a safeguard: keep the first one rather than failing.
                  if (controller.signal.aborted || gen !== generation) return;
                  setOpened((current) => ({ url, app, error: null, load: current?.load ?? 0 }));
                });
              return;
            }
            setOpened((current) => ({ url, app, error: null, load: current?.load ?? 0 }));
            if (app.state !== "running" && app.state !== "error") poll(url, attempt + 1, gen);
          }, fail(gen));
      }, startingPollDelay(attempt));
    };
    const open = () => {
      generation += 1;
      const gen = generation;
      clearPollTimer();
      setOpened((current) =>
        current && current.error !== null ? { ...current, error: null } : current,
      );
      const preload = isPreloading();
      const request = preload
        ? preloadAppFrame(api, appId, controller.signal, openTarget)
        : takeAppOpen(api, appId, openTarget);
      void request.then(
        (response) => {
          if (controller.signal.aborted || gen !== generation) return;
          const url = pickUrl(response);
          setOpened((current) => ({
            url,
            app: { state: response.state },
            error: null,
            load: (current?.load ?? 0) + 1,
            ...(response.external ? { external: true } : {}),
          }));
          if (response.external) return;
          // An app already in error is started again by open; the status poll brings its message.
          if (response.state !== "running") poll(url, 0, gen);
        },
        (error: unknown) => {
          if (controller.signal.aborted || gen !== generation) return;
          // The click can arrive while the runtime is declining a speculative open.
          if (preload && !isPreloading() && currentPacApi(api) === api) open();
          else fail(gen)(error);
        },
      );
    };
    open();
    retryRef.current = open;
    return () => {
      retryRef.current = null;
      controller.abort();
      clearPollTimer();
    };
  }, [api, appId, openTarget, props.sourceRef, isPreloading]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a new target either navigates the loaded page in place or opens the app again at it
  useEffect(() => {
    if (props.target === shownTargetRef.current) return;
    shownTargetRef.current = props.target;
    if (navigableRef.current?.key === frameKey && navigableRef.current) {
      navigableRef.current.navigate(props.target ?? null);
      return;
    }
    openTargetRef.current = props.target;
    setOpenTarget(props.target);
  }, [props.target, frameKey]);

  const requestSource = (value: unknown) => {
    if (
      !props.visible ||
      props.sourceRef ||
      (source &&
        source.api === api &&
        source.computerKey === computerKey &&
        source.frame === opened?.url) ||
      !api ||
      !opened ||
      opened.external ||
      opened.error ||
      appId !== "pac.docs"
    )
      return;
    const target = parseAppSource(value);
    if (target) setSource({ api, computerKey, frame: opened.url, target });
  };

  const onAppMessage = useStableCallback(
    (value: unknown, ports: readonly MessagePort[], navigate: (target: string | null) => void) => {
      if (props.parked) return;
      const message = openFileMessage(appId);
      const target = props.target;
      if (api && message && target && value === message && ports[0]) {
        void sendOpenedFile(api, appId, target, ports[0]);
        return;
      }
      const data = value as Record<string, unknown> | null;
      if (!data || typeof data !== "object") return;
      // Only a first-party page with its own iPhone controls can replace the
      // window bar. Existing installations keep the host's Back button.
      if (data.type === "pac.app.phoneNavigation" || data.type === "pac.app.home") {
        if (
          props.sourceRef ||
          !phoneWindow ||
          data.appId !== appId ||
          !frameKey ||
          !frameRef.current ||
          (!IOS_EDITOR_APP_IDS.has(appId) && appId !== "pac.calendar")
        )
          return;
        if (data.type === "pac.app.phoneNavigation") {
          setOwnNavigation(data.active === true ? frameKey : null);
        } else if (props.visible && api && !frameRef.current.inert && !opened?.error) {
          phoneWindow.back();
        }
        return;
      }
      if (
        data.type === "pac.app.download" ||
        data.type === "pac.app.print" ||
        data.type === "pac.app.downloadFailed" ||
        data.type === "pac.app.activate"
      ) {
        if (
          props.visible &&
          api &&
          opened &&
          !opened.external &&
          !opened.error &&
          frameRef.current &&
          !frameRef.current.inert &&
          IOS_EDITOR_APP_IDS.has(appId)
        ) {
          if (data.type === "pac.app.activate") {
            if (window.__pacFormFactor === "tablet") props.onTouchActivate?.();
          } else {
            offerFrameDownload(data, appId);
          }
        }
        return;
      }
      if (data.type === "pac.app.ready" && data.navigate === true) {
        navigableRef.current = { key: frameKey, navigate };
        setReadyFrame(frameKey);
        if (shownTargetRef.current !== openTargetRef.current)
          navigate(shownTargetRef.current ?? null);
        return;
      }

      if (data.type === "pac:open-source") {
        requestSource(data.target);
        return;
      }
      if (data.type === "pac.app.context") {
        const selection = parseAppSelection(data.selection);
        props.onContextChange?.({
          appId,
          ...(props.windowId ? { activeWindowId: props.windowId } : {}),
          ...(typeof data.target === "string" ? { target: data.target } : {}),
          ...(typeof data.title === "string" ? { title: data.title } : {}),
          ...(typeof data.page === "string" ? { page: data.page } : {}),
          ...(typeof data.url === "string" ? { url: data.url } : {}),
          ...(selection ? { selection } : {}),
        });
        return;
      }

      if (data.type === "pac.app.askAgent") {
        const selection = parseAppSelection(data.selection);
        if (data.selection != null && !selection) return;
        props.onAskAgent?.({
          appId,
          ...(selection ? { selection } : {}),
          ...(typeof data.prompt === "string" ? { prompt: data.prompt.slice(0, 4000) } : {}),
          ...(typeof data.target === "string" ? { target: data.target } : {}),
          ...(typeof data.title === "string" ? { title: data.title } : {}),
        });
        return;
      }

      if (data.type === "pac.app.externalMcp") {
        props.onRequestExternalMcp?.(appId);
      }
    },
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- only the mounted app frame on its gateway origin can send app commands
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const frame = frameRef.current;
      const view = frame?.contentWindow;
      if (!frame || !view || event.source !== view) return;
      const origin = new URL(frame.src, location.href).origin;
      if (event.origin !== origin) return;
      onAppMessage(event.data, event.ports, (target) =>
        view.postMessage({ type: "pac.app.navigate", target }, origin),
      );
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [onAppMessage]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- only this authenticated Everything frame can hand a selected result to its PAC desktop
  useEffect(() => {
    if (!api || !computerKey || appId !== "pac.everything" || !opened?.url || opened.external)
      return;
    const origin = new URL(opened.url, location.href).origin;
    let channel: MessagePort | undefined;
    const connect = (event: MessageEvent) => {
      if (
        event.source !== frameRef.current?.contentWindow ||
        event.origin !== origin ||
        event.data !== "pac.everything.selections" ||
        !event.ports[0]
      )
        return;
      channel?.close();
      const port = event.ports[0];
      channel = port;
      port.onmessage = (item) => {
        void openEverythingSelection(api, computerKey, item.data).catch(() =>
          port.postMessage("open-failed"),
        );
      };
      port.postMessage("ready");
    };
    window.addEventListener("message", connect);
    return () => {
      channel?.close();
      window.removeEventListener("message", connect);
    };
  }, [api, appId, computerKey, opened?.url, opened?.external]);

  const phase = appWindowPhase(api !== null, opened?.app ?? null, opened?.error ?? null);
  const external = opened?.external === true;
  const showFrame =
    !external &&
    opened !== null &&
    opened.url !== "" &&
    (phase.kind === "ready" || phase.kind === "offline");
  const panel =
    source &&
    showFrame &&
    source.api === api &&
    source.computerKey === computerKey &&
    source.frame === opened.url
      ? source
      : null;
  const nativeView = window.desktopBridge?.pac?.appWindows?.view;
  const allow =
    appId === "pac.vlc"
      ? "autoplay; clipboard-read; clipboard-write; fullscreen"
      : "clipboard-read; clipboard-write; microphone; fullscreen";
  const frameLoaded = showFrame && loadedFrame === frameKey;
  // A spent gateway ticket returns an HTML error page, which also fires load.
  // Docs signals readiness from both the native view and the embedded frame.
  const retryUnready = props.retryUnreadyOnShow ?? appId === "pac.docs";
  const recoverOnShow = useEffectEvent(() => {
    if (phase.kind === "error") retryRef.current?.();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- retry failed opens only on a new visit.
  useEffect(() => {
    if (props.visible && retryUnready) recoverOnShow();
  }, [props.visible, retryUnready]);
  const recovered = useRef(false);
  const awaitingReady =
    retryUnready && showFrame && readyFrame !== frameKey && phase.kind === "ready";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- load can precede the editor handshake; allow one recovery per visit for a stalled frame.
  useEffect(() => {
    if (!props.visible) {
      // A parked WebKit frame retains focus even when hidden. Release its input
      // session so the software keyboard doesn't cover the next page.
      if (window.__pacFormFactor) frameRef.current?.blur();
      recovered.current = false;
      return;
    }
    if (!awaitingReady || !frameKey) return;
    const timer = window.setTimeout(
      () => {
        if (recovered.current) {
          setOpened(
            (current) => current && { ...current, error: gt`The computer did not answer.` },
          );
          return;
        }
        recovered.current = true;
        setOpened(null);
        retryRef.current?.();
      },
      frameLoaded ? 1_500 : 15_000,
    );
    return () => window.clearTimeout(timer);
  }, [props.visible, awaitingReady, frameLoaded, frameKey, gt]);
  const canRetain = frameLoaded && readyFrame === frameKey && !!props.desktop && !panel;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- only fully loaded desktop editors may survive a local close
  useEffect(() => {
    if (
      !canRetain ||
      !api ||
      !props.windowId ||
      (props.target && canReadAppFile(api, appId, props.target))
    )
      return;
    return registerLoadedEditor(api, props.windowId, appId);
  }, [api, appId, props.windowId, props.target, canRetain]);
  const launching =
    !external &&
    (phase.kind === "starting" || (phase.kind === "ready" && (!frameLoaded || awaitingReady)));
  const stage =
    opened === null
      ? gt`Connecting…`
      : phase.kind === "starting"
        ? opened.app?.state === "installing"
          ? gt`Installing…`
          : gt`Waking up the app…`
        : gt`Loading…`;
  return (
    <div
      className="relative flex min-h-0 flex-1 flex-col bg-background"
      data-pac-app-window={appId}
      data-phone-own-navigation={
        phoneWindow &&
        frameLoaded &&
        ownNavigation === frameKey &&
        phase.kind === "ready" &&
        !panel &&
        !external
          ? ""
          : undefined
      }
      hidden={!props.visible}
    >
      {showFrame &&
      nativeView &&
      props.desktop &&
      props.windowId &&
      !nativeFailed &&
      appId !== "pac.everything" &&
      isAppSubdomainUrl(opened.url) &&
      opened.url.startsWith("http://") &&
      frameKey ? (
        <LiveAppFrame
          update={nativeView}
          environmentId={props.desktop.environmentId}
          appId={appId}
          windowId={props.windowId}
          title={props.title}
          target={props.target}
          theme={resolvedTheme}
          url={opened.url}
          allow={allow}
          frameKey={frameKey}
          detached={props.desktop.detached}
          active={props.desktop.active && phase.kind !== "offline" && !panel}
          onMessage={onAppMessage}
          onAgent={() => {
            if (!props.parked) props.desktop?.onAgent();
          }}
          onMcp={() => props.onRequestExternalMcp?.(appId)}
          onLoad={() => setLoadedFrame(frameKey)}
          onFallback={(crashed) => {
            if (props.parked) return props.parked.discard();
            navigableRef.current = null;
            setNativeFailed(true);
            // A renderer crash can happen after the one-time ticket was consumed.
            if (crashed) {
              setOpened(null);
              retryRef.current?.();
            }
          }}
        />
      ) : showFrame ? (
        // oxlint-disable-next-line react/iframe-missing-sandbox -- apps are full web apps (scripts, storage, forms); the gateway and the per-app origin isolate them
        <iframe
          ref={frameRef}
          key={frameKey}
          title={props.title}
          inert={!!props.parked || phase.kind === "offline" || !!panel}
          src={opened.url}
          className="min-h-0 flex-1 border-0 bg-transparent"
          style={{ colorScheme: resolvedTheme }}
          allow={allow}
          onLoad={() => setLoadedFrame(frameKey)}
        />
      ) : null}
      {panel ? (
        <SourcePanel
          api={panel.api}
          target={panel.target}
          visible={props.visible}
          close={() => setSource(null)}
        />
      ) : null}
      {launching && props.loadingFallback && (!opened || showFrame) ? (
        <div className="absolute inset-0 flex overflow-hidden bg-background">
          {props.loadingFallback}
        </div>
      ) : external && opened !== null ? (
        <WindowCover
          title={gt`${{ name: props.title }} opens in your browser`}
          detail={gt`It is an online service run by its maker, so it does not show inside Pac.`}
          action={
            <Button
              variant="outline"
              size="sm"
              onClick={() => void ensureLocalApi().shell.openExternal(opened.url)}
            >
              <T>Open in browser</T>
            </Button>
          }
        />
      ) : showFrame && (launching || phase.kind === "offline") ? (
        <span
          role="status"
          className="pointer-events-none absolute end-3 top-3 max-w-sm rounded-md bg-background px-2 py-1 text-xs text-muted-foreground shadow-sm"
        >
          {phase.kind === "offline"
            ? gt`The app keeps running on your computer. This window reloads when you are back.`
            : stage}
        </span>
      ) : phase.kind === "offline" ? (
        <WindowCover
          title={gt`Offline`}
          detail={gt`The app keeps running on your computer. This window reloads when you are back.`}
        />
      ) : opened?.nativeOnly ? (
        <WindowCover title={props.title} detail={nativeAppMessage()} />
      ) : phase.kind === "error" && opened?.notInstalled && props.notInstalledFallback ? (
        props.notInstalledFallback
      ) : phase.kind === "error" ? (
        <WindowCover
          title={gt`${{ name: props.title }} did not start`}
          detail={phase.message}
          action={
            <Button variant="outline" size="sm" onClick={() => retryRef.current?.()}>
              <T>Try again</T>
            </Button>
          }
        />
      ) : launching ? (
        <AppLaunchScreen
          kind="app"
          appId={appId}
          icon={props.icon}
          title={props.title}
          stage={stage}
        />
      ) : null}
    </div>
  );
}

export function WindowCover(props: {
  readonly title: string;
  readonly detail?: string;
  readonly busy?: boolean;
  readonly action?: ReactNode;
}) {
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-background/85 p-8 text-center backdrop-blur-sm">
      {props.busy ? <PacLoader /> : null}
      <p className="text-sm font-medium">{props.title}</p>
      {props.detail ? (
        <p className="max-w-md text-sm whitespace-pre-wrap text-muted-foreground">{props.detail}</p>
      ) : null}
      {props.action}
    </div>
  );
}

export function SourcePanel({
  api,
  target,
  visible,
  close,
  fromHistory = false,
}: {
  api: PacApi;
  target: AppSourceReference;
  visible: boolean;
  close: () => void;
  fromHistory?: boolean;
}) {
  const gt = useGT();
  const [state, setState] = useState<"confirm" | "loading" | "open" | "error">("confirm");
  const [current, setCurrent] = useState<string | number>();
  const open = async () => {
    setState("loading");
    try {
      const { apps } = await api.get<{ apps: InstalledApp[] }>(APPS.list);
      const trusted = (id: string) =>
        apps.some(
          (a) =>
            a.id === id &&
            a.source === "pac" &&
            a.kind === "docker" &&
            (a.state === "starting" || a.state === "running" || a.state === "stopped"),
        );
      if ((!fromHistory && !trusted("pac.docs")) || !trusted(target.appId)) {
        setState("error");
        return;
      }
      setState("open");
    } catch {
      setState("error");
    }
  };
  const name = target.appId === "pac.calendar" ? gt`Calendar` : appDisplayTitle(target.appId);
  return (
    <section
      className="absolute inset-0 z-10 flex min-h-0 flex-col bg-background text-foreground"
      aria-label={gt({ context: "Cited source of a task result" })`Source`}
    >
      <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2 text-xs">
        <Button size="xs" variant="outline" onClick={close}>
          {fromHistory ? gt`Back to task` : gt`Back to document`}
        </Button>
        <span className="min-w-0 break-all">
          {name} · {target.id}
          {target.sheetId ? ` · ${target.sheetId}` : ""}
          {target.range ? ` · ${target.range}` : ""}
        </span>
        {target.revision !== undefined ? (
          <span className="break-all">
            {gt`Cited version`} {String(target.revision)}
          </span>
        ) : null}
        {state === "open" ? (
          <span role="status" className="text-muted-foreground">
            {target.revision === undefined
              ? gt`Current version`
              : current === undefined
                ? gt`Version not verified`
                : current === target.revision
                  ? gt`Version matches`
                  : gt`Source has changed`}
          </span>
        ) : null}
      </div>
      {state === "open" ? (
        <AppWindow
          api={api}
          appId={target.appId}
          sourceRef={target}
          title={name}
          target={target.id}
          visible={visible}
          onContextChange={({ target: id, selection }) =>
            setCurrent(
              id === target.id &&
                (!target.sheetId || target.sheetId === selection?.sheetId) &&
                (target.appId === "pac.calendar"
                  ? selection?.kind === "calendar-event" && selection.ids[0] === id
                  : target.appId === "pac.sheets"
                    ? selection?.kind === "range" &&
                      (!target.range ||
                        (selection.ids.length === 1 && selection.ids[0] === target.range))
                    : selection?.kind === "document-blocks")
                ? selection?.revision
                : undefined,
            )
          }
        />
      ) : (
        <div className="m-auto flex max-w-md flex-col items-center gap-3 p-4 text-center text-sm">
          <p>
            {state === "error"
              ? fromHistory
                ? gt`Source unavailable. Check that the app is installed.`
                : gt`Source unavailable. Check that both apps are installed.`
              : gt`Open the current source on this computer?`}
          </p>
          <Button
            disabled={state === "loading" || !visible}
            size="sm"
            onClick={() => void open()}
          >{gt`Open source`}</Button>
        </div>
      )}
    </section>
  );
}
