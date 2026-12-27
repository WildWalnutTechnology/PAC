import {
  MEMORY_PAGE_SIZE,
  type MemoryItem,
  type MemoryKind,
  type MemoryScope,
  type MemorySearchMethod,
} from "@t3tools/pac-contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useLocale } from "gt-react";
import {
  ArrowUpRightIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  HistoryIcon,
  SearchIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { Button } from "~/components/ui/button";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { cn } from "~/lib/utils";
import { PacSearchInput } from "../PacSearchInput";
import { PhoneAiosSearch } from "./PhoneMemoryChrome";
import { usePacComputer } from "../usePacApi";
import { MemoryGraph } from "./MemoryGraph";
import {
  conversationLink,
  itemTitle,
  methodsFor,
  readableDate,
  type MemoryOperation,
} from "./memoryPalace.logic";
import { useMemoryItems } from "./useMemoryItems";
import { useMemoryTypeLabel } from "./useMemoryTypeLabel";

export function MemorySelect<V extends string>({
  name,
  value,
  items,
  select,
}: {
  name: string;
  value: V;
  items: Array<{ value: V; label: string }>;
  select: (value: V) => void;
}) {
  return (
    <Select
      items={items}
      value={value}
      onValueChange={(next) => {
        if (next !== null) select(next);
      }}
    >
      <SelectTrigger aria-label={name} size="lg">
        <SelectValue />
      </SelectTrigger>
      <SelectPopup>
        {items.map((item) => (
          <SelectItem key={item.value} value={item.value}>
            {item.label}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

interface Props {
  scope: MemoryScope;
  online: boolean;
  revision: number;
  change: (operation: MemoryOperation) => void;
  renderItems?: (items: MemoryItem[]) => ReactNode;
  showFilters?: boolean;
}

type View = MemoryKind | "graph";
export function MemoryTimeline(props: Props) {
  const gt = useGT();
  const kindLabel = useMemoryTypeLabel();
  const [view, setView] = useState<View>("episode");
  const [page, setPage] = useState(1);
  const [draft, setDraft] = useState("");
  const [query, setQuery] = useState("");
  const [method, setMethod] = useState<MemorySearchMethod>("hybrid");
  const [attempt, setAttempt] = useState(0);
  const kind = view === "graph" ? "episode" : view;
  const methods = methodsFor(kind === "episode", props.online);
  const selectedMethod = methods.includes(method) ? method : methods[0]!;
  const labels: Record<MemorySearchMethod, string> = {
    hybrid: gt`Hybrid`,
    keyword: gt`Keyword`,
    vector: gt`Semantic`,
    agentic: gt`Agentic`,
    llm_multiround: gt`Multi-round`,
  };
  const views: Array<{ view: View; label: string }> = [
    { view: "episode", label: props.renderItems ? gt`All` : gt`Timeline` },
    { view: "agent_case", label: kindLabel("agent_case") },
    { view: "agent_skill", label: kindLabel("agent_skill") },
    { view: "graph", label: gt`Graph` },
  ];
  const reset = () => {
    setQuery("");
    setDraft("");
    setPage(1);
  };
  return (
    <section
      aria-label={gt`Memory timeline`}
      data-aios-timeline={props.renderItems ? "" : undefined}
      className="space-y-4"
    >
      <div
        role="radiogroup"
        aria-label={gt`Memory view`}
        className="flex max-w-full gap-4 overflow-x-auto border-b border-border @[640px]/library:gap-6"
      >
        {views
          .filter((option) => !props.renderItems || option.view !== "graph")
          .map((option) => (
            <button
              key={option.view}
              type="button"
              role="radio"
              aria-checked={view === option.view}
              onClick={() => {
                setView(option.view);
                setPage(1);
              }}
              className={cn(
                "min-h-11 shrink-0 border-b-2 text-sm outline-none focus-visible:underline",
                view === option.view
                  ? "border-foreground font-medium text-foreground"
                  : "border-transparent text-muted-foreground hover:text-foreground",
              )}
            >
              {option.label}
            </button>
          ))}
      </div>
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          setQuery(draft.trim());
          setPage(1);
          setAttempt((value) => value + 1);
        }}
      >
        {props.renderItems ? (
          <PhoneAiosSearch
            label={gt`Search memories`}
            maxLength={2000}
            value={draft}
            onChange={(value) => (value ? setDraft(value) : reset())}
          />
        ) : (
          <PacSearchInput
            className="min-w-36 flex-1 @max-[500px]/library:basis-full"
            aria-label={gt`Search memories`}
            maxLength={2000}
            value={draft}
            onChange={(event) => setDraft(event.currentTarget.value)}
            onClear={reset}
            showEnterHint
          />
        )}
        {(!props.renderItems || props.showFilters) && (
          <div className="min-w-36 @max-[500px]/library:flex-1">
            <MemorySelect
              name={gt`Search method`}
              value={selectedMethod}
              items={methods.map((value) => ({ value, label: labels[value] }))}
              select={(next) => {
                setMethod(next);
                setQuery("");
                setPage(1);
              }}
            />
          </div>
        )}
        {(!props.renderItems || props.showFilters || draft) && (
          <Button type="submit" size="lg" disabled={!draft.trim()} variant="outline">
            <SearchIcon />
            <T>Search</T>
          </Button>
        )}
      </form>
      {kind === "agent_skill" && (
        <p className="text-pac-sm text-muted-foreground">
          <T>
            EverOS learns these procedures from completed work. They are reference material and
            cannot run on their own.
          </T>
        </p>
      )}
      <MemoryResults
        key={JSON.stringify([props.revision, view, page, query, selectedMethod, attempt])}
        {...props}
        kind={kind}
        graph={view === "graph"}
        page={page}
        setPage={setPage}
        query={query}
        method={selectedMethod}
        retry={() => setAttempt((value) => value + 1)}
      />
    </section>
  );
}

function MemoryResults({
  scope,
  online,
  change,
  kind,
  graph,
  page,
  setPage,
  query,
  method,
  retry,
  renderItems,
}: Props & {
  kind: MemoryKind;
  graph: boolean;
  page: number;
  setPage: (page: number) => void;
  query: string;
  method: MemorySearchMethod;
  retry: () => void;
}) {
  const gt = useGT();
  const [focus, setFocus] = useState<MemoryItem>();
  const id = scope.id;
  const { result } = useMemoryItems({
    scope,
    kind,
    page,
    query,
    method,
    revision: 0,
    live: online && !graph,
  });
  if (result === null)
    return (
      <div role="alert" className="flex items-center justify-between gap-3 text-sm">
        <T>Could not load memories.</T>
        <Button variant="outline" onClick={retry}>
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
  return (
    <>
      {result.items.length === 0 ? (
        <div className="flex flex-col items-center gap-3 py-10 text-sm text-muted-foreground">
          <HistoryIcon className="size-6" />
          <p>
            {query
              ? scope.kind === "bot"
                ? gt`No matching memories.`
                : gt`No matches in this scope.`
              : gt`No memories here yet.`}
          </p>
        </div>
      ) : graph ? (
        <div className="overflow-hidden rounded-pac-card border border-border">
          <MemoryGraph
            items={result.items}
            scope={id}
            query={query}
            online={online}
            onSelect={setFocus}
          />
          {focus && (
            <div className="border-t border-border px-4">
              <MemoryEntry key={focus.uri} item={focus} scope={scope} change={change} expanded />
            </div>
          )}
        </div>
      ) : renderItems ? (
        renderItems(result.items)
      ) : (
        <ol className="divide-y divide-border">
          {result.items.map((item) => (
            <li key={item.uri}>
              <MemoryEntry item={item} scope={scope} change={change} />
            </li>
          ))}
        </ol>
      )}
      {!query && <MemoryPagination total={result.total} page={page} setPage={setPage} />}
    </>
  );
}

export function MemoryPagination({
  total,
  page,
  setPage,
}: {
  total: number;
  page: number;
  setPage: (page: number) => void;
}) {
  const gt = useGT();
  const pages = Math.ceil(total / MEMORY_PAGE_SIZE);
  if (pages <= 1 && page === 1) return null;
  return (
    <div className="flex items-center justify-center gap-3 text-sm tabular-nums">
      <Button
        size="icon"
        variant="ghost"
        disabled={page === 1}
        onClick={() => setPage(page - 1)}
        aria-label={gt`Previous page`}
      >
        <ChevronLeftIcon />
      </Button>
      {page} / {Math.max(page, pages)}
      <Button
        size="icon"
        variant="ghost"
        disabled={page >= pages}
        onClick={() => setPage(page + 1)}
        aria-label={gt`Next page`}
      >
        <ChevronRightIcon />
      </Button>
    </div>
  );
}

export function MemoryEntry({
  item,
  scope,
  change,
  compact = false,
  expanded = false,
}: {
  item: MemoryItem;
  scope: MemoryScope;
  change: Props["change"];
  compact?: boolean;
  expanded?: boolean;
}) {
  const gt = useGT();
  const locale = useLocale();
  const navigate = useNavigate();
  const { computer } = usePacComputer();
  const [open, setOpen] = useState(expanded);
  const thread = conversationLink(scope, item);
  const title = itemTitle(item);
  const date = readableDate(item.timestamp, locale);
  const canForget = scope.role !== "viewer" && item.kind === "episode";
  return (
    <article className="py-1">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex w-full min-w-0 items-start gap-3 rounded-lg px-1 py-3 text-left transition-colors hover:bg-foreground/4 @[640px]/library:px-3"
      >
        {!compact && <span className="mt-1.5 size-2 shrink-0 rounded-full bg-pac-chart-blue" />}
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span
            className={
              compact
                ? "flex flex-col-reverse gap-1"
                : "flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1"
            }
          >
            <span
              className={cn(
                "min-w-0 text-sm font-medium leading-5.5 wrap-anywhere",
                compact && !open && "line-clamp-2",
              )}
            >
              {title}
            </span>
            {date && (
              <time
                dateTime={item.timestamp ?? undefined}
                className="text-xs tabular-nums text-muted-foreground"
              >
                {date}
              </time>
            )}
          </span>
          {item.summary && item.summary !== title && (
            <span
              className={cn(
                "text-pac-sm leading-5 text-muted-foreground wrap-anywhere",
                !open && "line-clamp-2",
              )}
            >
              {item.summary}
            </span>
          )}
          {item.facts.length > 0 && (
            <span className="text-xs text-muted-foreground">{gt`Key facts · ${{ count: item.facts.length }}`}</span>
          )}
        </span>
        <ChevronDownIcon
          aria-hidden
          className={cn("mt-1 size-4 shrink-0 text-muted-foreground", open && "rotate-180")}
        />
      </button>
      {open && (
        <div
          className={cn(
            "space-y-3 pr-2 pb-4 text-sm leading-6 wrap-anywhere",
            compact ? "pl-1" : "pl-6 @[640px]/library:pl-8",
          )}
        >
          {item.text && item.text !== item.summary && item.text !== title && (
            <p className="whitespace-pre-wrap">{item.text}</p>
          )}
          {item.facts.length > 0 && (
            <ul className="list-disc space-y-1 pl-4 marker:text-muted-foreground">
              {[...new Set(item.facts.map((fact) => fact.text))].map((fact) => (
                <li key={fact}>{fact}</li>
              ))}
            </ul>
          )}
          <div className="flex flex-wrap gap-2">
            {thread && computer && (
              <Button
                variant="outline"
                size="sm"
                onClick={() =>
                  void navigate({
                    to: "/$environmentId/$threadId",
                    params: { environmentId: computer.environmentId, threadId: thread },
                  })
                }
              >
                <ArrowUpRightIcon />
                <T>Open conversation</T>
              </Button>
            )}
            {canForget && (
              <Button variant="ghost" size="sm" onClick={() => change({ action: "episode", item })}>
                {scope.kind === "bot" ? gt`Forget this memory` : <T>Forget episode</T>}
              </Button>
            )}
            {!compact && canForget && item.session && !item.session.startsWith("note_") && (
              <Button variant="ghost" size="sm" onClick={() => change({ action: "session", item })}>
                <T>Forget conversation</T>
              </Button>
            )}
          </div>
        </div>
      )}
    </article>
  );
}
