import { Check, ChevronDown, ChevronRight, Trash2 } from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type InputHTMLAttributes,
  type ReactNode,
} from "react";

import { useAllAutomationActions } from "@/components/automations/app-actions";
import { useBotEditor } from "@/components/bot-settings/BotEditorContext";
import { resultsOfPlace } from "@/components/routines/ResultsDestination";
import { SidebarPopoverMenu } from "@/components/SidebarPopoverMenu";
import { usePopoverDismiss } from "@/hooks/use-popover-dismiss";
import { routineLineText } from "@/lib/activity-text";
import { clock, lastWhen, runLine, scriptRunText } from "@/lib/automations";
import { activeLocale, t } from "@/lib/i18n";
import { useMinuteTick } from "@/lib/minute-tick";
import { routineHeldNote } from "@/lib/routine-display";
import * as routineProtocol from "@/lib/routines";
import type { Bot } from "@/state/store";
import { useStoreRef } from "@/state/store-ref";
import {
  closeTask,
  setTaskSave,
  useTaskSave,
  keepTaskDraft,
  showTask,
  taskDraft,
  taskLine,
  taskShown,
  TaskStateLabel,
  taskWhen,
  useBotTasks,
  useCanEditTasks,
  useOpenRun,
  type BotTask,
  type TaskView,
} from "./PacBotRoutines";
import {
  isLocalZone,
  runState,
  taskFinished,
  taskPatch,
  taskSchedule,
  taskTime,
  type TaskRepeat,
  type TaskTime,
} from "./PacBotSchedules";
import { pacLabel } from "./PacLabels";

const RECENT_RUNS = 5;

export function taskTitle(view: TaskView): string {
  if (view.page === "new") return t("routines.editor.new");
  return view.page === "edit" ? t("routines.editor.edit") : t("computer.routines.schedules");
}

/** Back from a form about a saved task leads to that task, everything else to the list. */
export function taskBack(view: TaskView) {
  if (view.page === "edit") showTask({ ...view, page: "detail" });
  else closeTask(view.botId);
}

/** Today and yesterday by name, anything older by date, always with the time. */
function runWhen(run: routineProtocol.RoutineRun): string {
  const at = run.startedAt ?? run.scheduledFor;
  const midnight = new Date().setHours(0, 0, 0, 0);
  if (at >= midnight) return lastWhen(at);
  const day =
    at >= new Date(midnight).setDate(new Date(midnight).getDate() - 1)
      ? t("automations.time.yesterday")
      : new Date(at).toLocaleDateString(activeLocale(), { month: "short", day: "numeric" });
  return t("automations.time.dayAt", { day, time: clock(at) });
}

export function PacTaskDelete({ bot, id }: { bot: Bot; id: string }) {
  const task = useBotTasks(bot.id).tasks.find((entry) => entry.routine.id === id);
  const actions = useAllAutomationActions();
  const writable = useCanEditTasks(bot);
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };
  usePopoverDismiss(open, root, () => setOpen(false));
  if (!task || !writable) return null;
  const question = t("routines.event.deleteConfirm", { title: task.routine.name });
  return (
    <div
      ref={root}
      className="pac-task-delete"
      onKeyDown={(event) => {
        if (!open || event.key !== "Escape" || event.nativeEvent.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        close();
      }}
    >
      <button
        ref={trigger}
        type="button"
        aria-label={t("common.delete")}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Trash2 size={16} strokeWidth={1.75} aria-hidden="true" />
      </button>
      {open && (
        <div role="alertdialog" aria-label={question} className="popover-surface">
          <p>{question}</p>
          <div>
            <button
              type="button"
              className="pac-task-button"
              data-small=""
              autoFocus
              onClick={close}
            >
              {t("common.cancel")}
            </button>
            <button
              type="button"
              className="pac-task-button"
              data-small=""
              data-danger=""
              // The page leaves by itself once the task is gone. The app reports a refusal.
              onClick={() => {
                void actions.removeConfirmed(task.automation);
                close();
              }}
            >
              {t("common.delete")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function TaskDetail({ bot, task, onOpenRun }: { bot: Bot; task: BotTask; onOpenRun?: () => void }) {
  const { routine, automation, state } = task;
  const store = useStoreRef();
  const actions = useAllAutomationActions();
  const openRun = useOpenRun(onOpenRun);
  const writable = useCanEditTasks(bot);
  const { held, overPlan } = useBotTasks(bot.id);
  const unseen = automation.runs
    .filter((run) => routineProtocol.isRoutineProblemRun(run) && !run.seenAt)
    .map((run) => run.id)
    .join(",");
  // Showing a problem marks it seen, so every one new to the person is listed, however old.
  const [fresh] = useState(() => new Set(unseen.split(",")));
  const runs = automation.runs
    .filter((run) => !routineProtocol.isCountedSkip(run))
    .filter((run, index) => index < RECENT_RUNS || fresh.has(run.id));
  // Each answer shortens the list. Nothing is sent twice.
  const told = useRef(new Set<string>());
  useEffect(() => {
    for (const runId of unseen ? unseen.split(",") : []) {
      if (told.current.has(runId)) continue;
      told.current.add(runId);
      store.dispatch({ type: "markRoutineRunSeen", runId });
    }
  }, [store, unseen]);

  // Resuming a task cannot start a bot that is itself on hold.
  const finished = taskFinished(routine, useMinuteTick());
  const paused = !routine.enabled && !finished;
  const running = state === "running" || actions.busy === `run:${routine.id}`;
  const note =
    actions.error ||
    routineHeldNote(routine) ||
    (held && t("routines.botHeld")) ||
    (routine.checkTrouble && routineLineText(routine.checkTroubleCode, routine.checkTrouble)) ||
    (routine.noStartStreak && t("routines.noStartStreak", { count: routine.noStartStreak })) ||
    routine.warning ||
    (!routine.enabled &&
      routine.scriptRun?.outcome === "done" &&
      scriptRunText(routine.scriptRun)) ||
    (overPlan && routine.enabled && t("routines.botPausedRuns"));
  const toggle = (
    <button
      type="button"
      className="pac-task-button"
      data-primary={paused ? "" : undefined}
      disabled={!!actions.busy}
      onClick={() => void actions.toggle(automation)}
    >
      {t(paused ? "automations.resume" : "automations.pause")}
    </button>
  );
  return (
    <div className="pac-task-detail">
      <h3>{routine.name}</h3>
      <p className="pac-task-when">
        {task.paused ? (
          <>
            <TaskStateLabel state="paused" /> · {taskWhen(task)}
          </>
        ) : (
          taskLine(task)
        )}
      </p>
      {writable && (
        <div className="pac-task-actions">
          {paused && toggle}
          <button
            type="button"
            className="pac-task-button"
            data-primary={paused ? undefined : ""}
            disabled={!!actions.busy || running}
            onClick={() => void actions.runNow(automation)}
          >
            {t(running ? "routines.status.running" : "automations.runNow")}
          </button>
          <button
            type="button"
            className="pac-task-button"
            data-pac-task-edit=""
            onClick={() => showTask({ botId: bot.id, page: "edit", id: routine.id })}
          >
            {t("automations.edit")}
          </button>
          {!paused && !finished && toggle}
        </div>
      )}
      {note && (
        <p role="alert" className="pac-task-note">
          {note}
        </p>
      )}
      <p className="pac-task-prompt">{routine.prompt}</p>
      <h4>{t("automations.panel.recent")}</h4>
      {runs.length === 0 ? (
        <p className="pac-task-when">{t("automations.panel.noRuns")}</p>
      ) : (
        <ul className="pac-task-card">
          {runs.map((run) => {
            const outcome = runState(run, routineProtocol);
            const row = (
              <>
                <TaskStateLabel state={outcome} />
                <span className="pac-task-run-when">{runWhen(run)}</span>
              </>
            );
            return (
              <li key={run.id}>
                {run.threadId ? (
                  <button
                    type="button"
                    className="pac-task-run"
                    onClick={() => openRun(automation, run)}
                  >
                    {row}
                    <ChevronRight size={14} aria-hidden="true" className="rtl:-scale-x-100" />
                  </button>
                ) : (
                  // It ended before a conversation existed, so its reason has no other place.
                  <div className="pac-task-run">
                    {row}
                    {outcome !== "done" && outcome !== "running" && <p>{runLine(run).text}</p>}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function PickField<Value extends string>({
  label,
  value,
  options,
  onPick,
}: {
  label: string;
  value: Value;
  options: { value: Value; label: string }[];
  onPick: (value: Value) => void;
}) {
  const shown = options.find((option) => option.value === value)?.label ?? "";
  return (
    <SidebarPopoverMenu
      ariaLabel={label}
      align="end"
      triggerLabel={`${label}: ${shown}`}
      triggerClassName="pac-task-field"
      items={options.map((option) => ({
        key: option.value,
        label: option.label,
        checked: option.value === value,
        trailing: option.value === value ? <Check size={16} aria-hidden="true" /> : undefined,
        onSelect: () => onPick(option.value),
      }))}
      renderTrigger={() => (
        <>
          <span>{label}</span>
          <span className="pac-task-field-value">{shown}</span>
          <ChevronDown size={14} aria-hidden="true" />
        </>
      )}
    />
  );
}

function InputField({
  label,
  onValue,
  ...input
}: { label: string; onValue: (value: string) => void } & InputHTMLAttributes<HTMLInputElement>) {
  return (
    <label className="pac-task-field">
      <span>{label}</span>
      <input {...input} required onChange={(event) => onValue(event.currentTarget.value)} />
      <ChevronDown size={14} aria-hidden="true" />
    </label>
  );
}

// 4 January 2026 is a Sunday, and January has every day of the month.
const inJanuary = (day: number, format: Intl.DateTimeFormatOptions) =>
  new Date(2026, 0, day).toLocaleDateString(activeLocale(), format);

function Fields({ children }: { children: ReactNode }) {
  return <div className="pac-task-card">{children}</div>;
}

function TaskForm({ bot, view, task }: { bot: Bot; view: TaskView; task?: BotTask }) {
  const routine = task?.routine;
  const store = useStoreRef();
  const { request } = useBotEditor();
  const [kept] = useState(() => taskDraft(view));
  const [saved] = useState(
    () => kept?.saved ?? { name: routine?.name ?? "", prompt: routine?.prompt ?? "" },
  );
  const [name, setName] = useState(kept?.name ?? saved.name);
  const [prompt, setPrompt] = useState(kept?.prompt ?? saved.prompt);
  const [original] = useState(
    () => kept?.original ?? taskTime(routine?.schedule, Date.now(), task?.hostZone),
  );
  const [time, setTime] = useState<TaskTime>(kept?.time ?? original);
  const { busy: saving, error } = useTaskSave(view);
  const change = (part: Partial<TaskTime>) => {
    if (error) setTaskSave(view);
    setTime((current) => ({ ...current, ...part }));
  };
  const changed =
    name !== saved.name ||
    prompt !== saved.prompt ||
    JSON.stringify(time) !== JSON.stringify(original);
  // Also while saving: a save that fails after the person left must not take the text with it.
  useLayoutEffect(() => {
    keepTaskDraft(view, changed ? { saved, original, name, prompt, time } : null);
  }, [view, changed, saved, original, name, prompt, time]);

  const repeats: { value: TaskRepeat; label: string }[] = [
    // A plan the form cannot express is offered as it is, in its own words.
    ...(original.repeat === "keep" && task
      ? [{ value: "keep" as const, label: taskWhen(task) }]
      : []),
    { value: "once", label: t("routines.repeat.none") },
    { value: "daily", label: t("routines.repeat.dailyOption") },
    { value: "weekdays", label: t("routines.schedule.everyWeekday") },
    { value: "weekly", label: t("routines.repeat.weekly") },
    { value: "monthly", label: t("routines.repeat.monthly") },
  ];
  const date = pacLabel("Date");
  const here = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const elsewhere =
    original.timeZone && !isLocalZone(original.timeZone) ? original.timeZone : undefined;
  const back = () => taskBack(view);
  const ready = !!name.trim() && !!prompt.trim() && !saving;

  const save = async () => {
    if (!ready) return;
    const now = Date.now();
    const next = taskSchedule(time, here);
    const moved = !routine || JSON.stringify(next) !== JSON.stringify(taskSchedule(original, here));
    if (moved && (!next || (next.type === "once" && next.at <= now))) {
      setTaskSave(view, { busy: false, error: t("routines.error.invalidSchedule") });
      return;
    }
    const body: Partial<routineProtocol.RoutineInput> = routine
      ? taskPatch(routine, saved, name, prompt, moved ? next : null, now)
      : {
          name: name.trim(),
          prompt: prompt.trim(),
          target: "bot",
          botId: bot.id,
          runOn: "maus",
          enabled: true,
          schedule: next!,
          durationMinutes: 30,
          overlap: "skip",
          continuity: false,
          ...(next!.type === "once" ? {} : { sameConversation: true }),
          resultsThreadId: resultsOfPlace(store.state(), bot.id) ?? null,
        };
    if (Object.keys(body).length === 0) return back();
    setTaskSave(view, { busy: true, error: "" });
    try {
      const response = await request(routine ? `/api/routines/${routine.id}` : "/api/routines", {
        method: routine ? "PATCH" : "POST",
        body: JSON.stringify(body),
      });
      store.dispatch({ type: "routinePatched", routine: response.routine });
      // The person may have left for another task while this was saving.
      if (taskShown(view)) back();
    } catch (failure) {
      const error = failure instanceof Error ? failure.message : String(failure);
      setTaskSave(view, { busy: false, error });
    }
  };

  return (
    <form
      className="pac-task-form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <div>
        <label>
          <span>{t("routines.editor.titleLabel")}</span>
          <input
            autoFocus={!routine && !kept}
            value={name}
            placeholder={t("routines.editor.titlePlaceholder")}
            onChange={(event) => setName(event.currentTarget.value)}
          />
        </label>
        <label>
          <span>{t("routines.editor.descriptionLabel")}</span>
          <textarea
            rows={3}
            value={prompt}
            placeholder={t("routines.editor.instructionsPlaceholder")}
            onChange={(event) => setPrompt(event.currentTarget.value)}
          />
        </label>
        <Fields>
          <PickField
            label={t("routines.editor.repeat")}
            value={time.repeat}
            options={repeats}
            onPick={(repeat) => change({ repeat })}
          />
          {time.repeat === "once" && (
            <InputField
              label={date}
              type="date"
              value={time.date}
              onValue={(value) => change({ date: value })}
            />
          )}
          {time.repeat === "weekly" && (
            <PickField
              label={date}
              value={String(time.weekday)}
              options={[1, 2, 3, 4, 5, 6, 0].map((day) => ({
                value: String(day),
                label: inJanuary(4 + day, { weekday: "long" }),
              }))}
              onPick={(day) => change({ weekday: Number(day) })}
            />
          )}
          {time.repeat === "monthly" && (
            <PickField
              label={date}
              value={time.day}
              options={[
                ...Array.from({ length: 31 }, (_, index) => ({
                  value: String(index + 1),
                  label: inJanuary(index + 1, { day: "numeric" }),
                })),
                { value: "L", label: t("routines.cron.lastDay") },
              ]}
              onPick={(day) => change({ day })}
            />
          )}
          {time.repeat !== "keep" && (
            <InputField
              label={t("routines.cron.time")}
              type="time"
              value={time.time}
              onValue={(value) => change({ time: value })}
            />
          )}
          {elsewhere && time.repeat !== "keep" && (
            <PickField
              label={t("routines.cron.timeZone")}
              value={time.timeZone ?? here}
              options={[elsewhere, here].map((zone) => ({ value: zone, label: zone }))}
              onPick={(timeZone) => change({ timeZone })}
            />
          )}
        </Fields>
        {error && (
          <p role="alert" className="pac-task-note">
            {error}
          </p>
        )}
      </div>
      <footer>
        <button type="button" className="pac-task-button" onClick={back}>
          {t("common.cancel")}
        </button>
        <button type="submit" className="pac-task-button" data-primary="" disabled={!ready}>
          {t(saving ? "common.saving" : routine ? "common.save" : "connectedWorkspaces.create")}
        </button>
      </footer>
    </form>
  );
}

export function PacTaskPage({
  bot,
  view,
  onOpenRun,
}: {
  bot: Bot;
  view: TaskView;
  onOpenRun?: () => void;
}) {
  const { tasks, loading } = useBotTasks(bot.id);
  const id = view.page === "new" ? null : view.id;
  const task = tasks.find((entry) => entry.routine.id === id);
  // Deleted here, by the bot, or on another device.
  const gone = id !== null && !task && !loading;
  useEffect(() => {
    if (gone) closeTask(bot.id);
  }, [gone, bot.id]);
  if (view.page === "new") return <TaskForm key={bot.id} bot={bot} view={view} />;
  if (!task) return null;
  // Its time means nothing before the zone is known.
  if (view.page === "edit" && task.routine.schedule.type === "daily" && task.hostZone === undefined)
    return null;
  return view.page === "edit" ? (
    <TaskForm key={task.routine.id} bot={bot} view={view} task={task} />
  ) : (
    <TaskDetail key={task.routine.id} bot={bot} task={task} onOpenRun={onOpenRun} />
  );
}
