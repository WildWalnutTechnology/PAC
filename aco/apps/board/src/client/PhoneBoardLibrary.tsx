import { ui, uiLocale } from "./i18n";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { I } from "@t3tools/pac-mindmap/icons";
import { apiUrl } from "./api";
import { useBoardSearch } from "./useBoardSearch";
import type { BoardMeta } from "./BoardSidebar";
import { BoardIcon } from "./BoardIcon";

export function BoardDialog({
  title,
  children,
  close,
  full,
  confirm,
  disabled = false,
  confirmDisabled = false,
}: {
  title: string;
  children: ReactNode;
  close: () => void;
  full?: boolean;
  confirm?: () => void;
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
          {confirm && (
            <button
              type="button"
              className="board-circle"
              disabled={disabled || confirmDisabled}
              onClick={confirm}
              aria-label={ui("完成")}
            >
              <BoardIcon icon="check" />
            </button>
          )}
        </header>
        {children}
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
      close={close}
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
          <button
            className="board-primary"
            type="submit"
            data-danger={action === "remove" || undefined}
            disabled={busy || (action === "rename" && !title.trim())}
          >
            {busy ? ui("处理中…") : action === "remove" ? ui("确认删除") : ui("保存")}
          </button>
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

export function PhoneBoardLibrary({
  boards,
  ready,
  failed,
  retry,
  create,
  importMap,
  open,
  actions,
}: {
  boards: BoardMeta[];
  ready: boolean;
  failed: boolean;
  retry: () => void;
  create: (mind?: boolean) => Promise<void>;
  importMap: () => void;
  open: (id: string, match?: BoardMeta["match"]) => Promise<unknown>;
  actions: PhoneBoardActions;
}) {
  const [query, setQuery] = useState<string | null>(null);
  const [menu, setMenu] = useState<BoardMeta>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [grid, setGrid] = useState(false);
  const { items: visible, pending, failed: searchFailed } = useBoardSearch(boards, query);
  const launch = async (item?: BoardMeta, mind?: boolean) => {
    if (busy) return;
    setError("");
    setBusy(true);
    try {
      if (item) await open(item.id, item.match);
      else await create(mind);
    } catch {
      setError(item ? ui("画板打开失败，请重试。") : ui("新建画板失败，请重试。"));
    } finally {
      setBusy(false);
    }
  };
  return (
    <main className="board-library" aria-busy={busy || !ready}>
      <header>
        {(window.parent !== window || window.history.length > 1) && (
          <button type="button" className="board-circle" onClick={goHome} aria-label={ui("返回")}>
            <BoardIcon icon="back" />
          </button>
        )}
        <button type="button" className="board-circle board-create-map" disabled={busy || !ready}
          aria-label={ui("新建思维导图")} onClick={() => void launch(undefined, true)}>
          <BoardIcon icon="mind" />
        </button>
        <button type="button" className="board-circle" disabled={busy || !ready} aria-label={ui("导入思维导图")} onClick={importMap}>
          <I.upload size={21} />
        </button>
        <button
          type="button"
          className="board-circle"
          onClick={() => setQuery(query === null ? "" : null)}
          aria-label={query === null ? ui("搜索画板") : ui("关闭搜索")}
        >
          <BoardIcon icon={query === null ? "search" : "close"} />
        </button>
        <button
          type="button"
          disabled={busy || !ready}
          className="board-circle"
          onClick={() => void launch()}
          aria-label={ui("新建画板")}
        >
          <BoardIcon icon="plus" />
        </button>
      </header>
      <h1>PAC Board</h1>
      {query === null ? (
        <button
          type="button"
          className="board-hero"
          disabled={busy || !ready}
          onClick={() => void launch()}
        >
          <strong>{ui("新建画板")}</strong>
          <span className="board-circle">
            <BoardIcon icon="plus" size={26} />
          </span>
        </button>
      ) : (
        <label className="board-search">
          <BoardIcon icon="search" />
          <input
            type="search"
            aria-label={ui("搜索画板")}
            placeholder={ui("搜索画板或主题")}
            maxLength={4096}
            autoFocus
            value={query}
            onChange={(event) => setQuery(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (event.key === "Enter" && query.trim() && visible.length) void launch(visible[0]);
              if (event.key === "Escape") setQuery(null);
            }}
          />
        </label>
      )}
      <div className="board-list-title">
        <h2>{ui("我的画板")}</h2>
        <button
          type="button"
          aria-label={grid ? ui("切换为列表") : ui("切换为网格")}
          onClick={() => setGrid(!grid)}
        >
          {grid ? ui("网格") : ui("列表")}
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {failed ? (
        <p role="alert">
          {ui("画板加载失败")}{" "}
          <button type="button" onClick={retry}>
            {ui("重试")}
          </button>
        </p>
      ) : !ready ? (
        <p role="status">{ui("加载中…")}</p>
      ) : searchFailed ? (
        <p role="alert">{ui("主题搜索失败，仅显示标题匹配。")}</p>
      ) : pending && !visible.length ? (
        <p role="status">{ui("搜索中…")}</p>
      ) : !visible.length ? (
        <p role="status">{query ? ui("没有匹配的画板") : ui("还没有画板")}</p>
      ) : null}
      <ul data-grid={grid || undefined}>
        {visible.map((item) => (
          <li key={item.id}>
            <button
              type="button"
              className="board-open"
              aria-label={item.match ? item.title + "，" + item.match.snippet : item.title}
              disabled={busy}
              onClick={() => void launch(item)}
            >
              <img
                loading="lazy"
                alt=""
                draggable={false}
                src={apiUrl(`api/boards/${item.id}/thumb.svg?v=${item.version}`)}
              />
              <span>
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
