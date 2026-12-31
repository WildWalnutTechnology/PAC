import type { Routine, RoutineInput, RoutineRun, RoutineSchedule } from "@/lib/routines";

/** A plan follows the bot across conversations. Event triggers have no scheduled time. */
export function schedulesForBot(routines: readonly Routine[], botId: string) {
  return routines.filter(
    (routine) =>
      routine.schedule.type !== "event" &&
      (routine.botId === botId || routine.botIds?.includes(botId)),
  );
}

export function nextScheduledRoutine(routines: readonly Routine[]) {
  let next: Routine | undefined;
  for (const routine of routines) {
    if (!routine.enabled || routine.heldFor || routine.nextRunAt == null) continue;
    if (routine.nextRunAt < (next?.nextRunAt ?? Infinity)) next = routine;
  }
  return next;
}

type RoutineProtocol = Pick<
  typeof import("@/lib/routines"),
  "isCountedSkip" | "isRoutineProblemRun" | "ROUTINE_HANDOFF_WAIT"
>;

function needsAttention(run: RoutineRun, protocol: RoutineProtocol): boolean {
  if (run.status === "waiting") {
    return run.target !== "bot" || run.attention !== protocol.ROUTINE_HANDOFF_WAIT;
  }
  return (
    protocol.isRoutineProblemRun(run) ||
    (run.status === "completed" && !!run.partial && !!run.error) ||
    (!!run.goalStatus &&
      ["needs-input", "blocked", "failed", "limit-reached", "paused"].includes(run.goalStatus))
  );
}

export type RunState =
  | "needs-you"
  | "failed"
  | "missed"
  | "partial"
  | "running"
  | "done"
  | "stopped";
/** `idle`: switched on (or finished) without a run to speak of. */
export type TaskState = RunState | "paused" | "idle";

export function runState(run: RoutineRun, protocol: RoutineProtocol): RunState {
  if (run.status === "queued" || run.status === "running") return "running";
  if (run.status === "waiting") return needsAttention(run, protocol) ? "needs-you" : "running";
  if (run.status === "cancelled") return "stopped";
  if (run.status === "missed") return "missed";
  if (run.partial && run.error && !run.goalStatus) return "partial";
  if (run.status === "failed" || run.goalStatus === "failed") return "failed";
  return needsAttention(run, protocol) ? "needs-you" : "done";
}

/** A one-time task whose time has passed. There is nothing left to pause or resume. */
export function taskFinished({ schedule }: Pick<Routine, "schedule">, now: number): boolean {
  if (schedule.type === "once") return schedule.at <= now;
  return (
    schedule.type === "limit_reset" &&
    schedule.repeat === "once" &&
    schedule.at !== null &&
    schedule.at <= now
  );
}

/** Whether anything keeps the task from starting: its own switch, or a hold on it or its bot. */
export function taskPaused(routine: Routine, held: boolean, now: number): boolean {
  return !taskFinished(routine, now) && (held || !routine.enabled || !!routine.heldFor);
}

/** The one word a task shows. `runs` are this bot's runs of the task, newest first. */
export function taskState(
  routine: Routine,
  runs: readonly RoutineRun[],
  held: boolean,
  protocol: RoutineProtocol,
  now: number,
): TaskState {
  const latest = runs.find((run) => !protocol.isCountedSkip(run));
  const state = latest && runState(latest, protocol);
  // A run can be under way all the same: started by hand, or before the pause.
  const live = !!latest && ["queued", "running", "waiting"].includes(latest.status);
  if (!live && taskPaused(routine, held, now)) return "paused";
  if (state === "needs-you" || state === "running") return state;
  if (!taskFinished(routine, now) && (routine.checkTrouble || routine.noStartStreak))
    return "failed";
  return state ?? "idle";
}

/** `keep`: a plan this form cannot express (several weekdays, an interval, a limit reset…). It stays as it is. */
export type TaskRepeat = "once" | "daily" | "weekdays" | "weekly" | "monthly" | "keep";
export interface TaskTime {
  repeat: TaskRepeat;
  /** Local calendar day, for a task that runs once. */
  date: string;
  /** Sunday is 0. */
  weekday: number;
  /** 1 to 31, or L for the last day of the month. */
  day: string;
  /** 24-hour HH:MM. */
  time: string;
  /** A plan saved with a time zone keeps it. */
  timeZone?: string;
}

/** One zone can have two names: a browser may call Asia/Kolkata Asia/Calcutta. */
export function isLocalZone(timeZone: string): boolean {
  const here = Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (timeZone === here) return true;
  try {
    return new Intl.DateTimeFormat("en", { timeZone }).resolvedOptions().timeZone === here;
  } catch {
    return false;
  }
}

const two = (value: number) => String(value).padStart(2, "0");

function localParts(at: number) {
  const day = new Date(at);
  return {
    date: `${day.getFullYear()}-${two(day.getMonth() + 1)}-${two(day.getDate())}`,
    weekday: day.getDay(),
    day: String(day.getDate()),
    time: `${two(day.getHours())}:${two(day.getMinutes())}`,
  };
}

/**
 * A `daily` plan runs on the clock of the computer the bot lives on, often UTC. Without that computer's zone its time
 * cannot be told, so the plan stays as it is.
 */
export function taskTime(
  schedule: RoutineSchedule | undefined,
  now: number,
  hostZone?: string | null,
): TaskTime {
  const next = new Date(now + 60 * 60_000);
  next.setMinutes(0, 0, 0);
  const start: TaskTime = { repeat: "once", ...localParts(next.getTime()) };
  if (!schedule) return start;
  if (schedule.type === "once") return { repeat: "once", ...localParts(schedule.at) };
  if (schedule.type === "daily" && hostZone) {
    const days = [...schedule.weekdays].sort((left, right) => left - right).join(",");
    const plan = { ...start, time: schedule.time, timeZone: hostZone };
    if (days === "0,1,2,3,4,5,6") return { ...plan, repeat: "daily" };
    if (days === "1,2,3,4,5") return { ...plan, repeat: "weekdays" };
    if (/^[0-6]$/.test(days)) return { ...plan, repeat: "weekly", weekday: Number(days) };
  }
  if (schedule.type === "cron") {
    const [, minute, hour, day, week] =
      /^(\d{1,2}) (\d{1,2}) (\d{1,2}|L|\*) \* ([0-6]|1-5|\*)$/.exec(
        schedule.expression.trim().replace(/\s+/g, " "),
      ) ?? [];
    if (day && week && Number(minute) < 60 && Number(hour) < 24) {
      const plan = {
        ...start,
        time: `${two(Number(hour))}:${two(Number(minute))}`,
        timeZone: schedule.timeZone,
      };
      if (day === "*") {
        if (week === "*") return { ...plan, repeat: "daily" };
        if (week === "1-5") return { ...plan, repeat: "weekdays" };
        return { ...plan, repeat: "weekly", weekday: Number(week) };
      }
      if (week === "*") {
        return { ...plan, repeat: "monthly", day: day === "L" ? day : String(Number(day)) };
      }
    }
  }
  return { ...start, repeat: "keep" };
}

/** The moment a clock in this zone shows `day` (YYYY-MM-DDTHH:MM). */
function timeIn(day: string, timeZone: string): number {
  const wanted = Date.parse(`${day}Z`);
  if (!Number.isFinite(wanted)) return Number.NaN;
  const ahead = (at: number) =>
    Date.parse(`${new Date(at).toLocaleString("sv-SE", { timeZone }).replace(" ", "T")}Z`) - at;
  // The second look corrects the first near a change of daylight saving time.
  return wanted - ahead(wanted - ahead(wanted));
}

/**
 * Null while the form has no usable date or time, and for a plan that stays as it is. A repeating plan is saved
 * with its time zone, never as `daily`.
 */
export function taskSchedule(value: TaskTime, timeZone: string): RoutineInput["schedule"] | null {
  if (value.repeat === "keep" || !/^\d{2}:\d{2}$/.test(value.time)) return null;
  const time = value.time;
  if (value.repeat === "once") {
    const day = `${value.date}T${time}`;
    const at = value.timeZone ? timeIn(day, value.timeZone) : new Date(day).getTime();
    return Number.isFinite(at) ? { type: "once", at } : null;
  }
  const [hour, minute] = time.split(":").map(Number);
  const days = {
    daily: "* * *",
    weekdays: "* * 1-5",
    weekly: `* * ${value.weekday}`,
    monthly: `${value.day} * *`,
  }[value.repeat];
  return {
    type: "cron",
    expression: `${minute} ${hour} ${days}`,
    timeZone: value.timeZone ?? timeZone,
  };
}

/**
 * Only what the person changed since the form opened with `saved`. The bot or another device may have changed the
 * rest meanwhile. `routine` is the task as it is now.
 */
export function taskPatch(
  routine: Routine,
  saved: Pick<Routine, "name" | "prompt">,
  name: string,
  prompt: string,
  schedule: RoutineInput["schedule"] | null,
  now: number,
): Partial<RoutineInput> {
  return {
    ...(name === saved.name ? {} : { name: name.trim() }),
    ...(prompt === saved.prompt ? {} : { prompt: prompt.trim() }),
    ...(schedule ? { schedule } : {}),
    // A finished task switched itself off. Its new time should run.
    ...(schedule && !routine.enabled && taskFinished(routine, now) ? { enabled: true } : {}),
  };
}
