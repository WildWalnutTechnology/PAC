// 画板图形评论（飞书「在画板中评论与协作」）：画板块是编辑器里的节点视图，拿不到文档页的评论状态，
// 这里用一个很小的发布 / 订阅和窗口事件把两边接起来。
import { useSyncExternalStore } from "react";
import type { CommentThread } from "./api.js";

type State = { threads: CommentThread[]; activeId: string | null };
let state: State = { threads: [], activeId: null };
const subs = new Set<() => void>();

/** 文档页把评论线程和当前激活的线程发布给画板。 */
export function publishBoardThreads(threads: CommentThread[], activeId: string | null) {
  if (state.threads === threads && state.activeId === activeId) return;
  state = { threads, activeId };
  subs.forEach((f) => f());
}

const subscribe = (f: () => void) => {
  subs.add(f);
  return () => void subs.delete(f);
};

/** 画板订阅评论状态（所有画板共用一份，按 blockId 自己过滤）。 */
export function useBoardThreads(): State {
  return useSyncExternalStore(subscribe, () => state, () => state);
}

export type BoardCommentRequest = { pos: number; blockId: string; elementId: string; quote: string };

export const BOARD_COMMENT_EVENT = "pac-docs-board-comment";
export const ACTIVATE_THREAD_EVENT = "pac-docs-activate-thread";
export const BOARD_FOCUS_EVENT = "pac-docs-board-focus";

/** 画板工具条「评论」→ 文档页打开待发评论卡片。 */
export const requestBoardComment = (r: BoardCommentRequest) =>
  window.dispatchEvent(new CustomEvent(BOARD_COMMENT_EVENT, { detail: r }));

/** 点画板里的评论标记 → 文档页激活这条评论。 */
export const activateThread = (id: string) => window.dispatchEvent(new CustomEvent(ACTIVATE_THREAD_EVENT, { detail: id }));

/** 点评论卡片 → 对应画板选中并居中这个图形。 */
export const focusBoardElement = (blockId: string, elementId: string) =>
  window.dispatchEvent(new CustomEvent(BOARD_FOCUS_EVENT, { detail: { blockId, elementId } }));

type Leaf = { text: string };
const isLeaf = (v: any): v is Leaf => v && typeof v === "object" && typeof v.text === "string";

/** 元素里的文字（图形 text、连线 texts、导图 topic），用作评论引用。 */
export function elementText(el: any): string {
  const out: string[] = [];
  const walk = (v: any) => {
    if (Array.isArray(v)) return v.forEach(walk);
    if (!v || typeof v !== "object") return;
    if (isLeaf(v)) return void (v.text.trim() && out.push(v.text.trim()));
    for (const k in v) if (k !== "points" && k !== "id") walk(v[k]);
  };
  for (const k in el ?? {}) if (k !== "points" && k !== "id") walk(el[k]);
  return out.join(" ");
}
