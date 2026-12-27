// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- plain TypeScript PAC store outside the Effect runtime.
/**
 * 密码箱: local AES-256-GCM vault (logins + 2FA, API keys, secure notes) keyed by `secrets.key`
 * (0600). Lists return metadata only; decryption happens on reveal, Harness env, or scoped MCP.
 */
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  secretNameProblem,
  type PacSecretAccess,
  type PacSecretInfo,
  type PacSecretInput,
  type PacSecretKind,
  type PacSecretReveal,
  type PacSecretScope,
} from "@t3tools/pac-contracts";

import { openPacDb, type Migration, type PacDb, type SqlValue } from "../store/sqlite.ts";
import { PacHttpError, randomId, sha256 } from "../util.ts";
import {
  type PacSecretRequestLookup,
  type PacSecretRequestVaultValue,
  secretRequestCanonicalTokenKey,
  secretRequestHint,
  secretRequestTitleKey,
  isOneTimeCode,
  secretRequestDestination,
} from "./requestVault.ts";
import { generateTotp, parseTotp, storedTotp, totpParams } from "./totp.ts";

const migrations = (
  encrypt: (value: string) => Uint8Array,
  decrypt: (value: Uint8Array) => string | null,
): readonly Migration[] => [
  `CREATE TABLE secret (
     id TEXT PRIMARY KEY,
     name TEXT NOT NULL,
     scope_kind TEXT NOT NULL CHECK (scope_kind IN ('all', 'project', 'bot')),
     scope_id TEXT NOT NULL DEFAULT '',
     value_enc BLOB NOT NULL,
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL,
     last_used_at TEXT,
     UNIQUE (name, scope_kind, scope_id)
   );
   CREATE TABLE thread_project (thread_id TEXT PRIMARY KEY, project_id TEXT NOT NULL);`,
  `CREATE TABLE secret_v2 (
     id TEXT PRIMARY KEY,
     kind TEXT NOT NULL DEFAULT 'api_key' CHECK (kind IN ('login', 'api_key', 'note')),
     name TEXT NOT NULL,
     env_var TEXT,
     url TEXT,
     username TEXT,
     totp_enc BLOB,
     notes_enc BLOB,
     scope_kind TEXT NOT NULL CHECK (scope_kind IN ('all', 'project', 'bot')),
     scope_id TEXT NOT NULL DEFAULT '',
     value_enc BLOB NOT NULL,
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL,
     last_used_at TEXT
   );
   INSERT INTO secret_v2 (
     id, kind, name, env_var, scope_kind, scope_id, value_enc, created_at, updated_at, last_used_at
   )
   SELECT
     id, 'api_key', name, name, scope_kind, scope_id, value_enc, created_at, updated_at, last_used_at
   FROM secret;
   DROP TABLE secret;
   ALTER TABLE secret_v2 RENAME TO secret;
   CREATE UNIQUE INDEX secret_env_scope_idx
     ON secret (env_var, scope_kind, scope_id)
     WHERE env_var IS NOT NULL;`,
  `CREATE TABLE vault_delivery (
    thread_id TEXT NOT NULL, namespace TEXT NOT NULL, request_key TEXT NOT NULL,
    fingerprint TEXT NOT NULL, item_id TEXT NOT NULL, name TEXT NOT NULL, handle_enc BLOB NOT NULL,
    PRIMARY KEY (thread_id, namespace, request_key), UNIQUE (thread_id, item_id)
  );`,
  // Who was handed a value and when, so a leaked credential can be traced to a session.
  `CREATE TABLE secret_access (
    access_id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, item_id TEXT NOT NULL,
    via TEXT NOT NULL, thread_id TEXT, bot_id TEXT
  );
  CREATE INDEX secret_access_by_item ON secret_access (item_id, access_id);`,
  // Keep old request receipts replayable while allowing a new run to use the same item.
  `ALTER TABLE vault_delivery RENAME TO vault_delivery_old;
   CREATE TABLE vault_delivery (
     thread_id TEXT NOT NULL, namespace TEXT NOT NULL, request_key TEXT NOT NULL,
     fingerprint TEXT NOT NULL, item_id TEXT NOT NULL, name TEXT NOT NULL, handle_enc BLOB NOT NULL,
     run_id TEXT NOT NULL DEFAULT '',
     PRIMARY KEY (thread_id, namespace, request_key), UNIQUE (thread_id, run_id, item_id)
   );
   INSERT INTO vault_delivery (thread_id, namespace, request_key, fingerprint, item_id, name, handle_enc)
     SELECT thread_id, namespace, request_key, fingerprint, item_id, name, handle_enc FROM vault_delivery_old;
   DROP TABLE vault_delivery_old;`,
  `CREATE TABLE secret_request_alias (
     item_id TEXT NOT NULL REFERENCES secret(id) ON DELETE CASCADE,
     label TEXT NOT NULL,
     PRIMARY KEY (item_id, label)
   );
   CREATE TRIGGER clear_secret_request_alias AFTER UPDATE ON secret
   WHEN OLD.name IS NOT NEW.name OR OLD.kind IS NOT NEW.kind OR OLD.url IS NOT NEW.url
     OR OLD.username IS NOT NEW.username OR OLD.env_var IS NOT NEW.env_var
     OR OLD.scope_kind IS NOT NEW.scope_kind OR OLD.scope_id IS NOT NEW.scope_id
     OR OLD.value_enc IS NOT NEW.value_enc
   BEGIN DELETE FROM secret_request_alias WHERE item_id = NEW.id; END;`,
  // Aliases identify the credential; a replacement value keeps its confirmed names.
  `DROP TRIGGER clear_secret_request_alias;
   CREATE TRIGGER clear_secret_request_alias AFTER UPDATE ON secret
   WHEN OLD.name IS NOT NEW.name OR OLD.kind IS NOT NEW.kind OR OLD.url IS NOT NEW.url
     OR OLD.username IS NOT NEW.username OR OLD.env_var IS NOT NEW.env_var
     OR OLD.scope_kind IS NOT NEW.scope_kind OR OLD.scope_id IS NOT NEW.scope_id
   BEGIN DELETE FROM secret_request_alias WHERE item_id = NEW.id; END;`,
  // Keep old environment bindings in their original columns. On rollback the previous
  // server still scopes injection correctly and cannot decrypt a reference as a raw key.
  `ALTER TABLE secret ADD COLUMN shared_legacy INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE secret ADD COLUMN reference_enc BLOB;
   UPDATE secret SET shared_legacy = 1 WHERE scope_kind != 'all';
   CREATE VIEW vault_item AS SELECT
     id, kind, name, env_var, url, username, totp_enc, notes_enc, created_at, updated_at, last_used_at,
     COALESCE(reference_enc, value_enc) AS value_enc, reference_enc IS NOT NULL AS ref_only,
     CASE WHEN shared_legacy THEN 'all' ELSE scope_kind END AS scope_kind,
     CASE WHEN shared_legacy THEN '' ELSE scope_id END AS scope_id,
     CASE WHEN shared_legacy THEN scope_kind END AS env_scope_kind,
     CASE WHEN shared_legacy THEN scope_id END AS env_scope_id
   FROM secret;`,
  (db) => {
    db.exec(`ALTER TABLE secret ADD COLUMN totp_params TEXT;
      DROP VIEW vault_item;
      CREATE VIEW vault_item AS SELECT
        id, kind, name, env_var, url, username, totp_enc, totp_params, notes_enc,
        created_at, updated_at, last_used_at,
        COALESCE(reference_enc, value_enc) AS value_enc, reference_enc IS NOT NULL AS ref_only,
        CASE WHEN shared_legacy THEN 'all' ELSE scope_kind END AS scope_kind,
        CASE WHEN shared_legacy THEN '' ELSE scope_id END AS scope_id,
        CASE WHEN shared_legacy THEN scope_kind END AS env_scope_kind,
        CASE WHEN shared_legacy THEN scope_id END AS env_scope_id
      FROM secret;`);
    // Restore rollback compatibility for logins already imported by the first Bot adapter.
    const rows = db.prepare("SELECT id, totp_enc FROM secret WHERE totp_enc IS NOT NULL").all();
    const update = db.prepare("UPDATE secret SET totp_enc = ?, totp_params = ? WHERE id = ?");
    for (const row of rows) {
      const seed = decrypt(row.totp_enc as Uint8Array);
      if (!seed?.startsWith("{")) continue;
      const totp = storedTotp(seed);
      if (totp) update.run(encrypt(totp.secret), totpParams(totp), row.id!);
    }
  },
];

const CONFIRMED_ALIAS =
  "EXISTS (SELECT 1 FROM secret_request_alias WHERE item_id = secret.id AND label = ?) AS confirmed_alias";

const ACCESS_LOG_KEEP = 20_000;

/** Who a value is handed to; absent for the user's own reveal in the App. */
export interface SecretAccessBy {
  via: PacSecretAccess["via"];
  threadId?: string | undefined;
  botId?: string | null | undefined;
}

const MAX_VALUE = 32 * 1024;
const MAX_TITLE = 160;
const MAX_URL = 1024;
const MAX_USERNAME = 320;
const MAX_NOTES = 32 * 1024;

interface SecretRow {
  id: string;
  kind: PacSecretKind;
  name: string;
  env_var: string | null;
  env_scope_kind: "project" | "bot" | null;
  env_scope_id: string | null;
  ref_only: number;
  url: string | null;
  username: string | null;
  totp_enc: Uint8Array | null;
  totp_params: string | null;
  notes_enc: Uint8Array | null;
  scope_kind: PacSecretScope["kind"];
  scope_id: string;
  value_enc: Uint8Array;
  created_at: string;
  updated_at: string;
  last_used_at: string | null;
}

export interface SecretsStoreOptions {
  dataDir: string;
  /** Project title / bot name for the list; null when it no longer exists. */
  scopeLabel?: (scope: PacSecretScope) => string | null;
  /** Told once per item whose value no longer decrypts (a lost or replaced `secrets.key`). */
  onUndecryptable?: (name: string) => void;
}

/** Where a thread belongs, for scoping: its project and, for bot runs, its bot. */
export interface ThreadScope {
  projectId: string | null;
  botId: string | null;
}

export interface VaultLookup {
  id?: string | undefined;
  name?: string | undefined;
  url?: string | undefined;
}

export interface VaultListFilter {
  query?: string | undefined;
  kind?: PacSecretKind | undefined;
}

function loadKey(dataDir: string): Buffer {
  const file = NodePath.join(dataDir, "secrets.key");
  try {
    const key = NodeFS.readFileSync(file);
    if (key.length === 32) return key;
  } catch {
    // first start
  }
  const key = NodeCrypto.randomBytes(32);
  NodeFS.mkdirSync(dataDir, { recursive: true });
  // "wx": two runtimes never race each other into different keys.
  try {
    NodeFS.writeFileSync(file, key, { mode: 0o600, flag: "wx" });
  } catch {
    const existing = NodeFS.readFileSync(file);
    if (existing.length === 32) return existing;
    throw new Error("secrets.key is damaged; move it away to start over (saved secrets are lost).");
  }
  NodeFS.chmodSync(file, 0o600);
  return key;
}

function parseKind(input: unknown): PacSecretKind {
  if (input === undefined) return "api_key";
  if (input === "login" || input === "api_key" || input === "note") return input;
  throw new PacHttpError(400, "invalid_argument", "kind must be login, api_key, or note.");
}

function parseScope(input: unknown): PacSecretScope {
  const scope = (typeof input === "object" && input !== null ? input : {}) as Record<
    string,
    unknown
  >;
  if (scope.kind === undefined || scope.kind === "all") return { kind: "all" };
  if (scope.kind === "project" || scope.kind === "bot") {
    const id = typeof scope.id === "string" ? scope.id.trim() : "";
    if (!id)
      throw new PacHttpError(
        400,
        "invalid_argument",
        PacHttpError.text`scope.id is required for ${scope.kind}.`,
      );
    return { kind: scope.kind, id };
  }
  throw new PacHttpError(400, "invalid_argument", "scope.kind must be all, project or bot.");
}

function checkTitle(name: unknown): string {
  const text = typeof name === "string" ? name.trim() : "";
  if (text.length === 0 || text.length > MAX_TITLE) {
    throw new PacHttpError(
      400,
      "invalid_argument",
      PacHttpError.text`name must be 1 to ${MAX_TITLE} characters.`,
    );
  }
  return text;
}

function checkEnvVar(name: unknown): string {
  const text = typeof name === "string" ? name.trim() : "";
  const problem = secretNameProblem(text);
  if (problem === "format") {
    throw new PacHttpError(
      400,
      "invalid_argument",
      "Use capital letters, digits and _ for the name, e.g. GITHUB_TOKEN.",
    );
  }
  if (problem === "reserved") {
    throw new PacHttpError(
      400,
      "invalid_argument",
      PacHttpError.text`${text} is used by the runtime itself.`,
    );
  }
  return text;
}

function parseOptionalEnvVar(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") {
    throw new PacHttpError(400, "invalid_argument", "envVar must be a string.");
  }
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : checkEnvVar(trimmed);
}

function parseOptionalText(value: unknown, field: string, maxLen: number): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") {
    throw new PacHttpError(400, "invalid_argument", PacHttpError.text`${field} must be a string.`);
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length > maxLen) {
    throw new PacHttpError(
      400,
      "invalid_argument",
      PacHttpError.text`${field} must be at most ${maxLen} characters.`,
    );
  }
  return trimmed;
}

function checkValue(value: unknown): string {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_VALUE) {
    throw new PacHttpError(400, "invalid_argument", "value must be 1 to 32768 characters.");
  }
  return value;
}

type ScopedRow = Pick<SecretRow, "scope_kind" | "scope_id">;

function scopeRank(row: ScopedRow, scope: ThreadScope | "all"): number {
  if (scope === "all") return 1;
  if (row.scope_kind === "all") return 1;
  if (row.scope_kind === "project" && row.scope_id === scope.projectId) return 2;
  if (row.scope_kind === "bot" && row.scope_id === scope.botId) return 3;
  return 0;
}

/** All matches in the most specific accessible scope; callers decide how to report ties. */
function bestScopedMatches<T extends ScopedRow>(rows: T[], scope: ThreadScope | "all"): T[] {
  let best = 0;
  let matches: T[] = [];
  for (const row of rows) {
    const rank = scopeRank(row, scope);
    if (!rank || rank < best) continue;
    if (rank > best) matches = [];
    best = rank;
    matches.push(row);
  }
  return matches;
}

function matchesRequestName(row: Pick<SecretRow, "name" | "env_var">, name: string): boolean {
  const lower = name.trim().toLowerCase();
  return row.name.toLowerCase() === lower || row.env_var?.toLowerCase() === lower;
}

/** Bare domains search their subdomains. Supplying a page constrains every lookup to that destination. */
/** "GitHub token (work)" is the label "GitHub token" saved for a second account or page. */
function isQualifiedName(stored: string, label: string): boolean {
  const lower = stored.toLowerCase(),
    prefix = `${label.trim().toLowerCase()} (`;
  return lower.startsWith(prefix) && lower.endsWith(")") && lower.length > prefix.length + 1;
}

function uniqueRequestName(
  label: string,
  qualifier: string | null,
  taken: (name: string) => boolean,
): string {
  if (!taken(label)) return label;
  const fit = (suffix: string) => `${label.slice(0, MAX_TITLE - suffix.length - 3)} (${suffix})`;
  const trimmed = qualifier?.trim().slice(0, 60);
  if (trimmed && !taken(fit(trimmed))) return fit(trimmed);
  for (let i = 2; ; i++) if (!taken(fit(String(i)))) return fit(String(i));
}

const withScheme = (raw: string): string =>
  /^[a-z][a-z0-9+.-]*:\/\//iu.test(raw) ? raw : `https://${raw}`;

function webHostOf(raw: string): string | null {
  try {
    const parsed = new URL(withScheme(raw));
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.hostname : null;
  } catch {
    return null;
  }
}

/**
 * Items on the same site: a bare domain also finds its subdomains; a full URL also finds the
 * items of its parent domain ("https://app.example.com/x" finds an item saved for example.com).
 */
function vaultHostFilter(input: string, bareHost: boolean): (row: SecretRow) => boolean {
  const host = webHostOf(input);
  if (host === null) throw new PacHttpError(400, "invalid_argument", "Provide a valid URL.");
  return (row) => {
    const stored = row.url ? webHostOf(row.url) : null;
    if (stored === null) return false;
    return (
      stored === host || stored.endsWith(`.${host}`) || (!bareHost && host.endsWith(`.${stored}`))
    );
  };
}

const isBareHost = (input: string): boolean => /^(?:[a-z0-9.-]+|\[[a-f0-9:]+\])$/iu.test(input);

/** Bare domains search their subdomains. Supplying a page constrains every lookup to that destination. */
function vaultUrlFilter(input: string): (row: SecretRow) => boolean {
  if (isBareHost(input)) return vaultHostFilter(input, true);
  const url = withScheme(input);
  return (row) => {
    const tokenKey = row.kind === "api_key" ? secretRequestCanonicalTokenKey(row.name) : null;
    const destination = secretRequestDestination(url, tokenKey);
    // A URL saved without its scheme ("github.com/login") names the same https page.
    const stored = row.url ? withScheme(row.url) : row.url;
    return destination !== undefined && destination === secretRequestDestination(stored, tokenKey);
  };
}

export class SecretsStore {
  private readonly db: PacDb;
  private readonly key: Buffer;
  private readonly options: SecretsStoreOptions;
  private readonly undecryptable = new Set<string>();

  constructor(options: SecretsStoreOptions) {
    this.options = options;
    this.key = loadKey(options.dataDir);
    this.db = openPacDb(
      options.dataDir,
      "secrets.sqlite",
      "secrets",
      migrations(this.encrypt.bind(this), this.decrypt.bind(this)),
    );
  }

  close() {
    this.db.close();
  }

  /** Internal storage for the local Bot vault adapter. Never register this as a PAC service. */
  homeVaultBackend() {
    return {
      db: this.db,
      encrypt: this.encrypt.bind(this),
      decrypt: this.decrypt.bind(this),
      recordAccess: this.recordAccess.bind(this),
    };
  }

  private encrypt(value: string): Uint8Array {
    const iv = NodeCrypto.randomBytes(12);
    const cipher = NodeCrypto.createCipheriv("aes-256-gcm", this.key, iv);
    const body = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), body]);
  }

  private decrypt(blob: Uint8Array | null): string | null {
    if (blob === null) return null;
    try {
      const data = Buffer.from(blob);
      const decipher = NodeCrypto.createDecipheriv("aes-256-gcm", this.key, data.subarray(0, 12));
      decipher.setAuthTag(data.subarray(12, 28));
      return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString("utf8");
    } catch {
      return null;
    }
  }

  private info(row: SecretRow): PacSecretInfo {
    const scope: PacSecretScope =
      row.scope_kind === "all" ? { kind: "all" } : { kind: row.scope_kind, id: row.scope_id };
    const envScope =
      row.env_var && row.env_scope_kind && row.env_scope_id
        ? { kind: row.env_scope_kind, id: row.env_scope_id }
        : null;
    return {
      id: row.id,
      kind: row.kind,
      name: row.name,
      ...(row.ref_only ? { refOnly: true } : {}),
      envVar: row.env_var,
      ...(envScope
        ? { envScope: { ...envScope, label: this.options.scopeLabel?.(envScope) ?? null } }
        : {}),
      url: row.url,
      username: row.username,
      hasTotp: row.totp_enc !== null,
      hasNotes: row.notes_enc !== null,
      scope,
      scopeLabel: scope.kind === "all" ? null : (this.options.scopeLabel?.(scope) ?? null),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      lastUsedAt: row.last_used_at,
    };
  }

  list(): PacSecretInfo[] {
    return this.db
      .all<SecretRow>("SELECT * FROM vault_item ORDER BY name COLLATE NOCASE, scope_kind, scope_id")
      .map((row) => this.info(row));
  }

  listForScope(scope: ThreadScope | "all", filter: VaultListFilter = {}): PacSecretInfo[] {
    const q = filter.query?.trim().toLowerCase() ?? "";
    return this.db
      .all<SecretRow>("SELECT * FROM vault_item ORDER BY name COLLATE NOCASE, scope_kind, scope_id")
      .filter((row) => scopeRank(row, scope) > 0)
      .filter((row) => !filter.kind || row.kind === filter.kind)
      .filter((row) => {
        if (!q) return true;
        return [row.name, row.url, row.username, row.env_var].some(
          (field) => typeof field === "string" && field.toLowerCase().includes(q),
        );
      })
      .map((row) => this.info(row));
  }

  private row(id: string): SecretRow {
    const row = this.db.get<SecretRow>("SELECT * FROM vault_item WHERE id = ?", id);
    if (!row) throw new PacHttpError(404, "not_found", "No such secret.");
    return row;
  }

  private assertEnvFree(envVar: string | null, scope: PacSecretScope, except?: string) {
    if (envVar === null) return;
    const clash = this.db.get<{ id: string }>(
      "SELECT id FROM secret WHERE env_var = ? AND scope_kind = ? AND scope_id = ?",
      envVar,
      scope.kind,
      scope.kind === "all" ? "" : scope.id,
    );
    if (clash && clash.id !== except) {
      throw new PacHttpError(
        409,
        "conflict",
        PacHttpError.text`${envVar} already exists for this scope.`,
      );
    }
  }

  create(input: Partial<PacSecretInput>): PacSecretInfo {
    const legacyEnvCall = input.kind === undefined && input.envVar === undefined;
    const kind = parseKind(input.kind);
    const name = legacyEnvCall ? checkEnvVar(input.name) : checkTitle(input.name);
    const envVar = legacyEnvCall ? name : parseOptionalEnvVar(input.envVar);
    const value = checkValue(input.value);
    const scope = parseScope(input.scope);
    const url = parseOptionalText(input.url, "url", MAX_URL);
    const username = parseOptionalText(input.username, "username", MAX_USERNAME);
    const totpRaw = parseOptionalText(input.totpSecret, "totpSecret", 2048);
    const totp = totpRaw ? parseTotp(totpRaw) : null;
    const notesRaw = parseOptionalText(input.notes, "notes", MAX_NOTES);
    const notesEnc = notesRaw ? this.encrypt(notesRaw) : null;

    this.assertEnvFree(envVar, scope);
    const now = new Date().toISOString();
    const id = randomId();
    this.db.run(
      `INSERT INTO secret (
         id, kind, name, env_var, url, username, totp_enc, totp_params, notes_enc,
         scope_kind, scope_id, value_enc, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      kind,
      name,
      envVar,
      url,
      username,
      totp ? this.encrypt(totp.secret) : null,
      totpParams(totp),
      notesEnc,
      scope.kind,
      scope.kind === "all" ? "" : scope.id,
      this.encrypt(value),
      now,
      now,
    );
    return this.info(this.row(id));
  }

  /** Updates metadata and/or replaces secret fields; unset secret fields stay untouched. */
  update(id: string, input: Partial<PacSecretInput>): PacSecretInfo {
    const existingRow = this.row(id);
    if (existingRow.ref_only) {
      throw new PacHttpError(403, "forbidden", "Reference-only credentials cannot be edited here.");
    }
    const current = this.info(existingRow);
    const kind = input.kind === undefined ? existingRow.kind : parseKind(input.kind);
    const legacyRename =
      input.kind === undefined &&
      input.envVar === undefined &&
      existingRow.kind === "api_key" &&
      existingRow.env_var === existingRow.name;
    const name =
      input.name === undefined
        ? existingRow.name
        : legacyRename
          ? checkEnvVar(input.name)
          : checkTitle(input.name);
    const envVar =
      input.envVar !== undefined
        ? parseOptionalEnvVar(input.envVar)
        : legacyRename && input.name !== undefined
          ? name
          : existingRow.env_var;
    const scope = input.scope === undefined ? current.scope : parseScope(input.scope);
    const url =
      input.url === undefined ? existingRow.url : parseOptionalText(input.url, "url", MAX_URL);
    const username =
      input.username === undefined
        ? existingRow.username
        : parseOptionalText(input.username, "username", MAX_USERNAME);

    const envScope =
      (existingRow.env_var || !envVar) &&
      scope.kind === "all" &&
      existingRow.env_scope_kind &&
      existingRow.env_scope_id
        ? { kind: existingRow.env_scope_kind, id: existingRow.env_scope_id }
        : null;
    this.assertEnvFree(envVar, envScope ?? scope, id);

    const sets: string[] = [
      "kind = ?",
      "name = ?",
      "env_var = ?",
      "shared_legacy = ?",
      "url = ?",
      "username = ?",
      "scope_kind = ?",
      "scope_id = ?",
      "updated_at = ?",
    ];
    const params: SqlValue[] = [
      kind,
      name,
      envVar,
      envScope ? 1 : 0,
      url,
      username,
      envScope?.kind ?? scope.kind,
      envScope?.id ?? (scope.kind === "all" ? "" : scope.id),
      new Date().toISOString(),
    ];

    if (input.value !== undefined) {
      sets.push("value_enc = ?");
      params.push(this.encrypt(checkValue(input.value)));
    }
    if (input.totpSecret !== undefined) {
      const totpRaw = parseOptionalText(input.totpSecret, "totpSecret", 2048);
      const totp = totpRaw ? parseTotp(totpRaw) : null;
      sets.push("totp_enc = ?", "totp_params = ?");
      params.push(totp ? this.encrypt(totp.secret) : null, totpParams(totp));
    }
    if (input.notes !== undefined) {
      const notesRaw = parseOptionalText(input.notes, "notes", MAX_NOTES);
      sets.push("notes_enc = ?");
      params.push(notesRaw ? this.encrypt(notesRaw) : null);
    }

    params.push(id);
    this.db.run(`UPDATE secret SET ${sets.join(", ")} WHERE id = ?`, ...params);
    return this.info(this.row(id));
  }

  saveFromRequest(input: PacSecretInput): PacSecretInfo {
    const scope = parseScope(input.scope);
    const name = checkTitle(input.name);
    const kind = parseKind(input.kind);
    const username = parseOptionalText(input.username, "username", MAX_USERNAME);
    const url = parseOptionalText(input.url, "url", MAX_URL);
    const tokenKey = kind === "api_key" ? secretRequestCanonicalTokenKey(name) : null;
    const destination = secretRequestDestination(url, tokenKey);
    return this.db.transaction(() => {
      const rows = this.db.all<SecretRow & { confirmed_alias: number }>(
        `SELECT *, ${CONFIRMED_ALIAS} FROM vault_item AS secret WHERE scope_kind = ? AND scope_id = ? ORDER BY id`,
        name.toLowerCase(),
        scope.kind,
        scope.kind === "all" ? "" : scope.id,
      );
      const compatible = rows.filter((row) => {
        if (row.ref_only || row.kind !== kind || row.username !== username) return false;
        return (
          row.url === url ||
          (destination !== undefined && destination === secretRequestDestination(row.url, tokenKey))
        );
      });
      const exact = compatible.filter(
        (row) =>
          row.confirmed_alias || matchesRequestName(row, name) || isQualifiedName(row.name, name),
      );
      // Qualifiers may identify different repositories, accounts or permissions.
      const titleKey = secretRequestTitleKey(name);
      const aliases = compatible.filter(
        (row) =>
          (titleKey !== "" && secretRequestTitleKey(row.name) === titleKey) ||
          (tokenKey !== null && tokenKey === secretRequestCanonicalTokenKey(row.name)),
      );
      let existing = exact[0];
      if (exact.length > 1) {
        existing = exact.find((row) => this.decrypt(row.value_enc) === input.value);
      } else if (!existing) {
        const candidate = aliases.length === 1 ? aliases[0] : undefined;
        const personalPage = secretRequestDestination(null, tokenKey);
        const rotatesEnvironmentToken =
          candidate?.env_var &&
          tokenKey &&
          personalPage &&
          destination === personalPage &&
          tokenKey === secretRequestCanonicalTokenKey(candidate.env_var) &&
          !secretRequestHint(candidate.name) &&
          !secretRequestHint(name);
        if (
          rotatesEnvironmentToken ||
          aliases.every((row) => this.decrypt(row.value_enc) === input.value)
        ) {
          existing = aliases[0];
        }
      }
      if (existing) {
        // Binding a legacy unbound token to its own personal page preserves the same identity.
        // The general metadata-edit trigger still invalidates aliases for arbitrary URL changes.
        const bindUrl = !existing.url && url;
        const previousAliases = bindUrl
          ? this.db.all<{ label: string }>(
              "SELECT label FROM secret_request_alias WHERE item_id = ?",
              existing.id,
            )
          : [];
        const updated = this.update(existing.id, {
          ...(this.decrypt(existing.value_enc) !== input.value ? { value: input.value } : {}),
          ...(bindUrl ? { url: bindUrl } : {}),
          ...(input.notes ? { notes: input.notes } : {}),
        });
        const labels = previousAliases.map((row) => row.label);
        if (!matchesRequestName(existing, name)) labels.push(name.toLowerCase());
        for (const label of labels) {
          this.db.run(
            "INSERT OR IGNORE INTO secret_request_alias (item_id, label) VALUES (?, ?)",
            existing.id,
            label,
          );
        }
        return updated;
      }
      // Another account or page under the same label gets its own name, so a lookup by the
      // label still finds exactly one item.
      const unique = uniqueRequestName(
        name,
        username ?? (url ? webHostOf(url) : null),
        (candidate) => rows.some((row) => row.name.toLowerCase() === candidate.toLowerCase()),
      );
      return this.create({ ...input, kind, name: unique, scope });
    });
  }

  remove(id: string, scope: ThreadScope | "all" = "all"): void {
    const row = this.row(id);
    if (scopeRank(row, scope) === 0) {
      throw new PacHttpError(404, "not_found", "No such secret.");
    }
    this.db.run("DELETE FROM secret WHERE id = ?", id);
    this.db.run("DELETE FROM vault_delivery WHERE item_id = ?", id);
  }

  reveal(
    id: string,
    scope: ThreadScope | "all" = "all",
    options: {
      markUsed?: boolean;
      nowMs?: number;
      access?: SecretAccessBy;
      asReference?: boolean;
    } = {},
  ): PacSecretReveal & { item: PacSecretInfo } {
    const row = this.row(id);
    if (scopeRank(row, scope) === 0) {
      throw new PacHttpError(404, "not_found", "No such secret.");
    }
    if (row.ref_only && !options.asReference) {
      throw new PacHttpError(403, "forbidden", "This credential requires secretRef delivery.");
    }
    const value = this.decrypt(row.value_enc);
    if (value === null) {
      throw new PacHttpError(500, "internal_error", "Could not decrypt saved secret.");
    }
    if (options.access) this.recordAccess([row.id], options.access);
    const notes = this.decrypt(row.notes_enc);
    const totpSecret = this.decrypt(row.totp_enc);
    const key = totpSecret ? storedTotp(totpSecret, row.totp_params) : null;
    const totp = key ? generateTotp(key, options.nowMs) : null;
    let currentRow = row;
    if (options.markUsed) {
      const now = new Date().toISOString();
      this.db.run("UPDATE secret SET last_used_at = ? WHERE id = ?", now, row.id);
      currentRow = this.row(row.id);
    }
    return {
      id: currentRow.id,
      value,
      notes,
      totpCode: totp?.code ?? null,
      totpRemainingSeconds: totp?.remainingSeconds ?? null,
      hasTotp: currentRow.totp_enc !== null,
      item: this.info(currentRow),
    };
  }

  private accessInserts = 0;

  private recordAccess(itemIds: string[], by: SecretAccessBy) {
    const at = new Date().toISOString();
    for (const id of itemIds) {
      this.db.run(
        "INSERT INTO secret_access (at, item_id, via, thread_id, bot_id) VALUES (?, ?, ?, ?, ?)",
        at,
        id,
        by.via,
        by.threadId ?? null,
        by.botId ?? null,
      );
    }
    if ((this.accessInserts += itemIds.length) >= 500) {
      this.accessInserts = 0;
      this.db.run(
        `DELETE FROM secret_access WHERE access_id <= (SELECT MAX(access_id) - ${ACCESS_LOG_KEEP} FROM secret_access)`,
      );
    }
  }

  /** When Agents and Bots were handed this item, newest first. */
  accessLog(id: string, limit = 200): PacSecretAccess[] {
    this.row(id);
    return this.db
      .all<{
        at: string;
        via: PacSecretAccess["via"];
        thread_id: string | null;
        bot_id: string | null;
      }>(
        "SELECT at, via, thread_id, bot_id FROM secret_access WHERE item_id = ? ORDER BY access_id DESC LIMIT ?",
        id,
        Math.min(Math.max(1, limit), 1000),
      )
      .map((row) => ({
        at: row.at,
        via: row.via,
        ...(row.thread_id ? { threadId: row.thread_id } : {}),
        ...(row.bot_id ? { botId: row.bot_id } : {}),
      }));
  }

  /** Finds a single accessible item by id, exact name/envVar, or URL/hostname match. */
  findForScope(scope: ThreadScope | "all", lookup: VaultLookup): SecretRow {
    const id = lookup.id?.trim();
    const url = lookup.url?.trim();
    const matchesUrl = url ? vaultUrlFilter(url) : undefined;
    if (id) {
      const row = this.row(id);
      if (scopeRank(row, scope) === 0 || (matchesUrl && !matchesUrl(row))) {
        throw new PacHttpError(404, "not_found", "No such secret.");
      }
      return row;
    }

    const name = lookup.name?.trim();
    const rows = this.db.all<SecretRow & { confirmed_alias: number }>(
      `SELECT *, ${CONFIRMED_ALIAS} FROM vault_item AS secret`,
      name?.toLowerCase() ?? "",
    );
    const eligible = matchesUrl ? rows.filter(matchesUrl) : rows;
    const pickBest = (matches: SecretRow[], label: string) => {
      const tied = bestScopedMatches(matches, scope);
      if (tied.length === 0) {
        throw new PacHttpError(
          404,
          "not_found",
          PacHttpError.text`No vault item matched ${label}.`,
        );
      }
      if (tied.length > 1) {
        const choices = tied.map((row) => `${row.name} (id=${row.id})`).join(", ");
        throw new PacHttpError(
          409,
          "conflict",
          PacHttpError.text`Multiple vault items matched ${label}: ${choices}. Specify id to pick one.`,
        );
      }
      return tied[0]!;
    };

    if (name)
      return pickBest(
        eligible.filter(
          (row) =>
            row.confirmed_alias ||
            matchesRequestName(row, name) ||
            // With a page given, the label's second-account copy saved for that page counts too.
            (matchesUrl !== undefined && isQualifiedName(row.name, name)),
        ),
        `"${name}"`,
      );
    if (url) {
      // A URL alone is a site to look for: the exact page first, then any item saved for that site
      // ("https://github.com" finds the login saved for "https://github.com/login").
      const exact = bestScopedMatches(eligible, scope);
      const onSite = exact.length ? undefined : vaultHostFilter(url, isBareHost(url));
      const sameSite = onSite
        ? // API tokens stay bound to the page they were issued for (an organization, a project).
          rows.filter((row) => row.kind !== "api_key" && onSite(row))
        : eligible;
      return pickBest(sameSite, "the requested URL");
    }

    throw new PacHttpError(400, "invalid_argument", "Provide id, name, or url.");
  }

  /** A retry replays the first handle, even if the credential has since been edited. */
  lookupDelivery(
    scope: ThreadScope,
    request: PacSecretRequestLookup,
  ): PacSecretRequestVaultValue | undefined {
    const key = [request.threadId, request.requestNamespace, request.requestKey];
    const fingerprint = sha256(
      JSON.stringify([
        request.projectId,
        scope.botId,
        request.label,
        request.url,
        request.delivery,
        request.reason,
        request.placeholder,
      ]),
    );
    const receipt = () =>
      this.db.get<{ fingerprint: string; item_id: string; name: string; handle_enc: Uint8Array }>(
        "SELECT fingerprint, item_id, name, handle_enc FROM vault_delivery WHERE thread_id = ? AND namespace = ? AND request_key = ?",
        ...key,
      );
    const saved = receipt();
    if (saved) {
      if (request.checkKeyOnly || saved.fingerprint !== fingerprint) return { kind: "conflict" };
      const item = this.findForScope(scope, { id: saved.item_id });
      if (item.ref_only && request.delivery !== "secretRef") return undefined;
      if ([request.label, saved.name, item.name, item.env_var ?? ""].some(isOneTimeCode))
        return undefined;
      const handle = this.decrypt(saved.handle_enc);
      if (handle === null) throw new Error("Could not decrypt the vault delivery receipt.");
      return { kind: "saved", name: saved.name, handle };
    }

    if (request.checkKeyOnly || isOneTimeCode(request.label)) return undefined;
    const runId = request.runId ?? "";
    const title = secretRequestTitleKey(request.label);
    const tokenKey = secretRequestCanonicalTokenKey(request.label);
    const page = secretRequestDestination(request.url, null);
    const destination = secretRequestDestination(request.url, tokenKey);
    if (destination === undefined) return undefined;
    type CandidateRow = ScopedRow &
      Pick<SecretRow, "id" | "kind" | "name" | "url" | "username" | "env_var" | "ref_only"> & {
        delivered: number;
        confirmed_alias: number;
      };
    const titleMatches = (row: CandidateRow): boolean => {
      if (
        row.confirmed_alias ||
        matchesRequestName(row, request.label) ||
        isQualifiedName(row.name, request.label)
      )
        return true;
      if (title !== "" && secretRequestTitleKey(row.name) === title) return true;
      return (
        tokenKey !== null &&
        row.kind === "api_key" &&
        secretRequestCanonicalTokenKey(row.name) === tokenKey
      );
    };
    const urlAllowed = (row: CandidateRow): boolean =>
      row.kind === "api_key"
        ? destination === secretRequestDestination(row.url, tokenKey)
        : page === secretRequestDestination(row.url, null);
    const matches = this.db
      .all<CandidateRow>(
        `SELECT id, kind, secret.name, url, username, env_var, scope_kind, scope_id, ref_only, ${CONFIRMED_ALIAS},
                EXISTS (SELECT 1 FROM vault_delivery d WHERE d.thread_id = ? AND d.run_id = ? AND d.item_id = secret.id) AS delivered
         FROM vault_item AS secret WHERE kind IN ('api_key', 'login') AND
           (scope_kind = 'all' OR (scope_kind = 'project' AND scope_id = ?) OR (scope_kind = 'bot' AND scope_id = ?))
         ORDER BY id`,
        request.label.trim().toLowerCase(),
        request.threadId,
        runId,
        scope.projectId,
        scope.botId,
      )
      .filter((row) => {
        if (request.url && !urlAllowed(row)) return false;
        const samePage = !!request.url && page === secretRequestDestination(row.url, null);
        return titleMatches(row) || samePage;
      });
    // Same-page items still count toward ambiguity, so a page match alone never answers
    // ("username", "2FA code") and a distinct second account on the same page blocks auto-fill.
    const candidates = bestScopedMatches(matches, scope);
    if (!candidates.length || candidates.some((row) => !titleMatches(row) || !urlAllowed(row)))
      return undefined;
    const exact = candidates.filter(
      (row) =>
        row.confirmed_alias ||
        matchesRequestName(row, request.label) ||
        isQualifiedName(row.name, request.label),
    );
    let choices = exact.length ? exact : candidates;
    const hint = secretRequestHint(request.label);
    if (!exact.length && hint) {
      const qualified = candidates.filter((row) => secretRequestHint(row.name) === hint);
      if (qualified.length) choices = qualified;
      else if (candidates.every((row) => secretRequestHint(row.name))) return undefined;
    }
    const item = choices[0]!;
    if (
      choices.some(
        (row) =>
          row.delivered ||
          (row.ref_only && request.delivery !== "secretRef") ||
          isOneTimeCode(row.name) ||
          isOneTimeCode(row.env_var ?? ""),
      )
    )
      return undefined;
    if (!choices.every((row) => row.kind === item.kind && row.username === item.username))
      return undefined;
    if (choices.length > 1 && item.kind !== "api_key") return undefined;
    const delivered = candidates.filter((row) => row.delivered);
    if (choices.length > 1 || delivered.length) {
      const valueOf = (row: CandidateRow) => this.decrypt(this.row(row.id).value_enc);
      const chosen = valueOf(item);
      // A different spelling of a previously delivered value still indicates a retry.
      if (
        chosen === null ||
        choices.slice(1).some((row) => valueOf(row) !== chosen) ||
        delivered.some((row) => valueOf(row) === chosen)
      )
        return undefined;
    }
    const { value } = this.reveal(item.id, scope, {
      asReference: request.delivery === "secretRef",
      markUsed: true,
      access: { via: "card", threadId: request.threadId, botId: scope.botId },
    });
    return {
      kind: "fresh",
      name: item.name,
      value,
      complete: (handle) =>
        this.db.transaction(() => {
          // Commit only after the handle exists. Concurrent callers replay the winner.
          this.db.run(
            "INSERT INTO vault_delivery (thread_id, namespace, request_key, fingerprint, item_id, name, handle_enc, run_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING",
            ...key,
            fingerprint,
            item.id,
            item.name,
            this.encrypt(handle),
            runId,
          );
          const winner = receipt();
          if (!winner) return undefined;
          if (winner.fingerprint !== fingerprint || winner.item_id !== item.id)
            throw new PacHttpError(409, "conflict", "This secret request key is already in use.");
          const committed = this.decrypt(winner.handle_enc);
          if (!committed) throw new Error("Could not read the vault delivery receipt.");
          return committed;
        }),
    };
  }

  rememberThreadProject(threadId: string, projectId: string | undefined) {
    if (!projectId) return;
    this.db.run(
      "INSERT INTO thread_project (thread_id, project_id) VALUES (?, ?) ON CONFLICT(thread_id) DO UPDATE SET project_id = excluded.project_id",
      threadId,
      projectId,
    );
  }

  forgetThread(threadId: string) {
    this.db.transaction(() => {
      this.db.run("DELETE FROM vault_delivery WHERE thread_id = ?", threadId);
      this.db.run("DELETE FROM thread_project WHERE thread_id = ?", threadId);
    });
  }

  projectOfThread(threadId: string): string | null {
    return (
      this.db.get<{ project_id: string }>(
        "SELECT project_id FROM thread_project WHERE thread_id = ?",
        threadId,
      )?.project_id ?? null
    );
  }

  /**
   * The variables a thread's Harness starts with. Only vault items with an `env_var` are injected.
   * A name set for the thread's bot wins over its project's, which wins over one for all sessions.
   */
  environmentFor(scope: ThreadScope, threadId?: string): Record<string, string> {
    type EnvRow = ScopedRow & Pick<SecretRow, "id" | "name" | "env_var" | "value_enc">;
    const rows = this.db.all<EnvRow>(
      "SELECT * FROM secret WHERE reference_enc IS NULL AND env_var IS NOT NULL AND env_var != ''",
    );
    const chosen = new Map<string, EnvRow>();
    for (const row of rows) {
      const level = scopeRank(row, scope);
      if (level === 0 || !row.env_var) continue;
      const held = chosen.get(row.env_var);
      if (!held || scopeRank(held, scope) < level) chosen.set(row.env_var, row);
    }
    const env: Record<string, string> = {};
    const used: string[] = [];
    for (const [envVar, row] of chosen) {
      if (isOneTimeCode(row.name) || isOneTimeCode(envVar)) continue;
      const value = this.decrypt(row.value_enc);
      if (value === null) {
        if (!this.undecryptable.has(row.id)) {
          this.undecryptable.add(row.id);
          this.options.onUndecryptable?.(row.name);
        }
        continue;
      }
      env[envVar] = value;
      used.push(row.id);
    }
    if (used.length > 0) {
      this.db.run(
        `UPDATE secret SET last_used_at = ? WHERE id IN (${used.map(() => "?").join(", ")})`,
        new Date().toISOString(),
        ...used,
      );
      // A session's environment is built on every start; one line per session and item says it.
      const seen = new Set(
        threadId
          ? this.db
              .all<{ item_id: string }>(
                "SELECT item_id FROM secret_access WHERE via = 'env' AND thread_id = ?",
                threadId,
              )
              .map((row) => row.item_id)
          : [],
      );
      this.recordAccess(
        used.filter((id) => !seen.has(id)),
        { via: "env", threadId, botId: scope.botId },
      );
    }
    return env;
  }
}
