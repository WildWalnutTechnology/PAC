import type { PacMobileDevice, PacMobileRegistration } from "@t3tools/pac-contracts";
import { isRecord } from "../util.ts";

export function mobileRegistration(data: unknown): PacMobileRegistration | null {
  if (
    !isRecord(data) ||
    typeof data.installationId !== "string" ||
    !/^[a-f0-9-]{36}$/u.test(data.installationId) ||
    (data.deviceId !== undefined &&
      (typeof data.deviceId !== "string" || !/^tnd_[a-f0-9]{24}$/u.test(data.deviceId))) ||
    (data.kind !== "phone" && data.kind !== "tablet") ||
    (data.os !== "Android" && data.os !== "iOS") ||
    typeof data.name !== "string" ||
    data.name.length > 100
  )
    return null;
  return {
    installationId: data.installationId,
    kind: data.kind,
    os: data.os,
    name: data.name.trim(),
    ...(data.deviceId ? { deviceId: data.deviceId } : {}),
  };
}

interface Visit {
  sessionId: string;
  proofKey: string | null;
  loginId: string | null;
  installationId: string | null;
  deviceId: string | null;
  kind: "phone" | "tablet";
  name: string | null;
  os: string | null;
  issuedAt: string;
  firstConnectedAt: string | null;
  lastConnectedAt: string | null;
}

interface Trust {
  key: string;
  proofKey: string;
  kind: "phone" | "tablet";
  name: string | null;
  os: string | null;
  approvedAt: string;
}

// Reuse a visit's display identity after a fresh sign-in. Only inactive visits can
// move between groups. A hint cannot extend the set of sessions an action affects.
function loginForVisit(rows: readonly Visit[], active: ReadonlyMap<string, unknown>) {
  const installs = new Map<string, string>();
  const live = new Set<string>();
  for (const row of rows) {
    if (!row.loginId) continue;
    if (active.has(row.sessionId)) live.add(row.loginId);
    if (row.installationId) installs.set(row.loginId, row.installationId);
  }
  const replacement = new Map<string, string | null>();
  const earliest = new Map<string, string>();
  for (const [id, installation] of installs) {
    if (!earliest.has(installation)) earliest.set(installation, id);
    if (live.has(id)) replacement.set(installation, replacement.has(installation) ? null : id);
  }
  return (login: string) => {
    const installation = installs.get(login);
    if (!installation || live.has(login)) return login;
    const successor = replacement.get(installation);
    return successor === undefined ? (earliest.get(installation) ?? login) : (successor ?? login);
  };
}

/** Never deduplicate by display name. A new session from the same installation supersedes
 * its history, but each active session remains independently addressable. */
export function mobileGroups(
  rows: readonly Visit[],
  active: ReadonlyMap<string, { connected: boolean; current: boolean }>,
  trusted: readonly Trust[] = [],
) {
  const ordered = [...rows].sort(
    (a, b) => a.issuedAt.localeCompare(b.issuedAt) || a.sessionId.localeCompare(b.sessionId),
  );
  const loginFor = loginForVisit(ordered, active);
  const trustedKeys = new Set(trusted.map((entry) => entry.proofKey));
  const groups = new Map<
    string,
    {
      device: PacMobileDevice;
      records: string[];
      proofKey: string | null;
      loginId: string | null;
    }
  >();
  for (const row of ordered) {
    const session = active.get(row.sessionId);
    if (!session && !row.lastConnectedAt && !(row.proofKey && trustedKeys.has(row.proofKey)))
      continue;
    const loginId = row.loginId && loginFor(row.loginId);
    // An installation hint must not combine different login or proof-key authorities.
    const id = row.proofKey
      ? "key:" + row.proofKey
      : loginId
        ? "login:" + loginId
        : row.installationId
          ? "install:" + row.installationId
          : "session:" + row.sessionId;
    let group = groups.get(id);
    if (!group) {
      group = {
        device: {
          key: row.sessionId,
          revokeMode: row.proofKey ? "device" : row.loginId ? "login" : "sessions",
          deviceId: null,
          kind: row.kind,
          name: null,
          os: null,
          firstAuthorizedAt: row.issuedAt,
          firstConnectedAt: null,
          lastConnectedAt: null,
          connected: false,
          current: false,
          sessionIds: [],
        },
        records: [],
        proofKey: row.proofKey,
        loginId,
      };
      groups.set(id, group);
    }
    group.records.push(row.sessionId);
    const device = group.device;
    device.deviceId = row.deviceId ?? device.deviceId;
    device.kind = row.kind;
    device.name = row.name ?? device.name;
    device.os = row.os ?? device.os;
    const first = row.firstConnectedAt;
    if (first && (!device.firstConnectedAt || first < device.firstConnectedAt))
      device.firstConnectedAt = first;
    if (row.lastConnectedAt && row.lastConnectedAt > (device.lastConnectedAt ?? "")) {
      device.lastConnectedAt = row.lastConnectedAt;
    }
    if (!session) continue;
    device.sessionIds.push(row.sessionId);
    device.connected ||= session.connected;
    device.current ||= session.current;
  }
  for (const trust of trusted) {
    const key = "key:" + trust.proofKey;
    const existing = groups.get(key);
    if (existing) {
      existing.device.key = trust.key;
      existing.device.trusted = true;
      existing.device.firstAuthorizedAt = trust.approvedAt;
      if (trust.name) existing.device.name = trust.name;
      continue;
    }
    groups.set(key, {
      proofKey: trust.proofKey,
      loginId: null,
      records: [],
      device: {
        key: trust.key,
        trusted: true,
        revokeMode: "device",
        deviceId: null,
        kind: trust.kind,
        os: trust.os,
        name: trust.name,
        firstAuthorizedAt: trust.approvedAt,
        firstConnectedAt: null,
        lastConnectedAt: null,
        connected: false,
        current: false,
        sessionIds: [],
      },
    });
  }
  return [...groups.values()].sort(
    (a, b) =>
      Number(b.device.connected) - Number(a.device.connected) ||
      (b.device.lastConnectedAt ?? b.device.firstAuthorizedAt).localeCompare(
        a.device.lastConnectedAt ?? a.device.firstAuthorizedAt,
      ),
  );
}
