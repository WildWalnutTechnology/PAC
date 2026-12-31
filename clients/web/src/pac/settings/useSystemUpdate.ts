import type { PacRuntimeChannel } from "@t3tools/pac-bridge";
import type { EnvironmentId } from "@t3tools/contracts";
import { MAINTENANCE, PAC_PROGRESS_PHASES, type PacVersions } from "@t3tools/pac-contracts";
import { useEffect } from "react";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentSession } from "~/state/session";

import {
  accountComputerById,
  readAccountDetailsAgain,
  readAccountUpdate,
  refreshAccountDetails,
  refreshUpdateAccount,
  subscribeAccountDetails,
  useAccountDetails,
} from "../account/useAccountDetails";
import { pacBridge, readPacSnapshot, subscribePacSnapshot } from "../account/pacAccountStore";
import { resetPacUpdateRuns } from "../updates/updateAllRun";
import { pacCache, pacCacheKey, pacReadName, usePacCached } from "../cache/pacCache";
import { pacApiFor, usePacApi, usePacComputer } from "../usePacApi";
import {
  hasSystemUpdate,
  latestUpdateReport,
  MAX_UPDATE_WAIT_MS,
  observeSystemUpdate,
  readUpdateVersions,
  resetSystemUpdates,
  runSystemUpdate,
  SYSTEM_PROGRESS_POLL_MS,
  useSystemUpdateStore,
  type PendingUpdate,
  type UpdateSource,
} from "./systemUpdate";
import { channelReleases } from "./systemVersion.logic";
import { useBridgeComputer } from "./useBridgeComputer";

const versionsKey = (id: string) => pacCacheKey(id, pacReadName(MAINTENANCE.versions));
const pendingKey = (id: string) => pacCacheKey(id, "aco-update");

// The account snapshot may arrive after a cached update has resumed.
const accountComputers = new Map<EnvironmentId, string>();
function updateSource(id: EnvironmentId, bridgeId: string | undefined): UpdateSource {
  const session = accountSession;
  return {
    key: id,
    getApi: () => (session === accountSession ? pacApiFor(id) : null),
    subscribe: (listener) => {
      const stopConnection = appAtomRegistry.subscribe(
        environmentSession.preparedConnectionValueAtom(id),
        listener,
      );
      const stopAccount = subscribeAccountDetails(listener);
      return () => {
        stopConnection();
        stopAccount();
      };
    },
    accountReport: (mode) => {
      const computerId = bridgeId ?? accountComputers.get(id);
      return computerId ? readAccountUpdate(computerId, mode ?? "active") : null;
    },
    refreshAccount: (runtime, app) => {
      if (session !== accountSession) return Promise.resolve(false);
      const computerId = bridgeId ?? accountComputers.get(id);
      return computerId ? refreshUpdateAccount(computerId, runtime, app) : Promise.resolve(true);
    },
    publish: (data) => pacCache.write(versionsKey(id), data),
    persist: (pending) => pacCache.write(pendingKey(id), pending),
  };
}

function resume(source: UpdateSource): void {
  const cached = pacCache.read(pendingKey(source.key))?.data as PendingUpdate | null | undefined;
  if (
    !cached?.watch ||
    !cached.progress ||
    !Number.isFinite(cached.startedAt) ||
    !PAC_PROGRESS_PHASES.includes(cached.progress.phase) ||
    ![cached.watch.from, cached.watch.target].every(
      (v) => v === null || (typeof v === "string" && /^\d+(?:\.\d+)*$/u.test(v)),
    ) ||
    (cached.watch.requestedAt != null &&
      (typeof cached.watch.requestedAt !== "string" ||
        !Number.isFinite(Date.parse(cached.watch.requestedAt)))) ||
    typeof cached.scheduled !== "boolean" ||
    (cached.confirmed !== undefined && typeof cached.confirmed !== "boolean") ||
    [
      cached.reportedAt,
      cached.progress.percent,
      cached.progress.total,
      cached.progress.bytesPerSecond,
      cached.progress.transferred,
    ].some((n) => n !== undefined && (!Number.isFinite(n) || n < 0))
  )
    return;
  const age = Date.now() - cached.startedAt;
  if (age < 0 || age >= MAX_UPDATE_WAIT_MS) return;
  // Resuming is read-only. Never replay the trigger or any follow-up app upgrades from storage.
  void runSystemUpdate({
    source,
    from: cached.watch.from,
    target: cached.watch.target,
    resume: cached,
  });
}

interface Observer {
  listeners: number;
  stop: () => void;
  refresh: () => void;
}
const observers = new Map<string, Observer>();
let accountSession = 0;

if (typeof window !== "undefined") {
  subscribePacSnapshot(() => {
    if (readPacSnapshot()?.account.status !== "signed-out") return;
    accountSession++;
    for (const observer of observers.values()) observer.stop();
    observers.clear();
    accountComputers.clear();
    resetSystemUpdates();
    resetPacUpdateRuns();
  });
}

function monitor(id: EnvironmentId, bridgeId: string | undefined): Observer {
  const source = updateSource(id, bridgeId);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let generation = 0;
  const poll = async () => {
    const turn = ++generation;
    clearTimeout(timer);
    if (hasSystemUpdate(id)) return;
    const previous = useSystemUpdateStore.getState().phases[id];
    const active = previous?.kind === "waiting";
    const remote = bridgeId ? readAccountUpdate(bridgeId, active ? "active" : "idle") : null;
    const versions = await readUpdateVersions(source);
    if (turn !== generation || hasSystemUpdate(id)) return;
    if (versions) source.publish?.(versions);
    const cached = pacCache.read(versionsKey(id))?.data as PacVersions | undefined;
    const report = latestUpdateReport(versions ?? cached ?? null, remote);
    observeSystemUpdate(id, versions, report);
    const next = useSystemUpdateStore.getState().phases[id];
    if (active && next?.kind !== "waiting") refreshAccountDetails();
    timer = setTimeout(
      () => void poll(),
      next?.kind === "waiting" ? SYSTEM_PROGRESS_POLL_MS : 30_000,
    );
  };
  resume(source);
  return {
    listeners: 0,
    stop: () => {
      generation++;
      clearTimeout(timer);
    },
    refresh: () => void poll(),
  };
}

export async function saveRuntimeChannel(
  computerId: string,
  channel: PacRuntimeChannel,
): Promise<void> {
  await pacBridge()?.setRuntimeChannel?.(computerId, channel);
  await readAccountDetailsAgain();
}

export function useSystemUpdate() {
  const { computer } = usePacComputer();
  const id = computer && !computer.isLocal ? computer.environmentId : null;
  const api = usePacApi();
  const bridgeId = useBridgeComputer()?.id;
  const { details } = useAccountDetails();
  const account = accountComputerById(details, bridgeId);
  const versions = usePacCached<PacVersions>(id ? versionsKey(id) : null)?.data;
  const phase = useSystemUpdateStore((state) => (id ? state.phases[id] : undefined));
  const manual = phase?.kind === "starting" || (phase?.kind === "waiting" && phase.manual);
  const reportAt = account?.runtimeUpdate?.at;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- share one observer per environment across the rail and Settings
  useEffect(() => {
    if (!id) return;
    if (bridgeId) accountComputers.set(id, bridgeId);
    if (manual || hasSystemUpdate(id)) return;
    if (
      !api &&
      !bridgeId &&
      !reportAt &&
      !pacCache.read(pendingKey(id))?.data &&
      !pacCache.read(versionsKey(id))
    )
      return;
    let observer = observers.get(id);
    if (!observer) {
      observer = monitor(id, bridgeId);
      observers.set(id, observer);
      observer.refresh();
    }
    observer.listeners++;
    return () => {
      observer.listeners--;
      if (observer.listeners === 0) {
        observer.stop();
        if (observers.get(id) === observer) observers.delete(id);
      }
    };
  }, [id, bridgeId, api, manual, reportAt]);

  const reload = () => {
    refreshAccountDetails();
    if (id) observers.get(id)?.refresh();
  };
  return {
    api,
    source: id ? updateSource(id, bridgeId) : null,
    current:
      versions?.runtime ??
      account?.runtimeVersion ??
      (phase?.kind === "waiting" ? phase.from : null),
    loading: !versions && !!api,
    healthy: versions?.runtimeHealthy !== false,
    phase: phase ?? ({ kind: "idle" } as const),
    releases: channelReleases(account, details?.runtime),
    /** Null where the choice is not offered: signed out, or an older App or account service. */
    channel:
      bridgeId && account?.runtimeChannel && pacBridge()?.setRuntimeChannel
        ? { computerId: bridgeId, value: account.runtimeChannel }
        : null,
    hasDetails: details !== null,
    reload,
  };
}
