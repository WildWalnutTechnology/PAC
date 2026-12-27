// Number formats (Excel-style patterns) and cell input parsing for PAC 表格.
// Zero dependencies, plain ESM; runs in Node and the browser.
//
// Dates are Excel 1900-system serial numbers (days since 1899-12-30, with the
// historical fake 1900-02-29 at serial 60), so serial 45658 = 2025-01-01.
// All Date conversions use UTC fields, so there is no timezone drift.

const MS_DAY = 86400000;
const EPOCH = Date.UTC(1899, 11, 30);
const ERROR_TEXTS = new Set([
  "#DIV/0!", "#N/A", "#NAME?", "#NULL!", "#NUM!", "#REF!", "#VALUE!", "#SPILL!", "#CIRCULAR!",
]);

// ------------------------------------------------------------------ serials

/** Date (its UTC fields) -> Excel serial (fractional days). */
export function dateToSerial(date) {
  let s = (date.getTime() - EPOCH) / MS_DAY;
  if (s < 61) s -= 1; // before 1900-03-01: Excel counts a fake 1900-02-29
  return s;
}

/** Excel serial -> Date whose UTC fields hold the calendar date/time. */
export function serialToDate(serial) {
  let s = Number(serial);
  if (s < 61) s += 1;
  return new Date(EPOCH + Math.round(s * MS_DAY));
}

/** Serial for a calendar date (month is 1-based; overflow rolls like Date.UTC). */
export function serialFromParts(y, m, d, hh = 0, mm = 0, ss = 0) {
  const dt = new Date(Date.UTC(2000, 0, 1, hh, mm, ss));
  dt.setUTCFullYear(y, m - 1, d);
  return dateToSerial(dt);
}

// ------------------------------------------------------------------ general

function isGeneral(nf) {
  return nf === undefined || nf === null || nf === "" || /^(general|g\/通用格式|常规)$/i.test(nf);
}

/** Excel "General" display: ≤ 11 characters, no trailing zeros, scientific when huge/tiny. */
export function formatGeneral(n) {
  if (!Number.isFinite(n)) return "#NUM!";
  if (n === 0) return "0";
  const a = Math.abs(n);
  if (a >= 1e11 || a < 1e-5) {
    let [m, e] = n.toExponential(5).split("e");
    if (m.includes(".")) m = m.replace(/0+$/, "").replace(/\.$/, "");
    const exp = Number(e);
    return `${m}E${exp < 0 ? "-" : "+"}${String(Math.abs(exp)).padStart(2, "0")}`;
  }
  const intDigits = a < 1 ? 1 : Math.floor(Math.log10(a)) + 1;
  const dec = Math.max(0, Math.min(20, 10 - intDigits));
  let s = roundHalfAway(n, dec).toFixed(dec);
  if (s.includes(".")) s = s.replace(/0+$/, "").replace(/\.$/, "");
  if (s === "-0") s = "0";
  return s;
}

/** Round half away from zero at `d` decimals, robust to binary noise (1.005 -> 1.01). */
export function roundHalfAway(x, d) {
  const sign = x < 0 ? -1 : 1;
  const a = Math.abs(x);
  if (d >= 0) {
    const p = 10 ** d;
    return (sign * Math.round(Number((a * p).toPrecision(15)))) / p;
  }
  const p = 10 ** -d;
  return sign * Math.round(Number((a / p).toPrecision(15))) * p;
}

// ------------------------------------------------------------------ pattern parsing

const COLORS = {
  red: "#d83931", blue: "#245bdb", green: "#2ea121", black: "#1f2329",
  white: "#ffffff", yellow: "#dc9b04", magenta: "#b5279d", cyan: "#14a9b9",
  红色: "#d83931", 蓝色: "#245bdb", 绿色: "#2ea121", 黑色: "#1f2329",
};

/** Split on ";" outside quotes/brackets/escapes. */
function splitSections(nf) {
  const out = [];
  let cur = "";
  for (let i = 0; i < nf.length; i++) {
    const ch = nf[i];
    if (ch === '"') {
      const j = nf.indexOf('"', i + 1);
      const end = j < 0 ? nf.length : j + 1;
      cur += nf.slice(i, end);
      i = end - 1;
    } else if (ch === "\\" && i + 1 < nf.length) {
      cur += nf.slice(i, i + 2);
      i++;
    } else if (ch === "[") {
      const j = nf.indexOf("]", i);
      const end = j < 0 ? nf.length : j + 1;
      cur += nf.slice(i, end);
      i = end - 1;
    } else if (ch === ";") {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

/**
 * Tokenize one section. Token: { t, raw, v?, n? }
 * t: lit | ph (0 # ?) | dot | comma | pct | E | at | general | date (v=y/m/d/h/s, n=count)
 *    | elapsed (v=h/m/s) | ampm | color | cond | skip
 */
function tokenizeSection(sec) {
  const toks = [];
  let i = 0;
  while (i < sec.length) {
    const ch = sec[i];
    const rest = sec.slice(i);
    let m;
    if (ch === '"') {
      const j = sec.indexOf('"', i + 1);
      const end = j < 0 ? sec.length : j;
      toks.push({ t: "lit", raw: sec.slice(i, end + 1), v: sec.slice(i + 1, end) });
      i = end + 1;
    } else if (ch === "\\") {
      toks.push({ t: "lit", raw: sec.slice(i, i + 2), v: sec[i + 1] ?? "" });
      i += 2;
    } else if (ch === "_") {
      toks.push({ t: "lit", raw: sec.slice(i, i + 2), v: " " });
      i += 2;
    } else if (ch === "*") {
      toks.push({ t: "skip", raw: sec.slice(i, i + 2) });
      i += 2;
    } else if (ch === "[") {
      const j = sec.indexOf("]", i);
      const end = j < 0 ? sec.length : j;
      const inner = sec.slice(i + 1, end);
      const raw = sec.slice(i, end + 1);
      i = end + 1;
      if ((m = /^(h+|m+|s+)$/i.exec(inner))) toks.push({ t: "elapsed", raw, v: inner[0].toLowerCase(), n: inner.length });
      else if ((m = /^(<=|>=|<>|<|>|=)\s*(-?[\d.]+)$/.exec(inner)))
        toks.push({ t: "cond", raw, op: m[1], val: Number(m[2]) });
      else if (COLORS[inner.toLowerCase()] || /^color\d+$/i.test(inner))
        toks.push({ t: "color", raw, v: COLORS[inner.toLowerCase()] ?? inner.toLowerCase() });
      else if (inner.startsWith("$")) toks.push({ t: "lit", raw, v: inner.slice(1).split("-")[0] });
      else toks.push({ t: "skip", raw });
    } else if (/^general/i.test(rest)) {
      toks.push({ t: "general", raw: sec.slice(i, i + 7) });
      i += 7;
    } else if ((m = /^(AM\/PM|A\/P|上午\/下午)/i.exec(rest))) {
      toks.push({ t: "ampm", raw: m[0], v: m[0] });
      i += m[0].length;
    } else if (/[yYmMdDhHsS]/.test(ch)) {
      let j = i;
      while (j < sec.length && sec[j].toLowerCase() === ch.toLowerCase()) j++;
      toks.push({ t: "date", raw: sec.slice(i, j), v: ch.toLowerCase(), n: j - i });
      i = j;
    } else if (ch === "0" || ch === "#" || ch === "?") {
      toks.push({ t: "ph", raw: ch, v: ch });
      i++;
    } else if (ch === ".") {
      toks.push({ t: "dot", raw: "." });
      i++;
    } else if (ch === ",") {
      toks.push({ t: "comma", raw: "," });
      i++;
    } else if (ch === "%") {
      toks.push({ t: "pct", raw: "%" });
      i++;
    } else if ((ch === "E" || ch === "e") && (sec[i + 1] === "+" || sec[i + 1] === "-")) {
      toks.push({ t: "E", raw: sec.slice(i, i + 2), v: sec[i + 1], upper: ch === "E" });
      i += 2;
    } else if (ch === "@") {
      toks.push({ t: "at", raw: "@" });
      i++;
    } else {
      toks.push({ t: "lit", raw: ch, v: ch });
      i++;
    }
  }
  return toks;
}

function analyzeSection(raw) {
  const tokens = tokenizeSection(raw);
  const sec = { raw, tokens, color: undefined, cond: undefined, isDate: false, hasText: false, hasDigits: false, hasGeneral: false };
  for (const t of tokens) {
    if (t.t === "color") sec.color = t.v;
    else if (t.t === "cond") sec.cond = t;
    else if (t.t === "date" || t.t === "elapsed" || t.t === "ampm") sec.isDate = true;
    else if (t.t === "at") sec.hasText = true;
    else if (t.t === "ph") sec.hasDigits = true;
    else if (t.t === "general") sec.hasGeneral = true;
  }
  if (sec.isDate) {
    // Disambiguate m: minutes when after an hour or before a second token.
    const dt = tokens.filter((t) => t.t === "date" || t.t === "elapsed");
    dt.forEach((t, k) => {
      if (t.v !== "m" || t.t !== "date") return;
      const prev = dt[k - 1];
      const next = dt[k + 1];
      if ((prev && prev.v === "h") || (next && next.v === "s")) t.minute = true;
    });
    sec.ampm = tokens.some((t) => t.t === "ampm");
    // fractional seconds: dot followed by 0s after a seconds token
    for (let k = 0; k < tokens.length; k++) {
      if (tokens[k].t === "dot" && k > 0 && tokens[k - 1].v === "s") {
        let n = 0;
        while (tokens[k + 1 + n]?.t === "ph" && tokens[k + 1 + n].v === "0") n++;
        if (n) {
          tokens[k].subsec = n;
          for (let q = 1; q <= n; q++) tokens[k + q].t = "skip";
        }
      }
    }
    sec.subsec = Math.max(0, ...tokens.map((t) => t.subsec ?? 0));
  } else if (sec.hasDigits) analyzeNumberLayout(sec);
  return sec;
}

function analyzeNumberLayout(sec) {
  const toks = sec.tokens;
  const eIdx = toks.findIndex((t) => t.t === "E");
  const mantEnd = eIdx < 0 ? toks.length : eIdx;
  const phIdx = [];
  for (let k = 0; k < mantEnd; k++) if (toks[k].t === "ph") phIdx.push(k);
  const firstPh = phIdx[0] ?? 0;
  const lastPh = phIdx[phIdx.length - 1] ?? 0;
  let dotIdx = -1;
  for (let k = Math.max(0, firstPh - 1); k <= Math.min(mantEnd - 1, lastPh + 1); k++)
    if (toks[k].t === "dot") {
      dotIdx = k;
      break;
    }
  const intPh = phIdx.filter((k) => dotIdx < 0 || k < dotIdx);
  const fracPh = phIdx.filter((k) => dotIdx >= 0 && k > dotIdx);
  const lastInt = intPh[intPh.length - 1] ?? -1;
  let thousands = false;
  let scale = 0;
  for (let k = 0; k < mantEnd; k++) {
    const t = toks[k];
    if (t.t !== "comma") continue;
    if (intPh.length && k > intPh[0] && k < lastInt) {
      thousands = true;
      t.role = "sep";
    } else if (lastInt >= 0 && k > lastInt && (dotIdx < 0 || k < dotIdx)) {
      // trailing commas right after the integer digits scale by 1000
      let adjacent = true;
      for (let q = lastInt + 1; q < k; q++) if (toks[q].t !== "comma") adjacent = false;
      if (adjacent) {
        scale++;
        t.role = "scale";
      }
    }
  }
  const expPh = [];
  if (eIdx >= 0) for (let k = eIdx + 1; k < toks.length; k++) if (toks[k].t === "ph") expPh.push(k);
  sec.layout = {
    eIdx, dotIdx, intPh, fracPh, expPh, thousands, scale,
    percent: toks.filter((t) => t.t === "pct").length,
  };
}

const sectionCache = new Map();
function getSections(nf) {
  let s = sectionCache.get(nf);
  if (!s) {
    s = splitSections(nf).map(analyzeSection);
    if (sectionCache.size > 500) sectionCache.clear();
    sectionCache.set(nf, s);
  }
  return s;
}

/** True when the pattern formats numbers as dates/times. */
export function isDateFormat(nf) {
  if (isGeneral(nf) || typeof nf !== "string") return false;
  return getSections(nf)[0].isDate;
}

// ------------------------------------------------------------------ rendering

function testCond(c, v) {
  switch (c.op) {
    case "<": return v < c.val;
    case ">": return v > c.val;
    case "<=": return v <= c.val;
    case ">=": return v >= c.val;
    case "=": return v === c.val;
    default: return v !== c.val;
  }
}

/**
 * Format a value for display. Returns { text, color? } (color is a CSS colour
 * from a [Red]-style section).
 */
export function formatCell(value, nf) {
  if (value === null || value === undefined) return { text: "" };
  if (typeof value === "boolean") return { text: value ? "TRUE" : "FALSE" };
  if (typeof value === "string") {
    if (ERROR_TEXTS.has(value) || isGeneral(nf) || typeof nf !== "string") return { text: value };
    const secs = getSections(nf);
    const sec = secs.length >= 4 ? secs[3] : secs.length === 1 && secs[0].hasText ? secs[0] : null;
    if (!sec) return { text: value };
    let text = "";
    for (const t of sec.tokens) {
      if (t.t === "at") text += value;
      else if (t.t === "lit") text += t.v;
    }
    return { text, color: sec.color };
  }
  if (typeof value !== "number") return { text: String(value) };
  if (!Number.isFinite(value)) return { text: "#NUM!" };
  if (isGeneral(nf) || typeof nf !== "string" || nf === "@") return { text: formatGeneral(value) };

  const secs = getSections(nf);
  let sec;
  let v = value;
  let neg = false;
  if (secs.some((s, k) => k < 3 && s.cond)) {
    sec = secs.slice(0, 3).find((s) => s.cond && testCond(s.cond, v)) ?? secs.slice(0, 3).find((s) => !s.cond);
    if (!sec) return { text: "#".repeat(6) };
    if (v < 0) {
      v = -v;
      neg = sec === secs[0];
    }
  } else {
    const n = Math.min(secs.length, 3);
    if (n === 1) {
      sec = secs[0];
      if (v < 0) {
        neg = true;
        v = -v;
      }
    } else if (n === 2) {
      if (v >= 0) sec = secs[0];
      else {
        sec = secs[1];
        v = -v;
      }
    } else if (v > 0) sec = secs[0];
    else if (v < 0) {
      sec = secs[1];
      v = -v;
    } else sec = secs[2];
  }
  let text;
  if (sec.isDate) {
    if (neg || v < 0) return { text: "#".repeat(8), color: sec.color };
    text = renderDate(v, sec);
  } else text = renderNumber(v, sec);
  if (neg && /[1-9]/.test(text)) text = "-" + text;
  return { text, color: sec.color };
}

/** Display string for a value under an Excel-style number format. */
export function formatValue(value, nf) {
  return formatCell(value, nf).text;
}

function groupThousands(digits) {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function renderNumber(v, sec) {
  const toks = sec.tokens;
  if (!sec.hasDigits) {
    let s = "";
    for (const t of toks) {
      if (t.t === "lit") s += t.v;
      else if (t.t === "general") s += formatGeneral(v);
      else if (t.t === "pct") s += "%";
      else if (t.t === "at") s += formatGeneral(v);
    }
    return s;
  }
  const L = sec.layout;
  let x = (v * 100 ** L.percent) / 1000 ** L.scale;
  const out = new Array(toks.length).fill(null);
  let expText = "";
  if (L.eIdx >= 0) {
    const k = Math.max(1, L.intPh.length);
    const nFrac = L.fracPh.length;
    let e = 0;
    let mant = 0;
    if (x !== 0) {
      e = Math.floor(Math.log10(x)) - (k - 1);
      mant = roundHalfAway(x / 10 ** e, nFrac);
      if (mant >= 10 ** k) {
        e += 1;
        mant = roundHalfAway(x / 10 ** e, nFrac);
      }
    }
    x = mant;
    const et = toks[L.eIdx];
    const minExp = Math.max(1, L.expPh.filter((q) => toks[q].v === "0").length);
    const sign = e < 0 ? "-" : et.v === "+" ? "+" : "";
    expText = (et.upper ? "E" : "e") + sign + String(Math.abs(e)).padStart(minExp, "0");
  }
  const nFrac = L.fracPh.length;
  const fixed = roundHalfAway(x, nFrac).toFixed(nFrac);
  let [ip, fp = ""] = fixed.split(".");
  if (/^0*$/.test(ip)) ip = "";
  // integer part
  if (L.intPh.length === 0) {
    if (ip) out[L.dotIdx >= 0 ? L.dotIdx : 0] = ip; // placed before the dot below
  } else if (L.thousands) {
    const minInt = L.intPh.filter((q) => toks[q].v === "0").length;
    out[L.intPh[0]] = groupThousands(ip.padStart(minInt, "0"));
    for (let q = 1; q < L.intPh.length; q++) out[L.intPh[q]] = "";
  } else {
    let rem = ip;
    for (let q = L.intPh.length - 1; q >= 0; q--) {
      const t = toks[L.intPh[q]];
      if (q === 0) {
        out[L.intPh[q]] = rem || (t.v === "0" ? "0" : t.v === "?" ? " " : "");
      } else if (rem) {
        out[L.intPh[q]] = rem[rem.length - 1];
        rem = rem.slice(0, -1);
      } else out[L.intPh[q]] = t.v === "0" ? "0" : t.v === "?" ? " " : "";
    }
  }
  // fraction
  let trimming = true;
  for (let q = nFrac - 1; q >= 0; q--) {
    const t = toks[L.fracPh[q]];
    const d = fp[q] ?? "0";
    if (trimming && d === "0" && t.v !== "0") out[L.fracPh[q]] = t.v === "?" ? " " : "";
    else {
      trimming = false;
      out[L.fracPh[q]] = d;
    }
  }
  let s = "";
  for (let k = 0; k < toks.length; k++) {
    const t = toks[k];
    if (k === L.eIdx) {
      s += expText;
      continue;
    }
    if (L.eIdx >= 0 && L.expPh.includes(k)) continue;
    switch (t.t) {
      case "ph": s += out[k] ?? ""; break;
      case "dot":
        if (k === L.dotIdx) s += (L.intPh.length === 0 && out[k] ? out[k] : "") + ".";
        else s += ".";
        break;
      case "comma": if (!t.role) s += ","; break;
      case "pct": s += "%"; break;
      case "lit": s += t.v; break;
      case "general": s += formatGeneral(v); break;
      case "at": s += formatGeneral(v); break;
      default: break;
    }
  }
  if (L.intPh.length === 0 && L.dotIdx < 0 && ip) s = ip + s;
  return s;
}

const CN_DIGITS = ["日", "一", "二", "三", "四", "五", "六"];
const CN_MONTHS = ["一", "二", "三", "四", "五", "六", "七", "八", "九", "十", "十一", "十二"];

function renderDate(v, sec) {
  const fd = sec.subsec;
  const p = 10 ** fd;
  const totalSec = Math.round(v * 86400 * p) / p;
  const days = Math.floor(totalSec / 86400 + 1e-9);
  const secOfDay = Math.max(0, totalSec - days * 86400);
  const dt = serialToDate(days);
  const Y = dt.getUTCFullYear();
  const Mo = dt.getUTCMonth() + 1;
  const D = dt.getUTCDate();
  const WD = dt.getUTCDay();
  const H = Math.floor(secOfDay / 3600);
  const Mi = Math.floor((secOfDay % 3600) / 60);
  const S = Math.floor(secOfDay % 60);
  const sub = secOfDay - Math.floor(secOfDay);
  const pad = (n, w) => String(n).padStart(w, "0");
  let s = "";
  for (const t of sec.tokens) {
    switch (t.t) {
      case "date":
        switch (t.v) {
          case "y": s += t.n <= 2 ? pad(Y % 100, 2) : pad(Y, 4); break;
          case "m":
            if (t.minute) s += t.n >= 2 ? pad(Mi, 2) : String(Mi);
            else if (t.n === 1) s += String(Mo);
            else if (t.n === 2) s += pad(Mo, 2);
            else if (t.n === 3) s += `${Mo}月`;
            else s += `${CN_MONTHS[Mo - 1]}月`;
            break;
          case "d":
            if (t.n === 1) s += String(D);
            else if (t.n === 2) s += pad(D, 2);
            else if (t.n === 3) s += `周${CN_DIGITS[WD]}`;
            else s += `星期${CN_DIGITS[WD]}`;
            break;
          case "h": {
            const h = sec.ampm ? H % 12 || 12 : H;
            s += t.n >= 2 ? pad(h, 2) : String(h);
            break;
          }
          case "s": s += t.n >= 2 ? pad(S, 2) : String(S); break;
        }
        break;
      case "elapsed": {
        const val = t.v === "h" ? Math.floor(totalSec / 3600) : t.v === "m" ? Math.floor(totalSec / 60) : Math.floor(totalSec);
        s += pad(val, t.n);
        break;
      }
      case "ampm": {
        const am = H < 12;
        const u = t.v.toUpperCase();
        if (u === "AM/PM") s += am ? "AM" : "PM";
        else if (u === "A/P") s += am ? "A" : "P";
        else s += am ? "上午" : "下午";
        break;
      }
      case "dot":
        s += t.subsec ? "." + pad(Math.round(sub * 10 ** t.subsec), t.subsec) : ".";
        break;
      case "lit": s += t.v; break;
      case "ph": s += t.v === "0" ? "0" : ""; break;
      case "comma": s += ","; break;
      case "pct": s += "%"; break;
      default: break;
    }
  }
  return s;
}

// ------------------------------------------------------------------ input parsing

const TIME_PART = String.raw`(\d{1,2}):(\d{2})(?::(\d{2}(?:\.\d+)?))?(?:\s*([AaPp][Mm]))?`;
const RE_YMD = new RegExp(String.raw`^(\d{4})([/\-.])(\d{1,2})\2(\d{1,2})(?:\s+${TIME_PART})?$`);
const RE_CN = new RegExp(String.raw`^(\d{4})年(\d{1,2})月(\d{1,2})日(?:\s*${TIME_PART})?$`);
const RE_MD = new RegExp(String.raw`^(\d{1,2})/(\d{1,2})(?:\s+${TIME_PART})?$`);
const RE_CN_MD = /^(\d{1,2})月(\d{1,2})日$/;
const RE_TIME = new RegExp(String.raw`^${TIME_PART}$`);

function daysInMonth(y, m) {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

function validDate(y, m, d) {
  return y >= 1900 && y <= 9999 && m >= 1 && m <= 12 && d >= 1 && d <= daysInMonth(y, m);
}

/** [h, min, sec, ampm] strings -> { frac, sec: bool, ampm } or null */
function timeFrac(h, mi, s, ap, allowOver24) {
  if (h === undefined) return { frac: 0, none: true };
  let H = Number(h);
  const M = Number(mi);
  const S = s === undefined ? 0 : Number(s);
  if (M > 59 || S >= 60) return null;
  if (ap) {
    if (H < 1 || H > 12) return null;
    H = (H % 12) + (/p/i.test(ap) ? 12 : 0);
  } else if (H > 23 && !allowOver24) return null;
  return { frac: (H * 3600 + M * 60 + S) / 86400, sec: s !== undefined, ampm: !!ap, over: H > 23 };
}

function timeNf(t) {
  if (t.ampm) return t.sec ? "h:mm:ss AM/PM" : "h:mm AM/PM";
  if (t.over) return t.sec ? "[h]:mm:ss" : "[h]:mm";
  return t.sec ? "hh:mm:ss" : "hh:mm";
}

/**
 * What the user typed into a cell -> { value, nf? }.
 * opts.now (Date) is used for the year of "11/28"-style input.
 */
export function parseInput(text, opts = {}) {
  if (text === null || text === undefined) return { value: null };
  if (typeof text !== "string") return { value: text };
  if (text === "") return { value: null };
  if (text[0] === "'") return { value: text.slice(1) };
  if (text[0] === "=") return { value: text };
  const t = text.trim();
  if (t === "") return { value: text };
  let m;
  if (/^(true|false)$/i.test(t)) return { value: t.toLowerCase() === "true" };
  if ((m = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.exec(t))) {
    const digits = m[1].replace(".", "").replace(/^0+/, "");
    if (!m[2] && digits.length > 15) return { value: text };
    return { value: Number(t) };
  }
  if ((m = /^([+-]?)(\d{1,3}(?:,\d{3})+)(\.\d+)?$/.exec(t))) {
    const dec = m[3] ? m[3].length - 1 : 0;
    return {
      value: Number(m[1] + m[2].replace(/,/g, "") + (m[3] ?? "")),
      nf: "#,##0" + (dec ? "." + "0".repeat(dec) : ""),
    };
  }
  if ((m = /^([+-]?)(\d{1,3}(?:,\d{3})+|\d+\.?\d*|\.\d+)%$/.exec(t))) {
    const num = m[2].replace(/,/g, "");
    const dec = num.includes(".") ? num.split(".")[1].length : 0;
    const value = Number((Number(m[1] + num) / 100).toPrecision(15));
    return { value, nf: dec ? `0.${"0".repeat(dec)}%` : "0%" };
  }
  if ((m = /^([+-]?)([¥￥$€£])\s*([+-]?)(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?$/.exec(t))) {
    const neg = (m[1] === "-") !== (m[3] === "-");
    const sym = m[2] === "￥" ? "¥" : m[2];
    const value = Number(m[4].replace(/,/g, "") + (m[5] ?? "")) * (neg ? -1 : 1);
    return { value, nf: `${sym}#,##0${m[5] ? ".00" : ""}` };
  }
  if ((m = RE_YMD.exec(t))) {
    const [y, mo, d] = [Number(m[1]), Number(m[3]), Number(m[4])];
    const tm = timeFrac(m[5], m[6], m[7], m[8], false);
    if (validDate(y, mo, d) && tm) {
      const padded = m[3][0] === "0" || m[4][0] === "0";
      const sep = m[2];
      const dnf = padded || sep === "-" ? `yyyy${sep}mm${sep}dd` : `yyyy${sep}m${sep}d`;
      const value = serialFromParts(y, mo, d) + tm.frac;
      return { value, nf: tm.none ? dnf : `${dnf} ${timeNf(tm)}` };
    }
  }
  if ((m = RE_CN.exec(t))) {
    const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
    const tm = timeFrac(m[4], m[5], m[6], m[7], false);
    if (validDate(y, mo, d) && tm) {
      const value = serialFromParts(y, mo, d) + tm.frac;
      return { value, nf: tm.none ? "yyyy年m月d日" : `yyyy年m月d日 ${timeNf(tm)}` };
    }
  }
  const year = () => (opts.now instanceof Date ? opts.now : new Date()).getFullYear();
  if ((m = RE_MD.exec(t))) {
    const [mo, d] = [Number(m[1]), Number(m[2])];
    const y = year();
    const tm = timeFrac(m[3], m[4], m[5], m[6], false);
    if (validDate(y, mo, d) && tm) {
      const value = serialFromParts(y, mo, d) + tm.frac;
      return { value, nf: tm.none ? "m/d" : `m/d ${timeNf(tm)}` };
    }
  }
  if ((m = RE_CN_MD.exec(t))) {
    const [mo, d] = [Number(m[1]), Number(m[2])];
    const y = year();
    if (validDate(y, mo, d)) return { value: serialFromParts(y, mo, d), nf: "m月d日" };
  }
  if ((m = RE_TIME.exec(t))) {
    const tm = timeFrac(m[1], m[2], m[3], m[4], true);
    if (tm) return { value: tm.frac, nf: timeNf(tm) };
  }
  return { value: text };
}

// ------------------------------------------------------------------ presets & toolbar

const SAMPLE_DT = serialFromParts(2026, 11, 28, 14, 30, 15);

/** Feishu-style number format menu presets. */
export const NUMBER_FORMATS = [
  { id: "general", label: "常规", nf: "General", sample: 1234.5 },
  { id: "text", label: "纯文本", nf: "@", sample: "abc" },
  { id: "number", label: "数字", nf: "#,##0.00", sample: 1234.5 },
  { id: "integer", label: "整数", nf: "0", sample: 1234.5 },
  { id: "thousands", label: "千位分隔", nf: "#,##0", sample: 1234.5 },
  { id: "percent", label: "百分比", nf: "0%", sample: 0.1234 },
  { id: "percent2", label: "百分比（两位小数）", nf: "0.00%", sample: 0.1234 },
  { id: "scientific", label: "科学计数", nf: "0.00E+00", sample: 1234.5 },
  { id: "cny", label: "人民币", nf: "¥#,##0.00", sample: 1234.5 },
  { id: "usd", label: "美元", nf: "$#,##0.00", sample: 1234.5 },
  { id: "date", label: "日期", nf: "yyyy/mm/dd", sample: SAMPLE_DT },
  { id: "date-dash", label: "日期（短横线）", nf: "yyyy-mm-dd", sample: SAMPLE_DT },
  { id: "date-cn", label: "中文日期", nf: "yyyy年m月d日", sample: SAMPLE_DT },
  { id: "date-md", label: "月日", nf: "m月d日", sample: SAMPLE_DT },
  { id: "time", label: "时间", nf: "hh:mm", sample: SAMPLE_DT },
  { id: "time-sec", label: "时间（秒）", nf: "hh:mm:ss", sample: SAMPLE_DT },
  { id: "datetime", label: "日期时间", nf: "yyyy/mm/dd hh:mm", sample: SAMPLE_DT },
].map(({ sample, ...f }) => ({ ...f, example: formatValue(sample, f.nf) }));

/**
 * Toolbar "增加/减少小数位": returns the new pattern. For General, pass the
 * cell value so the current decimals can be derived from it.
 */
export function adjustDecimals(nf, delta, value) {
  if (!delta) return nf;
  if (isGeneral(nf)) {
    if (typeof value !== "number" || !Number.isFinite(value)) return nf;
    const g = formatGeneral(value);
    if (/E/.test(g)) {
      const cur = (g.split("E")[0].split(".")[1] ?? "").length;
      const n = Math.max(0, cur + delta);
      return `0${n ? "." + "0".repeat(n) : ""}E+00`;
    }
    const cur = (g.split(".")[1] ?? "").length;
    const n = Math.max(0, cur + delta);
    return n ? `0.${"0".repeat(n)}` : "0";
  }
  if (typeof nf !== "string" || nf === "@") return nf;
  const secs = splitSections(nf);
  const changed = secs.map((raw) => {
    const sec = analyzeSection(raw);
    if (sec.isDate || !sec.hasDigits) return raw;
    const toks = sec.tokens.slice();
    const L = sec.layout;
    if (delta > 0) {
      const add = "0".repeat(delta);
      if (L.dotIdx >= 0) {
        const after = L.fracPh.length ? L.fracPh[L.fracPh.length - 1] : L.dotIdx;
        toks.splice(after + 1, 0, { raw: add });
      } else {
        let after = L.intPh[L.intPh.length - 1];
        while (toks[after + 1]?.t === "comma" && toks[after + 1].role === "scale") after++;
        toks.splice(after + 1, 0, { raw: "." + add });
      }
    } else if (L.dotIdx >= 0) {
      const remove = Math.min(L.fracPh.length, -delta);
      const kill = new Set(L.fracPh.slice(L.fracPh.length - remove));
      if (remove === L.fracPh.length) kill.add(L.dotIdx);
      return toks.filter((_, k) => !kill.has(k)).map((t) => t.raw).join("");
    }
    return toks.map((t) => t.raw).join("");
  });
  return changed.join(";");
}
