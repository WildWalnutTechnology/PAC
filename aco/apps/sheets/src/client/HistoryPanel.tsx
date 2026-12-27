import { ui, uiLocale, listSeparator, sheetError } from "./i18n";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { revisionDiff } from "../shared/revisionDiff.js";
import { verifyVersion, type SavedVersion } from "./versions";
import { canCopy } from "./commands";
import { I } from "./icons";
import { HistoryList, revisionTime, savedRevision, type Revision } from "./HistoryList";
import { RevisionChanges } from "./RevisionChanges";
import { RevisionRecovery } from "./RevisionRecovery";
import { WorkbookPreview } from "./WorkbookPreview";
import { conflict, readRevision, restoreBlock, restoreRevision, type RevisionData } from "./restoreRevision";
import { toast } from "./ui";
import type { WorkbookController } from "./workbook";

type Props = { ctl: WorkbookController; saved?: SavedVersion; close: () => void; local: () => void };

function validSnapshot(data: RevisionData, v: Revision) {
  return data?.version === v.version && data.at === v.at && typeof data.title === "string" &&
    Array.isArray(data.sheets) && data.sheets.length > 0 && data.sheets.every((s) => s?.id && s.cells && s.styles && s.comments);
}

export function HistoryPanel({ ctl, saved, close, local }: Props) {
  const [named, setNamed] = useState(!!saved);
  const [selected, show] = useState<Revision | undefined>(() => saved && savedRevision(saved));
  const [snapshot, setSnapshot] = useState<RevisionData | null>(null);
  const [expected, lock] = useState(ctl.base.version);
  const [retry, reload] = useState(0);
  const [loadError, setLoadError] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [index, setIndex] = useState(0);
  const [jump, setJump] = useState(0);
  const [live, toggle] = useState(false);
  const [reveal, setReveal] = useState(false);
  const [listOpen, setListOpen] = useState(!saved);
  const [listKey, refreshList] = useState(0);
  const [partial, setPartial] = useState(false);
  const partialButton = useRef<HTMLButtonElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const busy = useRef(false);
  const current = ctl.base;
  const data = selected ? snapshot : null;
  const version = current.version;
  const diff = useMemo(() => data ? revisionDiff(current, data, ui, listSeparator) : null, [current, data, version]);
  const blocked = useMemo(() => data && !data.saved ? restoreBlock(ctl, data) : "", [ctl, data, version, ctl.saveState]);
  const stale = data && version !== expected;
  const active = diff?.cells[index] ? index : 0;
  const change = diff?.cells[active];
  const focus = useMemo(() => {
    if (!change || !(live ? change.live : change.historical)) return;
    return { sheetId: change.sheetId, ref: change.ref };
  }, [change, live, jump]);
  const choose = (v?: Revision) => {
    if (busy.current) return;
    setListOpen(false);
    setLoadError(""); setError(""); setSnapshot(null);
    show(v); reload((i) => i + 1);
    lock(ctl.base.version);
    setIndex(0); toggle(false); setReveal(false);
  };
  useEffect(() => {
    if (!selected) return;
    const abort = new AbortController();
    const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(30000)]);
    readRevision(ctl.id, selected, signal)
      .then((v) => {
        if (!validSnapshot(v, selected)) throw new Error();
        if (!abort.signal.aborted) setSnapshot(v);
      }).catch(() => {
        if (!abort.signal.aborted) setLoadError(selected.saved ? ui("版本已变化或无法读取，请从列表重新选择") : ui("暂时无法预览，版本可能已过期或连接已中断"));
      });
    return () => abort.abort();
  }, [ctl.id, selected, retry]);

  useEffect(() => {
    if (!snapshot?.saved) return;
    const controller = new AbortController();
    verifyVersion(ctl.id, snapshot.saved, AbortSignal.any([controller.signal, AbortSignal.timeout(15000)])).catch(() => {
      if (controller.signal.aborted) return;
      setPartial(false);
      setSnapshot(null);
      setLoadError(ui("版本已变化或无法读取，请从列表重新选择"));
    });
    return () => controller.abort();
  }, [ctl.id, snapshot, ctl.versionsEpoch]);

  useLayoutEffect(() => {
    const editor = document.querySelector<HTMLElement>(".editor");
    const prior = editor?.inert;
    if (editor) editor.inert = true;
    root.current?.focus();
    return () => { if (editor) editor.inert = !!prior; };
  }, []);
  const restore = async () => {
    if (!data || !diff || !selected || busy.current) return;
    busy.current = true;
    setSaving(true); setError("");
    try {
      if (await restoreRevision(ctl, selected, data, diff, expected)) close();
    } catch (e) {
      setError(e instanceof Error ? sheetError(e.message) : ui("暂时无法还原该版本，请重试"));
    } finally {
      busy.current = false;
      setSaving(false);
    }
  };
  const display = !data || live ? current : data;
  const displayTitle = !live && selected?.saved ? display.title + " · " + selected.saved.name : display.title;
  const select = (i: number) => {
    setIndex(i);
    setJump((x) => x + 1);
    const next = diff?.cells[i];
    if (next && !(live ? next.live : next.historical)) toggle(!live);
  };
  return createPortal(
    <div className={"history-workspace" + (listOpen ? " list-open" : "")} role="dialog" aria-modal="true" aria-label={ui("表格历史记录")}
      ref={root} tabIndex={-1} inert={partial}
      onKeyDown={(e) => {
        if (e.key === "Escape" && !e.nativeEvent.isComposing && !busy.current) {
          e.preventDefault(); e.stopPropagation();
          if (listOpen && window.matchMedia("(max-width: 760px)").matches) setListOpen(false);
          else close();
        }
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "p") e.preventDefault();
        e.stopPropagation();
      }}
      onCopyCapture={(e) => {
        if (!canCopy(ctl)) { e.preventDefault(); toast(ui("表格创建者已关闭复制权限"), "error"); }
      }}>
      <main className="revision-main">
        <div className="revision-titlebar">
          <button className="link-btn" onClick={close} disabled={saving} aria-label={ui("返回编辑")}><I.back /><span>{ui("返回编辑")}</span></button>
          <div className="revision-title">
            <b title={displayTitle}>{displayTitle}</b>
            <span title={selected && !live ? new Date(selected.at).toLocaleString(uiLocale) : undefined}>
              {selected && !live && <span className="revision-when">{revisionTime(selected.at, true)} · </span>}
              {selected && !live ? ui("版本 {0}", selected.version) : ui("当前版本")} {ui("· 只读")}
            </span>
          </div>
          <button className="icon-btn revision-show-list" onClick={() => setListOpen(true)} aria-label={ui("选择历史版本")}><I.history /></button>
          {data && diff && diff.count > 0 && !ctl.readOnly && <button className="btn revision-partial"
            ref={partialButton} aria-label={ui("按范围还原内容")} disabled={saving || !!stale || ctl.saveState !== "saved"}
            onClick={() => setPartial(true)}>{ui("按范围还原")}</button>}
          {selected && !selected.saved && <button className="btn primary revision-restore" onClick={() => void restore()}
            disabled={saving || !diff || !!stale || !!blocked || (!diff.count && !diff.areas.length)}>
            {saving ? ui("正在还原…") : ui("还原此版本")}
          </button>}
        </div>
        {(stale || error || blocked) && <div className="revision-message" role="status">
          {stale ? conflict : error || ui("整份还原受限。{0}", blocked)}
          {stale && <button className="link-btn" disabled={saving} onClick={() => {
            lock(ctl.base.version); setError(""); setIndex(0); toggle(false);
          }}>{ui("重新核对")}</button>}
        </div>}
        {diff && <RevisionChanges diff={diff} index={active} select={select} live={live} toggle={toggle}
          historySheet={data?.sheets.find((s) => s.id === change?.sheetId)}
          currentSheet={current.sheets.find((s) => s.id === change?.sheetId)}
          reveal={reveal} setReveal={setReveal} />}
        {selected && !data ? <div className="empty-hint">
          {loadError || ui("正在读取完整版本…")}
          {loadError && <button className="link-btn" onClick={() => choose(selected)}>{ui("重试")}</button>}
          {loadError && selected.saved && <button className="link-btn" onClick={() => {
            choose();
            refreshList((key) => key + 1);
            setListOpen(true);
            requestAnimationFrame(() => root.current?.querySelector<HTMLInputElement>(".revision-search input")?.focus());
          }}>{ui("重新选择")}</button>}
        </div> : <WorkbookPreview key={selected?.id ?? "current"} history sheets={display.sheets}
          matches={diff?.matches} focus={focus} reveal={reveal} onAddress={(id, ref) => {
            const pos = diff?.positions.get(id + "!" + ref);
            if (pos !== undefined) setIndex(pos);
          }} />}
      </main>
      <HistoryList key={listKey} ctl={ctl} named={named} source={(value) => {
        choose(); setNamed(value); setListOpen(true);
      }} selected={selected?.id} choose={choose} local={local} disabled={saving} close={close} />
      {partial && data && <RevisionRecovery ctl={ctl} data={data} expected={expected}
        focus={change?.live && change.historical ? change : undefined} done={close} cancel={() => {
          setPartial(false);
          requestAnimationFrame(() => (partialButton.current?.disabled ? root.current : partialButton.current)?.focus());
        }} />}
    </div>,
    document.body,
  );
}
