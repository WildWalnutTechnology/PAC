import type { EnvironmentId } from "@t3tools/contracts";
import {
  isScreenTargetId,
  type PacComputerLinkState,
  type PacLinkedDevice,
} from "@t3tools/pac-contracts";

import { remoteScreenBlocker } from "../connection/remoteScreenAccess";
import {
  findLocalLinkedDevice,
  isMobileConnection,
  type LocalDeviceIdentity,
} from "./computerLink.logic";
import type { PacComputer } from "./computers.logic";
import { compareDisplayNames } from "../messages";

export type PacRemoteControlTarget =
  | {
      readonly kind: "cloud";
      readonly key: string;
      readonly environmentId: EnvironmentId;
      readonly label: string;
      readonly os: string | null;
      readonly platform: string | null;
      readonly isCurrentComputer: boolean;
    }
  | {
      readonly kind: "device";
      readonly key: string;
      readonly hostEnvironmentId: EnvironmentId;
      readonly deviceId: string;
      readonly device: PacLinkedDevice;
      readonly slug: string;
      readonly label: string;
      readonly os: PacLinkedDevice["os"];
      readonly isLocal: boolean;
      readonly viewOnly: boolean;
    };

// A registered machine may offer authenticated SSH tools without ever sharing
// a display. A tool row must never reach the screen panel's onSelect callback.
type LinkedTarget = Extract<PacRemoteControlTarget, { kind: "device" }>;
type ToolsTarget = Omit<LinkedTarget, "kind" | "viewOnly"> & { readonly kind: "tools" };
export type PacRemotePickerTarget = PacRemoteControlTarget | ToolsTarget;

export type ParsedRemoteControlSurfaceTarget =
  | { readonly kind: "cloud"; readonly environmentId: EnvironmentId }
  | {
      readonly kind: "device";
      readonly hostEnvironmentId: EnvironmentId;
      readonly deviceId: string;
      /** Only this window of the device (pac_link_screen_show). */
      readonly window?: string;
    };

const CLOUD_PREFIX = "cloud:";
const DEVICE_PREFIX = "device:";

export function encodeCloudRemoteTarget(environmentId: EnvironmentId): string {
  return `${CLOUD_PREFIX}${environmentId}`;
}

export function encodeDeviceRemoteTarget(
  hostEnvironmentId: EnvironmentId,
  deviceId: string,
  window?: string,
): string {
  const base = `${DEVICE_PREFIX}${encodeURIComponent(hostEnvironmentId)}:${encodeURIComponent(deviceId)}`;
  return window === undefined || window === "" ? base : `${base}:${encodeURIComponent(window)}`;
}

export function parseRemoteControlSurfaceTarget(
  target: string | undefined,
  fallbackEnvironmentId: EnvironmentId,
): ParsedRemoteControlSurfaceTarget | null {
  if (!target) return null;
  if (target.startsWith(CLOUD_PREFIX)) {
    const env = target.slice(CLOUD_PREFIX.length);
    return env === "" ? null : { kind: "cloud", environmentId: env as EnvironmentId };
  }
  if (target.startsWith(DEVICE_PREFIX)) {
    const rest = target.slice(DEVICE_PREFIX.length);
    const sep = rest.indexOf(":");
    if (sep <= 0) return null;
    try {
      const host = decodeURIComponent(rest.slice(0, sep));
      const [encodedDevice = "", encodedWindow, ...extra] = rest.slice(sep + 1).split(":");
      const deviceId = decodeURIComponent(encodedDevice);
      const window = encodedWindow === undefined ? "" : decodeURIComponent(encodedWindow);
      if (host === "" || deviceId === "" || extra.length > 0) return null;
      return {
        kind: "device",
        hostEnvironmentId: host as EnvironmentId,
        deviceId,
        ...(window === "" ? {} : { window }),
      };
    } catch {
      return null;
    }
  }
  return { kind: "device", hostEnvironmentId: fallbackEnvironmentId, deviceId: target };
}

function isConnectableLinkedDevice(device: PacLinkedDevice): boolean {
  if (device.screen === null) return false;
  return remoteScreenBlocker(device, null) === null;
}

/** A removed device id cannot be reclaimed by another machine using that alias. */
export function linkedDeviceByTarget(devices: readonly PacLinkedDevice[], target: string) {
  const byId = devices.filter((entry) => entry.id === target);
  if (byId.length > 0 || isScreenTargetId(target)) return byId.length === 1 ? byId[0] : undefined;
  const legacy = devices.filter((entry) => entry.slug === target);
  return legacy.length === 1 ? legacy[0] : undefined;
}

export function linkedRemoteTarget(
  hostEnvironmentId: EnvironmentId,
  device: PacLinkedDevice,
  isLocal: boolean,
  label = device.name,
  canPinDeviceFiles = false,
): LinkedTarget | ToolsTarget | null {
  const target = {
    key: encodeDeviceRemoteTarget(hostEnvironmentId, device.id),
    hostEnvironmentId,
    deviceId: device.id,
    device,
    slug: device.slug,
    label,
    os: device.os,
    isLocal,
  };
  if (device.screen !== null && !remoteScreenBlocker(device, null, isLocal ? "control" : "view")) {
    return { ...target, kind: "device", viewOnly: device.screen?.accessibility === false };
  }
  if (
    !isLocal &&
    canPinDeviceFiles &&
    isScreenTargetId(device.id) &&
    !remoteScreenBlocker(device, null, "files")
  ) {
    return { ...target, kind: "tools" };
  }
  return null;
}

/**
 * Every computer the user can remote-control right now: online cloud computers first (the current
 * thread's computer at the top), followed by connectable linked devices across online cloud hosts.
 */
export function buildRemoteControlTargets(input: {
  readonly computers: ReadonlyArray<PacComputer>;
  readonly links: Readonly<Record<string, PacComputerLinkState | null | undefined>>;
  readonly localDevice: LocalDeviceIdentity | null;
  readonly currentEnvironmentId: EnvironmentId | null;
}): PacRemotePickerTarget[] {
  const onlineCloudComputers = input.computers
    .filter((computer) => !computer.isLocal && computer.status === "online")
    .toSorted(
      (left, right) =>
        Number(right.environmentId === input.currentEnvironmentId) -
          Number(left.environmentId === input.currentEnvironmentId) ||
        compareDisplayNames(left.label, right.label),
    );

  const cloudTargets: PacRemoteControlTarget[] = onlineCloudComputers.map((computer) => ({
    kind: "cloud",
    key: encodeCloudRemoteTarget(computer.environmentId),
    environmentId: computer.environmentId,
    label: computer.label,
    os: computer.os ?? null,
    platform: computer.platform,
    isCurrentComputer: computer.environmentId === input.currentEnvironmentId,
  }));

  const devicesById = new Map<string, LinkedTarget | ToolsTarget>();
  for (const host of onlineCloudComputers) {
    const linkState = input.links[host.environmentId];
    if (!linkState?.available) continue;
    const self = findLocalLinkedDevice(linkState.devices, input.localDevice);
    const ids = new Set<string>();
    const ambiguous = new Set<string>();
    for (const { id } of linkState.devices) {
      if (ids.has(id)) ambiguous.add(id);
      ids.add(id);
    }
    for (const device of linkState.devices) {
      const existing = devicesById.get(device.id);
      if (ambiguous.has(device.id) || existing?.kind === "device") continue;
      const target = linkedRemoteTarget(
        host.environmentId,
        device,
        device.id === self?.id,
        device.name,
        linkState.canPinDeviceFiles,
      );
      // Keep the preferred host within a tier, but prioritize a working screen.
      if (target && (!existing || target.kind === "device")) devicesById.set(device.id, target);
    }
  }

  const deviceTargets = [...devicesById.values()].toSorted(
    (left, right) =>
      Number(right.isLocal) - Number(left.isLocal) || compareDisplayNames(left.label, right.label),
  );

  return [...cloudTargets, ...deviceTargets];
}

/** Offline rows have no session action. A live report from any online host takes precedence. */
export type WakeTarget = {
  readonly kind: "wake";
  readonly key: string;
  readonly hostEnvironmentId: EnvironmentId;
  readonly device: PacLinkedDevice;
  readonly label: string;
  readonly os: PacLinkedDevice["os"];
  readonly slug: string;
};

export function offlineWakeTargets(
  targets: readonly PacRemotePickerTarget[],
  links: Readonly<Record<string, PacComputerLinkState | null>>,
  localId: string | undefined,
): WakeTarget[] {
  if (!isScreenTargetId(localId)) return [];
  const excluded = new Set([localId]);
  const candidates = new Map<string, WakeTarget>();
  for (const host of targets) {
    if (host.kind !== "cloud") continue;
    const state = links[host.environmentId];
    if (!state?.available) continue;
    const seen = new Set<string>();
    for (const device of state.devices) {
      if (!isScreenTargetId(device.id)) continue;
      if (device.online !== false || seen.has(device.id) || isMobileConnection(device)) {
        excluded.add(device.id);
      }
      seen.add(device.id);
      if (excluded.has(device.id) || candidates.has(device.id)) continue;
      candidates.set(device.id, {
        kind: "wake",
        key: encodeDeviceRemoteTarget(host.environmentId, device.id),
        hostEnvironmentId: host.environmentId,
        device,
        label: device.name,
        os: device.os,
        slug: device.slug,
      });
    }
  }
  return [...candidates.values()]
    .filter(({ device }) => !excluded.has(device.id))
    .toSorted((a, b) => compareDisplayNames(a.label, b.label));
}

/**
 * Picks which cloud computer should relay a linked device's screen: prefers the requested host when
 * it can reach the device, then falls back to another online host, then any cached link entry so
 * `DeviceScreen` can explain why the device is unavailable.
 */
export function resolveLinkedDeviceHost(input: {
  readonly deviceId: string;
  readonly preferredHostEnvironmentId: EnvironmentId;
  readonly computers: ReadonlyArray<PacComputer>;
  readonly links: Readonly<Record<string, PacComputerLinkState | null | undefined>>;
}): { readonly hostEnvironmentId: EnvironmentId; readonly device: PacLinkedDevice } | null {
  const onlineCloudIds = input.computers
    .filter((computer) => !computer.isLocal && computer.status === "online")
    .map((computer) => computer.environmentId);
  const onlineCandidates = onlineCloudIds.includes(input.preferredHostEnvironmentId)
    ? [
        input.preferredHostEnvironmentId,
        ...onlineCloudIds.filter((id) => id !== input.preferredHostEnvironmentId),
      ]
    : onlineCloudIds;

  for (const hostEnvironmentId of onlineCandidates) {
    const linkState = input.links[hostEnvironmentId];
    if (!linkState?.available) continue;
    const device = linkedDeviceByTarget(linkState.devices, input.deviceId);
    if (device && isConnectableLinkedDevice(device)) {
      return { hostEnvironmentId, device };
    }
  }

  const fallbackCandidates = onlineCandidates.includes(input.preferredHostEnvironmentId)
    ? onlineCandidates
    : [...onlineCandidates, input.preferredHostEnvironmentId];

  for (const hostEnvironmentId of fallbackCandidates) {
    const linkState = input.links[hostEnvironmentId];
    if (!linkState) continue;
    const device = linkedDeviceByTarget(linkState.devices, input.deviceId);
    if (device) {
      return { hostEnvironmentId, device };
    }
  }

  return null;
}
