import { ui } from "./i18n";
import { useState } from "react";
import { nameAddress, namedEntries, namePlan, NAME_HINT } from "../shared/namedRanges.js";
import { parseSelectionAddress } from "../shared/addresses.js";
import { RangePreview } from "./RangePreview";
import { dispatch, type Ctx } from "./commands";
import type { RangeName, Sheet } from "./types";
import { Dialog, toast } from "./ui";
import "./nameManager.css";

type Entry = { sheet: Sheet; item: RangeName };

export function NameManager({ ctx, initial, selection, navigate, close }: {
  ctx: Ctx; initial: string; selection: string; navigate: (sheet: Sheet, range: string) => boolean; close: () => void;
}) {
  const { ctl, sheet } = ctx;
  const [origin] = useState(() => ctl.doc.sheets);
  const [version] = useState(() => ctl.doc.version);
  const [visible] = useState(() => origin.filter((s) => !s.hidden));
  const [entries] = useState<Entry[]>(() => namedEntries(origin).filter(({ sheet: target, item }: Entry) =>
    !target.hidden && !item.hidden && (!item.scope || visible.some((s) => s.id === item.scope))));
  const [index, pick] = useState(-1);
  const [name, setName] = useState(initial);
  const [scope, setScope] = useState("");
  const [target, setTarget] = useState(sheet.id);
  const [range, setRange] = useState(selection);
  const [deleting, setDeleting] = useState(false);
  const [preview, showPreview] = useState(false);
  const selected = entries[index];
  const source = visible.find((s) => s.id === target) ?? sheet;
  const address = nameAddress(range, source);
  const values = preview ? ctl.valuesOf(source.id) : null;
  const unchanged = selected?.item.range === address && target === selected.sheet.id;
  const change = (i: number) => {
    const entry = entries[i];
    pick(i);
    setName(entry?.item.name ?? "");
    setScope(entry?.item.scope ?? "");
    setTarget(entry?.sheet.id ?? sheet.id);
    setRange(entry?.item.range ?? selection);
    setDeleting(false);
    showPreview(false);
  };
  const op = { type: "nameRange", action: deleting ? "remove" : selected ? "update" : "add",
    sheet: deleting ? selected.sheet.id : source.id, name, range, scope: scope || undefined };
  const { error } = namePlan(origin, deleting ? selected.sheet : source, op);
  const fresh = () => {
    if (version !== ctl.doc.version || origin !== ctl.doc.sheets) {
      toast(ui("工作簿已变化，请重新打开名称管理核对"), "info");
      return false;
    }
    return true;
  };
  const save = () => {
    if (error || !fresh()) return;
    if (dispatch(ctx, [op], { label: deleting ? ui("删除名称") : selected ? ui("修改命名区域") : ui("新建命名区域"), requireUnchanged: true })) close();
  };
  const labelFor = (item: RangeName) => visible.find((s) => s.id === item.scope)?.name ?? ui("工作簿");
  return <Dialog title={ui("名称管理")} width={preview ? 720 : 500} onClose={close} onOk={save}
    okText={deleting ? ui("确认删除") : selected ? ui("保存更改") : ui("创建名称")}
    danger={deleting} okDisabled={!!error || (!deleting && unchanged)}>
    <div className="names-form">
      {entries.length > 0 && <div className="names-field">
        <label htmlFor="range-name-choose">{ui("已有名称")}</label>
        <select className="select" id="range-name-choose" value={index} onChange={(e) => change(Number(e.target.value))}>
          <option value={-1}>{ui("新建命名区域")}</option>
          {entries.map(({ sheet: target, item }, i) => <option key={i} value={i}>
            {item.name} · {labelFor(item)} · {target.name}!{item.range}
          </option>)}
        </select>
      </div>}
      {deleting ? <>
        <div className="dialog-text">{ui("删除「{0}」后单元格内容会保留。引用此名称的公式可能报错或改用同名的工作簿区域。", name)}</div>
        <button className="link-btn" onClick={() => setDeleting(false)}>{ui("返回编辑")}</button>
      </> : <>
        <div className="names-field">
          <label htmlFor="range-name-value">{ui("名称")}</label>
          <input className="input" id="range-name-value" value={name} autoFocus={!selected} maxLength={255}
            placeholder={ui("例如 季度销量")} disabled={!!selected} autoComplete="off" onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="names-field">
          <label htmlFor="range-name-scope">{ui("作用域")}</label>
          <select className="select" id="range-name-scope" disabled={!!selected} value={scope} onChange={(e) => setScope(e.target.value)}>
            <option value="">{ui("工作簿")}</option>
            {visible.map((s) => <option key={s.id} value={s.id}>{ui("仅 {0}", s.name)}</option>)}
          </select>
        </div>
        <div className="names-field">
          <label htmlFor="range-name-source">{ui("引用工作表")}</label>
          <select className="select" id="range-name-source" value={target} onChange={(e) => { setTarget(e.target.value); showPreview(true); }}>
            {visible.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </div>
        <div className="names-field">
          <label htmlFor="range-name-area">{ui("引用区域")}</label>
          <input className="input mono" id="range-name-area" value={range} aria-invalid={!address}
            onChange={(e) => setRange(e.target.value)} placeholder="B2:B10" />
          <button className="link-btn" onClick={() => showPreview(!preview)}>{preview ? ui("收起") : ui("框选")}</button>
        </div>
        {preview && values && <RangePreview key={source.id} sheet={source} values={values} reader={ctl.rulesFor(values)}
          range={range} change={setRange} />}
        {error && name.trim() ? <div className="field-error" role="alert">{error}</div> :
          <div className="muted">{scope ? ui("此工作表内的公式优先使用局部名称。同名的工作簿定义仍可在其他表使用。") : name.trim() ?
            ui("可在公式中输入 =SUM({0})，也可在名称框中输入名称定位。", name.trim()) : ui(NAME_HINT)}</div>}
        {selected && <div className="names-actions">
          <button className="link-btn" disabled={!parseSelectionAddress(selected.item.range, selected.sheet)}
            onClick={() => { if (fresh() && navigate(selected.sheet, selected.item.range)) close(); }}>{ui("定位已保存区域")}</button>
          <button className="link-btn danger-text" onClick={() => { showPreview(false); setDeleting(true); }}>{ui("删除名称")}</button>
        </div>}
      </>}
    </div>
  </Dialog>;
}
