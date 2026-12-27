import { ui } from "./i18n";
// 查找与替换共用匹配规则。显示值可用于定位，写入时必须再次检查原始内容。
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { refName } from "../shared/formula.js";
import { searchCells, searchPattern, searchText } from "../shared/search.js";
import { dispatch, type Ctx } from "./commands";
import { I } from "./icons";
import { getVisitor } from "./Mention";
import { FindResults } from "./FindResults";
import { hitKey, replacementFor, replacementPlan, type Hit, type SearchSheet } from "./findReplace";
import type { Sheet } from "./types";
import { confirmDialog, Popover, toast } from "./ui";

export type FindResult = { matches: Hit[]; index: number };
type Mode = "find" | "replace";
const defaults = { matchCase: false, whole: false, allSheets: false, inSelection: false, formulas: false, raw: false, regex: false, visibleOnly: false };

export function FindBar({ mode, setMode, onClose, ctx, localFilters, onResults }: {
  localFilters: ReadonlyMap<string, NonNullable<Sheet["filter"]>>;
  mode: Mode;
  setMode: (m: Mode) => void;
  onClose: () => void;
  ctx: Ctx;
  onResults: (result: FindResult, jump: boolean) => void;
}) {
  const { ctl } = ctx;
  const [q, setQ] = useState("");
  const [rep, setRep] = useState("");
  const [opts, setOpts] = useState(defaults);
  const [optsOpen, setOptsOpen] = useState<HTMLElement | null>(null);
  const [cursor, setCursor] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const [exclude, setExclude] = useState(new Set<string>());
  const input = useRef<HTMLInputElement>(null);
  const jump = useRef(false);
  // 查找定位会移动当前选中格，限定范围始终指打开面板时的选区。
  const [selection] = useState(() => ({ sheet: ctx.sheet.id, ranges: ctx.sel.ranges }));
  const scope = opts.allSheets ? null : opts.inSelection ? selection.sheet : ctx.sheet.id;
  const pattern = useMemo(() => searchPattern(q, opts), [q, opts]);
  const searchMode = opts.raw ? "raw" : opts.formulas ? "formula" : "display";
  const sources = useMemo(() => {
    const items = new Map<string, SearchSheet>();
    for (const sheet of ctl.doc.sheets) {
      if (sheet.hidden || (scope && sheet.id !== scope)) continue;
      const values = sheet.id === ctx.sheet.id ? ctx.layout.values : ctl.valuesOf(sheet.id);
      items.set(sheet.id, { sheet, values });
    }
    return items;
  }, [ctl, ctl.doc.sheets, ctl.values, ctx.layout.values, ctx.sheet.id, scope]);
  const matches = useMemo(() => {
    const out: Hit[] = [];
    if (!pattern) return out;
    for (const { sheet, values } of sources.values()) {
      const filter = sheet.id === ctx.sheet.id ? ctx.layout.filter : localFilters.get(sheet.id) ?? sheet.filter;
      const hits = searchCells(sheet, values, pattern, {
        mode: searchMode, areas: opts.inSelection ? selection.ranges : null, visibleOnly: opts.visibleOnly, filter, evaluate: ctl.rulesFor(values),
      });
      for (const hit of hits) out.push(hit);
    }
    return out;
  }, [ctl, sources, selection, pattern, searchMode, opts, ctx.sheet.id, ctx.layout.filter, localFilters]);
  const change = useMemo(() => mode === "replace" && !ctl.readOnly && pattern ?
    replacementFor(ctl.doc, getVisitor(), sources, pattern, searchMode, opts.regex, rep, (sheet) => ctl.valuesOf(sheet.id)) : null,
    [mode, ctl.readOnly, ctl.doc, sources, pattern, searchMode, opts.regex, rep]);
  const index = Math.min(cursor, matches.length - 1);
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, [mode]);
  useLayoutEffect(() => {
    onResults({ matches, index }, jump.current);
    jump.current = false;
  }, [matches, index]);

  const reset = () => {
    if (exclude.size) setExclude(new Set());
    setCursor(0);
    jump.current = true;
  };
  const go = (next: number) => {
    if (next === index) onResults({ matches, index }, true);
    else {
      jump.current = true;
      setCursor(next);
    }
  };
  const step = (delta: number) => {
    if (matches.length) go((index + delta + matches.length) % matches.length);
  };

  const replace = async (all: boolean) => {
    if (!pattern || !matches.length || !change || ctl.readOnly) return;
    let plan;
    try {
      plan = replacementPlan(all ? matches : [matches[index]], change, exclude);
    } catch (error) {
      toast(error instanceof Error ? error.message : ui("无法替换"), "error");
      return;
    }
    if (plan.error) {
      const bad = all ? plan.error.index : index;
      const m = matches[bad];
      setExpanded(true);
      go(bad);
      toast(ui("「{0}」{1} {2}，本次替换未写入", ctl.sheet(m.sheetId)?.name, refName(m.c, m.r), plan.error.reason ? ui(plan.error.reason) : ui("无法替换")), "error");
      return;
    }
    const { count, ops, skipped, excluded } = plan;
    if (!count) {
      toast(excluded ? ui("本次没有选中可替换的单元格") : ui("没有可替换的原始内容，请查看替换预览"), "info");
      if (!all) step(1);
      return;
    }
    const note = (skipped ? ui("，跳过 {0} 项", skipped) : "") + (excluded ? ui("，排除 {0} 项", excluded) : "");
    if (all && (ops.length > 1 || count >= 500)) {
      const before = ctl.doc.sheets;
      const ok = await confirmDialog({
        title: ui("确认批量替换"), message: ui("将替换 {0} 张工作表中的 {1} 个单元格{2}。可一次撤销。", ops.length, count, note),
        okText: ui("确认替换"),
      });
      if (!ok) return;
      if (before !== ctl.doc.sheets) return toast(ui("工作簿已变化，请重新核对替换预览"), "info");
    }
    if (!dispatch(ctx, ops, { label: ui("查找替换"), requireUnchanged: true })) return;
    toast(ui("已替换 {0} 个单元格{1}", count, note));
    jump.current = true;
    if (all) {
      setCursor(0);
      setExclude(new Set());
      return;
    }
    const hit = matches[index];
    const sheet = ctl.sheet(hit.sheetId)!;
    const retained = pattern.test(searchText(sheet, ctl.valuesOf(sheet.id), refName(hit.c, hit.r), searchMode));
    setCursor(index === matches.length - 1 ? 0 : retained ? index + 1 : index);
  };

  const opt = (k: keyof typeof opts, label: string) => (
    <label className="check-row">
      <input type="checkbox" checked={opts[k]} onChange={() => {
        const next = { ...opts, [k]: !opts[k] };
        if (k === "formulas") next.raw = false;
        if (k === "raw") next.formulas = false;
        if (k === "inSelection") next.allSheets = false;
        if (k === "allSheets") next.inSelection = false;
        setOpts(next);
        reset();
      }} />
      <span>{label}</span>
    </label>
  );

  const invalid = !!q && !pattern;
  const count = !q ? "" : invalid ? ui("正则有误") : matches.length ? `${index + 1}/${matches.length}` : ui("无结果");
  return (
    <div
      className="find-bar"
      onMouseDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Escape") {
          e.preventDefault();
          onClose();
        }
      }}
    >
      <div className="find-head">
        <div className="seg small">
          <button className={mode === "find" ? "on" : ""} onClick={() => setMode("find")}>{ui("查找")}</button>
          <button className={mode === "replace" ? "on" : ""} disabled={ctl.readOnly} onClick={() => setMode("replace")}>{ui("替换")}</button>
        </div>
        <button className="link-btn find-expand" aria-expanded={expanded} aria-label={ui("结果列表")} onClick={() => setExpanded(!expanded)}>
          {ui("结果列表")}<I.chevronDown size={12} />
        </button>
        {opts.inSelection && <span>{ui("选定范围")}</span>}
        {opts.allSheets && <span>{ui("所有工作表")}</span>}
        <button className="icon-btn" aria-label={ui("关闭查找")} data-tip={ui("关闭")} onClick={onClose}><I.close size={14} /></button>
      </div>
      <div className="find-row">
        <div className={`search-box${invalid ? " invalid" : ""}`}>
          <I.search size={14} />
          <input
            ref={input}
            placeholder={ui("查找内容")}
            aria-label={ui("查找内容")}
            aria-invalid={invalid}
            value={q}
            onChange={(e) => { setQ(e.target.value); reset(); }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                e.preventDefault();
                step(e.shiftKey ? -1 : 1);
              }
            }}
          />
          <span className="find-count" aria-live="polite">{count}</span>
        </div>
        <button className="icon-btn" aria-label={ui("上一个")} data-tip={ui("上一个")} disabled={!matches.length} onClick={() => step(-1)}>
          <I.chevronLeft size={14} style={{ transform: "rotate(90deg)" }} />
        </button>
        <button className="icon-btn" aria-label={ui("下一个")} data-tip={ui("下一个")} disabled={!matches.length} onClick={() => step(1)}>
          <I.chevronDown size={14} />
        </button>
        <button className={`icon-btn${Object.values(opts).some(Boolean) ? " active" : ""}`} aria-label={ui("查找选项")} aria-expanded={!!optsOpen} data-tip={ui("查找选项")} onClick={(e) => setOptsOpen(optsOpen ? null : e.currentTarget)}>
          <I.more size={14} />
        </button>
      </div>
      {mode === "replace" && !ctl.readOnly && (
        <div className="find-row">
          <div className="search-box">
            <input aria-label={ui("替换为")} placeholder={ui("替换为")} value={rep} onChange={(e) => setRep(e.target.value)} onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                e.preventDefault();
                replace(false);
              }
            }} />
          </div>
          <button className="btn mini" aria-label={ui("替换当前项")} disabled={!matches.length || exclude.has(hitKey(matches[index]))} onClick={() => replace(false)}>{ui("替换")}</button>
          <button className="btn mini" disabled={!matches.length} onClick={() => replace(true)}>{exclude.size ? ui("替换所选") : ui("全部替换")}</button>
        </div>
      )}
      {expanded && pattern && matches.length > 0 && <FindResults matches={matches} index={index}
        sources={sources} mode={searchMode} pattern={pattern} go={go} change={change} exclude={exclude} setExclude={setExclude} />}
      {optsOpen && (
        <Popover anchor={optsOpen} onClose={() => setOptsOpen(null)} onEscape={() => input.current?.focus()} placement="bottom-end">
          <div className="find-opts">
            {opt("matchCase", ui("区分大小写"))}
            {opt("whole", ui("单元格完全匹配"))}
            {opt("allSheets", ui("搜索所有工作表"))}
            {opt("inSelection", ui("仅搜索选定范围"))}
            {opt("visibleOnly", ui("仅搜索可见单元格"))}
            {opt("formulas", ui("搜索公式"))}
            {opt("raw", ui("按原始内容查找（含公式）"))}
            {opt("regex", ui("使用正则表达式"))}
          </div>
        </Popover>
      )}
    </div>
  );
}
