import type { PacDeviceNode } from "@t3tools/pac-bridge";
import { isScreenTargetId, type PacLinkedDevice } from "@t3tools/pac-contracts";

import type { AccountDeviceLine } from "../connection/PacAccountDevices";
import {
  isMobileConnection,
  localDeviceIdentity,
  pacDeviceBlocker,
  type PacDeviceBlocker,
} from "../workspace/computerLink.logic";
import type { DeviceCard } from "./data.logic";
import { compareDisplayNames } from "../messages";

/** Access as seen by this cloud computer. A successful SSH device probe confirms "reachable". */
export type CloudReach = "reachable" | PacDeviceBlocker;

type LinkDevice = Pick<
  PacLinkedDevice,
  | "id"
  | "os"
  | "mobile"
  | "node"
  | "slug"
  | "name"
  | "hostname"
  | "online"
  | "controlEnabled"
  | "ready"
>;

export type UnifiedOtherDevice = {
  readonly key: string;
  readonly online: boolean;
  readonly reach: CloudReach | null;
  readonly title: string;
} & (
  | { readonly kind: "linked"; readonly device: LinkDevice; readonly accountLine: null }
  | {
      readonly kind: "hardware";
      readonly card: DeviceCard;
      readonly accountLine: AccountDeviceLine | null;
    }
  | { readonly kind: "account"; readonly accountLine: AccountDeviceLine }
);

export interface UnifiedHardwareList {
  /** Hardware lending card matched to this physical device, if it is also registered with NODES. */
  readonly localHardwareCard: DeviceCard | null;
  /** What this cloud computer says about this device; null when unknown (not loaded or not listed). */
  readonly localReach: CloudReach | null;
  /** All other devices from NODES, the account and the selected cloud computer, deduplicated. */
  readonly others: ReadonlyArray<UnifiedOtherDevice>;
  /** Total devices shown in the unified list (including this device when present). */
  readonly totalCount: number;
  /** Online devices count across this device and others. */
  readonly onlineCount: number;
}

/** Joins a board card to the current cloud computer's authorized device registrations. */
export function linkedScreenDevice(
  item: UnifiedOtherDevice,
  accountLines: readonly AccountDeviceLine[],
  linkedDevices: readonly PacLinkedDevice[],
): PacLinkedDevice | null {
  const accountId = item.accountLine?.device.deviceId;
  const id =
    item.kind === "hardware" ? item.card.id : item.kind === "linked" ? item.device.id : accountId;
  // Never choose a remote screen by display name.
  if (!id || (item.accountLine && accountId !== id)) return null;
  if (accountLines.filter((line) => line.device.deviceId === id).length > 1) return null;
  const matches = linkedDevices.filter((device) => device.id === id);
  return matches.length === 1 ? matches[0]! : null;
}

const norm = (value: string | null | undefined): string => (value ?? "").trim().toLowerCase();

/** The cloud computer's view of the device known by any of `names`; null when it does not list it. */
export function cloudReachFor(
  linkDevices: ReadonlyArray<LinkDevice> | null,
  names: ReadonlyArray<string | null | undefined>,
  deviceId?: string,
): CloudReach | null {
  const device = matchLink(linkDevices ?? [], names, deviceId);
  return device ? deviceReach(device) : null;
}

function matchLink(
  linkDevices: ReadonlyArray<LinkDevice>,
  names: ReadonlyArray<string | null | undefined>,
  deviceId?: string,
) {
  const wanted = new Set(names.map(norm).filter((name) => name !== ""));
  const matches = linkDevices.filter((entry) =>
    deviceId
      ? entry.id === deviceId
      : [entry.hostname, entry.name, entry.slug].some((name) => wanted.has(norm(name))),
  );
  return matches.length === 1 ? matches[0] : undefined;
}

function deviceReach(device: LinkDevice): CloudReach | null {
  // A peer may still be advertised after SSH stopped working. Only a fresh device reply confirms access.
  return pacDeviceBlocker(device) ?? (device.node ? "reachable" : null);
}

function matchesLocalDevice(
  localNode: Pick<PacDeviceNode, "hostname" | "address" | "deviceId"> | null,
  names: ReadonlyArray<string | null | undefined>,
  deviceId?: string,
  address?: string | null,
): boolean {
  if (localNode === null) return false;
  if (localNode.deviceId && deviceId) return localNode.deviceId === deviceId;
  if (localNode.address && address) return localNode.address === address;
  const host = norm(localNode.hostname);
  if (host === "") return false;
  return names.some((candidate) => norm(candidate) === host);
}

// Keep the board's click targets in place as reachability changes. The account
// cards are already visible when the hardware-only devices arrive.
function boardOrder(a: UnifiedOtherDevice, b: UnifiedOtherDevice) {
  return (
    Number(a.accountLine === null) - Number(b.accountLine === null) ||
    compareDisplayNames(a.accountLine?.title ?? a.title, b.accountLine?.title ?? b.title) ||
    (a.accountLine?.key ?? a.key).localeCompare(b.accountLine?.key ?? b.key)
  );
}

/**
 * Merges this device, hardware cards, account peers and cloud registrations into one
 * deduplicated list so every hardware device appears once. When the cloud computer's link state is
 * known it decides "online", so this page and the workspace pickers never disagree.
 */
export function buildUnifiedHardwareList(input: {
  readonly localNode: Pick<PacDeviceNode, "state" | "hostname" | "address" | "deviceId"> | null;
  readonly hardwareCards: ReadonlyArray<DeviceCard>;
  readonly accountLines: ReadonlyArray<AccountDeviceLine>;
  readonly order?: "board" | "online";
  /** The cloud computer's linked devices; null while its link state is unknown. */
  readonly linkDevices?: ReadonlyArray<LinkDevice> | null;
  /** The lighter registration read can populate cards while the device checks are still running. */
  readonly registrations?: ReadonlyArray<LinkDevice>;
}): UnifiedHardwareList {
  const { hardwareCards, linkDevices } = input;
  const links = linkDevices ?? input.registrations ?? [];
  const mobileIds = new Set(links.filter(isMobileConnection).map((device) => device.id));
  for (const { device } of input.accountLines) {
    if (device.deviceId && isMobileConnection(device)) mobileIds.add(device.deviceId);
  }
  const accountLines = input.accountLines.filter(({ device }) =>
    device.deviceId ? !mobileIds.has(device.deviceId) : !isMobileConnection(device),
  );
  const registrations = links.filter((device) => !mobileIds.has(device.id));
  const local = localDeviceIdentity(input.localNode);
  const localNode = local ? { ...local, address: input.localNode?.address ?? null } : null;
  const accountIds = new Set<string>();
  const ambiguousIds = new Set<string>();
  for (const { device } of accountLines) {
    if (!device.deviceId) continue;
    if (accountIds.has(device.deviceId)) ambiguousIds.add(device.deviceId);
    accountIds.add(device.deviceId);
  }
  // Retain focus and open settings as long as the same registration is unambiguous.
  const cardKey = (id: string | undefined, fallback: string) =>
    isScreenTargetId(id) && !ambiguousIds.has(id) ? `link:${id}` : fallback;
  const represented = new Set<string>();
  const takeLink = (device: LinkDevice | undefined) => {
    if (!device) return null;
    represented.add(device.id);
    return linkDevices && !ambiguousIds.has(device.id) ? deviceReach(device) : null;
  };
  const localPeers = registrations.filter((entry) =>
    localNode?.deviceId
      ? entry.id === localNode.deviceId
      : localNode?.hostname && norm(entry.hostname) === norm(localNode.hostname),
  );
  const localReach = takeLink(localPeers.length === 1 ? localPeers[0] : undefined);
  // A name-only peer cannot open a registered screen. Keep that registration
  // available as its own card instead of lending its status to the peer.
  const legacyLinks = registrations.filter((device) => !isScreenTargetId(device.id));

  let localHardwareCard: DeviceCard | null = null;
  const remainingCards: DeviceCard[] = [];
  for (const card of hardwareCards) {
    if (isMobileConnection(card) || mobileIds.has(card.id)) continue;
    if (
      localHardwareCard === null &&
      matchesLocalDevice(
        localNode,
        [card.name, card.id],
        isScreenTargetId(card.id) ? card.id : undefined,
      )
    ) {
      localHardwareCard = card;
    } else {
      remainingCards.push(card);
    }
  }

  const remainingAccount = accountLines.filter(
    (line) =>
      !matchesLocalDevice(
        localNode,
        [line.title, line.device.hostname, line.device.name],
        line.device.deviceId,
        line.device.address,
      ),
  );

  const matchedAccountKeys = new Set<string>();
  const merged: UnifiedOtherDevice[] = remainingCards.map((card) => {
    const name = norm(card.name);
    const hardwareId = isScreenTargetId(card.id) ? card.id : undefined;
    const candidates = remainingAccount.filter((line) => {
      if (matchedAccountKeys.has(line.key)) return false;
      if (hardwareId || line.device.deviceId) return hardwareId === line.device.deviceId;
      return norm(line.title) === name || norm(line.device.hostname) === name;
    });
    const matched = candidates.length === 1 ? candidates[0]! : null;
    if (matched !== null) matchedAccountKeys.add(matched.key);
    const reach = takeLink(
      matchLink(
        hardwareId ? registrations : legacyLinks,
        [card.name, card.id, matched?.device.hostname, matched?.device.name],
        hardwareId,
      ),
    );
    const online = reach === "reachable";
    return {
      kind: "hardware",
      key: cardKey(hardwareId, `hw:${card.id}`),
      online,
      reach,
      title: card.name,
      card,
      accountLine: matched,
    };
  });

  for (const line of remainingAccount) {
    if (matchedAccountKeys.has(line.key)) continue;
    const reach = takeLink(
      matchLink(
        line.device.deviceId ? registrations : legacyLinks,
        [line.title, line.device.hostname, line.device.name],
        line.device.deviceId,
      ),
    );
    merged.push({
      kind: "account",
      key: cardKey(line.device.deviceId, `acct:${line.key}`),
      online: reach === "reachable",
      reach,
      title: line.title,
      accountLine: line,
    });
  }

  const titles = new Set(merged.map((item) => norm(item.title)));
  for (const device of registrations) {
    if (represented.has(device.id) || !isScreenTargetId(device.id)) continue;
    if (registrations.filter((entry) => entry.id === device.id).length !== 1) continue;
    const reach = linkDevices ? deviceReach(device) : null;
    const title =
      [device.name, device.hostname, device.slug].find(
        (candidate) => !titles.has(norm(candidate)),
      ) ?? `${device.name} (${device.slug})`;
    titles.add(norm(title));
    merged.push({
      kind: "linked",
      key: `link:${device.id}`,
      title,
      online: reach === "reachable",
      reach,
      device,
      accountLine: null,
    });
  }

  merged.sort(
    input.order === "board"
      ? boardOrder
      : (a, b) =>
          Number(b.online) - Number(a.online) ||
          Number(b.kind === "hardware") - Number(a.kind === "hardware") ||
          compareDisplayNames(a.title, b.title),
  );

  const hasLocal = input.localNode !== null;
  const localOnline = input.localNode?.state === "connected" && localReach === "reachable" ? 1 : 0;
  return {
    localHardwareCard,
    localReach,
    others: merged,
    totalCount: (hasLocal ? 1 : 0) + merged.length,
    onlineCount: localOnline + merged.filter((item) => item.online).length,
  };
}
