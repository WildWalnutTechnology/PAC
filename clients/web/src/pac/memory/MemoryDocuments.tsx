
import { PacMorphIcon } from "../PacMorphIcon";
import {
  MEMORY_API,
  MEMORY_PAGE_SIZE,
  type MemoryItem,
  type MemoryProfile,
  type MemoryScope,
  type MemoryStatusDetail,
  validTimeZone,
} from "@t3tools/pac-contracts";
import { useGT, useLocale } from "gt-react";
import {
  BotIcon,
  BookOpenIcon,
  CircleUserRoundIcon,
  FileTextIcon,
  FolderIcon,
  HistoryIcon,
  MoonStarIcon,
  PencilIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  Settings2Icon,
  NotebookPenIcon,
  StarIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { Textarea } from "~/components/ui/textarea";
import { isPacApiError, type PacApiError } from "../api";
import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";
import { usePacApi } from "../usePacApi";

import type { LibraryTab } from "./PhoneMemoryChrome";
import { MemoryShell, navRow } from "./MemoryShell";
import { MemoryEntry, MemoryTimeline } from "./MemoryTimeline";
import {
  applyChange,
  profileLimit,
  canWrite,
  itemTitle,
  profileSummary,
  readableDate,
  type MemoryOperation,
  type ProfileField,
} from "./memoryPalace.logic";
import { useOpenMemoryView } from "./useMemoryNav";
import { useMemoryItems } from "./useMemoryItems";
import cover from "./memory-cover.svg";

export interface MemoryDocumentsProps {
  choices: MemoryScope[];
  scope: MemoryScope | undefined;
  select: (id: string) => void;
  online: boolean;
  settingsNotice: string | null;
  nativeMemory: ReactNode;
  revision: number;
  notice: string;
  dream:
    | (NonNullable<MemoryStatusDetail["dream"]> & { enabled: boolean; refresh: () => void })
    | undefined;
  unavailable: boolean;
  settings: () => void;
  reload: () => void;
  change: (op: MemoryOperation) => void;
  timelineOnly: boolean;
  graphOnly?: boolean;
  instructions: ReactNode;
}

type Page = { scope: string; item?: string; timeline?: boolean; page: number };
export type Section = {
  field: ProfileField;
  label: string;
  rows: Array<{
    text: string;
    category?: string | null | undefined;
    evidence?: string | null | undefined;
  }>;
};

function useDocument(
  scope: MemoryScope | undefined,
  page: number,
  revision: number,
  live: boolean,
) {
  const api = usePacApi();
  const id = scope?.id;
  const [response, setResponse] = useState<{
    api: typeof api;
    id: string;
    revision: number;
    profile?: MemoryProfile | null;
    denied?: boolean;
  }>();
  const current =
    response?.api === api && response?.id === id && response?.revision === revision
      ? response
      : undefined;
  const { result: events, denied } = useMemoryItems({
    scope: current?.denied ? undefined : scope,
    kind: "episode",
    page,
    query: "",
    method: "keyword",
    revision,
    live,
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep private profiles local and independent of episode pagination and background refresh.
  useEffect(() => {
    if (!api || !id) return;
    const request = new AbortController();
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(90000)]);
    void api
      .get<{ profile: MemoryProfile | null }>(MEMORY_API.profile, { query: { scope: id }, signal })
      .then(
        ({ profile }) => {
          if (!request.signal.aborted) setResponse({ api, id, revision, profile });
        },
        (error: unknown) => {
          if (request.signal.aborted) return;
          setResponse({
            api,
            id,
            revision,
            denied: isPacApiError(error) && (error.status === 401 || error.status === 403),
          });
        },
      );
    return () => request.abort();
  }, [api, id, revision]);
  if (denied || current?.denied) return { denied: true, error: true };
  if (!current || events === undefined) return undefined;
  return {
    profile: current.profile,
    events: events ?? undefined,
    error: current.profile === undefined || events === null,
  };
}

export function MemoryDocuments(props: MemoryDocumentsProps) {


  const gt = useGT();
  const locale = useLocale();
  const open = useOpenMemoryView();
  const { choices, change, online, revision, select } = props;
  const [history, setHistory] = useState<{ pages: Page[]; index: number }>({ pages: [], index: 0 });
  const [phoneTab, setPhoneTab] = useState<LibraryTab>(
    props.graphOnly ? "library/graph" : props.timelineOnly ? "library/timeline" : "library",
  );
  const current = history.pages[history.index] ?? {
    scope: props.scope?.id ?? "",
    page: 1,
    timeline: props.timelineOnly,
  };
  const [editing, setEditing] = useState<string>();
  const [query, setQuery] = useState("");
  const [fold, setFold] = useState<Record<string, boolean>>({});
  const [stars, setStars] = useState<Set<string>>(new Set());
  const [sources, setSources] = useState<{ key: string; text?: string }>();
  const overview =
    !props.instructions && ((!current.item && !current.timeline));
  const result = useDocument(props.scope, (current.page), revision, overview);
  const scope = result?.denied ? undefined : props.scope;
  const unavailable = props.unavailable || !!result?.denied;
  const nativeMemory = scope && overview ? props.nativeMemory : null;
  const profile = result?.profile;
  const events = result?.events;
  const items = events?.items ?? [];
  const episode = items.find((e) => e.id === current.item);
  const identity = JSON.stringify([
    scope?.id,
    current.item,
    current.page,
    current.timeline,
    revision,
  ]);
  const drawer = sources?.key === identity ? sources : null;
  const pin = JSON.stringify([scope?.id, current.item]);
  const summary = profileSummary(profile ?? null);
  const writable = scope && canWrite(scope);
  const portrait = scope?.kind === "user" || scope?.kind === "project";
  const portraitTitle = gt`User profile`;
  const sections: Section[] = [
    { field: "summary", label: gt`Summary`, rows: summary ? [{ text: summary }] : [] },
    {
      field: "explicit_info",
      label: gt`Stated facts`,
      rows:
        profile?.explicit_info.map((r) => ({
          text: r.description,
          category: r.category,
          evidence: r.evidence,
        })) ?? [],
    },
    {
      field: "implicit_traits",
      label: gt`Inferred traits`,
      rows:
        profile?.implicit_traits.map((r) => ({
          text: r.description,
          category: r.trait,
          evidence: r.basis,
        })) ?? [],
    },
    {
      field: "pending",
      label: gt`Pending confirmation`,
      rows: profile?.pending?.map((r) => ({ text: r.description })) ?? [],
    },
    {
      field: "do_not_record",
      label: gt`Excluded topics`,
      rows: profile?.do_not_record.map((r) => ({ text: r.topic })) ?? [],
    },
  ];
  // EverOS can use the first fact or inference verbatim as the synopsis.
  const repeatedSummary =
    !!summary &&
    sections.some(
      ({ field, rows }) =>
        (field === "explicit_info" || field === "implicit_traits") &&
        rows.some(({ text }) => text.trim() === summary),
    );
  const emptyProfile = !sections.some((section) => section.rows.length);
  const name = (s: MemoryScope) => {
    const base =
      s.kind === "user"
        ? gt`Personal`
        : s.kind === "space"
          ? gt`Space · ${{ name: s.label }}`
          : s.kind === "group"
            ? gt`Group · ${{ name: s.label }}`
            : s.label;
    const duplicates = choices.filter(
      (c) => c.kind === s.kind && c.label === s.label && !c.deleted,
    );
    const suffix =
      duplicates.length > 1 ? " · " + (duplicates.findIndex((c) => c.id === s.id) + 1) : "";
    return s.deleted ? gt`${{ name: base }} (removed)` : base + suffix;
  };
  const defaultTitle = (s: MemoryScope) => (s.kind === "user" ? gt`About me` : name(s));
  const title = props.instructions
    ? gt`Global instructions`
    : current.timeline
      ? gt`Memory timeline`
      : episode
        ? itemTitle(episode)
        : scope
          ? defaultTitle(scope)
          : gt`Memory library`;
  function move(next: Page, index?: number) {
    if (props.instructions) open("library");
    setEditing(undefined);
    setSources(undefined);
    select(next.scope);
    if (index !== undefined) setHistory({ ...history, index });
    else {
      const pages = history.pages.length ? history.pages.slice(0, history.index + 1) : [current];
      setHistory({ pages: [...pages.slice(-49), next], index: Math.min(49, pages.length) });
    }
    setFold({});
  }
  const target = (s: MemoryScope, item?: MemoryItem) =>
    move({ scope: s.id, page: item ? current.page : 1, ...(item ? { item: item.id } : {}) });
  const term = query.trim().toLowerCase();
  const match = (text: string) => text.toLowerCase().includes(term);

  const groups = [
    { id: "user", label: gt`Personal memory`, list: choices.filter((s) => s.kind === "user") },
    {
      id: "project",
      label: gt`Projects`,
      list: choices
        .filter((s) => s.kind === "project" || s.kind === "space")
        .sort(
          (a, b) =>
            Number(b.id === (history.pages[0]?.scope ?? scope?.id)) -
            Number(a.id === (history.pages[0]?.scope ?? scope?.id)),
        ),
    },
    {
      id: "bot",
      label: gt({ context: "AIOS Bot folder" })`Bot`,
      list: choices.filter((s) => s.kind === "bot" || s.kind === "group"),
    },
  ];
  const edit = (field: ProfileField, text = "", index?: number, remove = false) =>
    change({
      action: "profile",
      field,
      text,
      etag: profile?.etag ?? null,
      remove,
      ...(index === undefined ? {} : { index }),
    });

  const sidebar = (
    <>
      <label className="mt-1 flex min-h-9 shrink-0 items-center gap-2 rounded-lg border border-foreground/10 bg-card px-3 text-muted-foreground focus-within:ring-1 focus-within:ring-inset focus-within:ring-ring">
        <SearchIcon className="size-4" />
        <input
          type="search"
          placeholder={gt`Search documents`}
          aria-label={gt`Search documents`}
          className="min-w-0 flex-1 bg-transparent text-sm outline-none"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </label>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto py-2">
        {groups.map((group) => {
          const expanded = !!term || !fold[group.id];
          return (
            <section key={group.id}>
              <button
                className={cn(navRow, "text-xs text-muted-foreground")}
                aria-expanded={expanded}
                onClick={() => setFold({ ...fold, [group.id]: expanded })}
              >
                <PacMorphIcon name={expanded ? "down" : "right"} size={14} />
                {group.label}
              </button>
              {expanded &&
                group.list.map((s) => {
                  const selected = scope?.id === s.id;
                  const Icon =
                    s.kind === "user"
                      ? CircleUserRoundIcon
                      : s.kind === "bot" || s.kind === "group"
                        ? BotIcon
                        : FolderIcon;
                  const visible = selected
                    ? items.filter((item) =>
                        match([itemTitle(item), item.summary, item.text].join(" ")),
                      )
                    : [];
                  if (
                    !match(defaultTitle(s)) &&
                    !(s.kind === "user" && match(portraitTitle)) &&
                    !visible.length &&
                    !(
                      selected &&
                      sections.some((section) =>
                        section.rows.some(
                          (row) => match(row.text) || (row.category && match(row.category)),
                        ),
                      )
                    )
                  )
                    return null;
                  return (
                    <div key={s.id} className="mt-1 space-y-1">
                      <button
                        data-aios-target=""
                        className={cn(navRow, "pl-5")}
                        aria-current={
                          selected && !episode && !current.timeline && !props.instructions
                            ? "page"
                            : undefined
                        }
                        onClick={() => target(s)}
                      >
                        <Icon className="size-4 shrink-0" />
                        <span className="truncate">{defaultTitle(s)}</span>
                        {stars.has(JSON.stringify([s.id, undefined])) && (
                          <StarIcon className="ml-auto size-3 shrink-0 fill-current" />
                        )}
                      </button>
                      {visible.map((item) => (
                        <button
                          key={item.id}
                          data-aios-target=""
                          aria-label={itemTitle(item)}
                          className={cn(navRow, "pl-9 text-pac-sm")}
                          aria-current={episode?.id === item.id ? "page" : undefined}
                          onClick={() => target(s, item)}
                        >
                          <FileTextIcon className="size-3.5 shrink-0" />
                          <span className="truncate">{itemTitle(item)}</span>
                          {stars.has(JSON.stringify([s.id, item.id])) && (
                            <StarIcon className="ml-auto size-3 shrink-0 fill-current" />
                          )}
                        </button>
                      ))}
                      {selected &&
                        events &&
                        (events.total > MEMORY_PAGE_SIZE || current.page > 1) && (
                          <div className="flex justify-center gap-2 text-sm">
                            <Button
                              variant="ghost"
                              size="sm"
                              disabled={current.page === 1}
                              onClick={() => move({ scope: s.id, page: current.page - 1 })}
                            >{gt`Previous`}</Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              disabled={current.page * MEMORY_PAGE_SIZE >= events.total}
                              onClick={() => move({ scope: s.id, page: current.page + 1 })}
                            >{gt`Next`}</Button>
                          </div>
                        )}
                    </div>
                  );
                })}
            </section>
          );
        })}
      </div>
      <div className="shrink-0 border-t border-foreground/8 pt-2">
        <button
          data-aios-target=""
          className={cn(navRow, "disabled:opacity-50")}
          disabled={!online || !writable}
          onClick={() => change({ action: "note" })}
        >
          <PlusIcon className="size-4" />
          {gt`New document`}
        </button>
      </div>
    </>
  );
  const actions = (
    <>
      {!current.timeline && !props.instructions && (
        <Button
          size="icon"
          variant="ghost"
          disabled={!scope}
          aria-label={gt`Favorite`}
          aria-pressed={stars.has(pin)}
          onClick={() => {
            const next = new Set(stars);
            if (!next.delete(pin)) next.add(pin);
            setStars(next);
          }}
        >
          <StarIcon className={stars.has(pin) ? "fill-current" : ""} />
        </Button>
      )}
      <Button
        size="icon"
        variant="ghost"
        aria-label={gt`Memory timeline`}
        onClick={() => scope && move({ scope: scope.id, page: 1, timeline: !current.timeline })}
      >
        <HistoryIcon />
      </Button>
      <Button
        size="icon"
        variant="ghost"
        aria-label={gt`Global instructions`}
        onClick={() => open("instructions")}
      >
        <BookOpenIcon />
      </Button>
      <Button size="icon" variant="ghost" aria-label={gt`Memory settings`} onClick={props.settings}>
        <Settings2Icon />
      </Button>
    </>
  );
  const date = readableDate(
    episode?.timestamp ?? profile?.timestamp ?? items[0]?.timestamp ?? null,
    locale,
  );
  return (
    <MemoryShell
      memory
      sidebar={sidebar}
      actions={actions}
      back={
        history.index > 0
          ? () => move(history.pages[history.index - 1]!, history.index - 1)
          : undefined
      }
      forward={
        history.index < history.pages.length - 1
          ? () => move(history.pages[history.index + 1]!, history.index + 1)
          : undefined
      }
      title={
        ((
          <>
            {scope &&
              (episode || current.timeline
                ? name(scope)
                : groups.find((g) => g.list.includes(scope))?.label)}
            　/　<span className="text-foreground">{title}</span>
          </>
        ))
      }
    >
      {props.instructions || (
        <div className="relative flex min-h-0 flex-1 @container/library">
          <main
            key={nativeMemory ? scope?.id : identity}
            className="min-w-0 flex-1 overflow-y-auto scrollbar-gutter-both overscroll-contain"
          >
            <div className="mx-auto max-w-[902px] px-5 py-7 @[740px]/library:px-10 @[740px]/library:py-11">
              {scope && !current.timeline && (result || nativeMemory) && (
                <>
                  <img
                    src={cover}
                    alt=""
                    draggable={false}
                    className="mb-8 aspect-[822/146] min-h-24 w-full rounded-xl object-cover"
                  />
                  <h1 className="text-3xl font-semibold leading-tight tracking-tight wrap-anywhere @[740px]/library:text-4xl">
                    {title}
                  </h1>
                  {nativeMemory && (
                    <div className="mt-6 border-b border-border pb-6">{nativeMemory}</div>
                  )}
                  <div className="mt-3 mb-6 flex flex-wrap items-center gap-2 text-pac-sm text-muted-foreground">
                    <NotebookPenIcon className="size-4" />
                    {scope.kind === "bot" ? (
                      <h2 className="font-semibold text-foreground">{gt`Past conversations`}</h2>
                    ) : (
                      "EverOS"
                    )}
                    {date && <> · {date}</>}
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={gt`Refresh memories`}
                      onClick={props.reload}
                    >
                      <RefreshCwIcon />
                    </Button>
                  </div>
                </>
              )}
              {(unavailable || result?.error) && (
                <div
                  role="alert"
                  className="flex items-center justify-between text-sm text-pac-warn"
                >
                  {gt`Could not load memories.`}
                  <Button variant="outline" size="sm" onClick={props.reload}>{gt`Retry`}</Button>
                </div>
              )}
              {props.settingsNotice && (
                <button className="mb-5 rounded-lg bg-muted p-3 text-sm" onClick={props.settings}>
                  {props.settingsNotice}
                </button>
              )}
              {props.notice && (
                <p role="status" className="mb-2 text-sm text-muted-foreground">
                  {props.notice}
                </p>
              )}
              {!scope || !result ? (
                !unavailable && (
                  <p className="text-sm text-muted-foreground">{gt`Loading memories…`}</p>
                )
              ) : current.timeline ? (
                <MemoryTimeline scope={scope} online={online} revision={revision} change={change} />
              ) : (
                <>
                  {!writable && (
                    <p className="mb-4 text-sm text-muted-foreground">
                      {scope.deleted
                        ? gt`The source was removed. You can still review and clear these memories.`
                        : gt`You have read-only access to this scope.`}
                    </p>
                  )}
                  {episode ? (
                    <div className="space-y-5 text-base leading-8 whitespace-pre-wrap wrap-anywhere">
                      {episode.summary !== title && <p>{episode.summary}</p>}
                      {episode.text !== episode.summary && episode.text !== title && (
                        <p>{episode.text}</p>
                      )}
                      <ul className="list-disc space-y-1 pl-5">
                        {[...new Set(episode.facts.map((fact) => fact.text))].map((text) => (
                          <li key={text}>{text}</li>
                        ))}
                      </ul>
                      {scope.role !== "viewer" && (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => change({ action: "episode", item: episode })}
                        >
                          <Trash2Icon />
                          {scope.kind === "bot" ? gt`Forget this memory` : gt`Forget episode`}
                        </Button>
                      )}
                    </div>
                  ) : (
                    <>
                      {portrait && result.profile !== undefined && (
                        <header className="mb-4 space-y-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <CircleUserRoundIcon
                              aria-hidden
                              className="size-5 text-pac-chart-blue"
                            />
                            <h2 className="text-lg font-semibold">{portraitTitle}</h2>
                            {profile?.primary_language && (
                              <span className="text-pac-sm text-muted-foreground wrap-anywhere">
                                {profile.primary_language}
                              </span>
                            )}
                          </div>
                          {props.dream && (
                            <DreamReport dream={props.dream} settings={props.settings} />
                          )}
                          {writable && emptyProfile && (
                            <p className="text-sm leading-6 text-muted-foreground">
                              {scope.kind === "user"
                                ? gt`Add preferences you want to use across private projects on this computer.`
                                : gt`EverOS learns from eligible conversations here. You can also add a fact yourself.`}
                            </p>
                          )}
                        </header>
                      )}
                      {sections.map(
                        ({ field, label, rows }) =>
                          rows.length > 0 && (
                            <ProfileSection
                              key={field}
                              label={label}
                              portrait={portrait}
                              summary={field === "summary"}
                              repeated={repeatedSummary}
                            >
                              {rows.map(({ text, category, evidence }, i) => {
                                const index = field === "summary" ? undefined : i;
                                const rowKey = JSON.stringify([identity, field, i, profile?.etag]);
                                const begin = () =>
                                  field === "pending"
                                    ? edit(field, text, index)
                                    : setEditing(rowKey);
                                if (editing === rowKey && writable && profile)
                                  return (
                                    <InlineEdit
                                      key={rowKey}
                                      scope={scope.id}
                                      field={field}
                                      index={index}
                                      text={text}
                                      etag={profile.etag}
                                      close={() => setEditing(undefined)}
                                      reload={props.reload}
                                    />
                                  );
                                return (
                                  <div
                                    key={rowKey}
                                    className="group -mx-2 rounded-lg px-2 py-1 hover:bg-foreground/4 focus-within:bg-foreground/4"
                                  >
                                    {portrait && category && category !== text && (
                                      <p className="ml-4 text-pac-sm font-medium text-muted-foreground wrap-anywhere">
                                        {category}
                                      </p>
                                    )}
                                    <div className="flex items-start gap-2">
                                      {field !== "summary" && <span className="pt-1">•</span>}
                                      <button
                                        type="button"
                                        disabled={!evidence && !writable}
                                        className="min-w-0 flex-1 text-left text-base leading-7 whitespace-pre-wrap wrap-anywhere"
                                        onClick={() =>
                                          evidence
                                            ? setSources({ key: identity, text: evidence })
                                            : writable && begin()
                                        }
                                      >
                                        {text}
                                      </button>
                                      {writable && (
                                        <Button
                                          variant="ghost"
                                          size="icon"
                                          aria-label={
                                            field === "summary"
                                              ? gt`Edit summary`
                                              : field === "pending"
                                                ? gt`Confirm as fact`
                                                : gt`Edit profile`
                                          }
                                          onClick={begin}
                                        >
                                          <PencilIcon />
                                        </Button>
                                      )}
                                      {scope.role !== "viewer" && (
                                        <Button
                                          variant="ghost"
                                          size="icon"
                                          aria-label={
                                            field === "summary" ? gt`Delete summary` : gt`Delete`
                                          }
                                          onClick={() => edit(field, text, index, true)}
                                        >
                                          <Trash2Icon />
                                        </Button>
                                      )}
                                    </div>
                                    {evidence && (
                                      <button
                                        className="ml-4 text-xs text-pac-chart-blue"
                                        onClick={() =>
                                          setSources({ key: identity, text: evidence })
                                        }
                                      >{gt`View source`}</button>
                                    )}
                                    {writable &&
                                      scope.kind === "project" &&
                                      field === "explicit_info" && (
                                        <Button
                                          variant="link"
                                          size="xs"
                                          onClick={() => change({ action: "personal", text })}
                                        >{gt`Use across private projects`}</Button>
                                      )}
                                  </div>
                                );
                              })}
                            </ProfileSection>
                          ),
                      )}
                      {!(portrait && writable) &&
                        emptyProfile &&
                        !items.length &&
                        !result.error && (
                          <p className="mb-6 text-muted-foreground">{gt`No memories here yet.`}</p>
                        )}
                      {writable && result.profile !== undefined && (
                        <div className="flex flex-wrap gap-1 text-muted-foreground">
                          <Button variant="ghost" size="sm" onClick={() => edit("explicit_info")}>
                            <PlusIcon />
                            {gt`Add fact`}
                          </Button>
                          {!summary && (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => edit("summary")}
                            >{gt`Add summary`}</Button>
                          )}
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => edit("do_not_record")}
                          >{gt`Exclude topic`}</Button>
                        </div>
                      )}
                      {items.length > 0 && (
                        <section className="mt-8 space-y-4">
                          <h2 className="text-xl font-semibold">{gt`Recent memories`}</h2>
                          {items.slice(0, 5).map((item) => (
                            <button
                              key={item.id}
                              className="block w-full rounded-lg text-left hover:bg-foreground/4"
                              onClick={() => target(scope, item)}
                            >
                              <span className="font-medium wrap-anywhere">{itemTitle(item)}</span>
                              <span className="mt-1 line-clamp-2 text-sm leading-6 text-muted-foreground wrap-anywhere">
                                {item.summary}
                              </span>
                            </button>
                          ))}
                        </section>
                      )}
                    </>
                  )}
                  <footer className="mt-10 flex flex-wrap items-center gap-2 border-t border-border pt-4 text-xs text-muted-foreground">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setSources({ key: identity })}
                    >{gt`View sources`}</Button>
                    <span className="flex-1" />
                    {!episode && scope.role !== "viewer" && (
                      <>
                        {profile && (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => change({ action: "reset", etag: profile.etag })}
                          >{gt`Reset profile`}</Button>
                        )}
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => change({ action: "clear" })}
                        >{gt`Clear scope`}</Button>
                      </>
                    )}
                  </footer>
                </>
              )}
            </div>
          </main>
          {drawer && scope && (
            <aside className="absolute inset-y-0 right-0 w-full max-w-[360px] overflow-y-auto border-l border-border bg-background p-5 shadow-xl @[990px]/library:static @[990px]/library:shadow-none">
              <div className="mb-4 flex items-center justify-between">
                <h2 className="font-semibold">{gt`Sources`}</h2>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={gt`Close`}
                  onClick={() => setSources(undefined)}
                >
                  <XIcon />
                </Button>
              </div>
              {drawer.text ? (
                <p className="text-sm leading-6 whitespace-pre-wrap wrap-anywhere">{drawer.text}</p>
              ) : episode ? (
                <MemoryEntry item={episode} scope={scope} change={change} expanded />
              ) : (
                <>
                  {sections
                    .flatMap((s) => s.rows)
                    .filter((r) => r.evidence)
                    .map((r, i) => (
                      <p
                        key={JSON.stringify([r.text, r.evidence, i])}
                        className="mb-4 text-sm leading-6 wrap-anywhere"
                      >
                        {r.evidence}
                      </p>
                    ))}
                  <h3 className="text-sm font-medium">{gt`Memory timeline`}</h3>
                  {items.length === 0 && (
                    <p className="py-3 text-sm text-muted-foreground">{gt`No memories here yet.`}</p>
                  )}
                  {items.map((item) => (
                    <MemoryEntry key={item.id} item={item} scope={scope} change={change} />
                  ))}
                </>
              )}
            </aside>
          )}
        </div>
      )}
    </MemoryShell>
  );
}

function ProfileSection({
  label,
  portrait,
  summary,
  repeated,
  children,
}: {
  label: string;
  portrait: boolean;
  summary: boolean;
  repeated: boolean;
  children: ReactNode;
}) {
  if (portrait && summary && repeated) {
    return (
      <details className="mb-5 text-sm">
        <summary className="cursor-pointer text-muted-foreground hover:text-foreground">
          {label}
        </summary>
        {children}
      </details>
    );
  }
  return (
    <section aria-label={label} className="mb-6 space-y-2">
      {portrait ? (
        !summary && <h3 className="text-base font-semibold">{label}</h3>
      ) : (
        <h2 className="mb-3 text-xl font-semibold">{label}</h2>
      )}
      {children}
    </section>
  );
}

function DreamReport({
  dream,
  settings,
}: {
  dream: NonNullable<MemoryDocumentsProps["dream"]>;
  settings: () => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const { last, running, enabled, timeZone } = dream;
  const api = usePacApi();
  const [starting, setStarting] = useState(false);
  const [failed, setFailed] = useState(false);
  const start = async () => {
    if (!api || running || starting) return;
    setFailed(false);
    setStarting(true);
    try {
      await api.post(MEMORY_API.dream, {});
    } catch {
      setFailed(true);
    } finally {
      setStarting(false);
      dream.refresh();
    }
  };
  const zone = validTimeZone(timeZone);
  return (
    <div className="text-pac-sm leading-5 text-muted-foreground">
      <div className="flex flex-wrap items-center gap-x-2">
        <Button variant="link" size="xs" onClick={settings}>
          <MoonStarIcon />
          {gt`Nightly dreams`}
        </Button>
        <span className="tabular-nums wrap-anywhere">
          {!enabled ? gt`Paused` : running ? gt`Dreaming…` : <>01:00–06:00 · {timeZone}</>}
        </span>
        <Button
          variant="outline"
          size="xs"
          disabled={!enabled || !api || running || starting}
          title={gt`Review new private project memories now. This uses API credit.`}
          onClick={() => void start()}
        >
          {gt`Dream now`}
        </Button>
      </div>
      {failed && (
        <div role="alert">{gt`Could not start the review. Check memory settings and try again.`}</div>
      )}
      {enabled && !running && dream.deferred && (
        <div role="status">
          {dream.deferred === "idle"
            ? gt`Waiting for 30 minutes of inactivity`
            : gt`Review interrupted. Try again later.`}
        </div>
      )}
      {last && (
        <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1">
          <span>
            {gt`Last run`}{" "}
            {new Date(last.at).toLocaleString(locale, {
              timeZone: zone ?? "UTC",
              dateStyle: "medium",
              timeStyle: "short",
            })}
            {!zone && " UTC"}
          </span>
          <span>{gt`Episodes reviewed · ${{ count: last.episodes }}`}</span>
          <span>{last.updated ? gt`Profile updated` : gt`No profile changes`}</span>
        </div>
      )}
    </div>
  );
}

function InlineEdit({
  scope,
  field,
  index,
  text,
  etag,
  close,
  reload,
}: {
  scope: string;
  field: ProfileField;
  index: number | undefined;
  text: string;
  etag: string;
  close: () => void;
  reload: () => void;
}) {
  const api = usePacApi();
  const gt = useGT();
  const [draft, setDraft] = useState(text);
  const [status, setStatus] = useState<"ready" | "busy" | "stale" | "error">("ready");
  const busy = status === "busy";
  async function save() {
    if (!api || busy || status === "stale") return;
    setStatus("busy");
    try {
      await applyChange(
        api,
        scope,
        { action: "profile", field, text, etag, ...(index === undefined ? {} : { index }) },
        draft,
      );
      close();
      reload();
    } catch (error) {
      setStatus((error as PacApiError)?.status === 409 ? "stale" : "error");
    }
  }
  return (
    <div className="space-y-2 rounded-lg bg-pac-chart-blue/5 p-3">
      <Textarea
        rows={4}
        aria-label={gt`Memory text`}
        maxLength={profileLimit(field)}
        disabled={busy}
        value={draft}
        onChange={(e) => setDraft(e.currentTarget.value)}
      />
      {status === "error" && (
        <p
          role="alert"
          className="text-sm text-destructive"
        >{gt`Could not confirm the change. Refresh your memories before trying again.`}</p>
      )}
      {status === "stale" && (
        <p
          role="alert"
          className="text-sm text-destructive"
        >{gt`The profile changed. Reload it before editing again.`}</p>
      )}
      <div className="flex gap-2">
        {status === "stale" ? (
          <Button size="sm" onClick={reload}>{gt`Reload profile`}</Button>
        ) : (
          <Button
            size="sm"
            disabled={busy || !api || !draft.trim() || draft === text}
            onClick={save}
          >{gt`Save`}</Button>
        )}
        <Button variant="ghost" size="sm" disabled={busy} onClick={close}>
          {(gt`Cancel`)}
        </Button>
      </div>
    </div>
  );
}
