// 网页：链接卡片（飞书「在文档中插入网页链接」「插入订阅号文章」）和剪存（「使用飞书剪存功能」）。
// 只抓用户自己贴进来的公开网址；拒绝内网 / 本机地址，跟随重定向时逐跳检查，限时限量。

import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { Window } from "happy-dom";
import { generateJSON } from "@tiptap/html";
import { McpToolError } from "@t3tools/pac-app-sdk";

import { sharedExtensions } from "../shared/schema.js";
import { assignBlockIds } from "../shared/markdown.js";

const MAX_BYTES = 3 * 1024 * 1024;
const TIMEOUT_MS = 10_000;
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36 PACDocs/1.0";

const bad = (msg, code = "invalid_args", status = 400) => Object.assign(new McpToolError(msg), { code, status });

function privateAddress(ip) {
  if (isIP(ip) === 4) {
    const [a, b] = ip.split(".").map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const v = ip.toLowerCase();
  if (v.startsWith("::ffff:")) return privateAddress(v.slice(7));
  return v === "::1" || v === "::" || v.startsWith("fc") || v.startsWith("fd") || v.startsWith("fe80") || v.startsWith("ff");
}

async function checkUrl(raw, allowPrivate) {
  let u;
  try {
    u = new URL(String(raw ?? "").trim());
  } catch {
    throw bad("网址格式不对");
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw bad("只支持 http / https 网址");
  if (u.username || u.password) throw bad("网址里不能带账号密码");
  if (!allowPrivate) {
    const host = u.hostname.replace(/^\[|\]$/g, "");
    const addrs = isIP(host) ? [{ address: host }] : await lookup(host, { all: true }).catch(() => []);
    if (!addrs.length) throw bad("找不到这个网站");
    if (addrs.some((a) => privateAddress(a.address))) throw bad("不能访问内网地址", "forbidden", 403);
  }
  return u;
}

// 取网页 HTML：手动跟随重定向（每一跳都重新检查地址），超时 10 秒，最多 3MB。
export async function fetchPage(raw, { allowPrivate = process.env.PAC_DOCS_ALLOW_PRIVATE_FETCH === "1" } = {}) {
  let u = await checkUrl(raw, allowPrivate);
  for (let hop = 0; hop < 5; hop++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    let res;
    try {
      res = await fetch(u, { redirect: "manual", signal: ctrl.signal, headers: { "user-agent": UA, accept: "text/html,application/xhtml+xml" } });
    } catch (e) {
      clearTimeout(timer);
      throw bad(e?.name === "AbortError" ? "网页加载超时" : "打不开这个网页", "fetch_failed", 502);
    }
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      clearTimeout(timer);
      u = await checkUrl(new URL(res.headers.get("location"), u).toString(), allowPrivate);
      continue;
    }
    try {
      if (!res.ok) throw bad(`网页返回 ${res.status}`, "fetch_failed", 502);
      const type = res.headers.get("content-type") ?? "";
      if (type && !/html|xml|text\/plain/i.test(type)) throw bad("这个网址不是网页", "not_html", 415);
      const chunks = [];
      let size = 0;
      for await (const c of res.body) {
        size += c.length;
        if (size > MAX_BYTES) break;
        chunks.push(c);
      }
      const buf = Buffer.concat(chunks);
      const charset = (type.match(/charset=([\w-]+)/i)?.[1] ?? buf.subarray(0, 2048).toString("latin1").match(/<meta[^>]+charset=["']?([\w-]+)/i)?.[1] ?? "utf-8").toLowerCase();
      let html;
      try {
        html = new TextDecoder(charset).decode(buf);
      } catch {
        html = buf.toString("utf8");
      }
      return { url: u.toString(), html };
    } finally {
      clearTimeout(timer);
    }
  }
  throw bad("重定向次数太多", "fetch_failed", 502);
}

const decode = (s) =>
  String(s ?? "")
    .replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (m, e) => {
      const k = e.toLowerCase();
      if (k[0] === "#") return String.fromCodePoint(k[1] === "x" ? parseInt(k.slice(2), 16) : Number(k.slice(1)));
      return { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " }[k] ?? m;
    })
    .replace(/\s+/g, " ")
    .trim();

function meta(html, ...names) {
  for (const n of names) {
    const re = new RegExp(`<meta[^>]+(?:property|name)=["']${n}["'][^>]*>`, "i");
    const tag = html.match(re)?.[0];
    const v = tag?.match(/content=["']([^"']*)["']/i)?.[1];
    if (v) return decode(v);
  }
  return "";
}

const isWechat = (url) => /^https?:\/\/mp\.weixin\.qq\.com\//i.test(url);

// 链接卡片要的信息：标题、摘要、封面、站点名、图标。
export function readCard(url, html) {
  const wx = isWechat(url);
  const jsVar = (name) => decode(html.match(new RegExp(`var ${name}\\s*=\\s*["']([^"']*)["']`))?.[1] ?? "");
  const title = meta(html, "og:title", "twitter:title") || (wx && jsVar("msg_title")) || decode(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]) || new URL(url).hostname;
  const description = meta(html, "og:description", "description", "twitter:description") || (wx && jsVar("msg_desc")) || "";
  let image = meta(html, "og:image", "twitter:image") || (wx && jsVar("msg_cdn_url")) || "";
  const siteName = meta(html, "og:site_name", "application-name") || (wx && (decode(html.match(/id="js_name"[^>]*>([\s\S]*?)</)?.[1]) || jsVar("nickname"))) || new URL(url).hostname;
  let icon = html.match(/<link[^>]+rel=["'][^"']*icon[^"']*["'][^>]*>/i)?.[0]?.match(/href=["']([^"']+)["']/i)?.[1] ?? "/favicon.ico";
  const abs = (v) => {
    try {
      return v ? new URL(v, url).toString() : "";
    } catch {
      return "";
    }
  };
  image = abs(image);
  icon = abs(icon);
  return { url, title: title.slice(0, 200), description: description.slice(0, 300), image, siteName: siteName.slice(0, 80), icon, kind: wx ? "wechat" : "web" };
}

export async function unfurl(raw) {
  const { url, html } = await fetchPage(raw);
  return readCard(url, html);
}

// 剪存：取正文区域，去掉脚本、导航、页脚等，图片和链接换成绝对地址，转成文档结构。
export function extractArticle(url, html) {
  const card = readCard(url, html);
  const win = new Window({
    url,
    settings: { disableJavaScriptEvaluation: true, disableJavaScriptFileLoading: true, disableCSSFileLoading: true, disableIframePageLoading: true, disableComputedStyleRendering: true },
  });
  try {
    const doc = win.document;
    const clean = html.replace(/<script[\s\S]*?<\/script>/gi, "").replace(/<style[\s\S]*?<\/style>/gi, "").replace(/<noscript[\s\S]*?<\/noscript>/gi, "");
    doc.write(clean);
    const root =
      doc.querySelector("#js_content") ??
      doc.querySelector("article") ??
      doc.querySelector("main, [role=main], .post-content, .article-content, .entry-content, #content, .content") ??
      doc.body;
    if (!root) throw bad("网页里没有可剪存的正文");
    root.querySelectorAll("nav, header, footer, aside, form, iframe, button, input, select, textarea, svg, canvas, video, audio, [aria-hidden=true], .comment, .comments, #comments").forEach((el) => el.remove());
    root.querySelectorAll("img").forEach((img) => {
      const src = img.getAttribute("data-src") || img.getAttribute("data-original") || img.getAttribute("src") || "";
      try {
        if (!src || src.startsWith("data:")) return img.remove();
        img.setAttribute("src", new URL(src, url).toString());
      } catch {
        img.remove();
      }
    });
    root.querySelectorAll("a[href]").forEach((a) => {
      try {
        a.setAttribute("href", new URL(a.getAttribute("href"), url).toString());
      } catch {}
    });
    const body = root.innerHTML;
    const json = assignBlockIds(generateJSON(body || "<p></p>", sharedExtensions()));
    if (!json.content?.length) json.content = [{ type: "paragraph" }];
    // 文首标出来源（飞书剪存同样保留原文链接）
    json.content.unshift({
      type: "callout",
      attrs: { emoji: "🔗" },
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "剪存自 " },
            { type: "text", text: card.siteName || new URL(url).hostname, marks: [{ type: "link", attrs: { href: url } }] },
            { type: "text", text: ` · ${new Date().toISOString().slice(0, 10)}` },
          ],
        },
      ],
    });
    return { title: card.title, json: assignBlockIds(json), card };
  } finally {
    win.happyDOM?.abort?.();
    win.close?.();
  }
}

export async function clip(raw) {
  const { url, html } = await fetchPage(raw);
  return extractArticle(url, html);
}
