import { fileFormat, fileTitle, importHint, isTextFormat } from "../shared/fileFormats.js";
import { Worker } from "node:worker_threads";
import { randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { summary, who } from "./workbooks.js";
import { parseImportOptions } from "../shared/textImport.js";
import { importUpload, MAX_BYTES } from "./importUploads.js";

const invalid = (message) => Object.assign(new Error(message), { code: "bad_file", status: 400 });
const excess = () => Object.assign(new Error("文件不能超过 30 MB"), { status: 413, code: "too_large" });
const complex = () => invalid("这个工作簿过大或过于复杂，请拆分后导入");

async function readRaw(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > MAX_BYTES) throw excess();
    chunks.push(chunk);
  }
  // 使用可转移的缓冲区，避免主线程和解析线程各持有一份。
  const bytes = Buffer.allocUnsafeSlow(size);
  let offset = 0;
  for (const chunk of chunks) offset += chunk.copy(bytes, offset);
  return bytes.buffer;
}

async function parseFile({ bytes, format, title, options }, target, verify, signal) {
  signal?.throwIfAborted();
  const worker = new Worker(new URL("./importWorker.js", import.meta.url), {
    workerData: { bytes, format, title, options, target },
    transferList: [bytes],
    resourceLimits: { maxOldGenerationSizeMb: 176, maxYoungGenerationSizeMb: 12 },
    execArgv: [],
  });
  let saving = false, stopped = false;
  const stop = () => {
    if (saving) return;
    stopped = true;
    void worker.terminate();
  };
  const timer = setTimeout(stop, 60000);
  signal?.addEventListener("abort", stop, { once: true });
  try {
    return await new Promise((resolve, reject) => {
      // 一旦授权写入，线程失联就不能断言没有建表。返回可回查的错误，客户端用同一请求标识查回执。
      const failed = (error) => reject(saving
        ? Object.assign(new Error("未能确认工作簿保存结果"), { code: "import_write_failed", status: 503 })
        : (signal?.reason ?? error));
      worker.once("error", (error) => failed(error.code === "ERR_WORKER_OUT_OF_MEMORY" ? complex() : invalid("文件解析中断，请重新导入")));
      worker.once("exit", () => failed(complex()));
      worker.on("message", ({ receipt, failure, writeFailed, ready }) => {
        if (ready) {
          // 先确认来源仍可用，才授权原子写入。解析超时绝不在提交期间杀掉线程。
          Promise.resolve().then(verify).then(() => {
            if (stopped) throw complex();
            clearTimeout(timer);
            saving = true;
            worker.postMessage("save");
          }).catch(failed);
          return;
        }
        if (writeFailed) reject(Object.assign(new Error("未能保存工作簿，请检查可用空间后重试"), { code: "import_write_failed", status: 503 }));
        else if (failure) reject(invalid(failure));
        else resolve(receipt);
      });
    });
  } finally {
    signal?.removeEventListener("abort", stop);
    clearTimeout(timer);
    await worker.terminate();
  }
}

// 每个容器只并发一个解析线程，排队期间让请求流保持背压，普通编辑和事件推送继续处理。
let pending = Promise.resolve();
let count = 0;
function enqueue(run) {
  if (count >= 4) throw Object.assign(new Error("还有其他表格正在导入，请稍后重试"), { status: 429, code: "busy" });
  count++;
  const result = pending.then(run).finally(() => { count--; });
  pending = result.then(() => {}, () => {});
  return result;
}

function fileInfo(name) {
  const format = fileFormat(name);
  if (!format) throw invalid(importHint);
  return { format, title: fileTitle(name) };
}

function importOptions(req) {
  try {
    return parseImportOptions(JSON.parse(req.headers["x-import-options"] ?? "{}"));
  } catch {
    throw invalid("导入设置无效，请检查编码和分隔符");
  }
}

async function createFile(svc, visitor, key, prepare, verify) {
  return enqueue(() => svc.creation(visitor, key, async (id = randomUUID().slice(0, 8)) => {
    const source = await prepare();
    // 主线程持有工作簿写锁，线程只允许新建这个版本为 0 的目标。成功后只传回首页所需信息。
    const target = { dir: svc.store.dir, id, visitor: who(visitor) };
    const { book: receipt, conversionNote } = await svc.store.indexedWrite(id,
      () => svc.store.serialize(id, () => parseFile(source, target, verify)),
      ({ book, next }) => ({ book, next }),
    );
    svc.events.publish("*list", "list", receipt);
    return conversionNote ? { ...receipt, conversionNote } : receipt;
  }, summary));
}

// 从 PAC 文件页打开时只解析快照，预览和附件预览共用独立线程，均不创建工作簿。
export async function previewFile(req, signal) {
  try {
    let name;
    try { name = decodeURIComponent(String(req.headers["x-filename"] ?? "")); }
    catch { throw invalid("文件名无效，请重命名后预览"); }
    const info = fileInfo(name);
    if (Number(req.headers["content-length"]) > MAX_BYTES) throw excess();
    const options = importOptions(req);
    return await enqueue(async () => {
      signal.throwIfAborted();
      return parseFile({ ...info, options, bytes: await readRaw(req) }, undefined, undefined, signal);
    });
  } finally {
    req.resume();
  }
}

export async function importFile(req, svc, visitor, requestKey, uploads) {
  let stage;
  try {
    if (req.headers["x-import-ticket"] !== undefined) stage = importUpload(req, uploads, visitor);
    let name;
    try { name = decodeURIComponent(String(req.headers["x-filename"] ?? "导入的表格.xlsx")); }
    catch { throw invalid("文件名无效，请重命名后导入"); }
    const info = fileInfo(name);
    const options = importOptions(req);
    if (Number(req.headers["content-length"]) > MAX_BYTES) throw excess();
    return await createFile(svc, visitor, requestKey, async () => ({ ...info, options, bytes: stage ? stage.take() : await readRaw(req) }));
  } finally {
    stage?.close();
    req.resume();
  }
}

export async function attachedWorkbook(req, svc, visitor, id, fileId, params, signal) {
  const version = params.get("version");
  const requested = params.get("name");
  const verify = async () => {
    const book = await svc.getForExport(id, visitor, version);
    for (const sheet of book.sheets) {
      for (const style of Object.values(sheet.styles)) {
        const file = Array.isArray(style?.files) && style.files.find((f) => f?.id === fileId && (!requested || f.name === requested));
        if (file) return file;
      }
    }
    throw Object.assign(new Error("附件已被移除或重命名，请重新打开"), { code: "file_missing", status: 404 });
  };
  const options = importOptions(req);
  const preview = req.method === "GET";
  const prepare = async () => {
    const file = await verify();
    const meta = await svc.fileMeta(id, fileId);
    if (meta.size > MAX_BYTES) throw excess();
    // 只解析服务器已登记的表格文件。单元格内的重命名只用作新工作簿的标题。
    const { format } = fileInfo(meta.name);
    if (preview && isTextFormat(format)) throw invalid("请选择工作簿文件");
    const title = fileTitle(file.name).slice(0, 200);
    const stream = createReadStream(meta.path);
    try { return { format, title, options, bytes: await readRaw(stream) }; }
    finally { stream.destroy(); }
  };
  if (preview) return enqueue(async () => {
    signal?.throwIfAborted();
    const result = await parseFile(await prepare(), undefined, undefined, signal);
    signal?.throwIfAborted();
    await verify();
    return result;
  });
  return createFile(svc, visitor, req.headers["idempotency-key"], prepare, verify);
}
