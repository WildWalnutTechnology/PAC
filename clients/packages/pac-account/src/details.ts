/**
 * The account page's data from the control plane (`worker/appAccount.js`): subscriptions and
 * computers with plan, spec and region, invoices, and each computer's provider snapshots.
 * Parsers are lenient on optional fields and strict on ids, so a malformed answer shows less
 * rather than something wrong.
 */
import { PacAccountDataError } from "./model.ts";

// iPad imports this package as standalone source. Keep these in sync with pac-contracts/system.
const updatePhases = [
  "preparing",
  "downloading",
  "verifying",
  "installing",
  "backingUp",
  "starting",
  "restarting",
  "ready",
  "rollingBack",
  "done",
] as const;
const updateErrors = [
  "not_published",
  "install_failed",
  "start_failed",
  "rollout_paused",
  "retry_later",
  "rollback_failed",
  "disk_full",
  "download_failed",
  "verification_failed",
  "preparation_failed",
  "control_unavailable",
] as const;

export type PacRuntimeUpdateStatus = {
  readonly target: string;
  readonly at: string;
  readonly percent?: number;
  readonly transferred?: number;
  readonly total?: number;
  readonly bytesPerSecond?: number;
} & (
  | { readonly phase: (typeof updatePhases)[number] }
  | { readonly phase: "failed"; readonly error: (typeof updateErrors)[number] }
);

export type PacRuntimeChannel = "stable" | "dev";

export interface PacComputerSpec {
  readonly cpu: number | null;
  readonly ramGb: number | null;
  readonly diskGb: number | null;
}

export interface PacAccountComputer {
  readonly id: string;
  readonly label: string;
  readonly productName: string;
  readonly provider: string;
  readonly vpsManaged?: boolean;
  readonly regionName: string | null;
  readonly spec: PacComputerSpec | null;
  readonly status: string;
  readonly interval: string | null;
  readonly intervalCount: number;
  /** Renewal price in the smallest currency unit. */
  readonly amount: number | null;
  readonly currency: string;
  /** Paid through, epoch milliseconds. */
  readonly renewsAt: number | null;
  readonly cancelAtPeriodEnd: boolean;
  readonly billingMode?: "subscription" | "prepaid";
  readonly billingState?: "review" | "deletion" | "action" | "off";
  readonly prepaidRenewBy?: number;
  readonly nextChargeAt?: number;
  readonly runtimeVersion: string | null;
  readonly runtimeUpdate?: PacRuntimeUpdateStatus | null;
  /** "dev": also installs development builds. Missing from a control plane without the choice. */
  readonly runtimeChannel?: PacRuntimeChannel;
  readonly lastSeen: number | null;
}

export interface PacServiceAvailability {
  readonly available: boolean;
  /** Why not, in the control plane's words. */
  readonly reason: string | null;
}

/** One line of a runtime release's notes, in Chinese and English. */
export interface PacRuntimeReleaseHighlight {
  readonly zh: string;
  readonly en: string;
}

export interface PacRuntimeRelease {
  readonly version: string;
  /** YYYY-MM-DD. */
  readonly date: string | null;
  readonly highlights: ReadonlyArray<PacRuntimeReleaseHighlight>;
  /** The oldest PAC App this release works with fully; null when it names none. */
  readonly minAppVersion: string | null;
}

/** 实例概览 · 系统版本: the runtime the control plane rolls out and every release's notes. */
export interface PacRuntimeReleases {
  /** The version pac-agent installs next; null when the control plane has none configured. */
  readonly latest: string | null;
  /** Newest first. */
  readonly releases: ReadonlyArray<PacRuntimeRelease>;
  /** The development build for computers on that channel, with the notes it adds; null when none. */
  readonly dev?: Omit<PacRuntimeReleases, "dev"> | null;
}

export interface PacAccountDetails {
  readonly computers: ReadonlyArray<PacAccountComputer>;
  readonly billing: PacServiceAvailability;
  readonly email: PacServiceAvailability & { readonly address: string | null };
  /** Null from a control plane without release notes. */
  readonly runtime: PacRuntimeReleases | null;
}

export interface PacInvoice {
  readonly balanceCredit?: number;
  readonly amountPaid?: number;
  readonly dispute?: "disputed" | "lost";
  readonly id: string;
  readonly number: string | null;
  readonly createdAt: number | null;
  readonly amount: number;
  readonly currency: string;
  readonly status: string;
  readonly url: string | null;
  readonly pdf: string | null;
}

export interface PacInvoices extends PacServiceAvailability {
  readonly invoices: ReadonlyArray<PacInvoice>;
}

export const PAC_SNAPSHOT_SCHEDULES = ["off", "daily", "weekly"] as const;
export type PacSnapshotScheduleKind = (typeof PAC_SNAPSHOT_SCHEDULES)[number];

export interface PacSnapshotSchedule {
  readonly schedule: PacSnapshotScheduleKind;
  /** Minutes past midnight UTC. */
  readonly minuteUtc: number;
  readonly nextAt: number | null;
  readonly lastError: string | null;
}

export interface PacComputerSnapshot {
  readonly id: string;
  readonly name: string;
  readonly createdAt: number | null;
  readonly expiresAt: number | null;
  readonly auto: boolean;
  readonly restoreBlockedReason?: string;
}

export interface PacComputerSnapshots {
  readonly supported: boolean;
  /** Why this computer has no provider snapshots. */
  readonly reason: string | null;
  readonly snapshots: ReadonlyArray<PacComputerSnapshot>;
  readonly schedule: PacSnapshotSchedule;
  /** How many snapshots the provider keeps; 0 when unsupported. */
  readonly keep: number;
}

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const record = (value: unknown, what: string): Json => {
  if (!isRecord(value)) throw new PacAccountDataError(`${what} is missing.`);
  return value;
};
const optionalText = (value: unknown): string | null =>
  typeof value === "string" && value.trim() !== "" ? value : null;
const optionalNumber = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;
const list = (value: unknown, what: string): ReadonlyArray<unknown> => {
  if (!Array.isArray(value)) throw new PacAccountDataError(`${what} is missing.`);
  return value;
};
const webUrl = (value: unknown): string | null => {
  const text = optionalText(value);
  if (text === null) return null;
  try {
    return new URL(text).protocol === "https:" ? text : null;
  } catch {
    return null;
  }
};

function parseSpec(value: unknown): PacComputerSpec | null {
  if (!isRecord(value)) return null;
  const spec = {
    cpu: optionalNumber(value.cpu),
    ramGb: optionalNumber(value.ramGb),
    diskGb: optionalNumber(value.diskGb),
  };
  return spec.cpu === null && spec.ramGb === null && spec.diskGb === null ? null : spec;
}

function parseAvailability(value: unknown, what: string): PacServiceAvailability {
  const entry = record(value, what);
  return { available: entry.available === true, reason: optionalText(entry.reason) };
}

export function parseRuntimeUpdate(value: unknown): PacRuntimeUpdateStatus | null {
  if (!isRecord(value)) return null;
  const { target, at } = value;
  if (typeof target !== "string" || target.length > 64 || !/^\d+(?:\.\d+)*$/u.test(target))
    return null;
  if (
    typeof at !== "string" ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/u.test(at) ||
    !Number.isFinite(Date.parse(at))
  )
    return null;
  const metrics: Partial<Record<"transferred" | "total" | "bytesPerSecond" | "percent", number>> =
    {};
  for (const key of ["transferred", "total", "bytesPerSecond", "percent"] as const) {
    const n = optionalNumber(value[key]);
    if (n !== null && n >= 0 && n <= (key === "percent" ? 100 : Number.MAX_SAFE_INTEGER))
      metrics[key] = n;
  }
  if (value.phase === "failed") {
    const error = updateErrors.find((item) => item === value.error);
    return error ? { target, at, phase: "failed", error, ...metrics } : null;
  }
  const phase = updatePhases.find((item) => item === value.phase);
  return phase && value.error === undefined ? { target, at, phase, ...metrics } : null;
}

export function parseRuntimeReleases(value: unknown): PacRuntimeReleases | null {
  if (!isRecord(value)) return null;
  const releases = Array.isArray(value.releases) ? value.releases : [];
  const dev = isRecord(value.dev) ? parseRuntimeReleases({ ...value.dev, dev: null }) : null;
  return {
    latest: optionalText(value.latest),
    ...(dev?.latest && { dev }),
    releases: releases.flatMap((entry): ReadonlyArray<PacRuntimeRelease> => {
      if (!isRecord(entry)) return [];
      const version = optionalText(entry.version);
      if (version === null) return [];
      const highlights = Array.isArray(entry.highlights) ? entry.highlights : [];
      return [
        {
          version,
          date: optionalText(entry.date),
          minAppVersion: optionalText(entry.minAppVersion),
          highlights: highlights.flatMap((line): ReadonlyArray<PacRuntimeReleaseHighlight> => {
            if (!isRecord(line)) return [];
            const zh = optionalText(line.zh);
            const en = optionalText(line.en);
            if (zh === null && en === null) return [];
            return [{ zh: zh ?? en ?? "", en: en ?? zh ?? "" }];
          }),
        },
      ];
    }),
  };
}

export function parseAccountDetails(value: unknown): PacAccountDetails {
  const body = record(value, "The account details");
  const email = record(body.email, "The mail service");
  return {
    computers: list(body.computers, "The computer list").flatMap(
      (entry): ReadonlyArray<PacAccountComputer> => {
        if (!isRecord(entry)) return [];
        const id = optionalText(entry.id);
        if (id === null || !/^server-[A-Za-z0-9-]+$/u.test(id)) return [];
        return [
          {
            id,
            label: optionalText(entry.label) ?? id,
            productName: optionalText(entry.productName) ?? "",
            provider: optionalText(entry.provider) ?? "",
            ...(typeof entry.vpsManaged === "boolean" && { vpsManaged: entry.vpsManaged }),
            regionName: optionalText(entry.regionName),
            spec: parseSpec(entry.spec),
            status: optionalText(entry.status) ?? "active",
            interval: optionalText(entry.interval),
            intervalCount: optionalNumber(entry.intervalCount) ?? 1,
            amount: optionalNumber(entry.amount),
            currency: optionalText(entry.currency) ?? "usd",
            renewsAt: optionalNumber(entry.renewsAt),
            cancelAtPeriodEnd: entry.cancelAtPeriodEnd === true,
            ...((entry.billingMode === "subscription" || entry.billingMode === "prepaid") && {
              billingMode: entry.billingMode,
            }),
            ...((entry.billingState === "review" ||
              entry.billingState === "deletion" ||
              entry.billingState === "action" ||
              entry.billingState === "off") && { billingState: entry.billingState }),
            ...(typeof entry.prepaidRenewBy === "number" &&
              entry.prepaidRenewBy > 0 &&
              Number.isSafeInteger(entry.prepaidRenewBy) && {
                prepaidRenewBy: entry.prepaidRenewBy,
              }),
            ...(typeof entry.nextChargeAt === "number" &&
              entry.nextChargeAt > 0 &&
              Number.isSafeInteger(entry.nextChargeAt) && { nextChargeAt: entry.nextChargeAt }),
            runtimeVersion: optionalText(entry.runtimeVersion),
            runtimeUpdate: parseRuntimeUpdate(entry.runtimeUpdate),
            ...((entry.runtimeChannel === "stable" || entry.runtimeChannel === "dev") && {
              runtimeChannel: entry.runtimeChannel,
            }),
            lastSeen: optionalNumber(entry.lastSeen),
          },
        ];
      },
    ),
    billing: parseAvailability(body.billing, "The billing service"),
    email: {
      ...parseAvailability(email, "The mail service"),
      address: optionalText(email.address),
    },
    runtime: parseRuntimeReleases(body.runtime),
  };
}

export function parseInvoices(value: unknown): PacInvoices {
  const body = record(value, "The invoices");
  return {
    ...parseAvailability(body, "The invoices"),
    invoices: list(body.invoices ?? [], "The invoice list").flatMap(
      (entry): ReadonlyArray<PacInvoice> => {
        if (!isRecord(entry) || optionalText(entry.id) === null) return [];
        return [
          {
            id: String(entry.id),
            number: optionalText(entry.number),
            createdAt: optionalNumber(entry.createdAt),
            amount: optionalNumber(entry.amount) ?? 0,
            ...(typeof entry.amountPaid === "number" &&
            Number.isSafeInteger(entry.amountPaid) &&
            entry.amountPaid >= 0
              ? { amountPaid: entry.amountPaid }
              : {}),
            ...(typeof entry.balanceCredit === "number" &&
            Number.isSafeInteger(entry.balanceCredit) &&
            entry.balanceCredit > 0
              ? { balanceCredit: entry.balanceCredit }
              : {}),
            ...(entry.refundStatus === "disputed" || entry.refundStatus === "lost"
              ? { dispute: entry.refundStatus }
              : {}),
            currency: optionalText(entry.currency) ?? "usd",
            status: optionalText(entry.status) ?? "open",
            // Only links to the payment provider's own pages are opened.
            url: webUrl(entry.url),
            pdf: webUrl(entry.pdf),
          },
        ];
      },
    ),
  };
}

export function parseSnapshotSchedule(value: unknown): PacSnapshotSchedule {
  const body = record(value, "The snapshot schedule");
  const schedule = PAC_SNAPSHOT_SCHEDULES.find((kind) => kind === body.schedule) ?? "off";
  const minute = optionalNumber(body.minuteUtc);
  return {
    schedule,
    minuteUtc: minute !== null && minute >= 0 && minute < 1440 ? Math.floor(minute) : 180,
    nextAt: optionalNumber(body.nextAt),
    lastError: optionalText(body.lastError),
  };
}

export function parseComputerSnapshots(value: unknown): PacComputerSnapshots {
  const body = record(value, "The snapshots");
  return {
    supported: body.supported === true,
    reason: optionalText(body.reason),
    keep: optionalNumber(body.keep) ?? 0,
    schedule: parseSnapshotSchedule(body.schedule),
    snapshots: list(body.snapshots ?? [], "The snapshot list").flatMap(
      (entry): ReadonlyArray<PacComputerSnapshot> => {
        if (!isRecord(entry)) return [];
        const id = optionalText(entry.id);
        if (id === null || !/^[A-Za-z0-9_-]{1,80}$/u.test(id)) return [];
        const restoreBlockedReason = optionalText(entry.restoreBlockedReason);
        return [
          {
            id,
            name: optionalText(entry.name) ?? "",
            createdAt: optionalNumber(entry.createdAt),
            expiresAt: optionalNumber(entry.expiresAt),
            auto: entry.auto === true,
            ...(restoreBlockedReason && { restoreBlockedReason }),
          },
        ];
      },
    ),
  };
}
