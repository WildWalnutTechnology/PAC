import type { TaskStatus } from "./bots.ts";
const root = "/pac/space";

export const SPACE = {
  list: root,
  /** GET/POST personal project organization for this account on this computer. */
  layout: "/pac/project-spaces",
  factory: "/pac/factory/tasks",
  collaboration: (id: string) => `/pac/project-spaces/${encodeURIComponent(id)}/collaboration`,
  workMap: (id: string) => `/pac/project-spaces/${encodeURIComponent(id)}/work-map`,
  workSummary: (id: string) => `/pac/project-spaces/${encodeURIComponent(id)}/work-summary`,
  projectAgent: (id: string) => `/pac/project-spaces/${encodeURIComponent(id)}/agent`,
  project: (projectId: string) => `/pac/project-spaces/${encodeURIComponent(projectId)}`,
  item: (id: string) => `${root}/${encodeURIComponent(id)}`,
  activity: (id: string) => `${root}/${encodeURIComponent(id)}/activity`,
  issues: (id: string) => `${root}/${encodeURIComponent(id)}/issues`,
  knowledge: (id: string) => `${root}/${encodeURIComponent(id)}/knowledge`,
  invites: (id: string) => `${root}/${encodeURIComponent(id)}/invites`,
  join: `${root}/join`,
  member: (id: string, memberId: string) =>
    `${root}/${encodeURIComponent(id)}/members/${encodeURIComponent(memberId)}`,
} as const;

export type SpaceRole = "owner" | "editor" | "viewer";
export type SpaceInviteRole = Exclude<SpaceRole, "owner">;

export interface SpaceSummary {
  readonly sharedFrom?: {
    readonly server: string;
    readonly computer: string;
    readonly owner: string;
  };
  readonly role?: SpaceRole;
  readonly projectId?: string | null;
  readonly members?: readonly SpaceMember[];
  readonly id: string;
  readonly name: string;
  readonly updatedAt: string;
}

export interface SpaceIssue {
  /** Set by ACO, never by the issue form. Older issues have no actor identifiers. */
  readonly sourceRef?: string | null;
  readonly updatedByMemberId?: string | null;
  readonly createdAt?: string;
  readonly updatedAt?: string;
  readonly number: number;
  readonly title: string;
  readonly body: string;
  readonly state: "open" | "closed";
  /** Older records only have an author name. */
  readonly source: "human" | "agent" | "bot" | null;
  readonly author: string;
}

export interface SpaceGitCommitSummary {
  readonly files?: readonly string[];
  readonly hash: string;
  readonly shortHash: string;
  readonly message: string;
  readonly author: string;
  readonly date: string;
}

export interface SpaceActivity {
  readonly truncated?: boolean;
  readonly issues: SpaceIssue[];
  readonly commits: SpaceGitCommitSummary[];
  readonly changedFiles: string[];
  readonly historyUnavailable: boolean;
}

export interface SpaceInvite {
  readonly code: string;
  readonly expiresAt: number;
}

export interface SpaceMember {
  readonly id: string;
  readonly name: string;
  readonly role: SpaceRole;
  readonly avatar?: string | null;
}

export type SpaceSyncSourceKind = "session" | "bot" | "memory" | "manual";

export interface SpaceSyncMemoryItem {
  readonly name: string;
  readonly hook: string;
  readonly memoryType?: string;
  readonly content?: string;
  readonly uri?: string;
}

export interface SpaceSyncCommit {
  readonly id: string;
  readonly spaceId: string;
  readonly authorId: string;
  readonly authorName: string;
  readonly sourceComputer: string | null;
  readonly sourceKind: SpaceSyncSourceKind;
  readonly sourceRef: string | null;
  readonly title: string;
  readonly summary: string;
  readonly memories: readonly SpaceSyncMemoryItem[];
  readonly files: readonly string[];
  readonly gitCommitHash: string | null;
  readonly createdAt: string;
}

export interface SpaceDetail extends SpaceSummary {
  readonly role: SpaceRole;
  readonly memberId: string;
  readonly members: readonly SpaceMember[];
  readonly commits: readonly SpaceSyncCommit[];
}

/** Only the server ID is used to construct a request, relative to the receiving ACO's trusted relay. */
export interface SpaceRelay {
  readonly origin: string;
  readonly serverId: string;
}

export interface ProjectAgentState {
  goal: string;
  leadId: string | null;
  messages: { id: string; author: string; user: boolean; text: string; at: string }[];
  tasks: {
    id: string;
    owner: string;
    parent: string | null;
    goal: string;
    summary: string;
    status: TaskStatus;
    threads: string[];
    updatedAt: string;
  }[];
  schedules: { id: string; owner: string; cron: string; prompt: string; enabled: boolean }[];
}
export type ProjectAgentCommand =
  | { action: "send" | "goal"; body: string; eventId: string; botId?: string; context: string }
  | { action: "stop" | "resume"; taskId: string }
  | { action: "reassign"; taskId: string; botId: string }
  | { action: "schedule"; triggerId: string; enabled: boolean; cron?: string; prompt?: string };

const taskSwitch =
  /^(?:(?:现在|接下来)?(?:另一个任务|新的?任务|换个(?:任务|话题)|开始新任务|另做一件事|接下来做另一件事)|(?:new task|switch topics?)\b)[\s:：，,。-]*/iu;

export function isWorkStatus(value: string) {
  const line = value
    .trim()
    .replace(/[。！？!?，,\s]+$/gu, "")
    .replace(
      /^(?:请问|问一下)?(?:现在|目前|到底)?(?:你|这个|那个)?(?:任务|项目|工作)?(?:都|还|已经)?/u,
      "",
    );
  return (
    /^(?:(?:做|弄|搞|处理|修|跑|编译|打包|测试|部署)?(?:完成|结束|完|好|定)(?:了)?(?:没(?:有)?|吗|嘛|呢)|(?:进度|做得|做的|做|弄|搞|处理)?(?:怎么样了?|如何了?|到哪(?:一步)?了?|到什么程度了?)|(?:要|需要)?多久|进度[呢啊]?)$/u.test(
      line,
    ) ||
    /^(?:查看|查询|确认|了解|跟进|检查|询问|催促|汇报).{0,12}(?:进度|完成情况|完成状态|是否完成|是否做完)$/u.test(
      line,
    ) ||
    /^(?:is (?:it|this) (?:done|ready)|are (?:we|you) (?:done|finished)|done|any updates?|how(?:'s| is) it going|status(?: update)?)$/iu.test(
      line,
    )
  );
}

export function isWorkConfirmation(value: string) {
  return /^(?:对的?|是的?|好[的啊]?|行|可以|没问题|就这样|这样吧|继续(?:做|执行|实现|推进|吧)?|按这个来|确认|通过|ok(?:ay)?|yes|sure|go ahead|continue|[a-d1-9]|第[一二三四五六七八九十0-9]+[个项版种套]|方案\s*[a-z0-9一二三四五])[。.!！]*$/iu.test(
    value.trim(),
  );
}

// Preserve the origin and earliest constraints alongside recent changes. The
// model can still identify implicit topic changes among the retained requests.
export function appendWorkRequest(history: string[], value: string) {
  const text = value.trim();
  if (
    !text ||
    isWorkPlaceholder(text) ||
    /^(?:在不|在吗|好了|谢谢|收到|明白了?|了解了?|知道了|辛苦了|好的谢谢|thanks?|got it|你好|hi|hello)[。.!！?？]*$/iu.test(
      text,
    )
  )
    return;
  if (taskSwitch.test(text)) history.length = 0;
  const request = text.replace(taskSwitch, "").trim();
  if (!request || isWorkPlaceholder(request) || request === history.at(-1)) return;
  history.push(request);
  if (history.length > 12) history.splice(6, 1);
}

export function isWorkPlaceholder(value: string) {
  if (isWorkStatus(value) || isWorkConfirmation(value)) return true;
  return /^(?:(?:用户)?(?:需求|目标|任务)(?:尚未|暂未|未)(?:说明|明确|确定|提供)|未分类|未命名(?:会话|任务)?|新会话|untitled|new (?:chat|session|thread))[。.!！]?$/iu.test(
    value.trim(),
  );
}

export const WORK_SUMMARY_VERSION = 5;
export const MAX_WORK_FOLLOWUPS = 5;

export interface WorkSummaryRequest {
  /** Last user message defining the decision, possibly a steer within a run. */
  goalMessageId?: string;
  /** Only the earlier proposal may clarify a short confirmation. */
  contextRunId?: string;
  /** Later questions belonging to the same decision, in this thread only. */
  followupRunIds?: readonly string[];
  threadId: string;
  runId: string;
  /** A historical cursor cannot read an outcome recorded later. */
  at: number | null;
}

export interface ProjectWorkSummary {
  /** Older ACO hosts return a single-run recap even for a multi-run request. */
  version?: number;
  title: string;
  body: string;
  completedAt: number;
}

/** A directed edge from the producing thread to the consumer that records it. */
export interface WorkDependency {
  upstream: string;
  kind: "uses" | "handoff" | "depends";
  evidence: string;
}

export interface SessionWork {
  threadId: string;
  topic: string;
  progress: string;
  contributions: string[];
  decisions: string[];
  dependencies: WorkDependency[];
  source: "session" | "lead" | "review" | "pending";
  topicLocked: boolean;
  linksLocked: boolean;
}

export interface ProjectWorkMap {
  version?: number;
  sessions: SessionWork[];
  leadId: string | null;
  pending?: boolean;
}

/** null releases a user override without deleting the agent's assessment. */
export interface WorkCorrection {
  threadId: string;
  topic?: string | null;
  dependencies?: WorkDependency[] | null;
}

export interface SpaceTeam {
  members: string[];
  leadId: string | null;
  revision: number;
  assignments: Record<string, string>;
}

export interface SpaceConversation {
  status: string;
  messages: { id: string; role: string; text: string }[];
}

export interface SupervisorTask {
  createOnly?: true;
  targetName?: string;
  id: string;
  title: string;
  prompt: string;
  botId?: string;
  sessionId?: string;
  /** Set only when the plan chose them. */
  engine?: string;
  model?: string;
  effort?: string;
  state: "queued" | "dispatching" | "running" | "waiting" | "completed" | "failed" | "skipped";
  result?: string;
}

export interface SupervisorPlan {
  id: string;
  question: string;
  mode: "serial" | "parallel";
  state: "pending" | "rejected" | "running" | "completed" | "failed";
  tasks: SupervisorTask[];
}

export interface SupervisorToolCall {
  id: string;
  name: string;
  state: "running" | "completed" | "failed";
  count?: number;
}

export interface SupervisorStatus {
  turnContext?: boolean;
  sandboxError?: "userns" | "unavailable";
  calls?: SupervisorToolCall[];
  thread?: string;
  workspaceConversation: true;
  leadId: string | null;
  plan?: SupervisorPlan;
}

export interface SupervisorConversation {
  bot: string;
  thread: string;
}

// Client-local environment keys and collapsed state never cross devices.
export interface ProjectLayout {
  readonly groups: readonly {
    readonly id: string;
    readonly name: string;
    readonly projects: readonly string[];
  }[];
  readonly order: readonly string[];
}
export interface ProjectLayoutSnapshot extends ProjectLayout {
  readonly revision: number;
}

export function isProjectLayoutSnapshot(value: unknown): value is ProjectLayoutSnapshot {
  if (!value || typeof value !== "object") return false;
  const { revision, groups, order } = value as Partial<ProjectLayoutSnapshot>;
  const id = (s: unknown): s is string =>
    typeof s === "string" &&
    s.length > 0 &&
    s.length <= 256 &&
    !Array.from(s).some((c) => c.charCodeAt(0) < 32);
  if (
    typeof revision !== "number" ||
    !Number.isSafeInteger(revision) ||
    revision < 0 ||
    !Array.isArray(groups) ||
    groups.length > 512 ||
    !Array.isArray(order) ||
    order.length > 10000 ||
    !order.every(id) ||
    new Set(order).size !== order.length
  )
    return false;
  const ids = new Set<string>(),
    members = new Set<string>();
  for (const group of groups) {
    if (
      !group ||
      !id(group.id) ||
      ids.has(group.id) ||
      !id(group.name) ||
      !group.name.trim() ||
      !Array.isArray(group.projects) ||
      !group.projects.length
    )
      return false;
    ids.add(group.id);
    for (const project of group.projects) {
      if (!id(project) || members.has(project) || members.size >= 10000) return false;
      members.add(project);
    }
  }
  return true;
}
