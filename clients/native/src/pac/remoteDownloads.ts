// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- Main-process file handles must be closed on revocation, independently of the renderer.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import type { FolderSource } from "./folderSource.ts";
import { parsePacScreenDriveQuery, isScreenTargetId } from "@t3tools/pac-contracts";
import type { PacRemoteDownloadCommand } from "@t3tools/pac-bridge";
import type { AssistanceWindow } from "./assistance.ts";

import type { ClipboardFolders } from "./clipboardFolders.ts";

const maxArchive = (1 << 30) + (16 << 20);

export interface DownloadWindow extends Pick<AssistanceWindow, "frame" | "trusted" | "onClose"> {
  readonly pickFolder?: () => Promise<string | null>;
  readonly accepts: (deviceId: string) => boolean;
}

type Dependencies = {
  readonly directory: () => string;
  readonly openFolder?: (directory: string, signal: AbortSignal) => Promise<FolderSource | null>;
  readonly clipboardFolders?: ClipboardFolders;
  readonly account: () => string | null;
  readonly paired: (deviceId: string) => Promise<boolean>;
  /** Puts files on this computer's clipboard; false where that is not possible. */
  readonly copyFiles?: (paths: readonly string[]) => Promise<boolean>;
};
type PartialFile = {
  readonly handle: NodeFSP.FileHandle;
  readonly temporary: string;
  readonly identity: NodeFS.BigIntStats;
  readonly hash: NodeCrypto.Hash;
  readonly total: number;
  length: number;
};
type Batch = {
  readonly ticket: string;
  readonly account: string;
  readonly owner: DownloadWindow;
  readonly deviceId: string;
  readonly names: readonly string[];
  readonly kind: "paste" | "folders" | "share" | undefined;
  drive?: FolderSource;
  readonly controller: AbortController;
  generation?: number;
  source?: { handle: NodeFSP.FileHandle; size: number };
  staging?: string;
  index: number;
  /** Absolute paths of the finished files. */
  readonly saved: string[];
  file: PartialFile | null;
  skipping: boolean;
  pending: Promise<string | null> | null;
  timer?: ReturnType<typeof setTimeout>;
  unsubscribe?: () => void;
};

function validName(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    Buffer.byteLength(value) <= 255 &&
    !/[<>:"/\\|?*\p{Cc}\u202A-\u202E\u2066-\u2069]/u.test(value) &&
    !/[. ]$/u.test(value) &&
    !/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(value)
  );
}

function sameFile(file: PartialFile) {
  const current = NodeFS.lstatSync(file.temporary, { bigint: true, throwIfNoEntry: false });
  return (
    current?.isFile() && current.dev === file.identity.dev && current.ino === file.identity.ino
  );
}

async function remove(file: PartialFile | null) {
  if (!file) return;
  await file.handle.close().catch(() => undefined);
  try {
    if (sameFile(file)) NodeFS.unlinkSync(file.temporary);
  } catch {
    // A disconnected volume or revoked filesystem permission can prevent cleanup.
  }
}

/** link() is an atomic create-if-absent. Never fall back to a replacing rename or copy. */
function publish(file: PartialFile, name: string) {
  if (!sameFile(file)) return null;
  const extension = NodePath.extname(name);
  const stem = name.slice(0, name.length - extension.length);
  const parent = NodePath.dirname(file.temporary);
  for (let n = 1; n <= 1_000; n++) {
    const candidate = n === 1 ? name : `${stem} (${n})${extension}`;
    try {
      NodeFS.linkSync(file.temporary, NodePath.join(parent, candidate));
      return candidate;
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code !== "EEXIST") return null;
    }
  }
  return null;
}

/** Only a foreground user selection can mint a ticket. No path is ever accepted from the page. */
export function makeRemoteDownloads(deps: Dependencies) {
  const active = new Map<string, Batch>();
  const closing = new Set<Promise<void>>();
  const pauses = new Set<string>();
  const valid = (batch: Batch) =>
    active.get(batch.ticket) === batch &&
    !pauses.size &&
    deps.account() === batch.account &&
    batch.owner.trusted() &&
    batch.owner.accepts(batch.deviceId);

  function end(batch: Batch) {
    if (!active.delete(batch.ticket)) return;
    batch.controller.abort();
    clearTimeout(batch.timer);
    batch.unsubscribe?.();
    const cleanup = (async () => {
      await batch.pending?.catch(() => null);
      await batch.source?.handle.close().catch(() => undefined);
      if (batch.staging)
        await NodeFSP.rm(batch.staging, { recursive: true, force: true }).catch(() => undefined);
      await remove(batch.file);
      batch.file = null;
    })();
    closing.add(cleanup);
    void cleanup.finally(() => closing.delete(cleanup));
    return cleanup;
  }
  function keepAlive(batch: Batch) {
    clearTimeout(batch.timer);
    batch.timer = setTimeout(() => {
      void end(batch);
    }, 15 * 60_000);
    batch.timer.unref();
  }

  async function begin(
    input: Extract<PacRemoteDownloadCommand, { action: "begin" }>,
    owner: DownloadWindow,
  ) {
    const { names, deviceId, kind } = input;
    const account = deps.account();
    if (
      !account ||
      !isScreenTargetId(deviceId) ||
      pauses.size ||
      !owner.accepts(deviceId) ||
      !Array.isArray(names) ||
      (kind === "share" &&
        (!owner.pickFolder ||
          !deps.openFolder ||
          names.length !== 1 ||
          names[0] !== "PAC" ||
          [...active.values()].some((b) => b.kind === "share" && b.owner.frame === owner.frame))) ||
      (kind !== undefined &&
        kind !== "share" &&
        (!deps.clipboardFolders ||
          (kind !== "paste" && kind !== "folders") ||
          names.length !== 1 ||
          names[0] !== "PAC Files.zip")) ||
      names.length < 1 ||
      names.length > 1024 ||
      !Array.from(names).every(validName) ||
      active.size >= 12 ||
      [...active.values()].filter((b) => b.owner.frame === owner.frame).length >= 4
    )
      return null;
    const ticket = NodeCrypto.randomBytes(32).toString("hex");
    const batch: Batch = {
      ticket,
      deviceId,
      names: [...names],
      kind,
      controller: new AbortController(),
      owner,
      account,
      index: 0,
      saved: [],
      file: null,
      skipping: false,
      pending: null,
    };
    active.set(ticket, batch);
    batch.unsubscribe = owner.onClose(() => {
      void end(batch);
    });
    keepAlive(batch);
    if (kind === "paste") {
      // Ordinary text and picture pastes need no device lookup or archive.
      const selection = await deps
        .clipboardFolders!.inspect(batch.controller.signal)
        .catch(() => null);
      if (!valid(batch) || selection?.kind !== "folders") {
        const result = valid(batch) ? selection?.kind : null;
        await end(batch);
        return result ?? null;
      }
      batch.generation = selection.count;
    }
    if (!(await deps.paired(deviceId).catch(() => false)) || !valid(batch)) {
      await end(batch);
      return null;
    }
    if (kind === "share") {
      const directory = await owner.pickFolder!().catch(() => null);
      const drive =
        directory && valid(batch)
          ? await deps.openFolder!(directory, batch.controller.signal).catch(() => null)
          : null;
      if (!drive || !valid(batch)) {
        await end(batch);
        return directory ? null : "canceled";
      }
      batch.drive = drive;
      keepAlive(batch);
    }
    return kind === "paste" ? JSON.stringify({ ticket, count: batch.generation }) : ticket;
  }

  async function dispatch(
    batch: Batch,
    input: Exclude<PacRemoteDownloadCommand, { action: "begin" | "end" }>,
  ) {
    if (input.action === "query") {
      if (batch.kind !== "share" || !batch.drive) return null;
      const query = parsePacScreenDriveQuery(input.query);
      if (!query) return null;
      const result = await batch.drive(query);
      return valid(batch) ? result : null;
    }
    if (batch.kind === "share") return null;
    if (input.action === "pack") {
      if (batch.kind !== "paste" || batch.staging || batch.generation === undefined) return null;
      batch.staging = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "pac-paste-"));
      const archive = NodePath.join(batch.staging, "bundle.zip");
      if (
        !valid(batch) ||
        !(await deps.clipboardFolders!.pack(batch.generation, archive, batch.controller.signal)) ||
        !valid(batch)
      )
        return null;
      const handle = await NodeFSP.open(archive, "r");
      const info = await handle.stat().catch(() => null);
      if (!valid(batch) || !info?.isFile() || info.size <= 0 || info.size > maxArchive) {
        await handle.close();
        return null;
      }
      batch.source = { handle, size: info.size };
      return String(info.size);
    }
    if (input.action === "read") {
      const { offset, length } = input;
      if (
        batch.kind !== "paste" ||
        !batch.source ||
        !Number.isSafeInteger(offset) ||
        offset < 0 ||
        !Number.isSafeInteger(length) ||
        length < 1 ||
        length > 1024 * 1024 ||
        offset + length > batch.source.size
      )
        return null;
      const bytes = Buffer.allocUnsafe(length);
      let done = 0;
      while (done < length) {
        const { bytesRead } = await batch.source.handle.read(
          bytes,
          done,
          length - done,
          offset + done,
        );
        if (!bytesRead || !valid(batch)) return null;
        done += bytesRead;
      }
      return bytes.toString("base64");
    }
    if (batch.kind === "paste") return null;
    if (input.action === "skip") {
      await remove(batch.file);
      batch.file = null;
      batch.index++;
      return "skipped";
    }
    const { total } = input;
    if (batch.kind === "folders" && total > maxArchive) return null;
    if (!Number.isSafeInteger(total) || total < 0 || (batch.file && total !== batch.file.total))
      return null;
    if (
      input.action === "write" &&
      (!(input.bytes instanceof ArrayBuffer) ||
        input.bytes.byteLength < 1 ||
        input.bytes.byteLength > 1024 * 1024 ||
        input.offset !== (batch.file?.length ?? 0) ||
        input.offset + input.bytes.byteLength > total)
    )
      return null;
    if (input.action === "finish" && total !== (batch.file?.length ?? 0)) return null;

    if (!batch.file) {
      const directory = deps.directory();
      if (!NodePath.isAbsolute(directory)) return null;
      const temporary = NodePath.join(directory, `.pac-${NodeCrypto.randomUUID()}.part`);
      const handle = await NodeFSP.open(temporary, "wx", 0o600);
      const identity = await handle.stat({ bigint: true }).catch(() => null);
      if (!identity) {
        await handle.close();
        return null;
      }
      batch.file = {
        handle,
        temporary,
        identity,
        length: 0,
        total,
        hash: NodeCrypto.createHash("sha256"),
      };
    }
    const file = batch.file;
    if (!valid(batch) || batch.skipping) return null;
    if (input.action === "write") {
      const bytes = new Uint8Array(input.bytes);
      let written = 0;
      while (written < bytes.byteLength) {
        const result = await file.handle.write(
          bytes,
          written,
          bytes.length - written,
          file.length + written,
        );
        if (!result.bytesWritten || !valid(batch) || batch.skipping) return null;
        written += result.bytesWritten;
      }
      file.length += written;
      return file.hash.update(bytes).copy().digest("hex");
    }
    await file.handle.sync();
    const size = (await file.handle.stat()).size;
    await file.handle.close();
    if (!valid(batch) || batch.skipping || size !== total) return null;
    if (batch.kind === "folders") {
      if (!sameFile(file)) return null;
      const container = await NodeFSP.mkdtemp(
        NodePath.join(NodePath.dirname(file.temporary), "PAC Files-"),
      );
      batch.staging = container;
      const dest = NodePath.join(container, "Files");
      const paths = await deps.clipboardFolders!.unpack(
        file.temporary,
        dest,
        batch.controller.signal,
      );
      if (
        !valid(batch) ||
        batch.skipping ||
        !paths?.length ||
        paths.length > 100 ||
        !paths.every(
          (path) => NodePath.dirname(path) === dest && validName(NodePath.basename(path)),
        )
      )
        return null;
      batch.saved.push(...paths);
      delete batch.staging;
      await remove(file);
      batch.file = null;
      batch.index++;
      return NodePath.basename(container) + "/Files";
    }
    // No asynchronous gap between checking the owner and creating the final link.
    const saved = publish(file, batch.names[batch.index]!);
    if (saved === null) return null;
    batch.saved.push(NodePath.join(NodePath.dirname(file.temporary), saved));
    await remove(file);
    batch.file = null;
    batch.index++;
    return saved;
  }

  return {
    async request(value: unknown, owner: DownloadWindow): Promise<string | null> {
      if (!value || typeof value !== "object" || !owner.trusted()) return null;
      const input = value as PacRemoteDownloadCommand;
      if (input.action === "begin") return begin(input, owner);
      const batch = active.get(input.ticket);
      if (!batch || batch.owner.frame !== owner.frame) return null;
      if (input.action === "end" || !valid(batch)) {
        const copied =
          input.action === "end" &&
          input.copy === true &&
          !batch.pending &&
          batch.index === batch.names.length &&
          (batch.kind === "folders"
            ? batch.saved.length > 0
            : batch.saved.length === batch.names.length) &&
          valid(batch) &&
          (await deps.copyFiles?.(batch.saved).catch(() => false)) === true;
        await end(batch);
        return input.action === "end" ? (copied ? "copied" : "closed") : null;
      }
      if (
        input.action === "skip" &&
        batch.index === input.index &&
        batch.pending &&
        !batch.skipping
      ) {
        batch.skipping = true;
        await batch.pending.catch(() => null);
        batch.skipping = false;
        if (!valid(batch)) return null;
      }
      if (
        batch.skipping ||
        batch.pending ||
        batch.index >= batch.names.length ||
        input.index !== batch.index ||
        (input.action !== "write" &&
          input.action !== "finish" &&
          input.action !== "skip" &&
          input.action !== "pack" &&
          input.action !== "query" &&
          input.action !== "read")
      )
        return null;
      keepAlive(batch);
      try {
        batch.pending = dispatch(batch, input);
        return await batch.pending;
      } catch {
        // Never expose a local path through IPC errors.
        return null;
      } finally {
        batch.pending = null;
      }
    },
    accountChanged() {
      for (const batch of active.values()) if (!valid(batch)) void end(batch);
    },
    pause(reason: string, blocked: boolean) {
      if (!blocked) return void pauses.delete(reason);
      pauses.add(reason);
      for (const batch of active.values()) void end(batch);
    },
    async dispose() {
      pauses.add("disposed");
      for (const batch of active.values()) void end(batch);
      await Promise.all(closing);
    },
  };
}
