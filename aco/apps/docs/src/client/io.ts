import { ui, documentError } from "./i18n.js";
// 客户端可靠 I/O 工具：剪贴板（execCommand，不行再用 Clipboard API）、文件下载、外链打开、打印。
// 在 PAC 桌面嵌入式 WebContentsView / iframe 环境下，window.open 与直接导航下载常被宿主拦截，统一走这里。

import { printOnDevice } from "@t3tools/pac-app-sdk/browser";
import { readDocumentLink } from "./documentLinks.js";
import { readAnchor } from "../shared/links.js";
import { toast } from "./ui.js";

export function safeFilename(name: string, fallback = ui("未命名文档")): string {
  return String(name ?? "").replace(/[\\/:*?"<>|\r\n]+/g, "_").trim().replace(/^\.+/, "") || fallback;
}

let copying = false;
/** 正在用 execCommand 写入：编辑器自己的 copy 处理要让开。 */
export const isCopying = () => copying;

// 同步写入。http 页面、没有 clipboard-write 授权的 iframe、旧版 WebKit 都只有这条路，
// 而且必须赶在点击的用户激活失效之前，所以先于异步接口尝试。
function execCopy(data: Record<string, string>): boolean {
  const prev = document.activeElement as HTMLElement | null;
  let handled = false;
  const onCopy = (e: ClipboardEvent) => {
    e.stopImmediatePropagation();
    if (!e.clipboardData) return;
    e.preventDefault();
    for (const [type, value] of Object.entries(data)) e.clipboardData.setData(type, value);
    handled = true;
  };
  const host = document.createElement("div");
  host.textContent = data["text/plain"] || " ";
  host.setAttribute("aria-hidden", "true");
  host.style.cssText = "position:fixed;left:-9999px;top:0;opacity:0;white-space:pre;user-select:text;-webkit-user-select:text";
  document.body.appendChild(host);
  const sel = window.getSelection();
  const saved: Range[] = [];
  if (sel) for (let i = 0; i < sel.rangeCount; i++) saved.push(sel.getRangeAt(i).cloneRange());
  let ok = false;
  copying = true;
  // 打开文档后第一下就点菜单：按钮不抢焦点，窗口里的页面还没有焦点，浏览器会拒绝复制。
  if (!document.hasFocus()) {
    host.tabIndex = -1;
    host.focus({ preventScroll: true });
  }
  window.addEventListener("copy", onCopy, true);
  try {
    if (sel) {
      const range = document.createRange();
      range.selectNodeContents(host);
      sel.removeAllRanges();
      sel.addRange(range);
    }
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  } finally {
    copying = false;
    window.removeEventListener("copy", onCopy, true);
    host.remove();
    if (sel) {
      sel.removeAllRanges();
      for (const r of saved) sel.addRange(r);
    }
    prev?.focus?.({ preventScroll: true });
  }
  return handled && ok;
}

export async function copyText(text: string): Promise<boolean> {
  if (execCopy({ "text/plain": text })) return true;
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export async function copyRich(html: string, plainText: string): Promise<boolean> {
  if (execCopy({ "text/html": html, "text/plain": plainText })) return true;
  try {
    await navigator.clipboard.write([
      new ClipboardItem({
        "text/html": new Blob([html], { type: "text/html" }),
        "text/plain": new Blob([plainText], { type: "text/plain" }),
      }),
    ]);
    return true;
  } catch {
    return copyText(plainText);
  }
}

async function pngOf(src: string): Promise<Blob> {
  const res = await fetch(src);
  if (!res.ok) throw new Error("image unavailable");
  const blob = await res.blob();
  if (blob.type === "image/png") return blob;
  const img = new Image();
  const href = URL.createObjectURL(blob);
  try {
    img.src = href;
    await img.decode();
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth || img.width;
    canvas.height = img.naturalHeight || img.height;
    canvas.getContext("2d")!.drawImage(img, 0, 0);
    return await new Promise((resolve, reject) => canvas.toBlob((png) => (png ? resolve(png) : reject(new Error("image unavailable"))), "image/png"));
  } finally {
    URL.revokeObjectURL(href);
  }
}

/** 把图片本身放进剪贴板（微信、聊天窗口只认图片）。要在点击里同步调用：图片内容以 Promise 交给浏览器，不丢用户激活。 */
export async function copyPng(src: string, html: string): Promise<boolean> {
  try {
    await navigator.clipboard.write([
      new ClipboardItem({ "text/html": new Blob([html], { type: "text/html" }), "image/png": pngOf(src) }),
    ]);
    return true;
  } catch {
    return false;
  }
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
  const objUrl = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = objUrl;
  a.download = safeFilename(filename, "download");
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(objUrl), 60_000);
}

function filenameFromHeader(header: string | null): string | null {
  if (!header) return null;
  const star = header.match(/filename\*=(?:UTF-8''|utf-8'')([^;\s]+)/i);
  if (star) {
    try {
      return decodeURIComponent(star[1].replace(/^"|"$/g, ""));
    } catch {}
  }
  const quoted = header.match(/filename="([^"]+)"/i) ?? header.match(/filename=([^;\s]+)/i);
  return quoted ? quoted[1] : null;
}

export function imageExtension(src: string): string {
  const mime = /^data:image\/(png|jpe?g|gif|webp|avif|bmp|svg\+xml)[;,]/i.exec(src)?.[1].toLowerCase();
  if (mime) return "." + (mime === "jpeg" ? "jpg" : mime === "svg+xml" ? "svg" : mime);
  return src.split(/[?#]/, 1)[0].match(/\.(?:png|jpe?g|gif|webp|avif|bmp|svg)$/i)?.[0] ?? ".png";
}

export function downloadAssetUrl(href: string, filename: string): string {
  if (!href || /^(data|blob):/i.test(href)) return href;
  try {
    const u = new URL(href, window.location.href);
    if (u.origin === window.location.origin && u.pathname.includes("/api/assets/")) {
      u.searchParams.set("download", filename);
      return u.toString();
    }
  } catch {}
  return href;
}

export async function downloadUrl(href: string, fallbackFilename: string): Promise<boolean> {
  try {
    const res = await fetch(href, { credentials: "same-origin" });
    if (!res.ok) {
      const body = await res.json().catch(() => null);
      toast(body?.message ? documentError(body.message) : ui("下载失败 ({0})", res.status), "error");
      return false;
    }
    const cdName = filenameFromHeader(res.headers.get("content-disposition"));
    const filename = safeFilename(cdName || fallbackFilename, safeFilename(fallbackFilename, "download"));
    const blob = await res.blob();
    triggerBlobDownload(blob, filename);
    const missing = Number(res.headers.get("x-pac-missing-audio"));
    if (missing > 0) toast(ui("已导出，{0} 处音频只保留链接。请点击链接，选择“添加音频”后再导出。", missing), "error");
    else toast(ui("已开始下载「{0}」", filename));
    return true;
  } catch {
    // 跨域资源无 CORS 头时回退到 DOM <a> 下载
    const a = document.createElement("a");
    a.href = href;
    a.download = safeFilename(fallbackFilename, "download");
    a.target = "_blank";
    a.rel = "noreferrer";
    a.style.display = "none";
    document.body.appendChild(a);
    a.click();
    a.remove();
    toast(ui("已发起下载"));
    return true;
  }
}

export function openExternalUrl(href: string, onInternalDoc?: (id: string, blockId?: string | null) => void): void {
  if (!href) return;
  if (onInternalDoc) {
    const own = readDocumentLink(href);
    if (own) return onInternalDoc(own.id, own.blockId);
    try {
      const parsed = new URL(href, window.location.href);
      if (parsed.origin === window.location.origin) {
        const docId = parsed.searchParams.get("doc");
        if (docId) {
          const blockId = readAnchor(parsed.hash);
          onInternalDoc(docId, blockId);
          return;
        }
      }
    } catch {}
  }
  const w = window.open(href, "_blank", "noopener,noreferrer");
  if (!w) {
    void copyText(href).then((ok) =>
      toast(ok ? ui("当前窗口无法直接打开外链，已复制链接") : ui("无法打开链接"), ok ? "info" : "error"),
    );
  }
}

export function printDoc(asPdf = false): void {
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      const page = document.querySelector(".doc-page");
      if (!page || page.classList.contains("no-print")) {
        toast(ui("当前文档不允许打印或导出"), "error");
        return;
      }
      const title = page.querySelector<HTMLTextAreaElement>("textarea.doc-title")?.value.trim() || ui("未命名文档");
      try {
        if (printOnDevice(page.querySelector<HTMLElement>(".doc-body .ProseMirror"), {
          title,
          name: safeFilename(title),
          mode: asPdf ? "pdf" : "print",
          omit: ".block-handle, .callout-tools, .code-head-right, .fold-toggle, .table-toolbar, .text-toolbar",
          css: `
            h1,h2,h3,h4 { break-after: avoid }
            img,svg,table { max-width:100% }
            table { border-collapse:collapse; width:100%; table-layout:fixed }
            tr,img { break-inside:avoid }
            th,td { padding:5px; border:1px solid #bbb; vertical-align:top }
            pre { white-space:pre-wrap; background:#f4f4f4; padding:10px }
            p { margin:0 0 .75em }
            blockquote { margin-inline:0; border-left:3px solid #ccc; padding-left:12px }
          `,
        })) return;
      } catch {
        toast(ui("无法准备打印内容，请检查图片是否已加载，或缩小文档后重试"), "error");
        return;
      }
      if (asPdf) toast(ui("请在打印窗口中选择「存储为 PDF」"), "info");
      window.focus();
      window.print();
    }),
  );
}
