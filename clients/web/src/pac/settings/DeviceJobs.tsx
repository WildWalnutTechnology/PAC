import { trackSubmission } from "../submissionAnalytics";
import { AuthTerminalOperateScope, AuthOrchestrationOperateScope } from "@t3tools/contracts";
import { NODES, NODES_V2, type DeviceJob, type DeviceJobRequest } from "@t3tools/pac-contracts";
import { T, useGT, useLocale } from "gt-react";
import { useEffect, useEffectEvent, useState } from "react";
import { randomUUID } from "~/lib/utils";
import { useEnvironmentScope } from "~/state/session";
import { usePacApi, usePacComputer, usePacResource } from "../usePacApi";
import type { DeviceCard } from "./data.logic";
import { PillButton, InlineError } from "./ui";

type Target = Pick<DeviceCard, "id" | "name" | "capabilities" | "lending">;
export function DeviceJobs({ card }: { card: Target }) {
  const { computer } = usePacComputer();
  const env = computer?.environmentId ?? null;
  const terminal = useEnvironmentScope(env, AuthTerminalOperateScope);
  const operate = useEnvironmentScope(env, AuthOrchestrationOperateScope);
  if (!env || !terminal || !operate) return null;
  return <JobsPanel key={JSON.stringify([env, card.id])} card={card} />;
}

function JobsPanel({ card }: { card: Target }) {
  const [open, setOpen] = useState(false);
  return (
    <section className="min-w-0 border-t border-foreground/6 pt-2">
      <PillButton tone="ghost" aria-expanded={open} onClick={() => setOpen(!open)} className="px-0">
        <T>Device queue</T>
        <span aria-hidden>{open ? "−" : "+"}</span>
      </PillButton>
      {open ? <Queue card={card} /> : null}
    </section>
  );
}

const active = (job: DeviceJob) => job.state === "queued" || job.state === "sent";

function Queue({ card }: { card: Target }) {
  const gt = useGT();
  const locale = useLocale();
  const api = usePacApi();
  const list = usePacResource<{ jobs: DeviceJob[] }>(NODES.jobs, {
    query: { deviceId: card.id },
    persist: false,
  });
  const [command, setCommand] = useState("");
  const [review, setReview] = useState<DeviceJobRequest | null>(null);
  const [detail, setDetail] = useState<DeviceJob | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const jobs = list.data?.jobs ?? [];
  const pending = jobs.some(active);
  const refresh = useEffectEvent(() => {
    if (document.visibilityState === "visible" && !list.refreshing) list.reload();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follow device acknowledgements only while the open queue has pending work.
  useEffect(() => {
    if (!pending) return;
    const timer = window.setInterval(refresh, 5000);
    return () => window.clearInterval(timer);
  }, [pending]);
  const allowed = (key: "gpu" | "exec") =>
    card.lending && card.capabilities.some((c) => c.key === key && c.on);
  const act = async (run: () => Promise<void>) => {
    if (busy || !api) return;
    setBusy(true);
    setError(null);
    const runAction = async () => {
      try {
        await run();
      } catch (cause) {
        setError(cause);
      }
    };
    await runAction().finally(() => {
      setBusy(false);
      list.reload();
    });
  };
  const submit = () => {
    if (!api || !review) return;
    void act(async () => {
      await trackSubmission(api, "device_task_request", () =>
        api.post(NODES.enqueue(card.id), review),
      );
      if (review.cap === "exec") setCommand("");
      setReview(null);
    });
  };
  const label = (job: DeviceJob) => {
    switch (job.state) {
      case "queued":
        return gt`Queued`;
      case "sent":
        return gt`Sent`;
      case "uncertain":
        return gt`Check the device before trying again.`;
      case "finished":
        switch (job.status) {
          case "ok":
            return gt`Received`;
          case "cancelled":
            return gt`Cancelled`;
          case "offline":
          case "timeout":
            return gt`Expired`;
          case "denied":
            return gt`Denied`;
          default:
            return gt`Failed`;
        }
    }
  };
  const name = (cap: DeviceJob["cap"]) =>
    cap === "exec" ? gt`Terminal` : cap === "gpu.status" ? gt`GPU status` : gt`Notification`;
  const output =
    "max-h-52 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-secondary p-3 font-mono text-xs text-foreground";
  return (
    <div className="flex min-w-0 flex-col gap-3 pt-1 text-sm text-muted-foreground">
      <p>{gt`Runs on ${{ device: card.name }} as soon as it connects, even after a restart. Expires in one hour.`}</p>
      {review ? (
        <div className="flex min-w-0 flex-col gap-2">
          <pre className={output}>{review.cap === "exec" ? review.args.cmd : name(review.cap)}</pre>
          <div className="flex flex-wrap gap-2">
            <PillButton
              disabled={busy || !api || !allowed(review.cap === "exec" ? "exec" : "gpu")}
              onClick={submit}
            >
              <T>Confirm and queue</T>
            </PillButton>
            <PillButton tone="ghost" disabled={busy} onClick={() => setReview(null)}>
              <T>Cancel</T>
            </PillButton>
          </div>
        </div>
      ) : (
        <>
          {allowed("exec") ? (
            <textarea
              aria-label={gt`Terminal command`}
              placeholder={gt`Terminal command`}
              value={command}
              onChange={(e) => setCommand(e.target.value)}
              rows={2}
              spellCheck={false}
              autoCapitalize="none"
              maxLength={4096}
              className="w-full resize-y rounded-xl border border-input bg-background p-3 font-mono text-sm text-foreground focus-visible:ring-inset focus-visible:ring-1 focus-visible:ring-ring"
            />
          ) : null}
          <div className="flex flex-wrap gap-2">
            {allowed("exec") ? (
              <PillButton
                disabled={busy || !api || !command.trim()}
                onClick={() =>
                  setReview({
                    operationId: randomUUID(),
                    timeoutSec: 3600,
                    cap: "exec",
                    args: { cmd: command },
                  })
                }
              >
                <T>Review command</T>
              </PillButton>
            ) : null}
            {allowed("gpu") ? (
              <PillButton
                disabled={busy || !api}
                onClick={() =>
                  setReview({
                    operationId: randomUUID(),
                    timeoutSec: 3600,
                    cap: "gpu.status",
                    args: {},
                  })
                }
              >
                <T>GPU status</T>
              </PillButton>
            ) : null}
            <PillButton tone="ghost" disabled={busy || list.refreshing} onClick={list.reload}>
              <T>Refresh</T>
            </PillButton>
          </div>
        </>
      )}
      <InlineError error={error ?? list.error} />
      {jobs.length === 0 && !list.loading && !list.error ? (
        <p>
          <T>No jobs yet.</T>
        </p>
      ) : null}
      <div className="max-h-80 divide-y divide-foreground/6 overflow-auto" aria-live="polite">
        {jobs.map((job) => (
          <div key={job.callId} className="py-1">
            <div className="flex flex-wrap items-center gap-x-2">
              <div className="min-w-0 flex-1">
                <span className="font-medium text-foreground">{name(job.cap)}</span> ·{" "}
                <span className={job.state === "uncertain" ? "text-warning" : undefined}>
                  {label(job)}
                </span>
                <div className="text-xs tabular-nums">
                  {new Date(job.createdAt).toLocaleString(locale)} · {job.callId.slice(0, 8)}
                </div>
              </div>
              {active(job) ? (
                <PillButton
                  disabled={busy || !api}
                  tone="ghost"
                  onClick={() =>
                    api &&
                    void act(async () => {
                      await api.post(NODES_V2.cancelCall(job.callId), {});
                    })
                  }
                >
                  <T>Stop</T>
                </PillButton>
              ) : job.state === "finished" && job.status === "ok" ? (
                <PillButton
                  tone="ghost"
                  disabled={busy || !api}
                  aria-expanded={detail?.callId === job.callId}
                  onClick={() => {
                    if (detail?.callId === job.callId) setDetail(null);
                    else if (api)
                      void act(async () =>
                        setDetail(await api.get<DeviceJob>(NODES.job(job.callId))),
                      );
                  }}
                >
                  <T>Result</T>
                </PillButton>
              ) : null}
            </div>
            {detail?.callId === job.callId ? (
              <pre className={output}>
                {detail.result === undefined
                  ? gt`No output available.`
                  : JSON.stringify(detail.result, null, 2)}
              </pre>
            ) : null}
          </div>
        ))}
      </div>
    </div>
  );
}
