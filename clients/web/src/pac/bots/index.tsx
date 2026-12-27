import { Navigate } from "@tanstack/react-router";
import { usePacCompact, usePaperTouch } from "../shell/pacPhone";
import { touchSectionPath } from "../touch/navigation";
import { RunningWork } from "../workspace/RunningWork";
import type { PacPageProps } from "../pages";
import { WORK_TASKS_SUBPATH } from "../pages.logic";
import { PacPageFrame, PacPageMessage } from "../PacPageFrame";
import { useGT } from "gt-react";

export function BotsPage({ subpath }: PacPageProps) {
  const gt = useGT();
  const touch = usePaperTouch();
  const phone = usePacCompact();
  if (subpath === WORK_TASKS_SUBPATH) {
    if (phone) return <Navigate to={touchSectionPath("work")} hash="task-overview" replace />;
    return touch ? <Navigate to={touchSectionPath("work")} replace /> : <RunningWork />;
  }
  return (
    <PacPageFrame>
      <PacPageMessage title="OpenMausBot" detail={gt`Not installed`} />
    </PacPageFrame>
  );
}
