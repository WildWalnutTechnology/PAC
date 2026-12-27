import { ui } from "./i18n";
import { useEffect, useState } from "react";
import { request } from "./api";
import { I } from "./icons";
import { PhoneIcons } from "./PhoneIcons";
import { Thumbnail, type Template } from "./TemplatePreview";
import { useDark } from "./theme";
import type { Sheet, Summary, Workbook } from "./types";
import { relativeTime } from "./ui";

type View = "recent" | "starred" | "trash";
const sections = [["recent", ui("表格"), PhoneIcons.grid], ["starred", ui("收藏"), PhoneIcons.star], ["trash", ui("回收站"), PhoneIcons.trash]] as const;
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
  return sheets ? <div className="ph-preview" aria-hidden><Thumbnail sheets={sheets} /></div> : null;
}

function fileInfo(file: Summary, trash: boolean) {
  const time = relativeTime(trash ? file.deletedAt : file.updatedAt);
  if (!file.size) return time;
  const size = file.size < 1048576 ? `${Math.ceil(file.size / 1024)} KB` : `${(file.size / 1048576).toFixed(1)} MB`;
  return `${time} · ${size}`;
}

export function PhoneHome(p: {
  openLink: React.ReactNode;
  view: View; select: (view: View) => void; list: Summary[] | null; query: string; search: (text: string) => void;
  onOpen: (id: string) => void; failed: boolean; reload: () => void; more: (id: string, anchor: HTMLElement) => void;
  templates: Template[]; templateFailed: boolean; retryTemplates: () => void; personal: boolean;
  preview: (id: string) => void; creating: boolean; create: (id?: string) => void; upload: () => void;
}) {
  const [library, setLibrary] = useState(false);
  const [searching, setSearching] = useState(!!p.query);
  const [templateQuery, setTemplateQuery] = useState("");
  const query = library ? templateQuery : p.query;
  const search = library ? setTemplateQuery : p.search;
  const title = library ? ui("模板中心") : p.view === "recent" ? "PAC Sheets" : p.view === "trash" ? ui("回收站") : ui("收藏");
  const matching = p.templates.filter((t) => [t.title, t.description].some((value) => value.includes(templateQuery.trim())));
  const featured = p.view === "recent" && !p.query && !p.failed && p.list?.[0];
  const embedded = window.parent !== window;
  const exitSearch = () => { setSearching(false); search(""); };
  const back = () => {
    if (searching) exitSearch();
    else if (library) setLibrary(false);
    else if (p.view !== "recent") p.select("recent");
    else if (embedded) window.parent.postMessage({ type: "pac.app.home", appId: "pac.sheets" }, "*");
    else window.history.back();
  };

  return (
    <main className={`ph-home${library ? " ph-library" : ""}`}>
      <header className="ph-home-top">
        {(searching || library || p.view !== "recent" || embedded || window.history.length > 1) &&
          <button className="ph-circle" aria-label={ui("返回")} onClick={back}><I.chevronLeft size={21} /></button>}
        <span className="tb-flex" />
        {!library && <button className="ph-circle" aria-label={ui("导入表格文件")} disabled={p.creating} onClick={p.upload}><I.more size={23} /></button>}
        <button className="ph-circle" aria-label={searching ? ui("取消搜索") : ui("搜索")} onClick={() => searching ? exitSearch() : setSearching(true)}>
          {searching ? <I.close size={21} /> : <I.search size={21} />}
        </button>
      </header>
      <div className="ph-home-scroll" key={library ? "library" : p.view}>
        {searching ? <label className="ph-search">
          <I.search size={20} />
          <input type="search" aria-label={library ? ui("搜索模板") : ui("搜索表格")} placeholder={library ? ui("搜索模板") : ui("搜索表格")}
            autoFocus value={query} onChange={(e) => search(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Escape" && !e.nativeEvent.isComposing) exitSearch(); }} />
        </label> : <h1>{title}</h1>}
        {library ? <>
          <button className="ph-action" aria-label={ui("新建空白表格")} disabled={p.creating} onClick={() => p.create()}><I.plus size={20} /> {ui("空白表格")}</button>
          <div className="ph-section">
            <h2>{ui("从模板开始")}</h2>
            {p.personal && <button disabled={p.creating} onClick={() => p.preview("mine")}>{ui("个人模板")}</button>}
          </div>
          {p.templateFailed ? <button className="btn" onClick={p.retryTemplates}>{ui("重试加载模板")}</button> :
            !matching.length && <p className="empty-hint" role="status">{templateQuery ? ui("没有找到匹配的模板") : ui("加载中…")}</p>}
          {matching.map((t) => {
            const [Icon, color, detail] = templateInfo[t.id] ?? [I.template, t.color, t.description];
            return <button className="ph-template" key={t.id} disabled={p.creating}
              onClick={() => t.preview?.length ? p.preview(t.id) : p.create(t.id)}>
              <span style={{ backgroundColor: `${color}17`, color }}><Icon size={48} /></span>
              <span className="ph-copy"><strong>{t.title}</strong><small>{detail}</small></span>
              <I.chevronRight size={20} />
            </button>;
          })}
          <button className="ph-import" disabled={p.creating} onClick={p.upload}><PhoneIcons.upload size={19} /> {ui("导入表格")}</button>
        </> : p.openLink || <>
          {featured && <div className="ph-feature">
            <button className="ph-feature-open" onClick={() => p.onOpen(featured.id)} aria-label={featured.title}>
              <RecentPreview key={featured.id} {...featured} />
              <span className="ph-entry">
                <WorkbookIcon size={46} />
                <span className="ph-copy"><strong>{featured.title}</strong><small>{ui("{0} · 已同步", relativeTime(featured.updatedAt))}</small></span>
              </span>
            </button>
            <button className="ph-more" aria-label={ui("更多")} onClick={(e) => p.more(featured.id, e.currentTarget)}><I.more size={21} /></button>
          </div>}
          <div className="ph-section">
            <h2>{p.query ? ui("搜索结果") : p.view === "recent" ? ui("全部表格") : title}</h2>
            <button disabled={p.creating} onClick={() => { exitSearch(); setLibrary(true); }}>{ui("模板中心")}</button>
          </div>
          {p.failed && <div className="empty-hint" role="alert">{ui("列表加载失败")}　<button className="btn" onClick={p.reload}>{ui("重试")}</button></div>}
          {!p.failed && p.list === null && <p className="empty-hint" role="status">{ui("加载中…")}</p>}
          {!p.failed && p.list?.length === 0 && <p className="empty-hint">{p.query ? ui("没有找到匹配的表格") :
            p.view === "trash" ? ui("回收站是空的") : p.view === "starred" ? ui("还没有收藏的表格") : ui("轻点右下角的 ＋ 新建表格")}</p>}
          {p.list?.slice(featured && p.list.length > 1 ? 1 : 0).map((file) =>
            <div className="ph-file" key={file.id}>
              <button className="ph-entry" onClick={(e) => p.view === "trash" ? p.more(file.id, e.currentTarget) : p.onOpen(file.id)}>
                <WorkbookIcon size={32} />
                <span className="ph-copy"><span>{file.title}</span><small>{fileInfo(file, p.view === "trash")}</small></span>
                {file.starred && <I.starFill />}
              </button>
              <button aria-label={ui("{0} 更多", file.title)} className="ph-more" onClick={(e) => p.more(file.id, e.currentTarget)}>
                {p.view === "trash" ? <I.more size={19} /> : <I.chevronRight />}
              </button>
            </div>)}
        </>}
      </div>
      {!library && <footer className="ph-dock">
        <nav aria-label={ui("表格列表")}>
          {sections.map(([id, label, Icon]) => <button key={id} aria-current={id === p.view ? "page" : undefined}
            onClick={() => { exitSearch(); p.select(id); }}><Icon size={22} />{label}</button>)}
        </nav>
        <button className="ph-circle" aria-label={ui("新建空白表格")} disabled={p.creating} onClick={() => p.create()}><I.plus size={25} /></button>
      </footer>}
    </main>
  );
}
