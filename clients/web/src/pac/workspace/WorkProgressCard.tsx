import { PacMorphIcon } from "../PacMorphIcon";
import { toServerClock } from "@t3tools/client-runtime/clock";
import type { EnvironmentId } from "@t3tools/contracts";
import { formatWorkingDurationLabel } from "@t3tools/client-runtime/state/models";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { msg, useGT, useMessages } from "gt-react";
import {
  ChevronRightIcon,
  CheckIcon,
  CircleAlertIcon,
  Clock3Icon,
  LoaderCircleIcon,
} from "lucide-react";
import { useState } from "react";
import { useNowSecond } from "~/hooks/useNowSecond";
import { cn } from "~/lib/utils";
import { PacStatusDot } from "../shell/PacStatusDot";
import type { WorkActivity, WorkProgress } from "./workProgress";

function Elapsed({
  environmentId,
  start,
  total,
}: {
  environmentId: EnvironmentId;
  start: number;
  total?: boolean;
}) {
  const m = useMessages();
  const elapsed = toServerClock(environmentId, useNowSecond()) - start;
  if (!Number.isFinite(elapsed)) return null;
  const duration =
    elapsed < 1000
      ? formatWorkingDurationLabel(0, m)
      : formatDuration(Math.floor(elapsed / 1000) * 1000, m);
  return (
    <span className="shrink-0 tabular-nums">
      {total ? m(msg("Worked")) + " " + duration : duration}
    </span>
  );
}

export function useActivityLabels(): Record<string, string> {
  const gt = useGT();
  const m = useMessages();
  return {
    reasoning: m(msg({ context: "status of an agent reasoning" })`Thinking`),
    command_execution: m(msg({ context: "noun, a shell command tool" })`Command`),
    file_change: m(msg({ context: "noun, a tool title" })`File change`),
    file_search: m(msg({ context: "noun, a tool title" })`File search`),
    web_search: m(msg({ context: "noun, a tool title" })`Web search`),
    dynamic_tool: gt`Tool call`,
    proposed_plan: gt({ context: "badge, noun" })`Plan`,
    background_task: m(msg({ context: "PAC thread status" })`Running in background`),
    monitor: m(msg({ context: "PAC thread status" })`Running in background`),
  };
}

function StepMark({ status }: { status: WorkActivity["status"] | "pending" }) {
  const gt = useGT();
  if (status === "done")
    return <CheckIcon aria-label={gt`Done`} className="size-3.5 shrink-0 text-pac-ok" />;
  if (status === "failed")
    return (
      <CircleAlertIcon aria-label={gt`Failed`} className="size-3.5 shrink-0 text-pac-bad-text" />
    );
  if (status === "pending")
    return (
      <span aria-hidden className="mx-0.5 size-2.5 shrink-0 rounded-full border border-pac-dim" />
    );
  return (
    <LoaderCircleIcon
      aria-label={gt`In progress`}
      className="size-3.5 shrink-0 text-pac-running-blue motion-safe:animate-spin"
    />
  );
}

export function WorkProgressCard(props: {
  environmentId: EnvironmentId;
  title: string;
  model?: string | undefined;
  background?: boolean;
  progress: WorkProgress;
  onOpen: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const labels = useActivityLabels();
  const [expanded, setExpanded] = useState(false);
  const { activities, plan = [], startedAt, update } = props.progress;
  const completed = plan.filter((step) => step.status === "completed").length;
  const current = plan.findIndex((step) => step.status === "running");
  const start = Math.max(0, Math.min(current - 1, plan.length - 3));
  const visible = expanded ? activities : activities.slice(-4);
  const canExpand = activities.length > 4 || plan.length > 3 || (update?.length ?? 0) > 90;
  const status = props.background
    ? m(msg({ context: "PAC thread status" })`Running in background`)
    : m(msg({ context: "PAC thread status" })`Running`);
  return (
    <article className="mt-2 min-w-0 overflow-hidden rounded-2xl border border-border bg-card">
      <button
        type="button"
        onClick={props.onOpen}
        className="group flex w-full min-w-0 items-center gap-3 px-4 py-3.5 text-left hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus"
      >
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-semibold">{props.title}</span>
          <span className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1.5 text-foreground">
              <PacStatusDot status={props.background ? "background" : "running"} />
              {status}
            </span>
            {startedAt && Number.isFinite(Date.parse(startedAt)) && (
              <span className="inline-flex items-center gap-1.5">
                <Clock3Icon aria-hidden size={13} />
                <Elapsed environmentId={props.environmentId} start={Date.parse(startedAt)} total />
              </span>
            )}
            {props.model && <span className="truncate">{props.model}</span>}
          </span>
        </span>
        <ChevronRightIcon
          aria-hidden
          size={16}
          className="shrink-0 text-pac-dim group-hover:text-foreground"
        />
      </button>
      {update && (
        <p
          className={cn(
            "mx-4 mb-3 text-pac-sm leading-relaxed wrap-anywhere",
            !expanded && canExpand && "line-clamp-2",
          )}
        >
          {update}
        </p>
      )}
      {plan.length > 0 && (
        <div className="mx-4 border-t border-border py-3">
          <div className="mb-2 flex items-center gap-2 text-xs text-muted-foreground">
            {labels.proposed_plan}
            <span className="tabular-nums">
              {completed} / {plan.length}
            </span>
            <span className="ml-auto h-1 w-20 overflow-hidden rounded-full bg-border">
              <span
                className="block h-full rounded-full bg-pac-running-blue"
                style={{ width: (100 * completed) / plan.length + "%" }}
              />
            </span>
          </div>
          <ol className="space-y-1.5">
            {(expanded ? plan : plan.slice(start, start + 3)).map((step) => (
              <li
                key={step.id}
                className={cn(
                  "flex items-center gap-2 text-pac-sm",
                  step.status !== "running" && "text-muted-foreground",
                )}
              >
                <StepMark status={step.status === "completed" ? "done" : step.status} />
                <span className="min-w-0 flex-1 wrap-anywhere">{step.text}</span>
                {step.status === "running" && step.durationAnchorAt ? (
                  <span className="shrink-0 text-xs text-muted-foreground">
                    <Elapsed
                      environmentId={props.environmentId}
                      start={Date.parse(step.durationAnchorAt)}
                    />
                  </span>
                ) : (
                  step.durationMs != null &&
                  step.durationMs > 0 && (
                    <span className="shrink-0 text-xs tabular-nums">
                      {formatDuration(step.durationMs, m)}
                    </span>
                  )
                )}
              </li>
            ))}
          </ol>
        </div>
      )}
      {visible.length > 0 && (
        <div className="mx-4 border-t border-border py-3">
          <div className="mb-2 flex items-center gap-2 text-xs text-muted-foreground">
            {gt`Activity`}
            <span className="tabular-nums">{activities.length}</span>
          </div>
          <ol className="space-y-2">
            {visible.map((step) => (
              <li
                key={step.id}
                className={cn(
                  "flex items-center gap-2 text-pac-sm",
                  step.status === "done" && "text-muted-foreground",
                )}
              >
                <StepMark status={step.status} />
                <span className="shrink-0">
                  {step.type === "reasoning" && step.status === "done"
                    ? gt`Thought`
                    : (labels[step.type] ?? gt`Tool call`)}
                </span>
                {step.detail && (
                  <span
                    className={cn(
                      "min-w-0 text-muted-foreground",
                      expanded ? "wrap-anywhere" : "truncate",
                    )}
                  >
                    {step.detail}
                  </span>
                )}
                <span className="ml-auto shrink-0 text-xs text-muted-foreground tabular-nums">
                  {step.status === "running" && step.startedAt != null ? (
                    <Elapsed environmentId={props.environmentId} start={step.startedAt} />
                  ) : step.duration != null && step.duration > 0 ? (
                    formatDuration(step.duration, m)
                  ) : null}
                </span>
              </li>
            ))}
          </ol>
        </div>
      )}
      {canExpand && (
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
          className="flex w-full items-center justify-center gap-1 border-t border-border py-2 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          {expanded ? gt`Show less` : gt`Show all`}
          <PacMorphIcon name={expanded ? "down" : "right"} size={14} />
        </button>
      )}
    </article>
  );
}
