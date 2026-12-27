import { ui } from "./i18n";
import { api, HttpError, postFile, request } from "./api";
import type { FileRef } from "./types";

import type { WorkbookController } from "./workbook";

export async function uploadFile(ctl: WorkbookController, file: File, signal?: AbortSignal): Promise<FileRef> {
  const type = file.type || "application/octet-stream";
  const meta = await request<FileRef>(`api/workbooks/${ctl.id}/files`, {
    method: "POST", headers: { "x-filename": encodeURIComponent(file.name), "content-type": type }, body: file, signal,
  });
  if (!/^f[a-z0-9]{1,64}$/.test(meta.id) || meta.size !== file.size || meta.type !== type || meta.name !== file.name.slice(0, 200)) {
    throw new Error(ui("未收到有效的附件信息，请重试"));
  }
  return { id: meta.id, name: meta.name, size: meta.size, type: meta.type };
}

export function fileUrl(ctl: WorkbookController, file: FileRef, download = false) {
  const id = /^f[a-z0-9]{1,64}$/.test(file.id) ? file.id : "missing";
  const query = download ? "?" + new URLSearchParams({ download: "1", name: file.name.slice(0, 200) }) : "";
  return api("api/workbooks/" + ctl.id + "/files/" + id + query);
}

const MIB = 1024 * 1024;
const pending = (id: string) => "api/workbooks/" + id + "/files/pending";
const headers = (key: string) => ({ "idempotency-key": key });

export function sizeText(n: number) {
  if (n < 1024) return n + " B";
  if (n < MIB) return (n / 1024).toFixed(1) + " KB";
  return (n / MIB).toFixed(1) + " MB";
}

export function uploadLimit(file: File) {
  const mb = file.type.startsWith("image/") ? 20 : 300;
  return file.size > mb * MIB ? ui("文件不能超过 {0} MB", mb) : "";
}

export async function uploadPending(id: string, key: string, file: File, signal: AbortSignal, progress: (bytes: number) => void) {
  const check = (meta: FileRef) => {
    if (!/^fup[a-f0-9]{32}$/.test(meta?.id) || meta.size !== file.size ||
        meta.type !== (file.type || "application/octet-stream") || meta.name !== file.name.slice(0, 200)) {
      throw new Error(ui("没有收到有效的上传结果"));
    }
    return meta;
  };
  try {
    return check(await postFile<FileRef>(pending(id), file, {
      "x-filename": encodeURIComponent(file.name), ...headers(key),
    }, signal, progress));
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof HttpError && error.status >= 400 && error.status < 500 && error.status !== 408) throw error;
    const result = await request<FileRef>(pending(id), {
      cache: "no-store", headers: headers(key), signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
    }).catch(() => null);
    if (result) return check(result);
    throw new Error(ui("未确认上传结果，请重试"));
  }
}

export function discardPending(id: string, key: string) {
  return request(pending(id), { method: "DELETE", headers: headers(key), keepalive: true }).catch(() => null);
}
