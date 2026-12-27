import { ui, uiLocale } from "./i18n";
// 本地记录只用于核对。不能重放过期的整表快照或绕过当前工作表的编辑限制。
import { useEffect, useMemo, useState } from "react";
import { checkValidation, parseSelectionAddress, validationAt } from "../shared/model.js";
import { isFormulaCell } from "../shared/formula.js";
import type { LocalRecord } from "./pendingStore";
import type { Op, Raw, Sheet, Style } from "./types";
import * as cmd from "./commands";
import { I } from "./icons";
import { confirmDialog, toast } from "./ui";

const labels: Record<string, string> = {
  setCells: ui("编辑单元格"), clear: ui("清除内容"), setStyle: ui("修改格式"), sort: ui("排序"), moveRange: ui("移动选区"),
  moveDimension: ui("移动行列"), insertRows: ui("插入行"), deleteRows: ui("删除行"), insertCols: ui("插入列"), deleteCols: ui("删除列"),
  insertCells: ui("插入单元格"), deleteCells: ui("删除单元格"), dedupe: ui("删除重复项"), validation: ui("设置数据验证"),
  condFormat: ui("设置条件格式"), restoreSheet: ui("还原工作表"), restoreWorkbook: ui("还原工作簿"), restoreRules: ui("还原规则"),
  comment: ui("修改评论"), title: ui("修改标题"), filter: ui("修改筛选"), filterView: ui("修改筛选视图"), protect: ui("修改保护设置"),
  nameRange: ui("命名区域"), addSheet: ui("新增工作表"), deleteSheet: ui("删除工作表"), renameSheet: ui("修改表名"), settings: ui("调整权限"),
  duplicateSheet: ui("复制工作表"), pivot: ui("修改数据透视表"), chart: ui("修改图表"), image: ui("修改图片"), sparkline: ui("修改迷你图"),
};

const PAGE = 12;
type Props = { ctx: cmd.Ctx; onSelect: (sheet: string, c: number, r: number) => void; onHistory: () => void };
const show = (raw?: Raw | null) => raw == null || raw === "" ? ui("（空白）") : String(raw);
const validCell = (key: string, raw: unknown) => /^[A-Z]{1,3}[1-9]\d{0,5}$/.test(key) &&
  (raw === null || typeof raw === "string" || typeof raw === "boolean" || Number.isFinite(raw));
const labelOf = (type?: string) => type && Object.hasOwn(labels, type) ? labels[type] : ui("其他编辑");

function RecordCell({ ctx, onSelect, sheet, op, addr }: Props & { sheet?: Sheet; op: Op; addr: string }) {
  const b = sheet && parseSelectionAddress(addr, sheet);
  const raw = (op.cells as Record<string, Raw | null>)[addr];
  const current = sheet?.cells[addr];
  const style = sheet?.styles[addr];
  const original = (op.styles as Record<string, Style> | undefined)?.[addr];
  const canCalculate = isFormulaCell(raw, original) && style?.nf !== "@";
  const [asFormula, setAsFormula] = useState(false);
  const formula = canCalculate && asFormula;
  const same = (raw ?? null) === (current ?? null) && formula === isFormulaCell(current, style);
  const target = sheet && !sheet.hidden && b && b.r0 === b.r1 && b.c0 === b.c1 && b.r0 < sheet.rows && b.c0 < sheet.cols;
  const accept = async () => {
    if (!target || !sheet || !b || same) return;
    const confirmed = await confirmDialog({
      title: formula ? ui("采用本地公式") : ui("采用本地值"),
      message: <div className="record-confirm">
        <div>{ui("将替换「{0}」{1} 的当前内容，保留当前格式。", sheet.name, addr)}</div>
        <div className="record-value">{show(raw)}</div>
      </div>,
      okText: formula ? ui("写入公式") : ui("确认替换"),
    });
    if (!confirmed) return;
    const latest = ctx.ctl.sheet(sheet.id);
    if (!latest || latest.hidden || latest.name !== sheet.name || latest.cells[addr] !== current || JSON.stringify(latest.styles[addr]) !== JSON.stringify(style) ||
        b.c0 >= latest.cols || b.r0 >= latest.rows) return toast(ui("单元格已变化，请重新核对"), "info");
    const rule = validationAt(latest, b.c0, b.r0)?.rule;
    if (rule?.strict && !formula && !checkValidation(rule, raw)) return toast(ui("本地值不符合当前数据验证要求"), "error");
    if (style?.remind || style?.img || style?.files?.length) return toast(ui("请先检查目标单元格中的提醒、图片或附件"), "info");
    if (latest.merges.some((range) => {
      const m = cmd.parseR(range);
      return m.c0 <= b.c0 && b.c0 <= m.c1 && m.r0 <= b.r0 && b.r0 <= m.r1 && (m.c0 !== b.c0 || m.r0 !== b.r0);
    })) return toast(ui("目标已经合并，请先核对当前表格"), "info");
    const patch: Record<string, unknown> = {};
    if (style?.runs) patch.runs = null;
    if (!formula && typeof raw === "string" && raw.startsWith("=")) patch.quotePrefix = true;
    const styles = Object.keys(patch).length ? { [addr]: patch } : {};
    if (cmd.dispatch(ctx, [{ type: "setCells", sheet: sheet.id, cells: { [addr]: raw }, styles }], {
      requireUnchanged: true, label: ui("采用本地值"),
    })) toast(ui("已写入单元格，可撤销。原记录仍保留在本机"));
  };
  return <section className="record-cell">
    <div className="record-cell-head">
      <button className="link-btn" disabled={!target} onClick={() => target && onSelect(sheet.id, b.c0, b.r0)}>
        {sheet?.name ?? ui("原工作表")} · {addr}
      </button>
      {same && target ? <span className="muted">{ui("内容一致")}</span> :
        <button className="btn mini" disabled={!target || ctx.ctl.readOnly || ctx.ctl.inflightCount() > 0} onClick={accept}>{ui("采用本地值")}</button>}
    </div>
    <dl>
      <dt>{ui("当前")}</dt><dd>{target ? show(current) : ui("原位置不可用")}</dd>
      <dt>{ui("本地")}</dt><dd className="record-value">{show(raw)}</dd>
    </dl>
    {target && canCalculate && <label className="check-row">
      <input type="checkbox" checked={asFormula} onChange={(e) => setAsFormula(e.target.checked)} />
      {ui("作为公式计算")}
    </label>}
  </section>;
}

function RecordDetail(props: Props & { id: string }) {
  const { ctx, id } = props;
  const { ctl } = ctx;
  const [record, setRecord] = useState<LocalRecord | null>();
  const [page, setPage] = useState(0);
  const [query, setQuery] = useState("");
  useEffect(() => {
    let active = true;
    ctl.readLocal(id).then((r) => { if (active) setRecord(r); }, () => { if (active) setRecord(null); });
    return () => { active = false; };
  }, [ctl, id]);
  // 大批量粘贴只保留地址索引，按页渲染两份内容。
  const indexed = useMemo(() => {
    const word = query.trim().toLowerCase();
    let total = 0;
    const groups = (record?.ops ?? []).flatMap((op) => {
      if (!op || typeof op.type !== "string") return [];
      const cells = op.type === "setCells" && op.cells && typeof op.cells === "object" ? op.cells as Record<string, Raw> : {};
      let refs = Object.keys(cells).filter((key) => validCell(key, cells[key]));
      const label = labelOf(op.type);
      if (word && !label.includes(word)) {
        refs = refs.filter((key) => key.toLowerCase().includes(word) || show(cells[key]).toLowerCase().includes(word));
        if (!refs.length) return [];
      }
      const index = total;
      total += refs.length || 1;
      return [{ op, label, index, refs }];
    });
    return { groups, total };
  }, [record, query]);
  if (record === undefined) return <div className="empty-hint">{ui("读取本地记录…")}</div>;
  const remove = async () => {
    const ok = await confirmDialog({ title: ui("删除这条本地记录？"), message: ui("这项操作无法撤销。当前工作簿的内容会保留。"), okText: ui("删除"), danger: true });
    if (ok) await ctl.discardLocal(id).catch(() => toast(ui("未能删除本地记录"), "error"));
  };
  if (!record) return <>
    <div className="empty-hint">{ui("这条记录已移除或暂时无法读取")}</div>
    <button className="link-btn record-remove" onClick={remove}>{ui("删除这条本地记录")}</button>
  </>;
  const pages = Math.ceil(indexed.total / PAGE);
  return <>
    <div className="record-summary">
      <b>{record.label || labelOf(record.ops[0]?.type)}</b>
      <span>{record.reason}</span>
    </div>
    <input className="input" type="search" aria-label={ui("查找本地记录")} placeholder={ui("查找单元格或本地内容")} value={query}
      onChange={(e) => { setQuery(e.target.value); setPage(0); }} />
    <div className="record-results">
      {indexed.groups.map(({ op, index, refs, label }) => {
        if (index >= (page + 1) * PAGE || index + (refs.length || 1) <= page * PAGE) return null;
        const sheet = op.sheet ? ctl.sheet(op.sheet) : undefined;
        if (!refs.length) return <section key={index} className="record-cell">
          <b>{label}</b>
          <div>{[sheet?.name, op.range, op.title, op.name, op.text].filter((v) => typeof v === "string").join(" · ")}</div>
          <div className="muted">{ui("请在当前表格中核对后手动操作。")}</div>
        </section>;
        return refs.slice(Math.max(0, page * PAGE - index), (page + 1) * PAGE - index).map((addr) =>
          <RecordCell {...props} key={index + addr} sheet={sheet} op={op} addr={addr} />);
      })}
      {!indexed.total && <div className="empty-hint">{ui("没有匹配的本地编辑")}</div>}
    </div>
    {pages > 1 && <div className="record-pages">
      <button className="icon-btn" aria-label={ui("上一页")} disabled={page === 0} onClick={() => setPage(page - 1)}><I.chevronLeft /></button>
      {page + 1} / {pages}
      <button className="icon-btn" aria-label={ui("下一页")} disabled={page >= pages - 1} onClick={() => setPage(page + 1)}><I.chevronRight /></button>
    </div>}
    <button className="link-btn record-remove" onClick={remove}>{ui("删除这条本地记录")}</button>
  </>;
}

export function LocalRecordsPanel(props: Props) {
  const { ctl } = props.ctx;
  const [choice, setChoice] = useState("");
  const id = ctl.localRecords.includes(choice) ? choice : ctl.localRecords[0];
  return <div className="panel-section record-panel">
    <button className="link-btn" onClick={props.onHistory}><I.chevronLeft size={14} />{ui("历史记录")}</button>
    {id ? <>
      <p>{ctl.recordBackupFailed ? ui("本机存储失败，离开前请核对这些编辑。") : ctl.recordSaving ? ui("正在备份本地记录，请勿关闭页面。")
        : ui("以下改动未能同步，仅保存在当前浏览器。请核对后逐格采用。")}</p>
      {ctl.canRetryBackup && <button className="btn" onClick={ctl.retryNow}>{ui("重试本机备份")}</button>}
      <select className="select" aria-label={ui("选择本地记录")} value={id} onChange={(e) => setChoice(e.target.value)}>
        {ctl.localRecords.map((key, index) => {
          const time = Number(key.split(":").at(-1)?.split("-")[0]);
          return <option key={key} value={key}>{ctl.localRecords.length - index} · {time ? new Date(time).toLocaleString(uiLocale, { hour12: false }) : ui("旧版记录")}</option>;
        })}
      </select>
      <RecordDetail {...props} id={id} key={id} />
    </> : <div className="empty-hint">{ui("没有需要核对的本地记录")}</div>}
  </div>;
}
