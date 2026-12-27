import { Buffer } from "node:buffer";

export const MAX_BYTES = 30 * 1024 * 1024;
const invalid = (message) => Object.assign(new Error(message), { code: "bad_upload", status: 400 });
const expired = () => Object.assign(new Error("上传已停止或暂存已过期，请重新导入"), { code: "upload_expired", status: 410 });

function identity(req, visitor) {
  const key = req.headers["idempotency-key"];
  const ticket = req.headers["x-import-ticket"];
  if (![key, ticket].every((v) => typeof v === "string" && /^[a-f0-9]{32}$/.test(v))) throw invalid("无效的上传标识");
  return JSON.stringify([visitor?.kind, visitor?.id, key, ticket]);
}

function release(uploads, id, item) {
  if (!item || item !== uploads.get(id)) return;
  clearTimeout(item.timer);
  uploads.delete(id);
  item.data = null;
}

// 进度事件有时落后于网络实际发送。上传本身不创建工作簿，只有浏览器收到回执后才发起提交。
// 暂存只在本进程内存在，最多四份，共用 32 MiB。未提交的内容会在一分钟后释放。
export async function stageImport(req, uploads, visitor) {
  try {
    const id = identity(req, visitor);
    if (req.method === "DELETE") {
      release(uploads, id, uploads.get(id));
      return { canceled: true };
    }
    const size = Number(req.headers["x-import-size"]);
    if (!Number.isSafeInteger(size) || size < 1) throw invalid("文件大小无效");
    if (size > MAX_BYTES) throw Object.assign(new Error("文件不能超过 30 MB"), { status: 413, code: "too_large" });
    let total = size;
    for (const item of uploads.values()) total += item.data.length;
    if (uploads.has(id) || uploads.size >= 4 || total > 32 * 1024 * 1024) {
      throw Object.assign(new Error("还有文件正在上传，请稍后重试"), { status: 429, code: "busy" });
    }
    const item = { data: Buffer.alloc(size), ready: false };
    uploads.set(id, item);
    try {
      let received = 0;
      for await (const part of req.iterator({ destroyOnReturn: false })) {
        if (!item.data) throw expired();
        if (received + part.length > size) throw invalid("文件大小与声明不符");
        received += part.copy(item.data, received);
      }
      if (!item.data) throw expired();
      if (received !== size) throw invalid("上传不完整，请重试");
      item.ready = true;
      item.timer = setTimeout(() => release(uploads, id, item), 60000);
      item.timer.unref();
      return { size, ticket: req.headers["x-import-ticket"] };
    } catch (e) {
      release(uploads, id, item);
      throw req.aborted ? expired() : e;
    }
  } finally {
    req.resume();
  }
}

// 交给解析队列后不能被取消或重复消费。同一创建请求重试仍由创建回执去重。
export function importUpload(req, uploads, visitor) {
  const id = identity(req, visitor);
  const item = uploads.get(id);
  if (item?.ready) clearTimeout(item.timer);
  return {
    take() {
      if (!item?.ready || item !== uploads.get(id)) throw expired();
      const bytes = item.data.buffer;
      release(uploads, id, item);
      return bytes;
    },
    close() { release(uploads, id, item); },
  };
}
