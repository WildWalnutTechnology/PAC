// Cell addressing, formula parsing/evaluation and formula text transforms for
// PAC 表格. Shared by the server and the browser UI. Zero dependencies, ESM.
//
// Value model (outputs): number | string | boolean | null; errors are the
// strings in ERRORS. Dates are Excel serial numbers (see format.js).

import { pivotColumnName, pivotLabels, pivotSubtotal } from "./pivotLabels.js";
import { formatCell, formatValue, parseInput, dateToSerial, serialToDate, serialFromParts, isDateFormat } from "./format.js";
import { colorLookup } from "./condition.js";
import { filterEntries, matchesCriteria } from "./filter.js";
import { pivotColumns, pivotHeaderRows, pivotOffsets } from "./pivotLayout.js";
import { MAX_COLS, MAX_ROWS } from "./gridLimits.js";
import { imageSource, MAX_WEB_IMAGE, validImageSize } from "./imageSource.js";

export const ERRORS = ["#DIV/0!", "#N/A", "#NAME?", "#NULL!", "#NUM!", "#REF!", "#VALUE!", "#SPILL!", "#CIRCULAR!"];
const MAX_ROW = 1048575;
const MAX_COL = 16383;

/** Internal error value (so user text "#N/A" stays text). */
class FErr {
  constructor(code, kind) {
    this.code = code;
    if (kind) this.kind = kind;
  }
  toString() {
    return this.code;
  }
}
const ERR = Object.fromEntries(ERRORS.map((c) => [c, new FErr(c)]));
const DIV0 = ERR["#DIV/0!"];
const NA = ERR["#N/A"];
const NAME = ERR["#NAME?"];
const NUM = ERR["#NUM!"];
const REF = ERR["#REF!"];
const VALUE = ERR["#VALUE!"];
const SPILL = ERR["#SPILL!"];
const CIRC = ERR["#CIRCULAR!"];

/** True for an error value (internal or its output string). */
export function isError(v) {
  return v instanceof FErr || (typeof v === "string" && ERRORS.includes(v));
}

/** @returns {value is string} */
export function isFormulaCell(value, style) {
  return typeof value === "string" && value.length > 1 && value[0] === "=" &&
    style?.nf !== "@" && !style?.quotePrefix;
}

// ================================================================ addressing

export function colToIndex(col) {
  let n = 0;
  for (const ch of col.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

export function indexToCol(index) {
  let s = "";
  let n = index + 1;
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

const COL_NAMES = [];
function colName(i) {
  return COL_NAMES[i] ?? (COL_NAMES[i] = indexToCol(i));
}

const REF_RE = /^(\$?)([A-Za-z]{1,3})(\$?)([1-9][0-9]{0,6})$/;

/** "B2" / "$B$2" -> { col, row, absCol, absRow } (0-based). Throws if invalid. */
export function parseRef(ref) {
  const m = REF_RE.exec(String(ref).trim());
  if (!m) throw new Error(`invalid cell reference: ${ref}`);
  return { col: colToIndex(m[2]), row: Number(m[4]) - 1, absCol: m[1] === "$", absRow: m[3] === "$" };
}

export function refName(col, row) {
  return `${colName(col)}${row + 1}`;
}

/** "B2" or "B2:D9" -> inclusive bounds { c0, r0, c1, r1 }. */
export function parseRange(range) {
  const [a, b, extra] = String(range).split(":");
  if (extra !== undefined) throw new Error(`invalid cell range: ${range}`);
  const start = parseRef(a);
  const end = b === undefined ? start : parseRef(b);
  return {
    c0: Math.min(start.col, end.col),
    r0: Math.min(start.row, end.row),
    c1: Math.max(start.col, end.col),
    r1: Math.max(start.row, end.row),
  };
}

export function formatRange({ c0, r0, c1, r1 }) {
  const a = refName(c0, r0);
  const b = refName(c1, r1);
  return a === b ? a : `${a}:${b}`;
}

// 为新数据源选择有内容的最小矩形。表前空行和左侧空列不应被当成标题。
export function dataBounds(values) {
  let c0 = Infinity, r0 = Infinity, c1 = -1, r1 = -1;
  for (const key of Object.keys(values)) {
    if (values[key] == null || values[key] === "") continue;
    const match = REF_RE.exec(key);
    if (!match) continue;
    const col = colToIndex(match[2]), row = Number(match[4]) - 1;
    c0 = Math.min(c0, col);
    c1 = Math.max(c1, col);
    r0 = Math.min(r0, row);
    r1 = Math.max(r1, row);
  }
  return c1 < 0 ? null : { c0, r0, c1, r1 };
}

/** Bottom-right extent of the cells object ({c1:-1,r1:-1} when empty). */
export function usedBounds(cells) {
  let c1 = -1;
  let r1 = -1;
  for (const key of Object.keys(cells)) {
    const m = REF_RE.exec(key);
    if (!m) continue;
    const col = colToIndex(m[2]);
    const row = Number(m[4]) - 1;
    if (col > c1) c1 = col;
    if (row > r1) r1 = row;
  }
  return { c1, r1 };
}

// ================================================================ tokenizer

const SHEET_Q = /^'((?:[^']|'')+)'!/;
const SHEET_U = /^([A-Za-z0-9_. -￿]+)!/;
const CELL_RE = /^(\$?)([A-Za-z]{1,3})(\$?)([0-9]{1,7})/;
const COLS_RE = /^(\$?)([A-Za-z]{1,3}):(\$?)([A-Za-z]{1,3})/;
const ROWS_RE = /^(\$?)([0-9]{1,7}):(\$?)([0-9]{1,7})/;
const NUM_RE = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/;
const ID_RE = /^[A-Za-z_ -￿][A-Za-z0-9_. -￿]*/;
const NOT_AFTER_REF = /[A-Za-z0-9_.( -￿!]/;
const ERR_LITS = ERRORS.slice().sort((a, b) => b.length - a.length);

function followOk(s, len) {
  const ch = s[len];
  return ch === undefined || !NOT_AFTER_REF.test(ch);
}

function cellPart(m) {
  const row = Number(m[4]) - 1;
  if (row < 0) return null;
  return { col: colToIndex(m[2]), row, absCol: m[1] === "$", absRow: m[3] === "$" };
}

/** Match a ref body (no sheet prefix) at the start of s. */
function matchRefBody(s) {
  let m = CELL_RE.exec(s);
  if (m) {
    const a = cellPart(m);
    let len = m[0].length;
    let b = null;
    if (a && s[len] === ":") {
      const m2 = CELL_RE.exec(s.slice(len + 1));
      if (m2 && followOk(s, len + 1 + m2[0].length)) {
        b = cellPart(m2);
        if (b) len += 1 + m2[0].length;
      }
    }
    if (a && followOk(s, len)) return { kind: b ? "range" : "cell", a, b, len };
  }
  m = COLS_RE.exec(s);
  if (m && followOk(s, m[0].length)) {
    return {
      kind: "cols",
      a: { col: colToIndex(m[2]), row: 0, absCol: m[1] === "$", absRow: false },
      b: { col: colToIndex(m[4]), row: MAX_ROW, absCol: m[3] === "$", absRow: false },
      len: m[0].length,
    };
  }
  m = ROWS_RE.exec(s);
  if (m && followOk(s, m[0].length) && Number(m[2]) >= 1 && Number(m[4]) >= 1) {
    return {
      kind: "rows",
      a: { col: 0, row: Number(m[2]) - 1, absCol: false, absRow: m[1] === "$" },
      b: { col: MAX_COL, row: Number(m[4]) - 1, absCol: false, absRow: m[3] === "$" },
      len: m[0].length,
    };
  }
  return null;
}

/**
 * Tokenize formula text (without the leading "="). Never throws.
 * Token: { type, start, end, text, v?, ... } with positions offset by `base`.
 */
function tokenize(src, base = 0) {
  const toks = [];
  let i = 0;
  const push = (type, len, extra) => {
    toks.push({ type, start: base + i, end: base + i + len, text: src.slice(i, i + len), ...extra });
    i += len;
  };
  while (i < src.length) {
    const ch = src[i];
    if (/\s/.test(ch)) {
      let j = i;
      while (j < src.length && /\s/.test(src[j])) j++;
      push("ws", j - i);
      continue;
    }
    if (ch === '"') {
      let j = i + 1;
      let v = "";
      while (j < src.length) {
        if (src[j] === '"') {
          if (src[j + 1] === '"') {
            v += '"';
            j += 2;
            continue;
          }
          j++;
          break;
        }
        v += src[j++];
      }
      push("str", j - i, { v });
      continue;
    }
    const rest = i === 0 ? src : src.slice(i);
    if (ch === "'" || ch === "$" || /[A-Za-z0-9_ -￿]/.test(ch)) {
      let pl = 0;
      let sheet = null;
      let m = SHEET_Q.exec(rest);
      if (m) {
        sheet = m[1].replace(/''/g, "'");
        pl = m[0].length;
      } else if ((m = SHEET_U.exec(rest))) {
        sheet = m[1];
        pl = m[0].length;
      }
      const body = pl ? rest.slice(pl) : rest;
      const r = matchRefBody(body);
      if (r) {
        push("ref", pl + r.len, { sheet, sheetText: rest.slice(0, pl), kind: r.kind, a: r.a, b: r.b });
        continue;
      }
      // 工作表级名称也可写成 '月报'!单价。先匹配地址，保留常规 A1 和整行列语义。
      const scoped = pl && ID_RE.exec(body);
      if (scoped) {
        push("name", pl + scoped[0].length, { v: scoped[0].toUpperCase(), sheet, sheetText: rest.slice(0, pl) });
        continue;
      }
      if (pl && body.toUpperCase().startsWith("#REF!")) {
        push("err", pl + 5, { v: REF });
        continue;
      }
    }
    if (ch === "#") {
      const up = rest.toUpperCase();
      const lit = ERR_LITS.find((e) => up.startsWith(e));
      if (lit) {
        push("err", lit.length, { v: ERR[lit] });
        continue;
      }
      push("spill", 1);
      continue;
    }
    if (/[0-9.]/.test(ch)) {
      const m = NUM_RE.exec(rest);
      if (m) {
        push("num", m[0].length, { v: Number(m[0]) });
        continue;
      }
    }
    const idm = ID_RE.exec(rest);
    if (idm) {
      const word = idm[0];
      const up = word.toUpperCase();
      let k = word.length;
      while (rest[k] === " ") k++;
      if (rest[k] === "(") push("func", word.length, { v: up.replace(/^_XLFN\./, "").replace(/^_XLWS\./, "") });
      else if (up === "TRUE" || up === "FALSE") push("bool", word.length, { v: up === "TRUE" });
      else push("name", word.length, { v: up });
      continue;
    }
    const two = rest.slice(0, 2);
    if (two === "<=" || two === ">=" || two === "<>") {
      push("op", 2, { v: two });
      continue;
    }
    if ("+-*/^&=<>%:".includes(ch)) {
      push("op", 1, { v: ch });
      continue;
    }
    if ("(),;{}".includes(ch)) {
      push(ch, 1);
      continue;
    }
    push("other", 1);
  }
  return toks;
}

// ================================================================ parser

class ParseError extends Error {}

function refNode(tok) {
  const { a, b } = tok;
  const e = b ?? a;
  return {
    t: "ref",
    sheet: tok.sheet,
    c0: Math.min(a.col, e.col),
    r0: Math.min(a.row, e.row),
    c1: Math.max(a.col, e.col),
    r1: Math.max(a.row, e.row),
    wc: tok.kind === "cols",
    wr: tok.kind === "rows",
  };
}

/** Parse formula text (with or without leading "=") into an AST. Throws ParseError. */
function parseFormula(text) {
  const src = text[0] === "=" ? text.slice(1) : text;
  const toks = tokenize(src).filter((t) => t.type !== "ws");
  let p = 0;
  const peek = () => toks[p];
  const isOp = (...vs) => toks[p] && toks[p].type === "op" && vs.includes(toks[p].v);
  const expect = (type) => {
    const t = toks[p];
    if (!t || t.type !== type) throw new ParseError(`expected ${type}`);
    p++;
    return t;
  };
  function binary(next, ops) {
    return () => {
      let a = next();
      while (isOp(...ops)) {
        const op = toks[p++].v;
        a = { t: "bin", op, a, b: next() };
      }
      return a;
    };
  }
  function unary() {
    if (isOp("-", "+")) {
      const op = toks[p++].v;
      return { t: "un", op, a: unary() };
    }
    return postfix();
  }
  function postfix() {
    let a = primary();
    for (;;) {
      if (isOp("%")) {
        p++;
        a = { t: "pct", a };
      } else if (peek()?.type === "spill" && a.t === "ref" && !a.spill && a.c0 === a.c1 && a.r0 === a.r1) {
        p++;
        a.spill = true;
      } else if (isOp(":")) {
        p++;
        a = { t: "range", a, b: primary() };
      } else if (peek()?.type === "(" && (a.t === "call" || a.t === "invoke" || a.t === "name")) {
        p++;
        a = { t: "invoke", f: a, args: argList() };
      } else return a;
    }
  }
  const pow = binary(unary, ["^"]);
  const mul = binary(pow, ["*", "/"]);
  const add = binary(mul, ["+", "-"]);
  const concat = binary(add, ["&"]);
  const expr = binary(concat, ["=", "<>", "<", ">", "<=", ">="]);
  function primary() {
    const t = toks[p++];
    if (!t) throw new ParseError("unexpected end");
    switch (t.type) {
      case "num":
      case "str":
      case "bool":
      case "err":
        return { t: "lit", v: t.v };
      case "ref":
        return refNode(t);
      case "name":
        return { t: "name", v: t.v, sheet: t.sheet };
      case "(": {
        const e = expr();
        expect(")");
        return e;
      }
      case "{": {
        const rows = [[]];
        for (;;) {
          rows[rows.length - 1].push(expr());
          const s = toks[p++];
          if (!s) throw new ParseError("unterminated array");
          if (s.type === "}") break;
          if (s.type === ";") rows.push([]);
          else if (s.type !== ",") throw new ParseError("bad array");
        }
        return { t: "arr", rows };
      }
      case "func": {
        expect("(");
        const args = argList();
        if (t.v === "ANCHORARRAY" && args.length === 1 && args[0].t === "ref" &&
            args[0].c0 === args[0].c1 && args[0].r0 === args[0].r1) return { ...args[0], spill: true };
        if (t.v === "SINGLE" && args.length === 1) return { t: "un", op: "@", a: args[0] };
        return { t: "call", name: t.v, args };
      }
      default:
        throw new ParseError(`unexpected ${t.text}`);
    }
  }
  function argList() {
    const args = [];
    if (peek()?.type === ")") {
      p++;
      return args;
    }
    for (;;) {
      const nt = peek();
      if (nt && (nt.type === "," || nt.type === ")")) args.push({ t: "empty" });
      else args.push(expr());
      const s = toks[p++];
      if (!s) throw new ParseError("unterminated call");
      if (s.type === ")") break;
      if (s.type !== ",") throw new ParseError("expected ,");
    }
    return args;
  }
  const ast = expr();
  if (p !== toks.length) throw new ParseError("trailing tokens");
  return ast;
}

// ================================================================ transforms

export { tokenize as formulaTokens };

function partText(pt, kind) {
  const c = (pt.absCol ? "$" : "") + colName(pt.col);
  const r = (pt.absRow ? "$" : "") + (pt.row + 1);
  if (kind === "cols") return c;
  if (kind === "rows") return r;
  return c + r;
}

function refText(tok) {
  const a = partText(tok.a, tok.kind);
  return tok.sheetText + (tok.b ? `${a}:${partText(tok.b, tok.kind)}` : a);
}

/** Rewrite each ref token of a formula via fn(tok) -> new text | null (keep). */
function mapRefs(formula, fn, scopedNames = false) {
  if (typeof formula !== "string" || formula[0] !== "=") return formula;
  const toks = tokenize(formula.slice(1), 1);
  let out = "=";
  for (const t of toks) {
    if (t.type === "ref" || (scopedNames && t.type === "name" && t.sheet != null)) {
      const r = fn(t);
      out += r === null || r === undefined ? t.text : r;
    } else out += t.text;
  }
  return out;
}

/** Move relative parts of refs by (dRow, dCol); off-grid refs become #REF!. */
export function shiftFormula(formula, dRow, dCol) {
  if (!dRow && !dCol) return formula;
  return mapRefs(formula, (t) => {
    const mv = (pt) => ({
      ...pt,
      col: pt.absCol || t.kind === "rows" ? pt.col : pt.col + dCol,
      row: pt.absRow || t.kind === "cols" ? pt.row : pt.row + dRow,
    });
    const a = mv(t.a);
    const b = t.b ? mv(t.b) : null;
    for (const pt of b ? [a, b] : [a]) if (pt.col < 0 || pt.row < 0 || pt.col > MAX_COL || pt.row > MAX_ROW) return "#REF!";
    return refText({ ...t, a, b });
  });
}

function sameSheet(a, b) {
  return String(a ?? "").toLowerCase() === String(b ?? "").toLowerCase();
}

/**
 * Adjust refs for rows/cols inserted (count>0) or deleted (count<0) at `index`
 * in `targetSheet`. Unprefixed refs belong to `formulaSheet`.
 */
export function adjustFormula(formula, { formulaSheet, targetSheet, axis, index, count, limit = Infinity, band }) {
  if (!count) return formula;
  const isRow = axis === "row";
  return mapRefs(formula, (t) => {
    const sheet = t.sheet ?? formulaSheet;
    if (!sameSheet(sheet, targetSheet)) return null;
    if (isRow && t.kind === "cols") return null;
    if (!isRow && t.kind === "rows") return null;
    if (band) {
      // 只在局部插入/删除单元格时，横跨未移动列或行的汇总区域保持边界。
      const across = isRow ? "col" : "row";
      const low = isRow ? band.c0 : band.r0, high = isRow ? band.c1 : band.r1;
      if (t.kind === "cols" || t.kind === "rows" ||
          [t.a, t.b ?? t.a].some((p) => p[across] < low || p[across] > high)) return null;
    }
    const key = isRow ? "row" : "col";
    let a = { ...t.a };
    let b = t.b ? { ...t.b } : null;
    if (b && a[key] > b[key]) [a, b] = [b, a];
    if (count > 0) {
      if (a[key] >= index) a[key] += count;
      if (b && b[key] >= index) b[key] += count;
      if (a[key] >= limit && a[key] - count < limit) return "#REF!";
      if (b && b[key] >= limit && b[key] - count < limit) b[key] = limit - 1;
    } else {
      const n = -count;
      const end = index + n - 1;
      if (!b) {
        if (a[key] >= index && a[key] <= end) return "#REF!";
        if (a[key] > end) a[key] -= n;
      } else {
        const lo = a[key];
        const hi = b[key];
        if (lo >= index && hi <= end) return "#REF!";
        a[key] = lo >= index && lo <= end ? index : lo > end ? lo - n : lo;
        b[key] = hi >= index && hi <= end ? index - 1 : hi > end ? hi - n : hi;
      }
    }
    return refText({ ...t, a, b });
  });
}

/** 拖动行列会改变目标的位置，绝对引用也要跟随目标。保留引用的端点顺序和 $ 标记。 */
export function moveFormula(formula, formulaSheet, targetSheet, move) {
  const key = move.axis;
  return mapRefs(formula, (t) => {
    if (!sameSheet(t.sheet ?? formulaSheet, targetSheet)) return null;
    if (t.kind === (key === "col" ? "rows" : "cols")) return null;
    const from = t.a[key], to = t.b?.[key] ?? from;
    if (Math.max(from, to) < move.first || Math.min(from, to) > move.last) return null;
    let [a, b] = move.one(Math.min(from, to), Math.max(from, to), "公式引用「" + t.text + "」");
    if (from > to) [a, b] = [b, a];
    if (from === a && to === b) return null;
    return refText({ ...t, a: { ...t.a, [key]: a }, b: t.b ? { ...t.b, [key]: b } : null });
  });
}

/** Quote a sheet name for use in a formula when needed. */
export function quoteSheetName(name) {
  if (/^[A-Za-z_ -￿][A-Za-z0-9_. -￿]*$/.test(name) && !/^[A-Za-z]{1,3}\d+$/.test(name) && !/^(R\d*C\d*|TRUE|FALSE)$/i.test(name) && !/[　！-／]/.test(name))
    return name;
  return `'${name.replace(/'/g, "''")}'`;
}

/** Rewrite sheet prefixes oldName -> newName (quoting as needed). */
export function renameSheetInFormula(formula, oldName, newName) {
  return mapRefs(formula, (t) => {
    if (t.sheet === null || !sameSheet(t.sheet, oldName)) return null;
    return quoteSheetName(newName) + "!" + t.text.slice(t.sheetText.length);
  }, true);
}

/** Positions of every ref/range token (indices in the formula incl. "="). */
export function formulaReferences(formula) {
  if (typeof formula !== "string" || formula[0] !== "=") return [];
  return tokenize(formula.slice(1), 1)
    .filter((t) => t.type === "ref")
    .map((t) => {
      const n = refNode(t);
      return { text: t.text, start: t.start, end: t.end, sheet: t.sheet, c0: n.c0, r0: n.r0, c1: n.c1, r1: n.r1 };
    });
}

// ================================================================ evaluation core

class Ref {
  constructor(si, c0, r0, c1, r1, wc = false, wr = false) {
    this.si = si;
    this.c0 = c0;
    this.r0 = r0;
    this.c1 = c1;
    this.r1 = r1;
    this.wc = wc; // whole column(s)
    this.wr = wr; // whole row(s)
  }
  get single() {
    return this.c0 === this.c1 && this.r0 === this.r1;
  }
}

class NeedDep {
  constructor(rec) {
    this.rec = rec;
  }
}

/** A LAMBDA value: parameter names (upper-case), body AST and captured scope. */
class Lambda {
  constructor(params, body, env) {
    this.params = params;
    this.body = body;
    this.env = env;
  }
}
/** Placeholder bound to a LAMBDA parameter the caller left out (ISOMITTED). */
const OMITTED = Object.freeze({ omitted: true });

const MAX_DEPTH = 120;
let WB = null; // current workbook during evaluation
let CTX = null; // current formula record { si, c, r }
let ENV = null; // LET / LAMBDA name scope: { name, value, parent } chain

function lookupName(name) {
  for (let e = ENV; e; e = e.parent) if (e.name === name) return e;
  return null;
}
function bindNames(names, values, parent) {
  let env = parent;
  for (let i = 0; i < names.length; i++) env = { name: names[i], value: values[i], parent: env };
  return env;
}
/** Call a LAMBDA with already-evaluated argument values. */
function applyLambda(fn, vals) {
  if (!(fn instanceof Lambda)) throw VALUE;
  if (vals.length > fn.params.length) throw VALUE;
  const full = fn.params.map((_, i) => (i < vals.length ? vals[i] : OMITTED));
  const prev = ENV;
  ENV = bindNames(fn.params, full, fn.env);
  try {
    return ev(fn.body);
  } finally {
    ENV = prev;
  }
}

const isRef = (v) => v instanceof Ref;
const isArrLike = (v) => Array.isArray(v) || (v instanceof Ref && !v.single);

function sheetBounds(sh) {
  return { maxR: Math.max(sh.maxR, sh.spillMaxR), maxC: Math.max(sh.maxC, sh.spillMaxC) };
}

function compute(rec) {
  if (rec.state === 2) return rec.value;
  if (rec.state === 1) return CIRC;
  if (WB.depth >= MAX_DEPTH) throw new NeedDep(rec);
  rec.state = 1;
  WB.depth++;
  try {
    evalRec(rec);
  } catch (e) {
    rec.state = 0;
    throw e;
  } finally {
    WB.depth--;
  }
  return rec.value;
}

function ensureSpills(sh, c, r) {
  if (c < sh.firstAnchorCol) return;
  for (const a of sh.anchors) {
    if (a.r > r) break;
    if (a.state === 0 && a.c <= c) compute(a);
  }
}

function readCell(si, c, r) {
  const sh = WB.sheets[si];
  const key = colName(c) + (r + 1);
  const rec = sh.recs.get(key);
  if (rec) return compute(rec);
  const raw = sh.cells[key];
  if (raw === undefined || raw === null || raw === "") {
    if (sh.anchorsPending > 0) ensureSpills(sh, c, r);
    const s = sh.cover.get(key);
    return s === undefined ? null : s;
  }
  if (typeof raw === "number" || typeof raw === "string" || typeof raw === "boolean") return raw;
  return String(raw);
}

function clipRef(ref) {
  if (!ref.wc && !ref.wr) return ref;
  const sh = WB.sheets[ref.si];
  if (sh.anchorsPending > 0) ensureSpills(sh, ref.c1, ref.r1);
  const { maxR, maxC } = sheetBounds(sh);
  const r1 = ref.wc ? Math.max(ref.r0, Math.min(ref.r1, maxR)) : ref.r1;
  const c1 = ref.wr ? Math.max(ref.c0, Math.min(ref.c1, maxC)) : ref.c1;
  return new Ref(ref.si, ref.c0, ref.r0, c1, r1);
}

function readRange(ref) {
  ref = clipRef(ref);
  const sh = WB.sheets[ref.si];
  if (sh.anchorsPending > 0) ensureSpills(sh, ref.c1, ref.r1);
  const out = new Array(ref.r1 - ref.r0 + 1);
  for (let r = ref.r0; r <= ref.r1; r++) {
    const row = new Array(ref.c1 - ref.c0 + 1);
    for (let c = ref.c0; c <= ref.c1; c++) row[c - ref.c0] = readCell(ref.si, c, r);
    out[r - ref.r0] = row;
  }
  return out;
}

/** Value -> 2-D matrix. */
function toMatrix(v) {
  if (v instanceof Ref) return readRange(v);
  if (Array.isArray(v)) return v;
  return [[v]];
}

/** Value -> scalar (implicit intersection for multi-cell refs). */
function scal(v) {
  if (v instanceof Ref) {
    if (v.single) return readCell(v.si, v.c0, v.r0);
    if (CTX && v.si === CTX.si) {
      if (v.c0 === v.c1 && CTX.r >= v.r0 && CTX.r <= v.r1) return readCell(v.si, v.c0, CTX.r);
      if (v.r0 === v.r1 && CTX.c >= v.c0 && CTX.c <= v.c1) return readCell(v.si, CTX.c, v.r0);
    }
    return VALUE;
  }
  if (Array.isArray(v)) return v[0][0];
  return v;
}

function flat(v) {
  if (v instanceof Ref || Array.isArray(v)) return toMatrix(v).flat();
  return [v];
}

// ---------------------------------------------------------------- coercion

function textToNumber(s) {
  const t = s.trim();
  if (!t) return null;
  const p = parseInput(t);
  if (typeof p.value === "number") return p.value;
  // US-style month/day/year text ("7/20/1969"), as used in 飞书 function examples
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(t);
  if (m && +m[1] >= 1 && +m[1] <= 12 && +m[2] >= 1 && +m[2] <= dim(+m[3], +m[1])) return serialFromParts(+m[3], +m[1], +m[2]);
  return null;
}

/** Scalar -> number, or FErr (no throw). */
function toNumV(v) {
  if (typeof v === "number") return v;
  if (v === null || v === undefined) return 0;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (v instanceof FErr) return v;
  if (typeof v === "string") {
    const n = textToNumber(v);
    return n === null ? VALUE : n;
  }
  return VALUE;
}

function num(v) {
  const n = toNumV(v);
  if (n instanceof FErr) throw n;
  return n;
}

function numText(n) {
  if (Object.is(n, -0)) return "0";
  if (Number.isInteger(n) && Math.abs(n) < 1e21) return String(n);
  return String(Number(n.toPrecision(15))).replace("e+", "E+").replace("e-", "E-");
}

function str(v) {
  if (typeof v === "string") return v;
  if (typeof v === "number") return numText(v);
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  if (v === null || v === undefined) return "";
  if (v instanceof FErr) throw v;
  return String(v);
}

function bool(v) {
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return v !== 0;
  if (v === null || v === undefined) return false;
  if (v instanceof FErr) throw v;
  if (typeof v === "string") {
    const u = v.toUpperCase();
    if (u === "TRUE") return true;
    if (u === "FALSE") return false;
  }
  throw VALUE;
}

// scalar-from-arg helpers for non-lifted functions (throw on error)
const sv = (a) => {
  const v = scal(a);
  if (v instanceof FErr) throw v;
  return v;
};
const nv = (a) => num(sv(a));
const tv = (a) => str(sv(a));
const bv = (a) => bool(sv(a));
const opt = (args, i, d) => (args[i] === undefined || args[i] === null ? d : args[i]);

function numEq(a, b) {
  return a === b || Number(a.toPrecision(15)) === Number(b.toPrecision(15));
}

function typeRank(v) {
  return typeof v === "number" ? 0 : typeof v === "string" ? 1 : typeof v === "boolean" ? 2 : 3;
}

/** Excel comparison: numbers < text < booleans, text case-insensitive. */
function compareValues(x, y) {
  if (x === null) x = typeof y === "string" ? "" : typeof y === "boolean" ? false : 0;
  if (y === null) y = typeof x === "string" ? "" : typeof x === "boolean" ? false : 0;
  const rx = typeRank(x);
  const ry = typeRank(y);
  if (rx !== ry) return rx - ry;
  if (rx === 0) return numEq(x, y) ? 0 : x < y ? -1 : 1;
  if (rx === 1) {
    const a = x.toLowerCase();
    const b = y.toLowerCase();
    return a < b ? -1 : a > b ? 1 : 0;
  }
  if (rx === 2) return x === y ? 0 : x ? 1 : -1;
  return 0;
}

// ---------------------------------------------------------------- operators

function pick(m, i, j) {
  const row = m.length === 1 ? m[0] : m[i];
  if (!row) return NA;
  const v = row.length === 1 ? row[0] : row[j];
  return v === undefined ? NA : v;
}

function broadcast(mats, f) {
  let H = 1;
  let W = 1;
  for (const m of mats) {
    if (m.length > H) H = m.length;
    if (m[0].length > W) W = m[0].length;
  }
  const out = new Array(H);
  for (let i = 0; i < H; i++) {
    const row = new Array(W);
    for (let j = 0; j < W; j++) row[j] = f(...mats.map((m) => pick(m, i, j)));
    out[i] = row;
  }
  return out;
}

function arith(f) {
  return (x, y) => {
    if (x instanceof FErr) return x;
    if (y instanceof FErr) return y;
    const a = toNumV(x);
    if (a instanceof FErr) return a;
    const b = toNumV(y);
    if (b instanceof FErr) return b;
    const r = f(a, b);
    if (typeof r === "number" && !Number.isFinite(r)) return NUM;
    return r;
  };
}

function cmpOp(f) {
  return (x, y) => {
    if (x instanceof FErr) return x;
    if (y instanceof FErr) return y;
    return f(compareValues(x, y));
  };
}

const BINOPS = {
  "+": arith((a, b) => a + b),
  "-": arith((a, b) => a - b),
  "*": arith((a, b) => a * b),
  "/": arith((a, b) => (b === 0 ? DIV0 : a / b)),
  "^": arith((a, b) => (a === 0 && b < 0 ? DIV0 : Math.pow(a, b))),
  "&": (x, y) => (x instanceof FErr ? x : y instanceof FErr ? y : str(x) + str(y)),
  "=": cmpOp((c) => c === 0),
  "<>": cmpOp((c) => c !== 0),
  "<": cmpOp((c) => c < 0),
  ">": cmpOp((c) => c > 0),
  "<=": cmpOp((c) => c <= 0),
  ">=": cmpOp((c) => c >= 0),
};
const NEG = arith((a) => -a);
const PCT = arith((a) => a / 100);

function binop(f, a, b) {
  if (isArrLike(a) || isArrLike(b)) return broadcast([toMatrix(a), toMatrix(b)], f);
  return f(scal(a), scal(b));
}

function unop(f, a) {
  if (isArrLike(a)) return broadcast([toMatrix(a)], (x) => f(x, 0));
  return f(scal(a), 0);
}

// ---------------------------------------------------------------- node evaluation

function sheetIndex(name) {
  const i = WB.byName.get(String(name).toLowerCase());
  return i === undefined ? -1 : i;
}

// 名称保存为单个静态区域。解析时只构建 Ref，不展开整行整列，也不执行名称中携带的表达式。
function rangeNameIndex(sheets) {
  if (!sheets.some((s) => s.namedRanges?.length)) return null;
  const scopes = new Map();
  const byId = new Map(sheets.map((s, i) => [s.id, i]));
  sheets.forEach((sheet, si) => {
    for (const item of sheet.namedRanges ?? []) {
      const scope = item.scope == null ? -1 : byId.get(item.scope);
      if (scope == null || typeof item.name !== "string" || typeof item.range !== "string") continue;
      if (!scopes.has(scope)) scopes.set(scope, new Map());
      const index = scopes.get(scope), key = item.name.toUpperCase();
      const body = matchRefBody(item.range);
      const n = body && body.len === item.range.length && refNode(body);
      index.set(key, !n || index.has(key) || (!n.wr && n.c1 >= MAX_COLS) || (!n.wc && n.r1 >= MAX_ROWS)
        ? REF : new Ref(si, n.c0, n.r0, n.c1, n.r1, n.wc, n.wr));
    }
  });
  return scopes;
}

function namedRef(n) {
  const names = WB.rangeNames;
  if (n.sheet != null) {
    const scope = sheetIndex(n.sheet);
    return scope < 0 ? REF : names?.get(scope)?.get(n.v) ?? NAME;
  }
  return names?.get(CTX.si)?.get(n.v) ?? names?.get(-1)?.get(n.v) ?? NAME;
}

function ev(n) {
  switch (n.t) {
    case "lit":
      return n.v;
    case "empty":
      return null;
    case "name": {
      const b = n.sheet == null && ENV && lookupName(n.v);
      if (!b) return namedRef(n);
      return b.value === OMITTED ? null : b.value;
    }
    case "invoke": {
      const f = ev(n.f);
      if (f instanceof FErr) return f;
      if (!(f instanceof Lambda)) return VALUE;
      try {
        return applyLambda(f, n.args.map((a) => (a.t === "empty" ? OMITTED : ev(a))));
      } catch (e) {
        if (e instanceof FErr) return e;
        throw e;
      }
    }
    case "ref": {
      const si = n.sheet === null ? CTX.si : sheetIndex(n.sheet);
      if (si < 0) return REF;
      if (n.spill) {
        const anchor = WB.sheets[si].recs.get(refName(n.c0, n.r0));
        if (!anchor) return REF;
        const value = compute(anchor);
        if (anchor.spillEnd) {
          const end = parseRef(anchor.spillEnd);
          return new Ref(si, n.c0, n.r0, end.col, end.row);
        }
        if (value instanceof FErr) return value;
        if (!anchor.arrayResult) return REF;
      }
      return new Ref(si, n.c0, n.r0, n.c1, n.r1, n.wc, n.wr);
    }
    case "arr": {
      const rows = n.rows.map((r) => r.map((x) => scal(ev(x))));
      if (rows.some((r) => r.length !== rows[0].length)) return VALUE;
      return rows;
    }
    case "un": {
      const a = ev(n.a);
      if (n.op === "+") return a;
      if (n.op === "@") return scal(a);
      return unop(NEG, a);
    }
    case "pct":
      return unop(PCT, ev(n.a));
    case "bin":
      return binop(BINOPS[n.op], ev(n.a), ev(n.b));
    case "range": {
      const a = ev(n.a);
      const b = ev(n.b);
      if (a instanceof FErr) return a;
      if (b instanceof FErr) return b;
      if (!isRef(a) || !isRef(b) || a.si !== b.si) return VALUE;
      return new Ref(a.si, Math.min(a.c0, b.c0), Math.min(a.r0, b.r0), Math.max(a.c1, b.c1), Math.max(a.r1, b.r1));
    }
    case "call":
      return callFn(n);
    default:
      return VALUE;
  }
}

function callFn(n) {
  if (ENV) {
    const b = lookupName(n.name);
    if (b && b.value instanceof Lambda) return ev({ t: "invoke", f: { t: "lit", v: b.value }, args: n.args });
  }
  const d = FN[n.name];
  if (!d) return NAME;
  const argc = n.args.length;
  if (argc < d.min || argc > d.max) return NA;
  // 即使另一条公式已缓存相同地址，也不允许用单元格内容构造联网请求或读取其结果。
  if (NET_FNS.has(n.name) && !literalArgs(n)) return VALUE;
  try {
    if (d.lazy) return d.fn(n.args);
    const args = new Array(argc);
    for (let i = 0; i < argc; i++) args[i] = i === 0 && n.name === "IMAGE" ? imageArgument(n.args[i]) : ev(n.args[i]);
    if (WB.captureLinks && n.name === "HYPERLINK" && n === CTX?.ast) return hyperlinkResult(d, args);
    if (d.lift) return lift(d, args);
    const r = d.fn(args);
    if (typeof r === "number" && !Number.isFinite(r)) return NUM;
    return r;
  } catch (e) {
    if (e instanceof FErr) return e;
    if (e instanceof NeedDep) throw e;
    return VALUE;
  }
}

function applyScalar(d, vals) {
  if (!d.errOk) for (const v of vals) if (v instanceof FErr) return v;
  try {
    const r = d.fn(vals);
    if (typeof r === "number" && !Number.isFinite(r)) return NUM;
    return r;
  } catch (e) {
    if (e instanceof FErr) return e;
    throw e;
  }
}

/** Call a scalar function element-wise when any argument is an array. */
function lift(d, args) {
  let mats = null;
  for (let i = 0; i < args.length; i++) {
    if (isArrLike(args[i])) {
      mats = mats || [];
      mats[i] = toMatrix(args[i]);
    }
  }
  if (!mats) return applyScalar(d, args.map(scal));
  const sc = args.map((a, i) => (mats[i] ? null : scal(a)));
  const present = mats.map((m, i) => (m ? i : -1)).filter((i) => i >= 0);
  return broadcast(
    present.map((i) => mats[i]),
    (...vals) => {
      const full = sc.slice();
      present.forEach((idx, k) => (full[idx] = vals[k]));
      return applyScalar(d, full);
    },
  );
}

// 只记录直接返回 HYPERLINK 的公式。链接随本次计算值一起发布，其他公式引用这些结果时仍然取得文字。
// 沿用 lift 的单格、广播、错误处理和数组规则，避免为了取地址而再次计算参数。
function hyperlinkResult(d, args) {
  const result = lift({ ...d, fn: (vals) => ({ url: str(vals[0]), text: d.fn(vals) }) }, args);
  const links = [];
  const label = (item, y = 0, x = 0) => {
    if (item instanceof FErr) return item;
    if (item.url && item.url.length <= 8192) links.push([x, y, item.url]);
    return item.text;
  };
  const value = Array.isArray(result) ? result.map((row, y) => row.map((item, x) => label(item, y, x))) : label(result);
  CTX.hyperlinks = links;
  return value;
}

// ---------------------------------------------------------------- records & driver

function finalize(rec, v) {
  if (v instanceof Lambda) return VALUE;
  if (v instanceof Ref) v = v.single ? readCell(v.si, v.c0, v.r0) : readRange(v);
  if (Array.isArray(v)) {
    rec.arrayResult = true;
    if (v.length === 1 && v[0].length === 1) v = v[0][0];
    else return spill(rec, v);
  }
  return v === null || v === undefined ? 0 : v;
}

function spill(rec, m) {
  const sh = WB.sheets[rec.si];
  const H = m.length;
  const W = m[0].length;
  const bottom = rec.r + H - 1, right = rec.c + W - 1;
  const blocked = (kind, at) => {
    rec.blocked = { kind, at };
    return SPILL;
  };
  if (bottom >= MAX_ROWS || right >= MAX_COLS) return blocked("bounds");
  if (sh.src.merges?.length) {
    sh.merges ??= sh.src.merges.flatMap((range) => {
      try { return [parseRange(range)]; } catch { return []; }
    });
    for (const b of sh.merges) {
      if (b.r0 <= bottom && b.r1 >= rec.r && b.c0 <= right && b.c1 >= rec.c) {
        return blocked("merge", refName(b.c0, b.r0));
      }
    }
  }
  for (let i = 0; i < H; i++)
    for (let j = 0; j < W; j++) {
      if (!i && !j) continue;
      const key = colName(rec.c + j) + (rec.r + i + 1);
      const raw = sh.cells[key];
      if (sh.cover.has(key)) return blocked("array", key);
      if (raw !== undefined && raw !== null && raw !== "") return blocked("value", key);
      const style = sh.styles[key];
      if (style?.img || style?.files?.length) return blocked("media", key);
    }
  for (let i = 0; i < H; i++)
    for (let j = 0; j < W; j++) {
      if (!i && !j) continue;
      const key = colName(rec.c + j) + (rec.r + i + 1);
      let v = m[i][j];
      if (v === null || v === undefined) v = 0;
      if (Array.isArray(v) || v instanceof Ref || v instanceof Lambda) v = VALUE;
      sh.cover.set(key, v);
    }
  rec.spillEnd = refName(rec.c + W - 1, rec.r + H - 1);
  sh.spillMaxR = Math.max(sh.spillMaxR, rec.r + H - 1);
  sh.spillMaxC = Math.max(sh.spillMaxC, rec.c + W - 1);
  const v = m[0][0];
  return v === null || v === undefined ? 0 : Array.isArray(v) || v instanceof Ref || v instanceof Lambda ? VALUE : v;
}

function evalRec(rec) {
  const prev = CTX;
  const prevEnv = ENV;
  CTX = rec;
  ENV = null;
  rec.blocked = null;
  if (rec.hyperlinks) rec.hyperlinks = null;
  let v;
  try {
    v = rec.ast ? ev(rec.ast) : rec.parseError;
    v = finalize(rec, v);
  } finally {
    CTX = prev;
    ENV = prevEnv;
  }
  if (typeof v === "number" && !Number.isFinite(v)) v = NUM;
  rec.value = v;
  rec.state = 2;
  if (rec.anchor) WB.sheets[rec.si].anchorsPending--;
}

/** Formula records statically referenced by rec. */
function depRecs(rec) {
  const out = [];
  for (const d of rec.deps) {
    const sh = WB.sheets[d.si];
    const c1 = Math.min(d.c1, sh.maxC);
    const r1 = Math.min(d.r1, sh.maxR);
    if (c1 < d.c0 || r1 < d.r0) continue;
    if ((c1 - d.c0 + 1) * (r1 - d.r0 + 1) <= 64) {
      for (let r = d.r0; r <= r1; r++)
        for (let c = d.c0; c <= c1; c++) {
          const x = sh.recs.get(colName(c) + (r + 1));
          if (x) out.push(x);
        }
    } else {
      // 向下填充的公式常引用同一整列。只有范围内所有依赖已经完成时才跳过后续检查。
      const key = [d.c0, d.r0, c1, r1].join("/");
      if (sh.doneDeps.has(key)) continue;
      const start = out.length;
      for (const x of sh.recList) {
        if (x.state !== 2 && x.c >= d.c0 && x.c <= c1 && x.r >= d.r0 && x.r <= r1) out.push(x);
      }
      if (out.length === start && sh.doneDeps.size < 256) sh.doneDeps.add(key);
    }
  }
  return out;
}

/** Iterative DFS evaluation (no deep recursion for long chains). */
function drive(root) {
  if (root.state === 2) return;
  const stack = [root];
  while (stack.length) {
    const top = stack[stack.length - 1];
    if (top.state === 2) {
      stack.pop();
      continue;
    }
    if (top.state === 0) {
      top.state = 1;
      for (const d of depRecs(top)) if (d.state === 0) stack.push(d);
      continue;
    }
    WB.depth = 0;
    try {
      evalRec(top);
      stack.pop();
    } catch (e) {
      if (e instanceof NeedDep && e.rec.state === 0) stack.push(e.rec);
      else throw e;
    }
  }
}

const REDUCERS = new Set(
  ("SUM SUMIF SUMIFS SUMPRODUCT PRODUCT AVERAGE AVERAGEA AVERAGEIF AVERAGEIFS COUNT COUNTA COUNTBLANK COUNTIF COUNTIFS " +
    "MAX MAXIFS MIN MINIFS MEDIAN MODE LARGE SMALL RANK STDEV STDEV.S STDEV.P VAR VAR.S VAR.P PERCENTILE QUARTILE " +
    "SUBTOTAL AND OR XOR CONCAT TEXTJOIN VLOOKUP HLOOKUP MATCH LOOKUP ROWS COLUMNS NETWORKDAYS WORKDAY GCD LCM " +
    "MAXA MINA STDEVA STDEVPA VARA VARPA AVEDEV DEVSQ GEOMEAN HARMEAN KURT SKEW SKEW.P TRIMMEAN AVERAGE.WEIGHTED COUNTUNIQUE " +
    "SUMSQ SUMX2MY2 SUMX2PY2 SUMXMY2 SERIESSUM MULTINOMIAL MDETERM AGGREGATE CORREL PEARSON RSQ COVAR COVARIANCE.P COVARIANCE.S " +
    "SLOPE INTERCEPT STEYX PERCENTILE.EXC QUARTILE.EXC PERCENTRANK PERCENTRANK.INC PERCENTRANK.EXC RANK.AVG PROB CHISQ.TEST " +
    "CHITEST T.TEST TTEST F.TEST FTEST Z.TEST ZTEST MARGINOFERROR NPV IRR MIRR XNPV XIRR FVSCHEDULE IMSUM IMPRODUCT JOIN " +
    "ARRAYTOTEXT DSUM DAVERAGE DCOUNT DCOUNTA DGET DMAX DMIN DPRODUCT DSTDEV DSTDEVP DVAR DVARP NETWORKDAYS.INTL WORKDAY.INTL " +
    "AREAS ISREF ISFORMULA FORMULATEXT CELL SHEET SHEETS TYPE GETPIVOTDATA").split(" "),
);
const ARRAY_FNS = new Set(
  ("FILTER SORT UNIQUE SEQUENCE TRANSPOSE ARRAYFORMULA SPLIT INDIRECT OFFSET INDEX ROW COLUMN REGEXEXTRACT XLOOKUP " +
    "LET LAMBDA MAP REDUCE SCAN BYROW BYCOL MAKEARRAY HSTACK VSTACK TAKE DROP CHOOSECOLS CHOOSEROWS TOCOL TOROW WRAPROWS " +
    "WRAPCOLS EXPAND SORTBY SORTN XMATCH FLATTEN RANDARRAY ARRAY_CONSTRAIN MMULT MINVERSE MUNIT FREQUENCY LINEST LOGEST TREND " +
    "GROWTH MODE.MULT TEXTSPLIT QUERY IMPORTRANGE IMPORTDATA IMPORTFEED IMPORTHTML IMPORTXML").split(" "),
);

// 单个键查询单列（单行）结果不会溢出，除非未命中的默认值本身是数组。
// 其他情况沿用数组检测，特别是名称、动态范围和 # 引用。
function lookupMaySpill(n) {
  const [key, range, result, missing] = n.args;
  if (key && mayArray(key)) return true;
  if (n.name === "XMATCH") return false;
  if (missing && mayArray(missing)) return true;
  if (result?.t !== "ref" || result.spill || range?.t !== "ref" || range.spill) return true;
  if (range.c0 === range.c1 && result.c0 === result.c1) return false;
  if (range.c0 !== range.c1 && range.r0 === range.r1 && result.r0 === result.r1) return false;
  return true;
}

function mayArray(n) {
  switch (n.t) {
    case "ref":
      return n.spill || n.c0 !== n.c1 || n.r0 !== n.r1;
    case "arr":
    case "range":
      return true;
    case "un":
    case "pct":
      return mayArray(n.a);
    case "bin":
      return mayArray(n.a) || mayArray(n.b);
    case "invoke":
    case "name":
      return true;
    case "call":
      if (!FN[n.name]) return true; // LET/LAMBDA-bound function
      if (REDUCERS.has(n.name)) return false;
      if (n.name === "XLOOKUP" || n.name === "XMATCH") return lookupMaySpill(n);
      if (ARRAY_FNS.has(n.name)) return true;
      return n.args.some(mayArray);
    default:
      return false;
  }
}

function collectDeps(n, out) {
  switch (n.t) {
    case "ref":
      out.push(n);
      break;
    case "arr":
      for (const r of n.rows) for (const x of r) collectDeps(x, out);
      break;
    case "un":
    case "pct":
      collectDeps(n.a, out);
      break;
    case "bin":
    case "range":
      collectDeps(n.a, out);
      collectDeps(n.b, out);
      break;
    case "call":
      for (const a of n.args) collectDeps(a, out);
      break;
    case "invoke":
      collectDeps(n.f, out);
      for (const a of n.args) collectDeps(a, out);
      break;
    default:
      break;
  }
  return out;
}

function localSerial(now, offsetMinutes) {
  const off = offsetMinutes ?? -now.getTimezoneOffset();
  return dateToSerial(new Date(now.getTime() + off * 60000));
}

// 条件格式基于一次计算的结果按需取值。保留真实工作表和当前格坐标，既不写入格子，
// 也不让滚动或打印新发起网络请求。现有单元格（包括跨表引用）的计算结果仍然可读。
function ruleEvaluator(workbook) {
  // 读取器在计算结束后仍会使用，届时格子可能已被改写，因此不沿用条件索引。
  const snapshot = { ...workbook, netFetch: null, importRange: null, criteria: null };
  return (sheet, formula, c, r) => {
    const si = snapshot.byName.get(sheet.toLowerCase());
    if (si === undefined) return false;
    const prevWB = WB, prevCTX = CTX, prevENV = ENV;
    WB = snapshot;
    CTX = { si, c, r };
    ENV = null;
    try {
      const v = scal(ev(parseFormula(formula)));
      return v === true || (typeof v === "number" && Number.isFinite(v) && v !== 0) ||
        (typeof v === "string" && v.toUpperCase() === "TRUE");
    } catch {
      return false;
    } finally {
      WB = prevWB;
      CTX = prevCTX;
      ENV = prevENV;
    }
  };
}

/**
 * Evaluate a workbook. sheets = [{ name, cells }].
 * Returns { values: {sheet: {ref: value}}, spills: {sheet: {ref: value}} }.
 * opts.now (Date) fixes TODAY/NOW; opts.utcOffsetMinutes sets their timezone
 * (default: the runtime's local zone). opts.importRange(id, rangeText) serves
 * IMPORTRANGE: return a 2-D array of values, or null when unavailable (#REF!).
 * opts.onSpill(sheetId, anchor, end) reports the actual bounds of each successful spill.
 * opts.onFormulaError(sheetId, anchor, issue) reports errors, excluding lookalike text.
 * opts.onHyperlink(sheetId, key, url) reports direct HYPERLINK targets for display without opening them.
 * opts.onImage(sheetId, key, image) reports verified IMAGE results and their display mode.
 * opts.onRules(test) receives a read-only test(sheetName, formula, column, row) for conditional formatting.
 * opts.netFetch(fnName, args, origin) serves IMPORTDATA/IMPORTFEED/IMPORTHTML/IMPORTXML
 * synchronously: a 2-D array (spills), null while loading (#N/A) or "#ERR" text.
 * Sheets may also carry `styles` ({ A1: { nf } }, used by ISDATE / CELL("format"))
 * and pivot metadata (`pivot`, `pivots`, `id`; used by GETPIVOTDATA).
 */
export function evaluateWorkbook(sheets, opts = {}) {
  const now = opts.now instanceof Date ? opts.now : new Date();
  const wb = {
    sheets: [],
    byName: new Map(),
    rangeNames: rangeNameIndex(sheets),
    captureLinks: typeof opts.onHyperlink === "function",
    depth: 0,
    nowSerial: localSerial(now, opts.utcOffsetMinutes),
    importRange: typeof opts.importRange === "function" ? opts.importRange : null,
    netFetch: typeof opts.netFetch === "function" ? opts.netFetch : null,
  };
  sheets.forEach((s, si) => {
    if (!wb.byName.has(String(s.name).toLowerCase())) wb.byName.set(String(s.name).toLowerCase(), si);
  });
  const prevWB = WB;
  const prevCTX = CTX;
  const prevENV = ENV;
  WB = wb;
  CTX = null;
  ENV = null;
  try {
    sheets.forEach((s, si) => {
      const cells = s.cells ?? {};
      const sh = {
        name: s.name, src: s, styles: s.styles ?? {}, cells, recs: new Map(), recList: [], anchors: [], anchorsPending: 0,
        cover: new Map(), maxR: -1, maxC: -1, spillMaxR: -1, spillMaxC: -1,
        doneDeps: new Set(), firstAnchorCol: Infinity,
      };
      for (const key of Object.keys(cells)) {
        const raw = cells[key];
        if (raw === undefined || raw === null || raw === "") continue;
        const m = REF_RE.exec(key);
        if (!m || m[1] || m[3]) continue;
        const c = colToIndex(m[2]);
        const r = Number(m[4]) - 1;
        if (c > sh.maxC) sh.maxC = c;
        if (r > sh.maxR) sh.maxR = r;
        if (isFormulaCell(raw, sh.styles[key])) {
          const rec = { si, key, c, r, src: raw, ast: null, parseError: null, deps: [], state: 0, value: undefined, anchor: false };
          try {
            rec.ast = parseFormula(raw);
          } catch {
            rec.parseError = NAME;
          }
          sh.recs.set(key, rec);
          sh.recList.push(rec);
        }
      }
      wb.sheets.push(sh);
    });
    for (const sh of wb.sheets)
      for (const rec of sh.recList) {
        if (!rec.ast) continue;
        for (const n of collectDeps(rec.ast, [])) {
          const si = n.sheet === null ? rec.si : sheetIndex(n.sheet);
          if (si >= 0) rec.deps.push({ si, c0: n.c0, r0: n.r0, c1: n.c1, r1: n.r1 });
        }
        if (mayArray(rec.ast)) {
          rec.anchor = true;
          sh.anchors.push(rec);
          sh.firstAnchorCol = Math.min(sh.firstAnchorCol, rec.c);
        }
      }
    for (const sh of wb.sheets) {
      sh.anchors.sort((a, b) => a.r - b.r || a.c - b.c);
      sh.anchorsPending = sh.anchors.length;
    }
    for (const sh of wb.sheets) for (const rec of sh.anchors) drive(rec);
    for (const sh of wb.sheets) for (const rec of sh.recList) drive(rec);

    /** @type {Record<string, Record<string, number | string | boolean | null>>} */
    const values = {};
    /** @type {typeof values} */
    const spills = {};
    for (const sh of wb.sheets) {
      const vo = {};
      for (const key of Object.keys(sh.cells)) {
        const raw = sh.cells[key];
        if (raw === undefined || raw === null || raw === "") continue;
        const rec = sh.recs.get(key);
        vo[key] = rec ? outValue(rec.value) : raw;
        if (rec?.value instanceof FormulaImage) opts.onImage?.(sh.src.id, key, rec.value);
        if (rec?.hyperlinks && !rec.blocked && (rec.spillEnd || !(rec.value instanceof FErr))) {
          for (const [x, y, url] of rec.hyperlinks)
            if (rec.spillEnd || (!x && !y)) opts.onHyperlink(sh.src.id, refName(rec.c + x, rec.r + y), url);
        }
        if (rec?.spillEnd) opts.onSpill?.(sh.src.id, key, rec.spillEnd);
        if (opts.onFormulaError && rec?.value instanceof FErr) {
          const call = rec.ast?.t === "call" ? rec.ast : null;
          const fn = call && FN[call.name];
          const argc = call?.args.length;
          const issue = { code: rec.value.code, ...rec.blocked };
          if (rec.value.kind && ["XLOOKUP", "XMATCH", "MATCH"].includes(call?.name)) issue.kind = rec.value.kind;
          if (rec.parseError) issue.kind = "syntax";
          else if (rec.value === NAME && call && !fn) Object.assign(issue, { kind: "function", name: call.name.slice(0, 64) });
          else if (rec.value === NA && fn && (argc < fn.min || argc > fn.max)) {
            Object.assign(issue, { kind: "arguments", name: call.name, argc, min: fn.min, max: fn.max });
          }
          opts.onFormulaError(sh.src.id, key, issue);
        }
      }
      const so = {};
      for (const [k, v] of sh.cover) {
        so[k] = outValue(v);
        if (v instanceof FormulaImage) opts.onImage?.(sh.src.id, k, v);
      }
      values[sh.name] = vo;
      spills[sh.name] = so;
    }
    if (opts.onRules) opts.onRules(ruleEvaluator(wb));
    return { values, spills };
  } finally {
    WB = prevWB;
    CTX = prevCTX;
    ENV = prevENV;
  }
}

function outValue(v) {
  if (v instanceof FormulaImage) return v.toString();
  if (v instanceof FErr) return v.code;
  if (v === null || v === undefined) return 0;
  if (typeof v === "number") {
    if (!Number.isFinite(v)) return "#NUM!";
    return Object.is(v, -0) ? 0 : v;
  }
  return v;
}

/**
 * Single-sheet convenience (sheet "Sheet1"): { ref: value } for every
 * non-empty cell plus spilled cells.
 */
export function evaluateCells(cells, opts = {}) {
  const name = opts.sheetName ?? "Sheet1";
  const { values, spills } = evaluateWorkbook([{ name, cells }], opts);
  return { ...spills[name], ...values[name] };
}

// ================================================================ function library

const FN = Object.create(null);
function def(names, min, max, fn, flags = {}) {
  for (const name of names.split(" ")) FN[name] = { fn, min, max, lift: !!flags.lift, lazy: !!flags.lazy, errOk: !!flags.errOk };
}
const L = { lift: true };
const INF = Infinity;

// ---------------------------------------------------------------- aggregation helpers

/** Numbers from args: ranges/arrays keep numbers only; direct args are coerced. */
function nums(args, mode) {
  const out = [];
  for (const a of args) {
    if (a instanceof Ref || Array.isArray(a)) {
      for (const row of toMatrix(a))
        for (const v of row) {
          if (typeof v === "number") out.push(v);
          else if (v instanceof FErr) throw v;
          else if (mode === "a") {
            if (typeof v === "boolean") out.push(v ? 1 : 0);
            else if (typeof v === "string") out.push(0);
          }
        }
    } else {
      if (a instanceof FErr) throw a;
      if (a === null) continue;
      out.push(num(a));
    }
  }
  return out;
}

const sum = (xs) => {
  let s = 0;
  for (const x of xs) s += x;
  return s;
};
const avg = (xs) => {
  if (!xs.length) throw DIV0;
  return sum(xs) / xs.length;
};
function variance(xs, sample) {
  const n = xs.length;
  if (n < (sample ? 2 : 1)) throw DIV0;
  const m = sum(xs) / n;
  let s = 0;
  for (const x of xs) s += (x - m) ** 2;
  return s / (sample ? n - 1 : n);
}
function median(xs) {
  if (!xs.length) throw NUM;
  const s = xs.slice().sort((a, b) => a - b);
  const h = s.length >> 1;
  return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2;
}
function mode(xs) {
  const counts = new Map();
  let best = null;
  let bc = 1;
  for (const x of xs) {
    const c = (counts.get(x) ?? 0) + 1;
    counts.set(x, c);
    if (c > bc) {
      bc = c;
      best = x;
    }
  }
  if (best === null) throw NA;
  // ties: earliest value reaching the max count first in order of appearance
  for (const x of xs) if (counts.get(x) === bc) return x;
  return best;
}
function percentile(xs, k) {
  if (!xs.length || k < 0 || k > 1) throw NUM;
  const s = xs.slice().sort((a, b) => a - b);
  const pos = k * (s.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return s[lo] + (s[hi] - s[lo]) * (pos - lo);
}
const maxOf = (xs) => (xs.length ? xs.reduce((a, b) => (b > a ? b : a)) : 0);
const minOf = (xs) => (xs.length ? xs.reduce((a, b) => (b < a ? b : a)) : 0);

// ---------------------------------------------------------------- criteria

const reCache = new Map();
function wildcardRegex(p, anchored = true) {
  const key = (anchored ? "A" : "U") + p;
  let re = reCache.get(key);
  if (re) return re;
  let s = "";
  for (let i = 0; i < p.length; i++) {
    const ch = p[i];
    if (ch === "~" && i + 1 < p.length) s += escapeRe(p[++i]);
    else if (ch === "*") s += "[\\s\\S]*";
    else if (ch === "?") s += "[\\s\\S]";
    else s += escapeRe(ch);
  }
  re = new RegExp(anchored ? `^${s}$` : s, "i");
  if (reCache.size > 1000) reCache.clear();
  reCache.set(key, re);
  return re;
}
function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
}
const hasWild = (s) => /[*?~]/.test(s);

/** Criterion value -> predicate(cellValue). */
function criterion(c) {
  if (c instanceof FErr) throw c;
  if (typeof c === "number") return (v) => (typeof v === "number" ? numEq(v, c) : typeof v === "string" && textToNumber(v) === c);
  if (typeof c === "boolean") return (v) => v === c;
  if (c === null) c = "";
  const m = /^(<=|>=|<>|=|<|>)?([\s\S]*)$/.exec(c);
  const op = m[1] || "=";
  const rest = m[2];
  if (rest === "") {
    if (op === "=") return (v) => v === null || v === "";
    if (op === "<>") return (v) => v !== null && v !== "";
  }
  const n = textToNumber(rest);
  if (n !== null && rest !== "") {
    const f = {
      "=": (x) => numEq(x, n), "<>": (x) => !numEq(x, n), "<": (x) => x < n, ">": (x) => x > n, "<=": (x) => x <= n, ">=": (x) => x >= n,
    }[op];
    if (op === "=") return (v) => (typeof v === "number" ? f(v) : typeof v === "string" && textToNumber(v) === n);
    if (op === "<>") return (v) => !(typeof v === "number" ? numEq(v, n) : typeof v === "string" && textToNumber(v) === n);
    return (v) => typeof v === "number" && f(v);
  }
  const up = rest.toUpperCase();
  if (up === "TRUE" || up === "FALSE") {
    const b = up === "TRUE";
    if (op === "=") return (v) => v === b;
    if (op === "<>") return (v) => v !== b;
  }
  if (op === "=" || op === "<>") {
    const re = hasWild(rest) ? wildcardRegex(rest) : null;
    const low = rest.toLowerCase();
    const eq = (v) => typeof v === "string" && (re ? re.test(v) : v.toLowerCase() === low);
    return op === "=" ? eq : (v) => !eq(v);
  }
  const low = rest.toLowerCase();
  return (v) => {
    if (typeof v !== "string") return false;
    const s = v.toLowerCase();
    return op === "<" ? s < low : op === ">" ? s > low : op === "<=" ? s <= low : s >= low;
  };
}

// 区域内的公式，以及可能展开到区域内的数组全部算完后，本轮再读这些格子不会得到别的值。
function settled(ref, size) {
  const { si, c0, r0, c1, r1 } = ref;
  const sh = WB.sheets[si];
  if (sh.anchorsPending && sh.anchors.some((x) => x.state !== 2 && x.c <= c1 && x.r <= r1)) return false;
  if (sh.recList.length <= size) return !sh.recList.some((x) => x.state !== 2 && x.r >= r0 && x.r <= r1 && x.c >= c0 && x.c <= c1);
  for (let r = r0; r <= r1; r++)
    for (let c = c0; c <= c1; c++) {
      const rec = sh.recs.get(colName(c) + (r + 1));
      if (rec && rec.state !== 2) return false;
    }
  return true;
}

// 首次使用某个区域时返回 null 并照常扫描，再次使用且区域已算完时才返回可存放索引的记录。
function criteriaSlot(ref, size) {
  const cache = WB.criteria ??= { ranges: new Map(), cells: 0, chars: 0 };
  const key = [ref.si, ref.c0, ref.r0, ref.c1, ref.r1].join("/");
  const slot = cache.ranges.get(key);
  if (!slot) {
    if (cache.ranges.size < 1024) cache.ranges.set(key, { ready: false, tries: 0 });
    return null;
  }
  // 循环引用中的区域可能一直算不完，限制核对次数。
  if (!slot.ready && slot.tries < 8 && !(slot.ready = settled(ref, size))) slot.tries++;
  return slot.ready ? slot : null;
}

/** Map: key -> 按行优先的位置（只有一处时直接存数字）。超出本轮的内存上限时返回 false。 */
function criteriaIndex(ref, size, numeric) {
  const cache = WB.criteria;
  if (cache.cells + size > 2 * MAX_ROWS) return false;
  cache.cells += size;
  const values = new Map(), texts = new Map();
  const add = (map, k, i) => {
    const at = map.get(k);
    if (at === undefined) map.set(k, i);
    else if (typeof at === "number") map.set(k, [at, i]);
    else at.push(i);
    return at === undefined;
  };
  for (let r = ref.r0, i = 0; r <= ref.r1; r++)
    for (let c = ref.c0; c <= ref.c1; c++, i++) {
      const v = readCell(ref.si, c, r);
      if (typeof v === "string") {
        const k = numeric ? textToNumber(v) : v.toLowerCase();
        if (k !== null && add(texts, k, i) && !numeric && (cache.chars += k.length) > 4 * 1024 * 1024) return false;
      } else if (numeric && typeof v === "number") add(values, Number(v.toPrecision(15)), i);
    }
  return { values, texts };
}

/**
 * 「等于某个数字或文本」的条件：返回 { ref, w, at: [位置, 位置] }，结果须与 criterion 逐格判断相同。
 * 其他条件（比较符、通配符、空白、逻辑值、错误）和无法确定的情况返回 null，由调用方扫描。
 */
function criteriaHits(range, crit, target) {
  if (WB.criteria === null || !(range instanceof Ref) || (target !== undefined && !(target instanceof Ref))) return null;
  const ref = clipRef(range);
  const w = ref.c1 - ref.c0 + 1, h = ref.r1 - ref.r0 + 1, size = w * h;
  if (size < 64 || size > MAX_ROWS) return null;
  const slot = criteriaSlot(ref, size);
  if (!slot) return null;
  // 扫描会读完整个求和区域，并可能触发其中的计算。只有已算完时才能只读命中的格子。
  const from = target ? new Ref(target.si, target.c0, target.r0, target.c0 + w - 1, target.r0 + h - 1) : ref;
  if (target && !criteriaSlot(from, size)) return null;
  let c = scal(crit);
  let n = typeof c === "number" ? c : null;
  if (typeof c === "string") {
    if (c[0] === "<" || c[0] === ">") return null;
    if (c[0] === "=") c = c.slice(1);
    if (c === "") return null;
    n = textToNumber(c);
    if (n === null && (hasWild(c) || /^(true|false)$/i.test(c))) return null;
  } else if (n === null) return null;
  if (Number.isNaN(n)) return null;
  const kind = n === null ? "text" : "number";
  const index = slot[kind] ??= criteriaIndex(ref, size, n !== null);
  if (!index) return null;
  // 数字按 15 位有效数字比较，数字文本则须与条件完全相等，两者分开存放（见 criterion）。
  const at = n === null ? [index.texts.get(c.toLowerCase())] : [index.values.get(Number(n.toPrecision(15))), index.texts.get(n)];
  return { ref: from, w, at: at.map((x) => x === undefined ? [] : typeof x === "number" ? [x] : x) };
}

/** SUMIF / AVERAGEIF 命中的数值，按行优先排列，遇到错误值时抛出。 */
function ifNumbers(range, crit, target) {
  const hits = criteriaHits(range, crit, target);
  if (hits) {
    const { ref, w, at: [a, b = []] } = hits;
    const at = b.length ? [...a, ...b].sort((x, y) => x - y) : a;
    return numsOnly(at.map((i) => readCell(ref.si, ref.c0 + (i % w), ref.r0 + Math.floor(i / w))));
  }
  const m = toMatrix(range);
  const pred = criterion(scal(crit));
  const s = target === undefined ? m : alignRange(target, m.length, m[0].length);
  const out = [];
  for (let i = 0; i < m.length; i++)
    for (let j = 0; j < m[0].length; j++) if (pred(m[i][j])) out.push(s[i]?.[j]);
  return numsOnly(out);
}

/** Resize a sum/avg range to the shape of the criteria range (Excel semantics). */
function alignRange(a, h, w) {
  if (a instanceof Ref) return readRange(new Ref(a.si, a.c0, a.r0, a.c0 + w - 1, a.r0 + h - 1));
  return toMatrix(a);
}

/** Mask (flat booleans) for (range, criterion) pairs; returns { mask, h, w }. */
function ifsMask(pairs, h0, w0) {
  let mask = null;
  let h = h0;
  let w = w0;
  for (let k = 0; k < pairs.length; k += 2) {
    const m = toMatrix(pairs[k]);
    if (h === undefined) {
      h = m.length;
      w = m[0].length;
    } else if (m.length !== h || m[0].length !== w) throw VALUE;
    const pred = criterion(scal(pairs[k + 1]));
    if (!mask) mask = new Array(h * w).fill(true);
    for (let i = 0; i < h; i++) for (let j = 0; j < w; j++) if (mask[i * w + j] && !pred(m[i][j])) mask[i * w + j] = false;
  }
  return { mask, h, w };
}

function ifsValues(target, pairs) {
  const t = toMatrix(target);
  const { mask } = ifsMask(pairs, t.length, t[0].length);
  const out = [];
  const w = t[0].length;
  for (let i = 0; i < t.length; i++) for (let j = 0; j < w; j++) if (mask[i * w + j]) out.push(t[i][j]);
  return out;
}

const numsOnly = (vals) => {
  const out = [];
  for (const v of vals) {
    if (v instanceof FErr) throw v;
    if (typeof v === "number") out.push(v);
  }
  return out;
};

// ---------------------------------------------------------------- math

function roundTo(x, d, mode) {
  d = Math.trunc(d);
  const sign = x < 0 ? -1 : 1;
  const a = Math.abs(x);
  const f = mode === "up" ? Math.ceil : mode === "down" ? Math.floor : Math.round;
  if (d >= 0) {
    const p = 10 ** d;
    return (sign * f(Number((a * p).toPrecision(15)))) / p;
  }
  const p = 10 ** -d;
  return sign * f(Number((a / p).toPrecision(15))) * p;
}

def("SUM", 1, INF, (a) => sum(nums(a)));
def("PRODUCT", 1, INF, (a) => nums(a).reduce((x, y) => x * y, 1));
def("ROUND", 1, 2, ([x, d]) => roundTo(num(x), num(d ?? 0)), L);
def("ROUNDUP", 1, 2, ([x, d]) => roundTo(num(x), num(d ?? 0), "up"), L);
def("ROUNDDOWN", 1, 2, ([x, d]) => roundTo(num(x), num(d ?? 0), "down"), L);
def("INT", 1, 1, ([x]) => Math.floor(num(x)), L);
def("TRUNC", 1, 2, ([x, d]) => roundTo(num(x), num(d ?? 0), "down"), L);
def("ABS", 1, 1, ([x]) => Math.abs(num(x)), L);
def("MOD", 2, 2, ([a, b]) => {
  const n = num(a);
  const d = num(b);
  if (d === 0) throw DIV0;
  const r = n - d * Math.floor(n / d);
  return Number(r.toPrecision(15));
}, L);
def("POWER", 2, 2, ([a, b]) => BINOPS["^"](num(a), num(b)), L);
def("SQRT", 1, 1, ([x]) => {
  const n = num(x);
  if (n < 0) throw NUM;
  return Math.sqrt(n);
}, L);
def("EXP", 1, 1, ([x]) => Math.exp(num(x)), L);
def("LN", 1, 1, ([x]) => {
  const n = num(x);
  if (n <= 0) throw NUM;
  return Math.log(n);
}, L);
def("LOG", 1, 2, ([x, b]) => {
  const n = num(x);
  const base = b === undefined ? 10 : num(b);
  if (n <= 0 || base <= 0) throw NUM;
  if (base === 1) throw DIV0;
  return base === 10 ? Math.log10(n) : Math.log(n) / Math.log(base);
}, L);
def("LOG10", 1, 1, ([x]) => {
  const n = num(x);
  if (n <= 0) throw NUM;
  return Math.log10(n);
}, L);
def("PI", 0, 0, () => Math.PI);
def("RAND", 0, 0, () => Math.random());
def("RANDBETWEEN", 2, 2, ([a, b]) => {
  const lo = Math.ceil(num(a));
  const hi = Math.floor(num(b));
  if (lo > hi) throw NUM;
  return lo + Math.floor(Math.random() * (hi - lo + 1));
}, L);
function ceilFloor(up) {
  return ([x, s]) => {
    const n = num(x);
    const sig = s === undefined ? (n < 0 ? -1 : 1) : num(s);
    if (sig === 0) {
      if (up) return 0;
      throw DIV0;
    }
    if (n > 0 && sig < 0) throw NUM;
    const q = Number((n / sig).toPrecision(12));
    return Number(((up ? Math.ceil(q) : Math.floor(q)) * sig).toPrecision(15));
  };
}
def("CEILING", 1, 2, ceilFloor(true), L);
def("FLOOR", 1, 2, ceilFloor(false), L);
def("SIGN", 1, 1, ([x]) => Math.sign(num(x)), L);
def("QUOTIENT", 2, 2, ([a, b]) => {
  const d = num(b);
  if (d === 0) throw DIV0;
  return Math.trunc(num(a) / d);
}, L);
function gcd2(a, b) {
  while (b) [a, b] = [b, a % b];
  return a;
}
def("GCD", 1, INF, (a) => {
  const xs = nums(a).map(Math.trunc);
  if (xs.some((x) => x < 0)) throw NUM;
  return xs.reduce(gcd2, 0);
});
def("LCM", 1, INF, (a) => {
  const xs = nums(a).map(Math.trunc);
  if (xs.some((x) => x < 0)) throw NUM;
  return xs.reduce((x, y) => (x === 0 || y === 0 ? 0 : (x / gcd2(x, y)) * y), 1);
});
def("FACT", 1, 1, ([x]) => {
  const n = Math.trunc(num(x));
  if (n < 0) throw NUM;
  let r = 1;
  for (let i = 2; i <= n; i++) r *= i;
  return r;
}, L);
def("EVEN", 1, 1, ([x]) => {
  const n = num(x);
  const r = Math.ceil(Math.abs(n) / 2) * 2;
  return n < 0 ? -r : r;
}, L);
def("ODD", 1, 1, ([x]) => {
  const n = num(x);
  let r = Math.ceil(Math.abs(n));
  if (r % 2 === 0) r += 1;
  return n < 0 ? -r : r;
}, L);
def("SUMIF", 2, 3, ([range, crit, sumRange]) => {
  let total = 0;
  for (const v of ifNumbers(range, crit, sumRange)) total += v;
  return total;
});
def("SUMIFS", 3, INF, ([target, ...pairs]) => {
  if (pairs.length % 2) throw NA;
  return sum(numsOnly(ifsValues(target, pairs)));
});
def("SUMPRODUCT", 1, INF, (a) => {
  const ms = a.map(toMatrix);
  const h = ms[0].length;
  const w = ms[0][0].length;
  if (ms.some((m) => m.length !== h || m[0].length !== w)) throw VALUE;
  let total = 0;
  for (let i = 0; i < h; i++)
    for (let j = 0; j < w; j++) {
      let p = 1;
      for (const m of ms) {
        const v = m[i][j];
        if (v instanceof FErr) throw v;
        p *= typeof v === "number" ? v : 0;
      }
      total += p;
    }
  return total;
});

const SUBTOTALS = {
  1: (xs) => avg(xs), 2: (xs) => xs.length, 4: maxOf, 5: minOf, 6: (xs) => xs.reduce((a, b) => a * b, 1),
  7: (xs) => Math.sqrt(variance(xs, true)), 8: (xs) => Math.sqrt(variance(xs, false)), 9: sum,
  10: (xs) => variance(xs, true), 11: (xs) => variance(xs, false),
};
// 颜色筛选可能在公式工作簿还在求值时被 SUBTOTAL 请求。按规则实际范围取值，
// 只读当前工作簿。自引用颜色判定不再进入同一个筛选器。
function filteredStyle(sh, si, key) {
  const filter = sh.rowFilter;
  filter.readingColor = true;
  try {
    if (!filter.colors) {
      const refs = sh.cover.size ? { ...sh.cells, ...Object.fromEntries(sh.cover) } : sh.cells;
      filter.colors = colorLookup(sh.src, refs, ruleEvaluator(WB), WB.nowSerial, (ref) => {
        const { col, row } = parseRef(ref);
        return outValue(readCell(si, col, row));
      });
    }
    return filter.colors(key);
  } finally {
    filter.readingColor = false;
  }
}

// 按引用的源工作表判断可见性。每次计算仅求值用到的筛选行，避免跨表或整列引用重复扫描。
function skipAggregateRow(si, row, skipManual) {
  const sh = WB.sheets[si];
  const src = sh.src;
  if (skipManual) {
    if (!sh.manuallyHidden) {
      sh.manuallyHidden = new Set(src.hiddenRows ?? []);
      for (const group of src.groups?.rows ?? []) {
        if (!group.collapsed) continue;
        for (let i = Math.max(0, group.start); i <= Math.min(group.end, src.rows - 1); i++) sh.manuallyHidden.add(i);
      }
    }
    if (sh.manuallyHidden.has(row)) return true;
  }
  if (!src.filter || sh.rowFilter?.readingColor) return false;
  if (!sh.rowFilter) {
    const b = parseRange(src.filter.range);
    sh.rowFilter = { bounds: b, entries: filterEntries(src.filter, b, Math.floor(WB.nowSerial)), excluded: new Map() };
  }
  const { bounds, entries, excluded } = sh.rowFilter;
  if (!entries.length || row <= bounds.r0 || row > bounds.r1) return false;
  if (excluded.has(row)) return excluded.get(row);
  const hidden = entries.some(({ col, crit }) => {
    const key = refName(col, row);
    const style = sh.styles[key];
    const raw = readCell(si, col, row);
    const value = raw instanceof FErr ? raw.code : raw;
    const text = crit.values ? formatCell(value, style?.nf).text : "";
    const color = crit.color?.conditional === true ? filteredStyle(sh, si, key) : style;
    return !matchesCriteria(value, crit, text, color);
  });
  excluded.set(row, hidden);
  return hidden;
}

def("SUBTOTAL", 2, INF, ([code, ...refs]) => {
  const k = Math.trunc(nv(code));
  const f = k % 100;
  if (k < 1 || (k > 11 && k < 101) || k > 111) throw VALUE;
  const vals = [];
  for (const a of refs) {
    if (a instanceof Ref) {
      const r = clipRef(a);
      const sh = WB.sheets[r.si];
      for (let row = r.r0; row <= r.r1; row++) {
        if (skipAggregateRow(r.si, row, k >= 101)) continue;
        for (let c = r.c0; c <= r.c1; c++) {
          const rec = sh.recs.get(colName(c) + (row + 1));
          if (rec && /SUBTOTAL\s*\(/i.test(rec.src)) continue;
          vals.push(readCell(r.si, c, row));
        }
      }
    } else vals.push(...flat(a));
  }
  if (f === 3) return vals.filter((v) => v !== null).length;
  const xs = numsOnly(vals);
  return SUBTOTALS[f](xs);
});

// ---------------------------------------------------------------- statistics

def("AVERAGE", 1, INF, (a) => avg(nums(a)));
def("AVERAGEA", 1, INF, (a) => avg(nums(a, "a")));
def("COUNT", 1, INF, (a) => {
  let n = 0;
  for (const x of a) {
    if (x instanceof Ref || Array.isArray(x)) {
      for (const v of flat(x)) if (typeof v === "number") n++;
    } else if (typeof x === "number" || typeof x === "boolean" || (typeof x === "string" && textToNumber(x) !== null)) n++;
  }
  return n;
});
def("COUNTA", 1, INF, (a) => {
  let n = 0;
  for (const x of a) {
    if (x instanceof Ref || Array.isArray(x)) {
      for (const v of flat(x)) if (v !== null) n++;
    } else n++;
  }
  return n;
});
def("COUNTBLANK", 1, 1, ([r]) => flat(r).filter((v) => v === null || v === "").length);
def("COUNTIF", 2, 2, ([range, crit]) => {
  const hits = criteriaHits(range, crit);
  if (hits) return hits.at.reduce((n, x) => n + x.length, 0);
  const pred = criterion(scal(crit));
  let n = 0;
  for (const v of flat(range)) if (pred(v)) n++;
  return n;
});
def("COUNTIFS", 2, INF, (pairs) => {
  if (pairs.length % 2) throw NA;
  const { mask } = ifsMask(pairs);
  return mask.filter(Boolean).length;
});
def("AVERAGEIF", 2, 3, ([range, crit, avgRange]) => avg(ifNumbers(range, crit, avgRange)));
def("AVERAGEIFS", 3, INF, ([target, ...pairs]) => {
  if (pairs.length % 2) throw NA;
  return avg(numsOnly(ifsValues(target, pairs)));
});
def("MAX", 1, INF, (a) => maxOf(nums(a)));
def("MIN", 1, INF, (a) => minOf(nums(a)));
def("MAXIFS", 3, INF, ([target, ...pairs]) => {
  if (pairs.length % 2) throw NA;
  return maxOf(numsOnly(ifsValues(target, pairs)));
});
def("MINIFS", 3, INF, ([target, ...pairs]) => {
  if (pairs.length % 2) throw NA;
  return minOf(numsOnly(ifsValues(target, pairs)));
});
def("MEDIAN", 1, INF, (a) => median(nums(a)));
def("MODE MODE.SNGL", 1, INF, (a) => mode(nums(a)));
def("LARGE", 2, 2, ([arr, k]) => {
  const xs = nums([arr]).sort((x, y) => y - x);
  const n = Math.ceil(nv(k));
  if (n < 1 || n > xs.length) throw NUM;
  return xs[n - 1];
});
def("SMALL", 2, 2, ([arr, k]) => {
  const xs = nums([arr]).sort((x, y) => x - y);
  const n = Math.ceil(nv(k));
  if (n < 1 || n > xs.length) throw NUM;
  return xs[n - 1];
});
def("RANK RANK.EQ", 2, 3, ([x, ref, order]) => {
  const v = nv(x);
  const xs = nums([ref]);
  if (!xs.some((y) => numEq(y, v))) throw NA;
  const asc = order !== undefined && nv(order) !== 0;
  return 1 + xs.filter((y) => (asc ? y < v : y > v) && !numEq(y, v)).length;
});
def("STDEV STDEV.S", 1, INF, (a) => Math.sqrt(variance(nums(a), true)));
def("STDEVP STDEV.P", 1, INF, (a) => Math.sqrt(variance(nums(a), false)));
def("VAR VAR.S", 1, INF, (a) => variance(nums(a), true));
def("VARP VAR.P", 1, INF, (a) => variance(nums(a), false));
def("PERCENTILE PERCENTILE.INC", 2, 2, ([arr, k]) => percentile(nums([arr]), nv(k)));
def("QUARTILE QUARTILE.INC", 2, 2, ([arr, q]) => {
  const n = Math.trunc(nv(q));
  if (n < 0 || n > 4) throw NUM;
  return percentile(nums([arr]), n / 4);
});

// ---------------------------------------------------------------- logic

def("IF", 1, 3, (args) => {
  const c = ev(args[0]);
  const branch = (i) => (args[i] === undefined ? (i === 1 ? true : false) : ev(args[i]));
  if (isArrLike(c)) {
    const t = branch(1);
    const f = branch(2);
    return broadcast([toMatrix(c), toMatrix(t), toMatrix(f)], (x, a, b) => {
      if (x instanceof FErr) return x;
      try {
        return bool(x) ? a : b;
      } catch (e) {
        return e instanceof FErr ? e : VALUE;
      }
    });
  }
  const v = scal(c);
  if (v instanceof FErr) return v;
  return bool(v) ? branch(1) : branch(2);
}, { lazy: true });
def("IFS", 2, INF, (args) => {
  if (args.length % 2) throw NA;
  for (let i = 0; i < args.length; i += 2) {
    const v = scal(ev(args[i]));
    if (v instanceof FErr) return v;
    if (bool(v)) return ev(args[i + 1]);
  }
  return NA;
}, { lazy: true });
function errCatch(test) {
  return (args) => {
    const v = ev(args[0]);
    if (isArrLike(v)) {
      let alt;
      return toMatrix(v).map((row) => row.map((x) => (test(x) ? (alt ??= scal(ev(args[1]))) : x)));
    }
    const s = v instanceof Ref ? scal(v) : v;
    return test(s) ? ev(args[1]) : v;
  };
}
def("IFERROR", 2, 2, errCatch((x) => x instanceof FErr), { lazy: true });
def("IFNA", 2, 2, errCatch((x) => x === NA), { lazy: true });
function logicVals(args) {
  const out = [];
  for (const a of args) {
    if (a instanceof Ref || Array.isArray(a)) {
      for (const v of flat(a)) {
        if (v instanceof FErr) throw v;
        if (typeof v === "boolean") out.push(v);
        else if (typeof v === "number") out.push(v !== 0);
      }
    } else if (a !== null) out.push(bool(a));
  }
  if (!out.length) throw VALUE;
  return out;
}
def("AND", 1, INF, (a) => logicVals(a).every(Boolean));
def("OR", 1, INF, (a) => logicVals(a).some(Boolean));
def("XOR", 1, INF, (a) => logicVals(a).filter(Boolean).length % 2 === 1);
def("NOT", 1, 1, ([x]) => !bool(x), L);
def("TRUE", 0, 0, () => true);
def("FALSE", 0, 0, () => false);
def("SWITCH", 3, INF, (args) => {
  const v = scal(ev(args[0]));
  if (v instanceof FErr) return v;
  let i = 1;
  for (; i + 1 < args.length; i += 2) {
    const c = scal(ev(args[i]));
    if (c instanceof FErr) return c;
    if (compareValues(v, c) === 0 && typeRank(v ?? 0) === typeRank(c ?? 0)) return ev(args[i + 1]);
  }
  return i < args.length ? ev(args[i]) : NA;
}, { lazy: true });

// ---------------------------------------------------------------- text

function properCase(s) {
  return s.toLowerCase().replace(/(^|[^\p{L}])(\p{L})/gu, (_, a, b) => a + b.toUpperCase());
}
function textArgs(args) {
  const out = [];
  for (const a of args) for (const v of flat(a)) out.push(str(v));
  return out;
}

def("CONCATENATE", 1, INF, (a) => a.map(str).join(""), L);
def("CONCAT", 1, INF, (a) => textArgs(a).join(""));
def("TEXTJOIN", 3, INF, ([d, ignore, ...rest]) => {
  const delim = tv(d);
  const ig = bv(ignore);
  const parts = textArgs(rest).filter((s) => !ig || s !== "");
  return parts.join(delim);
});
def("LEFT", 1, 2, ([t, n]) => {
  const k = n === undefined ? 1 : num(n);
  if (k < 0) throw VALUE;
  return Array.from(str(t)).slice(0, Math.trunc(k)).join("");
}, L);
def("RIGHT", 1, 2, ([t, n]) => {
  const k = Math.trunc(n === undefined ? 1 : num(n));
  if (k < 0) throw VALUE;
  const ch = Array.from(str(t));
  return k === 0 ? "" : ch.slice(Math.max(0, ch.length - k)).join("");
}, L);
def("MID", 3, 3, ([t, s, n]) => {
  const st = Math.trunc(num(s));
  const k = Math.trunc(num(n));
  if (st < 1 || k < 0) throw VALUE;
  return Array.from(str(t)).slice(st - 1, st - 1 + k).join("");
}, L);
def("LEN", 1, 1, ([t]) => Array.from(str(t)).length, L);
def("LOWER", 1, 1, ([t]) => str(t).toLowerCase(), L);
def("UPPER", 1, 1, ([t]) => str(t).toUpperCase(), L);
def("PROPER", 1, 1, ([t]) => properCase(str(t)), L);
def("TRIM", 1, 1, ([t]) => str(t).replace(/ +/g, " ").trim(), L);
def("SUBSTITUTE", 3, 4, ([t, o, n, inst]) => {
  const s = str(t);
  const old = str(o);
  const rep = str(n);
  if (!old) return s;
  if (inst === undefined) return s.split(old).join(rep);
  const k = Math.trunc(num(inst));
  if (k < 1) throw VALUE;
  let idx = -1;
  for (let i = 0; i < k; i++) {
    idx = s.indexOf(old, idx + 1);
    if (idx < 0) return s;
  }
  return s.slice(0, idx) + rep + s.slice(idx + old.length);
}, L);
def("REPLACE", 4, 4, ([t, s, n, r]) => {
  const ch = Array.from(str(t));
  const st = Math.trunc(num(s));
  const k = Math.trunc(num(n));
  if (st < 1 || k < 0) throw VALUE;
  return ch.slice(0, st - 1).join("") + str(r) + ch.slice(st - 1 + k).join("");
}, L);
def("FIND", 2, 3, ([f, w, s]) => {
  const find = str(f);
  const within = str(w);
  const st = s === undefined ? 1 : Math.trunc(num(s));
  if (st < 1 || st > within.length + 1) throw VALUE;
  const i = within.indexOf(find, st - 1);
  if (i < 0) throw VALUE;
  return i + 1;
}, L);
def("SEARCH", 2, 3, ([f, w, s]) => {
  const find = str(f);
  const within = str(w);
  const st = s === undefined ? 1 : Math.trunc(num(s));
  if (st < 1 || st > within.length + 1) throw VALUE;
  const re = wildcardRegex(find, false);
  const m = re.exec(within.slice(st - 1));
  if (!m) throw VALUE;
  return m.index + st;
}, L);
def("REPT", 2, 2, ([t, n]) => {
  const k = Math.trunc(num(n));
  if (k < 0) throw VALUE;
  const s = str(t);
  if (s.length * k > 32767) throw VALUE;
  return s.repeat(k);
}, L);
def("TEXT", 2, 2, ([v, f]) => {
  let x = v;
  if (typeof x === "string") {
    const n = textToNumber(x);
    if (n !== null) x = n;
  }
  if (x === null) x = 0;
  return formatValue(x, str(f));
}, L);
def("VALUE", 1, 1, ([t]) => {
  if (typeof t === "number") return t;
  if (t === null) return 0;
  if (typeof t === "boolean") throw VALUE;
  const n = textToNumber(str(t));
  if (n === null) throw VALUE;
  return n;
}, L);
def("EXACT", 2, 2, ([a, b]) => str(a) === str(b), L);
def("CHAR", 1, 1, ([n]) => {
  const k = Math.trunc(num(n));
  if (k < 1 || k > 65535) throw VALUE;
  return String.fromCharCode(k);
}, L);
def("CODE", 1, 1, ([t]) => {
  const s = str(t);
  if (!s) throw VALUE;
  return s.codePointAt(0);
}, L);
def("SPLIT", 2, 4, ([t, d, each, rm]) => {
  const s = tv(t);
  const delim = tv(d);
  const byEach = each === undefined ? true : bv(each);
  const removeEmpty = rm === undefined ? true : bv(rm);
  let parts;
  if (!delim) parts = [s];
  else if (byEach) {
    const set = new Set(Array.from(delim));
    parts = [""];
    for (const ch of s) {
      if (set.has(ch)) parts.push("");
      else parts[parts.length - 1] += ch;
    }
  } else parts = s.split(delim);
  if (removeEmpty) parts = parts.filter((p) => p !== "");
  if (!parts.length) throw NA;
  return [
    parts.map((p) => {
      if (/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(p.trim())) return Number(p);
      return p;
    }),
  ];
});
function regex(pattern, flags = "") {
  try {
    return new RegExp(pattern, flags);
  } catch {
    throw VALUE;
  }
}
def("REGEXMATCH", 2, 2, ([t, r]) => regex(str(r)).test(str(t)), L);
def("REGEXEXTRACT", 2, 2, ([t, r]) => {
  const m = regex(tv(r)).exec(tv(t));
  if (!m) throw NA;
  if (m.length > 2) return [m.slice(1).map((x) => x ?? "")];
  return m.length === 2 ? m[1] ?? "" : m[0];
});
def("REGEXREPLACE", 3, 3, ([t, r, rep]) => str(t).replace(regex(str(r), "g"), str(rep)), L);

// ---------------------------------------------------------------- date & time

function ymd(serial) {
  if (serial < 0) throw NUM;
  const d = serialToDate(Math.floor(serial));
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), wd: d.getUTCDay() };
}
function secsOf(serial) {
  if (serial < 0) throw NUM;
  let s = Math.round((serial - Math.floor(serial)) * 86400);
  if (s >= 86400) s = 0;
  return s;
}
const dim = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const weekday0 = (serial) => serialToDate(Math.floor(serial)).getUTCDay();
const dateNum = (v) => {
  const n = num(v);
  if (n < 0) throw NUM;
  return n;
};

def("TODAY", 0, 0, () => Math.floor(WB.nowSerial));
def("NOW", 0, 0, () => WB.nowSerial);
def("DATE", 3, 3, ([y, m, d]) => {
  let Y = Math.trunc(num(y));
  if (Y >= 0 && Y < 1900) Y += 1900;
  if (Y < 0 || Y > 9999) throw NUM;
  const s = serialFromParts(Y, Math.trunc(num(m)), Math.trunc(num(d)));
  if (s < 0) throw NUM;
  return s;
}, L);
def("TIME", 3, 3, ([h, m, s]) => {
  const t = Math.trunc(num(h)) * 3600 + Math.trunc(num(m)) * 60 + Math.trunc(num(s));
  if (t < 0) throw NUM;
  return (t % 86400) / 86400;
}, L);
def("YEAR", 1, 1, ([s]) => ymd(dateNum(s)).y, L);
def("MONTH", 1, 1, ([s]) => ymd(dateNum(s)).m, L);
def("DAY", 1, 1, ([s]) => ymd(dateNum(s)).d, L);
def("HOUR", 1, 1, ([s]) => Math.floor(secsOf(dateNum(s)) / 3600), L);
def("MINUTE", 1, 1, ([s]) => Math.floor((secsOf(dateNum(s)) % 3600) / 60), L);
def("SECOND", 1, 1, ([s]) => secsOf(dateNum(s)) % 60, L);
def("WEEKDAY", 1, 2, ([s, t]) => {
  const wd = ymd(dateNum(s)).wd;
  const type = t === undefined ? 1 : Math.trunc(num(t));
  if (type === 1 || type === 17) return wd + 1;
  if (type === 2 || type === 11) return ((wd + 6) % 7) + 1;
  if (type === 3) return (wd + 6) % 7;
  if (type >= 12 && type <= 16) return ((wd - (type - 10) + 7) % 7) + 1;
  throw NUM;
}, L);
def("WEEKNUM", 1, 2, ([s, t]) => {
  const n = Math.floor(dateNum(s));
  const type = t === undefined ? 1 : Math.trunc(num(t));
  const { y } = ymd(n);
  if (type === 21) {
    const wd = (weekday0(n) + 6) % 7;
    const thu = n - wd + 3;
    const ty = ymd(thu).y;
    return Math.floor((thu - serialFromParts(ty, 1, 1)) / 7) + 1;
  }
  let sd;
  if (type === 1 || type === 17) sd = 0;
  else if (type === 2 || type === 11) sd = 1;
  else if (type >= 12 && type <= 16) sd = type - 10;
  else throw NUM;
  const jan1 = serialFromParts(y, 1, 1);
  const off = (weekday0(jan1) - sd + 7) % 7;
  return Math.floor((n - jan1 + off) / 7) + 1;
}, L);
def("DATEDIF", 3, 3, ([s, e, u]) => {
  const a = Math.floor(dateNum(s));
  const b = Math.floor(dateNum(e));
  if (a > b) throw NUM;
  const A = ymd(a);
  const B = ymd(b);
  const months = (B.y - A.y) * 12 + B.m - A.m - (B.d < A.d ? 1 : 0);
  switch (str(u).toUpperCase()) {
    case "Y": return Math.floor(months / 12);
    case "M": return months;
    case "D": return b - a;
    case "YM": return months % 12;
    case "MD": {
      if (B.d >= A.d) return B.d - A.d;
      const pm = B.m === 1 ? 12 : B.m - 1;
      const py = B.m === 1 ? B.y - 1 : B.y;
      return dim(py, pm) - A.d + B.d;
    }
    case "YD": {
      let st = serialFromParts(B.y, A.m, A.d);
      if (st > b) st = serialFromParts(B.y - 1, A.m, A.d);
      return b - st;
    }
    default: throw NUM;
  }
}, L);
def("DAYS", 2, 2, ([e, s]) => Math.floor(num(e)) - Math.floor(num(s)), L);
function addMonths(serial, months, endOfMonth) {
  const A = ymd(serial);
  const total = A.y * 12 + (A.m - 1) + Math.trunc(months);
  const y = Math.floor(total / 12);
  const m = (total % 12) + 1;
  const d = endOfMonth ? dim(y, m) : Math.min(A.d, dim(y, m));
  const r = serialFromParts(y, m, d);
  if (r < 0) throw NUM;
  return r;
}
def("EDATE", 2, 2, ([s, m]) => addMonths(dateNum(s), num(m), false), L);
def("EOMONTH", 2, 2, ([s, m]) => addMonths(dateNum(s), num(m), true), L);
function holidaySet(h) {
  const set = new Set();
  if (h === undefined || h === null) return set;
  for (const v of flat(h)) {
    if (v instanceof FErr) throw v;
    if (typeof v === "number") set.add(Math.floor(v));
    else if (typeof v === "string" && v) set.add(Math.floor(num(v)));
  }
  return set;
}
def("NETWORKDAYS", 2, 3, ([s, e, h]) => {
  let a = Math.floor(dateNum(sv(s)));
  let b = Math.floor(dateNum(sv(e)));
  const hol = holidaySet(h);
  let sign = 1;
  if (a > b) {
    [a, b] = [b, a];
    sign = -1;
  }
  let wd = weekday0(a);
  let n = 0;
  for (let d = a; d <= b; d++) {
    if (wd !== 0 && wd !== 6 && !hol.has(d)) n++;
    wd = (wd + 1) % 7;
  }
  return n * sign;
});
def("WORKDAY", 2, 3, ([s, k, h]) => {
  let d = Math.floor(dateNum(sv(s)));
  let left = Math.trunc(nv(k));
  const hol = holidaySet(h);
  const step = left < 0 ? -1 : 1;
  left = Math.abs(left);
  while (left > 0) {
    d += step;
    const wd = weekday0(d);
    if (wd !== 0 && wd !== 6 && !hol.has(d)) left--;
  }
  return d;
});
def("DATEVALUE", 1, 1, ([t]) => {
  if (typeof t === "number") return Math.floor(t);
  const p = parseInput(str(t).trim());
  if (typeof p.value !== "number" || !p.nf || !/[yd]/i.test(p.nf)) throw VALUE;
  return Math.floor(p.value);
}, L);
def("TIMEVALUE", 1, 1, ([t]) => {
  const p = parseInput(str(t).trim());
  if (typeof p.value !== "number" || !p.nf || !/[hs]/i.test(p.nf)) throw VALUE;
  return p.value - Math.floor(p.value);
}, L);

// ---------------------------------------------------------------- lookup

function lookupEq(x, v, wild) {
  if (typeof v === "string") {
    if (typeof x !== "string") return false;
    if (wild && hasWild(v)) return wildcardRegex(v).test(x);
    return x.toLowerCase() === v.toLowerCase();
  }
  if (typeof v === "number") return typeof x === "number" && numEq(x, v);
  if (typeof v === "boolean") return x === v;
  return x === null || x === "";
}

// 查找只沿一个方向读键。保留区域引用，找到位置后再读取对应的结果格。
function lookupLine(a, vertical) {
  if (a instanceof FErr) throw a;
  const ref = a instanceof Ref ? clipRef(a) : null;
  const matrix = ref ? null : toMatrix(a);
  const h = ref ? ref.r1 - ref.r0 + 1 : matrix.length;
  const w = ref ? ref.c1 - ref.c0 + 1 : matrix[0].length;
  if (vertical === undefined) {
    if (h > 1 && w > 1) throw new FErr(VALUE.code, "lookupVector");
    vertical = w === 1 && !a?.wr;
  }
  const length = vertical ? h : w;
  if (!ref) return { vertical, length, at: (i) => vertical ? matrix[i][0] : matrix[0][i] };
  const { si, c0, r0 } = ref;
  const c1 = vertical ? c0 : ref.c1;
  const r1 = vertical ? ref.r1 : r0;
  const sh = WB.sheets[si];
  if (sh.anchorsPending) ensureSpills(sh, c1, r1);
  return {
    vertical, length, key: [si, c0, r0, c1, r1].join("/"),
    at: (i) => vertical ? readCell(si, c0, r0 + i) : readCell(si, c0 + i, r0),
    // 包含计算中的依赖或尚可能展开的公式时，不缓存临时的空值或循环引用。
    ready: () => !(sh.anchorsPending && sh.anchors.some((x) => x.state !== 2 && x.c <= c1 && x.r <= r1)) &&
      !sh.recList.some((x) => x.state !== 2 && x.r >= r0 && x.r <= r1 && x.c >= c0 && x.c <= c1),
  };
}

// Map 的类型区分和精度须与 lookupEq 相同，例如文本 "1" 不命中数字 1。
function lookupKey(v) {
  if (typeof v === "number") return Number(v.toPrecision(15));
  if (typeof v === "string") return v.toLowerCase();
  return v;
}

// 首次直接查找，重复查询才建索引。索引只存在于本轮计算，不跨文档或版本保留。
function exactLookupIndex(line, reverse) {
  if (line.length < 64 || line.length > MAX_ROWS) return null;
  const cache = WB.lookups ??= { ranges: new Map(), cells: 0, chars: 0 };
  const side = reverse ? "last" : "first";
  if (line[side] !== undefined && line[side] !== null) return line[side];
  let slot = line;
  if (line.key) {
    const prior = cache.ranges.get(line.key);
    if (prior) slot = prior;
    else if (cache.ranges.size < 128 && cache.cells + line.length <= 2 * MAX_ROWS) {
      slot = {};
      cache.ranges.set(line.key, slot);
    }
  }
  if (slot[side] === undefined) {
    slot[side] = null;
    return null;
  }
  if (slot[side] !== null) return slot[side];
  // 批量查询本身也可以复用键的位置。无法跨公式共享时只在当前调用内保留。
  if (slot !== line && (cache.cells + line.length > 2 * MAX_ROWS || !line.ready())) {
    slot = line;
    if (line[side] === undefined) {
      line[side] = null;
      return null;
    }
  }
  const index = new Map();
  const remaining = 4 * 1024 * 1024 - (slot === line ? 0 : cache.chars);
  let chars = 0;
  for (let i = 0; i < line.length; i++) {
    const x = line.at(i);
    if (x instanceof FErr) continue;
    // 空地址也匹配公式返回的空字符串，显式 "" 只匹配文本。
    if (x === "" && (reverse || !index.has(null))) index.set(null, i);
    const k = lookupKey(x);
    if (index.has(k)) {
      if (reverse) index.set(k, i);
      continue;
    }
    if (typeof k === "string") chars += k.length;
    if (chars > remaining) {
      slot[side] = false;
      return null;
    }
    index.set(k, i);
  }
  if (slot !== line) {
    cache.cells += line.length;
    cache.chars += chars;
  }
  slot[side] = index;
  return index;
}

// 逻辑上按升序查找下界。降序数据反向取值，空尾行在反向视图中位于最前。
function binaryLookup(line, val, mode, reverse) {
  const pos = (i) => reverse ? line.length - 1 - i : i;
  function lowerBound(target, hi) {
    let lo = 0;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const x = line.at(pos(mid));
      const before = x === null || x instanceof FErr ? reverse : compareValues(x, target) < 0;
      if (before) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }
  const i = lowerBound(val, line.length);
  if (i < line.length) {
    const x = line.at(pos(i));
    if (lookupEq(x, val, false) || (mode === 1 && typeRank(x) === typeRank(val))) return pos(i);
  }
  if (mode !== -1 || i === 0) return -1;
  const prev = line.at(pos(i - 1));
  if (typeRank(prev) !== typeRank(val)) return -1;
  return pos(lowerBound(prev, i));
}

function xIndex(line, val, mode, search) {
  const reverse = search < 0;
  const wild = mode === 2 && typeof val === "string" && hasWild(val);
  if (Math.abs(search) === 2 && !wild && val !== null) return binaryLookup(line, val, mode, reverse);
  const exact = mode === 0 || mode === 2;
  if (exact && !wild) {
    const index = exactLookupIndex(line, reverse);
    if (index) return index.get(lookupKey(val)) ?? -1;
  }
  let best = -1, candidate;
  for (let i = reverse ? line.length - 1 : 0; i >= 0 && i < line.length; i += reverse ? -1 : 1) {
    const x = line.at(i);
    if (exact) {
      if (lookupEq(x, val, wild)) return i;
      continue;
    }
    if (x === null || typeRank(x) !== typeRank(val)) continue;
    const cmp = compareValues(x, val);
    if (cmp === 0) return i;
    if (cmp * mode > 0 && (best < 0 || compareValues(x, candidate) * mode < 0)) {
      best = i;
      candidate = x;
    }
  }
  return best;
}

function lookupModes(mode, search) {
  const md = onum(mode, 0), sm = onum(search, 1);
  if (![0, -1, 1, 2].includes(md)) throw new FErr(VALUE.code, "matchMode");
  if (![1, -1, 2, -2].includes(sm)) throw new FErr(VALUE.code, "searchMode");
  return [md, sm];
}

// MATCH、VLOOKUP 与 LOOKUP 的近似匹配取不超过界限的最后一个位置。
function sortedIndex(keys, val, direction) {
  let res = -1;
  for (let i = 0; i < keys.length; i++) {
    const x = keys.at(i);
    if (x === null || typeRank(x) !== typeRank(val)) continue;
    if (compareValues(x, val) * direction <= 0) res = i;
    else break;
  }
  return res;
}

function vector(a) {
  const m = toMatrix(a);
  if (m.length === 1) return m[0];
  if (m[0].length === 1) return m.map((r) => r[0]);
  throw NA;
}

function subRef(a, r0, c0, r1, c1) {
  if (a instanceof Ref) return new Ref(a.si, a.c0 + c0, a.r0 + r0, a.c0 + c1, a.r0 + r1);
  const m = toMatrix(a);
  return m.slice(r0, r1 + 1).map((row) => row.slice(c0, c1 + 1));
}

function dims(a) {
  if (a instanceof Ref) {
    const r = a.wc || a.wr ? clipRef(a) : a;
    return { h: r.r1 - r.r0 + 1, w: r.c1 - r.c0 + 1 };
  }
  const m = toMatrix(a);
  return { h: m.length, w: m[0].length };
}

// VLOOKUP / HLOOKUP 的最后一个参数未填时按已排序的表近似匹配。
function tableLookup(vertical) {
  return ([value, table, index, approx]) => {
    const val = sv(value);
    if (table instanceof FErr) throw table;
    const { h, w } = dims(table);
    const offset = Math.trunc(nv(index)) - 1;
    if (offset < 0) throw VALUE;
    if (offset >= (vertical ? w : h)) throw REF;
    const keys = lookupLine(table, vertical);
    const i = approx !== undefined && !bv(approx) ? xIndex(keys, val, 2, 1) : sortedIndex(keys, val, 1);
    if (i < 0) throw NA;
    const r = vertical ? i : offset, c = vertical ? offset : i;
    return table instanceof Ref ? readCell(table.si, table.c0 + c, table.r0 + r) : toMatrix(table)[r][c];
  };
}
def("VLOOKUP", 3, 4, tableLookup(true));
def("HLOOKUP", 3, 4, tableLookup(false));
def("LOOKUP", 2, 3, ([v, look, result]) => {
  const val = sv(v);
  let keys;
  let vals;
  if (result === undefined) {
    const m = toMatrix(look);
    if (m[0].length > m.length) {
      keys = m[0];
      vals = m[m.length - 1];
    } else {
      keys = m.map((r) => r[0]);
      vals = m.map((r) => r[r.length - 1]);
    }
  } else {
    keys = vector(look);
    vals = vector(result);
  }
  const i = sortedIndex(keys, val, 1);
  if (i < 0) throw NA;
  if (i >= vals.length) throw NA;
  return vals[i];
});
def("MATCH", 2, 3, ([v, arr, type]) => {
  const val = sv(v);
  const keys = lookupLine(arr);
  const t = type === undefined ? 1 : Math.trunc(nv(type));
  const i = t === 0 ? xIndex(keys, val, 2, 1) : sortedIndex(keys, val, Math.sign(t));
  if (i < 0) throw NA;
  return i + 1;
});
def("INDEX", 2, 3, ([a, r, c]) => {
  const { h, w } = dims(a);
  let row = Math.trunc(nv(r));
  let col = c === undefined ? 0 : Math.trunc(nv(c));
  if (c === undefined && h === 1 && w > 1) {
    col = row;
    row = 1;
  } else if (c === undefined && w === 1) col = 1;
  if (row < 0 || col < 0 || row > h || col > w) throw REF;
  const r0 = row === 0 ? 0 : row - 1;
  const r1 = row === 0 ? h - 1 : row - 1;
  const c0 = col === 0 ? 0 : col - 1;
  const c1 = col === 0 ? w - 1 : col - 1;
  return subRef(a instanceof Ref && (a.wc || a.wr) ? clipRef(a) : a, r0, c0, r1, c1);
});
// 缺省结果也可以引用整列。只取需要替补的位置，不展开整个区域。
function lookupFallback(value) {
  if (Array.isArray(value)) return (r, c) => pick(value, r, c);
  if (!(value instanceof Ref)) return () => value;
  const { h, w } = dims(value);
  return (r, c) => {
    if (h === 1) r = 0;
    if (w === 1) c = 0;
    if (r >= h || c >= w) return NA;
    return readCell(value.si, value.c0 + c, value.r0 + r);
  };
}
def("XLOOKUP", 3, 6, ([v, look, ret, notFound, mode, search]) => {
  if (v instanceof FErr) throw v;
  if (ret instanceof FErr) throw ret;
  const [md, sm] = lookupModes(mode, search);
  const keys = lookupLine(look);
  const { h, w } = dims(ret);
  const down = keys.vertical;
  // 不同工作表的整列（整行）已用范围可以不同，未使用的结果格为空。
  const whole = down ? look?.wc && ret?.wc : look?.wr && ret?.wr;
  if (!whole && keys.length !== (down ? h : w)) throw new FErr(VALUE.code, down ? "lookupRows" : "lookupCols");
  const missing = notFound ?? NA;
  if (!isArrLike(v)) {
    const i = xIndex(keys, sv(v), md, sm);
    if (i < 0) return missing;
    return down ? subRef(ret, i, 0, i, w - 1) : subRef(ret, 0, i, h - 1, i);
  }

  // 纵向的多个键可一次取回多列，横向的多个键可取回多行。单值结果跟随键矩阵的形状。
  const { h: rows, w: cols } = dims(v);
  const size = down ? w : h;
  if (size > 1 && (down ? cols : rows) > 1) throw new FErr(VALUE.code, down ? "lookupKeyColumn" : "lookupKeyRow");
  if (rows * cols * size > 1e6) throw NUM;
  const values = toMatrix(v);
  const result = Array.from({ length: down ? rows : rows * size }, () => []);
  const matrix = ret instanceof Ref ? null : toMatrix(ret);
  let fallback;
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const value = values[r][c];
    const i = value instanceof FErr ? -1 : xIndex(keys, value, md, sm);
    for (let j = 0; j < size; j++) {
      const y = down ? r : r + j, x = down ? c + j : c;
      if (i < 0) {
        result[y][x] = value instanceof FErr ? value : (fallback ??= lookupFallback(missing))(y, x);
      } else {
        const row = down ? i : j, col = down ? j : i;
        result[y][x] = matrix ? matrix[row][col] : readCell(ret.si, ret.c0 + col, ret.r0 + row);
      }
    }
  }
  return result;
});
def("CHOOSE", 2, INF, (args) => {
  const i = Math.trunc(num(scal(ev(args[0]))));
  if (i < 1 || i >= args.length) return VALUE;
  return ev(args[i]);
}, { lazy: true });
def("ROW", 0, 1, ([r]) => {
  if (r === undefined) return CTX.r + 1;
  if (!(r instanceof Ref)) throw VALUE;
  const x = r.wc ? clipRef(r) : r;
  if (x.r0 === x.r1) return x.r0 + 1;
  const out = [];
  for (let i = x.r0; i <= x.r1; i++) out.push([i + 1]);
  return out;
});
def("COLUMN", 0, 1, ([r]) => {
  if (r === undefined) return CTX.c + 1;
  if (!(r instanceof Ref)) throw VALUE;
  const x = r.wr ? clipRef(r) : r;
  if (x.c0 === x.c1) return x.c0 + 1;
  const row = [];
  for (let i = x.c0; i <= x.c1; i++) row.push(i + 1);
  return [row];
});
def("ROWS", 1, 1, ([a]) => (a instanceof Ref ? a.r1 - a.r0 + 1 : toMatrix(a).length));
def("COLUMNS", 1, 1, ([a]) => (a instanceof Ref ? a.c1 - a.c0 + 1 : toMatrix(a)[0].length));
def("OFFSET", 3, 5, ([base, rows, cols, h, w]) => {
  if (!(base instanceof Ref)) throw VALUE;
  const b = base.wc || base.wr ? clipRef(base) : base;
  const r0 = b.r0 + Math.trunc(nv(rows));
  const c0 = b.c0 + Math.trunc(nv(cols));
  const H = h === undefined || h === null ? b.r1 - b.r0 + 1 : Math.trunc(nv(h));
  const W = w === undefined || w === null ? b.c1 - b.c0 + 1 : Math.trunc(nv(w));
  if (H < 1 || W < 1) throw REF;
  if (r0 < 0 || c0 < 0 || r0 + H - 1 > MAX_ROW || c0 + W - 1 > MAX_COL) throw REF;
  return new Ref(b.si, c0, r0, c0 + W - 1, r0 + H - 1);
});
def("INDIRECT", 1, 2, ([t, a1]) => {
  const text = tv(t).trim();
  const isA1 = a1 === undefined ? true : bv(a1);
  if (!isA1) {
    const m = /^(?:(?:'((?:[^']|'')+)'|([^!]+))!)?R(\d+)C(\d+)$/i.exec(text);
    if (!m) throw REF;
    const sheet = m[1] ? m[1].replace(/''/g, "'") : m[2];
    const si = sheet ? sheetIndex(sheet) : CTX.si;
    if (si < 0 || Number(m[3]) < 1 || Number(m[4]) < 1) throw REF;
    return new Ref(si, Number(m[4]) - 1, Number(m[3]) - 1, Number(m[4]) - 1, Number(m[3]) - 1);
  }
  const toks = tokenize(text).filter((x) => x.type !== "ws");
  if (toks.length === 1 && toks[0].type === "name") {
    const ref = namedRef(toks[0]);
    if (!(ref instanceof Ref)) throw REF;
    return ref;
  }
  if (toks.length !== 1 || toks[0].type !== "ref") throw REF;
  const n = refNode(toks[0]);
  const si = n.sheet === null ? CTX.si : sheetIndex(n.sheet);
  if (si < 0) throw REF;
  return new Ref(si, n.c0, n.r0, n.c1, n.r1, n.wc, n.wr);
});
def("ADDRESS", 2, 5, ([r, c, abs, a1, sheet]) => {
  const row = Math.trunc(num(r));
  const col = Math.trunc(num(c));
  if (row < 1 || col < 1 || row > MAX_ROW + 1 || col > MAX_COL + 1) throw VALUE;
  const k = abs === undefined || abs === null ? 1 : Math.trunc(num(abs));
  if (k < 1 || k > 4) throw VALUE;
  const isA1 = a1 === undefined || a1 === null ? true : bool(a1);
  const absRow = k === 1 || k === 2;
  const absCol = k === 1 || k === 3;
  let s;
  if (isA1) s = `${absCol ? "$" : ""}${colName(col - 1)}${absRow ? "$" : ""}${row}`;
  else s = `R${absRow ? row : `[${row}]`}C${absCol ? col : `[${col}]`}`;
  if (sheet !== undefined && sheet !== null) s = `${quoteSheetName(str(sheet))}!${s}`;
  return s;
}, L);

// ---------------------------------------------------------------- info

def("ISBLANK", 1, 1, ([v]) => v === null, { lift: true, errOk: true });
def("ISNUMBER", 1, 1, ([v]) => typeof v === "number", { lift: true, errOk: true });
def("ISTEXT", 1, 1, ([v]) => typeof v === "string", { lift: true, errOk: true });
def("ISNONTEXT", 1, 1, ([v]) => typeof v !== "string", { lift: true, errOk: true });
def("ISERROR", 1, 1, ([v]) => v instanceof FErr, { lift: true, errOk: true });
def("ISERR", 1, 1, ([v]) => v instanceof FErr && v !== NA, { lift: true, errOk: true });
def("ISNA", 1, 1, ([v]) => v === NA, { lift: true, errOk: true });
def("ISLOGICAL", 1, 1, ([v]) => typeof v === "boolean", { lift: true, errOk: true });
def("ISEVEN", 1, 1, ([v]) => {
  if (typeof v === "boolean") throw VALUE;
  return Math.trunc(num(v)) % 2 === 0;
}, L);
def("ISODD", 1, 1, ([v]) => {
  if (typeof v === "boolean") throw VALUE;
  return Math.abs(Math.trunc(num(v)) % 2) === 1;
}, L);
def("NA", 0, 0, () => NA);

// ---------------------------------------------------------------- dynamic arrays

function sortCmp(a, b, desc) {
  const na = a === null || a === undefined;
  const nb = b === null || b === undefined;
  if (na || nb) return na === nb ? 0 : na ? 1 : -1;
  const ra = typeRank(a);
  const rb = typeRank(b);
  let c;
  if (ra !== rb) c = ra - rb;
  else if (ra === 0) c = a - b;
  else if (ra === 1) {
    const x = a.toLowerCase();
    const y = b.toLowerCase();
    c = x < y ? -1 : x > y ? 1 : 0;
  } else if (ra === 2) c = (a ? 1 : 0) - (b ? 1 : 0);
  else c = 0;
  return desc ? -c : c;
}
const transpose = (m) => m[0].map((_, j) => m.map((r) => r[j]));

def("FILTER", 2, 3, ([arr, inc, empty]) => {
  const m = toMatrix(arr);
  const im = toMatrix(inc);
  const test = (x) => {
    if (x instanceof FErr) throw x;
    if (typeof x === "string") throw VALUE;
    return bool(x);
  };
  let out;
  if (im[0].length === 1 && im.length === m.length) out = m.filter((_, i) => test(im[i][0]));
  else if (im.length === 1 && im[0].length === m[0].length) {
    const keep = im[0].map(test);
    out = m.map((r) => r.filter((_, j) => keep[j]));
    if (!out[0].length) out = [];
  } else throw VALUE;
  if (!out.length) {
    if (empty !== undefined) return empty;
    throw NA;
  }
  return out;
});
def("SORT", 1, 4, ([arr, idx, ord, byCol]) => {
  let m = toMatrix(arr);
  const col = byCol !== undefined && byCol !== null && bv(byCol);
  if (col) m = transpose(m);
  const k = idx === undefined || idx === null ? 1 : Math.trunc(nv(idx));
  const o = ord === undefined || ord === null ? 1 : Math.trunc(nv(ord));
  if (k < 1 || k > m[0].length || (o !== 1 && o !== -1)) throw VALUE;
  const sorted = m.map((r, i) => [r, i]).sort((a, b) => sortCmp(a[0][k - 1], b[0][k - 1], o === -1) || a[1] - b[1]).map((x) => x[0]);
  return col ? transpose(sorted) : sorted;
});
def("UNIQUE", 1, 3, ([arr, byCol, once]) => {
  let m = toMatrix(arr);
  const col = byCol !== undefined && byCol !== null && bv(byCol);
  const exactlyOnce = once !== undefined && once !== null && bv(once);
  if (col) m = transpose(m);
  const keyOf = (r) => JSON.stringify(r.map((v) => (typeof v === "string" ? "s" + v.toLowerCase() : v instanceof FErr ? "e" + v.code : typeof v === "number" ? "n" + Number(v.toPrecision(15)) : String(v))));
  const counts = new Map();
  const firsts = [];
  for (const r of m) {
    const k = keyOf(r);
    if (!counts.has(k)) {
      counts.set(k, 0);
      firsts.push([k, r]);
    }
    counts.set(k, counts.get(k) + 1);
  }
  const out = firsts.filter(([k]) => !exactlyOnce || counts.get(k) === 1).map(([, r]) => r);
  if (!out.length) throw NA;
  return col ? transpose(out) : out;
});
def("SEQUENCE", 1, 4, ([r, c, s, st]) => {
  const rows = Math.trunc(nv(r));
  const cols = c === undefined || c === null ? 1 : Math.trunc(nv(c));
  const start = s === undefined || s === null ? 1 : nv(s);
  const step = st === undefined || st === null ? 1 : nv(st);
  if (rows < 1 || cols < 1) throw VALUE;
  if (rows * cols > 1e6) throw NUM;
  const out = [];
  for (let i = 0; i < rows; i++) {
    const row = [];
    for (let j = 0; j < cols; j++) row.push(start + (i * cols + j) * step);
    out.push(row);
  }
  return out;
});
def("TRANSPOSE", 1, 1, ([a]) => transpose(toMatrix(a)));
def("ARRAYFORMULA", 1, 1, ([a]) => (isArrLike(a) ? toMatrix(a) : a));

// ================================================================ extended library (飞书函数全集)

// ---------------------------------------------------------------- shared helpers

const isNil = (a) => a === undefined || a === null;
/** Optional scalar number / bool / text argument (raw, non-lifted args). */
const onum = (a, d) => (isNil(a) ? d : nv(a));
const obool = (a, d) => (isNil(a) ? d : bv(a));
const otext = (a, d) => (isNil(a) ? d : tv(a));
/** Optional lifted (already scalar) args. */
const lnum = (a, d) => (isNil(a) ? d : num(a));
const lbool = (a, d) => (isNil(a) ? d : bool(a));
const int = (x) => Math.trunc(x);
const clean15 = (x) => (Number.isFinite(x) ? Number(x.toPrecision(15)) : x);
function chk(cond, err = NUM) {
  if (!cond) throw err;
}
/** Pairs of numbers from two same-sized ranges (both cells numeric). */
function pairNums(ya, xa) {
  const y = flat(ya);
  const x = flat(xa);
  if (y.length !== x.length) throw NA;
  const ys = [];
  const xs = [];
  for (let i = 0; i < y.length; i++) {
    if (y[i] instanceof FErr) throw y[i];
    if (x[i] instanceof FErr) throw x[i];
    if (typeof y[i] === "number" && typeof x[i] === "number") {
      ys.push(y[i]);
      xs.push(x[i]);
    }
  }
  return [ys, xs];
}
/** Numeric matrix (every cell must be a number). */
function numMatrix(a) {
  return toMatrix(a).map((r) =>
    r.map((v) => {
      if (v instanceof FErr) throw v;
      if (typeof v !== "number") throw VALUE;
      return v;
    }),
  );
}
function scalarOf(v) {
  if (v instanceof Ref) return v.single ? readCell(v.si, v.c0, v.r0) : VALUE;
  if (Array.isArray(v)) return v.length === 1 && v[0].length === 1 ? v[0][0] : VALUE;
  if (v instanceof Lambda) return VALUE;
  return v === OMITTED ? null : v;
}
const valueKey = (v) =>
  typeof v === "string" ? "s" + v.toLowerCase() : v instanceof FErr ? "e" + v.code : typeof v === "number" ? "n" + Number(v.toPrecision(15)) : String(v);

// ---------------------------------------------------------------- special functions

const LANCZOS = [
  0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905,
  -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7,
];
function lgamma(x) {
  if (x < 0.5) return Math.log(Math.PI / Math.abs(Math.sin(Math.PI * x))) - lgamma(1 - x);
  if (Number.isInteger(x) && x <= 171) {
    let r = 0;
    for (let i = 2; i < x; i++) r += Math.log(i);
    return r;
  }
  x -= 1;
  let a = LANCZOS[0];
  const t = x + 7.5;
  for (let i = 1; i < 9; i++) a += LANCZOS[i] / (x + i);
  return 0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(t) - t + Math.log(a);
}
function gammaFn(x) {
  if (Number.isInteger(x)) {
    if (x <= 0) throw NUM;
    if (x <= 171) {
      let r = 1;
      for (let i = 2; i < x; i++) r *= i;
      return r;
    }
    return Infinity;
  }
  if (x < 0.5) return Math.PI / (Math.sin(Math.PI * x) * gammaFn(1 - x));
  if (x > 140) return Math.exp(lgamma(x));
  x -= 1;
  let a = LANCZOS[0];
  const t = x + 7.5;
  for (let i = 1; i < 9; i++) a += LANCZOS[i] / (x + i);
  return Math.sqrt(2 * Math.PI) * Math.pow(t, x + 0.5) * Math.exp(-t) * a;
}
const TINY = 1e-300;
/** Regularized lower incomplete gamma P(a, x). */
function gammaP(a, x) {
  if (x <= 0) return 0;
  if (x < a + 1) {
    let ap = a;
    let del = 1 / a;
    let s = del;
    for (let n = 0; n < 10000; n++) {
      ap += 1;
      del *= x / ap;
      s += del;
      if (Math.abs(del) < Math.abs(s) * 1e-17) break;
    }
    return s * Math.exp(-x + a * Math.log(x) - lgamma(a));
  }
  return 1 - gammaQcf(a, x);
}
/** Regularized upper incomplete gamma Q(a, x). */
function gammaQ(a, x) {
  if (x <= 0) return 1;
  if (x < a + 1) return 1 - gammaP(a, x);
  return gammaQcf(a, x);
}
function gammaQcf(a, x) {
  let b = x + 1 - a;
  let c = 1 / TINY;
  let d = 1 / b;
  let h = d;
  for (let i = 1; i < 10000; i++) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b;
    if (Math.abs(d) < TINY) d = TINY;
    c = b + an / c;
    if (Math.abs(c) < TINY) c = TINY;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < 1e-17) break;
  }
  return Math.exp(-x + a * Math.log(x) - lgamma(a)) * h;
}
function betacf(a, b, x) {
  const qab = a + b;
  const qap = a + 1;
  const qam = a - 1;
  let c = 1;
  let d = 1 - (qab * x) / qap;
  if (Math.abs(d) < TINY) d = TINY;
  d = 1 / d;
  let h = d;
  for (let m = 1; m < 10000; m++) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < TINY) d = TINY;
    c = 1 + aa / c;
    if (Math.abs(c) < TINY) c = TINY;
    d = 1 / d;
    h *= d * c;
    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < TINY) d = TINY;
    c = 1 + aa / c;
    if (Math.abs(c) < TINY) c = TINY;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < 1e-17) break;
  }
  return h;
}
const lbeta = (a, b) => lgamma(a) + lgamma(b) - lgamma(a + b);
/** Regularized incomplete beta I_x(a, b). */
function ibeta(x, a, b) {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const bt = Math.exp(-lbeta(a, b) + a * Math.log(x) + b * Math.log1p(-x));
  if (x < (a + 1) / (a + b + 2)) return (bt * betacf(a, b, x)) / a;
  return 1 - (bt * betacf(b, a, 1 - x)) / b;
}
/** 1 - I_x(a, b) without cancellation. */
const ibetac = (x, a, b) => ibeta(1 - x, b, a);
function erf(x) {
  if (x === 0) return 0;
  if (x < 0) return -erf(-x);
  if (x > 6) return 1;
  if (x > 0.5) return 1 - erfc(x);
  return gammaP(0.5, x * x);
}
function erfc(x) {
  if (x < 0) return 2 - erfc(-x);
  if (x < 0.5) return 1 - erf(x);
  if (x > 27) return 0;
  return gammaQ(0.5, x * x);
}
const normCdf = (z) => 0.5 * erfc(-z / Math.SQRT2);
const normPdf = (z) => Math.exp(-0.5 * z * z) / Math.sqrt(2 * Math.PI);
function normInv(p) {
  if (p <= 0 || p >= 1) throw NUM;
  const a = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2, -3.066479806614716e1, 2.506628277459239];
  const b = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1];
  const c = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416];
  const pl = 0.02425;
  let x;
  if (p < pl) {
    const q = Math.sqrt(-2 * Math.log(p));
    x = (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  } else if (p <= 1 - pl) {
    const q = p - 0.5;
    const r = q * q;
    x = ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
  } else {
    const q = Math.sqrt(-2 * Math.log(1 - p));
    x = -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  for (let i = 0; i < 2; i++) {
    const e = (p < 0.5 ? normCdf(x) - p : -(normCdf(-x) - (1 - p)));
    const u = e * Math.sqrt(2 * Math.PI) * Math.exp((x * x) / 2);
    x = x - u / (1 + (x * u) / 2);
  }
  return x;
}
/** Solve f(x) = target for increasing f on [lo, hi] (hi grows if needed). */
function solveInc(f, target, lo, hi, hiMax = 1e300) {
  let flo = f(lo);
  if (flo > target) return lo;
  let fhi = f(hi);
  while (fhi < target && hi < hiMax) {
    lo = hi;
    hi *= 2;
    fhi = f(hi);
  }
  if (fhi < target) throw NUM;
  for (let i = 0; i < 300; i++) {
    const mid = (lo + hi) / 2;
    if (mid === lo || mid === hi) break;
    if (f(mid) < target) lo = mid;
    else hi = mid;
    if (hi - lo <= Math.abs(mid) * 1e-16) break;
  }
  return (lo + hi) / 2;
}

// ---------------------------------------------------------------- math & trig

const PI = Math.PI;
function trig(names, f, check) {
  def(names, 1, 1, ([x]) => {
    const n = num(x);
    if (check) check(n);
    return f(n);
  }, L);
}
trig("SIN", Math.sin);
trig("COS", Math.cos);
trig("TAN", Math.tan);
trig("ASIN", Math.asin, (n) => chk(n >= -1 && n <= 1));
trig("ACOS", Math.acos, (n) => chk(n >= -1 && n <= 1));
trig("ATAN", Math.atan);
trig("SINH", Math.sinh);
trig("COSH", Math.cosh);
trig("TANH", Math.tanh);
trig("ASINH", Math.asinh);
trig("ACOSH", Math.acosh, (n) => chk(n >= 1));
trig("ATANH", Math.atanh, (n) => chk(n > -1 && n < 1));
trig("COT", (n) => 1 / Math.tan(n), (n) => chk(n !== 0, DIV0));
trig("COTH", (n) => 1 / Math.tanh(n), (n) => chk(n !== 0, DIV0));
trig("CSC", (n) => 1 / Math.sin(n), (n) => chk(n !== 0, DIV0));
trig("CSCH", (n) => 1 / Math.sinh(n), (n) => chk(n !== 0, DIV0));
trig("SEC", (n) => 1 / Math.cos(n));
trig("SECH", (n) => 1 / Math.cosh(n));
trig("ACOT", (n) => PI / 2 - Math.atan(n));
trig("ACOTH", (n) => 0.5 * Math.log((n + 1) / (n - 1)), (n) => chk(Math.abs(n) > 1));
trig("DEGREES", (n) => (n * 180) / PI);
trig("RADIANS", (n) => (n * PI) / 180);
trig("SQRTPI", (n) => Math.sqrt(n * PI), (n) => chk(n >= 0));
def("ATAN2", 2, 2, ([x, y]) => {
  const a = num(x);
  const b = num(y);
  if (a === 0 && b === 0) throw DIV0;
  return Math.atan2(b, a);
}, L);
function combin(n, k) {
  n = int(n);
  k = int(k);
  chk(n >= 0 && k >= 0 && n >= k);
  k = Math.min(k, n - k);
  let r = 1;
  for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i;
  return Math.round(r) === r || r > 1e15 ? r : Math.round(r);
}
def("COMBIN", 2, 2, ([n, k]) => combin(num(n), num(k)), L);
def("COMBINA", 2, 2, ([n, k]) => {
  const N = int(num(n));
  const K = int(num(k));
  chk(N >= 0 && K >= 0);
  if (N === 0 && K === 0) return 1;
  if (N === 0) return 0;
  return combin(N + K - 1, K);
}, L);
def("FACTDOUBLE", 1, 1, ([x]) => {
  const n = int(num(x));
  chk(n >= -1);
  let r = 1;
  for (let i = n; i > 1; i -= 2) r *= i;
  return r;
}, L);
def("MULTINOMIAL", 1, INF, (a) => {
  const xs = nums(a).map(int);
  chk(xs.every((x) => x >= 0));
  let total = 0;
  let r = 1;
  for (const x of xs) {
    total += x;
    r *= combin(total, x);
  }
  return r;
});
def("MROUND", 2, 2, ([a, b]) => {
  const n = num(a);
  const m = num(b);
  if (m === 0) return 0;
  if (n * m < 0) throw NUM;
  const q = Number((n / m).toPrecision(15));
  return clean15(Math.sign(q) * Math.round(Math.abs(q)) * m);
}, L);
function stepRound(n, s, f) {
  if (s === 0) return 0;
  const q = Number((n / s).toPrecision(15));
  return clean15(f(q) * s);
}
def("CEILING.MATH", 1, 3, ([x, s, m]) => {
  const n = num(x);
  const sig = Math.abs(lnum(s, 1));
  const md = lnum(m, 0);
  if (n >= 0 || md === 0) return stepRound(n, sig, Math.ceil);
  return stepRound(n, sig, Math.floor);
}, L);
def("FLOOR.MATH", 1, 3, ([x, s, m]) => {
  const n = num(x);
  const sig = Math.abs(lnum(s, 1));
  const md = lnum(m, 0);
  if (n >= 0 || md === 0) return stepRound(n, sig, Math.floor);
  return stepRound(n, sig, Math.ceil);
}, L);
def("CEILING.PRECISE ISO.CEILING", 1, 2, ([x, s]) => stepRound(num(x), Math.abs(lnum(s, 1)), Math.ceil), L);
def("FLOOR.PRECISE", 1, 2, ([x, s]) => stepRound(num(x), Math.abs(lnum(s, 1)), Math.floor), L);
def("SUMSQ", 1, INF, (a) => nums(a).reduce((s, x) => s + x * x, 0));
function sumPairs(f) {
  return ([a, b]) => {
    const x = flat(a);
    const y = flat(b);
    if (x.length !== y.length) throw NA;
    let s = 0;
    for (let i = 0; i < x.length; i++) {
      if (x[i] instanceof FErr) throw x[i];
      if (y[i] instanceof FErr) throw y[i];
      if (typeof x[i] === "number" && typeof y[i] === "number") s += f(x[i], y[i]);
    }
    return s;
  };
}
def("SUMX2MY2", 2, 2, sumPairs((x, y) => x * x - y * y));
def("SUMX2PY2", 2, 2, sumPairs((x, y) => x * x + y * y));
def("SUMXMY2", 2, 2, sumPairs((x, y) => (x - y) ** 2));
def("SERIESSUM", 4, 4, ([x, n, m, coeffs]) => {
  const X = nv(x);
  const N = nv(n);
  const M = nv(m);
  let s = 0;
  flat(coeffs).forEach((a, i) => {
    if (a instanceof FErr) throw a;
    s += num(a) * Math.pow(X, N + i * M);
  });
  return s;
});
def("RANDARRAY", 0, 5, ([r, c, lo, hi, whole]) => {
  const rows = int(onum(r, 1));
  const cols = int(onum(c, 1));
  const a = onum(lo, 0);
  const b = onum(hi, 1);
  const w = obool(whole, false);
  if (rows < 1 || cols < 1 || a > b) throw VALUE;
  if (rows * cols > 1e6) throw NUM;
  const out = [];
  for (let i = 0; i < rows; i++) {
    const row = [];
    for (let j = 0; j < cols; j++) {
      if (w) {
        const L0 = Math.ceil(a);
        const H0 = Math.floor(b);
        if (L0 > H0) throw VALUE;
        row.push(L0 + Math.floor(Math.random() * (H0 - L0 + 1)));
      } else row.push(a + Math.random() * (b - a));
    }
    out.push(row);
  }
  return out;
});
def("COUNTUNIQUE", 1, INF, (a) => {
  const seen = new Set();
  for (const x of a)
    for (const v of flat(x)) {
      if (v === null || v === "" || v === undefined) continue;
      seen.add(typeof v === "string" ? "s" + v : valueKey(v));
    }
  return seen.size;
});
def("FLATTEN", 1, INF, (a) => {
  const out = [];
  for (const x of a) for (const v of flat(x)) out.push([v]);
  return out;
});
def("MMULT", 2, 2, ([a, b]) => {
  const A = numMatrix(a);
  const B = numMatrix(b);
  if (A[0].length !== B.length) throw VALUE;
  return A.map((row) => B[0].map((_, j) => row.reduce((s, v, k) => s + v * B[k][j], 0)));
});
function luDecompose(m) {
  const n = m.length;
  const a = m.map((r) => r.slice());
  const perm = [...Array(n).keys()];
  let sign = 1;
  for (let k = 0; k < n; k++) {
    let p = k;
    for (let i = k + 1; i < n; i++) if (Math.abs(a[i][k]) > Math.abs(a[p][k])) p = i;
    if (a[p][k] === 0) return { a, perm, sign: 0 };
    if (p !== k) {
      [a[p], a[k]] = [a[k], a[p]];
      [perm[p], perm[k]] = [perm[k], perm[p]];
      sign = -sign;
    }
    for (let i = k + 1; i < n; i++) {
      const f = (a[i][k] /= a[k][k]);
      for (let j = k + 1; j < n; j++) a[i][j] -= f * a[k][j];
    }
  }
  return { a, perm, sign };
}
function squareMatrix(x) {
  const m = numMatrix(x);
  if (m.length !== m[0].length) throw VALUE;
  return m;
}
def("MDETERM", 1, 1, ([x]) => {
  const m = squareMatrix(x);
  const { a, sign } = luDecompose(m);
  if (!sign) return 0;
  let d = sign;
  for (let i = 0; i < m.length; i++) d *= a[i][i];
  return clean15(d);
});
function invertMatrix(m) {
  const n = m.length;
  const a = m.map((r, i) => [...r, ...Array.from({ length: n }, (_, j) => (i === j ? 1 : 0))]);
  for (let k = 0; k < n; k++) {
    let p = k;
    for (let i = k + 1; i < n; i++) if (Math.abs(a[i][k]) > Math.abs(a[p][k])) p = i;
    if (Math.abs(a[p][k]) < 1e-300) throw NUM;
    [a[p], a[k]] = [a[k], a[p]];
    const piv = a[k][k];
    for (let j = 0; j < 2 * n; j++) a[k][j] /= piv;
    for (let i = 0; i < n; i++) {
      if (i === k) continue;
      const f = a[i][k];
      if (f) for (let j = 0; j < 2 * n; j++) a[i][j] -= f * a[k][j];
    }
  }
  return a.map((r) => r.slice(n));
}
def("MINVERSE", 1, 1, ([x]) => {
  const m = squareMatrix(x);
  const { sign } = luDecompose(m);
  if (!sign) throw NUM;
  return invertMatrix(m).map((r) => r.map(clean15));
});
def("MUNIT", 1, 1, ([x]) => {
  const n = int(nv(x));
  if (n < 1) throw VALUE;
  if (n > 1000) throw NUM;
  return Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? 1 : 0)));
});
const ROMAN_CH = "MDCLXVI";
const ROMAN_V = [1000, 500, 100, 50, 10, 5, 1];
function toRoman(val, mode) {
  let s = "";
  const maxIdx = ROMAN_V.length - 1;
  for (let i = 0; i <= maxIdx / 2; i++) {
    let idx = 2 * i;
    const digit = Math.floor(val / ROMAN_V[idx]);
    if (digit % 5 === 4) {
      const idx2 = digit === 4 ? idx - 1 : idx - 2;
      let steps = 0;
      while (steps < mode && idx < maxIdx) {
        steps++;
        if (ROMAN_V[idx2] - ROMAN_V[idx + 1] <= val) idx++;
        else steps = mode;
      }
      s += ROMAN_CH[idx] + ROMAN_CH[idx2];
      val = val + ROMAN_V[idx] - ROMAN_V[idx2];
    } else {
      if (digit > 4) s += ROMAN_CH[idx - 1];
      s += ROMAN_CH[idx].repeat(digit % 5);
      val %= ROMAN_V[idx];
    }
  }
  return s;
}
def("ROMAN", 1, 2, ([x, f]) => {
  const n = int(num(x));
  let mode = 0;
  if (typeof f === "boolean") mode = f ? 0 : 4;
  else if (!isNil(f)) mode = int(num(f));
  chk(n >= 0 && n < 4000 && mode >= 0 && mode <= 4, VALUE);
  return toRoman(n, mode);
}, L);
def("ARABIC", 1, 1, ([t]) => {
  let s = str(t).trim().toUpperCase();
  if (!s) return 0;
  let neg = false;
  if (s[0] === "-") {
    neg = true;
    s = s.slice(1);
  }
  if (!/^[MDCLXVI]+$/.test(s)) throw VALUE;
  let total = 0;
  for (let i = 0; i < s.length; i++) {
    const v = ROMAN_V[ROMAN_CH.indexOf(s[i])];
    const nx = i + 1 < s.length ? ROMAN_V[ROMAN_CH.indexOf(s[i + 1])] : 0;
    total += v < nx ? -v : v;
  }
  return neg ? -total : total;
}, L);
def("BASE", 2, 3, ([x, r, ml]) => {
  const n = int(num(x));
  const radix = int(num(r));
  const minLen = int(lnum(ml, 0));
  chk(n >= 0 && n < 2 ** 53 && radix >= 2 && radix <= 36 && minLen >= 0 && minLen <= 255);
  return n.toString(radix).toUpperCase().padStart(minLen, "0");
}, L);
def("DECIMAL", 2, 2, ([t, r]) => {
  const s = str(t).trim().toUpperCase();
  const radix = int(num(r));
  chk(radix >= 2 && radix <= 36);
  if (s.length > 255) throw VALUE;
  let n = 0;
  for (const ch of s) {
    const d = parseInt(ch, 36);
    if (Number.isNaN(d) || d >= radix) throw NUM;
    n = n * radix + d;
  }
  return n;
}, L);

// AGGREGATE(函数代码, 选项, 范围...)
const AGG_FNS = {
  1: (xs) => avg(xs), 2: (xs) => xs.length, 4: (xs) => maxOf(xs), 5: (xs) => minOf(xs), 6: (xs) => xs.reduce((a, b) => a * b, 1),
  7: (xs) => Math.sqrt(variance(xs, true)), 8: (xs) => Math.sqrt(variance(xs, false)), 9: sum, 10: (xs) => variance(xs, true),
  11: (xs) => variance(xs, false), 12: median, 13: mode,
};
def("AGGREGATE", 3, INF, ([code, options, ...refs]) => {
  const f = int(nv(code));
  const opt0 = isNil(options) ? 0 : int(nv(options));
  if (f < 1 || f > 19 || opt0 < 0 || opt0 > 7) throw VALUE;
  const skipNested = opt0 <= 3;
  const skipErr = [2, 3, 6, 7].includes(opt0);
  const kArg = f >= 14 ? refs.pop() : undefined;
  const vals = [];
  for (const a of refs) {
    if (a instanceof Ref) {
      const r = clipRef(a);
      const sh = WB.sheets[r.si];
      for (let row = r.r0; row <= r.r1; row++) {
        if (skipAggregateRow(r.si, row, opt0 % 2 === 1)) continue;
        for (let c = r.c0; c <= r.c1; c++) {
          const rec = sh.recs.get(colName(c) + (row + 1));
          if (skipNested && rec && /\b(SUBTOTAL|AGGREGATE)\s*\(/i.test(rec.src)) continue;
          vals.push(readCell(r.si, c, row));
        }
      }
    } else vals.push(...flat(a));
  }
  const xs = [];
  let nonEmpty = 0;
  for (const v of vals) {
    if (v instanceof FErr) {
      if (skipErr) continue;
      throw v;
    }
    if (v !== null) nonEmpty++;
    if (typeof v === "number") xs.push(v);
  }
  if (f === 3) return nonEmpty;
  if (f <= 13) return AGG_FNS[f](xs);
  if (kArg === undefined) throw VALUE;
  const k = nv(kArg);
  if (f === 14 || f === 15) {
    const s = xs.slice().sort((a, b) => (f === 14 ? b - a : a - b));
    const n = Math.ceil(k);
    if (n < 1 || n > s.length) throw NUM;
    return s[n - 1];
  }
  if (f === 16) return percentile(xs, k);
  if (f === 17) {
    chk(k >= 0 && k <= 4);
    return percentile(xs, int(k) / 4);
  }
  if (f === 18) return percentileExc(xs, k);
  chk(k >= 1 && k <= 3);
  return percentileExc(xs, int(k) / 4);
});

// ---------------------------------------------------------------- operator functions

def("ADD", 2, 2, ([a, b]) => BINOPS["+"](a, b), L);
def("MINUS", 2, 2, ([a, b]) => BINOPS["-"](a, b), L);
def("MULTIPLY", 2, 2, ([a, b]) => BINOPS["*"](a, b), L);
def("DIVIDE", 2, 2, ([a, b]) => BINOPS["/"](a, b), L);
def("POW", 2, 2, ([a, b]) => BINOPS["^"](num(a), num(b)), L);
def("EQ", 2, 2, ([a, b]) => BINOPS["="](a, b), L);
def("NE", 2, 2, ([a, b]) => BINOPS["<>"](a, b), L);
def("GT", 2, 2, ([a, b]) => BINOPS[">"](a, b), L);
def("GTE", 2, 2, ([a, b]) => BINOPS[">="](a, b), L);
def("LT", 2, 2, ([a, b]) => BINOPS["<"](a, b), L);
def("LTE", 2, 2, ([a, b]) => BINOPS["<="](a, b), L);
def("UMINUS", 1, 1, ([a]) => -num(a), L);
def("UPLUS", 1, 1, ([a]) => (a === null ? 0 : a), L);
def("UNARY_PERCENT", 1, 1, ([a]) => num(a) / 100, L);
def("ISBETWEEN", 3, 5, ([v, lo, hi, li, hiInc]) => {
  const a = compareValues(v, lo);
  const b = compareValues(v, hi);
  const loOk = lbool(li, true) ? a >= 0 : a > 0;
  const hiOk = lbool(hiInc, true) ? b <= 0 : b < 0;
  return loOk && hiOk;
}, L);

// ---------------------------------------------------------------- engineering: bases & bits

const BASE_LIMITS = { 2: 512, 8: 2 ** 29, 16: 2 ** 39 };
function baseText(v) {
  if (typeof v === "number") return numText(int(v));
  if (typeof v === "boolean") throw VALUE;
  return str(v).trim();
}
function parseBaseNum(v, radix) {
  const s = baseText(v);
  if (s.length > 10) throw NUM;
  if (!s) return 0;
  const re = radix === 2 ? /^[01]+$/ : radix === 8 ? /^[0-7]+$/ : /^[0-9a-fA-F]+$/;
  if (!re.test(s)) throw NUM;
  const n = parseInt(s, radix);
  const half = BASE_LIMITS[radix];
  return s.length === 10 && n >= half ? n - 2 * half : n;
}
function toBaseText(n, radix, places) {
  const half = BASE_LIMITS[radix];
  n = int(n);
  if (n < -half || n >= half) throw NUM;
  if (n < 0) return (n + 2 * half).toString(radix).toUpperCase();
  const s = n.toString(radix).toUpperCase();
  if (isNil(places)) return s;
  const p = int(num(places));
  if (p < 0 || p > 10) throw NUM;
  if (s.length > p) throw NUM;
  return s.padStart(p, "0");
}
const BASES = { BIN: 2, OCT: 8, DEC: 10, HEX: 16 };
for (const [fromName, from] of Object.entries(BASES))
  for (const [toName, to] of Object.entries(BASES)) {
    if (from === to) continue;
    const name = `${fromName}2${toName}`;
    if (to === 10) def(name, 1, 1, ([v]) => parseBaseNum(v, from), L);
    else
      def(name, 1, 2, ([v, places]) => {
        let n;
        if (from === 10) {
          n = num(v);
          if (typeof v === "string" && !/^\s*-?\d+(\.\d*)?\s*$/.test(v)) throw VALUE;
        } else n = parseBaseNum(v, from);
        return toBaseText(n, to, places);
      }, L);
  }
function bitArg(v) {
  const n = num(v);
  if (n < 0 || n >= 2 ** 48 || n !== Math.floor(n)) throw NUM;
  return BigInt(n);
}
def("BITAND", 2, 2, ([a, b]) => Number(bitArg(a) & bitArg(b)), L);
def("BITOR", 2, 2, ([a, b]) => Number(bitArg(a) | bitArg(b)), L);
def("BITXOR", 2, 2, ([a, b]) => Number(bitArg(a) ^ bitArg(b)), L);
function shift(n, s) {
  const x = bitArg(n);
  const k = int(num(s));
  if (Math.abs(k) > 53) throw NUM;
  const r = k >= 0 ? x << BigInt(k) : x >> BigInt(-k);
  if (r >= 2n ** 48n) throw NUM;
  return Number(r);
}
def("BITLSHIFT", 2, 2, ([n, s]) => shift(n, num(s)), L);
def("BITRSHIFT", 2, 2, ([n, s]) => shift(n, -num(s)), L);
def("DELTA", 1, 2, ([a, b]) => (num(a) === lnum(b, 0) ? 1 : 0), L);
def("GESTEP", 1, 2, ([a, b]) => (num(a) >= lnum(b, 0) ? 1 : 0), L);
def("ERF", 1, 2, ([a, b]) => (isNil(b) ? erf(num(a)) : erf(num(b)) - erf(num(a))), L);
def("ERF.PRECISE", 1, 1, ([a]) => erf(num(a)), L);
def("ERFC ERFC.PRECISE", 1, 1, ([a]) => erfc(num(a)), L);

// ---------------------------------------------------------------- engineering: complex numbers

function parseComplex(v) {
  if (typeof v === "number") return { re: v, im: 0, sfx: null };
  if (v === null) return { re: 0, im: 0, sfx: null };
  if (typeof v === "boolean") throw VALUE;
  const s = str(v).replace(/\s+/g, "");
  if (s === "") return { re: 0, im: 0, sfx: null };
  const NUMP = "(?:\\d+\\.?\\d*|\\.\\d+)(?:[eE][+-]?\\d+)?";
  let m = new RegExp(`^([+-]?${NUMP})$`).exec(s);
  if (m) return { re: Number(m[1]), im: 0, sfx: null };
  m = new RegExp(`^([+-]?${NUMP})?([+-])?(${NUMP})?([ij])$`).exec(s);
  if (!m) throw NUM;
  const [, a, sign, b, sfx] = m;
  if (a !== undefined && sign === undefined) {
    // "3i" (no real part) or "-2.5j"
    return { re: 0, im: Number(a), sfx };
  }
  const mag = b === undefined ? 1 : Number(b);
  const im = sign === "-" ? -mag : mag;
  return { re: a === undefined ? 0 : Number(a), im, sfx };
}
function fmtComplex(z, sfx = "i") {
  let { re, im } = z;
  if (!Number.isFinite(re) || !Number.isFinite(im)) throw NUM;
  re = clean15(re);
  im = clean15(im);
  if (Math.abs(re) < 1e-300) re = 0;
  if (Math.abs(im) < 1e-300) im = 0;
  if (im === 0) return numText(re);
  const imTxt = im === 1 ? "" : im === -1 ? "-" : numText(im);
  if (re === 0) return imTxt + sfx;
  return numText(re) + (im > 0 ? "+" : "") + imTxt + sfx;
}
function sfxOf(zs) {
  let s = null;
  for (const z of zs) {
    if (!z.sfx) continue;
    if (s && s !== z.sfx) throw VALUE;
    s = z.sfx;
  }
  return s || "i";
}
const C = {
  add: (a, b) => ({ re: a.re + b.re, im: a.im + b.im }),
  sub: (a, b) => ({ re: a.re - b.re, im: a.im - b.im }),
  mul: (a, b) => ({ re: a.re * b.re - a.im * b.im, im: a.re * b.im + a.im * b.re }),
  div: (a, b) => {
    const d = b.re * b.re + b.im * b.im;
    if (d === 0) throw NUM;
    return { re: (a.re * b.re + a.im * b.im) / d, im: (a.im * b.re - a.re * b.im) / d };
  },
  abs: (a) => Math.hypot(a.re, a.im),
  arg: (a) => Math.atan2(a.im, a.re),
  exp: (a) => ({ re: Math.exp(a.re) * Math.cos(a.im), im: Math.exp(a.re) * Math.sin(a.im) }),
  ln: (a) => {
    if (a.re === 0 && a.im === 0) throw NUM;
    return { re: Math.log(Math.hypot(a.re, a.im)), im: Math.atan2(a.im, a.re) };
  },
  sin: (a) => ({ re: Math.sin(a.re) * Math.cosh(a.im), im: Math.cos(a.re) * Math.sinh(a.im) }),
  cos: (a) => ({ re: Math.cos(a.re) * Math.cosh(a.im), im: -Math.sin(a.re) * Math.sinh(a.im) }),
  sinh: (a) => ({ re: Math.sinh(a.re) * Math.cos(a.im), im: Math.cosh(a.re) * Math.sin(a.im) }),
  cosh: (a) => ({ re: Math.cosh(a.re) * Math.cos(a.im), im: Math.sinh(a.re) * Math.sin(a.im) }),
};
const ONE = { re: 1, im: 0 };
function imFn(name, f, ret = "c") {
  def(name, 1, 1, ([v]) => {
    const z = parseComplex(v);
    const r = f(z);
    return ret === "c" ? fmtComplex(r, z.sfx || "i") : r;
  }, L);
}
imFn("IMABS", C.abs, "n");
imFn("IMREAL", (z) => z.re, "n");
imFn("IMAGINARY", (z) => z.im, "n");
imFn("IMARGUMENT", (z) => {
  if (z.re === 0 && z.im === 0) throw DIV0;
  return C.arg(z);
}, "n");
imFn("IMCONJUGATE", (z) => ({ re: z.re, im: -z.im }));
imFn("IMCOS", C.cos);
imFn("IMSIN", C.sin);
imFn("IMCOSH", C.cosh);
imFn("IMSINH", C.sinh);
imFn("IMTAN", (z) => C.div(C.sin(z), C.cos(z)));
imFn("IMTANH", (z) => C.div(C.sinh(z), C.cosh(z)));
imFn("IMCOT", (z) => C.div(C.cos(z), C.sin(z)));
imFn("IMCOTH", (z) => C.div(C.cosh(z), C.sinh(z)));
imFn("IMSEC", (z) => C.div(ONE, C.cos(z)));
imFn("IMSECH", (z) => C.div(ONE, C.cosh(z)));
imFn("IMCSC", (z) => C.div(ONE, C.sin(z)));
imFn("IMCSCH", (z) => C.div(ONE, C.sinh(z)));
imFn("IMEXP", C.exp);
imFn("IMLN", C.ln);
imFn("IMLOG10", (z) => {
  const l = C.ln(z);
  return { re: l.re / Math.LN10, im: l.im / Math.LN10 };
});
imFn("IMLOG2", (z) => {
  const l = C.ln(z);
  return { re: l.re / Math.LN2, im: l.im / Math.LN2 };
});
imFn("IMSQRT", (z) => {
  const r = Math.sqrt(C.abs(z));
  const t = C.arg(z) / 2;
  return { re: r * Math.cos(t), im: r * Math.sin(t) };
});
def("IMLOG", 2, 2, ([v, b]) => {
  const z = parseComplex(v);
  const base = num(b);
  chk(base > 0 && base !== 1);
  const l = C.ln(z);
  const lb = Math.log(base);
  return fmtComplex({ re: l.re / lb, im: l.im / lb }, z.sfx || "i");
}, L);
def("IMPOWER", 2, 2, ([v, p]) => {
  const z = parseComplex(v);
  const n = num(p);
  if (z.re === 0 && z.im === 0) {
    if (n <= 0) throw NUM;
    return "0";
  }
  const r = Math.pow(C.abs(z), n);
  const t = C.arg(z) * n;
  return fmtComplex({ re: r * Math.cos(t), im: r * Math.sin(t) }, z.sfx || "i");
}, L);
def("IMDIV", 2, 2, ([a, b]) => {
  const x = parseComplex(a);
  const y = parseComplex(b);
  return fmtComplex(C.div(x, y), sfxOf([x, y]));
}, L);
def("IMSUB", 2, 2, ([a, b]) => {
  const x = parseComplex(a);
  const y = parseComplex(b);
  return fmtComplex(C.sub(x, y), sfxOf([x, y]));
}, L);
function complexArgs(args) {
  const zs = [];
  for (const a of args)
    for (const v of flat(a)) {
      if (v instanceof FErr) throw v;
      if (v === null && (a instanceof Ref || Array.isArray(a))) continue;
      zs.push(parseComplex(v));
    }
  return zs;
}
def("IMSUM", 1, INF, (args) => {
  const zs = complexArgs(args);
  return fmtComplex(zs.reduce(C.add, { re: 0, im: 0 }), sfxOf(zs));
});
def("IMPRODUCT", 1, INF, (args) => {
  const zs = complexArgs(args);
  return fmtComplex(zs.reduce(C.mul, ONE), sfxOf(zs));
});
def("COMPLEX", 2, 3, ([r, i, s]) => {
  const sfx = isNil(s) || s === "" ? "i" : str(s);
  if (sfx !== "i" && sfx !== "j") throw VALUE;
  return fmtComplex({ re: num(r), im: num(i) }, sfx);
}, L);

// ---------------------------------------------------------------- engineering: Bessel functions

function simpson(f, a, b, n) {
  if (n % 2) n++;
  const h = (b - a) / n;
  let s = f(a) + f(b);
  for (let i = 1; i < n; i++) s += (i % 2 ? 4 : 2) * f(a + i * h);
  return (s * h) / 3;
}
function besselJ(x, n) {
  // J_n(x) = 1/π ∫_0^π cos(nθ - x sinθ) dθ  (periodic integrand: trapezoid is spectrally exact)
  const N = 2 * Math.ceil(Math.abs(x)) + 2 * n + 64;
  const h = PI / N;
  let s = 0.5 * (Math.cos(0) + Math.cos(n * PI));
  for (let k = 1; k < N; k++) {
    const t = k * h;
    s += Math.cos(n * t - x * Math.sin(t));
  }
  return (s * h) / PI;
}
function besselI(x, n) {
  const N = 2 * Math.ceil(Math.abs(x)) + 2 * n + 64;
  const h = PI / N;
  let s = 0.5 * (Math.exp(x) + Math.exp(-x) * Math.cos(n * PI));
  for (let k = 1; k < N; k++) {
    const t = k * h;
    s += Math.exp(x * Math.cos(t)) * Math.cos(n * t);
  }
  return (s * h) / PI;
}
function besselK(x, n) {
  // K_n(x) = ∫_0^∞ exp(-x cosh t) cosh(n t) dt  (even integrand: trapezoid)
  const h = 0.02;
  let s = 0.5 * Math.exp(-x);
  for (let k = 1; k < 1e6; k++) {
    const t = k * h;
    const e = -x * Math.cosh(t) + n * t;
    const term = Math.exp(e) * 0.5 * (1 + Math.exp(-2 * n * t));
    s += term;
    if (e < -745 || (term < s * 1e-18 && x * Math.cosh(t) > n * t + 50)) break;
  }
  return s * h;
}
function besselY(x, n) {
  const N = 200 * (Math.ceil(x + n) + 4);
  const a = simpson((t) => Math.sin(x * Math.sin(t) - n * t), 0, PI, N) / PI;
  let T = 1;
  while (x * Math.sinh(T) - n * T < 60) T += 0.5;
  const sg = n % 2 ? -1 : 1;
  const b = simpson((t) => (Math.exp(n * t - x * Math.sinh(t)) + sg * Math.exp(-n * t - x * Math.sinh(t))), 0, T, Math.ceil(T * 2000)) / PI;
  return a - b;
}
function besselDef(name, f, positive) {
  def(name, 2, 2, ([x, n]) => {
    const X = num(x);
    const N = int(num(n));
    if (N < 0) throw NUM;
    if (positive && X <= 0) throw NUM;
    return f(X, N);
  }, L);
}
besselDef("BESSELJ", besselJ);
besselDef("BESSELI", besselI);
besselDef("BESSELK", besselK, true);
besselDef("BESSELY", besselY, true);

// ---------------------------------------------------------------- CONVERT

const SI_PREFIX = {
  Y: 1e24, Z: 1e21, E: 1e18, P: 1e15, T: 1e12, G: 1e9, M: 1e6, k: 1e3, h: 1e2, da: 1e1, e: 1e1,
  d: 1e-1, c: 1e-2, m: 1e-3, u: 1e-6, n: 1e-9, p: 1e-12, f: 1e-15, a: 1e-18, z: 1e-21, y: 1e-24,
};
const BIN_PREFIX = { Yi: 2 ** 80, Zi: 2 ** 70, Ei: 2 ** 60, Pi: 2 ** 50, Ti: 2 ** 40, Gi: 2 ** 30, Mi: 2 ** 20, ki: 2 ** 10 };
const LY = 9460730472580800;
const MI = 1609.344;
const NMI = 1852;
const PICA = 0.0254 / 72;
// unit -> [category, factor to base, prefixable, power]
const UNITS = {};
function unit(names, cat, f, pre = false, pow = 1) {
  for (const n of names.split(" ")) UNITS[n] = [cat, f, pre, pow];
}
unit("g", "mass", 1, true);
unit("sg", "mass", 14593.902937206364);
unit("lbm", "mass", 453.59237);
unit("u", "mass", 1.66053906660e-24, true);
unit("ozm", "mass", 28.349523125);
unit("grain", "mass", 0.06479891);
unit("cwt shweight", "mass", 45359.237);
unit("uk_cwt lcwt hweight", "mass", 50802.34544);
unit("stone", "mass", 6350.29318);
unit("ton", "mass", 907184.74);
unit("uk_ton LTON brton", "mass", 1016046.9088);
unit("m", "len", 1, true);
unit("mi", "len", MI);
unit("Nmi", "len", NMI);
unit("in", "len", 0.0254);
unit("ft", "len", 0.3048);
unit("yd", "len", 0.9144);
unit("ang", "len", 1e-10, true);
unit("ell", "len", 1.143);
unit("ly", "len", LY, true);
unit("parsec pc", "len", 3.0856775814913673e16, true);
unit("Picapt Pica", "len", PICA);
unit("pica", "len", 0.0254 / 6);
unit("survey_mi", "len", 1609.3472186944373);
unit("yr", "time", 31557600, true);
unit("day d", "time", 86400, true);
unit("hr", "time", 3600, true);
unit("mn min", "time", 60, true);
unit("sec s", "time", 1, true);
unit("Pa p", "pres", 1, true);
unit("atm at", "pres", 101325, true);
unit("mmHg", "pres", 133.322, true);
unit("psi", "pres", 6894.757293168361);
unit("Torr", "pres", 133.32236842105263);
unit("N", "force", 1, true);
unit("dyn dy", "force", 1e-5, true);
unit("lbf", "force", 4.4482216152605);
unit("pond", "force", 0.00980665, true);
unit("J", "energy", 1, true);
unit("e", "energy", 1e-7, true);
unit("c", "energy", 4.184, true);
unit("cal", "energy", 4.1868, true);
unit("eV ev", "energy", 1.602176634e-19, true);
unit("HPh hh", "energy", 2684519.537696173);
unit("Wh wh", "energy", 3600, true);
unit("flb", "energy", 0.0421401100938048);
unit("BTU btu", "energy", 1055.05585262);
unit("HP h", "power", 745.6998715822702);
unit("PS", "power", 735.49875);
unit("W w", "power", 1, true);
unit("T", "mag", 1, true);
unit("ga", "mag", 1e-4, true);
unit("tsp", "vol", 4.92892159375e-6);
unit("tspm", "vol", 5e-6);
unit("tbs", "vol", 1.478676478125e-5);
unit("oz", "vol", 2.95735295625e-5);
unit("cup", "vol", 2.365882365e-4);
unit("pt us_pt", "vol", 4.73176473e-4);
unit("uk_pt", "vol", 5.6826125e-4);
unit("qt", "vol", 9.46352946e-4);
unit("uk_qt", "vol", 1.1365225e-3);
unit("gal", "vol", 3.785411784e-3);
unit("uk_gal", "vol", 4.54609e-3);
unit("l L lt", "vol", 1e-3, true);
unit("ang3 ang^3", "vol", 1e-10, true, 3);
unit("barrel", "vol", 0.158987294928);
unit("bushel", "vol", 0.03523907016688);
unit("ft3 ft^3", "vol", 0.3048, false, 3);
unit("in3 in^3", "vol", 0.0254, false, 3);
unit("ly3 ly^3", "vol", LY, false, 3);
unit("m3 m^3", "vol", 1, true, 3);
unit("mi3 mi^3", "vol", MI, false, 3);
unit("yd3 yd^3", "vol", 0.9144, false, 3);
unit("Nmi3 Nmi^3", "vol", NMI, false, 3);
unit("Picapt3 Picapt^3 Pica3 Pica^3", "vol", PICA, false, 3);
unit("GRT regton", "vol", 2.8316846592);
unit("MTON", "vol", 1.13267386368);
unit("uk_acre", "area", 4046.8564224);
unit("us_acre", "area", 4046.872609874252);
unit("ang2 ang^2", "area", 1e-10, true, 2);
unit("ar", "area", 100, true);
unit("ft2 ft^2", "area", 0.3048, false, 2);
unit("ha", "area", 10000);
unit("in2 in^2", "area", 0.0254, false, 2);
unit("ly2 ly^2", "area", LY, false, 2);
unit("m2 m^2", "area", 1, true, 2);
unit("Morgen", "area", 2500);
unit("mi2 mi^2", "area", MI, false, 2);
unit("Nmi2 Nmi^2", "area", NMI, false, 2);
unit("Picapt2 Pica2 Pica^2 Picapt^2", "area", PICA, false, 2);
unit("yd2 yd^2", "area", 0.9144, false, 2);
unit("bit", "info", 1, "bin");
unit("byte", "info", 8, "bin");
unit("admkn", "speed", 0.514773333);
unit("kn", "speed", NMI / 3600);
unit("m/h m/hr", "speed", 1 / 3600, true);
unit("m/s m/sec", "speed", 1, true);
unit("mph", "speed", 0.44704);
const TEMPS = {
  C: [(x) => x + 273.15, (k) => k - 273.15], cel: null, F: [(x) => ((x - 32) * 5) / 9 + 273.15, (k) => ((k - 273.15) * 9) / 5 + 32], fah: null,
  K: [(x) => x, (k) => k], kel: null, Rank: [(x) => (x * 5) / 9, (k) => (k * 9) / 5], Reau: [(x) => x * 1.25 + 273.15, (k) => (k - 273.15) * 0.8],
};
TEMPS.cel = TEMPS.C;
TEMPS.fah = TEMPS.F;
TEMPS.kel = TEMPS.K;
function lookupUnit(u) {
  if (UNITS[u]) {
    const [cat, f, , pw] = UNITS[u];
    return { cat, f: f ** pw };
  }
  for (const [p, mult] of [...Object.entries(BIN_PREFIX), ...Object.entries(SI_PREFIX)]) {
    if (!u.startsWith(p) || u.length === p.length) continue;
    const base = UNITS[u.slice(p.length)];
    if (!base) continue;
    const [cat, f, pre, pw] = base;
    if (!pre) continue;
    if (BIN_PREFIX[p] && pre !== "bin") continue;
    return { cat, f: (f * mult) ** pw };
  }
  return null;
}
def("CONVERT", 3, 3, ([v, from, to]) => {
  const x = num(v);
  const a = str(from);
  const b = str(to);
  if (TEMPS[a] || TEMPS[b]) {
    const ta = TEMPS[a] ?? (a.length > 1 && SI_PREFIX[a[0]] && a.slice(1) === "K" ? [(y) => y * SI_PREFIX[a[0]], null] : null);
    const tb = TEMPS[b] ?? (b.length > 1 && SI_PREFIX[b[0]] && b.slice(1) === "K" ? [null, (k) => k / SI_PREFIX[b[0]]] : null);
    if (!ta || !tb) throw NA;
    return clean15(tb[1](ta[0](x)));
  }
  const ua = lookupUnit(a);
  const ub = lookupUnit(b);
  if (!ua || !ub || ua.cat !== ub.cat) throw NA;
  return clean15((x * ua.f) / ub.f);
}, L);

// ---------------------------------------------------------------- statistics: descriptive

def("MAXA", 1, INF, (a) => maxOf(nums(a, "a")));
def("MINA", 1, INF, (a) => minOf(nums(a, "a")));
def("STDEVA", 1, INF, (a) => Math.sqrt(variance(nums(a, "a"), true)));
def("STDEVPA", 1, INF, (a) => Math.sqrt(variance(nums(a, "a"), false)));
def("VARA", 1, INF, (a) => variance(nums(a, "a"), true));
def("VARPA", 1, INF, (a) => variance(nums(a, "a"), false));
def("AVEDEV", 1, INF, (a) => {
  const xs = nums(a);
  if (!xs.length) throw NUM;
  const m = avg(xs);
  return xs.reduce((s, x) => s + Math.abs(x - m), 0) / xs.length;
});
def("DEVSQ", 1, INF, (a) => {
  const xs = nums(a);
  if (!xs.length) throw NUM;
  const m = avg(xs);
  return xs.reduce((s, x) => s + (x - m) ** 2, 0);
});
def("GEOMEAN", 1, INF, (a) => {
  const xs = nums(a);
  if (!xs.length || xs.some((x) => x <= 0)) throw NUM;
  return Math.exp(xs.reduce((s, x) => s + Math.log(x), 0) / xs.length);
});
def("HARMEAN", 1, INF, (a) => {
  const xs = nums(a);
  if (!xs.length || xs.some((x) => x <= 0)) throw NUM;
  return xs.length / xs.reduce((s, x) => s + 1 / x, 0);
});
def("KURT", 1, INF, (a) => {
  const xs = nums(a);
  const n = xs.length;
  if (n < 4) throw DIV0;
  const m = avg(xs);
  const sd = Math.sqrt(variance(xs, true));
  if (sd === 0) throw DIV0;
  const s4 = xs.reduce((s, x) => s + ((x - m) / sd) ** 4, 0);
  return ((n * (n + 1)) / ((n - 1) * (n - 2) * (n - 3))) * s4 - (3 * (n - 1) ** 2) / ((n - 2) * (n - 3));
});
def("SKEW", 1, INF, (a) => {
  const xs = nums(a);
  const n = xs.length;
  if (n < 3) throw DIV0;
  const m = avg(xs);
  const sd = Math.sqrt(variance(xs, true));
  if (sd === 0) throw DIV0;
  return (n / ((n - 1) * (n - 2))) * xs.reduce((s, x) => s + ((x - m) / sd) ** 3, 0);
});
def("SKEW.P", 1, INF, (a) => {
  const xs = nums(a);
  const n = xs.length;
  if (n < 1) throw DIV0;
  const m = avg(xs);
  const sd = Math.sqrt(variance(xs, false));
  if (sd === 0) throw DIV0;
  return xs.reduce((s, x) => s + ((x - m) / sd) ** 3, 0) / n;
});
def("TRIMMEAN", 2, 2, ([arr, p]) => {
  const xs = nums([arr]).sort((x, y) => x - y);
  const pct = nv(p);
  if (pct < 0 || pct >= 1 || !xs.length) throw NUM;
  const k = Math.floor((xs.length * pct) / 2);
  return avg(xs.slice(k, xs.length - k));
});
def("AVERAGE.WEIGHTED", 2, INF, (a) => {
  if (a.length % 2) throw NA;
  let s = 0;
  let w = 0;
  for (let i = 0; i < a.length; i += 2) {
    const v = flat(a[i]);
    const ws = flat(a[i + 1]);
    if (v.length !== ws.length) throw VALUE;
    for (let k = 0; k < v.length; k++) {
      const x = toNumV(v[k]);
      const y = toNumV(ws[k]);
      if (x instanceof FErr) throw x;
      if (y instanceof FErr) throw y;
      if (y < 0) throw NUM;
      s += x * y;
      w += y;
    }
  }
  if (w === 0) throw DIV0;
  return s / w;
});
def("MODE.MULT", 1, INF, (a) => {
  const xs = nums(a);
  const counts = new Map();
  for (const x of xs) counts.set(x, (counts.get(x) ?? 0) + 1);
  let best = 1;
  for (const c of counts.values()) if (c > best) best = c;
  if (best < 2) throw NA;
  const out = [];
  for (const [x, c] of counts) if (c === best) out.push([x]);
  return out;
});
function percentileExc(xs, k) {
  const n = xs.length;
  if (!n) throw NUM;
  const pos = k * (n + 1);
  if (k <= 0 || k >= 1 || pos < 1 || pos > n) throw NUM;
  const s = xs.slice().sort((a, b) => a - b);
  const lo = Math.floor(pos);
  return lo >= n ? s[n - 1] : s[lo - 1] + (s[lo] - s[lo - 1]) * (pos - lo);
}
def("PERCENTILE.EXC", 2, 2, ([arr, k]) => percentileExc(nums([arr]), nv(k)));
def("QUARTILE.EXC", 2, 2, ([arr, q]) => {
  const n = int(nv(q));
  if (n < 1 || n > 3) throw NUM;
  return percentileExc(nums([arr]), n / 4);
});
function percentRank(arr, x, sig, exc) {
  const s = nums([arr]).sort((a, b) => a - b);
  const v = nv(x);
  const d = isNil(sig) ? 3 : int(nv(sig));
  if (!s.length || d < 1) throw NUM;
  const n = s.length;
  if (v < s[0] || v > s[n - 1]) throw NA;
  let r;
  const less = s.filter((y) => y < v).length;
  if (s.some((y) => y === v)) r = exc ? (less + 1) / (n + 1) : n === 1 ? 1 : less / (n - 1);
  else {
    const lo = s[less - 1];
    const hi = s[less];
    const frac = (v - lo) / (hi - lo);
    r = exc ? (less + frac) / (n + 1) : (less - 1 + frac) / (n - 1);
  }
  const p = 10 ** d;
  return Math.floor(Number((r * p).toPrecision(12))) / p;
}
def("PERCENTRANK PERCENTRANK.INC", 2, 3, ([arr, x, sig]) => percentRank(arr, x, sig, false));
def("PERCENTRANK.EXC", 2, 3, ([arr, x, sig]) => percentRank(arr, x, sig, true));
def("RANK.AVG", 2, 3, ([x, ref, order]) => {
  const v = nv(x);
  const xs = nums([ref]);
  const eq = xs.filter((y) => numEq(y, v)).length;
  if (!eq) throw NA;
  const asc = !isNil(order) && nv(order) !== 0;
  const before = xs.filter((y) => (asc ? y < v : y > v) && !numEq(y, v)).length;
  return before + (eq + 1) / 2;
});
def("FREQUENCY", 2, 2, ([data, bins]) => {
  const xs = nums([data]);
  const bs = nums([bins]);
  const order = bs.map((b, i) => [b, i]).sort((a, b) => a[0] - b[0]);
  const counts = new Array(bs.length + 1).fill(0);
  for (const x of xs) {
    let k = order.findIndex(([b]) => x <= b);
    counts[k < 0 ? bs.length : order[k][1]]++;
  }
  return counts.map((c) => [c]);
});
def("PROB", 3, 4, ([xr, pr, lo, hi]) => {
  const xs = flat(xr);
  const ps = flat(pr);
  if (xs.length !== ps.length) throw NA;
  const a = nv(lo);
  const b = isNil(hi) ? a : nv(hi);
  let total = 0;
  let s = 0;
  for (let i = 0; i < xs.length; i++) {
    const p = ps[i];
    if (p instanceof FErr) throw p;
    if (typeof p !== "number") continue;
    if (p < 0 || p > 1) throw NUM;
    total += p;
    const x = xs[i];
    if (typeof x === "number" && x >= a && x <= b) s += p;
  }
  if (Math.abs(total - 1) > 1e-7) throw NUM;
  return s;
});
def("STANDARDIZE", 3, 3, ([x, m, s]) => {
  const sd = num(s);
  if (sd <= 0) throw NUM;
  return (num(x) - num(m)) / sd;
}, L);
def("FISHER", 1, 1, ([x]) => {
  const n = num(x);
  chk(n > -1 && n < 1);
  return Math.atanh(n);
}, L);
def("FISHERINV", 1, 1, ([x]) => Math.tanh(num(x)), L);
def("PERMUT", 2, 2, ([n, k]) => {
  const N = int(num(n));
  const K = int(num(k));
  chk(N >= 0 && K >= 0 && N >= K);
  let r = 1;
  for (let i = 0; i < K; i++) r *= N - i;
  return r;
}, L);
def("PERMUTATIONA", 2, 2, ([n, k]) => {
  const N = int(num(n));
  const K = int(num(k));
  chk(N >= 0 && K >= 0);
  return N ** K;
}, L);
def("MARGINOFERROR", 2, 2, ([r, c]) => {
  const xs = nums([r]);
  const conf = nv(c);
  chk(conf > 0 && conf < 1);
  if (xs.length < 2) throw DIV0;
  return (tInv((1 + conf) / 2, xs.length - 1) * Math.sqrt(variance(xs, true))) / Math.sqrt(xs.length);
});

// ---------------------------------------------------------------- statistics: regression

function regStats(ys, xs) {
  const n = ys.length;
  if (n < 1) throw DIV0;
  const my = sum(ys) / n;
  const mx = sum(xs) / n;
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (let i = 0; i < n; i++) {
    sxy += (xs[i] - mx) * (ys[i] - my);
    sxx += (xs[i] - mx) ** 2;
    syy += (ys[i] - my) ** 2;
  }
  return { n, my, mx, sxy, sxx, syy };
}
def("CORREL PEARSON", 2, 2, ([y, x]) => {
  const { sxy, sxx, syy } = regStats(...pairNums(y, x));
  if (sxx === 0 || syy === 0) throw DIV0;
  return sxy / Math.sqrt(sxx * syy);
});
def("RSQ", 2, 2, ([y, x]) => {
  const { sxy, sxx, syy } = regStats(...pairNums(y, x));
  if (sxx === 0 || syy === 0) throw DIV0;
  return (sxy * sxy) / (sxx * syy);
});
def("COVAR COVARIANCE.P", 2, 2, ([y, x]) => {
  const { sxy, n } = regStats(...pairNums(y, x));
  return sxy / n;
});
def("COVARIANCE.S", 2, 2, ([y, x]) => {
  const { sxy, n } = regStats(...pairNums(y, x));
  if (n < 2) throw DIV0;
  return sxy / (n - 1);
});
def("SLOPE", 2, 2, ([y, x]) => {
  const { sxy, sxx } = regStats(...pairNums(y, x));
  if (sxx === 0) throw DIV0;
  return sxy / sxx;
});
def("INTERCEPT", 2, 2, ([y, x]) => {
  const { sxy, sxx, my, mx } = regStats(...pairNums(y, x));
  if (sxx === 0) throw DIV0;
  return my - (sxy / sxx) * mx;
});
def("STEYX", 2, 2, ([y, x]) => {
  const { sxy, sxx, syy, n } = regStats(...pairNums(y, x));
  if (n < 3 || sxx === 0) throw DIV0;
  return Math.sqrt((syy - (sxy * sxy) / sxx) / (n - 2));
});
def("FORECAST FORECAST.LINEAR", 3, 3, ([x0, y, x]) => {
  const t = nv(x0);
  const { sxy, sxx, my, mx } = regStats(...pairNums(y, x));
  if (sxx === 0) throw DIV0;
  const b = sxy / sxx;
  return my - b * mx + b * t;
});

/** Least squares for LINEST/TREND: ys n-vector, X n×k. Returns coefficients & stats. */
function leastSquares(ys, X, useConst) {
  const n = ys.length;
  const k = X[0]?.length ?? 0;
  const cols = useConst ? k + 1 : k;
  const A = X.map((r) => (useConst ? [...r, 1] : r.slice()));
  if (n < cols) throw NUM;
  const AtA = Array.from({ length: cols }, (_, i) => Array.from({ length: cols }, (_, j) => A.reduce((s, r) => s + r[i] * r[j], 0)));
  const Aty = Array.from({ length: cols }, (_, i) => A.reduce((s, r, t) => s + r[i] * ys[t], 0));
  let inv;
  try {
    inv = invertMatrix(AtA);
  } catch {
    throw NUM;
  }
  const beta = inv.map((r) => r.reduce((s, v, j) => s + v * Aty[j], 0));
  const fit = A.map((r) => r.reduce((s, v, j) => s + v * beta[j], 0));
  const my = sum(ys) / n;
  const ssresid = ys.reduce((s, y, i) => s + (y - fit[i]) ** 2, 0);
  const sstot = useConst ? ys.reduce((s, y) => s + (y - my) ** 2, 0) : ys.reduce((s, y) => s + y * y, 0);
  const ssreg = sstot - ssresid;
  const df = n - cols;
  const sey = df > 0 ? Math.sqrt(ssresid / df) : NA;
  const se = df > 0 ? inv.map((r, i) => Math.sqrt(Math.max(0, r[i]) * (ssresid / df))) : beta.map(() => NA);
  const r2 = sstot === 0 ? 1 : ssreg / sstot;
  const F = df > 0 && ssresid > 0 ? ssreg / (useConst ? k : k) / (ssresid / df) : NUM;
  return { beta, se, r2, sey, F, df, ssreg, ssresid, k };
}
/** Parse known_y / known_x into (ys, X rows, orientation). */
function regInputs(yArg, xArg) {
  const Y = numMatrix(yArg);
  const ys = Y.flat();
  const n = ys.length;
  const vertical = Y[0].length === 1;
  let X;
  if (isNil(xArg)) X = ys.map((_, i) => [i + 1]);
  else {
    const M = numMatrix(xArg);
    if (M.length * M[0].length === n) {
      // one variable in the same shape
      X = M.flat().map((v) => [v]);
    } else if (vertical && M.length === n) X = M.map((r) => r.slice());
    else if (!vertical && M[0].length === n) X = M[0].map((_, j) => M.map((r) => r[j]));
    else throw REF;
  }
  return { ys, X, vertical };
}
function linest(yArg, xArg, cArg, sArg, log) {
  const { ys, X } = regInputs(yArg, xArg);
  const yy = log ? ys.map((y) => (y <= 0 ? (() => { throw NUM; })() : Math.log(y))) : ys;
  const useConst = obool(cArg, true);
  const stats = obool(sArg, false);
  const r = leastSquares(yy, X, useConst);
  const k = r.k;
  const tf = (v) => (log && typeof v === "number" ? Math.exp(v) : v);
  const coefs = [];
  for (let i = k - 1; i >= 0; i--) coefs.push(tf(r.beta[i]));
  coefs.push(useConst ? tf(r.beta[k]) : log ? 1 : 0);
  if (!stats) return [coefs];
  const ses = [];
  for (let i = k - 1; i >= 0; i--) ses.push(r.se[i]);
  ses.push(useConst ? r.se[k] : NA);
  const pad = (row) => [...row, ...new Array(k + 1 - row.length).fill(NA)];
  return [coefs, ses, pad([r.r2, r.sey]), pad([r.F, r.df]), pad([r.ssreg, r.ssresid])];
}
def("LINEST", 1, 4, ([y, x, c, s]) => linest(y, x, c, s, false));
def("LOGEST", 1, 4, ([y, x, c, s]) => linest(y, x, c, s, true));
function trend(yArg, xArg, newArg, cArg, log) {
  const { ys, X, vertical } = regInputs(yArg, xArg);
  const yy = log ? ys.map((y) => { if (y <= 0) throw NUM; return Math.log(y); }) : ys;
  const useConst = obool(cArg, true);
  const r = leastSquares(yy, X, useConst);
  const k = r.k;
  let newRows;
  let shape;
  if (isNil(newArg)) {
    newRows = X;
    shape = vertical ? [X.length, 1] : [1, X.length];
  } else {
    const M = numMatrix(newArg);
    if (k === 1) {
      newRows = M.flat().map((v) => [v]);
      shape = [M.length, M[0].length];
    } else if (vertical) {
      if (M[0].length !== k) throw REF;
      newRows = M;
      shape = [M.length, 1];
    } else {
      if (M.length !== k) throw REF;
      newRows = M[0].map((_, j) => M.map((row) => row[j]));
      shape = [1, newRows.length];
    }
  }
  const pred = newRows.map((row) => {
    let v = useConst ? r.beta[k] : 0;
    for (let i = 0; i < k; i++) v += row[i] * r.beta[i];
    return log ? Math.exp(v) : v;
  });
  const out = [];
  for (let i = 0; i < shape[0]; i++) out.push(pred.slice(i * shape[1], (i + 1) * shape[1]));
  return out;
}
def("TREND", 1, 4, ([y, x, nx, c]) => trend(y, x, nx, c, false));
def("GROWTH", 1, 4, ([y, x, nx, c]) => trend(y, x, nx, c, true));

// ---------------------------------------------------------------- statistics: distributions

function lnComb(n, k) {
  return lgamma(n + 1) - lgamma(k + 1) - lgamma(n - k + 1);
}
function binomPmf(k, n, p) {
  if (k < 0 || k > n) return 0;
  if (p === 0) return k === 0 ? 1 : 0;
  if (p === 1) return k === n ? 1 : 0;
  if (n <= 1000) return combin(n, k) * Math.pow(p, k) * Math.pow(1 - p, n - k);
  return Math.exp(lnComb(n, k) + k * Math.log(p) + (n - k) * Math.log1p(-p));
}
function binomCdf(k, n, p) {
  if (k < 0) return 0;
  if (k >= n) return 1;
  let s = 0;
  for (let i = 0; i <= k; i++) s += binomPmf(i, n, p);
  return Math.min(1, s);
}
function binomDist([k, n, p, cum]) {
  const K = int(num(k));
  const N = int(num(n));
  const P = num(p);
  chk(K >= 0 && N >= 0 && K <= N && P >= 0 && P <= 1);
  return bool(cum) ? binomCdf(K, N, P) : binomPmf(K, N, P);
}
def("BINOM.DIST BINOMDIST", 4, 4, binomDist, L);
def("BINOM.DIST.RANGE", 3, 4, ([n, p, s, s2]) => {
  const N = int(num(n));
  const P = num(p);
  const a = int(num(s));
  const b = isNil(s2) ? a : int(num(s2));
  chk(N >= 0 && P >= 0 && P <= 1 && a >= 0 && a <= N && b >= a && b <= N);
  let t = 0;
  for (let i = a; i <= b; i++) t += binomPmf(i, N, P);
  return t;
}, L);
def("BINOM.INV CRITBINOM", 3, 3, ([n, p, a]) => {
  const N = int(num(n));
  const P = num(p);
  const A = num(a);
  chk(N >= 0 && P >= 0 && P <= 1 && A >= 0 && A <= 1);
  let s = 0;
  for (let k = 0; k <= N; k++) {
    s += binomPmf(k, N, P);
    if (s >= A - 1e-15) return k;
  }
  return N;
}, L);
def("NEGBINOM.DIST", 4, 4, ([f, s, p, cum]) => {
  const F = int(num(f));
  const S = int(num(s));
  const P = num(p);
  chk(F >= 0 && S >= 1 && P >= 0 && P <= 1);
  if (bool(cum)) return ibeta(P, S, F + 1);
  return combin(F + S - 1, S - 1) * Math.pow(P, S) * Math.pow(1 - P, F);
}, L);
def("NEGBINOMDIST", 3, 3, ([f, s, p]) => {
  const F = int(num(f));
  const S = int(num(s));
  const P = num(p);
  chk(F >= 0 && S >= 1 && P >= 0 && P <= 1);
  return combin(F + S - 1, S - 1) * Math.pow(P, S) * Math.pow(1 - P, F);
}, L);
function hypPmf(s, n, M, N) {
  if (s < Math.max(0, n - N + M) || s > Math.min(n, M)) return 0;
  if (N <= 1000) return (combin(M, s) * combin(N - M, n - s)) / combin(N, n);
  return Math.exp(lnComb(M, s) + lnComb(N - M, n - s) - lnComb(N, n));
}
function hypArgs(s, n, M, N) {
  const a = [int(num(s)), int(num(n)), int(num(M)), int(num(N))];
  const [S, nn, MM, NN] = a;
  chk(S >= 0 && nn >= 0 && MM >= 0 && NN >= 0 && S <= nn && S <= MM && nn <= NN && MM <= NN && S >= nn - NN + MM);
  return a;
}
def("HYPGEOM.DIST", 5, 5, ([s, n, M, N, cum]) => {
  const [S, nn, MM, NN] = hypArgs(s, n, M, N);
  if (!bool(cum)) return hypPmf(S, nn, MM, NN);
  let t = 0;
  for (let i = 0; i <= S; i++) t += hypPmf(i, nn, MM, NN);
  return Math.min(1, t);
}, L);
def("HYPGEOMDIST", 4, 4, ([s, n, M, N]) => hypPmf(...hypArgs(s, n, M, N)), L);
function poisson([x, m, cum]) {
  const X = int(num(x));
  const M = num(m);
  chk(X >= 0 && M >= 0);
  if (bool(cum)) return M === 0 ? 1 : gammaQ(X + 1, M);
  if (M === 0) return X === 0 ? 1 : 0;
  return Math.exp(-M + X * Math.log(M) - lgamma(X + 1));
}
def("POISSON POISSON.DIST", 3, 3, poisson, L);
def("EXPON.DIST EXPONDIST", 3, 3, ([x, l, cum]) => {
  const X = num(x);
  const lam = num(l);
  chk(X >= 0 && lam > 0);
  return bool(cum) ? -Math.expm1(-lam * X) : lam * Math.exp(-lam * X);
}, L);
def("WEIBULL WEIBULL.DIST", 4, 4, ([x, a, b, cum]) => {
  const X = num(x);
  const A = num(a);
  const B = num(b);
  chk(X >= 0 && A > 0 && B > 0);
  if (bool(cum)) return -Math.expm1(-Math.pow(X / B, A));
  return (A / Math.pow(B, A)) * Math.pow(X, A - 1) * Math.exp(-Math.pow(X / B, A));
}, L);
// normal family
function normDist([x, m, s, cum]) {
  const X = num(x);
  const M = num(m);
  const S = num(s);
  chk(S > 0);
  const z = (X - M) / S;
  return bool(cum) ? normCdf(z) : normPdf(z) / S;
}
def("NORM.DIST NORMDIST", 4, 4, normDist, L);
def("NORM.INV NORMINV", 3, 3, ([p, m, s]) => {
  const P = num(p);
  const S = num(s);
  chk(S > 0 && P > 0 && P < 1);
  return num(m) + S * normInv(P);
}, L);
def("NORM.S.DIST", 1, 2, ([z, cum]) => (lbool(cum, true) ? normCdf(num(z)) : normPdf(num(z))), L);
def("NORMSDIST", 1, 1, ([z]) => normCdf(num(z)), L);
def("NORM.S.INV NORMSINV", 1, 1, ([p]) => normInv(num(p)), L);
def("GAUSS", 1, 1, ([z]) => {
  const x = num(z);
  return x >= 0 ? 0.5 - 0.5 * erfc(x / Math.SQRT2) : 0.5 * erfc(-x / Math.SQRT2) - 0.5;
}, L);
def("PHI", 1, 1, ([z]) => normPdf(num(z)), L);
def("LOGNORM.DIST", 3, 4, ([x, m, s, cum]) => {
  const X = num(x);
  const M = num(m);
  const S = num(s);
  chk(X > 0 && S > 0);
  const z = (Math.log(X) - M) / S;
  return lbool(cum, true) ? normCdf(z) : normPdf(z) / (S * X);
}, L);
def("LOGNORMDIST", 3, 3, ([x, m, s]) => {
  const X = num(x);
  const S = num(s);
  chk(X > 0 && S > 0);
  return normCdf((Math.log(X) - num(m)) / S);
}, L);
def("LOGNORM.INV LOGINV", 3, 3, ([p, m, s]) => {
  const P = num(p);
  const S = num(s);
  chk(P > 0 && P < 1 && S > 0);
  return Math.exp(num(m) + S * normInv(P));
}, L);
def("CONFIDENCE CONFIDENCE.NORM", 3, 3, ([a, s, n]) => {
  const A = num(a);
  const S = num(s);
  const N = int(num(n));
  chk(A > 0 && A < 1 && S > 0 && N >= 1);
  return (normInv(1 - A / 2) * S) / Math.sqrt(N);
}, L);
def("CONFIDENCE.T", 3, 3, ([a, s, n]) => {
  const A = num(a);
  const S = num(s);
  const N = int(num(n));
  chk(A > 0 && A < 1 && S > 0 && N >= 1);
  if (N === 1) throw DIV0;
  return (tInv(1 - A / 2, N - 1) * S) / Math.sqrt(N);
}, L);
// gamma / chi-square
function gammaPdf(x, a, b) {
  if (x === 0) return a === 1 ? 1 / b : a < 1 ? Infinity : 0;
  return Math.exp((a - 1) * Math.log(x) - x / b - lgamma(a) - a * Math.log(b));
}
def("GAMMA.DIST GAMMADIST", 4, 4, ([x, a, b, cum]) => {
  const X = num(x);
  const A = num(a);
  const B = num(b);
  chk(X >= 0 && A > 0 && B > 0);
  return bool(cum) ? gammaP(A, X / B) : gammaPdf(X, A, B);
}, L);
def("GAMMA.INV GAMMAINV", 3, 3, ([p, a, b]) => {
  const P = num(p);
  const A = num(a);
  const B = num(b);
  chk(P >= 0 && P < 1 && A > 0 && B > 0);
  if (P === 0) return 0;
  return B * solveInc((x) => gammaP(A, x), P, 0, Math.max(1, A));
}, L);
def("GAMMA", 1, 1, ([x]) => {
  const n = num(x);
  if (n === 0 || (n < 0 && Number.isInteger(n))) throw NUM;
  return gammaFn(n);
}, L);
def("GAMMALN GAMMALN.PRECISE", 1, 1, ([x]) => {
  const n = num(x);
  chk(n > 0);
  return lgamma(n);
}, L);
const chiDf = (d) => {
  const k = int(num(d));
  chk(k >= 1 && k <= 1e10);
  return k;
};
def("CHISQ.DIST", 3, 3, ([x, d, cum]) => {
  const X = num(x);
  const k = chiDf(d);
  chk(X >= 0);
  return bool(cum) ? gammaP(k / 2, X / 2) : gammaPdf(X, k / 2, 2);
}, L);
def("CHISQ.DIST.RT CHIDIST", 2, 2, ([x, d]) => {
  const X = num(x);
  const k = chiDf(d);
  chk(X >= 0);
  return gammaQ(k / 2, X / 2);
}, L);
def("CHISQ.INV", 2, 2, ([p, d]) => {
  const P = num(p);
  const k = chiDf(d);
  chk(P >= 0 && P < 1);
  if (P === 0) return 0;
  return 2 * solveInc((x) => gammaP(k / 2, x), P, 0, Math.max(1, k));
}, L);
def("CHISQ.INV.RT CHIINV", 2, 2, ([p, d]) => {
  const P = num(p);
  const k = chiDf(d);
  chk(P > 0 && P <= 1);
  if (P === 1) return 0;
  return 2 * solveInc((x) => -gammaQ(k / 2, x), -P, 0, Math.max(1, k));
}, L);
def("CHISQ.TEST CHITEST", 2, 2, ([a, e]) => {
  const A = toMatrix(a);
  const E = toMatrix(e);
  if (A.length !== E.length || A[0].length !== E[0].length) throw NA;
  let chi = 0;
  for (let i = 0; i < A.length; i++)
    for (let j = 0; j < A[0].length; j++) {
      const x = A[i][j];
      const y = E[i][j];
      if (x instanceof FErr) throw x;
      if (y instanceof FErr) throw y;
      if (typeof x !== "number" || typeof y !== "number") continue;
      if (y === 0) throw DIV0;
      chi += (x - y) ** 2 / y;
    }
  const r = A.length;
  const c = A[0].length;
  const df = r > 1 && c > 1 ? (r - 1) * (c - 1) : r * c - 1;
  if (df < 1) throw NA;
  return gammaQ(df / 2, chi / 2);
});
// beta
function betaArgs(x, a, b, lo, hi) {
  const A = num(a);
  const B = num(b);
  const L0 = lnum(lo, 0);
  const H0 = lnum(hi, 1);
  chk(A > 0 && B > 0 && L0 < H0);
  return { A, B, L0, H0 };
}
def("BETA.DIST", 4, 6, ([x, a, b, cum, lo, hi]) => {
  const { A, B, L0, H0 } = betaArgs(x, a, b, lo, hi);
  const X = num(x);
  chk(X >= L0 && X <= H0);
  const z = (X - L0) / (H0 - L0);
  if (bool(cum)) return ibeta(z, A, B);
  if (z === 0 || z === 1) {
    if ((z === 0 && A < 1) || (z === 1 && B < 1)) throw NUM;
  }
  return Math.exp((A - 1) * Math.log(z) + (B - 1) * Math.log1p(-z) - lbeta(A, B)) / (H0 - L0);
}, L);
def("BETADIST", 3, 5, ([x, a, b, lo, hi]) => {
  const { A, B, L0, H0 } = betaArgs(x, a, b, lo, hi);
  const X = num(x);
  chk(X >= L0 && X <= H0);
  return ibeta((X - L0) / (H0 - L0), A, B);
}, L);
def("BETA.INV BETAINV", 3, 5, ([p, a, b, lo, hi]) => {
  const { A, B, L0, H0 } = betaArgs(p, a, b, lo, hi);
  const P = num(p);
  chk(P > 0 && P <= 1);
  if (P === 1) return H0;
  let lo2 = 0;
  let hi2 = 1;
  for (let i = 0; i < 200; i++) {
    const mid = (lo2 + hi2) / 2;
    if (ibeta(mid, A, B) < P) lo2 = mid;
    else hi2 = mid;
  }
  return L0 + ((lo2 + hi2) / 2) * (H0 - L0);
}, L);
// Student t
function tCdf(t, df) {
  const x = df / (df + t * t);
  const tail = 0.5 * ibeta(x, df / 2, 0.5);
  return t >= 0 ? 1 - tail : tail;
}
function tPdf(t, df) {
  return Math.exp(lgamma((df + 1) / 2) - lgamma(df / 2) - 0.5 * Math.log(df * PI) - ((df + 1) / 2) * Math.log1p((t * t) / df));
}
/** Two-tailed: t >= 0 with P(|T| > t) = p. */
function tInv2(p, df) {
  if (p >= 1) return 0;
  if (df === 1) return Math.tan((PI / 2) * (1 - p));
  if (df === 2) return Math.sqrt(2 / (p * (2 - p)) - 2);
  // ibeta(x, df/2, 1/2) = p  with x = df/(df+t²); ibeta increasing in x
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 400; i++) {
    const mid = (lo + hi) / 2;
    if (mid === lo || mid === hi) break;
    if (ibeta(mid, df / 2, 0.5) < p) lo = mid;
    else hi = mid;
  }
  const x = (lo + hi) / 2;
  return Math.sqrt((df * (1 - x)) / x);
}
function tInv(p, df) {
  if (p <= 0 || p >= 1) throw NUM;
  if (p === 0.5) return 0;
  return p < 0.5 ? -tInv2(2 * p, df) : tInv2(2 * (1 - p), df);
}
const tDf = (d) => {
  const k = int(num(d));
  chk(k >= 1);
  return k;
};
def("T.DIST", 3, 3, ([x, d, cum]) => {
  const t = num(x);
  const df = tDf(d);
  return bool(cum) ? tCdf(t, df) : tPdf(t, df);
}, L);
def("T.DIST.2T", 2, 2, ([x, d]) => {
  const t = num(x);
  const df = tDf(d);
  chk(t >= 0);
  return ibeta(df / (df + t * t), df / 2, 0.5);
}, L);
def("T.DIST.RT", 2, 2, ([x, d]) => tCdf(-num(x), tDf(d)), L);
def("TDIST", 3, 3, ([x, d, tails]) => {
  const t = num(x);
  const df = tDf(d);
  const k = int(num(tails));
  chk(t >= 0 && (k === 1 || k === 2));
  const two = ibeta(df / (df + t * t), df / 2, 0.5);
  return k === 1 ? two / 2 : two;
}, L);
def("T.INV", 2, 2, ([p, d]) => tInv(num(p), tDf(d)), L);
def("T.INV.2T TINV", 2, 2, ([p, d]) => {
  const P = num(p);
  chk(P > 0 && P <= 1);
  return tInv2(P, tDf(d));
}, L);
def("T.TEST TTEST", 4, 4, ([a1, a2, tails, type]) => {
  const tl = int(nv(tails));
  const ty = int(nv(type));
  chk((tl === 1 || tl === 2) && ty >= 1 && ty <= 3);
  let t;
  let df;
  if (ty === 1) {
    const [x, y] = pairNums(a1, a2);
    const n = x.length;
    if (n < 2) throw DIV0;
    const d = x.map((v, i) => v - y[i]);
    const md = sum(d) / n;
    const sd = Math.sqrt(variance(d, true));
    if (sd === 0) throw DIV0;
    t = md / (sd / Math.sqrt(n));
    df = n - 1;
  } else {
    const x = nums([a1]);
    const y = nums([a2]);
    const n1 = x.length;
    const n2 = y.length;
    if (n1 < 2 || n2 < 2) throw DIV0;
    const v1 = variance(x, true);
    const v2 = variance(y, true);
    const m1 = sum(x) / n1;
    const m2 = sum(y) / n2;
    if (ty === 2) {
      df = n1 + n2 - 2;
      const sp = ((n1 - 1) * v1 + (n2 - 1) * v2) / df;
      t = (m1 - m2) / Math.sqrt(sp * (1 / n1 + 1 / n2));
    } else {
      const a = v1 / n1;
      const b = v2 / n2;
      t = (m1 - m2) / Math.sqrt(a + b);
      df = (a + b) ** 2 / (a * a / (n1 - 1) + b * b / (n2 - 1));
    }
  }
  if (!Number.isFinite(t)) throw DIV0;
  const two = ibeta(df / (df + t * t), df / 2, 0.5);
  return tl === 1 ? two / 2 : two;
});
// F
const fDf = (d) => {
  const k = int(num(d));
  chk(k >= 1 && k < 1e10);
  return k;
};
function fCdf(x, d1, d2) {
  return ibeta((d1 * x) / (d1 * x + d2), d1 / 2, d2 / 2);
}
function fSf(x, d1, d2) {
  return ibeta(d2 / (d2 + d1 * x), d2 / 2, d1 / 2);
}
def("F.DIST", 4, 4, ([x, a, b, cum]) => {
  const X = num(x);
  const d1 = fDf(a);
  const d2 = fDf(b);
  chk(X >= 0);
  if (bool(cum)) return fCdf(X, d1, d2);
  if (X === 0) return d1 === 2 ? 1 : d1 < 2 ? Infinity : 0;
  return Math.exp(0.5 * (d1 * Math.log(d1 * X) + d2 * Math.log(d2) - (d1 + d2) * Math.log(d1 * X + d2)) - Math.log(X) - lbeta(d1 / 2, d2 / 2));
}, L);
def("F.DIST.RT FDIST", 3, 3, ([x, a, b]) => {
  const X = num(x);
  chk(X >= 0);
  return fSf(X, fDf(a), fDf(b));
}, L);
def("F.INV", 3, 3, ([p, a, b]) => {
  const P = num(p);
  const d1 = fDf(a);
  const d2 = fDf(b);
  chk(P >= 0 && P < 1);
  if (P === 0) return 0;
  return solveInc((x) => fCdf(x, d1, d2), P, 0, 1);
}, L);
def("F.INV.RT FINV", 3, 3, ([p, a, b]) => {
  const P = num(p);
  const d1 = fDf(a);
  const d2 = fDf(b);
  chk(P > 0 && P <= 1);
  if (P === 1) return 0;
  return solveInc((x) => -fSf(x, d1, d2), -P, 0, 1);
}, L);
def("F.TEST FTEST", 2, 2, ([a, b]) => {
  const x = nums([a]);
  const y = nums([b]);
  if (x.length < 2 || y.length < 2) throw DIV0;
  const v1 = variance(x, true);
  const v2 = variance(y, true);
  if (v1 === 0 || v2 === 0) throw DIV0;
  const f = v1 / v2;
  const d1 = x.length - 1;
  const d2 = y.length - 1;
  const c = fCdf(f, d1, d2);
  return 2 * Math.min(c, fSf(f, d1, d2));
});
def("Z.TEST ZTEST", 2, 3, ([arr, x, s]) => {
  const xs = nums([arr]);
  if (!xs.length) throw NA;
  const mu = nv(x);
  const sd = isNil(s) ? Math.sqrt(variance(xs, true)) : nv(s);
  if (sd === 0) throw DIV0;
  const z = (avg(xs) - mu) / (sd / Math.sqrt(xs.length));
  return 0.5 * erfc(z / Math.SQRT2);
});

// ---------------------------------------------------------------- dates (extended)

const isLeap = (y) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
const dser = (v) => {
  const n = Math.floor(num(v));
  if (n < 0) throw NUM;
  return n;
};
const isEom = (P) => P.d === dim(P.y, P.m);
function days360(a, b, european) {
  const A = ymd(a);
  const B = ymd(b);
  let d1 = A.d;
  let d2 = B.d;
  if (european) {
    if (d1 === 31) d1 = 30;
    if (d2 === 31) d2 = 30;
  } else {
    if (d1 === 31 || (A.m === 2 && isEom(A))) d1 = 30;
    if (d2 === 31 && d1 >= 30) d2 = 30;
  }
  return (B.y - A.y) * 360 + (B.m - A.m) * 30 + d2 - d1;
}
/** NASD 30/360 as used by YEARFRAC basis 0. */
function days360nasd(a, b) {
  const A = ymd(a);
  const B = ymd(b);
  let d1 = A.d;
  let d2 = B.d;
  if (d1 === 31 && d2 === 31) {
    d1 = 30;
    d2 = 30;
  } else if (d1 === 31) d1 = 30;
  else if (d1 === 30 && d2 === 31) d2 = 30;
  else if (A.m === 2 && B.m === 2 && isEom(A) && isEom(B)) {
    d1 = 30;
    d2 = 30;
  } else if (A.m === 2 && isEom(A)) d1 = 30;
  return (B.y - A.y) * 360 + (B.m - A.m) * 30 + d2 - d1;
}
function yearFrac(a, b, basis) {
  if (a > b) [a, b] = [b, a];
  switch (basis) {
    case 0:
      return days360nasd(a, b) / 360;
    case 1: {
      const A = ymd(a);
      const B = ymd(b);
      const days = b - a;
      if (A.y === B.y || (A.y + 1 === B.y && (A.m > B.m || (A.m === B.m && A.d >= B.d)))) {
        let len = 365;
        if (A.y === B.y && isLeap(A.y)) len = 366;
        else if (B.m === 2 && B.d === 29) len = 366;
        else
          for (let y = A.y; y <= B.y; y++)
            if (isLeap(y)) {
              const f = serialFromParts(y, 2, 29);
              if (f >= a && f <= b) len = 366;
            }
        return days / len;
      }
      const total = serialFromParts(B.y + 1, 1, 1) - serialFromParts(A.y, 1, 1);
      return days / (total / (B.y - A.y + 1));
    }
    case 2:
      return (b - a) / 360;
    case 3:
      return (b - a) / 365;
    case 4:
      return days360(a, b, true) / 360;
    default:
      throw NUM;
  }
}
const basisOf = (v) => {
  const b = int(lnum(v, 0));
  if (b < 0 || b > 4) throw NUM;
  return b;
};
def("DAYS360", 2, 3, ([s, e, m]) => days360(dser(s), dser(e), lbool(m, false)), L);
def("YEARFRAC", 2, 3, ([s, e, b]) => yearFrac(dser(s), dser(e), basisOf(b)), L);
def("ISOWEEKNUM", 1, 1, ([s]) => {
  const n = dser(s);
  const wd = (weekday0(n) + 6) % 7;
  const thu = n - wd + 3;
  return Math.floor((thu - serialFromParts(ymd(thu).y, 1, 1)) / 7) + 1;
}, L);
def("EPOCHTODATE", 1, 2, ([t, u]) => {
  const ts = num(t);
  const unit = int(lnum(u, 1));
  const div = unit === 1 ? 1 : unit === 2 ? 1e3 : unit === 3 ? 1e6 : 0;
  if (!div || ts < 0) throw NUM;
  return 25569 + ts / div / 86400;
}, L);
/** Weekend mask indexed by JS weekday (0 = Sunday). */
function weekendMask(w) {
  if (isNil(w)) return [true, false, false, false, false, false, true];
  const v = sv(w);
  if (typeof v === "string") {
    if (!/^[01]{7}$/.test(v) || v === "1111111") throw VALUE;
    // string is Monday..Sunday
    return [v[6] === "1", v[0] === "1", v[1] === "1", v[2] === "1", v[3] === "1", v[4] === "1", v[5] === "1"];
  }
  const k = int(num(v));
  const m = new Array(7).fill(false);
  if (k >= 1 && k <= 7) {
    // 1: Sat+Sun, 2: Sun+Mon, ... 7: Fri+Sat
    m[(k + 5) % 7] = true;
    m[(k + 6) % 7] = true;
  } else if (k >= 11 && k <= 17) m[(k - 11) % 7] = true;
  else throw NUM;
  return m;
}
def("NETWORKDAYS.INTL", 2, 4, ([s, e, w, h]) => {
  let a = Math.floor(dateNum(sv(s)));
  let b = Math.floor(dateNum(sv(e)));
  const mask = weekendMask(w);
  const hol = holidaySet(h);
  let sign = 1;
  if (a > b) {
    [a, b] = [b, a];
    sign = -1;
  }
  let wd = weekday0(a);
  let n = 0;
  for (let d = a; d <= b; d++) {
    if (!mask[wd] && !hol.has(d)) n++;
    wd = (wd + 1) % 7;
  }
  return n * sign;
});
def("WORKDAY.INTL", 2, 4, ([s, k, w, h]) => {
  let d = Math.floor(dateNum(sv(s)));
  let left = int(nv(k));
  const mask = weekendMask(w);
  const hol = holidaySet(h);
  const step = left < 0 ? -1 : 1;
  left = Math.abs(left);
  while (left > 0) {
    d += step;
    if (d < 0) throw NUM;
    if (!mask[weekday0(d)] && !hol.has(d)) left--;
  }
  return d;
});

// ---------------------------------------------------------------- financial: time value of money

function fvCalc(r, n, pmt, pv, type) {
  if (r === 0) return -(pv + pmt * n);
  const f = Math.pow(1 + r, n);
  return -(pv * f + (pmt * (1 + r * type) * (f - 1)) / r);
}
function pmtCalc(r, n, pv, fv, type) {
  if (n === 0) throw NUM;
  if (r === 0) return -(pv + fv) / n;
  const f = Math.pow(1 + r, n);
  return -(r * (fv + pv * f)) / ((1 + r * type) * (f - 1));
}
function pvCalc(r, n, pmt, fv, type) {
  if (r === 0) return -(fv + pmt * n);
  const f = Math.pow(1 + r, n);
  return -(fv + (pmt * (1 + r * type) * (f - 1)) / r) / f;
}
function ipmtCalc(r, per, n, pv, fv, type) {
  if (per < 1 || per > n) throw NUM;
  const pmt = pmtCalc(r, n, pv, fv, type);
  let interest;
  if (per === 1) interest = type ? 0 : -pv;
  else interest = type ? fvCalc(r, per - 2, pmt, pv, 1) - pmt : fvCalc(r, per - 1, pmt, pv, 0);
  return interest * r;
}
const typeOf = (v) => (lnum(v, 0) ? 1 : 0);
def("PMT", 3, 5, ([r, n, pv, fv, t]) => pmtCalc(num(r), num(n), num(pv), lnum(fv, 0), typeOf(t)), L);
def("FV", 3, 5, ([r, n, pmt, pv, t]) => fvCalc(num(r), num(n), num(pmt), lnum(pv, 0), typeOf(t)), L);
def("PV", 3, 5, ([r, n, pmt, fv, t]) => pvCalc(num(r), num(n), num(pmt), lnum(fv, 0), typeOf(t)), L);
def("NPER", 3, 5, ([r, p, v, f, t]) => {
  const rate = num(r);
  const pmt = num(p);
  const pv = num(v);
  const fv = lnum(f, 0);
  const type = typeOf(t);
  if (rate === 0) {
    if (pmt === 0) throw NUM;
    return -(pv + fv) / pmt;
  }
  const a = pmt * (1 + rate * type) - fv * rate;
  const b = pv * rate + pmt * (1 + rate * type);
  if (a / b <= 0) throw NUM;
  return Math.log(a / b) / Math.log1p(rate);
}, L);
def("IPMT", 4, 6, ([r, per, n, pv, fv, t]) => ipmtCalc(num(r), num(per), num(n), num(pv), lnum(fv, 0), typeOf(t)), L);
def("PPMT", 4, 6, ([r, per, n, pv, fv, t]) => {
  const R = num(r);
  const N = num(n);
  const PV = num(pv);
  const FV = lnum(fv, 0);
  const T = typeOf(t);
  return pmtCalc(R, N, PV, FV, T) - ipmtCalc(R, num(per), N, PV, FV, T);
}, L);
function cumArgs([r, n, pv, s, e, t]) {
  const R = num(r);
  const N = num(n);
  const PV = num(pv);
  const S = int(num(s));
  const E = int(num(e));
  const T = num(t);
  if (R <= 0 || N <= 0 || PV <= 0 || S < 1 || E < S || E > N || (T !== 0 && T !== 1)) throw NUM;
  return { R, N, PV, S, E, T };
}
def("CUMIPMT", 6, 6, (args) => {
  const { R, N, PV, S, E, T } = cumArgs(args);
  let total = 0;
  for (let p = S; p <= E; p++) total += ipmtCalc(R, p, N, PV, 0, T);
  return total;
}, L);
def("CUMPRINC", 6, 6, (args) => {
  const { R, N, PV, S, E, T } = cumArgs(args);
  const pmt = pmtCalc(R, N, PV, 0, T);
  let total = 0;
  for (let p = S; p <= E; p++) total += pmt - ipmtCalc(R, p, N, PV, 0, T);
  return total;
}, L);
def("ISPMT", 4, 4, ([r, per, n, pv]) => {
  const N = num(n);
  if (N === 0) throw DIV0;
  return num(pv) * num(r) * (num(per) / N - 1);
}, L);
def("EFFECT", 2, 2, ([r, n]) => {
  const R = num(r);
  const N = int(num(n));
  chk(R > 0 && N >= 1);
  return Math.pow(1 + R / N, N) - 1;
}, L);
def("NOMINAL", 2, 2, ([r, n]) => {
  const R = num(r);
  const N = int(num(n));
  chk(R > 0 && N >= 1);
  return N * (Math.pow(1 + R, 1 / N) - 1);
}, L);
def("PDURATION", 3, 3, ([r, pv, fv]) => {
  const R = num(r);
  const P = num(pv);
  const F = num(fv);
  chk(R > 0 && P > 0 && F > 0);
  return (Math.log(F) - Math.log(P)) / Math.log1p(R);
}, L);
def("RRI", 3, 3, ([n, pv, fv]) => {
  const N = num(n);
  const P = num(pv);
  const F = num(fv);
  chk(N > 0);
  if (P === 0) throw NUM;
  return Math.pow(F / P, 1 / N) - 1;
}, L);
def("SLN", 3, 3, ([c, s, l]) => {
  const life = num(l);
  if (life === 0) throw DIV0;
  return (num(c) - num(s)) / life;
}, L);
def("SYD", 4, 4, ([c, s, l, p]) => {
  const life = num(l);
  const per = num(p);
  chk(life > 0 && per > 0 && per <= life);
  return ((num(c) - num(s)) * (life - per + 1) * 2) / (life * (life + 1));
}, L);
def("DB", 4, 5, ([c, s, l, p, m]) => {
  const cost = num(c);
  const salvage = num(s);
  const life = num(l);
  const per = int(num(p));
  const month = int(lnum(m, 12));
  chk(cost >= 0 && salvage >= 0 && life > 0 && per >= 1 && month >= 1 && month <= 12 && per <= life + (month < 12 ? 1 : 0));
  if (cost === 0) return 0;
  const rate = roundTo(1 - Math.pow(salvage / cost, 1 / life), 3);
  let total = 0;
  let dep = 0;
  for (let i = 1; i <= per; i++) {
    if (i === 1) dep = (cost * rate * month) / 12;
    else if (i === life + 1) dep = ((cost - total) * rate * (12 - month)) / 12;
    else dep = (cost - total) * rate;
    total += dep;
  }
  return dep;
}, L);
function ddbCalc(cost, salvage, life, period, factor) {
  let rate = factor / life;
  let oldValue;
  if (rate >= 1) {
    rate = 1;
    oldValue = period === 1 ? cost : 0;
  } else oldValue = cost * Math.pow(1 - rate, period - 1);
  const newValue = cost * Math.pow(1 - rate, period);
  const ddb = newValue < salvage ? oldValue - salvage : oldValue - newValue;
  return ddb < 0 ? 0 : ddb;
}
def("DDB", 4, 5, ([c, s, l, p, f]) => {
  const cost = num(c);
  const salvage = num(s);
  const life = num(l);
  const per = num(p);
  const factor = lnum(f, 2);
  chk(cost >= 0 && salvage >= 0 && life > 0 && per > 0 && per <= life && factor > 0);
  return ddbCalc(cost, salvage, life, per, factor);
}, L);
function interVdb(cost, salvage, life, life1, period, factor) {
  let vdb = 0;
  const intEnd = Math.ceil(period);
  let sln = 0;
  let salvageValue = cost - salvage;
  let nowSln = false;
  for (let i = 1; i <= intEnd; i++) {
    let term;
    if (!nowSln) {
      const ddb = ddbCalc(cost, salvage, life, i, factor);
      sln = salvageValue / (life1 - (i - 1));
      if (sln > ddb) {
        term = sln;
        nowSln = true;
      } else {
        term = ddb;
        salvageValue -= ddb;
      }
    } else term = sln;
    if (i === intEnd) term *= period + 1 - intEnd;
    vdb += term;
  }
  return vdb;
}
def("VDB", 5, 7, ([c, s, l, st, en, f, ns]) => {
  let cost = num(c);
  const salvage = num(s);
  const life = num(l);
  const start = num(st);
  const end = num(en);
  const factor = lnum(f, 2);
  const noSwitch = lbool(ns, false);
  chk(start >= 0 && end >= start && end <= life && cost >= 0 && salvage <= cost && factor > 0 && life > 0);
  const intStart = Math.floor(start);
  const intEnd = Math.ceil(end);
  if (noSwitch) {
    let vdb = 0;
    for (let i = intStart + 1; i <= intEnd; i++) {
      let term = ddbCalc(cost, salvage, life, i, factor);
      if (i === intStart + 1) term *= Math.min(end, intStart + 1) - start;
      else if (i === intEnd) term *= end + 1 - intEnd;
      vdb += term;
    }
    return vdb;
  }
  let part = 0;
  if (start !== intStart) {
    const tmp = cost - interVdb(cost, salvage, life, life, intStart, factor);
    part += (start - intStart) * interVdb(tmp, salvage, life, life - intStart, 1, factor);
  }
  if (end !== intEnd) {
    const tStart = intEnd - 1;
    const tmp = cost - interVdb(cost, salvage, life, life, tStart, factor);
    part += (intEnd - end) * interVdb(tmp, salvage, life, life - tStart, intEnd - tStart, factor);
  }
  cost -= interVdb(cost, salvage, life, life, intStart, factor);
  return interVdb(cost, salvage, life, life - intStart, intEnd - intStart, factor) - part;
}, L);
def("AMORLINC", 6, 7, ([c, dp, fp, s, p, r, b]) => {
  const cost = num(c);
  const date = dser(dp);
  const first = dser(fp);
  const rest = num(s);
  const per = int(num(p));
  const rate = num(r);
  const basis = basisOf(b);
  chk(cost >= 0 && rest >= 0 && rest <= cost && per >= 0 && rate > 0 && basis !== 2);
  const one = cost * rate;
  const delta = cost - rest;
  const r0 = yearFrac(date, first, basis) * rate * cost;
  const full = Math.floor((cost - rest - r0) / one);
  if (per === 0) return r0;
  if (per <= full) return one;
  if (per === full + 1) return delta - one * full - r0;
  return 0;
}, L);
def("FVSCHEDULE", 2, 2, ([p, sched]) => {
  let v = nv(p);
  for (const r of flat(sched)) {
    if (r instanceof FErr) throw r;
    if (r === null) continue;
    if (typeof r !== "number") throw VALUE;
    v *= 1 + r;
  }
  return v;
});
function dollarDigits(f) {
  const F = int(f);
  if (F < 0) throw NUM;
  if (F === 0) throw DIV0;
  return F;
}
def("DOLLARDE", 2, 2, ([d, f]) => {
  const x = num(d);
  const F = dollarDigits(num(f));
  const ip = Math.trunc(x);
  const frac = x - ip;
  const pw = 10 ** Math.ceil(Math.log10(F));
  return clean15(ip + (frac * pw) / F);
}, L);
def("DOLLARFR", 2, 2, ([d, f]) => {
  const x = num(d);
  const F = dollarDigits(num(f));
  const ip = Math.trunc(x);
  const frac = x - ip;
  const pw = 10 ** Math.ceil(Math.log10(F));
  return clean15(ip + (frac * F) / pw);
}, L);

// ---------------------------------------------------------------- financial: cash flows & solvers

/** Newton with numeric derivative, then bracketing bisection fallback. */
function solveRoot(f, guess, lo, hi) {
  let x = guess;
  for (let i = 0; i < 100; i++) {
    const fx = f(x);
    if (!Number.isFinite(fx)) break;
    const h = Math.max(1e-8, Math.abs(x) * 1e-8);
    const d = (f(x + h) - f(x - h)) / (2 * h);
    if (!d || !Number.isFinite(d)) break;
    const nx = x - fx / d;
    if (!Number.isFinite(nx) || nx <= lo) break;
    if (Math.abs(nx - x) <= 1e-14 * Math.max(1, Math.abs(nx))) return nx;
    x = nx;
  }
  // bracket: scan outwards from the guess for a sign change
  const pts = [];
  for (let k = 0; k <= 400; k++) pts.push(lo + ((hi - lo) * k) / 400);
  pts.sort((a, b) => Math.abs(a - guess) - Math.abs(b - guess));
  const g0 = Math.min(Math.max(guess, lo + 1e-9), hi);
  const fg = f(g0);
  let a = null;
  let b = null;
  for (const p of pts) {
    const fp = f(p);
    if (Number.isFinite(fp) && Number.isFinite(fg) && Math.sign(fp) !== Math.sign(fg)) {
      a = Math.min(p, g0);
      b = Math.max(p, g0);
      break;
    }
  }
  if (a === null) throw NUM;
  let fa = f(a);
  for (let i = 0; i < 300; i++) {
    const m = (a + b) / 2;
    const fm = f(m);
    if (fm === 0 || b - a <= 1e-15 * Math.max(1, Math.abs(m))) return m;
    if (Math.sign(fm) === Math.sign(fa)) {
      a = m;
      fa = fm;
    } else b = m;
  }
  return (a + b) / 2;
}
function cashFlows(v) {
  const out = [];
  for (const x of flat(v)) {
    if (x instanceof FErr) throw x;
    if (typeof x === "number") out.push(x);
  }
  return out;
}
def("NPV", 2, INF, ([r, ...vals]) => {
  const rate = nv(r);
  if (rate === -1) throw DIV0;
  const xs = nums(vals);
  let s = 0;
  for (let i = 0; i < xs.length; i++) s += xs[i] / Math.pow(1 + rate, i + 1);
  return s;
});
def("IRR", 1, 2, ([v, g]) => {
  const xs = cashFlows(v);
  if (!xs.some((x) => x > 0) || !xs.some((x) => x < 0)) throw NUM;
  const f = (r) => xs.reduce((s, x, i) => s + x / Math.pow(1 + r, i), 0);
  return solveRoot(f, onum(g, 0.1), -0.9999999, 100);
});
def("MIRR", 3, 3, ([v, fr, rr]) => {
  const xs = cashFlows(v);
  const frate = nv(fr);
  const rrate = nv(rr);
  const n = xs.length;
  let pos = 0;
  let neg = 0;
  for (let i = 0; i < n; i++) {
    if (xs[i] > 0) pos += xs[i] * Math.pow(1 + rrate, n - 1 - i);
    else neg += xs[i] / Math.pow(1 + frate, i);
  }
  if (pos === 0 || neg === 0) throw DIV0;
  return Math.pow(-pos / neg, 1 / (n - 1)) - 1;
});
function xflows(v, d) {
  const vs = flat(v);
  const ds = flat(d);
  if (vs.length !== ds.length) throw NUM;
  const xs = vs.map((x) => {
    if (x instanceof FErr) throw x;
    return num(x);
  });
  const ts = ds.map((x) => {
    if (x instanceof FErr) throw x;
    return Math.floor(num(x));
  });
  if (ts.some((t) => t < ts[0])) throw NUM;
  return { xs, ts };
}
def("XNPV", 3, 3, ([r, v, d]) => {
  const rate = nv(r);
  const { xs, ts } = xflows(v, d);
  return xs.reduce((s, x, i) => s + x / Math.pow(1 + rate, (ts[i] - ts[0]) / 365), 0);
});
def("XIRR", 2, 3, ([v, d, g]) => {
  const { xs, ts } = xflows(v, d);
  if (!xs.some((x) => x > 0) || !xs.some((x) => x < 0)) throw NUM;
  const f = (r) => xs.reduce((s, x, i) => s + x / Math.pow(1 + r, (ts[i] - ts[0]) / 365), 0);
  return solveRoot(f, onum(g, 0.1), -0.9999999, 100);
});
def("RATE", 3, 6, ([n, p, v, f, t, g]) => {
  const N = num(n);
  const pmt = num(p);
  const pv = num(v);
  const fv = lnum(f, 0);
  const type = typeOf(t);
  const fn = (r) => {
    if (Math.abs(r) < 1e-12) return pv + pmt * N + fv;
    const q = Math.pow(1 + r, N);
    return pv * q + (pmt * (1 + r * type) * (q - 1)) / r + fv;
  };
  return solveRoot(fn, lnum(g, 0.1), -0.9999999, 100);
}, L);

// ---------------------------------------------------------------- financial: securities

function freqOf(v) {
  const f = int(num(v));
  if (f !== 1 && f !== 2 && f !== 4) throw NUM;
  return f;
}
function shiftMonthsEom(serial, months, eom, day) {
  const A = ymd(serial);
  const total = A.y * 12 + (A.m - 1) + months;
  const y = Math.floor(total / 12);
  const m = total - y * 12 + 1;
  const d = eom ? dim(y, m) : Math.min(day ?? A.d, dim(y, m));
  return serialFromParts(y, m, d);
}
/** Coupon dates around settlement: { pcd, ncd, n } (n = coupons remaining). */
function couponInfo(settle, mat, freq) {
  if (settle >= mat) throw NUM;
  const step = 12 / freq;
  const M = ymd(mat);
  const eom = isEom(M);
  const at = (k) => shiftMonthsEom(mat, -k * step, eom, M.d);
  let k = Math.max(1, Math.floor(((mat - settle) / 366) * freq) - 1);
  while (at(k) > settle) k++;
  while (k > 1 && at(k - 1) <= settle) k--;
  return { pcd: at(k), ncd: at(k - 1), n: k };
}
function dayDiff(a, b, basis) {
  if (basis === 0) return days360(a, b, false);
  if (basis === 4) return days360(a, b, true);
  return b - a;
}
function periodLen(p, n, basis, freq) {
  if (basis === 1) return n - p;
  if (basis === 3) return 365 / freq;
  return 360 / freq;
}
function coupArgs([s, m, f, b]) {
  const settle = dser(s);
  const mat = dser(m);
  const freq = freqOf(f);
  const basis = basisOf(b);
  if (settle >= mat) throw NUM;
  return { settle, mat, freq, basis, ...couponInfo(settle, mat, freq) };
}
function coupDays(c) {
  return periodLen(c.pcd, c.ncd, c.basis, c.freq);
}
function coupDaysBs(c) {
  return dayDiff(c.pcd, c.settle, c.basis);
}
function coupDaysNc(c) {
  if (c.basis === 0) return coupDays(c) - coupDaysBs(c);
  return dayDiff(c.settle, c.ncd, c.basis);
}
def("COUPDAYBS", 3, 4, (a) => coupDaysBs(coupArgs(a)), L);
def("COUPDAYS", 3, 4, (a) => coupDays(coupArgs(a)), L);
def("COUPDAYSNC", 3, 4, (a) => coupDaysNc(coupArgs(a)), L);
def("COUPNCD", 3, 4, (a) => coupArgs(a).ncd, L);
def("COUPPCD", 3, 4, (a) => coupArgs(a).pcd, L);
def("COUPNUM", 3, 4, (a) => coupArgs(a).n, L);
function bondPrice(c, rate, yld, red) {
  const E = coupDays(c);
  const A = coupDaysBs(c);
  const DSC = coupDaysNc(c);
  const N = c.n;
  const cp = (100 * rate) / c.freq;
  const y = yld / c.freq;
  if (N === 1) return (red + cp) / (1 + (DSC / E) * y) - (cp * A) / E;
  let p = red / Math.pow(1 + y, N - 1 + DSC / E);
  for (let k = 1; k <= N; k++) p += cp / Math.pow(1 + y, k - 1 + DSC / E);
  return p - (cp * A) / E;
}
def("PRICE", 6, 7, ([s, m, r, y, red, f, b]) => {
  const c = coupArgs([s, m, f, b]);
  const rate = num(r);
  const yld = num(y);
  const R = num(red);
  chk(rate >= 0 && yld >= 0 && R > 0);
  return bondPrice(c, rate, yld, R);
}, L);
def("YIELD", 6, 7, ([s, m, r, pr, red, f, b]) => {
  const c = coupArgs([s, m, f, b]);
  const rate = num(r);
  const price = num(pr);
  const R = num(red);
  chk(rate >= 0 && price > 0 && R > 0);
  if (c.n === 1) {
    const E = coupDays(c);
    const A = coupDaysBs(c);
    const DSR = E - A;
    const k = rate / c.freq;
    return ((R / 100 + k - (price / 100 + (A / E) * k)) / (price / 100 + (A / E) * k)) * ((c.freq * E) / DSR);
  }
  return solveRoot((y) => bondPrice(c, rate, y, R) - price, 0.05, -c.freq + 1e-6, 100);
}, L);
function macaulay(c, rate, yld) {
  const E = coupDays(c);
  const DSC = coupDaysNc(c);
  const cp = (100 * rate) / c.freq;
  const y = 1 + yld / c.freq;
  let num0 = 0;
  let den = 0;
  for (let k = 1; k <= c.n; k++) {
    const t = k - 1 + DSC / E;
    const cf = cp + (k === c.n ? 100 : 0);
    const pv = cf / Math.pow(y, t);
    num0 += t * pv;
    den += pv;
  }
  return num0 / den / c.freq;
}
def("DURATION", 5, 6, ([s, m, r, y, f, b]) => {
  const c = coupArgs([s, m, f, b]);
  const rate = num(r);
  const yld = num(y);
  chk(rate >= 0 && yld >= 0);
  return macaulay(c, rate, yld);
}, L);
def("MDURATION", 5, 6, ([s, m, r, y, f, b]) => {
  const c = coupArgs([s, m, f, b]);
  const rate = num(r);
  const yld = num(y);
  chk(rate >= 0 && yld >= 0);
  return macaulay(c, rate, yld) / (1 + yld / c.freq);
}, L);
def("ACCRINT", 6, 8, ([is, fi, st, r, p, f, b, cm]) => {
  const issue = dser(is);
  const first = dser(fi);
  const settle = dser(st);
  const rate = num(r);
  const par = lnum(p, 1000);
  const freq = freqOf(f);
  const basis = basisOf(b);
  const calc = lbool(cm, true);
  chk(rate > 0 && par > 0 && issue < settle);
  const step = 12 / freq;
  const F = ymd(first);
  const eom = isEom(F);
  const qd = (k) => shiftMonthsEom(first, k * step, eom, F.d);
  const start = !calc && settle > first ? first : issue;
  let k = 0;
  while (qd(k) > start) k--;
  while (qd(k + 1) <= start) k++;
  let total = 0;
  for (; qd(k) < settle; k++) {
    const p0 = qd(k);
    const p1 = qd(k + 1);
    const a = dayDiff(Math.max(p0, start), Math.min(p1, settle), basis);
    total += a / periodLen(p0, p1, basis, freq);
  }
  return ((par * rate) / freq) * total;
}, L);
def("ACCRINTM", 3, 5, ([is, st, r, p, b]) => {
  const issue = dser(is);
  const settle = dser(st);
  const rate = num(r);
  const par = lnum(p, 1000);
  chk(rate > 0 && par > 0 && issue < settle);
  return par * rate * yearFrac(issue, settle, basisOf(b));
}, L);
function smArgs(s, m, b) {
  const settle = dser(s);
  const mat = dser(m);
  if (settle >= mat) throw NUM;
  return yearFrac(settle, mat, basisOf(b));
}
def("DISC", 4, 5, ([s, m, pr, red, b]) => {
  const P = num(pr);
  const R = num(red);
  chk(P > 0 && R > 0);
  return (R - P) / R / smArgs(s, m, b);
}, L);
def("INTRATE", 4, 5, ([s, m, inv, red, b]) => {
  const I = num(inv);
  const R = num(red);
  chk(I > 0 && R > 0);
  return (R - I) / I / smArgs(s, m, b);
}, L);
def("RECEIVED", 4, 5, ([s, m, inv, d, b]) => {
  const I = num(inv);
  const D = num(d);
  chk(I > 0 && D > 0);
  const den = 1 - D * smArgs(s, m, b);
  if (den <= 0) throw NUM;
  return I / den;
}, L);
def("PRICEDISC", 4, 5, ([s, m, d, red, b]) => {
  const D = num(d);
  const R = num(red);
  chk(D > 0 && R > 0);
  return R * (1 - D * smArgs(s, m, b));
}, L);
def("YIELDDISC", 4, 5, ([s, m, pr, red, b]) => {
  const P = num(pr);
  const R = num(red);
  chk(P > 0 && R > 0);
  return (R / P - 1) / smArgs(s, m, b);
}, L);
function matArgs(s, m, i, b) {
  const settle = dser(s);
  const mat = dser(m);
  const issue = dser(i);
  const basis = basisOf(b);
  chk(settle < mat && issue < settle);
  return { im: yearFrac(issue, mat, basis), is: yearFrac(issue, settle, basis), sm: yearFrac(settle, mat, basis) };
}
def("PRICEMAT", 5, 6, ([s, m, i, r, y, b]) => {
  const { im, is, sm } = matArgs(s, m, i, b);
  const rate = num(r);
  const yld = num(y);
  chk(rate >= 0 && yld >= 0);
  return 100 * ((1 + im * rate) / (1 + sm * yld) - is * rate);
}, L);
def("YIELDMAT", 5, 6, ([s, m, i, r, pr, b]) => {
  const { im, is, sm } = matArgs(s, m, i, b);
  const rate = num(r);
  const price = num(pr);
  chk(rate >= 0 && price > 0);
  return ((1 + im * rate) / (price / 100 + is * rate) - 1) / sm;
}, L);
function tbillDays(s, m) {
  const settle = dser(s);
  const mat = dser(m);
  if (settle >= mat || mat - settle > 366) throw NUM;
  return mat - settle;
}
def("TBILLPRICE", 3, 3, ([s, m, d]) => {
  const dsm = tbillDays(s, m);
  const D = num(d);
  chk(D > 0);
  const p = 100 * (1 - (D * dsm) / 360);
  if (p <= 0) throw NUM;
  return p;
}, L);
def("TBILLYIELD", 3, 3, ([s, m, pr]) => {
  const dsm = tbillDays(s, m);
  const P = num(pr);
  chk(P > 0);
  return ((100 - P) / P) * (360 / dsm);
}, L);
def("TBILLEQ", 3, 3, ([s, m, d]) => {
  const dsm = tbillDays(s, m);
  const D = num(d);
  chk(D > 0);
  if (dsm <= 182) return (365 * D) / (360 - D * dsm);
  const P = 100 * (1 - (D * dsm) / 360);
  if (P <= 0) throw NUM;
  const t = dsm / 365;
  return (-t + Math.sqrt(t * t - (2 * t - 1) * (1 - 100 / P))) / (t - 0.5);
}, L);
/** Odd first period: quasi-coupon periods anchored on first_coupon going back past issue. */
function oddFirst(settle, mat, issue, first, freq, basis) {
  chk(mat > first && first > settle && settle > issue);
  const step = 12 / freq;
  const F = ymd(first);
  const eom = isEom(F);
  const q = (j) => shiftMonthsEom(first, -j * step, eom, F.d); // q(0) = first coupon
  let nc = 1;
  while (q(nc) > issue) nc++;
  let sumDC = 0;
  let sumA = 0;
  let nq = 0;
  let dsc = 0;
  let e = 0;
  for (let j = nc; j >= 1; j--) {
    const p0 = q(j);
    const p1 = q(j - 1);
    const nl = periodLen(p0, p1, basis, freq);
    sumDC += dayDiff(Math.max(p0, issue), p1, basis) / nl;
    if (settle > p0) sumA += dayDiff(Math.max(p0, issue), Math.min(settle, p1), basis) / nl;
    if (settle >= p0 && settle < p1) {
      dsc = dayDiff(settle, p1, basis);
      e = nl;
      nq = j - 1;
    }
  }
  // regular coupons after the first one
  const { n } = couponInfo(first, mat, freq);
  return { sumDC, sumA, nq, dsc, e, n };
}
function oddFPrice(o, rate, yld, red, freq) {
  const cp = (100 * rate) / freq;
  const v = 1 + yld / freq;
  const x = o.nq + o.dsc / o.e;
  let p = red / Math.pow(v, o.n + x) + (cp * o.sumDC) / Math.pow(v, x);
  for (let k = 1; k <= o.n; k++) p += cp / Math.pow(v, k + x);
  return p - cp * o.sumA;
}
def("ODDFPRICE", 8, 9, ([s, m, i, fc, r, y, red, f, b]) => {
  const freq = freqOf(f);
  const o = oddFirst(dser(s), dser(m), dser(i), dser(fc), freq, basisOf(b));
  const rate = num(r);
  const yld = num(y);
  const R = num(red);
  chk(rate >= 0 && yld >= 0 && R > 0);
  return oddFPrice(o, rate, yld, R, freq);
}, L);
def("ODDFYIELD", 8, 9, ([s, m, i, fc, r, pr, red, f, b]) => {
  const freq = freqOf(f);
  const o = oddFirst(dser(s), dser(m), dser(i), dser(fc), freq, basisOf(b));
  const rate = num(r);
  const price = num(pr);
  const R = num(red);
  chk(rate >= 0 && price > 0 && R > 0);
  return solveRoot((y) => oddFPrice(o, rate, y, R, freq) - price, 0.05, -freq + 1e-6, 100);
}, L);
/** Odd last period: quasi-coupon periods anchored on last_interest going forward. */
function oddLast(settle, mat, last, freq, basis) {
  chk(mat > settle && settle > last);
  const step = 12 / freq;
  const Lp = ymd(last);
  const eom = isEom(Lp);
  const q = (j) => shiftMonthsEom(last, j * step, eom, Lp.d);
  let sumDC = 0;
  let sumA = 0;
  let sumDSC = 0;
  for (let j = 1; q(j - 1) < mat; j++) {
    const p0 = q(j - 1);
    const p1 = q(j);
    const nl = periodLen(p0, p1, basis, freq);
    const end = Math.min(p1, mat);
    sumDC += dayDiff(p0, end, basis) / nl;
    if (settle > p0) sumA += dayDiff(p0, Math.min(settle, end), basis) / nl;
    if (settle < end) sumDSC += dayDiff(Math.max(settle, p0), end, basis) / nl;
  }
  return { sumDC, sumA, sumDSC };
}
def("ODDLPRICE", 7, 8, ([s, m, li, r, y, red, f, b]) => {
  const freq = freqOf(f);
  const o = oddLast(dser(s), dser(m), dser(li), freq, basisOf(b));
  const rate = num(r);
  const yld = num(y);
  const R = num(red);
  chk(rate >= 0 && yld >= 0 && R > 0);
  const cp = (100 * rate) / freq;
  return (R + cp * o.sumDC) / (1 + (o.sumDSC * yld) / freq) - cp * o.sumA;
}, L);
def("ODDLYIELD", 7, 8, ([s, m, li, r, pr, red, f, b]) => {
  const freq = freqOf(f);
  const o = oddLast(dser(s), dser(m), dser(li), freq, basisOf(b));
  const rate = num(r);
  const price = num(pr);
  const R = num(red);
  chk(rate >= 0 && price > 0 && R > 0);
  const cp = (100 * rate) / freq;
  const paid = price + cp * o.sumA;
  return ((R + cp * o.sumDC - paid) / paid) * (freq / o.sumDSC);
}, L);

// ---------------------------------------------------------------- text (extended)

/** DBCS byte width: ASCII and half-width katakana are 1 byte, everything else 2. */
const dbcsWidth = (ch) => {
  const c = ch.codePointAt(0);
  return c <= 0x7f || (c >= 0xff61 && c <= 0xff9f) ? 1 : 2;
};
function byteChars(s) {
  let pos = 1;
  return Array.from(s).map((ch) => {
    const w = dbcsWidth(ch);
    const r = { ch, start: pos, end: pos + w - 1 };
    pos += w;
    return r;
  });
}
def("LENB", 1, 1, ([t]) => byteChars(str(t)).reduce((s, c) => s + c.end - c.start + 1, 0), L);
def("LEFTB", 1, 2, ([t, n]) => {
  const k = int(lnum(n, 1));
  if (k < 0) throw VALUE;
  return byteChars(str(t)).filter((c) => c.end <= k).map((c) => c.ch).join("");
}, L);
def("RIGHTB", 1, 2, ([t, n]) => {
  const k = int(lnum(n, 1));
  if (k < 0) throw VALUE;
  const cs = byteChars(str(t));
  const total = cs.length ? cs[cs.length - 1].end : 0;
  return cs.filter((c) => c.start > total - k).map((c) => c.ch).join("");
}, L);
def("MIDB", 3, 3, ([t, s, n]) => {
  const st = int(num(s));
  const k = int(num(n));
  if (st < 1 || k < 0) throw VALUE;
  return byteChars(str(t)).filter((c) => c.start >= st && c.end <= st + k - 1).map((c) => c.ch).join("");
}, L);
def("REPLACEB", 4, 4, ([t, s, n, r]) => {
  const st = int(num(s));
  const k = int(num(n));
  if (st < 1 || k < 0) throw VALUE;
  const cs = byteChars(str(t));
  const before = cs.filter((c) => c.start < st).map((c) => c.ch).join("");
  const after = cs.filter((c) => c.start >= st + k).map((c) => c.ch).join("");
  return before + str(r) + after;
}, L);
function byteFind(f, w, s, insensitive) {
  const find = str(f);
  const cs = byteChars(str(w));
  const st = isNil(s) ? 1 : int(num(s));
  const total = cs.length ? cs[cs.length - 1].end : 0;
  if (st < 1 || st > total + 1) throw VALUE;
  let from = cs.findIndex((c) => c.start >= st);
  if (from < 0) from = cs.length;
  const within = cs.map((c) => c.ch);
  const hay = within.slice(from).join("");
  let idx;
  if (insensitive) {
    const m = wildcardRegex(find, false).exec(hay);
    idx = m ? m.index : -1;
  } else idx = hay.indexOf(find);
  if (idx < 0) throw VALUE;
  const charIdx = from + Array.from(hay.slice(0, idx)).length;
  return charIdx < cs.length ? cs[charIdx].start : total + 1;
}
def("FINDB", 2, 3, ([f, w, s]) => byteFind(f, w, s, false), L);
def("SEARCHB", 2, 3, ([f, w, s]) => byteFind(f, w, s, true), L);
const HALF_KANA = "｡｢｣､･ｦｧｨｩｪｫｬｭｮｯｰｱｲｳｴｵｶｷｸｹｺｻｼｽｾｿﾀﾁﾂﾃﾄﾅﾆﾇﾈﾉﾊﾋﾌﾍﾎﾏﾐﾑﾒﾓﾔﾕﾖﾗﾘﾙﾚﾛﾜﾝﾞﾟ";
const FULL_KANA = "。「」、・ヲァィゥェォャュョッーアイウエオカキクケコサシスセソタチツテトナニヌネノハヒフヘホマミムメモヤユヨラリルレロワン゛゜";
const TO_HALF = new Map();
const TO_FULL = new Map();
{
  const h = Array.from(HALF_KANA);
  const f = Array.from(FULL_KANA);
  h.forEach((c, i) => {
    TO_HALF.set(f[i], c);
    TO_FULL.set(c, f[i]);
  });
  for (const base of "カキクケコサシスセソタチツテトハヒフヘホ") {
    const voiced = String.fromCharCode(base.charCodeAt(0) + 1);
    TO_HALF.set(voiced, TO_HALF.get(base) + "ﾞ");
    TO_FULL.set(TO_HALF.get(base) + "ﾞ", voiced);
  }
  for (const base of "ハヒフヘホ") {
    const semi = String.fromCharCode(base.charCodeAt(0) + 2);
    TO_HALF.set(semi, TO_HALF.get(base) + "ﾟ");
    TO_FULL.set(TO_HALF.get(base) + "ﾟ", semi);
  }
  TO_HALF.set("ヴ", "ｳﾞ");
  TO_FULL.set("ｳﾞ", "ヴ");
}
function toHalfWidth(s) {
  let out = "";
  for (const ch of s) {
    const c = ch.codePointAt(0);
    if (c >= 0xff01 && c <= 0xff5e) out += String.fromCharCode(c - 0xfee0);
    else if (c === 0x3000) out += " ";
    else out += TO_HALF.get(ch) ?? ch;
  }
  return out;
}
function toFullWidth(s) {
  let out = "";
  const cs = Array.from(s);
  for (let i = 0; i < cs.length; i++) {
    const ch = cs[i];
    const c = ch.codePointAt(0);
    const pair = ch + (cs[i + 1] ?? "");
    if (TO_FULL.has(pair) && pair.length === 2) {
      out += TO_FULL.get(pair);
      i++;
    } else if (c >= 0x21 && c <= 0x7e) out += String.fromCharCode(c + 0xfee0);
    else if (c === 0x20) out += "　";
    else out += TO_FULL.get(ch) ?? ch;
  }
  return out;
}
def("ASC", 1, 1, ([t]) => toHalfWidth(str(t)), L);
def("JIS DBCS", 1, 1, ([t]) => toFullWidth(str(t)), L);
def("CLEAN", 1, 1, ([t]) => str(t).replace(/[\x00-\x1f]/g, ""), L);
def("UNICHAR", 1, 1, ([n]) => {
  const k = int(num(n));
  if (k < 1 || k > 0x10ffff || (k >= 0xd800 && k <= 0xdfff)) throw VALUE;
  return String.fromCodePoint(k);
}, L);
def("UNICODE", 1, 1, ([t]) => {
  const s = str(t);
  if (!s) throw VALUE;
  return s.codePointAt(0);
}, L);
def("ENCODEURL", 1, 1, ([t]) => encodeURIComponent(str(t)).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase()), L);
def("HYPERLINK", 1, 2, ([u, l]) => (isNil(l) ? str(u) : str(l)), L);
def("T", 1, 1, ([v]) => (typeof v === "string" ? v : ""), L);
function groupDigits(intPart) {
  return intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}
function fixedText(x, d, commas, prefix = "") {
  const dec = Math.min(127, int(d));
  const r = roundTo(x, dec);
  const neg = r < 0;
  let s = Math.abs(r).toFixed(Math.max(0, Math.min(100, dec)));
  if (commas) {
    const [ip, fp] = s.split(".");
    s = groupDigits(ip) + (fp !== undefined ? "." + fp : "");
  }
  return (neg ? "-" : "") + prefix + s;
}
def("FIXED", 1, 3, ([x, d, nc]) => fixedText(num(x), lnum(d, 2), !lbool(nc, false)), L);
def("DOLLAR", 1, 2, ([x, d]) => fixedText(num(x), lnum(d, 2), true, "¥"), L);
def("NUMBERVALUE", 1, 3, ([t, ds, gs]) => {
  if (typeof t === "number") return t;
  let s = str(t).replace(/\s+/g, "");
  const dec = isNil(ds) ? "." : str(ds)[0] ?? ".";
  const grp = isNil(gs) ? "," : str(gs)[0] ?? ",";
  if (dec === grp) throw VALUE;
  if (!s) return 0;
  let pct = 0;
  while (s.endsWith("%")) {
    pct++;
    s = s.slice(0, -1);
  }
  const di = s.indexOf(dec);
  if (di >= 0 && s.indexOf(grp, di) >= 0) throw VALUE;
  s = s.split(grp).join("");
  s = s.replace(dec, ".");
  if (!/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(s)) throw VALUE;
  return Number(s) / 100 ** pct;
}, L);
def("JOIN", 2, INF, ([d, ...rest]) => {
  const delim = tv(d);
  const parts = [];
  for (const a of rest) for (const v of flat(a)) parts.push(str(v));
  return parts.join(delim);
});
function valueToText(v, strict) {
  if (v instanceof FErr) return v.code;
  if (typeof v === "string") return strict ? `"${v.replace(/"/g, '""')}"` : v;
  return str(v);
}
def("VALUETOTEXT", 1, 2, ([v, f]) => valueToText(v, lnum(f, 0) === 1), { lift: true, errOk: true });
def("ARRAYTOTEXT", 1, 2, ([a, f]) => {
  const strict = onum(f, 0) === 1;
  const m = toMatrix(a);
  if (!strict) return m.flat().map((v) => valueToText(v, false)).join(", ");
  return "{" + m.map((r) => r.map((v) => valueToText(v, true)).join(",")).join(";") + "}";
});
def("TO_TEXT", 1, 1, ([v]) => str(v), L);
def("TO_DATE TO_DOLLARS TO_PERCENT", 1, 1, ([v]) => (typeof v === "number" ? v : typeof v === "boolean" ? (v ? 1 : 0) : v === null ? 0 : v), L);
def("TO_PURE_NUMBER", 1, 1, ([v]) => {
  if (typeof v === "string") {
    const n = textToNumber(v);
    return n === null ? v : n;
  }
  return v === null ? 0 : typeof v === "boolean" ? (v ? 1 : 0) : v;
}, L);
const THAI_DIGITS = ["ศูนย์", "หนึ่ง", "สอง", "สาม", "สี่", "ห้า", "หก", "เจ็ด", "แปด", "เก้า"];
const THAI_UNITS = ["", "สิบ", "ร้อย", "พัน", "หมื่น", "แสน"];
function thaiBelowMillion(n, first) {
  // n < 1e6
  const ds = String(n).split("").map(Number);
  let s = "";
  const len = ds.length;
  ds.forEach((d, i) => {
    const pos = len - 1 - i;
    if (d === 0) return;
    if (pos === 1 && d === 1) s += "สิบ";
    else if (pos === 1 && d === 2) s += "ยี่สิบ";
    else if (pos === 0 && d === 1 && (len > 1 || !first)) s += "เอ็ด";
    else s += THAI_DIGITS[d] + THAI_UNITS[pos];
  });
  return s;
}
function thaiNumber(n) {
  if (n === 0) return THAI_DIGITS[0];
  const groups = [];
  while (n > 0) {
    groups.unshift(n % 1e6);
    n = Math.floor(n / 1e6);
  }
  let s = "";
  groups.forEach((g, i) => {
    if (g) s += thaiBelowMillion(g, i === 0);
    if (i < groups.length - 1) s += "ล้าน";
  });
  return s;
}
def("BAHTTEXT", 1, 1, ([x]) => {
  const v = roundTo(num(x), 2);
  const neg = v < 0;
  const a = Math.abs(v);
  let baht = Math.floor(a);
  let satang = Math.round((a - baht) * 100);
  if (satang === 100) {
    baht++;
    satang = 0;
  }
  let s = "";
  if (baht > 0 || satang === 0) s += thaiNumber(baht) + "บาท";
  s += satang === 0 ? "ถ้วน" : thaiNumber(satang) + "สตางค์";
  return (neg ? "ลบ" : "") + s;
}, L);
function delimList(d) {
  const out = [];
  for (const v of flat(d)) {
    if (v instanceof FErr) throw v;
    out.push(str(v));
  }
  return out;
}
/** All non-overlapping delimiter matches, left to right: [{ i, len }]. */
function findDelims(text, delims, ci) {
  const hay = ci ? text.toLowerCase() : text;
  const ds = delims.map((d) => (ci ? d.toLowerCase() : d));
  const out = [];
  let i = 0;
  while (i <= hay.length) {
    let best = null;
    for (const d of ds) {
      if (!d) continue;
      const k = hay.indexOf(d, i);
      if (k >= 0 && (!best || k < best.i || (k === best.i && d.length > best.len))) best = { i: k, len: d.length };
    }
    if (!best) break;
    out.push(best);
    i = best.i + best.len;
  }
  return out;
}
function textAround(before, [t, d, n, mm, me, nf]) {
  const text = tv(t);
  const delims = delimList(d);
  const inst = int(onum(n, 1));
  const ci = onum(mm, 0) === 1;
  const matchEnd = onum(me, 0) === 1;
  if (inst === 0 || Math.abs(inst) > Math.max(1, text.length)) throw VALUE;
  const notFound = () => {
    if (!isNil(nf)) return scalarOf(nf);
    throw NA;
  };
  if (delims.every((x) => x === "")) return before ? (inst > 0 ? "" : text) : inst > 0 ? text : "";
  const hits = findDelims(text, delims, ci);
  let hit;
  if (inst > 0) {
    if (inst <= hits.length) hit = hits[inst - 1];
    else if (matchEnd && inst === hits.length + 1) hit = { i: text.length, len: 0 };
  } else {
    const k = hits.length + inst;
    if (k >= 0) hit = hits[k];
    else if (matchEnd && k === -1) hit = { i: 0, len: 0 };
  }
  if (!hit) return notFound();
  return before ? text.slice(0, hit.i) : text.slice(hit.i + hit.len);
}
def("TEXTBEFORE", 2, 6, (a) => textAround(true, a));
def("TEXTAFTER", 2, 6, (a) => textAround(false, a));
def("TEXTSPLIT", 2, 6, ([t, cd, rd, ig, mm, pad]) => {
  const text = tv(t);
  const cols = isNil(cd) ? [] : delimList(cd).filter((x) => x !== "");
  const rows = isNil(rd) ? [] : delimList(rd).filter((x) => x !== "");
  if (!cols.length && !rows.length) throw VALUE;
  const ignore = obool(ig, false);
  const ci = onum(mm, 0) === 1;
  const padV = isNil(pad) ? NA : scalarOf(pad);
  const split = (s, ds) => {
    if (!ds.length) return [s];
    const parts = [];
    let last = 0;
    for (const h of findDelims(s, ds, ci)) {
      parts.push(s.slice(last, h.i));
      last = h.i + h.len;
    }
    parts.push(s.slice(last));
    return ignore ? parts.filter((p) => p !== "") : parts;
  };
  let lines = split(text, rows);
  if (!lines.length) lines = [""];
  const m = lines.map((ln) => {
    const r = split(ln, cols);
    return r.length ? r : [""];
  });
  const w = Math.max(...m.map((r) => r.length));
  return m.map((r) => [...r, ...new Array(w - r.length).fill(padV)]);
});

// ---------------------------------------------------------------- info (extended)

const ERROR_TYPES = { "#NULL!": 1, "#DIV/0!": 2, "#VALUE!": 3, "#REF!": 4, "#NAME?": 5, "#NUM!": 6, "#N/A": 7, "#CIRCULAR!": 8, "#SPILL!": 9 };
def("ERROR.TYPE", 1, 1, ([v]) => {
  if (v instanceof FErr) return ERROR_TYPES[v.code] ?? NA;
  throw NA;
}, { lift: true, errOk: true });
def("TYPE", 1, 1, ([v]) => {
  if (v instanceof Lambda) return 128;
  if (isArrLike(v)) return 64;
  const x = scalarOf(v);
  if (x instanceof FErr) return 16;
  if (typeof x === "string") return 2;
  if (typeof x === "boolean") return 4;
  return 1;
});
def("N", 1, 1, ([v]) => {
  if (v instanceof FErr) throw v;
  if (typeof v === "number") return v;
  if (typeof v === "boolean") return v ? 1 : 0;
  return 0;
}, L);
const EMAIL_RE = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*\.[A-Za-z]{2,}$/;
const URL_RE = /^(?:(?:https?|ftp):\/\/)?(?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,}(?::\d+)?(?:[/?#]\S*)?$/i;
def("ISEMAIL", 1, 1, ([v]) => typeof v === "string" && EMAIL_RE.test(v.trim()), { lift: true, errOk: true });
def("ISURL", 1, 1, ([v]) => typeof v === "string" && URL_RE.test(v.trim()), { lift: true, errOk: true });
const DATE_FNS = new Set("DATE TODAY NOW EDATE EOMONTH DATEVALUE WORKDAY WORKDAY.INTL TO_DATE EPOCHTODATE COUPNCD COUPPCD".split(" "));
const nfOf = (si, c, r) => WB.sheets[si].styles?.[colName(c) + (r + 1)]?.nf;
/** Date (not time-only) number format. */
const isDateNf = (nf) => typeof nf === "string" && isDateFormat(nf) && /[yd]/i.test(nf.replace(/"[^"]*"|\[[^\]]*\]/g, ""));
def("ISDATE", 1, 1, ([node]) => {
  if (node.t === "call" && DATE_FNS.has(node.name)) return !(ev(node) instanceof FErr);
  const raw = ev(node);
  if (raw instanceof Ref && raw.single) {
    const x = readCell(raw.si, raw.c0, raw.r0);
    if (typeof x === "number") return x >= 0 && isDateNf(nfOf(raw.si, raw.c0, raw.r0));
  }
  const v = scalarOf(raw);
  if (typeof v !== "string") return false;
  const p = parseInput(v.trim());
  return typeof p.value === "number" && !!p.nf && /[yd]/i.test(p.nf);
}, { lazy: true });
def("ISREF", 1, 1, ([v]) => v instanceof Ref);
function formulaAt(ref) {
  if (!(ref instanceof Ref)) throw NA;
  const sheet = WB.sheets[ref.si];
  const key = colName(ref.c0) + (ref.r0 + 1);
  return isFormulaCell(sheet.cells[key], sheet.styles[key]) ? sheet.cells[key] : undefined;
}
def("ISFORMULA", 1, 1, ([v]) => {
  if (!(v instanceof Ref)) throw VALUE;
  return formulaAt(v) !== undefined;
});
def("FORMULATEXT", 1, 1, ([v]) => {
  const raw = formulaAt(v);
  if (raw !== undefined) return raw;
  throw NA;
});
def("ISOMITTED", 1, 1, ([node]) => {
  if (node.t === "empty") return true;
  if (node.t !== "name") return false;
  const b = ENV && lookupName(node.v);
  return !!b && b.value === OMITTED;
}, { lazy: true });
def("SHEET", 0, 1, ([v]) => {
  if (v === undefined) return CTX.si + 1;
  if (v instanceof Ref) return v.si + 1;
  const name = tv(v);
  const i = sheetIndex(name);
  if (i < 0) throw NA;
  return i + 1;
});
def("SHEETS", 0, 1, ([v]) => (v instanceof Ref ? 1 : WB.sheets.length));
/** Excel CELL("format") code for a number format ("G", "F2", ",0", "C2", "P0", "S2", "D1"…"D9"). */
function cellFormatCode(nf) {
  if (typeof nf !== "string" || !nf || /^(general|g\/通用格式|常规|@)$/i.test(nf)) return "G";
  const sections = nf.split(";");
  const first = sections[0];
  const bare = first.replace(/"[^"]*"|\\.|_.|\*./g, "").replace(/\[[^\]]*\]/g, "");
  const suffix = (sections[1] && /\[red\]/i.test(sections[1]) ? "-" : "") + (sections[1] && /\(/.test(sections[1].replace(/"[^"]*"/g, "")) ? "()" : "");
  if (isDateFormat(nf)) {
    const t = bare.toLowerCase();
    const hasY = /y/.test(t);
    const hasD = /d/.test(t);
    const hasMon = /m{3}/.test(t);
    const hasH = /h/.test(t);
    const hasS = /s/.test(t);
    const ampm = /am\/pm|a\/p|上午\/下午/.test(t);
    if (hasY || hasD) {
      if (hasY && hasD) return hasMon ? "D1" : "D4";
      if (hasD) return hasMon ? "D2" : "D5";
      return "D3";
    }
    if (hasH || hasS) return ampm ? (hasS ? "D6" : "D7") : hasS ? "D8" : "D9";
    return "D4";
  }
  const dm = /\.([0#?]+)/.exec(bare);
  const dec = dm ? dm[1].length : 0;
  if (/[eE][+-]/.test(bare)) return "S" + dec + suffix;
  if (/%/.test(bare)) return "P" + dec + suffix;
  if (/[$¥￥€£]/.test(first) || /\[\$[^\]]*\]/.test(first)) return "C" + dec + suffix;
  if (/[0#]/.test(bare)) return (/,/.test(bare) ? "," : "F") + dec + suffix;
  return "G";
}
def("CELL", 1, 2, ([k, r]) => {
  const kind = tv(k).toLowerCase();
  const ref = r === undefined || r === null ? new Ref(CTX.si, CTX.c, CTX.r, CTX.c, CTX.r) : r;
  if (!(ref instanceof Ref)) throw VALUE;
  const sheetPrefix = ref.si !== CTX.si ? quoteSheetName(WB.sheets[ref.si].name) + "!" : "";
  const value = readCell(ref.si, ref.c0, ref.r0);
  switch (kind) {
    case "address":
      return `${sheetPrefix}$${colName(ref.c0)}$${ref.r0 + 1}`;
    case "col":
      return ref.c0 + 1;
    case "row":
      return ref.r0 + 1;
    case "contents":
      return value;
    case "type":
      return value === null ? "b" : typeof value === "string" ? "l" : "v";
    case "filename":
    case "sheet":
      return WB.sheets[ref.si].name;
    case "format":
      return cellFormatCode(nfOf(ref.si, ref.c0, ref.r0));
    case "prefix":
      return typeof value === "string" ? "'" : "";
    case "protect":
    case "color":
    case "parentheses":
      return 0;
    case "width":
      return 8;
    default:
      throw VALUE;
  }
});

// ---------------------------------------------------------------- lookup & dynamic arrays (extended)

def("AREAS", 1, 1, ([r]) => {
  if (!(r instanceof Ref)) throw VALUE;
  return 1;
});
function pickIndices(n, args) {
  const out = [];
  for (const a of args)
    for (const v of flat(a)) {
      if (v instanceof FErr) throw v;
      const k = int(num(v));
      if (k === 0 || Math.abs(k) > n) throw VALUE;
      out.push(k > 0 ? k - 1 : n + k);
    }
  return out;
}
def("CHOOSECOLS", 2, INF, ([a, ...cs]) => {
  const m = toMatrix(a);
  const idx = pickIndices(m[0].length, cs);
  return m.map((r) => idx.map((j) => r[j]));
});
def("CHOOSEROWS", 2, INF, ([a, ...rs]) => {
  const m = toMatrix(a);
  const idx = pickIndices(m.length, rs);
  return idx.map((i) => m[i].slice());
});
def("TAKE", 2, 3, ([a, r, c]) => {
  const m = toMatrix(a);
  const rows = isNil(r) ? m.length : int(nv(r));
  const cols = isNil(c) ? m[0].length : int(nv(c));
  if (rows === 0 || cols === 0) throw VALUE;
  const rs = rows > 0 ? m.slice(0, rows) : m.slice(Math.max(0, m.length + rows));
  return rs.map((row) => (cols > 0 ? row.slice(0, cols) : row.slice(Math.max(0, row.length + cols))));
});
def("DROP", 2, 3, ([a, r, c]) => {
  const m = toMatrix(a);
  const rows = isNil(r) ? 0 : int(nv(r));
  const cols = isNil(c) ? 0 : int(nv(c));
  const rs = rows >= 0 ? m.slice(rows) : m.slice(0, Math.max(0, m.length + rows));
  const out = rs.map((row) => (cols >= 0 ? row.slice(cols) : row.slice(0, Math.max(0, row.length + cols))));
  if (!out.length || !out[0].length) throw VALUE;
  return out;
});
def("EXPAND", 2, 4, ([a, r, c, p]) => {
  const m = toMatrix(a);
  const rows = isNil(r) ? m.length : int(nv(r));
  const cols = isNil(c) ? m[0].length : int(nv(c));
  if (rows < m.length || cols < m[0].length) throw VALUE;
  const pad = isNil(p) ? NA : scalarOf(p);
  const out = [];
  for (let i = 0; i < rows; i++) {
    const row = [];
    for (let j = 0; j < cols; j++) row.push(i < m.length && j < m[0].length ? m[i][j] : pad);
    out.push(row);
  }
  return out;
});
def("HSTACK", 1, INF, (args) => {
  const ms = args.map(toMatrix);
  const h = Math.max(...ms.map((m) => m.length));
  const out = [];
  for (let i = 0; i < h; i++) {
    const row = [];
    for (const m of ms) for (let j = 0; j < m[0].length; j++) row.push(i < m.length ? m[i][j] : NA);
    out.push(row);
  }
  return out;
});
def("VSTACK", 1, INF, (args) => {
  const ms = args.map(toMatrix);
  const w = Math.max(...ms.map((m) => m[0].length));
  const out = [];
  for (const m of ms) for (const r of m) out.push([...r, ...new Array(w - r.length).fill(NA)]);
  return out;
});
function toVector(args, byRow) {
  const [a, ig, sc] = args;
  const m = toMatrix(a);
  const ignore = int(onum(ig, 0));
  if (ignore < 0 || ignore > 3) throw VALUE;
  const scanCol = obool(sc, false);
  const vals = [];
  const take = (v) => {
    if ((ignore & 1) && (v === null || v === undefined)) return;
    if ((ignore & 2) && v instanceof FErr) return;
    vals.push(v);
  };
  if (scanCol) for (let j = 0; j < m[0].length; j++) for (let i = 0; i < m.length; i++) take(m[i][j]);
  else for (const r of m) for (const v of r) take(v);
  if (!vals.length) throw VALUE;
  return byRow ? [vals] : vals.map((v) => [v]);
}
def("TOCOL", 1, 3, (a) => toVector(a, false));
def("TOROW", 1, 3, (a) => toVector(a, true));
function wrap(args, byRows) {
  const [a, n, p] = args;
  const m = toMatrix(a);
  if (m.length > 1 && m[0].length > 1) throw VALUE;
  const vals = m.flat();
  const k = int(nv(n));
  if (k < 1) throw NUM;
  const pad = isNil(p) ? NA : scalarOf(p);
  const groups = [];
  for (let i = 0; i < vals.length; i += k) {
    const g = vals.slice(i, i + k);
    while (g.length < k) g.push(pad);
    groups.push(g);
  }
  return byRows ? groups : transpose(groups);
}
def("WRAPROWS", 2, 3, (a) => wrap(a, true));
def("WRAPCOLS", 2, 3, (a) => wrap(a, false));
def("ARRAY_CONSTRAIN", 3, 3, ([a, r, c]) => {
  const m = toMatrix(a);
  const rows = int(nv(r));
  const cols = int(nv(c));
  if (rows < 1 || cols < 1) throw VALUE;
  return m.slice(0, rows).map((row) => row.slice(0, cols));
});
def("XMATCH", 2, 4, ([v, arr, mode0, search]) => {
  const keys = lookupLine(arr);
  const [md, sm] = lookupModes(mode0, search);
  const one = (val) => {
    if (val instanceof FErr) return val;
    const i = xIndex(keys, val, md, sm);
    return i < 0 ? NA : i + 1;
  };
  if (isArrLike(v)) return toMatrix(v).map((r) => r.map(one));
  const r = one(sv(v));
  if (r instanceof FErr) throw r;
  return r;
});
def("SORTBY", 2, INF, ([a, ...rest]) => {
  const m = toMatrix(a);
  const keys = [];
  for (let i = 0; i < rest.length; i += 2) {
    const k = toMatrix(rest[i]);
    const ord = isNil(rest[i + 1]) ? 1 : int(nv(rest[i + 1]));
    if (ord !== 1 && ord !== -1) throw VALUE;
    keys.push({ k, desc: ord === -1 });
  }
  const byCols = keys.every(({ k }) => k.length === 1 && k[0].length === m[0].length && m[0].length > 1) && !keys.every(({ k }) => k.length === m.length && k[0].length === 1);
  if (!byCols) {
    for (const { k } of keys) if (k.length !== m.length || k[0].length !== 1) throw VALUE;
    const idx = m.map((_, i) => i);
    idx.sort((x, y) => {
      for (const { k, desc } of keys) {
        const c = sortCmp(k[x][0], k[y][0], desc);
        if (c) return c;
      }
      return x - y;
    });
    return idx.map((i) => m[i]);
  }
  const idx = m[0].map((_, j) => j);
  idx.sort((x, y) => {
    for (const { k, desc } of keys) {
      const c = sortCmp(k[0][x], k[0][y], desc);
      if (c) return c;
    }
    return x - y;
  });
  return m.map((r) => idx.map((j) => r[j]));
});
def("SORTN", 1, INF, ([a, n, tie, ...specs]) => {
  const m = toMatrix(a);
  const count = int(onum(n, 1));
  const mode0 = int(onum(tie, 0));
  if (count < 0 || mode0 < 0 || mode0 > 3) throw VALUE;
  const keys = [];
  for (let i = 0; i < specs.length; i += 2) {
    const c = int(nv(specs[i]));
    if (c < 1 || c > m[0].length) throw VALUE;
    keys.push({ c: c - 1, desc: !obool(specs[i + 1], true) });
  }
  if (!keys.length) for (let j = 0; j < m[0].length; j++) keys.push({ c: j, desc: false });
  const idx = m.map((_, i) => i);
  const cmp = (x, y) => {
    for (const { c, desc } of keys) {
      const r = sortCmp(m[x][c], m[y][c], desc);
      if (r) return r;
    }
    return 0;
  };
  idx.sort((x, y) => cmp(x, y) || x - y);
  const rowKey = (i) => JSON.stringify(m[i].map(valueKey));
  let out = [];
  if (mode0 === 0) out = idx.slice(0, count);
  else if (mode0 === 1) {
    out = idx.slice(0, count);
    if (count > 0) {
      const last = idx[count - 1];
      for (let k = count; k < idx.length && last !== undefined && cmp(idx[k], last) === 0; k++) out.push(idx[k]);
    }
  } else {
    const seen = new Map();
    for (const i of idx) {
      const key = rowKey(i);
      if (!seen.has(key)) {
        if (seen.size >= count) {
          if (mode0 === 2) continue;
          continue;
        }
        seen.set(key, [i]);
      } else if (mode0 === 3) seen.get(key).push(i);
    }
    out = [...seen.values()].flat();
  }
  if (!out.length) throw NA;
  return out.map((i) => m[i]);
});

// ---------------------------------------------------------------- LAMBDA & friends

function paramName(node) {
  if (!node || node.t !== "name" || node.sheet != null) throw VALUE;
  return node.v;
}
def("LAMBDA", 1, 254, (args) => {
  const params = args.slice(0, -1).map(paramName);
  if (new Set(params).size !== params.length) throw VALUE;
  return new Lambda(params, args[args.length - 1], ENV);
}, { lazy: true });
def("LET", 3, 253, (args) => {
  if (args.length % 2 === 0) throw VALUE;
  const prev = ENV;
  try {
    for (let i = 0; i + 1 < args.length; i += 2) {
      const name = paramName(args[i]);
      const value = ev(args[i + 1]);
      ENV = { name, value, parent: ENV };
    }
    return ev(args[args.length - 1]);
  } finally {
    ENV = prev;
  }
}, { lazy: true });
function lambdaArg(v) {
  if (!(v instanceof Lambda)) throw VALUE;
  return v;
}
/** Scalar result of a per-cell lambda call. */
function cellResult(v) {
  if (v instanceof Ref) return v.single ? readCell(v.si, v.c0, v.r0) : VALUE;
  if (Array.isArray(v)) return v.length === 1 && v[0].length === 1 ? v[0][0] : VALUE;
  if (v instanceof Lambda) return VALUE;
  return v;
}
function callCell(fn, vals) {
  try {
    return cellResult(applyLambda(fn, vals));
  } catch (e) {
    if (e instanceof FErr) return e;
    throw e;
  }
}
def("MAP", 2, INF, (args) => {
  const fn = lambdaArg(args[args.length - 1]);
  const mats = args.slice(0, -1).map(toMatrix);
  if (fn.params.length !== mats.length) throw VALUE;
  return broadcast(mats, (...vals) => callCell(fn, vals));
});
def("REDUCE", 3, 3, ([init, arr, f]) => {
  const fn = lambdaArg(f);
  if (fn.params.length !== 2) throw VALUE;
  let acc = isArrLike(init) ? init : scalarOf(init);
  for (const v of toMatrix(arr).flat()) acc = applyLambda(fn, [acc, v]);
  return acc;
});
def("SCAN", 3, 3, ([init, arr, f]) => {
  const fn = lambdaArg(f);
  if (fn.params.length !== 2) throw VALUE;
  let acc = scalarOf(init);
  return toMatrix(arr).map((r) =>
    r.map((v) => {
      acc = callCell(fn, [acc, v]);
      return acc;
    }),
  );
});
def("BYROW", 2, 2, ([arr, f]) => {
  const fn = lambdaArg(f);
  if (fn.params.length !== 1) throw VALUE;
  return toMatrix(arr).map((r) => [callCell(fn, [[r]])]);
});
def("BYCOL", 2, 2, ([arr, f]) => {
  const fn = lambdaArg(f);
  if (fn.params.length !== 1) throw VALUE;
  const m = toMatrix(arr);
  return [m[0].map((_, j) => callCell(fn, [m.map((r) => [r[j]])]))];
});
def("MAKEARRAY", 3, 3, ([r, c, f]) => {
  const rows = int(nv(r));
  const cols = int(nv(c));
  const fn = lambdaArg(f);
  if (rows < 1 || cols < 1) throw VALUE;
  if (rows * cols > 1e6) throw NUM;
  const out = [];
  for (let i = 1; i <= rows; i++) {
    const row = [];
    for (let j = 1; j <= cols; j++) row.push(callCell(fn, [i, j]));
    out.push(row);
  }
  return out;
});

// ---------------------------------------------------------------- database functions

function dbRows(database, field, criteria, fieldRequired = true) {
  const db = toMatrix(database);
  const heads = db[0].map((h) => (h === null ? "" : str(h).toLowerCase()));
  let col = -1;
  if (!isNil(field)) {
    const f = sv(field);
    if (typeof f === "number") {
      col = int(f) - 1;
      if (col < 0 || col >= heads.length) throw VALUE;
    } else {
      col = heads.indexOf(str(f).toLowerCase());
      if (col < 0) throw VALUE;
    }
  } else if (fieldRequired) throw VALUE;
  const cr = toMatrix(criteria);
  const cHeads = cr[0].map((h) => (h === null ? "" : heads.indexOf(str(h).toLowerCase())));
  const conds = [];
  for (let i = 1; i < cr.length; i++) {
    const row = [];
    for (let j = 0; j < cr[i].length; j++) {
      const v = cr[i][j];
      if (v === null || v === "") continue;
      row.push({ col: cHeads[j], pred: criterion(v) });
    }
    conds.push(row);
  }
  const out = [];
  for (let i = 1; i < db.length; i++) {
    const rec = db[i];
    const ok = !conds.length || conds.some((row) => row.every(({ col: c, pred }) => c >= 0 && pred(rec[c])));
    if (ok) out.push(col >= 0 ? rec[col] : rec);
  }
  return out;
}
const dbNums = (vals) => numsOnly(vals);
def("DSUM", 3, 3, ([d, f, c]) => sum(dbNums(dbRows(d, f, c))));
def("DAVERAGE", 3, 3, ([d, f, c]) => avg(dbNums(dbRows(d, f, c))));
def("DCOUNT", 3, 3, ([d, f, c]) => {
  const rows = dbRows(d, f, c, false);
  return isNil(f) ? rows.length : rows.filter((v) => typeof v === "number").length;
});
def("DCOUNTA", 3, 3, ([d, f, c]) => {
  const rows = dbRows(d, f, c, false);
  return isNil(f) ? rows.length : rows.filter((v) => v !== null && v !== "").length;
});
def("DGET", 3, 3, ([d, f, c]) => {
  const rows = dbRows(d, f, c);
  if (!rows.length) throw VALUE;
  if (rows.length > 1) throw NUM;
  return rows[0] === null ? 0 : rows[0];
});
def("DMAX", 3, 3, ([d, f, c]) => maxOf(dbNums(dbRows(d, f, c))));
def("DMIN", 3, 3, ([d, f, c]) => minOf(dbNums(dbRows(d, f, c))));
def("DPRODUCT", 3, 3, ([d, f, c]) => dbNums(dbRows(d, f, c)).reduce((a, b) => a * b, 1));
def("DSTDEV", 3, 3, ([d, f, c]) => Math.sqrt(variance(dbNums(dbRows(d, f, c)), true)));
def("DSTDEVP", 3, 3, ([d, f, c]) => Math.sqrt(variance(dbNums(dbRows(d, f, c)), false)));
def("DVAR", 3, 3, ([d, f, c]) => variance(dbNums(dbRows(d, f, c)), true));
def("DVARP", 3, 3, ([d, f, c]) => variance(dbNums(dbRows(d, f, c)), false));

// ---------------------------------------------------------------- external data, images

/** Prefix of an IMAGE() result; the UI renders such strings as in-cell images. */
export const IMAGE_PREFIX = "\u0001IMG:";
/** URL of an IMAGE() result value, or null for any other value. */
export function imageFromValue(v) {
  return typeof v === "string" && v.startsWith(IMAGE_PREFIX) ? v.slice(IMAGE_PREFIX.length) : null;
}
class FormulaImage {
  constructor(src, mode, w, h) {
    this.src = src;
    this.mode = mode;
    this.w = w;
    this.h = h;
  }
  toString() { return IMAGE_PREFIX + this.src; }
}

// 支持逐格或批量引用明文网址。不把其他公式计算、拼接出的表格内容发送给图片服务器。
function imageArgument(node) {
  if (node.t === "lit") return node.v;
  if (node.t !== "ref" || node.spill) return VALUE;
  const target = ev(node);
  if (!(target instanceof Ref)) return REF;
  const ref = clipRef(target);
  const sh = WB.sheets[ref.si];
  const source = (c, r) => {
    const key = refName(c, r);
    return sh.recs.has(key) ? VALUE : sh.cells[key] ?? null;
  };
  if (ref.single) return source(ref.c0, ref.r0);
  const rows = ref.r1 - ref.r0 + 1, cols = ref.c1 - ref.c0 + 1;
  if (rows * cols > 1e6) return NUM;
  return Array.from({ length: rows }, (_, r) =>
    Array.from({ length: cols }, (_, c) => source(ref.c0 + c, ref.r0 + r)));
}

def("IMAGE", 1, 4, ([u, m, width, height]) => {
  const src = imageSource(str(u).trim());
  if (!src || (src.startsWith("data:") && src.length - src.indexOf(",") - 1 > 4 * Math.ceil(MAX_WEB_IMAGE / 3))) throw VALUE;
  const mode = m == null ? 1 : num(m);
  if (![1, 2, 3, 4].includes(mode)) throw VALUE;
  const w = mode === 4 ? num(width) : undefined, h = mode === 4 ? num(height) : undefined;
  if (mode === 4 && !validImageSize({ w, h })) throw VALUE;
  return new FormulaImage(src, mode, w, h);
}, L);
/** Normalise an external 2-D result (IMPORTRANGE / IMPORT*) into engine values. */
function importedMatrix(data) {
  const rows = data.map((row) => (Array.isArray(row) ? row : [row]));
  const w = rows.reduce((width, row) => Math.max(width, row.length), 1);
  return rows.map((row) => {
    const out = [];
    for (let j = 0; j < w; j++) {
      const v = row[j];
      if (v === undefined || v === null) out.push(null);
      else if (typeof v === "string" && ERRORS.includes(v)) out.push(ERR[v]);
      else if (typeof v === "number" || typeof v === "string" || typeof v === "boolean") out.push(v);
      else out.push(String(v));
    }
    return out;
  });
}
const NET_FNS = new Set(["IMPORTDATA", "IMPORTFEED", "IMPORTHTML", "IMPORTXML"]);
const unsupportedCalculated = new Set([
  ...NET_FNS, "RAND", "RANDARRAY", "RANDBETWEEN", "TODAY", "NOW", "VLOOKUP", "HLOOKUP", "XLOOKUP",
  "IMPORTRANGE", "INDIRECT", "OFFSET", "GETPIVOTDATA",
]);

/** 透视表先把字段替换为占位常量，再用同一套公式语法校验，避免把字符串里的地址误判为引用。 */
export function calculatedExpressionError(expression) {
  return expressionError(expression, true);
}

/** 条件格式可以使用地址、跨表引用及当前位置，但不从外部加载数据。 */
export function conditionExpressionError(expression) {
  return expressionError(expression, false);
}

function expressionError(expression, calculated) {
  let root;
  try {
    root = parseFormula(expression);
  } catch {
    return "公式不完整，请检查运算符和括号";
  }
  const stack = [root];
  while (stack.length) {
    const node = stack.pop();
    if (calculated && ["ref", "name", "range", "invoke"].includes(node.t)) return "只能用单引号引用源数据字段，不能直接引用单元格";
    if (node.t === "call") {
      const fn = FN[node.name];
      if (calculated && (!fn || unsupportedCalculated.has(node.name))) return `计算字段不支持 ${node.name} 函数`;
      if (!fn || NET_FNS.has(node.name) || ["IMPORTRANGE", "IMAGE"].includes(node.name)) return `条件格式不支持 ${node.name} 函数`;
      if (node.args.length < fn.min || node.args.length > fn.max) return `${node.name} 函数的参数数量不正确`;
    }
    if (node.a) stack.push(node.a);
    if (node.b) stack.push(node.b);
    for (const arg of node.args ?? []) stack.push(arg);
    for (const row of node.rows ?? []) for (const item of row) stack.push(item);
  }
  return "";
}
/** IMPORT* via opts.netFetch(fn, args): 2-D array → spill; null (loading) → #N/A; "#…" → that error. */
function netImport(fn) {
  return (args) => {
    const vals = args.map((a) => {
      if (a === undefined) return undefined;
      const v = scalarOf(a);
      if (v instanceof FErr) throw v;
      return v;
    });
    while (vals.length && vals[vals.length - 1] === undefined) vals.pop();
    if (typeof vals[0] !== "string" || !vals[0].trim()) throw VALUE;
    if (!WB.netFetch) throw NA;
    let res;
    try {
      res = WB.netFetch(fn, vals.map((v) => (v === undefined ? null : v)), {
        sheet: WB.sheets[CTX.si].src.id, cell: CTX.key, col: CTX.c, row: CTX.r,
        direct: CTX.ast?.t === "call" && CTX.ast.name === fn,
      });
    } catch {
      throw NA;
    }
    if (res === null || res === undefined) throw NA;
    if (typeof res === "string") throw res.startsWith("#") ? ERR[res.toUpperCase()] ?? NA : NA;
    if (!Array.isArray(res) || !res.length) throw NA;
    return importedMatrix(res);
  };
}
def("IMPORTDATA", 1, 3, netImport("IMPORTDATA"));
def("IMPORTFEED", 1, 4, netImport("IMPORTFEED"));
def("IMPORTHTML", 3, 4, netImport("IMPORTHTML"));
def("IMPORTXML", 2, 3, netImport("IMPORTXML"));
/**
 * IMPORTDATA / IMPORTFEED / IMPORTHTML / IMPORTXML calls in a formula whose
 * arguments are all literals: [{ fn, args }] (omitted args are null). For prefetching.
 */
export function netCalls(formula) {
  return literalCalls(formula, NET_FNS);
}

const RANGE_FNS = new Set(["IMPORTRANGE"]);
export function importRangeCalls(formula) {
  return literalCalls(formula, RANGE_FNS);
}

function literalArgs(n) {
  const args = [];
  for (const a of n.args) {
    if (a.t === "empty") args.push(null);
    else if (a.t === "lit" && (typeof a.v === "string" || typeof a.v === "number" || typeof a.v === "boolean")) args.push(a.v);
    else if (a.t === "un" && a.op === "-" && a.a.t === "lit" && typeof a.a.v === "number") args.push(-a.a.v);
    else return null;
  }
  while (args.length && args[args.length - 1] === null) args.pop();
  return args;
}

function literalCalls(formula, names) {
  if (typeof formula !== "string" || formula[0] !== "=") return [];
  let ast;
  try {
    ast = parseFormula(formula);
  } catch {
    return [];
  }
  const out = [];
  const walk = (n) => {
    if (!n || typeof n !== "object") return;
    if (n.t === "call" && names.has(n.name)) {
      const args = literalArgs(n);
      if (args) out.push(n.name === "IMPORTRANGE" ? { fn: n.name, args, direct: n === ast } : { fn: n.name, args });
    }
    for (const k of ["a", "b", "f"]) walk(n[k]);
    for (const a of n.args ?? []) walk(a);
    for (const r of n.rows ?? []) for (const x of r) walk(x);
  };
  walk(ast);
  return out;
}
/** Resolve PAC links with the same parameter priority as the editor. */
export function importRangeId(text) {
  const s = String(text ?? "").trim();
  let m = /[?&#]pac_target=([^&#\s]+)/.exec(s) ?? /[?&#]target=([^&#\s]+)/.exec(s);
  if (m) {
    try { return decodeURIComponent(m[1]); } catch { return ""; }
  }
  m = /\/(?:d|sheets?|spreadsheets?)\/([A-Za-z0-9_-]{6,})/.exec(s);
  if (m && /^https?:\/\//i.test(s)) return m[1];
  return s;
}
def("IMPORTRANGE", 2, 2, ([u, r]) => {
  const id = importRangeId(tv(u));
  const range = tv(r).trim();
  if (!id || !range || !WB.importRange) throw REF;
  let data;
  try {
    data = WB.importRange(id, range);
  } catch {
    throw REF;
  }
  if (!Array.isArray(data) || !data.length) throw REF;
  return importedMatrix(data);
});

// ---------------------------------------------------------------- GETPIVOTDATA (pivot metadata)

const cellText = (v) => (v === null || v === undefined ? "" : v instanceof FErr ? v.code : str(v)).trim().toLowerCase();
/** Pivots placed on a sheet: [{ cfg, c0, r0, c1, r1 }] (output ranges, 0-based). */
function sheetPivots(sh) {
  const out = [];
  const src = sh.src ?? {};
  if (src.pivot) {
    const at = src.pivot.at ? parseRef(src.pivot.at) : { col: 0, row: 0 };
    const { maxR, maxC } = sheetBounds(sh);
    out.push({ cfg: src.pivot, c0: at.col, r0: at.row, c1: Math.max(at.col, maxC), r1: Math.max(at.row, maxR) });
  }
  for (const p of src.pivots ?? []) {
    if (!p?.out) continue;
    try {
      const b = parseRange(p.out);
      out.push({ cfg: p, c0: b.c0, r0: b.r0, c1: b.c1, r1: b.r1 });
    } catch {
      // ignore malformed ranges
    }
  }
  return out;
}
/** Field name of a source column (header text, localized column number when blank, calc:name for calculated fields). */
function pivotFieldName(cfg, col) {
  if (col < 0 && cfg.fieldOpts?.[col]?.name) return cfg.fieldOpts[col].name;
  if (typeof col === "string" && col.startsWith("calc:")) return col.slice(5);
  let b;
  try {
    b = parseRange(cfg.source.range);
  } catch {
    return pivotColumnName(cfg.locale, Number(col) + 1);
  }
  const key = cfg.source?.sheet;
  let si = WB.sheets.findIndex((x) => x.src?.id !== undefined && x.src.id === key);
  if (si < 0) si = sheetIndex(String(key ?? ""));
  if (si < 0) return pivotColumnName(cfg.locale, Number(col) - b.c0 + 1);
  const v = readCell(si, Number(col), b.r0);
  return v === null || v === undefined || v === "" ? pivotColumnName(cfg.locale, Number(col) - b.c0 + 1) : str(v);
}
def("GETPIVOTDATA", 2, INF, ([name, anchor, ...pairs]) => {
  if (!(anchor instanceof Ref)) throw REF;
  if (pairs.length % 2) throw REF;
  const sh = WB.sheets[anchor.si];
  const pv = sheetPivots(sh).find((p) => anchor.c0 >= p.c0 && anchor.c0 <= p.c1 && anchor.r0 >= p.r0 && anchor.r0 <= p.r1);
  if (!pv) throw REF;
  const { cfg } = pv;
  const rowsF = cfg.rows ?? [];
  const colsF = cfg.cols ?? [];
  const valsF = cfg.values ?? [];
  if (!valsF.length) throw REF;
  const at = (c, r) => readCell(anchor.si, pv.c0 + c, pv.r0 + r);
  const { first, vertical, rowStep, colHeader } = pivotOffsets(cfg);
  const headerRows = pivotHeaderRows(cfg);
  const W = pv.c1 - pv.c0 + 1;
  const H = pv.r1 - pv.r0 + 1;
  // value field
  const want = cellText(sv(name));
  const vi = valsF.findIndex((v, k) => {
    const label = cellText(vertical ? at(first - 1, headerRows + k) : colHeader ? at(0, 0) : at(first + k, headerRows - 1));
    return [cellText(v.name), label, cellText(pivotFieldName(cfg, v.col))].includes(want);
  });
  if (vi < 0) throw REF;
  // requested items per row / column field
  const rowNames = rowsF.map((c) => cellText(pivotFieldName(cfg, c)));
  const colNames = colsF.map((c) => cellText(pivotFieldName(cfg, c)));
  const rowWant = new Array(rowsF.length).fill(undefined);
  const colWant = new Array(colsF.length).fill(undefined);
  const itemText = (v) => cellText(v === null || v === "" ? cfg.display?.emptyLabel ?? pivotLabels(cfg.locale).blank : v);
  for (let k = 0; k < pairs.length; k += 2) {
    const field = cellText(sv(pairs[k]));
    const item = itemText(sv(pairs[k + 1]));
    let i = rowNames.indexOf(field);
    if (i >= 0) {
      rowWant[i] = item;
      continue;
    }
    i = colNames.indexOf(field);
    if (i >= 0) {
      colWant[i] = item;
      continue;
    }
    throw REF;
  }
  const prefixLen = (arr) => {
    const n = arr.findIndex((x) => x === undefined);
    const len = n < 0 ? arr.length : n;
    if (arr.slice(len).some((x) => x !== undefined)) throw REF; // only leading fields can be given
    return len;
  };
  const rLen = prefixLen(rowWant);
  const cLen = prefixLen(colWant);
  const block = pivotColumns(cfg, W, at).find(({ key }) => {
    if (!cLen) return !key.length;
    if (headerRows === 2) return cLen === colsF.length && cellText(key[0]) === colWant.join(" / ");
    return key.length === cLen && key.every((item, i) => cellText(item) === colWant[i]);
  });
  if (!block) throw REF;
  const col = block.c + (vertical ? 0 : vi);
  // rows: fill the blank (non-repeated) row labels down; recognise subtotal and grand total rows
  let row = -1;
  let prev = [];
  for (let r = headerRows; r < H && row < 0; r += rowStep) {
    const labels = [];
    for (let i = 0; i < rowsF.length; i++) labels.push(at(i, r));
    const texts = labels.map((v) => (v === null || v === "" ? null : cellText(v)));
    if (!rowsF.length) {
      if (!rLen) row = r;
      continue;
    }
    const firstSet = texts.findIndex((t) => t !== null);
    if (cfg.display?.rowTotal !== false && r + rowStep === H) {
      if (rLen === 0) row = r;
      continue;
    }
    const sub = firstSet >= 0 && firstSet < rowsF.length - 1 && texts.slice(firstSet + 1).every((t) => t === null) &&
      texts[firstSet] === cellText(pivotSubtotal(cfg.locale, prev[firstSet] ?? ""));
    if (sub) {
      if (rLen === firstSet + 1 && rowWant.slice(0, rLen).every((x, i) => x === prev[i])) row = r;
      continue;
    }
    const key = prev.slice(0, rowsF.length);
    for (let i = 0; i < rowsF.length; i++) if (texts[i] !== null) {
      key[i] = texts[i];
      for (let j = i + 1; j < rowsF.length; j++) if (texts[j] !== null) key[j] = texts[j];
      break;
    }
    prev = key;
    if (rLen === rowsF.length && key.every((x, i) => x === rowWant[i])) row = r;
  }
  if (row < 0) throw REF;
  const v = at(col, row + (vertical ? vi : 0));
  if (v instanceof FErr) throw v;
  if (v === null || v === undefined || v === "") throw REF;
  return v;
});

// ---------------------------------------------------------------- QUERY (Google Visualization query subset)

const Q_KEYWORDS = new Set(
  "select where group by pivot order limit offset label format options asc desc and or not is null contains starts ends with matches like true false date datetime timeofday timestamp".split(" "),
);
const Q_AGGS = new Set(["sum", "avg", "count", "max", "min"]);
function queryTokens(q) {
  const toks = [];
  let i = 0;
  while (i < q.length) {
    const ch = q[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      let j = i + 1;
      let v = "";
      while (j < q.length && q[j] !== ch) v += q[j++];
      if (j >= q.length) throw VALUE;
      toks.push({ t: ch === "`" ? "id" : "str", v });
      i = j + 1;
      continue;
    }
    const rest = q.slice(i);
    let m = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(rest);
    if (m) {
      toks.push({ t: "num", v: Number(m[0]) });
      i += m[0].length;
      continue;
    }
    m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(rest);
    if (m) {
      toks.push({ t: "word", v: m[0] });
      i += m[0].length;
      continue;
    }
    m = /^(?:!=|<>|<=|>=|[=<>+\-*/(),])/.exec(rest);
    if (m) {
      toks.push({ t: "op", v: m[0] === "<>" ? "!=" : m[0] });
      i += m[0].length;
      continue;
    }
    throw VALUE;
  }
  return toks;
}
function parseQuery(text, colIndex) {
  const toks = queryTokens(text);
  let p = 0;
  const peek = () => toks[p];
  const isKw = (w, k = 0) => toks[p + k]?.t === "word" && toks[p + k].v.toLowerCase() === w;
  const isOp = (o) => toks[p]?.t === "op" && toks[p].v === o;
  const expectKw = (w) => {
    if (!isKw(w)) throw VALUE;
    p++;
  };
  const expectOp = (o) => {
    if (!isOp(o)) throw VALUE;
    p++;
  };
  function primary() {
    const t = toks[p++];
    if (!t) throw VALUE;
    if (t.t === "num") return { k: "lit", v: t.v };
    if (t.t === "str") return { k: "lit", v: t.v };
    if (t.t === "id") return { k: "col", i: colIndex(t.v), text: t.v };
    if (t.t === "op" && t.v === "(") {
      const e = orExpr();
      expectOp(")");
      return e;
    }
    if (t.t === "op" && t.v === "-") return { k: "neg", a: primary() };
    if (t.t !== "word") throw VALUE;
    const w = t.v.toLowerCase();
    if (w === "true" || w === "false") return { k: "lit", v: w === "true" };
    if ((w === "date" || w === "datetime" || w === "timestamp") && peek()?.t === "str") {
      const s = toks[p++].v;
      const v = parseInput(s.trim()).value;
      if (typeof v !== "number") throw VALUE;
      return { k: "lit", v };
    }
    if (isOp("(")) {
      p++;
      const args = [];
      if (!isOp(")")) {
        for (;;) {
          if (Q_AGGS.has(w) && isOp("*")) {
            p++;
            args.push({ k: "lit", v: 1 });
          } else args.push(orExpr());
          if (isOp(",")) {
            p++;
            continue;
          }
          break;
        }
      }
      expectOp(")");
      if (Q_AGGS.has(w)) {
        if (args.length !== 1) throw VALUE;
        return { k: "agg", fn: w, a: args[0], text: `${w}(${args[0].text ?? ""})` };
      }
      return { k: "fn", fn: w, args, text: `${w}()` };
    }
    if (Q_KEYWORDS.has(w)) throw VALUE;
    return { k: "col", i: colIndex(t.v), text: t.v };
  }
  function mul() {
    let a = primary();
    while (isOp("*") || isOp("/")) {
      const op = toks[p++].v;
      a = { k: "bin", op, a, b: primary() };
    }
    return a;
  }
  function add() {
    let a = mul();
    while (isOp("+") || isOp("-")) {
      const op = toks[p++].v;
      a = { k: "bin", op, a, b: mul() };
    }
    return a;
  }
  function cmp() {
    const a = add();
    const t = peek();
    if (t?.t === "op" && ["=", "!=", "<", ">", "<=", ">="].includes(t.v)) {
      p++;
      return { k: "bin", op: t.v, a, b: add() };
    }
    if (isKw("is")) {
      p++;
      let neg = false;
      if (isKw("not")) {
        p++;
        neg = true;
      }
      expectKw("null");
      return { k: "isnull", a, neg };
    }
    if (isKw("contains")) {
      p++;
      return { k: "bin", op: "contains", a, b: add() };
    }
    if (isKw("starts") || isKw("ends")) {
      const op = toks[p++].v.toLowerCase();
      expectKw("with");
      return { k: "bin", op, a, b: add() };
    }
    if (isKw("matches") || isKw("like")) {
      const op = toks[p++].v.toLowerCase();
      return { k: "bin", op, a, b: add() };
    }
    return a;
  }
  function notExpr() {
    if (isKw("not")) {
      p++;
      return { k: "not", a: notExpr() };
    }
    return cmp();
  }
  function andExpr() {
    let a = notExpr();
    while (isKw("and")) {
      p++;
      a = { k: "bin", op: "and", a, b: notExpr() };
    }
    return a;
  }
  function orExpr() {
    let a = andExpr();
    while (isKw("or")) {
      p++;
      a = { k: "bin", op: "or", a, b: andExpr() };
    }
    return a;
  }
  const q = { select: null, where: null, groupBy: [], pivot: [], orderBy: [], limit: -1, offset: 0, labels: [] };
  const list = (f) => {
    const out = [f()];
    while (isOp(",")) {
      p++;
      out.push(f());
    }
    return out;
  };
  while (p < toks.length) {
    if (isKw("select")) {
      p++;
      if (isOp("*")) {
        p++;
        q.select = null;
      } else q.select = list(orExpr);
    } else if (isKw("where")) {
      p++;
      q.where = orExpr();
    } else if (isKw("group") && isKw("by", 1)) {
      p += 2;
      q.groupBy = list(orExpr);
    } else if (isKw("pivot")) {
      p++;
      q.pivot = list(orExpr);
    } else if (isKw("order") && isKw("by", 1)) {
      p += 2;
      q.orderBy = list(() => {
        const e = orExpr();
        let desc = false;
        if (isKw("asc")) p++;
        else if (isKw("desc")) {
          p++;
          desc = true;
        }
        return { e, desc };
      });
    } else if (isKw("limit")) {
      p++;
      const t = toks[p++];
      if (t?.t !== "num") throw VALUE;
      q.limit = t.v;
    } else if (isKw("offset")) {
      p++;
      const t = toks[p++];
      if (t?.t !== "num") throw VALUE;
      q.offset = t.v;
    } else if (isKw("label")) {
      p++;
      q.labels = list(() => {
        const e = orExpr();
        const t = toks[p++];
        if (t?.t !== "str") throw VALUE;
        return { e, v: t.v };
      });
    } else if (isKw("format")) {
      p++;
      list(() => {
        orExpr();
        if (toks[p]?.t !== "str") throw VALUE;
        p++;
      });
    } else if (isKw("options")) {
      p++;
      while (p < toks.length && toks[p].t === "word") p++;
    } else throw VALUE;
  }
  return q;
}
const exprKey = (e) => JSON.stringify(e, (k, v) => (k === "text" ? undefined : v));
function hasAgg(e) {
  if (!e || typeof e !== "object") return false;
  if (e.k === "agg") return true;
  return ["a", "b"].some((k) => hasAgg(e[k])) || (e.args ?? []).some(hasAgg);
}
function qCompare(x, y) {
  if (x === null || y === null || x === undefined || y === undefined) return null;
  if (typeof x !== typeof y) return null;
  if (typeof x === "string") return x < y ? -1 : x > y ? 1 : 0;
  if (typeof x === "boolean") return x === y ? 0 : x ? 1 : -1;
  return x < y ? -1 : x > y ? 1 : 0;
}
function qEval(e, row, group) {
  switch (e.k) {
    case "lit":
      return e.v;
    case "col": {
      const v = row ? row[e.i] : null;
      return v === "" ? null : v;
    }
    case "neg": {
      const v = qEval(e.a, row, group);
      return typeof v === "number" ? -v : null;
    }
    case "not": {
      const v = qEval(e.a, row, group);
      return v === null ? null : !v;
    }
    case "isnull": {
      const v = qEval(e.a, row, group);
      return e.neg ? v !== null : v === null;
    }
    case "agg": {
      const vals = (group ?? (row ? [row] : [])).map((r) => qEval(e.a, r, null)).filter((v) => v !== null && v !== undefined);
      if (e.fn === "count") return vals.length;
      if (e.fn === "sum" || e.fn === "avg") {
        const ns = vals.filter((v) => typeof v === "number");
        if (!ns.length) return e.fn === "sum" ? 0 : null;
        const s = sum(ns);
        return e.fn === "sum" ? s : s / ns.length;
      }
      if (!vals.length) return null;
      return vals.reduce((a, b) => {
        const c = qCompare(b, a);
        if (c === null) return a;
        return (e.fn === "max" ? c > 0 : c < 0) ? b : a;
      });
    }
    case "fn": {
      const args = e.args.map((a) => qEval(a, row, group));
      const x = args[0];
      switch (e.fn) {
        case "upper":
          return typeof x === "string" ? x.toUpperCase() : x;
        case "lower":
          return typeof x === "string" ? x.toLowerCase() : x;
        case "year":
          return typeof x === "number" ? ymd(x).y : null;
        case "month":
          return typeof x === "number" ? ymd(x).m - 1 : null;
        case "day":
          return typeof x === "number" ? ymd(x).d : null;
        case "quarter":
          return typeof x === "number" ? Math.ceil(ymd(x).m / 3) : null;
        case "dayofweek":
          return typeof x === "number" ? ymd(x).wd + 1 : null;
        case "hour":
          return typeof x === "number" ? Math.floor(secsOf(x) / 3600) : null;
        case "minute":
          return typeof x === "number" ? Math.floor((secsOf(x) % 3600) / 60) : null;
        case "second":
          return typeof x === "number" ? secsOf(x) % 60 : null;
        case "now":
          return WB.nowSerial;
        case "todate":
          return typeof x === "number" ? Math.floor(x) : null;
        case "datediff":
          return typeof x === "number" && typeof args[1] === "number" ? Math.floor(x) - Math.floor(args[1]) : null;
        case "abs":
          return typeof x === "number" ? Math.abs(x) : null;
        default:
          throw VALUE;
      }
    }
    case "bin": {
      const a = qEval(e.a, row, group);
      if (e.op === "and") return !!a && !!qEval(e.b, row, group);
      if (e.op === "or") return !!a || !!qEval(e.b, row, group);
      const b = qEval(e.b, row, group);
      switch (e.op) {
        case "+":
        case "-":
        case "*":
        case "/": {
          if (typeof a !== "number" || typeof b !== "number") return null;
          if (e.op === "/") return b === 0 ? null : a / b;
          return e.op === "+" ? a + b : e.op === "-" ? a - b : a * b;
        }
        case "contains":
          return typeof a === "string" && typeof b === "string" && a.includes(b);
        case "starts":
          return typeof a === "string" && typeof b === "string" && a.startsWith(b);
        case "ends":
          return typeof a === "string" && typeof b === "string" && a.endsWith(b);
        case "matches":
          return typeof a === "string" && typeof b === "string" && regex(`^(?:${b})$`).test(a);
        case "like": {
          if (typeof a !== "string" || typeof b !== "string") return false;
          const re = "^" + b.split("").map((ch) => (ch === "%" ? "[\\s\\S]*" : ch === "_" ? "[\\s\\S]" : escapeRe(ch))).join("") + "$";
          return new RegExp(re).test(a);
        }
        default: {
          const c = qCompare(a, b);
          if (c === null) return e.op === "!=" && !(a === null && b === null) && a !== b;
          return { "=": c === 0, "!=": c !== 0, "<": c < 0, ">": c > 0, "<=": c <= 0, ">=": c >= 0 }[e.op];
        }
      }
    }
    default:
      throw VALUE;
  }
}
const qKey = (vals) => JSON.stringify(vals.map((v) => (v === null || v === undefined ? null : valueKey(v))));
const qText = (v) => (v === null || v === undefined ? "" : typeof v === "number" ? numText(v) : str(v));
/** QUERY … pivot: one output column per (aggregate × distinct pivot value). */
function queryPivot(q, select, rows, labelOf) {
  if (!select.some(hasAgg)) throw VALUE;
  const keyCols = select.filter((e) => !hasAgg(e));
  for (const e of keyCols) if (!q.groupBy.some((g) => exprKey(g) === exprKey(e))) throw VALUE;
  const aggCols = select.filter(hasAgg);
  // distinct pivot values, ascending
  const pmap = new Map();
  for (const r of rows) {
    const vals = q.pivot.map((e) => qEval(e, r, null));
    const k = qKey(vals);
    if (!pmap.has(k)) pmap.set(k, vals);
  }
  const pkeys = [...pmap.entries()].sort((a, b) => {
    for (let i = 0; i < a[1].length; i++) {
      const c = sortCmp(a[1][i], b[1][i], false);
      if (c) return c;
    }
    return 0;
  });
  // groups (a single group when there is no group by)
  const groups = new Map();
  for (const r of rows) {
    const keyVals = q.groupBy.map((g) => qEval(g, r, null));
    const k = qKey(keyVals);
    if (!groups.has(k)) groups.set(k, { keyVals, rows: [] });
    groups.get(k).rows.push(r);
  }
  let gs = [...groups.values()];
  if (!q.groupBy.length && !gs.length) gs = [{ keyVals: [], rows: [] }];
  gs.sort((a, b) => {
    for (let i = 0; i < a.keyVals.length; i++) {
      const c = sortCmp(a.keyVals[i], b.keyVals[i], false);
      if (c) return c;
    }
    return 0;
  });
  if (q.orderBy.length) {
    const keyed = gs.map((g, i) => ({ g, i, k: q.orderBy.map(({ e }) => qEval(e, g.rows[0] ?? null, g.rows)) }));
    keyed.sort((x, y) => {
      for (let t = 0; t < q.orderBy.length; t++) {
        const c = sortCmp(x.k[t], y.k[t], q.orderBy[t].desc);
        if (c) return c;
      }
      return x.i - y.i;
    });
    gs = keyed.map((x) => x.g);
  }
  gs = gs.slice(q.offset, q.limit >= 0 ? q.offset + q.limit : undefined);
  const header = [...keyCols.map(labelOf)];
  for (const e of aggCols) for (const [, pv] of pkeys) header.push(`${pv.map(qText).join(", ")} ${labelOf(e)}`);
  const body = gs.map((g) => {
    const out = keyCols.map((e) => {
      const v = qEval(e, g.rows[0] ?? null, null);
      return v === null || v === undefined ? "" : v;
    });
    const byPivot = new Map();
    for (const r of g.rows) {
      const k = qKey(q.pivot.map((e) => qEval(e, r, null)));
      if (!byPivot.has(k)) byPivot.set(k, []);
      byPivot.get(k).push(r);
    }
    for (const e of aggCols)
      for (const [k] of pkeys) {
        const sub = byPivot.get(k);
        const v = sub ? qEval(e, sub[0], sub) : null;
        out.push(v === null || v === undefined ? "" : v);
      }
    return out;
  });
  return [header, ...body];
}
def("QUERY", 1, 3, ([data, qa, ha]) => {
  const M = toMatrix(data);
  const W = M[0].length;
  const ids = [];
  for (let j = 0; j < W; j++) ids.push(data instanceof Ref ? colName(data.c0 + j) : null);
  const colIndex = (name) => {
    const up = name.toUpperCase();
    const m = /^COL(\d+)$/.exec(up);
    if (m && Number(m[1]) >= 1 && Number(m[1]) <= W) return Number(m[1]) - 1;
    const i = ids.indexOf(up);
    if (i < 0) throw VALUE;
    return i;
  };
  const q = parseQuery(isNil(qa) ? "" : tv(qa), colIndex);
  let hdr = isNil(ha) ? -1 : int(nv(ha));
  if (hdr < 0) {
    const first = M[0];
    hdr = M.length > 1 && first.every((v) => typeof v === "string" && v !== "") ? 1 : 0;
  }
  hdr = Math.min(hdr, M.length);
  for (const r of M) for (const v of r) if (v instanceof FErr) throw v;
  const headText = (i) =>
    M.slice(0, hdr)
      .map((r) => (r[i] === null ? "" : str(r[i])))
      .filter((s) => s !== "")
      .join(" ");
  const body = M.slice(hdr);
  const select = q.select ?? M[0].map((_, i) => ({ k: "col", i, text: ids[i] ?? `Col${i + 1}` }));
  let rows = q.where ? body.filter((r) => qEval(q.where, r, null) === true) : body;
  const labelOf = (e) => {
    const l = q.labels.find((x) => exprKey(x.e) === exprKey(e));
    if (l) return l.v;
    if (e.k === "col") return headText(e.i);
    if (e.k === "agg") {
      const inner = labelOf(e.a);
      return inner ? `${e.fn} ${inner}` : e.fn;
    }
    return e.text ?? "";
  };
  if (q.pivot.length) return queryPivot(q, select, rows, labelOf);
  const aggregate = q.groupBy.length > 0 || select.some(hasAgg);
  let out;
  if (aggregate) {
    const groups = new Map();
    for (const r of rows) {
      const keyVals = q.groupBy.map((g) => qEval(g, r, null));
      const key = JSON.stringify(keyVals.map((v) => (v === null ? null : valueKey(v))));
      if (!groups.has(key)) groups.set(key, { keyVals, rows: [] });
      groups.get(key).rows.push(r);
    }
    let gs = [...groups.values()];
    if (!q.groupBy.length && !gs.length) gs = [{ keyVals: [], rows: [] }];
    gs.sort((a, b) => {
      for (let i = 0; i < a.keyVals.length; i++) {
        const c = sortCmp(a.keyVals[i], b.keyVals[i], false);
        if (c) return c;
      }
      return 0;
    });
    out = gs.map((g) => ({ row: g.rows[0] ?? null, group: g.rows }));
  } else out = rows.map((r) => ({ row: r, group: null }));
  if (q.orderBy.length) {
    const keyed = out.map((o, i) => ({ o, i, k: q.orderBy.map(({ e }) => qEval(e, o.row, o.group)) }));
    keyed.sort((x, y) => {
      for (let t = 0; t < q.orderBy.length; t++) {
        const c = sortCmp(x.k[t], y.k[t], q.orderBy[t].desc);
        if (c) return c;
      }
      return x.i - y.i;
    });
    out = keyed.map((x) => x.o);
  }
  out = out.slice(q.offset, q.limit >= 0 ? q.offset + q.limit : undefined);
  const values = out.map((o) =>
    select.map((e) => {
      const v = qEval(e, o.row, o.group);
      return v === null || v === undefined ? "" : v;
    }),
  );
  const withHeader = hdr > 0 || q.labels.length > 0 || aggregate;
  const result = withHeader ? [select.map(labelOf), ...values] : values;
  if (!result.length) throw NA;
  return result;
});

// ================================================================ function info

// 名称、分类、语法和说明取自飞书《表格函数大全》。
const INFO_TEXT = `
DATE	日期	DATE(年, 月, 日)	将提供的年、月、日转换为日期。
DATEDIF	日期	DATEDIF(起始日期, 结束日期, 单位)	计算两个日期之间的天数、月数或年数。
DATEVALUE	日期	DATEVALUE(日期字符串)	将提供的已知格式日期字符串转换为数值格式的日期，以便进行日期计算。
DAY	日期	DAY(日期值)	以数字格式返回特定日期所在的当月几号。
DAYS	日期	DAYS(结束日期, 起始日期)	返回两个日期之间的天数。
DAYS360	日期	DAYS360(起始日期, 结束日期, [方法])	按照每年 360 天，返回两个日期之间的差（用于计算利息）。
EDATE	日期	EDATE(开始日期, 月数)	返回在输入日期特定月数之前或者之后的日期。
EOMONTH	日期	EOMONTH(开始日期, 月数)	返回与开始日期相隔数月的某个月份最后一天的日期。
EPOCHTODATE	日期	EPOCHTODATE(timestamp, [time_unit])	将 Unix 纪元时间戳（以秒、毫秒或微秒为单位）转换为世界协调时间 (UTC) 的日期时间。
HOUR	日期	HOUR(时间)	以数字格式返回特定时间的小时部分。
ISOWEEKNUM	日期	ISOWEEKNUM(日期)	返回指定日期所在的年内 ISO 周数。
MINUTE	日期	MINUTE(时间)	以数字格式返回特定时间的分钟部分。
MONTH	日期	MONTH(日期值)	以数字格式返回特定日期所在的月份。
NETWORKDAYS	日期	NETWORKDAYS(起始日期, 结束日期, [节假日])	返回所提供的两个日期之间的净工作日天数。
NETWORKDAYS.INTL	日期	NETWORKDAYS.INTL(起始日期, 结束日期, [周末], [节假日])	返回给定的两个日期之间的净工作日天数（排除指定的周末和节假日）。
NOW	日期	NOW()	返回日期格式的当前日期和时间。
SECOND	日期	SECOND(时间)	以数字格式返回特定时间的秒钟部分。
TIME	日期	TIME(时, 分, 秒)	将时、分、秒转化为时间。
TIMEVALUE	日期	TIMEVALUE(时间字符串)	返回以数字表示的 24 小时中的时间。
TODAY	日期	TODAY()	返回日期格式的当天日期。
WEEKDAY	日期	WEEKDAY(日期值, [类型])	返回一个数字，对应于提供的日期所在的星期几。
WEEKNUM	日期	WEEKNUM(日期, [类型])	返回一个数字，表示给定日期在当年的第几周。
WORKDAY	日期	WORKDAY(起始日期, 天数, [节假日])	指定工作日天数，计算结束日期。
WORKDAY.INTL	日期	WORKDAY.INTL(起始日期, 天数, [周末], [节假日])	计算指定工作日天数之后的日期（排除指定的周末和节假日）。
YEAR	日期	YEAR(日期值)	返回给定日期所在的年份。
YEARFRAC	日期	YEARFRAC(起始日期, 结束日期, [天数计算方法])	使用指定的天数计算方式进行计算，返回介于两个日期之间的年数（包括小数部分）。
DAVERAGE	数据库	DAVERAGE(数据库, 字段, 条件)	返回一组值的平均值，这组值是使用 SQL 式查询从数据库表格式数组或范围中选取的。
DCOUNT	数据库	DCOUNT(数据库, 字段, 条件)	统计数值个数，这些值是使用 SQL 式查询从数据库表格式数组或范围中选取的。
DCOUNTA	数据库	DCOUNTA(数据库, 字段, 条件)	统计数值和文本值的个数，这些值是使用 SQL 式查询从数据库表格式数组或范围中选取的。
DGET	数据库	DGET(数据库, 字段, 条件)	使用 SQL 式查询，返回数据库表格式数组或范围中的单个值。
DMAX	数据库	DMAX(数据库, 字段, 条件)	返回最大值，该值是使用 SQL 式查询从数据库表格式数组或范围中选取的。
DMIN	数据库	DMIN(数据库, 字段, 条件)	返回最小值，该值是使用 SQL 式查询从数据库表格式数组或范围中选取的。
DPRODUCT	数据库	DPRODUCT(数据库, 字段, 条件)	返回一组数值的乘积，这些数值是使用 SQL 式查询从数据库表格式数组或范围中选取的。
DSTDEV	数据库	DSTDEV(数据库, 字段, 条件)	返回样本的标准偏差，该样本是使用 SQL 式查询从数据库表格式数组或范围中选取的。
DSTDEVP	数据库	DSTDEVP(数据库, 字段, 条件)	返回样本总体的标准偏差，该样本是使用 SQL 式查询从数据库表格式数组或范围中选取的。
DSUM	数据库	DSUM(数据库, 字段, 条件)	返回一组数值的和,这些数值是使用 SQL 式查询从数据库表格式数组或范围中选取的。
DVAR	数据库	DVAR(数据库, 字段, 条件)	返回样本的方差，该样本是使用 SQL 式查询从数据库表格式数组或范围中选取的。
DVARP	数据库	DVARP(数据库, 字段, 条件)	返回样本总体的方差，该样本是使用 SQL 式查询从数据库表格式数组或范围中选取的。
CELL	信息	CELL(信息类型, [引用])	获取给定单元格的信息。
ERROR.TYPE	信息	ERROR.TYPE(引用)	返回与其他单元格中的错误值相对应的数字。
ISBLANK	信息	ISBLANK(值)	检查所引用的单元格是否为空。
ISDATE	信息	ISDATE(值)	检查某个值是否为日期。
ISEMAIL	信息	ISEMAIL(值)	检查某个值是否为有效的电子邮件地址。
ISERR	信息	ISERR(值)	检查某个值是否为“#N/A”以外的错误值。
ISERROR	信息	ISERROR(值)	检查某个值是否为错误值。
ISFORMULA	信息	ISFORMULA(值)	检查公式是否位于引用的单元格中。
ISLOGICAL	信息	ISLOGICAL(值)	检查某个值为 TRUE 还是 FALSE。
ISNA	信息	ISNA(值)	检查某个值是否为错误值 #N/A。
ISNONTEXT	信息	ISNONTEXT(值)	检查某个值是否为非文本。
ISNUMBER	信息	ISNUMBER(值)	检查某个值是否为数字。
ISOMITTED	信息	ISOMITTED(参数)	检查 LAMBDA 中的值是否缺失，并返回 TRUE 或 FALSE。
ISREF	信息	ISREF(值)	检查某个值是否为有效的单元格引用。
ISTEXT	信息	ISTEXT(值)	检查某个值是否为文本。
ISURL	信息	ISURL(值)	检查某个值是否为有效网址。
N	信息	N(值)	将提供的参数返回为数值。
NA	信息	NA()	返回 #NA 错误值。
SHEET	信息	SHEET([值])	返回引用工作表的工作表编号。
SHEETS	信息	SHEETS([引用])	返回引用中的工作表数。省略引用时返回工作簿中的工作表总数。
TYPE	信息	TYPE(值)	返回与传递给函数的数据类型相关联的数字。
AND	逻辑	AND(逻辑表达式1, [逻辑表达式2, ...])	当提供的所有参数均为逻辑 true 时返回 true；如果提供的参数中任何一个为逻辑 false，则返回 false。
BYCOL	逻辑	BYCOL(array_or_range, lambda)	按列对范围进行分组。
BYROW	逻辑	BYROW(array_or_range, lambda)	按行对范围进行分组。
FALSE	逻辑	FALSE()	返回逻辑值 FALSE。
IF	逻辑	IF(逻辑表达式, [为 TRUE 时的返回值], [为 FALSE 时的返回值])	当逻辑表达式的值为 TRUE 时返回一个值，而当其为 FALSE 时返回另一个值。
IFERROR	逻辑	IFERROR(值, 错误情况的返回值)	如果第一个参数不是错误值，就返回第一个参数；否则，当第二个参数存在时返回第二个参数，不存在则返回空白值。
IFNA	逻辑	IFNA(值, #N/A情况的返回值)	如果公式返回错误值 #N/A，则结果返回你指定的值；否则返回公式的结果。
IFS	逻辑	IFS(条件1, 值1, [条件2, ...], [值2, ...])	IFS 函数检查是否满足一个或多个条件，且返回符合第一个 TRUE 条件的值。 IFS 可以取代多个嵌套 IF 语句，并且有多个条件时更方便阅读。
LAMBDA	逻辑	LAMBDA([名称1, ...], 公式表达式)	使用参数名和一个表达式定义自定义函数。
LET	逻辑	LET(名称, 值表达式, [名称2, 值表达式2, ...], 使用 LET 名称的公式)	为中间结果指定名称，再用这些名称计算最后一个表达式。每个值表达式只计算一次。
MAKEARRAY	逻辑	MAKEARRAY(rows, columns, lambda)	创建计算数组。
MAP	逻辑	MAP(数组1, [数组2, ...], lambda)	对各数组中相同位置的值应用 LAMBDA 函数，返回新数组。
NOT	逻辑	NOT(逻辑表达式)	对其参数的逻辑求反。
OR	逻辑	OR(逻辑表达式1, [逻辑表达式2, ...])	只要提供的参数中任何一个为逻辑真就返回 true，如果提供的所有参数均为逻辑假则返回 false。
REDUCE	逻辑	REDUCE(initial_value, array_or_range, lambda)	将数组缩减为累计结果。
SCAN	逻辑	SCAN(initial_value, array_or_range, lambda)	扫描数组并产生中间值。
SWITCH	逻辑	SWITCH(表达式, 匹配值1, 结果1, [匹配值2, 结果2, ...], [默认返回值])	根据案例列表测试表达式，并返回第一个匹配案例的对应值；没有相符结果时，返回默认值（可选）。
TRUE	逻辑	TRUE()	返回逻辑值 TRUE。
XOR	逻辑	XOR(逻辑表达式1, [逻辑表达式2, ...])	当提供的参数中有奇数个参数在逻辑上为 true 时，XOR 函数会返回 true，反之则返回 false。
ADDRESS	查找	ADDRESS(行, 列, [绝对或相对模式], [采用A1标记形式], [工作表])	返回字符串形式的单元格引用。
AREAS	查找	AREAS(区域引用)	返回引用中的区域个数。
CHOOSE	查找	CHOOSE(索引, 值1, [值2, ...])	基于索引返回选择列表中的元素。
CHOOSECOLS	查找	CHOOSECOLS(数组, 列序号1, [列序号2, ...])	创建由指定列组成的数组。
CHOOSEROWS	查找	CHOOSEROWS(数组, 行序号1, [行序号2, ...])	创建由指定行组成的数组。
COLUMN	查找	COLUMN([单元格引用])	按照 A=1 的规则返回指定单元格的列号。
COLUMNS	查找	COLUMNS(范围)	返回指定数组或范围中的列数。
DROP	查找	DROP(数组, 行, [列])	从数组的开头或结尾中排除指定数量的行或列，可用于去掉报表中的表头或脚注，只返回表格数据。
EXPAND	查找	EXPAND(数组, 行数, [列数], [填充值])	将数组展开或填充到指定的行和列尺寸。
FILTER	查找	FILTER(范围, 条件, [无匹配时的返回值])	筛选出满足条件的行或列。可指定没有匹配项时的返回值。
FORMULATEXT	查找	FORMULATEXT(单元格引用)	以字符串的形式返回公式。
GETPIVOTDATA	查找	GETPIVOTDATA(值名称, 任何数据透视表单元格, [原始列, ...], [数据透视表内容, ...])	从与指定行和列标题对应的数据透视表中提取汇总值。
HLOOKUP	查找	HLOOKUP(要搜索的值, 范围, 索引, [近似匹配])	横向查找。在范围的第一行中搜索某个键值，并返回所找到的列中指定单元格的值。
HSTACK	查找	HSTACK(范围1, [范围2, ...])	按水平方向附加范围。
IMPORTRANGE	查找	IMPORTRANGE(电子表格链接, 范围字符串)	从指定的电子表格中导入相应范围的单元格。
INDEX	查找	INDEX(引用, 行, [列])	返回指定行、列交叉处的值。行号或列号为 0 时返回整列或整行。
INDIRECT	查找	INDIRECT(单元格引用, [引用样式])	返回以字符串指定的单元格引用。
LOOKUP	查找	LOOKUP(搜索键值, 搜索范围 | 搜索结果数组, [结果范围])	在已排序的行或列中查找某个键值，并返回结果范围内与该键值位置（即该键值在搜索行或列中的位置）相同的单元格的值。
MATCH	查找	MATCH(搜索键值, 范围, [搜索类型])	返回与指定值相匹配的项在范围中的相对位置。
OFFSET	查找	OFFSET(单元格引用, 行偏移量, 列偏移量, [高度], [宽度])	给定某范围的起始单元格引用以及该范围涵盖的行列数量，返回该范围的引用。
ROW	查找	ROW([单元格引用])	返回指定单元格的行号。
ROWS	查找	ROWS(范围)	返回指定数组或范围中的行数。
SORT	查找	SORT(数据, [排序下标], [排序顺序], [排序方向])	对某个区域或数组的内容进行排序。
SORTBY	查找	SORTBY(范围, 排序依据列1, [顺序类型1], [排序依据列2, ...], [顺序类型2, ...])	按指定列对范围中的行进行排序。
SORTN	查找	SORTN(范围, [n], [显示相同值的模式], [排序列, ...], [按升序排列, ...])	返回排序后数据集中的前 n 个项目。
TAKE	查找	TAKE(数组, 行, [列])	从数组的开头或末尾返回指定数量的连续行或列。
TOCOL	查找	TOCOL(数组或范围, [忽略 ], [按列扫描])	将数组转换为单列。
TOROW	查找	TOROW(数组或范围, [忽略 ], [按列扫描 ])	将数组转换为单行。
TRANSPOSE	查找	TRANSPOSE(数组或范围)	将数组或单元格范围的行列转置。
VLOOKUP	查找	VLOOKUP(搜索键值, 范围, 索引, [近似匹配])	纵向查找。在范围的第一列中搜索某个键值，并返回所找到的行中指定单元格的值。
VSTACK	查找	VSTACK(范围1, [范围2, ...])	按垂直方向附加范围。
WRAPCOLS	查找	WRAPCOLS(范围, 列最大格数, [填充值])	按指定大小的列将提供的范围换行。
WRAPROWS	查找	WRAPROWS(范围, 行最大格数, [填充值])	按指定大小的行将提供的范围换行。
XMATCH	查找	XMATCH(搜索键值, 搜索范围, [匹配模式], [搜索模式])	在数组或单元格区域搜索指定项，然后返回该项的相对位置。
ABS	数学	ABS(数值)	返回数值的绝对值。
ACOS	数学	ACOS(数值)	返回数值的反余弦值，以弧度表示。
ACOSH	数学	ACOSH(数值)	返回数值的反双曲余弦值。
ACOT	数学	ACOT(值)	返回数值的反余切值，以弧度表示。
ACOTH	数学	ACOTH(值)	返回数值的反双曲余切值，以弧度表示。
AGGREGATE	数学	AGGREGATE(函数代码, 选项, 范围1, [范围2, ...])	返回列表或数据库中的合计。
ARABIC	数学	ARABIC(罗马数字)	计算给定罗马数字的值。
ASIN	数学	ASIN(数值)	返回数值的反正弦值，以弧度表示。
ASINH	数学	ASINH(数值)	返回数值的反双曲正弦值。
ATAN	数学	ATAN(数值)	返回数值的反正切值，以弧度表示。
ATAN2	数学	ATAN2(x, y)	返回给定的 X 轴及 Y 轴坐标值的反正切值。
ATANH	数学	ATANH(数值)	返回数值的反双曲正切值。
BASE	数学	BASE(值, 基数, [最小长度])	将数值转换为以其他基数表示的文本，例如以 2 为底的二进制。
CEILING	数学	CEILING(值, [因数])	将数值向上舍入为指定因数最接近的整数倍。
CEILING.MATH	数学	CEILING.MATH(数值, [有效位数], [模式])	将数值向上舍入为指定因数最接近的整数倍；如果数值为负数，则按接近或远离 0 舍入（取决于模式）。
CEILING.PRECISE	数学	CEILING.PRECISE(数值, [有效位数])	将数值向上舍入为指定因数最接近的整数倍。不论数值为正数或负数，都会舍入。
COMBIN	数学	COMBIN(n, k)	返回给定数目的项目的组合数。 使用 COMBIN 确定给定数量项目的总组数。
COMBINA	数学	COMBINA(n, k)	返回从指定对象总数中选择特定数量对象的方法总数（包括多次选择相同对象的方法数）。
COS	数学	COS(角度)	返回角度的余弦值（角度以弧度表示）。
COSH	数学	COSH(数值)	返回实数的双曲余弦值。
COT	数学	COT(角度)	返回给定角度（以弧度表示）的余切值。
COTH	数学	COTH(值)	返回给定实数的双曲余切值。
COUNTBLANK	数学	COUNTBLANK(值1)	计算区域内空白单元格的数量。
COUNTUNIQUE	数学	COUNTUNIQUE(值1, [值2, ...])	计算范围中不重复数值的个数。
CSC	数学	CSC(角度)	返回给定角度（以弧度表示）的余割值。
CSCH	数学	CSCH(值)	返回给定实数的双曲余割值。
DECIMAL	数学	DECIMAL(值, 底数)	将以其他基数表示的数值文本转换为以 10 为底的数值（十进制）。
DEGREES	数学	DEGREES(角度)	将以弧度表示的角度值转换为度。
EVEN	数学	EVEN(数值)	将数值向上取整为最接近的偶整数。
EXP	数学	EXP(指数)	返回欧拉数 e (~2.718) 的指定次幂。
FACT	数学	FACT(数值)	返回数值的阶乘。
FACTDOUBLE	数学	FACTDOUBLE(数值)	返回数值的双阶乘。
FLATTEN	数学	FLATTEN(范围, [范围 2, ...])	将值合并到单列。
FLOOR	数学	FLOOR(值, [因数])	将数值向下舍入为指定因数最接近的整数倍。
FLOOR.MATH	数学	FLOOR.MATH(数值, [有效位数], [模式])	将数值向下舍入为指定因数最接近的整数倍；如果数值为负数，则按接近或远离 0 舍入（取决于模式）。
FLOOR.PRECISE	数学	FLOOR.PRECISE(数值, [有效位数])	将数值向下舍入为指定因数最接近的整数倍。不论数值为正数或负数，都会舍入。
GCD	数学	GCD(数值1, [数值2, ...])	返回一个或多个整数的最大公约数。
INT	数学	INT(数值)	将数值向下取整为小于或等于该数的最接近的整数。
ISEVEN	数学	ISEVEN(数值)	检查所提供的数值是否为偶数。
ISO.CEILING	数学	ISO.CEILING(数值, [基数])	将数值向上舍入为最接近的因数倍数。
ISODD	数学	ISODD(数值)	检查所提供的数值是否为奇数。
LCM	数学	LCM(数值1, [数值2, ...])	返回一个或多个整数的最小公倍数。
LN	数学	LN(数值)	返回数值以 e（欧拉数）为底的对数。
LOG	数学	LOG(数值, [底数])	返回数值以指定数为底的对数。
LOG10	数学	LOG10(数值)	返回数字以 10 为底的对数。
MDETERM	数学	MDETERM(方阵)	计算方阵的行列式值。
MINVERSE	数学	MINVERSE(方阵)	返回方阵的逆矩阵。
MMULT	数学	MMULT(矩阵1, 矩阵2)	计算给定数组或范围所对应的两个矩阵的矩阵乘积。
MOD	数学	MOD(被除数, 除数)	返回取模运算的结果，即除法运算后的余数。
MROUND	数学	MROUND(数值, 因数)	将数值取整为另一整数最接近的整数倍。
MULTINOMIAL	数学	MULTINOMIAL(数值1, [数值2, ...])	多项分布函数。
MUNIT	数学	MUNIT(维度)	返回单位矩阵。
ODD	数学	ODD(数值)	将数值向上取整为最接近的奇整数。
PI	数学	PI()	返回数字 3.14159265358979（数学常量 pi），精确到 15 个数字。
POWER	数学	POWER(基数, 指数)	返回数值的指定次幂。
PRODUCT	数学	PRODUCT(乘数1, [乘数2, ...])	返回将一组数相乘所得的结果。
QUOTIENT	数学	QUOTIENT(被除数, 除数)	返回除法的整数部分。
RADIANS	数学	RADIANS(角度)	将度数转换为弧度。
RAND	数学	RAND()	返回一个介于 0 和 1 之间（包括 0 但不包括 1）的随机数。
RANDARRAY	数学	RANDARRAY([行数], [列数], [最小值], [最大值], [整数])	返回随机数数组。
RANDBETWEEN	数学	RANDBETWEEN(下界, 上界)	返回介于两个整数之间（包括这两个整数）的随机数。
ROMAN	数学	ROMAN(数字, [规则简化度])	将数字格式设置为罗马数字形式。
ROUND	数学	ROUND(数值, [位数])	将数值四舍五入到指定位数。
ROUNDDOWN	数学	ROUNDDOWN(数值, [位数])	向零的方向将数值舍入到指定位数。
ROUNDUP	数学	ROUNDUP(数值, [位数])	向远离零的方向将数值舍入到指定位数。
SEC	数学	SEC(角度)	返回给定角度（以弧度表示）的正割值。
SECH	数学	SECH(值)	返回给定实数的双曲正割值。
SEQUENCE	数学	SEQUENCE(行数, [列数], [起始值], [步长])	返回从指定起始值开始并按指定间距大小增加的连续数网格。默认情况下，序列从 1 开始并按 1 递增。
SERIESSUM	数学	SERIESSUM(x, n, m, a)	幂级数之和。
SIGN	数学	SIGN(数值)	给定输入数值，如果为负返回 -1；如果为正返回 1；如果为零则返回 0。
SIN	数学	SIN(角度)	给定角度（以弧度表示），返回其正弦值。
SINH	数学	SINH(数值)	返回实数的双曲正弦值。
SQRT	数学	SQRT(数值)	返回一个正数的正平方根。
SQRTPI	数学	SQRTPI(数值)	返回 PI 与给定正数乘积的正平方根。
SUBTOTAL	数学	SUBTOTAL(函数代码, 范围1, [范围2, ...])	使用指定的汇总函数，返回一系列纵向单元格的分类汇总。
SUM	数学	SUM(值1, [数值2, ...])	返回一组数值和/或单元格的总和。
SUMIF	数学	SUMIF(范围, 条件, [求和范围])	返回指定范围的条件总和。
SUMIFS	数学	SUMIFS(求和范围, 条件范围1, 条件1, [条件范围2, ...], [条件2, ...])	根据多项条件返回范围之和。
SUMPRODUCT	数学	SUMPRODUCT(数组1, [数组2, ...])	计算两个大小相同的数组或范围中的对应元素的乘积之和。
SUMSQ	数学	SUMSQ(数值1, [数值2, ...])	平方和。
SUMX2MY2	数学	SUMX2MY2(数组_x, 数组_y)	平方差之和。
SUMX2PY2	数学	SUMX2PY2(数组_x, 数组_y)	平方和之和。
SUMXMY2	数学	SUMXMY2(数组_x, 数组_y)	差的平方和。
TAN	数学	TAN(角度)	返回给定角度的正切值（以弧度表示）。
TANH	数学	TANH(数值)	返回给定实数的双曲正切值。
TRUNC	数学	TRUNC(数值, [位数])	将数值截断到指定位数，不进行四舍五入。
ADD	运算符	ADD(数值1, 数值2)	两个数值之和。
CONCAT	运算符	CONCAT(值1, [值2, ...])	返回两个值的串联。相当于“&”运算符。
CONCATENATE	运算符	CONCATENATE(字符串1, [字符串2, ...])	将一个字符串追加到另一个字符串之后。
DIVIDE	运算符	DIVIDE(被除数, 除数)	以一个数除以另一个数。
EQ	运算符	EQ(值1, 值2)	比较是否相等。
GT	运算符	GT(值1, 值2)	严格的大于比较。
GTE	运算符	GTE(值1, 值2)	大于等于。
ISBETWEEN	运算符	ISBETWEEN(比较值, 最小值, 最大值, [包括最小值], [包括最大值])	比较特定值是否介于另外两个值之间。
LT	运算符	LT(值1, 值2)	小于比较。
LTE	运算符	LTE(值1, 值2)	小于或等于。
MINUS	运算符	MINUS(值1, 值2)	两个数值之差。
MULTIPLY	运算符	MULTIPLY(乘数1, 乘数2)	两个数的乘积。
NE	运算符	NE(值1, 值2)	不相等比较运算。
POW	运算符	POW(基数, 指数)	数值的指定次幂。
UMINUS	运算符	UMINUS(数值)	将数值的符号反转。
UNARY_PERCENT	运算符	UNARY_PERCENT(百分比)	将数值按百分比解释。
UPLUS	运算符	UPLUS(数值)	未做更改的指定数值。
AVEDEV	统计	AVEDEV(值1, [值2, ...])	计算数据与数据集均值之间的偏差大小的平均值。
AVERAGE	统计	AVERAGE(值1, [值2, ...])	返回数据集的算术平均值，对文本忽略不计。
AVERAGE.WEIGHTED	统计	AVERAGE.WEIGHTED(值, 权重, [其他值, ...], [其他权重, ...])	返回一组值的加权平均值。
AVERAGEA	统计	AVERAGEA(值1, [值2, ...])	返回数据集的算术平均值。
AVERAGEIF	统计	AVERAGEIF(条件范围, 条件, [均值计算范围])	根据条件返回范围的平均值。
AVERAGEIFS	统计	AVERAGEIFS(均值计算范围, 条件范围1, 条件1, [条件范围2, ...], [条件2, ...])	根据多项条件返回范围的平均值。
BETA.DIST	统计	BETA.DIST(值, alpha, beta, 累积, [下限], [上限])	返回指定数值基于贝塔分布函数计算出的概率。
BETA.INV	统计	BETA.INV(概率, alpha, beta, [下限], [上限])	返回指定概率的贝塔分布函数的反函数的值。
BETADIST	统计	BETADIST(值, alpha, beta, [下限], [上限])	返回指定数值基于贝塔分布函数计算出的概率。
BETAINV	统计	BETAINV(概率, alpha, beta, [下限], [上限])	返回指定概率的贝塔分布函数的反函数的值。
BINOM.DIST	统计	BINOM.DIST(成功次数, 试验次数, 成功概率, 累积)	已知特定大小的总体中包含特定的成功次数，在每次抽取后放回的条件下，计算在指定检验次数中取得指定成功次数（或最大成功次数）的概率。
BINOM.DIST.RANGE	统计	BINOM.DIST.RANGE(试验次数, 成功概率, 成功次数, [最大成功次数])	给定试验概率和次数，返回取得特定成功次数或成功范围的概率。
BINOM.INV	统计	BINOM.INV(检验次数, 成功概率, 目标概率)	计算累积二项式分布大于或等于指定条件的最小值。
BINOMDIST	统计	BINOMDIST(成功次数, 试验次数, 成功概率, 累积)	已知特定大小的总体中包含特定的成功次数，在每次抽取后放回的条件下，计算在指定检验次数中取得指定成功次数（或最大成功次数）的概率。
CHIDIST	统计	CHIDIST(x, 自由度)	计算右尾卡方分布（通常用于假设检验）。
CHIINV	统计	CHIINV(概率, 自由度)	计算右尾卡方分布的反函数。
CHISQ.DIST	统计	CHISQ.DIST(x, 自由度, 累积)	计算左尾卡方分布（通常用于假设检验）。
CHISQ.DIST.RT	统计	CHISQ.DIST.RT(x, 自由度)	计算右尾卡方分布（通常用于假设检验）。
CHISQ.INV	统计	CHISQ.INV(概率, 自由度)	计算左尾卡方分布的反函数。
CHISQ.INV.RT	统计	CHISQ.INV.RT(概率, 自由度)	计算右尾卡方分布的反函数。
CHISQ.TEST	统计	CHISQ.TEST(观察范围, 预期范围)	返回对 2 个数据范围进行的皮尔森卡方检验相关的概率，这用于判断观察到的分类数据来自预期分布的可能性。
CHITEST	统计	CHITEST(观察范围, 预期范围)	返回对 2 个数据范围进行的皮尔森卡方检验相关的概率，这用于判断观察到的分类数据来自预期分布的可能性。
CONFIDENCE	统计	CONFIDENCE(alpha, 标准偏差, 总体容量)	正态分布的置信区间。
CONFIDENCE.NORM	统计	CONFIDENCE.NORM(alpha, 标准偏差, 总体容量)	正态分布的置信区间。
CONFIDENCE.T	统计	CONFIDENCE.T(alpha, 标准偏差, 大小)	学生 T 分布的置信区间。
CONVERT	统计	CONVERT(值, 原计量单位, 新计量单位)	将数值转换到不同的计量单位。
CORREL	统计	CORREL(数据_y, 数据_x)	皮尔逊积矩相关系数。
COUNT	统计	COUNT(值1, [值2, ...])	返回数据集中数值的个数。
COUNTA	统计	COUNTA(值1, [值2, ...])	返回数据集中值的个数。
COUNTIF	统计	COUNTIF(范围, 条件)	返回范围内的条件计数值。
COUNTIFS	统计	COUNTIFS(条件范围1, 条件1, [条件范围2, ...], [条件2, ...])	函数将条件应用于跨多个区域的单元格，然后统计满足所有条件的次数。
COVAR	统计	COVAR(数据_y, 数据_x)	计算数据集的协方差。
COVARIANCE.P	统计	COVARIANCE.P(数据_y, 数据_x)	数据集的协方差。
COVARIANCE.S	统计	COVARIANCE.S(数据_y, 数据_x)	数据集的样本协方差。
CRITBINOM	统计	CRITBINOM(检验次数, 成功概率, 目标概率)	计算累积二项式分布大于或等于指定条件的最小值。
DEVSQ	统计	DEVSQ(值1, [值2, ...])	基于样本的偏差平方和。
EXPON.DIST	统计	EXPON.DIST(x, lambda, 累积)	指数分布函数。
EXPONDIST	统计	EXPONDIST(x, lambda, 累积)	指数分布函数。
F.DIST	统计	F.DIST(x, 自由度1, 自由度2, 累积)	F 概率分布（左尾）。
F.DIST.RT	统计	F.DIST.RT(x, 自由度1, 自由度2)	F 概率分布。
F.INV	统计	F.INV(概率, 自由度1, 自由度2)	计算左尾 F 概率分布的反函数。
F.INV.RT	统计	F.INV.RT(概率, 自由度1, 自由度2)	计算右尾 F 概率分布的反函数。
F.TEST	统计	F.TEST(范围1, 范围2)	方差齐性的 F 检验。
FDIST	统计	FDIST(x, 自由度1, 自由度2)	F 概率分布。
FINV	统计	FINV(概率, 自由度1, 自由度2)	计算右尾 F 概率分布的反函数。
FISHER	统计	FISHER(数值)	指定数值的 Fisher 变换。
FISHERINV	统计	FISHERINV(数值)	指定数值的 Fisher 逆变换。
FORECAST	统计	FORECAST(x, 数据_y, 数据_x)	使用线性回归求得的预期 y 值。
FORECAST.LINEAR	统计	FORECAST.LINEAR(x, 数据_y, 数据_x)	使用线性回归求得的预期 y 值。
FREQUENCY	统计	FREQUENCY(data_array, bins_array)	计算值在值范围内出现的频率，然后返回垂直数字数组。
FTEST	统计	FTEST(范围1, 范围2)	方差齐性的 F 检验。
GAMMA	统计	GAMMA(数值)	返回指定值的伽玛函数结果。
GAMMA.DIST	统计	GAMMA.DIST(x, alpha, beta, 累积)	计算伽玛分布（两参数连续概率分布）。
GAMMA.INV	统计	GAMMA.INV(概率, alpha, beta)	指定概率以及 alpha 和 beta 两个参数，返回伽玛累积分布函数的反函数的值。
GAMMADIST	统计	GAMMADIST(x, alpha, beta, 累积)	计算伽玛分布（两参数连续概率分布）。
GAMMAINV	统计	GAMMAINV(概率, alpha, beta)	指定概率以及 alpha 和 beta 两个参数，返回伽玛累积分布函数的反函数的值。
GAMMALN	统计	GAMMALN(数值)	返回指定伽玛函数的以 e（欧拉数）为底的对数。
GAMMALN.PRECISE	统计	GAMMALN.PRECISE(数值)	返回指定伽玛函数的以 e（欧拉数）为底的对数。
GAUSS	统计	GAUSS(z)	返回从正态分布中抽取的随机变量落在平均值和高于（或低于）平均值 z 个标准差之间的概率。
GEOMEAN	统计	GEOMEAN(值1, [值2, ...])	计算数据集的几何平均值。
GROWTH	统计	GROWTH(已知数据_y, [已知数据_x], [新数据_x], [b])	按指数增长趋势拟合数据点。
HARMEAN	统计	HARMEAN(值1, [值2, ...])	计算数据集的调和平均值。
HYPGEOM.DIST	统计	HYPGEOM.DIST(成功次数, 检验次数, 总样本成功数, 总体容量, 累积)	超几何分布的概率。
HYPGEOMDIST	统计	HYPGEOMDIST(成功次数, 检验次数, 总样本成功数, 总体容量)	超几何分布的概率。
INTERCEPT	统计	INTERCEPT(数据_y, 数据_x)	计算数据集的线性回归方程直线与 Y 轴的相交点 (x=0) 的 y 值。
KURT	统计	KURT(值1, [值2, ...])	计算数据集的峭度，该指标指示数据集（分布）的形态，尤其是该形态的陡峭程度。
LARGE	统计	LARGE(数据, n)	返回数据集中第 n 个最大元素，n 由用户指定。
LINEST	统计	LINEST(已知数据_y, [已知数据_x], [计算_b], [详细])	通过最小二乘法最佳拟合线性趋势。
LOGEST	统计	LOGEST(已知数据_y, [已知数据_x], [b], [详细])	计算最佳拟合的指数增长曲线。
LOGINV	统计	LOGINV(x, 均值, 标准偏差)	给定指定值的均值和标准偏差，返回其对数正态累积分布函数的反函数值。
LOGNORM.DIST	统计	LOGNORM.DIST(x, 均值, 标准偏差, [累积])	返回对数正态分布的累积概率或概率密度。
LOGNORM.INV	统计	LOGNORM.INV(x, 均值, 标准偏差)	给定指定值的均值和标准差，返回其对数正态累积分布函数的反函数值。
LOGNORMDIST	统计	LOGNORMDIST(x, 均值, 标准偏差)	给定指定值的均值和标准偏差，返回其对数正态累积分布的值。
MARGINOFERROR	统计	MARGINOFERROR(范围, 置信度)	根据指定值和置信度计算误差范围。
MAX	统计	MAX(值1, [值2, ...])	返回数值数据集中的最大值。
MAXA	统计	MAXA(值1, [值2, ...])	返回数据集中的最大值。包括数字、文本和逻辑值。
MAXIFS	统计	MAXIFS(范围, 条件_范围1, 条件1, [条件_范围2, ...], [条件2, ...])	返回单元格范围中的最大值（按一组条件过滤）。
MEDIAN	统计	MEDIAN(值1, [值2, ...])	返回数值数据集中的中值。
MIN	统计	MIN(值1, [值2, ...])	返回数值数据集中的最小值。
MINA	统计	MINA(值1, [值2, ...])	返回数据集中的最小值。包括数字、文本和逻辑值。
MINIFS	统计	MINIFS(范围, 条件_范围1, 条件1, [条件_范围2, ...], [条件2, ...])	返回单元格范围中的最小值（按一组条件过滤）。
MODE	统计	MODE(值1, [值2, ...])	返回数据集中出现最多的值。
MODE.MULT	统计	MODE.MULT(值1, [值2, ...])	返回数据集中出现最多的值的数组。可包含多个。
MODE.SNGL	统计	MODE.SNGL(值1, [值2, ...])	返回数据集中出现最多的值。
NEGBINOM.DIST	统计	NEGBINOM.DIST(失败次数, 成功次数, 成功概率, 累积)	给定成功概率且保持不变，计算在取得给定次数的成功之前遭遇给定次数失败的概率。
NEGBINOMDIST	统计	NEGBINOMDIST(失败次数, 成功次数, 成功概率)	给定成功概率且保持不变，计算在取得给定次数的成功之前遭遇给定次数失败的概率。
NORM.DIST	统计	NORM.DIST(x, 均值, 标准偏差, 累积)	指定参数值、均值和标准偏差，返回正态分布函数（或正态累积分布函数）的值。
NORM.INV	统计	NORM.INV(x, 均值, 标准差)	指定参数值、均值和标准差，返回正态分布函数的反函数的值。
NORM.S.DIST	统计	NORM.S.DIST(x, [累积])	返回标准正态分布的累积概率或概率密度。
NORM.S.INV	统计	NORM.S.INV(x)	返回指定值的标准正态分布函数的反函数值。
NORMDIST	统计	NORMDIST(x, 均值, 标准偏差, 累积)	指定参数值、均值和标准偏差，返回正态分布函数（或正态累积分布函数）的值。
NORMINV	统计	NORMINV(x, 均值, 标准偏差)	指定参数值、均值和标准偏差，返回正态分布函数的反函数的值。
NORMSDIST	统计	NORMSDIST(x)	返回标准正态累积分布函数的函数值。 该分布的平均值为 0（零），标准偏差为 1。
NORMSINV	统计	NORMSINV(x)	返回指定值的标准正态分布函数的反函数值。
PEARSON	统计	PEARSON(数据_y, 数据_x)	皮尔逊积矩相关系数。
PERCENTILE	统计	PERCENTILE(数据, 百分点)	返回数据集给定百分点上的值。
PERCENTILE.EXC	统计	PERCENTILE.EXC(数据, 百分位)	返回数据集中指定百分位（不含 0 和 1）对应的值。
PERCENTILE.INC	统计	PERCENTILE.INC(数据, 百分位)	返回数据集中指定百分位上的值。
PERCENTRANK	统计	PERCENTRANK(数据, 值, [有效位数])	返回指定值在数据集中的百分比排位（百分比）。
PERCENTRANK.EXC	统计	PERCENTRANK.EXC(数据, 值, [有效位数])	以百分数形式返回指定值在给定数据集中的百分比排名（介于 0 和 1 之间，不包括两端值）。
PERCENTRANK.INC	统计	PERCENTRANK.INC(数据, 值, [有效位数])	以百分比形式返回指定值在给定数据集中的百分比排名（介于 0 和 1 之间，包括两端值）。
PERMUT	统计	PERMUT(n, k)	若干对象的排列数。
PERMUTATIONA	统计	PERMUTATIONA(n, k)	若干对象的排列方式总数（含重复）。
PHI	统计	PHI(x)	返回平均值为 0、标准偏差为 1 的正态分布的值。
POISSON	统计	POISSON(x, 均值, 累积)	给定参数和均值，返回泊松分布函数（或泊松累积分布函数）的值。
POISSON.DIST	统计	POISSON.DIST(x, 均值, 累积)	给定参数和均值，返回泊松分布函数（或泊松累积分布函数）的值。
PROB	统计	PROB(数据, 概率, 下界, [上界])	给定一组值和相应的概率，计算随机选择的值落在两个界限值内的概率。
QUARTILE	统计	QUARTILE(数据, 四分位值)	返回最接近于数据集的指定四分位值的数值。
QUARTILE.EXC	统计	QUARTILE.EXC(数据, 四分位值)	返回最接近于数据集（不含 0 和 4）的指定四分位值的数值。
QUARTILE.INC	统计	QUARTILE.INC(数据, 四分位值)	返回最接近于数据集的指定四分位值的数值。
RANK	统计	RANK(值, 数据, [按升序])	返回指定值在数据集中的排名。
RANK.AVG	统计	RANK.AVG(值, 数据, [按升序])	返回指定值在数据集中的平均排名。
RANK.EQ	统计	RANK.EQ(值, 数据, [按升序])	返回指定值在数据集中的最高排名。
RSQ	统计	RSQ(数据_y, 数据_x)	相关系数的平方。
SKEW	统计	SKEW(值1, [值2, ...])	计算数据集的偏度，此指标描述相应数据集针对均值的对称性。
SKEW.P	统计	SKEW.P(值1, [值2, ...])	计算数据集的偏度，此指标描述相应数据集针对均值的对称性。这里假设数据集即为样本总体。
SLOPE	统计	SLOPE(数据_y, 数据_x)	数据的线性回归直线的斜率。
SMALL	统计	SMALL(数据, n)	返回数据集中第 n 个最小元素，n 由用户指定。
STANDARDIZE	统计	STANDARDIZE(值, 均值, 标准偏差)	给定分布的均值和标准偏差，计算一个随机变量正态化的相应值。
STDEV	统计	STDEV(值1, [值2, ...])	基于样本计算标准偏差。
STDEV.P	统计	STDEV.P(值1, [值2, ...])	样本总体计算标准差。
STDEV.S	统计	STDEV.S(值1, [值2, ...])	标准差。
STDEVA	统计	STDEVA(值1, [值2, ...])	样本计算标准偏差，将文本取值为 0。
STDEVP	统计	STDEVP(值1, [值2, ...])	基于样本总体计算标准偏差。
STDEVPA	统计	STDEVPA(值1, [值2, ...])	样本总体计算标准偏差，将文本取值为 0。
STEYX	统计	STEYX(数据_y, 数据_x)	回归法所预计 y 值的标准误差。
T.DIST	统计	T.DIST(x, 自由度, 累积)	学生的左尾 t 分布。
T.DIST.2T	统计	T.DIST.2T(x, 自由度)	学生的双尾 t 分布。
T.DIST.RT	统计	T.DIST.RT(x, 自由度)	学生的右尾 t 分布。
T.INV	统计	T.INV(概率, 自由度)	返回与指定左尾概率对应的学生 t 分布分位数。
T.INV.2T	统计	T.INV.2T(概率, 自由度)	计算双尾分布的 TDIST 函数的逆函数。
T.TEST	统计	T.TEST(范围1, 范围2, 尾数, 类型)	返回与 t 检验相关的概率。
TDIST	统计	TDIST(x, 自由度, 尾部特性)	返回学生 t 分布的单尾或双尾概率。
TINV	统计	TINV(概率, 自由度)	t 分布函数的反函数。
TREND	统计	TREND(已知数据_y, [已知数据_x], [新数据_x], [b])	利用通过最小二乘法获得的线性趋势拟合数据点。
TRIMMEAN	统计	TRIMMEAN(数据, 排除比例)	在排除数据集高低两端的部分数据之后计算所得的均值。
TTEST	统计	TTEST(范围1, 范围2, 尾数, 类型)	返回与 t 检验相关的概率。
VAR	统计	VAR(值1, [值2, ...])	基于样本计算方差。
VAR.P	统计	VAR.P(值1, [值2, ...])	基于样本总体计算方差。
VAR.S	统计	VAR.S(值1, [值2, ...])	基于样本计算方差。
VARA	统计	VARA(值1, [值2, ...])	样本的方差（将文本取值为 0）。
VARP	统计	VARP(值1, [值2, ...])	基于样本总体计算方差。
VARPA	统计	VARPA(值1, [值2, ...])	整个样本总体的方差（将文本取值为 0）。
WEIBULL	统计	WEIBULL(x, 形状, 尺度, 累积)	韦伯分布函数。
WEIBULL.DIST	统计	WEIBULL.DIST(x, 形状, 尺度, 累积)	韦伯分布函数。
Z.TEST	统计	Z.TEST(数据, 值, [标准偏差])	Z 检验的单尾 P 值。
ZTEST	统计	ZTEST(数据, 值, [标准偏差])	Z 检验的单尾 P 值。
ARRAYTOTEXT	文本	ARRAYTOTEXT(数组, [格式])	返回任意指定区域内的文本值的数组。
ASC	文本	ASC(文本)	将全角 ASCII 转换为对应的半角字符。所有标准宽度的字符将保持不变。
BAHTTEXT	文本	BAHTTEXT(数字)	将数字转换为泰语文本并添加后缀“泰铢”。
CHAR	文本	CHAR(数字)	返回对应于数字代码的 Unicode 字符。
CLEAN	文本	CLEAN(文本)	返回删除不可打印的 ASCII 字符之后的文本。
CODE	文本	CODE(字符串)	返回所提供的字符串中首字符的 Unicode 映射值。
DBCS	文本	DBCS(文本)	将字符串中的半角（单字节）字母转换为全角（双字节）字符。
DOLLAR	文本	DOLLAR(数值, [小数位数])	将数字格式设置为与电子表格语言区域相对应的货币格式。
ENCODEURL	文本	ENCODEURL(文本)	根据给定的文本返回 URL 编码的字符串，将某些非字母数字字符替换为百分比符号 (%) 和十六进制数字。
EXACT	文本	EXACT(字符串1, 字符串2)	比较两个字符串是否相同。
FIND	文本	FIND(搜索字符串, 要搜索的文本, [开始位置])	返回字符串在文本中首次出现的位置。如果没有找到该字符串则返回 #VALUE!。
FINDB	文本	FINDB(搜索字符串, 要搜索的文本, [开始位置])	返回某个字符串在文本中首次出现的位置（每个双字节字符占两个位置）。
FIXED	文本	FIXED(数字, [小数位数], [禁用分隔符])	以固定的小数位数设置数字的格式。
HYPERLINK	文本	HYPERLINK(网址, [链接标签])	在单元格内创建一个超链接。
JIS	文本	JIS(文本)	将字符串中的半角（单字节）字母转换为全角（双字节）字符。
JOIN	文本	JOIN(定界符, 值或数组1, [值或数组2, ...])	将一个或多个使用指定定界符的一维数组的元素连接到一起。
LEFT	文本	LEFT(字符串, [字符数])	返回从指定字符串开头提取的子串。
LEFTB	文本	LEFTB(字符串, [字节数])	返回字符串的左侧部分，长度上限为指定数量的字节。
LEN	文本	LEN(文本)	返回给定字符串的长度。
LENB	文本	LENB(文本)	返回给定文本的字符数。
LOWER	文本	LOWER(文本)	将指定字符串中的字母转换为小写。
MID	文本	MID(字符串, 开始位置, 提取长度)	返回指定字符串中的子串。
MIDB	文本	MIDB(字符串, 开始位置, 字节提取数)	返回从指定字符开始的部分字符串，长度上限为指定数量的字节。
NUMBERVALUE	文本	NUMBERVALUE(文本, [十进制分隔符], [分组分隔符])	以与区域设置无关的方式将文本转换为数字。
PROPER	文本	PROPER(要转换的文本)	将指定字符串中每个单词的首字母转为大写。
REGEXMATCH	文本	REGEXMATCH(文本, 正则表达式)	判断一段文本是否与正则表达式相匹配。
REGEXREPLACE	文本	REGEXREPLACE(文本, 正则表达式, 替换内容)	使用正则表达式将指定文本替换为其他文本字符串。
REPLACE	文本	REPLACE(文本, 位置, 长度, 新文本)	将文本字符串的一部分替换为其他文本字符串。
REPLACEB	文本	REPLACEB(文本, 位置, 字节数, 新文本)	根据特定字节数，将文本字符串的一部分替换为其他文本字符串。
REPT	文本	REPT(要重复的文本, 重复次数)	返回指定文本的多次重复。
RIGHT	文本	RIGHT(字符串, [字符数])	返回从指定字符串尾部提取的子串。
RIGHTB	文本	RIGHTB(字符串, [字节数])	返回字符串的右侧部分，长度上限为指定数量的字节。
SEARCH	文本	SEARCH(搜索字符串, 要搜索的文本, [开始位置])	在第二个文本字符串中查找第一个文本字符串，并返回第一个文本字符串的起始位置的编号，该编号从第二个文本字符串的第一个字符算起。
SEARCHB	文本	SEARCHB(搜索字符串, 要搜索的文本, [开始位置])	返回某个字符串在文本中首次出现的位置（每个双字节字符占两个位置）。
SPLIT	文本	SPLIT(文本, 分隔符, [逐个拆分], [移除空白文本])	将指定字符或字符串两侧的文本拆分，将拆分后的子串存放在行中不同的单元格中。
SUBSTITUTE	文本	SUBSTITUTE(要搜索的文本, 搜索字符串, 替换内容, [替换次数])	将现有文本替换为字符串中的新文本。
T	文本	T(值)	返回文本格式的字符串参数。
TEXT	文本	TEXT(值, 格式)	按照指定格式将数字转换为文本。
TEXTAFTER	文本	TEXTAFTER(文本, 分隔符, [出现次数], [忽略大小写], [匹配文本末尾], [未找到时的返回值])	返回在给定字符或字符串之后发生的文本。
TEXTBEFORE	文本	TEXTBEFORE(文本, 分隔符, [出现次数], [忽略大小写], [匹配文本末尾], [未找到时的返回值])	返回在给定字符或字符串之前发生的文本。
TEXTJOIN	文本	TEXTJOIN(分隔符, 是否忽略空白, 文本1, [文本2, ...])	将多个字符串和/或数组中的文本与分隔不同文本的可指定分隔符结合。
TEXTSPLIT	文本	TEXTSPLIT(文本, 列分隔符, [行分隔符], [是否忽略分隔符], [匹配模式], [填充值])	使用列和行分隔符拆分文本字符串。
TO_DATE	文本	TO_DATE(值)	将指定的数字转换为日期。
TO_DOLLARS	文本	TO_DOLLARS(值)	将指定的数字转换为美元金额。
TO_PERCENT	文本	TO_PERCENT(值)	将指定的数字转换为百分比。
TO_PURE_NUMBER	文本	TO_PURE_NUMBER(值)	将给定的日期/时间、百分比、货币金额或其他格式的数值转换为不带格式的纯数字。
TO_TEXT	文本	TO_TEXT(值)	将给定的数字值转换为文本格式。
TRIM	文本	TRIM(文本)	移除文本中的前导、结尾和重复空格。
UNICHAR	文本	UNICHAR(要转换为字符的 Unicode 编号)	返回十进制 Unicode 编号的字符值。
UNICODE	文本	UNICODE(包含要评估的字符的字符串)	返回所输字符串的首个字符的十进制 Unicode 值。
UPPER	文本	UPPER(文本)	将指定字符串中的字母转换为大写。
VALUE	文本	VALUE(文本)	将表格可识别的任何日期、时间或数字格式的字符串转换为数字。
VALUETOTEXT	文本	VALUETOTEXT(数值, [格式])	从任何指定值返回文本。
ACCRINT	财务	ACCRINT(发行日, 首次付息日期, 结算日, 利率, 赎回金额, 频次, [天数计算方法], [])	计算定期支付式债券的应计利息。
ACCRINTM	财务	ACCRINTM(发行日, 到期日, 年息票利率, [票面值], [计数基准类型])	返回在到期日支付利息的有价证券的应计利息。
AMORLINC	财务	AMORLINC(成本, 购买日期, 第一个周期结束, 残值, 周期, 比率, [天数计算方法])	会计期间的折旧。
COUPDAYBS	财务	COUPDAYBS(结算日, 到期日, 派息频次, [天数计算方法])	计算从第一个票息或利息支付日到结算日之间的天数。
COUPDAYS	财务	COUPDAYS(结算日, 到期日, 派息频次, [天数计算方法])	计算包含指定结算日在内的票息或利息支付期间所包含的天数。
COUPDAYSNC	财务	COUPDAYSNC(结算日, 到期日, 派息频次, [天数计算方法])	计算从结算日到下一票息日或利息支付日之间的天数。
COUPNCD	财务	COUPNCD(结算日, 到期日, 派息频次, [天数计算方法])	计算结算日之后的下一票息或利息派发日期。
COUPNUM	财务	COUPNUM(结算日, 到期日, 派息频次, [天数计算方法])	计算投资的结算日与到期日之间的票息数（付息次数）。
COUPPCD	财务	COUPPCD(结算日, 到期日, 派息频次, [天数计算方法])	计算结算日之前的最后一个票息或利息支付日。
CUMIPMT	财务	CUMIPMT(利息, 期数, 现值, 首期, 末期, 期末或期初)	基于等额分期付款和固定利率，计算投资在一系列付款期内的累计利息
CUMPRINC	财务	CUMPRINC(利率, 期数, 现值, 首期, 末期, 期末或期初)	基于等额分期付款和固定利率，计算投资在多个付款期内的累计本金偿还额。
DB	财务	DB(资产原值, 残值, 使用寿命, 折旧期, [月数])	通过余额递减法计算折旧。
DDB	财务	DDB(资产原值, 残值, 使用寿命, 折旧期, [系数])	通过双倍余额递减法计算折旧。
DISC	财务	DISC(结算日, 到期日, 价格, 赎回金额, [天数计算方法])	根据价格计算债券折现率。
DOLLARDE	财务	DOLLARDE(价格的分数表示, 单位)	将以十进制分数形式表示的报价转换为十进制小数。
DOLLARFR	财务	DOLLARFR(十进制价格, 单位)	使用 DOLLARFR 将小数转换为分数表示的金额数字，如证券价格。
DURATION	财务	DURATION(结算日, 到期日, 利率, 收益率, 频次, [天数计算方法])	计算定期付息债券的麦考利久期（以年为单位）。
EFFECT	财务	EFFECT(名义利率, 每年的期数)	根据名义利率及每年的复利计息期数来计算实际年利率。
FV	财务	FV(rate, nper, pmt, [pv], [type])	返回指定利率下一笔投资的未来值。
FVSCHEDULE	财务	FVSCHEDULE(本金, 利率表)	根据一组指定的可变利率计算某项本金的未来价值。
INTRATE	财务	INTRATE(购买日期, 出售日期, 买入价格, 出售价格, [天数计算方法])	若某项投资是以某一价格买入而以另一价格出售的（该项投资本身未产生利息或红利），计算该项投资产生的实际收益率。
IPMT	财务	IPMT(利率, 当前期次, 总期数, 现值, [终值], [付款时间])	基于等额分期付款和固定利率，计算为某项投资所支付的利息。
IRR	财务	IRR(现金流数额, [收益率估值])	基于一组定期现金流计算投资的内部回报率。
ISPMT	财务	ISPMT(利率, 期限, 期数, 现值)	返回特定投资期间支付的利息。
MDURATION	财务	MDURATION(结算日, 到期日, 利率, 收益率, 频次, [天数计算方法])	计算定期付息债券的修正久期。
MIRR	财务	MIRR(现金流数额, 融资利率, 再投资回报率)	基于一组定期现金流以及所支付的融资利率与收到的再投资收入之差，计算投资的修正内部收益率。
NOMINAL	财务	NOMINAL(实际利率, 每年的期数)	根据实际利率及每年的复利计算期数计算名义年利率。
NPER	财务	NPER(利率, 每期付款额, 现值, [终值], [付款时间])	基于等额分期付款和固定利率，计算一项投资的偿还期数。
NPV	财务	NPV(贴现率, 现金流1, [现金流2, ...])	基于一组定期现金流和贴现率，计算投资的净现值。
ODDFPRICE	财务	ODDFPRICE(结算日 , 到期日, 发行日, 首期付息日, 利率, 收益率, 赎回金额, 频次, [天数计算方法])	返回首期付息日不固定（长期或短期）的面值 ￥100 的有价证券价格。
ODDFYIELD	财务	ODDFYIELD(结算日 , 到期日, 发行日, 首期付息日, 利率, 价格, 赎回金额, 频次, [天数计算方法])	返回首期付息日不固定的有价证券（长期或短期）的收益率。
ODDLPRICE	财务	ODDLPRICE(结算日, 到期日, 末期付息日, 利率, 收益率, 赎回金额, 频次, [天数计算方法])	返回末期付息日不固定的面值 ￥100 的有价证券（长期或短期）的价格。
ODDLYIELD	财务	ODDLYIELD(结算日 , 到期日, 末期付息日, 利率, 价格, 赎回金额, 频次, [天数计算方法])	返回末期付息日不固定的有价证券（长期或短期）的收益率。
PDURATION	财务	PDURATION(利率, 现值, 终值)	计算投资要增长到指定数额所需的期数。
PMT	财务	PMT(rate, nper, pv, [fv], [type])	返回年金的定期支付金额。
PPMT	财务	PPMT(利率, 当前期次, 总期数, 现值, [终值], [付款时间])	基于等额分期付款和固定利率，计算投资的本金偿还额。
PRICE	财务	PRICE(结算日, 到期日, 利率, 收益率, 赎回金额, 频次, [天数计算方法])	基于预期收益率计算定期付息的债券的价格
PRICEDISC	财务	PRICEDISC(结算日, 到期日, 贴现率, 赎回金额, [天数计算方法])	基于预期收益率，计算折价发行（不带息）的债券价格。
PRICEMAT	财务	PRICEMAT(结算日, 到期日, 发行日, 利率, 收益率, [天数计算方法])	基于预期收益率，计算到期付息的债券价格。
PV	财务	PV(rate, nper, pmt, [fv], [type])	返回投资的现值。
RATE	财务	RATE(期数, 每期付款额, 现值, [终值], [付款时间], [利率初始估计值])	基于等额分期付款和固定利率，计算年金投资的收益率。
RECEIVED	财务	RECEIVED(结算日, 到期日, 投资额, 贴现率, [天数计算方法])	计算给定日期购买的固定收入债券投资在到期日收到的金额。
RRI	财务	RRI(期数, 现值, 终值)	计算投资要在特定期数内增长到指定数额所需的利率。
SLN	财务	SLN(资产原值, 残值, 使用寿命)	使用直线法计算一个折旧期的资产折旧。
SYD	财务	SYD(资产原值, 残值, 使用寿命, 折旧期)	按年数总和法计算折旧
TBILLEQ	财务	TBILLEQ(结算日, 到期日, 贴现率)	基于贴现率计算美国政府短期债券的等效年化收益率
TBILLPRICE	财务	TBILLPRICE(结算日, 到期日, 贴现率)	基于贴现率计算美国政府短期债券的价格
TBILLYIELD	财务	TBILLYIELD(结算日, 到期日, 价格)	基于价格计算美国政府短期债券的收益率
VDB	财务	VDB(成本, 残值, 使用期限, 起始周期, 结束周期, [系数], [不切换])	可变余额递减
XIRR	财务	XIRR(现金流数额, 现金流的日期, [收益率估值])	基于指定的一系列可能不规则分布的现金流，计算投资的内部收益率。
XNPV	财务	XNPV(贴现率, 现金流数额, 现金流的日期)	基于指定的一系列可能不规则分布的现金流和贴现率，计算投资的净现值。
YIELD	财务	YIELD(结算日, 到期日, 利率, 价格, 赎回金额, 频次, [天数计算方法])	基于价格计算定期付息债券（例如美国政府长期债券）的年收益率。
YIELDDISC	财务	YIELDDISC(结算日, 到期日, 价格, 赎回金额, [天数计算方法])	基于价格计算折价发行的（不带息）债券的年收益率。
YIELDMAT	财务	YIELDMAT(结算日, 到期日, 发行日, 利率, 价格, [天数计算方法])	根据价格计算到期付息的债券的年收益率。
BESSELI	工程	BESSELI(X, N)	返回修正 Bessel 函数值，它与用纯虚数参数运算时的 Bessel 函数值相等。
BESSELJ	工程	BESSELJ(X, N)	返回 Bessel 函数值。
BESSELK	工程	BESSELK(X, N)	返回修正 Bessel 函数值，它与用纯虚数参数运算时的 Bessel 函数值相等。
BESSELY	工程	BESSELY(X, N)	返回 Bessel 函数值，也称为 Weber 函数或 Neumann 函数。
BIN2DEC	工程	BIN2DEC(带符号的二进制数)	将一个带符号的二进制数转换为十进制格式。
BIN2HEX	工程	BIN2HEX(带符号的二进制数, [有效位数])	将一个带符号的二进制数转换为带符号的十六进制格式。
BIN2OCT	工程	BIN2OCT(带符号的二进制数, [有效位数])	将一个带符号的二进制数转换为带符号的八进制格式。
BITAND	工程	BITAND(值1, 值2)	两个数值的按位布尔值 AND。
BITLSHIFT	工程	BITLSHIFT(值, 左移位数)	将输入值向左移动指定位数。
BITOR	工程	BITOR(值1, 值2)	两个数值的按位布尔值 OR。
BITRSHIFT	工程	BITRSHIFT(值, 右移位数)	将输入值向右移动指定位数。
BITXOR	工程	BITXOR(值1, 值2)	两个数值的按位布尔值 XOR（异或）。
COMPLEX	工程	COMPLEX(实部, 虚部, [后缀])	根据所给实系数和虚系数创建复数。
DEC2BIN	工程	DEC2BIN(十进制数, [有效位数])	将一个十进制数转换为带符号的二进制格式。
DEC2HEX	工程	DEC2HEX(十进制数, [有效位数])	将一个十进制数转换为带符号的十六进制格式。
DEC2OCT	工程	DEC2OCT(十进制数, [有效位数])	将一个十进制数转换为带符号的八进制格式。
DELTA	工程	DELTA(数值1, [数值2])	检验两个值是否相等。 如果 number1=number2，则返回 1；否则返回 0。
ERF	工程	ERF(z1, [z2])	返回高斯误差函数的结果。
ERF.PRECISE	工程	ERF.PRECISE(x)	返回高斯误差函数的结果。
ERFC	工程	ERFC(z)	返回数值的互补高斯误差函数。
ERFC.PRECISE	工程	ERFC.PRECISE(z)	返回数值的互补高斯误差函数。
GESTEP	工程	GESTEP(值, [阈值])	如果数值大于或等于指定的步长值，则返回 1，否则返回 0。如果未指定步长值，则使用默认值 0。
HEX2BIN	工程	HEX2BIN(带符号的十六进制数, [有效位数])	将一个带符号的十六进制数转换为带符号的二进制格式
HEX2DEC	工程	HEX2DEC(带符号的十六进制数)	将一个带符号的十六进制数转换为十进制格式。
HEX2OCT	工程	HEX2OCT(带符号的十六进制数, [有效位数])	将一个带符号的十六进制数转换为带符号的八进制格式。
IMABS	工程	IMABS(数字)	返回指定复数的绝对值。
IMAGINARY	工程	IMAGINARY(复数)	返回复数的虚系数。
IMARGUMENT	工程	IMARGUMENT(数值)	返回复数的参数 θ（以弧度表示的角度）。
IMCONJUGATE	工程	IMCONJUGATE(数值)	返回数值的共轭复数。
IMCOS	工程	IMCOS(数值)	返回 x + yi 或 x + yj 格式的复数的余弦值。
IMCOSH	工程	IMCOSH(数值)	返回复数的双曲余弦值。
IMCOT	工程	IMCOT(数值)	返回复数的余切值。
IMCOTH	工程	IMCOTH(数值)	返回复数的双曲余切值。
IMCSC	工程	IMCSC(数值)	返回复数的余割值。
IMCSCH	工程	IMCSCH(数值)	返回复数的双曲余割值。
IMDIV	工程	IMDIV(被除数, 除数)	返回以一个复数除以另一个复数所得的结果。
IMEXP	工程	IMEXP(指数)	返回欧拉数 e (~2.718) 的指定复数次幂。
IMLN	工程	IMLN(复数值)	返回某个复数以 e（欧拉数）为底的对数。
IMLOG	工程	IMLOG(值, 底数)	某个虚数的对数。
IMLOG10	工程	IMLOG10(值)	返回某个虚数以 10 为底的对数。
IMLOG2	工程	IMLOG2(值)	返回一个虚数以 2 为底的对数。
IMPOWER	工程	IMPOWER(复数底数, 指数)	返回复数的指定次幂。
IMPRODUCT	工程	IMPRODUCT(乘数 1, [乘数 2, ...])	返回将一组复数相乘所得的结果。
IMREAL	工程	IMREAL(复数)	复数的实系数。
IMSEC	工程	IMSEC(数值)	返回复数的正割值。
IMSECH	工程	IMSECH(数值)	返回复数的双曲正割值。
IMSIN	工程	IMSIN(数值)	返回复数的正弦值。
IMSINH	工程	IMSINH(数值)	返回复数的双曲正弦值。
IMSQRT	工程	IMSQRT(复数)	复数的平方根。
IMSUB	工程	IMSUB(第一个数, 第二个数)	返回两个复数之差。
IMSUM	工程	IMSUM(值1, [值2, ...])	返回一组复数的总和。
IMTAN	工程	IMTAN(数值)	返回复数的正切值。
IMTANH	工程	IMTANH(数值)	返回复数的双曲正切值。
OCT2BIN	工程	OCT2BIN(带符号的八进制数, [有效位数])	将一个带符号的八进制数转换为带符号的二进制格式。
OCT2DEC	工程	OCT2DEC(带符号的八进制数)	将一个带符号的八进制数转换为十进制格式。
OCT2HEX	工程	OCT2HEX(带符号的八进制数, [有效位数])	将一个带符号的八进制数转换为带符号的十六进制格式。
ARRAYFORMULA	实用	ARRAYFORMULA(数组公式)	支持将数组公式返回的值在多行和/或多列中显示，并支持在非数组函数中使用数组。
ARRAY_CONSTRAIN	实用	ARRAY_CONSTRAIN(输入范围, 行数, 列数)	以给定值约束数组结果的大小。
IMAGE	实用	IMAGE(网址, [模式], [宽度], [高度])	在单元格中插入一张图片。
IMPORTDATA	实用	IMPORTDATA(网址, [分隔符], [语言区域])	以 .csv（逗号分隔值）或 .tsv（制表符分隔值）格式导入给定网址的数据。
IMPORTFEED	实用	IMPORTFEED(网址, [查询], [标题], [项数])	导入 RSS 或 ATOM Feed。
IMPORTHTML	实用	IMPORTHTML(网址, 查询, 索引, [语言区域])	导入某个 HTML 页面内的表格或列表中的数据。
IMPORTXML	实用	IMPORTXML(网址, xpath_查询, [语言区域])	从各种结构化数据类型（包括 XML、HTML、CSV、TSV 以及 RSS 和 ATOM XML Feed）中的任何一种中导入数据。
QUERY	实用	QUERY(范围, [查询语句], [标题行数])	使用类 SQL 语法对数据进行灵活的查找、筛选和验证。
REGEXEXTRACT	实用	REGEXEXTRACT(文本, 正则表达式)	按照正则表达式提取匹配的子串。
UNIQUE	实用	UNIQUE(去重范围, [按列比较], [只出现一次])	返回列表或范围中的一系列唯一值。
XLOOKUP	实用	XLOOKUP(搜索键值, 搜索范围, 结果范围, [默认返回值], [匹配模式], [搜索模式])	在一行或一列中查找，返回对应的值。可以一次查找一组键值，取回多列或多行。
`;

/** Autocomplete metadata: [{ name, category, syntax, description }]. */
export const FUNCTION_INFO = INFO_TEXT.trim()
  .split("\n")
  .map((line) => {
    const [name, category, syntax, description] = line.split("\t");
    return { name, category, syntax, description };
  });

/** Function categories in display order (飞书分类). */
export const FUNCTION_CATEGORIES = ["数学", "统计", "逻辑", "文本", "日期", "查找", "信息", "财务", "工程", "数据库", "运算符", "实用"];

/** Names of every implemented function (incl. aliases like RANK.EQ). */
export const FUNCTION_NAMES = Object.keys(FN).sort();
