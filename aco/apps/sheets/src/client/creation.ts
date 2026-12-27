import { ui } from "./i18n";
import { HttpError, postFile, request } from "./api";
import type { Summary } from "./types";

function validReceipt(doc: Summary) {
  return typeof doc?.id === "string" && /^[a-z0-9_-]{1,128}$/i.test(doc.id) && !doc.deletedAt &&
    typeof doc.title === "string" && Number.isSafeInteger(doc.version) && doc.version > 0;
}

type Receipt = Summary & { conversionNote?: string };
type Upload = { signal: AbortSignal; progress: (bytes: number) => void };

async function prepareFile(file: File, key: string, upload: Upload) {
  const ticket = requestId();
  const headers = { "idempotency-key": key, "x-import-ticket": ticket, "x-import-size": String(file.size) };
  try {
    const result = await postFile<{ size: number; ticket: string }>(
      "api/imports", file, headers, upload.signal, upload.progress, 120000,
    );
    upload.signal.throwIfAborted();
    if (result?.ticket !== ticket || result?.size !== file.size) throw new Error(ui("文件未完整上传，请重试"));
    return ticket;
  } catch (error) {
    void request("api/imports", { method: "DELETE", headers, signal: AbortSignal.timeout(5000) }).catch(() => {});
    if (upload.signal.aborted) throw new Error(ui("上传已停止，可以重新导入"));
    throw error;
  }
}

export function requestId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (v) => v.toString(16).padStart(2, "0")).join("");
}

// 每个创建入口只保留尚未确认的一次请求。收到空响应或断线时先查回执，不自动重传文件。
export function workbookCreator() {
  let last: { action: string; key: string; file?: File } | undefined;
  return async (path: string, input: {
    json?: unknown; file?: File; importOptions?: unknown;
    upload?: Upload;
    verifying?: () => void;
  }) => {
    const file = input.file;
    const action = JSON.stringify([path, input.json, input.importOptions]);
    if (action !== last?.action || last.file !== file) last = { action, key: requestId(), file };
    const current = last;
    const ticket = file && input.upload ? await prepareFile(file, current.key, input.upload) : undefined;
    const headers = {
      "idempotency-key": current.key,
      ...(ticket && { "x-import-ticket": ticket }),
      ...(file && { "x-filename": encodeURIComponent(file.name) }),
      ...(input.importOptions !== undefined && { "x-import-options": JSON.stringify(input.importOptions) }),
    };
    try {
      const doc = await request<Receipt>(path, {
        method: "POST", headers, json: input.json, body: ticket ? undefined : file, signal: AbortSignal.timeout(file || input.verifying ? 120000 : 45000),
      });
      if (!validReceipt(doc)) throw new Error(ui("未收到新建结果"));
      if (last === current) last = undefined;
      return doc;
    } catch (error) {
      if (error instanceof HttpError && error.status >= 400 && error.status < 500) {
        if (last === current) last = undefined;
        throw error;
      }
      input.verifying?.();
      const doc = await request<Receipt>("api/creations", {
        headers: { "idempotency-key": headers["idempotency-key"] }, cache: "no-store", signal: AbortSignal.timeout(10000),
      }).catch(() => null);
      if (!doc || !validReceipt(doc)) throw new Error(ui("未能确认创建结果，请先到「最近访问」核对，避免重复创建"));
      if (last === current) last = undefined;
      return doc;
    }
  };
}
