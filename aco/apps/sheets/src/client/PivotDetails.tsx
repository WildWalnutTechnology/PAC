import { ui } from "./i18n";
import { useMemo, useState } from "react";
import { EditBudget } from "../shared/editSize.js";
import { parseRange, refName } from "../shared/formula.js";
import { uid } from "../shared/model.js";
import { pivotDetail, pivotFields, pivotValueAt } from "../shared/pivot.js";
import { eachPresent } from "../shared/rows.js";
import * as cmd from "./commands";
import { I } from "./icons";
import { displayValue } from "./layout";
import type { Raw, Sheet, Style, Value } from "./types";
import { Dialog, toast } from "./ui";
import "./pivotDetails.css";

export type DetailTarget = { sheet: string; c: number; r: number };
type Props = {
  ctx: cmd.Ctx;
  target: DetailTarget;
  close: () => void;
  jump: (sheetId: string, col: number, row: number) => void;
};
const pageSize = 24;

function readDetails({ ctl }: cmd.Ctx, target: DetailTarget) {
  const host = ctl.sheet(target.sheet);
  const pivot = host && pivotValueAt(host, target.c, target.r);
  const source = pivot && ctl.sheet(pivot.source.sheet);
  if (!host || !source || source.hidden || ctl.isPublic) return ui("找不到可用的数据源，请检查源工作表");
  const area = parseRange(pivot.source.range);
  if (!ctl.sourceReady(source, area)) return ui("跨表引用或网络数据尚未就绪，请检查数据源");
  try {
    const values = ctl.valuesOf(source.id);
    const ref = refName(target.c, target.r);
    const detail = pivotDetail(host, pivot, source, values, ref);
    const fields = pivotFields(pivot.source, source, values, pivot.locale);
    const result = displayValue(detail.value, host.styles[ref]?.nf).text;
    return { ...detail, source, area, fields, values, ref, result };
  } catch (error) {
    return error instanceof Error ? error.message : ui("无法查看明细");
  }
}

type Data = Exclude<ReturnType<typeof readDetails>, string>;

function cellText(source: Sheet, values: Record<string, Value>, ref: string) {
  return displayValue(values[ref], source.styles[ref]?.nf).text;
}

function matchingRows(data: Data, search: string) {
  const q = search.trim().toLowerCase();
  if (!q) return data.rows;
  const found = new Set<number>();
  const included = new Set(data.rows);
  eachPresent(data.values, data.area, (ref: string, _: number, row: number) => {
    if (included.has(row) && !found.has(row) && cellText(data.source, data.values, ref).toLowerCase().includes(q)) found.add(row);
  });
  return data.rows.filter((r) => found.has(r));
}

function extract(ctx: cmd.Ctx, data: Data, rows: number[]) {
  const { ctl } = ctx;
  if (!cmd.canCopy(ctl) || ctl.readOnly) return;
  const { source, area, values } = data;
  const budget = new EditBudget(ui("明细"));
  const targetRows = new Map(rows.map((row, index) => [row, index + 1]));
  const cells: Record<string, Raw> = {};
  const styles: Record<string, Style> = {};
  for (const field of data.fields) {
    const ref = refName(field.col - area.c0, 0);
    cells[ref] = field.name;
    styles[ref] = { b: true, ...(field.name.startsWith("=") && { quotePrefix: true }) };
    budget.cell(ref, field.name, styles[ref]);
  }
  // 明细是值快照。保留数字格式，公式结果以等号开头时也不得当作新公式。
  eachPresent(values, area, (key: string, col: number, row: number) => {
    const r = targetRows.get(row);
    const value = values[key];
    if (r === undefined || value == null || value === "" || String(value).startsWith("\u0001IMG:")) return;
    const ref = refName(col - area.c0, r);
    const nf = source.styles[key]?.nf;
    const literal = typeof value === "string" && value.startsWith("=");
    if (nf || literal) styles[ref] = { ...(nf && { nf }), ...(literal && { quotePrefix: true }) };
    cells[ref] = value;
    budget.cell(ref, value, styles[ref]);
  });
  const names = new Set(ctl.doc.sheets.map((s) => s.name));
  let name = ui("明细");
  for (let i = 2; names.has(name); i++) name = ui("明细{0}", i);
  const sheet = uid("s");
  const ops = [{ type: "addSheet", id: sheet, name }, { type: "setCells", sheet, cells, styles },
    { type: "freeze", sheet, rows: 1, cols: 0 }];
  if (cmd.dispatch(ctx, ops, { label: ui("提取透视表明细"), requireUnchanged: true })) return sheet;
}

export function PivotDetails({ ctx, target, close, jump }: Props) {
  const [snapshot, setSnapshot] = useState(() => readDetails(ctx, target));
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const [startCol, setStartCol] = useState(0);
  const data = typeof snapshot === "string" ? null : snapshot;
  const { ctl } = ctx;
  const current = () => data && ctx.sheet.id === target.sheet && ctl.sheet(data.source.id) === data.source &&
    ctl.valuesOf(data.source.id) === data.values;
  const rows = useMemo(() => data ? matchingRows(data, search) : [], [data, search]);
  if (!data || !current()) return (
    <Dialog title={ui("透视表明细")} onClose={close} onOk={() => {
      setPage(0);
      setStartCol(0);
      setSnapshot(readDetails(ctx, target));
    }} okText={ui("重新读取")}>
      <div className="dialog-text">{typeof snapshot === "string" ? snapshot : ui("表格已更新，请重新核对明细。")}</div>
    </Dialog>
  );

  const pages = Math.ceil(rows.length / pageSize);
  const fields = data.fields.slice(startCol, startCol + pageSize);
  const info = [data.rowLabels.join(" / "), data.colLabels.join(" / ")].filter(Boolean).join(" · ") || ui("总计");
  const save = () => {
    if (!current()) return toast(ui("表格已更新，请重新核对明细"), "info");
    try {
      const id = extract(ctx, data, rows);
      if (id) jump(id, 0, 0);
    } catch (error) {
      toast(error instanceof Error ? error.message : ui("无法提取明细"), "error");
    }
  };

  return (
    <Dialog width={720} title={ui("透视表明细 · {0}", data.ref)} onClose={close}
      footer={<div className="dialog-foot">
        <button className="btn" onClick={close}>{ui("关闭")}</button>
        {!ctl.readOnly && cmd.canCopy(ctl) &&
          <button className="btn primary" disabled={!rows.length} onClick={save}
            title={ui("仅复制当前查找到的记录和数字格式，保留计算结果")}>{ui("另存为工作表")}</button>}
      </div>}>
      <div className="pivot-detail">
        <div className="detail-summary">
          <strong title={info}>{info}</strong>
          <span title={data.measure}>{data.measure}</span>
          <b>{data.result || "—"}</b>
        </div>
        <div className="detail-tools">
          <div className="search-box">
            <I.search size={14} />
            <input autoFocus aria-label={ui("查找明细")} placeholder={ui("查找明细")} value={search}
              onChange={(e) => { setPage(0); setSearch(e.target.value); }} />
          </div>
          <span aria-live="polite">{search.trim() ? ui("记录数：{0} / {1}", rows.length, data.rows.length) : ui("记录数：{0}", data.rows.length)}</span>
        </div>
        <div className="detail-grid" tabIndex={0}>
          <table aria-label={ui("源数据明细")}>
            <thead><tr><th>{ui("源行")}</th>{fields.map((field) => <th key={field.col} title={field.name}>{field.name}</th>)}</tr></thead>
            <tbody>{rows.slice(page * pageSize, (page + 1) * pageSize).map((r) => (
              <tr key={r}>
                <th scope="row"><button className="link-btn" aria-label={ui("定位到源表第 {0} 行", r + 1)}
                  onClick={() => current() && jump(data.source.id, data.area.c0, r)}>{r + 1}</button></th>
                {fields.map(({ col }) => {
                  const ref = refName(col, r);
                  const text = cellText(data.source, data.values, ref);
                  return <td key={col} title={text} className={typeof data.values[ref] === "number" ? "numeric" : ""}>{text}</td>;
                })}
              </tr>
            ))}</tbody>
          </table>
          {!rows.length && <div className="empty-hint">{data.rows.length ? ui("未找到匹配的记录") : ui("此处没有明细记录")}</div>}
        </div>
        <div className="detail-pages">
          <span title={data.source.name}>{ui("{0} · 点击行号定位", data.source.name)}</span>
          {data.fields.length > pageSize && <>
            <button className="icon-btn" aria-label={ui("前一组列")} disabled={!startCol} onClick={() => setStartCol(startCol - pageSize)}><I.chevronLeft /></button>
            <span>{ui("列 {0}–{1}", startCol + 1, startCol + fields.length)}</span>
            <button className="icon-btn" aria-label={ui("后一组列")} disabled={startCol + pageSize >= data.fields.length} onClick={() => setStartCol(startCol + pageSize)}><I.chevronRight /></button>
          </>}
          {pages > 1 && <>
            <button className="icon-btn" aria-label={ui("上一页明细")} disabled={!page} onClick={() => setPage(page - 1)}><I.chevronLeft /></button>
            <span>{page + 1} / {pages}</span>
            <button className="icon-btn" aria-label={ui("下一页明细")} disabled={page + 1 === pages} onClick={() => setPage(page + 1)}><I.chevronRight /></button>
          </>}
        </div>
      </div>
    </Dialog>
  );
}
