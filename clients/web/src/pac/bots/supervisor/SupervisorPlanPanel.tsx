import type { SupervisorPlan, SupervisorToolCall } from "@t3tools/pac-contracts";
import { useGT } from "gt-react";
import { Button } from "~/components/ui/button";
export function SupervisorPlanPanel({
  calls,
  needsUpdate,
  retry,
  plan,
  busy,
  decide,
  failed,
}: {
  calls: SupervisorToolCall[] | undefined;
  needsUpdate: boolean;
  retry: () => void;
  plan: SupervisorPlan | undefined;
  busy: boolean;
  decide: (accept: boolean) => void;
  failed: boolean;
}) {
  const gt = useGT();
  if (!plan && !calls?.length && !failed && !needsUpdate) return null;
  const pending = plan?.state === "pending";
  const waiting = plan?.tasks.some((t) => t.state === "waiting");
  const current = calls?.find((call) => call.state === "running") ?? calls?.[0];
  const labels: Record<string, string> = {
    pac_space_work_list: gt`Work tree`,
    pac_space_work_report: gt`Update` + " · " + gt`Work tree`,
    pac_space_plan: gt({ context: "badge, noun" })`Plan`,
    pac_space_result: gt`Members` + " · " + gt`Result`,
    pac_session_read: gt`Read` + " · " + gt`Session`,
    pac_session_list: gt`Sessions`,
    pac_session_targets: gt`Project`,
    pac_session_stop: gt`Stop` + " · " + gt`Session`,
  };
  const states = {
    pending: gt`Awaiting approval`,
    running: gt`Working`,
    completed: gt`Completed`,
    failed: gt`Failed`,
    rejected: gt`Sent back`,
    queued: gt`Queued`,
    dispatching: gt`Preparing to dispatch`,
    waiting: gt`Waiting for approval`,
    skipped: gt`Skipped`,
  };
  return (
    <div
      className="max-h-[40dvh] shrink-0 overflow-auto border-b border-border bg-background px-4 py-2 text-pac-sm"
      data-supervisor-plan={plan?.state}
    >
      {failed && (
        <div role="alert" className="flex items-center justify-between gap-2 text-pac-bad-text">
          {gt`Refresh failed.`}
          <Button variant="ghost-muted" onClick={retry}>{gt`Retry`}</Button>
        </div>
      )}
      {needsUpdate && (
        <div role="status" className="text-muted-foreground">
          {gt`Update ACO on the cloud computer to give the supervisor access to workspace context.`}
        </div>
      )}
      {current && calls && (
        <details className="text-xs text-muted-foreground">
          <summary className="cursor-pointer py-1 wrap-anywhere">
            {gt`Tool calls`} · {labels[current.name] ?? current.name} · {states[current.state]}
          </summary>
          <ol>
            {calls.map((call) => (
              <li key={call.id} className="flex justify-between gap-2 py-1">
                <span className="wrap-anywhere">
                  {call.name}
                  {call.count !== undefined && ` (${call.count})`}
                </span>
                <span className={call.state === "failed" ? "text-pac-bad-text" : undefined}>
                  {states[call.state]}
                </span>
              </li>
            ))}
          </ol>
        </details>
      )}
      {plan && (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium">{gt`Supervisor bot`}</span>
            <span role="status" className="text-muted-foreground">
              {waiting ? states.waiting : states[plan.state]}
            </span>
            {!!plan.tasks.length && (
              <span className="text-muted-foreground">
                {plan.mode === "serial" ? gt`Dispatch one by one` : gt`Dispatch in parallel`} ·{" "}
                {plan.tasks.filter((t) => t.state === "completed").length}/{plan.tasks.length}
              </span>
            )}
          </div>
          <details key={plan.id} open={pending || plan.state === "failed" || waiting}>
            <summary className="cursor-pointer py-1 wrap-anywhere">{plan.question}</summary>
            <ol className="space-y-2">
              {plan.tasks.map((task, i) => (
                <li key={task.id} className="rounded-lg bg-muted px-3 py-2 wrap-anywhere">
                  <div className="font-medium">
                    {i + 1}. {task.title} · {states[task.state]}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {task.botId
                      ? (task.targetName ?? task.botId)
                      : task.sessionId
                        ? gt`Session` + " · " + (task.targetName ?? task.sessionId)
                        : gt`New conversation`}
                    {[task.model, task.effort].map((choice) => choice && ` · ${choice}`)}
                  </div>
                  <p className="whitespace-pre-wrap">{task.prompt}</p>
                  {task.result && (
                    <p className="mt-1 whitespace-pre-wrap text-muted-foreground">{task.result}</p>
                  )}
                </li>
              ))}
            </ol>
          </details>
          {pending && (
            <div className="mt-2 flex justify-end gap-2">
              <Button
                variant="ghost-muted"
                disabled={busy || failed}
                onClick={() => decide(false)}
              >{gt`Send back`}</Button>
              <Button disabled={busy || failed} onClick={() => decide(true)}>{gt`Continue`}</Button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
