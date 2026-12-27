// 表格内位置只保存工作表 ID 与地址。跨工作簿仅使用 PAC 位置标识，绝不保存宿主的会话路径。
import { formatRange, formulaTokens, quoteSheetName } from "./formula.js";
import { parseSelectionAddress } from "./addresses.js";
import { findName, validRangeName } from "./namedRanges.js";

const id = (value) => /^[a-zA-Z0-9_-]{1,128}$/.test(value);
const address = /^[A-Z]{1,3}[1-9]\d{0,6}(?::[A-Z]{1,3}[1-9]\d{0,6})?$/;

export function externalLink(link) {
  if (typeof link !== "string" || link.length > 8192 || /[\x00-\x1f\x7f]/.test(link) ||
      !/^(?:https?:\/\/|mailto:)/i.test(link)) return null;
  try {
    const url = new URL(link);
    if (url.protocol === "mailto:" ? !url.pathname : !url.hostname || url.username || url.password) return null;
    return link;
  } catch {
    return null;
  }
}

// 只在普通输入和完整粘贴中识别链接，纯文本、选择性粘贴及显式文本标记保持原样。
export function inputLink(value) {
  if (typeof value !== "string" || value.length > 8192) return;
  if (value.startsWith("pac.sheets?")) return linkPosition(value) ? value : undefined;
  if (/^(?:https?:\/\/|www\.)\S+$/i.test(value)) return externalLink(/^www\./i.test(value) ? "https://" + value : value) ?? undefined;
}

export function cellLink(sheet, range) {
  const params = new URLSearchParams({ sheet });
  if (range) params.set("range", range);
  return "#" + params;
}

export function nameLink(item) {
  const params = new URLSearchParams({ name: item.name });
  if (item.scope) params.set("scope", item.scope);
  return "#" + params;
}

// 也接受早期 ?target=... 位置和从 PAC 文件窗口复制的 pac.sheets?target=...。
export function linkPosition(input) {
  if (typeof input !== "string" || input.length > 1024) return null;
  const local = input[0] === "#";
  if (!local && !input.startsWith("?") && !input.startsWith("pac.sheets?")) return null;
  const params = new URLSearchParams(input.slice(local ? 1 : input.indexOf("?") + 1));
  const target = params.get("target");
  if (local ? target != null : !target || !id(target)) return null;
  const position = {};
  for (const [key, item] of params) {
    if (params.getAll(key).length !== 1) return null;
    if (key === "target") continue;
    if (key === "range") {
      if (!address.test(item)) return null;
    } else if (local && key === "name") {
      if (!validRangeName(item)) return null;
    } else if (!(["sheet", "comment", "view", "version"].includes(key) || (local && key === "scope")) || !id(item)) return null;
    position[key] = item;
  }
  if (local && position.name) {
    if (position.sheet || position.range || position.view || position.comment || position.version) return null;
  } else if (position.scope || (local && !position.sheet) ||
      (!position.sheet && (position.comment || position.range || position.view))) return null;
  return { target, position };
}

export function localDestination(doc, link) {
  const ref = linkPosition(link);
  if (!ref || (ref.target && ref.target !== doc.id)) return null;
  const p = ref.position;
  if (p.name) {
    const scope = p.scope && doc.sheets.find((s) => s.id === p.scope);
    if (p.scope && !scope) return null;
    const entry = findName(doc.sheets, p.scope ?? "", (scope ? quoteSheetName(scope.name) + "!" : "") + p.name);
    if (!entry || entry.item.hidden || entry.item.scope !== p.scope || scope?.hidden ||
        !parseSelectionAddress(entry.item.range, entry.sheet)) return null;
    return { sheet: entry.sheet, range: entry.item.range, named: entry.item };
  }
  const sheet = doc.sheets.find((s) => s.id === p.sheet);
  if (!sheet || (p.range && !parseSelectionAddress(p.range, sheet))) return null;
  return { sheet, range: p.range };
}

export function remapCellLinks(doc, sheet, change) {
  const original = sheet.styles;
  for (const [cell, style] of Object.entries(original)) {
    const link = style?.link;
    if (!link || typeof link !== "string" || !link.includes("range=")) continue;
    const ref = linkPosition(link);
    if (!ref?.position.range || ref.position.comment || ref.position.version || ref.position.view ||
        (ref.target && ref.target !== doc.id)) continue;
    const dest = localDestination(doc, link);
    if (!dest) continue;
    const formula = "=" + quoteSheetName(dest.sheet.name) + "!" + dest.range;
    const next = change(formula, sheet);
    if (next === formula) continue;
    const tokens = formulaTokens(next.slice(1));
    const bounds = tokens.length === 1 && tokens[0].type === "ref" &&
      parseSelectionAddress(tokens[0].text.slice(tokens[0].sheetText.length), dest.sheet);
    if (sheet.styles === original) sheet.styles = { ...original };
    sheet.styles[cell] = { ...style, link: bounds ? cellLink(dest.sheet.id, formatRange(bounds)) : "#REF!" };
  }
}

export function fromOfficeLocation(sheets, sheet, value, ods = false) {
  if (typeof value !== "string" || !value || value.length > 1024 || /[\x00-\x1f]/.test(value)) return;
  const text = value.replace(/^#/, "");
  const index = text.lastIndexOf(ods ? "." : "!");
  let source = sheet;
  if (index >= 0) {
    let name = text.slice(0, index).replace(/^\$/, "");
    if (name.startsWith("'") && name.endsWith("'")) name = name.slice(1, -1).replaceAll("''", "'");
    source = sheets.find((s) => s.name.toLowerCase() === name.toLowerCase());
  }
  const tail = text.slice(index + 1);
  const b = source && tail !== "全选" && parseSelectionAddress(tail, source);
  if (b) return cellLink(source.id, formatRange(b));
  const match = findName(sheets, sheet.id, text);
  if (match && !match.item.hidden) return nameLink(match.item);
}
