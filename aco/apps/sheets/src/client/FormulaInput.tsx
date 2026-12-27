import { ui } from "./i18n";
import { activeParameter, functionHelp } from "./functionHelp.js";
// 公式输入框（单元格编辑器和编辑栏共用）：引用按颜色高亮，函数自动补全，参数提示。

import React, { forwardRef, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import { FUNCTION_INFO, formulaReferences, formulaTokens } from "../shared/formula.js";
import type { NamedHint } from "./formulaNames";
import type { Rect } from "./types";

export const REF_COLORS = ["#3370ff", "#f54a45", "#7f3bf5", "#2ea121", "#de7802", "#d136d1", "#009c8a", "#c71a83"];

type FnInfo = ReturnType<typeof functionHelp>;
type Suggestion = FnInfo | NamedHint;
type Names = Map<string, NamedHint>;
const FUNCS = FUNCTION_INFO.map((fn) => functionHelp(fn, ui));

export type RefToken = { text: string; start: number; end: number; sheet: string | null; c0: number; r0: number; c1: number; r1: number };

export function refsOf(text: string, names?: Names): RefToken[] {
  if (!text.startsWith("=")) return [];
  try {
    const refs = formulaReferences(text) as RefToken[];
    if (!names?.size) return refs;
    const tokens = formulaTokens(text);
    // LET / LAMBDA 可能在内部重新定义同名变量，避免标错引用来源。
    if (tokens.some((t) => t.type === "func" && ["LET", "LAMBDA"].includes(t.v))) return refs;
    for (const t of tokens) {
      if (t.type !== "name" || t.sheet != null) continue;
      const hint = names.get(t.v);
      if (hint) refs.push({ ...hint.bounds, sheet: hint.source, text: t.text, start: t.start, end: t.end });
    }
    return refs.sort((a, b) => a.start - b.start);
  } catch {
    return [];
  }
}

/** 编辑中公式的引用区域（用于在网格上画彩色框），同一文本同一颜色 */
export function refHighlights(text: string, sheetName: string, isOriginSheet: boolean, names?: Names): { rect: Rect; color: string }[] {
  const colorOf = new Map<string, string>();
  const out: { rect: Rect; color: string }[] = [];
  for (const t of refsOf(text, names)) {
    const key = t.text.replace(/\$/g, "").toUpperCase();
    if (!colorOf.has(key)) colorOf.set(key, REF_COLORS[colorOf.size % REF_COLORS.length]);
    // 先按公式全文分配颜色，切到引用的工作表时框线仍与输入栏对应。
    if (t.sheet ? t.sheet.toUpperCase() !== sheetName.toUpperCase() : !isOriginSheet) continue;
    out.push({ rect: { c0: t.c0, r0: t.r0, c1: t.c1, r1: t.r1 }, color: colorOf.get(key)! });
  }
  return out;
}

/** 光标位置能不能插入引用（点选模式） */
export function canInsertRef(text: string, caret: number) {
  if (!text.startsWith("=")) return false;
  const before = text.slice(0, caret).replace(/\s+$/, "");
  if ((before.match(/"/g) ?? []).length % 2) return false;
  if (before === "=") return true;
  return /[(,+\-*/^&=<>:;{]$/.test(before);
}

function fnContext(text: string, caret: number) {
  if (!text.startsWith("=")) return null;
  const stack: { name: string; arg: number }[] = [];
  let current: (typeof stack)[number] | undefined;
  let quote = "";
  for (let i = 1; i <= text.length; i++) {
    if (i >= caret && !current) {
      current = stack.findLast((entry) => entry.name);
      if (!current) return null;
    }
    const ch = text[i];
    // 数组常量、带引号的表名和字符串都可能包含逗号或括号。
    if (quote) {
      if (ch === quote) {
        if (text[i + 1] === quote) i++;
        else quote = "";
      }
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === "(") {
      const m = /([A-Za-z][A-Za-z0-9.]*)\s*$/.exec(text.slice(0, i));
      stack.push({ name: m ? m[1].toUpperCase() : "", arg: 0 });
    } else if (ch === "{") stack.push({ name: "", arg: 0 });
    else if (ch === ")" || ch === "}") {
      if (stack.pop() === current && current) break;
    } else if (ch === "," && stack.length) {
      if (stack[stack.length - 1] === current) return { ...current, more: true };
      stack[stack.length - 1].arg++;
    }
  }
  return current ? { ...current, more: false } : null;
}

function argumentHint(fn: FnInfo, arg: number) {
  if (fn.name === "XLOOKUP" || fn.name === "XMATCH") {
    const match = fn.name === "XLOOKUP" ? 4 : 2;
    if (arg === 1) return ui("选择一行或一列作为查找范围。");
    if (arg === match) return ui("0 精确匹配，-1 允许下一个较小值，1 允许下一个较大值，2 使用通配符。");
    if (arg === match + 1) return ui("1 从前往后，-1 从后往前。已排序的数据可用 2 升序或 -2 降序二分查找。");
    if (arg === 2) return ui("纵向查找时行数须一致，可返回多列。横向查找时列数须一致，可返回多行。");
    if (arg === 3) return ui("未找到匹配项时显示此值。省略时显示 #N/A。");
  }
  if (arg === 3 && (fn.name === "VLOOKUP" || fn.name === "HLOOKUP"))
    return ui("填 FALSE 或 0 精确匹配。填 TRUE 或省略时近似匹配，查找范围须按升序排列。");
  return fn.description;
}

function tokenBefore(text: string, caret: number) {
  if (!text.startsWith("=")) return null;
  const before = text.slice(0, caret);
  const m = /(^|[=(,+\-*/^&<>:\s])([\p{L}_][\p{L}\p{M}\p{N}_.]*)$/u.exec(before);
  if (!m) return null;
  // 在字符串里不补全
  const quotes = (before.match(/"/g) ?? []).length;
  if (quotes % 2) return null;
  return { word: m[2], start: caret - m[2].length };
}

export type FormulaInputHandle = {
  focus: (caret?: number) => void;
  el: () => HTMLTextAreaElement | null;
  caret: () => number;
  setCaret: (pos: number) => void;
  /** 自动补全菜单是否打开（打开时 Enter/Tab/方向键给它用） */
  menuOpen: () => boolean;
};

type Props = {
  names?: Names;
  value: string;
  onChange: (v: string, caret: number) => void;
  onPickImport?: (slot: { start: number; end: number; caret: number }) => void;
  onKeyDown?: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void;
  onCaret?: (caret: number) => void;
  className?: string;
  style?: React.CSSProperties;
  font?: string;
  placeholder?: string;
  autoGrow?: boolean;
  singleLine?: boolean;
  readOnly?: boolean;
  onFocus?: () => void;
  onBlur?: (e: React.FocusEvent) => void;
  onCompositionStart?: () => void;
  onCompositionEnd?: (text: string) => void;
  onPaste?: (e: React.ClipboardEvent<HTMLTextAreaElement>) => void;
  onCopy?: (e: React.ClipboardEvent<HTMLTextAreaElement>) => void;
  onCut?: (e: React.ClipboardEvent<HTMLTextAreaElement>) => void;
  hintPlacement?: "below" | "above";
  showHints?: boolean;
  plainText?: boolean;
  runs?: { start: number; end: number; b?: boolean; i?: boolean; u?: boolean; s?: boolean; fc?: string }[];
};

export const FormulaInput = forwardRef<FormulaInputHandle, Props>(function FormulaInput(p, ref) {
  const ta = useRef<HTMLTextAreaElement>(null);
  const mirror = useRef<HTMLDivElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const [caret, setCaretState] = useState(0);
  const [sel, setSelIdx] = useState(0);
  const [dismissed, setDismissed] = useState<string | null>(null);
  // 触屏单击只选格。双击时重新聚焦已切换输入模式的编辑器，提交/取消后收起软键盘。
  const [coarse] = useState(() => typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches);
  const composing = useRef(false);
  useLayoutEffect(() => {
    const el = ta.current;
    if (!coarse || p.singleLine || !el || p.readOnly || composing.current || document.activeElement !== el) return;
    el.blur();
    el.focus({ preventScroll: true });
  }, [coarse, p.singleLine, p.readOnly, p.showHints]);

  const formula = !p.plainText && p.value.startsWith("=");
  const tokens = useMemo(() => formula ? refsOf(p.value, p.names) : [], [p.value, formula, p.names]);
  const tok = formula && p.showHints !== false ? tokenBefore(p.value, caret) : null;
  const suggestions = useMemo<Suggestion[]>(() => {
    if (!tok || dismissed === tok.word) return [];
    const w = tok.word.toUpperCase();
    // 已经是完整的引用（如 A1）就不提示
    if (/^[A-Z]{1,3}\d+$/.test(w)) return [];
    if (p.names?.has(w)) return [];
    const matches: Suggestion[] = FUNCS.filter((f) => f.name.startsWith(w));
    for (const [key, hint] of p.names ?? []) if (key.startsWith(w)) matches.push(hint);
    return matches.sort((a, b) => a.name.length - b.name.length).slice(0, 10);
  }, [tok?.word, dismissed, p.names]);
  const ctx = formula && p.showHints !== false && suggestions.length === 0 ? fnContext(p.value, caret) : null;
  const ctxInfo = ctx ? FUNCS.find((f) => f.name === ctx.name) : null;
  const emptyImport = ctxInfo?.name === "IMPORTRANGE" && p.onPickImport &&
    /^\s*(?:\)|$)/.test(p.value.slice(caret)) && /\bIMPORTRANGE\s*\(\s*$/i.exec(p.value.slice(0, caret));

  useImperativeHandle(ref, () => ({
    focus: (pos?: number) => {
      const el = ta.current;
      if (!el) return;
      el.focus({ preventScroll: true });
      if (pos !== undefined) {
        el.setSelectionRange(pos, pos);
        setCaretState(pos);
      }
    },
    el: () => ta.current,
    caret: () => ta.current?.selectionStart ?? 0,
    setCaret: (pos) => {
      const el = ta.current;
      if (!el) return;
      el.setSelectionRange(pos, pos);
      setCaretState(pos);
      p.onCaret?.(pos);
    },
    menuOpen: () => suggestions.length > 0,
  }));

  useLayoutEffect(() => setSelIdx(0), [tok?.word]);

  // 补全后把光标放到括号里：在新值渲染后同步设置，避免和紧接着的输入抢位置
  const pendingCaret = useRef<number | null>(null);
  useLayoutEffect(() => {
    const pos = pendingCaret.current;
    if (pos === null || !ta.current || ta.current.value !== p.value) return;
    pendingCaret.current = null;
    ta.current.setSelectionRange(pos, pos);
    setCaretState(pos);
  });

  // 网格边缘的输入框可以向左、向上展开。补全和参数提示留在当前面板内。
  useLayoutEffect(() => {
    const el = ta.current;
    const editor = el?.parentElement;
    if (!el || !editor || (!popup.current && !(p.autoGrow && p.showHints))) return;
    const place = () => {
      const grid = editor.closest(".grid-overlay")?.getBoundingClientRect();
      const bounds = grid ?? { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight, width: window.innerWidth };
      if (p.autoGrow && grid) {
        const width = Math.max(0, grid.width - 4);
        const height = Math.max(0, grid.height - 4);
        editor.style.setProperty("--fx-editor-width", width + "px");
        editor.style.setProperty("--fx-editor-height", height + "px");
        el.style.height = "0px";
        el.style.height = Math.min(height, el.scrollHeight) + "px";
        const dx = editor.offsetLeft < grid.width ? Math.min(0, grid.width - 2 - editor.offsetLeft - editor.offsetWidth) : 0;
        const dy = editor.offsetTop < grid.height ? Math.min(0, grid.height - 2 - editor.offsetTop - editor.offsetHeight) : 0;
        editor.style.translate = `${dx}px ${dy}px`;
      }
      const panel = popup.current;
      if (!panel) return;
      const anchor = editor.getBoundingClientRect();
      const margin = 6;
      const below = bounds.bottom - anchor.bottom - margin - 4;
      const above = anchor.top - bounds.top - margin - 4;
      panel.style.setProperty("--fx-room", Math.max(0, bounds.width - margin * 2) + "px");
      const preferAbove = p.hintPlacement === "above";
      panel.style.maxHeight = "none";
      const up = preferAbove ? above >= below || above >= panel.scrollHeight + 2 : below < above && below < panel.scrollHeight + 2;
      panel.style.maxHeight = Math.max(0, up ? above : below) + "px";
      panel.style.top = up ? "auto" : "calc(100% + 4px)";
      panel.style.bottom = up ? "calc(100% + 4px)" : "auto";
      const left = Math.max(bounds.left + margin, Math.min(anchor.left, bounds.right - margin - panel.offsetWidth));
      panel.style.left = left - anchor.left + "px";
      const active = panel.querySelector<HTMLElement>(".fx-suggest-item.active");
      if (active) {
        const list = active.parentElement!;
        if (active.offsetTop < list.scrollTop) list.scrollTop = active.offsetTop;
        else if (active.offsetTop + active.offsetHeight > list.scrollTop + list.clientHeight) {
          list.scrollTop = active.offsetTop + active.offsetHeight - list.clientHeight;
        }
      }
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  });

  const accept = (f: Suggestion) => {
    if (!tok) return;
    const before = p.value.slice(0, tok.start);
    let after = p.value.slice(caret);
    const named = "source" in f;
    const insert = named ? f.name : f.name + "(";
    if (!named && after.startsWith("(")) after = after.slice(1);
    const next = before + insert + after;
    const pos = before.length + insert.length;
    pendingCaret.current = pos;
    p.onChange(next, pos);
  };

  const keyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (suggestions.length) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setSelIdx((i) => (i + 1) % suggestions.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setSelIdx((i) => (i - 1 + suggestions.length) % suggestions.length);
        return;
      }
      if (e.key === "Tab" || (e.key === "Enter" && !e.altKey && !e.metaKey && !e.ctrlKey)) {
        e.preventDefault();
        accept(suggestions[sel] ?? suggestions[0]);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setDismissed(tok!.word);
        return;
      }
    }
    p.onKeyDown?.(e);
  };

  const updateCaret = () => {
    const pos = ta.current?.selectionStart ?? 0;
    setCaretState(pos);
    p.onCaret?.(pos);
  };

  // 高亮层：引用彩色
  const colored: React.ReactNode[] = [];
  if (formula) {
    const colorOf = new Map<string, string>();
    let last = 0;
    tokens.forEach((t, i) => {
      const key = t.text.replace(/\$/g, "").toUpperCase();
      if (!colorOf.has(key)) colorOf.set(key, REF_COLORS[colorOf.size % REF_COLORS.length]);
      if (t.start > last) colored.push(<span key={`t${i}`}>{p.value.slice(last, t.start)}</span>);
      colored.push(
        <span key={`r${i}`} style={{ color: colorOf.get(key) }}>
          {p.value.slice(t.start, t.end)}
        </span>,
      );
      last = t.end;
    });
    colored.push(<span key="end">{p.value.slice(last)}</span>);
  }
  // 富文本：镜像层按局部格式显示（加粗用描边，保证和输入框里字宽一致，光标对得上）
  const rich = !formula && !!p.runs?.length;
  if (rich) {
    const cuts = new Set<number>([0, p.value.length]);
    for (const r of p.runs!) {
      cuts.add(Math.max(0, Math.min(p.value.length, r.start)));
      cuts.add(Math.max(0, Math.min(p.value.length, r.end)));
    }
    const pts = [...cuts].sort((a, b) => a - b);
    for (let i = 0; i < pts.length - 1; i++) {
      const a0 = pts[i];
      const a1 = pts[i + 1];
      let st: any = {};
      for (const r of p.runs!) if (a0 >= r.start && a1 <= r.end) st = { ...st, ...r };
      colored.push(
        <span
          key={`s${i}`}
          style={{
            color: st.fc,
            fontStyle: st.i ? "italic" : undefined,
            WebkitTextStroke: st.b ? "0.6px currentColor" : undefined,
            textDecoration: [st.u && "underline", st.s && "line-through"].filter(Boolean).join(" ") || undefined,
          }}
        >
          {p.value.slice(a0, a1)}
        </span>,
      );
    }
  }
  const highlighted = formula || rich;

  return (
    <div className={`fx-input ${p.className ?? ""}`} style={p.style}>
      {highlighted && (
        <div ref={mirror} className="fx-mirror" aria-hidden style={{ font: p.font }}>
          {colored}
          {"​"}
        </div>
      )}
      {!highlighted && <div ref={mirror} className="fx-mirror ghost" aria-hidden style={{ font: p.font }}>{p.value}{"​"}</div>}
      <textarea
        ref={ta}
        className={`fx-textarea${highlighted ? " transparent" : ""}`}
        style={{ font: p.font }}
        value={p.value}
        rows={1}
        readOnly={p.readOnly}
        inputMode={p.readOnly || (coarse && !p.singleLine && !p.showHints) ? "none" : "text"}
        aria-label={p.singleLine ? ui("公式栏") : ui("单元格编辑器")}
        onScroll={(e) => {
          if (!mirror.current) return;
          mirror.current.scrollTop = e.currentTarget.scrollTop;
          mirror.current.scrollLeft = e.currentTarget.scrollLeft;
        }}
        spellCheck={false}
        autoCapitalize="none"
        autoCorrect="off"
        autoComplete="off"
        placeholder={p.placeholder}
        onChange={(e) => {
          p.onChange(e.target.value, e.target.selectionStart);
          setCaretState(e.target.selectionStart);
          setDismissed(null);
        }}
        onKeyDown={keyDown}
        onKeyUp={updateCaret}
        onClick={updateCaret}
        onSelect={updateCaret}
        onFocus={p.onFocus}
        onBlur={p.onBlur}
        onCompositionStart={() => {
          composing.current = true;
          p.onCompositionStart?.();
        }}
        onCompositionEnd={(e) => {
          composing.current = false;
          p.onCompositionEnd?.(e.data);
        }}
        onPaste={p.onPaste}
        onCopy={p.onCopy}
        onCut={p.onCut}
      />
      {suggestions.length > 0 && (
        <div ref={popup} className="fx-suggest" onMouseDown={(e) => e.preventDefault()}>
          <div className="fx-options" role="listbox" aria-label={ui("函数建议")}>
            {suggestions.map((f, i) => (
              <div key={("source" in f ? "area:" : "func:") + f.name} role="option" aria-selected={i === sel} className={`fx-suggest-item${i === sel ? " active" : ""}`} onMouseMove={() => setSelIdx(i)} onClick={() => accept(f)}>
                <span className={"source" in f ? "fx-name fx-area-name" : "fx-name"} title={f.name}>{f.name}</span>
                <span className="fx-desc">{f.description}</span>
              </div>
            ))}
          </div>
          {suggestions[sel] && (
            <div className="fx-suggest-detail">
              <div className="fx-syntax">{suggestions[sel].syntax}</div>
              <div className="fx-cat">{"source" in suggestions[sel] ? suggestions[sel].category : ui(suggestions[sel].category + "函数")}</div>
            </div>
          )}
        </div>
      )}
      {ctxInfo && (
        <div ref={popup} className="fx-hint" onMouseDown={(e) => e.preventDefault()}>
          <SyntaxLine fn={ctxInfo} arg={activeParameter(ctxInfo.args, ctx!.arg, ctx!.more)} />
          <div className="fx-hint-desc">{argumentHint(ctxInfo, ctx!.arg)}</div>
          {emptyImport && (
            <button type="button" className="import-link" onClick={() => p.onPickImport?.({
              start: emptyImport.index, end: caret + (/^\s*\)/.exec(p.value.slice(caret))?.[0].length ?? 0), caret,
            })}>{ui("选择表格")}</button>
          )}
        </div>
      )}
    </div>
  );
});

function SyntaxLine({ fn, arg }: { fn: FnInfo; arg: number }) {
  const { name, args } = fn;
  return (
    <div className="fx-syntax">
      {name}(
      {args.map((a, i) => (
        <React.Fragment key={i}>
          {i > 0 && ", "}
          <span className={i === arg ? "cur" : ""}>{a}</span>
        </React.Fragment>
      ))}
      )
    </div>
  );
}

export { FUNCS };
