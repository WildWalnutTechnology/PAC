import { ui, uiLocale } from "./i18n";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { request } from "./api";
import { I } from "./icons";
import { PhoneIcons } from "./PhoneIcons";
import { Thumbnail, type Template } from "./TemplatePreview";
import { useDark } from "./theme";
import type { Sheet, Summary, Workbook } from "./types";
import { relativeTime, type MenuItem } from "./ui";

type View = "recent" | "starred" | "trash";
const sections = [["recent", ui("最近")], ["starred", uiLocale === "zh" ? ui("收藏") : ui("收藏夹")], ["templates", ui("模板")], ["trash", ui("回收站")]] as const;
const templateInfo: Record<string, readonly [typeof PhoneIcons.calendar, string, string]> = {
  project: [PhoneIcons.calendar, "#477ae1", ui("负责人、排期和状态")],
  sales: [PhoneIcons.chart, "#19ae78", ui("月度销售额和完成率")],
  budget: [PhoneIcons.wallet, "#ff8941", ui("收支与分类汇总")],
  roster: [PhoneIcons.people, "#8956bd", ui("部门、岗位和入职时间")],
};

export function WorkbookIcon({ size }: { size: number }) {
  const icon = useDark() ? new URL("./sheets.dark.webp", import.meta.url) : new URL("./sheets.webp", import.meta.url);
  return <img width={size} height={size} alt="" draggable={false} src={icon.href} style={{ borderRadius: "23.4%" }} />;
}

// 打开首页不写访问记录。只读取一份小工作簿，预览失败或文件较大时仍能从标题打开。
function RecentPreview({ id, version, size }: Summary) {
  const [sheets, setSheets] = useState<Sheet[] | null>(null);
  useEffect(() => {
    setSheets(null);
    if (!size || size > 512 * 1024) return;
    const controller = new AbortController();
    const { signal } = controller;
    request<Workbook>(`api/workbooks/${id}`, { signal, cache: "no-store" }).then((book) => {
      if (!signal.aborted && book.id === id && book.version === version && book.sheets.some((s) => !s.hidden)) {
        setSheets(book.sheets);
      }
    }).catch(() => {});
    return () => controller.abort();
  }, [id, version, size]);
  return <div className="ph-preview" aria-hidden>
    {sheets ? <Thumbnail sheets={sheets} /> : <WorkbookIcon size={52} />}
  </div>;
}

function fileInfo(file: Summary, trash: boolean) {
  const size = !file.size ? "" : file.size < 1048576 ? `${Math.ceil(file.size / 1024)} KB` : `${(file.size / 1048576).toFixed(1)} MB`;
  const time = trash ? ui("{0}删除", relativeTime(file.deletedAt)) : relativeTime(file.updatedAt);
  return [time, file.sheets?.length && ui("{0} 张工作表", file.sheets.length), size].filter(Boolean).join(" · ");
}

export function PhoneWorkbookMenu({ file, items, close }: { file: Summary; items: MenuItem[]; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  return <dialog className="ph-workbook-menu" aria-label={file.title} ref={dialog}
    onCancel={(event) => { event.preventDefault(); close(); }}
    onClick={(event) => { if (event.target === event.currentTarget) close(); }}>
    <header>
      <WorkbookIcon size={38} />
      <div><strong>{file.title}</strong><small>{fileInfo(file, !!file.deletedAt)}</small></div>
      <button aria-label={ui("关闭")} className="icon-btn" onClick={close}><I.close size={20} /></button>
    </header>
    <div className="ph-workbook-actions">
      {!!file.sheets?.length && <details>
        <summary>{ui("工作表明细")}</summary>
        <ol>{file.sheets.map((name, index) => <li key={index}>{name}</li>)}</ol>
      </details>}
      {items.map((item, i) => {
        if (item === "-") return <hr key={i} />;
        if (!("label" in item)) return null;
        return <button key={i} className={item.danger ? "danger" : undefined}
          disabled={item.disabled} onClick={() => { close(); item.onClick?.(); }}>
          {item.icon}{item.label}
        </button>;
      })}
    </div>
  </dialog>;
}

function PhoneLoading({ label }: { label: string }) {
  return <div className="ph-loading" role="status" aria-label={label}><span aria-hidden /><span aria-hidden /></div>;
}

export function PhoneHome(p: {
  openLink: React.ReactNode;
  view: View; select: (view: View) => void; list: Summary[] | null; query: string; search: (text: string) => void;
  initialScroll?: number; onOpen: (id: string, scrollTop: number) => void; failed: boolean; reload: () => void; more: (id: string, anchor: HTMLElement) => void;
  templates: Template[]; templateFailed: boolean; templateLoaded: boolean; retryTemplates: () => void; personal: boolean;
  preview: (id: string) => void; creating: boolean; create: (id?: string) => void; upload: () => void;
}) {
  const [library, setLibrary] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const scroll = useRef(new Map<string, number>([[p.view, p.initialScroll ?? 0]]));
  const section = library ? "templates" : p.view;
  useLayoutEffect(() => {
    const node = scroller.current!;
    node.scrollTop = scroll.current.get(section) ?? 0;
    return () => { scroll.current.set(section, node.scrollTop); };
  }, [section]);
  const openFile = (id: string) => p.onOpen(id, scroller.current?.scrollTop ?? 0);
  const [templateQuery, setTemplateQuery] = useState("");
  const query = library ? templateQuery : p.query;
  const search = library ? setTemplateQuery : p.search;
  const matching = p.templates.filter((t) => [t.title, t.description].some((value) =>
    value.toLocaleLowerCase(uiLocale).includes(templateQuery.trim().toLocaleLowerCase(uiLocale))));
  const featured = !library && p.view === "recent" && !p.query && !p.failed && p.list?.[0];
  const embedded = window.parent !== window;
  const back = () => {
    if (query) search("");
    else if (library) setLibrary(false);
    else if (p.view !== "recent") p.select("recent");
    else if (embedded) window.parent.postMessage({ type: "pac.app.home", appId: "pac.sheets" }, "*");
    else window.history.back();
  };
  const placeholder = library ? ui("搜索模板") : p.view === "trash" ? ui("搜索回收站") : ui("搜索表格或粘贴链接");
  return (
    <main className={`ph-home${library ? " ph-library" : ""}`}>
      <header className="ph-home-top">
        {(library || p.view !== "recent" || embedded || window.history.length > 1) &&
          <button aria-label={ui("返回")} onClick={back}><I.chevronLeft size={24} /></button>}
        <h1>PAC Sheets</h1>
        <button aria-label={ui("导入 Excel / CSV")} disabled={p.creating} onClick={p.upload}><PhoneIcons.upload size={22} /></button>
        <button className="ph-new" aria-label={ui("新建空白表格")} disabled={p.creating} onClick={() => p.create()}>
          <I.plus size={18} /><span>{ui("新建")}</span>
        </button>
      </header>
      <div className="ph-home-scroll" ref={scroller} key={section}>
        <label className="ph-search">
          <I.search size={20} />
          <input type="search" aria-label={placeholder}
            placeholder={uiLocale === "zh" || library || p.view === "trash" ? placeholder : ui("搜索表格")} enterKeyHint="search"
            value={query} onChange={(e) => search(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "Escape") search("");
              if (e.key === "Escape" || e.key === "Enter") e.currentTarget.blur();
            }} />
        </label>
        <nav aria-label={ui("表格列表")}>
          {sections.map(([id, label]) => <button key={id} aria-current={id === section ? "page" : undefined}
            aria-label={id === "templates" ? ui("模板中心") : label}
            onClick={() => {
              if (id === section) return;
              setLibrary(id === "templates");
              if (id !== "templates" && id !== p.view) {
                p.search("");
                p.select(id);
              }
            }}>{label}</button>)}
        </nav>
        {library ? <>
          <div className="ph-section">
            <h2>{ui("从模板开始")}</h2>
            {p.personal && <button disabled={p.creating} onClick={() => p.preview("mine")}>{ui("个人模板")}</button>}
          </div>
          {p.templateFailed ? <button className="btn" onClick={p.retryTemplates}>{ui("重试加载模板")}</button> :
            !p.templateLoaded ? <PhoneLoading label={ui("正在加载模板")} /> :
            !matching.length && <p className="empty-hint" role="status">{templateQuery ? ui("没有找到匹配的模板") : ui("暂无可用模板")}</p>}
          {!p.templateFailed && p.templateLoaded && matching.map((t) => {
            const [Icon, color, detail] = templateInfo[t.id] ?? [I.template, t.color, t.description];
            return <button className="ph-template" key={t.id} disabled={p.creating}
              onClick={() => t.preview?.length ? p.preview(t.id) : p.create(t.id)}>
              <span style={{ backgroundColor: `${color}17`, color }}><Icon size={48} /></span>
              <span className="ph-copy"><strong>{t.title}</strong><small>{detail}</small></span>
              <I.chevronRight size={20} />
            </button>;
          })}
        </> : p.openLink || <>
          {featured && <div className="ph-feature">
            <button className="ph-feature-open" onClick={() => openFile(featured.id)} aria-label={featured.title}>
              <RecentPreview key={featured.id} {...featured} />
              <span className="ph-entry">
                <WorkbookIcon size={38} />
                <span className="ph-copy"><strong>{featured.title}</strong><small>{fileInfo(featured, false)}</small></span>
                {featured.starred && <I.starFill />}
              </span>
            </button>
            <button className="ph-more" aria-label={ui("{0} 更多", featured.title)} onClick={(e) => p.more(featured.id, e.currentTarget)}><I.more size={21} /></button>
          </div>}
          {p.failed && <div className="empty-hint" role="alert">{ui("列表加载失败")}　<button className="btn" onClick={p.reload}>{ui("重试")}</button></div>}
          {!p.failed && p.list === null && <PhoneLoading label={ui("正在加载表格")} />}
          {!p.failed && p.list?.length === 0 && <div className="empty-hint" role="status">{p.query ? ui("没有找到匹配的表格") :
            p.view === "trash" ? ui("回收站是空的") : p.view === "starred" ? ui("还没有收藏的表格") : <>
              <WorkbookIcon size={46} />
              <span>{ui("还没有表格")}</span>
              <button className="btn" disabled={p.creating} onClick={() => p.create()}>{ui("新建空白表格")}</button>
            </>}</div>}
          {!p.failed && <div className="ph-files">{p.list?.slice(featured ? 1 : 0).map((file) =>
            <div className="ph-file" key={file.id}>
              <button className="ph-entry" onClick={(e) => p.view === "trash" ? p.more(file.id, e.currentTarget) : openFile(file.id)}>
                <WorkbookIcon size={32} />
                <span className="ph-copy"><span>{file.title}</span><small>{fileInfo(file, p.view === "trash")}</small></span>
                {file.starred && <I.starFill />}
              </button>
              <button aria-label={ui("{0} 更多", file.title)} className="ph-more" onClick={(e) => p.more(file.id, e.currentTarget)}>
                <I.more size={21} />
              </button>
            </div>)}</div>}
        </>}
      </div>
    </main>
  );
}
