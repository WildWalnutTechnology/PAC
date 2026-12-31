// Optional, per-job reuse of installed files. Nothing here is needed for an offline backup.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeTimersPromises from "node:timers/promises";

// Never offer an inventory of user projects, credentials, or a live database.
// Check bytes, not versions or filenames. Plugin clones can have random names.
const roots = [
  ".local/bin",
  ".local/share/uv",
  ".codex/.tmp",
  ".t3/userdata/desktop-session/data",
  ".hermes/models_dev_cache.json",
  ".hermes/cache/plugin-catalog.json",
  ".hermes/skills",
  ".hermes/plugins",
];
const MAX_FILES = 16384;
const MAX_BYTES = 768 * 1024 * 1024;
const ENTRY = 32 + 4;
const READ = NodeFS.constants.O_RDONLY | NodeFS.constants.O_NOFOLLOW | NodeFS.constants.O_NONBLOCK;
const eligible = (size) => Number.isSafeInteger(size) && size >= 2048 && size <= 64 * 1024 * 1024;
const token = (secret, hash) =>
  NodeCrypto.createHmac("sha256", secret).update("aco/basis/v1:").update(hash).digest();
const hashOf = (bytes) => NodeCrypto.createHash("sha256").update(bytes).digest("hex");
const invalid = () => new Error("Invalid or damaged migration reference.");

function read(fd, offset, size) {
  const bytes = Buffer.allocUnsafe(size);
  for (let n = 0; n < size;) {
    const count = NodeFS.readSync(fd, bytes, n, size - n, n + offset);
    if (!count) throw invalid();
    n += count;
  }
  return bytes;
}

// Snapshot the bytes before advertising them. The original package manager can
// replace or remove an installation while the source is still serving writes.
export async function offerBasis({ home, file, secret, signal }) {
  const disk = NodeFS.statfsSync(NodePath.dirname(file));
  const limit = Math.min(MAX_BYTES, Math.floor((disk.bavail * disk.bsize - 1024 ** 3) / 4));
  if (limit <= 0 || NodeFS.existsSync(file)) return Buffer.alloc(0);
  const seen = new Set();
  const offer = Buffer.allocUnsafe(ENTRY * MAX_FILES);
  const fd = NodeFS.openSync(file, "wx", 0o600);
  let offset = 0;
  let visited = 0;
  const full = () => seen.size >= MAX_FILES || visited >= 100000 || offset >= limit;
  async function visit(path) {
    if (++visited % 128 === 0) await NodeTimersPromises.setImmediate();
    signal.throwIfAborted();
    const stat = NodeFS.lstatSync(path, { throwIfNoEntry: false });
    if (!stat || stat.isSymbolicLink() || NodeFS.realpathSync(path) !== path) return;
    if (stat.isDirectory()) {
      const dir = NodeFS.opendirSync(path);
      try {
        for (let next; !full() && (next = dir.readSync());)
          await visit(NodePath.join(path, next.name));
      } finally {
        dir.closeSync();
      }
      return;
    }
    if (!stat.isFile() || !eligible(stat.size) || offset + stat.size > limit) return;
    const src = NodeFS.openSync(path, READ);
    let bytes;
    try {
      const current = NodeFS.fstatSync(src);
      if (!current.isFile() || current.dev !== stat.dev || current.ino !== stat.ino) return;
      bytes = read(src, 0, stat.size);
    } finally {
      NodeFS.closeSync(src);
    }
    if (bytes.toString("latin1", 0, 16) === "SQLite format 3\0") return;
    const hash = hashOf(bytes);
    if (seen.has(hash)) return;
    NodeFS.writeFileSync(fd, bytes);
    token(secret, hash).copy(offer, seen.size * ENTRY);
    offer.writeUInt32BE(offset, seen.size * ENTRY + 32);
    seen.add(hash);
    offset += bytes.length;
  }
  try {
    for (const root of roots) {
      if (full()) break;
      try {
        await visit(NodePath.join(home, root));
      } catch (error) {
        signal.throwIfAborted();
        if (!["ENOENT", "ENOTDIR", "EACCES"].includes(error.code)) throw error;
      }
    }
    NodeFS.fsyncSync(fd);
    return offer.subarray(0, seen.size * ENTRY);
  } finally {
    NodeFS.closeSync(fd);
  }
}

export function matchBasis(offer, secret) {
  if (!offer?.length || offer.length % ENTRY || offer.length > MAX_FILES * ENTRY) return;
  const index = new Map();
  for (let i = 0; i < offer.length; i += ENTRY)
    index.set(offer.toString("hex", i, i + 32), offer.readUInt32BE(i + 32));
  return (name, fd, size) => {
    if (!eligible(size) || !roots.some((p) => name === p || name.startsWith(p + "/"))) return;
    const hash = hashOf(read(fd, 0, size));
    const offset = index.get(token(secret, hash).toString("hex"));
    if (offset !== undefined && offset + size <= MAX_BYTES) return { offset, hash };
  };
}

// Only a receiver with this job's local snapshot can resolve a reference.
// The source commits its own plaintext digest inside the authenticated stream.
export function readBasis(file, { offset, hash, size }) {
  if (
    !eligible(size) ||
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    offset + size > MAX_BYTES ||
    typeof hash !== "string" ||
    !/^[0-9a-f]{64}$/u.test(hash)
  )
    throw invalid();
  const fd = NodeFS.openSync(file, READ);
  try {
    const stat = NodeFS.fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || offset + size > stat.size) throw invalid();
    const bytes = read(fd, offset, size);
    if (hashOf(bytes) !== hash) throw invalid();
    return bytes;
  } finally {
    NodeFS.closeSync(fd);
  }
}
