/**
 * Capability catalog (ARCHITECTURE 02 · 2.7, 2.11, 2.14): which grants key a
 * cap belongs to, what the device's grants mirror offers, exclusive
 * resources, and the device selection rules (hard filters, then ranking).
 * Pure functions — NodeService feeds them its live state.
 */
import type { DeviceRouting, DeviceSelection, DeviceStatus } from "@t3tools/pac-contracts";

/** cap -> grants key (same table as pac-node/internal/grants). */
export const CAP_KEYS: Record<string, string> = {
  "system.info": "system",
  "gpu.status": "gpu",
  exec: "exec",
  "exec.stream": "exec",
  "terminal.open": "exec",
  "sync.push": "exec",
  "sync.pull": "exec",
  "file.list": "files",
  "file.read": "files",
  "file.write": "files",
  "camera.capture": "camera",
  "mic.record": "mic",
  "screen.snapshot": "screen",
  "forward.open": "forward",
  "clipboard.read": "clipboard",
  "clipboard.write": "clipboard",
  notify: "notify",
  open_url: "open_url",
};

/** Toggle keys shown on the settings card, in display order. */
export const GRANT_KEYS = [
  "camera",
  "mic",
  "screen",
  "gpu",
  "exec",
  "terminal",
  "files",
  "forward",
  "clipboard",
  "notify",
  "open_url",
  "system",
] as const;

/** Caps that only exist from protocol 2 on (older pac-node never offers them). */
export const PROTOCOL2_CAPS = new Set([
  "exec.stream",
  "terminal.open",
  "sync.push",
  "sync.pull",
  "mic.record",
  "screen.snapshot",
  "forward.open",
  "open_url",
]);

/** Exclusive resource a cap needs a lease for (2.6 租约). `needs` adds gpu for pac run --need gpu. */
export function leaseResource(cap: string, needs: readonly string[] = []): string | undefined {
  if (cap.startsWith("camera.")) return "camera";
  if (cap.startsWith("screen.")) return "screen";
  if (cap.startsWith("mic.")) return "mic";
  if (cap === "gpu.exclusive") return "gpu";
  if ((cap === "exec" || cap === "exec.stream") && needs.includes("gpu")) return "gpu";
  return undefined;
}

export interface GrantsMirror {
  version?: number;
  paused?: boolean;
  grants?: Record<string, unknown>;
  role_note?: string;
  roleNote?: string;
  routing?: { accepts?: unknown; preference?: unknown; only_when_idle?: unknown };
  by_bot?: Record<string, unknown>;
}

export function parseGrants(json: string | undefined): GrantsMirror | undefined {
  if (!json) return undefined;
  try {
    const value: unknown = JSON.parse(json);
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as GrantsMirror)
      : undefined;
  } catch {
    return undefined;
  }
}

const entry = (
  grants: Record<string, unknown>,
  key: string,
): Record<string, unknown> | undefined => {
  const value = grants[key] ?? (key === "files" ? grants.file : undefined);
  if (value === true) return { allow: true };
  return value && typeof value === "object" ? (value as Record<string, unknown>) : undefined;
};

/** Whether the grants mirror allows a cap (paused => nothing). Mirrors grants.Allowed in pac-node. */
export function mirrorAllows(mirror: GrantsMirror, cap: string): boolean {
  if (mirror.paused) return false;
  const grants = mirror.grants;
  if (!grants || typeof grants !== "object") return false;
  const key = CAP_KEYS[cap] ?? cap.split(".")[0] ?? cap;
  const e = entry(grants, key);
  if (!e) return false;
  const roots = Array.isArray(e.roots) ? (e.roots as { mode?: unknown }[]) : [];
  switch (key) {
    case "files":
      if (cap === "file.write")
        return (e.allow === true || roots.length > 0) && roots.some((r) => r.mode === "rw");
      return e.allow === true || roots.length > 0;
    case "exec":
      if (cap === "terminal.open") return e.allow === true && e.terminal === true;
      return e.allow === true;
    case "forward":
      return e.allow === true && Array.isArray(e.ports) && e.ports.length > 0;
    case "clipboard":
      return cap === "clipboard.write" ? e.allow === true && e.write === true : e.allow === true;
    default:
      return e.allow === true;
  }
}

export function mirrorAllowsPort(mirror: GrantsMirror | undefined, port: number): boolean {
  if (!mirror?.grants || !mirrorAllows(mirror, "forward.open")) return false;
  const ports = entry(mirror.grants, "forward")?.ports;
  return Array.isArray(ports) && ports.includes(port);
}

/** Toggle state per grants key, for the settings card. */
export function mirrorToggles(mirror: GrantsMirror | undefined): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  const grants = mirror?.grants ?? {};
  for (const key of GRANT_KEYS) {
    if (key === "terminal") {
      out[key] = entry(grants, "exec")?.terminal === true;
      continue;
    }
    const e = entry(grants, key);
    out[key] =
      e?.allow === true ||
      (key === "files" && Array.isArray(e?.roots) && (e.roots as unknown[]).length > 0);
  }
  return out;
}

export function mirrorRouting(mirror: GrantsMirror | undefined): DeviceRouting | undefined {
  const r = mirror?.routing;
  if (!r || typeof r !== "object") return undefined;
  const preference =
    r.preference === "prefer" ||
    r.preference === "normal" ||
    r.preference === "rarely" ||
    r.preference === "manual"
      ? r.preference
      : undefined;
  return {
    ...(Array.isArray(r.accepts)
      ? { accepts: r.accepts.filter((a): a is string => typeof a === "string") }
      : {}),
    ...(preference ? { preference } : {}),
    ...(r.only_when_idle === true ? { onlyWhenIdle: true } : {}),
  };
}

/** Filters the caps from Hello by the device's grants mirror. Old pac-node (protocol 1) cannot offer protocol-2 caps. */
export function offeredCaps(
  helloCaps: string[],
  grantsJson: string | undefined,
  protocol = 2,
): { caps: string[]; roleNote?: string } {
  const parsed = parseGrants(grantsJson);
  const roleNoteValue = parsed?.role_note ?? parsed?.roleNote;
  const roleNote =
    typeof roleNoteValue === "string" && roleNoteValue.trim() ? roleNoteValue.trim() : undefined;
  let unique = [...new Set(helloCaps.filter((cap) => typeof cap === "string" && cap.length > 0))];
  if (protocol < 2) unique = unique.filter((cap) => !PROTOCOL2_CAPS.has(cap));
  // Without a structured grants map the device's own (already filtered) list stands.
  if (!parsed?.grants || typeof parsed.grants !== "object" || Array.isArray(parsed.grants)) {
    return { caps: parsed?.paused ? [] : unique, ...(roleNote ? { roleNote } : {}) };
  }
  return {
    caps: unique.filter((cap) => mirrorAllows(parsed, cap)),
    ...(roleNote ? { roleNote } : {}),
  };
}

/** Need words -> caps (2.11「需要什么能力」). Unknown words are taken as cap names. */
export const NEED_CAPS: Record<string, string[]> = {
  gpu: ["gpu.status"],
  camera: ["camera.capture"],
  mic: ["mic.record"],
  screen: ["screen.snapshot"],
  exec: ["exec"],
  run: ["exec.stream", "sync.push", "sync.pull"],
  terminal: ["terminal.open"],
  files: ["file.read"],
  forward: ["forward.open"],
  clipboard: ["clipboard.read"],
  notify: ["notify"],
};

export function capsForNeed(need: readonly string[]): string[] {
  const out = new Set<string>();
  for (const word of need) for (const cap of NEED_CAPS[word] ?? [word]) out.add(cap);
  return [...out];
}

/** What the selector needs to know about a device. */
export interface CatalogDevice {
  deviceId: string;
  name: string;
  online: boolean;
  caps: string[];
  status: DeviceStatus;
  routing?: DeviceRouting;
  userActive?: boolean;
  cpu?: number;
  path?: string;
  activeCalls: number;
  queued: number;
}

const PREFERENCE_SCORE = { prefer: 30, normal: 20, rarely: 5, manual: 0 } as const;
const PATH_SCORE: Record<string, number> = { direct: 6, relay: 3, gateway: 2, unknown: 1 };

/**
 * 2.11 活怎么派：hard filters first (online, not paused, offers every needed cap, not excluded by its
 * accepts list, not manual-only unless named, not "only when idle" while you use it), then ranking
 * (named, data device, preference, load / queue, network path). A named device that fails a filter
 * is reported as excluded — never silently replaced by another one.
 */
export function selectDevices(
  devices: CatalogDevice[],
  need: readonly string[],
  options: { named?: string; dataDevice?: string } = {},
): DeviceSelection {
  const wanted = capsForNeed(need);
  const matches = (d: CatalogDevice, idOrName?: string) =>
    idOrName !== undefined &&
    (d.deviceId === idOrName || d.name.toLowerCase() === idOrName.toLowerCase());
  const pool = options.named ? devices.filter((d) => matches(d, options.named)) : devices;
  const selection: DeviceSelection = { candidates: [], excluded: [] };
  for (const d of pool) {
    const named = matches(d, options.named);
    const exclude = (reason: string) =>
      selection.excluded.push({ deviceId: d.deviceId, name: d.name, reason });
    if (!d.online) {
      exclude("不在线");
      continue;
    }
    if (d.status === "paused") {
      exclude("暂停借出");
      continue;
    }
    const missing = wanted.filter((cap) => !d.caps.includes(cap));
    if (missing.length > 0) {
      exclude(`没有借出 ${missing.join("、")}`);
      continue;
    }
    const accepts = d.routing?.accepts ?? [];
    const refused =
      accepts.length > 0
        ? need.filter((w) => w in NEED_CAPS && w !== "exec" && w !== "run" && !accepts.includes(w))
        : [];
    if (refused.length > 0) {
      exclude(`接单范围不含 ${refused.join("、")}`);
      continue;
    }
    if (d.routing?.preference === "manual" && !named) {
      exclude("仅手动指定");
      continue;
    }
    if (d.routing?.onlyWhenIdle && d.userActive) {
      exclude("只在你不用这台电脑时接单，现在有人在用");
      continue;
    }
    const reasons: string[] = [];
    let score = 0;
    if (named) {
      score += 1000;
      reasons.push("点名");
    }
    if (matches(d, options.dataDevice)) {
      score += 500;
      reasons.push("数据在这台设备上");
    }
    const pref = d.routing?.preference ?? "normal";
    score += PREFERENCE_SCORE[pref];
    if (pref !== "normal") reasons.push(`偏好：${pref}`);
    score -= d.activeCalls * 4 + d.queued * 6;
    if (d.activeCalls + d.queued > 0) reasons.push(`排队 ${d.activeCalls + d.queued}`);
    if (typeof d.cpu === "number") score -= d.cpu / 20;
    score += PATH_SCORE[d.path ?? "unknown"] ?? 1;
    if (d.path && d.path !== "direct") reasons.push(`网络：${d.path}`);
    selection.candidates.push({
      deviceId: d.deviceId,
      name: d.name,
      score: Math.round(score * 10) / 10,
      reasons,
    });
  }
  selection.candidates.sort((a, b) => b.score - a.score);
  return selection;
}

/** Ops whose effect only removes access: the cloud applies them to its mirror at once (2.8 rule 2). */
export function isNarrowingOp(op: { op: string; value?: unknown }): boolean {
  return op.op === "deny" || op.op === "remove-port" || (op.op === "pause" && op.value !== false);
}

/**
 * Applies narrowing ops to a grants mirror (what the cloud enforces while the
 * device has not yet confirmed the change). Widening ops are ignored here.
 */
export function applyOpsToMirror(
  mirror: GrantsMirror,
  ops: readonly { op: string; cap?: string; value?: unknown; port?: number }[],
): GrantsMirror {
  const next = JSON.parse(JSON.stringify(mirror ?? {})) as GrantsMirror;
  const grants = (next.grants ??= {});
  const obj = (key: string): Record<string, unknown> => {
    const current = grants[key];
    const value: Record<string, unknown> =
      current && typeof current === "object" ? (current as Record<string, unknown>) : {};
    grants[key] = value;
    return value;
  };
  for (const op of ops) {
    if (!isNarrowingOp(op)) continue;
    if (op.op === "pause") next.paused = true;
    else if (op.op === "remove-port") {
      const fw = obj("forward");
      fw.ports = Array.isArray(fw.ports) ? fw.ports.filter((p) => p !== op.port) : [];
    } else if (op.op === "deny" && op.cap) {
      const cap = op.cap;
      if (cap === "terminal" || cap === "terminal.open") obj("exec").terminal = false;
      else if (cap === "file.write") {
        const files = obj("files");
        if (Array.isArray(files.roots))
          files.roots = files.roots.map((r) => ({ ...(r as object), mode: "ro" }));
      } else if (cap === "clipboard.write") obj("clipboard").write = false;
      else if (cap === "exec.gateway" || cap === "gateway") obj("exec").gateway = false;
      else {
        const key = CAP_KEYS[cap] ?? cap;
        const e = obj(key);
        e.allow = false;
        if (key === "files") e.roots = [];
      }
    }
  }
  return next;
}
