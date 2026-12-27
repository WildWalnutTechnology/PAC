import type { OrchestrationV2PlanStep } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { CheckIcon } from "lucide-react";
import { PacStatusDot } from "../shell/PacStatusDot";

export function PacTodoSteps({ steps }: { steps: readonly OrchestrationV2PlanStep[] }) {
  const gt = useGT();
  return (
    <ol className="grid gap-2 px-2 py-1 text-sm">
      {steps.map((step) => (
        <li key={step.id} className="flex items-baseline gap-2">
          <span className="inline-flex w-4 shrink-0 justify-center self-start pt-1">
            {step.status === "completed" ? (
              <CheckIcon aria-hidden className="size-3 text-pac-muted" />
            ) : (
              <PacStatusDot status={step.status === "running" ? "running" : "waiting"} />
            )}
          </span>
          <span className="sr-only">
            {step.status === "completed"
              ? gt`Completed`
              : step.status === "running"
                ? gt`Running`
                : gt`Pending`}
          </span>
          <span className={step.status === "completed" ? "text-pac-muted line-through" : undefined}>
            {step.text}
          </span>
        </li>
      ))}
    </ol>
  );
}
