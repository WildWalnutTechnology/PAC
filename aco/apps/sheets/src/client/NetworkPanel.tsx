import { ui, uiLocale } from "./i18n";
import { useMemo, useState } from "react";
import { isError, parseRef, refName } from "../shared/formula.js";
import type { Ctx } from "./commands";
import { I } from "./icons";
import { keepValues } from "./keepValues";
import type { NetworkRef } from "./networkData";
import { confirmDialog, Popover, toast } from "./ui";
import "./networkData.css";

function label(ref: NetworkRef) {
  try {
    const url = new URL(String(ref.args[0]));
    return url.host + (url.pathname === "/" ? "" : url.pathname);
  } catch {
    return ui("网址无效");
  }
}

function updated(time: number) {
  const date = new Date(time);
  const today = date.toDateString() === new Date().toDateString();
  return date.toLocaleString(uiLocale, {
    ...(today ? {} : { month: "numeric", day: "numeric" }),
    hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
  });
}

function Row({ ctx, source, locate }: { ctx: Ctx; source: NetworkRef; locate?: () => void }) {
  const { ctl } = ctx;
  const { fn, sheet, cell, key } = source;
  const state = ctl.network.status(key);
  const address = ctl.sheet(sheet)?.name + "!" + cell;
  const error = ctl.valuesOf(sheet)[cell] === "#SPILL!" ? ui("展开区域被占用，请移开已有内容") : state?.error;
  const text = !state ? ui("当前公式分支未使用") : state.loading ? ui("正在更新…") :
    state.at ? (error ? ui("保留 {0} 的数据", updated(state.at)) : ui("更新于 {0}", updated(state.at))) : ui("未能获取数据");
  return (
    <div className="network-row">
      <div className="network-kind"><I.web size={15} /><strong>{fn}</strong>
        {locate && <button className="import-link" title={address} onClick={locate}>{address}</button>}
      </div>
      <div className="network-origin" title={label(source)}>{label(source)}</div>
      <div className="network-status" role="status">
        <i className={!state ? "" : state.loading ? "loading" : error ? "failed" : "ok"} />{text}
      </div>
      {error && !state?.loading && <div className="import-error">{error}</div>}
      <div className="import-actions">
        <button className="import-link" disabled={!state || state.loading} onClick={() => ctl.network.refresh([source])}>
          <I.refresh size={13} />{state?.error ? ui("重新获取") : ui("更新数据")}
        </button>
        <button className="import-link" disabled={!state?.at || state.loading || !!error || isError(ctl.valuesOf(sheet)[cell])}
          onClick={async () => {
            const original = ctl.sheet(sheet)?.cells[cell];
            const values = ctl.valuesOf(sheet);
            if (!await confirmDialog({ title: ui("转为普通值"), message: ui("「{0}」的公式和展开区域将替换为当前结果，之后不再从网页更新。", address), okText: ui("转为普通值") })) return;
            if (original !== ctl.sheet(sheet)?.cells[cell] || values !== ctl.valuesOf(sheet) || state !== ctl.network.status(key)) {
              return toast(ui("数据已变化，请核对后再操作"), "error");
            }
            keepValues(ctx, source);
          }}>{ui("转为普通值")}</button>
      </div>
    </div>
  );
}

export function NetworkButton({ ctx, showAll }: { ctx: Ctx; showAll: () => void }) {
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const { sheet, sel, ctl } = ctx;
  const cell = refName(sel.active.c, sel.active.r);
  const refs = ctl.network.refs.filter((item) => item.sheet === sheet.id && item.cell === cell);
  if (!refs.length || ctl.readOnly) return null;
  const failed = refs.some((s) => ctl.network.status(s.key)?.error);
  const busy = refs.some((s) => ctl.network.status(s.key)?.loading);
  const name = refs.length > 1 ? ui("网络数据") : refs[0].fn;
  return <>
    <button className={"network-badge" + (failed ? " failed" : "")} aria-expanded={!!anchor}
      onClick={(e) => setAnchor(anchor ? null : e.currentTarget)} aria-label={ui("{0} 数据来源", name)}>
      {busy ? <I.refresh size={13} className="network-spin" /> : <I.web size={13} />}
      <span>{name}</span><I.chevronDown size={11} />
    </button>
    {anchor && <Popover anchor={anchor} className="network-pop" onClose={() => setAnchor(null)}>
      {refs.map((source) => <Row key={source.key} source={source} ctx={ctx} />)}
      <button className="network-more" onClick={() => { setAnchor(null); showAll(); }}>{ui("查看全部网络数据")}<I.chevronRight size={14} /></button>
    </Popover>}
  </>;
}

export function NetworkPanel({ ctx, onSelectCell }: { ctx: Ctx; onSelectCell: (id: string, c: number, r: number) => void }) {
  const { ctl } = ctx;
  const [search, setSearch] = useState("");
  const [limit, setLimit] = useState(40);
  const refs = ctl.network.refs;
  const found = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return refs;
    return refs.filter((s) => [s.fn, ctl.sheet(s.sheet)?.name + "!" + s.cell, label(s)].some((v) => v.toLowerCase().includes(q)));
  }, [search, refs, ctl]);
  const count = new Set(found.map((s) => s.key)).size;
  const busy = found.some((s) => ctl.network.status(s.key)?.loading);
  const enabled = found.some((s) => ctl.network.status(s.key));
  return (
    <div className="panel-section network-list">
      {!refs.length ? <div className="network-empty">
        <I.web size={26} />
        <strong>{ui("从公开网页获取数据")}</strong>
        <p>{ui("在空白单元格输入公式并填写网址。选中已有公式，可在公式栏更新数据。")}</p>
        <code>=IMPORTDATA("{ui("网址")}")</code>
        <code>=IMPORTHTML("{ui("网址")}","table",1)</code>
        <code>=IMPORTXML("{ui("网址")}","//title")</code>
        <code>=IMPORTFEED("{ui("网址")}","items")</code>
      </div> : <>
        <input className="input" type="search" aria-label={ui("搜索网络数据")} placeholder={ui("搜索工作表、地址或网址")}
          value={search} onChange={(e) => { setSearch(e.target.value); setLimit(40); }} />
        <div className="network-count"><span>{ui("{0} 个数据源", count)}</span>
          <button className="btn mini" disabled={!enabled || busy} onClick={() => ctl.network.refresh(found)}>
            <I.refresh size={14} className={busy ? "network-spin" : ""} />{busy ? ui("更新中…") : search.trim() ? ui("更新搜索结果") : ui("全部更新")}
          </button>
        </div>
        {found.slice(0, limit).map((source) => {
          const { col, row } = parseRef(source.cell);
          return <Row key={source.sheet + "/" + source.cell + "/" + source.key} source={source} ctx={ctx}
            locate={() => onSelectCell(source.sheet, col, row)} />;
        })}
        {limit < found.length && <button className="import-link" onClick={() => setLimit(limit + 40)}>{ui("加载更多")}</button>}
        {!found.length && <div className="empty-hint">{ui("没有匹配的网络数据")}</div>}
      </>}
    </div>
  );
}
