import * as Schema from "effect/Schema";
import { useEffect } from "react";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { TreeLayout } from "../space/spaceTreeEdits";


import {
  PAC_PINNED_SECTION_KEY,
  pacProjectKey,
  pacThreadActivityMs,
  pacThreadKey,
  type PacSidebarThread,
  type PacThreadOrder,
} from "./workspaceSidebar.logic";

const LegacyOrder = Schema.Array(Schema.String);
const LegacyGroups = Schema.Record(Schema.String, LegacyOrder);
const OrderEntry = Schema.Struct({
  key: Schema.String,
  activityMs: Schema.optional(Schema.Number),
});
const OrderGroups = Schema.Record(
  Schema.String,
  Schema.Union([LegacyOrder, Schema.Array(OrderEntry)]),
);
type Orders = Readonly<Record<string, PacThreadOrder>>;

// Older phone tree menus only saved session positions in the local tree. Never publish
// those positions, or let them replace an explicit (even empty) order from Work.
export function withTreeOrders(
  orders: Orders,
  projects: readonly { environmentId: string; id: string }[],
  trees: Readonly<Record<string, TreeLayout>>,
): Orders {
  let next: Record<string, PacThreadOrder> | undefined;
  for (const project of projects) {
    const key = pacProjectKey(project);
    if (orders[key] || !trees[key]) continue;
    const sessions = trees[key].order.flatMap((id) =>
      id.startsWith("session:")
        ? [pacThreadKey({ environmentId: project.environmentId, id: id.slice("session:".length) })]
        : [],
    );
    if (sessions.length) (next ??= { ...orders })[key] = sessions;
  }
  return next ?? orders;
}

export function readProjectOrder(
  user: string,
  orders: Orders,
  project: { environmentId: string; id: string },
) {
  const key = pacProjectKey(project);
  return orders[key];
}

function upgradeOrders(orders: Orders, threads: readonly PacSidebarThread[]): Orders {
  let next: Record<string, PacThreadOrder> | undefined;
  let loaded: Map<string, PacSidebarThread> | undefined;
  for (const [group, order] of Object.entries(orders)) {
    const pinned = group === PAC_PINNED_SECTION_KEY;
    if (
      !order.some(
        (entry) => typeof entry === "string" || (!pinned && entry.activityMs === undefined),
      )
    )
      continue;
    let changed = false;
    const upgraded = order.map((entry) => {
      const legacy = typeof entry === "string";
      const key = legacy ? entry : entry.key;
      if (!pinned && (legacy || entry.activityMs === undefined)) {
        loaded ??= new Map(threads.map((thread) => [pacThreadKey(thread), thread]));
        const thread = loaded.get(key);
        if (thread) {
          changed = true;
          return { key, activityMs: pacThreadActivityMs(thread) };
        }
      }
      if (!legacy) return entry;
      changed = true;
      return { key };
    });
    if (changed) (next ??= { ...orders })[group] = upgraded;
  }
  return next ?? orders;
}

export function useStoredThreadOrders(userKey: string) {
  const [legacy] = useLocalStorage(`pac:project-thread-order:${userKey}`, {}, LegacyGroups);
  const [orders, setOrders] = useLocalStorage<Orders, typeof OrderGroups.Encoded>(
    `pac:thread-order:v3:${userKey}`,
    legacy,
    OrderGroups,
  );
  return [orders, setOrders] as const;
}

export function usePacThreadOrders(userKey: string, threads: readonly PacSidebarThread[]) {
  const [orders, setOrders] = useStoredThreadOrders(userKey);
  const upgraded = upgradeOrders(orders, threads);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- persist activity baselines as rows from legacy preferences become available.
  useEffect(() => {
    if (upgraded !== orders) setOrders((current) => upgradeOrders(current, threads));
  }, [orders, upgraded, setOrders, threads]);
  return [upgraded, setOrders] as const;
}
