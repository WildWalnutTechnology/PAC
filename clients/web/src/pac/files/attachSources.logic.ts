import type { FileDeviceRoot, FileEntry, PacComputerLinkState } from "@t3tools/pac-contracts";

import { buildPacWorkDevices, type LocalDeviceIdentity } from "../workspace/computerLink.logic";

/** Where a file for a workspace message can come from, besides this device's own picker. */
export type PacAttachSource =
  | { readonly kind: "cloud"; readonly name: string }
  | {
      readonly kind: "device";
      readonly slug: string;
      readonly name: string;
      readonly os: string;
    };

/** Any connected device or computer the Files page can upload from, besides this device itself. */
export type PacFilesUploadSource =
  | {
      readonly kind: "linked-device";
      readonly key: string;
      readonly slug: string;
      readonly name: string;
      readonly os: string;
    }
  | {
      readonly kind: "relay-device";
      readonly key: string;
      readonly hostEnvironmentId: string;
      readonly slug: string;
      readonly name: string;
      readonly os: string;
    }
  | {
      readonly kind: "nodes-device";
      readonly key: string;
      readonly deviceId: string;
      readonly name: string;
      readonly os: string | null;
    }
  | {
      readonly kind: "computer";
      readonly key: string;
      readonly environmentId: string;
      readonly name: string;
      readonly os: string | null;
    };

export function pacFilesUploadSources(input: {
  readonly currentEnvironmentId: string | null;
  readonly computers: ReadonlyArray<{
    readonly environmentId: string;
    readonly label: string;
    readonly isLocal: boolean;
    readonly status: string;
    readonly os?: string | null;
  }>;
  readonly links: Readonly<
    Record<string, Pick<PacComputerLinkState, "devices"> | null | undefined>
  >;
  readonly localDevice: LocalDeviceIdentity | null;
  readonly nodeDevices?: ReadonlyArray<FileDeviceRoot> | undefined;
}): PacFilesUploadSource[] {
  const sources: PacFilesUploadSource[] = [];
  const seenSlugs = new Set<string>();
  const seenIds = new Set<string>();
  const seenNames = new Set<string>();
  const norm = (value: string | null | undefined) => (value ?? "").trim().toLowerCase();
  const localHost = norm(input.localDevice?.hostname);

  if (input.currentEnvironmentId !== null) {
    for (const device of buildPacWorkDevices(
      input.links[input.currentEnvironmentId],
      input.localDevice,
    )) {
      seenSlugs.add(device.slug);
      if (device.id) seenIds.add(device.id);
      seenNames.add(norm(device.name));
      if (!device.isLocal && device.blocker === null) {
        sources.push({
          kind: "linked-device",
          key: `device:${device.slug}`,
          slug: device.slug,
          name: device.name,
          os: device.os,
        });
      }
    }
  }

  for (const host of input.computers) {
    if (host.status !== "online" || host.environmentId === input.currentEnvironmentId) continue;
    for (const device of buildPacWorkDevices(input.links[host.environmentId], input.localDevice)) {
      if (seenSlugs.has(device.slug)) continue;
      if (!device.isLocal && device.blocker === null) {
        seenSlugs.add(device.slug);
        if (device.id) seenIds.add(device.id);
        seenNames.add(norm(device.name));
        sources.push({
          kind: "relay-device",
          key: `relay:${host.environmentId}:${device.slug}`,
          hostEnvironmentId: host.environmentId,
          slug: device.slug,
          name: device.name,
          os: device.os,
        });
      }
    }
  }

  for (const node of input.nodeDevices ?? []) {
    if (!node.online) continue;
    const nodeName = norm(node.name);
    const isLocalNode =
      (input.localDevice?.deviceId !== undefined && input.localDevice.deviceId === node.deviceId) ||
      (localHost !== "" && (nodeName === localHost || norm(node.deviceId) === localHost));
    if (isLocalNode || seenIds.has(node.deviceId) || (nodeName !== "" && seenNames.has(nodeName))) {
      continue;
    }
    seenIds.add(node.deviceId);
    if (nodeName !== "") seenNames.add(nodeName);
    sources.push({
      kind: "nodes-device",
      key: `nodes:${node.deviceId}`,
      deviceId: node.deviceId,
      name: node.name,
      os: null,
    });
  }

  for (const other of input.computers) {
    if (
      other.environmentId === input.currentEnvironmentId ||
      other.status !== "online" ||
      other.isLocal
    ) {
      continue;
    }
    sources.push({
      kind: "computer",
      key: `computer:${other.environmentId}`,
      environmentId: other.environmentId,
      name: other.label,
      os: other.os ?? null,
    });
  }

  return sources;
}

interface DeviceLike {
  readonly slug: string;
  readonly name: string;
  readonly os: string;
  readonly isLocal: boolean;
  readonly blocker: string | null;
}

/** The system picker already covers this device, including a server running locally. */
export function pacAttachSources(
  cloudName: string | null,
  devices: ReadonlyArray<DeviceLike>,
): PacAttachSource[] {
  const others = devices.filter((device) => !device.isLocal && device.blocker === null);
  const sources: PacAttachSource[] = others.map(({ slug, name, os }) => ({
    kind: "device",
    slug,
    name,
    os,
  }));
  if (cloudName !== null) sources.unshift({ kind: "cloud", name: cloudName });
  return sources;
}

/** A folder's entries as the picker lists them: folders first, then files, hidden ones left out. */
export function pickerEntries<T extends Pick<FileEntry, "name" | "type">>(
  entries: ReadonlyArray<T>,
): T[] {
  const shown = entries.filter((entry) => !entry.name.startsWith("."));
  return [
    ...shown.filter((entry) => entry.type === "dir"),
    ...shown.filter((entry) => entry.type === "file"),
  ];
}

/** The folder above a home-relative one; null at home. */
export function cloudParent(path: string): string | null {
  if (path === "") return null;
  const at = path.lastIndexOf("/");
  return at < 0 ? "" : path.slice(0, at);
}
