
import { TouchLoading } from "../cache/PhoneLoading";
import { trackSubmission } from "../submissionAnalytics";
import type { EnvironmentId } from "@t3tools/contracts";
import { SPACE, type Bot, type SpaceTeam } from "@t3tools/pac-contracts";
import { BotAvatar } from "@pac/mascot";
import { useGT } from "gt-react";
import { useRef, useState } from "react";

import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  DialogFooter,
} from "~/components/ui/dialog";
import { Button } from "~/components/ui/button";
import { isPacApiError, type PacApi } from "../api";
import {
  currentPacApi,
  usePacCachedRead,
  pacCache,
  pacCacheKey,
  pacReadName,
} from "../cache/pacCache";
import { confirmedTeam } from "../shell/workspaceTeam.logic";
import { joinSpace } from "../space/spaceAssignments";
import { usePacApiFor } from "../usePacApi";
import { CreateBotDialog, type CreateBotInput } from "./CreateBotDialog";
import { useProjectBotList } from "./ProjectBotRows";
import { createBot } from "./useBotsData";

/** The workspace a new Bot belongs to: it works in the folder and joins the project's team. */
export interface WorkspaceBotTarget {
  readonly environmentId: EnvironmentId;
  readonly projectId: string;
  readonly title: string;
  readonly workspaceRoot: string;
}

export async function joinProjectTeam(
  api: PacApi,
  target: WorkspaceBotTarget,
  botId: string,
  supervisor?: { previous: string | null; existing: boolean },
) {
  return trackSubmission(
    api,
    supervisor ? "space_supervisor_set" : "space_member_add",
    async () => {
      const path = SPACE.collaboration(target.projectId);
      const team = await api.get<SpaceTeam>(path);
      // An unedited Space already includes Bots working in its folder. Keep it automatic.
      if (currentPacApi(api) !== api) return false;
      if (supervisor?.existing && !team.members.includes(botId)) return false;
      if (supervisor && team.leadId !== botId && (team.leadId ?? null) !== supervisor.previous)
        return false;
      const updated =
        team.members.includes(botId) && (!supervisor || team.leadId === botId)
          ? team
          : await api.post<SpaceTeam>(path, {
              ...joinSpace(team, botId),
              ...(supervisor && { leadId: botId }),
            });
      if (supervisor && updated.leadId !== botId) return false;
      if (!updated.members.includes(botId) || currentPacApi(api) !== api) return false;
      const key = pacCacheKey(target.environmentId, pacReadName(path));
      pacCache.write(key, updated, { persist: false });
      return true;
    },
    (joined) => joined,
  );
}

interface WorkspaceDialogProps {
  readonly target: WorkspaceBotTarget;
  readonly onClose: () => void;
  readonly onCreated: (bot: Bot, source: "new" | "existing") => void;
}

export function WorkspaceLeadDialog(props: WorkspaceDialogProps) {
  const gt = useGT();
  const { target } = props;
  const api = usePacApiFor(target.environmentId);
  const list = useProjectBotList(target.environmentId, true);
  const roster = usePacCachedRead<SpaceTeam>({
    api,
    scope: target.environmentId,
    path: SPACE.collaboration(target.projectId),
    persist: false,
    reportRefreshErrors: true,
  });
  const [creating, setCreating] = useState<{ previous: string | null }>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const team = roster.error ? undefined : confirmedTeam(roster.data);
  const previous = team?.leadId ?? null;
  const candidates =
    list.data?.bots.filter(
      (bot) => team?.members.includes(bot.botId) && bot.botId !== previous && !bot.paused,
    ) ?? [];
  const [choice, setChoice] = useState<{ id: string; previous: string | null }>();
  const selected =
    choice?.previous === previous ? candidates.find((bot) => bot.botId === choice.id) : undefined;
  const submitting = useRef(false);
  const confirm = async () => {
    if (!api || !selected || submitting.current || !team || currentPacApi(api) !== api) return;
    submitting.current = true;
    setBusy(true);
    const ok = await joinProjectTeam(api, target, selected.botId, {
      previous,
      existing: true,
    }).catch(() => false);
    if (ok) {
      props.onCreated(selected, "existing");
      return;
    }
    submitting.current = false;
    setBusy(false);
    setFailed(true);
    setChoice(undefined);
    roster.reload();
  };
  if (creating) return <WorkspaceBotDialog {...props} previousLead={creating.previous} />;
  const unavailable = !api || !!roster.error || !team;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) props.onClose();
      }}
    >
      <DialogPopup aria-busy={busy} data-pac-task-dialog="" className="sm:max-w-[420px]">
        <DialogHeader>
          <DialogTitle>{previous ? gt`Change supervisor` : gt`Supervisor bot`}</DialogTitle>
          <DialogDescription>
            {target.title}
            {previous && " · " + gt`The previous supervisor stays as a collaborator.`}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {roster.loading ? (
            <p role="status">
              <TouchLoading />
            </p>
          ) : unavailable ? (
            <div className="flex items-center justify-between gap-2">
              <span role="alert">{api ? gt`Refresh failed.` : gt`Not connected`}</span>
              <Button
                variant="ghost-muted"
                disabled={!api}
                onClick={roster.reload}
              >{gt`Retry`}</Button>
            </div>
          ) : (
            <div className="flex flex-col gap-3">
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => setCreating({ previous })}
              >{gt`Create a supervisor`}</Button>
              {candidates.length > 0 && (
                <div
                  className="flex max-h-64 flex-col gap-1 overflow-auto"
                  aria-label={gt`Members`}
                  role="group"
                >
                  {candidates.map((bot) => (
                    <button
                      key={bot.botId}
                      type="button"
                      aria-pressed={bot === selected}
                      disabled={busy}
                      className="flex h-11 shrink-0 items-center gap-2 rounded-lg px-2 text-left text-sm hover:bg-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus aria-pressed:bg-accent"
                      onClick={() => {
                        setFailed(false);
                        setChoice({ id: bot.botId, previous });
                      }}
                    >
                      <BotAvatar bot={bot} size={34} motion={false} />
                      <span className="min-w-0 flex-1 truncate">{bot.name}</span>
                      {bot === selected && <span aria-hidden>✓</span>}
                    </button>
                  ))}
                </div>
              )}
              {failed && (
                <p
                  role="alert"
                  className="text-sm text-pac-bad-text"
                >{gt`Could not set the supervisor. Retry to finish setup.`}</p>
              )}
            </div>
          )}
        </DialogPanel>
        {!unavailable && candidates.length > 0 && (
          <DialogFooter>
            <Button variant="ghost-muted" disabled={busy} onClick={props.onClose}>
              {(gt`Cancel`)}
            </Button>
            <Button
              disabled={!selected || busy || roster.loading}
              onClick={confirm}
            >{gt`Make supervisor`}</Button>
          </DialogFooter>
        )}
      </DialogPopup>
    </Dialog>
  );
}

export function WorkspaceBotDialog(
  props: WorkspaceDialogProps & { readonly previousLead?: string | null },
) {
  const isLead = props.previousLead !== undefined;
  const gt = useGT();
  const { target } = props;
  const api = usePacApiFor(target.environmentId);
  const list = useProjectBotList(target.environmentId);
  const [pending, setPending] = useState<Bot | null>(null);
  const join = async (bot: Bot) => {
    if (!api) throw new Error(gt`Not connected`);
    const joined = await joinProjectTeam(
      api,
      target,
      bot.botId,
      props.previousLead === undefined
        ? undefined
        : { previous: props.previousLead, existing: false },
    ).catch(() => false);
    if (!joined) {
      setPending(bot);
      throw new Error(
        isLead
          ? gt`Could not set the supervisor. Retry to finish setup.`
          : gt`Bot created. Retry to add it to this project, or choose it from Add bot.`,
      );
    }
    props.onCreated(bot, "new");
  };
  const create = async (input: CreateBotInput) => {
    if (!api) throw new Error(gt`Not connected`);
    const bot = await createBot(api, { ...input, defaultProjectPath: target.workspaceRoot }).catch(
      (error: unknown) => {
        if (isPacApiError(error) && error.status === 400 && /folder/iu.test(error.originalMessage))
          throw new Error(gt`Workspace folder missing` + " · " + target.workspaceRoot, {
            cause: error,
          });
        throw error;
      },
    );
    list.addCreated(bot);
    await join(bot);
  };
  return (
    <CreateBotDialog
      environmentId={target.environmentId}
      {...(isLead && { workspaceRole: "lead" as const })}
      projectTitle={target.title}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
      onCreate={create}
      {...(pending && { onRetry: () => join(pending) })}
    />
  );
}
