import { useGT, useMessages } from "gt-react";
import { PacStatusDot } from "./PacStatusDot";
import { PAC_THREAD_STATUS_LABELS, PacThreadTodoIcon } from "./PacThreadRow";
import type { PacAttention } from "./workspaceSidebar.logic";

export function usePacAttentionLabel() {
  const gt = useGT();
  const m = useMessages();
  return (attention: PacAttention) =>
    attention === "todo"
      ? gt({ context: "PAC thread marked as to-do" })`To-do`
      : m(PAC_THREAD_STATUS_LABELS[attention]);
}

/** The mark a session row shows, for places that stand in for rows they hide. */
export function PacAttentionMark({ attention }: { readonly attention: PacAttention | null }) {
  const label = usePacAttentionLabel();
  if (!attention) return null;
  if (attention === "todo") return <PacThreadTodoIcon />;
  return (
    <span data-pac-attention={attention} className="flex shrink-0 items-center">
      <PacStatusDot status={attention} />
      <span className="sr-only">{label(attention)}</span>
    </span>
  );
}
