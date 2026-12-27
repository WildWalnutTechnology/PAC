import { ui } from "./i18n";
import { useState } from "react";
import { formatRange, isFormulaCell, refName } from "../shared/formula.js";
import { cellLink, externalLink, localDestination, nameLink } from "../shared/links.js";
import { checkValidation, parseSelectionAddress, validationAt } from "../shared/model.js";
import { namedEntries } from "../shared/namedRanges.js";
import { dispatch, type Ctx } from "./commands";
import { I } from "./icons";
import { selRange } from "./RangeInput";
import { RangePreview } from "./RangePreview";
import type { RangeName, Sheet } from "./types";
import { confirmDialog, Dialog, showDialog, toast } from "./ui";
import { readCellLink } from "./workbookLinks";

type Props = { ctx: Ctx; close: () => void };
type Entry = { sheet: Sheet; item: RangeName };

function linkArea(range: string, sheet: Sheet) {
  const rect = parseSelectionAddress(range, sheet);
  return rect && rect.c1 < sheet.cols && rect.r1 < sheet.rows ? rect : null;
}

function PickTarget({ ctx, sheet, initial, apply, close }: Props & { sheet: Sheet; initial: string; apply: (range: string) => void }) {
  const [range, set] = useState(initial);
  const values = ctx.ctl.valuesOf(sheet.id);
  const rect = linkArea(range, sheet);
  const accept = () => {
    if (!rect) return;
    const current = ctx.ctl.sheet(sheet.id);
    if (current !== sheet || current.hidden) return toast(ui("目标工作表已变化，请重新框选"), "info");
    apply(formatRange(rect));
    close();
  };
  return <Dialog title={ui("链接到「{0}」", sheet.name)} width={720} onOk={accept} okText={ui("使用选区")} okDisabled={!rect} onClose={close}>
    <div className="option-source">
      <div className="import-source-head"><strong>{ui("拖选目标位置")}</strong>
        <input className="input mono" aria-label={ui("链接选区")} value={range} aria-invalid={!rect}
          onChange={(e) => set(e.target.value)} />
      </div>
      <RangePreview sheet={sheet} values={values} reader={ctx.ctl.rulesFor(values)} range={range} change={set} />
    </div>
  </Dialog>;
}

function addressLink(value: string) {
  const raw = value.trim();
  if (!raw || raw.length > 8192) return;
  const match = readCellLink(raw);
  if (match) {
    if (!match.target) return raw;
    return "pac.sheets?" + new URLSearchParams({ target: match.target, ...match.position });
  }
  if (/^(?:pac\.sheets[?#]|[/?#])/i.test(raw)) return;
  return externalLink(/^[a-z][a-z+.-]*:/i.test(raw) ? raw : "https://" + raw);
}

export function LinkPanel({ ctx, close }: Props) {
  const { ctl, sheet, layout } = ctx;
  const { c, r } = ctx.sel.active;
  const ref = refName(c, r);
  const [initial] = useState(() => ({
    text: layout.text(ref), raw: sheet.cells[ref], link: sheet.styles[ref]?.link ?? "",
    protectedText: !!(sheet.styles[ref]?.img || sheet.styles[ref]?.files?.length || (sheet.cells[ref] == null && layout.values[ref] != null)),
  }));
  const [dest] = useState(() => {
    const ref = readCellLink(initial.link);
    const p = ref?.position;
    if (p?.version || p?.view || p?.comment) return null;
    return localDestination(ctl.doc, initial.link);
  });
  const [kind, setKind] = useState<"url" | "sheet" | "cell">(dest ? dest.range ? "cell" : "sheet" : "url");
  const [text, setText] = useState(initial.text);
  const [url, setUrl] = useState(dest ? "" : initial.link);
  const [sheetId, setSheetId] = useState<string>(dest?.sheet.id ?? sheet.id);
  const [range, setRange] = useState<string>(dest?.range ?? "A1");
  const [named, chooseName] = useState<string>(dest && "named" in dest && dest.named ? nameLink(dest.named) : "");
  const visible = ctl.doc.sheets.filter((s) => !s.hidden);
  const titles = new Map(visible.map((s) => [s.id, s.name]));
  const names: Entry[] = kind === "cell" ? namedEntries(visible).filter(({ sheet, item }: Entry) =>
    !item.hidden && (!item.scope || titles.has(item.scope)) && linkArea(item.range, sheet)) : [];
  const entry = names.find(({ item }) => nameLink(item) === named);
  const target = visible.find((s) => s.id === sheetId);
  const replaceText = text !== initial.text && !!text.trim();
  const preserve = (initial.raw != null || initial.protectedText) && !replaceText;
  const formula = isFormulaCell(initial.raw, sheet.styles[ref]);
  const submit = async (link: string | null, label: string) => {
    const contents = !!link && !preserve;
    if (contents) {
      if (initial.protectedText) return toast(ui("此单元格只能修改链接"), "info");
      const rule = validationAt(sheet, c, r)?.rule;
      if (rule?.strict && !checkValidation(rule, label)) return toast(ui("链接文字不符合单元格的数据验证规则"), "error");
      if (initial.raw != null && (formula || typeof initial.raw !== "string") && !await confirmDialog({
        title: ui("替换原有内容"), message: formula ? ui("改写链接文字将把公式替换为文字。要保留公式，请不要改写文字。") : ui("改写链接文字将把原值替换为文字。要保留原值，请不要改写文字。"),
        okText: ui("替换为文字"), danger: true,
      })) return;
    }
    const current = ctl.sheet(sheet.id);
    if (!current || current.cells[ref] !== initial.raw || (current.styles[ref]?.link ?? "") !== initial.link)
      return toast(ui("原单元格已变化，请重新打开链接面板"), "info");
    const refLink = link && readCellLink(link);
    if (refLink && (!refLink.target || refLink.target === ctl.id) && !refLink.position.version &&
        (refLink.position.name || refLink.position.sheet)) {
      const location = localDestination(ctl.doc, link);
      if (!location || location.sheet.hidden) return toast(ui("找不到目标位置或工作表已隐藏"), "error");
      if (location.range && !linkArea(location.range, location.sheet))
        return toast(ui("链接目标超出当前工作表范围"), "error");
    }
    const op = contents
      ? { type: "setCells", sheet: sheet.id, cells: { [ref]: label },
          styles: { [ref]: { link, runs: null, quotePrefix: label.startsWith("=") || null } } }
      : { type: "setStyle", sheet: sheet.id, range: ref, patch: { link } };
    if (dispatch(ctx, [op], { label: link ? ui("设置链接") : ui("删除链接"), requireUnchanged: true })) close();
  };
  const save = () => {
    if (kind === "url") {
      const link = addressLink(url);
      if (!link) return toast(ui("请输入有效的网页、邮件地址或 PAC 表格定位链接"), "error");
      return submit(link, text.trim() || link);
    }
    if (kind === "cell" && named) {
      if (!entry) return toast(ui("命名区域已变化，请重新选择"), "info");
      return submit(named, text.trim() || entry.item.name);
    }
    if (!target) return toast(ui("请先选择目标工作表"), "error");
    const b = kind === "cell" ? parseSelectionAddress(range, target) : null;
    if (kind === "cell" && !b) return toast(ui("请输入正确的单元格范围"), "error");
    const area = b ? formatRange(b) : "";
    return submit(cellLink(target.id, area), text.trim() || target.name + (area ? "!" + area : ""));
  };

  const usingName = kind === "cell" && !!named;
  return <div className="panel-section link-panel">
    <label className="field-label" htmlFor="link-label">{ui("文本 · {0}", ref)}</label>
    <input className="input" id="link-label" aria-label={ui("链接文字")} disabled={initial.protectedText}
      value={text} onChange={(e) => setText(e.target.value)} />
    {(formula || (initial.raw != null && typeof initial.raw !== "string")) &&
      <div className="muted">{replaceText ? ui("保存前需确认替换原有内容") : formula ? ui("保留公式，只添加链接") : ui("保留原值和格式，只添加链接")}</div>}
    <div className="field-label">{ui("链接")}</div>
    <div className="seg small">
      <button className={kind === "url" ? "on" : ""} onClick={() => setKind("url")}>{ui("网页")}</button>
      <button className={kind === "sheet" ? "on" : ""} onClick={() => setKind("sheet")}>{ui("链接到工作表")}</button>
      <button className={kind === "cell" ? "on" : ""} onClick={() => setKind("cell")}>{ui("链接到单元格")}</button>
    </div>
    {kind === "url" && <input className="input" autoFocus aria-label={ui("链接地址")} value={url} placeholder={ui("https:// 或其他表格的定位链接")}
      onChange={(e) => setUrl(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) void save(); }} />}
    {kind === "cell" && (names.length > 0 || named) && <select className="select" aria-label={ui("链接到命名区域")} value={named}
      onChange={(e) => chooseName(e.target.value)}>
      <option value="">{ui("指定单元格或范围")}</option>
      {named && !entry && <option value={named}>{ui("原名称不可用")}</option>}
      {names.map(({ item }) => <option key={nameLink(item)} value={nameLink(item)}>
        {item.name} · {item.scope ? titles.get(item.scope) : ui("工作簿")}
      </option>)}
    </select>}
    {usingName && entry && <div className="muted">{ui("跟随名称定位至 {0}!{1}", entry.sheet.name, entry.item.range)}</div>}
    {kind !== "url" && !usingName && <select className="select" aria-label={ui("链接目标工作表")} value={sheetId}
      onChange={(e) => setSheetId(e.target.value)}>
      {!target && <option value={sheetId}>{ui("原目标不可用")}</option>}
      {visible.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
    </select>}
    {kind === "cell" && !usingName && <div className="range-input" style={{ marginTop: 8 }}>
      <input className="input" value={range} aria-label={ui("目标单元格范围")} onChange={(e) => setRange(e.target.value.toUpperCase())} placeholder={ui("例如 B2:D9")} />
      <button className="icon-btn" aria-label={ui("框选链接位置")} data-tip={ui("框选链接位置")} disabled={!target}
        onClick={() => target && showDialog((dismiss) => <PickTarget sheet={target} initial={range} ctx={ctx} close={dismiss} apply={setRange} />)}>
        <I.gridlines size={14} />
      </button>
      <button className="link-btn" onClick={() => { setSheetId(sheet.id); setRange(selRange(ctx)); }}>{ui("当前选区")}</button>
    </div>}
    <div className="muted" style={{ fontSize: 12, marginTop: 8 }}>
      {ui("要跳到其他表格，可在那张表格中右键「复制选区链接」，再粘贴到「网页」。")}
    </div>
    <div className="panel-foot">
      {initial.link && <button className="btn danger-text" onClick={() => void submit(null, "")}>{ui("删除链接")}</button>}
      <span className="tb-flex" />
      <button className="btn primary" onClick={() => void save()}>{ui("确定")}</button>
    </div>
  </div>;
}
