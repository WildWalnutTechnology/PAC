import { ui } from "./i18n.js";
import { anchorHash, appLinkText, readLink, webLink } from "../shared/links.js";
import { url } from "./api.js";
import { GUEST } from "./guest.js";
import { copyText } from "./io.js";
import { toast } from "./ui.js";

/** 这台电脑的对外地址（PAC 网关给），没有域名时 url 为 null。 */
export interface PublicAddress { url: string | null; state: "none" | "pending" | "error" | "ready" | "unknown"; setupUrl: string | null }

const ENTRY = /^\/pac\/app\/pac\.docs\/$/;
/** 浏览器直接打开的公开页面。路径里没有会话，可以由它得到公网入口。 */
const standalone = typeof window !== "undefined" && window.parent === window && ENTRY.test(location.pathname);
let base: string | null = GUEST && standalone ? location.origin + location.pathname + "~guest/" : null;

export async function publicAddress(): Promise<PublicAddress> {
  const res = await fetch(url("api/share/guest-url"), { cache: "no-store", signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new Error(String(res.status));
  const address = (await res.json()) as PublicAddress;
  base = address.url && address.state === "ready" ? address.url : null;
  return address;
}
// 复制要在点击当下完成，先把地址取好。域名很少变化，回到窗口时再核对。
if (!GUEST && typeof window !== "undefined") {
  const refresh = () => void publicAddress().catch(() => {});
  refresh();
  window.addEventListener("focus", refresh);
}

/** 能在浏览器打开的链接。没有域名时为 null，绝不用当前窗口的地址代替。 */
export function browserLink(id: string, blockId?: string | null): string | null {
  return base ? webLink(base, id, blockId) : null;
}

export function readDocumentLink(text: string) {
  return readLink(text, [base]);
}

export async function copyDocumentLink(id: string, title: string, blockId?: string | null) {
  const link = browserLink(id, blockId);
  const ok = await copyText(link ?? appLinkText(id, title, blockId));
  if (!ok) return toast(ui("复制失败"), "error");
  toast(link ? ui("链接已复制") : ui("已复制 PAC 内链接，发到 PAC 对话里可以点开"));
}

/** 公开入口打开了没公开的文档时，去 PAC 网页版用自己的账号打开。只在浏览器直接打开的页面里有。 */
export async function memberEntry(id: string, blockId?: string | null): Promise<string | null> {
  if (!standalone) return null;
  const res = await fetch("/.well-known/t3/environment", { credentials: "omit", signal: AbortSignal.timeout(10000) });
  const environmentId = res.ok ? ((await res.json()) as { environmentId?: unknown }).environmentId : null;
  if (typeof environmentId !== "string" || !environmentId) return null;
  return "/pac/app/pac.docs?" + new URLSearchParams({ environmentId, title: "PAC Docs", target: id + anchorHash(blockId) });
}
