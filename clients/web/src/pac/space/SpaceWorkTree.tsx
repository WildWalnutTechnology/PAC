import { ListChecks, RotateCcw } from "lucide";
import { MorphIcon } from "morphicons/react";
import { projectBotState } from "../bots/ProjectBotRows";
import { BotAvatar } from "@pac/mascot";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import type { useWorkPresentation, WorkTreeProps } from "./useWorkPresentation";
import { useGT, useLocale, useMessages } from "gt-react";
import { BotIcon, ChevronRightIcon, GitForkIcon, MessageSquareIcon, PlusIcon } from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type ComponentProps,
  type PointerEvent,
} from "react";
import { FileFormatIcon } from "../files/FileFormatIcon";
import { resolvePacModelKindFromText } from "../shell/workspaceSidebar.logic";
import type { workPeriod, PeriodModel } from "./spaceWorkPeriod.logic";
import type { SpaceNode, SpaceEvent } from "./spaceOverview.types";
import { SpaceTimeRuler } from "./SpaceTimeRuler";
import { SpaceWorkLinks } from "./SpaceWorkLinks";
import { useSpaceTreeEditor } from "./SpaceTreeEditor";

import { SpaceWorkLead } from "./SpaceWorkLead";
import type { WorkLinkVariant } from "./spaceWorkLinks.logic";
import {
  Tooltip,
  TooltipTrigger,
  TooltipPopup,
  TooltipProvider,
  TooltipScrollDismissArea,
} from "~/components/ui/tooltip";
import { useStableCallback } from "~/hooks/useStableCallback";
import { AgentStrip } from "../shell/AgentStrip";
import { pauseOffscreenLoop } from "../shell/windowRest";
import { SPACE_SESSION_GROUP, type WorkSnapshot } from "./spaceWorkTree.logic";
import { ProjectRelationships } from "./WorkFocus";
import { PacNavigationButtons, ToolbarButton } from "../shell/PacSidebarToolbar";
import { workTopics, workTraces, visitWork, type WorkVisits } from "./workTopics";
import "./spaceWorkTree.css";

type TreeLayout = WorkTreeProps & {
  readonly onNewSession?: (() => void) | undefined;
  readonly phoneLeadLabel?: string | undefined;
  readonly phoneList?: { projectDetail: boolean; pane: "people" | "progress"; select: (pane: "people" | "progress") => void } | undefined;
};

type Work = WorkSnapshot["work"][number];

function modelMark(model: string | undefined) {
  return /grok|^xai[/:]/i.test(model ?? "") ? "grok" : resolvePacModelKindFromText([model]);
}

type Period = NonNullable<ReturnType<typeof workPeriod>>;

function ModelSource({ entry, onOpen }: { entry: PeriodModel; onOpen: WorkTreeProps["onOpen"] }) {
  const gt = useGT();
  const m = useMessages();
  const { model, session, bots, duration } = entry;
  const mark = modelMark(model);
  return (
    <div data-work-engine="">
      <span data-work-model="">
        <span data-work-avatar="" aria-hidden>
          {mark === "generic" ? (
            <BotIcon size={16} />
          ) : (
            <span ref={pauseOffscreenLoop} data-work-mark={mark} />
          )}
        </span>
        <strong className="truncate">{model || gt`Unknown model`}</strong>
      </span>
      {bots.length > 0 && (
        <span data-work-owner="">
          <BotIcon size={14} aria-hidden />
          <span className="truncate">{bots.join(" / ")}</span>
        </span>
      )}
      {session?.threadId ? (
        <WorkButton
          type="button"
          data-work-source-session=""
          detail={session.label}
          aria-label={gt`Session` + " · " + session.label}
          onClick={() => onOpen(session)}
        >
          <MessageSquareIcon size={13} aria-hidden />
          <span className="truncate" data-glyph="">
            {session.label}
          </span>
        </WorkButton>
      ) : session ? (
        <span data-work-owner="">
          <MessageSquareIcon size={13} aria-hidden />
          <span className="truncate">{session.label}</span>
        </span>
      ) : (
        bots.length === 0 && <span>{gt`Session or bot not recorded`}</span>
      )}
      {duration !== undefined && <span className="shrink-0">{formatDuration(duration, m)}</span>}
    </div>
  );
}

function WorkDetails({
  period,
  onOpen,
  fileButton,
  time,
}: {
  period: Period;
  onOpen: WorkTreeProps["onOpen"];
  fileButton: (file: SpaceNode, event?: SpaceEvent) => ReactNode;
  time: Intl.DateTimeFormat;
}) {
  const gt = useGT();
  const { models, files } = period;
  const empty =
    period.emptyReason === "replay"
      ? gt`Replay only. No files were created.`
      : period.emptyReason === "modified"
        ? gt`Only existing files were modified.`
        : gt`No outputs recorded for this period.`;
  return (
    <div data-work-details="">
      {models.map((entry) => (
        <ModelSource key={entry.key} entry={entry} onOpen={onOpen} />
      ))}
      <div data-work-outputs="">
        <div data-work-stat="">
          <h4>
            {gt`Files produced`}
            {files.length > 0 && <small>{files.length}</small>}
          </h4>
          {!files.length && <span>{empty}</span>}
        </div>
        {files.length > 0 && (
          <div data-work-filelist="">
            {files.map(({ name, node, event, at }) => (
              <div key={node?.id ?? name}>
                {node ? (
                  fileButton(node, event)
                ) : (
                  <>
                    <FileFormatIcon entry={{ name, type: "file" }} size={14} />
                    <span className="truncate">{name.split(/[\\/]/u).at(-1)}</span>
                  </>
                )}
                <time className="ml-auto shrink-0 text-xs" dateTime={new Date(at).toISOString()}>
                  {time.format(at)}
                </time>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export function SpaceWorkTree(
  props: TreeLayout & { presentation: ReturnType<typeof useWorkPresentation> },
) {
  const gt = useGT(),
    locale = useLocale();
  const { setStop, presentation } = props;
  const { clock, snapshot, period, pending, result, session } = presentation;
  const { captions, moments, at, selected, project } = clock;
  const work = snapshot.work;
  const { title, body } = result ?? {};
  const heading = title || period?.files[0]?.name.split(/[\\/]/u).at(-1);
  const recap = session && body ? { session, title: heading, body } : undefined;
  const head = work[0]?.head;
  const latestCommit =
    body || selected || props.loading
      ? null
      : head?.id.startsWith("git:")
        ? head
        : !heading
          ? props.overview.events.find((event) => event.id.startsWith("git:"))
          : null;
  const time = new Intl.DateTimeFormat(locale, {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const latest = new Map<string, string>();
  for (const event of props.records)
    if (event.output && !latest.has(event.output.path)) latest.set(event.output.path, event.id);
  function fileButton(file: SpaceNode, event?: SpaceEvent) {
    const name = file.label.split(/[\\/]/u).at(-1) ?? file.label;
    const historical = at !== null || (event?.output && latest.get(event.output.path) !== event.id);
    const unavailable = event?.output?.exists === false && !event.output.versionId;
    return (
      <button
        type="button"
        data-work-file=""
        className="flex min-w-0 items-center gap-2 text-left text-pac-muted hover:text-pac-focus"
        key={file.id}
        disabled={unavailable || (historical && !event?.output?.versionId)}
        onClick={() => props.onFile(file, event?.output?.versionId)}
      >
        <FileFormatIcon entry={{ name, type: "file" }} size={14} />
        <span className="truncate">{name}</span>
      </button>
    );
  }
  return (
    <div className="@container/work flex h-full min-h-0 min-w-0 flex-1 justify-center overflow-hidden">
      <div
        data-work-sheet=""
        data-phone-pane={props.phoneList?.pane}
        data-phone-project-detail={props.phoneList?.projectDetail ? "" : undefined}
        className="relative flex min-w-0 max-w-5xl flex-1 flex-col"
      >
        <div
          data-work-card=""
          role={props.phoneList ? "region" : undefined}
          aria-label={props.phoneList ? gt`Work timeline` : undefined}
        >
          {selected && (
            <SpaceTimeRuler
              showCurrent={!props.phoneList?.projectDetail}
              decisions={clock.byTime}
              captions={captions}
              moments={moments}
              at={at}
              onChange={setStop}
            />
          )}
          <section
            data-work-summary=""
            aria-busy={pending}
            data-summary-source={result?.source}
            className="scrollbar-gutter-both overflow-y-auto text-center"
            aria-live="polite"
            key={selected?.start ?? period?.end}
          >
            {pending ? (
              <div
                aria-hidden
                className="mx-auto mt-2 h-4 w-48 rounded bg-current opacity-10 motion-safe:animate-pulse"
              />
            ) : (
              <>
                <h3
                  key={props.phoneList?.projectDetail ? heading : undefined}
                  data-work-heading=""
                  className="mx-auto max-w-[568px] text-base leading-6 font-medium text-balance wrap-anywhere"
                >
                  {latestCommit ? (
                    <button
                      type="button"
                      className="max-w-full text-balance wrap-anywhere hover:text-pac-focus"
                      onClick={() => props.onResult(latestCommit)}
                    >
                      {latestCommit.title}
                    </button>
                  ) : (
                    heading ||
                    (props.onNewSession &&
                      !snapshot.roots.length &&
                      !work.length &&
                      !props.warning &&
                      gt`No conversations yet`) ||
                    (!session && body) ||
                    (!body && !props.loading && gt`No dated work records yet.`)
                  )}
                </h3>
                {period && (
                  <WorkDetails
                    period={period}
                    fileButton={fileButton}
                    time={time}
                    onOpen={props.onOpen}
                  />
                )}
                {props.warning && (
                  <p role="status" className="mt-1 text-xs text-pac-muted">
                    {props.warning}
                  </p>
                )}
              </>
            )}
          </section>
          {!selected &&
            !pending &&
            !props.loading &&
            !props.warning &&
            !snapshot.roots.length &&
            !work.length &&
            props.onNewSession && (
              <button type="button" data-start-session="" onClick={props.onNewSession}>
                <PlusIcon size={18} />
                {gt`New conversation`}
              </button>
            )}
        </div>
        {!pending && (
          <WorkStage
            management={presentation.management}
            key={JSON.stringify([props.projectId, props.edits?.key, at])}
            {...props}
            overview={project}
            decisionSession={selected?.session}
            recap={recap}
            choices={clock.choices}
            snapshot={snapshot}
            historical={at !== null}
            work={work}
            fileButton={fileButton}
          />
        )}
      </div>
    </div>
  );
}

function WorkStage(
  props: TreeLayout & {
    management: ReturnType<typeof useWorkPresentation>["management"];
    snapshot: WorkSnapshot;
    decisionSession: string | undefined;
    recap: Parameters<typeof workTopics>[5];
    choices: readonly SpaceEvent[];
    historical: boolean;
    work: Work[];
    fileButton: (file: SpaceNode, event?: SpaceEvent) => ReactNode;
  },
) {
  const {
    lead,
    overview,
    snapshot: base,
    edits,
    canWrite,
    historical,
    onChat,
    onOpen,
    work,
    fileButton,
  } = props;
  const { map, correct } = props.management;
  const gt = useGT();
  const [overrides, setOverrides] = useState(new Set<string>());
  const folded = new Set(overrides);
  const [visits, setVisits] = useState<WorkVisits>({ ids: [], index: -1 });
  const [fixed, setFixed] = useState(false);
  // Link pins never select sessions for a batch action.
  const [comparison, setComparison] = useState<Set<string> | null>(null);
  const multiple = comparison !== null;
  const canEdit = !!edits && canWrite && !historical;
  const editing = multiple && canEdit;
  function enter() {
    focusTrace(null);
    setComparison(new Set());
    setFixed(false);
  }
  const [hover, setHover] = useState<string | null>(null);

  // A quick pass across rows, gutters or wires must not re-light the whole tree.
  // Keep the previous trace until the pointer settles on its next target.
  const preview = useRef<{ timer?: number; node: string | null; wire: string | null }>({
    node: null,
    wire: null,
  });
  const trace = useStableCallback((id: string | null, source: "node" | "wire" = "node") => {
    if (editing) return;
    const pending = preview.current;
    pending[source] = id;
    const target = pending.node ?? pending.wire;
    window.clearTimeout(pending.timer);
    pending.timer = window.setTimeout(() => setHover(target), target ? 75 : 65);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancel the pending pointer preview when changing project or time.
  useEffect(() => {
    const pending = preview.current;
    return () => window.clearTimeout(pending.timer);
  }, []);
  function focusTrace(id: string | null) {
    window.clearTimeout(preview.current.timer);
    preview.current.node = null;
    preview.current.wire = null;
    setHover(id);
  }
  const previewRow = (id: string) => ({
    onPointerEnter: (event: PointerEvent) => {
      if (event.pointerType !== "touch") trace(id);
    },
    onPointerLeave: () => trace(null),
  });
  const stage = useRef<HTMLElement>(null);
  const [variant, setVariant] = useState<WorkLinkVariant>("light");
  function toggle(id: string) {
    setOverrides((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }
  const editor = useSpaceTreeEditor(
    base,
    overview,
    historical ? undefined : edits,
    lead?.botId,
    (id) => {
      if (folded.has(id)) toggle(id);
    },
    () => stage.current?.focus({ preventScroll: true }),
    canWrite,
    { folded: editing ? folded : undefined, enter, inlineMenu: !!props.phoneList },
  );
  const snapshot = editor.tree;
  const bots = snapshot.bots.filter((n) => n.botId !== lead?.botId);
  const botById = new Map(overview.bots?.map((b) => [b.botId, b]));
  const sessions = snapshot.roots;
  // A Bot's global status can include private conversations. Show a task name
  // only for a running session assigned to that Bot in this project.
  const tasks = new Map<string, string>();
  if (!historical) {
    for (const row of snapshot.nodes.values()) {
      const owner = editor.owners[row.id];
      if (owner && (row.threadStatus === "running" || row.threadStatus === "background")) {
        tasks.set(owner, row.label);
      }
    }
  }
  const botStates = {
    running: gt({ context: "PAC thread status" })`Running`,
    waiting: gt({ context: "PAC thread status" })`Needs decision`,
    error: gt({ context: "PAC thread status" })`Failed`,
    paused: gt`Paused`,
    idle: gt({ context: "agent status" })`Idle`,
  };
  const leadKey = lead ? "bot:" + lead.botId : "lead";
  const leadNode = snapshot.nodes.get(leadKey);
  const leadEdit = leadNode ? editor.row?.(leadNode) : undefined;
  const topics = workTopics(snapshot, map, overview, editor.owners, props.choices, props.recap);
  const available = (id: string) =>
    id.startsWith("topic:") ? topics.topics.has(id.slice(6)) : topics.visible.has(id);
  const current = visits.ids[visits.index];
  const pinned = (fixed || multiple) && current && available(current) ? current : null;
  function neighbor(step: 1 | -1) {
    for (let index = visits.index + step; index >= 0 && index < visits.ids.length; index += step) {
      const id = visits.ids[index]!;
      if (available(id)) return () => select(id, index);
    }
    return null;
  }
  function route(id: string) {
    if (id === leadKey) return id;
    const node = snapshot.nodes.get(id);
    if (node?.kind === "bot") return folded.has("bots") ? "bots" : id;
    if (folded.has("sessions")) return "sessions";
    let parent = node?.parentSessionId;
    const seen = new Set<string>();
    while (parent && !seen.has(parent)) {
      seen.add(parent);
      if (folded.has(parent)) id = parent;
      parent = snapshot.nodes.get(parent)?.parentSessionId;
    }
    return id;
  }
  const focus =
    (pinned ? topics.visible.get(pinned) : undefined) ??
    (props.decisionSession ? topics.visible.get(props.decisionSession) : undefined) ??
    work
      .flatMap((w) => w.ids)
      .map((id) => topics.visible.get(id))
      .find((n) => n?.sessionRootId) ??
    sessions[0] ??
    bots[0] ??
    leadNode;
  const selected = editing
    ? pinned && comparison?.has(pinned)
      ? pinned
      : undefined
    : (pinned ?? focus?.id);
  const pins = comparison ?? new Set(fixed && pinned ? [pinned] : []);
  const selectedKeys = (multiple ? [...pins].filter(available) : selected ? [selected] : [])
    .filter((id) => !id.startsWith("topic:"))
    .map(route);
  const pointed = editor.activeDrag ?? hover;
  const traced = new Set(multiple || !pointed ? pins : []);
  if (pointed) traced.add(pointed);
  const links = workTraces(traced, topics, route);
  const active = links.paths;
  function finish() {
    editor.clearSelection();
    focusTrace(null);
    setComparison(null);
    setFixed(false);
  }
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Follow an explicitly selected dependency in the scrollable tree.
  useLayoutEffect(() => {
    const host = stage.current;
    if (!host || !pinned || multiple) return;
    const destination =
      host.querySelector<HTMLElement>("[data-work-target][aria-current=true]") ??
      host.querySelector<HTMLElement>("[data-work-target][data-lit]");
    if (destination) {
      for (
        let parent = pinned.startsWith("topic:") ? null : destination.closest("details");
        parent;
        parent = parent.parentElement?.closest("details") ?? null
      )
        parent.open = true;
      destination.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
    (
      host.querySelector<HTMLElement>("[data-work-left] [data-work-selected]") ??
      host.querySelector<HTMLElement>("[data-work-left] [data-lit]")
    )?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [pinned, stage, multiple]);
  function select(id: string, index?: number) {
    focusTrace(comparison && !editing && index !== undefined ? id : null);
    if (editing && index !== undefined) setComparison(new Set([id]));
    if (comparison && index === undefined) {
      const next = new Set(comparison);
      if (!next.delete(id)) next.add(id);
      setComparison(next);
      if (!next.has(id)) return;
    } else if (!comparison) {
      setFixed(index !== undefined || !fixed || pinned !== id);
    }
    setVisits((prev) => (index === undefined ? visitWork(prev, selected, id) : { ...prev, index }));
    if (id.startsWith("topic:")) {
      if (folded.has("sessions")) toggle("sessions");
      return;
    }
    const target = topics.visible.get(id);
    if (!target) return;
    const expand = new Set([target.botId ? "bots" : "sessions"]);
    let root = target;
    while (root.parentSessionId && !expand.has(root.parentSessionId)) {
      const parent = topics.visible.get(root.parentSessionId);
      if (!parent) break;
      expand.add(parent.id);
      root = parent;
    }
    setOverrides((prev) => {
      const next = new Set(prev);
      for (const key of expand) if (folded.has(key) && !next.delete(key)) next.add(key);
      return next;
    });
  }
  const highlight = (id: string) => ({
    "aria-pressed": multiple ? pins.has(id) : undefined,
    onFocus: () => {
      if (!editing) focusTrace(id);
    },
    onBlur: () => focusTrace(null),
    onClick: () => select(id),
  });
  function arrow(id: string, name: string) {
    return (
      <button
        type="button"
        data-work-fold=""
        aria-label={(folded.has(id) ? gt`Expand` : gt`Collapse`) + " · " + name}
        aria-expanded={!folded.has(id)}
        onClick={() => toggle(id)}
      >
        <ChevronRightIcon size={14} />
      </button>
    );
  }
  function family(key: string, name: string, count: number, rows: ReactNode) {
    return (
      <li key={key}>
        <div
          data-work-row=""
          {...(key === "sessions" ? editor.rootDrop : {})}
          data-work-selected={selectedKeys.includes(key) || undefined}
          data-work-source={key}
          data-lit={active.has(key) || undefined}
        >
          {arrow(key, name)}
          {key === "sessions" && editor.selectAll}
          <button
            type="button"
            className="flex flex-1 items-center justify-between font-semibold"
            onClick={() => toggle(key)}
            aria-expanded={!folded.has(key)}
          >
            <span
              data-glyph=""
              role={props.phoneList ? "heading" : undefined}
              aria-level={props.phoneList ? 2 : undefined}
            >
              {name}
            </span>
            <small>{count}</small>
          </button>
          {editor.heading(key)}
        </div>
        {!folded.has(key) && count > 0 && <ul>{rows}</ul>}
        {key === "bots" && count === 0 && editor.newBot && (
          <button type="button" data-work-add-bot="" onClick={editor.newBot}>
            <PlusIcon size={14} aria-hidden />
            {gt`New bot`}
          </button>
        )}
      </li>
    );
  }
  function person(n: SpaceNode, depth = 0): ReactNode {
    const edit = editor.row?.(n);
    const group = snapshot.children.get(n.id) ?? [];
    const forks = group.filter((k) => !k.subagent),
      agents = group.filter((k) => k.subagent);
    const bot = n.botId ? botById.get(n.botId) : undefined;
    const model = historical ? snapshot.models.get(n.id) : n.model;
    const mark = modelMark(model);
    const canOpenSession = !!n.threadId && !multiple && !historical;
    const canChat =
      !multiple &&
      !historical &&
      bot &&
      !bot.paused &&
      overview.canDispatch &&
      overview.team?.members.includes(bot.botId);
    const status =
      bot && !historical
        ? bot.paused
          ? botStates.paused
          : (tasks.get(n.id) ?? botStates[bot.activity?.status ?? "idle"])
        : undefined;
    return (
      <li key={n.id}>
        <div
          data-work-row=""
          {...previewRow(n.id)}
          {...edit?.attrs}
          data-work-source={n.id}
          data-dispatch-target={
            n.botId ? "bot:" + n.botId : n.threadId ? "session:" + n.threadId : undefined
          }
          data-work-session={n.kind === "session" ? n.id : undefined}
          data-work-selected={selectedKeys.includes(n.id) || undefined}
          data-lit={active.has(n.id) || undefined}
        >
          {group.length ? arrow(n.id, n.label) : <span className="w-4 shrink-0" />}
          {edit?.checkbox}
          {edit?.input}
          <WorkButton
            {...edit?.drag}
            type="button"
            data-work-label=""
            detail={[n.label, status, model].filter(Boolean).join(" · ")}
            aria-label={status ? n.label : undefined}
            aria-description={status}
            aria-current={selected === n.id || undefined}
            {...highlight(n.id)}
            onClick={() => {
              if (canChat || (canOpenSession && (n.sessionRootId || props.phoneList))) {
                onOpen(n);
                return;
              }
              select(n.id);
            }}
            onDoubleClick={editing ? undefined : () => (edit ? edit.rename() : onOpen(n))}
            onKeyDown={(e) => {
              if (!multiple && e.key === "Enter") {
                e.preventDefault();
                onOpen(n);
              }
            }}
          >
            <span data-work-avatar="" aria-hidden>
              {bot ? (
                <BotAvatar
                  bot={bot}
                  state={historical ? "idle" : projectBotState(bot)}
                  size={20}
                  motion={false}
                  interactive={false}
                />
              ) : depth ? (
                <GitForkIcon size={14} />
              ) : mark === "generic" ? (
                <BotIcon size={16} className="text-pac-muted" />
              ) : (
                <span
                  ref={pauseOffscreenLoop}
                  data-work-mark={mark}
                  data-working={
                    (!historical && (n.status === "running" || n.status === "background")) ||
                    undefined
                  }
                />
              )}
            </span>
            <span data-glyph="" className={canChat ? "truncate cursor-pointer!" : "truncate"}>
              {n.label}
            </span>
            {status && (
              <small data-work-bot-status="" className="ml-auto max-w-[45%] truncate">
                {status}
              </small>
            )}
            {edit?.owner}
            {forks.length > 0 && (
              <small data-work-count="">
                <GitForkIcon size={14} />
                {forks.length} <span>{gt`Fork`}</span>
              </small>
            )}
            {agents.length > 0 && (
              <small data-work-count="">
                <BotIcon size={14} />
                {agents.length} <span>{gt`Subagents`}</span>
              </small>
            )}
            {!status && model && (
              <small data-work-model="" className="ml-auto truncate">
                {model}
              </small>
            )}
          </WorkButton>
          {canOpenSession && !props.phoneList && (
            <button
              type="button"
              aria-label={gt`Open conversation` + " · " + n.label}
              onClick={() => onOpen(n)}
              className="grid size-6 shrink-0 place-items-center rounded-md text-pac-muted hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus"
            >
              <MessageSquareIcon size={14} />
            </button>
          )}
          {edit?.menu}
        </div>
        {!folded.has(n.id) && group.length > 0 && (
          <ul>
            {forks.map((child) => person(child, depth + 1))}
            {agents.length > 0 && (
              <li>
                <AgentStrip>
                  {agents.map((a) => (
                    <WorkButton
                      type="button"
                      key={a.id}
                      {...previewRow(a.id)}
                      {...highlight(a.id)}
                      detail={[a.label, a.model].filter(Boolean).join(" · ")}
                      data-work-selected={selectedKeys.includes(a.id) || undefined}
                      onDoubleClick={editing ? undefined : () => onOpen(a)}
                      onKeyDown={(e) => {
                        if (!multiple && e.key === "Enter") {
                          e.preventDefault();
                          onOpen(a);
                        }
                      }}
                      data-work-source={a.id}
                      data-lit={active.has(a.id) || undefined}
                      className="flex max-w-40 shrink-0 items-center gap-1 truncate"
                    >
                      <BotIcon size={12} />
                      <span data-glyph="" className="truncate">
                        {a.label}
                      </span>
                    </WorkButton>
                  ))}
                </AgentStrip>
              </li>
            )}
          </ul>
        )}
      </li>
    );
  }
  return (
    <section
      ref={stage}
      tabIndex={-1}
      data-work-stage=""
      data-work-editing={editing || undefined}
      data-variant={variant}
      className="relative isolate flex min-h-0 flex-1 flex-col overflow-hidden rounded-pac-card border border-border"
      onKeyDown={(event) => {
        if (
          !event.currentTarget.contains(event.target as Node) ||
          (event.target as HTMLElement).closest("[data-topic-form]")
        )
          return;
        editor.keys(event);
        if (event.key === "Escape" && !event.defaultPrevented && !editor.dialogOpen) {
          finish();
          if (editing)
            stage.current
              ?.querySelector<HTMLButtonElement>("[data-work-navigation] button")
              ?.focus();
        }
      }}
    >
      <div data-work-navigation="">
        <ToolbarButton
          label={
            canEdit ? (editing ? gt`Done` : gt`Enter edit mode`) : gt`Select multiple connections`
          }
          pressed={multiple}
          onClick={multiple ? finish : enter}
        >
          {editing ? (
            <span className="whitespace-nowrap px-2 text-xs font-medium">{gt`Done`}</span>
          ) : (
            <MorphIcon
              icon={ListChecks}
              size={16}
              strokeWidth={1.75}
              reducedMotion="user"
              aria-hidden
            />
          )}
        </ToolbarButton>
        <ToolbarButton
          label={gt`Reset connections`}
          disabled={multiple ? !pins.size : !fixed}
          onClick={() => {
            focusTrace(null);
            setFixed(false);
            if (multiple) setComparison(new Set());
          }}
        >
          <MorphIcon
            icon={RotateCcw}
            size={16}
            strokeWidth={1.75}
            reducedMotion="user"
            aria-hidden
          />
        </ToolbarButton>
        <PacNavigationButtons
          backLabel={gt`Go back`}
          forwardLabel={gt`Go forward`}
          back={neighbor(-1)}
          forward={neighbor(1)}
        />

      </div>
      <SpaceWorkLead
        call={historical ? undefined : props.supervisorCall}
        plan={historical ? undefined : props.supervisorPlan}
        {...(leadEdit && {
          dropProps: leadEdit.attrs,
          editor: (
            <>
              {leadEdit.input}
              {leadEdit.menu}
            </>
          ),
          onRename: leadEdit.rename,
        })}
        variant={variant}
        selectVariant={setVariant}
        lead={lead}
        phoneLeadLabel={props.phoneLeadLabel}
        onChat={onChat}
        onInspect={
          leadNode && (multiple || historical || !overview.canDispatch || lead?.paused)
            ? () => select(leadKey)
            : undefined
        }
        active={active.has(leadKey)}
        onTrace={trace}
        historical={historical}
      />
      <TooltipProvider delay={500} closeDelay={0} timeout={0}>
        <TooltipScrollDismissArea data-work-panes="" className="relative grid min-h-0 flex-1">
          {/* Keep both panes mounted. The sweep observes hidden changes to recapture visible text. */}
          <div
            hidden={props.phoneList?.pane === "progress"}
            data-work-left=""
            data-work-pane="people"
            className="overflow-auto"
          >
            <ul data-work-list="">
              {family(
                "bots",
                gt`BOTS`,
                bots.length,
                bots.map((n) => person(n)),
              )}
              {family(
                "sessions",
                SPACE_SESSION_GROUP,
                sessions.length,
                sessions.map((n) => person(n)),
              )}
            </ul>
          </div>
          <div
            hidden={props.phoneList?.pane === "people"}
            data-work-right=""
            data-work-pane="progress"
            className="overflow-auto"
          >
            <div data-work-list="">
              <ProjectRelationships
                topics={topics}
                work={work}
                focus={selected}
                targets={links.targets}
                pinned={pins}
                multiple={multiple}
                route={route}
                trace={trace}
                select={select}
                correct={correct}
                fileButton={fileButton}
              />
            </div>
          </div>
          {editor.bar}
          {!props.phoneList && (
            <SpaceWorkLinks
              variant={variant}
              paths={links.paths}
              onTrace={(id) => trace(id, "wire")}
            />
          )}
        </TooltipScrollDismissArea>
      </TooltipProvider>
    </section>
  );
}

function WorkButton({ detail, ...props }: ComponentProps<"button"> & { detail: string }) {
  return (
    <Tooltip
      disableHoverablePopup
      onOpenChange={(open, event) => {
        if (!open) return;
        const text = event.trigger?.querySelector<HTMLElement>("[data-glyph]");
        if (
          !text ||
          (text.scrollHeight <= text.clientHeight && text.scrollWidth <= text.clientWidth)
        )
          event.cancel();
      }}
    >
      <TooltipTrigger render={<button {...props} />} />
      <TooltipPopup className="max-w-80 whitespace-pre-wrap wrap-anywhere">{detail}</TooltipPopup>
    </Tooltip>
  );
}
