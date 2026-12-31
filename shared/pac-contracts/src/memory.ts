/** ACO memory and installed skills. Each memory scope is one EverOS partition. */

export const MEMORY = {
  status: "/pac/memory/status", // GET -> MemoryStatusDetail
  search: "/pac/memory/search", // POST { scope, query, method?, kind? } -> MemoryItemsPage
} as const;

export const MEMORY_API = {
  /** GET -> MemoryQuota */
  quota: "/pac/memory/quota",
  dream: "/pac/memory/dream",
  checkout: "/pac/memory/checkout",
  /** GET -> { scopes: MemoryScope[] } */
  scopes: "/pac/memory/scopes",
  /** GET ?scope=&kind=&page= -> MemoryItemsPage */
  items: "/pac/memory/items",
  /** GET ?scope= -> { profile: MemoryProfile | null }. PUT { scope, ...MemoryProfileEdit }. */
  profile: "/pac/memory/profile",
  /** PUT { name, timeZone? } for the account holder. */
  identity: "/pac/memory/identity",
  /** POST { scope, content } -> MemoryItem */
  create: "/pac/memory/create",
  /** DELETE ?scope=&id= removes an episode and its facts. */
  item: "/pac/memory/item",
  /** POST { scope, session } removes a conversation from EverOS. */
  forgetSession: "/pac/memory/forget-session",
  /** POST retries pending conversations and indexing. */
  replay: "/pac/memory/replay",
  /** POST requests an additional reflection pass across this computer's partitions. */
  reflect: "/pac/memory/reflect",
  /** GET -> SkillListReport. POST SkillImport -> SkillInfo. */
  skills: "/pac/memory/skills",
  /** DELETE ?shared=1 -> { ok: true } */
  skill: (name: string) => `/pac/memory/skills/${encodeURIComponent(name)}`,
  /** GET -> ThreadMemorySetting ; PUT { enabled } -> ThreadMemorySetting (不想被记住: no recall, no capture) */
  thread: (threadId: string) => `/pac/memory/threads/${encodeURIComponent(threadId)}`,
  /** GET -> MemorySettings ; PUT Partial<MemorySettings> -> MemorySettings (允许 Agent 记忆) */
  settings: "/pac/memory/settings",
  /** POST { scope } or { all: true } -> MemoryClearResult (清空全部: every scope when none is given) */
  clear: "/pac/memory/clear",
  /** PUT { enabled, shared? } -> SkillInfo (off = removed from the skill store, content kept here) */
  skillState: (name: string) => `/pac/memory/skills/${encodeURIComponent(name)}/state`,
  /**
   * POST { shared?, confirm? } -> SkillInfo | { review: SkillUpdateReview }. A skill installed from
   * Git is fetched again from its address. Without `confirm` (or when the repository moved on since
   * the review) nothing is installed and the review says what would change; `confirm` is that
   * review's `version`.
   */
  skillUpdate: (name: string) => `/pac/memory/skills/${encodeURIComponent(name)}/update`,
  /** GET -> GlobalInstructions ; PUT { content } -> GlobalInstructions (全局指令, every Harness on this computer) */
  instructions: "/pac/memory/instructions",
} as const;

/** Longest 全局指令 the runtime accepts. */
export const INSTRUCTIONS_MAX = 4000;

export interface GlobalInstructions {
  content: string;
  /** Home-relative files that carry it, e.g. ".claude/CLAUDE.md". */
  files: string[];
  max: number;
}

export interface MemorySettings {
  /** 允许 Agent 记忆. Off: every Harness session runs with no recall and no capture. */
  enabled: boolean;
  /** 自动整理记忆: distil memories from quiet conversations (only while `enabled`). Default on. */
  autoDigest: boolean;
  /** Include relevant EverOS user profiles in automatic recall. */
  profileSummary?: boolean;
  /** Consolidate new private-project evidence into the personal profile overnight. */
  dream?: boolean;
}

export interface MemoryClearResult {
  ok: true;
}

/** Account-wide balance including purchased credit. An unreachable gateway has no known balance. */
export type MemoryQuota =
  | {
      state: "active" | "exhausted" | "ineligible";
      limitUsd: number;
      spentUsd: number;
      remainingUsd: number;
    }
  | { state: "unavailable" };

export interface MemoryStatusDetail {
  available: boolean;
  version?: string;
  error?: string;
  /** 允许 Agent 记忆 (MEMORY_API.settings). */
  enabled?: boolean;
  pendingDigests?: number;
  failedDigests?: number;
  memoryScopes?: number;
  dream?: {
    timeZone: string;
    running: boolean;
    deferred?: "idle" | "retry";
    last?: { at: number; episodes: number; updated: boolean };
  };
}

/** user = 你; peer:<peer> = a project's, a Space's, or a bot's partition. */
export interface MemoryScope {
  id: string; // "user" | "peer:<peerId>" | "space:<spaceId>"
  kind: "user" | "project" | "bot" | "space" | "group";
  label: string;
  peerId?: string;
  botId?: string;
  projectId?: string;
  spaceId?: string;
  repoIdentity?: string;
  role?: "owner" | "editor" | "viewer";
  /** The project, Space or Bot was deleted; its memories stay until cleared. */
  deleted?: boolean;
  /** pac-memory://<peer> */
  root: string;
}

export type MemoryKind = "episode" | "agent_case" | "agent_skill";
export type MemorySearchMethod = "keyword" | "vector" | "hybrid" | "agentic" | "llm_multiround";

/** Native EverOS ids are unique only within their partition. */
export interface MemoryRecord {
  kind: MemoryKind;
  id: string;
  session: string | null;
  timestamp: string | null;
  subject: string;
  summary: string;
  text: string;
  score: number | null;
  facts: Array<{ text: string; score: number | null }>;
}

export interface MemoryItem extends MemoryRecord {
  scope: string;
  uri: string;
}

/** Number of items per page of the EverOS list (MEMORY_API.items). */
export const MEMORY_PAGE_SIZE = 30;

export interface MemoryItemsPage {
  total: number;
  items: MemoryItem[];
  /** Only on the owner's episode list for an active Bot. Pending includes failed retries. */
  botLearning?: {
    enabled: boolean;
    pendingDigests: number;
    failedDigests: number;
  };
}

/** A Bot's own notes are separate from its EverOS partition. */
export const NATIVE_MEMORY_API = {
  /** GET ?botId=&threadId=&topicPage= → NativeMemorySnapshot. Only botId is required. */
  snapshot: "/pac/omb/native-memory",
  /** PUT { botId, path, text, expectedHash? } → NativeMemorySaveResult. DELETE ?botId=&path=. */
  file: "/pac/omb/native-memory/file",
  /** POST { botId } */
  tidy: "/pac/omb/native-memory/tidy",
} as const;

export interface NativeMemoryDoc {
  readonly path: string;
  readonly text: string;
  readonly hash: string;
  readonly exists: boolean;
  readonly isTemplate?: boolean;
}

export interface NativeMemoryTopic extends NativeMemoryDoc {
  readonly name: string;
  readonly bytes: number;
  readonly modifiedAt: number;
}

export interface NativeMemoryThreadDoc extends NativeMemoryDoc {
  readonly threadId: string;
  readonly scoped: boolean;
}

export interface NativeMemorySnapshot {
  /** A requested note or status could not be read. A complete page omits this flag. */
  readonly partial?: boolean;
  readonly enabled: boolean;
  readonly upkeepEnabled: boolean;
  readonly learnAboutMe: boolean;
  readonly truncated: boolean;
  readonly mainDoc: NativeMemoryDoc;
  readonly topics: readonly NativeMemoryTopic[];
  /** Newest first. Only an explicitly selected day's private note is loaded. */
  readonly dailyDates?: readonly string[];
  readonly dailyDoc?: NativeMemoryDoc;
  /** Older ACO versions omit pagination. Page numbers start at 1 and clamp to the last page. */
  readonly topicPage?: number;
  readonly topicPageSize?: number;
  readonly topicTotal?: number;
  readonly threadDoc?: NativeMemoryThreadDoc;
}

export type NativeMemorySaveResult =
  | { readonly ok: true; readonly doc: NativeMemoryDoc }
  | {
      readonly ok: false;
      readonly conflict: true;
      readonly current: string;
      readonly currentHash: string;
    };

export interface MemoryProfile {
  etag: string;
  timestamp: number;
  primary_language: string | null;
  summary: string;
  /** An owner-facing synopsis that repeats facts already supplied to the agent. */
  summary_from_facts?: boolean;
  explicit_info: Array<{
    description: string;
    category?: string | null;
    evidence?: string | null;
    observed_at?: number | null;
  }>;
  implicit_traits: Array<{
    description: string;
    trait?: string | null;
    basis?: string | null;
    observed_at?: number | null;
  }>;
  do_not_record: Array<{ topic: string }>;
  /** For owner review only. These do not enter the profile shown to the agent. */
  pending?: Array<{ description: string }>;
}

export interface MemoryProfileEdit {
  /** Null only when creating a profile. Stale edits must be rejected. */
  etag: string | null;
  field: "summary" | "explicit_info" | "implicit_traits" | "do_not_record" | "pending" | "reset";
  /** Omitted to add, supplied to replace or remove. Empty text removes the addressed item.
   * For a pending entry the index is required and nonempty text confirms it as a stated fact. */
  index?: number;
  text: string;
}

export interface MemoryReplayResult {
  digests: number;
  queued: number;
}

/** What updating a Git-installed skill would change; files are paths inside the skill's folder. */
export interface SkillUpdateReview {
  /** Names exactly the content that was reviewed; sent back as `confirm` to install it. */
  version: string;
  added: string[];
  changed: string[];
  removed: string[];
}

export interface SkillInfo {
  name: string;
  description?: string;
  /** pac://skills/shared (every Agent and Bot on this computer) or pac://skills/personal (yours). */
  root: string;
  shared: boolean;
  /** Installed by PAC from pac-skills/. */
  builtin?: boolean;
  /** The skill's folder on this computer. */
  uri?: string;
  /** Tools the skill says it needs (front matter metadata.pac.requires). */
  requires?: string[];
  /** Of those, the ones not registered, turned off or limited to bots right now. */
  missingTools?: string[];
  /** The https Git address it was installed from; such a skill can be updated from there. */
  git?: string;
  /** false = turned off in 设置 → 技能 (agents do not find it). */
  enabled: boolean;
}

export interface SkillListReport {
  skills: SkillInfo[];
  /** This ACO can import a single GitHub directory and rejects an existing skill in that scope. */
  githubFolders?: boolean;
  registry?: {
    linked: string[];
    missing: string[];
    conflicts: string[];
    unavailable: string[];
    rootIssues?: Record<string, string>;
  };
}

export type SkillImport =
  | { content: string; shared?: boolean } // a SKILL.md with front matter (name, description)
  | { git: string; shared?: boolean };

export interface ThreadMemorySetting {
  saved?: number;
  offered?: number;
  threadId: string;
  enabled: boolean;
  /** Memory partition the thread's Harness gets, when not the project default. */
  peerId?: string;
}
