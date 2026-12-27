import { msg, useMessages } from "gt-react";
import type {
  EnvironmentId,
  OrchestrationV2ProjectedTurnItem,
  ProviderApprovalDecision,
} from "@t3tools/contracts";
import { useV2ItemSupport } from "~/state/v2ItemSupport";

const decisions = {
  accept: msg("Approved"),
  acceptForSession: msg("Always allow this session"),
  acceptAlways: msg("Always allowed"),
  decline: msg("Declined"),
  cancel: msg("Cancelled"),
} satisfies Record<ProviderApprovalDecision, string>;

export function PacApprovalOutcome({
  projected,
  environmentId,
}: {
  projected: OrchestrationV2ProjectedTurnItem;
  environmentId: EnvironmentId;
}) {
  const m = useMessages();
  const { runtimeRequest } = useV2ItemSupport({
    environmentId,
    sourceThreadId: projected.sourceThreadId,
    sourceItemId: projected.sourceItemId,
  });
  let label;
  if (runtimeRequest?.decision) label = decisions[runtimeRequest.decision];
  else if (runtimeRequest?.status === "expired") label = msg("Expired");
  else if (runtimeRequest?.status === "cancelled" || projected.item.status === "cancelled")
    label = msg("Cancelled");
  else if (projected.item.status === "interrupted") label = msg("Interrupted");
  else if (projected.item.status === "failed") label = msg("Failed");
  else if (runtimeRequest?.status === "resolved" || projected.item.status === "completed")
    label = msg("Resolved");
  else return null;
  return <span className="shrink-0 text-xs font-medium text-pac-muted">{m(label)}</span>;
}
