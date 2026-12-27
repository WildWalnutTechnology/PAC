// Word 导出：目录导航、时间轴、词条、快译在 Word 里没有对应物，导出成可读的文字。

import { Paragraph, TextRun } from "docx";
import { collectHeadings, outlineNumbers, langName } from "../shared/nodes2.js";

const WIDGETS3 = new Set(["tocBlock", "timelineBlock", "glossaryBlock", "translateBlock"]);

export function isWidgets3(type) {
  return WIDGETS3.has(type);
}

// node 是块的 JSON；doc 是整篇文档的 ProseMirror 节点（目录要用）。
export function widgets3ToDocx(node, doc) {
  const a = node.attrs ?? {};
  const out = [];
  const line = (text, opts = {}) => out.push(new Paragraph({ ...opts.para, children: [new TextRun({ text, ...opts.run })] }));
  switch (node.type) {
    case "tocBlock": {
      line(`📑 ${a.title || "目录"}`, { run: { bold: true } });
      const max = Math.min(6, Math.max(1, Number(a.maxLevel) || 3));
      const heads = doc ? collectHeadings(doc, max) : [];
      const nums = a.numbered ? outlineNumbers(heads.map((h) => h.level)) : [];
      const min = heads.length ? Math.min(...heads.map((h) => h.level)) : 1;
      heads.forEach((h, i) => {
        line(`${"    ".repeat(h.level - min)}${a.numbered ? `${nums[i]} ` : ""}${h.text}`, { run: { color: "1456F0" } });
      });
      break;
    }
    case "timelineBlock": {
      line(`🕒 ${a.title || "时间轴"}`, { run: { bold: true } });
      for (const e of Array.isArray(a.events) ? a.events : []) {
        line(`${e.date ? `${e.date}  ` : ""}${e.title ?? ""}${e.desc ? `：${e.desc}` : ""}`, { para: { bullet: { level: 0 } } });
      }
      break;
    }
    case "glossaryBlock": {
      line(`📖 ${a.title || "词条"}`, { run: { bold: true } });
      for (const t of Array.isArray(a.terms) ? a.terms : []) {
        if (t?.term) line(`${t.term}：${t.definition ?? ""}`, { para: { bullet: { level: 0 } } });
      }
      break;
    }
    case "translateBlock": {
      line(`🌐 快译（译为${langName(a.target || "en")}）`, { run: { bold: true } });
      for (const l of String(a.source ?? "").split("\n")) line(l);
      if (a.translation) {
        line("译文：", { run: { bold: true } });
        for (const l of String(a.translation).split("\n")) line(l, { run: { color: "1456F0" } });
      }
      break;
    }
  }
  return out;
}
