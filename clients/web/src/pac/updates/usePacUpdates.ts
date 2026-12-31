import { APPS, type CatalogResponse, type PacProgress } from "@t3tools/pac-contracts";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import {
  getDesktopUpdateDownloadedVersion,
  resolveDesktopUpdateButtonAction,
} from "~/components/desktopUpdate.logic";
import { useDesktopUpdateState } from "~/state/desktopUpdate";

import { desktopUpdateProgress } from "./progress.logic";
import { PAC_NAVIGATION_REUSE_MS } from "../cache/pacCache";
import { availableCatalogApps } from "../desktop/appCenter.logic";
import { useSystemUpdate } from "../settings/useSystemUpdate";
import { UPDATE_REQUESTED } from "../settings/systemUpdate";
import { usePacUpdateRun } from "./updateAllRun";
import { requiredAppVersion, systemVersionView } from "../settings/systemVersion.logic";
import { usePacComputer, usePacResource } from "../usePacApi";
import { APP_CATALOG_TIMEOUT_MS, observeAppProgress } from "./appProgress";
import { pacUpdates, readyToRestart } from "./updates.logic";

const RECHECK_MS = 10 * 60_000;

/** What can be updated for the current computer and this App, plus live in-flight progress. */
export function usePacUpdates(periodic = false) {
  const lastCheck = useRef(0);
  const { computer } = usePacComputer();
  const {
    api,
    source: cloudSource,
    phase,
    current: runtime,
    releases,
    reload: reloadSystem,
  } = useSystemUpdate();
  const cloud = computer !== null && !computer.isLocal;
  const source = cloudSource ?? { key: "local", getApi: () => null };
  const savedRun = usePacUpdateRun((state) => state.runs[source.key] ?? null);
  const appCenter = usePacUpdateRun((state) => state.appCenter[source.key]);
  const catalog = usePacResource<CatalogResponse>(cloud ? APPS.catalog : null, {
    reuseMs: PAC_NAVIGATION_REUSE_MS,
    reportRefreshErrors: true,
    timeoutMs: APP_CATALOG_TIMEOUT_MS,
  });
  const checkingCatalog = cloud && api !== null && (catalog.loading || catalog.refreshing);
  const freshCatalog =
    cloud &&
    api !== null &&
    !catalog.error &&
    !catalog.data?.stale &&
    Array.isArray(catalog.data?.apps)
      ? availableCatalogApps(catalog.data)
      : null;
  const desktop = useDesktopUpdateState();
  const liveDesktopProgress = desktopUpdateProgress(desktop);
  const [appReports, setAppReports] = useState<{
    key: string;
    api: NonNullable<typeof api>;
    progress: Readonly<Record<string, PacProgress>> | null;
  } | null>(null);
  const reported =
    cloud && api && appReports?.key === source.key && appReports.api === api
      ? (appReports.progress ?? {})
      : {};
  const appStatusPending =
    cloud &&
    appReports?.key === source.key &&
    (appReports.progress === null ||
      (api !== appReports.api && Object.keys(appReports.progress).length > 0));
  const liveAppProgress: Readonly<Record<string, PacProgress>> =
    appCenter?.state === "running" ? { ...reported, [appCenter.id]: appCenter.progress } : reported;
  const liveSystemProgress =
    phase.kind === "waiting" ? phase.progress : phase.kind === "starting" ? UPDATE_REQUESTED : null;
  const run =
    savedRun?.finished &&
    (liveDesktopProgress ||
      liveSystemProgress ||
      appStatusPending ||
      Object.keys(liveAppProgress).length > 0 ||
      (savedRun.steps.system && savedRun.steps.system.state !== "done" && phase.kind === "done"))
      ? null
      : savedRun;
  const view = systemVersionView(runtime, releases);
  const readyTarget = phase.kind === "waiting" && readyToRestart(phase) ? phase.target : null;
  const target =
    phase.kind === "waiting" ? phase.target : view.status === "available" ? view.latest : null;
  const updates = pacUpdates({
    system: cloud
      ? readyTarget
        ? { ...view, latest: readyTarget, status: "available" }
        : view
      : null,
    pacApp: desktop
      ? {
          action: desktop.enabled ? resolveDesktopUpdateButtonAction(desktop) : "none",
          current: desktop.currentVersion,
          next: getDesktopUpdateDownloadedVersion(desktop),
        }
      : null,
    catalog: freshCatalog,
    appRequired: cloud ? requiredAppVersion(runtime, releases, target) : null,
  });

  // The App's update feed offers the version this computer needs even during a staged rollout.
  const required = updates.appRequired?.minimum ?? null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the desktop updater an external fact, sets no local state
  useEffect(() => {
    const pac = typeof window === "undefined" ? undefined : window.desktopBridge?.pac;
    void pac?.setRequiredAppVersion?.(required)?.catch(() => undefined);
  }, [required]);

  const reload = () => {
    lastCheck.current = Date.now();
    reloadSystem();
    catalog.reload();
  };

  const onSettled = useEffectEvent(() => reload());

  const key = source.key;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- observes external installs and upgrades
  useEffect(() => {
    if (!cloud || api === null) return;
    let wasActive = false;
    return observeAppProgress(api, (progress) => {
      const active = progress === null || Object.keys(progress).length > 0;
      setAppReports({ key, api, progress });
      if (wasActive && !active) onSettled();
      wasActive = active;
    });
  }, [api, cloud, key]);

  const recheck = useEffectEvent(() => {
    // The first pointer press can focus the window while the initial check is still landing.
    const age = Date.now() - (catalog.updatedAt ?? 0);
    if (checkingCatalog || (!catalog.error && age >= 0 && age < PAC_NAVIGATION_REUSE_MS)) return;
    if (Date.now() - lastCheck.current >= RECHECK_MS) reload();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- rereads external stores on window focus, sets no local state
  useEffect(() => {
    const onFocus = () => recheck();
    window.addEventListener("focus", onFocus);
    const timer = periodic && cloud && api ? window.setInterval(onFocus, RECHECK_MS) : undefined;
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, [periodic, cloud, api]);

  return {
    updates,
    environmentId: cloud ? computer.environmentId : null,
    computerLabel: cloud ? computer.label : null,
    source,
    phase,
    run,
    connected: api !== null,
    catalogAvailable: freshCatalog !== null && !checkingCatalog,
    checkingCatalog,
    appStatusPending,
    systemVersionKnown: view.status !== "unknown",
    liveSystemProgress,
    liveDesktopProgress,
    liveAppProgress,
    reload,
  };
}
