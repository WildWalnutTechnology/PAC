import { ui } from "./i18n";
import { useEffect, useMemo, useRef, useState } from "react";
import { formatRange, isError, parseRef, refName } from "../shared/formula.js";
import { importRefs, resolveImportRange } from "../shared/imports.js";
import { MAX_COLS, MAX_ROWS } from "../shared/model.js";
import { keepValues } from "./keepValues";
import { dispatch, type Ctx } from "./commands";
import { ImportRangePicker } from "./ImportRangePicker";
import { I } from "./icons";
import type { Raw, Rect } from "./types";
import { confirmDialog, toast } from "./ui";

type SourceRef = { sheet: string; sheetName: string; cell: string; id: string; range: string; direct: boolean };
type Target = { sheet: string; cell: string; before: Raw | undefined; source?: SourceRef };
type Props = { ctx: Ctx; onSelectCell: (id: string, c: number, r: number) => void };

function sourceLink(ref: SourceRef, source: any) {
  if (!source || !/^[a-zA-Z0-9_-]{1,128}$/.test(ref.id)) return;
  const url = new URL(location.href);
  for (const param of ["pac_target", "range", "sheet", "version", "view", "comment"]) url.searchParams.delete(param);
  url.searchParams.set("target", ref.id);
  const src = resolveImportRange(source, ref.range);
  if (src) {
    url.searchParams.set("sheet", src.target.id);
    url.searchParams.set("range", formatRange(src.bounds));
  }
  return url.toString();
}

export function ImportRangePanel({ ctx, onSelectCell }: Props) {
  const { ctl, sheet, sel } = ctx;
  const refs: SourceRef[] = useMemo(() => importRefs(ctl.doc), [ctl.doc.sheets]);
  const active = refName(sel.active.c, sel.active.r);
  const [at, setAt] = useState("");
  const [editing, setEditing] = useState<Target | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const choose = (source?: SourceRef) => {
    const target = source ? ctl.sheet(source.sheet) : sheet;
    if (!target) return;
    try {
      const { col, row } = parseRef(source?.cell ?? (at || active));
      if (col >= MAX_COLS || row >= MAX_ROWS) throw new Error();
      const cell = refName(col, row);
      setEditing({ sheet: target.id, cell, before: target.cells[cell], source });
    } catch {
      toast(ui("请填写有效的起始单元格，例如 A1"), "error");
    }
  };

  const apply = async (call: string, bounds: Rect, sourceId: string) => {
    if (!editing) return;
    const { sheet: id, cell, before, source } = editing;
    const { col, row } = parseRef(cell);
    if (col + bounds.c1 - bounds.c0 >= MAX_COLS || row + bounds.r1 - bounds.r0 >= MAX_ROWS) {
      return toast(ui("引用结果超出工作表边界，请缩小范围"), "error");
    }
    setEditing(null);
    if (!source && before != null && !await confirmDialog({
      title: ui("替换单元格内容"), message: ui("{0} 已有内容，确认替换为跨表引用吗？", cell), okText: ui("替换"),
    })) return;
    const target = ctl.sheet(id);
    if (!target || target.cells[cell] !== before) return toast(ui("目标单元格已变化，请重新选择"), "error");
    if (dispatch(ctx, [{ type: "setCells", sheet: id, cells: { [cell]: "=" + call } }], { label: ui("跨表引用"), requireUnchanged: true })) {
      if (ctl.imports.has(sourceId)) void ctl.loadImports();
      onSelectCell(id, col, row);
      setAt("");
      toast(source ? ui("已更新引用范围") : ui("已新增跨表引用"));
    }
  };

  const refresh = async (ref: SourceRef) => {
    setRefreshing(true);
    try {
      if (!await ctl.loadImports()) return;
      const error = ctl.importError(ref.id);
      if (error) toast(error, "error");
      else if (isError(ctl.valuesOf(ref.sheet)[ref.cell])) toast(ui("未能计算引用结果，请检查范围和目标区域"), "error");
      else toast(ui("已更新数据"));
    } finally {
      setRefreshing(false);
    }
  };

  const disconnect = async (ref: SourceRef) => {
    const target = ctl.sheet(ref.sheet);
    if (!target) return;
    const original = target.cells[ref.cell];
    const dependencies = refs.filter((item) => item.sheet === ref.sheet && item.cell === ref.cell);
    const previous = ctl.imports;
    if (!ref.direct && !await confirmDialog({
      title: ui("转为普通值"), message: ui("{0} 包含嵌套公式。断开后，该公式和其中的全部引用都会转为当前计算结果。", ref.cell), okText: ui("断开引用"),
    })) return;
    if (!mounted.current) return;
    setRefreshing(true);
    try {
      // 即使本机已有结果，也要重新核对源表复制权限和版本，再把值写入目标表。
      if (!await ctl.loadImports() || !mounted.current) return;
      if (ctl.sheet(ref.sheet)?.cells[ref.cell] !== original) return toast(ui("公式已变化，请重新确认"), "error");
      for (const { id } of dependencies) {
        const problem = ctl.importError(id);
        const source = ctl.imports.get(id);
        if (problem || !source) return toast(problem || ui("源表格尚未加载，请稍后再试"), "error");
        if (source.version !== previous.get(id)?.version) return toast(ui("源表格已更新，请核对结果后再断开引用"), "info");
      }
      keepValues(ctx, ref);
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <div className="panel-section">
      {!ctl.readOnly && <>
        <div className="muted">{ui("引用其他表格的数据，源表更新后自动同步。最多支持 5 层嵌套引用。")}</div>
        <div className="field-label">{ui("插入位置")}</div>
        <div className="range-input">
          <input className="input" aria-label={ui("插入位置")} value={at || active}
            onFocus={(e) => e.target.select()} onChange={(e) => setAt(e.target.value.toUpperCase())} />
          <button className="btn primary" onClick={() => choose()}>{ui("新建跨表引用")}</button>
        </div>
      </>}
      <div className="field-label">{ui("已有引用（{0}）", refs.length)}</div>
      {!refs.length && <div className="empty-hint">{ui("还没有跨表引用。也可以在单元格中输入 =IMPORTRANGE( 后选择表格。")}</div>}
      <div className="cf-list">
        {refs.map((ref, index) => {
          const source = ctl.imports.get(ref.id);
          const link = sourceLink(ref, source);
          const { col, row } = parseRef(ref.cell);
          const value = ctl.valuesOf(ref.sheet)[ref.cell];
          const problem = ctl.importError(ref.id) || (!source ? "" : value === "#SPILL!" ? ui("引用区域已有数据，无法展开") : isError(value) ? ui("请检查源工作表和引用范围") : "");
          return (
            <div className="import-ref" key={index}>
              <strong><I.link size={14} />{source?.title ?? ref.id}</strong>
              <div className="muted">{ref.range} → <button className="import-link" onClick={() => onSelectCell(ref.sheet, col, row)}>{ref.sheetName}!{ref.cell}</button></div>
              {problem && <div className="import-error">{problem}</div>}
              <div className="import-actions">
                {link && <a className="import-link" href={link} target="_blank" rel="noopener noreferrer">{ui("访问源表格")}</a>}
                {!ctl.readOnly && <>
                  <button className="import-link" disabled={refreshing} onClick={() => refresh(ref)}>{refreshing ? ui("更新中…") : ui("更新数据")}</button>
                  {ref.direct && <button className="import-link" disabled={refreshing} onClick={() => choose(ref)}>{ui("更新引用范围")}</button>}
                  <button className="import-link" disabled={refreshing || !source || !!problem} onClick={() => disconnect(ref)}>{ui("断开引用")}</button>
                </>}
              </div>
            </div>
          );
        })}
      </div>
      {editing && <ImportRangePicker current={ctl.id} initial={editing.source} onClose={() => setEditing(null)} onPick={apply} />}
    </div>
  );
}
