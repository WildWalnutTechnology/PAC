import {
  FILES,
  type FileMeta,
  WORK,
  type LocalTextResult,
  type WorkOverview,
} from "@t3tools/pac-contracts";
import { useGT, useLocale } from "gt-react";
import {
  ArrowLeftIcon,
  ArrowUpIcon,
  BotIcon,
  ChevronRightIcon,
  LoaderCircleIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "~/components/ui/button";
import { Textarea } from "~/components/ui/textarea";
import { useClientSettings } from "~/hooks/useSettings";
import { useFilesystemReadAccess } from "~/state/filesystem";
import { randomUUID } from "~/lib/utils";
import { beginSubmission } from "../analytics";
import { formatFullTimestamp } from "~/timestampFormat";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import {
  boardContext,
  boardRecords,
  withSnapshots,
  boardPrompt,
  focusResult,
  readBoardAnswer,
  resolveBoardQuery,
  versionsOf,
  type BoardFocus,
  type BoardReply,
} from "./spaceBoard.logic";
import type { SpaceEvent, SpaceOverview, SpaceOverviewInput } from "./spaceOverview.types";
import { decisionBase, type WorkTimeline } from "./spaceWorkDecisions.logic";
import { treeRecords } from "./spaceWorkTree.logic";

interface Turn {
  id: string;
  question: string;
  reply: BoardReply;
  local: boolean;
}

// Its own hook, so that moving the ruler, typing and loading states reuse these (React Compiler
// caches nothing that plain functions use on both sides of another hook).
function useBoardRecords(
  environmentId: SpaceOverviewInput["environmentId"],
  { nodes, events, quotes, workTurns }: SpaceOverview,
  meta: FileMeta | undefined,
) {
  const { canReadFiles } = useFilesystemReadAccess(environmentId);
  const data = { nodes, events, ...(quotes && { quotes }), ...(workTurns && { workTurns }) };
  const records = withSnapshots(boardRecords(data), data, canReadFiles ? meta : undefined);
  const rows = treeRecords(data, records);
  const timeline: WorkTimeline = { records: rows, clockAt: decisionBase(data, rows) };
  return { canReadFiles, records, timeline };
}

export function useBoardChat(
  project: SpaceOverviewInput,
  overview: SpaceOverview,
  focus: BoardFocus | null,
  display: (focus: BoardFocus | null) => void,
) {
  const [meta, setMeta] = useState<FileMeta>();
  const { canReadFiles, records, timeline } = useBoardRecords(
    project.environmentId,
    overview,
    meta,
  );
  const [history, setHistory] = useState<Turn[]>([]);
  const [draft, setDraft] = useState("");
  const [lookup, setLookup] = useState<{
    question: string;
    focus: BoardFocus | null;
    controller: AbortController;
  } | null>(null);
  const pending = lookup?.focus === focus ? lookup.question : "";
  const request = useRef<AbortController | null>(null);
  const members = overview.bots?.filter((bot) => overview.team?.members.includes(bot.botId)) ?? [];
  const lead = members.find((bot) => bot.botId === overview.team?.leadId);
  const active = records.find((e) => e.id === focus?.id);
  const path = active?.output?.path;
  const loadedPath = meta?.entry?.path;
  const api = project.api;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancel a file history read as soon as another result is opened.
  useEffect(() => {
    if (!path || !canReadFiles || loadedPath === path) return;
    const controller = new AbortController();
    const { signal } = controller;
    void api
      .get<FileMeta>(FILES.meta, { query: { path }, signal })
      .then((data) => {
        if (!signal.aborted && data?.entry?.path === path) setMeta(data);
      })
      .catch(() => {
        /* Registered results remain available if the original moved. */
      });
    return () => controller.abort();
  }, [path, canReadFiles, api, loadedPath]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- navigation and manual version changes supersede unanswered lookups.
  useEffect(() => {
    if (!lookup || lookup.focus !== focus) return;
    const controller = request.current;
    return () => {
      controller?.abort();
      if (request.current === controller) request.current = null;
    };
  }, [focus, lookup]);
  function show(reply: BoardReply) {
    if (reply.kind === "focus") display(reply.focus);
    if (reply.kind === "board") display(null);
  }
  async function send(
    question: string,
    intent?: "why" | "compare" | "source",
    choice?: { turn: Turn; reply: BoardReply },
  ) {
    const q = question.trim();
    if (!q || request.current) return;
    // A clarification selects an existing result and does not submit a new query.
    const finish = choice ? undefined : beginSubmission(project.environmentId, "space_board_query");
    if (!intent && !choice) setDraft("");
    let reply =
      choice?.reply ??
      (active && intent
        ? focusResult(records, active, intent, focus)
        : resolveBoardQuery(records, focus, q));
    let local = false;
    let failed = false;
    const needsHistory =
      (reply.kind === "missing" || reply.kind === "unavailable") &&
      reply.event.output?.path &&
      loadedPath !== reply.event.output.path &&
      canReadFiles;
    if ((reply.kind === "none" && records.length) || needsHistory) {
      const controller = new AbortController();
      request.current = controller;
      setLookup({ question: q, focus, controller });
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(18000)]);
      try {
        if ((reply.kind === "missing" || reply.kind === "unavailable") && reply.event.output) {
          const path = reply.event.output.path;
          const data = await api.get<FileMeta>(FILES.meta, { query: { path }, signal });
          if (!signal.aborted && data?.entry?.path === path) {
            setMeta(data);
            reply = focusResult(
              withSnapshots(records, overview, data),
              reply.event,
              reply.intent,
              focus,
            );
          }
        } else {
          // The project-agent send route dispatches work. This isolated text-only
          // route has no provider session, filesystem tools or task queue.
          const info = await project.api.get<WorkOverview>(WORK.list, { signal });
          if (info.localText && !signal.aborted) {
            const prompt = boardPrompt(records, focus, q, project.name, lead?.name);
            const result = await project.api.post<LocalTextResult>(
              WORK.localText,
              { text: prompt.text, maxTokens: 4096 },
              { signal },
            );
            if (!signal.aborted) {
              reply = readBoardAnswer(records, focus, prompt.candidates, result.text);
              local = reply.kind === "focus";
            }
          }
        }
      } catch {
        // Older computers may not expose local text inference.
        failed = true;
      }
      if (controller.signal.aborted) {
        finish?.("cancelled");
        setLookup((current) => (current?.controller === controller ? null : current));
        return;
      }
      if (signal.aborted) failed = true;
      request.current = null;
      setLookup(null);
    }
    const id = randomUUID();
    setHistory((past) =>
      choice
        ? past.map((item) => (item === choice.turn ? { ...item, reply } : item))
        : [...past.slice(-39), { id, question: q, reply, local }],
    );
    show(reply);
    finish?.(failed ? "failure" : "success");
  }
  function choose(turn: Turn, event: SpaceEvent) {
    if (turn.reply.kind !== "choose" || request.current) return;
    const target = records.find((e) => e.id === event.id);
    const reply: BoardReply = target
      ? focusResult(records, target, turn.reply.intent, focus)
      : { kind: "none" };
    void send(turn.question, undefined, { turn, reply });
  }
  return {
    draft,
    setDraft,
    pending,
    history,
    send,
    active,
    lead,
    project,
    members,
    supervisorId: overview.team?.leadId ?? null,
    choose,
    overview,
    records,
    timeline,
    display,
  };
}

type Chat = ReturnType<typeof useBoardChat>;

function useAnswer(chat: Chat) {
  const gt = useGT();
  const format = useClientSettings((s) => s.timestampFormat);
  return (reply: BoardReply) => {
    switch (reply.kind) {
      case "board":
        return gt`Project overview`;
      case "readonly":
        return gt`I can look up project records and compare versions here. No tasks were started.`;
      case "missing":
        return gt`No earlier version was recorded for this result.`;
      case "unavailable":
        return gt`No snapshot is available for this version.`;
      case "choose":
        return gt`Which result did you mean?`;
      case "none":
        return gt`I couldn’t match that to a project record. Try a file name or select a result.`;
      case "focus": {
        const e = reply.event;
        if (reply.intent === "why") {
          const { quotes, notes, records } = boardContext(
            chat.overview,
            e,
            versionsOf(chat.records, e),
          );
          const quote = quotes[0];
          if (quote)
            return (
              <>
                {gt`Here are the original messages near this version.`}
                <blockquote className="mt-2 line-clamp-4 border-s-2 border-border ps-3 text-pac-muted">
                  {quote.title}
                </blockquote>
              </>
            );
          if (chat.overview.loading) return gt`Loading…`;
          return notes.length || records.length
            ? gt`I found related records, but no explicit reason.`
            : gt`I couldn’t find a recorded reason for this version.`;
        }
        if (reply.intent === "source") {
          const names = e.nodeIds
            .map((id) => chat.overview.nodes.find((n) => n.id === id))
            .filter((n) => n?.kind === "session" || n?.kind === "bot")
            .map((n) => (n?.kind === "bot" ? gt`Bot` : gt`Threads`) + " · " + n?.label);
          return (
            [e.actor, ...names, e.model && gt`Model` + " · " + e.model]
              .filter(Boolean)
              .join("\n") || gt`No source was recorded.`
          );
        }
        if (reply.intent === "compare")
          return gt`Earlier version on the left, newer version on the right.`;
        return e.title + " · " + formatFullTimestamp(e.date, format);
      }
    }
  };
}

export function SpaceBoardChat({
  chat,
  onClose,
  select,
}: {
  chat: Chat;
  onClose: () => void;
  select: (id: string) => void;
}) {
  const gt = useGT();
  const recipients = chat.overview.canDispatch ? chat.members.filter((bot) => !bot.paused) : [];
  const options = [
    { value: "", label: gt`Project search` },
    ...recipients.map((bot) => ({
      value: bot.botId,
      label: bot === chat.lead ? gt`Supervisor bot` + " · " + bot.name : bot.name,
    })),
  ];
  return (
    <>
      <div className="flex min-h-11 shrink-0 items-center gap-2 border-b border-border px-3">
        <Button size="sm" variant="ghost-muted" aria-label={gt`Back to BOTS`} onClick={onClose}>
          <ArrowLeftIcon />
          {gt`BOTS`}
        </Button>
        <BotIcon size={19} className="text-pac-muted" />
        <div className="mr-auto min-w-0 max-w-64 truncate text-sm font-medium">
          {recipients.length ? (
            <Select
              items={options}
              value=""
              onValueChange={(value) => {
                if (value) select(value);
              }}
            >
              <SelectTrigger aria-label={gt`Choose a bot`}>
                <SelectValue />
              </SelectTrigger>
              <SelectPopup alignItemWithTrigger={false}>
                {options.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          ) : (
            gt`Project search`
          )}
        </div>
        <span className="text-xs text-pac-muted">{gt`Read only`}</span>
      </div>
      <ProjectSearch chat={chat} />
    </>
  );
}

function ProjectSearch({ chat }: { chat: Chat }) {
  const gt = useGT();
  const locale = useLocale();
  const answer = useAnswer(chat);
  const log = useRef<HTMLDivElement>(null);
  const active = chat.active;
  const name = gt`Project search`;
  const versions = active ? versionsOf(chat.records, active) : [];
  const ask = gt`Ask about this project…`;
  const format = useClientSettings((s) => s.timestampFormat);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follow new turns without moving the board's reading position.
  useLayoutEffect(() => {
    if (log.current && (chat.history.length || chat.pending))
      log.current.scrollTop = log.current.scrollHeight;
  }, [chat.history, chat.pending]);
  const suggestions = active
    ? [
        ...(versions.length > 1
          ? [{ label: gt`Compare versions`, intent: "compare" as const }]
          : []),
        { label: gt`Why was this changed?`, intent: "why" as const },
        { label: gt`Who made this?`, intent: "source" as const },
      ]
    : [];
  return (
    <>
      <div
        ref={log}
        data-space-chat=""
        role="log"
        aria-label={name}
        className="min-h-0 flex-1 space-y-6 overflow-y-auto overscroll-contain px-4 py-5 text-pac-sm leading-6"
      >
        {!chat.history.length && !chat.pending && (
          <p className="text-pac-muted">{gt`Find a result, compare versions or ask why something changed.`}</p>
        )}
        {chat.history.map((turn) => (
          <div key={turn.id} className="space-y-3">
            <p className="ms-auto w-fit max-w-[92%] rounded-2xl bg-muted px-3.5 py-2 whitespace-pre-wrap wrap-anywhere">
              {turn.question}
            </p>
            <div className="whitespace-pre-wrap wrap-anywhere">
              <span className="mb-1 block text-xs text-pac-muted">
                {turn.local ? gt`Local model` : gt`Project search`}
              </span>
              {answer(turn.reply)}
              {turn.reply.kind === "choose" &&
                turn.reply.matches.map((e) => (
                  <button
                    type="button"
                    key={e.id}
                    className="mt-1 flex w-full items-center gap-2 rounded-lg p-2 text-left hover:bg-muted"
                    onClick={() => chat.choose(turn, e)}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{e.title}</span>
                      <span className="block truncate text-xs text-pac-muted">
                        {e.output?.path ?? new Date(e.date).toLocaleString(locale)}
                      </span>
                    </span>
                    <ChevronRightIcon size={14} />
                  </button>
                ))}
            </div>
          </div>
        ))}
        {chat.pending && (
          <div className="space-y-3">
            <p className="ms-auto w-fit max-w-[92%] rounded-2xl bg-muted px-3.5 py-2 wrap-anywhere">
              {chat.pending}
            </p>
            <LoaderCircleIcon className="size-4 animate-spin" aria-label={gt`Loading…`} />
          </div>
        )}
      </div>
      <div className="p-3 pt-0">
        {suggestions.length > 0 && (
          <div className="mb-2 flex flex-wrap gap-1">
            {suggestions.map(({ label: q, intent }) => (
              <Button
                key={q}
                variant="ghost-muted"
                size="sm"
                disabled={!!chat.pending}
                onClick={() => void chat.send(q, intent)}
              >
                {q}
              </Button>
            ))}
          </div>
        )}
        <form
          className="rounded-2xl border border-border bg-pac-card p-2 focus-within:border-pac-focus"
          onSubmit={(e) => {
            e.preventDefault();
            void chat.send(chat.draft);
          }}
        >
          {active && (
            <div
              data-space-reference={active.id}
              className="mb-1 flex items-center gap-1 rounded-lg bg-foreground/5 ps-2 text-xs text-pac-muted"
            >
              <span className="min-w-0 flex-1 py-1.5">
                <span className="line-clamp-2 text-foreground wrap-anywhere">{active.title}</span>
                <time className="mt-0.5 block tabular-nums" dateTime={active.date}>
                  {formatFullTimestamp(active.date, format)}
                </time>
              </span>
              <Button
                size="icon-sm"
                variant="ghost-muted"
                type="button"
                aria-label={gt`Show all work`}
                onClick={() => chat.display(null)}
              >
                <XIcon />
              </Button>
            </div>
          )}
          <Textarea
            unstyled
            rows={2}
            className="block [&_textarea]:resize-none"
            value={chat.draft}
            maxLength={600}
            aria-label={ask}
            placeholder={ask}
            onChange={(e) => chat.setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (
                e.key === "Enter" &&
                !e.shiftKey &&
                !e.nativeEvent.isComposing &&
                e.keyCode !== 229
              ) {
                e.preventDefault();
                void chat.send(chat.draft);
              }
            }}
          />
          <div className="flex justify-end">
            <Button
              type="submit"
              aria-label={gt`Send`}
              size="icon-sm"
              disabled={!!chat.pending || !chat.draft.trim()}
            >
              <ArrowUpIcon />
            </Button>
          </div>
        </form>
      </div>
    </>
  );
}
