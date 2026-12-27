import { useState } from "react";
import { widgets, type PhoneWidget } from "./PhoneWidgets";

export const todayCards = ["work", "calendar", "files"] as const;
export const defaultWidgets = [
  "activity",
  "quota",
  "processes",
  "devices",
  "cloud",
  "work",
  "bots",
  "calendar",
  "files",
] as const;
export const extraWidgets = ["clock", "computer", "week", "network"] as const;
const todayWidgets = [...defaultWidgets, ...extraWidgets] as const;
export type TodayWidget = (typeof todayWidgets)[number];
export type TodayCard = (typeof todayCards)[number];

export interface PhoneHomeLayout {
  readonly pair: readonly [PhoneWidget, PhoneWidget];
  readonly hidden: readonly string[];
  readonly pinned: readonly string[];
  readonly todayHidden: readonly string[];
  readonly todayOrder: readonly TodayWidget[];
  readonly todayExtras: readonly (typeof extraWidgets)[number][];
  readonly todayStack: readonly TodayCard[];
  readonly todayRotate: boolean;
  readonly large: boolean;
  readonly finish: "default" | "dark" | "clear" | "tinted";
}

export const defaultLayout: PhoneHomeLayout = {
  pair: ["clock", "computer"],
  hidden: [],
  pinned: [],
  todayHidden: [],
  todayOrder: todayWidgets,
  todayExtras: [],
  todayStack: todayCards,
  todayRotate: true,
  large: false,
  finish: "default",
};

function storedLayout(key: string): PhoneHomeLayout {
  try {
    const data: Partial<PhoneHomeLayout> | null = JSON.parse(
      window.localStorage.getItem(key) ?? "null",
    );
    const names = (values?: readonly string[]) =>
      Array.isArray(values) ? values.filter((id): id is string => typeof id === "string") : [];
    if (!data) return defaultLayout;
    const removed = names(data.todayHidden);
    const stack = Array.isArray(data.todayStack)
      ? todayCards.filter((kind) => data.todayStack?.includes(kind))
      : todayCards.filter((kind) => kind === "work" || !removed.includes(kind));
    return {
      pair:
        Array.isArray(data.pair) &&
        data.pair.length === 2 &&
        data.pair[0] !== data.pair[1] &&
        data.pair.every((v) => widgets.includes(v))
          ? data.pair
          : defaultLayout.pair,
      hidden: names(data.hidden),
      pinned: names(data.pinned),
      todayHidden: removed,
      // Keep positions when a widget is removed and later re-added. Upgrade older layouts in place.
      todayOrder: Array.from(
        new Set([
          ...names(data.todayOrder).filter((id): id is TodayWidget =>
            todayWidgets.some((v) => v === id),
          ),
          ...todayWidgets,
        ]),
      ),
      todayExtras: extraWidgets.filter((kind) => names(data.todayExtras).includes(kind)),
      todayStack: stack.length ? stack : ["work"],
      todayRotate: data.todayRotate !== false,
      large: data.large === true,
      finish:
        data.finish === "dark" || data.finish === "clear" || data.finish === "tinted"
          ? data.finish
          : "default",
    };
  } catch {
    return defaultLayout;
  }
}

export function usePhoneHomeLayout(scope: string) {
  const key = "pac:phone-home:" + scope;
  const [layout, setLayout] = useState(() => storedLayout(key));
  const save = (change: Partial<PhoneHomeLayout>) => {
    const next = { ...layout, ...change };
    setLayout(next);
    try {
      window.localStorage.setItem(key, JSON.stringify(next));
    } catch {
      // Private browsing can still keep the arrangement for this visit.
    }
  };
  return { layout, save };
}
