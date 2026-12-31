import { trackSubmission } from "../submissionAnalytics";
import {
  NATIVE_MEMORY_API,
  type NativeMemoryDoc,
  type NativeMemorySaveResult,
  type NativeMemorySnapshot,
  type NativeMemoryTopic,
} from "@t3tools/pac-contracts";
import { T, useGT } from "gt-react";
import {
  BookOpenIcon,
  CalendarDaysIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ListFilterIcon,
  LockKeyholeIcon,
  Trash2Icon,
} from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "~/components/ui/button";
import { isPacApiError } from "../api";
import { usePacApi, usePacComputer } from "../usePacApi";

interface NativeMemoryProps {
  readonly botId: string;
  readonly revision: number;
  readonly threadId?: string | undefined;
  readonly edits?: {
    readonly drafts: NoteDrafts;
    readonly committed: NativeMemoryDoc | undefined;
    readonly setDrafts: (
      update: (notes: NoteDrafts) => NoteDrafts,
      committed?: NativeMemoryDoc,
    ) => void;
  };
}

interface Draft {
  readonly text: string;
  readonly baseHash: string;
  // A remounted editor can still change this draft while the original PUT is pending.
  readonly saving?: boolean;
  // Keep edited topics reachable even if they move to another page or a read fails.
  readonly topic?: NativeMemoryTopic;
}

export type NoteDrafts = ReadonlyMap<string, Draft>;

function noteText(doc: NativeMemoryDoc) {
  return doc.isTemplate ? "" : doc.text;
}

function withDoc(snapshot: NativeMemorySnapshot, doc: NativeMemoryDoc): NativeMemorySnapshot {
  return {
    ...snapshot,
    mainDoc: snapshot.mainDoc.path === doc.path ? doc : snapshot.mainDoc,
    topics: snapshot.topics.map((topic) =>
      topic.path === doc.path ? { ...topic, ...doc } : topic,
    ),
  };
}

export function BotMemoryPrivacy() {
  const gt = useGT();
  return (
    <p className="mt-0.5 flex items-start gap-1 text-xs leading-4.5 text-muted-foreground">
      <LockKeyholeIcon className="mt-0.5 size-3 shrink-0" aria-hidden="true" />
      {gt`Private to this assistant. Never shared with other assistants.`}
    </p>
  );
}

export function NativeMemorySection(props: NativeMemoryProps) {
  const { computer } = usePacComputer();
  return (
    <NativeMemoryBody key={JSON.stringify([computer?.environmentId, props.botId])} {...props} />
  );
}

function NativeMemoryBody({ botId, threadId, revision, edits }: NativeMemoryProps) {
  const gt = useGT();
  const api = usePacApi();
  const [request, setRequest] = useState({ page: 1, dailyDate: "" });
  const committed = edits?.committed;
  const [snapshot, setSnapshot] = useState<{
    data: NativeMemorySnapshot;
    committed: NativeMemoryDoc | undefined;
  }>();
  // An older editor can finish saving after this one has already read the old snapshot.
  // Show the returned document and hash immediately, until the next read confirms them.
  const data =
    snapshot && committed && snapshot.committed !== committed
      ? withDoc(snapshot.data, committed)
      : snapshot?.data;
  const [response, setResponse] = useState<{
    readonly api: typeof api;
    readonly revision: number;
    readonly request: typeof request;
    readonly threadId: string | undefined;
    readonly committed: NativeMemoryDoc | undefined;
    readonly error?: Error;
  }>();
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [openTopic, setOpenTopic] = useState<string | null>(null);
  const [localDrafts, setLocalDrafts] = useState<NoteDrafts>(() => new Map());
  const drafts = edits?.drafts ?? localDrafts;
  const setDrafts = edits?.setDrafts ?? setLocalDrafts;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- replace the snapshot without remounting editors or resetting their drafts
  useEffect(() => {
    if (!api) return;
    const controller = new AbortController();
    void api
      .get<NativeMemorySnapshot>(NATIVE_MEMORY_API.snapshot, {
        query: {
          botId,
          threadId,
          topicPage: request.page,
          dailyDate: request.dailyDate || undefined,
        },
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]),
      })
      .then(
        (snapshot) => {
          if (controller.signal.aborted) return;
          // Older ACO may return its default conversation even when none was requested.
          const { threadDoc: returned, ...notes } = snapshot;
          setSnapshot({
            data: threadId && returned?.threadId === threadId ? snapshot : notes,
            committed,
          });
          setDrafts((current) => {
            if (!current.size) return current;
            const next = new Map(current);
            for (const topic of snapshot.topics) {
              const draft = current.get(topic.path);
              if (draft) next.set(topic.path, { ...draft, topic });
            }
            return next;
          });
          setResponse({ api, request, threadId, revision, committed });
        },
        (error: unknown) => {
          if (controller.signal.aborted) return;
          if (
            isPacApiError(error) &&
            (error.status === 401 || error.status === 403 || error.status === 404)
          ) {
            // Hide an unavailable Bot's snapshot until ACO verifies access again.
            setSnapshot(undefined);
          }
          setResponse({
            api,
            revision,
            request,
            threadId,
            committed,
            error: error instanceof Error ? error : new Error(),
          });
        },
      );
    return () => controller.abort();
  }, [api, botId, threadId, request, revision, setDrafts, committed]);

  const page = data?.topicPage ?? 1;
  const pages = data?.topicPageSize ? Math.ceil((data.topicTotal ?? 0) / data.topicPageSize) : 1;
  const loading =
    response?.api !== api ||
    response?.revision !== revision ||
    response?.committed !== committed ||
    response?.request !== request ||
    response.threadId !== threadId;
  const loadError = !loading ? response.error : undefined;
  const busy = !api || loading || pending !== null;
  const reload = () => setRequest({ ...request, page });
  const dates = data?.dailyDates ?? [];
  const date = dates.includes(request.dailyDate) ? request.dailyDate : "";
  const log = date && data?.dailyDoc?.path === `memory/log/${date}.md` ? data.dailyDoc : undefined;
  const threadDoc = threadId && data?.threadDoc?.threadId === threadId ? data.threadDoc : undefined;
  const topics = [...(data?.topics ?? [])];
  for (const { topic } of drafts.values()) {
    if (topic && !topics.some((entry) => entry.path === topic.path)) topics.push(topic);
  }
  const canTidy = Boolean(
    data && (noteText(data.mainDoc).trim() || topics.some((topic) => topic.text.trim())),
  );

  const updateDraft = (path: string, draft?: Draft) => {
    setDrafts((current) => {
      const next = new Map(current);
      if (draft) next.set(path, draft);
      else next.delete(path);
      return next;
    });
  };

  const save = async (doc: NativeMemoryDoc, draft: Draft) => {
    if (!api || busy || draft.saving || draft.baseHash !== doc.hash) return;
    setPending(doc.path);
    if (edits) updateDraft(doc.path, { ...draft, saving: true });
    setNotice(null);
    try {
      const result = await trackSubmission(
        api,
        "bot_memory_save",
        () =>
          api.put<NativeMemorySaveResult>(NATIVE_MEMORY_API.file, {
            botId,
            path: doc.path,
            text: draft.text,
            expectedHash: draft.baseHash,
          }),
        (saved) => saved.ok,
      );
      const latest = result.ok
        ? result.doc
        : {
            path: doc.path,
            text: result.current,
            hash: result.currentHash,
            exists: true,
          };
      // Publish the committed document and clear only the draft actually submitted.
      const apply = (current: NoteDrafts) => {
        const edited = current.get(doc.path);
        if (!edited || edited.baseHash !== draft.baseHash) return current;
        const next = new Map(current);
        if (result.ok && edited.text === draft.text) next.delete(doc.path);
        else
          next.set(doc.path, {
            ...edited,
            saving: false,
            baseHash: result.ok ? latest.hash : edited.baseHash,
            ...(edited.topic ? { topic: { ...edited.topic, ...latest } } : {}),
          });
        return next;
      };
      if (edits) edits.setDrafts(apply, latest);
      else {
        setLocalDrafts(apply);
        setSnapshot(
          (snapshot) => snapshot && { ...snapshot, data: withDoc(snapshot.data, latest) },
        );
        if (result.ok) reload();
      }
      if (result.ok) {
        setNotice(gt`Saved.`);
      }
    } catch {
      edits?.setDrafts((current) => {
        const edited = current.get(doc.path);
        if (!edited?.saving || edited.baseHash !== draft.baseHash) return current;
        const next = new Map(current);
        if (edited.text === noteText(doc)) next.delete(doc.path);
        else next.set(doc.path, { ...edited, saving: false });
        return next;
      });
      setNotice(gt`Could not save notes.`);
    }
    setPending(null);
  };

  const tidy = async () => {
    if (!api || busy || drafts.size) return;
    setPending("tidy");
    setNotice(null);
    try {
      await trackSubmission(api, "bot_memory_tidy", () =>
        api.post(NATIVE_MEMORY_API.tidy, { botId }),
      );
      setNotice(gt`Notes organized.`);
      reload();
    } catch {
      setNotice(gt`Could not organize notes.`);
    }
    setPending(null);
  };

  const remove = async (topic: NativeMemoryTopic) => {
    if (!api || busy || drafts.has(topic.path)) return;
    setPending(topic.path);
    setNotice(null);
    try {
      await trackSubmission(api, "bot_memory_delete", () =>
        api.delete(NATIVE_MEMORY_API.file, { query: { botId, path: topic.path } }),
      );
      setOpenTopic((current) => (current === topic.path ? null : current));
      reload();
    } catch {
      setNotice(gt`Could not delete these notes.`);
    }
    setPending(null);
  };

  const notes = gt`Everyday notes`;
  const editor = (doc: NativeMemoryDoc | NativeMemoryTopic) => {
    const topic = "name" in doc ? doc : undefined;
    return (
      <NativeDocEditor
        doc={doc}
        draft={drafts.get(doc.path)}
        label={topic?.name ?? gt`Preferences and instructions`}
        placeholder={
          topic
            ? gt`Write notes for this topic…`
            : gt`For example, keep replies short and give the answer first.`
        }
        compact={!!topic}
        truncated={!!data?.truncated}
        busy={busy}
        saving={pending === doc.path}
        tidying={pending === "tidy"}
        onChange={(draft) => {
          setNotice(null);
          updateDraft(doc.path, draft && topic ? { ...draft, topic } : draft);
        }}
        onSave={(draft) => void save(doc, draft)}
      />
    );
  };
  return (
    <section data-bot-native-memory="" aria-label={notes}>
      <div className="flex min-h-6 items-center justify-between gap-2">
        <h3 className="flex min-w-0 items-center gap-2 text-pac-sm font-semibold text-foreground">
          <BookOpenIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          {notes}
        </h3>
        {data?.enabled && data.upkeepEnabled && canTidy ? (
          <Button
            size="xs"
            variant="ghost"
            disabled={busy || drafts.size > 0}
            onClick={() => void tidy()}
          >
            <ListFilterIcon className="size-3.5" />
            {pending === "tidy" ? gt`Tidying…` : gt`Tidy`}
          </Button>
        ) : null}
      </div>
      {data?.enabled && (
        <p className="mt-1 mb-2.5 text-xs leading-relaxed text-muted-foreground">
          {gt`This assistant uses these notes in private chats. You can edit them here.`}
        </p>
      )}

      {notice ? <p className="mb-2 px-1 text-xs text-muted-foreground">{notice}</p> : null}

      {isPacApiError(loadError) && loadError.status === 404 ? (
        <p className="text-pac-sm leading-relaxed text-muted-foreground">
          {gt`These notes are unavailable. Check that the assistant still exists or update your cloud computer.`}
        </p>
      ) : loadError ? (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 rounded-xl border border-border/70 bg-muted/30 px-3 py-2.5 text-pac-sm"
        >
          <span className="min-w-0 truncate text-muted-foreground">
            {gt`Could not load notes.`}
          </span>
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => setRequest({ ...request })}
          >
            <T>Retry</T>
          </Button>
        </div>
      ) : loading && !data ? (
        <p role="status" className="py-4 text-center text-pac-sm text-muted-foreground">
          {gt`Loading notes…`}
        </p>
      ) : null}
      {data ? (
        <div className="flex flex-col gap-2.5">
          {data.partial ? (
            <p role="status" className="text-pac-sm text-pac-warn-text">
              {gt`Only some bot notes could be loaded.`}
            </p>
          ) : null}
          {!data.enabled ? (
            <p className="rounded-xl border border-border/70 bg-muted/25 px-3 py-2.5 text-pac-sm text-muted-foreground">
              <T>This assistant is not using these notes.</T>
            </p>
          ) : null}

          {editor(data.mainDoc)}
          {threadDoc?.text.trim() ? (
            <div className="rounded-xl border border-border/70 bg-muted/25 px-3 py-2.5">
              <div className="mb-1 text-xs font-medium text-muted-foreground">
                <T>This conversation</T>
              </div>
              <pre className="max-h-36 overflow-y-auto whitespace-pre-wrap break-words font-sans text-pac-sm leading-relaxed text-foreground">
                {threadDoc.text}
              </pre>
            </div>
          ) : null}

          {dates.length > 0 && (
            <div className="rounded-xl border border-border/70 bg-muted/20">
              <label className="flex min-h-11 items-center gap-2 px-3 text-pac-sm">
                <CalendarDaysIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                <span className="font-medium">{gt`Logs`}</span>
                <span className="text-xs text-muted-foreground tabular-nums">{dates.length}</span>
                <select
                  aria-label={gt`Logs`}
                  className="ms-auto min-h-10 min-w-0 bg-transparent text-foreground tabular-nums"
                  value={date}
                  disabled={busy}
                  onChange={(event) => setRequest({ page, dailyDate: event.currentTarget.value })}
                >
                  <option value="">
                    <T context="calendar date">Date</T>
                  </option>
                  {dates.map((day) => (
                    <option key={day} value={day}>
                      {day}
                    </option>
                  ))}
                </select>
              </label>
              {date && loading && !log && (
                <p
                  role="status"
                  className="px-3 pb-3 text-xs text-muted-foreground"
                >{gt`Loading notes…`}</p>
              )}
              {log && (
                <pre className="max-h-64 overflow-y-auto border-t border-border/60 p-3 font-sans text-pac-sm leading-relaxed whitespace-pre-wrap wrap-anywhere">
                  {log.text.trim() ? log.text : gt`No notes yet.`}
                </pre>
              )}
            </div>
          )}

          {topics.length > 0 || pages > 1 ? (
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between gap-1 px-1 text-xs font-medium text-muted-foreground">
                <T>Notes by topic</T>
                {pages > 1 ? (
                  <div className="flex items-center gap-1 tabular-nums">
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      aria-label={gt`Previous topic page`}
                      disabled={busy || page <= 1}
                      onClick={() => setRequest({ ...request, page: page - 1 })}
                    >
                      <ChevronLeftIcon className="size-3.5" />
                    </Button>
                    <span aria-live="polite">
                      {page} / {pages}
                    </span>
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      aria-label={gt`Next topic page`}
                      disabled={busy || page >= pages}
                      onClick={() => setRequest({ ...request, page: page + 1 })}
                    >
                      <ChevronRightIcon className="size-3.5" />
                    </Button>
                  </div>
                ) : null}
              </div>
              {topics.map((topic) => {
                const expanded = openTopic === topic.path;
                return (
                  <div key={topic.path} className="rounded-xl border border-border/70 bg-muted/20">
                    <div className="flex items-center gap-1.5 px-2.5 py-1.5">
                      <button
                        type="button"
                        className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-pac-sm font-medium text-foreground"
                        aria-expanded={expanded}
                        onClick={() => setOpenTopic(expanded ? null : topic.path)}
                      >
                        {expanded ? (
                          <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
                        ) : (
                          <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
                        )}
                        <span className="truncate">{topic.name}</span>
                        {drafts.has(topic.path) ? (
                          <span className="text-xs text-muted-foreground">{gt`Unsaved`}</span>
                        ) : null}
                      </button>
                      <Button
                        size="icon-xs"
                        variant="ghost-destructive"
                        aria-label={gt`Delete notes for ${{ name: topic.name }}`}
                        disabled={busy || drafts.has(topic.path)}
                        onClick={() => void remove(topic)}
                      >
                        <Trash2Icon className="size-3.5" />
                      </Button>
                    </div>
                    {expanded ? (
                      <div className="border-t border-border/60 p-2.5">{editor(topic)}</div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

function NativeDocEditor(props: {
  readonly doc: NativeMemoryDoc;
  readonly draft: Draft | undefined;
  readonly label: string;
  readonly placeholder: string;
  readonly truncated: boolean;
  readonly compact: boolean;
  readonly busy: boolean;
  readonly saving: boolean;
  readonly tidying: boolean;
  readonly onChange: (draft?: Draft) => void;
  readonly onSave: (draft: Draft) => void;
}) {
  const gt = useGT();
  const { doc, draft } = props;
  const initial = noteText(doc);
  const text = draft?.text ?? initial;
  const conflict = draft && draft.baseHash !== doc.hash;
  const saving = props.saving || draft?.saving;

  return (
    <div className="flex min-w-0 flex-col gap-2">
      {props.truncated && !props.compact && (
        <span className="text-xs text-pac-warn-text">{gt`Only part of this note is shown.`}</span>
      )}
      <textarea
        aria-label={props.label}
        rows={text.trim() ? Math.min(10, Math.max(3, text.split("\n").length + 1)) : 3}
        className="w-full resize-none rounded-xl border border-border/70 bg-muted/25 px-3 py-2.5 text-pac-sm leading-relaxed text-foreground outline-none placeholder:text-muted-foreground/80 focus-visible:ring-2 focus-visible:ring-pac-focus focus-visible:ring-inset"
        placeholder={props.placeholder}
        value={text}
        disabled={props.saving || props.tidying}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
          event.preventDefault();
          event.stopPropagation();
          event.currentTarget.blur();
        }}
        onChange={(event) => {
          const value = event.currentTarget.value;
          props.onChange(
            value === initial && !saving
              ? undefined
              : { ...draft, text: value, baseHash: draft?.baseHash ?? doc.hash },
          );
        }}
      />
      {conflict ? (
        <div role="alert" className="flex flex-col gap-1 text-pac-sm">
          <span className="text-pac-warn-text">{gt`These notes changed while you were editing. Review the latest version below.`}</span>
          <pre className="max-h-36 overflow-y-auto whitespace-pre-wrap break-words rounded-lg bg-muted p-2 font-sans text-foreground">
            {initial || gt`No notes yet.`}
          </pre>
        </div>
      ) : null}
      {draft ? (
        <div className="flex flex-wrap justify-end gap-1.5">
          <Button size="xs" variant="ghost" disabled={saving} onClick={() => props.onChange()}>
            <T>Cancel</T>
          </Button>
          {conflict ? (
            <Button
              size="xs"
              variant="outline"
              disabled={props.busy || saving}
              onClick={() => props.onChange({ text, baseHash: doc.hash })}
            >
              {gt`Keep my draft`}
            </Button>
          ) : (
            <Button size="xs" disabled={props.busy || saving} onClick={() => props.onSave(draft)}>
              {saving ? gt`Saving…` : gt`Save`}
            </Button>
          )}
        </div>
      ) : null}
    </div>
  );
}
