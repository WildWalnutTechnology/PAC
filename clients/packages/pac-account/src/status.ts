/**
 * A purchased computer as the control plane sees it (`worker/computerStatus.js`): the provider's
 * power state, the last heartbeat with its readings, which power actions apply now, and the
 * control plane's own diagnosis. Parsed leniently: an unknown value reads as "unknown" or null,
 * so an older or newer control plane shows less rather than something wrong.
 */
import { PacAccountDataError } from "./model.ts";
import { parseRuntimeUpdate, type PacRuntimeUpdateStatus } from "./details.ts";

export const PAC_COMPUTER_POWER_STATES = [
  "running",
  "stopped",
  "rescue",
  "busy",
  "error",
  "unknown",
] as const;
export type PacComputerPowerState = (typeof PAC_COMPUTER_POWER_STATES)[number];

export const PAC_COMPUTER_POWER_ACTIONS = [
  "start",
  "shutdown",
  "stop",
  "restart",
  "rescue",
] as const;
export type PacComputerPowerAction = (typeof PAC_COMPUTER_POWER_ACTIONS)[number];

export const PAC_COMPUTER_MONITOR_STATES = [
  "installing",
  "ok",
  "offline",
  "stopped",
  "unknown",
] as const;
export type PacComputerMonitorState = (typeof PAC_COMPUTER_MONITOR_STATES)[number];

export const PAC_COMPUTER_DIAGNOSES = [
  "installing",
  "stopped",
  "rescue",
  "error",
  "unresponsive",
  "ok",
  "unknown",
] as const;
export type PacComputerDiagnosis = (typeof PAC_COMPUTER_DIAGNOSES)[number];

export interface PacComputerMetrics {
  readonly diskUsedBytes: number | null;
  readonly diskTotalBytes: number | null;
  readonly memUsedBytes: number | null;
  readonly memTotalBytes: number | null;
  readonly load1: number | null;
  /** CPU busy share, 0–100. */
  readonly cpuPercent: number | null;
  readonly cpuCount: number | null;
}

export interface PacComputerMonitorEvent {
  readonly at: number | null;
  readonly kind: string;
  readonly message: string;
}

export interface PacComputerMonitor {
  readonly state: PacComputerMonitorState;
  readonly lastSeen: number | null;
  readonly metrics: PacComputerMetrics | null;
  readonly metricsAt: number | null;
  /** Newest first. */
  readonly events: ReadonlyArray<PacComputerMonitorEvent>;
}

export interface PacRecoveryReceipt {
  readonly id: string;
  readonly startedAt: number;
  readonly updatedAt: number;
}

const POWER_RESULTS = ["pending", "uncertain", "succeeded", "failed"] as const;
const SOFT_ACTIONS = ["restart-runtime", "reset-network"] as const;
const SOFT_RESULTS = ["queued", "running", "succeeded", "failed", "expired"] as const;
export type PacSoftAction = (typeof SOFT_ACTIONS)[number];
interface PacRestoreReceipt extends PacRecoveryReceipt {
  readonly state: (typeof POWER_RESULTS)[number];
}
export interface PacSoftRecovery {
  readonly actions: ReadonlyArray<PacSoftAction>;
  readonly runtime: "ok" | "failed" | "unknown";
  readonly checkedAt: number | null;
  readonly operation:
    | (PacRecoveryReceipt & {
        readonly action: PacSoftAction;
        readonly state: (typeof SOFT_RESULTS)[number];
      })
    | null;
}

export interface PacComputerStatus {
  readonly serverId: string;
  readonly provider: string;
  readonly simulated: boolean;
  readonly power: PacComputerPowerState;
  readonly providerStatus: string | null;
  readonly providerError: string | null;
  readonly rescueBoot?: string;
  /** False when the provider's API could not be asked; the rest is then the last known. */
  readonly providerReachable: boolean;
  readonly providerCheckedAt?: number | null;
  readonly powerOperation?:
    | (PacRestoreReceipt & { readonly action: PacComputerPowerAction })
    | null;
  readonly snapshotRestore?: PacRestoreReceipt | null;
  readonly softRecovery?: PacSoftRecovery;
  readonly runtimeUpdate?: PacRuntimeUpdateStatus | null;
  /** Absent on older control planes. Imported computers have no managed instance. */
  readonly details?: {
    readonly managed: boolean;
    readonly instanceId: number | null;
    readonly hostname: string | null;
    readonly productName: string | null;
    readonly regionName: string | null;
    readonly createdAt: number | null;
    readonly runtimeVersion: string | null;
    readonly ipv6: string | null;
    readonly extraIpv4: ReadonlyArray<string>;
    readonly privateIpv4: string | null;
  };
  readonly specs: {
    readonly cpu: number | null;
    readonly ramGb: number | null;
    readonly diskGb: number | null;
  } | null;
  readonly ipv4: string | null;
  readonly actions: ReadonlyArray<PacComputerPowerAction>;
  readonly monitor: PacComputerMonitor | null;
  readonly diagnosis: PacComputerDiagnosis;
  readonly checkedAt: number;
}

export interface PacComputerCredentials {
  readonly username: string;
  readonly password: string;
  readonly ipv4: string | null;
}

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): string | null =>
  typeof value === "string" && value.trim() !== "" ? value : null;
const finite = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;
const nonNegative = (value: unknown): number | null => {
  const number = finite(value);
  return number !== null && number >= 0 ? number : null;
};
const oneOf = <T extends string>(values: ReadonlyArray<T>, value: unknown, fallback: T): T =>
  values.find((entry) => entry === value) ?? fallback;

const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/u;
export const isIpv6Address = (ip: string): boolean => {
  if (!ip.includes(":") || !/^[\da-f:]{2,39}$/iu.test(ip)) return false;
  try {
    return new URL(`http://[${ip}]/`).hostname !== "";
  } catch {
    return false;
  }
};

function parseInstanceDetails(value: Json): NonNullable<PacComputerStatus["details"]> {
  const instanceId = nonNegative(value.instanceId);
  const createdAt = nonNegative(value.createdAt);
  const ipv6 = text(value.ipv6);
  const privateIpv4 = text(value.privateIpv4);
  const extra = Array.isArray(value.extraIpv4) ? value.extraIpv4 : [];
  return {
    managed: value.managed === true,
    instanceId:
      instanceId && Number.isSafeInteger(instanceId) && value.managed === true ? instanceId : null,
    hostname: text(value.hostname),
    productName: text(value.productName),
    regionName: text(value.regionName),
    // JavaScript Dates support up to 100 million days from the Unix epoch.
    createdAt: createdAt !== null && createdAt <= 8_640_000_000_000_000 ? createdAt : null,
    runtimeVersion: text(value.runtimeVersion),
    ipv6: ipv6?.includes(":") && /^[\da-f:]{2,39}$/iu.test(ipv6) ? ipv6 : null,
    extraIpv4: extra.filter((ip): ip is string => typeof ip === "string" && IPV4.test(ip)),
    privateIpv4: privateIpv4 !== null && IPV4.test(privateIpv4) ? privateIpv4 : null,
  };
}

function parseMetrics(value: unknown): PacComputerMetrics | null {
  if (!isRecord(value)) return null;
  const cpuPercent = finite(value.cpuPercent);
  const cpuCount = finite(value.cpuCount);
  const metrics: PacComputerMetrics = {
    diskUsedBytes: nonNegative(value.diskUsedBytes),
    diskTotalBytes: nonNegative(value.diskTotalBytes),
    memUsedBytes: nonNegative(value.memUsedBytes),
    memTotalBytes: nonNegative(value.memTotalBytes),
    load1: nonNegative(value.load1),
    cpuPercent: cpuPercent !== null && cpuPercent >= 0 && cpuPercent <= 100 ? cpuPercent : null,
    cpuCount:
      cpuCount !== null && Number.isSafeInteger(cpuCount) && cpuCount >= 1 && cpuCount <= 1024
        ? cpuCount
        : null,
  };
  return Object.values(metrics).every((entry) => entry === null) ? null : metrics;
}

function parseMonitor(value: unknown): PacComputerMonitor | null {
  if (!isRecord(value)) return null;
  const events = Array.isArray(value.events) ? value.events : [];
  return {
    state: oneOf(PAC_COMPUTER_MONITOR_STATES, value.state, "unknown"),
    lastSeen: finite(value.lastSeen),
    metrics: parseMetrics(value.metrics),
    metricsAt: finite(value.metricsAt),
    events: events.slice(0, 50).flatMap((entry): ReadonlyArray<PacComputerMonitorEvent> => {
      if (!isRecord(entry)) return [];
      const kind = text(entry.kind) ?? "event";
      const message = text(entry.message) ?? "";
      if (message === "" && text(entry.kind) === null) return [];
      return [{ at: finite(entry.at), kind, message }];
    }),
  };
}

function receipt<S extends string>(value: unknown, states: readonly S[]) {
  if (!isRecord(value)) return null;
  const id = text(value.id);
  const startedAt = nonNegative(value.startedAt);
  const updatedAt = nonNegative(value.updatedAt);
  const state = states.find((item) => item === value.state);
  if (!id || id.length > 128 || !state || startedAt === null || updatedAt === null) return null;
  return { id, state, startedAt, updatedAt };
}

function actionReceipt<A extends string, S extends string>(
  value: unknown,
  actions: readonly A[],
  states: readonly S[],
) {
  const result = receipt(value, states);
  if (!result || !isRecord(value)) return null;
  const action = actions.find((item) => item === value.action);
  return action ? { ...result, action } : null;
}

export function parseSoftRecovery(value: unknown): PacSoftRecovery {
  if (!isRecord(value)) throw new PacAccountDataError("The recovery result is missing.");
  const actions = Array.isArray(value.actions) ? value.actions : [];
  return {
    actions: SOFT_ACTIONS.filter((action) => actions.includes(action)),
    runtime: oneOf(["ok", "failed", "unknown"], value.runtime, "unknown"),
    checkedAt: nonNegative(value.checkedAt),
    operation: actionReceipt(value.operation, SOFT_ACTIONS, SOFT_RESULTS),
  };
}

function checkedServerId(value: Json, computerId?: string) {
  const serverId = text(value.serverId);
  if (serverId === null) throw new PacAccountDataError("The computer status has no computer.");
  if (computerId !== undefined && computerId !== `server-${serverId}`) {
    throw new PacAccountDataError("The status belongs to another computer.");
  }
  return serverId;
}

function parseSpecs(value: unknown): PacComputerStatus["specs"] {
  if (!isRecord(value)) return null;
  const cpu = nonNegative(value.cpu);
  const ramGb = nonNegative(value.ramGb);
  const diskGb = nonNegative(value.diskGb);
  return cpu === null && ramGb === null && diskGb === null ? null : { cpu, ramGb, diskGb };
}

export function parseComputerStatus(value: unknown, computerId?: string): PacComputerStatus {
  if (!isRecord(value)) throw new PacAccountDataError("The computer status is missing.");
  const serverId = checkedServerId(value, computerId);
  const ipv4 = text(value.ipv4);
  const actions = Array.isArray(value.actions) ? value.actions : [];
  return {
    serverId,
    provider: text(value.provider) ?? "",
    simulated: value.simulated === true,
    power: oneOf(PAC_COMPUTER_POWER_STATES, value.power, "unknown"),
    providerStatus: text(value.providerStatus),
    providerError: text(value.providerError),
    ...(typeof value.rescueBoot === "string" && /^[0-9a-f-]{36}$/u.test(value.rescueBoot)
      ? { rescueBoot: value.rescueBoot }
      : {}),
    providerReachable: value.providerReachable !== false,
    ...("providerCheckedAt" in value
      ? { providerCheckedAt: nonNegative(value.providerCheckedAt) }
      : {}),
    ...("powerOperation" in value
      ? {
          powerOperation: actionReceipt(
            value.powerOperation,
            PAC_COMPUTER_POWER_ACTIONS,
            POWER_RESULTS,
          ),
        }
      : {}),
    ...("snapshotRestore" in value
      ? { snapshotRestore: receipt(value.snapshotRestore, POWER_RESULTS) }
      : {}),
    ...("runtimeUpdate" in value ? { runtimeUpdate: parseRuntimeUpdate(value.runtimeUpdate) } : {}),
    ...(isRecord(value.softRecovery)
      ? { softRecovery: parseSoftRecovery(value.softRecovery) }
      : {}),
    ...(isRecord(value.details) ? { details: parseInstanceDetails(value.details) } : {}),
    specs: parseSpecs(value.specs),
    ipv4: ipv4 !== null && IPV4.test(ipv4) ? ipv4 : null,
    actions: PAC_COMPUTER_POWER_ACTIONS.filter((action) => actions.includes(action)),
    monitor: parseMonitor(value.monitor),
    diagnosis: oneOf(PAC_COMPUTER_DIAGNOSES, value.diagnosis, "unknown"),
    /** 0 when the control plane did not say. */
    checkedAt: finite(value.checkedAt) ?? 0,
  };
}

/** `{ ok, status }` from a power action, or a bare status. */
export function parseComputerPowerResult(value: unknown, computerId?: string): PacComputerStatus {
  return parseComputerStatus(
    isRecord(value) && isRecord(value.status) ? value.status : value,
    computerId,
  );
}

export function parseComputerCredentials(value: unknown): PacComputerCredentials {
  if (!isRecord(value)) throw new PacAccountDataError("The computer's credentials are missing.");
  const password = typeof value.password === "string" ? value.password : "";
  if (password === "") throw new PacAccountDataError("The computer has no root password.");
  const ipv4 = text(value.ipv4);
  return {
    username: text(value.username) ?? "root",
    password,
    ipv4: ipv4 !== null && IPV4.test(ipv4) ? ipv4 : null,
  };
}

const VPS_ACTIONS = [
  ...PAC_COMPUTER_POWER_ACTIONS,
  "display-name",
  "ptr",
  "reset-password",
] as const;
export const VPS_SERVICES = [
  "dns",
  "network",
  "firewall",
  "images",
  "changes",
  "activity",
  "tags",
  "keys",
  "diagnostics",
] as const;
const optionalFlag = (value: unknown) => (typeof value === "boolean" ? value : null);
const ipv4Address = (value: unknown) =>
  typeof value === "string" && IPV4.test(value) ? value : null;

function vpsAddress(value: unknown) {
  if (!isRecord(value)) return [];
  const { address, version, gateway } = value;
  if (typeof address !== "string" || (version !== 4 && version !== 6)) return [];
  const valid = (ip: string) => (version === 4 ? IPV4.test(ip) : isIpv6Address(ip));
  if (!valid(address)) return [];
  const cidr = nonNegative(value.cidr);
  return [
    {
      address,
      version,
      extra: value.extra === true,
      cidr:
        cidr !== null && Number.isInteger(cidr) && cidr <= (version === 4 ? 32 : 128) ? cidr : null,
      gateway: typeof gateway === "string" && valid(gateway) ? gateway : null,
      ptr: text(value.ptr),
      ptrUnavailable: value.ptrUnavailable === true,
    } as const,
  ];
}

export function parseVpsOverview(value: unknown, computerId: string) {
  if (!isRecord(value) || typeof value.simulated !== "boolean" || !Array.isArray(value.ips))
    throw new PacAccountDataError("The VPS overview is missing.");
  const serverId = checkedServerId(value, computerId);
  const { billing, capabilities, privateNetwork, applied } = value;
  // Managed imports explicitly have no PAC order. A missing billing field is still invalid.
  if ((billing !== null && !isRecord(billing)) || !isRecord(capabilities))
    throw new PacAccountDataError("The VPS plan is missing.");
  const actions: readonly unknown[] = Array.isArray(value.actions) ? value.actions : [];
  const services: readonly unknown[] = Array.isArray(capabilities.services)
    ? capabilities.services
    : [];
  return {
    serverId,
    simulated: value.simulated,
    system: value.system === "aco" || value.system === "external" ? value.system : null,
    reinstalling: value.reinstalling === true,
    status: text(value.status) ?? "unknown",
    error: text(value.error),
    label: text(value.label),
    name: text(value.name),
    displayName: text(value.displayName),
    hostSystem: text(value.hostSystem),
    dataCenter: text(value.dataCenter),
    macAddress: text(value.macAddress),
    osType: text(value.osType),
    defaultUser: text(value.defaultUser),
    product: text(value.product),
    specs: parseSpecs(value.specs),
    region: text(value.region),
    ips: value.ips.flatMap(vpsAddress),
    privateNetwork: isRecord(privateNetwork)
      ? {
          state: text(privateNetwork.state),
          ip: ipv4Address(privateNetwork.ip),
          cidr: nonNegative(privateNetwork.cidr),
          gateway: ipv4Address(privateNetwork.gateway),
          applied: ipv4Address(privateNetwork.applied),
        }
      : null,
    applied: isRecord(applied)
      ? {
          extraIpv4: Array.isArray(applied.extraIpv4)
            ? applied.extraIpv4.filter((ip): ip is string => ipv4Address(ip) !== null)
            : [],
          private: ipv4Address(applied.private),
          error: text(applied.error),
        }
      : null,
    createdAt: text(value.createdAt),
    cancelDate: text(value.cancelDate),
    actions: VPS_ACTIONS.filter((action) => actions.includes(action)),
    billing:
      billing === null
        ? null
        : {
            amount: nonNegative(billing.amount),
            currency: text(billing.currency),
            interval: text(billing.interval),
            intervalCount: nonNegative(billing.intervalCount),
            paidThrough: nonNegative(billing.paidThrough),
            currentPeriodEnd: nonNegative(billing.currentPeriodEnd),
            cancelAtPeriodEnd: optionalFlag(billing.cancelAtPeriodEnd),
            mode: text(billing.mode),
          },
    capabilities: {
      credentials: capabilities.credentials === true,
      services: VPS_SERVICES.filter((service) => services.includes(service)),
      snapshotLimit: nonNegative(capabilities.snapshotLimit),
      automaticSnapshots: capabilities.automaticSnapshots === true,
      options: capabilities.options === true,
      privateNetwork: capabilities.privateNetwork === true,
      monitoring: capabilities.monitoring === true,
    },
  } as const;
}

function parseUpgrades(value: unknown) {
  if (!Array.isArray(value)) return null;
  const plans = [];
  for (const plan of value) {
    if (!isRecord(plan)) return null;
    const name = text(plan.name);
    const specs = parseSpecs(plan);
    if (!name || !specs?.cpu || !specs.ramGb || !specs.diskGb) return null;
    plans.push({
      name,
      ...specs,
      locationChangeRequired: optionalFlag(plan.locationChangeRequired),
    } as const);
  }
  return plans;
}

export function parseVpsOptions(value: unknown) {
  if (!isRecord(value)) throw new PacAccountDataError("The VPS options are missing.");
  const { backup, firewall } = value;
  return {
    backup: isRecord(backup)
      ? {
          enabled: optionalFlag(backup.enabled),
          available: optionalFlag(backup.available),
        }
      : null,
    firewall:
      isRecord(firewall) && typeof firewall.assigned === "boolean"
        ? {
            assigned: firewall.assigned,
            active: optionalFlag(firewall.active),
          }
        : null,
    upgrades: parseUpgrades(value.upgrades),
  } as const;
}

export function parseVpsMonitor(value: unknown, expectedEmail?: boolean) {
  const monitor = parseMonitor(value);
  if (
    !monitor ||
    !isRecord(value) ||
    typeof value.email !== "boolean" ||
    typeof value.mailer !== "boolean" ||
    (expectedEmail !== undefined && value.email !== expectedEmail)
  )
    throw new PacAccountDataError("Invalid VPS monitoring settings.");
  return { ...monitor, email: value.email, mailer: value.mailer } as const;
}

export function checkVpsChange(value: unknown): void {
  if (!isRecord(value) || value.ok !== true)
    throw new PacAccountDataError("The VPS change was not confirmed.");
}

export type PacVpsOverview = ReturnType<typeof parseVpsOverview>;
export type PacVpsOptions = ReturnType<typeof parseVpsOptions>;
export type PacVpsMonitor = ReturnType<typeof parseVpsMonitor>;
