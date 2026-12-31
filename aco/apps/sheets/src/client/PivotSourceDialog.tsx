import { ui, sheetError } from "./i18n";
import { useMemo, useState } from "react";
import { dataBounds, formatRange, indexToCol, refName } from "../shared/formula.js";
import { intersects, parseSelectionAddress } from "../shared/model.js";
import { pivotFields } from "../shared/pivot.js";
import * as cmd from "./commands";
import { updatePivot } from "./pivotActions";
import { matchPivotSource, pivotInputs, suggestFields, type Mapping } from "./pivotSource";
import { RangePreview } from "./RangePreview";
import type { Pivot, Rect, Sheet } from "./types";
import { Dialog, toast } from "./ui";

type Props = { ctx: cmd.Ctx; pivot: Pivot; close: () => void };
const PAGE = 5;

function initialRange(ctx: cmd.Ctx, pivot: Pivot, sheet?: Sheet) {
  if (!sheet || sheet.id === pivot.source.sheet) return pivot.source.range;
  return usedRange(ctx, sheet);
}

function usedRange(ctx: cmd.Ctx, sheet: Sheet) {
  const bounds = dataBounds(ctx.ctl.valuesOf(sheet.id));
  return bounds && bounds.r1 > bounds.r0 ? formatRange(bounds) : "";
}

export function PivotDialog({ ctx, source, close, onDone }: {
  ctx: cmd.Ctx; source: Rect; close: () => void; onDone: (sheetId: string, id?: string) => void;
}) {
  const sheets = ctx.ctl.doc.sheets.filter((s) => !s.pivot && !s.hidden);
  const initial = sheets.find((s) => s.id === ctx.sheet.id) ?? sheets[0];
  const [origin, setOrigin] = useState(initial.id);
  const [range, setRange] = useState(() => initial.id === ctx.sheet.id ? formatRange(source) : usedRange(ctx, initial));
  const [existing, setExisting] = useState(false);
  const [target, setTarget] = useState(initial.id);
  const [at, setAt] = useState(refName(source.c1 + 2, source.r0));
  const [preview, setPreview] = useState<"origin" | "target" | null>(null);
  const sheet = ctx.ctl.displaySheet(preview === "target" ? target : origin);
  const values = preview && sheet && ctx.ctl.valuesOf(sheet.id);
  const chooseOrigin = (id: string) => {
    const sourceSheet = sheets.find((s) => s.id === id);
    if (!sourceSheet) return;
    setOrigin(id);
    setRange(id === ctx.sheet.id ? formatRange(source) : usedRange(ctx, sourceSheet));
    setPreview("origin");
  };
  const accept = () => {
    const src = ctx.ctl.sheet(origin);
    if (!src || src.hidden || src.pivot) return toast(ui("数据源工作表不可用，请重新选择"), "error");
    const b = parseSelectionAddress(range, src);
    if (!b || range.trim() === "全选") return toast(ui("请输入正确的数据源范围"), "error");
    if (b.r1 <= b.r0) return toast(ui("数据源至少需要标题行和一行数据"), "error");
    if (!ctx.ctl.sourceReady(src, b)) return toast(ui("跨表引用或网络数据尚未就绪，请检查引用状态"), "info");
    if (existing) {
      const t = ctx.ctl.sheet(target);
      if (!t || t.hidden || t.pivot) return toast(ui("目标工作表不可用，请更换放置位置"), "error");
      if (!/^\$?[A-Z]{1,3}\$?[1-9]\d{0,5}$/.test(at.trim()) || !parseSelectionAddress(at, t)) return toast(ui("请输入一个有效的起始单元格"), "error");
    }
    cmd.insertPivot(ctx, { sheet: origin, range: formatRange(b) }, existing ? { sheet: target, at: at.trim().replaceAll("$", "") } : null,
      (sid, id) => { close(); onDone(sid, id); });
  };
  const choices = sheets.map((s) => <option key={s.id} value={s.id}>{s.name}</option>);
  return (
    <Dialog title={ui("创建数据透视表")} width={preview ? 760 : 440} onClose={close} okText={ui("创建")} onOk={accept}>
      <div className="pivot-create">
        <div className="field-label">{ui("数据源")}</div>
        <div className="pivot-target">
          <select className="select" aria-label={ui("数据源工作表")} value={origin} onChange={(e) => chooseOrigin(e.target.value)}>{choices}</select>
          <input className="input mono" aria-label={ui("透视表数据源")} value={range} onChange={(e) => setRange(e.target.value.toUpperCase())} />
          <button className="link-btn" aria-label={ui("框选数据源")} aria-pressed={preview === "origin"}
            onClick={() => setPreview(preview === "origin" ? null : "origin")}>{preview === "origin" ? ui("收起") : ui("框选")}</button>
        </div>
        <div className="field-label">{ui("放置位置")}</div>
        <div className="row-gap">
          <label className="check-row">
            <input type="radio" checked={!existing} onChange={() => { setExisting(false); if (preview === "target") setPreview(null); }} />
            <span>{ui("新工作表")}</span>
          </label>
          <label className="check-row">
            <input type="radio" checked={existing} onChange={() => setExisting(true)} />
            <span>{ui("现有工作表")}</span>
          </label>
        </div>
        {existing && <div className="pivot-target">
          <select className="select" aria-label={ui("目标工作表")} value={target} onChange={(e) => setTarget(e.target.value)}>{choices}</select>
          <input className="input mono" aria-label={ui("起始单元格")} value={at} onChange={(e) => setAt(e.target.value.toUpperCase())} />
          <button className="link-btn" aria-label={ui("选择起始单元格")} aria-pressed={preview === "target"}
            onClick={() => setPreview(preview === "target" ? null : "target")}>{preview === "target" ? ui("收起") : ui("点选")}</button>
        </div>}
        {preview && sheet && values && <>
          <div className="field-label">{preview === "target" ? ui("点击放置透视表的起始单元格") : ui("拖选包含标题行的数据范围")}</div>
          <RangePreview key={preview + sheet.id} sheet={sheet} values={values} reader={ctx.ctl.rulesFor(values)}
            range={preview === "target" ? at : range}
            change={(value) => preview === "target" ? setAt(value.split(":")[0]) : setRange(value)} />
        </>}
      </div>
    </Dialog>
  );
}

export function PivotSourceDialog({ ctx, pivot, close }: Props) {
  const { ctl } = ctx;
  const sheets = ctl.doc.sheets.filter((s) => !s.hidden && !s.pivot);
  const prior = ctl.sheet(pivot.source.sheet);
  const first = sheets.find((s) => s.id === prior?.id) ?? sheets.find((s) => s.id !== ctx.sheet.id) ?? sheets[0];
  const [sheetId, setSheet] = useState(first?.id);
  const [range, setRange] = useState(() => initialRange(ctx, pivot, first));
  const [page, setPage] = useState(0);
  const [manual, setManual] = useState<Mapping>({});
  const sheet = sheets.find((s) => s.id === sheetId);
  const values = sheet && ctl.valuesOf(sheet.id);
  const original = useMemo(() => prior ? pivotFields(pivot.source, prior, ctl.valuesOf(prior.id), pivot.locale) : [], [prior, ctl, pivot]);
  const inputs = useMemo(() => pivotInputs(pivot, original), [pivot, original]);
  const area = sheet && range.trim() !== "全选" && parseSelectionAddress(range, sheet);
  const address = area ? formatRange(area) : "";
  const fields = useMemo(() => sheet && address ? pivotFields({ sheet: sheet.id, range: address }, sheet, values, pivot.locale) : [],
    [sheet, values, address, pivot.locale]);
  const mapping = { ...suggestFields(pivot, inputs, fields, false), ...manual };
  const pick = (value: string) => {
    setRange(value.toUpperCase());
    setManual({});
    setPage(0);
  };
  const change = (id: string) => {
    setSheet(id);
    pick(initialRange(ctx, pivot, sheets.find((s) => s.id === id)));
  };
  const pages = Math.ceil(inputs.length / PAGE);
  let error = !sheet ? ui("请先新建一张可用的数据源工作表") : !area || area.r1 === area.r0 ? ui("请拖选或输入包含标题行和数据行的范围")
    : sheet.id === ctx.sheet.id && pivot.out && intersects(cmd.parseR(pivot.out), area) ? ui("数据范围不能包含当前透视表")
    : !ctl.sourceReady(sheet, area) ? ui("跨表引用或网络数据尚未就绪") : "";
  let next: Pivot | undefined;
  if (!error && sheet && area) {
    try {
      next = matchPivotSource(pivot, inputs, fields, mapping, sheet.id, area);
    } catch (e) {
      error = e instanceof Error ? sheetError(e.message) : ui("请检查字段匹配");
    }
  }
  const submit = () => {
    if (next && updatePivot(ctx, next, fields.map((f) => f.name))) close();
  };

  return (
    <Dialog title={ui("更换透视表数据源")} width={820} onClose={close} onOk={submit} okDisabled={!next} okText={ui("应用数据源")}>
      <div className="pivot-source-picker">
        <div className="import-source-head">
          <strong>{ui("拖选数据范围")}</strong>
          <select className="select" aria-label={ui("数据源工作表")} value={sheetId} onChange={(e) => change(e.target.value)}>
            {sheets.map((s) => <option value={s.id} key={s.id}>{s.name}</option>)}
          </select>
          <input className="input mono" aria-label={ui("新数据范围")} value={range} onChange={(e) => pick(e.target.value)}
            aria-invalid={!area || area.r1 === area.r0} placeholder="A1:D20" />
        </div>
        {sheet && values && <RangePreview key={sheet.id} sheet={sheet} values={values} reader={ctl.rulesFor(values)}
          range={range} change={pick} />}
        {inputs.length > 0 && (
          <>
            <div className="pivot-mapping-tools">
              <strong>{ui("匹配字段")}</strong>
              <button className="link-btn" disabled={!fields.length} onClick={() => setManual(suggestFields(pivot, inputs, fields, true))}>{ui("按原列顺序匹配")}</button>
              <button className="link-btn" disabled={!Object.keys(manual).length} onClick={() => setManual({})}>{ui("按列名匹配")}</button>
            </div>
            <div className="pivot-mappings">
              {inputs.slice(page * PAGE, (page + 1) * PAGE).map(({ key, label }) => (
                <label key={key}>
                  <span title={label}>{label}</span><span aria-hidden="true">→</span>
                  <select className="select" aria-label={ui("{0} 对应的新列", label)} value={mapping[key] ?? ""}
                    onChange={(e) => setManual({ ...manual, [key]: e.target.value === "" ? undefined : Number(e.target.value) })}>
                    <option value="">{ui("选择对应列")}</option>
                    {fields.map((f) => <option key={f.col} value={f.col}>{indexToCol(f.col)} · {f.name}</option>)}
                  </select>
                </label>
              ))}
            </div>
            {pages > 1 && <div className="pivot-mapping-pages">
              <button className="link-btn" disabled={!page} onClick={() => setPage(page - 1)}>{ui("上一页")}</button>
              <span>{page + 1} / {pages}</span>
              <button className="link-btn" disabled={page + 1 >= pages} onClick={() => setPage(page + 1)}>{ui("下一页")}</button>
            </div>}
          </>
        )}
        {error ? <div className="field-error" role="alert">{error}</div> :
          <div className="muted">{ui("请核对列名和顺序。应用后按新数据重新汇总，保留已有分组、筛选和计算字段。")}</div>}
      </div>
    </Dialog>
  );
}
