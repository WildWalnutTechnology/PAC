/** 正在上传 · 2 / 3, 1.2 MB/s · 剩余约 8 秒: the floating upload card (files-drop-upload). */
import { T, useGT } from "gt-react";
import { CheckIcon, XIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { useStore } from "zustand";

import { cn } from "~/lib/utils";

import { formatSize } from "./files.logic";
import { KindIcon } from "./parts";
import {
  addRateSample,
  percentOf,
  type RateSample,
  recentRate,
  sentBytes,
  summarize,
} from "./uploadQueue.logic";
import type { UploadSession } from "./uploads";

export function UploadPanel({ session }: { session: UploadSession }) {
  const gt = useGT();
  const queue = useStore(session.store, (state) => state.queue);
  const dispatch = useStore(session.store, (state) => state.dispatch);
  const [now, setNow] = useState(() => Date.now());
  // The speed over the last few seconds, tagged with its batch so a new batch never shows the last one's.
  const [measured, setMeasured] = useState<{ batch: number | null; rate: number | null }>({
    batch: null,
    rate: null,
  });
  const summary = summarize(queue, now, measured.batch === queue.startedAt ? measured.rate : null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the sent bytes once a second while files are moving, for the speed and the time estimate
  useEffect(() => {
    if (!summary.active) return;
    const read = (): RateSample => ({
      at: Date.now(),
      sent: sentBytes(session.store.getState().queue),
    });
    let samples: ReadonlyArray<RateSample> = [read()];
    const timer = setInterval(() => {
      const sample = read();
      samples = addRateSample(samples, sample);
      setMeasured({ batch: session.store.getState().queue.startedAt, rate: recentRate(samples) });
      setNow(sample.at);
    }, 1000);
    return () => clearInterval(timer);
  }, [session, summary.active]);
  if (queue.items.length === 0) return null;
  return (
    <section
      aria-label={gt`Uploads`}
      className="fixed right-6 bottom-6 z-30 flex w-[340px] flex-col gap-3 rounded-2xl border border-border bg-card p-4 shadow-lg"
    >
      <header className="flex items-center justify-between gap-3 text-sm">
        <span className="font-medium">
          {summary.active
            ? gt`Uploading • ${{ done: summary.finished }} / ${{ total: summary.total }}`
            : summary.failed > 0
              ? gt`${{ count: summary.failed }} uploads failed`
              : gt`Uploaded • ${{ total: summary.total }}`}
        </span>
        {summary.active ? (
          <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
            {summary.bytesPerSecond === null
              ? gt`Estimating…`
              : summary.secondsLeft === null
                ? gt`${{ speed: formatSize(Math.round(summary.bytesPerSecond)) }}/s`
                : gt`${{ speed: formatSize(Math.round(summary.bytesPerSecond)) }}/s • about ${{ seconds: summary.secondsLeft }}s left`}
          </span>
        ) : (
          <button
            type="button"
            aria-label={gt`Close`}
            onClick={() => dispatch({ type: "clear-finished" })}
            className="flex size-6 items-center justify-center rounded text-muted-foreground hover:text-foreground"
          >
            <XIcon size={14} />
          </button>
        )}
      </header>
      <ul className="flex max-h-60 flex-col gap-3 overflow-y-auto">
        {queue.items.map((item) => {
          const percent = percentOf(item);
          const done = item.status === "done" || item.status === "skipped";
          return (
            <li key={item.id} className="flex flex-col gap-1.5">
              <div className="flex items-center gap-2 text-xs">
                <KindIcon entry={{ name: item.name, type: "file" }} size={14} />
                <span className="min-w-0 flex-1 truncate">
                  {item.name}
                  {!done && item.status !== "failed" ? (
                    <span className="text-muted-foreground">{` • ${formatSize(item.size)}`}</span>
                  ) : null}
                </span>
                <span className="shrink-0 text-muted-foreground tabular-nums">
                  {item.status === "done" ? (
                    <CheckIcon
                      size={13}
                      className="text-success-foreground"
                      aria-label={gt`Uploaded`}
                    />
                  ) : item.status === "skipped" ? (
                    <T>Skipped</T>
                  ) : item.status === "failed" ? (
                    <span className="text-destructive-foreground">
                      <T>Failed</T>
                    </span>
                  ) : item.status === "conflict" ? (
                    <T>Name taken</T>
                  ) : item.status === "hashing" ? (
                    <T>Checking…</T>
                  ) : item.status === "waiting" ? (
                    <T>Waiting</T>
                  ) : (
                    `${percent}%`
                  )}
                </span>
              </div>
              <div className="h-0.5 overflow-hidden rounded-full bg-foreground/10">
                <div
                  className={cn(
                    "h-full rounded-full transition-[width]",
                    item.status === "failed"
                      ? "bg-destructive"
                      : done
                        ? "bg-success"
                        : "bg-foreground",
                  )}
                  style={{ width: `${item.status === "skipped" ? 100 : percent}%` }}
                />
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
