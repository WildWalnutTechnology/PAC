import { ui, uiLocale } from "./i18n.js";
import { useState, type ReactNode } from "react";
import type { DocMeta } from "./api.js";
import { coverStyle } from "./data.js";
import { I } from "./icons.js";
import { Menu, type MenuEntry, relTime } from "./ui.js";

export type LibraryTab = "home" | "library" | "starred" | "trash";

const tabs = [
  { id: "home", label: ui("最近"), title: ui("最近打开"), Icon: I.clock },
  { id: "library", label: ui("文档"), title: ui("我的文档库"), Icon: I.copy },
  { id: "starred", label: ui("收藏"), title: ui("收藏"), Icon: I.star },
  { id: "trash", label: ui("回收站"), title: ui("回收站"), Icon: I.trash },
] as const;

function recentTime(iso: string) {
  const date = new Date(iso);
  const today = new Date();
  const days = Math.round((today.setHours(0, 0, 0, 0) - date.setHours(0, 0, 0, 0)) / 86400000);
  if (!days) return relTime(iso);
  if (days === 1) return ui("昨天");
  if (days < 5) return date.toLocaleDateString(uiLocale, { weekday: "short" });
  return date.toLocaleDateString(uiLocale, { month: "long", day: "numeric", year: days > 365 ? "numeric" : undefined });
}

export function PhoneCards({ docs, list, open, menu, recent, empty }: {
  docs: DocMeta[];
  list: boolean;
  open: (id: string) => void;
  menu: (doc: DocMeta) => ReactNode;
  recent?: boolean;
  empty: string;
}) {
  if (!docs.length) return <div className="pd-empty">{empty}</div>;
  return (
    <div className={list ? "pd-files list" : "pd-files"}>
      {docs.map((doc) => {
        const when = recent ? doc.viewedAt || doc.createdAt : doc.updatedAt;
        return (
          <article className="pd-card" key={doc.id}>
            <button className="pd-button pd-open" onClick={() => open(doc.id)}>
              <span className="pd-cover" style={coverStyle(doc.cover, doc.coverY, "thumbnail") ?? undefined}>
                {!doc.cover && (doc.isFolder ? <I.folder size={34} /> : doc.icon || <I.doc size={34} />)}
                {doc.shortcutOf && <span className="pd-shortcut">↗</span>}
              </span>
              <span className="pd-file-info">
                <b>{doc.title || ui("未命名文档")}</b>
                <time dateTime={when}>{recentTime(when)}</time>
              </span>
            </button>
            {menu(doc)}
          </article>
        );
      })}
    </div>
  );
}

export function PhoneLibrary({ tab, folder, onTab, onBack, onTemplates, onSearch, notices, menu, children }: {
  tab: LibraryTab;
  folder: DocMeta | null;
  onTab: (next: LibraryTab) => void;
  onBack: () => void;
  onTemplates: () => void;
  onSearch: () => void;
  notices: ReactNode;
  menu: MenuEntry[];
  children: (list: boolean) => ReactNode;
}) {
  const [more, setMore] = useState<HTMLElement | null>(null);
  const [list, setList] = useState(false);
  const home = tab === "home";
  return (
    <section className="pd-library">
      <header className="pd-header">
        <button className="pd-circle" title={ui("返回")} onClick={onBack}><I.chevronLeft size={21} /></button>
        <div className="pd-header-end">
          {notices}
          <button className="pd-circle" title={ui("更多")} onClick={(e) => setMore(e.currentTarget)}><I.more size={23} /></button>
          <button className="pd-circle" title={ui("搜索")} onClick={onSearch}><I.search size={21} /></button>
        </div>
      </header>
      {more && <Menu anchor={more} placement="bottom-end" items={menu} onClose={() => setMore(null)} />}
      <div key={folder?.id ?? tab} className={tab === "trash" ? "pd-browser pd-trash" : "pd-browser"}>
        <h1>{folder?.title || (home ? "PAC Docs" : tabs.find((t) => t.id === tab)?.title)}</h1>
        {home && (
          <button className="pd-button pd-banner" onClick={onTemplates}>
            <b>{ui("从模板开始")}</b>
            <span>{ui("会议纪要、周报和需求")}</span>
          </button>
        )}
        {tab !== "trash" && (
          <div className="pd-section-title">
            {home && <h2>{ui("最近打开")}</h2>}
            <button className="pd-button" onClick={() => setList(!list)}>{list ? ui("卡片") : ui("列表")}</button>
          </div>
        )}
        {children(list)}
      </div>
      <div className="pd-dock">
        <nav aria-label={ui("文档导航")}>
          {tabs.map(({ id, label, Icon }) => (
            <button key={id} className="pd-button" aria-current={tab === id ? "page" : undefined} onClick={() => onTab(id)}>
              <Icon size={23} />{label}
            </button>
          ))}
        </nav>
        <button className="pd-circle" title={ui("新建文档")} onClick={onTemplates}><I.plus size={25} /></button>
      </div>
    </section>
  );
}
