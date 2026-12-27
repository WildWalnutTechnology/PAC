import type { PacCloudControlActivity, PacDeviceNode } from "@t3tools/pac-bridge";

/** Local capability and switch state, independent of cloud reachability. */
export type ScreenControlState =
  | "unsupported"
  | "off"
  | "needs-cloud-control"
  | "checking"
  | "needs-permission"
  | "ready";

export function screenControlState(
  node: Pick<PacDeviceNode, "cloudControl" | "screenControl">,
  localAgent = false,
): ScreenControlState {
  const screen = node.screenControl;
  if (!screen.supported) return "unsupported";
  if (!screen.enabled) return "off";
  if (!node.cloudControl.enabled && !localAgent) return "needs-cloud-control";
  if (screen.screenRecording === null || screen.accessibility === null) return "checking";
  return screen.screenRecording && screen.accessibility ? "ready" : "needs-permission";
}

/** A cloud computer took a screenshot or used the mouse and keyboard within this long: "in use now". */
export const SCREEN_IN_USE_MS = 60_000;

/** The cloud computer using this device's screen right now, from the activity log; null when none. */
export function screenInUseBy(
  activity: ReadonlyArray<Pick<PacCloudControlActivity, "event" | "time" | "peer" | "reason">>,
  now: number,
): string | null {
  for (const entry of activity) {
    if (entry.event !== "screen" || entry.reason !== null) continue;
    const at = Date.parse(entry.time);
    if (Number.isNaN(at)) continue;
    // Newest first: the first accepted screen entry decides.
    return now - at <= SCREEN_IN_USE_MS ? (entry.peer ?? "") : null;
  }
  return null;
}
