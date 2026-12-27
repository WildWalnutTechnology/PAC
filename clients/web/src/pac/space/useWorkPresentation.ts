import {
  SPACE,
  WORK_SUMMARY_VERSION,
  isWorkPlaceholder,
  type Bot,
  type ProjectWorkSummary,
  type WorkSummaryRequest,
} from "@t3tools/pac-contracts";
import { useEffect, useEffectEvent } from "react";
import type { PacApi } from "../api";
import { clientId, currentPacApi, pacCache, usePacCached } from "../cache/pacCache";
import type { SpaceEvent, SpaceNode, SpaceOverview } from "./spaceOverview.types";
import { periodRecap, isWorkReceipt } from "./spaceWorkSummary.logic";
import type { TreeActions } from "./useSpaceTreeActions";
import { decisionClock, periodIntent } from "./spaceWorkDecisions.logic";
import { workPeriod, workClock } from "./spaceWorkPeriod.logic";
import { treeRecords, workSnapshot } from "./spaceWorkTree.logic";
import { useWorkMap } from "./useWorkMap";

export interface WorkTreeProps {
  edits?: TreeActions | undefined;
  projectId: string;
  canWrite: boolean;
  setStop: (stop: number | null) => void;
  lead: Bot | undefined;
  supervisorId?: string | null;
  supervisorCall?: import("@t3tools/pac-contracts").SupervisorToolCall | undefined;
  supervisorPlan?: import("@t3tools/pac-contracts").SupervisorPlan | undefined;
  overview: SpaceOverview;
  records: readonly SpaceEvent[];
  loading: boolean;
  warning: string;
  onResult: (event: SpaceEvent) => void;
  onFile: (node: SpaceNode, version?: string) => void;
  onOpen: (node: SpaceNode) => void;
  onChat: () => void;
}
type Inputs = Pick<WorkTreeProps, "projectId" | "canWrite" | "overview" | "records" | "loading"> & {
  enabled: boolean;
  api: PacApi;
  stop: number | null;
};

// Compute the ruler and the local recap together. A later model response can
// enrich only the exact selection that requested it, never the next one.
export function useWorkPresentation(props: Inputs) {
  const records = treeRecords(props.overview, props.records);
  const clock = decisionClock(props.overview, records, props.stop);
  const { moments, at, cutoff, selected, project } = clock;
  const snapshot = workSnapshot(project, clock.records, cutoff);
  const work = snapshot.work;
  const intent = periodIntent(project, selected, selected ? undefined : work[0]?.head);
  // Projects without user evidence retain their latest recap, but no synthetic decision ticks.
  const boundaries = selected ? moments : workClock(project, records).moments;
  const period = workPeriod(project, snapshot.nodes, work, boundaries, cutoff, selected);

  const { api, projectId, enabled, canWrite, loading } = props;
  const management = useWorkMap(props, !enabled || at !== null);
  const request = intent.request;
  const key =
    enabled && canWrite && management.supported && request
      ? JSON.stringify([
          "work-summary",
          clientId(api),
          WORK_SUMMARY_VERSION,
          projectId,
          request,
          cutoff,
        ])
      : null;
  const summary = usePacCached<ProjectWorkSummary>(key)?.data;
  const read = useEffectEvent((selection: string, signal: AbortSignal) => {
    if (!request || selection !== key) return Promise.resolve(null);
    const input: WorkSummaryRequest = { ...request, at: cutoff };
    return api.post<ProjectWorkSummary | null>(SPACE.workSummary(projectId), input, { signal });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancel in-flight work on selection changes, including hosts that ignore abort.
  useEffect(() => {
    if (!key || loading || summary) return;
    const controller = new AbortController();
    const fail = () => controller.abort();
    const timeout = window.setTimeout(fail, 12000);
    const start = window.setTimeout(
      () => {
        void read(key, controller.signal)
          .then((value) => {
            if (controller.signal.aborted || currentPacApi(api) !== api) return;
            if (
              value?.version !== WORK_SUMMARY_VERSION ||
              !value.title?.trim() ||
              isWorkPlaceholder(value.title) ||
              !value.body?.trim() ||
              isWorkReceipt(value.body) ||
              !Number.isFinite(value.completedAt) ||
              (cutoff !== null && value.completedAt > cutoff)
            )
              return fail();
            window.clearTimeout(timeout);
            pacCache.write(key, value, { persist: false });
          })
          .catch(fail);
      },
      at === null ? 0 : 120,
    );
    return () => {
      controller.abort();
      window.clearTimeout(timeout);
      window.clearTimeout(start);
    };
  }, [api, key, loading, summary, cutoff, at]);
  // The one-shot animation needs a real ruler. Let empty projects through
  // once the session reads have ruled one out, even if files are refreshing.
  const pending = enabled && !selected && loading && !props.overview.entranceReady;
  const result =
    pending || !enabled
      ? undefined
      : {
          ...periodRecap(
            props.overview.messagePreview && at === null ? { ...intent, preview: true } : intent,
            summary,
            selected?.localSummary || period?.summary,
          ),
          source: summary ? "model" : "records",
        };
  return { clock, snapshot, period, management, session: intent.session, pending, result };
}
