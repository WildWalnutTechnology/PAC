import type { PacAccountDevice } from "@t3tools/pac-bridge";
import { compareDisplayNames } from "../messages";

export interface AccountDeviceRow {
  /** Unique in the list even when devices share a name. */
  readonly key: string;
  readonly device: PacAccountDevice;
  readonly title: string;
  /** What tells this device from one of the same name: its network name and address. */
  readonly identity: ReadonlyArray<string>;
  /** Only an offline device the account knows can be removed. */
  readonly removable: boolean;
}

const seenAt = (device: PacAccountDevice): number => {
  const at = device.lastSeen === null ? Number.NaN : Date.parse(device.lastSeen);
  return Number.isNaN(at) ? Number.NEGATIVE_INFINITY : at;
};

/** Online devices first, then the ones seen most recently; ties in name and address order. */
export function accountDeviceRows(
  devices: ReadonlyArray<PacAccountDevice>,
): ReadonlyArray<AccountDeviceRow> {
  const sorted = devices.toSorted(
    (a, b) =>
      Number(b.online) - Number(a.online) ||
      (seenAt(a) === seenAt(b) ? 0 : seenAt(b) > seenAt(a) ? 1 : -1) ||
      compareDisplayNames(a.name ?? a.hostname, b.name ?? b.hostname) ||
      (a.address ?? "").localeCompare(b.address ?? "", undefined, { numeric: true }),
  );
  const used = new Set<string>();
  return sorted.map((device, index) => {
    const wanted = device.nodeId ?? device.address ?? device.hostname;
    const key = used.has(wanted) ? `${wanted}#${index}` : wanted;
    used.add(key);
    const title = device.name ?? device.hostname;
    return {
      key,
      device,
      title,
      identity: [device.hostname === title ? null : device.hostname, device.address].filter(
        (part): part is string => part !== null,
      ),
      // A device with the App signs out there; one installed without it is removed from here.
      removable: (!device.online || device.headless === true) && device.nodeId !== null,
    };
  });
}

/** How long ago a device was last seen, in the largest unit that fits; null when unknown. */
export function lastSeenAgo(
  lastSeen: string | null,
  nowMs: number,
): { readonly value: number; readonly unit: "minute" | "hour" | "day" | "month" | "year" } | null {
  const at = lastSeen === null ? Number.NaN : Date.parse(lastSeen);
  if (Number.isNaN(at)) return null;
  const minutes = Math.max(0, Math.floor((nowMs - at) / 60_000));
  if (minutes < 60) return { value: minutes, unit: "minute" };
  if (minutes < 24 * 60) return { value: Math.floor(minutes / 60), unit: "hour" };
  const days = Math.floor(minutes / (24 * 60));
  if (days < 30) return { value: days, unit: "day" };
  if (days < 365) return { value: Math.floor(days / 30), unit: "month" };
  return { value: Math.floor(days / 365), unit: "year" };
}
