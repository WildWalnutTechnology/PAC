import { ui, sheetError } from "./i18n";
import { publicPath, publicToken } from "./publicMode";
import { duringPageVisit } from "./pageActivity";
import { toast } from "./ui";

// 相对地址：应用可能挂在 <app>.localhost 根路径，也可能在网关的 /pac/app/<id>/s/<会话>/ 下。
export const api = (path: string) => new URL(publicToken ? publicPath(path) : path, document.baseURI).toString();

export class HttpError extends Error {
  status: number;
  body: any;
  constructor(message: string, status: number, body: any) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

export async function request<T = any>(path: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const { json, ...rest } = init ?? {};
  const res = await fetch(api(path), {
    ...rest,
    headers: { ...(json !== undefined ? { "content-type": "application/json" } : {}), ...(rest.headers ?? {}) },
    body: json !== undefined ? JSON.stringify(json) : rest.body,
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new HttpError(body?.message ? sheetError(body.message) : ui("请求失败（{0}）", res.status), res.status, body ?? {});
  if (!body || typeof body !== "object") throw new Error(ui("未收到有效响应，请刷新后核对"));
  return body as T;
}

export function subscribe(topic: string | null, handlers: Record<string, (data: any) => void>, onState?: (ok: boolean) => void) {
  return duringPageVisit(() => openSubscription(topic, handlers, onState));
}

function openSubscription(topic: string | null, handlers: Record<string, (data: any) => void>, onState?: (ok: boolean) => void) {
  let es: EventSource | null = null;
  let closed = false;
  let retry = 0;
  let timer: number | undefined;
  const open = () => {
    if (closed) return;
    es = new EventSource(api(`api/events${topic ? `?workbook=${encodeURIComponent(topic)}` : ""}`));
    es.onopen = () => {
      if (closed) return;
      retry = 0;
      onState?.(true);
    };
    es.onerror = () => {
      if (closed) return;
      onState?.(false);
      es?.close();
      if (!closed) timer = window.setTimeout(open, Math.min(10000, 500 * 2 ** retry++));
    };
    for (const [name, fn] of Object.entries(handlers))
      es.addEventListener(name, (e) => {
        if (closed) return;
        try {
          fn(JSON.parse((e as MessageEvent).data));
        } catch {}
      });
  };
  open();
  return () => {
    closed = true;
    window.clearTimeout(timer);
    es?.close();
  };
}

export function postFile<T>(path: string, file: File, headers: Record<string, string>, signal: AbortSignal,
  progress: (bytes: number) => void, idleMs = 45000) {
  return new Promise<T>((resolve, reject) => {
    signal.throwIfAborted();
    const xhr = new XMLHttpRequest();
    xhr.open("POST", api(path));
    xhr.responseType = "json";
    xhr.setRequestHeader("content-type", file.type || "application/octet-stream");
    for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value);
    // 慢速大文件持续有进度时不设总时长上限。连接无响应时先查服务器回执。
    let timer: number | undefined;
    const keepAlive = (bytes: number) => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => xhr.abort(), idleMs);
      progress(Math.min(file.size, bytes));
    };
    xhr.upload.onprogress = (e) => keepAlive(e.loaded);
    xhr.upload.onload = () => keepAlive(file.size);
    const cancel = () => xhr.abort();
    xhr.onloadend = () => {
      window.clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
    };
    xhr.onerror = () => reject(new Error(ui("连接中断")));
    xhr.onabort = () => reject(new Error(ui("上传已取消")));
    xhr.onload = () => {
      if (xhr.status === 201) resolve(xhr.response);
      else reject(new HttpError(xhr.response?.message ? sheetError(xhr.response.message) : ui("上传失败"), xhr.status, xhr.response));
    };
    signal.addEventListener("abort", cancel, { once: true });
    xhr.send(file);
    keepAlive(0);
  });
}

// PAC's iOS WebView hands blob downloads to Files. Keep HTTP requests in the app frame.
async function exportToFiles(path: string) {
  const response = await fetch(api(path), { redirect: "error", signal: AbortSignal.timeout(60000) });
  if (!response.ok) throw new Error(ui("导出失败，请检查连接和下载权限"));
  const encoded = response.headers.get("content-disposition")?.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
  if (!encoded) throw new Error(ui("无法确认导出文件名，请重试"));
  const name = decodeURIComponent(encoded);
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  try {
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    link.click();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
}

const pendingDownloads = new Set<string>();
export function download(path: string) {
  if (window.parent !== window && /PAC-i(?:Phone|Pad)\//i.test(navigator.userAgent)) {
    if (pendingDownloads.has(path)) return;
    pendingDownloads.add(path);
    void exportToFiles(path).catch(() => {
      toast(ui("导出失败，请检查连接和下载权限后重试"), "error");
    }).finally(() => pendingDownloads.delete(path));
    return;
  }
  const a = document.createElement("a");
  a.href = api(path);
  a.download = "";
  document.body.appendChild(a);
  a.click();
  a.remove();
}
