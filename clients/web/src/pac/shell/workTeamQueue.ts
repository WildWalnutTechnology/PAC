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
  readonly observers: Set<{ rank: number; onReady: () => void }>;
  rank: number;
  running: boolean;
}

export function createTeamQueue(
  read: (id: string) => Promise<void>,
  idle: (run: () => void) => () => void,
) {
  const jobs = new Map<string, Job>();
  // Keep FIFO order within each priority without sorting the whole backlog on every completion.
  const pending = Object.keys(priority).map(() => new Set<string>());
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
    for (const [rank, queue] of pending.entries()) {
      if (running >= 3) return;
      if (!queue.size) continue;
      if (!inIdlePeriod && rank >= priority.card) {
        cancelIdle ??= idle(() => {
          cancelIdle = undefined;
          drain(true);
        });
        return;
      }
      for (const id of queue) {
        if (running >= 3) return;
        queue.delete(id);
        const job = jobs.get(id)!;
        job.running = true;
        running++;
        const finish = () => {
          running--;
          jobs.delete(id);
          schedule();
          for (const observer of job.observers) observer.onReady();
        };
        void read(id).then(finish, finish);
      }
    }
    cancelIdle?.();
    cancelIdle = undefined;
  }

  return (id: string, kind: TeamPriority, onReady: () => void = () => {}) => {
    const observer = { rank: priority[kind], onReady };
    const job: Job = jobs.get(id) ?? {
      rank: observer.rank,
      running: false,
      observers: new Set(),
    };
    job.observers.add(observer);
    jobs.set(id, job);
    if (!job.running) {
      if (observer.rank < job.rank) {
        pending[job.rank]!.delete(id);
        job.rank = observer.rank;
      }
      pending[job.rank]!.add(id);
      schedule();
    }
    return () => {
      if (!job.observers.delete(observer) || job.running) return;
      if (!job.observers.size) {
        pending[job.rank]!.delete(id);
        jobs.delete(id);
        if (!jobs.size) {
          cancelIdle?.();
          cancelIdle = undefined;
        }
      } else if (observer.rank === job.rank) {
        // A quick change of selection can leave just a speculative read behind.
        let rank = priority.idle;
        for (const remaining of job.observers) rank = Math.min(rank, remaining.rank);
        if (rank !== job.rank) {
          pending[job.rank]!.delete(id);
          job.rank = rank;
          pending[rank]!.add(id);
        }
      }
    };
  };
}
