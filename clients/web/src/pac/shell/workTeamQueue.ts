// One queue per connection. A card that mounts while its warm read is queued
// promotes the existing job instead of starting a second request.
export type TeamPriority = "current" | "pinned" | "first" | "card" | "idle";
const priority: Record<TeamPriority, number> = {
  current: 0,
  pinned: 1,
  first: 2,
  card: 3,
  idle: 4,
};

interface Job {
  readonly observers: Set<() => void>;
  rank: number;
  running: boolean;
}

export function createTeamQueue(
  read: (id: string) => Promise<void>,
  idle: (run: () => void) => () => void,
) {
  const jobs = new Map<string, Job>();
  let running = 0;
  let scheduled = false;
  let cancelIdle: (() => void) | undefined;

  function schedule() {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      drain(false);
    });
  }

  function drain(inIdlePeriod: boolean) {
    if (running >= 3) return;
    const pending = [...jobs]
      .filter(([, job]) => !job.running)
      .sort((a, b) => a[1].rank - b[1].rank);
    for (const [id, job] of pending) {
      if (running >= 3) break;
      if (!inIdlePeriod && job.rank >= priority.card) {
        cancelIdle ??= idle(() => {
          cancelIdle = undefined;
          drain(true);
        });
        return;
      }
      job.running = true;
      running++;
      const finish = () => {
        running--;
        jobs.delete(id);
        schedule();
        for (const onReady of job.observers) onReady();
      };
      void read(id).then(finish, finish);
    }
    cancelIdle?.();
    cancelIdle = undefined;
  }

  return (id: string, kind: TeamPriority, onReady: () => void = () => {}) => {
    const job = jobs.get(id) ?? {
      rank: priority[kind],
      running: false,
      observers: new Set<() => void>(),
    };
    job.rank = Math.min(job.rank, priority[kind]);
    job.observers.add(onReady);
    jobs.set(id, job);
    schedule();
    return () => {
      job.observers.delete(onReady);
      if (!job.running && !job.observers.size) {
        jobs.delete(id);
        if (!jobs.size) {
          cancelIdle?.();
          cancelIdle = undefined;
        }
      }
    };
  };
}
