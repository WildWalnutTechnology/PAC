// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- Local ACO storage, owned by the mail module.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { openPacDb, type PacDb } from "../store/sqlite.ts";
import { claimDiskSpace } from "../system/diskBudget.ts";
import { isRecord, PacHttpError, sha256 } from "../util.ts";
import type { MailRequest } from "./desktop.ts";

const hex = (value: unknown, pattern: RegExp): value is string =>
  typeof value === "string" && pattern.test(value);
const idPattern = /^[a-f0-9]{32}$/;
const digest = /^[a-f0-9]{64}$/;
type Snapshot = { tag: string; revision: string };
type Entry = { id: string; unread: number; state: string; content: Uint8Array | null };
const invalid = () => new PacHttpError(502, "mail_sync", "Mailbox sync could not be verified.");

function seal(key: Buffer, id: string, letter: unknown) {
  const iv = NodeCrypto.randomBytes(12);
  const cipher = NodeCrypto.createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(id));
  const data = Buffer.concat([cipher.update(JSON.stringify(letter)), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]);
}

function open(key: Buffer, row: Entry) {
  if (!row.content) throw invalid();
  const data = row.content;
  const cipher = NodeCrypto.createDecipheriv("aes-256-gcm", key, data.subarray(0, 12));
  cipher.setAAD(Buffer.from(row.id));
  cipher.setAuthTag(data.subarray(12, 28));
  const letter: unknown = JSON.parse(
    Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString(),
  );
  if (
    !isRecord(letter) ||
    letter.id !== row.id ||
    typeof letter.text !== "string" ||
    !Array.isArray(letter.attachments)
  )
    throw invalid();
  return {
    ...letter,
    text: letter.text,
    attachments: letter.attachments,
    unread: !!row.unread,
    state: row.state,
  };
}

function slice(row: Entry, key: Buffer, action: string, args: Record<string, unknown>) {
  const { text, attachments, ...meta } = open(key, row);
  if (action === "attachment") {
    const index = args.index;
    if (typeof index !== "number" || !Number.isInteger(index) || index < 0 || !attachments[index])
      throw new PacHttpError(404, "not_found", "Attachment not found.");
    const file: unknown = attachments[index];
    if (!isRecord(file)) throw invalid();
    return file;
  }
  const offset = args.offset ?? 0,
    limit = args.limit ?? 12000;
  if (
    typeof offset !== "number" ||
    !Number.isInteger(offset) ||
    offset < 0 ||
    offset > 8 * 1024 * 1024 ||
    typeof limit !== "number" ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 30000
  )
    throw new PacHttpError(400, "invalid_argument", "Invalid message range.");
  let end = offset + limit;
  if ((text.codePointAt(end - 1) ?? 0) > 0xffff) end++;
  return {
    ...meta,
    attachments: attachments.map(({ index, size, type, name }) => ({ index, size, type, name })),
    text: text.slice(offset, end),
    nextOffset: end < text.length ? end : null,
  };
}

// One encrypted copy per connected ACO. Fresh runtime authorization is required even on a cache hit.
// The relay keeps mail while the ACO is off and is the source for a newly bound or restored disk.
export function createMailReplica(dataDir: string, remote: MailRequest) {
  const dir = NodePath.join(dataDir, "mail");
  let storage: PacDb | undefined;
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let tail: Promise<void> = Promise.resolve();

  function db() {
    if (closed) throw invalid();
    if (!storage) {
      NodeFS.mkdirSync(dir, { recursive: true, mode: 0o700 });
      storage = openPacDb(dir, "mail.sqlite", "mail", [
        `CREATE TABLE snapshot(singleton INTEGER PRIMARY KEY CHECK(singleton=1), tag TEXT, revision TEXT);
         CREATE TABLE letters(id TEXT PRIMARY KEY, unread INTEGER, state TEXT, content BLOB);`,
      ]);
    }
    return storage;
  }

  function exclusive<T>(fn: () => Promise<T>) {
    const work = tail.then(fn);
    tail = work.then(
      () => undefined,
      () => undefined,
    );
    return work;
  }

  function schedule(delay: number) {
    if (closed) return;
    clearTimeout(timer);
    timer = setTimeout(() => void sync().catch(() => schedule(300_000)), delay);
    timer.unref?.();
  }

  async function pull(wanted?: string): Promise<Buffer> {
    const local = db();
    const previous = local.get<Snapshot>("SELECT tag,revision FROM snapshot");
    const missing = local
      .all<{ id: string }>("SELECT id FROM letters WHERE content IS NULL LIMIT 30")
      .map((r) => r.id);
    if (wanted && !local.get("SELECT 1 FROM letters WHERE id=? AND content IS NOT NULL", wanted))
      missing.unshift(wanted);
    const result = await remote("sync", {
      revision: previous?.revision ?? "",
      want: [...new Set(missing)].slice(0, 30),
    });
    if (
      closed ||
      !hex(result.localKey, digest) ||
      !hex(result.revision, digest) ||
      !Array.isArray(result.letters)
    )
      throw invalid();
    const tag = sha256(result.localKey);
    const key = Buffer.from(result.localKey, "hex");
    const { index, revision, letters } = result;
    if (previous && previous.tag !== tag) {
      // A restored computer can have a new key AND a changed membership index. Content
      // encrypted under the old key cannot satisfy this read, even for an unchanged id.
      local.transaction(() => {
        local.run("DELETE FROM snapshot");
        local.run("DELETE FROM letters");
      });
      return pull(wanted);
    }
    if (
      index !== undefined &&
      (!Array.isArray(index) || index.length > 2000 || sha256(JSON.stringify(index)) !== revision)
    )
      throw invalid();
    if (!index && previous?.revision !== revision) throw invalid();
    if (letters.length > 30) throw invalid();
    const encrypted = letters.map((item: unknown) => {
      if (!isRecord(item) || !hex(item.id, idPattern)) throw invalid();
      return { id: item.id, data: seal(key, item.id, item) };
    });
    if (index || encrypted.length) {
      const release = claimDiskSpace(
        dir,
        encrypted.reduce((sum, item) => sum + item.data.length, 0),
      );
      try {
        local.transaction(() => {
          if (index) {
            if (tag !== previous?.tag) local.run("DELETE FROM letters");
            const ids: string[] = [];
            for (const item of index) {
              if (
                !Array.isArray(item) ||
                !hex(item[0], idPattern) ||
                typeof item[1] !== "boolean" ||
                typeof item[2] !== "string"
              )
                throw invalid();
              ids.push(item[0]);
              local.run(
                `INSERT INTO letters(id,unread,state) VALUES(?,?,?)
                ON CONFLICT(id) DO UPDATE SET unread=excluded.unread,state=excluded.state
                WHERE unread<>excluded.unread OR state<>excluded.state`,
                item[0],
                Number(item[1]),
                item[2],
              );
            }
            local.run(
              "DELETE FROM letters WHERE id NOT IN (SELECT value FROM json_each(?))",
              JSON.stringify(ids),
            );
            local.run("INSERT OR REPLACE INTO snapshot VALUES(1,?,?)", tag, revision);
          }
          for (const item of encrypted)
            if (!local.run("UPDATE letters SET content=? WHERE id=?", item.data, item.id).changes)
              throw invalid();
        });
      } finally {
        release();
      }
    }
    schedule(local.get("SELECT 1 FROM letters WHERE content IS NULL LIMIT 1") ? 2500 : 180_000);
    return key;
  }

  async function sync() {
    await exclusive(() => pull());
  }

  const call: MailRequest = async (action, args) => {
    if (closed || action === "sync") throw invalid();
    if (action === "read" || action === "attachment") {
      const id = args.id;
      if (!hex(id, idPattern))
        throw new PacHttpError(400, "invalid_argument", "Invalid message ID.");
      return exclusive(async () => {
        const key = await pull(id);
        const entry = db().get<Entry>("SELECT * FROM letters WHERE id=?", id);
        if (!entry) throw new PacHttpError(404, "not_found", "Message not found.");
        try {
          return slice(entry, key, action, args);
        } catch (error) {
          if (error instanceof PacHttpError && error.status < 500) throw error;
          db().run("UPDATE letters SET content=NULL WHERE id=?", id);
          schedule(2500);
          throw invalid();
        }
      });
    }
    const response = await remote(action, args);
    if (["send", "reply", "delete", "mark"].includes(action)) {
      // Local I/O failure must never cause a successfully submitted email to be sent again.
      await sync().catch(() => schedule(30000));
    } else if (
      action === "list" &&
      Array.isArray(response.messages) &&
      response.messages.some(
        (item) =>
          isRecord(item) &&
          typeof item.id === "string" &&
          !storage?.get("SELECT 1 FROM letters WHERE id=? AND content IS NOT NULL", item.id),
      )
    ) {
      schedule(500);
    }
    return response;
  };
  return {
    call,
    sync,
    start: () => schedule(3000),
    close() {
      closed = true;
      clearTimeout(timer);
      storage?.close();
    },
  };
}
