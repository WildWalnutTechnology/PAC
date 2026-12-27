// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- Share links sign with node:crypto and read the real disk.
/**
 * 共享… (05 文件, single user): a time-limited download link for one file, served by the runtime
 * and reachable from outside through the public ingress (01 · 1.11). The token is
 * `<id>.<expiry>.<HMAC>`: the signature is checked before the database, the row decides whether the
 * link was revoked. The file is read again on every download, so a moved file stops the link.
 */
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import type { FileShare } from "@t3tools/pac-contracts";

import { openPacDb, type PacDb } from "../store/sqlite.ts";
import { PacHttpError } from "../util.ts";
import type { HomePaths } from "./paths.ts";

const MIGRATIONS = [
  `CREATE TABLE file_share (
     share_id TEXT PRIMARY KEY,
     path TEXT NOT NULL,
     name TEXT NOT NULL,
     size INTEGER NOT NULL,
     created_ms INTEGER NOT NULL,
     expires_ms INTEGER NOT NULL,
     revoked_ms INTEGER,
     downloads INTEGER NOT NULL DEFAULT 0,
     last_download_ms INTEGER
   )`,
];

export const SHARE_DEFAULT_HOURS = 72;
export const SHARE_MAX_HOURS = 30 * 24;
/** Revoked and expired links stay listed this long, then they are forgotten. */
const KEEP_ENDED_MS = 7 * 24 * 3600_000;

interface ShareRow {
  share_id: string;
  path: string;
  name: string;
  size: number;
  created_ms: number;
  expires_ms: number;
  revoked_ms: number | null;
  downloads: number;
  last_download_ms: number | null;
}

const b64url = (buffer: Buffer) => buffer.toString("base64url");

/** The name part of the link: what a browser saves the file as (the runtime ignores it). */
export const shareUrlName = (name: string) =>
  encodeURIComponent(name.replace(/\.{2,}/g, ".").replace(/[/\\]/g, "_") || "file");

export class ShareLinks {
  private readonly db: PacDb;
  private readonly key: Buffer;
  private readonly paths: HomePaths;
  private readonly now: () => number;
  /** Public URL for a path after /hook/<serverId>; undefined when the ingress is not configured. */
  private readonly publicUrl: (rest: string) => string | undefined;

  constructor(options: {
    dataDir: string;
    paths: HomePaths;
    now?: () => number;
    publicUrl?: (rest: string) => string | undefined;
  }) {
    this.db = openPacDb(options.dataDir, "shares.sqlite", "files-shares", MIGRATIONS);
    this.key = loadKey(NodePath.join(options.dataDir, "share.key"));
    this.paths = options.paths;
    this.now = options.now ?? Date.now;
    this.publicUrl = options.publicUrl ?? (() => undefined);
  }

  close() {
    this.db.close();
  }

  private sign(id: string, expiresMs: number): string {
    const payload = `${id}.${expiresMs.toString(36)}`;
    const mac = NodeCrypto.createHmac("sha256", this.key).update(payload).digest();
    return `${payload}.${b64url(mac.subarray(0, 18))}`;
  }

  private view(row: ShareRow): FileShare {
    const token = this.sign(row.share_id, row.expires_ms);
    const rest = `/share/${token}/${shareUrlName(row.name)}`;
    const url = this.publicUrl(rest);
    const status =
      row.revoked_ms !== null ? "revoked" : this.now() >= row.expires_ms ? "expired" : "active";
    return {
      shareId: row.share_id,
      path: row.path,
      name: row.name,
      size: row.size,
      createdAt: new Date(row.created_ms).toISOString(),
      expiresAt: new Date(row.expires_ms).toISOString(),
      ...(row.revoked_ms !== null ? { revokedAt: new Date(row.revoked_ms).toISOString() } : {}),
      downloads: row.downloads,
      ...(row.last_download_ms !== null
        ? { lastDownloadAt: new Date(row.last_download_ms).toISOString() }
        : {}),
      status,
      localPath: `/pac${rest}`,
      ...(url && status === "active" ? { url } : {}),
    };
  }

  async create(input: { path: unknown; expiresInHours?: unknown }): Promise<FileShare> {
    if (typeof input.path !== "string" || input.path.trim() === "")
      throw new PacHttpError(400, "invalid_argument", "path is required.");
    const hours =
      input.expiresInHours === undefined ? SHARE_DEFAULT_HOURS : Number(input.expiresInHours);
    if (!Number.isFinite(hours) || hours <= 0 || hours > SHARE_MAX_HOURS)
      throw new PacHttpError(
        400,
        "invalid_argument",
        PacHttpError.text`expiresInHours must be between 0 and ${SHARE_MAX_HOURS}.`,
      );
    const { rel, abs } = await this.paths.resolve(input.path);
    const stat = await NodeFS.promises.stat(abs).catch(() => undefined);
    if (!stat) throw new PacHttpError(404, "not_found", PacHttpError.text`${rel} does not exist.`);
    if (!stat.isFile())
      throw new PacHttpError(400, "not_a_file", "Only a single file can be shared.");
    const id = b64url(NodeCrypto.randomBytes(12));
    const now = this.now();
    this.db.run(
      "INSERT INTO file_share (share_id, path, name, size, created_ms, expires_ms) VALUES (?, ?, ?, ?, ?, ?)",
      id,
      rel,
      NodePath.posix.basename(rel),
      stat.size,
      now,
      Math.round(now + hours * 3600_000),
    );
    return this.view(this.row(id)!);
  }

  private row(id: string): ShareRow | undefined {
    return this.db.get<ShareRow>("SELECT * FROM file_share WHERE share_id = ?", id);
  }

  list(): FileShare[] {
    this.db.run(
      "DELETE FROM file_share WHERE COALESCE(revoked_ms, expires_ms) < ?",
      this.now() - KEEP_ENDED_MS,
    );
    return this.db
      .all<ShareRow>("SELECT * FROM file_share ORDER BY created_ms DESC")
      .map((row) => this.view(row));
  }

  revoke(id: string): FileShare {
    const row = this.row(id);
    if (!row) throw new PacHttpError(404, "not_found", "No such share.");
    if (row.revoked_ms === null)
      this.db.run("UPDATE file_share SET revoked_ms = ? WHERE share_id = ?", this.now(), id);
    return this.view(this.row(id)!);
  }

  /**
   * A download: signature, then the row (revoked, expiry), then the file inside home. Every refusal
   * is a 404 with one message, so a link says nothing about why it stopped working.
   */
  async open(token: string): Promise<{ share: FileShare; abs: string; stat: NodeFS.Stats }> {
    const gone = () => new PacHttpError(404, "not_found", "This link does not work any more.");
    const match = /^([A-Za-z0-9_-]{16})\.([0-9a-z]{1,12})\.([A-Za-z0-9_-]{24})$/.exec(token);
    if (!match) throw gone();
    const [, id, exp36] = match as unknown as [string, string, string];
    const expected = Buffer.from(this.sign(id, parseInt(exp36, 36)));
    const given = Buffer.from(token);
    if (expected.length !== given.length || !NodeCrypto.timingSafeEqual(expected, given))
      throw gone();
    const row = this.row(id);
    if (!row || row.expires_ms !== parseInt(exp36, 36)) throw gone();
    if (row.revoked_ms !== null || this.now() >= row.expires_ms) throw gone();
    let resolved: { abs: string };
    try {
      resolved = await this.paths.resolve(row.path);
    } catch {
      throw gone();
    }
    const stat = await NodeFS.promises.stat(resolved.abs).catch(() => undefined);
    if (!stat?.isFile()) throw gone();
    this.db.run(
      "UPDATE file_share SET downloads = downloads + 1, last_download_ms = ? WHERE share_id = ?",
      this.now(),
      id,
    );
    return { share: this.view(this.row(id)!), abs: resolved.abs, stat };
  }
}

/** 32 random bytes kept next to the database (0600); a lost key only ends the links. */
function loadKey(file: string): Buffer {
  try {
    const key = NodeFS.readFileSync(file);
    if (key.length >= 32) return key;
  } catch {
    // first start
  }
  const key = NodeCrypto.randomBytes(32);
  NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true });
  NodeFS.writeFileSync(file, key, { mode: 0o600 });
  return key;
}
