import { ui, uiLocale, sheetError } from "./i18n";
import { observeListEdges } from "./listEdges";
import { useEffect, useMemo, useRef, useState } from "react";
import { revisionComparison, revisionEdit, revisionReader } from "../shared/revisionRecovery.js";
import { getVisitor } from "./Mention";
import { conflict, type RevisionData } from "./restoreRevision";
import type { Sheet } from "./types";
import { Dialog, toast } from "./ui";
import type { WorkbookController } from "./workbook";
import { verifyVersion } from "./versions";

type Props = {
  ctl: WorkbookController; data: RevisionData; expected: number;
  focus?: { sheetId: string; ref: string }; cancel: () => void; done: () => void;
};
type Plan = ReturnType<ReturnType<typeof revisionComparison>>;
const PAGE = 24;

function show(raw: unknown, formula: boolean) {
  if (raw == null) return ui("空白");
  if (typeof raw === "boolean") return raw ? "TRUE" : "FALSE";
  if (typeof raw === "string" && !formula && raw.startsWith("=")) return ui("文本 {0}", raw);
  return String(raw);
}

export function RevisionRecovery({ ctl, data, expected, focus, cancel, done }: Props) {
  const [current] = useState(ctl.base);
  const sources = useMemo(() => data.sheets.filter((s) => !s.hidden &&
    current.sheets.some((live) => live.id === s.id && !live.hidden)), [data, current]);
  const [sheetId, choose] = useState(() => sources.find((s) => s.id === focus?.sheetId)?.id ?? sources[0]?.id);
  const historical = sources.find((s) => s.id === sheetId);
  const sheet = current.sheets.find((s) => s.id === sheetId);
  const [range, setRange] = useState(focus?.sheetId === sheetId ? focus?.ref ?? "A1" : "A1");
  const [formulas, setFormulas] = useState(false);
  const [blanks, clearBlanks] = useState(false);
  const [excluded, exclude] = useState<Set<string>>(new Set());
  const [index, setIndex] = useState(0);
  const [error, setError] = useState("");
  const [checkError, setCheckError] = useState("");
  const [checking, setChecking] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const historicalValues = useMemo(() => revisionReader(data.sheets), [data]);
  const guard = () => ctl.base.version !== expected ? conflict :
    ctl.readOnly || ctl.saveState !== "saved" ? ui("请先返回编辑，等待当前改动保存完成") : "";
  const blocked = guard();
  const compare = () => {
    if (!historical || !sheet) return;
    const read = (source: Sheet) => {
      const values = ctl.valuesOf(source.id);
      return { values, spills: ctl.spillsFor(values), reader: ctl.rulesFor(values) };
    };
    return revisionComparison(current, historical, getVisitor(), read, historicalValues);
  };
  const inspect = useMemo(compare, [current, historical, historicalValues, sheet, ctl]);
  const preview = useMemo((): { plan?: Plan; error?: string } => {
    if (!inspect) return { error: ui("没有在两个版本中都可见的工作表") };
    try { return { plan: inspect(range, { formulas, blanks }) }; }
    catch (e) { return { error: e instanceof Error ? sheetError(e.message) : ui("无法读取该范围") }; }
  }, [range, formulas, blanks, inspect]);
  const { plan } = preview;
  const items = plan?.entries ?? [];
  const available = items.filter((v) => !v.reason);
  const count = available.filter((v) => !excluded.has(v.ref)).length;
  const skipped = items.length - available.length;
  const pages = Math.ceil(items.length / PAGE);
  const page = Math.max(0, Math.min(index, pages - 1));
  const reset = () => { setIndex(0); setError(""); setCheckError(""); };
  const inputRange = (value: string) => { setRange(value); exclude(new Set()); reset(); };

  const submit = async () => {
    if (guard()) return setError(guard());
    if (!plan || !count || request.current) return;
    try {
      if (data.saved) {
        const controller = new AbortController();
        request.current = controller;
        setCheckError("");
        setChecking(true);
        try {
          await verifyVersion(ctl.id, data.saved, AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]));
        } catch {
          if (!controller.signal.aborted) setCheckError(ui("无法核对已保存版本，请重试。若已改名或删除，请取消后重新选择。"));
          return;
        }
        if (controller.signal.aborted) return;
        if (guard()) return setError(guard());
      }
      const fresh = compare()?.(range, { formulas, blanks });
      // 筛选条件或引用数据可在工作簿版本不变时刷新。提交前再确认一次实际写入集合。
      if (!fresh || JSON.stringify(fresh) !== JSON.stringify(plan))
        return setError(ui("范围内容或编辑权限已变化，请重新打开核对"));
      const op = revisionEdit(fresh, excluded);
      if (!op) return;
      ctl.dispatch([op], { sheetId, label: ui("按范围还原内容"), requireUnchanged: true });
      done();
      toast(ui("已提交 {0} 格的还原，可撤销", count), "ok");
    } catch (e) {
      if (!request.current?.signal.aborted) setError(e instanceof Error ? sheetError(e.message) : ui("还原失败，请重新核对"));
    } finally {
      request.current = null;
      setChecking(false);
    }
  };
  return <Dialog title={ui("按范围还原内容")} width={650} onClose={() => {
    request.current?.abort();
    cancel();
  }} onOk={submit}
    okDisabled={!count || !!blocked || !!error || checking} okText={checking ? ui("正在核对…") : count ? ui("还原 {0} 格", count.toLocaleString(uiLocale)) : ui("还原内容")}>
    <div className="revision-recovery" inert={checking}>
      <div className="muted">{ui("按{0}的相同地址还原。行列移动后请核对位置。保留当前格式、评论和验证规则。", data.saved ? ui("「{0}」", data.saved.name) : ui("版本 {0}", data.version))}</div>
      <div className="recovery-target">
        <select className="select" aria-label={ui("还原工作表")} value={sheetId}
          onChange={(e) => { choose(e.target.value); inputRange("A1"); }}>
          {sources.map((s) => {
            const name = current.sheets.find((live) => live.id === s.id)?.name;
            return <option key={s.id} value={s.id}>{s.name === name ? name : s.name + " → " + name}</option>;
          })}
        </select>
        <input className="input mono" aria-label={ui("还原范围")} autoFocus data-local-enter value={range}
          aria-invalid={!!preview.error} placeholder={ui("例如 B2:F20")} onChange={(e) => inputRange(e.target.value)} />
      </div>
      <div className="recovery-options">
        <label><input type="checkbox" checked={blanks} onChange={(e) => { clearBlanks(e.target.checked); reset(); }} />{ui("历史为空白时清空")}</label>
        <label><input type="checkbox" checked={formulas} onChange={(e) => { setFormulas(e.target.checked); reset(); }} />{ui("包含公式")}</label>
      </div>
      {formulas && <div className="muted">{ui("公式会按当前数据重新计算。请确认引用的区域和名称仍然有效。")}</div>}
      {checkError && !blocked && <div role="alert">{checkError}</div>}
      {blocked || preview.error || error ? <div role="alert">{blocked || preview.error || error}</div> :
      !items.length ? <div className="muted" role="status">{ui("该范围内没有内容差异")}</div> : <>
        <div className="recovery-summary">
          <span role="status">{ui("已选单元格：{0} / {1}", count, available.length)}{skipped > 0 && " · " + ui("跳过的单元格：{0}", skipped)}</span>
          {available.length > 0 && <button className="link-btn" onClick={() => {
            exclude(count === available.length ? new Set(available.map((v) => v.ref)) : new Set());
          }}>{count === available.length ? ui("取消全选") : ui("全选可还原项")}</button>}
        </div>
        <div className="recovery-head"><span>{ui("位置")}</span><span>{ui("当前内容")}</span><span>{ui("还原为")}</span></div>
        <div className="recovery-list list-edges" ref={observeListEdges} key={page + "/" + range} role="group" aria-label={ui("还原差异")}>
          {items.slice(page * PAGE, (page + 1) * PAGE).map((item) => {
            const left = show(item.before, item.fromFormula), right = show(item.after, item.toFormula);
            return <label key={item.ref} className="recovery-item">
              <span><input type="checkbox" aria-label={ui("还原 {0}", item.ref)} disabled={!!item.reason}
                checked={!item.reason && !excluded.has(item.ref)} onChange={(e) => {
                  const next = new Set(excluded);
                  if (e.target.checked) next.delete(item.ref);
                  else next.add(item.ref);
                  exclude(next);
                }} />{item.ref}</span>
              <span title={left}>{left}</span><span title={right}>{right}</span>
              {item.reason && <small>{ui("跳过 · {0}", ui(item.reason))}</small>}
            </label>;
          })}
        </div>
        {pages > 1 && <div className="recovery-summary">
          <button className="link-btn" disabled={!page} onClick={() => setIndex(page - 1)}>{ui("上一页")}</button>
          {page + 1} / {pages}
          <button className="link-btn" disabled={page + 1 >= pages} onClick={() => setIndex(page + 1)}>{ui("下一页")}</button>
        </div>}
      </>}
    </div>
  </Dialog>;
}
