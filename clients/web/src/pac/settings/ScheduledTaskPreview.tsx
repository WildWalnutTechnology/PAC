import { toServerClock } from "@t3tools/client-runtime/clock";
import { scheduleTimeZoneLabel } from "@t3tools/client-runtime/scheduled-task-time-zone";
import { SCRATCH_PROJECT_TITLE } from "@t3tools/client-runtime/state/scratch-project-title";
import type { EnvironmentId, ModelSelection, RuntimeMode, ScheduledTask } from "@t3tools/contracts";
import { msg, useGT, useLocale, useMessages } from "gt-react";
import { ClipboardListIcon, FolderDownIcon, PackageIcon } from "lucide-react";

import { runtimeModeConfig } from "~/components/chat/runtimeModeConfig";
import type { DraftState } from "~/components/settings/scheduledTasksSettings.logic";
import { useNowMinute } from "~/hooks/useNowMinute";
import { useClientSettings } from "~/hooks/useSettings";
import type { MessageResolver } from "~/i18n/messages";
import type { ProviderInstanceEntry } from "~/providerInstances";
import type { Project } from "~/types";
import { resolveHour12 } from "~/timestampFormat";
import { scheduledTaskPreview } from "./scheduledTaskPreview.logic";

export const PAC_TASK_TEMPLATES = [
  {
    icon: FolderDownIcon,
    badge: msg("Daily at 09:00"),
    title: msg("Organize downloads"),
    description: msg(
      "Suggest folders for new files in ~/Downloads based on their names. Do not open, move, delete, or share files.",
    ),
    draft: { timeOfDay: "09:00", weekdays: new Set([0, 1, 2, 3, 4, 5, 6]) },
  },
  {
    icon: ClipboardListIcon,
    badge: msg("Fridays at 17:00"),
    title: msg("Weekly work summary"),
    description: msg(
      "Summarize this week's progress and open questions in this project. Reply in this chat only. Do not change files or send messages.",
    ),
    draft: { timeOfDay: "17:00", weekdays: new Set([5]) },
  },
  {
    icon: PackageIcon,
    badge: msg("Mondays at 10:00"),
    title: msg("Review project dependencies"),
    description: msg(
      "Review dependency files for version conflicts. Report findings here without installing packages or editing files.",
    ),
    draft: { timeOfDay: "10:00", weekdays: new Set([1]) },
  },
] as const;

export function pacTaskProjectName(project: Project, resolve: MessageResolver) {
  return project.isScratch && project.title === SCRATCH_PROJECT_TITLE
    ? resolve(msg("Sessions without a project"))
    : project.title;
}

export function pacTaskRunTimePassed(
  draft: DraftState,
  task: ScheduledTask | null,
  environmentId: EnvironmentId,
): boolean {
  return (
    draft.scheduleMode === "once" &&
    scheduledTaskPreview(draft, task, undefined, toServerClock(environmentId, Date.now())).state ===
      "past"
  );
}

export function pacTaskModelProblem(
  draft: DraftState,
  entry: ProviderInstanceEntry | undefined,
  selection: ModelSelection | null,
  resolve: MessageResolver,
) {
  if (selection && (draft.threadId || !draft.enabled)) return null;
  if (!selection) return resolve(msg("Connect an Agent and choose a model before saving."));
  if (
    !entry?.enabled ||
    !entry.installed ||
    !entry.isAvailable ||
    entry.snapshot.auth.status === "unauthenticated"
  ) {
    return resolve(msg("This Agent is unavailable. Reconnect it or select a different model."));
  }
  return null;
}

export function ScheduledTaskPreview({
  draft,
  task,
  computer,
  environmentId,
  timeZone,
  runtimeMode,
  modelProblem,
}: {
  readonly draft: DraftState;
  readonly task: ScheduledTask | null;
  readonly computer: string;
  readonly environmentId: EnvironmentId;
  readonly timeZone: string | undefined;
  readonly runtimeMode: RuntimeMode;
  readonly modelProblem: string | null;
}) {
  const gt = useGT();
  const messages = useMessages();
  const locale = useLocale();
  const format = useClientSettings((settings) => settings.timestampFormat);
  const minute = useNowMinute();
  const now = toServerClock(environmentId, Date.parse(`${minute}:00.000Z`));
  const zone = scheduleTimeZoneLabel(timeZone) ? timeZone : undefined;
  const preview = scheduledTaskPreview(draft, task, zone, now);
  const summary = () => {
    switch (preview.state) {
      case "paused":
        return gt`Paused until you enable this task`;
      case "webhook":
        return gt`Runs when a matching webhook arrives`;
      case "no-zone":
        return gt`This computer has not reported its time zone. Fixed times use its clock.`;
      case "invalid":
        return gt`Choose a valid run time.`;
      case "invalid-interval":
        return gt`Enter an interval of at least one minute.`;
      case "past":
        return gt`Choose a time in the future.`;
      case "none":
        return gt`No upcoming run`;
      case "scheduled":
      case "estimate": {
        const time = new Intl.DateTimeFormat(locale, {
          dateStyle: "medium",
          timeStyle: "short",
          timeZone: zone ?? "UTC",
          hour12: resolveHour12(format),
        }).format(Date.parse(preview.at));
        return preview.state === "estimate"
          ? gt`Next run if saved now · ${{ time }}`
          : gt`Next run · ${{ time }}`;
      }
    }
  };
  return (
    <div role="status" aria-atomic="true" className="min-w-0 px-6 py-3 text-sm wrap-anywhere">
      <div className="font-medium tabular-nums">{summary()}</div>
      <div className="mt-1 text-xs text-muted-foreground">
        {computer} · {zone ?? ("at" in preview ? gt`Times shown in UTC` : gt`Time zone unknown`)} ·{" "}
        {draft.threadId
          ? gt`Uses chat permissions`
          : messages(runtimeModeConfig[runtimeMode].label)}
      </div>
      {modelProblem ? <div className="mt-1 text-xs text-pac-warn-text">{modelProblem}</div> : null}
    </div>
  );
}
