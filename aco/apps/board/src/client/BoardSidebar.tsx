import { ui, uiLocale } from "./i18n";
import { appVisitorLabel, fileTime } from "@t3tools/pac-app-sdk/locale";
// 左侧画板列表：搜索、新建、缩略图行、行内重命名、右键菜单、收起/展开。
import React, { useEffect, useRef, useState } from "react";
import { I } from "@t3tools/pac-mindmap/icons";
import { apiUrl } from "./api";
import { useBoardSearch } from "./useBoardSearch";

export type BoardMeta = {
  id: string; title: string; version: number; elementCount: number;
  match?: { rootId: string; topicId: string; snippet: string };
  updatedAt?: string; updatedBy?: { kind: string; id: string; label: string };
};

function relTime(iso?: string): string {
  return fileTime(uiLocale, iso, true);
}

const collapseKey = (narrow: boolean) => `pac-board-sidebar-collapsed:${narrow ? "narrow" : "wide"}`;
export const loadCollapsed = (narrow: boolean) => {
  try {
    const v = localStorage.getItem(collapseKey(narrow));
    if (v != null) return v === "1";
  } catch { }
  return narrow;
};
export const saveCollapsed = (narrow: boolean, v: boolean) => {
  try { localStorage.setItem(collapseKey(narrow), v ? "1" : "0"); } catch { }
};

function Row(props: {
  board: BoardMeta;
  active: boolean;
  renaming: boolean;
  onOpen: (id: string) => void;
  onStartRename: (id: string | null) => void;
  onRename: (id: string, title: string) => void;
  onDelete: (id: string) => void;
}) {
  const { board: b } = props;
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [title, setTitle] = useState(b.title);
  const who = b.updatedBy && appVisitorLabel(ui, b.updatedBy);
  const meta = [relTime(b.updatedAt), `v${b.version}`, who].filter(Boolean).join(" · ");

  const openMenu = (x: number, y: number) => setMenu({
    x: Math.max(8, Math.min(x, window.innerWidth - 144)),
    y: Math.max(8, Math.min(y, window.innerHeight - 116)),
  });

  return (
    <div className="tree-item">
      <div
        className={`tree-row board-row ${props.active ? "active" : ""}`}
        onClick={() => { if (!props.renaming) props.onOpen(b.id); }}
        onContextMenu={(e) => { e.preventDefault(); openMenu(e.clientX, e.clientY); }}
      >
        <img
          className="board-thumb"
          src={apiUrl(`api/boards/${b.id}/thumb.svg?v=${b.version}`)}
          alt=""
          draggable={false}
        />
        {props.renaming ? (
          <input
            className="tree-rename"
            autoFocus
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onClick={(e) => e.stopPropagation()}
            onBlur={() => props.onRename(b.id, title.trim() || b.title)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "Enter") (e.target as HTMLInputElement).blur();
              if (e.key === "Escape") props.onStartRename(null);
            }}
          />
        ) : (
          <button type="button" className="board-text" aria-current={props.active || undefined}>
            <span className="tree-title" title={b.title}>{b.title || ui("（无标题）")}</span>
            <span className="board-meta-line" title={b.match?.snippet}>{b.match?.snippet ?? meta}</span>
          </button>
        )}
        <button
          className="tree-btn"
          aria-label={ui("更多")}
          title={ui("更多")}
          onClick={(e) => { e.stopPropagation(); openMenu(e.clientX, e.clientY); }}
        >⋯</button>
      </div>
      {menu && (
        <>
          <div className="ctx-mask" onClick={() => setMenu(null)} onContextMenu={(e) => { e.preventDefault(); setMenu(null); }} />
          <div className="ctx-menu" style={{ left: menu.x, top: menu.y }}>
            <button className="ctx-item" onClick={() => { setMenu(null); setTitle(b.title); props.onStartRename(b.id); }}>{ui("重命名")}</button>
            <button className="ctx-item danger" onClick={() => { setMenu(null); if (window.confirm(ui("删除「{0}」？不可恢复。", b.title))) props.onDelete(b.id); }}>{ui("删除")}</button>
          </div>
        </>
      )}
    </div>
  );
}

export function BoardSidebar(props: {
  boards: BoardMeta[];
  currentId: string;
  compact: boolean;
  onToggle: (v: boolean) => void;
  onOpen: (id: string, match?: BoardMeta["match"]) => Promise<void>;
  onNew: (mind?: boolean) => Promise<void>;
  onImport: () => void;
  onRename: (id: string, title: string) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}) {
  const closeButton = useRef<HTMLButtonElement>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const run = async (action: () => Promise<void>) => {
    setFailed(false);
    setBusy(true);
    try { await action(); } catch { setFailed(true); } finally { setBusy(false); }
  };
  useEffect(() => {
    if (props.compact) closeButton.current?.focus({ preventScroll: true });
  }, [props.compact]);
  const [query, setQuery] = useState("");
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const { items: list, pending, failed: searchFailed } = useBoardSearch(props.boards, query);

  return (
    <div className="sidebar" aria-label={ui("画板列表")} role={props.compact ? "dialog" : "navigation"}
      aria-modal={props.compact || undefined}
      onKeyDown={(event) => {
        if (props.compact && event.key === "Escape" && !renamingId) props.onToggle(true);
      }}>
      <div className="sidebar-head">
        <div className="sidebar-title-row">
          <span className="sidebar-title">PAC Board</span>
          <button
            ref={closeButton}
            className="sidebar-collapse"
            aria-label={ui("收起侧栏")}
            title={ui("收起侧栏")}
            onClick={() => props.onToggle(true)}
          >{props.compact ? "×" : "‹"}</button>
        </div>
        <input
          className="search"
          aria-label={ui("搜索画板")}
          placeholder={ui("搜索画板或主题")}
          maxLength={4096}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === "Enter" && query.trim() && list.length && !busy) {
              e.preventDefault();
              void run(() => props.onOpen(list[0].id, list[0].match));
            } else if (e.key === "Escape" && query) {
              e.stopPropagation();
              setQuery("");
            }
          }}
        />
        <div className="board-create">
          <button className="new-doc" disabled={busy} onClick={() => run(props.onNew)}>{ui("＋ 新建画板")}</button>
          <button className="new-doc" disabled={busy} onClick={() => run(() => props.onNew(true))}>＋ {ui("思维导图")}</button>
          <button className="new-doc board-map-import" aria-label={ui("导入思维导图")} title={ui("导入思维导图或大纲")} disabled={busy} onClick={props.onImport}>
            <I.upload size={16} />
          </button>
        </div>
        {failed && <span className="board-list-failure" role="alert">{ui("操作失败，请重试。")}</span>}
        {searchFailed && <span className="board-list-failure" role="alert">{ui("主题搜索失败，仅显示标题匹配。")}</span>}
      </div>
      <div className="tree">
        {list.map((b) => (
          <Row
            key={b.id}
            board={b}
            active={b.id === props.currentId}
            renaming={renamingId === b.id}
            onOpen={(id) => run(() => props.onOpen(id, b.match))}
            onStartRename={setRenamingId}
            onRename={(id, title) => {
              setRenamingId(null);
              if (title !== b.title) void run(() => props.onRename(id, title));
            }}
            onDelete={(id) => run(() => props.onDelete(id))}
          />
        ))}
        {list.length === 0 && <div className="sidebar-empty" role="status">{pending ? ui("搜索中…") : query ? ui("没有匹配的画板") : ui("没有画板")}</div>}
      </div>
    </div>
  );
}

export function SidebarCollapsedButton(props: { title: string; onToggle: (v: boolean) => void }) {
  return (
    <button
      className="sidebar-reopen"
      aria-label={ui("展开画板列表")}
      title={ui("展开画板列表")}
      onClick={() => props.onToggle(false)}
    >
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
        <rect x="3" y="4" width="18" height="16" rx="3" />
        <path d="M9 4v16" />
      </svg>
      <span>{props.title}</span>
    </button>
  );
}
