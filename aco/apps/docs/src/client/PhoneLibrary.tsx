import { ui, uiLocale } from "./i18n.js";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { DocMeta } from "./api.js";
import { coverStyle } from "./data.js";
import { I } from "./icons.js";
import { Menu, type MenuEntry, fullTime, relTime } from "./ui.js";

export type LibraryTab = "home" | "library" | "starred" | "trash";
export type PhoneOrder = "default" | "modified" | "name";

const tabs = [
  ["home", ui("最近")],
  ["library", ui("文档库")],
  ["starred", ui("收藏")],
  ["trash", ui("回收站")],
] as const;
const orderLabels = { default: ui("默认顺序"), modified: ui("最近修改"), name: ui("按名称") };

export function PhoneListStatus({ failed, retry }: { failed: boolean; retry: () => void }) {
  return failed ? (
    <div className="pd-empty" role="alert">
      {ui("列表加载失败")}
      <button className="pd-button pd-retry" onClick={retry}>{ui("重试")}</button>
    </div>
  ) : (
    <div className="pd-loading" role="status" aria-label={ui("正在加载文档")}>
      <span aria-hidden /><span aria-hidden />
    </div>
  );
}

export function PhoneCards({ docs, list, open, menu, recent, empty, order = "default", create }: {
  docs: DocMeta[];
  list: boolean;
  open: (id: string) => void;
  menu: (doc: DocMeta) => ReactNode;
  recent?: boolean;
  empty: string;
  order?: PhoneOrder;
  create?: () => void;
}) {
  if (!docs.length) return (
    <div className="pd-empty" role="status">
      {create ? <I.docBlue size={36} /> : <I.star size={32} />}
      <span>{empty}</span>
      {create && <button className="pd-button pd-retry" onClick={create}>{ui("新建空白文档")}</button>}
    </div>
  );
  const rows = order === "default" ? docs : [...docs].sort((a, b) => order === "modified"
    ? b.updatedAt.localeCompare(a.updatedAt)
    : (a.title || ui("未命名文档")).localeCompare(b.title || ui("未命名文档"), uiLocale, { numeric: true }));
  return (
    <div className={list ? "pd-files list" : "pd-files"}>
      {rows.map((doc) => {
        const when = recent && order !== "modified" ? doc.viewedAt || doc.createdAt : doc.updatedAt;
        return (
          <article className="pd-card" key={doc.id}>
            <button className="pd-button pd-open" onClick={() => open(doc.id)}>
              <span className="pd-cover" style={coverStyle(doc.cover, doc.coverY, "thumbnail") ?? undefined}>
                {!doc.cover && (doc.isFolder ? <I.folder size={28} /> : doc.icon || <I.docBlue size={28} />)}
                {doc.shortcutOf && <span className="pd-shortcut">↗</span>}
              </span>
              <span className="pd-file-info">
                <b>{doc.title || ui("未命名文档")}</b>
                <span className="pd-meta">
                  {doc.starred && <I.starFill size={14} />}
                  <time dateTime={when} title={fullTime(when)}>{relTime(when)}</time>
                </span>
              </span>
            </button>
            {menu(doc)}
          </article>
        );
      })}
    </div>
  );
}

export function PhoneLibrary({
  loaded, failed, visitorState, retry, positions, list, onListChange, order, onOrderChange,
  tab, folder, onTab, onBack, notices, createItems, onSearch, menu, children,
}: {
  loaded: boolean;
  failed: boolean;
  visitorState: "loading" | "failed" | "ready";
  retry: () => void;
  positions: Map<string, number>;
  list: boolean;
  onListChange: (list: boolean) => void;
  order: PhoneOrder;
  onOrderChange: (order: PhoneOrder) => void;
  tab: LibraryTab;
  folder: DocMeta | null;
  onTab: (next: LibraryTab) => void;
  onBack: () => void;
  createItems: MenuEntry[];
  onSearch: () => void;
  notices: ReactNode;
  menu: MenuEntry[];
  children: (list: boolean, trashQuery: string) => ReactNode;
}) {
  const [trashQuery, setTrashQuery] = useState("");
  const [sheet, setSheet] = useState<{ anchor: HTMLElement; create: boolean } | null>(null);
  const browser = useRef<HTMLDivElement>(null);
  const section = folder?.id ?? tab;
  useLayoutEffect(() => {
    const node = browser.current;
    if (!node) return;
    node.scrollTop = positions.get(section) ?? 0;
    return () => { positions.set(section, node.scrollTop); };
  }, [positions, section]);
  const hasError = failed || (tab === "home" && visitorState === "failed");
  const pending = !loaded || (tab === "home" && visitorState === "loading");
  const display: MenuEntry[] = tab === "trash" ? [] : [
    { label: list ? ui("卡片视图") : ui("列表视图"), icon: list ? <I.grid /> : <I.bullet />, onClick: () => onListChange(!list) },
    { label: ui("排序"), icon: <I.clock />, submenu: (Object.keys(orderLabels) as PhoneOrder[]).map((value) => ({
      label: value === "default" && tab === "home" ? ui("最近打开") : orderLabels[value],
      checked: value === order,
      onClick: () => {
        onOrderChange(value);
        if (browser.current) browser.current.scrollTop = 0;
      },
    })) },
    "-",
  ];
  return (
    <section className="pd-library">
      <header className="pd-library-head">
        <button className="pd-button" aria-label={ui("返回")} onClick={onBack}><I.chevronLeft size={24} /></button>
        <h1>{folder?.title || "PAC Docs"}</h1>
        {notices}
        <button className="pd-button pd-create" aria-label={ui("新建")} onClick={(event) => setSheet({ anchor: event.currentTarget, create: true })}>
          <I.plus size={18} /><span>{ui("新建")}</span>
        </button>
      </header>
      {sheet && <Menu anchor={sheet.anchor} phoneTitle={sheet.create ? ui("新建") : ui("文档选项")}
        items={sheet.create ? createItems : [...display, ...menu]} onClose={() => setSheet(null)} />}
      <div ref={browser} key={section} className={tab === "trash" ? "pd-browser pd-trash" : "pd-browser"}>
        <div className="pd-library-tools">
          {tab === "trash" ? (
            <label className="pd-library-search">
              <I.search size={19} />
              <input type="search" value={trashQuery} aria-label={ui("搜索回收站")} placeholder={ui("搜索回收站")}
                onChange={(event) => setTrashQuery(event.target.value)} />
            </label>
          ) : <button className="pd-button pd-library-search" aria-label={ui("搜索文档或粘贴链接")} onClick={onSearch}>
            <I.search size={19} /><span>{uiLocale === "zh" ? ui("搜索文档或粘贴链接") : ui("搜索")}</span>
          </button>}
          <button className="pd-button pd-options" aria-label={ui("更多")} aria-haspopup="dialog"
            onClick={(event) => setSheet({ anchor: event.currentTarget, create: false })}>
            <I.more size={23} />
          </button>
        </div>
        {!folder && <nav aria-label={ui("文档导航")}>
          {tabs.map(([id, label]) => (
            <button key={id} className="pd-button" aria-current={tab === id ? "page" : undefined}
              onClick={() => { if (id !== tab) onTab(id); }}>{label}</button>
          ))}
        </nav>}
        {tab !== "trash" && (pending || hasError)
          ? <PhoneListStatus failed={hasError} retry={retry} />
          : children(list, trashQuery)}
      </div>
    </section>
  );
}
