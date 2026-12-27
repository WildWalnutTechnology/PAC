import { ui } from "./i18n";
// 跨表引用只读取本机可访问的 PAC 表格。选择时使用真正的网格和行列坐标，不启动源表的编辑会话。
import { useEffect, useRef, useState } from "react";
import { evaluateWorkbook, quoteSheetName } from "../shared/formula.js";
import { importId, MAX_IMPORT_CELLS, prepareImports, resolveImportRange } from "../shared/imports.js";
import { parseSelectionAddress } from "../shared/model.js";
import { namedEntries } from "../shared/namedRanges.js";
import { HttpError, request } from "./api";
import { validId } from "./navigation";
import { RangePreview } from "./RangePreview";
import { I } from "./icons";
import type { Rect, Summary, Value, Workbook } from "./types";
import { Dialog, relativeTime } from "./ui";
import { loadImportSource, type RuleEvaluator } from "./workbook";

type Source = { book: Workbook; names: { key: string; label: string }[]; values: Record<string, Record<string, Value>>; reader?: RuleEvaluator };
type Initial = { id: string; range: string };
type Props = { current: string; initial?: Initial; onClose: () => void; onPick: (call: string, bounds: Rect, sourceId: string) => void };

async function loadPreview(book: Workbook, signal: AbortSignal): Promise<Source> {
  const load = (key: string) => loadImportSource(key, signal);
  const opts = await prepareImports(book, load);
  signal.throwIfAborted();
  let reader: RuleEvaluator | undefined;
  const needsRules = book.sheets.some((s) => s.condFormats.some((f) => f.rule?.kind === "formula"));
  const onRules = needsRules ? (test: RuleEvaluator) => { reader = test; } : undefined;
  const { values, spills } = evaluateWorkbook(book.sheets, { ...opts, onRules });
  for (const s of book.sheets) values[s.name] = { ...spills[s.name], ...values[s.name] };
  const visible = new Map(book.sheets.filter((s) => !s.hidden).map((s) => [s.id, s.name]));
  const names = [];
  for (const { sheet, item } of namedEntries(book.sheets)) {
    const owner = item.scope && visible.get(item.scope);
    if (!visible.has(sheet.id) || item.hidden || (item.scope && !owner) || !parseSelectionAddress(item.range, sheet)) continue;
    const key = owner ? quoteSheetName(owner) + "!" + item.name : item.name;
    const scope = owner ? ui("工作表「{0}」", owner) : ui("工作簿");
    const area = owner === sheet.name ? item.range : sheet.name + "!" + item.range;
    names.push({ key, label: item.name + " · " + scope + " · " + area });
  }
  return { book, values, reader, names };
}

function ChooseBook({ current, onChoose }: { current: string; onChoose: (id: string) => void }) {
  const [items, setItems] = useState<Summary[] | null>(null);
  const [q, setQ] = useState("");
  const [index, setIndex] = useState(0);
  const [pending, setPending] = useState(false);
  const [status, setStatus] = useState(ui("正在加载表格…"));
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const controller = new AbortController();
    request<{ workbooks: Summary[] }>("api/workbooks", { signal: controller.signal }).then(
      ({ workbooks }) => {
        if (controller.signal.aborted) return;
        setItems(workbooks.filter((b) => b.id !== current && !b.deletedAt));
        setStatus("");
      },
      () => {
        if (controller.signal.aborted) return;
        setItems([]);
        setStatus(ui("未能读取表格列表，请稍后重试"));
      },
    );
    return () => controller.abort();
  }, [current]);
  const term = q.trim().toLowerCase();
  const id = importId(q);
  // 只取链接里的 ID，由本机的 /source 核对访问和复制权限。绝不请求粘贴的网址。
  const linkedId = id !== q.trim() && validId(id) ? id : "";
  const matches = (items ?? []).filter((item) => item.id === id || (!linkedId && item.title.toLowerCase().includes(term)));
  const active = Math.min(index, matches.length - 1);
  const selected = matches[active]?.id;
  useEffect(() => {
    if (!pending || !items) return;
    setPending(false);
    if (selected) onChoose(selected);
  }, [pending, items, selected, onChoose]);
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [active]);
  return (
    <div className="import-books">
      <label className="search-box">
        <I.search size={15} />
        <input autoFocus value={q} aria-label={ui("搜索表格")} placeholder={ui("搜索表格名称或粘贴表格链接")}
          role="combobox" aria-expanded aria-controls="import-list" aria-autocomplete="list"
          aria-activedescendant={active >= 0 ? `import-item-${active}` : undefined}
          onChange={(e) => { setPending(false); setQ(e.target.value); setIndex(0); }}
          onBlur={() => setPending(false)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Enter") {
              e.preventDefault();
              if (linkedId || selected) onChoose(linkedId || selected);
              else if (term && !items) setPending(true);
              return;
            }
            if (!matches.length) return;
            if (e.key === "ArrowUp" || e.key === "ArrowDown") {
              e.preventDefault();
              setIndex((active + (e.key === "ArrowUp" ? -1 : 1) + matches.length) % matches.length);
            }
          }} />
      </label>
      <div className="import-caption">{term ? ui("搜索结果") : ui("最近使用")}</div>
      <div className="import-list" id="import-list" ref={list} role="listbox" aria-label={ui("可引用的表格")}>
        {matches.map((item, i) => (
          <button key={item.id} role="option" id={`import-item-${i}`} aria-selected={active === i}
            onClick={() => onChoose(item.id)} title={item.title}>
            <span className="import-book-icon"><I.template size={16} /></span>
            <span>{item.title}</span>
            <span>{relativeTime(item.updatedAt)}</span>
          </button>
        ))}
        {!matches.length && <div className="empty-hint">{status || (term ? ui("未找到匹配的表格") : ui("还没有其他可引用的表格"))}</div>}
      </div>
    </div>
  );
}

export function ImportRangePicker({ current, initial, onClose, onPick }: Props) {
  const [id, setId] = useState(initial?.id ?? "");
  const [source, setSource] = useState<Source | null>(null);
  const [sheetId, setSheetId] = useState("");
  const [range, setRange] = useState("A1");
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [linked, setLinked] = useState("");
  const [notice, setNotice] = useState("");
  const [checking, setChecking] = useState(false);
  const checkingSource = useRef<AbortController | null>(null);

  const show = (result: Source, reference?: string, changed = false) => {
    const first = result.book.sheets.find((s) => !s.hidden);
    if (!first) { setError(ui("源表格没有可选的工作表")); return; }
    const ref = reference ? resolveImportRange(result.book, reference) : null;
    const available = ref && !ref.target.hidden && (!ref.named || result.names.some((item) => item.key === ref.source));
    setSource(result);
    setSheetId(available ? ref.target.id : first.id);
    setLinked(available && ref.named ? ref.source : "");
    const address = available && (ref.named?.range ?? ref.source.slice(ref.source.lastIndexOf("!") + 1));
    setRange(address || (reference ? "" : "A1"));
    setNotice(reference && !available ? ui("原引用范围不可用，请重新选择") : changed ? ui("源表格已更新，请核对范围后再次确认") : "");
  };

  useEffect(() => {
    if (!id || id === current) return;
    const abort = new AbortController();
    const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(30000)]);
    setError("");
    loadImportSource(id, signal).then((book) => loadPreview(book, signal)).then((result) => {
      if (!abort.signal.aborted) show(result, initial?.id === id ? initial.range : undefined);
    }).catch((e) => { if (!abort.signal.aborted) setError(e.message || ui("无法读取源表格")); });
    return () => { abort.abort(); checkingSource.current?.abort(); };
  }, [id, retry, current, initial]);

  const stopCheck = () => {
    checkingSource.current?.abort();
    checkingSource.current = null;
    setChecking(false);
    setNotice("");
  };
  const manual = (value: string) => {
    stopCheck();
    setLinked("");
    setRange(value);
  };
  const selectName = (name: string) => {
    stopCheck();
    if (!name) { setLinked(""); return; }
    const ref = resolveImportRange(source?.book, name);
    if (!ref?.named || ref.target.hidden) return;
    setLinked(ref.source);
    setSheetId(ref.target.id);
    setRange(ref.named.range);
  };
  const sheets = source?.book.sheets.filter((s) => !s.hidden) ?? [];
  const sheet = sheets.find((s) => s.id === sheetId);
  const address = range.trim().toUpperCase();
  const bounds = sheet && address !== "全选" && parseSelectionAddress(address, sheet);
  const height = bounds ? bounds.r1 - bounds.r0 + 1 : 0;
  const width = bounds ? bounds.c1 - bounds.c0 + 1 : 0;
  const invalid = !bounds ? ui("请输入有效的单元格范围") : height * width > MAX_IMPORT_CELLS ? ui("引用范围不能超过 100 万个单元格") : "";
  const submit = async () => {
    if (!sheet || !source || invalid || !bounds || checkingSource.current) return;
    const reference = linked || quoteSheetName(sheet.name) + "!" + address;
    const abort = new AbortController();
    checkingSource.current = abort;
    setChecking(true);
    // 上一次预览后来源可能已调整名称、插行或收回复制权限，复用条件读取再次核对。
    const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(30000)]);
    try {
      const book = await loadImportSource(id, signal, source.book.version).catch((e) => {
        if (e instanceof HttpError && e.status === 304) return source.book;
        throw e;
      });
      if (abort.signal.aborted) return;
      if (book.id !== id) throw new Error(ui("来源不一致"));
      if (book.version !== source.book.version) {
        const updated = await loadPreview(book, signal);
        if (!abort.signal.aborted) show(updated, reference, true);
        return;
      }
    } catch (e) {
      if (abort.signal.aborted) return;
      setSource(null);
      setError(e instanceof HttpError ? e.message : ui("无法核对源表格，请重试"));
      return;
    } finally {
      if (checkingSource.current === abort) {
        checkingSource.current = null;
        setChecking(false);
      }
    }
    onPick(`IMPORTRANGE("${id}","${reference.replaceAll('"', '""')}")`, bounds, id);
  };
  const close = () => { stopCheck(); onClose(); };
  return (
    <Dialog width={id ? 880 : 500} title={id ? ui("选择引用范围") : ui("选择表格")} onClose={close}
      footer={id && (
        <div className="dialog-foot import-foot">
          <button className="btn" onClick={() => { stopCheck(); setSource(null); setError(""); setId(""); }}>{ui("重新选择表格")}</button>
          <button className="btn" onClick={close}>{ui("取消")}</button>
          <button className="btn primary" disabled={!sheet || !!invalid || !!error || checking} onClick={submit}>{checking ? ui("正在核对…") : ui("引用数据")}</button>
        </div>
      )}>
      {!id ? <ChooseBook current={current} onChoose={setId} /> : error || id === current ? (
        <div className="empty-hint" role="alert">
          {error || ui("无法引用当前表格")}
          {id !== current && <button className="btn mini" onClick={() => setRetry((n) => n + 1)}>{ui("重试")}</button>}
        </div>
      ) : !source || !sheet ? <div className="empty-hint" role="status">{ui("正在读取源表格…")}</div> : (
        <div className="import-source">
          {source.names.length > 0 && <select className="select source-names" aria-label={ui("从命名区域选择")} value={linked}
            onChange={(e) => selectName(e.target.value)}>
            <option value="">{ui("手动选取范围")}</option>
            {source.names.map(({ key, label }) => <option key={key} value={key}>{label}</option>)}
          </select>}
          <div className="import-source-head">
            <strong title={source.book.title}>{source.book.title}</strong>
            <select className="select" aria-label={ui("源工作表")} value={sheetId}
              onChange={(e) => { setSheetId(e.target.value); manual("A1"); }}>
              {sheets.map((s) => <option value={s.id} key={s.id}>{s.name}</option>)}
            </select>
            <input autoFocus className="input" aria-label={ui("引用范围")} placeholder={ui("例如 A1:D20")} value={range}
              aria-invalid={!!invalid} onChange={(e) => manual(e.target.value.toUpperCase())}
              onFocus={(e) => e.target.select()}
              onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) submit(); }} />
          </div>
          <RangePreview key={sheet.id} sheet={sheet} values={source.values[sheet.name]} reader={source.reader} range={range} change={manual} reveal={linked} />
          <div className="import-caption">
            <span>{linked ? ui("跟随名称更新，手动改选后引用固定范围") : ui("拖动选择要引用的单元格")}</span>
            <span role="status" className={invalid ? "import-error" : ""}>{invalid || ui("已选择 {0} 行 × {1} 列", height, width)}</span>
          </div>
          {notice && <div className="import-notice" role="status">{notice}</div>}
        </div>
      )}
    </Dialog>
  );
}
