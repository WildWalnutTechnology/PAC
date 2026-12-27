// 文档内电子表格（飞书「在文档中插入电子表格」）的公式引擎和工具函数。
// 纯函数、不碰 DOM：客户端 sheetBlock 用它算显示值，服务端导出 Word 时也用它。
//
// 单元格原始输入存在 cells: {"A1": "原样输入"}；以 "=" 开头的是公式。
// 公式支持：+ - * / ^ & % 和比较运算、括号、一元正负号、A1 / $A$1 引用、A1:B5 区域、
// 字符串字面量、TRUE/FALSE、错误值，以及 SUM AVERAGE MIN MAX COUNT COUNTA IF IFERROR
// ROUND ABS CONCAT(ENATE) LEN TODAY AND OR NOT。循环引用得到 #CIRC!。

export const ERR = {
  REF: "#REF!",
  DIV0: "#DIV/0!",
  NAME: "#NAME?",
  VALUE: "#VALUE!",
  CIRC: "#CIRC!",
  NA: "#N/A",
  NUM: "#NUM!",
  ERROR: "#ERROR!",
};
const ERROR_CODES = new Set(Object.values(ERR));

export class SheetError {
  constructor(code) {
    this.code = code;
  }
  toString() {
    return this.code;
  }
}
const err = (code) => new SheetError(code);
export const isError = (v) => v instanceof SheetError;

// ---------- 坐标 ----------

export function colName(i) {
  let s = "";
  let n = i + 1;
  while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

export function colIndex(name) {
  let n = 0;
  for (const ch of String(name).toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

export const refName = (r, c) => `${colName(c)}${r + 1}`;

export function parseRef(s) {
  const m = /^\$?([A-Za-z]{1,3})\$?(\d{1,7})$/.exec(String(s ?? "").trim());
  if (!m) return null;
  const r = Number(m[2]) - 1;
  if (r < 0) return null;
  return { r, c: colIndex(m[1]) };
}

// "A1" 或 "A1:B3" → {r1,c1,r2,c2}（规范化成左上到右下）。
export function parseRange(s) {
  const parts = String(s ?? "").split(":");
  if (parts.length > 2) return null;
  const a = parseRef(parts[0]);
  const b = parts.length === 2 ? parseRef(parts[1]) : a;
  if (!a || !b) return null;
  return { r1: Math.min(a.r, b.r), c1: Math.min(a.c, b.c), r2: Math.max(a.r, b.r), c2: Math.max(a.c, b.c) };
}

export function rangeName({ r1, c1, r2, c2 }) {
  const a = refName(r1, c1);
  return r1 === r2 && c1 === c2 ? a : `${a}:${refName(r2, c2)}`;
}

// ---------- 字面量 ----------

const NUM_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;
const THOUSANDS_RE = /^[+-]?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/;

function parseNumberText(t) {
  const s = String(t).trim();
  if (!s) return null;
  if (NUM_RE.test(s)) return Number(s);
  if (THOUSANDS_RE.test(s)) return Number(s.replace(/,/g, ""));
  if (s.endsWith("%")) {
    const inner = s.slice(0, -1).trim();
    if (NUM_RE.test(inner)) return Number(inner) / 100;
  }
  return null;
}

// 非公式输入的值：空 → null，数字/百分比 → number，TRUE/FALSE → boolean，'开头强制文本。
export function parseLiteral(raw) {
  if (raw === null || raw === undefined) return null;
  const s = String(raw);
  if (s === "") return null;
  if (s[0] === "'") return s.slice(1);
  const n = parseNumberText(s);
  if (n !== null) return n;
  const t = s.trim();
  if (/^(true|false)$/i.test(t)) return t.toUpperCase() === "TRUE";
  if (ERROR_CODES.has(t.toUpperCase())) return err(t.toUpperCase());
  return s;
}

export const isFormula = (raw) => typeof raw === "string" && raw.length > 1 && raw[0] === "=";

// ---------- 词法 ----------

const REF_RE = /^(\$?)([A-Za-z]{1,3})(\$?)(\d{1,7})(?![A-Za-z0-9_(.])/;
const NAME_RE = /^[A-Za-z_][A-Za-z0-9_.]*/;
const NUMBER_RE = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/;
const ERRLIT_RE = /^#(?:REF!|DIV\/0!|NAME\?|VALUE!|CIRC!|N\/A|NUM!|ERROR!)/i;
const OPS = ["<=", ">=", "<>", "=", "<", ">", "+", "-", "*", "/", "^", "&", "%", "(", ")", ",", ":", ";"];

export function tokenize(src) {
  const out = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    const rest = src.slice(i);
    let m;
    if (ch === '"') {
      let j = i + 1;
      let v = "";
      for (;;) {
        if (j >= src.length) throw err(ERR.ERROR);
        if (src[j] === '"') {
          if (src[j + 1] === '"') {
            v += '"';
            j += 2;
            continue;
          }
          break;
        }
        v += src[j++];
      }
      out.push({ t: "str", v, pos: i, end: j + 1 });
      i = j + 1;
    } else if ((m = NUMBER_RE.exec(rest))) {
      out.push({ t: "num", v: Number(m[0]), pos: i, end: i + m[0].length });
      i += m[0].length;
    } else if ((m = ERRLIT_RE.exec(rest))) {
      out.push({ t: "err", v: m[0].toUpperCase(), pos: i, end: i + m[0].length });
      i += m[0].length;
    } else if ((m = REF_RE.exec(rest))) {
      out.push({
        t: "ref",
        r: Number(m[4]) - 1,
        c: colIndex(m[2]),
        absC: !!m[1],
        absR: !!m[3],
        pos: i,
        end: i + m[0].length,
      });
      i += m[0].length;
    } else if ((m = NAME_RE.exec(rest))) {
      out.push({ t: "name", v: m[0].toUpperCase(), pos: i, end: i + m[0].length });
      i += m[0].length;
    } else {
      const op = OPS.find((o) => rest.startsWith(o));
      if (!op) throw err(ERR.ERROR);
      out.push({ t: "op", v: op === ";" ? "," : op, pos: i, end: i + op.length });
      i += op.length;
    }
  }
  return out;
}

// ---------- 语法 ----------
// 优先级（同 Excel）：比较 < & < + - < * / < ^ < 一元正负 < %

export function parseFormula(src) {
  const toks = tokenize(src);
  let p = 0;
  const peek = () => toks[p];
  const isOp = (v) => toks[p]?.t === "op" && toks[p].v === v;
  const expect = (v) => {
    if (!isOp(v)) throw err(ERR.ERROR);
    p++;
  };

  const comparison = () => {
    let a = concat();
    while (["=", "<>", "<", ">", "<=", ">="].some(isOp)) {
      const op = toks[p++].v;
      a = { k: "bin", op, a, b: concat() };
    }
    return a;
  };
  const concat = () => {
    let a = additive();
    while (isOp("&")) {
      p++;
      a = { k: "bin", op: "&", a, b: additive() };
    }
    return a;
  };
  const additive = () => {
    let a = mult();
    while (isOp("+") || isOp("-")) {
      const op = toks[p++].v;
      a = { k: "bin", op, a, b: mult() };
    }
    return a;
  };
  const mult = () => {
    let a = power();
    while (isOp("*") || isOp("/")) {
      const op = toks[p++].v;
      a = { k: "bin", op, a, b: power() };
    }
    return a;
  };
  const power = () => {
    let a = unary();
    while (isOp("^")) {
      p++;
      a = { k: "bin", op: "^", a, b: unary() };
    }
    return a;
  };
  const unary = () => {
    if (isOp("-") || isOp("+")) {
      const op = toks[p++].v;
      return { k: "un", op, a: unary() };
    }
    return postfix();
  };
  const postfix = () => {
    let a = primary();
    while (isOp("%")) {
      p++;
      a = { k: "pct", a };
    }
    return a;
  };
  const primary = () => {
    const t = peek();
    if (!t) throw err(ERR.ERROR);
    if (t.t === "num") {
      p++;
      return { k: "lit", v: t.v };
    }
    if (t.t === "str") {
      p++;
      return { k: "lit", v: t.v };
    }
    if (t.t === "err") {
      p++;
      return { k: "lit", v: err(t.v) };
    }
    if (t.t === "ref") {
      p++;
      if (isOp(":") && toks[p + 1]?.t === "ref") {
        const b = toks[p + 1];
        p += 2;
        return {
          k: "range",
          r1: Math.min(t.r, b.r),
          c1: Math.min(t.c, b.c),
          r2: Math.max(t.r, b.r),
          c2: Math.max(t.c, b.c),
        };
      }
      return { k: "ref", r: t.r, c: t.c };
    }
    if (t.t === "name") {
      p++;
      if (isOp("(")) {
        p++;
        const args = [];
        if (!isOp(")")) {
          for (;;) {
            // 允许空参数：ROUND(1.5,) 视为缺省
            if (isOp(",") || isOp(")")) args.push({ k: "lit", v: null });
            else args.push(comparison());
            if (isOp(",")) {
              p++;
              continue;
            }
            break;
          }
        }
        expect(")");
        return { k: "call", name: t.v, args };
      }
      if (t.v === "TRUE" || t.v === "FALSE") return { k: "lit", v: t.v === "TRUE" };
      return { k: "name", v: t.v };
    }
    if (isOp("(")) {
      p++;
      const e = comparison();
      expect(")");
      return e;
    }
    throw err(ERR.ERROR);
  };

  const ast = comparison();
  if (p < toks.length) throw err(ERR.ERROR);
  return ast;
}

const astCache = new Map();
function cachedAst(src) {
  let hit = astCache.get(src);
  if (hit === undefined) {
    try {
      hit = parseFormula(src);
    } catch (e) {
      hit = isError(e) ? e : err(ERR.ERROR);
    }
    if (astCache.size > 2000) astCache.clear();
    astCache.set(src, hit);
  }
  return hit;
}

// ---------- 类型转换 ----------

function num(v) {
  if (isError(v)) throw v;
  if (v === null || v === undefined) return 0;
  if (typeof v === "number") return v;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (String(v).trim() === "") return 0;
  const n = parseNumberText(v);
  if (n === null) throw err(ERR.VALUE);
  return n;
}

function text(v) {
  if (isError(v)) throw v;
  if (v === null || v === undefined) return "";
  if (typeof v === "number") return formatNumber(v);
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  return String(v);
}

function bool(v) {
  if (isError(v)) throw v;
  if (v === null || v === undefined) return false;
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return v !== 0;
  const s = String(v).trim().toUpperCase();
  if (s === "TRUE") return true;
  if (s === "FALSE") return false;
  throw err(ERR.VALUE);
}

const typeRank = (v) => (typeof v === "number" ? 0 : typeof v === "string" ? 1 : 2);

function compare(a, b) {
  if (isError(a)) throw a;
  if (isError(b)) throw b;
  if (a === null) a = typeof b === "string" ? "" : typeof b === "boolean" ? false : 0;
  if (b === null) b = typeof a === "string" ? "" : typeof a === "boolean" ? false : 0;
  const ra = typeRank(a);
  const rb = typeRank(b);
  if (ra !== rb) return ra - rb;
  if (typeof a === "string") {
    const x = a.toLowerCase();
    const y = b.toLowerCase();
    return x < y ? -1 : x > y ? 1 : 0;
  }
  const x = Number(a);
  const y = Number(b);
  return x < y ? -1 : x > y ? 1 : 0;
}

export function formatNumber(n) {
  if (!Number.isFinite(n)) return ERR.NUM;
  if (Object.is(n, -0)) return "0";
  const v = Number(n.toPrecision(12));
  return String(v);
}

// 显示用文字。
export function formatValue(v) {
  if (v === null || v === undefined) return "";
  if (isError(v)) return v.code;
  if (typeof v === "number") return formatNumber(v);
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  return String(v);
}

// ---------- 求值 ----------

const RANGE = Symbol("range");

function isRangeVal(v) {
  return v && typeof v === "object" && v[RANGE];
}

function scalar(v) {
  if (!isRangeVal(v)) return v;
  if (v.values.length === 1) return v.values[0];
  throw err(ERR.VALUE);
}

function roundHalfAway(x, digits) {
  const d = Math.trunc(digits);
  const sign = x < 0 ? -1 : 1;
  const abs = Math.abs(x);
  const shifted = Number(`${abs}e${d}`);
  const r = Number(`${Math.round(shifted)}e${-d}`);
  // 极大/极小指数时上面的字符串拼接会得到 NaN，退回普通算法
  if (Number.isNaN(r)) return sign * (Math.round(abs * 10 ** d) / 10 ** d);
  return sign * r;
}

function today(ctx) {
  const d = ctx.now ? new Date(ctx.now) : new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// 聚合函数的参数：区域里只取数字（文字、空、布尔忽略，错误抛出）；直接给的标量要转成数字。
function numbersOf(args, ctx, { skipErrors = false } = {}) {
  const out = [];
  for (const a of args) {
    const v = evalNode(a, ctx);
    if (isRangeVal(v)) {
      for (const x of v.values) {
        if (isError(x)) {
          if (skipErrors) continue;
          throw x;
        }
        if (typeof x === "number") out.push(x);
      }
    } else if (v !== null) {
      if (skipErrors) {
        try {
          out.push(num(v));
        } catch {}
      } else out.push(num(v));
    }
  }
  return out;
}

function arity(args, min, max = min) {
  if (args.length < min || args.length > max) throw err(ERR.VALUE);
}

const FUNCS = {
  SUM: (args, ctx) => numbersOf(args, ctx).reduce((s, x) => s + x, 0),
  AVERAGE: (args, ctx) => {
    const xs = numbersOf(args, ctx);
    if (!xs.length) throw err(ERR.DIV0);
    return xs.reduce((s, x) => s + x, 0) / xs.length;
  },
  MIN: (args, ctx) => {
    const xs = numbersOf(args, ctx);
    return xs.length ? Math.min(...xs) : 0;
  },
  MAX: (args, ctx) => {
    const xs = numbersOf(args, ctx);
    return xs.length ? Math.max(...xs) : 0;
  },
  COUNT: (args, ctx) => numbersOf(args, ctx, { skipErrors: true }).length,
  COUNTA: (args, ctx) => {
    let n = 0;
    for (const a of args) {
      let v;
      try {
        v = evalNode(a, ctx);
      } catch (e) {
        if (isError(e)) {
          n++;
          continue;
        }
        throw e;
      }
      if (isRangeVal(v)) n += v.values.filter((x) => x !== null && x !== "").length;
      else if (v !== null) n++;
    }
    return n;
  },
  IF: (args, ctx) => {
    arity(args, 1, 3);
    const c = bool(scalar(evalNode(args[0], ctx)));
    if (c) return args.length > 1 ? scalar(evalNode(args[1], ctx)) : true;
    return args.length > 2 ? scalar(evalNode(args[2], ctx)) : false;
  },
  IFERROR: (args, ctx) => {
    arity(args, 2);
    try {
      const v = scalar(evalNode(args[0], ctx));
      if (isError(v)) throw v;
      return v;
    } catch (e) {
      if (!isError(e) || e.code === ERR.CIRC) throw e;
      return scalar(evalNode(args[1], ctx));
    }
  },
  ROUND: (args, ctx) => {
    arity(args, 1, 2);
    const x = num(scalar(evalNode(args[0], ctx)));
    const d = args.length > 1 ? num(scalar(evalNode(args[1], ctx))) : 0;
    return roundHalfAway(x, d);
  },
  ABS: (args, ctx) => {
    arity(args, 1);
    return Math.abs(num(scalar(evalNode(args[0], ctx))));
  },
  CONCAT: (args, ctx) => {
    let s = "";
    for (const a of args) {
      const v = evalNode(a, ctx);
      if (isRangeVal(v)) for (const x of v.values) s += text(x);
      else s += text(v);
    }
    return s;
  },
  LEN: (args, ctx) => {
    arity(args, 1);
    return [...text(scalar(evalNode(args[0], ctx)))].length;
  },
  TODAY: (args, ctx) => {
    arity(args, 0);
    return today(ctx);
  },
  AND: (args, ctx) => {
    if (!args.length) throw err(ERR.VALUE);
    let r = true;
    for (const a of args) {
      const v = evalNode(a, ctx);
      const vals = isRangeVal(v) ? v.values.filter((x) => x !== null && typeof x !== "string") : [v];
      for (const x of vals) r = bool(x) && r;
    }
    return r;
  },
  OR: (args, ctx) => {
    if (!args.length) throw err(ERR.VALUE);
    let r = false;
    for (const a of args) {
      const v = evalNode(a, ctx);
      const vals = isRangeVal(v) ? v.values.filter((x) => x !== null && typeof x !== "string") : [v];
      for (const x of vals) r = bool(x) || r;
    }
    return r;
  },
  NOT: (args, ctx) => {
    arity(args, 1);
    return !bool(scalar(evalNode(args[0], ctx)));
  },
};
FUNCS.CONCATENATE = FUNCS.CONCAT;

export const FUNCTION_NAMES = Object.keys(FUNCS);

function evalNode(n, ctx) {
  switch (n.k) {
    case "lit":
      if (isError(n.v)) throw n.v;
      return n.v;
    case "ref": {
      const v = ctx.cell(n.r, n.c);
      if (isError(v)) throw v;
      return v;
    }
    case "range": {
      const r2 = Math.min(n.r2, ctx.rows - 1);
      const c2 = Math.min(n.c2, ctx.cols - 1);
      const values = [];
      for (let r = n.r1; r <= r2; r++) for (let c = n.c1; c <= c2; c++) values.push(ctx.cell(r, c));
      return { [RANGE]: true, values };
    }
    case "name":
      throw err(ERR.NAME);
    case "pct":
      return num(scalar(evalNode(n.a, ctx))) / 100;
    case "un": {
      const x = num(scalar(evalNode(n.a, ctx)));
      return n.op === "-" ? -x : x;
    }
    case "bin": {
      const a = scalar(evalNode(n.a, ctx));
      const b = scalar(evalNode(n.b, ctx));
      switch (n.op) {
        case "+":
          return num(a) + num(b);
        case "-":
          return num(a) - num(b);
        case "*":
          return num(a) * num(b);
        case "/": {
          const x = num(a);
          const y = num(b);
          if (y === 0) throw err(ERR.DIV0);
          return x / y;
        }
        case "^": {
          const r = num(a) ** num(b);
          if (!Number.isFinite(r)) throw err(ERR.NUM);
          return r;
        }
        case "&":
          return text(a) + text(b);
        case "=":
          return compare(a, b) === 0;
        case "<>":
          return compare(a, b) !== 0;
        case "<":
          return compare(a, b) < 0;
        case ">":
          return compare(a, b) > 0;
        case "<=":
          return compare(a, b) <= 0;
        case ">=":
          return compare(a, b) >= 0;
      }
      throw err(ERR.ERROR);
    }
    case "call": {
      const f = FUNCS[n.name];
      if (!f) throw err(ERR.NAME);
      return f(n.args, ctx);
    }
  }
  throw err(ERR.ERROR);
}

export function sheetSize(attrs) {
  return {
    rows: Math.max(1, Math.floor(Number(attrs?.rows) || 1)),
    cols: Math.max(1, Math.floor(Number(attrs?.cols) || 1)),
  };
}

// 建一个求值器：value(r,c) 返回单元格的计算结果（number|string|boolean|null|SheetError），带缓存。
export function createEvaluator(attrs, opts = {}) {
  const cells = attrs?.cells && typeof attrs.cells === "object" ? attrs.cells : {};
  const { rows, cols } = sheetSize(attrs);
  const memo = new Map();
  const visiting = new Set();
  const ctx = {
    rows,
    cols,
    now: opts.now,
    cell: (r, c) => value(r, c),
  };
  function value(r, c) {
    if (r < 0 || c < 0 || r >= rows || c >= cols) return err(ERR.REF);
    const key = refName(r, c);
    if (memo.has(key)) return memo.get(key);
    const raw = cells[key];
    if (!isFormula(raw)) {
      const v = parseLiteral(raw);
      memo.set(key, v);
      return v;
    }
    if (visiting.has(key)) throw err(ERR.CIRC);
    visiting.add(key);
    let v;
    try {
      const ast = cachedAst(raw.slice(1));
      if (isError(ast)) v = ast;
      else {
        v = scalar(evalNode(ast, ctx));
        if (v === null) v = 0; // =A1 指向空单元格时显示 0（同 Excel）
        if (typeof v === "number" && !Number.isFinite(v)) v = err(ERR.NUM);
      }
    } catch (e) {
      if (!isError(e)) throw e;
      v = e;
    } finally {
      visiting.delete(key);
    }
    memo.set(key, v);
    return v;
  }
  return {
    rows,
    cols,
    value,
    display: (r, c) => formatValue(value(r, c)),
    valueOf: (ref) => {
      const p = parseRef(ref);
      return p ? value(p.r, p.c) : err(ERR.REF);
    },
  };
}

// 单独算一条公式（测试 / 引用用）：cells 作为上下文。
export function evaluateFormula(formula, attrs = { rows: 100, cols: 26, cells: {} }, opts = {}) {
  const ev = createEvaluator(attrs, opts);
  const src = String(formula).replace(/^=/, "");
  const ast = cachedAst(src);
  if (isError(ast)) return ast;
  const ctx = { rows: ev.rows, cols: ev.cols, now: opts.now, cell: ev.value };
  try {
    const v = scalar(evalNode(ast, ctx));
    return v === null ? 0 : v;
  } catch (e) {
    if (isError(e)) return e;
    throw e;
  }
}

// 整张表的显示文字（二维数组）。
export function computeGrid(attrs, opts = {}) {
  const ev = createEvaluator(attrs, opts);
  const out = [];
  for (let r = 0; r < ev.rows; r++) {
    const row = [];
    for (let c = 0; c < ev.cols; c++) row.push(ev.display(r, c));
    out.push(row);
  }
  return out;
}

// ---------- 引用（sheetRef）----------

// 某个单元格/区域在表里的显示文字；区域按行用 "; "、列用 ", " 连接。表不存在或越界 → #REF!
export function sheetRefText(sheetAttrs, ref, opts = {}) {
  if (!sheetAttrs) return ERR.REF;
  const rg = parseRange(ref);
  if (!rg) return ERR.REF;
  const ev = createEvaluator(sheetAttrs, opts);
  if (rg.r2 >= ev.rows || rg.c2 >= ev.cols) return ERR.REF;
  const rows = [];
  for (let r = rg.r1; r <= rg.r2; r++) {
    const cols = [];
    for (let c = rg.c1; c <= rg.c2; c++) cols.push(ev.display(r, c));
    rows.push(cols.join(", "));
  }
  return rows.join("; ");
}

// PM JSON 里所有 sheetBlock：block-id → attrs。
export function collectSheets(docJson, out = new Map()) {
  if (!docJson || typeof docJson !== "object") return out;
  if (docJson.type === "sheetBlock") {
    const id = docJson.attrs?.["block-id"];
    if (id) out.set(id, docJson.attrs);
  }
  for (const c of docJson.content ?? []) collectSheets(c, out);
  return out;
}

// ---------- 剪贴板 TSV ----------

export function parseTSV(input) {
  const s = String(input ?? "").replace(/\r\n?/g, "\n");
  const rows = [];
  let row = [];
  let field = "";
  let i = 0;
  let quoted = false;
  let atStart = true;
  while (i < s.length) {
    const ch = s[i];
    if (quoted) {
      if (ch === '"') {
        if (s[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        quoted = false;
        i++;
        continue;
      }
      field += ch;
      i++;
      continue;
    }
    if (ch === '"' && atStart) {
      quoted = true;
      atStart = false;
      i++;
      continue;
    }
    if (ch === "\t") {
      row.push(field);
      field = "";
      atStart = true;
      i++;
      continue;
    }
    if (ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      atStart = true;
      i++;
      continue;
    }
    field += ch;
    atStart = false;
    i++;
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

export function toTSV(grid) {
  return grid
    .map((row) => row.map((v) => (/[\t\n"]/.test(v) ? `"${String(v).replace(/"/g, '""')}"` : String(v ?? ""))).join("\t"))
    .join("\n");
}

// ---------- 插入 / 删除行列 ----------
// axis: "row" | "col"；count > 0 在 at 前插入 count 行/列；count < 0 从 at 起删除 -count 行/列。
// 单元格、样式、列宽一起移动，公式里的引用同步改写，被删掉的引用变成 #REF!。

function shiftIndex(i, at, count) {
  if (count > 0) return i >= at ? i + count : i;
  const n = -count;
  if (i < at) return i;
  if (i < at + n) return null;
  return i - n;
}

export function shiftFormula(raw, axis, at, count) {
  if (!isFormula(raw)) return raw;
  let toks;
  try {
    toks = tokenize(raw.slice(1));
  } catch {
    return raw;
  }
  const src = raw.slice(1);
  const pieces = [];
  let last = 0;
  const key = axis === "row" ? "r" : "c";
  const write = (t) =>
    `${t.absC ? "$" : ""}${colName(t.c)}${t.absR ? "$" : ""}${t.r + 1}`;
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.t !== "ref") continue;
    const isRange = toks[i + 1]?.t === "op" && toks[i + 1].v === ":" && toks[i + 2]?.t === "ref";
    if (isRange) {
      const b = toks[i + 2];
      const lo = Math.min(t[key], b[key]);
      const hi = Math.max(t[key], b[key]);
      let nlo;
      let nhi;
      if (count > 0) {
        nlo = shiftIndex(lo, at, count);
        nhi = shiftIndex(hi, at, count);
      } else {
        const n = -count;
        nlo = lo < at ? lo : lo < at + n ? at : lo - n;
        nhi = hi < at ? hi : hi < at + n ? at - 1 : hi - n;
      }
      pieces.push(src.slice(last, t.pos));
      if (nhi < nlo) pieces.push(ERR.REF);
      else {
        const forward = t[key] <= b[key];
        const a2 = { ...t, [key]: forward ? nlo : nhi };
        const b2 = { ...b, [key]: forward ? nhi : nlo };
        pieces.push(`${write(a2)}:${write(b2)}`);
      }
      last = b.end;
      i += 2;
    } else {
      const ni = shiftIndex(t[key], at, count);
      pieces.push(src.slice(last, t.pos));
      pieces.push(ni === null ? ERR.REF : write({ ...t, [key]: ni }));
      last = t.end;
    }
  }
  pieces.push(src.slice(last));
  return `=${pieces.join("")}`;
}

// 复制粘贴公式时把相对引用平移 (dr, dc)；$ 固定的行/列不动，移出表外的变成 #REF!。
export function offsetFormula(raw, dr, dc) {
  if (!isFormula(raw) || (!dr && !dc)) return raw;
  let toks;
  try {
    toks = tokenize(raw.slice(1));
  } catch {
    return raw;
  }
  const src = raw.slice(1);
  let out = "";
  let last = 0;
  for (const t of toks) {
    if (t.t !== "ref") continue;
    const r = t.absR ? t.r : t.r + dr;
    const c = t.absC ? t.c : t.c + dc;
    out += src.slice(last, t.pos);
    out += r < 0 || c < 0 ? ERR.REF : `${t.absC ? "$" : ""}${colName(c)}${t.absR ? "$" : ""}${r + 1}`;
    last = t.end;
  }
  return `=${out}${src.slice(last)}`;
}

export function shiftSheet(attrs, axis, at, count) {
  const { rows, cols } = sheetSize(attrs);
  const remapKeys = (obj, mapValue) => {
    const out = {};
    for (const [k, v] of Object.entries(obj ?? {})) {
      const p = parseRef(k);
      if (!p) continue;
      const ni = shiftIndex(axis === "row" ? p.r : p.c, at, count);
      if (ni === null) continue;
      const nk = axis === "row" ? refName(ni, p.c) : refName(p.r, ni);
      out[nk] = mapValue ? mapValue(v) : v;
    }
    return out;
  };
  const cells = remapKeys(attrs?.cells, (v) => shiftFormula(v, axis, at, count));
  const styles = remapKeys(attrs?.styles);
  let colWidths = { ...(attrs?.colWidths ?? {}) };
  if (axis === "col") {
    colWidths = {};
    for (const [k, w] of Object.entries(attrs?.colWidths ?? {})) {
      const ni = shiftIndex(colIndex(k), at, count);
      if (ni !== null) colWidths[colName(ni)] = w;
    }
  }
  return {
    cells,
    styles,
    colWidths,
    rows: axis === "row" ? Math.max(1, rows + count) : rows,
    cols: axis === "col" ? Math.max(1, cols + count) : cols,
  };
}
