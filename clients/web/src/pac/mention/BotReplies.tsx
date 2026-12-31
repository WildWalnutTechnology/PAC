import type { EnvironmentId } from "@t3tools/contracts";
import { SPACE } from "@t3tools/pac-contracts";
import { useGT } from "gt-react";
import { BotIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { usePacApiFor } from "../usePacApi";
import { onInvitationRegistered, botInvites, type BotInvite } from "./botMentions";

interface Props {
  environmentId: EnvironmentId;
  messageId: string;
}

export function BotReplies({ text, ...props }: Props & { text: string }) {
  if (!text.includes("pac-bot")) return null;
  return botInvites(text).bots.map((bot) => (
    <Reply
      key={JSON.stringify([props.environmentId, props.messageId, bot.projectId, bot.botId])}
      {...props}
      bot={bot}
    />
  ));
}

function Reply({
  environmentId,
  messageId,
  bot: { projectId, botId, label },
}: Props & { bot: BotInvite }) {
  const api = usePacApiFor(environmentId);
  const gt = useGT();
  const [reply, setReply] = useState<{ text: string; status: string } | null>(null);
  const [retry, setRetry] = useState(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Poll the remote Bot conversation only while this invitation is visible and pending.
  useEffect(() => {
    if (!api) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: number;
    let attempts = retry > 0 ? 4 : 0;
    async function refresh() {
      if (!api) return;
      try {
        const result = await api.get<{ text: string; status: string } | null>(
          SPACE.collaboration(projectId),
          {
            query: { botId, invitation: messageId },
            signal,
          },
        );
        if (signal.aborted) return;

        // Optimistic bubbles can mount before the turn has been accepted.
        if (!result && ++attempts >= 5) {
          setReply({ status: "missing", text: "" });
          return;
        }
        setReply(result);
        if (
          !result ||
          result.status === "queued" ||
          result.status === "running" ||
          result.status === "waiting"
        )
          timer = window.setTimeout(
            () => void refresh(),
            result?.status === "waiting" ? 10000 : 2000,
          );
      } catch {
        if (!signal.aborted) setReply({ status: "missing", text: "" });
      }
    }
    const unsubscribe = onInvitationRegistered((message, bot) => {
      if (message === messageId && bot === botId) setRetry((n) => n + 1);
    });
    void refresh();
    return () => {
      unsubscribe();
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [api, botId, projectId, messageId, retry]);
  const pending = !reply || reply.status === "running";
  return (
    <div className="my-2 min-w-0 text-sm">
      <div className="flex items-center gap-1 text-muted-foreground">
        <BotIcon size={14} />
        {label}
        {!api
          ? gt`Offline`
          : reply?.status === "queued"
            ? gt`Queued`
            : pending
              ? gt`Thinking…`
              : reply.status === "waiting"
                ? gt`Waiting for approval`
                : reply.status === "failed"
                  ? gt`Task failed`
                  : !reply.text
                    ? gt`Reply unavailable`
                    : null}
        {!pending && reply.status !== "queued" && !reply.text && (
          <button
            type="button"
            className="underline"
            onClick={() => setRetry((n) => n + 1)}
          >{gt`Refresh`}</button>
        )}
      </div>
      {reply?.text && (
        <div className="mt-1 whitespace-pre-wrap break-words" dir="auto">
          {reply.text}
        </div>
      )}
    </div>
  );
}
