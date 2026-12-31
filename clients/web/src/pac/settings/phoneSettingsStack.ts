import { pacSettingsMemoryView, pacSettingsSection, resolvePacSettingsLocation } from "./nav.logic";
import type { NavSearchMatch } from "./settingsSearch.logic";

function isChild(path: string) {
  const { section, rest } = resolvePacSettingsLocation(path);
  return (
    (section === "account" && !!rest) ||
    (section === "appearance" && (rest === "desktop" || rest === "themes")) ||
    (section === "my-pac" && rest === "manage") ||
    (section === "hardware" && rest.startsWith("device/")) ||
    (section === "network" && (rest === "interfaces" || rest === "egress")) ||
    (section === "about" && !!rest) ||
    (section === "agents" && (rest === "add" || rest.startsWith("manage/")))
  );
}

// Store actual destinations, not guessed parents. A direct search result may skip a level.
// A tab change replaces its peer, and following a link back to an ancestor closes the loop.
export function visitSettings(stack: readonly string[], path: string): readonly string[] {
  if (path === "") return [""];
  const existing = stack.indexOf(path);
  if (existing >= 0) return stack.slice(0, existing + 1);
  const current = stack.at(-1);
  if (
    current &&
    current !== "more" &&
    path !== "more" &&
    !isChild(path) &&
    resolvePacSettingsLocation(current).section === resolvePacSettingsLocation(path).section
  ) {
    return [...stack.slice(0, -1), path];
  }
  return [...stack, path];
}

export function previousSettings(stack: readonly string[], path: string): string {
  if (stack.at(-1) === path && stack.length > 1) return stack.at(-2)!;
  return isChild(path) ? resolvePacSettingsLocation(path).section : "";
}

/** Keep existing deep links, including the two panels with both local and ACO controls. */
export function phoneSettingsOwner(path: string, target?: string): "app" | "computer" | null {
  if (path === "app") return "app";
  if (path === "" || path === "more") return "computer";
  if (pacSettingsMemoryView(path) !== null) return null;
  const { section, rest } = resolvePacSettingsLocation(path);
  switch (section) {
    case "appearance":
      return /^(desktop|themes)(\/|$)/.test(rest) ? "computer" : "app";
    case "notifications":
      return rest === "events" || target === "notification-events" || target === "quiet-hours"
        ? "computer"
        : "app";
    case "privacy":
      return rest === "device" || target === "privacy-policy" ? "app" : "computer";
    case "updates":
      return "computer";
    case "notch":
      return null;
    default:
      return pacSettingsSection(section).domain;
  }
}

/** Use the same destinations and labels as the iPhone desktop list, including suggestions. */
export function phoneComputerSearchHits(
  hits: readonly NavSearchMatch[],
  computer: string,
  sessions: string,
): NavSearchMatch[] {
  return hits
    .filter((hit) => phoneSettingsOwner(hit.subpath, hit.targetId) === "computer")
    .map((hit) => {
      switch (hit.subpath) {
        case "notifications":
          return { ...hit, subpath: "notifications/events", sectionLabel: computer };
        case "privacy":
          return hit.targetId
            ? { ...hit, sectionLabel: sessions }
            : { ...hit, title: sessions, sectionLabel: computer };
        case "updates":
        case "appearance/desktop":
        case "appearance/themes":
          return { ...hit, sectionLabel: computer };
        default:
          return hit;
      }
    });
}

export function returnsToRemote(path: string, origin?: string, computer?: string) {
  return path === "hardware" && !!origin && origin === computer;
}
