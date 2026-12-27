import { appUsage } from "../analytics";
import { useAppFailure } from "./appFailure";
import { submitAppAction } from "./appActions";
import { PacSearchInput } from "../PacSearchInput";
import { appDescription, upstreamName, withAppName } from "../appNames";
import type { EnvironmentId } from "@t3tools/contracts";
import {
  APPS,
  CAPABILITY_PACKS,
  MCP_SERVER_PRESETS,
  SYSTEM,
  type AppCategory,
  type AppInstallRequest,
  type AppProgressResponse,
  type CatalogApp,
  type CatalogCollection,
  type CatalogResponse,
  type InstalledApp,
  type PacSystemInfo,
} from "@t3tools/pac-contracts";
import * as Schema from "effect/Schema";
import {
  ArrowRightIcon,
  BotIcon,
  ChevronRightIcon,
  CompassIcon,
  DownloadIcon,
  PlugIcon,
  EllipsisIcon,
  RefreshCwIcon,
  XIcon,
} from "lucide-react";
import { T, useGT, useLocale, useMessages } from "gt-react";
import { useFormattingLocale } from "~/i18n/I18nProvider";
import { localizedEntry } from "./catalogDescriptions";
import {
  type ReactNode,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Menu, MenuTrigger, MenuPopup, MenuItem, MenuSeparator } from "~/components/ui/menu";
import { Input } from "~/components/ui/input";
import { Switch } from "~/components/ui/switch";
import { useSidebar } from "~/components/ui/sidebar";
import { Spinner } from "~/components/ui/spinner";
import { Textarea } from "~/components/ui/textarea";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";
import { COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS } from "~/workspaceTitlebar";
import { PhoneMarketLogs } from "./PhoneMarketLogs";
import { usePacCompact, usePaperTouch } from "../shell/pacPhone";
import { PacNavigationButtons } from "../shell/PacSidebarToolbar";
import { pageModule, PageSlot } from "../pageModule";
import { usePageIntent } from "../usePageIntent";
import { DiscoverApps, DiscoverStories, DiscoverWelcome } from "./featured/DiscoverShowcase";
import { FeaturedBanner } from "./featured/FeaturedBanner";

import { PacPageColumn, PacPageFrame } from "../PacPageFrame";
import { isPacApiError, type PacApi } from "../api";
import { useCreateAppWorkspace } from "../create/useCreateAppWorkspace";
import {
  type AppCenterSection,
  appDiscovery,
  catalogWithInstalledApps,
  dockerUnavailable,
  missingDockerBuilder,
  featuredApp,
  liveCollections,
  memoryLabel,
  memoryWarning,
  parseSection,
  sectionEntries,
  type MemoryWarning,
} from "./appCenter.logic";
import { useApiGet } from "./useApiGet";
import { PAC_NAVIGATION_REUSE_MS } from "../cache/pacCache";
import {
  catalogAction,
  CREATE_APP_ICON_ID,
  customAppRequest,
  EMPTY_CUSTOM_APP,
  hasDesktopWindow,
  isEmbeddedCapabilityApp,
  matchesAppTitle,
  withAppDisplayTitle,
  type CustomAppForm,
  type CustomAppProblem,
} from "./desktop.logic";
import { DesktopGlyph } from "./glyphs";
import "./appCenterCards.css";
import { PacCardSkeleton } from "../PacSkeletons";
import { FileSurfaceFailure } from "~/components/files/fileSurfaceChrome";
import { PacLoaderBlock } from "../cache/PacLoading";
import { APP_CATALOG_TIMEOUT_MS, installApp, observeAppProgress } from "../updates/appProgress";
import {
  clearAppCenterResult,
  hasQueuedApps,
  runAppCenterUpdates,
  systemSwitching,
  usePacUpdateRun,
} from "../updates/updateAllRun";
import { isPacAppRestarting, usePacAppRestarting } from "../updates/pacAppRestart";
import { useSystemUpdateStore } from "../settings/systemUpdate";
import { InstallProgress, UpdateProgress, UpdateProgressInline } from "../updates/UpdateProgress";

const phoneMarket = pageModule(async () => ({
  default: (await import("./PhoneAppCenter")).PhoneAppCenter,
}));
const phoneStudio = pageModule(async () => ({
  default: (await import("./CreateAppWindow")).CreateAppStudio,
}));
const capabilityPacks = pageModule(async () => ({
  default: (await import("./CapabilityPacks")).CapabilityPacks,
}));
// The connector artwork is only needed when a search matches a capability.
const connectorIcon = pageModule(async () => ({
  default: (await import("../settings/ConnectorCatalog")).ConnectorIcon,
}));

interface AppCenterProps {
  readonly title: string;
  readonly environmentId: EnvironmentId;
  readonly api: PacApi | null;
  readonly getApi?: () => PacApi | null;
  readonly computerLabel: string | null;
  readonly apps: ReadonlyArray<InstalledApp>;
  readonly appsPending?: boolean;
  readonly appsError?: string | null;
  readonly section: AppCenterSection;
  readonly onSection: (section: AppCenterSection) => void;
  readonly selectedId: string | null;
  readonly onSelect: (appId: string | null) => void;
  readonly onOpenApp: (app: InstalledApp) => void;
  readonly onCreateWithAgent?: (idea: string) => void;
  readonly onIterateWithAgent?: ((app: InstalledApp) => void) | undefined;
  readonly onChanged: () => void;
}

type LiveProgress = Readonly<AppProgressResponse["progress"]>;

export function AppCenter(props: AppCenterProps) {
  return <ComputerAppCenter key={props.environmentId} {...props} />;
}

function ComputerAppCenter(props: AppCenterProps) {
  const gt = useGT();
  const locale = useLocale();
  const formattingLocale = useFormattingLocale();
  const appFailure = useAppFailure();
  const creator = useCreateAppWorkspace(props.environmentId);
  const categoryLabel = useCategoryLabel();
  const catalog = useApiGet<CatalogResponse>(props.api, APPS.catalog, undefined, {
    reuseMs: PAC_NAVIGATION_REUSE_MS,
    timeoutMs: APP_CATALOG_TIMEOUT_MS,
    reportRefreshErrors: true,
  });
  const catalogUnavailable = !props.api || !!catalog.error || !!catalog.data?.stale;
  const system = useApiGet<PacSystemInfo>(props.api, SYSTEM.info, undefined, {
    reuseMs: PAC_NAVIGATION_REUSE_MS,
  });
  const [query, setQuery] = useState("");
  const { isMobile, openMobile, setOpenMobile } = useSidebar();
  const touch = usePaperTouch();
  const phone = usePacCompact();
  const viewed = useRef<string | null>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const sectionHeading = useRef<HTMLHeadingElement>(null);
  const focusAfterClose = useRef<"search" | "heading" | null>(null);
  const { selectedId, onSelect: setSelectedId } = props;
  const trail = useRef<
    {
      section: AppCenterSection;
      query: string;
      trigger: string;
      scrollTop: number;
    }[]
  >([]);
  const [forward, setForward] = useState<typeof trail.current>([]);
  const center = useRef<HTMLDivElement>(null);
  const returning = useRef<(typeof trail.current)[number] | undefined>(undefined);
  const changeSection = (next: AppCenterSection) => {
    if (next === "updates") catalog.reload();
    trail.current = [];
    setForward([]);
    returning.current = undefined;
    setSelectedId(null);
    setQuery("");
    props.onSection(next);
  };
  const navigateFromColumn = (next: AppCenterSection) => {
    changeSection(next);
    if (isMobile && openMobile) {
      focusAfterClose.current = "heading";
      setOpenMobile(false);
    }
  };
  const focusSearch = () => {
    if (isMobile && openMobile) {
      focusAfterClose.current = "search";
      setOpenMobile(false);
    } else {
      searchInput.current?.focus();
    }
  };
  const [otherAction, setWorking] = useState<string | null>(null);
  // POST returns 202 before the installed-apps list refreshes. Keep each request visible across
  // both gaps, including concurrent installs and an empty first progress poll.
  const [installs, setInstalls] = useState<ReadonlyMap<string, InstalledApp | null>>(new Map());
  const [snapshot, setSnapshot] = useState(props.apps);
  if (snapshot !== props.apps) {
    setSnapshot(props.apps);
    // A successful list after a 202 is authoritative, even if another client has since
    // uninstalled the app. Keep requests still waiting for their POST response.
    if (installs.size && !props.appsPending && !props.appsError) {
      const next = new Map(installs);
      for (const [id, accepted] of installs) {
        if (accepted) next.delete(id);
      }
      if (next.size !== installs.size) setInstalls(next);
    }
  }
  const queue = usePacUpdateRun((state) => state.appCenter[props.environmentId]);
  const railUpdating = usePacUpdateRun((state) => hasQueuedApps(state.runs[props.environmentId]));
  const restarting = usePacAppRestarting();
  const switching = useSystemUpdateStore((state) =>
    systemSwitching(state.phases[props.environmentId]),
  );
  const active = queue?.state === "running" ? queue : null;
  const working = active?.id ?? otherAction;
  const bulk = active?.bulk ?? null;
  const appProgress = active?.progress ?? null;
  const upgradeApproval = queue?.state === "approval" ? queue.approval : null;
  const updatesDisabled =
    restarting ||
    switching ||
    railUpdating ||
    working !== null ||
    installs.size > 0 ||
    catalogUnavailable ||
    catalog.refreshing;
  /** Passive progress of all in-flight installs/upgrades (including background auto-updates). */
  const [polled, setPolled] = useState<{ api: PacApi; progress: LiveProgress } | null>(null);
  const liveProgress: LiveProgress = polled && polled.api === props.api ? polled.progress : {};
  const [error, setError] = useState<string | null>(null);
  const [logsFor, setLogsFor] = useState<InstalledApp | null>(null);
  const [uninstall, setUninstall] = useState<InstalledApp | null>(null);
  const [heavy, setHeavy] = useState<{ entry: CatalogApp; warning: MemoryWarning } | null>(null);
  const { isListed, collections } = appDiscovery(catalog.data);
  const section = parseSection(
    catalog.data &&
      !collections.length &&
      (props.section === "collections" || props.section.startsWith("collection:"))
      ? "discover"
      : props.section,
  );
  const installed = new Map(props.apps.map((app) => [app.id, withAppDisplayTitle(app)]));
  for (const [id, accepted] of installs) {
    if (accepted) installed.set(id, withAppDisplayTitle(accepted));
  }
  const messages = useMessages();
  const allEntries = catalogWithInstalledApps(catalog.data, installed.values())
    .map((entry) => localizedEntry(withAppName(entry), messages))
    .filter((entry) => !isEmbeddedCapabilityApp(entry.id));
  const listed = allEntries.filter(isListed);
  const matchesEntry = (entry: CatalogApp) =>
    matchesAppTitle(entry.id, entry.title, query, installed.get(entry.id)?.manifest?.ui?.aliases) ||
    matches(query, appDescription(entry.id, entry.description));
  const entries = listed.filter(matchesEntry);
  const totalMemory = system.data?.memory.totalBytes ?? null;
  const pending = allEntries.filter(
    (entry) => catalogAction(entry, installed.get(entry.id)) === "update",
  );
  const updates = pending.filter(matchesEntry);
  const library = Array.from(installed.values()).filter(
    (app) =>
      !isEmbeddedCapabilityApp(app.id) &&
      (app.kind === "docker" || app.kind === "link") &&
      app.state !== "not-installed",
  );
  const installedApps = library.filter((app) =>
    matchesAppTitle(app.id, app.title, query, app.manifest?.ui?.aliases),
  );
  /** "Linux app" / "Web link" next to the title; plain web apps carry none. */
  const kindBadge = (kind: "linux" | "link" | "web" | undefined): string | undefined =>
    kind === "linux"
      ? gt({
          context: "app center badge: a Linux desktop program streamed into a window",
        })`Linux app`
      : kind === "link"
        ? gt({ context: "app center badge: an online service that opens in the browser" })`Web link`
        : undefined;
  const [featuredId, setFeaturedId] = useState<string | null>(null);
  const picks = listed.filter((app) => app.featured);
  const featured = picks.find((app) => app.id === featuredId) ?? featuredApp(listed);
  const browsing = section.kind === "discover" || section.kind === "category";
  const searching = query.trim() !== "";
  // 能力 are installed elsewhere in this window; a search on Discover still has to find them.
  const matchingPacks = searching
    ? CAPABILITY_PACKS.flatMap((pack) => {
        const preset = MCP_SERVER_PRESETS.find((entry) => entry.id === pack.id);
        return preset &&
          `${preset.title} ${preset.id} ${preset.description}`
            .toLowerCase()
            .includes(query.trim().toLowerCase())
          ? [preset]
          : [];
      })
    : [];
  const openSubpage = (next: AppCenterSection, trigger: string) => {
    setForward([]);
    trail.current.push({
      section: props.section,
      query,
      trigger,
      scrollTop: center.current?.scrollTop ?? 0,
    });
    setSelectedId(null);
    setQuery("");
    props.onSection(next);
  };
  const openCollection = (id: string) =>
    openSubpage(`collection:${id}`, `[data-pac-collection="${CSS.escape(id)}"]`);
  const goForward = () => {
    const next = forward.at(-1);
    if (!next) return;
    setForward(forward.slice(0, -1));
    trail.current.push({
      section: props.section,
      query,
      trigger: next.trigger,
      scrollTop: center.current?.scrollTop ?? 0,
    });
    returning.current = next;
    setSelectedId(null);
    setQuery(next.query);
    props.onSection(next.section);
  };
  const goBack = () => {
    const origin = trail.current.pop();
    setForward([
      ...forward,
      {
        section: props.section,
        query,
        trigger: origin?.trigger ?? "[data-pac-collection]",
        scrollTop: center.current?.scrollTop ?? 0,
      },
    ]);
    returning.current = origin;
    setSelectedId(null);
    setQuery(origin?.query ?? "");
    props.onSection(
      origin?.section ?? (section.kind === "collection" ? "collections" : "discover"),
    );
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- restores scroll and keyboard focus after navigation
  useLayoutEffect(() => {
    const viewport = center.current;
    if (!viewport) return;
    const from = returning.current;
    if (from?.section === props.section) {
      viewport.scrollTop = from.scrollTop;
      const target =
        viewport.querySelector<HTMLButtonElement>(from.trigger) ?? sectionHeading.current;
      target?.focus({ preventScroll: true });
    } else {
      viewport.scrollTop = 0;
    }
    returning.current = undefined;
  }, [props.section]);
  const liveSets = liveCollections(listed, collections);
  const matchingSets = liveSets.filter(({ collection }) =>
    matches(query, collection.title, collection.description),
  );
  const visibleEntries =
    section.kind === "updates" ? updates : sectionEntries(section, entries, collections);
  // Desktop shortcuts may still point to installed apps no longer promoted on Discover.
  const selected = allEntries.find(
    (entry) => entry.id === selectedId && (isListed(entry) || installed.has(entry.id)),
  );

  const panel = selected ? "detail" : section.kind;
  const detailId = selected?.id;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- report a committed catalog view once, independent of polling and search rendering.
  useEffect(() => {
    const key = JSON.stringify([props.environmentId, panel, detailId]);
    if (viewed.current === key) return;
    viewed.current = key;
    appUsage(props.environmentId, detailId).section(`apps_${panel}`);
  }, [props.environmentId, panel, detailId, viewed]);

  const run = async (id: string, action: () => Promise<unknown>) => {
    clearAppCenterResult(props.environmentId);
    setWorking(id);
    setError(null);
    try {
      await action();
    } catch (cause) {
      setError(isPacApiError(cause) ? cause.message : String(cause));
    }
    setWorking(null);
    props.onChanged();
    catalog.reload();
  };
  const api = props.api;
  const hasInstallingApp =
    installs.size > 0 ||
    library.some((app) => app.state === "installing" || app.state === "starting");
  const receiveProgress = useEffectEvent((source: PacApi, next: LiveProgress) => {
    if (source !== api) return;
    setPolled({ api, progress: next });
    // One app can finish while another is still downloading.
    if (Object.keys(liveProgress).some((id) => !next[id])) {
      props.onChanged();
      catalog.reload();
    } else if (Object.keys(next).some((id) => !liveProgress[id] && !installed.has(id))) {
      // A background install can start while My apps is already open.
      props.onChanged();
    }
  });
  const refreshInstalls = useEffectEvent(() => {
    // Older runtimes have no progress route. A short install can also finish between two polls.
    if (
      library.some(
        (app) => (app.state === "installing" || app.state === "starting") && !liveProgress[app.id],
      )
    ) {
      props.onChanged();
    }
  });

  // Keep the same progress history as Settings and the rail. Rendering a
  // stalled row or refreshing the library must not restart its idle timer.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to external app progress
  useEffect(() => {
    if (!api) return;
    return observeAppProgress(api, (next) => receiveProgress(api, next ?? {}), {
      foreground: true,
    });
  }, [api]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refreshes the installed list on old ACO
  useEffect(() => {
    if (!api || !hasInstallingApp) return;
    const timer = window.setInterval(() => refreshInstalls(), 3_000);
    return () => window.clearInterval(timer);
  }, [api, hasInstallingApp]);

  const acceptInstall = (app: InstalledApp) => {
    setInstalls((current) => new Map(current).set(app.id, app));
    props.onChanged();
    catalog.reload();
  };
  const install = async (id: string) => {
    if (!api || isPacAppRestarting() || switching || installs.has(id) || liveProgress[id]) return;
    clearAppCenterResult(props.environmentId);
    setError(null);
    setInstalls((current) => new Map(current).set(id, null));
    try {
      acceptInstall(await installApp(api, { id }));
    } catch (cause) {
      setInstalls((current) => {
        const next = new Map(current);
        next.delete(id);
        return next;
      });
      setError(isPacApiError(cause) ? cause.message : String(cause));
      props.onChanged();
    }
  };
  const requestInstall = (entry: CatalogApp) => {
    const warning = memoryWarning(entry, totalMemory);
    if (warning) setHeavy({ entry, warning });
    else void install(entry.id);
  };
  const update = (entry?: Pick<CatalogApp, "id" | "title">, approval?: string) => {
    if (updatesDisabled) return;
    setError(null);
    const key = props.environmentId;
    if (!approval) appUsage(key, entry?.id).action("app_update_requested");
    void runAppCenterUpdates({
      source: { key, getApi: props.getApi ?? (() => api) },
      ...(entry ? { app: entry, ...(approval && { approval }) } : { apps: pending }),
      onChanged: () => {
        props.onChanged();
        catalog.reload();
      },
    });
  };
  const act = (id: string, action: "start" | "stop" | "restart" | "uninstall") =>
    api && void run(id, () => submitAppAction(api, id, action));

  const operationProgress = (
    id: string,
    title: string,
    layout: "compact" | "detail" | "summary" = "compact",
  ) => {
    const state = installed.get(id)?.state;
    const live = liveProgress[id];
    const progress = (active?.id === id ? appProgress : null) ?? live;
    // Older ACOs overload "starting" for both operations. Backup and restore are upgrade-only.
    const upgrading =
      active?.id === id ||
      live?.operation === "upgrade" ||
      progress?.phase === "backingUp" ||
      progress?.phase === "rollingBack" ||
      (!live?.operation &&
        !installs.has(id) &&
        state !== undefined &&
        state !== "installing" &&
        (state !== "starting" || pending.some((entry) => entry.id === id)));
    if (progress && upgrading) {
      if (layout === "compact") return <UpdateProgressInline progress={progress} />;
      return (
        <UpdateProgress
          progress={progress}
          {...(layout === "summary" && { status: gt`Updating ${{ title }}…` })}
        />
      );
    }
    if (!progress && !installs.has(id) && state !== "installing" && state !== "starting")
      return null;
    const report = (
      <InstallProgress
        title={title}
        details={layout !== "compact"}
        progress={
          progress ?? {
            phase: state === "starting" || state === "installing" ? state : "preparing",
          }
        }
      />
    );
    return layout === "summary" ? (
      <>
        {title}
        {report}
      </>
    ) : (
      report
    );
  };
  const recoveryAction = (app: InstalledApp | undefined) => {
    if (app?.state !== "error" || app.updateRequired || app.kind !== "docker") return null;
    const entry = catalog.data?.apps.find((candidate) => candidate.id === app.id);
    if (entry && catalogAction(entry, app) === "update") return null;
    // Older servers cannot distinguish a failed start or stop from a failed first install.
    if (!app.retryableInstall || entry?.version !== app.version || entry.source !== app.source) {
      return (
        <PillButton disabled={!api} onClick={() => act(app.id, "start")}>
          {gt({ context: "start an app" })`Start`}
        </PillButton>
      );
    }
    return (
      <PillButton disabled={!api} onClick={() => requestInstall(entry)}>
        {gt`Retry`}
      </PillButton>
    );
  };
  const catalogButton = (entry: CatalogApp, details = false) => {
    const app = installed.get(entry.id);
    const action = catalogAction(entry, app);
    const progress = operationProgress(entry.id, entry.title, details ? "detail" : "compact");
    if (progress) return progress;
    if (bulk !== null || working === entry.id || action === "installing") {
      return (
        <PillButton disabled>
          <Spinner className="size-3.5" />
        </PillButton>
      );
    }
    const retry = recoveryAction(app);
    if (retry) return retry;
    if (action === "get")
      return (
        <PillButton
          disabled={!api || restarting || switching}
          onClick={() => (phone && !details ? setSelectedId(entry.id) : requestInstall(entry))}
        >
          {phone && details ? gt`Install` : gt({ context: "install an app" })`Get`}
        </PillButton>
      );
    if (action === "update")
      return (
        <PillButton disabled={updatesDisabled} onClick={() => update(entry)}>
          {gt({ context: "upgrade an app" })`Update`}
        </PillButton>
      );
    if (entry.toolOnly) {
      return <PillButton disabled>{gt({ context: "app state" })`Installed`}</PillButton>;
    }
    return (
      <PillButton
        disabled={!app || !hasDesktopWindow(app)}
        onClick={() => app && props.onOpenApp(app)}
      >
        {gt({ context: "verb, opens an app" })`Open`}
      </PillButton>
    );
  };
  const failureMessage = (reason: string | null | undefined) => {
    if (dockerUnavailable(reason))
      return gt`Cannot connect to Docker. Check that it is running on this computer and try again.`;
    if (missingDockerBuilder(reason))
      return gt`This app requires Docker Buildx. Check the Docker installation on this computer and try again.`;
    return reason ? appFailure(reason) : reason;
  };
  const failureDetail = (reason: string | null | undefined) => {
    const message = failureMessage(reason);
    if (message === reason) return message;
    return (
      <>
        {message}
        <details className="text-muted-foreground">
          <summary className="cursor-pointer py-2">{gt`Details`}</summary>
          <pre className="max-h-36 overflow-auto wrap-anywhere whitespace-pre-wrap text-xs">
            {reason}
          </pre>
        </details>
      </>
    );
  };
  const appError = (app: InstalledApp) =>
    app.kind === "docker" ? failureMessage(app.error) : app.error;
  const appStatus = (id: string, details = false) => {
    const app = installed.get(id);
    if (!app || installs.has(id) || liveProgress[id]) return null;
    if (app.state === "error") {
      const message = appError(app);
      if (message !== app.error) {
        return details ? (
          <div role="alert" className="space-y-1 text-sm text-destructive">
            {failureDetail(app.error)}
          </div>
        ) : (
          <span role="alert" className="col-span-full pl-12 text-xs text-destructive">
            {message}
          </span>
        );
      }
      return (
        <span
          role="alert"
          className={cn(
            "block text-xs text-destructive",
            details ? "wrap-anywhere" : "col-span-full truncate pl-12",
          )}
        >
          {stateLabel(gt, app.state)}
          {app.error ? ` · ${app.error}` : ""}
        </span>
      );
    }
    if (details && (app.state === "running" || app.state === "stopped")) {
      return (
        <span className="inline-flex items-center gap-1 text-xs text-pac-muted">
          <span
            aria-hidden
            className={cn(
              "size-1.5 rounded-full",
              app.state === "running" ? "bg-success" : "bg-muted-foreground",
            )}
          />
          {gt({ context: "app state" })`Installed`}
        </span>
      );
    }
    return null;
  };
  const entryConstraints = (entry: CatalogApp): ReactNode => {
    const warning = memoryWarning(entry, totalMemory);
    const mounts =
      entry.mounts && entry.mounts.length > 0 ? (
        <span className="block text-xs text-muted-foreground">
          {gt`Can read and write files in ${{ folders: new Intl.ListFormat(locale).format(entry.mounts) }}`}
        </span>
      ) : null;
    if (!warning) return mounts;
    return (
      <>
        <span className="text-warning">
          {gt`Needs ${{ need: memoryLabel(warning.needMb, formattingLocale) }} of memory; this computer has ${{ total: memoryLabel(warning.totalMb, formattingLocale) }}`}
        </span>
        {mounts}
      </>
    );
  };
  const catalogGrid = (empty: string) =>
    visibleEntries.length === 0 ? (
      <Empty>{empty}</Empty>
    ) : (
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,22rem),1fr))] gap-x-10">
        {visibleEntries.map((entry) => (
          <article
            key={entry.id}
            data-pac-catalog-entry=""
            className="relative grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 border-b border-border py-4"
          >
            <button
              type="button"
              aria-pressed={selected?.id === entry.id}
              onClick={() => setSelectedId(selected?.id === entry.id ? null : entry.id)}
              data-pac-catalog-details=""
              className="grid min-w-0 cursor-pointer grid-cols-[auto_minmax(0,1fr)] grid-rows-[auto_1fr] items-start gap-x-3 gap-y-1 self-stretch rounded-lg text-left"
            >
              <span className="row-span-2 flex self-center">
                <CatalogIcon entry={entry} />
              </span>
              <span className="min-w-0 truncate text-pac-md leading-5 font-semibold text-pac-fg">
                {entry.title}
              </span>
              <span className="line-clamp-2 min-w-0 text-pac-sm leading-4.5 wrap-anywhere text-pac-muted">
                {appDescription(entry.id, entry.description)}
              </span>
            </button>
            <div className="relative">{catalogButton(entry)}</div>
            {appStatus(entry.id)}
          </article>
        ))}
      </div>
    );

  const sectionTitle = (() => {
    switch (section.kind) {
      case "discover":
        return gt({ context: "app center section" })`Discover`;
      case "collections":
        return gt({ context: "app center section: curated sets of apps" })`Collections`;
      case "installed":
        return gt`My apps`;
      case "updates":
        return gt({ context: "app center section" })`Updates`;
      case "create":
        return gt`Add from Docker`;
      case "capabilities":
        return gt({ context: "app center section: services Agents can work with" })`Capabilities`;
      case "category":
        return categoryLabel(section.category);
      case "collection":
        return collections.find((c) => c.id === section.id)?.title ?? "";
    }
  })();

  const canGoBack = section.kind === "collection" || section.kind === "collections";
  const managing =
    section.kind === "installed" || section.kind === "updates" || section.kind === "create";
  const shortcuts = library.filter(hasDesktopWindow);
  const showSearch = section.kind !== "create";
  const stories =
    section.kind === "discover" && !searching ? (
      <DiscoverStories opening={creator.opening} onCreate={() => void creator.start()} />
    ) : null;

  const dialogs = (
    <>
      <LogsDialog
        computer={props.computerLabel}
        api={api}
        app={logsFor}
        onClose={() => setLogsFor(null)}
      />
      <AlertDialog
        open={upgradeApproval !== null}
        onOpenChange={(open) => !open && clearAppCenterResult(props.environmentId)}
      >
        <AlertDialogPopup
          bottomStickOnMobile={!phone}
          data-pac-market-alert={phone ? "" : undefined}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>
              {allEntries.find((entry) => entry.id === upgradeApproval?.id)?.title}
            </AlertDialogTitle>
            <AlertDialogDescription className="whitespace-pre-line">
              {upgradeApproval?.message}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              disabled={updatesDisabled}
              onClick={() => {
                if (upgradeApproval) update(upgradeApproval, upgradeApproval.approval);
              }}
            >
              {gt({ context: "upgrade an app" })`Update`}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
      <AlertDialog open={heavy !== null} onOpenChange={(open) => !open && setHeavy(null)}>
        <AlertDialogPopup
          bottomStickOnMobile={!phone}
          data-pac-market-alert={phone ? "" : undefined}
        >
          <AlertDialogHeader>
            {phone && heavy && (
              <DesktopGlyph kind="app" appId={heavy.entry.id} icon={heavy.entry.icon} size={56} />
            )}
            <AlertDialogTitle>
              {gt`${{ name: heavy?.entry.title ?? "" }} may not fit on this computer`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {gt`It needs about ${{ need: memoryLabel(heavy?.warning.needMb ?? 0, formattingLocale) }} of memory and this computer has ${{ total: memoryLabel(heavy?.warning.totalMb ?? 0, formattingLocale) }} in all. It may run slowly or stop other apps.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              onClick={() => {
                if (heavy) void install(heavy.entry.id);
                setHeavy(null);
              }}
            >
              <T>Install anyway</T>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
      <AlertDialog open={uninstall !== null} onOpenChange={(open) => !open && setUninstall(null)}>
        <AlertDialogPopup
          bottomStickOnMobile={!phone}
          data-pac-market-alert={phone ? "" : undefined}
        >
          <AlertDialogHeader>
            {phone && uninstall && (
              <DesktopGlyph kind="app" appId={uninstall.id} icon={uninstall.icon} size={56} />
            )}
            <AlertDialogTitle>
              {gt`Uninstall ${{ name: uninstall?.title ?? "" }}?`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              <T>Its window and tools go away. Agents can no longer use it.</T>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              variant="destructive"
              onClick={() => {
                if (uninstall) act(uninstall.id, "uninstall");
                setUninstall(null);
              }}
            >
              <T>Uninstall</T>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
  if (phone) {
    const renderStudio = (manual: boolean) => (
      <PageSlot
        page={phoneStudio}
        key={String(manual)}
        fallback={<PacCardSkeleton />}
        props={{
          api,
          apps: props.apps,
          initialTab: manual ? "manual" : "agent",
          onCreateWithAgent: props.onCreateWithAgent ?? (() => void creator.start()),
          onIterateWithAgent: props.onIterateWithAgent,
          onOpenApp: props.onOpenApp,
          onChanged: props.onChanged,
          onCreated: (app) => {
            acceptInstall(app);
            changeSection("installed");
            if (hasDesktopWindow(app)) props.onOpenApp(app);
          },
        }}
      />
    );
    const loading =
      section.kind === "installed" ? (
        props.appsPending ? (
          props.appsError ? (
            <FileSurfaceFailure message={props.appsError} onRetry={props.onChanged} />
          ) : (
            <PacCardSkeleton />
          )
        ) : null
      ) : catalog.data === undefined ? (
        catalog.error ? (
          <FileSurfaceFailure message={catalog.error.message} onRetry={catalog.reload} />
        ) : (
          <PacCardSkeleton />
        )
      ) : null;
    return (
      <>
        <PageSlot
          page={phoneMarket}
          fallback={<PacCardSkeleton />}
          props={{
            section,
            computer: props.computerLabel,
            catalog: listed,
            results: visibleEntries,
            selected,
            stale: catalogUnavailable,
            onInstalled: (app) => {
              if (allEntries.some((entry) => entry.id === app.id)) setSelectedId(app.id);
              else if (hasDesktopWindow(app)) props.onOpenApp(app);
              else if (app.kind !== "link") setLogsFor(app);
            },
            onSelect: setSelectedId,
            onSection: changeSection,
            query,
            onQuery: setQuery,
            categoryLabel,
            renderAppAction: catalogButton,
            renderStatus: appStatus,
            renderConstraints: entryConstraints,
            renderRecovery: recoveryAction,
            renderBusy: (app) =>
              operationProgress(app.id, app.title) ??
              (working === app.id ? <Spinner className="size-4" /> : null),
            description: (app) =>
              app.kind === "link"
                ? (app.manifest?.link?.url ?? app.version)
                : [app.version, stateLabel(gt, app.state), app.error && appError(app)]
                    .filter(Boolean)
                    .join(" · "),
            installed: installedApps,
            allInstalled: installed,
            onOpen: props.onOpenApp,
            setRunning: act,
            onLogs: setLogsFor,
            onUninstall: setUninstall,
            refresh: catalog.reload,
            refreshing: !api || catalog.refreshing,
            autoUpdate: catalog.data?.autoUpdate,
            setAutoUpdate:
              api && working === null && !catalog.refreshing
                ? (autoUpdate) =>
                    void run("policy", () => api.post(APPS.updatePolicy, { autoUpdate }))
                : null,
            updateAll: updatesDisabled ? null : () => update(),
            updateCount: pending.length,
            updatesProgress:
              bulk && appProgress ? (
                <UpdateProgress
                  progress={appProgress}
                  status={gt`Updating ${{ title: bulk.title }} (${{ done: bulk.done }} of ${{ total: bulk.total }})…`}
                />
              ) : null,
            alert:
              error || queue?.state === "failed" ? (
                <div role="alert" className="px-4 py-2 text-sm wrap-anywhere text-destructive">
                  {failureDetail(queue?.state === "failed" ? queue.error : error)}
                </div>
              ) : null,
            loading,
            capabilities: (
              <PageSlot
                page={capabilityPacks}
                props={{ api, query }}
                fallback={<PacCardSkeleton />}
              />
            ),
            studio: renderStudio,
            matchedCapabilities: matchingPacks,
            collections: liveSets,
          }}
        />
        {dialogs}
      </>
    );
  }

  return (
    <PacPageFrame
      column={
        <PacPageColumn
          title={props.title}
          resizeKey="pac_create_column_width"
          toolbarSearch={{
            label: gt`Search apps`,
            onSearch: showSearch ? focusSearch : undefined,
          }}
          mobileFinalFocus={() => {
            const target = focusAfterClose.current;
            focusAfterClose.current = null;
            if (target === "search") return searchInput.current ?? true;
            if (target === "heading") return sectionHeading.current ?? true;
            return true;
          }}
        >
          <nav aria-label={props.title} className="flex flex-col pb-4">
            <div className="pac-sidebar-list-gap flex flex-col">
              <NavItem
                icon={<CompassIcon className="size-4" />}
                active={section.kind === "discover"}
                onClick={() => navigateFromColumn("discover")}
              >
                {gt({ context: "app center section" })`Discover`}
              </NavItem>
              <NavItem
                icon={<DownloadIcon className="size-4" />}
                active={managing}
                onClick={() => navigateFromColumn("installed")}
                trailing={library.length}
              >
                {gt`My apps`}
              </NavItem>
              <NavItem
                icon={<PlugIcon className="size-4" />}
                active={section.kind === "capabilities"}
                preload={capabilityPacks.preload}
                onClick={() => navigateFromColumn("capabilities")}
              >
                {gt({ context: "app center section: services Agents can work with" })`Capabilities`}
              </NavItem>
              <NavItem
                icon={
                  creator.opening ? (
                    <Spinner className="size-4" />
                  ) : (
                    <DesktopGlyph
                      kind="create-app"
                      appId={CREATE_APP_ICON_ID}
                      size={16}
                      variant="glyph"
                    />
                  )
                }
                active={false}
                onClick={() => {
                  if (isMobile) setOpenMobile(false);
                  void creator.start();
                }}
              >
                {gt`Create app`}
              </NavItem>
            </div>
            {shortcuts.length > 0 && (
              <div className="mt-4">
                <h2 className="px-3 pb-2 text-xs leading-4 text-sidebar-muted-foreground">
                  {gt({ context: "app center section" })`Installed`}
                </h2>
                <div className="pac-sidebar-list-gap flex flex-col">
                  {shortcuts.map((app) => (
                    <NavItem
                      key={app.id}
                      active={false}
                      icon={
                        <DesktopGlyph
                          kind="app"
                          appId={app.id}
                          icon={app.icon}
                          size={16}
                          artworkSize={16}
                        />
                      }
                      onClick={() => {
                        if (isMobile) setOpenMobile(false);
                        props.onOpenApp(app);
                      }}
                    >
                      {app.title}
                    </NavItem>
                  ))}
                </div>
              </div>
            )}
          </nav>
        </PacPageColumn>
      }
    >
      <div className="@container/apps flex min-h-0 min-w-0 flex-1 flex-col" data-pac-app-center="">
        <header
          data-pac-section-header=""
          className={cn(
            "flex h-(--workspace-topbar-height) shrink-0 items-center gap-1 border-b border-border px-2 @min-[700px]/apps:gap-2 @min-[700px]/apps:px-3",
            COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS,
          )}
        >
          {(!touch || canGoBack || forward.length > 0) && (
            <PacNavigationButtons
              backLabel={gt`Back`}
              forwardLabel={gt`Forward`}
              back={canGoBack ? goBack : null}
              forward={forward.length ? goForward : null}
            />
          )}
          <h2 ref={sectionHeading} tabIndex={-1} className="min-w-0 truncate text-sm font-medium">
            {sectionTitle}
          </h2>
          <InstallTarget computerLabel={props.computerLabel} />
          <div className="ml-auto flex min-w-0 items-center gap-2">
            {showSearch ? (
              <PacSearchInput
                className="w-28 min-w-16 @min-[860px]/apps:w-44"
                ref={searchInput}
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setSelectedId(null);
                }}
                aria-label={gt`Search apps`}
              />
            ) : null}
          </div>
        </header>
        <div
          className={cn(
            "@container min-h-0 min-w-0 flex-1 overflow-y-auto scrollbar-gutter-stable",
            section.kind === "discover" && "scrollbar-gutter-both px-6 py-6 sm:px-8",
          )}
          data-pac-discover={section.kind === "discover" ? "" : undefined}
          ref={center}
        >
          <div
            className={cn(
              "flex flex-col-reverse gap-4 @min-[680px]:flex-row",
              section.kind === "discover" ? "mx-auto max-w-5xl" : "p-4 sm:p-6",
              (managing || section.kind === "capabilities") &&
                "mx-auto w-full max-w-5xl @min-[680px]:py-10",
            )}
          >
            <div className="min-w-0 flex-1">
              {managing && (
                <div
                  data-pac-app-management=""
                  className="mb-6 flex flex-wrap items-center justify-between gap-3 border-b border-border pb-4"
                >
                  <div className="flex items-center gap-1">
                    <Button
                      size="sm"
                      variant={section.kind === "installed" ? "secondary" : "ghost"}
                      onClick={() => changeSection("installed")}
                    >
                      {gt({ context: "app center section" })`Installed`}{" "}
                      <span className="tabular-nums">{library.length}</span>
                    </Button>
                    <Button
                      size="sm"
                      variant={section.kind === "updates" ? "secondary" : "ghost"}
                      onClick={() => changeSection("updates")}
                    >
                      <RefreshCwIcon />
                      {gt({ context: "app center section" })`Updates`}
                      {pending.length > 0 && <span className="tabular-nums">{pending.length}</span>}
                    </Button>
                  </div>
                  {section.kind !== "create" && (
                    <Button size="sm" variant="outline" onClick={() => changeSection("create")}>
                      {gt`Add from Docker`}
                    </Button>
                  )}
                </div>
              )}
              {error || queue?.state === "failed" ? (
                <div
                  role="alert"
                  className="mb-4 rounded-lg border border-destructive/30 bg-error-surface px-4 py-2 text-sm wrap-anywhere text-destructive"
                >
                  {failureDetail(queue?.state === "failed" ? queue.error : error)}
                </div>
              ) : null}
              {section.kind === "capabilities" ? (
                <PageSlot
                  page={capabilityPacks}
                  props={{ api, query }}
                  fallback={<PacCardSkeleton />}
                />
              ) : section.kind === "create" ? (
                <CreateAppWizard
                  key={props.environmentId}
                  api={api}
                  onCreateWithAgent={props.onCreateWithAgent}
                  onCreated={(app) => {
                    acceptInstall(app);
                    changeSection("installed");
                    if (hasDesktopWindow(app)) props.onOpenApp(app);
                  }}
                />
              ) : section.kind === "installed" ? (
                props.appsPending ? (
                  props.appsError ? (
                    <FileSurfaceFailure message={props.appsError} onRetry={props.onChanged} />
                  ) : (
                    <PacCardSkeleton />
                  )
                ) : installedApps.length === 0 ? (
                  <Empty>{searching ? gt`No apps match.` : gt`Nothing installed yet.`}</Empty>
                ) : (
                  <Rows>
                    {installedApps.map((app) => (
                      <AppRow
                        key={app.id}
                        appId={app.id}
                        icon={app.icon}
                        title={app.title}
                        badge={kindBadge(app.kind === "link" ? "link" : app.manifest?.kind)}
                        detail={
                          app.kind === "link"
                            ? (app.manifest?.link?.url ?? app.version)
                            : liveProgress[app.id] || installs.has(app.id) || active?.id === app.id
                              ? app.version
                              : `${app.version} · ${stateLabel(gt, app.state)}${app.error ? ` · ${appError(app)}` : ""}`
                        }
                      >
                        {operationProgress(app.id, app.title) ??
                          (working === app.id ? (
                            <Spinner className="size-4" />
                          ) : (
                            <>
                              {recoveryAction(app) ??
                                (hasDesktopWindow(app) && (
                                  <PillButton onClick={() => props.onOpenApp(app)}>
                                    {gt({ context: "verb, opens an app" })`Open`}
                                  </PillButton>
                                ))}
                              <Menu>
                                <MenuTrigger
                                  render={
                                    <Button
                                      size="icon-sm"
                                      variant="ghost"
                                      aria-label={gt`More actions`}
                                    />
                                  }
                                >
                                  <EllipsisIcon />
                                </MenuTrigger>
                                <MenuPopup align="end">
                                  {app.kind !== "link" && (
                                    <>
                                      <MenuItem
                                        onClick={() =>
                                          act(app.id, app.state === "running" ? "stop" : "start")
                                        }
                                      >
                                        {app.state === "running"
                                          ? gt({ context: "stop an app" })`Stop`
                                          : gt({ context: "start an app" })`Start`}
                                      </MenuItem>
                                      <MenuItem
                                        onClick={() => setLogsFor(app)}
                                      >{gt`Logs`}</MenuItem>
                                      <MenuSeparator />
                                    </>
                                  )}
                                  <MenuItem onClick={() => setUninstall(app)}>
                                    {gt`Uninstall`}
                                  </MenuItem>
                                </MenuPopup>
                              </Menu>
                            </>
                          ))}
                      </AppRow>
                    ))}
                  </Rows>
                )
              ) : catalog.data === undefined ? (
                catalog.error ? (
                  <Empty>{catalog.error.message}</Empty>
                ) : (
                  <PacCardSkeleton />
                )
              ) : section.kind === "updates" ? (
                <>
                  <div
                    data-pac-app-management=""
                    className="mb-4 flex flex-wrap items-center justify-between gap-3"
                  >
                    {typeof catalog.data.autoUpdate === "boolean" ? (
                      <label className="flex items-center gap-2 text-sm">
                        <Switch
                          size="pac"
                          checked={catalog.data.autoUpdate}
                          disabled={!api || working !== null || catalog.refreshing}
                          onCheckedChange={(autoUpdate) =>
                            api &&
                            void run("policy", () => api.post(APPS.updatePolicy, { autoUpdate }))
                          }
                        />
                        {gt`Automatically update installed apps`}
                      </label>
                    ) : null}
                    <PillButton disabled={!api || catalog.refreshing} onClick={catalog.reload}>
                      {gt`Check for updates`}
                    </PillButton>
                    {pending.length > 0 && (
                      <Button disabled={updatesDisabled} onClick={() => update()}>
                        {bulk
                          ? gt`Updating ${{ done: bulk.done }} of ${{ total: bulk.total }}…`
                          : gt`Update all`}
                      </Button>
                    )}
                  </div>
                  {bulk !== null && appProgress !== null ? (
                    <UpdateProgress
                      className="mb-4"
                      progress={appProgress}
                      status={gt`Updating ${{ title: bulk.title }} (${{ done: bulk.done }} of ${{ total: bulk.total }})…`}
                    />
                  ) : bulk === null && working === null && Object.keys(liveProgress).length > 0 ? (
                    (() => {
                      const liveId = Object.keys(liveProgress)[0]!;
                      const liveTitle =
                        allEntries.find((entry) => entry.id === liveId)?.title ?? liveId;
                      return (
                        <div className="mb-4 space-y-1.5 text-sm">
                          {operationProgress(liveId, liveTitle, "summary")}
                        </div>
                      );
                    })()
                  ) : null}
                  {catalogUnavailable && updates.length > 0 ? (
                    <p role="status" className="mb-3 text-sm text-pac-warn-text">
                      {gt`Showing the last available app catalog.`}
                    </p>
                  ) : null}
                  {catalogGrid(
                    catalogUnavailable
                      ? gt`Showing the last available app catalog.`
                      : catalog.refreshing
                        ? gt`Checking…`
                        : gt`Everything is up to date.`,
                  )}
                </>
              ) : section.kind === "collections" ? (
                <section>
                  {matchingSets.length ? (
                    <CollectionGrid sets={matchingSets} onOpen={openCollection} />
                  ) : (
                    <Empty>{gt`No apps match.`}</Empty>
                  )}
                </section>
              ) : browsing ? (
                <div className="flex flex-col gap-6">
                  {section.kind === "discover" && !searching ? (
                    <>
                      <DiscoverWelcome />
                      {!touch && stories}
                      <DiscoverApps
                        apps={listed}
                        selectedId={selectedId}
                        onSelect={setSelectedId}
                        action={catalogButton}
                        fallback={
                          featured ? (
                            <FeaturedBanner
                              entry={featured}
                              button={catalogButton(featured)}
                              onDetails={() => setSelectedId(featured.id)}
                              picks={picks}
                              onPick={(id) => {
                                setSelectedId(null);
                                setFeaturedId(id);
                              }}
                            />
                          ) : null
                        }
                      />
                    </>
                  ) : null}
                  {section.kind === "discover" && matchingPacks.length > 0 ? (
                    <section>
                      <SectionTitle
                        title={gt({
                          context: "app center section: services Agents can work with",
                        })`Capabilities`}
                      />
                      <div className="flex flex-wrap gap-2">
                        {matchingPacks.map((preset) => (
                          <button
                            key={preset.id}
                            type="button"
                            // The search stays, so the capability is the row you land on.
                            onClick={() => {
                              setSelectedId(null);
                              props.onSection("capabilities");
                            }}
                            className="flex items-center gap-2 rounded-full border border-foreground/12 py-1 pr-3 pl-1 text-sm text-foreground hover:bg-secondary"
                          >
                            <PageSlot
                              page={connectorIcon}
                              props={{ id: preset.id, title: preset.title, size: "sm" }}
                              fallback={<span aria-hidden className="size-6" />}
                            />
                            {preset.title}
                          </button>
                        ))}
                      </div>
                    </section>
                  ) : null}
                  {section.kind === "discover" && matchingSets.length > 0 ? (
                    <section>
                      <SectionTitle
                        title={gt({
                          context: "app center section: curated sets of apps",
                        })`Collections`}
                        {...(!searching && matchingSets.length > 3
                          ? {
                              onAll: () => openSubpage("collections", "[data-pac-all-collections]"),
                            }
                          : {})}
                      />
                      <CollectionGrid
                        sets={searching ? matchingSets : matchingSets.slice(0, 3)}
                        onOpen={openCollection}
                      />
                    </section>
                  ) : null}
                  {(!searching ||
                    visibleEntries.length > 0 ||
                    !matchingSets.length ||
                    section.kind === "category") && (
                    <section>
                      {section.kind === "discover" ? (
                        <SectionTitle title={gt({ context: "app center" })`All apps`} />
                      ) : null}
                      {catalogGrid(gt`No apps match.`)}
                    </section>
                  )}
                  {touch && stories}
                </div>
              ) : (
                <section>{catalogGrid(gt`No apps match.`)}</section>
              )}
            </div>
            {selected ? (
              <aside
                aria-label={selected.title}
                ref={(panel) => {
                  if (panel && getComputedStyle(panel).position !== "sticky") {
                    panel.scrollIntoView({ block: "nearest" });
                  }
                }}
                className="flex h-fit min-w-0 scroll-mt-28 flex-col gap-4 rounded-pac-card border border-border bg-card p-4 @min-[680px]:sticky @min-[680px]:top-4 @min-[680px]:w-52 @min-[680px]:shrink-0 @min-[960px]:w-60"
              >
                <div className="flex items-start justify-between gap-3">
                  <CatalogIcon entry={selected} />
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={gt({ context: "button, closes the panel" })`Close`}
                    onClick={() => setSelectedId(null)}
                  >
                    <XIcon />
                  </Button>
                </div>
                <div>
                  <h3 className="text-lg font-semibold text-foreground">{selected.title}</h3>
                  <p className="text-xs text-muted-foreground">
                    {upstreamName(selected.id) && `${upstreamName(selected.id)} · `}
                    {selected.category ? `${categoryLabel(selected.category)} · ` : ""}
                    {selected.version}
                  </p>
                </div>
                <div className="space-y-2 text-sm leading-6 text-muted-foreground">
                  {appDescription(selected.id, selected.description)}
                  {entryConstraints(selected)}
                </div>
                {appStatus(selected.id, true)}
                <div className="flex border-t border-border pt-3">
                  {catalogButton(selected, true)}
                </div>
              </aside>
            ) : null}
          </div>
        </div>
      </div>
      {dialogs}
    </PacPageFrame>
  );
}

function useCategoryLabel() {
  const gt = useGT();
  return (category: AppCategory): string => {
    switch (category) {
      case "productivity":
        return gt({ context: "app category" })`Productivity`;
      case "developer":
        return gt({ context: "app category" })`Developer tools`;
      case "ai":
        return gt({ context: "app category" })`AI and models`;
      case "design":
        return gt({ context: "app category" })`Design and creation`;
      case "data":
        return gt({ context: "app category" })`Data and automation`;
      case "network":
        return gt({ context: "app category" })`Network and security`;
    }
  };
}

function CatalogIcon(props: { readonly entry: CatalogApp }) {
  return (
    <span data-pac-catalog-icon="">
      <DesktopGlyph
        kind="app"
        appId={props.entry.id}
        icon={props.entry.icon}
        size={18}
        artworkSize={36}
      />
    </span>
  );
}

function SectionTitle(props: { readonly title: string; readonly onAll?: () => void }) {
  const gt = useGT();
  return (
    <div className="mb-3 flex items-center justify-between">
      <h3 className="text-lg font-semibold text-foreground">{props.title}</h3>
      {props.onAll ? (
        <button
          type="button"
          data-pac-all-collections=""
          data-pac-text-action=""
          onClick={props.onAll}
          className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
        >
          {gt`See all`}
          <ChevronRightIcon className="size-3.5" />
        </button>
      ) : null}
    </div>
  );
}

function CollectionGrid(props: {
  readonly sets: ReadonlyArray<{
    readonly collection: CatalogCollection;
    readonly apps: CatalogApp[];
  }>;
  readonly onOpen: (id: string) => void;
}) {
  const gt = useGT();
  return (
    <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,13rem),1fr))] gap-3">
      {props.sets.map(({ collection, apps }) => (
        <button
          key={collection.id}
          type="button"
          onClick={() => props.onOpen(collection.id)}
          data-pac-catalog-card=""
          className="flex cursor-pointer flex-col gap-4 text-left"
          data-pac-collection={collection.id}
        >
          <div>
            <p className="text-base font-semibold text-foreground">{collection.title}</p>
            <p className="mt-1 text-xs text-muted-foreground">
              {gt`${{ description: collection.description }}, ${{ count: apps.length }} apps`}
            </p>
          </div>
          <div className="mt-auto flex items-center gap-2">
            {apps.slice(0, 3).map((app) => (
              <span key={app.id} data-pac-catalog-icon="">
                <DesktopGlyph
                  kind="app"
                  appId={app.id}
                  icon={app.icon}
                  size={18}
                  artworkSize={36}
                />
              </span>
            ))}
            {apps.length > 3 ? (
              <span className="text-xs text-muted-foreground">+{apps.length - 3}</span>
            ) : null}
            <ChevronRightIcon aria-hidden className="ml-auto size-4 text-pac-muted" />
          </div>
        </button>
      ))}
    </div>
  );
}

const matches = (query: string, ...texts: ReadonlyArray<string>) => {
  const needle = query.trim().toLowerCase();
  return needle === "" || texts.some((text) => text.toLowerCase().includes(needle));
};

export function stateLabel(gt: ReturnType<typeof useGT>, state: InstalledApp["state"]): string {
  switch (state) {
    case "running":
      return gt({ context: "app state" })`Running`;
    case "starting":
      return gt({ context: "app state" })`Starting`;
    case "installing":
      return gt({ context: "app state" })`Installing`;
    case "stopped":
      return gt({ context: "app state" })`Stopped`;
    case "error":
      return gt({ context: "app state" })`Error`;
    case "not-installed":
      return gt({ context: "app state" })`Not installed`;
  }
}

function InstallTarget(props: { readonly computerLabel: string | null }) {
  const gt = useGT();
  if (!props.computerLabel) return null;
  const label = gt({ context: "followed by a computer name" })`Installs to`;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span className="flex min-w-0 max-w-1/3 items-center gap-1.5 truncate text-xs text-muted-foreground" />
        }
      >
        <span aria-hidden>·</span>
        <span className="sr-only">{label}</span>
        <span className="truncate">{props.computerLabel}</span>
      </TooltipTrigger>
      <TooltipPopup side="bottom">
        {label} {props.computerLabel}
      </TooltipPopup>
    </Tooltip>
  );
}

function NavItem(props: {
  readonly icon: ReactNode;
  readonly active: boolean;
  readonly onClick: () => void;
  readonly preload?: () => void;
  readonly trailing?: number;
  readonly children: ReactNode;
}) {
  const intent = usePageIntent(props.active ? undefined : props.preload);
  return (
    <button
      type="button"
      aria-current={props.active ? "page" : undefined}
      onClick={props.onClick}
      {...intent}
      className={cn(
        "pac-sidebar-row flex w-full items-center text-left text-sm leading-5.5 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus",
        props.active
          ? "bg-sidebar-row-active font-medium text-sidebar-foreground"
          : "text-sidebar-foreground/85 hover:bg-sidebar-row-hover",
      )}
    >
      <span
        aria-hidden
        className="flex size-4 shrink-0 items-center justify-center text-sidebar-muted-foreground"
      >
        {props.icon}
      </span>
      <span className="min-w-0 flex-1 truncate">{props.children}</span>
      {props.trailing ? (
        <span
          aria-hidden
          className="ml-1 shrink-0 text-xs leading-4 text-sidebar-muted-foreground tabular-nums"
        >
          {props.trailing}
        </span>
      ) : null}
    </button>
  );
}

function Rows(props: { readonly children: ReactNode }) {
  return (
    <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,22rem),1fr))] gap-x-8">
      {props.children}
    </div>
  );
}

function AppRow(props: {
  readonly appId: string;
  readonly icon?: string | undefined;
  readonly title: string;
  readonly badge?: string | undefined;
  readonly detail: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <div
      className="flex items-center gap-4 border-t border-foreground/8 py-3"
      data-pac-app-row={props.appId}
    >
      <span className="flex size-12 shrink-0 items-center justify-center rounded-xl border border-foreground/12 bg-muted text-foreground has-[[data-pac-app-icon]]:border-0 has-[[data-pac-app-icon]]:bg-transparent">
        <DesktopGlyph kind="app" appId={props.appId} icon={props.icon} size={20} artworkSize={48} />
      </span>
      <div className="min-w-0 flex-1">
        <p className="flex min-w-0 items-center gap-2 text-sm font-medium text-foreground">
          <span className="truncate">{props.title}</span>
          {props.badge ? (
            <span className="shrink-0 rounded-full border border-foreground/12 px-1.5 py-px text-3xs leading-4 font-normal text-muted-foreground">
              {props.badge}
            </span>
          ) : null}
        </p>
        <p className="truncate text-xs text-muted-foreground">{props.detail}</p>
      </div>
      <div className="flex shrink-0 items-center gap-2">{props.children}</div>
    </div>
  );
}

function PillButton(props: {
  readonly onClick?: () => void;
  readonly disabled?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <button
      type="button"
      disabled={props.disabled}
      onClick={props.onClick}
      className="flex h-7 min-w-16 items-center justify-center rounded-full bg-secondary px-3 text-xs font-medium text-foreground hover:bg-sidebar-row-active disabled:opacity-50"
    >
      {props.children}
    </button>
  );
}

function Empty(props: { readonly children: ReactNode }) {
  return <p className="py-10 text-center text-sm text-muted-foreground">{props.children}</p>;
}

function LogsDialog(props: {
  readonly computer: string | null;
  readonly api: PacApi | null;
  readonly app: InstalledApp | null;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const phone = usePacCompact();
  const logs = useApiGet<{ lines: string[] }>(
    props.api,
    props.app === null ? null : APPS.logs(props.app.id),
    { tail: 300 },
  );
  if (phone && props.app)
    return (
      <PhoneMarketLogs
        app={props.app}
        status={[stateLabel(gt, props.app.state), props.computer].filter(Boolean).join(" · ")}
        logs={logs}
        onClose={props.onClose}
      />
    );
  return (
    <Dialog open={props.app !== null} onOpenChange={(open) => !open && props.onClose()}>
      <DialogPopup data-pac-task-dialog="" className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>{gt`Logs of ${{ name: props.app?.title ?? "" }}`}</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          {logs.data ? (
            <pre className="max-h-[60vh] overflow-auto rounded-lg bg-muted p-3 font-mono text-xs leading-5 whitespace-pre-wrap text-foreground/80">
              {logs.data.lines.join("\n") || gt`No log lines yet.`}
            </pre>
          ) : logs.error ? (
            <p className="text-sm text-muted-foreground">{logs.error.message}</p>
          ) : (
            <PacLoaderBlock size="sm" />
          )}
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

const PROBLEM_FIELDS: Readonly<Record<CustomAppProblem, keyof CustomAppForm>> = {
  name: "name",
  dir: "dir",
  image: "image",
  compose: "compose",
  service: "service",
  port: "port",
  memory: "memoryMb",
  mcpEndpoint: "mcpEndpoint",
};

const LegacyAppData = Schema.Struct({
  legacyId: Schema.NonEmptyString,
  volumes: Schema.NonEmptyArray(Schema.NonEmptyString),
  confirmation: Schema.NonEmptyString,
});
const isLegacyAppData = Schema.is(LegacyAppData);
type CustomInstall = Extract<AppInstallRequest, { custom: unknown }>;

/** 创建应用: first create an AI-native PAC App with an Agent, or attach a local dir / Docker / Compose service (06 · 6.7). */
export function CreateAppWizard(props: {
  readonly api: PacApi | null;
  readonly onCreateWithAgent?: ((idea: string) => void) | undefined;
  readonly onCreated: (app: InstalledApp) => void;
}) {
  const gt = useGT();
  const phone = usePacCompact();
  const agentAppStarters = [
    gt`Pomodoro & focus list`,
    gt`Daily habit tracker`,
    gt`Ideas & bookmark inbox`,
  ] as const;
  const [idea, setIdea] = useState("");
  const [form, setForm] = useState<CustomAppForm>(() =>
    phone ? { ...EMPTY_CUSTOM_APP, source: "dir" } : EMPTY_CUSTOM_APP,
  );
  const [problems, setProblems] = useState<ReadonlySet<keyof CustomAppForm>>(new Set());
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<{
    api: PacApi;
    request: CustomInstall;
    details: typeof LegacyAppData.Type;
  } | null>(null);
  const decision = pending?.api === props.api ? pending : null;
  const cancel = useRef<HTMLButtonElement>(null);
  const inFlight = useRef<AbortController | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- discard late install replies when the active connection changes.
  useLayoutEffect(
    () => () => {
      inFlight.current?.abort();
      setPending((current) => (current?.api === props.api ? null : current));
    },
    [props.api],
  );
  const set = <K extends keyof CustomAppForm>(field: K, value: CustomAppForm[K]) => {
    setForm((current) => ({ ...current, [field]: value }));
    setPending(null);
    setError(null);
    setProblems((current) => {
      const next = new Set(current);
      next.delete(field);
      return next;
    });
  };
  const install = async (request: AppInstallRequest) => {
    const api = props.api;
    if (!api || isPacAppRestarting() || inFlight.current) return;
    const controller = new AbortController();
    inFlight.current = controller;
    setPending(null);
    setError(null);
    setSubmitting(true);
    try {
      const app = await installApp(api, request, controller.signal);
      if (!controller.signal.aborted) {
        setForm(EMPTY_CUSTOM_APP);
        props.onCreated(app);
      }
    } catch (cause) {
      if (!controller.signal.aborted) {
        if (
          isPacApiError(cause) &&
          cause.status === 409 &&
          cause.code === "legacy_app_data" &&
          "custom" in request &&
          isLegacyAppData(cause.details)
        ) {
          setPending({ api, request, details: cause.details });
        } else {
          setError(isPacApiError(cause) ? cause.message : String(cause));
        }
      }
    }
    inFlight.current = null;
    setSubmitting(false);
  };
  const confirm = (action: "restore" | "fresh") => {
    if (!decision) return;
    void install({
      ...decision.request,
      legacyData: { action, confirmation: decision.details.confirmation },
    });
  };
  const invalid = (field: keyof CustomAppForm) => problems.has(field) || undefined;
  return (
    <div className="flex max-w-xl flex-col gap-6" data-pac-create-app="">
      {props.onCreateWithAgent ? (
        <section
          aria-label={gt`Create with Agent`}
          className="flex flex-col gap-3.5 rounded-xl border border-border bg-pac-card p-5"
        >
          <div className="flex items-start gap-3">
            <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-muted/60 text-foreground">
              <BotIcon className="size-4" aria-hidden />
            </span>
            <div className="min-w-0 flex-1">
              <h3 className="text-sm font-medium text-foreground">
                <T>Create an app with Agent</T>
              </h3>
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                <T>
                  Describe the tool or dashboard you want. The Agent builds a lightweight PAC App
                  with live UI and MCP tools in ~/pac-apps/, installs it, and opens it beside chat.
                </T>
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Input
              value={idea}
              onChange={(event) => setIdea(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && idea.trim().length > 0) {
                  event.preventDefault();
                  props.onCreateWithAgent?.(idea);
                }
              }}
              placeholder={gt`e.g. Pomodoro focus timer with daily stats`}
            />
            <Button
              type="button"
              className="shrink-0"
              onClick={() => props.onCreateWithAgent?.(idea)}
            >
              <T>Start</T>
              <ArrowRightIcon className="size-3.5" aria-hidden />
            </Button>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {agentAppStarters.map((starter) => (
              <button
                key={starter}
                type="button"
                onClick={() => props.onCreateWithAgent?.(starter)}
                className="rounded-full border border-border bg-muted/60 px-3 py-1 text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
              >
                {starter}
              </button>
            ))}
          </div>
        </section>
      ) : null}

      <form
        className="flex flex-col gap-5 border-t border-border pt-6"
        inert={submitting}
        onSubmit={(event) => {
          event.preventDefault();
          if (decision) return;
          const checked = customAppRequest(form);
          if (!checked.ok) {
            setProblems(new Set(checked.problems.map((problem) => PROBLEM_FIELDS[problem])));
          } else {
            void install(checked.request);
          }
        }}
      >
        <div className="flex flex-col gap-1">
          <h3 className="text-sm font-medium text-foreground">
            <T>Manual developer setup</T>
          </h3>
          <p className="text-xs leading-relaxed text-muted-foreground">
            <T>
              Install from a local folder containing pac-app.json, or run any Docker image / Compose
              web service on your computer.
            </T>
          </p>
        </div>

        <Segmented
          value={form.source}
          onChange={(value) => set("source", value)}
          options={[
            { value: "dir", label: gt`Local folder` },
            { value: "image", label: gt({ context: "docker image" })`Image` },
            { value: "compose", label: gt`Compose file` },
          ]}
        />

        {form.source === "dir" ? (
          <>
            <Field
              label={gt`App folder (contains pac-app.json)`}
              hint={
                invalid("dir") &&
                gt`Enter a folder inside your home directory, e.g. ~/pac-apps/my-app.`
              }
            >
              <Input
                value={form.dir ?? ""}
                aria-invalid={invalid("dir")}
                onChange={(event) => set("dir", event.target.value)}
                placeholder="~/pac-apps/my-app"
              />
            </Field>
            <label className="flex items-center justify-between gap-3 rounded-lg border border-border bg-muted/60 px-3.5 py-2.5 text-xs text-muted-foreground">
              <span>
                <T>Update existing custom app in place (keeps /data volume)</T>
              </span>
              <Switch
                size={phone ? "pac" : "default"}
                checked={form.replace === true}
                onCheckedChange={(checked) => set("replace", checked)}
              />
            </label>
          </>
        ) : (
          <>
            <Field label={gt`Name`} hint={invalid("name") && gt`Give it a name.`}>
              <Input
                value={form.name}
                aria-invalid={invalid("name")}
                onChange={(event) => set("name", event.target.value)}
                placeholder={gt`My service`}
              />
            </Field>
            {form.source === "image" ? (
              <Field
                label={gt({ context: "docker image" })`Image`}
                hint={invalid("image") && gt`An image name like nginx:1.27.`}
              >
                <Input
                  value={form.image}
                  aria-invalid={invalid("image")}
                  onChange={(event) => set("image", event.target.value)}
                  placeholder="louislam/uptime-kuma:1"
                />
              </Field>
            ) : (
              <>
                <Field
                  label={gt`Compose file`}
                  hint={invalid("compose") && gt`Paste the compose file.`}
                >
                  <Textarea
                    className="min-h-40"
                    value={form.compose}
                    aria-invalid={invalid("compose")}
                    onChange={(event) => set("compose", event.target.value)}
                    placeholder={"services:\n  web:\n    image: nginx:1.27"}
                  />
                </Field>
                <Field
                  label={gt`Web service`}
                  hint={invalid("service") && gt`The service that serves the page.`}
                >
                  <Input
                    value={form.service}
                    aria-invalid={invalid("service")}
                    onChange={(event) => set("service", event.target.value)}
                    placeholder="web"
                  />
                </Field>
              </>
            )}
            <div className="grid grid-cols-2 gap-4">
              <Field
                label={gt`Port`}
                hint={invalid("port") && gt`The container port of the web page, 1–65535.`}
              >
                <Input
                  inputMode="numeric"
                  value={form.port}
                  aria-invalid={invalid("port")}
                  onChange={(event) => set("port", event.target.value)}
                  placeholder="8080"
                />
              </Field>
              <Field
                label={gt`Memory limit (MB)`}
                hint={invalid("memoryMb") && gt`At least 64, or leave it empty.`}
              >
                <Input
                  inputMode="numeric"
                  value={form.memoryMb}
                  aria-invalid={invalid("memoryMb")}
                  onChange={(event) => set("memoryMb", event.target.value)}
                  placeholder="512"
                />
              </Field>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <Field
                label={gt`MCP endpoint (optional)`}
                hint={invalid("mcpEndpoint") && gt`Must start with /, e.g. /mcp.`}
              >
                <Input
                  value={form.mcpEndpoint ?? ""}
                  aria-invalid={invalid("mcpEndpoint")}
                  onChange={(event) => set("mcpEndpoint", event.target.value)}
                  placeholder="/mcp"
                />
              </Field>
              <Field label={gt`Description (optional)`}>
                <Input
                  value={form.description ?? ""}
                  onChange={(event) => set("description", event.target.value)}
                  placeholder={gt`Short summary for Agents`}
                />
              </Field>
            </div>
            {phone ? (
              <label data-pac-market-network="">
                <span>{gt`Internet access`}</span>
                <Switch
                  size="pac"
                  checked={form.network === "egress"}
                  onCheckedChange={(enabled) => set("network", enabled ? "egress" : "none")}
                />
              </label>
            ) : (
              <Field label={gt`Internet access`}>
                <Segmented
                  value={form.network}
                  onChange={(value) => set("network", value)}
                  options={[
                    { value: "egress", label: gt`Allowed` },
                    { value: "none", label: gt`None` },
                  ]}
                />
              </Field>
            )}
          </>
        )}
        {error ? <p className="text-sm wrap-anywhere text-destructive">{error}</p> : null}
        {submitting && (
          <InstallProgress
            title={form.source === "dir" ? (form.dir ?? "") : form.name}
            progress={{ phase: "preparing" }}
            details
          />
        )}
        <div>
          <Button type="submit" disabled={submitting || props.api === null}>
            {submitting ? <Spinner className="size-4" /> : null}
            <T>Create and start</T>
          </Button>
        </div>
      </form>
      <AlertDialog open={decision !== null} onOpenChange={(open) => !open && setPending(null)}>
        <AlertDialogPopup initialFocus={cancel} data-pac-market-restore="">
          <AlertDialogHeader>
            <AlertDialogTitle>
              {gt`Restore data for ${{ name: decision?.request.custom.name ?? "" }}?`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              <T>
                PAC can’t identify the original app. Restore only if you know these Docker volumes
                belong to this app. Starting fresh keeps the old data separate.
              </T>
              <code className="mt-3 block whitespace-pre-wrap">
                {decision && [decision.details.legacyId, ...decision.details.volumes].join("\n")}
              </code>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose ref={cancel} render={<Button variant="outline" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button type="button" variant="outline" onClick={() => confirm("fresh")}>
              <T>Start fresh</T>
            </Button>
            <Button type="button" onClick={() => confirm("restore")}>
              <T>Restore data</T>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </div>
  );
}

function Field(props: {
  readonly label: string;
  readonly hint?: string | false | undefined;
  readonly children: ReactNode;
}) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-xs text-muted-foreground">{props.label}</span>
      {props.children}
      {props.hint ? <span className="text-xs text-destructive">{props.hint}</span> : null}
    </label>
  );
}

function Segmented<V extends string>(props: {
  readonly value: V;
  readonly onChange: (value: V) => void;
  readonly options: ReadonlyArray<{ readonly value: V; readonly label: string }>;
}) {
  return (
    <div
      className="flex w-fit gap-1 rounded-lg border border-foreground/12 p-0.5"
      role="radiogroup"
    >
      {props.options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={props.value === option.value}
          onClick={() => props.onChange(option.value)}
          className={cn(
            "h-7 rounded-md px-3 text-xs",
            props.value === option.value
              ? "bg-foreground text-background"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
