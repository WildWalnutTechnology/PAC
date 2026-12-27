import { ui } from "./i18n.js";
import { layouts, limits, themes, type Topic } from "./model.ts";

export type ImportSheet = { name: string; root: Topic; warnings?: string[] };

// Blob.text() replaces undecodable bytes with U+FFFD. Detect the encoding
// before parsing so a formally valid tree never hides corrupted titles.
export function decodeText(bytes: Uint8Array, xml = false): { text: string; warning?: string } {
  const [a, b, c, d] = bytes;
  let encoding: string | undefined;
  if (a === 0xef && b === 0xbb && c === 0xbf) encoding = "utf-8";
  else if ((a === 0xff && b === 0xfe) || (xml && a === 60 && b === 0 && c === 63 && d === 0)) encoding = "utf-16le";
  else if ((a === 0xfe && b === 0xff) || (xml && a === 0 && b === 60 && c === 0 && d === 63)) encoding = "utf-16be";
  else if (xml) {
    const header = String.fromCharCode(...bytes.subarray(0, 512));
    encoding = /^\s*<\?xml\s+[^?>]*?\bencoding\s*=\s*["']([a-z0-9._-]{1,40})["']/i.exec(header)?.[1];
  }
  let text: string, warning: string | undefined;
  try {
    text = new TextDecoder(encoding ?? "utf-8", { fatal: true }).decode(bytes);
  } catch {
    if (encoding) throw new Error(ui("无法按 {0} 读取文件，请转为 UTF-8 后重试", encoding));
    // Old Chinese outlines are often saved without a declaration. Only
    // suggest this fallback for actual CJK text and warn before committing.
    try {
      text = new TextDecoder("gb18030", { fatal: true }).decode(bytes);
      if (!/\p{Script=Han}/u.test(text)) throw new Error();
    } catch {
      throw new Error(ui("无法识别文字编码，请将文件转为 UTF-8 后重试"));
    }
    warning = ui("文件未标明编码，已按 GB18030 读取，请先核对中文");
  }
  if (/[\u0000-\u0008\u000b\u000e-\u001f]/.test(text)) throw new Error(ui("文件含有非文本数据，请检查文件格式或转为 UTF-8"));
  return { text, warning };
}

export function parseXml(source: string, parser: DOMParser, format: "FreeMind" | "OPML" | "XMind", maxBytes = limits.file) {
  if (source.length > maxBytes || (source.length > maxBytes / 3 && new TextEncoder().encode(source).length > maxBytes)) {
    throw new Error(ui("文件内容过大，无法完整导入"));
  }
  if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(source)) throw new Error(ui("不支持带 DTD 或实体定义的文件"));
  const doc = parser.parseFromString(source, "application/xml");
  if (!doc.documentElement || doc.getElementsByTagName("parsererror").length) {
    throw new Error(ui("无效的 {0} 文件，请检查 XML 内容是否完整", format));
  }
  return doc.documentElement;
}

export function named(element: Element | undefined, name: string): Element[] {
  return element ? Array.from(element.children).filter((c) => c.localName === name) : [];
}

export function elementText(element: Element | undefined, name: string) {
  return named(element, name)[0]?.textContent ?? "";
}

export function checkLengths(title: string, description: string) {
  if (title.length > limits.title || description.length > limits.description) {
    throw new Error(ui("主题或描述过长，无法完整导入"));
  }
}

// Only read whitelisted display properties from an extension. IDs, permissions,
// people, document references and rendering attributes never come from a file.
export function displayStyle(value: unknown, count: number): Partial<Topic> {
  if (!value || typeof value !== "object") return {};
  const meta = value as Record<string, unknown>;
  const style: Partial<Topic> = {};
  if (typeof meta.layout === "string" && Object.hasOwn(layouts, meta.layout)) style.layout = meta.layout as Topic["layout"];
  if (typeof meta.theme === "string" && Object.hasOwn(themes, meta.theme)) style.pacTheme = meta.theme as Topic["pacTheme"];
  if (meta.shape === "round" || meta.shape === "line" || meta.shape === "pill") style.pacShape = meta.shape;
  if (meta.line === "bight" || meta.line === "polyline") style.branchShape = meta.line;
  if (typeof meta.right === "number" && Number.isInteger(meta.right) && meta.right >= 0 && meta.right <= count) {
    style.rightNodeCount = meta.right;
  }
  return style;
}
