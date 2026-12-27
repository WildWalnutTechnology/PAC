import { useSyncExternalStore } from "react";
import { resolveThreadLastVisitedAt } from "~/components/Sidebar.logic";

export interface OptimisticThreadVisit {
  readonly visitedAt: string;
  readonly visitedAtMs: number;
  readonly baselineServerLastVisitedAt: string | null | undefined;
}

let visits = new Map<string, OptimisticThreadVisit>();
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const snapshot = () => visits;

/**
 * Records an in-flight visit watermark so unread dots and badges clear immediately when
 * opening a thread instead of waiting for the server round-trip. Once the server changes
 * `lastVisitedAt` (either echoing this visit or rewinding on mark-unread), the server wins.
 */
export function recordOptimisticThreadVisit(
  threadKey: string,
  visitedAt: string,
  baselineServerLastVisitedAt: string | null | undefined,
): void {
  const visitedAtMs = Date.parse(visitedAt);
  if (!Number.isFinite(visitedAtMs)) return;
  const previous = visits.get(threadKey);
  if (
    previous &&
    previous.baselineServerLastVisitedAt === baselineServerLastVisitedAt &&
    previous.visitedAtMs >= visitedAtMs
  ) {
    return;
  }
  const next = new Map(visits);
  next.set(threadKey, { visitedAt, visitedAtMs, baselineServerLastVisitedAt });
  visits = next;
  emit();
}

/** Drops any optimistic visit watermark when the user explicitly marks a thread unread. */
export function clearOptimisticThreadVisit(threadKey: string): void {
  if (!visits.has(threadKey)) return;
  const next = new Map(visits);
  next.delete(threadKey);
  visits = next;
  emit();
}

export function resetOptimisticThreadVisits(): void {
  if (visits.size === 0) return;
  visits = new Map();
  emit();
}

export function useOptimisticThreadVisits(): ReadonlyMap<string, OptimisticThreadVisit> {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

export function resolveOptimisticThreadLastVisitedAt(
  threadKey: string,
  serverLastVisitedAt: string | null | undefined,
  localLastVisitedAt: string | undefined,
  optimistic: ReadonlyMap<string, OptimisticThreadVisit>,
): string | undefined {
  const base = resolveThreadLastVisitedAt(serverLastVisitedAt, localLastVisitedAt);
  const pending = optimistic.get(threadKey);
  if (!pending) return base;
  // Once the server has published a newer or rewound watermark, defer to the server.
  if (serverLastVisitedAt !== pending.baselineServerLastVisitedAt) return base;
  const baseMs = base ? Date.parse(base) : NaN;
  if (Number.isFinite(baseMs) && baseMs >= pending.visitedAtMs) return base;
  return pending.visitedAt;
}
