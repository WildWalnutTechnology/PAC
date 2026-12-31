import type { ScopedThreadRef } from "@t3tools/contracts";
import type { PacDeviceNode } from "@t3tools/pac-bridge";
import { type Msg, msg } from "gt-react";
import { CloudIcon, LayoutGridIcon, MonitorIcon } from "lucide-react";
import type { ComponentType, SVGProps } from "react";
import type { PacComputer } from "./computers.logic";

/** One row of the right panel's "Open a panel" chooser and its "+" menu. */
export interface PacPanelSurfaceAction {
  readonly label: string | Msg;
  readonly description?: string;
  readonly icon: ComponentType<SVGProps<SVGSVGElement>>;
  readonly shortcut: string;
  readonly available: boolean;
  readonly disabledReason: string;
  readonly onClick: () => void;
}

/** Upstream's single-letter shortcuts identify its surfaces; labels are translated copy. */
const UPSTREAM_SHORTCUT = {
  browser: "B",
  terminal: "T",
  files: "F",
  diff: "D",
  pullRequest: "P",
  linkedItems: "L",
  sideChat: "S",
} as const;

export const APP_DESKTOP_SURFACE = "@pac/desktop";
export const DEVICE_CONTROL_SURFACE = "@pac/device-control";
/** A project's pull requests and issues; its target names the list and the project. */
export const PROJECT_TASKS_SURFACE = "@pac/project-tasks";
export const providerLocalBrowserLabel = msg("Local browser");
export const pacBrowserLabel = msg({
  context: "panel chooser entry: the browser running on the cloud computer",
})`PAC browser`;

/** The Pac browser: upstream's browser running on the cloud computer. Upstream leaves C unused. */
const PAC_BROWSER_SHORTCUT = "C";

const PAC_LABELS: Record<string, string | Msg> = {
  [UPSTREAM_SHORTCUT.files]: msg("Project files"),
  [UPSTREAM_SHORTCUT.pullRequest]: msg({ context: "panel chooser entry" })`Pull request`,
  [UPSTREAM_SHORTCUT.linkedItems]: msg({ context: "panel chooser entry" })`Linked pull requests`,
};

const PAC_ORDER: ReadonlyArray<string> = [
  UPSTREAM_SHORTCUT.browser,
  UPSTREAM_SHORTCUT.sideChat,
  UPSTREAM_SHORTCUT.terminal,
  UPSTREAM_SHORTCUT.files,
  UPSTREAM_SHORTCUT.diff,
  UPSTREAM_SHORTCUT.pullRequest,
  UPSTREAM_SHORTCUT.linkedItems,
];

/** What the thread view hands the right panel for PAC's own entries. */
export interface PacPanelSurfaces {
  readonly desktop?:
    | { readonly threadRef: ScopedThreadRef; readonly computer: PacComputer }
    | undefined;
  readonly onOpenApps?: (() => void) | undefined;
  readonly onReviewInSpace?: (() => void) | undefined;
  /** Any connectable cloud computer or linked device is available for remote control. */
  readonly remoteControlAvailable: boolean;
  /** Opens the remote-control computer picker. */
  readonly onOpenRemoteControl: (() => void) | undefined;
  /** The thread's computer runs upstream's server browser. */
  readonly pacBrowserAvailable: boolean;
  readonly onAddPacBrowser: (() => void) | undefined;
  /** This device's name ("子煌的 MacBook Pro"); null when the App does not know it. */
  readonly localDeviceName: string | null;
}

/** Outside a thread on a PAC computer: none of PAC's own entries can open. */
export const NO_PAC_SURFACES: PacPanelSurfaces = {
  remoteControlAvailable: false,
  onOpenRemoteControl: undefined,
  pacBrowserAvailable: false,
  onAddPacBrowser: undefined,
  localDeviceName: null,
};

/**
 * This device's name as it registered with the account ("子煌的 MacBook Pro", the macOS computer
 * name), else its network host name; null while the device node does not know itself.
 */
export function pacLocalDeviceName(
  node: Pick<PacDeviceNode, "hostname" | "devices" | "deviceId">,
): string | null {
  if (node.hostname === null) return null;
  const matches = node.devices.filter((device) =>
    node.deviceId ? device.deviceId === node.deviceId : device.hostname === node.hostname,
  );
  const self = matches.length === 1 ? matches[0] : undefined;
  return self?.name?.trim() || node.hostname;
}

/** The local browser's label: named after this device when the App knows its name. */
export function localBrowserLabel(deviceName: string | null): string | Msg {
  return deviceName === null
    ? msg({ context: "panel chooser entry" })`This device's browser`
    : msg({
        context: "panel chooser entry: the browser on the named device",
      })`${{ device: deviceName }}'s browser`;
}

/**
 * The PAC panel list, built from upstream's surfaces: the Pac browser on the cloud computer,
 * installed apps, Remote control… (to pick any connectable cloud computer or linked
 * device), then this device's own browser and the design's order. Upstream surfaces the design
 * does not list (Device) are left out.
 */
export function pacPanelSurfaceActions(
  upstream: ReadonlyArray<PacPanelSurfaceAction>,
  pac: PacPanelSurfaces & {
    /** Upstream's in-app browser only exists in the desktop App. */
    readonly localBrowserAvailable: boolean;
    readonly localBrowserDisabledReason: string;
  },
): PacPanelSurfaceAction[] {
  const byShortcut = new Map(upstream.map((action) => [action.shortcut, action] as const));
  const actions: PacPanelSurfaceAction[] = [
    {
      label: pacBrowserLabel,
      icon: CloudIcon,
      shortcut: PAC_BROWSER_SHORTCUT,
      available: pac.pacBrowserAvailable && pac.onAddPacBrowser !== undefined,
      disabledReason: msg("This computer cannot run a browser."),
      onClick: () => pac.onAddPacBrowser?.(),
    },
    {
      label: msg("Apps"),
      icon: LayoutGridIcon,
      shortcut: "A",
      available: pac.onOpenApps !== undefined,
      disabledReason: msg("This computer is offline."),
      onClick: () => pac.onOpenApps?.(),
    },
    {
      label: msg({ context: "panel chooser entry" })`Remote control…`,
      icon: MonitorIcon,
      shortcut: "M",
      available: pac.remoteControlAvailable && pac.onOpenRemoteControl !== undefined,
      disabledReason: msg("No computers are available for remote control."),
      onClick: () => pac.onOpenRemoteControl?.(),
    },
  ];
  for (const shortcut of PAC_ORDER) {
    const action = byShortcut.get(shortcut);
    if (!action) continue;
    if (pac.onReviewInSpace && shortcut === UPSTREAM_SHORTCUT.diff) {
      actions.push({
        ...action,
        label: msg("Code review"),
        available: true,
        disabledReason: "",
        onClick: pac.onReviewInSpace,
      });
      continue;
    }
    if (
      pac.onReviewInSpace &&
      (shortcut === UPSTREAM_SHORTCUT.pullRequest || shortcut === UPSTREAM_SHORTCUT.linkedItems)
    )
      continue;
    if (shortcut === UPSTREAM_SHORTCUT.browser) {
      actions.push({
        ...action,
        label: localBrowserLabel(pac.localDeviceName),
        available: action.available && pac.localBrowserAvailable,
        disabledReason: pac.localBrowserAvailable
          ? action.disabledReason
          : pac.localBrowserDisabledReason,
      });
      continue;
    }
    actions.push({ ...action, label: PAC_LABELS[shortcut] ?? action.label });
  }
  return actions;
}
