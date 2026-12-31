import { createContext, use, useLayoutEffect, useRef, useState } from "react";
import type { ToolCallRecord } from "@t3tools/pac-contracts";
import type { Category } from "./InstalledExtensions";
import type { ExtensionFilter } from "./extensionCatalog.logic";
import type { MarketSort, MarketTopic } from "./marketDirectory.logic";

// This visit belongs to one mounted account/computer. Keep list state across
// subpages without retaining permissions, install confirmations or service data.
interface Fields {
  installedQuery: string;
  installedSort: string;
  installedType: Category | undefined;
  installedExpanded: boolean;
  marketQuery: string;
  marketType: ExtensionFilter;
  marketTopic: MarketTopic | "all";
  marketSort: MarketSort;
  marketLimit: number;
  activityFilter: ToolCallRecord["status"] | "all";
  activityLimit: number;
  pluginQuery: string;
}

type Visit = {
  fields: { readonly [K in keyof Fields]: Map<string, Fields[K]> };
  positions: Map<string, number>;
};

export function createPhoneAiosVisit(): Visit {
  return {
    positions: new Map(),
    fields: {
      installedQuery: new Map(),
      installedSort: new Map(),
      installedType: new Map(),
      installedExpanded: new Map(),
      marketQuery: new Map(),
      marketType: new Map(),
      marketTopic: new Map(),
      marketSort: new Map(),
      marketLimit: new Map(),
      activityFilter: new Map(),
      activityLimit: new Map(),
      pluginQuery: new Map(),
    },
  };
}

export const PhoneAiosVisit = createContext<Visit | null>(null);

export function useAiosVisitField<K extends keyof Fields>(key: K, initial: Fields[K], scope = "") {
  const visit = use(PhoneAiosVisit);
  const state = useState<Fields[K]>(() => {
    const field = visit?.fields[key];
    return field?.has(scope) ? field.get(scope)! : initial;
  });
  const [value] = state;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Snapshot only committed input for the next mount, never update React while navigating back.
  useLayoutEffect(() => {
    visit?.fields[key].set(scope, value);
  }, [visit, key, scope, value]);
  return state;
}

export function useAiosScroll(key: string) {
  const visit = use(PhoneAiosVisit);
  const ref = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The same scroller hosts both a list and its local details, restore before painting either.
  useLayoutEffect(() => {
    const element = ref.current;
    if (!visit || !element) return;
    element.scrollTop = visit.positions.get(key) ?? 0;
    const record = () => {
      if (element.clientHeight > 0) visit.positions.set(key, element.scrollTop);
    };
    element.addEventListener("scroll", record, { passive: true });
    return () => element.removeEventListener("scroll", record);
  }, [key, visit]);
  return ref;
}
