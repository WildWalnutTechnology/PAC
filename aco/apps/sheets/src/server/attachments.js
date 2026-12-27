// 用户选中的附件先放入本工作簿的待添加目录。单元格写入通过保护和版本检查后再归档。
// 取消、删除工作簿和提交共用工作簿锁。取消永远不能删除已经归档的文件。
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";

const staged = /^fup[0-9a-f]{32}$/;
const missing = () => Object.assign(new Error("附件不存在或已取消"), { status: 404, code: "file_missing" });
const conflict = () => Object.assign(new Error("待添加的附件已变化，请重新选择"), { status: 409, code: "file_conflict" });
const digest = (v) => createHash("sha256").update(JSON.stringify(v)).digest("hex").slice(0, 32);
const actor = (visitor) => digest([visitor?.kind, visitor?.id]);
const dir = (svc, id) => {
  if (!/^[a-z0-9_-]{1,128}$/i.test(id)) throw missing();
  return join(svc.fileDir, id);
};
function identity(id, visitor, key) {
  if (typeof key !== "string" || !/^[a-f0-9]{32}$/.test(key)) {
    throw Object.assign(new Error("附件请求标识无效"), { status: 400, code: "bad_request" });
  }
  return "fup" + digest([id, actor(visitor), key]);
}
function publicFile({ id, name, size, type, at }) {
  return { id, name, size, type, at };
}
async function metadata(root, fid) {
  if (!/^f[a-z0-9]{1,64}$/.test(fid)) throw missing();
  let item;
  try {
    item = JSON.parse(await readFile(join(root, fid + ".json"), "utf8"));
  } catch (e) {
    if (e.code === "ENOENT") return null;
    throw e;
  }
  const file = await stat(join(root, fid)).catch(() => null);
  if (item.id !== fid || !file?.isFile() || item.size !== file.size) throw missing();
  return item;
}

export async function fileMeta(svc, id, fid) {
  const root = dir(svc, id);
  const file = await metadata(root, fid);
  if (!file) throw missing();
  return { ...publicFile(file), path: join(root, fid) };
}

// 浏览器预览音视频和大文件时会按需取一个字节区间。不支持多段时按完整请求处理。
function attachmentRange(range, size) {
  if (!range) return null;
  const match = /^bytes=(\d*)-(\d*)$/i.exec(range.trim());
  if (!match || (!match[1] && !match[2])) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = !match[1] || !match[2] ? size - 1 : Math.min(size - 1, Number(match[2]));
  if (end < start || start >= size) return false;
  return { start, end };
}

export function sendFile(req, res, meta, mime, disposition) {
  const head = req.method === "HEAD";
  const part = head || req.headers["if-range"] ? null : attachmentRange(req.headers.range, meta.size);
  const headers = {
    "content-type": mime,
    "content-disposition": disposition,
    "x-content-type-options": "nosniff",
    "content-security-policy": "sandbox",
    "accept-ranges": "bytes",
  };
  if (part === false) {
    res.writeHead(416, { ...headers, "content-range": `bytes */${meta.size}`, "content-length": 0 });
    res.end();
    return;
  }
  if (part) headers["content-range"] = `bytes ${part.start}-${part.end}/${meta.size}`;
  headers["content-length"] = part ? part.end - part.start + 1 : meta.size;
  res.writeHead(part ? 206 : 200, headers);
  if (head || !meta.size) return res.end();
  const stream = createReadStream(meta.path, part ?? undefined);
  res.on("close", () => stream.destroy());
  stream.on("error", () => res.destroy()).pipe(res);
}

export async function pendingFile(svc, id, visitor, key, cancel) {
  const root = dir(svc, id), pending = join(root, "pending");
  const fid = identity(id, visitor, key);
  return svc.store.serialize(id, async () => {
    if ((await svc.get(id)).deletedAt) throw missing();
    if (cancel) {
      for (const request of svc.transfers) if (request.fid === fid) request.cancelled = true;
      await Promise.all([fid, fid + ".json"].map((f) => rm(join(pending, f), { force: true })));
      return { canceled: true };
    }
    const meta = await metadata(pending, fid) ?? await metadata(root, fid);
    if (!meta) throw missing();
    return publicFile(meta);
  });
}

export async function saveFile(svc, id, name, type, stream, limit, pending) {
  if ((await svc.get(id)).deletedAt) throw missing();
  const root = dir(svc, id);
  const folder = pending ? join(root, "pending") : root;
  const fid = pending ? identity(id, pending.visitor, pending.key) : "f" + randomUUID().replaceAll("-", "");
  const tmp = join(folder, randomUUID() + ".part");
  const hash = pending && createHash("sha256");
  let size = 0;
  const tooLarge = () => Object.assign(new Error("文件太大，上限为 " + Math.round(limit / 1048576) + " MB"), { status: 413, code: "too_large" });
  if (Number(stream.headers?.["content-length"]) > limit) throw tooLarge();
  const counter = async function* (src) {
    for await (const chunk of src) {
      size += chunk.length;
      if (size > limit) throw tooLarge();
      hash?.update(chunk);
      yield chunk;
    }
  };
  const request = { fid, cancelled: false };
  if (pending) svc.transfers.add(request);
  try {
    await mkdir(folder, { recursive: true });
    await pipeline(stream, counter, createWriteStream(tmp, { flags: "wx" }));
    const meta = { id: fid, name: String(name).slice(0, 200), size, type: type || "application/octet-stream", at: new Date().toISOString() };
    if (pending) {
      meta.hash = hash.digest("hex");
      meta.owner = actor(pending.visitor);
    }
    return await svc.store.serialize(id, async () => {
      if (request.cancelled || (await svc.get(id)).deletedAt) throw missing();
      if (pending) {
        const old = await metadata(root, fid) ?? await metadata(folder, fid);
        if (old) {
          if (old.hash !== meta.hash || old.name !== meta.name || old.type !== meta.type) throw conflict();
          return publicFile(old);
        }
      }
      await writeFile(tmp + ".json", JSON.stringify(meta));
      await rename(tmp, join(folder, fid));
      await rename(tmp + ".json", join(folder, fid + ".json"));
      return publicFile(meta);
    });
  } finally {
    if (pending) svc.transfers.delete(request);
    await Promise.all(["", ".json"].map((suffix) => rm(tmp + suffix, { force: true })));
  }
}

// 已在 WorkbookService.apply 的写锁内。只处理本次提交的文件，不扫描工作表或重写大文件。
export async function finalizeFiles(svc, id, visitor, ops) {
  const refs = new Map();
  const collect = (files) => {
    if (!Array.isArray(files)) return;
    for (const f of files) {
      if (typeof f?.id !== "string" || !staged.test(f.id)) continue;
      if (!refs.has(f.id)) refs.set(f.id, f);
    }
  };
  for (const op of ops) {
    if (op.type === "setStyle") collect(op.patch?.files);
    if (op.type === "setCells" && op.styles) for (const patch of Object.values(op.styles)) collect(patch?.files);
  }
  if (!refs.size) return;
  const root = dir(svc, id), pending = join(root, "pending");
  const commit = [];
  for (const [fid, ref] of refs) {
    if (await metadata(root, fid)) continue;
    const meta = await metadata(pending, fid);
    if (!meta || meta.owner !== actor(visitor)) throw missing();
    if (meta.size !== ref.size || meta.type !== ref.type || meta.name !== ref.name) throw conflict();
    commit.push(fid);
  }
  for (const fid of commit) {
    const path = join(pending, fid), dest = join(root, fid);
    await rename(path, dest);
    try {
      await rename(path + ".json", dest + ".json");
    } catch (error) {
      await rename(dest, path);
      throw error;
    }
  }
}
