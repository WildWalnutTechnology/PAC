import type { PacLinkedDevice, PacLinkedDeviceNode } from "@t3tools/pac-contracts";

import { isPacApiError } from "../api";
import { pacDeviceBlocker } from "../workspace/computerLink.logic";
import { compareDisplayNames } from "../messages";

export type NodeUpdateStatus =
  /** A newer device service release is published. */
  | "outdated"
  | "current"
  /** The cloud computer cannot reach the device now. */
  | "offline"
  /** The device does not let the cloud computer in (its switch is off, or it never published its key). */
  | "blocked"
  /** Reachable, but its device service did not say which version it is. */
  | "unknown";

export interface NodeUpdateRow {
  readonly device: PacLinkedDevice;
  readonly node: PacLinkedDeviceNode | null;
  readonly status: NodeUpdateStatus;
}

/** Compatible with `PacLinkedDevice` before and after ACO/contracts expose `appManaged`. */
export type LinkedDeviceWithManagement = PacLinkedDevice & {
  readonly appManaged?: boolean | null;
  readonly node?: (PacLinkedDeviceNode & { readonly appManaged?: boolean | null }) | null;
};

const ORDER: Record<NodeUpdateStatus, number> = {
  outdated: 0,
  unknown: 1,
  current: 2,
  blocked: 3,
  offline: 4,
};

/** One row per device, the ones that need attention first. */
export function nodeUpdateRows(devices: readonly PacLinkedDevice[]): NodeUpdateRow[] {
  return devices
    .map((device): NodeUpdateRow => {
      const node = device.node ?? null;
      const status: NodeUpdateStatus = node
        ? node.updateAvailable
          ? "outdated"
          : "current"
        : !device.ready
          ? "blocked"
          : !device.online
            ? "offline"
            : "unknown";
      return { device, node, status };
    })
    .toSorted(
      (a, b) =>
        ORDER[a.status] - ORDER[b.status] || compareDisplayNames(a.device.name, b.device.name),
    );
}

const PLATFORM_NAMES: Record<string, string> = {
  darwin: "macOS",
  linux: "Linux",
  windows: "Windows",
};

/** "darwin/arm64" → "macOS · arm64". */
export function platformLabel(platform: string): string {
  const [os = "", arch = ""] = platform.split("/");
  return arch ? `${PLATFORM_NAMES[os] ?? os} · ${arch}` : (PLATFORM_NAMES[os] ?? os);
}

/**
 * Infers PAC App management from a desktop account snapshot record.
 * `apps/desktop/src/pac/deviceNode.ts` omits `headless` when false and only sets `headless: true`
 * for standalone servers, so a matched record (`nodeId` or `deviceId`) without `headless: true`
 * represents a PAC App device.
 */
export function accountDeviceAppManaged(
  device:
    | {
        readonly headless?: boolean | undefined;
        readonly nodeId?: string | null | undefined;
        readonly deviceId?: string | undefined;
      }
    | null
    | undefined,
): boolean | null {
  if (!device) return null;
  if (device.headless === true) return false;
  if (device.headless === false) return true;
  if (device.nodeId !== null && device.nodeId !== undefined) return true;
  if (device.deviceId !== undefined) return true;
  return null;
}

/** Authoritative ACO `appManaged` first, then the desktop account snapshot hint; null when unknown. */
export function resolveAppManaged(input: {
  readonly device: LinkedDeviceWithManagement | null;
  readonly hint?: boolean | null;
}): boolean | null {
  if (typeof input.device?.appManaged === "boolean") return input.device.appManaged;
  if (typeof input.device?.node?.appManaged === "boolean") return input.device.node.appManaged;
  if (typeof input.hint === "boolean") return input.hint;
  return null;
}

export type DeviceVersionView =
  | { readonly kind: "checking" }
  /** The cloud computer cannot ask the device now. */
  | { readonly kind: "unreachable" }
  /** The device runs the PAC App, which updates itself; the cloud computer can ask it to. */
  | { readonly kind: "app"; readonly reachable: boolean }
  /** A desktop with an older standalone installation updates by installing PAC. */
  | { readonly kind: "install-app" }
  /** Neither ACO nor the desktop snapshot said how PAC is installed. */
  | { readonly kind: "management-unknown" }
  | { readonly kind: "outdated" }
  | { readonly kind: "current" }
  | { readonly kind: "failed" }
  | { readonly kind: "unknown" };

/** What a device's version line shows and offers. */
export function deviceVersionState(input: {
  readonly device: LinkedDeviceWithManagement | null;
  readonly loaded: boolean;
  readonly appManaged: boolean | null;
  /** The last update from here failed. */
  readonly failed: boolean;
}): DeviceVersionView {
  if (!input.loaded) return { kind: "checking" };
  const { device } = input;
  const managed = resolveAppManaged({ device, hint: input.appManaged });
  if (managed === true) {
    return {
      kind: "app",
      reachable: device !== null && Boolean(device.node) && pacDeviceBlocker(device) === null,
    };
  }
  if (device === null) return { kind: "unreachable" };
  if (device.os !== "linux" || (device.node && !device.node.platform.startsWith("linux/"))) {
    return { kind: managed === false ? "install-app" : "management-unknown" };
  }
  if (input.failed) return { kind: "failed" };
  const [row] = nodeUpdateRows([device]);
  if (row?.status === "outdated") return { kind: "outdated" };
  if (managed === null) {
    switch (row?.status) {
      case "current":
        return { kind: "management-unknown" };
      case "unknown":
        return { kind: "unknown" };
      default:
        return { kind: "unreachable" };
    }
  }
  switch (row?.status) {
    case "current":
      return { kind: "current" };
    case "unknown":
      return { kind: "unknown" };
    default:
      return { kind: "unreachable" };
  }
}

export type DeviceUpdateErrorCode =
  | "desktop_app_required"
  | "node_follows_app"
  | "node_management_unknown"
  | "node_release_unknown"
  | "device_unreachable"
  | "node_release_unavailable"
  | "node_release_unsigned"
  | "node_release_no_build";

const KNOWN_UPDATE_ERROR_CODES = new Set<string>([
  "desktop_app_required",
  "node_follows_app",
  "node_management_unknown",
  "node_release_unknown",
  "device_unreachable",
  "node_release_unavailable",
  "node_release_unsigned",
  "node_release_no_build",
]);

export function deviceUpdateErrorCode(error: unknown): DeviceUpdateErrorCode | null {
  if (!isPacApiError(error)) return null;
  return KNOWN_UPDATE_ERROR_CODES.has(error.code) ? (error.code as DeviceUpdateErrorCode) : null;
}

/** Replaces internal service names in server-provided update messages before showing them in UI. */
export function sanitizeDeviceServiceText(text: string, deviceServiceLabel: string): string {
  return text
    .replace(/\bpac-node\b/giu, deviceServiceLabel)
    .replace(/\bpac_link_app_update\b/gu, "PAC");
}
