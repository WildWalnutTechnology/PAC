import type { FactoryItem, FactoryRun, FactorySession, FactoryTask } from "./FactoryBoard";

export const priorities = ["高", "中", "低"];

export const inFlight = (run?: FactoryRun) =>
  !!run && ["starting", "running", "waiting"].includes(run.phase);

export function factoryItems(
  tasks: readonly FactoryTask[],
  sessions: readonly FactorySession[],
  projects?: readonly { id: string }[],
): FactoryItem[] {
  const ids = projects && new Set(projects.map((p) => p.id));
  const visible = (id?: string | null) => !ids || !id || ids.has(id);
  const stored = tasks.filter((task) => visible(task.projectId));
  const represented = new Set(
    stored
      // The session can show up while this copy of the task still says queued. A settled run
      // does not count: work that goes on in its session gets a card of its own.
      .filter((t) => t.run?.kind === "cli" && (t.run.phase === "queued" || inFlight(t.run)))
      // Until the server reports the session, derive its id as factoryCliBridge does.
      .map((t) => t.run!.session ?? "factory-" + t.run!.id),
  );
  const reachable: FactoryItem[] = [...stored];
  for (const s of sessions) {
    if (!s.phase || s.internal || represented.has(s.id)) continue;
    if (!visible(s.projectId)) continue;
    reachable.push({
      id: null,
      title: s.title,
      session: s.id,
      projectId: s.projectId,
      owner: s.owner ?? "",
      state: 1,
      group: "",
      priority: "",
      open: s.open,
      connection: s.connection,
      run: {
        id: s.id,
        session: s.id,
        kind: "cli",
        phase: s.phase,
        queuedAt: Date.parse(s.time ?? "") || 0,
      },
    });
  }
  return reachable;
}

/** The order in which the server starts an owner's cards. Failed cards wait for a person, so they lead. */
export function byTurn(a: FactoryTask, b: FactoryTask) {
  const settled = (task: FactoryTask) => (task.run?.phase === "failed" ? 0 : 1);
  const since = (task: FactoryTask) => task.run?.queuedAt ?? (Date.parse(task.time) || 0);
  return (
    settled(a) - settled(b) ||
    priorities.indexOf(a.priority) - priorities.indexOf(b.priority) ||
    since(a) - since(b) ||
    a.id - b.id
  );
}

/** Each waiting card's place in its owner's line. An owner runs one card at a time, so 1 is next. */
export function turnsOf(tasks: readonly FactoryTask[]) {
  const lines = new Map<string, number>();
  const turns = new Map<number, number>();
  for (const task of tasks.filter((t) => t.run?.phase === "queued").sort(byTurn)) {
    const turn = (lines.get(task.owner) ?? 0) + 1;
    lines.set(task.owner, turn);
    turns.set(task.id, turn);
  }
  return turns;
}

const clock = new Intl.DateTimeFormat("zh-CN", {
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});
const day = new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric" });

/** Today's cards show the time, older ones the date. */
export function cardTime(time: string, now: number) {
  const at = new Date(time);
  if (Number.isNaN(at.getTime())) return time;
  return (at.toDateString() === new Date(now).toDateString() ? clock : day).format(at);
}
