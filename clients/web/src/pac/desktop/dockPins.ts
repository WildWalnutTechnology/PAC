import type { PacOpenAppWindow } from "@t3tools/pac-bridge";
import {
  canonicalDesktopAppId,
  DEFAULT_DESKTOP_SPACE_ID,
  type InstalledApp,
} from "@t3tools/pac-contracts";
import * as Schema from "effect/Schema";
import { readLocalStorageValue, useLocalStorage } from "~/hooks/useLocalStorage";
import { findPoppedOutAppWindow } from "./appWindows.logic";
import {
  entryKindOf,
  hasDesktopWindow,
  isEmbeddedCapabilityApp,
  PAC_APP_IDS,
  type DesktopTab,
} from "./desktop.logic";
import { desktopWindowIdentity } from "./desktopStore";
import { moveRelative } from "../useOrderedDrag";

const Pin = Schema.Struct({
  appId: Schema.String,
  title: Schema.String,
  target: Schema.optionalKey(Schema.String),
});
const Pins = Schema.Array(Pin);
type Pin = typeof Pin.Type;
const defaults: readonly Pin[] = [
  PAC_APP_IDS.files,
  PAC_APP_IDS.browser,
  PAC_APP_IDS.terminal,
  PAC_APP_IDS.appCenter,
].map((appId) => ({ appId, title: "" }));

export function dockPinsKey(computer: string, spaceId = DEFAULT_DESKTOP_SPACE_ID) {
  return `pac:dock-space-pins:${JSON.stringify([computer, spaceId])}`;
}

function currentPins(pins: readonly Pin[]) {
  const byId = new Map<string, Pin>();
  for (const pin of pins) {
    const appId = canonicalDesktopAppId(pin.appId);
    byId.set(desktopWindowIdentity(pin), appId === pin.appId ? pin : { ...pin, appId });
  }
  return [...byId.values()];
}

export function useDockPins(computer: string, spaceId?: string) {
  // Keep the old computer-wide list read-only so even an unopened Space inherits its original order.
  const inherited = readLocalStorageValue(`pac:dock-pins:${computer}`, defaults, Pins);
  const storageKey = dockPinsKey(computer, spaceId);
  const [pins, setPins] = useLocalStorage(storageKey, inherited, Pins);
  const remove = (id: string) =>
    setPins((current) => current.filter((pin) => desktopWindowIdentity(pin) !== id));
  const add = (entry: Pin) =>
    setPins((current) =>
      current.some((pin) => desktopWindowIdentity(pin) === desktopWindowIdentity(entry))
        ? current
        : [...current, entry],
    );
  const move = (entry: Pin, target: string, after: boolean) =>
    setPins((saved) => {
      const current = currentPins(saved);
      const destination = current.find((pin) => desktopWindowIdentity(pin) === target);
      if (!destination) return current;
      const existing = current.find(
        (pin) => desktopWindowIdentity(pin) === desktopWindowIdentity(entry),
      );
      return moveRelative(current, existing ?? entry, destination, after);
    });
  return { pins, add, remove, move, storageKey };
}

export function dockItems(
  pins: readonly Pin[],
  windows: readonly DesktopTab[],
  apps: readonly InstalledApp[] | undefined,
  computerKey: string,
  poppedOutWindows?: readonly PacOpenAppWindow[] | undefined,
) {
  const installed = new Set(apps?.filter(hasDesktopWindow).map((app) => app.id));
  const visiblePins = currentPins(pins).filter(
    (pin) => entryKindOf(pin.appId) !== "app" || installed.has(pin.appId),
  );
  const items: Array<{
    entry: Pin;
    window: DesktopTab | undefined;
  }> = visiblePins.map((pin) => ({
    entry: pin,
    window: windows.find((tab) => desktopWindowIdentity(tab) === desktopWindowIdentity(pin)),
  }));
  for (const tab of windows) {
    if (isEmbeddedCapabilityApp(tab.appId)) continue;
    if (!items.some((item) => item.window === tab)) items.push({ entry: tab, window: tab });
  }
  for (const poppedOut of poppedOutWindows ?? []) {
    if (poppedOut.environmentId !== computerKey || isEmbeddedCapabilityApp(poppedOut.appId))
      continue;
    const exists = items.some(
      (item) =>
        findPoppedOutAppWindow(
          [poppedOut],
          computerKey,
          item.entry.appId,
          item.window?.target ?? item.entry.target,
          apps,
        ) !== undefined,
    );
    if (!exists) {
      items.push({
        entry: {
          appId: poppedOut.appId,
          title: poppedOut.title,
          ...(poppedOut.target !== undefined ? { target: poppedOut.target } : {}),
        },
        window: undefined,
      });
    }
  }
  return { items, visiblePins };
}
