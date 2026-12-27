import type { PacProgress } from "@t3tools/pac-contracts";

type Progress = (progress: PacProgress) => void;
// Compose can do its own retry unless a single-container install already needs the CLI.
type Outcome = void | "fallback";
type Retry = () => Promise<unknown>;
interface ImageJob {
  source: string;
  observers: Set<Progress>;
  result: Promise<void>;
  retry: Retry | undefined;
  latest?: PacProgress;
}

/** Per Docker driver. An installed image must be checked again once preparation finishes. */
export class ImageJobs {
  private readonly active = new Map<string, ImageJob>();

  join(image: string, source: string, observe: Progress, retry?: Retry) {
    const job = this.active.get(image);
    if (!job || job.source !== source) return;
    job.retry ??= retry;
    if (job.observers.has(observe)) return job.result;
    job.observers.add(observe);
    if (job.latest) this.send(job, observe, job.latest);
    return job.result;
  }

  private send(job: ImageJob, observe: Progress, progress: PacProgress) {
    try {
      observe({ ...progress });
    } catch {
      // A disconnected progress consumer cannot abort another app's installation.
      job.observers.delete(observe);
    }
  }

  run(
    image: string,
    source: string,
    observe: Progress,
    prepare: (report: Progress) => Promise<Outcome>,
    retry?: Retry,
  ): Promise<void> {
    const existing = this.join(image, source, observe, retry);
    if (existing) return existing;
    // Two source trees or catalog revisions must never race to retag one another's image.
    if (this.active.has(image))
      return Promise.reject(new Error(`Conflicting sources for Docker image ${image}`));
    const report: Progress = (progress) => {
      if (this.active.get(image) !== job) return;
      job.latest = progress;
      // A callback may attach another observer. join() already replays this event to it.
      const current = Array.from(job.observers);
      for (const observer of current) this.send(job, observer, progress);
    };
    const job: ImageJob = {
      source,
      retry,
      observers: new Set([observe]),
      result: Promise.resolve().then(async () => {
        try {
          if ((await prepare(report)) === "fallback" && job.retry) await job.retry();
        } finally {
          this.active.delete(image);
        }
      }),
    };
    this.active.set(image, job);
    return job.result;
  }
}
