import { useState } from "react";
import type { ComposerCommandItem } from "~/components/chat/ComposerCommandMenu";
import type { ComposerTrigger } from "~/composer-logic";
import { PAC_MENTION_TABS, type PacMentionTab } from "./mentionPicker.logic";

export type CommandSectionKind =
  | "session"
  | "agent"
  | "skill"
  | "mcp"
  | "pull-request"
  | "model"
  | "other";
export type PickerCategory = "all" | CommandSectionKind | PacMentionTab;
export interface PickerNavigation {
  readonly categories: readonly PickerCategory[];
  readonly current: PickerCategory;
  readonly select: (category: PickerCategory) => void;
}

export interface PacMentionSection {
  readonly tab: PacMentionTab;
  readonly items: readonly ComposerCommandItem[];
}

export function commandSectionOf(item: ComposerCommandItem): CommandSectionKind {
  switch (item.type) {
    case "slash-command":
      return "session";
    case "provider-slash-command":
      return "agent";
    case "skill":
      return "skill";
    case "pac-capability":
      return item.kind;
    case "pac-app":
      return "mcp";
    case "pull-request":
      return "pull-request";
    case "model":
      return "model";
    default:
      return "other";
  }
}

export function nextCategory(
  categories: readonly PickerCategory[],
  current: PickerCategory,
  direction: -1 | 1,
) {
  return (
    categories[(categories.indexOf(current) + direction + categories.length) % categories.length] ??
    "all"
  );
}

// Deduplicate only the overview. A recent app must still be available under Apps.
export function mentionSections(
  groups: Record<PacMentionTab, readonly ComposerCommandItem[]>,
  current: PickerCategory,
  typed: boolean,
) {
  const sections: PacMentionSection[] = [];
  const seen = new Set<string>();
  for (const tab of PAC_MENTION_TABS) {
    if (current !== "all" && current !== tab) continue;
    let items = groups[tab].filter((item) => !seen.has(item.id));
    if (current === "all") {
      if (!typed && (tab === "recent" || tab === "outputs")) items = items.slice(0, 4);
      if ((!typed && tab === "threads") || (typed && tab === "outputs")) items = items.slice(0, 5);
    }
    if (!items.length) continue;
    for (const item of items) seen.add(item.id);
    sections.push({ tab, items });
  }
  return sections;
}

export function usePickerCategories(
  trigger: ComposerTrigger | null,
  upstream: ComposerCommandItem[],
  mentions: Record<PacMentionTab, readonly ComposerCommandItem[]> | null,
  hasUnavailable: boolean,
) {
  const slash = trigger?.kind === "slash-command";
  const key = trigger && (mentions || slash) ? trigger.kind + ":" + trigger.rangeStart : null;
  const [state, setState] = useState<{ key: string | null; current: PickerCategory }>({
    key: null,
    current: "all",
  });
  // The next trigger can start at the same caret offset after Escape.
  if (state.key !== key && state.current !== "all") setState({ key, current: "all" });
  const categories: PickerCategory[] = ["all"];
  if (mentions) {
    for (const tab of PAC_MENTION_TABS)
      if (mentions[tab].length || (tab === "devices" && hasUnavailable)) categories.push(tab);
  } else if (slash) {
    for (const item of upstream) {
      const kind = commandSectionOf(item);
      if (!categories.includes(kind)) categories.push(kind);
    }
  }
  // Keep a chosen filter while typing, including transient empty results from async file search.
  if (state.key === key && trigger?.query.trim() && !categories.includes(state.current)) {
    categories.push(state.current);
  }
  const current = state.key === key && categories.includes(state.current) ? state.current : "all";
  const select = (category: PickerCategory) => setState({ key, current: category });
  const typed = Boolean(trigger?.query.trim());
  const sections = mentions ? mentionSections(mentions, current, typed) : [];
  const items = mentions
    ? sections.flatMap((section) => section.items)
    : slash && current !== "all"
      ? upstream.filter((item) => commandSectionOf(item) === current)
      : upstream;
  return {
    navigation: { categories, current, select },
    items,
    sections,
    stepTab: (direction: -1 | 1) => {
      if (typed || categories.length < 2) return false;
      select(nextCategory(categories, current, direction));
      return true;
    },
  };
}
