import { ui } from "./i18n.js";
import { useMemo, useSyncExternalStore } from "react";
import { mentionIds } from "../shared/comments.js";
import { COMMENT_IMAGE_BYTES, IMAGE_TYPES, MAX_COMMENT_IMAGES } from "../shared/commentImages.js";
import type { CommentBody, CommentUpload, ImageBox } from "./api.js";

export type Person = { id: string; label: string };
type Draft = { text: string; picked: Person[]; sending: boolean; images: CommentUpload[] };
const empty: Draft = { text: "", picked: [], sending: false, images: [] };

// 文末和侧栏可同时显示同一条评论，筛选还会临时卸载输入框。
// 草稿和发送锁都按当前文档会话、讨论保存，不写进 Y.Doc 或浏览器存储。
function createDraft() {
  let current = empty;
  const listeners = new Set<() => void>();
  const publish = (next: Draft) => {
    current = next;
    listeners.forEach((fn) => fn());
  };
  return {
    subscribe(fn: () => void) {
      listeners.add(fn);
      return () => { listeners.delete(fn); };
    },
    snapshot: () => current,
    edit(text: string, person?: Person) {
      if (current.sending) return;
      const picked = current.picked.filter((p) => text.includes("@" + p.label) && p.label !== person?.label);
      if (person) picked.push(person);
      publish({ ...current, text, picked });
    },
    attach(add: CommentUpload[]) {
      if (current.sending) throw new Error(ui("上一条评论正在发送，请稍后再试"));
      const images = [...current.images, ...add];
      if (images.length > MAX_COMMENT_IMAGES) throw new Error(ui("每条评论最多添加 {0} 张图片", MAX_COMMENT_IMAGES));
      if (images.some(({ file }) => !IMAGE_TYPES.includes(file.type) || !file.size)) throw new Error(ui("请选择 PNG、JPEG、GIF 或 WebP 图片"));
      if (images.reduce((sum, { file }) => sum + file.size, 0) > COMMENT_IMAGE_BYTES) throw new Error(ui("评论图片合计不能超过 10 MB"));
      publish({ ...current, images });
    },
    update(image: CommentUpload, boxes?: ImageBox[]) {
      if (current.sending) return;
      const images = boxes ? current.images.map((item) => item === image ? { ...item, boxes } : item)
        : current.images.filter((item) => item !== image);
      publish({ ...current, images });
    },
    async send(people: Person[], submit: (body: CommentBody) => Promise<unknown> | undefined) {
      const draft = current;
      if ((!draft.text.trim() && !draft.images.length) || draft.sending) return;
      publish({ ...draft, sending: true });
      try {
        const pending = submit({ text: draft.text.trim(), mentions: mentionIds(draft.text, people, draft.picked), images: draft.images });
        if (!pending) throw new Error(ui("正在连接文档，请稍后重试"));
        await pending;
        publish(empty);
      } catch (error) {
        publish(draft);
        throw error;
      }
    },
  };
}

export type CommentDrafts = Map<string, ReturnType<typeof createDraft>>;

export function getDraft(drafts: CommentDrafts, key: string) {
  const draft = drafts.get(key) ?? createDraft();
  drafts.set(key, draft);
  return draft;
}

export function useCommentDraft(drafts?: CommentDrafts, key?: string) {
  const store = useMemo(() => drafts && key ? getDraft(drafts, key) : createDraft(), [drafts, key]);
  const state = useSyncExternalStore(store.subscribe, store.snapshot);
  return { ...state, edit: store.edit, send: store.send, attach: store.attach, update: store.update };
}
