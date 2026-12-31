/** 03 Bot and 01 · 1.11 公网入口. */
import { CAPABILITY_PACKS } from "./packs.ts";
import type { ToolInfo } from "./toolkit.ts";

export const BOTS = {
  list: "/pac/bots", // GET -> { bots: Bot[] } ; POST BotCreate -> Bot
  one: (id: string) => `/pac/bots/${encodeURIComponent(id)}`, // GET Bot ; PATCH BotUpdate ; DELETE
  persona: (id: string) => `/pac/bots/${encodeURIComponent(id)}/persona`, // POST { instructions } -> Persona (new version)
  pause: (id: string) => `/pac/bots/${encodeURIComponent(id)}/pause`, // POST { paused: boolean }
  channels: "/pac/channels", // GET ?kind= -> { channels: Channel[] } ; POST { kind, botIds, title? } -> Channel
  channel: (id: string) => `/pac/channels/${encodeURIComponent(id)}`, // PATCH { botIds?, title? } -> group Channel ; DELETE (group chats only)
  messages: (id: string) => `/pac/channels/${encodeURIComponent(id)}/messages`, // GET ?after= -> { messages } ; POST MessagePost -> ChannelMessage
  followUps: (id: string) => `/pac/channels/${encodeURIComponent(id)}/follow-ups`,
  tasks: "/pac/tasks", // GET ?botId=&status= -> { tasks: Task[] }
  task: (id: string) => `/pac/tasks/${encodeURIComponent(id)}`, // GET Task ; POST { action: BotTaskAction, toBot? }
  deliveries: "/pac/deliveries", // GET ?botId=&channelId=&triggerId= -> { deliveries: Delivery[] }
  reviewedMessages: (id: string) => `/pac/channels/${encodeURIComponent(id)}/reviewed-messages`,
  limitedMessages: (id: string) => `/pac/channels/${encodeURIComponent(id)}/limited-messages`,
  triggers: "/pac/triggers", // GET/POST Trigger
  webhook: (hookId: string) => `/pac/hooks/${encodeURIComponent(hookId)}`, // POST external event (ingress)
} as const;
export type PermissionMode = "supervised" | "auto-accept-edits" | "auto" | "full-access";
export type SkillLearningMode = "ask" | "auto" | "off";
/** Bot-specific selections. Omitted tool selections use the built-in desktop and collaboration tools. */
export interface BotCapabilitySelection {
  selectedTools?: string[];
  selectedSkills?: string[];
  selectedServers?: string[];
  /** Selecting a pack grants its current tools and guide. Later additions require a new decision. */
  selectedPacks?: string[];
}
export interface BotPackTool {
  packId: string;
  name: string;
  readOnly: boolean;
}
export interface BotToolPolicy {
  revision: number;
  source: "default" | "explicit" | "legacy" | "imported";
  denied: string[];
  packTools: BotPackTool[];
  /** Previously implicit collaboration grants left off by the migration. */
  legacyRemoved?: string[];
}

export function botPackTools(
  packIds: readonly string[],
  catalog: readonly (Pick<ToolInfo, "name" | "readOnly"> &
    Partial<Pick<ToolInfo, "provider" | "source">>)[],
): BotPackTool[] {
  const tools: BotPackTool[] = [];
  for (const id of packIds) {
    const app = id.startsWith("app:");
    if (!app && !CAPABILITY_PACKS.some((pack) => pack.id === id)) continue;
    const provider = app ? id.slice(4) : id;
    const matches = catalog.filter(
      (tool) => tool.provider === provider && tool.source === (app ? "app" : "mcp"),
    );
    if (app && matches.length)
      for (const name of ["pac_desktop_open", "pac_app_open"])
        tools.push({ packId: id, name, readOnly: name === "pac_app_open" });
    for (const { name, readOnly } of matches) tools.push({ packId: id, name, readOnly });
  }
  return tools;
}

/** Compare both pack and tool names. A new action or a read becoming a write needs review. */
export function botPackToolMatcher(grants: readonly BotPackTool[]) {
  const byKey = new Map(grants.map((grant) => [grant.packId + "\0" + grant.name, grant.readOnly]));
  return (tool: BotPackTool) => {
    const readOnly = byKey.get(tool.packId + "\0" + tool.name);
    return readOnly === false || (readOnly === true && tool.readOnly);
  };
}

export function resolveBotTools(
  bot: BotCapabilitySelection & { toolPolicy?: BotToolPolicy },
  current: readonly BotPackTool[] = [],
) {
  const policy = bot.toolPolicy;
  const denied = new Set(policy?.denied);
  const tools = new Set<string>(bot.selectedTools ?? DEFAULT_BOT_TOOLS);
  // Only untouched defaults track new tools. Explicit, legacy and
  // imported grants stay fixed, and revocations below always win.
  if (
    policy?.source === "default" &&
    [
      LEGACY_DEFAULT_BOT_TOOLS,
      WORK_MAP_BOT_TOOLS,
      SPACE_BOT_TOOLS,
      VAULT_BOT_TOOLS,
      SESSION_BOT_TOOLS,
      FILE_BOT_TOOLS,
    ].some(
      (snapshot) => tools.size === snapshot.length && snapshot.every((name) => tools.has(name)),
    )
  ) {
    for (const name of DEFAULT_BOT_TOOLS) tools.add(name);
  }
  const packs = new Set(bot.selectedPacks);
  const granted = botPackToolMatcher(policy?.packTools ?? []);
  const packTools = current.filter(
    (tool) => packs.has(tool.packId) && !denied.has(tool.name) && granted(tool),
  );
  for (const tool of packTools) tools.add(tool.name);
  for (const name of denied) tools.delete(name);
  const pending = current.filter(
    (tool) => packs.has(tool.packId) && !tools.has(tool.name) && !denied.has(tool.name),
  );
  return { tools: [...tools], pending, packTools };
}
export const BOT_DISCOVERY_TOOLS: readonly string[] = [
  "pac_task_context",
  "pac_tools_search",
  "pac_tools_describe",
  "pac_call",
  "pac_skills_search",
  "pac_skills_read",
  "pac_servers_search",
  "pac_packs_list",
];
/** Keep this snapshot fixed for upgrades from unversioned Bot profiles. */
export const LEGACY_DEFAULT_BOT_TOOLS = [
  "pac_computer_use",
  "pac_computer_status",
  "pac_computer_snapshot",
  "pac_computer_input",
  "pac_computer_window_list",
  "pac_computer_window_focus",
  "pac_computer_launch",
  "pac_computer_clipboard_read",
  "pac_computer_clipboard_write",
  "pac_bot_list",
  "pac_bot_create",
  "pac_bot_send",
  "pac_group_list",
  "pac_group_create",
  "pac_group_invite",
  "pac_group_send",
  "pac_task_assign",
  "pac_task_handoff",
  "pac_channel_post",
  "pac_channel_history",
  "pac_bot_memory_recall",
  "pac_bot_document_update",
  "pac_bot_skill_save",
  "pac_bot_run_quiet",
  "pac_bot_instructions_update",
  "pac_bot_schedule_set",
  "pac_task_update",
] as const;
const WORK_MAP_BOT_TOOLS = [
  ...LEGACY_DEFAULT_BOT_TOOLS,
  "pac_space_work_list",
  "pac_space_work_report",
] as const;
const SPACE_BOT_TOOLS = [...WORK_MAP_BOT_TOOLS, "pac_space_delegate", "pac_space_result"] as const;
const VAULT_BOT_TOOLS = [
  ...SPACE_BOT_TOOLS,
  "pac_vault_list",
  "pac_vault_get",
  "pac_vault_save",
] as const;
export const BOT_SESSION_TOOLS = [
  "pac_session_targets",
  "pac_session_start",
  "pac_session_list",
  "pac_session_read",
  "pac_session_send",
  "pac_session_stop",
] as const;
const SESSION_BOT_TOOLS = [...VAULT_BOT_TOOLS, ...BOT_SESSION_TOOLS] as const;
export const BOT_FILE_TOOLS = [
  "pac_file_register_artifact",
  "pac_file_search",
  "pac_file_meta",
  "pac_file_trash",
  "pac_file_restore",
  "pac_file_trash_purge",
  "pac_file_open",
] as const;
const FILE_BOT_TOOLS = [...SESSION_BOT_TOOLS, ...BOT_FILE_TOOLS] as const;
export const DEFAULT_BOT_TOOLS = [...FILE_BOT_TOOLS, "pac_space_plan"] as const;
/** Native approval levels after the driver and computer ceilings have been applied. */
export interface BotApprovals {
  modes: PermissionMode[];
  defaultMode: PermissionMode;
  directMode?: PermissionMode;
  model?: string;
}

export function botApprovalModes(driver: string | undefined): PermissionMode[] {
  if (driver === "claudeAgent") return ["supervised", "auto-accept-edits", "auto", "full-access"];
  if (driver === "codex") return ["supervised", "auto", "full-access"];
  return ["supervised"];
}

export interface Bot extends BotCapabilitySelection {
  approvals?: BotApprovals;
  /** Server-owned snapshot. Absent on older ACO versions. */
  toolPolicy?: BotToolPolicy;
  botId: string;
  name: string;
  avatar?: string;
  /** Native identity and pre-theme look for Bots imported from the home app. */
  homeLook?: {
    id: string;
    color?: string;
    mascotBody?: string;
    mascotMaterial?: string;
    mascotBodyColor?: string;
  };
  role: string;
  defaultProjectPath?: string;
  harness?: string; // provider instance id, e.g. "claudeAgent"
  model?: string;
  /** Reasoning / thinking level (e.g. "low", "medium", "high", "xhigh", "max"); omitted = model default. */
  effort?: string;
  /** Model speed tier ("standard", "fast" or "ultrafast"); omitted = model default. */
  speed?: string;
  permissionMode: PermissionMode;
  personaVersion: number;
  concurrency: number;
  autoStart: boolean;
  paused: boolean;
  createdAt: string;
  /** Projects besides the default one the bot may open threads in (3.11). */
  allowedProjects?: string[];
  /** Auto-decline an approval nobody answered after this many seconds (3.11). */
  approvalTimeoutSec?: number;
  /** permissionMode capped by the computer's ceiling: what threads actually run with. */
  effectivePermissionMode?: PermissionMode;
  /** Group in the Bot list: one of BOT_GROUPS or a label of your own; none = 其他. */
  group?: string;
  /** Whether background review proposes/saves reusable skills ("ask" default, "auto", or "off"). */
  skillLearningMode?: SkillLearningMode;
  /**
   * 出口 IP: the public IPv4 address (one of EGRESS.addresses) the bot's browser and its CLI's
   * requests leave from; omitted = the computer's default. An address no longer on the computer
   * falls back to the default.
   */
  egressIp?: string;
  /** What the list and the right panel show; filled by GET /pac/bots and GET /pac/bots/:id. */
  activity?: BotActivity;
}
/** The built-in groups of the Bot list (each also accepts a label of your own). */
export const BOT_GROUPS = ["routine", "engineering", "external"] as const;
export type BotStatus = "idle" | "running" | "waiting" | "error" | "paused";
export interface BotActivity {
  status: BotStatus;
  runningAction?: RunningAction;
  lastCompletedAt?: string;
  /** The bot's own direct channel (the conversation on the Bot page). */
  channelId?: string;
  /** Status includes work in other channels. Older ACO versions omit this distinction. */
  hasDirectRun?: boolean;
  pendingApproval?: { messageId: string; title: string; waitingOn?: "approval" | "question" };
  /** One entry per active group, including questions that outlive the original run. */
  groupRuns?: Array<{
    channelId: string;
    waitingOn?: "approval" | "question";
    messageId?: string;
  }>;
  unread?: boolean;
  lastMessage?: {
    messageId?: string;
    body: string;
    at: string;
    senderKind: ChannelMessage["sender"]["kind"];
    /** Only for a settled card. The sidebar never receives the user's answer here. */
    approvalOutcome?: Pick<ApprovalCardData, "status" | "decision" | "answeredIn">;
  };
  /** The first enabled schedule trigger. */
  schedule?: { triggerId: string; cron: string; enabled: boolean };
  /** Next time a schedule trigger fires (ISO), when one is enabled. */
  nextRunAt?: string;
  /** The error of the newest delivery, when it failed. */
  lastError?: string;
  queued: number;
  /** Titles of the bot's external IM connections (飞书 / Slack / Telegram / webhook). */
  imConnections?: string[];
  /** The bot's working folder, relative to the home directory (its 资料库). */
  libraryPath?: string;
}
export interface BotCreate extends BotCapabilitySelection {
  name: string;
  role: string;
  instructions?: string;
  defaultProjectPath?: string;
  harness?: string;
  model?: string;
  effort?: string;
  speed?: string;
  permissionMode?: PermissionMode;
  allowedProjects?: string[];
  approvalTimeoutSec?: number;
  group?: string;
  skillLearningMode?: SkillLearningMode;
  avatar?: string;
  /** null or omitted: the computer's default address. */
  egressIp?: string | null;
}
export type BotUpdate = Partial<
  Omit<
    Bot,
    | "approvals"
    | "toolPolicy"
    | "botId"
    | "createdAt"
    | "personaVersion"
    | "harness"
    | "model"
    | "effort"
    | "speed"
    | "egressIp"
  >
> & {
  /** null restores the Bot default in the direct conversation. */
  directPermissionMode?: PermissionMode | null;
  toolRevision?: number;
  /** Also blocks tools granted by a pack. Re-selecting one directly clears that denial. */
  revokeTools?: string[];
  /** Constrain newly selected packs to the tools the person reviewed. */
  packPreview?: BotPackTool[];
  harness?: string | null;
  model?: string | null;
  effort?: string | null;
  speed?: string | null;
  /** null: back to the computer's default address. */
  egressIp?: string | null;
};
export interface Persona {
  botId: string;
  version: number;
  instructions: string;
  createdAt: string;
}
export interface Channel {
  channelId: string;
  kind: "direct" | "group" | "im";
  title: string;
  botIds: string[];
  /** Shared project workspace bound to a group channel; all group turns run here when set. */
  projectPath?: string;
  createdAt: string;
}
export interface ChannelList {
  supportsTopics?: boolean;
  channels: Channel[];
  supportsGroupRouting?: boolean;
}
export interface ChannelMessage {
  reaction?: string;
  messageId: string;
  channelId: string;
  sender: { kind: "user" | "bot" | "system"; id: string; label: string };
  body: string;
  replyTo?: string;
  /** The delivery that produced this result, including failures before a thread was created. */
  deliveryId?: string;
  attachments?: Attachment[];
  /** link to the thread or turn that produced it ("查看过程") */
  threadRef?: { deliveryId?: string; threadId: string; turnId?: string; projectId?: string };
  card?: {
    kind:
      | "progress"
      | "approval"
      | "artifact"
      | "handoff"
      | "persona"
      | "document"
      | "skill_proposal"
      | "delegation"
      | "continuation"
      | "superseded"
      | "quiet_run"
      | "bot_event";
    data: unknown;
  };
  createdAt: string;
}
/** A file attached to a message; a bot reply lists the files its run saved. */
export interface Attachment {
  path: string;
  /** Issued by the file service for registered outputs. Never accept these from a message post. */
  artifactId?: number;
  versionId?: string;
  title?: string;
  /** Path relative to the home directory, when the file is under it (opens in the Files page). */
  homePath?: string;
  size?: number;
}
/** The person opts in before starting a supervised, direct task. */
export interface DeliveryAgreement {
  kind: "reply" | "files";
  dueAt: string;
}
/** Scoped to the root task, including retries, handoffs and delegated turns. */
export interface TaskLimits {
  maxStarts: number;
  timeoutSec: number;
  /** Independent of the execution timeout. Only a human may accept the agreed output. */
  review?: { kind: DeliveryAgreement["kind"]; dueInSec: number };
  /** Reject the request before creating work if the executor cannot prove native isolation. */
  requireIsolation?: true;
  /** Stop on observed main-turn usage. Providers can report late or omit usage. */
  stopAtReportedTokens?: number;
  /** Applies to registered PAC tools only. Empty lists explicitly deny access. */
  pacTools?: readonly string[];
  maxPacCalls?: number;
  /** Only exact node IDs for single-device pac_device_* calls. */
  deviceIds?: readonly string[];
}
export interface BotFollowUp {
  deliveryId: string;
  mode: "steer" | "queue";
}
export interface MessagePost {
  followUp?: BotFollowUp;
  limits?: TaskLimits;
  body: string;
  to?: string; // explicit single recipient
  toBotIds?: string[]; // group only: address these members together
  /** Guard the recipient preview without overriding routing or binding a reply to the wrong task. */
  expectedRecipientIds?: readonly string[];
  replyTo?: string; // same-channel message ID
  attachments?: Attachment[];
  sourceEventKey?: string; // dedupe key for external sources
}
export type DeliveryStatus =
  | "queued"
  | "starting"
  | "running"
  | "completed"
  | "failed"
  | "interrupted"
  | "cancelled";
export interface BotRunDetails {
  /** Display label of the provider sign-in observed when PAC first saw this run. */
  accountLabel?: string;
  runId: string;
  provider: string;
  requestedModel: string;
  executedModel?: string;
  effort?: string;
  speed?: string;
  /** Provider-reported main-agent tokens for this turn. */
  inputTokens?: number;
  outputTokens?: number;
  usageStatus?: "partial" | "complete" | "unavailable";
}

export interface Delivery {
  channelId?: string;
  taskId?: string;
  taskRevision?: number;
  runId?: string;
  /** The failed, interrupted or cancelled delivery this one runs again. */
  retryOf?: string;
  /** This retry was started by PAC on its own (a stalled or broken run), not by you. */
  autoRetry?: boolean;
  runDetails?: BotRunDetails;
  deliveryId: string;
  messageId: string;
  botId: string;
  status: DeliveryStatus;
  /** A failed, interrupted or cancelled run whose task has no remaining start. */
  limitReached?: boolean;
  /** The service has requested interruption and is waiting for the engine to settle. */
  cancelRequested?: boolean;
  /** ACO has been unable to verify the current execution for at least 30 seconds. */
  statusUnconfirmed?: boolean;
  /** The server has accepted this run but the thread is still occupied by another turn. */
  runQueued?: boolean;
  /** A follow-up claimed by a specific run may still get its own turn from the provider. */
  steerTargetId?: string;
  /** Present on active App conversations. "steer" also permits a separate queued turn. */
  followUpMode?: BotFollowUp["mode"];
  /** This queued turn may only join another turn on an explicit user action. */
  queueOnly?: boolean;
  /** Legacy servers lack the queue-only withdrawal action. */
  canWithdraw?: boolean;
  /** Origin of an automatic group hand-off, even outside the loaded message window. */
  handoffFromBotId?: string;
  position?: number;
  error?: string;
  threadId?: string;
  updatedAt: string;
  createdAt?: string;
  /** conversation = a message in a channel; trigger = a schedule or webhook run. */
  kind?: "conversation" | "trigger";
  /** The trigger that started it (kind "trigger"). */
  triggerKind?: Trigger["kind"];
  triggerId?: string;
}
export type TaskStatus =
  | "open"
  | "working"
  | "waiting"
  | "paused"
  | "done"
  | "failed"
  | "cancelled";
export interface Task {
  budget?: Omit<TaskLimits, "timeoutSec" | "review"> & {
    agreement?: DeliveryAgreement;
    starts: number;
    expiresAt: string;
    pacCalls: number;
    reportedTokens?: number;
    canStart: boolean;
  };
  taskId: string;
  ownerBotId: string;
  initiator: string;
  goal: string;
  status: TaskStatus;
  parentTaskId?: string;
  rootTaskId?: string;
  revision?: number;
  expectedResult?: string;
  assignCount?: number;
  stopReason?: "user" | "limit" | "parent" | "owner_removed" | "source";
  handoffs: { from: string; to: string; reason: string; at: string; by?: "user" }[];
  links: { threadId: string; runId?: string; projectPath?: string }[];
  summary?: string;
  createdAt: string;
  updatedAt: string;
}
export type BotTaskAction = "stop" | "resume" | "reassign" | "cancel";

export interface BotRunSubagent {
  id: string;
  title: string;
  status: string;
  childThreadId?: string;
}

export interface BotTaskNode {
  task: Task;
  delivery?: Delivery;
  attachments: Attachment[];
}

export interface HandoffCardData {
  taskId: string;
  from: string;
  to: string;
  reason: string;
  by?: "user";
}

export interface DelegationCardData {
  taskId: string;
  /** Task revision shown to the user when confirming a cancellation. */
  revision?: number;
  parentTaskId: string;
  rootTaskId: string;
  depth: number;
  kind: "ask" | "assign";
  from: string;
  to: string;
  goal: string;
  expectedResult?: string;
  status: TaskStatus;
  deliveryId?: string;
  /** The peer conversation channel (`send:bot:A:B` or group channel) where the two Bots talked. */
  channelId?: string;
  /** `"outgoing"` in the sender's timeline ("已发消息给 B"); `"incoming"` in the receiver's ("消息来自 A"). */
  direction?: "outgoing" | "incoming";
  result?: string;
  error?: string;
  waitingOn?: "approval" | "question";
}

export interface BotEventCardData {
  event: "bot_created" | "group_created";
  botId?: string;
  channelId: string;
  title: string;
  role?: string;
}

export interface BotBoundSession {
  threadId: string;
  channelId: string;
  channelKind: "direct" | "group" | "im" | "peer" | "trigger";
  title: string;
  botId?: string;
  botName?: string;
  projectPath?: string;
  projectId?: string;
  peerBotId?: string;
  status: "running" | "idle";
  updatedAt: string;
}

export const BOT_EVENTS = [
  "download.completed",
  "device.online",
  "task.failed",
  "result.changes",
  "sheet.edited",
  "calendar.edited",
] as const;
export type BotEventKind = (typeof BOT_EVENTS)[number];

export interface Trigger {
  /** Only the person can replace it, by previewing a new routine from an accepted result. */
  reviewed?: true;
  triggerId: string;
  botId: string;
  kind: "schedule" | "webhook" | "event";
  config: {
    event?: BotEventKind;
    /** Exact device or workbook ID. Task and result events are scoped to their own Bot. */
    resource?: string;
    cron?: string;
    timeZone?: string;
    /** Missed schedule slots. Default: run the latest within 24 hours once. */
    catchUp?: "latest" | "skip";
    prompt?: string;
    hookId?: string;
    secret?: string;
    projectPath?: string;
  };
  createdAt: string;
  enabled?: boolean;
  /** Next scheduled time for this trigger on the Bot's computer. */
  nextRunAt?: string;
  /** First due slot in the most recent late or skipped batch. */
  missedAt?: string;
  /** webhook: the public URL (公网入口) when the computer's ingress is configured */
  publicUrl?: string;
}

/**
 * 03 Bot and 01 · 1.11 公网入口: routes and types added on top of `BOTS` in
 * index.ts (approval cards, bot settings and the computer's permission
 * ceiling, trigger edits, mailbox pause, external IM connections, ingress).
 */

export const BOTS_EXTRA = {
  taskTree: (id: string) => `/pac/tasks/${encodeURIComponent(id)}/tree`,
  channelTasks: (id: string) => `/pac/channels/${encodeURIComponent(id)}/tasks`,
  threadSubagents: (id: string) => `/pac/threads/${encodeURIComponent(id)}/subagents`,

  /** GET -> BotsSettings ; PUT { maxPermissionMode?, pinnedBotIds? } -> BotsSettings */
  settings: "/pac/bot-settings",
  /** PATCH TriggerUpdate -> Trigger ; DELETE */
  trigger: (id: string) => `/pac/triggers/${encodeURIComponent(id)}`,
  /** POST -> { messageId, deliveryId? } : 立即运行 (runs the trigger's prompt now) */
  triggerRun: (id: string) => `/pac/triggers/${encodeURIComponent(id)}/run`,
  /** GET ?days=30 -> BotUsage */
  usage: (botId: string) => `/pac/bots/${encodeURIComponent(botId)}/usage`,
  /** POST { botId, paused } : pause / resume a bot's mailbox (pac.deliveries.*) */
  deliveriesPause: "/pac/deliveries/pause",
  /** POST { action: "cancel" } */
  delivery: (id: string) => `/pac/deliveries/${encodeURIComponent(id)}`,
  /** POST ApprovalResponse -> ChannelMessage (the updated card) */
  respond: (channelId: string, messageId: string) =>
    `/pac/channels/${encodeURIComponent(channelId)}/messages/${encodeURIComponent(messageId)}/respond`,
  /** GET -> { personas: Persona[] } (all versions, oldest first) */
  personas: (botId: string) => `/pac/bots/${encodeURIComponent(botId)}/persona`,
  /** GET -> { connections: ImConnection[] } ; POST ImConnectionCreate -> ImConnection (secrets shown once) */
  imConnections: "/pac/im/connections",
  imReceipts: (id: string) => `/pac/im/connections/${encodeURIComponent(id)}/receipts`,
  imRetry: (id: string, messageId: string) =>
    `/pac/im/connections/${encodeURIComponent(id)}/receipts/${encodeURIComponent(messageId)}/retry`,
  /** PATCH { enabled?, title?, botId? } -> ImConnection ; DELETE */
  imConnection: (id: string) => `/pac/im/connections/${encodeURIComponent(id)}`,
  /** POST -> ImTestResult : checks the credentials with the platform (测试) */
  imTest: (id: string) => `/pac/im/connections/${encodeURIComponent(id)}/test`,
  /** External IM callbacks (no session; each adapter verifies its own signature). */
  imInbound: (id: string) => `/pac/im/${encodeURIComponent(id)}`,
  /** GET -> IngressStatus */
  ingressStatus: "/pac/ingress/status",
  /** POST BotDescribe -> Bot : one-sentence creation (描述你想要的 Bot…) */
  describe: "/pac/bots/describe",
  /** GET -> Channel : the bot's own direct channel (created on first use) */
  channel: (botId: string) => `/pac/bots/${encodeURIComponent(botId)}/channel`,
  read: (botId: string) => `/pac/bots/${encodeURIComponent(botId)}/read`, // POST { messageId }
  /** GET -> { sessions: BotBoundSession[] } : workspace threads bound to this bot across channels & runs */
  sessions: (botId: string) => `/pac/bots/${encodeURIComponent(botId)}/sessions`,
  /** GET -> { sessions: BotBoundSession[] } : workspace threads bound to any member inside a channel */
  channelSessions: (channelId: string) => `/pac/channels/${encodeURIComponent(channelId)}/sessions`,
  /** GET ?path=<relative> -> BotLibrary : files in the bot's working folder (资料库) */
  library: (botId: string) => `/pac/bots/${encodeURIComponent(botId)}/library`,
  /** GET -> { suggestions: BotSuggestion[] } (建议, derived from the bot's state) */
  suggestions: (botId: string) => `/pac/bots/${encodeURIComponent(botId)}/suggestions`,
  /** POST { version } -> Persona : a new version with the text of `version` (撤销) */
  personaRevert: (botId: string) => `/pac/bots/${encodeURIComponent(botId)}/persona/revert`,
  /** POST { file, version, messageId? } -> { file, version } : restore a bot document version (撤销) */
  documentRevert: (botId: string) => `/pac/bots/${encodeURIComponent(botId)}/documents/revert`,
  /** POST { action: "approve" | "dismiss" } -> ChannelMessage : approve or dismiss a skill proposal */
  skillProposalRespond: (botId: string, messageId: string) =>
    `/pac/bots/${encodeURIComponent(botId)}/skill-proposals/${encodeURIComponent(messageId)}`,
  /** GET -> BotModels : providers and models this computer's runtime offers */
  models: "/pac/bot-models",
  /** GET -> BotExport (分享: the definition, no secrets or history) ; POST -> { path } saved in ~/Documents */
  export: (botId: string) => `/pac/bots/${encodeURIComponent(botId)}/export`,
  /** POST BotExport | { path } (a .pacbot.json in the home folder) -> Bot (导入 Bot) */
  import: "/pac/bots/import",
  /** GET text/event-stream : BotEvent frames (the Bot page's live updates) */
  events: "/pac/bots/events",
} as const;

export const BOT_EXPORT_FORMAT = "pac-bot/1";

/** A `.pacbot.json` file: what makes the bot, nothing it has done or holds. */
export interface BotExport {
  format: typeof BOT_EXPORT_FORMAT;
  name: string;
  role?: string;
  group?: string;
  /** The current persona. */
  instructions: string;
  /** Avatar spec (BotAvatar), when one was chosen. */
  avatar?: string;
  /** The first schedule trigger. */
  schedule?: { cron: string; prompt: string; enabled: boolean };
  exportedAt: string;
}

/**
 * A Bot page event: what changed, not the new state (the page re-reads it). Bursts are coalesced
 * to one frame per bot, message or delivery. After a reconnect, re-read everything.
 */
export type BotEvent =
  | { type: "hello" }
  | { type: "channel"; channelId: string }
  /** A bot was created or deleted. */
  | { type: "bots" }
  /** A bot's profile, persona, schedule or IM connections changed. */
  | { type: "bot"; botId: string }
  /** A message was posted or its card / text changed in place. */
  | { type: "message"; channelId: string; messageId: string }
  | {
      type: "delivery";
      botId: string;
      deliveryId: string;
      status: DeliveryStatus;
      channelId?: string;
    }
  | { type: "task"; taskId: string; rootTaskId: string; channelId: string };

export interface BotDescribe {
  /** "每个工作日 9 点把座舱项目的进展整理成日报" : becomes the persona. */
  description: string;
  group?: string;
  /** Provider instance and model for its turns (the first one included); omitted: the computer's default. */
  harness?: string;
  model?: string;
  effort?: string;
  speed?: string;
  /** Avatar spec (BotAvatar). */
  avatar?: string;
  /** A name of the user's own; omitted: guessed, then chosen by the bot's first reply. */
  name?: string;
  /** Omitted: full access, capped by the computer and what the CLI supports. */
  permissionMode?: PermissionMode;
}

/** 用量: what a bot ran over the last `days` days (GET BOTS_EXTRA.usage). */
export interface BotUsage {
  days: number;
  since: string;
  /** Runs that started (queued and cancelled-before-start ones are left out). */
  runs: number;
  completed: number;
  /** Failed or interrupted. */
  failed: number;
  /** Started by a schedule or webhook. */
  scheduled: number;
  /** Provider-reported main-agent tokens, summed over runs that reported them. */
  inputTokens: number;
  outputTokens: number;
  /** Runs whose CLI reported no token counts. */
  unmeteredRuns: number;
}

export interface BotLibraryEntry {
  name: string;
  /** Relative to the home directory (Files page path). */
  path: string;
  kind: "file" | "directory";
  size?: number;
  modifiedAt: string;
}
export interface BotLibrary {
  /** The bot's working folder relative to the home directory. */
  root: string;
  /** The listed folder relative to `root` ("" = the root). */
  path: string;
  exists: boolean;
  entries: BotLibraryEntry[];
}

/** 建议: one thing worth doing now, derived from the bot's real state. */
export interface BotSuggestion {
  id: string;
  kind:
    | "retry"
    | "reauthorize"
    | "resume-bot"
    | "resume-trigger"
    | "answer"
    | "add-schedule"
    /** 调整运行时间: open the schedule editor of `triggerId`. */
    | "adjust-schedule"
    /** 再加一个发送渠道: connect Telegram / Slack / a webhook to this bot. */
    | "add-channel";
  title: string;
  detail?: string;
  deliveryId?: string;
  triggerId?: string;
  messageId?: string;
  /** reauthorize: where to fix the login (an App page path such as /pac/settings/harness). */
  settingsPath?: string;
}

export interface BotModels {
  /** What a bot without its own model runs with (this computer's default). */
  defaultProvider?: string;
  defaultModel?: string;
  providers: {
    instanceId: string;
    label: string;
    models: {
      id: string;
      label: string;
      /** Supported reasoning / thinking levels, when the model exposes a reasoning control. */
      efforts?: string[];
      defaultEffort?: string;
      /** Speed tiers the model offers ("fast" / "ultrafast"), when it exposes a speed control. */
      speeds?: string[];
    }[];
    /** Verified properties of this exact native client. Omission also means unverified. */
    execution?: {
      driver: string;
      version?: string;
      files: "unverified";
      network: "unverified";
      subprocesses: "unverified";
      tokens: "reported";
      interrupt: "requested";
    };
    /** Permission modes this CLI supports; omitted when all four are supported. */
    permissionModes?: PermissionMode[];
  }[];
}

/** `card.data` of a persona card (kind "persona"): the bot's instructions changed. */
export interface PersonaCardData {
  fromVersion: number;
  toVersion: number;
  added: string[];
  removed: string[];
  /** Set when 撤销 restored `fromVersion` (as a newer version). */
  revertedTo?: number;
}

/** `card.data` of a document card (kind "document"): AGENTS.md, USER.md, or MEMORY.md changed. */
export interface DocumentCardData {
  file: string;
  fromVersion: number;
  toVersion: number;
  added: string[];
  removed: string[];
  /** Lines moved out of the resident document into searchable bot memory. */
  spilled?: string[];
  author: "bot" | "auto";
  /** Set when 撤销 restored `fromVersion` (as a newer version). */
  revertedTo?: number;
}

/** `card.data` of a skill proposal card (kind "skill_proposal"): background review proposed a reusable skill. */
export interface SkillProposalCardData {
  /** Hash of the original personal skill at proposal time. */
  baseRevision?: string;
  name: string;
  description: string;
  content: string;
  reason: string;
  status: "pending" | "saved" | "dismissed";
  mode: "ask" | "auto";
  skillKey?: string;
  /** "update": the proposal rewrites an existing personal skill. Absent on a new skill. */
  action?: "create" | "update";
}

export interface BotsSettings {
  nativeApprovals?: boolean;
  /** The computer's ceiling set in PAC (Bot 页 → 设置). */
  maxPermissionMode: PermissionMode;
  /** The administrator's policy ceiling, when one is installed. */
  systemCeiling?: PermissionMode;
  /** The stricter of the two: no bot runs above it. */
  effectiveCeiling: PermissionMode;
  /** 置顶: bots pinned at the top of the Bot page, in order; omitted = never set on this computer. */
  pinnedBotIds?: string[];
}

export interface ApprovalQuestionOption {
  label: string;
  description?: string;
  value?: string;
  preview?: string;
}

export interface ApprovalQuestion {
  id: string;
  header?: string;
  question: string;
  options: ApprovalQuestionOption[];
  multiSelect?: boolean;
  minSelections?: number;
  allowCustomAnswer?: boolean;
  initialAnswer?: string;
  required?: boolean;
}

export interface ApprovalOption {
  decision: "accept" | "acceptForSession" | "acceptAlways" | "decline" | "cancel";
  label: string;
  warning?: string;
}

/** `card.data` of an approval card (kind "approval"). */
export interface ApprovalCardData {
  commandRule?: CommandRule;
  requestId: string;
  threadId: string;
  deliveryId?: string;
  /** command, file_change, user_input, ... (server request kind) */
  requestKind: string;
  title?: string;
  prompt?: string;
  questions?: ApprovalQuestion[];
  options?: ApprovalOption[];
  responseMode?: "message";
  responseCapability?: "live" | "message" | "not_resumable";
  status: "pending" | "resolved" | "expired" | "timeout";
  decision?: string;
  /** What the user answered a question with, from the conversation (shown once it is resolved). */
  answer?: string;
  answeredIn?: "channel" | "workspace" | "timeout";
}

export interface ApprovalResponse {
  decision?: "accept" | "acceptForSession" | "acceptAlways" | "decline" | "cancel";
  /** question id -> answer (user_input requests) */
  answers?: Record<string, string | string[]>;
}

/** One step of a run as the Bot page shows it: a thought, a tool call or a changed file. */
export interface ProgressStep {
  /** The timeline item ID. A running step is updated in place. */
  id: string;
  kind: "thinking" | "tool" | "file";
  /** Timeline item type (reasoning, command_execution, file_change, web_search, ...). */
  type: string;
  label: string;
  /** thinking: what the model thought (tail kept); tool: the first lines of input / output. */
  text?: string;
  status: "running" | "done" | "failed";
}

const REMOTE_SHELL_PROGRAMS = new Set(["ssh", "autossh", "mosh", "scp", "sftp"]);
const COMMAND_PREFIXES = new Set(["sudo", "env", "exec", "time", "command", "nohup"]);

/**
 * A command step that works on another computer (ssh and the like), shown as "operating the remote
 * computer" rather than the raw command. Reads the `$ <command>` line the runtime puts first in
 * the step text; any segment of a `&&` / `;` / `|` chain counts.
 */
export function isRemoteComputerStep(step: Pick<ProgressStep, "type" | "text">): boolean {
  if (step.type !== "command_execution" || !step.text) return false;
  const line = (step.text.split("\n")[0] ?? "").replace(/^\$\s*/, "");
  return line.split(/&&|\|\||[;|]/).some((segment) => {
    const tokens = segment.trim().split(/\s+/);
    let index = 0;
    while (
      tokens[index] !== undefined &&
      (COMMAND_PREFIXES.has(tokens[index]!) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[index]!))
    ) {
      index += 1;
    }
    const program = tokens[index]?.split("/").at(-1);
    return program !== undefined && REMOTE_SHELL_PROGRAMS.has(program);
  });
}

export type RunningAction =
  | "thinking"
  | "running"
  | "searching"
  | "computerRunning"
  | "controllingComputer";

export function currentProgressStep(data?: ProgressCardData): ProgressStep | undefined {
  return data?.trail?.findLast((step) => step.status === "running");
}

function actionForProgressStep(step: ProgressStep): RunningAction {
  if (step.kind === "thinking") return "thinking";
  if (isRemoteComputerStep(step)) return "controllingComputer";
  if (step.type === "command_execution") return "computerRunning";
  if (step.type === "web_search" || step.type === "file_search") return "searching";
  return "running";
}

export function runningActionOf(data?: ProgressCardData): RunningAction {
  const step = currentProgressStep(data);
  if (step) return actionForProgressStep(step);
  // Once a run has invoked tools or edited files, keep showing active work instead of snapping back to "thinking" between tool calls.
  const lastWork = data?.trail?.findLast((entry) => entry.kind !== "thinking");
  if (lastWork) return actionForProgressStep(lastWork);
  if ((data?.files?.length ?? 0) > 0 || (data?.tools?.length ?? 0) > 0) return "running";
  return "thinking";
}

/**
 * `card.data` of a quiet run (kind "quiet_run"), set on the trigger message of a scheduled or
 * webhook run that ended with nothing new (pac_bot_run_quiet): the run posted no reply.
 */
export interface QuietRunCardData {
  deliveryId: string;
}

/** `card.data` of a progress card (kind "progress"), updated in place while a run goes. */
export interface ProgressCardData {
  /** running while the run goes; done / stopped after it ended. Absent on old cards. */
  state?: "running" | "done" | "stopped";
  /** In-app preview of the current run's public assistant text. Never a completed result. */
  liveReply?: string;
  startedAt?: string;
  endedAt?: string;
  /** Thoughts and tool steps, oldest first (at most 40). */
  trail?: ProgressStep[];
  title?: string;
  summary?: string;
  /** Short labels of tool activity, newest last (at most 8). */
  tools?: string[];
  /** Files the run changed. */
  files?: string[];
  steps?: number;
  text?: string;
}

export interface TriggerUpdate {
  enabled?: boolean;
  config?: Partial<
    Pick<Trigger["config"], "cron" | "timeZone" | "prompt" | "projectPath" | "catchUp">
  >;
}

export type ImKind = "telegram" | "slack" | "webhook";

export interface ImReceipt {
  messageId: string;
  channelId: string;
  destination: string;
  status: "pending" | "sending" | "sent" | "failed" | "uncertain" | "cancelled";
  attempts: number;
  updatedAt: string;
}

export interface ImConnection {
  undelivered?: ImReceipt[];
  connectionId: string;
  kind: ImKind;
  botId: string;
  title: string;
  /** polling: the runtime keeps a long connection to the platform (no public URL needed). */
  mode: "webhook" | "polling";
  enabled: boolean;
  /** Public URL to paste into the platform, when the computer's public ingress is up. */
  inboundUrl?: string;
  /** Adapter settings; secrets are masked except in the create response. */
  config: Record<string, string>;
  lastEventAt?: string;
  lastError?: string;
  createdAt: string;
}

export interface ImConnectionCreate {
  kind: ImKind;
  botId: string;
  title?: string;
  mode?: ImConnection["mode"];
  /**
   * telegram: { botToken, secretToken? } ; slack: { botToken, signingSecret } ;
   * webhook: { secret?, replyUrl? } (secret generated when omitted)
   */
  config?: Record<string, string>;
}

export interface ImTestResult {
  ok: boolean;
  /** What the platform said: the bot's @name, the Slack team, or where the test message went. */
  detail?: string;
  error?: string;
}

export interface IngressStatus {
  configured: boolean;
  connected: boolean;
  /** e.g. https://www.pac.computer/hook/<serverId> */
  publicBase?: string;
  lastConnectedAt?: string;
  lastError?: string;
  received: number;
  duplicates: number;
}

const MENTION_BOUNDARY_RE = /[\s,，、:：;；.!?。！？)）\]】>》"”'’]/u;

function buildMemberAliases(members: readonly Pick<Bot, "botId" | "name">[]) {
  return members
    .flatMap((bot) => [
      { alias: bot.botId, botId: bot.botId },
      { alias: bot.name.trim(), botId: bot.botId },
    ])
    .filter(({ alias }) => alias)
    .sort((a, b) => b.alias.length - a.alias.length);
}

function stripCodeSpans(text: string): string {
  return text.replace(/```[\s\S]*?```/gu, " ").replace(/`[^`\n]*`/gu, " ");
}

/**
 * Group `@` addresses anywhere in `text` (leading or inline), or the validation error for an
 * unresolved leading / ambiguous address.
 */
export function leadingBotMentions(
  text: string,
  members: readonly Pick<Bot, "botId" | "name">[],
  options?: { strictInline: boolean },
): string[] | string {
  const result = new Set<string>();
  const aliases = buildMemberAliases(members);
  const boundaryAt = (source: string, length: number) =>
    !source[length] || MENTION_BOUNDARY_RE.test(source[length]!);

  // Pass 1: strict leading @mentions (validates typos like "@Missing" at the start of a message).
  let rest = text.trimStart();
  while (rest.startsWith("@")) {
    const address = rest.slice(1);
    if (address.slice(0, 8).toLowerCase() === "everyone" && boundaryAt(address, 8)) {
      for (const bot of members) result.add(bot.botId);
      rest = address.slice(8);
    } else if (address.startsWith("所有人") && boundaryAt(address, 3)) {
      for (const bot of members) result.add(bot.botId);
      rest = address.slice(3);
    } else {
      const lower = address.toLowerCase();
      const first = aliases.find(
        ({ alias }) => lower.startsWith(alias.toLowerCase()) && boundaryAt(address, alias.length),
      );
      if (!first) return "点名的 Bot 不在群内，请从群成员中选择收件人";
      const owners = new Set(
        aliases
          .filter(({ alias }) => alias.toLowerCase() === first.alias.toLowerCase())
          .map(({ botId }) => botId),
      );
      if (owners.size !== 1) return "有同名成员，请用 @Bot ID 指定收件人";
      result.add(first.botId);
      rest = address.slice(first.alias.length);
    }
    rest = rest.replace(/^[\s,，、:：;；]+/u, "");
  }

  // Pass 2: inline @mentions anywhere in the remaining prose (skips code spans and email addresses).
  const prose = stripCodeSpans(rest);
  for (let i = 0; i < prose.length; i++) {
    if (prose[i] !== "@") continue;
    if (i > 0 && /[a-zA-Z0-9._%+-]/u.test(prose[i - 1]!)) continue;
    const address = prose.slice(i + 1);
    if (!address) continue;
    if (address.slice(0, 8).toLowerCase() === "everyone" && boundaryAt(address, 8)) {
      for (const bot of members) result.add(bot.botId);
      i += 8;
      continue;
    }
    if (address.startsWith("所有人") && boundaryAt(address, 3)) {
      for (const bot of members) result.add(bot.botId);
      i += 3;
      continue;
    }
    const lower = address.toLowerCase();
    const match = aliases.find(
      ({ alias }) => lower.startsWith(alias.toLowerCase()) && boundaryAt(address, alias.length),
    );
    if (!match && options?.strictInline) return "点名的 Bot 不在群内，请从群成员中选择收件人";
    if (!match) continue;
    const owners = new Set(
      aliases
        .filter(({ alias }) => alias.toLowerCase() === match.alias.toLowerCase())
        .map(({ botId }) => botId),
    );
    if (owners.size !== 1) return "有同名成员，请用 @Bot ID 指定收件人";
    result.add(match.botId);
    i += match.alias.length;
  }

  return [...result];
}

/** True when a group message contains only `@member` / `@everyone` call-outs and no extra body text. */
export function isBareBotMention(
  text: string,
  members: readonly Pick<Bot, "botId" | "name">[],
): boolean {
  const mentioned = leadingBotMentions(text, members);
  if (typeof mentioned === "string" || mentioned.length === 0) return false;
  const aliases = [
    "everyone",
    "所有人",
    ...buildMemberAliases(members).map(({ alias }) => alias),
  ].sort((a, b) => b.length - a.length);
  let rest = text.trim();
  while (rest) {
    rest = rest.replace(/^[\s,，、:：;；.!?。！？]+/u, "");
    if (!rest.startsWith("@")) break;
    const after = rest.slice(1);
    const hit = aliases.find(
      (alias) =>
        after.toLowerCase().startsWith(alias.toLowerCase()) &&
        (!after[alias.length] || MENTION_BOUNDARY_RE.test(after[alias.length]!)),
    );
    if (!hit) return false;
    rest = after.slice(hit.length).trim();
  }
  return rest.length === 0;
}

/** True when an unmentioned group message is a team roll-call / greeting or open all-hands discussion prompt. */
export function isGroupBroadcastPrompt(body: string): boolean {
  const trimmed = body.trim();
  if (!trimmed) return false;
  if (
    /^(?:在吗|在不在|在么|有人吗|有人在吗|人呢|出来一下|报个到|报到|zaima|zaibu|zaibuzai|hello|hi|hey|大家好|各位好|哈喽|嗨|早|早上好|下午好|晚上好)[~～!！?？。.，,\s]*$/iu.test(
      trimmed,
    )
  ) {
    return true;
  }
  return /(?:大家|各位|你们)(?:都|各自|分别|一起)?(?:觉得|怎么看|说说|聊聊|讨论|提提|出出主意|给点建议|评估一下)/u.test(
    trimmed,
  );
}

const ROLE_STOPWORDS = new Set([
  "负责",
  "帮助",
  "处理",
  "工作",
  "一个",
  "助手",
  "专员",
  "专家",
  "机器人",
  "agent",
  "bot",
  "the",
  "and",
  "for",
  "with",
]);

const ROLE_DOMAIN_GROUPS: ReadonlyArray<ReadonlyArray<string>> = [
  ["产品", "需求", "prd", "路线图", "竞品", "用户故事", "优先级"],
  ["前端", "页面", "界面", "组件", "样式", "交互", "ui", "ux", "css", "react"],
  ["后端", "服务端", "接口", "架构", "数据库", "性能", "api", "sql", "server"],
  ["测试", "质量", "回归", "用例", "报错", "排查", "qa", "bug"],
  ["设计", "视觉", "海报", "配图", "插画", "排版", "图标", "figma"],
  ["hr", "人事", "招聘", "招募", "创建bot", "新建bot", "创建机器人", "新建机器人", "组建"],
  ["运营", "文案", "公众号", "小红书", "抖音", "社媒", "日报", "周报", "宣发"],
  ["财务", "理财", "预算", "成本", "报表", "投资"],
];

function roleKeywordsOf(member: Pick<Bot, "name" | "role">): string[] {
  const source = `${member.name} ${member.role}`.toLowerCase();
  const tokens = new Set<string>();
  for (const raw of source.split(/[\s,，、:：;；.!?。！？/\\|()（）[\]【】·\-_]+/u)) {
    const clean = raw.trim();
    if (clean.length >= 2 && clean.length <= 16 && !ROLE_STOPWORDS.has(clean)) tokens.add(clean);
  }
  const compactSource = source.replace(/\s+/gu, "");
  for (const group of ROLE_DOMAIN_GROUPS) {
    if (group.some((kw) => compactSource.includes(kw))) {
      for (const kw of group) tokens.add(kw);
    }
  }
  return [...tokens];
}

/**
 * Smart un-mentioned group routing (Scheme A):
 * 1. Team greetings / open all-hands prompts wake all active (non-paused) members.
 * 2. Natural name mention or role/domain match routes to the matching active specialist(s).
 * 3. Otherwise picks the first healthy active member (skipping paused or errored members when possible).
 */
export function smartGroupRecipients(
  body: string,
  members: readonly Pick<Bot, "botId" | "name" | "role" | "paused" | "activity">[],
): string[] {
  if (members.length === 0) return [];
  const active = members.filter((m) => !m.paused);
  const pool = active.length > 0 ? active : members;

  if (isGroupBroadcastPrompt(body)) {
    return pool.map((m) => m.botId);
  }

  const lowerBody = body.toLowerCase();
  const compactBody = lowerBody.replace(/\s+/gu, "");

  // Natural name reference without `@` (e.g. "Atlas 帮我看下这个报错").
  const named = pool.filter((m) => {
    const name = m.name.trim().toLowerCase();
    return name.length >= 2 && lowerBody.includes(name);
  });
  if (named.length > 0 && named.length < pool.length) {
    return named.map((m) => m.botId);
  }

  // Role & domain keyword scoring across active members.
  let bestScore = 0;
  const scored = pool.map((member) => {
    let score = 0;
    for (const kw of roleKeywordsOf(member)) {
      if (compactBody.includes(kw)) score += kw.length >= 3 ? 2 : 1;
    }
    if (score > bestScore) bestScore = score;
    return { member, score };
  });
  if (bestScore > 0) {
    const winners = scored.filter((entry) => entry.score === bestScore);
    if (winners.length === 1) return [winners[0]!.member.botId];
  }

  // Healthy host fallback: skip errored members when another active member is healthy.
  const healthy = pool.find((m) => m.activity?.status !== "error");
  return [(healthy ?? pool[0]!).botId];
}

/** Unaddressed continuations may resume any open group request. */
export function isGroupContinuation(body: string): boolean {
  return /^(?:continue|go on|keep going|请?继续(?:处理|执行|吧)?|接着做)[.!。！]?$/iu.test(
    body.trim(),
  );
}

/** Bot workspace data is available only to an interactive PAC user. */
export interface ChatModel {
  effort?: string;
  speed?: string;
  harness: string;
  model: string;
}
export interface CommandRule {
  command: string;
  cwd: string;
  instance: string;
}
export interface ChatOptions {
  recordNext?: string;
  members?: Record<string, ChatModel>;
  title?: string;
  instructions?: string;
  responder?: string;
  selection?: ChatModel;
  mode?: PermissionMode;
  archived?: boolean;
  hidden?: boolean;
  folder?: string;
  backup?: ChatModel[];
  custom?: boolean;
}
export interface BotTopic extends Channel {
  recordings?: { id: string; name: string; actions: Record<string, unknown>[][] }[];
  parent?: string;
  origin?: string;
  branchAt?: string;
  pending?: string;
  running?: boolean;
  options: ChatOptions;
}
export interface BotCheckBack {
  id: string;
  channelId: string;
  prompt: string;
  at: string;
  error?: string;
}
export interface BotWorkspace {
  topics: BotTopic[];
  rules: Record<string, CommandRule[]>;
  reminders: BotCheckBack[];
}
export const BOT_WORKSPACE = "/pac/bot-workspace";
