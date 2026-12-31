/**
 * 设置: runtime routes behind the settings pages that keep their own state on the computer
 * (通知, 密钥与环境变量, 隐私与安全). Kept in its own file; re-exported from index.ts.
 */

/* 通知 */

export const NOTIFICATIONS = {
  /** GET -> PacNotificationPrefsInfo ; PUT PacNotificationPrefs -> PacNotificationPrefsInfo */
  preferences: "/pac/notifications/preferences",
} as const;

export const PAC_NOTIFICATION_EVENTS = [
  "task-finished",
  "approval",
  "task-failed",
  "usage-limit",
  "computer-offline",
] as const;
export type PacNotificationEvent = (typeof PAC_NOTIFICATION_EVENTS)[number];

/** Which events the runtime can mail about; the rest are system notifications only. */
export const PAC_EMAIL_EVENTS: ReadonlyArray<PacNotificationEvent> = [
  "task-finished",
  "approval",
  "task-failed",
];

export interface PacNotificationChannels {
  system: boolean;
  email: boolean;
}

export interface PacNotificationPrefs {
  events: Record<PacNotificationEvent, PacNotificationChannels>;
  quietHours: {
    enabled: boolean;
    /** Minutes past local midnight; the range may cross midnight (22:00 → 08:00). */
    start: number;
    end: number;
  };
  /** IANA zone the quiet hours are in, from the device that saved them. */
  timeZone: string;
}

export interface PacNotificationPrefsInfo extends PacNotificationPrefs {
  updatedAt: string | null;
  /** False when this computer has no route to the control plane, so it cannot send mail. */
  canSendEmail: boolean;
  /** Personal events use this computer's mailbox. Older runtimes report only connectivity. */
  personalEmailAvailable?: boolean;
}

export const DEFAULT_NOTIFICATION_PREFS: PacNotificationPrefs = {
  events: {
    "task-finished": { system: true, email: false },
    approval: { system: true, email: true },
    "task-failed": { system: true, email: true },
    "usage-limit": { system: true, email: false },
    "computer-offline": { system: true, email: false },
  },
  quietHours: { enabled: false, start: 22 * 60, end: 8 * 60 },
  timeZone: "UTC",
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const minuteOfDay = (value: unknown, fallback: number): number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 && value < 1440
    ? value
    : fallback;

/** Fills what is missing or malformed with the defaults; never throws. */
export function normalizeNotificationPrefs(input: unknown): PacNotificationPrefs {
  const body = isRecord(input) ? input : {};
  const events = isRecord(body.events) ? body.events : {};
  const quiet = isRecord(body.quietHours) ? body.quietHours : {};
  const fallback = DEFAULT_NOTIFICATION_PREFS;
  return {
    events: Object.fromEntries(
      PAC_NOTIFICATION_EVENTS.map((event) => {
        const entry = isRecord(events[event]) ? events[event] : {};
        const base = fallback.events[event];
        return [
          event,
          {
            system: typeof entry.system === "boolean" ? entry.system : base.system,
            email:
              PAC_EMAIL_EVENTS.includes(event) && typeof entry.email === "boolean"
                ? entry.email
                : PAC_EMAIL_EVENTS.includes(event) && base.email,
          },
        ];
      }),
    ) as PacNotificationPrefs["events"],
    quietHours: {
      enabled: typeof quiet.enabled === "boolean" ? quiet.enabled : fallback.quietHours.enabled,
      start: minuteOfDay(quiet.start, fallback.quietHours.start),
      end: minuteOfDay(quiet.end, fallback.quietHours.end),
    },
    timeZone: validTimeZone(body.timeZone) ?? fallback.timeZone,
  };
}

export function validTimeZone(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 64) return null;
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: value }).resolvedOptions().timeZone
      ? value
      : null;
  } catch {
    return null;
  }
}

function minuteInZone(at: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at);
  const part = (type: string) => Number(parts.find((entry) => entry.type === type)?.value ?? 0);
  return part("hour") * 60 + part("minute");
}

export function inQuietHours(prefs: PacNotificationPrefs, at: Date): boolean {
  const { enabled, start, end } = prefs.quietHours;
  if (!enabled || start === end) return false;
  const minute = minuteInZone(at, prefs.timeZone);
  return start < end ? minute >= start && minute < end : minute >= start || minute < end;
}

/** Quiet hours hold everything back except approvals, which still alert (产品方案 · 通知). */
export function notificationAllowed(
  prefs: PacNotificationPrefs,
  event: PacNotificationEvent,
  channel: keyof PacNotificationChannels,
  at: Date,
): boolean {
  if (!prefs.events[event][channel]) return false;
  return event === "approval" || !inQuietHours(prefs, at);
}

/* 密钥与环境变量 */

export const SECRETS = {
  /** GET -> PacSecretListResponse ; POST PacSecretInput -> PacSecretInfo */
  list: "/pac/secrets",
  /** PUT Partial<PacSecretInput> -> PacSecretInfo (secret fields replaced only when given) ; DELETE */
  item: (id: string) => `/pac/secrets/${encodeURIComponent(id)}`,
  /** POST -> PacSecretReveal: explicit user reveal/copy for one vault item. */
  reveal: (id: string) => `/pac/secrets/${encodeURIComponent(id)}/reveal`,
  /** GET -> { access: PacSecretAccess[] }: when Agents and Bots were handed this item, newest first. */
  access: (id: string) => `/pac/secrets/${encodeURIComponent(id)}/access`,
  /** GET -> PacSecretScopes: the projects and bots a secret can be limited to. */
  scopes: "/pac/secrets/scopes",
} as const;

export type PacSecretKind = "login" | "api_key" | "note";

/** One time a vault item's value left the vault for an Agent or Bot. */
export interface PacSecretAccess {
  at: string;
  /** `tool`: pac_vault_get; `card`: answered a request_secret card; `env`: a session's environment. */
  via: "tool" | "card" | "env";
  threadId?: string;
  botId?: string;
}

export type PacSecretScope =
  | { kind: "all" }
  | { kind: "project"; id: string }
  | { kind: "bot"; id: string };

/** A saved vault item as the list sees it: never plaintext passwords, keys or notes. */
export interface PacSecretInfo {
  id: string;
  /** Only a protected credential reference can be issued for this item. */
  refOnly?: boolean;
  /** Defaults to "api_key" when coming from an older runtime. */
  kind?: PacSecretKind;
  /** Display title (e.g. "GitHub", "OPENAI_API_KEY", "SSH Recovery"). */
  name: string;
  /** Shell-safe environment variable name injected into Agent/Bot sessions, when set. */
  envVar?: string | null;
  /** A narrower automatic injection target retained when an existing credential was shared. */
  envScope?: Exclude<PacSecretScope, { kind: "all" }> & { label: string | null };
  /** Optional website or service URL (e.g. "https://github.com"). */
  url?: string | null;
  /** Optional account username, email or login ID. */
  username?: string | null;
  /** Whether a 2FA TOTP secret is saved on this item. */
  hasTotp?: boolean;
  /** Whether encrypted notes are saved on this item. */
  hasNotes?: boolean;
  scope: PacSecretScope;
  /** Project title or bot name, when the scope is one of them and it still exists. */
  scopeLabel: string | null;
  createdAt: string;
  updatedAt: string;
  /** When a session, bot or MCP tool last used it. */
  lastUsedAt: string | null;
}

export interface PacSecretListResponse {
  secrets: PacSecretInfo[];
  capabilities?: {
    unifiedVault?: boolean;
  };
}

export interface PacSecretReveal {
  id: string;
  value: string;
  notes: string | null;
  totpCode: string | null;
  totpRemainingSeconds: number | null;
  hasTotp: boolean;
}

export interface PacSecretInput {
  kind?: PacSecretKind;
  name: string;
  value: string;
  envVar?: string | null;
  url?: string | null;
  username?: string | null;
  /** Base32 TOTP secret or otpauth:// URI; empty string clears it on update. */
  totpSecret?: string | null;
  /** Encrypted notes; empty string clears it on update. */
  notes?: string | null;
  scope: PacSecretScope;
}

export interface PacSecretScopes {
  projects: Array<{ id: string; title: string }>;
  bots: Array<{ id: string; name: string }>;
}

/** Environment variable names a secret may take: shell-safe, and none the Harness itself runs on. */
export const SECRET_NAME_PATTERN = /^[A-Z_][A-Z0-9_]{0,127}$/;
const RESERVED_SECRET_NAMES = new Set([
  "PATH",
  "HOME",
  "SHELL",
  "USER",
  "LOGNAME",
  "PWD",
  "TMPDIR",
  "LANG",
  "TERM",
]);
const RESERVED_SECRET_PREFIXES = [
  "LD_",
  "DYLD_",
  "NODE_",
  "EVEROS_",
  "PAC_",
  "T3CODE_",
  "CLAUDE_CODE_",
  "CODEX_",
];

export function secretNameProblem(name: string): "format" | "reserved" | null {
  if (!SECRET_NAME_PATTERN.test(name)) return "format";
  if (
    RESERVED_SECRET_NAMES.has(name) ||
    RESERVED_SECRET_PREFIXES.some((prefix) => name.startsWith(prefix))
  ) {
    return "reserved";
  }
  return null;
}

/* 隐私与安全 · 会话数据 */

export const SESSIONS = {
  /** GET -> PacSessionRetention ; PUT { days } -> PacSessionRetention */
  retention: "/pac/sessions/retention",
  /** GET -> .tar.gz of every session as Markdown and JSON */
  export: "/pac/sessions/export",
} as const;

/** 0 keeps sessions forever. */
export const PAC_RETENTION_DAYS = [0, 30, 90, 180, 365] as const;
export type PacRetentionDays = (typeof PAC_RETENTION_DAYS)[number];

export interface PacSessionRetention {
  days: PacRetentionDays;
  lastRunAt: string | null;
  /** Sessions the last run archived. */
  lastArchived: number;
}

/* Harness CLI · 权限与审批 */

export const HARNESS = {
  /** GET -> PacClaudePermissions ; PUT PacClaudePermissions -> PacClaudePermissions */
  claudePermissions: "/pac/harness/claude/permissions",
} as const;

/** "default" leaves it to the session's permission mode. */
export const PAC_ACTION_LEVELS = ["default", "allow", "ask", "deny"] as const;
export type PacActionLevel = (typeof PAC_ACTION_LEVELS)[number];

export const PAC_HARNESS_ACTIONS = ["command", "files", "network"] as const;
export type PacHarnessAction = (typeof PAC_HARNESS_ACTIONS)[number];

/** Claude Code's own permission rules (~/.claude/settings.json `permissions`), as PAC edits them. */
export interface PacClaudePermissions {
  actions: Record<PacHarnessAction, PacActionLevel>;
  /** Command prefixes, e.g. "npm run test", "git push --force". */
  commands: { allow: string[]; deny: string[] };
  /** Folders outside the project the Agent may read and write. */
  directories: string[];
}
