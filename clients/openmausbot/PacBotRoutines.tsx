import { CalendarClock, ChevronRight, CircleAlert, Clock, Plus } from "lucide-react";
import { useEffect, useMemo, useSyncExternalStore } from "react";

import { useAutomationActions } from "@/components/automations/actions";
import {
  automationsFrom,
  nextWhen,
  orderAutomations,
  plainWhen,
  type Automation,
} from "@/lib/automations";
import { useCanWriteIn } from "@/lib/cloud-guest";
import { cronPresetText } from "@/lib/cron-text";
import { t } from "@/lib/i18n";
import { useMinuteTick } from "@/lib/minute-tick";
import { routineFinished, routineNextLabel } from "@/lib/routine-display";
import * as routineProtocol from "@/lib/routines";
import { api, type Bot } from "@/state/store";
import { isPlaceId } from "../../shared/place-ids";
import { sameFields, useStoreDispatch, useStoreSelector } from "@/state/store-select";
import {
  isLocalZone,
  nextScheduledRoutine,
  runState,
  schedulesForBot,
  taskPaused,
  taskState,
  type TaskState,
  type TaskTime,
} from "./PacBotSchedules";

/** Which task the Bot panel shows. The chat can ask for one before the lazy panel has mounted. */
export type TaskView =
  | { botId: string; page: "new" }
  | { botId: string; page: "detail" | "edit"; id: string };
/** What a form holds that is not saved yet. */
export type TaskDraft = {
  saved: { name: string; prompt: string };
  original: TaskTime;
  name: string;
  prompt: string;
  time: TaskTime;
};
/** How saving the form goes. It outlives the form, which leaves the screen with its bot. */
type TaskSave = { busy: boolean; error: string };
const idle: TaskSave = { busy: false, error: "" };
/** Every bot keeps its own, so working in one leaves what is unsaved in another alone. */
const views = new Map<string, { view: TaskView; draft: TaskDraft | null; save: TaskSave }>();
const viewers = new Set<() => void>();
const tell = () => {
  for (const viewer of viewers) viewer();
};
function watch(viewer: () => void) {
  viewers.add(viewer);
  return () => void viewers.delete(viewer);
}
export function showTask(view: TaskView) {
  views.set(view.botId, { view, draft: null, save: idle });
  tell();
}
export function closeTask(botId: string) {
  if (views.delete(botId)) tell();
}
export function useTaskView(botId: string): TaskView | null {
  return useSyncExternalStore(
    watch,
    () => views.get(botId)?.view ?? null,
    () => null,
  );
}
/** Whether this very page is still the one its bot shows. */
export const taskShown = (view: TaskView) => views.get(view.botId)?.view === view;
export const taskDraft = (view: TaskView) =>
  taskShown(view) ? (views.get(view.botId)?.draft ?? null) : null;
export const hasTaskDraft = (botId: string) => !!views.get(botId)?.draft;
export function keepTaskDraft(view: TaskView, draft: TaskDraft | null) {
  const entry = views.get(view.botId);
  if (entry?.view === view) entry.draft = draft;
}
export function setTaskSave(view: TaskView, save: TaskSave = idle) {
  const entry = views.get(view.botId);
  if (entry?.view !== view) return;
  entry.save = save;
  tell();
}
export function useTaskSave(view: TaskView): TaskSave {
  const read = () => (taskShown(view) ? (views.get(view.botId)?.save ?? idle) : idle);
  return useSyncExternalStore(watch, read, () => idle);
}

/** The zone of the computer the bot lives on. Undefined until asked, null when it does not say. */
let hostZone: string | null | undefined;
let asking = false;
function useHostZone(needed: boolean) {
  useEffect(() => {
    if (!needed || hostZone || asking) return;
    asking = true;
    void api<{ timeZone?: string }>("/api/time-zone", { timeoutMs: 10_000, background: true })
      .then(
        (reply) => reply?.timeZone || null,
        () => null,
      )
      .then((zone) => {
        asking = false;
        hostZone = zone;
        tell();
      });
  }, [needed]);
  return useSyncExternalStore(
    watch,
    () => hostZone,
    () => undefined,
  );
}

export type BotTask = {
  routine: routineProtocol.Routine;
  automation: Automation;
  state: TaskState;
  /** Nothing starts it for now, though a run may still be under way. */
  paused: boolean;
  hostZone: string | null | undefined;
};

export function useBotTasks(botId: string) {
  const state = useStoreSelector(
    (s) => ({
      all: s.routines,
      history: s.routineRuns,
      loading: s.routinesLoadState === "loading",
      error: s.routinesLoadState === "error",
      unreadable: s.config?.routinesUnreadable,
      held: !!s.config?.heldBots?.includes(botId),
      overPlan: !!s.config?.pausedBots?.includes(botId),
    }),
    sameFields,
  );
  const now = useMinuteTick();
  const { all, history, held, overPlan } = state;
  const routines = useMemo(() => schedulesForBot(all, botId), [all, botId]);
  // This computer cannot tell the zone of a bot that lives in another place.
  const elsewhere = isPlaceId(botId);
  const ownZone = useHostZone(
    !elsewhere && routines.some(({ schedule }) => schedule.type === "daily"),
  );
  const hostZone = elsewhere ? null : ownZone;
  const tasks = useMemo(() => {
    // A shared task has a run for each of its bots.
    const runs = history.filter((run) => run.botId === botId);
    const byId = new Map(routines.map((routine) => [routine.id, routine]));
    return orderAutomations(automationsFrom({ routines, webhooks: [], runs })).map(
      (automation): BotTask => {
        const routine = byId.get(automation.id)!;
        // A shared task belongs to its first bot. Here its runs open in this one.
        return {
          routine,
          automation: { ...automation, botId },
          state: taskState(routine, automation.runs, held, routineProtocol, now),
          paused: taskPaused(routine, held, now),
          hostZone,
        };
      },
    );
  }, [routines, history, botId, held, now, hostZone]);
  const problem = state.unreadable
    ? t("routines.unreadable")
    : state.error
      ? t("routines.loadError")
      : null;
  return { routines, tasks, held, overPlan, problem, loading: state.loading && tasks.length === 0 };
}

function upcoming(routines: routineProtocol.Routine[], held: boolean) {
  if (routines.every(routineFinished)) return { status: t("routines.finishedSchedule") };
  if (held || routines.every((routine) => !routine.enabled || routine.heldFor))
    return { status: t("routines.pausedSchedule") };
  const next = nextScheduledRoutine(routines);
  return next
    ? { status: routineNextLabel(next), name: next.name }
    : { status: t("routines.noNextRun") };
}

export function PacRoutineSummary({ botId }: { botId: string }) {
  const { routines, tasks, problem, held } = useBotTasks(botId);
  const dispatch = useStoreDispatch();
  // The open panel lists the same tasks.
  const open = useStoreSelector((s) => s.settingsOpen);
  if (open || (!routines.length && !problem)) return null;
  // The word the task has in the panel's list, so opening it shows the same.
  const attention =
    tasks.find(({ state }) => state === "needs-you") ??
    tasks.find(({ state }) => state === "failed" || state === "missed" || state === "partial");
  const next = problem
    ? { status: problem }
    : attention && attention.state !== "idle"
      ? { status: t(STATE_LABEL[attention.state]), name: attention.routine.name }
      : upcoming(routines, held);
  const name = routines.length === 1 ? routines[0]?.name : next.name;
  return (
    <div className="@container">
      <button
        type="button"
        data-pac-routine-summary=""
        onClick={() => dispatch({ type: "toggleSettings", open: true, section: "routines" })}
      >
        {problem || attention ? (
          <CircleAlert size={15} aria-hidden="true" />
        ) : (
          <CalendarClock size={15} aria-hidden="true" />
        )}
        <span>{t("computer.routines.schedules")}</span>
        {routines.length > 0 && (
          <span className="font-medium tabular-nums text-accent-text">{routines.length}</span>
        )}
        {name && (
          <span className="hidden min-w-0 items-center gap-1.5 @min-[560px]:flex">
            <span aria-hidden="true">·</span>
            <bdi className="max-w-52 truncate text-ink">{name}</bdi>
          </span>
        )}
        <span aria-hidden="true">·</span>
        <span className="min-w-0 truncate">{next.status}</span>
        <ChevronRight size={13} aria-hidden="true" className="rtl:-scale-x-100" />
      </button>
    </div>
  );
}

const STATE_LABEL = {
  "needs-you": "computer.routines.needsYou",
  failed: "routines.status.failed",
  missed: "routines.status.missed",
  partial: "routines.status.partial",
  running: "routines.status.running",
  done: "routines.status.completed",
  stopped: "routines.status.cancelled",
  paused: "routines.pausedSchedule",
} as const;

export function TaskStateLabel({ state }: { state: TaskState }) {
  if (state === "idle") return null;
  return (
    <span className="pac-task-state" data-state={state}>
      {t(STATE_LABEL[state])}
    </span>
  );
}

/** "Every weekday at 9 AM". A plan names its time zone only when it is not this computer's. */
export function taskWhen({ routine: { schedule }, hostZone }: BotTask): string {
  if (schedule.type === "daily" && hostZone && !isLocalZone(hostZone))
    return `${plainWhen(schedule)} · ${hostZone}`;
  const here = schedule.type === "cron" && isLocalZone(schedule.timeZone);
  return (here && cronPresetText(schedule)) || plainWhen(schedule);
}

export function taskLine(task: BotTask): string {
  const { automation, paused } = task;
  const next =
    !paused && automation.nextRunAt != null
      ? t("automations.next", { when: nextWhen(automation.nextRunAt) })
      : automation.runs.length === 0
        ? t("automations.notRunYet")
        : null;
  return [taskWhen(task), next].filter(Boolean).join(" · ");
}

/** Opens a run's conversation in the chat. A panel lying over the chat gets out of its way. */
export function useOpenRun(onOpen?: () => void) {
  const { openRun } = useAutomationActions();
  return (automation: Automation, run: routineProtocol.RoutineRun) => {
    openRun(automation, run);
    onOpen?.();
  };
}

export function useCanEditTasks(bot: Bot) {
  return useCanWriteIn(bot.threadId, bot.yourAccess);
}

export function PacBotRoutines({ bot, onOpenRun }: { bot: Bot; onOpenRun?: () => void }) {
  const botId = bot.id;
  const { tasks, loading, problem } = useBotTasks(botId);
  const openRun = useOpenRun(onOpenRun);
  const writable = useCanEditTasks(bot);
  const canCreate = writable && !loading && !problem;
  const create = () => showTask({ botId, page: "new" });
  const open = ({ automation, routine, state }: BotTask) => {
    // The question is in its conversation. With that already on screen, show the task itself. A group's
    // conversation is another page, so there the task comes first and its run leads on.
    const question =
      state === "needs-you"
        ? automation.runs.find((run) => runState(run, routineProtocol) === "needs-you")
        : undefined;
    if (
      question?.threadId &&
      question.target !== "room-message" &&
      question.threadId !== bot.threadId
    )
      openRun(automation, question);
    else showTask({ botId, page: "detail", id: routine.id });
  };
  return (
    <section data-pac-routines="">
      {tasks.length > 0 && (
        <h3>
          {t("computer.routines.schedules")}
          {canCreate && (
            <button
              type="button"
              data-pac-task-new=""
              aria-label={t("computer.routines.create")}
              onClick={create}
            >
              <Plus size={16} strokeWidth={1.75} aria-hidden="true" />
            </button>
          )}
        </h3>
      )}
      {problem && (
        <p role="alert" className="pac-task-note">
          {problem}
        </p>
      )}
      {tasks.length > 0 ? (
        <ul className="pac-task-card">
          {tasks.map((task) => (
            <li key={task.routine.id}>
              <button
                type="button"
                className="pac-task-row"
                data-pac-task={task.routine.id}
                onClick={() => open(task)}
              >
                <span className="pac-task-row-title">
                  <bdi>{task.routine.name}</bdi>
                  <TaskStateLabel state={task.state} />
                </span>
                <span className="pac-task-row-line">{taskLine(task)}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : canCreate ? (
        <button
          type="button"
          data-pac-task-new=""
          className="pac-activity-card pac-activity-row"
          onClick={create}
        >
          <Clock size={17} aria-hidden="true" />
          <span className="truncate">{t("computer.routines.create")}</span>
        </button>
      ) : (
        !problem && (
          <p role="status" className="pac-task-note">
            {loading || writable === null ? t("routines.loading") : t("routines.empty")}
          </p>
        )
      )}
    </section>
  );
}
