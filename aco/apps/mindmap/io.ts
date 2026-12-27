import { ui } from "./i18n.js";
import { safeLink } from "./attributes.js";
import { annotate, child, branchMime, decodeBranch, encodeBranch, label, outline, type Topic } from "./model.ts";

export function safeFilename(name: string, fallback = ui("思维导图")) {
  return name.replace(/[\\/:*?"<>|\r\n]+/g, "_").trim().replace(/^\.+/, "").slice(0, 80) || fallback;
}
export function triggerBlobDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

// Copy through the browser's synchronous event for embedded and non-HTTPS windows.
export async function writeClipboard(data: Record<string, string>) {
  let copied = false;
  const capture = (event: ClipboardEvent) => {
    if (!event.clipboardData) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    for (const [mime, value] of Object.entries(data)) event.clipboardData.setData(mime, value);
    copied = true;
  };
  window.addEventListener("copy", capture, true);
  try {
    if (document.execCommand("copy") && copied) return true;
  } catch { /* try the async clipboard */ }
  finally { window.removeEventListener("copy", capture, true); }
  try {
    const plain = data["text/plain"];
    if (data["text/html"]) {
      await navigator.clipboard.write([new ClipboardItem({
        "text/plain": new Blob([plain], { type: "text/plain" }),
        "text/html": new Blob([data["text/html"]], { type: "text/html" }),
      })]);
    } else await navigator.clipboard.writeText(plain);
    return true;
  } catch { return false; }
}

export function branchData(item: Topic | Topic[], list: boolean) {
  const text = Array.isArray(item) ? item.map((n) => outline(n)).join("\n") : outline(item);
  const raw = encodeBranch(item);
  // navigator.clipboard.read() omits our custom MIME type. Keep outline notes
  // in HTML too, but let document editors paste ordinary indented paragraphs.
  const html = document.createElement(list ? "div" : "pre");
  if (list) {
    html.dataset.pacOutline = raw;
    html.style.whiteSpace = "pre-wrap";
    for (const line of text.split("\n")) html.appendChild(document.createElement("p")).textContent = line;
  } else {
    html.dataset.pacMind = raw;
    html.textContent = text;
  }
  return { "text/plain": text, [branchMime]: raw, "text/html": html.outerHTML };
}

export function readBranch(data: DataTransfer) {
  const text = data.getData("text/plain");
  const html = data.getData("text/html");
  const template = document.createElement("template");
  if (html.length < 8 * 1024 * 1024 && /data-pac-(?:mind|outline)=|<a\s/i.test(html)) template.innerHTML = html;
  const embedded = template.content.querySelector("pre[data-pac-mind]")?.getAttribute("data-pac-mind");
  const list = template.content.querySelector("div[data-pac-outline]")?.getAttribute("data-pac-outline");
  let raw = data.getData(branchMime) || embedded || list || "";
  const anchor = template.content.querySelector("a[href]");
  const link = !raw && anchor && anchor.textContent === text && text.trim() && !text.includes("\n")
    ? safeLink(anchor.getAttribute("href")) : undefined;
  if (link) raw = encodeBranch(annotate(child(text), { link }));
  return { text, raw, map: !!embedded, link };
}

export function pastedMap(data: DataTransfer) {
  const { text, raw, map } = readBranch(data);
  const branch = map && decodeBranch(raw, text, true);
  return branch && label(branch).trim() ? branch : null;
}
