// oxlint-disable shadcn/no-unknown-classes -- Factory uses scoped classes defined in factory.css.
import { useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";
import {
  UserRound,
  Check,
  ChevronDown,
  Circle,
  CircleDashed,
  Columns3,
  Box,
  Folder,
  ListFilter,
  MessageSquare,
  Paperclip,
  Plus,
  Search,
  SquareArrowOutUpRight,
  X,
} from "lucide-react";
import type { ContextMenuItem } from "@t3tools/contracts";
import type { MouseEvent, ReactNode } from "react";
import { joinMenuGroups } from "~/components/threadActionMenu.logic";
import { contextMenuSourceOf } from "~/contextMenuSource";
import { writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import { useNowMinute } from "~/hooks/useNowMinute";
import { ensureLocalApi } from "~/localApi";
import { PAC_SPACE_NAME } from "../spaceFeature";
import { byTurn, factoryItems, inFlight, priorities, turnsOf } from "./factory.logic";
import { FactoryCard, Rank } from "./FactoryCard";
import { FactoryCrew } from "./FactoryCrew";
import { FactoryMotion, liftCard } from "./FactoryMotion";
import type { FactoryFeed } from "./useFactoryTasks";
import "./factory.css";

const FACTORY_NAME = "Factory";

export type FactoryAssignee = {
  id: string;
  name: string;
  icon: ReactNode;
  /** The picture on cards. A Bot shows what it is doing there. */
  face?: (phase?: string, size?: number) => ReactNode;
  /** The agent's own color, for its bar and its cards in motion. */
  color?: string | undefined;
  status: string;
  kind?: "bot" | "cli";
  ready?: boolean;
  modelSelection?: { model: string };
};
const self: FactoryAssignee = { id: "我", name: "我", icon: <UserRound />, status: "手动处理" };

export type FactoryRun = {
  id: string;
  kind: "cli" | "bot";
  phase: "queued" | "starting" | "running" | "waiting" | "failed" | "done";
  queuedAt: number;
  startedAt?: number;
  session?: string;
  error?: string;
};

export type FactoryTask = {
  revision?: number;
  id: number;
  title: string;
  description: string;
  owner: string;
  group: string;
  state: number;
  priority: string;
  session: string;
  feedback: string;
  files: { name: string; url: string }[];
  time: string;
  returned?: boolean;
  projectId?: string | null;
  run?: FactoryRun;
};
export type FactorySession = {
  id: string;
  title: string;
  projectId: string | null;
  icon?: ReactNode;
  agent?: string | undefined;
  time?: string;
  owner?: string;
  subagent?: boolean;
  /** Shown elsewhere, such as a Bot's thread, so it gets no card. A task can still link it. */
  internal?: boolean;
  /** Set while the session works. */
  phase?: "starting" | "running" | "waiting" | undefined;
  /** Set while its computer cannot be reached, so the phase may be out of date. */
  connection?: "connecting" | "reconnecting" | "offline" | undefined;
  open: () => void;
};
// A live session is a view-only card. It has no Factory task ID or write actions.
export type FactoryItem =
  | FactoryTask
  | {
      id: null;
      title: string;
      session: string;
      projectId: string | null;
      owner: string;
      state: 1;
      group: "";
      priority: "";
      run: FactoryRun;
      connection: FactorySession["connection"];
      open: () => void;
    };

type MenuAction =
  | "open"
  | "run"
  | "session"
  | "approve"
  | "return"
  | "retry"
  | "state"
  | `state:${number}`
  | "priority"
  | `priority:${string}`
  | "project"
  | `project:${string}`
  | "duplicate"
  | "copy"
  | "copy-id"
  | "copy-title"
  | "delete";
const toggled = (list: string[], item: string) =>
  list.includes(item) ? list.filter((x) => x !== item) : [...list, item];
const shortDate = new Intl.DateTimeFormat("zh-CN", {
  month: "numeric",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});
function displayTime(time: string) {
  const timestamp = Date.parse(time);
  return Number.isFinite(timestamp) ? shortDate.format(timestamp) : time;
}
function Avatar({ person }: { person: FactoryAssignee | undefined }) {
  return (
    <span className="fac-avatar" aria-hidden="true">
      {person?.icon ?? "?"}
    </span>
  );
}
function closePopup(popup: HTMLDetailsElement | null) {
  if (!popup) return;
  popup.open = false;
  popup.querySelector("summary")?.focus();
}
// Native details keep these popups inside a modal dialog's top layer, where a portal would be inert.
function Popup({
  className,
  label,
  trigger,
  onToggle,
  children,
}: {
  className: string;
  label: string;
  trigger: ReactNode;
  onToggle?: (open: boolean) => void;
  children: ReactNode;
}) {
  return (
    <details
      className={className}
      onToggle={(e) => onToggle?.(e.currentTarget.open)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false;
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape" && e.currentTarget.open) {
          e.preventDefault();
          closePopup(e.currentTarget);
        }
      }}
    >
      <summary aria-label={label}>{trigger}</summary>
      <div className="fac-popup" tabIndex={-1}>
        {children}
      </div>
    </details>
  );
}
type Choice = {
  id: string;
  name: string;
  icon: ReactNode;
  note?: ReactNode;
  detail?: ReactNode;
  terms?: string | undefined;
  disabled?: boolean;
};
function ChoicePopup({
  className,
  label,
  trigger,
  choices,
  value,
  change,
  search,
  placeholder,
  empty,
}: {
  className: string;
  label: string;
  trigger: ReactNode;
  choices: Choice[];
  value: string;
  change: (id: string) => void;
  search: string;
  placeholder: string;
  empty: string;
}) {
  const [term, setTerm] = useState("");
  const list = useRef<HTMLDivElement>(null);
  const matches = choices.filter((c) =>
    [c.name, c.terms ?? ""].join(" ").toLowerCase().includes(term.trim().toLowerCase()),
  );
  return (
    <Popup
      className={className}
      label={label}
      trigger={trigger}
      onToggle={(open) => {
        if (!open) setTerm("");
        else list.current?.scrollTo(0, 0);
      }}
    >
      {choices.length > 5 && (
        <label className="fac-search">
          <Search />
          <input
            placeholder={placeholder}
            aria-label={search}
            value={term}
            onChange={(e) => {
              setTerm(e.target.value);
              list.current?.scrollTo(0, 0);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.preventDefault();
            }}
          />
        </label>
      )}
      <div ref={list} className="fac-options">
        {!matches.length && <small className="fac-empty">{empty}</small>}
        {matches.map((c) => (
          <button
            type="button"
            key={c.id}
            aria-pressed={c.id === value}
            disabled={c.disabled}
            onClick={(e) => {
              change(c.id);
              closePopup(e.currentTarget.closest("details"));
            }}
          >
            <span className="fac-avatar" aria-hidden="true">
              {c.icon}
            </span>
            <span className="fac-name">
              <span>{c.name}</span>
              {c.detail && <small>{c.detail}</small>}
            </span>
            {c.note && <small>{c.note}</small>}
            {c.id === value && <Check />}
          </button>
        ))}
      </div>
    </Popup>
  );
}
function AssigneePicker({
  people,
  value,
  change,
}: {
  people: FactoryAssignee[];
  value: string;
  change: (id: string) => void;
}) {
  const gt = useGT();
  const selected = people.find((p) => p.id === value);
  return (
    <div className="fac-assignee">
      {gt`负责人`}
      <ChoicePopup
        className="fac-up"
        label={gt`负责人`}
        search={gt`搜索负责人`}
        placeholder={gt`搜索 CLI 或 Bot`}
        empty={gt`没有匹配的负责人`}
        value={value}
        change={change}
        trigger={
          <>
            <Avatar person={selected} />
            {selected?.name ?? gt`设备上不可用`}
            <span className="fac-grow" />
            <ChevronDown />
          </>
        }
        choices={people.map((p) => ({
          id: p.id,
          name: p.name,
          icon: p.icon,
          terms: p.kind,
          disabled: p.ready === false,
          note: (
            <>
              {p.kind === "bot" ? gt`Bot · ` : ""}
              {p.status}
            </>
          ),
        }))}
      />
    </div>
  );
}
function SessionDetail({ session }: { session: FactorySession }) {
  const gt = useGT();
  return (
    <>
      {session.phase && <i className="fac-live" />}
      {[session.phase ? gt`执行中` : "", session.agent, displayTime(session.time ?? "")]
        .filter(Boolean)
        .join(" · ")}
    </>
  );
}
function FilterRows({
  label,
  rows,
  selected,
  toggle,
}: {
  label: string;
  rows: { id: string; name: string; icon: ReactNode; count: number }[];
  selected: string[];
  toggle: (id: string) => void;
}) {
  if (!rows.length) return null;
  return (
    <div role="group" aria-label={label}>
      <h4>{label}</h4>
      <div className="fac-options">
        {rows.map((row) => (
          <button
            type="button"
            role="checkbox"
            aria-checked={selected.includes(row.id)}
            aria-label={row.name}
            key={row.id}
            onClick={() => toggle(row.id)}
          >
            <span className="fac-check">
              <Check />
            </span>
            <span className="fac-avatar" aria-hidden="true">
              {row.icon}
            </span>
            <span className="fac-name">
              <span>{row.name}</span>
            </span>
            <small>{row.count}</small>
          </button>
        ))}
      </div>
    </div>
  );
}
export function FactorySwitch({
  active,
  change,
}: {
  active: boolean;
  change: (v: boolean) => void;
}) {
  const gt = useGT();
  return (
    <nav className="fac-switch" aria-label={gt`项目模式`}>
      <button aria-pressed={!active} onClick={() => change(false)}>
        <Box />
        {PAC_SPACE_NAME}
      </button>
      <button aria-pressed={active} onClick={() => change(true)}>
        <Columns3 />
        {FACTORY_NAME}
      </button>
    </nav>
  );
}
function Select({
  label,
  options,
  value,
  set,
}: {
  label: string;
  options: string[];
  value: string;
  set: (s: string) => void;
}) {
  return (
    <label>
      {label}
      <span className="fac-select">
        {options === priorities ? <Rank /> : <Circle />}
        <select value={value} onChange={(e) => set(e.target.value)} aria-label={label}>
          {options.map((o) => (
            <option key={o}>{o}</option>
          ))}
        </select>
        <ChevronDown />
      </span>
    </label>
  );
}
const blank: FactoryTask = {
  id: 0,
  title: "",
  description: "",
  state: 0,
  group: "非项目",
  owner: self.id,
  priority: "中",
  files: [],
  session: "",
  feedback: "",
  time: "刚刚",
};
export default function FactoryBoard({
  project,
  projectId,
  projects,
  onProjectChange,
  openRun,
  assignees = [],
  feed,
  sessions = [],
  source,
  canWrite,
}: {
  project: string;
  assignees?: readonly FactoryAssignee[];
  projectId?: string;
  projects?: readonly { id: string; name: string; writable: boolean }[];
  onProjectChange?: (id: string | null) => void;
  openRun?: (task: FactoryTask) => void;
  feed: FactoryFeed;
  sessions?: readonly FactorySession[];
  source?: string;
  canWrite: boolean;
}) {
  const gt = useGT();
  const states = [gt`待开始`, gt`进行中`, gt`待确认`, gt`已完成`];

  const phaseNames = {
    queued: gt`排队中`,
    starting: gt`正在启动`,
    running: gt`执行中`,
    waiting: gt`等你处理`,
    failed: gt`执行失败`,
    done: gt`已交付`,
  };
  const people = [{ ...self, name: gt`我`, status: gt`手动处理` }, ...assignees];
  const lookup = (id: string) => people.find((person) => person.id === id);
  const { tasks, error: serviceError, loading } = feed;
  const projectLabel = (id?: string | null) =>
    id ? (projects?.find((p) => p.id === id)?.name ?? "项目不可用") : "非项目";
  const canUse = (id?: string | null) =>
    !projects || id === null || projects.some((p) => p.id === id && p.writable);
  const [original, setOriginal] = useState<FactoryTask | null>(null);
  const reviewing = original?.state === 2 && !!original.id;
  const writable = canWrite && !loading && !serviceError;
  const [draft, setDraft] = useState<FactoryTask | null>(null);
  // A running task is read-only. Keep its open detail in sync when an agent delivers.
  const currentRun = original?.run;
  const live =
    currentRun && inFlight(currentRun) ? tasks.find((t) => t.run?.id === currentRun.id) : null;
  if (
    live &&
    original &&
    (live.run?.phase !== currentRun?.phase || live.revision !== original.revision)
  ) {
    setOriginal(live);
    setDraft(live);
  }
  const [owners, setOwners] = useState<string[]>([]),
    [groups, setGroups] = useState<string[]>([]),
    [ranks, setRanks] = useState<string[]>([]),
    [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const now = Date.parse(useNowMinute() + ":00Z");
  const board = useRef<HTMLDivElement>(null),
    sky = useRef<HTMLDivElement>(null),
    dropped = useRef<{ id: number; left: number; top: number }>(null);
  const [held, setHeld] = useState<{ id: number; x: number; y: number } | null>(null),
    [over, setOver] = useState(-1);
  const agent = draft && draft.owner !== self.id && projects ? lookup(draft.owner) : undefined;
  const editable = writable && !inFlight(draft?.run) && canUse(draft?.projectId);
  const historical =
    !!draft?.id && !draft.run && draft.owner !== self.id && draft.owner === original?.owner;
  const completed = !!original?.id && original.state === 3;
  const groupOf = (task: FactoryItem) => (projects ? (task.projectId ?? "") : task.group);
  const reachable = factoryItems(tasks, sessions, projects);
  const visible = reachable.filter(
    (x) =>
      (!owners.length || owners.includes(x.owner)) &&
      (!groups.length || groups.includes(groupOf(x))) &&
      (!ranks.length || ranks.includes(x.priority)) &&
      (x.id === null ? x.title : x.title + " PAC-" + x.id)
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  );
  // Only offer choices that lead somewhere, plus any that are still selected.
  const ownerRows = people
    .map(({ id, name, icon }) => ({
      id,
      name,
      icon,
      count: reachable.filter((t) => t.owner === id).length,
    }))
    .filter((row) => row.count || owners.includes(row.id))
    .sort((a, b) => b.count - a.count);
  const turns = turnsOf(tasks);
  const topics = [...new Set(reachable.map(groupOf))].filter(Boolean).sort();
  const movable = (task: FactoryTask) =>
    writable && canUse(task.projectId) && !inFlight(task.run) && task.run?.phase !== "queued";
  const groupRows = [...new Set([...reachable.map(groupOf), ...groups])]
    .map((id) => ({
      id,
      name: projects ? projectLabel(id || null) : id,
      icon: id ? <Folder /> : <CircleDashed />,
      count: reachable.filter((t) => groupOf(t) === id).length,
    }))
    .sort((a, b) => b.count - a.count);
  const filters = [
    ...ranks.map((id) => ({
      id: "rank:" + id,
      name: gt`${{ priority: id }}优先级`,
      icon: <Rank className={"fac-p" + priorities.indexOf(id)} />,
      drop: () => setRanks(toggled(ranks, id)),
    })),
    ...owners.map((id) => ({
      id: "owner:" + id,
      name: lookup(id)?.name ?? gt`设备上不可用`,
      icon: <Avatar person={lookup(id)} />,
      drop: () => setOwners(toggled(owners, id)),
    })),
    ...groups.map((id) => ({
      id: "group:" + id,
      name: groupRows.find((row) => row.id === id)!.name,
      icon: <Folder />,
      drop: () => setGroups(toggled(groups, id)),
    })),
  ];
  function clearFilters() {
    setOwners([]);
    setGroups([]);
    setRanks([]);
    setQuery("");
  }
  const linkable = sessions.filter(
    (s) => !s.subagent && s.projectId === (draft?.projectId ?? null),
  );
  const linked = draft?.session ? sessions.find((s) => s.id === draft.session) : undefined;
  function open(task: FactoryTask) {
    setError("");
    if (projects && !task.id && task.projectId === undefined)
      task = { ...task, projectId: projectId ?? null, group: projectLabel(projectId) };
    onProjectChange?.(task.projectId ?? null);
    setOriginal(task);
    setDraft(task);
  }
  function close() {
    dialog.current?.close();
    onProjectChange?.(projectId ?? null);
    setDraft(null);
    setOriginal(null);
    setError("");
  }
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Open the native modal only after React commits its fields.
  useEffect(() => {
    if (draft && !dialog.current?.open) dialog.current?.showModal();
  }, [draft]);
  function update(change: Partial<FactoryTask>) {
    setDraft((old) => old && { ...old, ...change });
  }
  async function save(task: FactoryTask, decision?: "return" | "approve" | "retry") {
    if (!writable || busy || !canUse(task.projectId) || inFlight(task.run)) return;
    if (!task.title.trim()) {
      setError(gt`请填写任务标题`);
      return;
    }
    if (task.owner !== self.id && !lookup(task.owner) && task.owner !== original?.owner) {
      setError(gt`负责人已不可用，请重新选择`);
      return;
    }
    const previous = original ?? tasks.find((t) => t.id === task.id);
    if (previous?.state === 2 && task.state !== 2 && !decision) {
      open(previous);
      setError(gt`请在详情中退回修改或确认完成`);
      return;
    }
    if (decision === "return" && !task.feedback.trim()) {
      setError(gt`请填写修改要求`);
      return;
    }
    const assigned = lookup(task.owner);
    const run = task.run;
    const schedule =
      task.owner !== self.id &&
      (!task.id ||
        previous?.owner !== task.owner ||
        decision === "return" ||
        decision === "retry" ||
        // A waiting card keeps its place and model unless it moves to another project.
        (run?.phase === "queued" && previous?.projectId !== task.projectId));
    if (schedule && projects) {
      if (!assigned?.ready || !assigned.kind) {
        setError(gt`负责人未就绪，请检查设备登录状态或重新选择`);
        return;
      }
      if (assigned.kind === "bot" && task.files.length) {
        setError(gt`Bot 暂不支持附件，请移除后提交`);
        return;
      }
      task = { ...task, state: 0 };
    }
    setBusy(true);
    setError("");
    try {
      await feed.submit(
        decision ?? "save",
        {
          ...task,
          title: task.title.trim(),
          ...(projects && { group: projectLabel(task.projectId) }),
        },
        schedule ? assigned?.modelSelection?.model : undefined,
      );
      if (!task.id) clearFilters();
      close();
    } catch (cause) {
      dropped.current = null;
      setError(cause instanceof Error ? cause.message : gt`任务未能保存，请稍后重试`);
    }
    setBusy(false);
  }
  async function approveAll(list: FactoryTask[]) {
    const named = list.slice(0, 6);
    const confirmed = await ensureLocalApi().dialogs.confirm(
      [
        gt`确认完成这 ${{ count: list.length }} 个任务？`,
        ...named.map((task) => `PAC-${task.id} ${task.title}`),
        ...(list.length > named.length
          ? [gt`另外 ${{ count: list.length - named.length }} 个任务`]
          : []),
        ...(list.some((task) => task.run) ? [gt`Agent 的任务确认后不能再退回修改。`] : []),
      ].join("\n"),
    );
    if (!confirmed) return;
    setBusy(true);
    setError("");
    try {
      for (const task of list) await feed.submit("approve", { ...task, state: 3 });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : gt`任务未能保存，请稍后重试`);
    }
    setBusy(false);
  }
  async function remove(task: FactoryTask) {
    const confirmed = await ensureLocalApi().dialogs.confirm(
      [
        gt`删除任务「PAC-${{ id: task.id }} ${{ title: task.title }}」？`,
        inFlight(task.run)
          ? gt`任务正在执行。删除后看板不再跟踪，会话会继续运行，需要停止请先打开会话。`
          : task.run?.phase === "queued"
            ? gt`任务会退出队列，不再执行。`
            : task.run?.session || task.session
              ? gt`只删除看板上的任务，关联的会话会保留。`
              : gt`删除后无法恢复。`,
      ].join("\n"),
      { variant: "destructive" },
    );
    if (!confirmed) return;
    setBusy(true);
    setError("");
    try {
      await feed.submit("delete", task);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : gt`任务未能删除，请稍后重试`);
    }
    setBusy(false);
  }
  async function showMenu(task: FactoryTask, event: MouseEvent) {
    event.preventDefault();
    const position = { x: event.clientX, y: event.clientY };
    const source = contextMenuSourceOf(event);
    const allowed = writable && !busy && canUse(task.projectId);
    const locked = !allowed || inFlight(task.run);
    const session = sessions.find((s) => s.id === task.session);
    const review = task.state === 2;
    const items: readonly ContextMenuItem<MenuAction>[] = joinMenuGroups<MenuAction>([
      [
        { id: "open", label: gt`打开详情` },
        ...(task.run?.session && openRun && task.run.phase !== "starting"
          ? [{ id: "run" as const, label: gt`打开执行会话` }]
          : []),
        ...(session ? [{ id: "session" as const, label: gt`打开关联会话` }] : []),
      ],
      [
        ...(review
          ? [
              { id: "approve" as const, label: gt`确认完成`, disabled: locked },
              { id: "return" as const, label: gt`退回修改…`, disabled: locked },
            ]
          : []),
        ...(task.run?.phase === "failed"
          ? [
              {
                id: "retry" as const,
                label: gt`重新排队`,
                disabled: locked || !lookup(task.owner)?.ready,
              },
            ]
          : []),
        // Agents move their own cards. Review has its own two answers above.
        ...(!task.run && !review
          ? [
              {
                id: "state" as const,
                label: gt`移动到`,
                disabled: locked,
                children: states.map((label, j) => ({
                  id: `state:${j}` as const,
                  label,
                  checked: j === task.state,
                })),
              },
            ]
          : []),
        {
          id: "priority",
          label: gt`优先级`,
          disabled: locked,
          children: priorities.map((label) => ({
            id: `priority:${label}` as const,
            label,
            checked: label === task.priority,
          })),
        },
        ...(projects && !task.run && task.state < 2
          ? [
              {
                id: "project" as const,
                label: gt`所属项目`,
                disabled: locked,
                children: [
                  { id: "project:" as const, label: gt`非项目`, checked: !task.projectId },
                  ...projects.map((p) => ({
                    id: `project:${p.id}` as const,
                    label: p.name,
                    checked: p.id === task.projectId,
                    disabled: !p.writable,
                  })),
                ],
              },
            ]
          : []),
      ],
      [
        { id: "duplicate", label: gt`创建副本…`, disabled: !allowed },
        {
          id: "copy",
          label: gt`复制`,
          children: [
            { id: "copy-id", label: gt`任务编号` },
            { id: "copy-title", label: gt`任务标题` },
          ],
        },
      ],
      [{ id: "delete", label: gt`删除…`, destructive: true, disabled: !allowed }],
    ]);
    const picked = await ensureLocalApi().contextMenu.show(items, position, source);
    if (!picked) return;
    const [action, choice = ""] = picked.split(/:(.*)/s);
    switch (action) {
      case "open":
      case "return":
        return open(task);
      case "run":
        return openRun?.(task);
      case "session":
        return session?.open();
      case "approve":
        return save({ ...task, state: 3 }, "approve");
      case "retry":
        return save(task, "retry");
      case "state":
        if (Number(choice) !== task.state) await save({ ...task, state: Number(choice) });
        return;
      case "priority":
        if (choice !== task.priority) await save({ ...task, priority: choice });
        return;
      case "project":
        if (choice !== (task.projectId ?? ""))
          await save({ ...task, projectId: choice || null, session: "" });
        return;
      case "duplicate": {
        const { title, description, priority, owner, files, group, projectId: target } = task;
        return open({
          ...blank,
          title,
          description,
          priority,
          owner,
          files,
          group,
          projectId: target ?? null,
        });
      }
      case "copy-id":
      case "copy-title":
        try {
          await writeTextToClipboard(action === "copy-id" ? "PAC-" + task.id : task.title);
        } catch {
          setError(gt`复制失败，请重试`);
        }
        return;
      case "delete":
        return remove(task);
    }
  }
  async function attach(files: File[]) {
    if (!files.length) return;
    const currentFiles = draft?.files ?? [];
    const existing = currentFiles.reduce((sum, file) => {
      const data = file.url.slice(file.url.indexOf(",") + 1);
      return sum + (data.length / 4) * 3 - (data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0);
    }, 0);
    if (
      currentFiles.length + files.length > 32 ||
      existing + files.reduce((sum, f) => sum + f.size, 0) > 1_500_000
    ) {
      setError(gt`最多添加 32 个附件，合计不能超过 1.5 MB`);
      return;
    }
    setBusy(true);
    setError("");
    try {
      const added = await Promise.all(
        files.map(
          (file) =>
            new Promise<{ name: string; url: string }>((resolve, reject) => {
              const reader = new FileReader();
              reader.onload = () => resolve({ name: file.name, url: String(reader.result) });
              reader.onerror = reject;
              reader.readAsDataURL(file);
            }),
        ),
      );
      setDraft((old) => old && { ...old, files: [...old.files, ...added] });
    } catch {
      setError(gt`附件读取失败`);
    }
    setBusy(false);
  }
  return (
    <section className="fac" aria-label={FACTORY_NAME}>
      <header>
        <strong>{gt`全部任务`}</strong>
        <span>{visible.length}</span>
        <small>
          {source ? source + " · " : ""}
          {loading
            ? gt`正在同步…`
            : serviceError
              ? gt`同步暂停`
              : source
                ? gt`已同步`
                : gt`独立预览`}
        </small>
        <div className="fac-grow" />
        <label className="fac-search">
          <Search />
          <input
            type="search"
            placeholder={gt`搜索标题或编号`}
            aria-label={gt`搜索任务`}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <Popup
          className="fac-filter"
          label={gt`筛选`}
          trigger={
            <>
              <ListFilter />
              {gt`筛选`}
              {filters.length > 0 && <b>{filters.length}</b>}
            </>
          }
        >
          <div role="group" aria-label={gt`优先级`}>
            <h4>{gt`优先级`}</h4>
            <div className="fac-ranks">
              {priorities.map((rank, j) => (
                <button
                  type="button"
                  role="checkbox"
                  key={rank}
                  aria-checked={ranks.includes(rank)}
                  onClick={() => setRanks(toggled(ranks, rank))}
                >
                  <Rank className={"fac-p" + j} />
                  {rank}
                </button>
              ))}
            </div>
          </div>
          <FilterRows
            label={gt`负责人`}
            rows={ownerRows}
            selected={owners}
            toggle={(id) => setOwners(toggled(owners, id))}
          />
          <FilterRows
            label={gt`所属项目`}
            rows={groupRows}
            selected={groups}
            toggle={(id) => setGroups(toggled(groups, id))}
          />
        </Popup>
        <button className="fac-primary" disabled={!writable || busy} onClick={() => open(blank)}>
          <Plus />
          {gt`新建任务`}
        </button>
      </header>
      <FactoryCrew
        people={[...people.slice(1), people[0]!]}
        tasks={reachable}
        selected={owners}
        toggle={(id) => setOwners(toggled(owners, id))}
      />
      {filters.length > 0 && (
        <div className="fac-filters" role="group" aria-label={gt`已选筛选条件`}>
          {filters.map((f) => (
            <button
              type="button"
              key={f.id}
              aria-label={gt`移除筛选：${{ name: f.name }}`}
              onClick={f.drop}
            >
              {f.icon}
              {f.name}
              <X />
            </button>
          ))}
          <button type="button" className="fac-clear" onClick={clearFilters}>
            {gt`清空`}
          </button>
          <span className="fac-grow" />
          <small>{gt`${{ shown: visible.length }} / ${{ total: reachable.length }} 个任务`}</small>
        </div>
      )}
      {serviceError && (
        <div className="fac-notice" role="alert">
          {serviceError}
          <button type="button" onClick={feed.refresh}>
            {gt`重新连接`}
          </button>
        </div>
      )}
      {error && !draft && <p role="alert">{error}</p>}
      <FactoryMotion board={board} sky={sky} tasks={tasks} dropped={dropped}>
        <div ref={board} className="fac-columns" data-pac-scroll-viewport="">
          {states.map((state, j) => {
            const cards = visible.filter((x): x is FactoryTask => x.id !== null && x.state === j);
            const running = j === 1 ? visible.filter((x) => x.id === null) : [];
            if (!j) cards.sort(byTurn);
            const ready = j === 2 && writable ? cards.filter((x) => canUse(x.projectId)) : [];
            return (
              <section
                key={state}
                aria-label={state}
                data-over={over === j || undefined}
                onDragOver={(e) => {
                  if (writable) e.preventDefault();
                  if (held) setOver(j);
                }}
                onDragLeave={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(-1);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  // A card that changes column is a new element, which gets no dragend.
                  setHeld(null);
                  setOver(-1);
                  const task = tasks.find((t) => t.id === held?.id);
                  if (!held || !task || task.state === j || !movable(task)) return;
                  if (task.state !== 2)
                    dropped.current = {
                      id: task.id,
                      left: e.clientX - held.x,
                      top: e.clientY - held.y,
                    };
                  void save({ ...task, state: j });
                }}
              >
                <h3>
                  <i className={"fac-dot fac-s" + j} />
                  {state}
                  <small>{cards.length + running.length}</small>
                  <span className="fac-grow" />
                  {ready.length > 0 && (
                    <button
                      type="button"
                      className="fac-primary"
                      disabled={busy}
                      onClick={() => void approveAll(ready)}
                    >
                      {gt`全部确认`}
                    </button>
                  )}
                  <button
                    type="button"
                    aria-label={gt`添加到${{ state }}`}
                    disabled={!writable}
                    onClick={() => open({ ...blank, state: j })}
                  >
                    <Plus />
                  </button>
                </h3>
                <div className="fac-cards" data-factory-lane={j} data-pac-scroll-viewport="">
                  {running.map((item) => (
                    <FactoryCard
                      key={item.session}
                      task={item}
                      person={lookup(item.owner)}
                      topic={projects ? projectLabel(item.projectId) : item.group}
                      hue={topics.indexOf(groupOf(item))}
                      turn={0}
                      now={now}
                      held={false}
                      draggable={false}
                      onClick={item.open}
                    />
                  ))}
                  {cards.map((task) => (
                    <FactoryCard
                      key={task.id}
                      task={task}
                      person={lookup(task.owner)}
                      topic={projects ? projectLabel(task.projectId) : task.group}
                      hue={topics.indexOf(groupOf(task))}
                      turn={turns.get(task.id) ?? 0}
                      now={now}
                      held={held?.id === task.id}
                      draggable={movable(task)}
                      onDragStart={(e) => {
                        e.dataTransfer.setData("application/x-factory-id", String(task.id));
                        setHeld({ id: task.id, ...liftCard(e) });
                      }}
                      onDragEnd={() => {
                        setHeld(null);
                        setOver(-1);
                      }}
                      onClick={() => open(task)}
                      onContextMenu={(e) => void showMenu(task, e)}
                    />
                  ))}
                </div>
              </section>
            );
          })}
        </div>
      </FactoryMotion>
      <div ref={sky} className="fac-sky" inert />
      <dialog
        className={draft?.id ? "fac-detail" : ""}
        ref={dialog}
        aria-label={draft?.id ? gt`任务详情` : gt`新建任务`}
        onCancel={(e) => {
          e.preventDefault();
          if (!busy) close();
        }}
      >
        {draft && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void save(draft);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                e.currentTarget.requestSubmit();
              }
            }}
          >
            <header>
              <Folder />
              {projects ? projectLabel(draft.projectId) : project} /{" "}
              <b>{draft.id ? "PAC-" + draft.id : gt`新建任务`}</b>
              <span className="fac-grow" />
              <button type="button" disabled={busy} aria-label={gt`关闭`} onClick={close}>
                <X />
              </button>
            </header>
            <fieldset disabled={!editable || busy}>
              <input
                className="fac-title"
                required
                autoFocus
                placeholder={gt`任务标题`}
                value={draft.title}
                onChange={(e) => update({ title: e.target.value })}
              />
              <textarea
                aria-label={gt`任务描述`}
                placeholder={gt`描述任务目标、背景和验收要求…`}
                value={draft.description}
                onChange={(e) => update({ description: e.target.value })}
              />
              <div className="fac-tools">
                <label>
                  <Paperclip />
                  {gt`添加附件`}
                  <input
                    type="file"
                    multiple
                    hidden
                    onChange={(e) => {
                      void attach(Array.from(e.target.files ?? []));
                      e.target.value = "";
                    }}
                  />
                </label>
                {editable && !busy && (
                  <ChoicePopup
                    className="fac-session"
                    label={draft.session ? gt`更换关联会话` : gt`关联已有会话`}
                    search={gt`搜索会话`}
                    placeholder={gt`搜索会话标题或 Agent`}
                    empty={linkable.length ? gt`没有匹配的会话` : gt`这里还没有会话`}
                    value={draft.session}
                    change={(session) => update({ session })}
                    trigger={
                      <>
                        <MessageSquare />
                        {draft.session ? gt`更换关联会话` : gt`关联已有会话`}
                      </>
                    }
                    choices={linkable.map((s) => ({
                      id: s.id,
                      name: s.title,
                      icon: s.icon ?? <MessageSquare />,
                      terms: s.agent,
                      detail: <SessionDetail session={s} />,
                    }))}
                  />
                )}
              </div>
              {draft.session && (
                <div className="fac-linked" role="group" aria-label={gt`关联会话`}>
                  <span className="fac-avatar" aria-hidden="true">
                    {linked?.icon ?? <MessageSquare />}
                  </span>
                  <span className="fac-name">
                    <span>{linked?.title ?? gt`会话不可用`}</span>
                    {linked && (
                      <small>
                        <SessionDetail session={linked} />
                      </small>
                    )}
                  </span>
                  <button
                    type="button"
                    aria-label={gt`取消关联`}
                    onClick={() => update({ session: "" })}
                  >
                    <X />
                  </button>
                </div>
              )}
              {draft.files.map((f, k) => (
                <div
                  key={
                    f.name +
                    ":" +
                    draft.files.slice(0, k).filter((file) => file.name === f.name).length
                  }
                  className="fac-tools"
                >
                  <a href={f.url} download={f.name}>
                    {f.name}
                  </a>
                  <button
                    type="button"
                    aria-label={gt`删除附件`}
                    onClick={() => update({ files: draft.files.filter((_, n) => n !== k) })}
                  >
                    <X />
                  </button>
                </div>
              ))}
              <div className="fac-fields">
                <fieldset className="fac-owner" disabled={reviewing || completed}>
                  <AssigneePicker
                    people={people}
                    value={draft.owner}
                    change={(owner) => {
                      if (owner === draft.owner) return;
                      update({ owner, ...(projects && owner !== self.id ? { state: 0 } : {}) });
                    }}
                  />
                </fieldset>
                <Select
                  label={gt`优先级`}
                  value={draft.priority}
                  options={priorities}
                  set={(priority) => update({ priority })}
                />
                <label>
                  {gt`所属项目`}
                  <span className="fac-select">
                    <Folder />
                    <select
                      aria-label={gt`所属项目`}
                      value={draft.projectId ?? ""}
                      disabled={
                        !projects ||
                        reviewing ||
                        completed ||
                        (!!draft.run && original?.owner === draft.owner)
                      }
                      onChange={(e) => {
                        const id = e.target.value || null;
                        onProjectChange?.(id);
                        update({ projectId: id, group: projectLabel(id), session: "" });
                      }}
                    >
                      <option value="">{gt`非项目`}</option>
                      {projects?.map((p) => (
                        <option key={p.id} value={p.id} disabled={!p.writable}>
                          {p.name}
                          {p.writable ? "" : gt` · 只读`}
                        </option>
                      ))}
                    </select>
                    <ChevronDown />
                  </span>
                </label>
                {historical && !reviewing ? (
                  <div className="fac-status">
                    {gt`执行状态`}
                    <p>{gt`历史记录，不会执行`}</p>
                  </div>
                ) : agent && !reviewing ? (
                  <div className="fac-status">
                    {gt`执行状态`}
                    <p>{draft.run ? phaseNames[draft.run.phase] : gt`创建后自动排队`}</p>
                  </div>
                ) : reviewing ? (
                  <div>
                    {gt`任务状态`}
                    <p>{gt`待确认`}</p>
                  </div>
                ) : (
                  <Select
                    label={draft.id ? gt`任务状态` : gt`初始状态`}
                    value={states[draft.state]!}
                    options={states}
                    set={(s) => {
                      update({ state: states.indexOf(s) });
                    }}
                  />
                )}
              </div>
              {!!draft.id && (
                <label>
                  {gt`审阅意见`}
                  <textarea
                    value={draft.feedback}
                    placeholder={gt`需要调整时，请写下修改要求…`}
                    onChange={(e) => update({ feedback: e.target.value })}
                  />
                </label>
              )}
            </fieldset>
            {(error || serviceError) && <p role="alert">{error || serviceError}</p>}
            <footer>
              {linked && (
                <button type="button" onClick={linked.open}>
                  <SquareArrowOutUpRight />
                  {gt`打开会话`}
                </button>
              )}
              {draft.run?.session && openRun && draft.run.phase !== "starting" && (
                <button type="button" onClick={() => openRun(draft)}>
                  {gt`打开执行会话`}
                </button>
              )}
              {agent && !draft.run && !historical && (
                <small>
                  {agent.kind === "bot" ? gt`发给 Bot` : gt`新建会话`}
                  {gt` · 自动排队`}
                </small>
              )}
              {draft.run?.error && (
                <span role="alert">
                  {draft.run.error}
                  {gt` · 重试前请核对会话`}
                </span>
              )}
              <span className="fac-grow" />
              {reviewing ? (
                <>
                  <button
                    type="button"
                    disabled={!editable || busy}
                    onClick={() => void save({ ...draft, state: 1 }, "return")}
                  >
                    {agent ? gt`退回并重新排队` : gt`退回修改`}
                  </button>
                  <button
                    className="fac-primary"
                    type="button"
                    disabled={!editable || busy}
                    onClick={() => void save({ ...draft, state: 3 }, "approve")}
                  >
                    <Check />
                    {gt`确认完成`}
                  </button>
                </>
              ) : (
                <>
                  <button type="button" disabled={busy} onClick={close}>
                    {gt`取消`}
                  </button>
                  {draft.run?.phase === "failed" && agent?.ready && (
                    <button
                      type="button"
                      disabled={!editable || busy}
                      onClick={() => void save(draft, "retry")}
                    >
                      {gt`重新排队`}
                    </button>
                  )}
                  <button
                    type="submit"
                    disabled={!editable || busy || agent?.ready === false}
                    className="fac-primary"
                  >
                    {draft.id
                      ? agent && original?.owner !== draft.owner
                        ? gt`保存并排队`
                        : gt`保存`
                      : agent
                        ? gt`创建任务并排队`
                        : gt`创建任务`}{" "}
                    <small>⌘ ↵</small>
                  </button>
                </>
              )}
            </footer>
          </form>
        )}
      </dialog>
    </section>
  );
}
