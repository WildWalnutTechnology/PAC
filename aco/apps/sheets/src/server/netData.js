import { DOMParser } from "@xmldom/xmldom";
import { parse as htmlDocument, serialize } from "parse5";
import xpath from "xpath";
import { csvLayout, csvRows } from "../shared/parseCsv.js";
import { decodeText } from "../shared/textImport.js";
import { MAX_COLS, MAX_ROWS } from "../shared/gridLimits.js";

const MAX_CELLS = 250000;

function checkArea(rows, width) {
  if (rows > MAX_ROWS || width > MAX_COLS || rows * width > MAX_CELLS) throw new RangeError("#N/A");
}

function decode(bytes, type) {
  const sample = Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(bytes.byteLength, 1024)).toString("latin1");
  const charset = /charset\s*=\s*["']?([\w-]+)/i.exec(type)?.[1] ??
    /<\?xml[^>]*\bencoding\s*=\s*["']([\w-]+)/i.exec(sample)?.[1] ??
    /<meta[^>]*\bcharset\s*=\s*["']?([\w-]+)/i.exec(sample)?.[1];
  if (charset) {
    try { return new TextDecoder(charset, { fatal: true }).decode(bytes); }
    catch { /* 文件头可能标错，按表格导入时使用的编码顺序重试 */ }
  }
  return decodeText(bytes).text;
}

// 仅识别当前区域的数字。保持前导零、长编号和类似公式的文字不变。
function numbers(locale) {
  const code = locale ? String(locale).trim().replaceAll("_", "-") : "zh-CN";
  let parts;
  try { parts = new Intl.NumberFormat(code).formatToParts(12345.6); }
  catch { throw new Error("#VALUE!"); }
  const group = parts.find((p) => p.type === "group")?.value;
  const decimal = parts.find((p) => p.type === "decimal")?.value ?? ".";
  return (raw) => {
    let value = raw.trim();
    if (!value || !/^[+\-\d.,]/.test(value)) return raw;
    if (group && value.includes(group)) {
      const chunks = value.split(decimal)[0].split(group);
      if (value.slice(value.indexOf(decimal) + 1).includes(group) && value.includes(decimal)) return raw;
      if (chunks.length < 2 || !/^[+-]?\d{1,3}$/.test(chunks[0]) || !chunks.slice(1).every((s) => /^\d{3}$/.test(s))) return raw;
      value = value.replaceAll(group, "");
    }
    if (decimal !== ".") {
      if (value.includes(".")) return raw;
      value = value.replace(decimal, ".");
    }
    if (/^[+-]?0\d/.test(value) || !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(value) ||
        value.split(/[eE]/)[0].replace(/\D/g, "").length > 15 || !Number.isFinite(Number(value))) return raw;
    return Number(value);
  };
}

function importData(text, type, tsv, separator, locale) {
  const delimiter = separator == null || separator === "" ?
    tsv || /tab-separated-values/i.test(type) ? "\t" : undefined :
    separator === "\\t" ? "\t" : String(separator);
  if (delimiter && (delimiter.length !== 1 || /["\r\n\0]/.test(delimiter))) return "#VALUE!";
  const layout = csvLayout(text, delimiter);
  const number = numbers(locale);
  const rows = [];
  let width = 0;
  for (const row of csvRows(layout.text, layout.delimiter, MAX_COLS, true)) {
    width = Math.max(width, row.length);
    checkArea(rows.length + 1, width);
    rows.push(row.map(number));
  }
  return rows;
}

const parse = (text, html = false) => new DOMParser({ onError() {} }).parseFromString(text, html ? "text/html" : "text/xml");
const tag = (n) => (n.localName ?? n.nodeName ?? "").toLowerCase();
const textOf = (n) => String(n?.textContent ?? n?.nodeValue ?? "").replace(/\s+/g, " ").trim();
const children = (node, ...names) => Array.from(node.childNodes ?? []).filter((child) => names.includes(tag(child)));

function byTag(node, ...names) {
  const out = [];
  const all = node.getElementsByTagName("*");
  const length = all.length;
  for (let i = 0; i < length; i++) if (names.includes(tag(all[i]))) out.push(all[i]);
  return out;
}

// HTML 可合法省略 td、li 等的结束标签。按浏览器的树顺序遍历，嵌套列表、表格独立编号。
function* htmlNodes(node, skipNested = false) {
  const stack = [node];
  while (stack.length) {
    const next = stack.pop();
    if (skipNested && ["table", "ul", "ol", "script", "style", "template"].includes(next.nodeName)) continue;
    yield next;
    const list = next.childNodes;
    if (list) for (let i = list.length - 1; i >= 0; i--) stack.push(list[i]);
  }
}

function cellText(node) {
  const parts = [];
  for (const child of htmlNodes(node, true)) {
    if (child.nodeName === "#text") parts.push(child.value);
    if (["br", "p", "div"].includes(child.nodeName)) parts.push(" ");
  }
  return parts.join("").replace(/\s+/g, " ").trim();
}

function importHtml(text, query, index, locale) {
  const k = Number(index) - 1;
  if (!Number.isSafeInteger(k) || k < 0) return "#VALUE!";
  const kind = String(query).trim().toLowerCase();
  if (kind !== "list" && kind !== "table") return "#VALUE!";
  const tags = kind === "list" ? ["ul", "ol"] : ["table"];
  let table, position = 0;
  for (const node of htmlNodes(htmlDocument(text))) {
    if (tags.includes(node.nodeName) && position++ === k) {
      table = node;
      break;
    }
  }
  if (!table) return "#N/A";
  if (kind === "list") {
    return children(table, "li").map((li) => [cellText(li)]);
  }
  const rows = children(table, "thead", "tbody", "tfoot", "tr").flatMap((part) =>
    tag(part) === "tr" ? [part] : children(part, "tr"));
  const number = numbers(locale);
  const result = [];
  const occupied = [];
  let width = 0;
  for (const [r, tr] of rows.entries()) {
    let c = 0;
    const line = [];
    for (const cell of children(tr, "td", "th")) {
      const span = (name) => Math.max(1, Math.floor(Number(cell.attrs.find((a) => a.name === name)?.value) || 1));
      const w = span("colspan"), h = span("rowspan");
      while (occupied[c] > r) c++;
      width = Math.max(width, c + w);
      checkArea(rows.length, width);
      line[c] = number(cellText(cell));
      if (h > 1) for (let j = c; j < c + w; j++) occupied[j] = r + h;
      c += w;
    }
    result.push(line);
  }
  return result.map((row) => Array.from({ length: width }, (_, i) => row[i] ?? ""));
}

const feedHeaders = { title: "Title", author: "Author", url: "URL", date: "Date Created", summary: "Summary", description: "Description" };
function importFeed(text, query, headers, count) {
  const doc = parse(text);
  const q = /^(items|feed)(?:\s+(\w+))?$/.exec(String(query ?? "items").toLowerCase().trim() || "items");
  if (!q) return "#VALUE!";
  const feed = q[1] === "feed";
  const all = feed ? ["title", "description", "author", "url"] : ["title", "author", "url", "date", "summary"];
  if (q[2] && !all.includes(q[2])) return "#VALUE!";
  const fields = q[2] ? [q[2]] : all;
  const items = feed ? byTag(doc, "channel", "feed").slice(0, 1) : byTag(doc, "item", "entry");
  if (!feed && count != null && (!Number.isSafeInteger(Number(count)) || Number(count) < 1)) return "#VALUE!";
  const selected = feed || count == null ? items : items.slice(0, Number(count));
  checkArea(selected.length, fields.length);
  const rows = selected.map((item) => {
    // 只读取当前条目的直接子节点，不把首条新闻的标题当作频道名。
    const pick = (...names) => {
      for (const name of names) {
        const e = children(item, name)[0];
        if (e) return textOf(name === "author" ? children(e, "name")[0] ?? e : e);
      }
      return "";
    };
    return fields.map((field) => {
      if (field === "url") {
        const links = children(item, "link");
        const link = links.find((n) => !n.getAttribute("rel") || n.getAttribute("rel") === "alternate") ?? links[0];
        return link?.getAttribute("href") || textOf(link);
      }
      if (field === "author") return pick("author", "creator", "managingeditor");
      if (field === "date") return pick("pubdate", "published", "updated", "date");
      if (field === "description") return pick("description", "subtitle");
      if (field === "summary") return pick("description", "summary", "content");
      return pick("title");
    });
  });
  if (rows.length && (headers === true || String(headers).toUpperCase() === "TRUE")) rows.unshift(fields.map((f) => feedHeaders[f]));
  return rows;
}

function importXml(text, type, query, locale) {
  const html = /html/i.test(type) || (!/xml/i.test(type) && /^\s*(?:<!doctype\s+html|<html\b)/i.test(text));
  const doc = parse(html ? serialize(htmlDocument(text)) : text, html);
  let nodes;
  try {
    const namespaces = Object.create(null);
    for (const attr of Array.from(doc.documentElement.attributes)) {
      if (attr.name.startsWith("xmlns:")) namespaces[attr.localName] = attr.value;
    }
    if (html) {
      const result = xpath.parse(String(query)).evaluate({ node: doc, isHtml: true });
      nodes = result instanceof xpath.XNodeSet ? result.toArray() :
        result instanceof xpath.XBoolean ? result.booleanValue() :
        result instanceof xpath.XNumber ? result.numberValue() : result.stringValue();
    } else {
      nodes = xpath.useNamespaces(namespaces)(String(query), doc);
    }
  } catch {
    return "#VALUE!";
  }
  if (!Array.isArray(nodes)) return typeof nodes === "number" && !Number.isFinite(nodes) ? "#VALUE!" : [[nodes]];
  checkArea(nodes.length, 1);
  const number = locale ? numbers(locale) : null;
  return nodes.map((node) => {
    const value = typeof node === "object" ? textOf(node) : node;
    return [typeof value === "string" && number ? number(value) : value];
  });
}

export function parseNetworkTable({ bytes, type, tsv }, fn, args) {
  try {
    const text = decode(bytes, type);
    let rows;
    switch (fn) {
      case "IMPORTDATA":
        rows = importData(text, type, tsv, args[1], args[2]);
        break;
      case "IMPORTFEED":
        rows = importFeed(text, args[1], args[2], args[3]);
        break;
      case "IMPORTHTML":
        rows = importHtml(text, args[1], args[2], args[3]);
        break;
      case "IMPORTXML":
        rows = importXml(text, type, args[1], args[2]);
        break;
      default:
        return "#NAME?";
    }
    if (typeof rows === "string") return rows;
    const width = rows.reduce((n, row) => Math.max(n, row.length), 0);
    if (!rows.length || !width) return "#N/A";
    checkArea(rows.length, width);
    return rows;
  } catch (e) {
    return e.message === "#VALUE!" ? "#VALUE!" : "#N/A";
  }
}
