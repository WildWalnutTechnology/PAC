import {
  CircleCheckIcon,
  CircleHelpIcon,
  CircleAlertIcon,
  LoaderCircleIcon,
  MessageCircleIcon,
  ShieldCheckIcon,
} from "lucide-react";
import type { SidebarThreadSummary } from "~/types";
import type { PacThreadStatus } from "../shell/workspaceSidebar.logic";
import type { TaskGroup } from "./taskGroups";

/** A project preview and the same conversation in either list should match. */
export function PhoneTaskIcon({
  thread,
  status,
  group,
  label,
}: {
  thread: SidebarThreadSummary | undefined;
  status: PacThreadStatus | undefined;
  group: TaskGroup | null;
  label?: string | undefined;
}) {
  const Icon = thread?.hasPendingApprovals
    ? ShieldCheckIcon
    : status === "failed" || status === "limited"
      ? CircleAlertIcon
      : group === "attention"
        ? CircleHelpIcon
        : group === "running"
          ? LoaderCircleIcon
          : group === "review" || thread?.latestRun?.status === "completed"
            ? CircleCheckIcon
            : MessageCircleIcon;
  return (
    <Icon
      size={20}
      strokeWidth={1.75}
      aria-label={label}
      aria-hidden={!label}
      className={
        group === "attention"
          ? "shrink-0 text-pac-warn"
          : group === "running"
            ? "shrink-0 text-(--pac-touch-blue) motion-safe:animate-spin"
            : group === "review"
              ? "shrink-0 text-(--pac-touch-blue)"
              : "shrink-0 text-(--pac-touch-quiet)"
      }
    />
  );
}
