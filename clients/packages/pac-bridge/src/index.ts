/**
 * `window.desktopBridge.pac`: what the PAC desktop App tells its UI about the account and
 * how each cloud computer is reached (ARCHITECTURE 01). Present only in the PAC product.
 * Keys, tokens and host keys stay in the main process; none of them is in these shapes.
 */
import { DesktopSshEnvironmentTargetSchema, EditorId } from "@t3tools/contracts";
import {
  PAC_PROGRESS_PHASES,
  PAC_RUNTIME_UPDATE_ERRORS,
  type PacAssistanceLocalRequest,
  type PacAssistanceFavorites,
  type PacAssistanceFavoritesRequest,
  type PacAssistanceSettings,
  type PacAssistanceSettingsRequest,
  type PacAssistanceState,
  type PacRemoteScreenBridge,
  type PacScreenDriveQuery,
} from "@t3tools/pac-contracts";
import * as Schema from "effect/Schema";
import type { PacNotchBridge } from "./notch.ts";
import type { PacComputerChecks, PacDiagnosticReport } from "./diagnosticReport.ts";

export * from "./notch.ts";
export { makeSnapshotPublisher } from "./snapshotPublisher.ts";
export * from "./diagnosticReport.ts";

export type { PacRemoteScreenBridge };

/** Shared CSS width of the rail that hosts the native macOS titlebar controls. */
export const PAC_ICON_RAIL_WIDTH_PX = 92;

export const PacProfileInputSchema = Schema.Struct({
  action: Schema.Literals(["read", "visibility", "name", "device", "request", "accept", "remove"]),
  target: Schema.optional(Schema.String),
  value: Schema.optional(Schema.Union([Schema.String, Schema.Boolean])),
});
export type PacProfileInput = typeof PacProfileInputSchema.Type;
export const PacProfileSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  avatar: Schema.NullOr(Schema.String),
  listed: Schema.Boolean,
  relationship: Schema.String,
  computers: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      name: Schema.String,
      os: Schema.String,
      audience: Schema.String,
      lastSeen: Schema.NullOr(Schema.String),
    }),
  ),
  contacts: Schema.Array(
    Schema.Struct({ id: Schema.String, name: Schema.String, state: Schema.String }),
  ),
});
export type PacProfile = typeof PacProfileSchema.Type;
/** Stable wire values for Auto and Relay only. Both modes can use a relay. */
export const PacConnectionModeSchema = Schema.Literals(["direct", "gateway"]);
export type PacConnectionMode = typeof PacConnectionModeSchema.Type;

/** "ready" once the cloud computer confirmed the requested mode; "switching" before that. */
export const PacConnectionStateSchema = Schema.Literals(["ready", "switching", "unknown"]);
export type PacConnectionState = typeof PacConnectionStateSchema.Type;

export const PacRuntimeModeSchema = Schema.Literals([
  "approval-required",
  "auto-accept-edits",
  "auto",
  "full-access",
]);
export type PacRuntimeMode = typeof PacRuntimeModeSchema.Type;

export const PacAccountStateSchema = Schema.Struct({
  status: Schema.Literals(["restoring", "signed-out", "signing-in", "signed-in"]),
  user: Schema.NullOr(
    Schema.Struct({
      email: Schema.String,
      onboardingDone: Schema.optional(Schema.Boolean),
      name: Schema.NullOr(Schema.String),
      avatar: Schema.NullOr(Schema.String),
    }),
  ),
  /** Why the last sign-in or account request failed. */
  error: Schema.NullOr(Schema.String),
  /** The kind of that failure, when the host knows it; the UI words these in the person's language. */
  errorKind: Schema.optionalKey(
    Schema.Literals([
      "browser",
      "stale",
      "expired",
      "code",
      "unreachable",
      "intercepted",
      "session",
    ]),
  ),
});
export type PacAccountState = typeof PacAccountStateSchema.Type;

export const PacComputerSchema = Schema.Struct({
  connectionRevision: Schema.optionalKey(Schema.Number),
  directConfirmationRequired: Schema.optionalKey(Schema.Boolean),
  /** This device refuses relays for the computer. Only set while the account mode is "direct". */
  directOnly: Schema.optionalKey(Schema.Boolean),
  id: Schema.String,
  label: Schema.String,
  /** The ssh target to register through upstream's SSH environments. */
  target: DesktopSshEnvironmentTargetSchema,
  connectionMode: PacConnectionModeSchema,
  /** The mode the cloud computer last confirmed. */
  connectionApplied: Schema.NullOr(PacConnectionModeSchema),
  connectionState: PacConnectionStateSchema,
  /** Highest permission mode a thread on this computer may use; null is no ceiling. */
  maxRuntimeMode: Schema.NullOr(PacRuntimeModeSchema),
  /** The cloud computer's last heartbeat, epoch milliseconds; null when not known. */
  lastSeenAt: Schema.NullOr(Schema.Number),
});
export type PacComputer = typeof PacComputerSchema.Type;

/** Another device of the account, as this device's node sees it in the account network. */
export const PacAccountDeviceSchema = Schema.Struct({
  /** Its name in the account network; the key to connect to it. */
  hostname: Schema.String,
  online: Schema.Boolean,
  /** "darwin", "linux", "windows" when the node reported it. */
  os: Schema.NullOr(Schema.String),
  /** Its address in the account network; tells apart devices that share a name. */
  address: Schema.NullOr(Schema.String),
  /** The name it registered with the account; null for a leftover or while the account is unknown. */
  name: Schema.NullOr(Schema.String),
  /** What a removal names; null while the account could not be asked about this device. */
  nodeId: Schema.NullOr(Schema.String),
  /** Account registration used to look up the device on a cloud computer. */
  deviceId: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^tnd_[a-f0-9]{24}$/u))),
  /** ISO time the account network last saw it, when the account knows. */
  lastSeen: Schema.NullOr(Schema.String),
  /** Installed without the App (pac-node install): it has no sign-out, so it is removed from here. */
  headless: Schema.optional(Schema.Boolean),
  enrollmentId: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^[a-f0-9]{32}$/u))),
});
export type PacAccountDevice = typeof PacAccountDeviceSchema.Type;

/** An SSH session a cloud computer holds on this device right now. */
export const PacCloudControlSessionSchema = Schema.Struct({
  session: Schema.String,
  /** The cloud computer's name in the account network. */
  peer: Schema.String,
  started: Schema.String,
  kind: Schema.Literals(["shell", "exec", "sftp", "session"]),
  /** The command of an exec session. */
  command: Schema.NullOr(Schema.String),
});
export type PacCloudControlSession = typeof PacCloudControlSessionSchema.Type;

/** 「允许云电脑控制这台设备」: the account's cloud computers work on this device over SSH. */
export const PacCloudControlSchema = Schema.Struct({
  gatewayEnabled: Schema.optional(Schema.Boolean),
  enabled: Schema.Boolean,
  /** False until the person answered once (the guide's 本地控制授权 step or the settings switch). */
  chosen: Schema.Boolean,
  /** The node's SSH server accepts connections. */
  listening: Schema.Boolean,
  /** Labels of the cloud computers that are let in. */
  authorizedComputers: Schema.Array(Schema.String),
  sessions: Schema.Array(PacCloudControlSessionSchema),
});
export type PacCloudControl = typeof PacCloudControlSchema.Type;

/** One line of what cloud computers did on this device over SSH, newest first in a list. */
export const PacCloudControlActivitySchema = Schema.Struct({
  time: Schema.String,
  /** `screen`: a screenshot or mouse/keyboard input; `command` says what, never the typed text. */
  event: Schema.Literals(["refused", "session", "exec", "shell", "sftp", "end", "screen"]),
  session: Schema.NullOr(Schema.String),
  peer: Schema.NullOr(Schema.String),
  command: Schema.NullOr(Schema.String),
  reason: Schema.NullOr(Schema.String),
  exit: Schema.NullOr(Schema.Number),
});
export type PacCloudControlActivity = typeof PacCloudControlActivitySchema.Type;
export const PacCloudControlActivityListSchema = Schema.Array(PacCloudControlActivitySchema);

/** One line of the device node's own log: joining the network, opening gateway channels. */
export const PacNodeLogEntrySchema = Schema.Struct({
  /** The line's `YYYY-MM-DD HH:MM:SS` stamp; null for a line without one. */
  time: Schema.NullOr(Schema.String),
  text: Schema.String,
});
export type PacNodeLogEntry = typeof PacNodeLogEntrySchema.Type;
export const PacNodeLogSchema = Schema.Array(PacNodeLogEntrySchema);

export const PacScreenPermissionSchema = Schema.Literals(["screen-recording", "accessibility"]);
export type PacScreenPermission = typeof PacScreenPermissionSchema.Type;

/** Local screen access settings and the system permissions already granted on this device. */
export const PacScreenControlSchema = Schema.Struct({
  /** This device supports screen access through PAC or the legacy helper. */
  supported: Schema.Boolean,
  /** Windows reports whether the signed-in desktop is accessible, without macOS TCC prompts. */
  windowsDesktop: Schema.optional(Schema.Boolean),
  enabled: Schema.Boolean,
  /** What macOS allows the node; null until the node was asked. */
  screenRecording: Schema.NullOr(Schema.Boolean),
  accessibility: Schema.NullOr(Schema.Boolean),
  /** The program macOS lists for the two permissions. */
  binary: Schema.NullOr(Schema.String),
});
export type PacScreenControl = typeof PacScreenControlSchema.Type;

/** One reverse channel this device's node keeps to a cloud computer in relay-only mode. */
export const PacGatewayLinkSchema = Schema.Struct({
  serverId: Schema.String,
  hostname: Schema.String,
  connected: Schema.Boolean,
  /** Why the last attempt failed; null once the channel is up. */
  error: Schema.NullOr(Schema.String),
  /** When the channel came up, or when the node last tried. */
  since: Schema.NullOr(Schema.String),
});
export type PacGatewayLink = typeof PacGatewayLinkSchema.Type;

/** This device's persistent node in the account network (01 · 1.5 设备节点). */
export const PacDeviceNodeSchema = Schema.Struct({
  /** This installation’s account registration, when supplied by the desktop client. */
  deviceId: Schema.optionalKey(Schema.String),
  state: Schema.Literals(["off", "connecting", "connected", "offline"]),
  hostname: Schema.NullOr(Schema.String),
  /** Its address in the account network. */
  address: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
  /** A local Agent runs here and the account's devices can open its workspace. */
  offersWorkspace: Schema.Boolean,
  cloudControl: PacCloudControlSchema,
  screenControl: PacScreenControlSchema,
  devices: Schema.Array(PacAccountDeviceSchema),
  /** The node's reverse channels to cloud computers in relay-only mode. */
  gatewayLinks: Schema.Array(PacGatewayLinkSchema),
});
export type PacDeviceNode = typeof PacDeviceNodeSchema.Type;

/** What the UI hands upstream's pairing to add another device of the account. */
export const PacDevicePairingSchema = Schema.Struct({
  host: Schema.String,
  pairingCode: Schema.String,
  label: Schema.String,
});
export type PacDevicePairing = typeof PacDevicePairingSchema.Type;

/** A one-time command that adds a computer without the App to the account (pac-node install). */
export const PacDeviceInstallSchema = Schema.Struct({
  code: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^pe_[a-f0-9]{40}$/u))),
  enrollmentId: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^[a-f0-9]{32}$/u))),
  /** ISO time the command stops working. */
  expiresAt: Schema.String,
  /** For a terminal on macOS or Linux. */
  unix: Schema.String,
  /** For PowerShell on Windows. */
  windows: Schema.String,
});
export type PacDeviceInstall = typeof PacDeviceInstallSchema.Type;

/** An order of the account that cannot be connected to yet: unpaid, being set up, or under review. */
export const PacPendingComputerSchema = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  state: Schema.Literals([
    "payment",
    "processing",
    "setup",
    "review",
    "invoice",
    "backup",
    "restoring",
    "backing_up",
  ]),
  backupExpiresAt: Schema.optionalKey(Schema.Number),
});
export type PacPendingComputer = typeof PacPendingComputerSchema.Type;

export const PacSnapshotSchema = Schema.Struct({
  account: PacAccountStateSchema,
  deviceNode: PacDeviceNodeSchema,
  computers: Schema.Array(PacComputerSchema),
  /** Orders on the way to becoming computers. Absent from hosts that do not report them. */
  pendingComputers: Schema.optionalKey(Schema.Array(PacPendingComputerSchema)),
  /** A website link resolved against the signed-in account. Only one window can claim it. */
  openComputerRequest: Schema.optionalKey(Schema.Number),
  /** False until the account's computers were read once in this run. */
  computersLoaded: Schema.Boolean,
  computersError: Schema.NullOr(Schema.String),
});
export type PacSnapshot = typeof PacSnapshotSchema.Type;

export const PacRouteInfoSchema = Schema.Struct({
  computerId: Schema.String,
  /** The route this device holds for the computer now; null when none is prepared. */
  mode: Schema.NullOr(PacConnectionModeSchema),
  /** Actual path. Both "relay" and the legacy "gateway" path are shown as Relay. */
  path: Schema.Literals(["direct", "relay", "gateway", "unknown"]),
  relayRegion: Schema.NullOr(Schema.String),
  latencyMs: Schema.NullOr(Schema.Number),
  rxBytes: Schema.optionalKey(Schema.Number),
  txBytes: Schema.optionalKey(Schema.Number),
});
export type PacRouteInfo = typeof PacRouteInfoSchema.Type;

export const PacSetConnectionModeInputSchema = Schema.Struct({
  computerId: Schema.String,
  mode: PacConnectionModeSchema,
});

export const PacSetDirectOnlyInputSchema = Schema.Struct({
  computerId: Schema.String,
  enabled: Schema.Boolean,
});

export const PacSetMaxRuntimeModeInputSchema = Schema.Struct({
  computerId: Schema.String,
  maxRuntimeMode: Schema.NullOr(PacRuntimeModeSchema),
});

const ServiceAvailabilityFields = {
  available: Schema.Boolean,
  /** Why not, in the control plane's words. */
  reason: Schema.NullOr(Schema.String),
};

const runtimeUpdateFields = {
  target: Schema.String,
  at: Schema.String,
  percent: Schema.optionalKey(Schema.Number),
  transferred: Schema.optionalKey(Schema.Number),
  total: Schema.optionalKey(Schema.Number),
  bytesPerSecond: Schema.optionalKey(Schema.Number),
};

export const PacRuntimeUpdateStatusSchema = Schema.Union([
  Schema.Struct({
    ...runtimeUpdateFields,
    phase: Schema.Literals([...PAC_PROGRESS_PHASES, "done"]),
  }),
  Schema.Struct({
    ...runtimeUpdateFields,
    phase: Schema.Literal("failed"),
    error: Schema.Literals(PAC_RUNTIME_UPDATE_ERRORS),
  }),
]);
export type PacRuntimeUpdateStatus = typeof PacRuntimeUpdateStatusSchema.Type;

export const PacRuntimeChannelSchema = Schema.Literals(["stable", "dev"]);
export type PacRuntimeChannel = typeof PacRuntimeChannelSchema.Type;

/** A purchased computer as the account page shows it (plan, spec, region, renewal). */
export const PacAccountComputerSchema = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  productName: Schema.String,
  provider: Schema.String,
  vpsManaged: Schema.optionalKey(Schema.Boolean),
  regionName: Schema.NullOr(Schema.String),
  spec: Schema.NullOr(
    Schema.Struct({
      cpu: Schema.NullOr(Schema.Number),
      ramGb: Schema.NullOr(Schema.Number),
      diskGb: Schema.NullOr(Schema.Number),
    }),
  ),
  status: Schema.String,
  interval: Schema.NullOr(Schema.String),
  intervalCount: Schema.Number,
  /** Renewal price in the smallest currency unit. */
  amount: Schema.NullOr(Schema.Number),
  currency: Schema.String,
  /** Paid through, epoch milliseconds. */
  renewsAt: Schema.NullOr(Schema.Number),
  cancelAtPeriodEnd: Schema.Boolean,
  billingMode: Schema.optionalKey(Schema.Literals(["subscription", "prepaid"])),
  billingState: Schema.optionalKey(Schema.Literals(["review", "deletion", "action", "off"])),
  prepaidRenewBy: Schema.optionalKey(Schema.Number),
  nextChargeAt: Schema.optionalKey(Schema.Number),
  runtimeVersion: Schema.NullOr(Schema.String),
  runtimeUpdate: Schema.optionalKey(Schema.NullOr(PacRuntimeUpdateStatusSchema)),
  /** "dev": also installs development builds. Missing from an older control plane or App. */
  runtimeChannel: Schema.optionalKey(PacRuntimeChannelSchema),
  lastSeen: Schema.NullOr(Schema.Number),
});
export type PacAccountComputer = typeof PacAccountComputerSchema.Type;

const runtimeReleasesFields = {
  /** The version pac-agent installs next; null when the control plane has none configured. */
  latest: Schema.NullOr(Schema.String),
  /** Newest first. */
  releases: Schema.Array(
    Schema.Struct({
      version: Schema.String,
      /** YYYY-MM-DD. */
      date: Schema.NullOr(Schema.String),
      highlights: Schema.Array(Schema.Struct({ zh: Schema.String, en: Schema.String })),
      /** The oldest PAC App this release works with fully; missing from an older desktop build. */
      minAppVersion: Schema.optional(Schema.NullOr(Schema.String)),
    }),
  ),
};

/** 实例概览 · 系统版本: the runtime the control plane rolls out and each release's notes. */
export const PacRuntimeReleasesSchema = Schema.Struct({
  ...runtimeReleasesFields,
  /** The development build for computers on that channel, with the notes it adds; missing when none. */
  dev: Schema.optional(Schema.NullOr(Schema.Struct(runtimeReleasesFields))),
});
export type PacRuntimeReleases = typeof PacRuntimeReleasesSchema.Type;

export const PacAccountDetailsSchema = Schema.Struct({
  computers: Schema.Array(PacAccountComputerSchema),
  billing: Schema.Struct(ServiceAvailabilityFields),
  email: Schema.Struct({ ...ServiceAvailabilityFields, address: Schema.NullOr(Schema.String) }),
  /** Missing from an older desktop build or a saved answer; null from an older control plane. */
  runtime: Schema.optional(Schema.NullOr(PacRuntimeReleasesSchema)),
});
export type PacAccountDetails = typeof PacAccountDetailsSchema.Type;

export const PacApiBalanceSchema = Schema.Struct({
  state: Schema.Literals(["active", "exhausted"]),
  limitUsd: Schema.Number,
  spentUsd: Schema.Number,
  remainingUsd: Schema.Number,
  priceCents: Schema.Number,
  canBuy: Schema.Boolean,
});
export type PacApiBalance = typeof PacApiBalanceSchema.Type;

export const PacInvoicesSchema = Schema.Struct({
  ...ServiceAvailabilityFields,
  invoices: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      number: Schema.NullOr(Schema.String),
      amountPaid: Schema.optionalKey(Schema.Number),
      balanceCredit: Schema.optionalKey(Schema.Number),
      dispute: Schema.optionalKey(Schema.Literals(["disputed", "lost"])),
      createdAt: Schema.NullOr(Schema.Number),
      amount: Schema.Number,
      currency: Schema.String,
      status: Schema.String,
      url: Schema.NullOr(Schema.String),
      pdf: Schema.NullOr(Schema.String),
    }),
  ),
});
export type PacInvoices = typeof PacInvoicesSchema.Type;

export const PacSnapshotScheduleKindSchema = Schema.Literals(["off", "daily", "weekly"]);
export type PacSnapshotScheduleKind = typeof PacSnapshotScheduleKindSchema.Type;

export const PacSnapshotScheduleSchema = Schema.Struct({
  schedule: PacSnapshotScheduleKindSchema,
  /** Minutes past midnight UTC. */
  minuteUtc: Schema.Number,
  nextAt: Schema.NullOr(Schema.Number),
  lastError: Schema.NullOr(Schema.String),
});
export type PacSnapshotSchedule = typeof PacSnapshotScheduleSchema.Type;

/** The hosting provider's snapshots of one computer (我的PAC · 快照). */
export const PacComputerSnapshotsSchema = Schema.Struct({
  supported: Schema.Boolean,
  reason: Schema.NullOr(Schema.String),
  snapshots: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      name: Schema.String,
      createdAt: Schema.NullOr(Schema.Number),
      expiresAt: Schema.NullOr(Schema.Number),
      auto: Schema.Boolean,
      restoreBlockedReason: Schema.optionalKey(Schema.String),
    }),
  ),
  schedule: PacSnapshotScheduleSchema,
  keep: Schema.Number,
});
export type PacComputerSnapshots = typeof PacComputerSnapshotsSchema.Type;

/** What the PAC App may ask the provider to do with a purchased computer's power. */
export const PacComputerPowerActionSchema = Schema.Literals([
  "start",
  "shutdown",
  "stop",
  "restart",
  "rescue",
]);
export type PacComputerPowerAction = typeof PacComputerPowerActionSchema.Type;

const recoveryReceipt = {
  id: Schema.String,
  startedAt: Schema.Number,
  updatedAt: Schema.Number,
};
const providerReceipt = {
  ...recoveryReceipt,
  state: Schema.Literals(["pending", "uncertain", "succeeded", "failed"]),
};
const PacSoftActionSchema = Schema.Literals(["restart-runtime", "reset-network"]);
export type PacSoftAction = typeof PacSoftActionSchema.Type;
export const PacSoftRecoverySchema = Schema.Struct({
  actions: Schema.Array(PacSoftActionSchema),
  runtime: Schema.Literals(["ok", "failed", "unknown"]),
  checkedAt: Schema.NullOr(Schema.Number),
  operation: Schema.NullOr(
    Schema.Struct({
      ...recoveryReceipt,
      action: PacSoftActionSchema,
      state: Schema.Literals(["queued", "running", "succeeded", "failed", "expired"]),
    }),
  ),
});
export type PacSoftRecovery = typeof PacSoftRecoverySchema.Type;
const operationId = Schema.String.check(Schema.isUUID());
export const PacSoftRecoveryInputSchema = Schema.Struct({
  computerId: Schema.String.check(Schema.isPattern(/^server-[a-zA-Z0-9-]{1,100}$/u)),
  action: PacSoftActionSchema,
  operationId,
});

/** The last heartbeat's readings; each null where the computer did not report it. */
export const PacComputerMetricsSchema = Schema.Struct({
  diskUsedBytes: Schema.NullOr(Schema.Number),
  diskTotalBytes: Schema.NullOr(Schema.Number),
  memUsedBytes: Schema.NullOr(Schema.Number),
  memTotalBytes: Schema.NullOr(Schema.Number),
  load1: Schema.NullOr(Schema.Number),
  /** CPU busy share, 0–100. */
  cpuPercent: Schema.NullOr(Schema.Number),
  cpuCount: Schema.NullOr(Schema.Number),
});
export type PacComputerMetrics = typeof PacComputerMetricsSchema.Type;

/**
 * A purchased computer as the control plane sees it: the provider's power state, the last
 * heartbeat and its readings, and which power actions apply now (断连诊断页).
 */
export const PacComputerStatusSchema = Schema.Struct({
  serverId: Schema.String,
  provider: Schema.String,
  simulated: Schema.Boolean,
  power: Schema.Literals(["running", "stopped", "rescue", "busy", "error", "unknown"]),
  providerStatus: Schema.NullOr(Schema.String),
  providerError: Schema.NullOr(Schema.String),
  /** False when the provider's API could not be asked. */
  providerReachable: Schema.Boolean,
  providerCheckedAt: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  powerOperation: Schema.optionalKey(
    Schema.NullOr(Schema.Struct({ ...providerReceipt, action: PacComputerPowerActionSchema })),
  ),
  snapshotRestore: Schema.optionalKey(Schema.NullOr(Schema.Struct(providerReceipt))),
  softRecovery: Schema.optionalKey(PacSoftRecoverySchema),
  runtimeUpdate: Schema.optionalKey(Schema.NullOr(PacRuntimeUpdateStatusSchema)),
  details: Schema.optionalKey(
    Schema.Struct({
      managed: Schema.Boolean,
      instanceId: Schema.NullOr(Schema.Number),
      hostname: Schema.NullOr(Schema.String),
      productName: Schema.NullOr(Schema.String),
      regionName: Schema.NullOr(Schema.String),
      createdAt: Schema.NullOr(Schema.Number),
      runtimeVersion: Schema.NullOr(Schema.String),
      ipv6: Schema.NullOr(Schema.String),
      extraIpv4: Schema.Array(Schema.String),
      privateIpv4: Schema.NullOr(Schema.String),
    }),
  ),
  specs: Schema.NullOr(
    Schema.Struct({
      cpu: Schema.NullOr(Schema.Number),
      ramGb: Schema.NullOr(Schema.Number),
      diskGb: Schema.NullOr(Schema.Number),
    }),
  ),
  ipv4: Schema.NullOr(Schema.String),
  actions: Schema.Array(PacComputerPowerActionSchema),
  monitor: Schema.NullOr(
    Schema.Struct({
      state: Schema.Literals(["installing", "ok", "offline", "stopped", "unknown"]),
      lastSeen: Schema.NullOr(Schema.Number),
      metrics: Schema.NullOr(PacComputerMetricsSchema),
      metricsAt: Schema.NullOr(Schema.Number),
      /** Newest first. */
      events: Schema.Array(
        Schema.Struct({
          at: Schema.NullOr(Schema.Number),
          kind: Schema.String,
          message: Schema.String,
        }),
      ),
    }),
  ),
  diagnosis: Schema.Literals([
    "installing",
    "stopped",
    "rescue",
    "error",
    "unresponsive",
    "ok",
    "unknown",
  ]),
  checkedAt: Schema.Number,
});
export type PacComputerStatus = typeof PacComputerStatusSchema.Type;

/** Restricted to the purchased computer's management operations by the native account client. */
export const PacVpsRequestSchema = Schema.Struct({
  computerId: Schema.String,
  locale: Schema.optionalKey(Schema.String),
  path: Schema.String,
  method: Schema.Literals(["GET", "POST", "PATCH", "DELETE"]),
  body: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
});
export type PacVpsRequest = typeof PacVpsRequestSchema.Type;

export const PacComputerPowerInputSchema = Schema.Struct({
  computerId: Schema.String,
  action: PacComputerPowerActionSchema,
  operationId: Schema.optionalKey(operationId),
});

/** The root login of a computer's rescue system. */
export const PacComputerCredentialsSchema = Schema.Struct({
  username: Schema.String,
  password: Schema.String,
  ipv4: Schema.NullOr(Schema.String),
});
export type PacComputerCredentials = typeof PacComputerCredentialsSchema.Type;

/** normal: as `pac` over this device's route; rescue: as root on the rescue system's address. */
export const PacTerminalModeSchema = Schema.Literals(["normal", "rescue"]);
export type PacTerminalMode = typeof PacTerminalModeSchema.Type;
export const PacOpenTerminalInputSchema = Schema.Struct({
  computerId: Schema.String,
  mode: PacTerminalModeSchema,
});

/** Only the main process can resolve an alias to its pinned route or construct an editor URI. */
export const PacEditorRequestSchema = Schema.Union([
  Schema.Struct({
    action: Schema.Literal("open"),
    alias: Schema.String,
    editor: EditorId,
    absolutePath: Schema.NonEmptyString,
    isFile: Schema.Boolean,
  }),
  Schema.Struct({
    action: Schema.Literal("manage"),
    alias: Schema.String,
    editor: Schema.NullOr(EditorId),
  }),
]);
export type PacEditorRequest = typeof PacEditorRequestSchema.Type;

export const PacRenameComputerInputSchema = Schema.Struct({
  computerId: Schema.String,
  label: Schema.String,
});
export const PacSetRuntimeChannelInputSchema = Schema.Struct({
  computerId: Schema.String,
  channel: PacRuntimeChannelSchema,
});
export const PacSetComputerLinkInputSchema = Schema.Struct({
  sourceId: Schema.String,
  targetId: Schema.String,
  linked: Schema.Boolean,
});
export const PacSnapshotActionInputSchema = Schema.Struct({
  computerId: Schema.String,
  action: Schema.Literals(["create", "restore", "delete"]),
  /** The snapshot to restore or delete; the new snapshot's name for create (null: dated). */
  snapshotId: Schema.NullOr(Schema.String),
});
export const PacSetSnapshotScheduleInputSchema = Schema.Struct({
  computerId: Schema.String,
  schedule: PacSnapshotScheduleKindSchema,
  minuteUtc: Schema.Number,
});

/** 「开机即在线」: the device node also runs as a system service, online before anyone signs in. */
export const PacBootOnlineErrorCodeSchema = Schema.Literals([
  "settings_stale",
  "program_missing",
  "stale_program",
  "starting",
  "failed",
  "not_running",
]);
export type PacBootOnlineErrorCode = typeof PacBootOnlineErrorCodeSchema.Type;

export const PacBootOnlineSchema = Schema.Struct({
  /** False where this App or its device node cannot install the service. */
  supported: Schema.Boolean,
  enabled: Schema.Boolean,
  running: Schema.Boolean,
  /** Why the last change did not take effect, such as a declined administrator prompt. */
  error: Schema.NullOr(Schema.String),
  /** Machine-readable reason for a service status error, so the UI can localize it. */
  errorCode: Schema.optional(PacBootOnlineErrorCodeSchema),
  /** Extra detail such as the launchd state, last exit code, or node startup error. */
  errorDetail: Schema.optional(Schema.String),
});
export type PacBootOnline = typeof PacBootOnlineSchema.Type;

export const PacAppWindowTargetSchema = Schema.Struct({
  environmentId: Schema.String,
  appId: Schema.String,
  target: Schema.optional(Schema.String),
  /** The app keeps one window: any of its windows answers, whatever it shows. */
  singleWindow: Schema.optional(Schema.Boolean),
});
export type PacAppWindowTarget = typeof PacAppWindowTargetSchema.Type;

export const PacAppWindowBoundsSchema = Schema.Struct({
  x: Schema.Number,
  y: Schema.Number,
  width: Schema.optional(Schema.Number),
  height: Schema.optional(Schema.Number),
  cursorX: Schema.optional(Schema.Number),
  cursorY: Schema.optional(Schema.Number),
});
export type PacAppWindowBounds = typeof PacAppWindowBoundsSchema.Type;

export const PacAppWindowInputSchema = Schema.Struct({
  environmentId: Schema.String,
  appId: Schema.String,
  title: Schema.String,
  target: Schema.optional(Schema.String),
  singleWindow: Schema.optional(Schema.Boolean),
  bounds: Schema.optional(PacAppWindowBoundsSchema),
  fullscreen: Schema.optional(Schema.Boolean),
  viewId: Schema.optional(Schema.String),
});
export type PacAppWindowInput = typeof PacAppWindowInputSchema.Type;

export const PacOpenAppWindowSchema = Schema.Struct({
  live: Schema.optional(Schema.Boolean),
  environmentId: Schema.String,
  appId: Schema.String,
  title: Schema.String,
  target: Schema.optional(Schema.String),
});
export type PacOpenAppWindow = typeof PacOpenAppWindowSchema.Type;

export const PacAppWindowEventSchema = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("browser-window-state"),
    active: Schema.Boolean,
    fullscreen: Schema.Boolean,
  }),
  Schema.Struct({
    type: Schema.Literal("reopen-browser"),
  }),
  Schema.Struct({
    type: Schema.Literal("state"),
    windows: Schema.Array(PacOpenAppWindowSchema),
  }),
  Schema.Struct({
    type: Schema.Literal("dock-back"),
    window: PacOpenAppWindowSchema,
  }),
  Schema.Struct({
    type: Schema.Literal("closed-by-user"),
    window: PacOpenAppWindowSchema,
  }),
]);
export type PacAppWindowEvent = typeof PacAppWindowEventSchema.Type;

export const PacAppViewCommandSchema = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("mount"),
    id: Schema.String,
    environmentId: Schema.String,
    appId: Schema.String,
  }),
  Schema.Struct({
    type: Schema.Literal("place"),
    id: Schema.String,
    /** With null bounds, only a still-visible slot needs a preview of the hidden view. */
    capture: Schema.optionalKey(Schema.Boolean),
    bounds: Schema.NullOr(
      Schema.Struct({ x: Schema.Int, y: Schema.Int, width: Schema.Int, height: Schema.Int }),
    ),
  }),
  Schema.Struct({ type: Schema.Literal("release"), id: Schema.String }),
]);
export type PacAppViewCommand = typeof PacAppViewCommandSchema.Type;

export interface PacAppWindowsBridge {
  /** Number of recently closed editors the local device can keep in memory. */
  readonly closedWindowLimit?: () => 0 | 1 | 3;
  readonly view?: (command: PacAppViewCommand) => Promise<string | null>;
  readonly open: (input: PacAppWindowInput) => Promise<void>;
  readonly list: () => Promise<ReadonlyArray<PacOpenAppWindow>>;
  readonly dockBack: (target: PacAppWindowTarget) => Promise<void>;
  readonly close: (target: PacAppWindowTarget) => Promise<void>;
  /**
   * The windows sent back to the main window that it has not handled yet. Taking them clears
   * them, so a main window that was still loading when "Return to main window" was clicked
   * picks them up once it is ready.
   */
  readonly takeDockBacks: () => Promise<ReadonlyArray<PacOpenAppWindow>>;
  readonly onEvent: (listener: (event: PacAppWindowEvent) => void) => () => void;
}

/** One user selection. Names are basenames, never paths. Pieces are committed in index order. */
export type PacRemoteDownloadCommand =
  | {
      action: "begin";
      deviceId: string;
      names: readonly string[];
      kind?: "paste" | "folders" | "share";
    }
  | { action: "query"; ticket: string; index: 0; query: PacScreenDriveQuery }
  /** A paste ticket exposes only a bounded, read-only snapshot of the selected folders. */
  | { action: "pack"; ticket: string; index: 0 }
  | { action: "read"; ticket: string; index: 0; offset: number; length: number }
  | {
      action: "write";
      ticket: string;
      index: number;
      offset: number;
      total: number;
      bytes: ArrayBuffer;
    }
  | { action: "finish"; ticket: string; index: number; total: number }
  | { action: "skip"; ticket: string; index: number }
  /** `copy` also puts the saved files on this computer's clipboard; the answer is then "copied". */
  | { action: "end"; ticket: string; copy?: boolean };

/** Returns a ticket, a SHA-256 checkpoint or the saved name. Null always means refused. */
export type PacRemoteDownload = (command: PacRemoteDownloadCommand) => Promise<string | null>;

export const PacGitHubTaskQuerySchema = Schema.Struct({
  repository: Schema.String,
  tab: Schema.Literals(["prs", "issues"]),
  state: Schema.Literals(["all", "open", "merged", "closed"]),
  cursor: Schema.NullOr(Schema.String),
});
export type PacGitHubTaskQuery = typeof PacGitHubTaskQuerySchema.Type;
export const PacGitHubTasksSchema = Schema.Struct({
  nodes: Schema.Array(
    Schema.Struct({
      __typename: Schema.Literals(["PullRequest", "Issue"]),
      title: Schema.String,
      url: Schema.String,
      number: Schema.Number,
      closed: Schema.Boolean,
      updatedAt: Schema.String,
      author: Schema.optional(Schema.NullOr(Schema.Struct({ login: Schema.String }))),
      merged: Schema.optional(Schema.Boolean),
      isDraft: Schema.optional(Schema.Boolean),
      headRefName: Schema.optional(Schema.String),
      baseRefName: Schema.optional(Schema.String),
    }),
  ),
  pageInfo: Schema.Struct({ hasNextPage: Schema.Boolean, endCursor: Schema.NullOr(Schema.String) }),
});
export type PacGitHubTasks = typeof PacGitHubTasksSchema.Type;

export interface DesktopPacBridge {
  /** Main PAC window on desktop platforms with a local unlock path. */
  lockClient?(): Promise<boolean>;
  assistance?(request: PacAssistanceLocalRequest): Promise<PacAssistanceState>;
  assistanceSettings?(request: PacAssistanceSettingsRequest): Promise<PacAssistanceSettings>;
  assistanceFavorites?(request: PacAssistanceFavoritesRequest): Promise<PacAssistanceFavorites>;
  onAssistanceStop?(listener: () => void): () => void;
  readonly notch?: PacNotchBridge;
  remoteScreen?: PacRemoteScreenBridge;
  remoteDownload?: PacRemoteDownload;
  appWindows?: PacAppWindowsBridge;
  /** 「开机即在线」 as the system has it now. */
  getBootOnline?: () => Promise<PacBootOnline>;
  /** Installs or removes the system service; the system asks for an administrator first. */
  setBootOnline?: (enabled: boolean) => Promise<PacBootOnline>;
  getSnapshot: () => Promise<PacSnapshot>;
  /** A one-use handoff to the same desktop window during a BOTS reload. */
  watchBotReload?: (input: { readonly origin: string; readonly binding: string }) => Promise<void>;
  takeBotReload?: () => Promise<{
    readonly url: string;
    readonly binding: string;
    readonly environmentId: string;
  } | null>;
  captureAppDesktopFrame?: (bounds: {
    x: number;
    y: number;
    width: number;
    height: number;
  }) => Promise<string | null>;
  getLocalWallpaper?: () => Promise<string | null>;
  /** Opens the native OS folder dialog on this machine regardless of local backend settings. */
  pickLocalFolder?: (initialPath?: string | null) => Promise<string | null>;
  onSnapshot: (listener: (snapshot: PacSnapshot) => void) => () => void;
  /** Opens the system browser; the snapshot turns "signed-in" when the callback arrives. */
  signIn: () => Promise<void>;
  signInOnPhone?: (method: "google" | "other") => Promise<void>;
  openLoginPage?: (path: "/privacy" | "/terms" | "/support") => Promise<void>;
  copySignInLink: () => Promise<void>;
  /** Finishes the waiting sign-in with the code from the browser page; failures land in the snapshot. */
  submitSignInCode?: (code: string) => Promise<void>;
  signOut: () => Promise<void>;
  refreshComputers: () => Promise<PacSnapshot>;
  takeComputerLink?: (request: number) => Promise<string | null>;
  /** Explicit retry for this device only. Background refreshes must not reclaim a registration. */
  retryDeviceNode?: () => Promise<PacSnapshot>;
  /** Prepares this device's route to the computer and returns the ssh target to register. */
  connect: (computerId: string) => Promise<PacComputer>;
  /** Drops this device's route: stops its first hop and deletes the key files. */
  disconnect: (computerId: string) => Promise<void>;
  getRouteInfo: (computerId: string, passive?: boolean) => Promise<PacRouteInfo>;
  /** Remaining time for an active repair of this verified local SSH forward. */
  getSshRecoveryMs?: (httpBaseUrl: string) => Promise<number>;
  /** The phone has a network path. This does not imply the server is reachable. */
  hasUsableNetworkPath?: () => Promise<boolean>;
  /** Asks another device of the account for a pairing code and a local address to reach it. */
  pairDevice: (hostname: string) => Promise<PacDevicePairing>;
  /** Removes an offline device of the account from the account network, by its `nodeId`. */
  removeAccountDevice: (nodeId: string) => Promise<PacSnapshot>;
  /** Makes a one-time install command for a computer that does not run the App. */
  createDeviceInstall: () => Promise<PacDeviceInstall>;
  /** Flips 「允许云电脑控制这台设备」 on this device and tells the account. */
  setCloudControl: (enabled: boolean) => Promise<PacSnapshot>;
  setGatewayControl: (enabled: boolean) => Promise<PacSnapshot>;
  /** What cloud computers did on this device over SSH lately, newest first. */
  getCloudControlActivity: () => Promise<ReadonlyArray<PacCloudControlActivity>>;
  /** The device node's own log lately, newest first: joining, and gateway channels being set up. */
  listGitHubTasks?: (query: PacGitHubTaskQuery) => Promise<PacGitHubTasks | null>;
  getDeviceConnectionLog: () => Promise<ReadonlyArray<PacNodeLogEntry>>;
  /** Flips 「允许云电脑查看屏幕并操作键鼠」 on this device. */
  setScreenControl: (enabled: boolean) => Promise<PacSnapshot>;
  /** Asks the node again what macOS allows it (after the person changed System Settings). */
  refreshScreenControl: () => Promise<PacSnapshot>;
  /** Has macOS prompt for the permission on behalf of the node and opens its System Settings pane. */
  requestScreenPermission: (permission: PacScreenPermission) => Promise<PacSnapshot>;
  /** Asks the control plane again whether the cloud computer confirmed the requested mode. */
  getConnectionStatus: (computerId: string) => Promise<PacComputer>;
  acknowledgeDirect: (computerId: string, explicit?: boolean) => Promise<void>;
  setConnectionMode: (computerId: string, mode: PacConnectionMode) => Promise<PacComputer>;
  /** Refuses relays on this device within Auto. Absent where the host cannot enforce it. */
  setDirectOnly?: (computerId: string, enabled: boolean) => Promise<PacComputer>;
  setMaxRuntimeMode: (
    computerId: string,
    maxRuntimeMode: PacRuntimeMode | null,
  ) => Promise<PacComputer>;
  /** Subscriptions and computers with plan, spec and region (设置 · 账户与用量). */
  markOnboardingComplete?: (email: string) => Promise<void>;
  profile: (input: PacProfileInput) => Promise<PacProfile>;
  getAccountDetails: () => Promise<PacAccountDetails>;
  getApiUsage?: (days: 1 | 7 | 30) => Promise<unknown>;
  getApiBalance?: () => Promise<PacApiBalance>;
  /** Public PAC Router catalog. The renderer validates model rates before display. */
  routerModels?: () => Promise<unknown>;
  apiCheckout?: (locale?: string) => Promise<string>;
  getInvoices: () => Promise<PacInvoices>;
  renameComputer: (computerId: string, label: string) => Promise<PacAccountComputer>;
  /** Whether a computer also installs ACO development builds. Absent in older Apps. */
  setRuntimeChannel?: (
    computerId: string,
    channel: PacRuntimeChannel,
  ) => Promise<PacAccountComputer>;
  /** Lets one cloud computer of the account connect to another, or takes that back. Absent in older Apps. */
  setComputerLink?: (sourceId: string, targetId: string, linked: boolean) => Promise<void>;
  getComputerSnapshots: (computerId: string) => Promise<PacComputerSnapshots>;
  /** create: `snapshotId` is the new snapshot's name (null for a dated one). */
  snapshotAction: (
    computerId: string,
    action: "create" | "restore" | "delete",
    snapshotId: string | null,
  ) => Promise<PacComputerSnapshots>;
  setSnapshotSchedule: (
    computerId: string,
    schedule: PacSnapshotScheduleKind,
    minuteUtc: number,
  ) => Promise<PacSnapshotSchedule>;
  vpsRequest?: (input: PacVpsRequest) => Promise<unknown>;
  /** The provider's power state and the last heartbeat's readings; missing in older shells. */
  issueSpaceGrant?: (computerId: string, challenge: string) => Promise<string>;
  getComputerStatus?: (computerId: string) => Promise<PacComputerStatus>;
  /** Asks the provider to change the computer's power; resolves to the new status. */
  computerPower?: (
    computerId: string,
    action: PacComputerPowerAction,
    operationId?: string,
  ) => Promise<PacComputerStatus>;
  recoverComputer?: (
    computerId: string,
    action: PacSoftAction,
    operationId: string,
  ) => Promise<PacSoftRecovery>;
  /** The root login of the computer, for its rescue system. */
  getComputerRootCredentials?: (computerId: string) => Promise<PacComputerCredentials>;
  /** Opens the system terminal with an SSH session to the computer (desktop only). */
  openComputerTerminal?: (computerId: string, mode: PacTerminalMode) => Promise<void>;
  editorSsh?: (request: PacEditorRequest) => Promise<boolean>;
  /** Check the existing authorized route without starting a local Agent. */
  checkComputer?: (computerId: string) => Promise<PacComputerChecks>;
  /** Desktop only. Send the reviewed summary to Codex on this device. */
  diagnoseComputer?: (computerId: string, report: PacDiagnosticReport) => Promise<string>;
  /**
   * 连接器 sign-in for services that only redirect to 127.0.0.1: listens there once and resolves
   * with the full callback URL (null on timeout or cancel).
   */
  catchOAuthRedirect: (redirectUri: string, authorizeUrl?: string) => Promise<string | null>;
  /** The iOS App presents the sign-in sheet after the callback listener is ready. */
  opensOAuthOnDevice?: boolean;
  /** Only native clients can take the user to app-specific notification settings. */
  openNotificationSettings?: () => Promise<boolean>;
  /** A user-initiated capture of the visible PAC page, delivered to the existing draft coordinator. */
  captureCurrentView?: () => Promise<void>;
  cancelOAuthRedirect: () => Promise<void>;
  /**
   * CLI 工具 of the device the App runs on (a `PacCliToolsReport` from @t3tools/pac-contracts);
   * missing in builds without it.
   */
  getCliTools?: (refresh: boolean) => Promise<unknown>;
  /** Upgrades one of them; resolves to a `PacCliToolUpdateResult`. */
  updateCliTool?: (id: string) => Promise<unknown>;
  /**
   * The oldest App the connected cloud computer's ACO works with fully (null: none). The update
   * feed then offers that version even outside a staged rollout (`x-pac-min-version`).
   */
  setRequiredAppVersion?: (version: string | null) => Promise<void>;
  /** Relaunch this PAC App after all windows approve, without installing an update. */
  restartPacApp?: () => Promise<void>;
  /** Hold a positive vote until released. Call veto if cloud work invalidates it before shutdown. */
  onRestartRequest?: (listener: (reserve: boolean, veto?: () => void) => boolean) => () => void;
}

/** Only the action reply carries these codes in DesktopUpdateActionResult.state.message.
 * A state broadcast or device status must remain readable without the PAC renderer. */
export const PAC_INSTALL_REASON = {
  changed: "PAC_INSTALL_CHANGED",
  unavailable: "PAC_INSTALL_UNAVAILABLE",
  missing: "PAC_INSTALL_MISSING",
  busy: "PAC_INSTALL_BUSY",
} as const;
export type PacInstallReason = keyof typeof PAC_INSTALL_REASON;

// Older shells sent the English UI text as the refusal. Keep that protocol frozen.
const LEGACY_PAC_INSTALL_MESSAGE = {
  changed: "The PAC App update changed. Review the available version before restarting.",
  unavailable: "Could not verify this PAC App update. Check for updates again.",
  missing: "The downloaded update is missing. Download it again before restarting.",
  busy: "A cloud update is pending. Check its progress before restarting PAC App.",
} as const satisfies Record<PacInstallReason, string>;

export const PAC_INSTALL_MESSAGE = {
  changed: "The PAC update changed. Review the available version before restarting.",
  unavailable: "Could not verify this PAC update. Check for updates again.",
  missing: LEGACY_PAC_INSTALL_MESSAGE.missing,
  busy: "A cloud update is pending. Check its progress before restarting PAC.",
} as const satisfies Record<PacInstallReason, string>;

export function pacInstallReason(message: string | null | undefined): PacInstallReason | null {
  if (!message) return null;
  for (const reason of Object.keys(PAC_INSTALL_REASON) as PacInstallReason[]) {
    if (
      message === PAC_INSTALL_REASON[reason] ||
      message === PAC_INSTALL_MESSAGE[reason] ||
      message === LEGACY_PAC_INSTALL_MESSAGE[reason]
    ) {
      return reason;
    }
  }
  return /^Could not check for \S+ again\.$/u.test(message) ? "unavailable" : null;
}

declare module "@t3tools/contracts" {
  export interface DesktopBridge {
    // PAC: account and connection bridge, present only in the PAC App.
    pac?: DesktopPacBridge;
  }
}
