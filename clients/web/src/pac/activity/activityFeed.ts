import { SYSTEM, type PacActivityReport, type PacEnergyMode } from "@t3tools/pac-contracts";
import { useSyncExternalStore } from "react";

import { isPacApiError, type PacApi } from "../api";
import { currentPacApi } from "../cache/pacCache";
import { useDocumentVisible } from "../useDocumentVisible";

/** What a view shows: only what runs, also the windows of each Agent 电脑, or every process too. */
export type ActivityDetail = "items" | "windows" | "programs";

const DETAILS = {
  items: { level: 0, everyMs: 20_000, query: {} },
  windows: { level: 1, everyMs: 5_000, query: { windows: 1 } },
  programs: { level: 2, everyMs: 3_000, query: { windows: 1, programs: 1 } },
} as const;
/** ACO answers from memory for a second, so an earlier reading may still list what has ended. */
const SETTLE_MS = 1_200;

export interface Activity {
  /** Null until the computer has answered. */
  readonly report: PacActivityReport | null;
  readonly failed: boolean;
  /** An older ACO cannot tell what runs. */
  readonly missing: boolean;
  readonly savingMode?: boolean;
  /** Recent consecutive CPU samples for top-level rows, never individual processes. */
  readonly cpuSamples?: ReadonlyMap<string, readonly number[]>;
  /** Items on their way out. */
  readonly ending: ReadonlySet<string>;
}

const NOTHING: Activity = { report: null, failed: false, missing: false, ending: new Set() };

/** One poll per computer, shared by the rail, the Dock and the activity manager. */
function createFeed(api: PacApi) {
  const views = new Map<() => void, ActivityDetail>();
  let state = NOTHING;
  let timer: number | undefined;
  let reading: AbortController | undefined;
  let level = -1;
  let due = 0;
  let lastSample = 0;

  const update = (change: Partial<Activity>) => {
    state = { ...state, ...change };
    for (const notify of views.keys()) notify();
  };

  const cancel = () => {
    window.clearTimeout(timer);
    reading?.abort();
    reading = undefined;
  };

  const schedule = () => {
    window.clearTimeout(timer);
    // The route appears with an update of ACO, and that opens a new connection.
    if (views.size && !state.missing)
      timer = window.setTimeout(read, Math.max(0, due - Date.now()));
  };

  async function read() {
    cancel();
    const current = new AbortController();
    reading = current;
    const detail = [...views.values()]
      .map((name) => DETAILS[name])
      .reduce((most, next) => (next.level > most.level ? next : most));
    level = detail.level;
    const change = await api
      .get<PacActivityReport>(SYSTEM.activity, {
        query: detail.query,
        signal: AbortSignal.any([current.signal, AbortSignal.timeout(15_000)]),
      })
      .then(
        (report): Partial<Activity> =>
          Array.isArray(report?.items) && report.memory
            ? { report, failed: false }
            : { failed: true },
        (error: unknown): Partial<Activity> => ({
          failed: true,
          missing: isPacApiError(error) && error.status === 404,
        }),
      );
    if (current.signal.aborted) return;
    reading = undefined;
    const now = Date.now();
    due = now + detail.everyMs;
    if (change.report && detail === DETAILS.programs) {
      const samples = new Map<string, readonly number[]>();
      const recent = now - lastSample < 2 * detail.everyMs && !state.failed;
      for (const { id, cpuPercent } of change.report.items) {
        if (cpuPercent === undefined || !Number.isFinite(cpuPercent)) continue;
        const previous = recent ? state.cpuSamples?.get(id) : undefined;
        samples.set(id, previous ? [...previous.slice(-19), cpuPercent] : [cpuPercent]);
      }
      lastSample = now;
      update({ ...change, cpuSamples: samples });
    } else {
      lastSample = 0;
      update({ ...change, cpuSamples: new Map() });
    }
    schedule();
  }

  const watch = (detail: ActivityDetail) => (notify: () => void) => {
    views.set(notify, detail);
    if (DETAILS[detail].level > level) due = 0;
    if (!reading || due === 0) schedule();
    return () => {
      views.delete(notify);
      if (!views.size) cancel();
    };
  };

  const refresh = () => {
    cancel();
    due = Date.now() + SETTLE_MS;
    schedule();
  };

  return {
    getSnapshot: () => state,
    refresh,
    async setEnergyMode(mode: PacEnergyMode) {
      if (
        state.savingMode ||
        state.failed ||
        !state.report?.energyMode ||
        currentPacApi(api) !== api
      )
        return;
      update({ savingMode: true });
      try {
        const saved = await api.post<{ mode: PacEnergyMode }>(
          SYSTEM.setEnergyMode,
          { mode },
          { signal: AbortSignal.timeout(15_000) },
        );
        if (saved?.mode !== mode) throw new Error("Unexpected energy mode");
        update({ report: { ...state.report, energyMode: mode } });
      } finally {
        // Discard any read started before this write, including when its reply was lost.
        refresh();
        update({ savingMode: false });
      }
    },
    watch: { items: watch("items"), windows: watch("windows"), programs: watch("programs") },
    /** Marks an item as ending for as long as `work` takes, then takes it off the list. */
    async end(id: string, work: () => Promise<void>) {
      update({ ending: new Set([...state.ending, id]) });
      try {
        await work();
        cancel();
        due = Date.now() + SETTLE_MS;
        const { report } = state;
        if (report)
          update({ report: { ...report, items: report.items.filter((item) => item.id !== id) } });
      } finally {
        update({ ending: new Set([...state.ending].filter((other) => other !== id)) });
        schedule();
      }
    },
  };
}

// A new connection gets its own API, also when it leads to the same computer.
const feeds = new WeakMap<PacApi, ReturnType<typeof createFeed>>();

export function activityFeed(api: PacApi) {
  const existing = feeds.get(api);
  if (existing) return existing;
  const feed = createFeed(api);
  feeds.set(api, feed);
  return feed;
}

const unwatched = () => () => {};
const nothing = () => NOTHING;

/** What runs on a computer, kept current while this window is on screen. */
export function useActivity(api: PacApi | null, detail: ActivityDetail, active = true): Activity {
  const visible = useDocumentVisible();
  const feed = api && activityFeed(api);
  return useSyncExternalStore(
    feed && active && visible ? feed.watch[detail] : unwatched,
    feed ? feed.getSnapshot : nothing,
  );
}
