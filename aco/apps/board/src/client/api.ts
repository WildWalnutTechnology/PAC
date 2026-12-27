import { appErrorTranslator } from "@t3tools/pac-app-sdk/locale";
import { mindPatch } from "../shared/mindPatch.js";
import { ui } from "./i18n";

// All requests go through relative URLs resolved against document.baseURI —
// the gateway may serve the app under a path prefix.

export function apiUrl(path: string): string {
  return new URL(path, document.baseURI).toString();
}

const diagnostic = appErrorTranslator(ui, [
  "没有这块画板：{0}", "没有这个元素：{0}", "元素已存在：{0}", "没有这个父节点：{0}",
  "父节点不是思维导图节点：{0}", "不支持的形状：{0}", "不支持的线条：{0}", "不支持的操作：{0}",
]);

function boardError(message: string) {
  const version = /^版本不一致：期望 (\d+)，最新 (\d+)$/.exec(message);
  if (version) return ui("版本不一致：期望 {0}，最新 {1}", version[1], version[2]);
  const arrow = /^不支持的箭头：([^/]+)\/(.+)$/.exec(message);
  if (arrow) return ui("不支持的箭头：{0}/{1}", arrow[1], arrow[2]);
  const link = /^flow\.add：连线引用了不存在的节点 (.+)→(.+)$/.exec(message);
  if (link) return ui("flow.add：连线引用了不存在的节点 {0}→{1}", link[1], link[2]);
  return diagnostic(message);
}

export class ApiError extends Error {
  status: number;
  body: any;
  constructor(status: number, body: any) {
    super(body?.message ? boardError(body.message) : ui("请求失败（{0}）", status));
    this.status = status;
    this.body = body;
  }
}

export async function api(path: string, init?: RequestInit): Promise<any> {
  const res = await fetch(apiUrl(path), {
    ...init,
    headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
  });
  const text = await res.text();
  const body = text ? JSON.parse(text) : null;
  if (!res.ok) throw new ApiError(res.status, body);
  return body;
}

export const listBoards = (query?: string, signal?: AbortSignal) =>
  api("api/boards" + (query ? "?q=" + encodeURIComponent(query) : ""), { signal }).then((r) => r.boards ?? []);
export const getBoard = (id: string) => api(`api/boards/${id}`);
export const createBoard = (title: string, children?: unknown[]) =>
  api("api/boards", { method: "POST", body: JSON.stringify({ title, children }) });
export const saveBoard = (id: string, expectedVersion: number, children: any[], theme?: any, base?: string) => {
  let body = JSON.stringify({ expectedVersion, children, theme });
  if (base && children.some((item) => item?.type === "mind" || item?.type === "mindmap") &&
      new Blob([body]).size >= 64 * 1024) {
    const patch = mindPatch(JSON.parse(base).children, children);
    if (patch) {
      const compact = JSON.stringify({ expectedVersion, mindPatch: patch, theme });
      if (compact.length < body.length) body = compact;
    }
  }
  // On WebKit, pagehide can fire before document.hidden becomes true. Protect
  // small in-flight saves too. Larger boards exceed the 64 KiB keepalive limit.
  return api(`api/boards/${id}`, {
    method: "PUT", body,
    keepalive: new Blob([body]).size < 64 * 1024,
  });
};
export const renameBoard = (id: string, expectedVersion: number, title: string) =>
  api(`api/boards/${id}/rename`, { method: "POST", body: JSON.stringify({ expectedVersion, title }) });
export const deleteBoard = (id: string) => api(`api/boards/${id}`, { method: "DELETE" });
export const postExportResult = (id: string, requestId: string, payload: any) =>
  api(`api/boards/${id}/export/${requestId}`, { method: "POST", body: JSON.stringify(payload) });
