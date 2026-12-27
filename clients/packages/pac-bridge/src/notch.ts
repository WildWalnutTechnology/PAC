import { EnvironmentId, ThreadId, RuntimeRequestId } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

const HudAgentSchema = Schema.Struct({
  key: Schema.String,
  provider: Schema.String,
  name: Schema.String,
  computer: Schema.String,
  windows: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      label: Schema.String,
      used: Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 100 })),
      reset: Schema.optionalKey(Schema.String),
    }),
  ),
  balance: Schema.optionalKey(Schema.String),
});
export type HudAgent = typeof HudAgentSchema.Type;

export const DesktopNotchToneSchema = Schema.Literals([
  "approval",
  "input",
  "guest",
  "working",
  "failed",
  "plan",
  "done",
]);
export type DesktopNotchTone = typeof DesktopNotchToneSchema.Type;

/** One thread as the macOS notch shows it; strings arrive translated. */
export const DesktopNotchThreadSchema = Schema.Struct({
  environmentId: EnvironmentId,
  threadId: ThreadId,
  provider: Schema.String.check(Schema.isMaxLength(128)),
  agentKey: Schema.optionalKey(Schema.String),
  question: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(300))),
  approval: Schema.optionalKey(
    Schema.Struct({
      requestId: RuntimeRequestId,
      detail: Schema.String.check(Schema.isMaxLength(500)),
      status: Schema.Literals(["ready", "sending", "failed"]),
    }),
  ),
  title: Schema.String.check(Schema.isMaxLength(512)),
  project: Schema.NullOr(Schema.String.check(Schema.isMaxLength(256))),
  tone: DesktopNotchToneSchema,
  label: Schema.String.check(Schema.isMaxLength(64)),
});
export type DesktopNotchThread = typeof DesktopNotchThreadSchema.Type;

export const DesktopNotchBotPoseSchema = Schema.Literals([
  "running",
  "thinking",
  "searching",
  "computerRunning",
  "controllingComputer",
]);

const HudLive = Schema.Struct({
  scope: Schema.String,
  user: Schema.optionalKey(
    Schema.Struct({ name: Schema.String, avatar: Schema.optionalKey(Schema.String) }),
  ),
  devices: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      name: Schema.String,
      cloud: Schema.Boolean,
      online: Schema.Boolean,
      control: Schema.Boolean,
      receive: Schema.Boolean,
    }),
  ),
  telemetry: Schema.optionalKey(
    Schema.Struct({
      cpu: Schema.Array(Schema.Number),
      memory: Schema.Array(Schema.Number),
      latencyMs: Schema.optionalKey(Schema.Array(Schema.Number)),
      preview: Schema.optionalKey(Schema.String),
    }),
  ),
  bots: Schema.Array(
    Schema.Struct({ id: Schema.String, name: Schema.String, avatar: Schema.String }),
  ),
  runs: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      botId: Schema.String,
      name: Schema.String,
      avatar: Schema.String,
      title: Schema.String,
      waiting: Schema.Literals(["approval", "input", "working"]),
      pose: Schema.optionalKey(DesktopNotchBotPoseSchema),
    }),
  ),
  transfer: Schema.optionalKey(
    Schema.Struct({
      id: Schema.String,
      name: Schema.String,
      received: Schema.Int,
      progress: Schema.Number,
      status: Schema.Literals(["reading", "sending", "done", "failed"]),
    }),
  ),
  notice: Schema.optionalKey(Schema.String),
});

export const DesktopNotchStateSchema = Schema.Struct({
  live: Schema.optionalKey(HudLive),
  agents: Schema.optionalKey(Schema.Array(HudAgentSchema)),
  terms: Schema.optionalKey(
    Schema.Struct({
      empty: Schema.String,
      unavailable: Schema.String,
      balance: Schema.String,
      used: Schema.String,
      resets: Schema.String,
    }),
  ),
  locale: Schema.optionalKey(Schema.String),
  threads: Schema.Array(DesktopNotchThreadSchema).check(Schema.isMaxLength(100)),
  /** Threads past the display limit. */
  moreCount: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100_000 })),
  labels: Schema.Struct({
    sessions: Schema.String,
    approve: Schema.String,
    decline: Schema.String,
    failure: Schema.String,
    open: Schema.String.check(Schema.isMaxLength(64)),
    dismiss: Schema.String.check(Schema.isMaxLength(64)),
  }),
});
export type DesktopNotchState = typeof DesktopNotchStateSchema.Type;

export const DesktopNotchActionSchema = Schema.Union([
  Schema.Struct({ type: Schema.Literal("observe"), active: Schema.Boolean }),
  Schema.Struct({
    type: Schema.Literals(["device", "bot"]),
    scope: Schema.String,
    id: Schema.String,
  }),
  Schema.Struct({
    type: Schema.Literal("file"),
    scope: Schema.String,
    id: Schema.String,
    target: Schema.Literals(["cloud", "device", "bot"]),
    targetId: Schema.String,
    name: Schema.String.check(Schema.isMaxLength(255)),
    size: Schema.Int,
    offset: Schema.Int,
    bytes: Schema.Uint8Array.check(Schema.isMaxLength(2097152)),
  }),
  Schema.Struct({
    type: Schema.Literals(["open", "dismiss"]),
    environmentId: EnvironmentId,
    threadId: ThreadId,
  }),
  Schema.Struct({
    type: Schema.Literal("approval"),
    environmentId: EnvironmentId,
    threadId: ThreadId,
    requestId: RuntimeRequestId,
    decision: Schema.Literals(["accept", "decline"]),
  }),
]);
export type DesktopNotchAction = typeof DesktopNotchActionSchema.Type;

export interface PacNotchBridge {
  setState: (state: DesktopNotchState | null) => Promise<void>;
  onAction: (listener: (action: DesktopNotchAction) => void) => () => void;
}
