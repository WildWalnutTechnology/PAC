/** Share the first screen's reads between idle time, rail intent and the page itself. */
import type { EnvironmentId } from "@t3tools/contracts";
import { isDesktopBotHome } from "@t3tools/pac-bridge/botReload";
import {
  APPS,
  FILE_ROUTES,
  FILES,
  type FileListResponse,
  MEMORY,
  MEMORY_API,
  NODES,
  SPACE,
  SYSTEM,
} from "@t3tools/pac-contracts";
import { use, useEffect, useRef, useState } from "react";

import { getDocumentActivity, subscribeDocumentActivity } from "~/lib/documentActivity";
import type { PacApi } from "./api";
import {
  PAC_NAVIGATION_REUSE_MS,
  currentPacApi,
  prefetchPacRead,
  reusablePacRead,
} from "./cache/pacCache";
import { preloadRecoveryScreen } from "./connection/recoveryAssets";
import { warmAppOpen } from "./desktop/appWarmup";
import { PreloadDocs } from "./desktop/DesktopSessions";
import { desktopCacheOf, ensureDesktopApps, useDesktopStore } from "./desktop/desktopStore";
import { folderListingQuery, PHONE_RECENT_QUERY } from "./files/files.logic";
import { warmRecentPreviews } from "./files/previewReads";
import { preloadPacPage } from "./pages";
import type { PacRailDestination } from "./pages.logic";
import { DEVICE_RECHECK_MS } from "./settings/recentDeviceRead";
import { deviceLinkStore } from "./settings/useVerifiedDeviceLinks";
import { PAC_COMPACT_QUERY } from "./shell/pacPhone";
import { isPacSpaceEnabled } from "./spaceFeature";
import { APP_CATALOG_TIMEOUT_MS } from "./updates/appProgress";
import { usePacApi, usePacComputer } from "./usePacApi";
import { warmPacComputerLink } from "./workspace/useComputerLink";

const firstRead = { reuseMs: PAC_NAVIGATION_REUSE_MS };

function warmRecentProject(api: PacApi, scope: string) {
  if (typeof window !== "undefined")
    void import("./space/useSpaceOverview")
      .then(({ warmSpaceOverview }) => warmSpaceOverview(api, scope))
      .catch(() => {});
}

function warmProjectList(api: PacApi, scope: string) {
  void prefetchPacRead(api, scope, SPACE.list, {}, { ...firstRead, persist: false });
}

/** Settles when the page code has loaded. A slow connection needn't block later imports. */
export function warmPacPlace(
  api: PacApi | null,
  scope: string | null,
  place: PacRailDestination,
): Promise<void> {
  if (place === "workspace" || (place === "space" && !isPacSpaceEnabled()))
    return Promise.resolve();
  // Work lands on the user's project. The shell already follows its bots and desktop.
  const code = preloadPacPage(place === "bots" ? "work" : place === "assistants" ? "bots" : place);
  if (!api || !scope) return code;
  if (place === "files" || place === "create" || place === "memory" || place === "settings") {
    void prefetchPacRead(api, scope, SYSTEM.info, {}, firstRead);
  }
  if (place === "files") {
    void prefetchPacRead(api, scope, FILES.list, folderListingQuery(""), firstRead);
    void prefetchPacRead(api, scope, FILES.roots, {}, firstRead);
    void prefetchPacRead(api, scope, FILE_ROUTES.tags, {}, firstRead);
  } else if (place === "docs") {
    const docs = desktopCacheOf(scope).apps?.find((app) => app.id === "pac.docs");
    if (docs?.source === "pac") warmAppOpen(api, docs);
  } else if (place === "computers") {
    // Only on intent. The mounted board owns live checks and permission handling.
    void prefetchPacRead(
      api,
      scope,
      NODES.list,
      {},
      {
        reuseMs: DEVICE_RECHECK_MS,
        persist: false,
      },
    );
  } else if (place === "space") {
    warmProjectList(api, scope);
    warmRecentProject(api, scope);
  } else if (place === "create") {
    void prefetchPacRead(
      api,
      scope,
      APPS.catalog,
      {},
      {
        ...firstRead,
        timeoutMs: APP_CATALOG_TIMEOUT_MS,
      },
    );
  } else if (place === "memory") {
    void prefetchPacRead(api, scope, MEMORY.status, {}, firstRead);
    void prefetchPacRead(api, scope, MEMORY_API.settings, {}, firstRead);
  }
  return code;
}

export async function warmPhoneFiles(api: PacApi, scope: EnvironmentId, visit: AbortSignal) {
  if (visit.aborted || currentPacApi(api) !== api) return;
  const recent = prefetchPacRead(api, scope, FILES.list, PHONE_RECENT_QUERY, firstRead);
  void prefetchPacRead(api, scope, FILES.roots, {}, firstRead);
  warmPacComputerLink(scope, api);
  await recent;
  if (visit.aborted || currentPacApi(api) !== api) return;
  const listing = reusablePacRead<FileListResponse>(api, scope, FILES.list, PHONE_RECENT_QUERY);
  if (!listing?.entries?.length) return;
  // A stalled thumbnail must not hold the next tab press or cancel a visible reader.
  const signal = AbortSignal.any([visit, AbortSignal.timeout(PAC_NAVIGATION_REUSE_MS)]);
  await warmRecentPreviews(api, listing.entries, signal);
}

const PLACES = [
  "space",
  "computers",
  "files",
  "assistants",
  "docs",
  "bots",
  "create",
  "desktop",
  "memory",
  "settings",
] as const;
// The embedded page still needs its own network round trips after the route import.
const DOCS_FIRST = ["docs", ...PLACES.filter((place) => place !== "docs")] as const;
const PHONE_PLACES = ["files", "space", "desktop"] as const;
const loadDocs = () => import("./docs");

/** Keep only one speculative page import in flight. Clicks and hover bypass this idle queue. */
export function usePacWarmup(
  phone = false,
): (place: PacRailDestination, reason?: "intent" | "navigate") => void {
  const api = usePacApi();
  const { computer } = usePacComputer();
  const scope = computer?.environmentId ?? null;
  const preloadDocs = use(PreloadDocs);
  const docsApi = computer?.status === "online" && preloadDocs ? api : null;
  const [idleApi, setIdleApi] = useState<PacApi | null>(null);
  const phoneApi = phone && computer?.status === "online" ? api : null;
  const startFiles = useRef<(() => void) | null>(null);
  const startDocs = useRef<(() => void) | null>(null);
  const renewDocs = useRef<(() => void) | null>(null);
  const lastIntent = useRef<{
    api: PacApi | null;
    scope: string | null;
    place: PacRailDestination;
    at: number;
  } | null>(null);
  const runningDocs = useDesktopStore((store) => {
    if (!scope || !docsApi || idleApi !== docsApi) return false;
    const cache = store.byComputer[scope];
    const docs = cache?.apps?.find((app) => app.id === "pac.docs");
    return (
      docs?.source === "pac" &&
      docs.kind === "docker" &&
      docs.state === "running" &&
      !cache?.stoppedApps?.includes(docs.id)
    );
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep a single unvisited Docs frame bound to the active computer.
  useEffect(() => {
    if (!runningDocs || !scope || !preloadDocs) return;
    let discard: (() => void) | void;
    let timer: number | undefined;
    let expiry: number | undefined;
    let expired = false;
    const release = () => {
      // DesktopSessions ignores this once a user has visited the editor.
      discard?.();
      discard = undefined;
    };
    const sync = () => {
      const { visible, focused } = getDocumentActivity();
      if (!visible) {
        if (discard && timer === undefined) timer = window.setTimeout(release, 30_000);
        return;
      }
      window.clearTimeout(timer);
      timer = undefined;
      if (focused && !discard && !expired) {
        discard = preloadDocs(scope);
        if (discard && expiry === undefined) {
          expiry = window.setTimeout(() => {
            expiry = undefined;
            expired = true;
            release();
          }, 120_000);
        }
      }
    };
    renewDocs.current = () => {
      if (!expired) return;
      expired = false;
      sync();
    };
    const unsubscribe = subscribeDocumentActivity(sync);
    sync();
    return () => {
      renewDocs.current = null;
      unsubscribe();
      window.clearTimeout(expiry);
      window.clearTimeout(timer);
      release();
    };
  }, [runningDocs, scope, preloadDocs]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- schedule idle imports and reads for this computer and cancel the queue on switch.
  useEffect(() => {
    const visit = new AbortController();
    let previews: AbortController | undefined;
    if (phoneApi && scope) {
      startFiles.current = () => {
        if (previews) return;
        const controller = new AbortController();
        previews = controller;
        const done = () => {
          if (previews === controller) previews = undefined;
        };
        void warmPhoneFiles(phoneApi, scope, controller.signal).then(done, done);
      };
    }
    const prepareDocs = !phone && !window.matchMedia(PAC_COMPACT_QUERY).matches ? docsApi : null;
    const places = phone ? PHONE_PLACES : prepareDocs ? DOCS_FIRST : PLACES;
    let index = 0;
    let handle: number | undefined;
    let loading = false;
    const idle = typeof window.requestIdleCallback === "function";
    const unschedule = () => {
      if (handle === undefined) return;
      if (idle) window.cancelIdleCallback(handle);
      else window.clearTimeout(handle);
      handle = undefined;
    };
    const schedule = () => {
      if (visit.signal.aborted) return;
      const { visible, focused } = getDocumentActivity();
      if (!visible && phone) {
        previews?.abort();
        previews = undefined;
        index = 0;
      }
      if (!visible || (!phone && !focused)) return unschedule();
      if (loading || index >= places.length || handle !== undefined) return;
      handle = idle
        ? window.requestIdleCallback(run, {
            timeout: (phone && index < 2) || (prepareDocs && index === 0) ? 350 : 1_500,
          })
        : window.setTimeout(run, 150);
    };
    const next = () => {
      loading = false;
      // Early, because a dropped connection can no longer fetch it.
      preloadRecoveryScreen();
      schedule();
    };
    const run = () => {
      handle = undefined;
      if (visit.signal.aborted) return;
      const place = places[index];
      if (!place) return;
      index += 1;
      loading = true;
      // The background editor shares the SSH forward with BOTS. Check the
      // actual route when idle work starts. Hover and clicks still start Docs.
      if (place === "docs" && !isDesktopBotHome(window.location.href)) startDocs.current?.();
      if (phone && place === "files") {
        // Start both lists in the first idle slot, but keep the page imports serial.
        startFiles.current?.();
        if (phoneApi && scope && isPacSpaceEnabled()) warmProjectList(phoneApi, scope);
      }
      const readList = !phone && (place === "files" || place === "space");
      void warmPacPlace(readList ? api : null, scope, place).then(next, next);
    };
    if (prepareDocs && scope) {
      startDocs.current = () => {
        startDocs.current = null;
        ensureDesktopApps(prepareDocs, scope, visit.signal);
        // Route prefetch swallows import failures. Mount a portal only after the module succeeds.
        void loadDocs().then(
          () => {
            if (!visit.signal.aborted) setIdleApi(prepareDocs);
          },
          () => {},
        );
      };
    }
    // Keep our place across blur, including when an import is still resolving.
    const unsubscribe = subscribeDocumentActivity(schedule);
    schedule();
    return () => {
      startDocs.current = null;
      startFiles.current = null;
      previews?.abort();
      visit.abort();
      unsubscribe();
      unschedule();
    };
  }, [api, scope, docsApi, phone, phoneApi]);
  return (place, reason = "intent") => {
    if (phone && place === "files") {
      startFiles.current?.();
      void preloadPacPage("files");
      return;
    }
    // A single click can deliver hover, pointerdown and focus in quick succession.
    // Docs and Computers have separate activation work on navigation.
    if (place !== "docs" && place !== "computers") {
      const last = lastIntent.current;
      const at = performance.now();
      if (last?.api === api && last.scope === scope && last.place === place && at - last.at < 400)
        return;
      lastIntent.current = { api, scope, place, at };
    }
    if (place === "docs") {
      if (runningDocs) renewDocs.current?.();
      else startDocs.current?.();
    }
    const client =
      (place === "docs" && runningDocs) ||
      (phone && place === "space" && !phoneApi) ||
      ((place === "computers" || place === "docs") && computer?.status !== "online")
        ? null
        : api;
    void warmPacPlace(client, scope, place);
    if (place === "computers" && reason === "navigate" && client) {
      deviceLinkStore(client).prepare();
    }
  };
}
