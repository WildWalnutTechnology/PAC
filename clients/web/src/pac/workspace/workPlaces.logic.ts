import type { PacComputerLinkState } from "@t3tools/pac-contracts";

import {
  buildPacWorkDevices,
  type LocalDeviceIdentity,
  type PacWorkDevice,
} from "./computerLink.logic";
import type { PacComputer } from "./computers.logic";
import { compareDisplayNames } from "../messages";

/**
 * Every computer the account can work on, as one list: the cloud computers (and this machine when
 * it runs its own server) and the account's devices. Sessions always run on a cloud computer; a
 * device is worked on over ssh by the Agent of one of the cloud computers that can reach it, its
 * `hosts`. The list does not make the user pick that cloud computer first.
 */
export type PacWorkPlace =
  | {
      readonly kind: "computer";
      readonly key: string;
      readonly computer: PacComputer;
      readonly available: boolean;
    }
  | {
      readonly kind: "device";
      readonly key: string;
      readonly device: PacWorkDevice;
      /** Online cloud computers whose Agent can reach the device now, best first. */
      readonly hosts: ReadonlyArray<PacComputer>;
      readonly available: boolean;
    };

export const pacPlaceKeyForComputer = (environmentId: string) => `env:${environmentId}`;
export const pacPlaceKeyForDevice = (slug: string) => `dev:${slug}`;

/** True when `place` is the machine this App runs on (local server or local linked device). */
export const isLocalPacWorkPlace = (place: PacWorkPlace | null | undefined): boolean =>
  place == null ? false : place.kind === "computer" ? place.computer.isLocal : place.device.isLocal;

type DeviceLinks = Readonly<Record<string, Pick<PacComputerLinkState, "devices"> | null>>;

/** This machine first, then what can take work now (computers before devices), then by name. */
export function buildPacWorkPlaces(input: {
  readonly computers: ReadonlyArray<PacComputer>;
  readonly links: DeviceLinks;
  /** Live SSH probes, kept separately from cached device/project inventory. */
  readonly verifiedLinks: DeviceLinks;
  readonly localDevice: LocalDeviceIdentity | null;
}): PacWorkPlace[] {
  const places: PacWorkPlace[] = input.computers.map((computer) => ({
    kind: "computer",
    key: pacPlaceKeyForComputer(computer.environmentId),
    computer,
    available: computer.status === "online",
  }));
  const hasLocalComputer = input.computers.some((computer) => computer.isLocal);

  // The same device is listed by every cloud computer that knows it; keep one row per device.
  const bySlug = new Map<string, { device: PacWorkDevice; hosts: PacComputer[] }>();
  for (const computer of input.computers) {
    if (computer.status !== "online") continue;
    const verified = input.verifiedLinks[computer.environmentId];
    for (const device of buildPacWorkDevices(
      verified ?? input.links[computer.environmentId],
      input.localDevice,
    )) {
      // This machine already is a row of its own when it runs its own server.
      if (device.isLocal && hasLocalComputer) continue;
      const reachable = verified != null && device.blocker === null && device.node != null;
      const entry = bySlug.get(device.slug);
      if (entry === undefined) {
        bySlug.set(device.slug, { device, hosts: reachable ? [computer] : [] });
        continue;
      }
      if (reachable) {
        entry.hosts.push(computer);
        // Show the state of a cloud computer that can reach it, not one that cannot.
        entry.device = device;
      } else if (entry.hosts.length === 0 && device.blocker === null) {
        entry.device = device;
      }
    }
  }
  for (const { device, hosts } of bySlug.values()) {
    places.push({
      kind: "device",
      key: pacPlaceKeyForDevice(device.slug),
      device,
      hosts,
      available: device.blocker === null && hosts.length > 0,
    });
  }

  const isLocal = (place: PacWorkPlace) =>
    place.kind === "computer" ? place.computer.isLocal : place.device.isLocal;
  const name = (place: PacWorkPlace) =>
    place.kind === "computer" ? place.computer.label : place.device.name;
  const rank = (place: PacWorkPlace) =>
    (isLocal(place) ? 0 : 4) + (place.available ? 0 : 2) + (place.kind === "computer" ? 0 : 1);
  return places.toSorted(
    (left, right) => rank(left) - rank(right) || compareDisplayNames(name(left), name(right)),
  );
}

/**
 * Keep an explicit device or destination selected if it loses SSH, so a path cannot move to a different computer.
 * `preferredDeviceSlug` wins over `preferredEnvironmentId` (the caller opened the dialog from a device).
 */
export function defaultPacWorkPlaceKey(
  places: ReadonlyArray<PacWorkPlace>,
  picked: string | null,
  preferred: { readonly environmentId: string | null; readonly deviceSlug: string | null },
): string | null {
  const requested =
    picked ??
    (preferred.deviceSlug
      ? pacPlaceKeyForDevice(preferred.deviceSlug)
      : preferred.environmentId && pacPlaceKeyForComputer(preferred.environmentId));
  if (requested) return places.find((place) => place.key === requested)?.key ?? null;
  return places.find((place) => place.available)?.key ?? null;
}

/** The cloud computer that does the work for a device: the one picked, else the preferred, else the first. */
export function pacDeviceHost(
  place: Extract<PacWorkPlace, { kind: "device" }>,
  picked: string | null,
  preferred: string | null,
): PacComputer | null {
  return (
    place.hosts.find((host) => host.environmentId === picked) ??
    place.hosts.find((host) => host.environmentId === preferred) ??
    place.hosts[0] ??
    null
  );
}
