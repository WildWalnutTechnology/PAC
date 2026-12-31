import { BotAvatar } from "@pac/mascot";
import {
  MEMORY,
  MEMORY_API,
  type MemoryItemsPage,
  type MemoryKind,
  type MemoryScope,
  type MemoryStatusDetail,
  type NativeMemoryDoc,
} from "@t3tools/pac-contracts";
import { T, useGT } from "gt-react";
import { HistoryIcon, PlusIcon, RefreshCwIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { useStableCallback } from "~/hooks/useStableCallback";

import { useLiveBotRoster } from "./botRoster";
import { BotMemoryPrivacy, NativeMemorySection, type NoteDrafts } from "./NativeMemorySection";
import { useMemoryTypeLabel } from "../memory/useMemoryTypeLabel";
import { createMemorySearch, useMemoryItems } from "../memory/useMemoryItems";
import type { PacApi } from "../api";
import { PacSearchInput } from "../PacSearchInput";
import { MemoryChangeDialog } from "../memory/MemoryControls";
import { MemoryEntry, MemoryPagination } from "../memory/MemoryTimeline";
import { canWrite, type MemoryOperation } from "../memory/memoryPalace.logic";
import { usePacApi, usePacResource } from "../usePacApi";

const local = { persist: false, reportRefreshErrors: true, timeoutMs: 90_000 } as const;

export interface MemoryInputs {
  readonly botId: string;
  readonly api: PacApi | null;
  readonly kind?: MemoryKind;
  readonly search?: string;
  readonly notes?: NoteDrafts;
  readonly committed?: NativeMemoryDoc;
  readonly page?: number;
  readonly submitted?:
    | {
        scope: string;
        role: MemoryScope["role"];
        query: string;
        request: ReturnType<typeof createMemorySearch>;
      }
    | undefined;
  readonly revision?: number;
}

export type MemoryInputState = ReturnType<typeof useState<MemoryInputs>>;

const noNotes: NoteDrafts = new Map();

/**
 * Both memory layers for one Bot in the side panel beside its chat:
 * 1. The Bot's own native memory (MEMORY.md, topic files, thread notes).
 * 2. Its EverOS long-term memory (search, recent episodes, add and forget).
 */
export function BotMemory(props: {
  readonly botId: string;
  readonly homeId: string | undefined;
  readonly name: string;
  readonly inputs: MemoryInputState;
}) {
  const api = usePacApi();
  const roster = useLiveBotRoster(api?.connection.baseUrl ?? null);
  const owner = roster.find((bot) => bot.kind === "bot" && bot.id === props.homeId);
  const avatar = owner?.avatar || (owner?.character ? `cast:${owner.character}` : null);
  const name = owner?.name || props.name;
  const gt = useGT();
  const status = usePacResource<MemoryStatusDetail>(MEMORY.status, local);
  const scopes = usePacResource<{ scopes: MemoryScope[] }>(MEMORY_API.scopes, local);
  const scope = scopes.data?.scopes.find(
    (item) => item.kind === "bot" && item.botId === props.botId && !item.deleted,
  );
  // Validate the ACO identity too. A home ID can be reassigned between visits.
  const {
    botId,
    inputs: [saved, setSaved],
  } = props;
  const forCurrentBot = (state: MemoryInputs | undefined) =>
    state?.botId === botId && state.api === api ? state : undefined;
  const inputs = forCurrentBot(saved);
  const patch = (update: Partial<MemoryInputs>) => {
    setSaved((current) => ({
      ...forCurrentBot(current),
      botId,
      api,
      ...update,
    }));
  };
  const kind = inputs?.kind ?? "episode";
  const kindLabel = useMemoryTypeLabel();
  const draft = inputs?.search ?? "";
  const setDraft = (search: string) =>
    patch(search ? { search } : { search, submitted: undefined });
  const setNotes = useStableCallback(
    (update: (notes: NoteDrafts) => NoteDrafts, committed?: NativeMemoryDoc) => {
      setSaved((current) => {
        const previous = forCurrentBot(current);
        if (committed && !previous) return current;
        const drafts = previous?.notes ?? noNotes;
        const notes = update(drafts);
        if (notes === drafts && !committed) return current;
        return { ...previous, botId, api, notes, ...(committed ? { committed } : {}) };
      });
    },
  );
  const page = inputs?.page ?? 1;
  const setPage = (page: number) => patch({ page });
  const revision = inputs?.revision ?? 0;
  const [notesRevision, refreshNotes] = useState(0);
  const [operation, setOperation] = useState<MemoryOperation>();
  const paused = status.data?.enabled === false;
  // Pausing changes the method for the next request. Keep any already submitted result.
  const submitted =
    inputs?.submitted &&
    inputs.submitted.scope === scope?.id &&
    inputs.submitted.role === scope?.role
      ? inputs.submitted
      : undefined;
  const query = submitted?.query ?? "";
  const refresh = () =>
    patch({
      revision: revision + 1,
      submitted: submitted && { ...submitted, request: createMemorySearch() },
    });
  const unavailable = status.data?.available === false;
  const failed = status.error || scopes.error || unavailable || (scopes.data && !scope);
  const ready = !failed && status.data?.available === true && !!scope;
  const verified = ready && !scopes.loading && !status.loading;
  const {
    result,
    showSearch,
    denied: itemsDenied,
  } = useMemoryItems({
    scope: verified ? scope : undefined,
    kind,
    page,
    query,
    method: paused ? "keyword" : "hybrid",
    revision,
    live: !paused,
    panelSearch: submitted?.request,
  });
  const denied =
    itemsDenied ||
    [scopes.error, status.error].some((error) => error?.status === 401 || error?.status === 403);
  const reload = () => {
    status.reload();
    scopes.reload();
    refresh();
  };
  const history = gt`Past conversations`;
  const learning = result?.botLearning;
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col @container/library">
      <div className="flex shrink-0 items-center gap-2.5 border-b border-border/70 px-4 py-3">
        <span
          className="grid size-11 shrink-0 place-items-center rounded-2xl bg-muted/60"
          aria-hidden="true"
        >
          <BotAvatar
            bot={{ botId: props.homeId ?? props.botId, name, avatar }}
            size={40}
            skin={false}
            idleTricks={false}
          />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="line-clamp-2 text-sm font-semibold wrap-anywhere text-foreground">
            {gt`${{ name }}’s memory`}
          </h2>
          <BotMemoryPrivacy />
        </div>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={gt`Refresh memories`}
          onClick={() => {
            refreshNotes((value) => value + 1);
            reload();
          }}
        >
          <RefreshCwIcon />
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain bg-muted/20 px-3 pt-3 pb-5 [&>section]:rounded-2xl [&>section]:border [&>section]:border-border/70 [&>section]:bg-background [&>section]:p-3">
        {!denied && scope?.role !== "viewer" && (
          <NativeMemorySection
            botId={props.botId}
            threadId={owner?.threadId}
            revision={notesRevision}
            edits={{
              drafts: inputs?.notes ?? noNotes,
              setDrafts: setNotes,
              committed: inputs?.committed,
            }}
          />
        )}
        <section data-bot-everos-memory="" aria-label={history} className="mt-3 first:mt-0">
          <div className="flex items-center justify-between gap-2">
            <h3 className="flex min-w-0 items-center gap-2 text-pac-sm font-semibold text-foreground">
              <HistoryIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              {history}
            </h3>
            {kind === "episode" && (
              <Button
                size="xs"
                className="shrink-0"
                variant="ghost"
                aria-label={gt`Add memory`}
                disabled={denied || !ready || paused || !canWrite(scope)}
                onClick={() => setOperation({ action: "note" })}
              >
                <PlusIcon />
                {gt`Add`}
              </Button>
            )}
          </div>
          {ready && !denied && (
            <div
              role="group"
              aria-label={gt`Memory view`}
              className="my-3 flex gap-1 rounded-xl bg-muted/60 p-1"
            >
              {(["episode", "agent_case", "agent_skill"] as const).map((view) => (
                <button
                  key={view}
                  type="button"
                  aria-pressed={kind === view}
                  className="min-h-9 min-w-0 flex-1 rounded-lg px-1 py-1 text-xs font-medium wrap-anywhere text-muted-foreground hover:text-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-sm"
                  onClick={() => {
                    if (view === kind) return;
                    submitted?.request.cancel();
                    patch({ kind: view, page: 1, search: "", submitted: undefined });
                  }}
                >
                  {kindLabel(view)}
                </button>
              ))}
            </div>
          )}
          {ready && !denied && (kind === "episode" || paused) && (
            <p className="mt-1 mb-2.5 text-xs leading-relaxed text-muted-foreground">
              {paused
                ? gt`Saving and recall are paused. You can still search past memories.`
                : learning?.enabled === false
                  ? gt`Automatic notes are off. You can still search or add a memory.`
                  : learning?.enabled
                    ? gt`Highlights from your private chats appear here automatically. You can add your own too.`
                    : gt`Find something you discussed in private or add a memory yourself.`}
            </p>
          )}
          <form
            className="mb-3"
            hidden={denied || !verified || (!showSearch && !draft)}
            onSubmit={(event) => {
              event.preventDefault();
              if (!scope || !verified || denied) return;
              const query = draft.trim();
              patch({
                page: 1,
                revision: revision + 1,
                submitted: query
                  ? { scope: scope.id, role: scope.role, query, request: createMemorySearch() }
                  : undefined,
              });
            }}
          >
            <PacSearchInput
              className="[&_input]:rounded-xl [&_input]:border-transparent [&_input]:bg-muted/60 [&_input]:text-pac-sm"
              aria-label={gt`Search memories`}
              disabled={!verified || denied}
              maxLength={2000}
              value={verified && !denied ? draft : ""}
              onKeyDown={(event) => {
                if (event.key !== "Escape" || event.nativeEvent.isComposing || !draft) return;
                event.preventDefault();
                event.stopPropagation();
                setDraft("");
              }}
              onChange={(event) => {
                setDraft(event.currentTarget.value);
              }}
              onClear={() => {
                setDraft("");
              }}
              showEnterHint
            />
          </form>
          {failed ? (
            <div role="alert" className="flex items-center justify-between gap-3 px-2 py-3 text-sm">
              {unavailable ? (
                <T>Past memories are unavailable. Check your connection.</T>
              ) : (
                <T>Could not load memories.</T>
              )}
              <Button variant="outline" size="sm" onClick={reload}>
                <T>Retry</T>
              </Button>
            </div>
          ) : ready ? (
            <Results
              key={JSON.stringify([scope.id, kind, query])}
              label={kind === "episode" ? gt`Recent memories` : kindLabel(kind)}
              page={page}
              setPage={setPage}
              result={result}
              scope={scope}
              query={query}
              paused={paused}
              retry={refresh}
              change={setOperation}
            />
          ) : (
            <p role="status" className="py-6 text-center text-sm text-muted-foreground">
              {gt`Loading memories…`}
            </p>
          )}
        </section>
      </div>
      {!denied && operation && scope && canWrite(scope) && (
        <MemoryChangeDialog
          operation={operation}
          scope={scope.id}
          name={name}
          privateBot
          onClose={() => setOperation(undefined)}
          onConflict={() => {
            setOperation(undefined);
            refresh();
          }}
          onDone={() => {
            if (operation.action === "note") setPage(1);
            setOperation(undefined);
            refresh();
          }}
        />
      )}
    </div>
  );
}

function Results(props: {
  readonly label: string;
  readonly page: number;
  readonly setPage: (page: number) => void;
  readonly scope: MemoryScope;
  readonly query: string;
  readonly result: MemoryItemsPage | null | undefined;
  readonly paused: boolean;
  readonly retry: () => void;
  readonly change: (operation: MemoryOperation) => void;
}) {
  const gt = useGT();
  const { scope, query, result } = props;
  if (result === null)
    return (
      <div role="alert" className="flex items-center justify-between gap-2 py-3 text-pac-sm">
        <T>Could not load memories.</T>
        <Button size="sm" variant="outline" onClick={props.retry}>
          <T>Retry</T>
        </Button>
      </div>
    );
  if (!result)
    return (
      <p role="status" className="py-6 text-center text-sm text-muted-foreground">
        {query ? gt`Searching memories…` : gt`Loading memories…`}
      </p>
    );
  const learning = result.botLearning;
  return (
    <>
      {learning && !props.paused && (learning.pendingDigests > 0 || learning.failedDigests > 0) && (
        <p role="status" className="mb-2 flex flex-wrap gap-x-3 text-xs text-muted-foreground">
          {learning.pendingDigests > 0 && (
            <span>{gt`Waiting to be summarized · ${{ count: learning.pendingDigests }}`}</span>
          )}
          {learning.failedDigests > 0 && (
            <span className="text-pac-warn-text">{gt`Couldn't summarize · ${{ count: learning.failedDigests }}`}</span>
          )}
        </p>
      )}
      <h4 className="flex items-baseline gap-2 px-1 py-1 text-xs font-medium text-muted-foreground">
        <span className="shrink-0">{query ? gt`Search results` : props.label}</span>
        {query && <span className="truncate font-normal text-muted-foreground">{query}</span>}
        <span className="ml-auto text-xs font-normal text-muted-foreground tabular-nums">
          {result.total}
        </span>
      </h4>
      {!query && (
        <MemoryPagination total={result.total} page={props.page} setPage={props.setPage} />
      )}
      {result.items.length === 0 ? (
        <div className="mt-2 rounded-xl border border-dashed border-border bg-muted/25 px-4 py-5 text-center text-pac-sm text-muted-foreground">
          <p>{query || result.total > 0 ? gt`No matching memories.` : gt`No memories here yet.`}</p>
          {!query && !result.total && learning?.enabled && !props.paused && (
            <p className="mt-2 text-xs leading-relaxed">
              {gt`After ten quiet minutes, this assistant can save highlights from your private chat.`}
            </p>
          )}
        </div>
      ) : (
        <ol className="divide-y divide-border/70">
          {result.items.map((item) => (
            <li key={item.uri}>
              <MemoryEntry compact item={item} scope={scope} change={props.change} />
            </li>
          ))}
        </ol>
      )}
    </>
  );
}
