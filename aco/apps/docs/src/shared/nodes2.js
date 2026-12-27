// 飞书「文档小组件」第三批：目录导航、时间轴、词条、快译；以及批量设置格式 / 文字排版助手的纯函数。
// 和 nodes.js 一样同时给浏览器和 Node 服务端用，这里不许出现只在浏览器里才有的东西。

import { leafBlock, encodeDirectiveAttrs } from "./nodes.js";

// ---------- 节点 ----------

// 目录导航：实时显示正文里的 H1–H6；maxLevel 显示到第几级，numbered 是否带章节编号。
export const TocBlock = leafBlock({
  name: "tocBlock",
  directive: "toc",
  attrs: { title: "目录", maxLevel: 3, numbered: false },
  json: ["numbered"],
  number: ["maxLevel"],
});

// 时间轴：events [{id, date, title, desc, color}]，layout vertical/horizontal。
export const TimelineBlock = leafBlock({
  name: "timelineBlock",
  directive: "timeline",
  attrs: { title: "", layout: "vertical", events: [] },
  json: ["events"],
});

// 词条：terms [{id, term, definition}]。正文中出现的词条会被标出，悬停显示释义。
export const GlossaryBlock = leafBlock({
  name: "glossaryBlock",
  directive: "glossary",
  attrs: { title: "词条", terms: [] },
  json: ["terms"],
});

// 快译：原文 + 目标语言；translation 由 PAC Agent 通过 MCP 写回。
export const TranslateBlock = leafBlock({
  name: "translateBlock",
  directive: "translate",
  attrs: { source: "", target: "en", translation: "" },
});

export function translateMarkdown(attrs) {
  return `::translate${encodeDirectiveAttrs(attrs ?? {}, ["source", "target", "translation"])}`;
}

export const TRANSLATE_LANGS = [
  ["en", "英语"],
  ["zh", "简体中文"],
  ["zh-TW", "繁体中文"],
  ["ja", "日语"],
  ["ko", "韩语"],
  ["fr", "法语"],
  ["de", "德语"],
  ["es", "西班牙语"],
  ["ru", "俄语"],
  ["pt", "葡萄牙语"],
];

export function langName(code) {
  return TRANSLATE_LANGS.find(([c]) => c === code)?.[1] ?? code;
}

// ---------- 词条匹配 ----------

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// 在一段文字里找出所有词条（长词优先，不重叠；英文不区分大小写，且不匹配单词的一部分）。
export function findTermMatches(text, terms) {
  const list = [...new Set((terms ?? []).map((t) => String(t ?? "").trim()).filter(Boolean))].sort((a, b) => b.length - a.length);
  if (!list.length || !text) return [];
  const byLower = new Map(list.map((t) => [t.toLowerCase(), t]));
  const parts = list.map((t) => {
    const e = escapeRe(t);
    const pre = /^[A-Za-z0-9]/.test(t) ? "(?<![A-Za-z0-9])" : "";
    const post = /[A-Za-z0-9]$/.test(t) ? "(?![A-Za-z0-9])" : "";
    return `${pre}${e}${post}`;
  });
  const re = new RegExp(parts.join("|"), "gi");
  const out = [];
  for (const m of text.matchAll(re)) {
    if (!m[0]) continue;
    out.push({ from: m.index, to: m.index + m[0].length, term: byLower.get(m[0].toLowerCase()) ?? m[0] });
  }
  return out;
}

// ---------- 文字排版助手 ----------

const CJK = "\\u2e80-\\u2eff\\u2f00-\\u2fdf\\u3040-\\u309f\\u30a0-\\u30fa\\u30fc-\\u30ff\\u3100-\\u312f\\u3200-\\u32ff\\u3400-\\u4dbf\\u4e00-\\u9fff\\uf900-\\ufaff";
const LATIN = "A-Za-z0-9";
const FULL = { ",": "，", "!": "！", "?": "？", ";": "；", ":": "：" };

// 不能动的字符（行内代码、行内节点）在扫描用的字符串里换成这个占位符。
export const OBJ = "￼";

const RE_PUNCT = new RegExp(`(?<=[${CJK}]) *([,!?;:]) *`, "g");
const RE_PERIOD = new RegExp(`(?<=[${CJK}]) *\\.(?![.${LATIN}]) *`, "g");
const RE_PAREN = new RegExp(`\\(([^()\\n${OBJ}]*[${CJK}][^()\\n${OBJ}]*)\\)`, "g");
const RE_PANGU = new RegExp(`(?<=[${CJK}])(?=[${LATIN}])|(?<=[${LATIN}])(?=[${CJK}])`, "g");
const RE_SPACES = new RegExp(`(?<=[^ \\n]) {2,}`, "g");

function edits(s, re, fn) {
  const out = [];
  for (const m of s.matchAll(re)) out.push(...fn(m));
  return out;
}

// 每条规则：给一段文字，返回要做的修改 [{from, to, text}]（下标都相对原文字）。
export const TYPESET_RULES = [
  {
    key: "punct",
    label: "中文里的半角标点改为全角",
    example: "你好,世界 → 你好，世界",
    edits: (s) => [
      ...edits(s, RE_PUNCT, (m) => [{ from: m.index, to: m.index + m[0].length, text: FULL[m[1]] }]),
      ...edits(s, RE_PERIOD, (m) => [{ from: m.index, to: m.index + m[0].length, text: "。" }]),
      ...edits(s, RE_PAREN, (m) => [
        { from: m.index, to: m.index + 1, text: "（" },
        { from: m.index + m[0].length - 1, to: m.index + m[0].length, text: "）" },
      ]),
    ],
  },
  {
    key: "pangu",
    label: "中文与英文、数字之间加空格",
    example: "使用PAC文档3分钟 → 使用 PAC 文档 3 分钟",
    edits: (s) => edits(s, RE_PANGU, (m) => [{ from: m.index, to: m.index, text: " " }]),
  },
  {
    key: "spaces",
    label: "合并连续的空格",
    example: "多个   空格 → 多个 空格",
    edits: (s) => edits(s, RE_SPACES, (m) => [{ from: m.index, to: m.index + m[0].length, text: " " }]),
  },
];

export const EMPTY_PARAS_RULE = { key: "emptyParas", label: "删除连续的空行（只保留一行）", example: "" };

// 排序并去掉重叠的修改（先出现的优先）。
export function normalizeEdits(list) {
  const sorted = [...list].sort((a, b) => a.from - b.from || a.to - b.to);
  const out = [];
  let end = -1;
  for (const e of sorted) {
    if (e.from < end) continue;
    out.push(e);
    end = Math.max(end, e.to);
  }
  return out;
}

export function applyEdits(s, list) {
  let out = s;
  for (const e of normalizeEdits(list).reverse()) out = out.slice(0, e.from) + e.text + out.slice(e.to);
  return out;
}

// 按规则依次处理一段纯文字（测试和预览用）。
export function typesetText(s, keys = TYPESET_RULES.map((r) => r.key)) {
  let out = s;
  for (const rule of TYPESET_RULES) if (keys.includes(rule.key)) out = applyEdits(out, rule.edits(out));
  return out;
}

// 文字块 → 扫描用字符串：下标和文档位置一一对应（块内容起点 + 下标）。
export function inlineText(block) {
  let s = "";
  block.forEach((child) => {
    if (child.isText) s += child.marks.some((m) => m.type.name === "code") ? OBJ.repeat(child.text.length) : child.text;
    else s += OBJ.repeat(child.nodeSize);
  });
  return s;
}

function textblocks(doc, fn) {
  doc.descendants((node, pos, parent) => {
    if (node.isTextblock) {
      if (!node.type.spec.code) fn(node, pos, parent);
      return false;
    }
    return !node.isAtom;
  });
}

function emptyParaExtras(node, start, out) {
  let run = 0;
  node.forEach((child, offset) => {
    const p = start + offset;
    if (child.type.name === "paragraph" && child.content.size === 0) {
      if (++run > 1) out.push({ from: p, to: p + child.nodeSize });
      return;
    }
    run = 0;
    if (!child.isTextblock && !child.isAtom && !child.isLeaf) emptyParaExtras(child, p + 1, out);
  });
  return out;
}

export function typesetScan(doc) {
  const counts = { punct: 0, pangu: 0, spaces: 0, emptyParas: 0 };
  textblocks(doc, (node) => {
    const s = inlineText(node);
    for (const rule of TYPESET_RULES) counts[rule.key] += normalizeEdits(rule.edits(s)).length;
  });
  counts.emptyParas = emptyParaExtras(doc, 0, []).length;
  return counts;
}

// 在一个事务里按勾选的规则改正全文；只改文字节点，保留原有格式，不碰代码块和行内代码。
export function typesetApply(tr, keys) {
  const on = new Set(keys);
  const counts = { punct: 0, pangu: 0, spaces: 0, emptyParas: 0 };
  const blocks = [];
  textblocks(tr.doc, (_n, pos) => blocks.push(pos));
  const base = tr.mapping.maps.length;
  for (const pos0 of blocks) {
    for (const rule of TYPESET_RULES) {
      if (!on.has(rule.key)) continue;
      const pos = tr.mapping.slice(base).map(pos0);
      const node = tr.doc.nodeAt(pos);
      if (!node || !node.isTextblock) continue;
      const list = normalizeEdits(rule.edits(inlineText(node)));
      for (let i = list.length - 1; i >= 0; i--) {
        const e = list[i];
        const from = pos + 1 + e.from;
        const to = pos + 1 + e.to;
        if (e.text) tr.insertText(e.text, from, to);
        else tr.delete(from, to);
      }
      counts[rule.key] += list.length;
    }
  }
  if (on.has("emptyParas")) {
    const extras = emptyParaExtras(tr.doc, 0, []);
    for (let i = extras.length - 1; i >= 0; i--) tr.delete(extras[i].from, extras[i].to);
    counts.emptyParas = extras.length;
  }
  return counts;
}

// ---------- 批量设置格式 ----------

export const BATCH_TARGETS = [
  ["h1", "一级标题"],
  ["h2", "二级标题"],
  ["h3", "三级标题"],
  ["h4", "四级标题"],
  ["h5", "五级标题"],
  ["h6", "六级标题"],
  ["headings", "所有标题"],
  ["paragraph", "正文段落"],
  ["list", "列表项"],
  ["quote", "引用"],
  ["table", "表格内文字"],
  ["all", "全部文字"],
];

function matchesTarget(node, parent, target) {
  const name = node.type.name;
  const pName = parent?.type.name ?? "doc";
  if (name === "heading") {
    if (target === "headings" || target === "all") return true;
    return target === `h${node.attrs.level}`;
  }
  if (name !== "paragraph") return false;
  const inList = pName === "listItem" || pName === "taskItem";
  const inTable = pName === "tableCell" || pName === "tableHeader";
  switch (target) {
    case "all":
      return true;
    case "paragraph":
      return !inList && !inTable && pName !== "blockquote";
    case "list":
      return inList;
    case "quote":
      return pName === "blockquote";
    case "table":
      return inTable;
    default:
      return false;
  }
}

export function batchTargets(doc, target) {
  const out = [];
  textblocks(doc, (node, pos, parent) => {
    if (matchesTarget(node, parent, target)) out.push(pos);
  });
  return out;
}

// opts: { target, color?: string|""(清除), bg?: string|"", bold?: "on"|"off", italic?: "on"|"off", align?: left|center|right|justify }
export function applyBatchFormat(tr, opts) {
  const schema = tr.doc.type.schema;
  const positions = batchTargets(tr.doc, opts.target);
  const { bold, italic, textStyle, highlight } = schema.marks;
  for (const pos of positions) {
    const node = tr.doc.nodeAt(pos);
    if (!node) continue;
    if (opts.align && "textAlign" in node.attrs) {
      const textAlign = opts.align === "left" ? null : opts.align;
      if (node.attrs.textAlign !== textAlign) tr.setNodeMarkup(pos, undefined, { ...node.attrs, textAlign });
    }
    node.forEach((child, offset) => {
      if (!child.isText || child.marks.some((m) => m.type.name === "code")) return;
      const from = pos + 1 + offset;
      const to = from + child.nodeSize;
      if (bold && opts.bold === "on") tr.addMark(from, to, bold.create());
      if (bold && opts.bold === "off") tr.removeMark(from, to, bold);
      if (italic && opts.italic === "on") tr.addMark(from, to, italic.create());
      if (italic && opts.italic === "off") tr.removeMark(from, to, italic);
      if (textStyle && opts.color !== undefined && opts.color !== null) {
        const old = child.marks.find((m) => m.type === textStyle);
        const attrs = { ...(old?.attrs ?? {}), color: opts.color || null };
        if (Object.values(attrs).some((v) => v !== null && v !== undefined)) tr.addMark(from, to, textStyle.create(attrs));
        else tr.removeMark(from, to, textStyle);
      }
      if (highlight && opts.bg !== undefined && opts.bg !== null) {
        if (opts.bg) tr.addMark(from, to, highlight.create({ color: opts.bg }));
        else tr.removeMark(from, to, highlight);
      }
    });
  }
  return positions.length;
}

// ---------- 目录 ----------

// 章节编号（与正文「章节编号」同一算法）：最高一级为 1. 2.，下一级 1.1 1.2 …
export function outlineNumbers(levels) {
  if (!levels.length) return [];
  const base = Math.min(...levels);
  const counters = [];
  return levels.map((level) => {
    const depth = level - base;
    counters.length = depth + 1;
    for (let i = 0; i < depth; i++) counters[i] = counters[i] || 1;
    counters[depth] = (counters[depth] || 0) + 1;
    return depth === 0 ? `${counters[0]}.` : counters.join(".");
  });
}

export function collectHeadings(doc, maxLevel = 6) {
  const out = [];
  doc.descendants((node) => {
    if (node.type.name === "heading") {
      if (node.attrs.level <= maxLevel && node.textContent.trim()) {
        out.push({ id: node.attrs["block-id"] ?? null, level: node.attrs.level, text: node.textContent });
      }
      return false;
    }
    return !node.isAtom && !node.isTextblock;
  });
  return out;
}
