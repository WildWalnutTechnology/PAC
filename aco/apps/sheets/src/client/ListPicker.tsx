import { ui } from "./i18n";
import { observeListEdges } from "./listEdges";
import { useMemo, useState } from "react";
import { dataBounds, formatRange, quoteSheetName } from "../shared/formula.js";
import { checkListBinding, listCatalog, listSignature, matchList, reuseList } from "../shared/listCatalog.js";
import { validationSource } from "../shared/namedRanges.js";
import { listSourceValues, parseSelectionAddress } from "../shared/model.js";
import { canCopy, type Ctx } from "./commands";
import { formulaNames } from "./formulaNames";
import { RangePreview } from "./RangePreview";
import { Dialog, toast } from "./ui";
import { getVisitor } from "./Mention";
import { ListPreview, PersonalLists, SaveList } from "./PersonalLists";
import type { Rect, Rule, Sheet } from "./types";
import "./listPicker.css";

export type ListRule = Extract<Rule, { kind: "list" }>;
type Entry = { sheet: string; sheetId: string; ruleId: string; range: string; rangeCount: number; rule: ListRule };
type Base = { ctx: Ctx; close: () => void };
const PAGE = 24;

export function ListPicker({ ctx, close, apply }: Base & { apply: (rule: ListRule) => void }) {
  const { ctl } = ctx;
  const read = (sheet: Sheet, bounds: Rect) => ctl.sourceReady(sheet, bounds) ? ctl.valuesOf(sheet.id) : null;
  const [entries] = useState<Entry[]>(() => canCopy(ctl) ? listCatalog(ctl.doc, undefined, read) : []);
  const personal = !ctl.isPublic && !ctl.readOnly && getVisitor()?.kind === "user";
  const [mine, setMine] = useState(personal && !entries.length);
  const [saving, setSaving] = useState<{ rule: ListRule; version: number; sheet: string; ruleId: string }>();
  const [text, search] = useState("");
  const [page, changePage] = useState(0);
  const [active, select] = useState<Entry>();
  const [asValues, copy] = useState(false);
  const results = useMemo(() => entries.filter((e) => matchList(e, text)), [entries, text]);
  const visible = results.slice(page * PAGE, (page + 1) * PAGE);
  const chosen = active && visible.includes(active) ? active : visible[0];
  const reset = (page: number) => {
    changePage(page);
    select(undefined);
    copy(false);
  };
  const chooseRule = (save: boolean) => {
    const sheet = ctl.sheet(chosen?.sheetId);
    if (!chosen || !sheet || !canCopy(ctl)) return toast(ui("原列表不可用，请重新选择"), "info");
    try {
      const rule = reuseList(ctl.doc, sheet, chosen.ruleId, read) as ListRule;
      if (listSignature(rule) !== listSignature({ ...chosen.rule, options: rule.options }) ||
        chosen.rule.options.some((o, i) => rule.options[i]?.value !== o.value || (o.color && rule.options[i]?.color !== o.color)) ||
        chosen.rule.options.length !== rule.options.length) return toast(ui("原列表已变化，请重新打开核对"), "info");
      if (save) {
        if (!personal) return toast(ui("请使用 PAC 用户身份管理个人列表"), "info");
        if (ctl.saveState !== "saved") return toast(ui("请等待工作簿保存后再试"), "info");
        delete rule.source;
        return setSaving({ rule, version: ctl.doc.version, sheet: chosen.sheetId, ruleId: chosen.ruleId });
      }
      if (asValues) delete rule.source;
      else checkListBinding(ctl.doc, ctx.sheet, rule);
      apply(rule);
      close();
    } catch (error) {
      toast(error instanceof Error ? error.message : ui("请检查原列表"), "error");
    }
  };
  const tabs = personal && <div className="seg small list-tabs">
    <button aria-pressed={!mine} className={!mine ? "on" : ""} disabled={!entries.length} onClick={() => setMine(false)}>{ui("当前工作簿")}</button>
    <button aria-pressed={mine} className={mine ? "on" : ""} onClick={() => setMine(true)}>{ui("我的列表")}</button>
  </div>;
  if (personal && saving) return <SaveList action={{ kind: "save", workbook: ctl.id, ...saving }} close={() => setSaving(undefined)} />;
  if (personal && mine) return <PersonalLists tabs={tabs} apply={apply} close={close} />;
  return <Dialog title={ui("复用已有列表")} width={520} onClose={close} onOk={() => chooseRule(false)} okText={ui("使用列表")} okDisabled={!chosen}>
    <div className="list-picker">
      {tabs}
      <input className="input" type="search" value={text} aria-label={ui("搜索已有列表")} autoFocus maxLength={500}
        placeholder={ui("搜索工作表、选项或输入提示")} onChange={(e) => { search(e.target.value); reset(0); }} />
      <div className="list-choices list-edges" ref={observeListEdges} role="radiogroup" aria-label={ui("当前工作簿的下拉列表")} key={text + "/" + page}>
        {!chosen && <div className="muted">{text ? ui("未找到匹配的列表") : ui("暂无可复用的列表")}</div>}
        {visible.map((entry) => {
          const { sheet, range, rangeCount, rule } = entry;
          return <label key={entry.sheetId + "/" + entry.ruleId} className="list-choice">
            <input type="radio" name="list-source" checked={chosen === entry}
              onChange={() => { select(entry); copy(false); }} />
            <span>
              <span className="list-address" title={sheet + "!" + range}>
                <b>{sheet} · {range}</b>
                <small>{rule.multiple ? ui("多选") : ui("单选")} · {ui("选项数：{0}", rule.options.length)}{rangeCount > 1 && " " + ui("· {0} 个范围", rangeCount)}</small>
              </span>
              <ListPreview rule={rule} />
            </span>
          </label>;
        })}
      </div>
      {results.length > PAGE && <div className="list-paging">
        <button className="link-btn" disabled={!page} onClick={() => reset(page - 1)}>{ui("上一页")}</button>
        {page + 1} / {Math.ceil(results.length / PAGE)}
        <button className="link-btn" disabled={(page + 1) * PAGE >= results.length} onClick={() => reset(page + 1)}>{ui("下一页")}</button>
      </div>}
      {personal && chosen && <div className="list-actions">
        <button className="link-btn" onClick={() => chooseRule(true)}>{ui("存为我的列表")}</button>
      </div>}
      {chosen?.rule.source ? <>
        <label className="check-row"><input type="checkbox" checked={!asValues} onChange={(e) => copy(!e.target.checked)} />
          {ui("跟随原数据更新")}
        </label>
        <div className="muted">{asValues ? ui("仅复制当前选项，后续可独立修改。") : ui("选项来自 {0}", chosen.rule.source)}</div>
      </> : chosen && <div className="muted">{ui("复制选项、颜色和验证设置。修改副本不会更改原列表。")}</div>}
    </div>
  </Dialog>;
}

export function OptionSource({ ctx, close, source, apply }: Base & { source: string; apply: (source: string) => void }) {
  const { ctl } = ctx;
  const [sheets] = useState(() => ctl.doc.sheets.filter((s) => !s.hidden));
  const [original] = useState(() => validationSource(ctl.doc, ctx.sheet, source));
  const [hints] = useState(() => formulaNames(ctl.doc.sheets, ctx.sheet.id));
  const [linked, link] = useState(() => original && "named" in original && !original.target.hidden ? original.source : "");
  const [id, choose] = useState<string>(original && !original.target.hidden ? original.target.id : ctx.sheet.id);
  const [range, pick] = useState(() => original?.target.id === id ? formatRange(original.bounds) : "");
  const sheet = sheets.find((s) => s.id === id)!;
  const values = ctl.valuesOf(id);
  const area = range && range !== "全选" ? parseSelectionAddress(range, sheet) : null;
  const manual = (range: string) => {
    link("");
    pick(range);
  };
  const chooseName = (name: string) => {
    const ref = name && validationSource(ctl.doc, ctx.sheet, name);
    if (!name) { link(""); return; }
    if (!ref || ref.target.hidden || !sheets.some((s) => s.id === ref.target.id))
      return toast(ui("名称已变化，请重新选择"), "info");
    choose(ref.target.id);
    pick(formatRange(ref.bounds));
    link(name);
  };
  const change = (id: string) => {
    link("");
    const b = original?.target.id === id ? original.bounds : dataBounds(ctl.valuesOf(id));
    choose(id);
    pick(b ? formatRange(b) : "");
  };
  const confirm = () => {
    const current = ctl.sheet(id);
    if (!current || current.hidden || current.name !== sheet.name || current.rows !== sheet.rows || current.cols !== sheet.cols ||
        ctl.valuesOf(id) !== values) return toast(ui("工作表已变化，请重新选择"), "info");
    if (!area || !ctl.sourceReady(sheet, area)) return toast(ui("请检查数据范围和引用状态"), "error");
    if (!listSourceValues(sheet, values, area).length) return toast(ui("选区没有可用选项"), "info");
    if (linked) {
      const currentRef = validationSource(ctl.doc, ctx.sheet, linked);
      if (!currentRef || currentRef.target.id !== id || formatRange(currentRef.bounds) !== formatRange(area))
        return toast(ui("名称已变化，请重新选择"), "info");
    }
    apply(linked || quoteSheetName(sheet.name) + "!" + range.trim().toUpperCase());
    close();
  };
  return <Dialog title={ui("选择选项来源")} width={720} onClose={close} onOk={confirm} okText={ui("引用选区")} okDisabled={!area}>
    <div className="option-source">
      {(hints.size > 0 || linked) && <select className="select source-names" aria-label={ui("从命名区域选择")}
        value={linked} onChange={(e) => chooseName(e.target.value)}>
        <option value="">{ui("手动选取范围")}</option>
        {linked && !hints.has(linked.toUpperCase()) && <option value={linked}>{linked}</option>}
        {[...hints.values()].map((hint) => <option key={hint.name} value={hint.name}>
          {hint.name} · {hint.category} · {hint.description}
        </option>)}
      </select>}
      <div className="import-source-head">
        <strong>{ui("拖选数据范围")}</strong>
        <select className="select" aria-label={ui("选项来源工作表")} value={id} onChange={(e) => change(e.target.value)}>
          {sheets.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
        <input className="input mono" aria-label={ui("选项区域")} value={range} onChange={(e) => manual(e.target.value)}
          aria-invalid={!!range && !area} placeholder="A2:A20" />
      </div>
      <RangePreview key={id} sheet={sheet} values={values} reader={ctl.rulesFor(values)} range={range} change={manual} reveal={linked} />
      <div className="muted">{linked ? ui("选项跟随名称更新。手动改选范围后，将直接引用选区。") : ui("请选择不含标题的数据。空白和重复值将自动跳过。")}</div>
    </div>
  </Dialog>;
}
