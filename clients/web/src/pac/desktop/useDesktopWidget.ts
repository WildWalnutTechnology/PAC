import { SYSTEM } from "@t3tools/pac-contracts";
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { getDocumentActivity, subscribeDocumentActivity } from "~/lib/documentActivity";
import { isPacApiError, type PacApi } from "../api";
import { rememberDesktopWidget } from "./desktopPreview";

export const DesktopWidgetsActive = createContext(true);

const minuteMs = 60_000;
const currentMinute = () => Math.floor(Date.now() / minuteMs);
const noSubscription = () => () => {};

function subscribeMinute(notify: () => void) {
  let timer: number | undefined;
  const schedule = () => {
    window.clearTimeout(timer);
    if (!getDocumentActivity().visible) return;
    notify();
    timer = window.setTimeout(schedule, minuteMs - (Date.now() % minuteMs));
  };
  const unsubscribe = subscribeDocumentActivity(schedule);
  schedule();
  return () => {
    unsubscribe();
    window.clearTimeout(timer);
  };
}

/** All desktop clocks display minutes. Wake at the boundary, including after sleep. */
export function useDesktopMinute(frozen = false) {
  const active = useContext(DesktopWidgetsActive);
  const [initial] = useState(currentMinute);
  const minute = useSyncExternalStore(
    active && !frozen ? subscribeMinute : noSubscription,
    frozen ? () => initial : currentMinute,
    () => initial,
  );
  return new Date(minute * minuteMs);
}

/** Keep the last reading while parked. Only catch up on return if the sample is due.
 * An explicit refresh after cleanup takes precedence over a slower background sample. */
export function useDesktopWidget<T>(
  api: PacApi | null,
  path: string | null,
  intervalMs: number | null,
  refreshParam?: "fresh" | "refresh",
) {
  const active = useContext(DesktopWidgetsActive);
  const phoneStatus =
    intervalMs !== null &&
    path === SYSTEM.info &&
    typeof window !== "undefined" &&
    window.__pacFormFactor === "phone";
  return useDesktopReading<T>(api, path, intervalMs, {
    active,
    refreshParam,
    remember: true,
    timeoutMs: phoneStatus ? 15_000 : 60_000,
    resumeAfterStall: phoneStatus,
  });
}

export function useDesktopReading<T>(
  api: PacApi | null,
  path: string | null,
  intervalMs: number | null,
  {
    active,
    refreshParam,
    remember = false,
    timeoutMs = 15_000,
    resumeAfterStall = false,
  }: {
    active: boolean;
    refreshParam?: "fresh" | "refresh" | undefined;
    remember?: boolean;
    timeoutMs?: number;
    resumeAfterStall?: boolean;
  },
) {
  const [state, setState] = useState<{
    api: PacApi;
    path: string;
    value: T | null;
    error: unknown;
  } | null>(null);
  const readNow = useRef<((fresh: boolean) => Promise<void>) | null>(null);
  const pendingRefresh = useRef<{ api: PacApi; path: string } | null>(null);
  const sampled = useRef<{ api: PacApi; path: string; at: number } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- sample runtime metrics only while the widget or window is on screen.
  useEffect(() => {
    if (api === null || path === null || !active) return;
    let timer: number | undefined;
    let current: AbortController | undefined;
    const read = (fresh: boolean) => {
      window.clearTimeout(timer);
      current?.abort();
      if (fresh) pendingRefresh.current = { api, path };
      const controller = new AbortController();
      current = controller;
      const started = resumeAfterStall ? Date.now() : 0;
      let nextPoll = intervalMs;
      return api
        .get<T>(path, {
          ...(fresh && refreshParam ? { query: { [refreshParam]: "1" } } : {}),
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(timeoutMs)]),
        })
        .then(
          (value) => {
            if (controller.signal.aborted) return;
            sampled.current = { api, path, at: Date.now() };
            if (remember) rememberDesktopWidget(api, path, value);
            setState({ api, path, value, error: null });
          },
          (error: unknown) => {
            if (controller.signal.aborted) return;
            // A lost request may have spent an entire poll interval waiting.
            // Keep the normal delay after an HTTP response, including 429/503.
            if (
              !fresh &&
              resumeAfterStall &&
              intervalMs !== null &&
              Date.now() - started >= intervalMs &&
              isPacApiError(error) &&
              (error.kind === "aborted" || error.kind === "network")
            )
              nextPoll = 1_000;
            sampled.current = null;
            setState((previous) => ({
              api,
              path,
              value: previous?.api === api && previous.path === path ? previous.value : null,
              error,
            }));
          },
        )
        .finally(() => {
          if (controller.signal.aborted) return;
          current = undefined;
          pendingRefresh.current = null;
          if (nextPoll !== null) timer = window.setTimeout(() => void read(false), nextPoll);
        });
    };
    readNow.current = read;
    const last = sampled.current;
    const elapsed = last?.api === api && last.path === path ? Date.now() - last.at : -1;
    if (pendingRefresh.current?.api === api && pendingRefresh.current.path === path) {
      void read(true);
    } else if (intervalMs !== null && elapsed >= 0 && elapsed < intervalMs) {
      timer = window.setTimeout(() => void read(false), intervalMs - elapsed);
    } else void read(false);
    return () => {
      current?.abort();
      readNow.current = null;
      window.clearTimeout(timer);
    };
  }, [active, api, path, intervalMs, refreshParam, remember, timeoutMs, resumeAfterStall]);
  const reading = state?.api === api && state.path === path ? state : null;
  return {
    value: reading?.value ?? null,
    error: reading?.error ?? null,
    reload: (fresh = false) => {
      if (readNow.current) return readNow.current(fresh);
      if (fresh && api && path) pendingRefresh.current = { api, path };
      return Promise.resolve();
    },
  };
}
