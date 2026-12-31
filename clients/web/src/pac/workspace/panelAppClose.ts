import type { EnvironmentId } from "@t3tools/contracts";
import type { RightPanelSurface } from "~/rightPanelStore";
import type { DesktopTab } from "../desktop/desktop.logic";

type AppSurface = Extract<RightPanelSurface, { kind: "pac-app" }>;

// The chat and its app can be on different computers. Remember only the window
// actually shown for this surface, never guess from the active chat at close time.
export const panelAppWindows = new WeakMap<
  AppSurface,
  {
    environmentId: EnvironmentId;
    tab: DesktopTab;
  }
>();

export async function closePanelApp(surface: AppSurface): Promise<boolean> {
  const bound = panelAppWindows.get(surface);
  if (!bound) return true;
  const { environmentId, tab } = bound;
  const { openAppWindows } = await import("../desktop/appWindows");
  const windows = openAppWindows(environmentId);
  if (
    !windows.some(
      (view) => view.windowId === tab.id && view.appId === tab.appId && view.target === tab.target,
    ) ||
    windows.some((view) => !view.windowId && view.appId === tab.appId && view.target === tab.target)
  )
    return true; // Popping out also dismisses the panel.
  const { closeUserWindow } = await import("../activity/quit");
  const { pacApiFor } = await import("../usePacApi");
  return closeUserWindow({ api: pacApiFor(environmentId), environmentId }, tab);
}
