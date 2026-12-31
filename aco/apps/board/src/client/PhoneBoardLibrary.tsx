import { ui, uiLocale } from "./i18n";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { I } from "@t3tools/pac-mindmap/icons";
import { apiUrl } from "./api";
import { useBoardSearch } from "./useBoardSearch";
import type { BoardMeta } from "./BoardSidebar";
import { BoardIcon } from "./BoardIcon";
import hero from "./board-hero.jpg";

export function BoardDialog({
  title,
  children,
  close,
  full,
  confirm,
  confirmLabel = ui("完成"),
  disabled = false,
  confirmDisabled = false,
}: {
  title: string;
  children: ReactNode;
  close: () => void;
  full?: boolean;
  confirm?: () => void;
  confirmLabel?: string;
  disabled?: boolean;
  confirmDisabled?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className="board-sheet"
      data-full={full || undefined}
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault();
        if (!disabled) close();
      }}
      onClick={(event) => {
        if (!disabled && event.target === ref.current) close();
      }}
    >
      <div>
        <header>
          <button
            type="button"
            className="board-circle"
            disabled={disabled}
            onClick={close}
            aria-label={ui("关闭")}
          >
            <BoardIcon icon="close" />
          </button>
          <h2>{title}</h2>
        </header>
        {children}
        {confirm && (
          <footer>
            <button type="button" disabled={disabled} onClick={close}>{ui("取消")}</button>
            <button type="button" disabled={disabled || confirmDisabled} onClick={confirm}>
              {confirmLabel}
            </button>
          </footer>
        )}
      </div>
    </dialog>
  );
}

export type PhoneBoardActions = {
  rename: (id: string, title: string) => Promise<void>;
  remove: (id: string) => Promise<void>;
};

export function BoardRecordActions({
  record,
  actions,
  close,
  children,
}: {
  record: { id: string; title: string };
  actions: PhoneBoardActions;
  close: () => void;
  children?: ReactNode;
}) {
  const [action, setAction] = useState<"menu" | "rename" | "remove">("menu");
  const [title, setTitle] = useState(record.title);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const apply = async () => {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    try {
      if (action === "rename") await actions.rename(record.id, title.trim());
      if (action === "remove") await actions.remove(record.id);
      close();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <BoardDialog
      title={action === "menu" ? record.title : action === "rename" ? ui("重命名") : ui("删除画板")}
      close={action === "menu" ? close : () => { setAction("menu"); setFailed(false); }}
      disabled={busy}
    >
      {action === "menu" ? (
        <>
          {children}
          <div className="board-group">
            <button type="button" onClick={() => setAction("rename")}>
              <BoardIcon icon="pen" />
              {ui("重命名")}
            </button>
            <button type="button" className="board-danger" onClick={() => setAction("remove")}>
              <BoardIcon icon="delete" />
              {ui("删除画板")}
            </button>
          </div>
        </>
      ) : (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void apply();
          }}
        >
          {action === "rename" ? (
            <input
              type="text"
              aria-label={ui("画板名称")}
              autoFocus
              required
              value={title}
              onChange={(event) => setTitle(event.currentTarget.value)}
              disabled={busy}
            />
          ) : (
            <p>{ui("确定删除「{0}」吗？删除后无法恢复。", record.title)}</p>
          )}
          {failed && <p role="alert">{ui("操作失败，请重新打开画板并重试。")}</p>}
          <footer>
            <button type="button" disabled={busy} onClick={() => { setAction("menu"); setFailed(false); }}>
              {ui("取消")}
            </button>
            <button
              type="submit"
              data-danger={action === "remove" || undefined}
              disabled={busy || (action === "rename" && !title.trim())}
            >
              {busy ? ui("处理中…") : action === "remove" ? ui("确认删除") : ui("保存")}
            </button>
          </footer>
        </form>
      )}
    </BoardDialog>
  );
}

function boardDate(iso?: string) {
  if (!iso) return "";
  const date = new Date(iso);
  if (!Number.isFinite(date.valueOf())) return "";
  const today = new Date();
  if (date.toDateString() === today.toDateString())
    return (
      ui("今天 {0}", date.toLocaleTimeString(uiLocale, { hour: "2-digit", minute: "2-digit", hour12: false }))
    );
  today.setDate(today.getDate() - 1);
  if (date.toDateString() === today.toDateString()) return ui("昨天");
  return date.toLocaleDateString(uiLocale, {
    month: "long",
    day: "numeric",
    ...(date.getFullYear() !== new Date().getFullYear() ? { year: "numeric" } : {}),
  });
}

function goHome() {
  if (window.parent !== window) {
    window.parent.postMessage({ type: "pac.app.home", appId: "pac.board" }, "*");
  } else {
    window.history.back();
  }
}

const starters = [
  { tool: "pen", label: ui("自由绘制") },
  { tool: "mind", label: ui("思维导图") },
  { tool: "text", label: ui("输入文字") },
] as const;
export type BoardStart = (typeof starters)[number]["tool"];

export function PhoneBoardLibrary({
  boards,
  ready,
  failed,
  stale,
  refresh,
  retry,
  create,
  importMap,
  open,
  actions,
  library,
}: {
  boards: BoardMeta[];
  library: { query: string | null; grid: boolean; scroll: number; beforeSearch: number };
  ready: boolean;
  failed: boolean;
  stale: boolean;
  refresh: () => void;
  retry: () => void;
  create: (kind?: BoardStart | boolean) => Promise<void>;
  importMap: () => void;
  open: (id: string, match?: BoardMeta["match"]) => Promise<unknown>;
  actions: PhoneBoardActions;
}) {
  const [query, setQuery] = useState(library.query);
  const list = useRef<HTMLElement>(null);
  const [menu, setMenu] = useState<BoardMeta>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [grid, setGrid] = useState(library.grid);
  const search = useRef<HTMLInputElement>(null);
  const searching = query !== null;
  const empty = ready && !boards.length && !searching;
  const closeSearch = () => {
    library.scroll = library.beforeSearch;
    setQuery(null);
  };
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = library.scroll;
  }, [library, searching]);
  const { items: visible, pending, failed: searchFailed } = useBoardSearch(boards, query);
  const [mapMenu, setMapMenu] = useState(false);
  const launch = async (item?: BoardMeta, tool?: BoardStart | boolean) => {
    if (busy) return;
    setError("");
    setBusy(true);
    Object.assign(library, { query, grid, scroll: list.current?.scrollTop ?? 0 });
    try {
      if (item) await open(item.id, item.match);
      else await create(tool);
    } catch {
      setError(item ? ui("画板打开失败，请重试。") : ui("新建画板失败，请重试。"));
    } finally {
      setBusy(false);
    }
  };
  return (
    <main ref={list} className="board-library" aria-busy={busy || (!ready && !failed)}>
      <header>
        {(searching || window.parent !== window || window.history.length > 1) && (
          <button type="button" className="board-circle" onClick={searching ? closeSearch : goHome} aria-label={ui("返回")}>
            <BoardIcon icon="back" />
          </button>
        )}
        {searching ? (
          <div className="board-search">
            <BoardIcon icon="search" />
            <input
              ref={search}
              type="search"
              aria-label={ui("搜索画板")}
              placeholder={ui("搜索画板或主题")}
              maxLength={4096}
              autoFocus={library.query === null}
              value={query}
              onChange={(event) => {
                setQuery(event.currentTarget.value);
                if (list.current) list.current.scrollTop = 0;
              }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === "Escape") closeSearch();
                if (event.key === "Enter" && query.trim() && visible.length) void launch(visible[0]);
                else if (event.key === "Enter") event.currentTarget.blur();
              }}
            />
            {query && (
              <button type="button" aria-label={ui("清除搜索")} onClick={() => { setQuery(""); search.current?.focus(); }}>
                <BoardIcon icon="close" size={18} />
              </button>
            )}
          </div>
        ) : ready && !empty && (
          <>
            <div className="board-pill board-library-actions">
              <button
                type="button"
                onClick={() => {
                  library.beforeSearch = list.current?.scrollTop ?? 0;
                  library.scroll = 0;
                  library.query = null;
                  setQuery("");
                }}
                aria-label={ui("搜索画板")}
              >
                <BoardIcon icon="search" />
              </button>
              <button type="button" onClick={() => setGrid(!grid)} aria-label={grid ? ui("切换为列表") : ui("切换为网格")}>
                <BoardIcon icon={grid ? "list" : "grid"} />
              </button>
            </div>
            <button
              type="button"
              disabled={busy}
              className="board-circle board-new"
              onClick={() => void launch()}
              aria-label={ui("新建画板")}
            >
              <BoardIcon icon="plus" size={24} />
            </button>
          </>
        )}
        {!searching && ready && (
          <button type="button" className="board-circle board-mind" disabled={busy} aria-label={ui("思维导图")} onClick={() => setMapMenu(true)}>
            <BoardIcon icon="mind" />
          </button>
        )}
      </header>
      {mapMenu && (
        <BoardDialog title={ui("思维导图")} close={() => setMapMenu(false)}>
          <div className="board-group">
            <button type="button" onClick={() => { setMapMenu(false); void launch(undefined, true); }}>
              <BoardIcon icon="mind" />{ui("新建思维导图")}
            </button>
            <button type="button" onClick={() => { setMapMenu(false); importMap(); }}>
              <I.upload size={21} />{ui("导入思维导图")}
            </button>
          </div>
        </BoardDialog>
      )}
      {!searching && <h1>PAC Board</h1>}
      {error && <p role="alert">{error}</p>}
      {failed || stale ? (
        <p role="alert">
          {failed ? ready ? ui("无法打开指定画板") : ui("画板列表加载失败") : ui("画板列表未更新")}{" "}
          <button type="button" onClick={failed ? retry : refresh}>{ui("重试")}</button>
        </p>
      ) : !ready ? (
        <p role="status">{ui("正在读取画板…")}</p>
      ) : null}
      {busy && <p role="status" className="board-progress">{ui("正在打开画板…")}</p>}
      {empty ? (
        <>
          <button type="button" className="board-hero" disabled={busy} onClick={() => void launch()}>
            <img alt="" src={hero} />
            <strong>{ui("新建画板")}</strong>
            <span className="board-circle"><BoardIcon icon="plus" size={26} /></span>
          </button>
          <h2>{ui("快速开始")}</h2>
          <div className="board-starters">
            {starters.map(({ tool, label }) => (
              <button key={tool} type="button" disabled={busy} onClick={() => void launch(undefined, tool)}>
                <BoardIcon icon={tool} size={28} />
                {label}
              </button>
            ))}
          </div>
        </>
      ) : searchFailed ? (
        <p role="alert">{ui("主题搜索失败，仅显示标题匹配。")}</p>
      ) : pending && !visible.length ? (
        <p role="status">{ui("搜索中…")}</p>
      ) : searching && !visible.length ? (
        <p role="status">{query ? ui("没有匹配的画板") : ui("还没有画板")}</p>
      ) : null}
      <ul data-grid={grid || undefined}>
        {visible.map((item) => (
          <li key={item.id}>
            <button
              type="button"
              className="board-open"
              aria-label={item.match
                ? item.title + (uiLocale === "zh" ? "，" : uiLocale === "ja" ? "、" : ", ") + item.match.snippet
                : item.title}
              disabled={busy}
              onClick={() => void launch(item)}
            >
              {item.elementCount === 0 ? (
                <span className="board-blank-preview" aria-hidden="true"><BoardIcon icon="pen" size={26} /></span>
              ) : (
                <img
                  loading="lazy"
                  alt=""
                  draggable={false}
                  src={apiUrl(`api/boards/${item.id}/thumb.svg?v=${item.version}`)}
                />
              )}
              <span className="board-caption">
                <strong>{item.title || ui("未命名画板")}</strong>
                {item.match ? <small>{item.match.snippet}</small> : <time dateTime={item.updatedAt}>{boardDate(item.updatedAt)}</time>}
              </span>
            </button>
            <button
              type="button"
              className="board-options"
              disabled={busy}
              aria-label={ui("更多操作，{0}", item.title)}
              onClick={() => setMenu(item)}
            >
              <BoardIcon icon="more" size={24} />
            </button>
          </li>
        ))}
      </ul>
      {menu && (
        <BoardRecordActions record={menu} actions={actions} close={() => setMenu(undefined)} />
      )}
    </main>
  );
}
