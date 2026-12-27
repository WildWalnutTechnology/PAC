import { ui, uiLocale } from "./i18n";
import { observeListEdges } from "./listEdges";
import { useEffect, useMemo, useState } from "react";
import { request } from "./api";
import { I } from "./icons";
import { Avatar } from "./ui";
import type { Visitor } from "./types";
import type { WorkbookController } from "./workbook";
import { listVersions, type SavedVersion } from "./versions";

export type Revision = { id: string; version: number; at: string; by?: Visitor; saved?: SavedVersion };
export const savedRevision = (v: SavedVersion): Revision => ({ id: v.id, version: v.docVersion, at: v.at, saved: v });
export const revisionTime = (iso: string, full = false) => new Date(iso).toLocaleString(uiLocale,
  { ...(full ? { month: "numeric", day: "numeric" } : {}), hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
function day(iso: string) {
  return new Date(iso).toLocaleDateString(uiLocale, { year: "numeric", month: "long", day: "numeric" });
}
const author = (v: Revision) => v.saved?.by || v.by?.label || ui("本地编辑");

type Props = {
  ctl: WorkbookController; selected: string | undefined; choose: (v?: Revision) => void;
  local: () => void; close: () => void; disabled: boolean;
  named: boolean; source: (named: boolean) => void;
};

export function HistoryList({ ctl, selected, choose, local, close, disabled, named, source }: Props) {
  const [records, setRecords] = useState<Revision[] | null>(null);
  const [query, search] = useState("");
  const [retry, refresh] = useState(0);
  const [error, setError] = useState(false);
  const [collapsed, collapse] = useState<Set<string>>(new Set());
  const revision = named ? ctl.versionsEpoch : ctl.base.version;
  const [unavailable, skipped] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]);
    setError(false);
    const read = named ? listVersions(ctl.id, signal).then((result) => ({
      versions: result.versions.filter((v) => !v.deletedAt).map(savedRevision), unavailable: result.unavailable,
    })) : request<{ versions: Revision[]; unavailable?: number }>(`api/workbooks/${ctl.id}/history`, { cache: "no-store", signal });
    read
      .then(({ versions, unavailable }) => {
        if (!Array.isArray(versions) || versions.some((v) => !named && !/^\d+$/.test(v?.id) ||
          !Number.isSafeInteger(v.version) || !Number.isFinite(Date.parse(v.at)))) throw new Error();
        if (!signal.aborted) { setRecords(versions); skipped(unavailable ?? 0); }
      }).catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [ctl.id, revision, retry, named]);

  const groups = useMemo(() => {
    const map = new Map<string, Revision[]>();
    const q = query.trim().toLowerCase();
    for (const v of records ?? []) {
      const label = day(v.at);
      if (q && ![author(v), v.saved?.name ?? "", label, revisionTime(v.at), String(v.version)].some((s) => s.toLowerCase().includes(q))) continue;
      if (!map.has(label)) map.set(label, []);
      map.get(label)!.push(v);
    }
    return [...map];
  }, [query, records]);
  const current = ctl.base;
  return (
    <aside className="revision-list" aria-label={ui("历史记录")}>
      <div className="panel-head">
        <b>{ui("历史记录")}</b>
        <button className="icon-btn" title={ui("关闭历史记录")} aria-label={ui("关闭历史记录")} disabled={disabled} onClick={close}><I.close /></button>
      </div>
      <div className="seg small revision-source">
        {[false, true].map((saved) => <button key={String(saved)} className={saved === named ? "on" : ""}
          aria-pressed={saved === named} disabled={disabled} onClick={() => {
            if (saved === named) return;
            search(""); setRecords(null); skipped(0); collapse(new Set()); source(saved);
          }}>{saved ? ui("已保存版本") : ui("自动记录")}</button>)}
      </div>
      <label className="search-box revision-search">
        <I.search size={15} />
        <input type="search" placeholder={named ? ui("搜索版本名、保存人或日期") : ui("搜索修改人、时间或版本号")} aria-label={ui("搜索历史记录")}
          value={query} onChange={(e) => search(e.target.value)} />
      </label>
      {!!ctl.localRecords.length && <button className="record-link" onClick={local} disabled={disabled}>
        <I.history /> {ui("本地记录（{0}）", ctl.localRecords.length)}<I.chevronRight />
      </button>}
      <div className="revision-scroll list-edges" ref={observeListEdges}>
        <button className="revision-entry current" aria-pressed={!selected} onClick={() => choose()} disabled={disabled}>
          <I.clock /><span><b>{ui("当前版本")}</b><small>{ui("{0} · 版本 {1}", revisionTime(current.updatedAt, true), current.version)}</small></span>
          {!selected && <I.check />}
        </button>
        {error ? <div className="empty-hint">{ui("历史记录加载失败")} <button className="link-btn" onClick={() => refresh(retry + 1)}>{ui("重试")}</button></div> :
          !records ? <div className="empty-hint">{ui("正在读取历史记录…")}</div> :
          !groups.length && <div className="empty-hint">{records.length ? ui("没有匹配的版本") : named ? ui("还没有已保存的版本") : ui("还没有历史记录。编辑后会自动保留版本。")}</div>}
        {unavailable > 0 && <div className="empty-hint">{ui("有 {0} 个版本暂时无法读取", unavailable)}</div>}
        {groups.map(([label, entries]) => {
          const open = !collapsed.has(label) || !!query;
          return (
            <section key={label}>
              <button className="revision-date" aria-expanded={open} disabled={!!query} onClick={() => {
                const next = new Set(collapsed);
                if (open) next.add(label);
                else next.delete(label);
                collapse(next);
              }}>
                {open ? <I.chevronDown size={14} /> : <I.chevronRight size={14} />}
                {label}<span>{entries.length}</span>
              </button>
              {open && entries.map((v) => <button key={v.id} className="revision-entry" aria-pressed={v.id === selected}
                disabled={disabled} onClick={() => choose(v)} title={day(v.at) + " " + revisionTime(v.at) + " · " + author(v)}>
                <Avatar name={author(v)} size={28} />
                <span>
                  <b title={v.saved?.name}>{v.saved?.name || revisionTime(v.at)}<small>{ui("版本 {0}", v.version)}</small></b>
                  <small>{v.saved && revisionTime(v.at) + " · "}{author(v)}</small>
                </span>
                {selected === v.id && <I.check />}
              </button>)}
            </section>
          );
        })}
      </div>
    </aside>
  );
}
