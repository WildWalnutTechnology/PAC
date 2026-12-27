import { parseInput } from "./format.js";
import { MAX_COLS } from "./gridLimits.js";

export const ENCODINGS = {
  "utf-8": "UTF-8",
  gb18030: "GB18030（兼容 GBK）",
  big5: "Big5（繁体中文）",
  "utf-16le": "UTF-16 LE",
  "utf-16be": "UTF-16 BE",
  shift_jis: "Shift JIS",
  "windows-1252": "Windows-1252",
};
export const SEPARATORS = { comma: ",", tab: "\t", semicolon: ";", pipe: "|", space: " " };

export function parseImportOptions(value = {}) {
  const bad = () => { throw new RangeError("文件导入设置无效，请重新选择"); };
  if (value == null || typeof value !== "object" || Array.isArray(value)) bad();
  const { encoding = "auto", separator = "auto", text = false, columns = [] } = value;
  if (typeof encoding !== "string" || (encoding !== "auto" && !Object.hasOwn(ENCODINGS, encoding))) bad();
  if (typeof separator !== "string" || (separator !== "auto" && !Object.hasOwn(SEPARATORS, separator))) bad();
  if (typeof text !== "boolean" || !Array.isArray(columns) || columns.length > MAX_COLS ||
      columns.some((n) => !Number.isInteger(n) || n < 0 || n >= MAX_COLS)) bad();
  return { encoding, separator, text, columns };
}

function markedEncoding(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return "utf-16le";
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return "utf-16be";
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return "utf-8";
  // 无 BOM 的 UTF-16 表格仍有成对的分隔符或换行字节。
  const end = Math.min(4096, bytes.length - 1);
  let le = 0, be = 0;
  for (let i = 0; i < end; i += 2) {
    if (bytes[i + 1] === 0 && bytes[i]) le++;
    if (bytes[i] === 0 && bytes[i + 1]) be++;
  }
  if (le >= 2 && le > be * 3) return "utf-16le";
  if (be >= 2 && be > le * 3) return "utf-16be";
}

export function decodeText(bytes, selected = "auto", clipped = false) {
  const fixed = selected === "auto" ? markedEncoding(bytes) : selected;
  for (const encoding of fixed ? [fixed] : ["utf-8", "gb18030"]) {
    let text;
    try { text = new TextDecoder(encoding, { fatal: true }).decode(bytes, { stream: clipped }); }
    catch { continue; }
    if (text.includes("\0")) throw new RangeError("文件含有二进制内容，请检查文件格式或编码");
    return { encoding, text };
  }
  throw new RangeError("文件无法按当前编码读取，请切换编码后重试");
}

export function csvFieldValue(field, text = false) {
  if (text) return { value: field, nf: "@" };
  // CSV 中的单引号与前后空格都是原始数据。带前导零的编号、长数字和非有限数值避免被四舍五入。
  if (field[0] === "'" || field[0] === "=" || field !== field.trim() || /^[+-]?0\d+$/.test(field) ||
      (/^[+\-¥￥$€£\d.]/.test(field) && field.replace(/\D/g, "").length > 15 && !/\d[-/]\d/.test(field))) {
    return { value: field };
  }
  const parsed = parseInput(field);
  return typeof parsed.value === "number" && !Number.isFinite(parsed.value) ? { value: field } : parsed;
}
