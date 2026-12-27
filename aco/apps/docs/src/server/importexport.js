// 导入（docx→mammoth→html→PM JSON）和导出（PM→docx）。
// docx 里解不出来的东西一律降级成段落，绝不抛错。

import { createHash } from "node:crypto";
import { writeFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { prepareAudio } from "./docxAudio.js";
import imageSize from "buffer-image-size";
import mammoth from "mammoth";
import { generateJSON } from "@tiptap/html";
import {
  Document, Packer, Paragraph, TextRun, HeadingLevel, AlignmentType,
  Table, TableRow, TableCell, WidthType, BorderStyle, ImageRun, ExternalHyperlink,
  ShadingType, convertInchesToTwip,
} from "docx";

import { cleanNote } from "@t3tools/pac-mindmap/attributes";
import { mindRoot, topicText } from "../shared/mindnotes.js";
import { sharedExtensions } from "../shared/schema.js";
import { assignBlockIds, withoutTextSuggestions } from "../shared/markdown.js";
import { isWidgets3, widgets3ToDocx } from "./docxWidgets3.js";
import { sheetToDocx, resolveSheetRefs } from "./docxSheet.js";

// docx → PM JSON；内嵌图片写进 assets 目录，src 换成 api/assets/<sha>.<ext>
export async function importDocx(base64, assetsDir) {
  const buf = Buffer.from(String(base64), "base64");
  const saved = [];
  const { value: html } = await mammoth.convertToHtml(
    { buffer: buf },
    {
      convertImage: mammoth.images.imgElement(async (image) => {
        try {
          const data = await image.read("base64");
          const contentType = image.contentType ?? "image/png";
          const ext =
            { "image/png": ".png", "image/jpeg": ".jpg", "image/gif": ".gif", "image/webp": ".webp" }[
              contentType
            ] ?? ".png";
          const name = `${createHash("sha256").update(data, "base64").digest("hex").slice(0, 32)}${ext}`;
          await writeFile(join(assetsDir, name), Buffer.from(data, "base64"));
          saved.push(name);
          return { src: `api/assets/${name}` };
        } catch {
          return { src: "" };
        }
      }),
    },
  );
  try {
    return assignBlockIds(generateJSON(html, sharedExtensions()));
  } catch {
    // 整个 HTML 解析失败时退成纯文本段落
    const text = html.replace(/<[^>]*>/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
    return assignBlockIds(
      generateJSON(`<p>${text.split(/\n{2,}/).map((p) => escapeHtml(p)).join("</p><p>")}</p>`, sharedExtensions()),
    );
  }
}

const escapeHtml = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const jsonText = (n) => (typeof n?.textContent === "string" ? n.textContent : n?.text ?? (n?.content ?? []).map(jsonText).join(""));

// ---------------- 导出 docx ----------------

const COLOR = (v) => (v && /^#?[0-9a-fA-F]{6}$/.test(v) ? v.replace("#", "") : undefined);

const ALIGN = {
  center: AlignmentType.CENTER,
  right: AlignmentType.RIGHT,
  justify: AlignmentType.JUSTIFIED,
};

function textRuns(node, out = []) {
  for (const child of node.content ?? []) {
    if (child.type === "text") {
      const marks = child.marks ?? [];
      const get = (t) => marks.find((m) => m.type === t)?.attrs;
      const link = get("link");
      const run = new TextRun({
        text: child.text ?? "",
        bold: marks.some((m) => m.type === "bold"),
        italics: marks.some((m) => m.type === "italic"),
        underline: marks.some((m) => m.type === "underline") ? {} : undefined,
        strike: marks.some((m) => m.type === "strike"),
        font: marks.some((m) => m.type === "code") ? "Consolas" : undefined,
        color: link ? "1456F0" : COLOR(get("textStyle")?.color),
        shading: get("highlight")?.color
          ? { type: ShadingType.CLEAR, fill: COLOR(get("highlight").color) ?? "FFF3B0" }
          : undefined,
      });
      if (child.audioRun) {
        out.push(child.audioRun, run);
        continue;
      }
      const href = link?.href;
      const clickable = typeof href === "string" && /^(?:https?:\/\/|pac-app:pac\.files\?target=)/i.test(href);
      out.push(clickable ? new ExternalHyperlink({ link: href, children: [run] }) : run);
    } else if (child.type === "docMention") {
      out.push(new TextRun({ text: `📄 ${child.attrs?.title ?? child.attrs?.id ?? ""}`, color: "1456F0" }));
    } else if (child.type === "mathInline") {
      out.push(new TextRun({ text: child.attrs?.latex ?? "", font: "Cambria Math" }));
    } else if (child.type === "dateChip") {
      out.push(new TextRun({ text: child.attrs?.date ?? "", color: "1456F0" }));
    } else if (child.type === "userMention") {
      out.push(new TextRun({ text: `@${child.attrs?.label ?? ""}`, color: "1456F0" }));
    } else if (child.type === "hardBreak") {
      out.push(new TextRun({ text: "", break: 1 }));
    } else {
      textRuns(child, out);
    }
  }
  return out;
}

async function wordImage(src, assetsDir) {
  if (typeof src !== "string") return null;
  const asset = src.match(/(?:^|\/)api\/assets\/([a-f0-9]{32}\.[a-z0-9]{1,8})(?:[?#]|$)/);
  const inline = src.match(/^data:image\/(?:png|jpe?g|gif);base64,/i);
  try {
    const data = inline
      ? Buffer.from(src.slice(inline[0].length), "base64")
      : asset ? await readFile(join(assetsDir, asset[1])) : null;
    if (!data) return null;
    const { type, width, height } = imageSize(data);
    if (!["png", "jpg", "gif"].includes(type) || !width || !height) return null;
    const scale = Math.min(1, 540 / width, 720 / height);
    return new ImageRun({
      data, type,
      transformation: { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) },
    });
  } catch {
    return null;
  }
}

// A readable, editable outline keeps collapsed descendants in a portable Word export.
async function mindnoteToDocx(root, assetsDir, depth) {
  const result = [];
  async function visit(item, level) {
    const note = cleanNote(item.pacNote) ?? {};
    const indent = { left: convertInchesToTwip(.22 * Math.min(depth + level, 12)) };
    const prefix = (note.done ? "☑ " : level ? "• " : "") + (note.icon ? note.icon + " " : "");
    const title = new TextRun({
      text: prefix + topicText(item), bold: !level || note.bold, italics: note.italic, strike: note.done,
      underline: note.underline ? {} : undefined, color: note.color?.slice(1),
      size: note.size ? note.size * 2 : level ? 22 : 28,
    });
    result.push(new Paragraph({ indent, children: [note.link ? new ExternalHyperlink({ link: note.link, children: [title] }) : title] }));
    for (const text of note.description?.split("\n") ?? []) {
      result.push(new Paragraph({ indent, children: [new TextRun({ text, size: 20, color: "65718A" })] }));
    }
    if (note.picture) {
      const image = await wordImage(note.picture.src, assetsDir);
      if (image) result.push(new Paragraph({ indent, children: [image] }));
    }
    for (const child of item.children) await visit(child, level + 1);
  }
  await visit(root, 0);
  return result;
}

async function blockToDocx(node, assetsDir, depth = 0, doc = null) {
  if (node.type === "boardBlock") {
    const root = mindRoot(node.attrs);
    if (root) return mindnoteToDocx(root, assetsDir, depth);
  }
  if (isWidgets3(node.type)) return widgets3ToDocx(node, doc);
  if (node.type === "sheetBlock") return sheetToDocx(node);
  const out = [];
  const indent = depth ? { left: convertInchesToTwip(0.25 * depth) } : undefined;
  switch (node.type) {
    case "heading": {
      const level = Math.min(6, node.attrs?.level ?? 1);
      out.push(
        new Paragraph({
          heading: [
            HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3,
            HeadingLevel.HEADING_4, HeadingLevel.HEADING_5, HeadingLevel.HEADING_6,
          ][level - 1],
          alignment: ALIGN[node.attrs?.textAlign],
          children: textRuns(node),
        }),
      );
      break;
    }
    case "paragraph": {
      const extra = node.attrs?.indent ? convertInchesToTwip(0.3 * node.attrs.indent) : 0;
      out.push(
        new Paragraph({
          children: textRuns(node),
          alignment: ALIGN[node.attrs?.textAlign],
          indent: extra || indent || node.attrs?.firstIndent
            ? { left: (indent?.left ?? 0) + extra, ...(node.attrs?.firstIndent ? { firstLine: 420 } : {}) } // 首行缩进两个字
            : undefined,
        }),
      );
      break;
    }
    case "mathBlock":
      out.push(
        new Paragraph({
          alignment: AlignmentType.CENTER,
          children: [new TextRun({ text: node.attrs?.latex ?? "", font: "Cambria Math" })],
        }),
      );
      break;
    case "fileBlock":
      out.push(
        new Paragraph({
          children: [...(node.audioRun ? [node.audioRun] : []), new TextRun({ text: `📎 ${node.attrs?.name ?? "附件"}`, color: "1456F0" })],
        }),
      );
      break;
    case "blockquote":
      for (const c of node.content ?? []) {
        const runs = textRuns(c);
        out.push(
          new Paragraph({
            children: runs.length ? runs : [new TextRun("")],
            indent: { left: convertInchesToTwip(0.3 * (depth + 1)) },
            border: { left: { style: BorderStyle.SINGLE, size: 12, color: "D0D5DD" } },
          }),
        );
      }
      break;
    case "callout": {
      const emoji = node.attrs?.emoji ?? "💡";
      for (const c of node.content ?? []) {
        out.push(
          new Paragraph({
            children: [new TextRun(`${emoji} `), ...textRuns(c)],
            shading: { type: ShadingType.CLEAR, fill: "F0F5FF" },
            indent,
          }),
        );
      }
      break;
    }
    case "codeBlock":
      for (const line of jsonText(node).split("\n")) {
        out.push(
          new Paragraph({
            children: [new TextRun({ text: line || " ", font: "Consolas", size: 18 })],
            shading: { type: ShadingType.CLEAR, fill: "F6F8FA" },
          }),
        );
      }
      break;
    case "bulletList":
    case "orderedList":
    case "taskList": {
      let i = 1;
      for (const item of node.content ?? []) {
        const marker =
          node.type === "orderedList"
            ? `${i++}. `
            : node.type === "taskList"
              ? item.attrs?.checked ? "☑ " : "☐ "
              : "• ";
        const paras = (item.content ?? []).filter((c) => c.type === "paragraph");
        const nested = (item.content ?? []).filter((c) => c.type !== "paragraph");
        (paras.length ? paras : [{ type: "paragraph" }]).forEach((p, k) => {
          out.push(
            new Paragraph({
              children: [new TextRun(k === 0 ? marker : "   "), ...textRuns(p)],
              indent: { left: convertInchesToTwip(0.25 * (depth + 1)) },
            }),
          );
        });
        for (const n of nested) out.push(...(await blockToDocx(n, assetsDir, depth + 1)));
      }
      break;
    }
    case "table": {
      const rows = [];
      for (const r of node.content ?? []) {
        const cells = [];
        for (const c of r.content ?? []) {
          const fill = COLOR(c.attrs?.backgroundColor) ?? (c.type === "tableHeader" ? "F6F8FA" : undefined);
          const children = [];
          for (const ch of c.content ?? []) children.push(...(await blockToDocx(ch, assetsDir, depth + 1, doc)));
          cells.push(
            new TableCell({
              columnSpan: c.attrs?.colspan ?? 1,
              rowSpan: c.attrs?.rowspan ?? 1,
              shading: fill ? { type: ShadingType.CLEAR, fill } : undefined,
              children: children.length ? children : [new Paragraph({})],
            }),
          );
        }
        rows.push(new TableRow({ children: cells }));
      }
      out.push(new Table({ rows, width: { size: 100, type: WidthType.PERCENTAGE } }));
      break;
    }
    case "horizontalRule":
      out.push(
        new Paragraph({
          border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: "D0D5DD" } },
        }),
      );
      break;
    case "image": {
      const { src = "", alt } = node.attrs ?? {};
      const image = await wordImage(src, assetsDir);
      const fallback = /^data:/i.test(src) ? (alt || "[图片无法导出]") : src;
      out.push(new Paragraph({ children: [image ?? new TextRun({ text: fallback, color: "1456F0" })] }));
      break;
    }
    case "htmlBlock":
      out.push(
        new Paragraph({
          children: [new TextRun({ text: (node.attrs?.html ?? "").replace(/<[^>]*>/g, " ") })],
        }),
      );
      break;
    // 小组件在 Word 里没有对应物，导出成可读的文字。
    case "embedBlock": {
      const a = node.attrs ?? {};
      const text = a.kind === "html" ? "[HTML 块]" : `🌐 ${a.title || "网页"}：${a.url ?? ""}`;
      out.push(new Paragraph({ children: [new TextRun({ text, color: "1456F0" })] }));
      break;
    }
    case "subpagesBlock":
      out.push(new Paragraph({ children: [new TextRun({ text: `📄 ${node.attrs?.title || "子页面"}（子页面列表）`, bold: true })] }));
      break;
    case "linkCard": {
      const a = node.attrs ?? {};
      out.push(new Paragraph({ children: [new TextRun({ text: `🔗 ${a.title || a.url || "网页"}`, bold: true, color: "1456F0" })] }));
      const lines = [a.description, [a.siteName, a.kind === "wechat" ? "公众号文章" : ""].filter(Boolean).join(" · "), a.url].filter(Boolean);
      for (const l of lines) out.push(new Paragraph({ children: [new TextRun({ text: l, color: "646A73" })] }));
      break;
    }
    case "buttonBlock": {
      const a = node.attrs ?? {};
      out.push(new Paragraph({ alignment: ALIGN[a.align], children: [new TextRun({ text: `[ ${a.text || "按钮"} ]${a.url ? ` ${a.url}` : ""}`, bold: true })] }));
      break;
    }
    case "countdownBlock": {
      const a = node.attrs ?? {};
      const d = a.target ? new Date(a.target) : null;
      const when = d && !Number.isNaN(d.getTime()) ? d.toISOString().slice(0, 16).replace("T", " ") + " UTC" : "未设置";
      out.push(new Paragraph({ children: [new TextRun({ text: `⏳ ${a.title || "倒计时"}（截止 ${when}）` })] }));
      break;
    }
    case "pollBlock": {
      const a = node.attrs ?? {};
      out.push(new Paragraph({ children: [new TextRun({ text: `📊 ${a.title || "投票"}`, bold: true })] }));
      for (const o of Array.isArray(a.options) ? a.options : []) {
        const n = (a.votes?.[o.id] ?? []).length;
        out.push(new Paragraph({ bullet: { level: 0 }, children: [new TextRun(`${o.text}：${n} 票`)] }));
      }
      break;
    }
    case "eventBlock": {
      const a = node.attrs ?? {};
      const fmt = (iso) => (iso && !Number.isNaN(new Date(iso).getTime()) ? new Date(iso).toISOString().slice(0, a.allDay ? 10 : 16).replace("T", " ") : "");
      const when = [fmt(a.start), fmt(a.end)].filter(Boolean).join(" ~ ") + (a.allDay ? "（全天）" : a.start ? " UTC" : "");
      out.push(new Paragraph({ children: [new TextRun({ text: `📅 ${a.title || "日程"}`, bold: true })] }));
      const lines = [when && `时间：${when}`, a.location && `地点：${a.location}`,
        Array.isArray(a.attendees) && a.attendees.length && `参与人：${a.attendees.map((x) => x.label).join("、")}`, a.note && `备注：${a.note}`].filter(Boolean);
      for (const l of lines) out.push(new Paragraph({ children: [new TextRun(l)] }));
      break;
    }
    case "okrBlock": {
      const a = node.attrs ?? {};
      out.push(new Paragraph({ children: [new TextRun({ text: `OKR ${a.period ?? ""}${a.owner ? ` · ${a.owner}` : ""}`, bold: true })] }));
      (Array.isArray(a.objectives) ? a.objectives : []).forEach((o, i) => {
        out.push(new Paragraph({ children: [new TextRun({ text: `O${i + 1} ${o.text ?? ""}`, bold: true })] }));
        (o.krs ?? []).forEach((k, j) => {
          out.push(new Paragraph({ bullet: { level: 0 }, children: [new TextRun(`KR${j + 1} ${k.text ?? ""}（${k.progress ?? 0}%）`)] }));
        });
      });
      break;
    }
    case "formBlock": {
      const a = node.attrs ?? {};
      out.push(new Paragraph({ children: [new TextRun({ text: `📝 ${a.title || "信息收集"}（${(a.responses ?? []).length} 份回答）`, bold: true })] }));
      (Array.isArray(a.questions) ? a.questions : []).forEach((q, i) => {
        out.push(new Paragraph({ children: [new TextRun(`${i + 1}. ${q.label}${q.options?.length ? `（${q.options.join(" / ")}）` : ""}`)] }));
      });
      break;
    }
    default:
      if (node.content) {
        for (const c of node.content) out.push(...(await blockToDocx(c, assetsDir, depth, doc)));
      } else {
        const text = jsonText(node);
        if (text) out.push(new Paragraph({ children: [new TextRun(text)] }));
      }
  }
  return out;
}

export async function exportDocx(title, pmNode, assetsDir, docId, warnings = { missingAudio: 0 }) {
  const children = [
    new Paragraph({ heading: HeadingLevel.TITLE, children: [new TextRun(title ?? "")] }),
  ];
  // 行内的表格数据引用先换成计算值文字
  const root = resolveSheetRefs(withoutTextSuggestions(pmNode.toJSON()));
  await prepareAudio(root, assetsDir, docId, warnings);
  for (const block of root.content ?? []) {
    children.push(...(await blockToDocx(block, assetsDir, 0, pmNode)));
  }
  const doc = new Document({ sections: [{ children }] });
  return Packer.toBuffer(doc);
}
