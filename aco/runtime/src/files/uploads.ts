// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- Plain bookkeeping next to the file service.
/**
 * 上传 (`~/Documents/PAC/上传`): one folder for everything the user uploads. The Bot page's 「+」
 * uploads straight into it through the file service; files attached to a message in the workspace
 * live in the server's attachment store under opaque ids, so a readable copy is put here when the message
 * is sent. The copy is a clone where the disk supports it, and stays when the server drops the thread.
 */
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeStream from "node:stream";
import * as NodeStreamPromises from "node:stream/promises";
import type * as NodeStreamWeb from "node:stream/web";

import { PAC_UPLOADS_DIR, type FileEntry, type FileSource } from "@t3tools/pac-contracts";

import { PacHttpError } from "../util.ts";
import { budgetStream, requireDiskSpace } from "../system/diskBudget.ts";
import { availableName } from "./paths.ts";
import type { FilesService } from "./service.ts";

const MIGRATION = `
  CREATE TABLE IF NOT EXISTS upload_copies (
    attachment_id TEXT PRIMARY KEY, path TEXT NOT NULL, at_ms INTEGER NOT NULL
  );
`;

const pad = (value: number) => String(value).padStart(2, "0");

/** The name a file gets in 上传; clipboard screenshots all arrive as image.png, so they get the time. */
export function uploadName(name: string, at: Date): string {
  const base = NodePath.posix
    .basename(name.replaceAll("\\", "/"))
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/^\.+/, "")
    .trim();
  const extension = NodePath.extname(base);
  if (base === "" || /^image$/i.test(base.slice(0, base.length - extension.length))) {
    const stamp = `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(at.getHours())}.${pad(at.getMinutes())}.${pad(at.getSeconds())}`;
    return `截图 ${stamp}${extension || ".png"}`;
  }
  return base;
}

/** `name`, else `name (2)`, `name (3)` …: the candidates for a free name, in order. */
export function nameCandidate(name: string, attempt: number): string {
  if (attempt <= 1) return name;
  const extension = NodePath.extname(name);
  return `${name.slice(0, name.length - extension.length)} (${attempt})${extension}`;
}

export class UploadsFolder {
  private readonly files: FilesService;
  private readonly now: () => Date;

  constructor(files: FilesService, now: () => Date = () => new Date()) {
    this.files = files;
    this.now = now;
    files.db.db.exec(MIGRATION);
  }

  get dir(): string {
    return this.files.paths.resolveSync(PAC_UPLOADS_DIR).abs;
  }

  ensure() {
    try {
      NodeFS.mkdirSync(this.dir, { recursive: true });
    } catch {
      // Uploads still reach the attachment store when the home directory is read-only.
    }
  }

  /**
   * Copies a message's attachments into 上传 (each attachment once, however often the server re-reports
   * the message) and records the thread as their 来源. Returns the home-relative paths written.
   */
  async collect(
    attachments: ReadonlyArray<{ id: string; name: string; path: string }>,
    source: () => Promise<FileSource>,
  ): Promise<string[]> {
    const written: string[] = [];
    let from: FileSource | undefined;
    for (const attachment of attachments) {
      const done = this.files.db.get<{ path: string }>(
        "SELECT path FROM upload_copies WHERE attachment_id = ?",
        attachment.id,
      );
      if (done) continue;
      if (!NodeFS.statSync(attachment.path, { throwIfNoEntry: false })?.isFile()) continue;
      this.ensure();
      const abs = this.copyIn(attachment.path, uploadName(attachment.name, this.now()));
      const rel = this.files.paths.toRel(abs);
      if (rel === undefined) continue;
      this.files.db.run(
        "INSERT OR IGNORE INTO upload_copies (attachment_id, path, at_ms) VALUES (?, ?, ?)",
        attachment.id,
        rel,
        this.now().getTime(),
      );
      from ??= await source();
      this.files.recordSource(rel, from);
      written.push(rel);
    }
    return written;
  }

  /**
   * Writes a file that arrives as a stream (one picked on a linked device for a workspace message)
   * into 上传 under a free name and records its 来源. Returns the home-relative path.
   */
  async importStream(
    name: string,
    body: ReadableStream<Uint8Array>,
    source: FileSource,
  ): Promise<string> {
    const { abs: directory } = await this.files.paths.resolve(PAC_UPLOADS_DIR);
    NodeFS.mkdirSync(directory, { recursive: true });
    const realDirectory = NodeFS.realpathSync(directory);
    this.files.paths.resolveSync(realDirectory);

    // Hidden while it arrives, so the Files page never shows half a file.
    const temp = NodePath.join(realDirectory, `.pac-import-${NodeCrypto.randomUUID()}`);
    const handle = await NodeFS.promises.open(temp, "wx", 0o644);
    try {
      await NodeStreamPromises.pipeline(
        NodeStream.Readable.fromWeb(body as NodeStreamWeb.ReadableStream<Uint8Array>),
        budgetStream(realDirectory),
        handle.createWriteStream(),
      );
      // Resolve the configured folder again after a potentially long transfer.
      if (NodeFS.realpathSync(this.dir) !== realDirectory) {
        throw new Error("传输期间上传文件夹已更改。");
      }
      const abs = this.linkIn(temp, uploadName(name, this.now()));
      try {
        const rel = NodePath.posix.join(PAC_UPLOADS_DIR, NodePath.basename(abs));
        await this.files.recordWrite({ path: rel, source });
        return rel;
      } catch (error) {
        const original = NodeFS.lstatSync(temp);
        const current = NodeFS.lstatSync(this.files.paths.resolveSync(abs).abs, {
          throwIfNoEntry: false,
        });
        if (current?.ino === original.ino && current.dev === original.dev) NodeFS.unlinkSync(abs);
        throw error;
      }
    } finally {
      await handle.close();
      NodeFS.rmSync(this.files.paths.resolveSync(temp).abs, { force: true });
    }
  }

  /**
   * Imports a streamed file from a connected device directly into `targetDir` (home-relative),
   * honoring `onConflict` ("fail" | "keep-both" | "replace" | "skip") like `FilesService.uploadCommit`.
   */
  async importToFolder(input: {
    name: string;
    body: ReadableStream<Uint8Array>;
    source: FileSource;
    targetDir: string;
    onConflict?: "keep-both" | "replace" | "skip" | "fail";
  }): Promise<{ entry: FileEntry; skipped?: boolean }> {
    const policy = input.onConflict ?? "keep-both";
    if (!["keep-both", "replace", "skip", "fail"].includes(policy)) {
      throw new PacHttpError(
        400,
        "invalid_argument",
        "onConflict must be keep-both, replace, skip or fail.",
      );
    }
    const base = NodePath.posix
      .basename(input.name.replaceAll("\\", "/"))
      .replace(/[\u0000-\u001f\u007f]/g, "")
      .trim();
    if (base === "" || base === "." || base === ".." || base.includes("/")) {
      throw new PacHttpError(400, "invalid_argument", "name must be a plain file name.");
    }
    const dir = await this.files.paths.resolve(input.targetDir);
    await NodeFS.promises.mkdir(dir.abs, { recursive: true });
    const realDirectory = NodeFS.realpathSync(dir.abs);
    this.files.paths.resolveSync(realDirectory);
    const initialRel = dir.rel === "" ? base : `${dir.rel}/${base}`;
    let { rel, abs } = await this.files.paths.resolve(initialRel);

    const preExisting = NodeFS.lstatSync(abs, { throwIfNoEntry: false });
    if (preExisting) {
      if (policy === "fail") {
        throw new PacHttpError(409, "conflict", PacHttpError.text`${rel} already exists.`, {
          existing: await this.files.entry(rel, abs),
          options: ["keep-both", "replace", "skip"],
        });
      }
      if (policy === "skip") {
        await input.body.cancel().catch(() => undefined);
        return { entry: await this.files.entry(rel, abs), skipped: true };
      }
      if (policy === "replace" && preExisting.isDirectory()) {
        throw new PacHttpError(
          409,
          "conflict",
          PacHttpError.text`${rel} is a folder; it cannot be replaced by a file.`,
        );
      }
    }

    const temp = NodePath.join(realDirectory, `.pac-import-${NodeCrypto.randomUUID()}`);
    const handle = await NodeFS.promises.open(temp, "wx", 0o644);
    try {
      await NodeStreamPromises.pipeline(
        NodeStream.Readable.fromWeb(input.body as NodeStreamWeb.ReadableStream<Uint8Array>),
        budgetStream(realDirectory),
        handle.createWriteStream(),
      );
      if (
        NodeFS.realpathSync(this.files.paths.resolveSync(input.targetDir).abs) !== realDirectory
      ) {
        throw new Error("传输期间目标文件夹已更改。");
      }
      const existing = NodeFS.lstatSync(abs, { throwIfNoEntry: false });
      if (existing) {
        if (policy === "fail") {
          throw new PacHttpError(409, "conflict", PacHttpError.text`${rel} already exists.`, {
            existing: await this.files.entry(rel, abs),
            options: ["keep-both", "replace", "skip"],
          });
        }
        if (policy === "skip") {
          return { entry: await this.files.entry(rel, abs), skipped: true };
        }
        if (policy === "keep-both") {
          abs = await this.linkAvailable(temp, base);
          rel = dir.rel === "" ? NodePath.basename(abs) : `${dir.rel}/${NodePath.basename(abs)}`;
        } else {
          if (existing.isDirectory()) {
            throw new PacHttpError(
              409,
              "conflict",
              PacHttpError.text`${rel} is a folder; it cannot be replaced by a file.`,
            );
          }
          if (existing.isFile()) {
            await this.files.saveVersion(rel, this.files.sourceOf(rel), "before-replace");
          }
          await NodeFS.promises.rename(temp, abs);
        }
      } else {
        try {
          NodeFS.linkSync(temp, abs);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
          if (policy === "keep-both") {
            abs = await this.linkAvailable(temp, base);
            rel = dir.rel === "" ? NodePath.basename(abs) : `${dir.rel}/${NodePath.basename(abs)}`;
          } else if (policy === "skip") {
            return { entry: await this.files.entry(rel, abs), skipped: true };
          } else {
            throw new PacHttpError(409, "conflict", PacHttpError.text`${rel} already exists.`, {
              existing: await this.files.entry(rel, abs),
              options: ["keep-both", "replace", "skip"],
            });
          }
        }
      }
      await this.files.recordWrite({ path: rel, source: input.source });
      return { entry: await this.files.entry(rel, abs) };
    } finally {
      await handle.close();
      NodeFS.rmSync(this.files.paths.resolveSync(temp).abs, { force: true });
    }
  }

  private async linkAvailable(from: string, base: string): Promise<string> {
    const directory = NodePath.dirname(from);
    for (let attempt = 0; attempt < 20; attempt++) {
      const candidate = await availableName(directory, base);
      const target = NodePath.join(directory, candidate);
      try {
        NodeFS.linkSync(from, target);
        return target;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
    }
    throw new PacHttpError(409, "conflict", PacHttpError.text`No free name for ${base}.`);
  }

  /** Gives a finished file in 上传 its name without overwriting another one. */
  private linkIn(from: string, name: string): string {
    for (let attempt = 1; ; attempt++) {
      const target = NodePath.join(NodePath.dirname(from), nameCandidate(name, attempt));
      try {
        NodeFS.linkSync(from, target);
        return target;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST" || attempt >= 999) throw error;
      }
    }
  }

  /** Copies without overwriting: a taken name moves on to the next candidate. */
  private copyIn(from: string, name: string): string {
    requireDiskSpace(this.dir, NodeFS.statSync(from).size);
    const flags = NodeFS.constants.COPYFILE_EXCL | NodeFS.constants.COPYFILE_FICLONE;
    for (let attempt = 1; ; attempt++) {
      const target = NodePath.join(this.dir, nameCandidate(name, attempt));
      try {
        NodeFS.copyFileSync(from, target, flags);
        return target;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST" || attempt >= 999) throw error;
      }
    }
  }
}
