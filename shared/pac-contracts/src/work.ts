import type { ToolCallRecord } from "./toolkit.ts";
import type { Attachment, DeliveryStatus, ImReceipt, Task, TaskStatus } from "./bots.ts";

export const WORK = {
  list: "/pac/work",
  control: (deliveryId: string) => `/pac/work/${encodeURIComponent(deliveryId)}/control`,
  outcomes: "/pac/work/outcomes",
  routine: (deliveryId: string) => `/pac/work/${encodeURIComponent(deliveryId)}/routine`,
  actions: (deliveryId: string) => `/pac/work/${encodeURIComponent(deliveryId)}/actions`,
  history: (deliveryId: string) => `/pac/work/${encodeURIComponent(deliveryId)}/history`,
  localText: "/pac/work/local-text",
  reviewRun: "/pac/work/run-reviews",
  lesson: (deliveryId: string) => `/pac/work/${encodeURIComponent(deliveryId)}/lesson`,
  review: (deliveryId: string) => `/pac/work/${encodeURIComponent(deliveryId)}/review`,
  requestRevision: (deliveryId: string) =>
    `/pac/work/${encodeURIComponent(deliveryId)}/revision-request`,
} as const;

export type WorkSection = "attention" | "active" | "review" | "done" | "scheduled";
export const WORK_CHECKS = ["sources", "versions", "totals"] as const;
export type WorkCheck = (typeof WORK_CHECKS)[number];
export interface WorkLesson {
  /** Latest distinct examples visible to this person. Never injected as instructions. */
  examples?: readonly { deliveryId: string; at: string }[];
  check: WorkCheck;
  count: number;
  enabled: boolean;
  revision: number;
}
export type WorkDecision = "accepted" | "changes" | "pending";

/** Unattended reads use an explicit, canonical rectangle within Sheets'
 * 100,000 rows and 1,000 columns. Bound the cells materialized per call. */
export function validRoutineRange(range: string): boolean {
  const refs = range.split(":");
  if (!refs.length || refs.length > 2) return false;
  const points = refs.map((ref) => {
    const m = /^([A-Z]{1,3})([1-9]\d{0,5})$/.exec(ref);
    if (!m) return;
    const column = Array.from(m[1]!).reduce((c, l) => 26 * c + l.charCodeAt(0) - 64, 0);
    return { column, row: Number(m[2]) };
  });
  const start = points[0];
  const end = points[points.length - 1];
  if (
    !start ||
    !end ||
    end.row > 100_000 ||
    end.column > 1_000 ||
    end.row < start.row ||
    end.column < start.column ||
    refs[0] === refs[1]
  )
    return false;
  return (end.column - start.column + 1) * (end.row - start.row + 1) <= 10_000;
}

export interface RoutineSource {
  appId: "pac.docs" | "pac.sheets";
  id: string;
  sheetId?: string;
  range?: string;
}
export interface WorkRoutineDraft {
  messageId: string;
  revision: number;
  cron: string;
  prompt: string;
  timeoutSec: number;
  source?: RoutineSource;
}
export interface WorkRoutinePreview {
  previewId: string;
  nextRunAt: string;
  timeZone: string;
  botId: string;
  owner: string;
  limits: import("./bots.ts").TaskLimits;
  source?: RoutineSource;
  triggerId?: string;
}
export type RoutinePause = "user" | "failed" | "approval" | "capability";
export interface WorkItem {
  id: string;
  source: "bot" | "schedule" | "webhook" | "event" | "im" | "project" | "thread" | "workflow";
  title: string;
  owner: string;
  updatedAt: string;
  section: WorkSection;
  threadId?: string;
  projectId?: string;
  runId?: string;
  taskId?: string;
  /** Present for current root tasks with verified control support. */
  controlRevision?: number;
  agreement?: import("./bots.ts").DeliveryAgreement;
  paused?: boolean;
  limitReached?: boolean;
  botId?: string;
  /** A reassigned delivery can still belong to the previous Bot's direct chat. */
  conversationBotId?: string;
  channelId?: string;
  group?: boolean;
  deliveryId?: string;
  rootTaskId?: string;
  execution?: DeliveryStatus;
  approvalId?: string;
  /** With approvalId, true means a question and false an approval. Older ACOs omit it. */
  needsInput?: boolean;
  receipt?: ImReceipt["status"];
  runReview?: { decision: WorkDecision; revision: number };
  result?: {
    messageId: string;
    preview: string;
    attachments: Attachment[];
    decision: WorkDecision;
    /** May send an independent reply to this result's author in the originating chat. */
    canRequestRevision?: boolean;
    canLearn?: boolean;
    canRepeat?: boolean;
    followUpOnChange?: boolean;
    followUpRevision?: string;
    lesson?: WorkLesson;
    revision: number;
  };
  scheduledTaskId?: string;
  routine?: {
    triggerId: string;
    originDeliveryId?: string;
    failureCount: number;
    paused?: RoutinePause;
  };
  schedule?: { cron?: string; nextRunAt?: string; missedAt?: string };
}

export interface WorkRevisionReceipt {
  messageId: string;
  deliveryId: string;
  botId: string;
  channelId: string;
}

export interface WorkAction {
  id: number;
  at: string;
  tool: string;
  status: "ok" | "denied" | "error";
  durationMs: number;
  reference?: NonNullable<ToolCallRecord["reference"]>;
  issue?: NonNullable<ToolCallRecord["issue"]>;
  device?: {
    callId: string;
    state: "queued" | "sent" | "uncertain" | "finished" | "unavailable";
    status?: string;
  };
}

export interface WorkActionPage {
  deliveryId: string;
  actions: WorkAction[];
  moreActions?: boolean;
  /** Exclusive call-log cursor. Older versions only report moreActions. */
  beforeAction?: number;
}

export interface WorkAttempt extends WorkActionPage {
  taskId?: string;
  parentTaskId?: string;
  taskRevision?: number;
  runId?: string;
  retryOf?: string;
  owner: string;
  status: DeliveryStatus;
  updatedAt: string;
  usage?: { input?: number; output?: number; complete: boolean };
  receipt?: ImReceipt["status"];
  reply?: { messageId: string; decision: WorkDecision; attachments: Attachment[] };
}

export interface WorkHistory {
  deliveryId: string;
  rootTaskId?: string;
  status?: TaskStatus;
  budget?: Task["budget"];
  attempts: WorkAttempt[];
  before?: number;
  /** The toolkit may be unavailable or older entries may have aged out of its log. */
  logAvailable: boolean;
}

/** Distinct visible Bot root tasks created during the last seven days. */
export interface WorkOutcomes {
  since: string;
  until: string;
  tasks: number;
  manual: number;
  automated: number;
  repeatedAfterAcceptance: number;
  completed: number;
  accepted: number;
  acceptedWithVersions: number;
  failedWithoutReply: number;
  cancelled: number;
  awaitingReview: number;
  unconfirmedDeliveries: number;
  revisionRequests: number;
  attempts: number;
  observedRuns: number;
  unmeteredRuns: number;
  incompleteRuns: number;
  reportedTokens: number;
  budgeted: number;
  due: number;
  answeredInTime: number;
  /** Separate denominator by agreed due date, including failures without replies. */
  agreements?: {
    due: number;
    cancelledBeforeDue: number;
    acceptedOnTime: number;
    acceptedLate: number;
    open: number;
    agreedAtStart: number;
  };
  medianReviewMs?: number;
}

export interface WorkMetrics {
  since: string;
  replies: number;
  accepted: number;
  acceptedWithVersion: number;
  changesRequested: number;
  acceptedAfterRequest: number;
  repeatBots: number;
  /** Distinct project and workflow runs reviewed this week. Kept separate from Bot replies. */
  runReviews?: { source: "workflow" | "project"; accepted: number; changes: number }[];
  meanFirstReplyMs?: number;
}

export interface LocalTextResult {
  text: string;
  inputTokens: number;
  outputTokens: number;
  limited: boolean;
}

export interface WorkOverview {
  /** Each section has its own keyset. Missing keys indicate that the section fits. */
  next?: Partial<Record<WorkSection, string>>;
  revisionChoiceAvailable?: boolean;
  outcomesAvailable?: boolean;
  historyAvailable?: boolean;
  routinesAvailable?: boolean;
  localText?: boolean;
  metrics?: WorkMetrics;
  items: WorkItem[];
  partial: boolean;
}
