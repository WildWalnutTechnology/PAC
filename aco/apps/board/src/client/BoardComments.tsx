import { ui, uiLocale } from "./i18n";
import React, { useEffect, useRef, useState } from "react";
import { Dialog, type MindHost } from "@t3tools/pac-mindmap";
import { label, locate, type Topic } from "@t3tools/pac-mindmap/model";
import { api, ApiError } from "./api";

type Thread = {
  rootId: string;
  topicId: string;
  resolved: boolean;
  messages: { id: string; author: string; text: string; createdAt: string }[];
};
type Comments = { version: number; threads: Thread[] };

export function useBoardComments(boardId: string, root: Topic, refresh: number, flush: () => Promise<boolean>) {
  const path = "api/boards/" + boardId + "/mind-comments";
  const [data, setData] = useState<Comments>({ version: 0, threads: [] });
  const [failed, setFailed] = useState(false);
  const [id, setId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [text, setText] = useState("");
  const log = useRef<HTMLDivElement>(null);
  const current = id ? locate(root, id)?.node : undefined;
  const update = (next: Comments) => {
    setFailed(false);
    setData((previous) => previous.version < next.version ? next : previous);
  };
  useEffect(() => {
    const ctl = new AbortController();
    api(path, { signal: ctl.signal }).then(update, () => {
      if (!ctl.signal.aborted) setFailed(true);
    });
    return () => ctl.abort();
  }, [path, refresh]);
  const threads = data.threads.filter((thread) => thread.rootId === root.id);
  const thread = threads.find((entry) => entry.topicId === id);
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [id, thread?.messages.length]);
  function open(topicId: string) {
    setText("");
    setError("");
    setId(topicId);
  }
  const pins: NonNullable<MindHost["pins"]> = new Map();
  for (const t of threads) {
    if (!t.resolved) pins.set(t.topicId, {
      count: t.messages.length, ids: [], active: id === t.topicId, open: () => open(t.topicId),
    });
  }
  const close = () => { if (!busy) setId(""); };
  async function submit(resolved?: boolean) {
    if (busy || !current || (resolved === undefined && !text.trim())) return;
    setBusy(true);
    setError("");
    try {
      if (!await flush()) {
        setError(ui("画板尚未保存，请检查连接后重试。"));
        return;
      }
      const write = (expectedVersion: number) => api(path, {
        method: "POST",
        body: JSON.stringify({ rootId: root.id, topicId: id, expectedVersion,
          ...resolved === undefined ? { text } : { resolved } }),
      });
      let next: Comments;
      try {
        next = await write(data.version);
      } catch (e) {
        if (!(e instanceof ApiError) || e.status !== 409) throw e;
        update(e.body.latest);
        // Appending never drops an earlier reply. Resolve only what the author has seen.
        if (resolved !== undefined) {
          setError(ui("评论已有更新，请查看后再操作。"));
          return;
        }
        next = await write(e.body.latest.version);
      }
      update(next);
      setId("");
    } catch (e) {
      setError(e instanceof ApiError && e.status === 400 ? e.message : ui("没有保存评论，请重试。"));
    } finally {
      setBusy(false);
    }
  }
  const dialog = id && <Dialog className="board-thread" title={ui("主题评论")} close={close}>
    <form onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      <div className="mm-dialog-head"><strong>{ui("主题评论")}</strong>{thread?.resolved && <span>{ui("已解决")}</span>}</div>
      <div className="board-thread-title">{current ? label(current) : ui("此主题已删除")}</div>
      {thread && <div ref={log} role="log">
        {thread.messages.map((message) => <article key={message.id}>
          <b>{message.author}</b><time dateTime={message.createdAt}>{new Date(message.createdAt).toLocaleString(uiLocale)}</time>
          <p>{message.text}</p>
        </article>)}
      </div>}
      <textarea autoFocus aria-label={ui("评论内容")} rows={3} placeholder={thread ? ui("回复讨论…") : ui("写下评论…")}
        maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} disabled={busy || !current}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing && e.key === "Enter") {
            e.preventDefault();
            void submit();
          }
        }} />
      {(error || failed) && <div role="alert">{error || ui("暂时无法刷新评论，请检查网络连接。")}</div>}
      <div className="mm-dialog-actions">
        {thread && <button type="button" disabled={busy || !current || !!text.trim()}
          onClick={() => void submit(!thread.resolved)}>{thread.resolved ? ui("重新打开") : ui("标记解决")}</button>}
        <button type="button" onClick={close} disabled={busy}>{ui("取消")}</button>
        <button type="submit" className="mm-primary" disabled={busy || !current || !text.trim()}>{ui("发送")}</button>
      </div>
    </form>
  </Dialog>;
  return { comment: (topic: Topic) => open(topic.id), pins, dialog };
}
