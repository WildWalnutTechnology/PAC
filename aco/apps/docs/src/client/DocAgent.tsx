import { ui } from "./i18n.js";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Editor } from "@tiptap/react";
import type { HocuspocusProvider } from "@hocuspocus/provider";
import { createPacAppBridge } from "@t3tools/pac-app-sdk/browser";
import { discussionRevision, documentRevision, documentSelection } from "./agentSelection.js";
import { toast } from "./ui.js";
import { domSelection } from "./textSelection.js";

type Range = { from: number; to: number };
type AgentAction = {
  instruction: string;
  threadId?: string;
  targetRange?: Range;
  mode?: "write" | "translate" | "translateCopy";
};

export function useDocAgent({ editor, docId, title, provider, enabled, saved, editable }: {
  editor: Editor | null;
  docId: string;
  title: string;
  provider: HocuspocusProvider;
  enabled: boolean;
  saved: boolean;
  editable: boolean;
}) {
  const available = window.parent !== window && enabled && !!globalThis.crypto?.subtle;
  const ready = available && saved;
  const [preparing, setPreparing] = useState(false);
  const generation = useRef(0);
  useLayoutEffect(() => {
    return () => { generation.current++; };
  }, [ready, editable, editor, docId]);
  // Only mounted after the server has confirmed this document and Yjs has synced. Defer
  // the full-body digest while typing and invalidate in-flight results on any later change.
  useEffect(() => {
    if (window.parent === window) return;
    const host = createPacAppBridge({ appId: "pac.docs", debounceMs: 0 });
    if (!ready || !editor) {
      host.reportContext({});
      return () => host.dispose();
    }
    const context = { target: docId, title };
    let generation = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      const seq = ++generation;
      clearTimeout(timer);
      host.reportContext(context);
      timer = setTimeout(async () => {
        if (editor.isDestroyed) return;
        const { doc: before, selection } = editor.state;
        const range = editable ? selection : domSelection(editor);
        if (!range) return;
        const ref = await documentSelection(provider, range.from, range.to).catch(() => null);
        if (seq !== generation || !ref || editor.isDestroyed || !provider.isSynced ||
            provider.unsyncedChanges || editor.state.doc !== before || !selection.eq(editor.state.selection)) return;
        host.reportContext({ ...context, selection: ref });
      }, 300);
    };
    schedule();
    editor.on("update", schedule);
    editor.on("selectionUpdate", schedule);
    if (!editable) document.addEventListener("selectionchange", schedule);
    return () => {
      ++generation;
      clearTimeout(timer);
      editor.off("update", schedule);
      editor.off("selectionUpdate", schedule);
      document.removeEventListener("selectionchange", schedule);
      host.reportContext({});
      host.dispose();
    };
  }, [ready, docId, title, editable, editor, provider]);

  const submit = async ({ instruction, mode, targetRange, threadId }: AgentAction) => {
    if (!available) return toast(ui("请在 PAC 中打开有访问权限的文档"));
    if (!ready || !editor || editor.isDestroyed || preparing) return toast(ui("请等文档同步完成后再试"));
    if (mode && mode !== "translateCopy" && !editable) return toast(ui("请先切换到编辑模式"));
    const doc = editor.state.doc;
    const seq = generation.current;
    setPreparing(true);
    try {
      const ref = targetRange ? await documentSelection(provider, targetRange.from, targetRange.to) : null;
      const revision = targetRange ? ref?.revision : await documentRevision(provider);
      const version = threadId ? await discussionRevision(provider, threadId) : null;
      if (seq !== generation.current || editor.isDestroyed) return;
      if (threadId && !version) return toast(ui("讨论已变化，请重新打开后再试"));
      if (!revision || !provider.isSynced || provider.unsyncedChanges || editor.state.doc !== doc) {
        toast(ui("请等文档同步后，重新选择不超过 50 个内容块"));
        return;
      }
      // PAC 的会话草稿只含定位信息和用户指令。精确选区须按原版本向 Docs 读取。
      const args = targetRange
        ? JSON.stringify({ id: docId, range: targetRange, expectedRevision: revision })
        : JSON.stringify({ id: docId, expectedRevision: revision });
      const action = mode ? {
        translate: ui("用 {0} 把译文作为新段落插在返回的最后一个块之后，带原 {1}。", "block.insert", "expectedRevision"),
        translateCopy: ui("只用 {0} 新建译文，不修改原文档。", "doc.create"),
        write: ui("写入已有文档时带原 {0}。", "expectedRevision"),
      }[mode] : ui("仅在对话中回答，不要修改文档。");
      const read = threadId
        ? ui("{0} {1} 读取指定讨论", "comment.list", JSON.stringify({ docId, threadId, expectedRevision: revision, expectedCommentsRevision: version }))
        : ui("{0} {1} 读取{2}", "doc.read", args, targetRange ? ui("指定范围") : ui("全文"));
      const prompt = [instruction, ui("请先用 {0}。版本变化时请先让我重新确认。", read), action].join("\n");
      const host = createPacAppBridge({ appId: "pac.docs" });
      try {
        const posted = host.askAgent({ target: docId, ...(ref ? { selection: ref } : {}), prompt });
        if (posted) {
          toast(ui("已添加到对话草稿，确认后发送"));
        } else toast(ui("请在 PAC 中打开文档后再试"));
      } finally {
        host.dispose();
      }
    } catch {
      toast(ui("无法读取文档版本，请重试"), "error");
    } finally {
      setPreparing(false);
    }
  };

  return {
    available, ready: ready && !!editor && !preparing,
    discuss: (threadId: string) => submit({
      threadId,
      instruction: ui("请只根据这条评论中的引用和回复，归纳共识、待确认的问题和下一步，起草一条可以直接回复的简短消息。不要代我发表或解决评论。"),
    }),
    summary: () => submit({
      mode: "write",
      instruction: ui("请在文首插入高亮块（{0}，emoji ✨），首行加粗写「AI 速览」，用 3–6 条要点概括全文的结论、关键数据和待办。已有速览时更新它。", "callout"),
    }),
    translate: (lang: string) => submit({
      mode: "translateCopy",
      instruction: ui("请将全文翻译成{0}，在同一目录下新建译文文档。标题为原标题的译文加「（{1}）」。保留结构、图片、链接和小组件，不翻译代码和专有名词。完成后告诉我新文档的链接。", ui(lang), ui(lang)),
    }),
    translateSelection: (lang: string) => {
      if (!editor) return;
      const { from, to } = domSelection(editor) ?? editor.state.selection;
      if (from === to) return toast(ui("请先选中要翻译的文字"));
      return submit({ targetRange: { from, to }, mode: "translate", instruction: ui("请把选中的文字翻译成{0}。", ui(lang)) });
    },
  };
}
