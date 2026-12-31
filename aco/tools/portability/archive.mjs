#!/usr/bin/env node
// This file is also the offline extractor. It must work on a clean computer with just Node.js.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeOS from "node:os";
import * as NodeTimersPromises from "node:timers/promises";
import * as NodeUtil from "node:util";
import * as NodeZlib from "node:zlib";

const MAGIC = Buffer.from("ACO\x00V1\r\n");
const SALT = 16;
const HEADER = MAGIC.length + SALT;
const MAX_BLOCK = 4 * 1024 * 1024;
const RESERVE = 256 * 1024 * 1024;
// Network block = 4 byte length (including prefix), 12 byte IV, payload kind + body, 16 byte tag.
const PAYLOAD = MAX_BLOCK - 33;
const MAX_ENTRY = 65536;
const SQLITE = Buffer.from("SQLite format 3\0");
const READ =
  NodeFS.constants.O_RDONLY |
  (NodeFS.constants.O_NOFOLLOW ?? 0) |
  (NodeFS.constants.O_NONBLOCK ?? 0);
const hash = (bytes) => NodeCrypto.createHash("sha256").update(bytes).digest("hex");
const descriptor = (bytes) => ({ hash: hash(bytes), size: bytes.length });
const invalid = () => new Error("Invalid or damaged ACO archive.");
const inside = (name) =>
  name !== ".." && !name.startsWith(".." + NodePath.sep) && !NodePath.isAbsolute(name);
const list = (name) =>
  NodeFS.readdirSync(name, { encoding: "buffer" })
    .map((raw) => {
      const decoded = raw.toString("utf8");
      if (!Buffer.from(decoded).equals(raw))
        throw new Error("Non-UTF8 filename in source directory.");
      return decoded;
    })
    .sort();

function validName(name) {
  if (
    typeof name !== "string" ||
    !name ||
    name === "." ||
    name === ".." ||
    /[\\/\0]/u.test(name) ||
    (NodePath.sep === "\\" && /[:*?"<>|]|[. ]$/u.test(name))
  )
    throw invalid();
}

function derive(password, header) {
  if (typeof password !== "string" || !password)
    throw new Error("An archive password is required.");
  if (!header.subarray(0, MAGIC.length).equals(MAGIC)) throw invalid();
  return NodeUtil.promisify(NodeCrypto.scrypt)(password, header.subarray(MAGIC.length), 32, {
    N: 131072,
    r: 8,
    p: 1,
    maxmem: 192 * 1024 * 1024,
  });
}

function seal(key, header, kind, data) {
  if (data.length > PAYLOAD) throw new Error("Archive metadata is too large.");
  const prefix = Buffer.allocUnsafe(16);
  prefix.writeUInt32BE(data.length + 33);
  NodeCrypto.randomBytes(12).copy(prefix, 4);
  const cipher = NodeCrypto.createCipheriv("aes-256-gcm", key, prefix.subarray(4));
  cipher.setAAD(header);
  const body = cipher.update(Buffer.concat([Buffer.of(kind), data]));
  return Buffer.concat([prefix, body, cipher.final(), cipher.getAuthTag()]);
}

function decrypt(key, header, block) {
  const cipher = NodeCrypto.createDecipheriv("aes-256-gcm", key, block.subarray(4, 16), {
    authTagLength: 16,
  });
  cipher.setAAD(header);
  cipher.setAuthTag(block.subarray(-16));
  try {
    return Buffer.concat([cipher.update(block.subarray(16, -16)), cipher.final()]);
  } catch {
    throw new Error("Incorrect password or damaged ACO archive.");
  }
}

function readExact(fd, bytes, offset) {
  let pos = 0;
  while (pos < bytes.length) {
    const count = NodeFS.readSync(fd, bytes, pos, bytes.length - pos, offset + pos);
    if (!count) throw invalid();
    pos += count;
  }
  return bytes;
}

function write(fd, data) {
  let offset = 0;
  while (offset < data.length) {
    const count = NodeFS.writeSync(fd, data, offset);
    if (!count) throw new Error("Could not write archive data.");
    offset += count;
  }
}

function checkSpace(folder, size, reserve = RESERVE) {
  const space = NodeFS.statfsSync(folder);
  if (size + reserve > space.bavail * space.bsize)
    throw new Error("Not enough disk space for the ACO archive.");
}

function* blocksOf(fd) {
  const { size } = NodeFS.fstatSync(fd);
  const header = readExact(fd, Buffer.alloc(HEADER), 0);
  if (!header.subarray(0, MAGIC.length).equals(MAGIC)) throw invalid();
  yield header;
  let offset = HEADER;
  const prefix = Buffer.alloc(4);
  while (offset < size) {
    const length = readExact(fd, prefix, offset).readUInt32BE();
    if (length < 33 || length > MAX_BLOCK || length > size - offset) throw invalid();
    yield readExact(fd, Buffer.allocUnsafe(length), offset);
    offset += length;
  }
}

function openBlock(key, header, bytes, digest) {
  if (bytes.readUInt32BE() !== bytes.length) throw invalid();
  const plain = decrypt(key, header, bytes);
  const kind = plain[0];
  const body = plain.subarray(1);
  if (kind === 2) {
    // Per-block authentication allows reusing whole sealed blocks. This footer commits to their order.
    const footer = JSON.parse(body.toString());
    if (footer.digest !== digest.digest("hex")) throw invalid();
    return { metadata: footer.metadata };
  }
  if (kind !== 0 && kind !== 1) throw invalid();
  const data = kind === 0 ? body : NodeZlib.inflateRawSync(body, { maxOutputLength: PAYLOAD });
  if (!data.length) throw invalid();
  const block = descriptor(bytes);
  digest.update(block.hash, "hex");
  return { data, block };
}

// For unattended backups, verify each frame with the supplied recovery password
// before forwarding it. The final export streams directly. A paid machine
// resumes from a private encrypted checkpoint before any network transfer.
export async function packVerifiedStream({ roots, password, metadata, onProgress, write, stage }) {
  const digest = NodeCrypto.createHash("sha256");
  let expandedBytes = 0;
  let header,
    key,
    finished = false;
  try {
    const accept = async (bytes) => {
      if (finished) throw invalid();
      if (!header) {
        if (bytes.length !== HEADER) throw invalid();
        header = bytes;
        key = await derive(password, header);
      } else {
        const frame = openBlock(key, header, bytes, digest);
        if (frame.data) expandedBytes += frame.data.length;
        else {
          const format = metadata.precopy ? "aco-home-precopy-v1" : "aco-home-v1";
          if (frame.metadata?.format !== format) throw invalid();
          finished = true;
        }
      }
      await write(bytes);
    };
    const options = { roots, password, metadata, onProgress };
    if (stage) {
      await pack({ ...options, file: stage.file });
      const fd = NodeFS.openSync(stage.file, READ);
      try {
        NodeFS.unlinkSync(stage.file);
        await stage.resume();
        for (const bytes of blocksOf(fd)) await accept(bytes);
      } finally {
        NodeFS.closeSync(fd);
      }
    } else {
      await pack({ ...options, has: () => false, put: (_, bytes) => accept(bytes) });
    }
    if (!finished) throw invalid();
    return expandedBytes;
  } finally {
    key?.fill(0);
  }
}

async function consume(fd, header, key, accept, onProgress) {
  const digest = NodeCrypto.createHash("sha256");
  let offset = 0;
  for (const bytes of blocksOf(fd)) {
    if (!offset) {
      if (!bytes.equals(header)) throw invalid();
      offset += bytes.length;
      continue;
    }
    // Let the worker process cancellation and lease updates between blocks.
    await NodeTimersPromises.setImmediate();
    const { data, block, metadata } = openBlock(key, header, bytes, digest);
    if (!data) {
      if (offset + bytes.length !== NodeFS.fstatSync(fd).size) throw invalid();
      onProgress?.(offset + bytes.length);
      return metadata;
    }
    accept(data, block, offset);
    offset += bytes.length;
    onProgress?.(offset);
  }
  throw invalid();
}

async function publish(file, body) {
  const work = NodeFS.mkdtempSync(
    NodePath.join(NodePath.dirname(NodePath.resolve(file)), ".aco-pack-"),
  );
  try {
    const temp = NodePath.join(work, "archive");
    const fd = NodeFS.openSync(temp, "wx", 0o600);
    try {
      await body(fd);
      NodeFS.fsyncSync(fd);
    } finally {
      NodeFS.closeSync(fd);
    }
    NodeFS.linkSync(temp, file);
  } catch (error) {
    if (error.code === "ENOSPC")
      throw new Error("Not enough disk space to save the ACO archive.", { cause: error });
    throw error;
  } finally {
    NodeFS.rmSync(work, { recursive: true, force: true });
  }
}

export async function sendArchive({ file, has, put }) {
  const fd = NodeFS.openSync(file, READ);
  try {
    const blocks = [];
    for (const data of blocksOf(fd)) {
      const block = descriptor(data);
      if (!(await has(block.hash, block.size))) await put(block.hash, data);
      blocks.push(block);
    }
    return blocks;
  } finally {
    NodeFS.closeSync(fd);
  }
}

export async function receiveArchive({ file, blocks, get }) {
  let size = 0;
  if (!Array.isArray(blocks) || blocks.length < 2) throw invalid();
  for (const block of blocks) {
    if (
      !/^[a-f0-9]{64}$/u.test(block.hash) ||
      typeof block.hash !== "string" ||
      !Number.isSafeInteger(block.size) ||
      block.size < 1 ||
      block.size > MAX_BLOCK
    )
      throw invalid();
    size += block.size;
  }
  checkSpace(NodePath.dirname(file), size);
  await publish(file, async (fd) => {
    for (const block of blocks) {
      const bytes = await get(block.hash);
      if (bytes.length !== block.size || hash(bytes) !== block.hash) throw invalid();
      write(fd, bytes);
    }
  });
}

function sourceFile(path, stat, fn) {
  const fd = NodeFS.openSync(path, READ);
  try {
    const current = NodeFS.fstatSync(fd);
    if (!current.isFile() || current.dev !== stat.dev || current.ino !== stat.ino)
      throw new Error("Source changed during export.");
    return fn(fd, current);
  } finally {
    NodeFS.closeSync(fd);
  }
}

function sqlite(path, stat) {
  if (!stat?.isFile() || stat.size < SQLITE.length) return false;
  return sourceFile(path, stat, (fd) =>
    readExact(fd, Buffer.allocUnsafe(SQLITE.length), 0).equals(SQLITE),
  );
}

async function snapshot(path, fn, online) {
  const { DatabaseSync, backup } = await import("node:sqlite");
  const temp = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "aco-sqlite-"));
  const copy = NodePath.join(temp, "data");
  try {
    if (online) {
      if (NodeFS.realpathSync(path) !== path) throw invalid();
      for (const suffix of ["-wal", "-shm", "-journal"]) {
        const info = NodeFS.lstatSync(path + suffix, { throwIfNoEntry: false });
        if (info && (!info.isFile() || info.nlink !== 1)) throw invalid();
      }
    }
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      db.exec("PRAGMA trusted_schema=OFF");
      const options = { rate: 1024 };
      if (online) {
        const size = db.prepare("PRAGMA page_size").get().page_size;
        checkSpace(temp, db.prepare("PRAGMA page_count").get().page_count * size);
        options.progress = ({ remainingPages }) => {
          online.throwIfAborted();
          checkSpace(temp, remainingPages * size);
        };
      }
      await backup(db, copy, options);
    } finally {
      db.close();
    }
    const verify = new DatabaseSync(copy);
    try {
      // Keep the isolated copy self-contained. A read-only open of a WAL-mode
      // database on the destination could otherwise create untrusted sidecars.
      verify.exec("PRAGMA trusted_schema=OFF; PRAGMA journal_mode=DELETE");
      if (verify.prepare("PRAGMA quick_check").get()?.quick_check !== "ok")
        throw new Error("SQLite integrity check failed.");
    } finally {
      verify.close();
    }
    await fn(copy, NodeFS.lstatSync(copy));
  } finally {
    NodeFS.rmSync(temp, { recursive: true, force: true });
  }
}

function linkTarget(parent, target) {
  if (
    typeof target !== "string" ||
    !target ||
    target.includes("\0") ||
    target.includes("\\") ||
    target.startsWith("/") ||
    /^[A-Za-z]:/u.test(target)
  )
    throw invalid();
  // Never allow ".." after a component that may itself be a link.
  let levels = parent.split("/").length - 1;
  let descended = false;
  for (const part of target.split("/")) {
    if (part === "..") {
      if (descended || --levels < 0) throw invalid();
    } else if (part !== ".") {
      validName(part);
      descended = true;
    }
  }
  return target;
}

async function packRoot(root, writer) {
  validName(root.name);
  const start = NodeFS.realpathSync(root.path);
  if (!NodeFS.lstatSync(root.path).isDirectory()) throw new Error("Expected a physical directory.");
  const links = new Map();
  const skip = (rel, reason) => {
    if (!root.onSkip) throw new Error("Unsupported source entry: " + rel);
    root.onSkip(rel, reason);
  };
  async function visit(rel) {
    root.online?.throwIfAborted();
    if (rel && root.exclude?.(rel)) return;
    const source = NodePath.join(start, rel);
    const name = rel ? root.name + "/" + rel : root.name;
    const stat = NodeFS.lstatSync(source, { throwIfNoEntry: !root.online });
    if (!stat) return skip(rel, "removed during online backup");
    if (
      root.online &&
      rel &&
      NodeFS.realpathSync(NodePath.dirname(source)) !== NodePath.dirname(source)
    )
      throw invalid();
    if (root.skipStage?.(rel, stat)) return skip(rel, "legacy theme installer directory");
    const entry = { name, mode: stat.mode & 0o777, mtime: stat.mtimeMs };
    if (stat.isSymbolicLink()) {
      const raw = NodeFS.readlinkSync(source);
      const dest =
        NodePath.isAbsolute(raw) && inside(NodePath.relative(root.path, raw))
          ? NodePath.resolve(start, NodePath.relative(root.path, raw))
          : NodePath.resolve(NodePath.dirname(source), raw);
      if (!inside(NodePath.relative(start, dest))) return skip(rel, "external symlink");
      const target =
        NodePath.relative(NodePath.dirname(source), dest).split(NodePath.sep).join("/") || ".";
      try {
        linkTarget(name.slice(0, name.lastIndexOf("/")), target);
      } catch {
        return skip(rel, "unsafe symlink");
      }
      await writer.entry({ ...entry, kind: "link", target });
      return;
    }
    if (stat.isDirectory()) {
      if (NodeFS.realpathSync(source) !== source)
        throw new Error("Source directory changed during export.");
      const children = list(source);
      // These are multi-file storage engines. A stable read of a single
      // file cannot establish that the data and its log belong together.
      if (
        root.online &&
        rel &&
        (children.includes("PG_VERSION") ||
          children.includes("WiredTiger") ||
          children.includes("ibdata1") ||
          children.includes("data.mdb") ||
          (children.includes("CURRENT") && children.some((child) => child.startsWith("MANIFEST-"))))
      )
        return skip(rel, "live database directory");
      // Keep busy projects and databases from shifting subsequent blocks in
      // the final pass. Only split substantial runs of small files.
      await writer.boundary();
      await writer.entry({ ...entry, kind: "dir" });
      for (const child of children) {
        validName(child);
        await visit(rel ? rel + "/" + child : child);
      }
      await writer.boundary();
      return;
    }
    if (!stat.isFile()) return skip(rel, "special file");
    const main = source.replace(/-(?:shm|wal|journal)$/u, "");
    if (root.online && main !== source) return skip(rel, "live database sidecar");
    if (main !== source && sqlite(main, NodeFS.lstatSync(main, { throwIfNoEntry: false }))) return;
    const database = sqlite(source, stat);
    if (
      root.online &&
      !database &&
      /\.(?:db\d*|sqlite\d*|duckdb|mdb|ldb|sst|wal|ibd|wt)$/iu.test(rel)
    )
      return skip(rel, "database without an online backup method");
    if (stat.nlink > 1) {
      const id = String(stat.dev) + ":" + stat.ino;
      if (links.has(id)) return writer.entry({ ...entry, kind: "hard", target: links.get(id) });
      links.set(id, name);
    }
    const add = (path, info) =>
      writer.file(
        { ...entry, kind: "file", size: info.size },
        path,
        info,
        root.name === "home" && path === source ? rel : undefined,
      );
    if (database) await snapshot(source, add, root.online);
    else await add(source, stat);
  }
  await visit("");
}

function createWriter(push, onProgress, match) {
  const buffer = Buffer.allocUnsafe(PAYLOAD);
  let used = 0;
  let processed = 0;
  const flush = async () => {
    if (used) await push(buffer.subarray(0, used));
    used = 0;
  };
  const entry = async (value) => {
    const bytes = Buffer.from(JSON.stringify(value));
    if (bytes.length > MAX_ENTRY) throw new Error("Archive entry too large.");
    if (used + 4 + bytes.length > PAYLOAD) await flush();
    buffer.writeUInt32BE(bytes.length, used);
    bytes.copy(buffer, used + 4);
    used += 4 + bytes.length;
  };
  const file = async (value, path, info, rel) => {
    const fd = NodeFS.openSync(path, READ);
    try {
      const start = NodeFS.fstatSync(fd);
      if (
        !start.isFile() ||
        start.dev !== info.dev ||
        start.ino !== info.ino ||
        start.size !== info.size ||
        start.mtimeMs !== info.mtimeMs
      )
        throw new Error("Source changed during export: " + value.name);
      const reference = rel && match?.(rel, fd, start.size);
      if (reference) await entry({ ...value, kind: "reference", ...reference });
      else await entry(value);
      // Align large files, so that edits to a small preceding file don't shift all their blocks.
      const align = !reference && value.size >= 512 * 1024;
      if (align) await flush();
      let offset = reference ? start.size : 0;
      while (offset < start.size) {
        if (used === PAYLOAD) await flush();
        const n = Math.min(PAYLOAD - used, start.size - offset);
        readExact(fd, buffer.subarray(used, used + n), offset);
        used += n;
        offset += n;
        processed += n;
        onProgress?.(processed);
      }
      const end = NodeFS.fstatSync(fd);
      if (end.size !== start.size || end.mtimeMs !== start.mtimeMs || end.ctimeMs !== start.ctimeMs)
        throw new Error("Source changed during export: " + value.name);
      if (align) await flush();
    } finally {
      NodeFS.closeSync(fd);
    }
  };
  const boundary = () => (used >= 512 * 1024 ? flush() : undefined);
  return { entry, file, flush, boundary };
}

export async function pack({
  roots,
  file,
  password,
  onProgress,
  metadata = {},
  reuseFile,
  has,
  put,
  reuse,
  match,
}) {
  if (!roots.length || new Set(roots.map((root) => root.name)).size !== roots.length)
    throw new Error("Expected distinct archive roots.");
  const remote = file === undefined;
  if (remote && (!has || !put || reuseFile)) throw new Error("Missing archive destination.");
  const previous = reuseFile ? NodeFS.openSync(reuseFile, READ) : undefined;
  let key;
  try {
    const header =
      previous !== undefined
        ? readExact(previous, Buffer.alloc(HEADER), 0)
        : (reuse?.get("header") ?? Buffer.concat([MAGIC, NodeCrypto.randomBytes(SALT)]));
    key = await derive(password, header);
    const index = remote && reuse ? reuse : new Map();
    if (previous !== undefined) {
      await consume(previous, header, key, (data, block, offset) =>
        index.set(hash(data), { ...block, offset }),
      );
    }
    const blocks = [];
    const digest = NodeCrypto.createHash("sha256");
    const keyId = hash(key);
    if (reuse && remote) {
      if (reuse.has("key") && reuse.get("key") !== keyId)
        throw new Error("Cannot change the password of a migration in progress.");
      reuse.set("header", header);
      reuse.set("key", keyId);
    }
    const produce = async (fd) => {
      const send = async (data) => {
        if (!remote) {
          checkSpace(NodePath.dirname(file), data.length);
          write(fd, data);
          return;
        }
        const block = descriptor(data);
        if (!(await has(block.hash, block.size))) await put(block.hash, data);
        blocks.push(block);
      };
      await send(header);
      const writer = createWriter(
        async (data) => {
          await NodeTimersPromises.setImmediate();
          const id = hash(data);
          const cached = index.get(id);
          if (cached && remote && (await has(cached.hash, cached.size))) {
            blocks.push(cached);
            digest.update(cached.hash, "hex");
            return;
          }
          let bytes;
          if (cached && previous !== undefined) {
            bytes = readExact(previous, Buffer.allocUnsafe(cached.size), cached.offset);
            if (hash(bytes) !== cached.hash) throw invalid();
          } else {
            const compressed = NodeZlib.deflateRawSync(data, { level: 1 });
            bytes =
              compressed.length < data.length
                ? seal(key, header, 1, compressed)
                : seal(key, header, 0, data);
          }
          const block = descriptor(bytes);
          await send(bytes);
          digest.update(block.hash, "hex");
          if (remote && reuse) index.set(id, block);
        },
        onProgress,
        remote ? match : undefined,
      );
      for (const root of roots) {
        await packRoot(root, writer);
        await writer.flush();
      }
      await send(
        seal(
          key,
          header,
          2,
          Buffer.from(JSON.stringify({ digest: digest.digest("hex"), metadata })),
        ),
      );
    };
    if (remote) {
      await produce();
      return blocks;
    }
    await publish(file, produce);
    return metadata;
  } finally {
    key?.fill(0);
    if (previous !== undefined) NodeFS.closeSync(previous);
  }
}

// A Linux home can have both "A" and "a" even in a default installation.
// Only adapt offline copies on a case-insensitive volume. Reserve link
// destinations too, since a link may appear before either spelling is written.
function offlineNames(stage) {
  const probe = NodePath.join(stage, "case");
  NodeFS.writeFileSync(probe, "", { flag: "wx" });
  const insensitive = NodeFS.existsSync(NodePath.join(stage, "CASE"));
  NodeFS.unlinkSync(probe);
  if (!insensitive) return;

  const claimed = new Map();
  const aliases = new Map();
  const fold = (name) => name.normalize("NFD").toLowerCase();
  function local(name) {
    let original = "";
    let saved = "";
    for (const part of name.split("/")) {
      original = original ? original + "/" + part : part;
      const prefix = saved ? saved + "/" : "";
      saved = aliases.get(original) ?? prefix + part;
      const owner = claimed.get(fold(saved));
      if (owner && owner !== original) {
        const stem = Buffer.byteLength(part) <= 220 ? part : hash(part).slice(0, 20);
        let n = 2;
        do {
          saved = prefix + stem + "~aco-" + n++;
        } while (claimed.has(fold(saved)));
        aliases.set(original, saved);
      }
      claimed.set(fold(saved), original);
    }
    return saved;
  }
  return { local, aliases };
}

function extractor(stage, reserve, resolveReference, names) {
  const dirs = [];
  let active;
  const pathFor = (name) => NodePath.join(stage, names ? names.local(name) : name);
  function finish(entry) {
    const path = pathFor(entry.name);
    NodeFS.chmodSync(path, entry.mode);
    NodeFS.utimesSync(path, entry.mtime / 1000, entry.mtime / 1000);
  }
  function begin(entry) {
    if (
      !entry ||
      typeof entry.name !== "string" ||
      !Number.isInteger(entry.mode) ||
      entry.mode < 0 ||
      entry.mode > 0o777 ||
      !Number.isFinite(entry.mtime)
    )
      throw invalid();
    const components = entry.name.split("/");
    for (const part of components) validName(part);
    const parent = components.slice(0, -1).join("/");
    // A depth-first stream can only populate an open physical directory. Never descend into a link.
    while (dirs.length && dirs.at(-1).name !== parent) finish(dirs.pop());
    if ((dirs.at(-1)?.name ?? "") !== parent || (!parent && entry.kind !== "dir")) throw invalid();
    const path = pathFor(entry.name);
    switch (entry.kind) {
      case "dir":
        NodeFS.mkdirSync(path, { mode: 0o700 });
        dirs.push(entry);
        break;
      case "link": {
        let target = linkTarget(parent, entry.target);
        if (names) {
          const dest = names.local(NodePath.posix.join(parent, target));
          target = NodePath.posix.relative(names.local(parent), dest) || ".";
        }
        NodeFS.symlinkSync(target, path);
        break;
      }
      case "hard": {
        if (typeof entry.target !== "string" || !entry.target.startsWith(components[0] + "/"))
          throw invalid();
        for (const part of entry.target.split("/")) validName(part);
        const original = pathFor(entry.target);
        if (NodeFS.realpathSync(original) !== original || !NodeFS.lstatSync(original).isFile())
          throw invalid();
        NodeFS.linkSync(original, path);
        break;
      }
      case "reference": {
        if (!resolveReference || components[0] !== "home") throw invalid();
        const bytes = resolveReference(entry);
        if (bytes.length !== entry.size) throw invalid();
        checkSpace(stage, bytes.length, reserve);
        NodeFS.writeFileSync(path, bytes, { flag: "wx", mode: 0o600 });
        finish(entry);
        break;
      }
      case "file":
        if (!Number.isSafeInteger(entry.size) || entry.size < 0) throw invalid();
        if (entry.size > PAYLOAD) checkSpace(stage, entry.size, reserve);
        active = { entry, remaining: entry.size, fd: NodeFS.openSync(path, "wx", 0o600) };
        break;
      default:
        throw invalid();
    }
  }
  const accept = (data) => {
    checkSpace(stage, data.length, reserve);
    let i = 0;
    while (i < data.length) {
      if (!active) {
        if (i + 4 > data.length) throw invalid();
        const n = data.readUInt32BE(i);
        i += 4;
        if (n > MAX_ENTRY || i + n > data.length) throw invalid();
        begin(JSON.parse(data.toString("utf8", i, i + n)));
        i += n;
      }
      if (active) {
        const n = Math.min(data.length - i, active.remaining);
        if (n) write(active.fd, data.subarray(i, i + n));
        active.remaining -= n;
        i += n;
        if (!active.remaining) {
          const { fd, entry } = active;
          active = undefined;
          NodeFS.closeSync(fd);
          finish(entry);
        }
      }
    }
  };
  return {
    accept,
    complete() {
      if (active || !dirs.length) throw invalid();
      while (dirs.length) finish(dirs.pop());
    },
    close() {
      if (active) NodeFS.closeSync(active.fd);
    },
  };
}

export async function unpack({
  file,
  password,
  destination,
  onProgress,
  offline = false,
  resolveReference,
}) {
  if (NodeFS.lstatSync(destination, { throwIfNoEntry: false }))
    throw new Error("Restore requires a new directory.");
  const stage = NodeFS.mkdtempSync(
    NodePath.join(
      NodeFS.realpathSync(NodePath.dirname(NodePath.resolve(destination))),
      ".aco-unpack-",
    ),
  );
  let output;
  let key;
  try {
    const names = offline ? offlineNames(stage) : undefined;
    output = extractor(stage, offline ? 0 : RESERVE, offline ? undefined : resolveReference, names);
    const fd = NodeFS.openSync(file, READ);
    let metadata;
    try {
      const header = readExact(fd, Buffer.alloc(HEADER), 0);
      key = await derive(password, header);
      metadata = await consume(fd, header, key, output.accept, onProgress);
      output.complete();
      if (offline) {
        if (names?.aliases.size)
          metadata = { ...metadata, pathAliases: Object.fromEntries(names.aliases) };
        const manifest = { skipped: [], summary: {}, ...metadata, archiveVersion: 1 };
        NodeFS.writeFileSync(
          NodePath.join(stage, "导出清单.json"),
          JSON.stringify(manifest, null, 2) + "\n",
          { flag: "wx", mode: 0o600 },
        );
      }
    } finally {
      NodeFS.closeSync(fd);
    }
    // An exclusive mkdir prevents replacing any preexisting destination.
    NodeFS.mkdirSync(destination, { mode: 0o700 });
    try {
      NodeFS.renameSync(stage, destination);
    } catch (error) {
      NodeFS.rmdirSync(destination);
      throw error;
    }
    return metadata;
  } catch (error) {
    if (error.code === "ENOSPC")
      throw new Error("Not enough disk space to restore the ACO archive.", { cause: error });
    throw error;
  } finally {
    key?.fill(0);
    output?.close();
    NodeFS.rmSync(stage, { recursive: true, force: true });
  }
}

async function passwordLine() {
  const { createInterface } = await import("node:readline/promises");
  const { Writable } = await import("node:stream");
  const output = new Writable({
    write(_chunk, _encoding, cb) {
      cb();
    },
  });
  const terminal = !!process.stdin.isTTY;
  const prompt = createInterface({ input: process.stdin, output, terminal });
  if (terminal) process.stderr.write("Archive password: ");
  try {
    for await (const line of prompt) return line;
    throw new Error("An archive password is required on stdin.");
  } finally {
    prompt.close();
    if (terminal) process.stderr.write("\n");
  }
}

if (import.meta.main) {
  const [verb, file, destination, ...rest] = process.argv.slice(2);
  try {
    if (verb !== "unpack" || !file || !destination || rest.length) {
      throw new Error("Usage: node archive.mjs unpack <backup.aco> <new-directory>");
    }
    const result = await unpack({
      file,
      password: await passwordLine(),
      destination,
      offline: true,
    });
    if (result?.precopy)
      process.stdout.write(
        "Online fallback for offline file recovery only. Application volumes are not included.\n",
      );
    if (result?.pathAliases)
      process.stdout.write(
        "Some names conflicted on this disk. See pathAliases in 导出清单.json.\n",
      );
    process.stdout.write("Archive verified and extracted. See 导出清单.json for details.\n");
  } catch (error) {
    process.stderr.write(error.message + "\n");
    process.exitCode = 1;
  }
}
