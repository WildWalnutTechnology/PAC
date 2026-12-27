import { SPACE, type SpaceConversation } from "@t3tools/pac-contracts";
import { T, useGT } from "gt-react";
import { ArrowUpIcon, LoaderCircleIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "~/components/ui/button";
import { Textarea } from "~/components/ui/textarea";
import { randomUUID } from "~/lib/utils";
import type { PacApi } from "../api";

// Keep the last fetched collaboration thread per connection so switching back
// to a Space Bot shows its conversation immediately while refreshing in the background.
const conversationCache = new WeakMap<PacApi, Map<string, SpaceConversation>>();

function readCachedSpaceChat(api: PacApi, key: string): SpaceConversation | undefined {
  return conversationCache.get(api)?.get(key);
}

function writeCachedSpaceChat(api: PacApi, key: string, data: SpaceConversation) {
  let byKey = conversationCache.get(api);
  if (!byKey) {
    byKey = new Map();
    conversationCache.set(api, byKey);
  }
  byKey.set(key, data);
}

interface Props {
  api: PacApi;
  projectId: string;
  botId: string;
  name: string;
}

export function SpaceBotChat({ api, projectId, botId, name }: Props) {
  const gt = useGT();
  const path = SPACE.collaboration(projectId);
  const cacheKey = `${path}:${botId}`;
  const [snapshot, setSnapshot] = useState<{
    readonly api: PacApi;
    readonly key: string;
    readonly data: SpaceConversation;
  }>();
  const conversation =
    snapshot?.api === api && snapshot.key === cacheKey
      ? snapshot.data
      : readCachedSpaceChat(api, cacheKey);
  const [draft, setDraft] = useState("");
  const [retry, setRetry] = useState<{ text: string; requestId: string }>();
  const [sending, setSending] = useState(false);
  const [disconnected, setDisconnected] = useState(false);
  const refresh = useRef<(() => void) | null>(null);
  const pending = useRef(false);
  const log = useRef<HTMLDivElement>(null);
  const last = conversation?.messages.at(-1);
  const running = conversation?.status === "running";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- ACO completes turns asynchronously. Suspend reads during writes so old replies cannot overwrite the receipt.
  useEffect(() => {
    if (sending) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: number;
    async function update() {
      try {
        const data = await api.get<SpaceConversation>(path, { query: { botId }, signal });
        if (signal.aborted || pending.current) return;
        writeCachedSpaceChat(api, cacheKey, data);
        setDisconnected(false);
        setSnapshot({ api, key: cacheKey, data });
        timer = window.setTimeout(() => void update(), data.status === "running" ? 1500 : 10000);
      } catch {
        if (signal.aborted || pending.current) return;
        setDisconnected(true);
        refresh.current = () => {
          window.clearTimeout(timer);
          refresh.current = null;
          void update();
        };
        timer = window.setTimeout(refresh.current, 10000);
      }
    }
    void update();
    return () => {
      refresh.current = null;
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [api, path, botId, cacheKey, sending]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Follow new messages without scrolling on every poll.
  useLayoutEffect(() => {
    if (log.current && (last?.id || last?.text)) log.current.scrollTop = log.current.scrollHeight;
  }, [last?.id, last?.text]);
  async function send() {
    const text = draft.trim();
    if (
      !text ||
      pending.current ||
      !conversation ||
      disconnected ||
      running ||
      conversation.status === "waiting"
    )
      return;
    const requestId = retry?.text === text ? retry.requestId : randomUUID();
    pending.current = true;
    setSending(true);
    try {
      const data = await api.post<SpaceConversation>(path, {
        kind: "send",
        botId,
        text,
        requestId,
      });
      writeCachedSpaceChat(api, cacheKey, data);
      setSnapshot({ api, key: cacheKey, data });
      setRetry(undefined);
      setDraft("");
    } catch {
      setRetry({ text, requestId });
    }
    pending.current = false;
    setSending(false);
  }
  const ask = gt`Message` + " · " + name;
  return (
    <>
      <div
        ref={log}
        role="log"
        aria-label={name}
        data-space-chat=""
        className="min-h-0 flex-1 space-y-6 overflow-y-auto overscroll-contain px-4 py-5 text-pac-sm leading-6"
      >
        {!conversation && !disconnected && (
          <LoaderCircleIcon className="size-4 animate-spin" aria-label={gt`Loading…`} />
        )}
        {conversation?.status === "idle" && !conversation.messages.length && (
          <div className="flex h-full flex-col items-center justify-center text-center">
            <p className="font-medium">{gt`No messages yet`}</p>
            <p className="text-xs text-pac-muted">
              <T>Send a message to start the conversation.</T>
            </p>
          </div>
        )}
        {conversation?.messages.map((message) => (
          <p
            key={message.id}
            className={
              message.role === "user"
                ? "ms-auto w-fit max-w-[92%] rounded-2xl bg-muted px-3.5 py-2 whitespace-pre-wrap wrap-anywhere"
                : "whitespace-pre-wrap wrap-anywhere"
            }
          >
            {message.text}
          </p>
        ))}
      </div>
      <div className="space-y-2 p-3 pt-0 text-xs text-pac-muted">
        {disconnected && (
          <div role="alert">
            {gt`Could not load messages.`}{" "}
            <Button
              size="sm"
              variant="ghost-muted"
              onClick={() => refresh.current?.()}
            >{gt`Retry`}</Button>
          </div>
        )}
        {retry?.text === draft.trim() && (
          <p role="alert">{gt`Delivery unconfirmed. Retry to check this message.`}</p>
        )}
        {running && <p role="status">{gt`Running`}</p>}
        {conversation?.status === "waiting" && (
          <p role="status">{gt`Open BOTS to review the approval request.`}</p>
        )}
        {conversation?.status === "failed" && (
          <p role="alert">{gt`Task failed. Check BOTS for details.`}</p>
        )}
        <form
          className="rounded-2xl border border-border bg-pac-card p-2 text-foreground focus-within:border-pac-focus"
          onSubmit={(event) => {
            event.preventDefault();
            void send();
          }}
        >
          <Textarea
            unstyled
            rows={2}
            className="block [&_textarea]:resize-none"
            value={draft}
            maxLength={16000}
            aria-label={ask}
            placeholder={ask}
            readOnly={sending}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (
                event.key === "Enter" &&
                !event.shiftKey &&
                !event.nativeEvent.isComposing &&
                event.keyCode !== 229
              ) {
                event.preventDefault();
                void send();
              }
            }}
          />
          <div className="flex justify-end">
            <Button
              type="submit"
              size={retry?.text === draft.trim() ? "sm" : "icon-sm"}
              aria-label={retry?.text === draft.trim() ? gt`Retry` : gt`Send`}
              disabled={
                !conversation ||
                disconnected ||
                sending ||
                running ||
                conversation.status === "waiting" ||
                !draft.trim()
              }
            >
              {sending ? (
                <LoaderCircleIcon className="size-4 animate-spin" />
              ) : retry?.text === draft.trim() ? (
                gt`Retry`
              ) : (
                <ArrowUpIcon />
              )}
            </Button>
          </div>
        </form>
      </div>
    </>
  );
}
