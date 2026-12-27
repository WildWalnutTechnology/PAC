import { ui, uiLocale } from "./i18n";
import { copyWorkbookLink } from "./workbookLinks";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { HttpError } from "./api";
import { requestId } from "./creation";
import { I } from "./icons";
import { Avatar, Dialog, Menu, Popover, confirmDialog, promptDialog, showDialog, toast } from "./ui";
import { createVersion, listVersions, patchVersion, versionUrl, type SavedVersion, type VersionChange } from "./versions";
import type { WorkbookController } from "./workbook";

const formatTime = (v: string) => new Date(v).toLocaleString(uiLocale, {
  year: "numeric", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false,
});
const invalidName = (name: string) => !name.trim() ? ui("请输入版本名称") : name.trim().length > 100 ? ui("版本名称最多 100 个字符") : null;

export function copyVersionLink(id: string, vid: string) {
  return copyWorkbookLink(id, { version: vid }, ui("版本"));
}

type SaveProps = { ctl: WorkbookController; close: () => void; openList: () => void };

function SaveVersionDialog({ ctl, close, openList }: SaveProps) {
  const [name, setName] = useState(() => ui("版本 {0}", formatTime(new Date().toISOString())));
  const [revision] = useState(ctl.base.version);
  const [error, report] = useState("");
  const [pending, saving] = useState(false);
  const [obsolete, invalidate] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const job = useRef<{ key: string; name: string } | null>(null);
  const busy = useRef(false);
  const invalid = invalidName(name);
  useLayoutEffect(() => { input.current?.select(); }, []);
  const save = async () => {
    if (busy.current || invalid || obsolete || ctl.readOnly) return;
    const title = name.trim();
    if (!job.current && (revision !== ctl.base.version || ctl.saveState !== "saved")) {
      report(ui("表格内容已更新，请关闭并核对最新内容后再保存"));
      invalidate(true);
      return;
    }
    if (!job.current || job.current.name !== title) job.current = { key: requestId(), name: title };
    saving(true);
    busy.current = true;
    report("");
    try {
      await createVersion(ctl.id, title, revision, job.current.key);
      close();
      toast(ui("已保存为版本"));
      openList();
    } catch (e) {
      report(e instanceof Error ? e.message : ui("暂时无法保存，请重试"));
      if (e instanceof HttpError && e.status === 409) invalidate(true);
    } finally {
      saving(false);
      busy.current = false;
    }
  };
  return (
    <Dialog title={ui("另存为版本")} okText={pending ? ui("正在保存…") : ui("确定")} onClose={() => { if (!busy.current) close(); }}
      okDisabled={pending || !!invalid || obsolete} onOk={() => void save()}>
      <div className="version-form">
        <label htmlFor="version-name">{ui("版本名称")}</label>
        <input id="version-name" className="input" ref={input} value={name} autoFocus disabled={pending || obsolete}
          onChange={(e) => { setName(e.target.value); report(""); }} />
        <div className="muted">{ui("将保存全部 {0} 张工作表。后续编辑不会更改这个版本。", ctl.base.sheets.length)}</div>
        {(invalid || error) && <div className="field-error" role="alert">{invalid || error}</div>}
      </div>
    </Dialog>
  );
}

export function saveVersion(ctl: WorkbookController, openList: () => void) {
  if (ctl.readOnly || ctl.saveState !== "saved") return;
  showDialog((close) => <SaveVersionDialog ctl={ctl} close={close} openList={openList} />);
}

function expiry(item: SavedVersion) {
  if (!item.expiresAt) return ui("保留期限未设置");
  const remaining = Math.ceil((Date.parse(item.expiresAt) - Date.now()) / 86400000);
  return remaining > 0 ? ui("还剩 {0} 天", remaining) : ui("已过期");
}

export function VersionsPanel({ ctl, compare }: { ctl: WorkbookController; compare: (v: SavedVersion) => void }) {
  const [items, setList] = useState<SavedVersion[] | null>(null);
  const [unavailable, skipped] = useState(0);
  const [bin, setBin] = useState(false);
  const [search, filter] = useState("");
  const [issue, report] = useState("");
  const [error, fail] = useState("");
  const [request, refresh] = useState(0);
  const [busy, pending] = useState("");
  const [menu, setMenu] = useState<{ anchor: HTMLElement; v: SavedVersion } | null>(null);
  const [limit, show] = useState(40);
  const [loading, read] = useState(true);
  const reload = () => refresh((n) => n + 1);
  const open = () => { setBin(false); filter(""); show(40); reload(); };
  const id = ctl.id;
  useEffect(() => {
    const abort = new AbortController();
    read(true);
    fail("");
    const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(15000)]);
    listVersions(id, signal).then((result) => {
      if (abort.signal.aborted) return;
      setList(result.versions);
      skipped(result.unavailable ?? 0);
      setMenu((prev) => prev && result.versions.some((item) => item.id === prev.v.id && item.revision === prev.v.revision) ? prev : null);
    }).catch(() => {
      if (!abort.signal.aborted) fail(ui("暂时无法读取版本，请刷新重试"));
    }).finally(() => { if (!abort.signal.aborted) read(false); });
    return () => abort.abort();
  }, [id, ctl.versionsEpoch, request]);
  const change = async (v: SavedVersion, body: VersionChange, message: string) => {
    if (ctl.readOnly || busy) return;
    pending(v.id);
    report("");
    try {
      await patchVersion(id, v, body);
      toast(message);
    } catch (e) {
      report(e instanceof Error ? e.message : ui("操作失败，请刷新后重试"));
    } finally {
      pending("");
      reload();
    }
  };
  const rename = async (v: SavedVersion) => {
    const name = await promptDialog({ title: ui("重命名版本"), label: ui("版本名称"), value: v.name, validate: invalidName });
    if (name && name.trim() !== v.name) await change(v, { name: name.trim() }, ui("已重命名"));
  };
  const remove = async (v: SavedVersion) => {
    if (await confirmDialog({ title: ui("删除版本"), message: ui("「{0}」将移入版本回收站，30 天后自动删除。期间原链接不可用。", v.name),
      danger: true, okText: ui("删除") })) await change(v, { deleted: true }, ui("已移到版本回收站"));
  };
  const needle = search.trim().toLowerCase();
  const list = (items ?? []).filter((v) => !!v.deletedAt === bin);
  if (bin) list.sort((a, b) => String(b.deletedAt).localeCompare(String(a.deletedAt)));
  const shown = needle ? list.filter((v) => [v.name, v.by, formatTime(v.deletedAt || v.at)].join(" ").toLowerCase().includes(needle)) : list;
  return (
    <div className="saved-versions">
      <div className="versions-head">
        {!ctl.readOnly && <button className="btn primary block" disabled={ctl.saveState !== "saved" || !!busy}
          onClick={() => saveVersion(ctl, open)}><I.plus size={14} />{ui("另存为版本")}</button>}
        <div className="seg small">
          {[false, true].map((trash) => (
            <button key={String(trash)} className={bin === trash ? "on" : ""} aria-pressed={bin === trash}
              onClick={() => { setBin(trash); filter(""); report(""); setMenu(null); show(40); }}>
              {trash ? ui("版本回收站") : ui("已保存版本")}
            </button>
          ))}
        </div>
        <div className="versions-query">
          <input className="input" type="search" aria-label={ui("搜索已保存版本")} placeholder={ui("搜索版本名称、保存人或日期")} value={search}
            onChange={(e) => { filter(e.target.value); show(40); setMenu(null); }} />
          <button className="link-btn" disabled={loading} onClick={() => { report(""); reload(); }}>{ui("刷新")}</button>
        </div>
        {bin && <div className="muted">{ui("删除后 30 天内可恢复，原链接将重新可用。")}</div>}
        {(error || issue) && <div className="field-error" role="alert">{error || issue}</div>}
        {!!unavailable && <div className="field-error">{ui("另有 {0} 个版本文件不完整，暂时无法读取", unavailable)}</div>}
      </div>
      {!items && loading && <div className="empty-hint">{ui("正在读取版本…")}</div>}
      {items && !error && !shown.length && <div className="empty-hint">
        {needle ? ui("没有匹配的版本") : bin ? ui("版本回收站是空的") : ui("还没有保存过版本")}
      </div>}
      {shown.slice(0, limit).map((v) => {
        const current = v.id === ctl.versionId;
        const link = versionUrl(id, v.id);
        const disabled = !!busy || !!error;
        const heading = <><b>{v.name || ui("未命名版本")}</b>{current && <span>{ui("正在查看")}</span>}</>;
        return (
          <div key={v.id} className={"version-entry" + (current ? " current" : "")}>
            <div className="version-entry-title">
              {bin || current ? <div>{heading}</div> :
                <a href={link} target="_blank" rel="noopener noreferrer" aria-label={ui("查看版本 {0}", v.name)}>{heading}</a>}
              {bin ? !ctl.readOnly && <button className="btn mini" disabled={disabled || !!v.expiresAt && Date.parse(v.expiresAt) <= Date.now()}
                onClick={() => void change(v, { deleted: false }, ui("已恢复版本"))}>{busy === v.id ? ui("恢复中…") : ui("恢复")}</button> :
                <button className="icon-btn mini" aria-label={ui("版本操作 {0}", v.name)} aria-expanded={menu?.v.id === v.id}
                  disabled={disabled} onClick={(e) => setMenu(menu?.v.id === v.id ? null : { v, anchor: e.currentTarget })}><I.more /></button>}
            </div>
            <div className="version-byline"><Avatar name={v.by} size={18} /><span title={v.by}>{v.by}</span>
              <time dateTime={v.at}>{formatTime(v.at)}</time></div>
            {bin ? <div className="version-caption" title={v.expiresAt ? ui("{0} 到期", formatTime(v.expiresAt)) : undefined}>{ui("{0} 删除 · {1}", formatTime(v.deletedAt!), expiry(v))}</div> : <div className="version-caption">{ui("{0} 张工作表 · 保存自版本 {1}", v.sheetCount, v.docVersion)}</div>}
          </div>
        );
      })}
      {shown.length > limit && <button className="link-btn block" onClick={() => show(limit + 40)}>{ui("加载更多（剩余 {0}）", shown.length - limit)}</button>}
      {menu && <Popover anchor={menu.anchor} placement="bottom-end" onClose={() => setMenu(null)}>
        <Menu width={176} onClose={() => setMenu(null)} items={[
          { label: ui("复制版本链接"), icon: <I.link />, onClick: () => void copyVersionLink(id, menu.v.id) },
          ...(!ctl.readOnly ? [
            { label: ui("与当前版本对比"), icon: <I.history />, onClick: () => compare(menu.v) },
            { label: ui("重命名"), icon: <I.edit />, onClick: () => void rename(menu.v) },
            { label: ui("删除版本"), icon: <I.trash />, danger: true, onClick: () => void remove(menu.v) },
          ] : []),
        ]} />
      </Popover>}
    </div>
  );
}
