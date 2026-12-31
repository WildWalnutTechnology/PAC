import {
  PAC_RETENTION_DAYS,
  SESSIONS,
  type PacRetentionDays,
  type PacSessionRetention,
} from "@t3tools/pac-contracts";
import {
  AuthOrchestrationOperateScope,
  type OrchestrationV2ThreadShell,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import { resolveWorktreeCleanup } from "@t3tools/shared/projectSettings";
import { useEnvironmentScope, readEnvironmentScope } from "~/state/session";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useNavigate } from "@tanstack/react-router";
import { part, plural, T, useGT } from "gt-react";
import { ChevronRightIcon, ExternalLinkIcon } from "lucide-react";
import { useState, useSyncExternalStore } from "react";
import { Switch } from "~/components/ui/switch";
import { appAnalytics, hasAppAnalytics } from "../analytics";

import { ArchivedThreadsPanel } from "~/components/settings/ArchivedThreadsPanel";
import { useSettingsScope } from "~/components/settings/SettingsScopeContext";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Spinner } from "~/components/ui/spinner";
import { useThreadActions } from "~/hooks/useThreadActions";
import { useArchivedThreadSnapshots } from "~/lib/archivedThreadsState";
import { ensureLocalApi } from "~/localApi";
import { readEnvironmentThreadRefs, readThreadShell } from "~/state/entities";

import type { PacComputer } from "../workspace/computers.logic";
import { PAC_WEBSITE_URL } from "../website";

import { pacPagePath } from "../pages.logic";
import { usePacApi, usePacComputer, usePacResource } from "../usePacApi";
import { telemetryState } from "./data.logic";
import type { PacSettingsPageProps } from "./index";
import { PacAuthorizedDevices } from "./PacAuthorizedDevices";
import {
  InlineError,
  PacSelect,
  PillButton,
  ScopeTag,
  SettingsBlock,
  SettingsLine,
  SettingsNote,
  SettingsPageBody,
  StatusText,
} from "./ui";

const NO_ENVIRONMENTS: never[] = [];

/** 隐私与安全: how long sessions are kept, exporting or deleting them, and signed-in devices. */
export default function PrivacyPage({ rest }: PacSettingsPageProps) {
  const gt = useGT();

  const phone = false;

  return <ComputerPrivacy phoneOnly={phone} />;
}

function PrivacyPolicy() {
  const gt = useGT();
  return (
    <SettingsLine
      id="privacy-policy"
      title={gt`Privacy policy`}
      control={
        <PillButton
          tone="ghost"
          onClick={() => void ensureLocalApi().shell.openExternal(`${PAC_WEBSITE_URL}/privacy`)}
        >
          <ExternalLinkIcon />
          <T>View</T>
        </PillButton>
      }
    />
  );
}

function ComputerPrivacy({ phoneOnly }: { readonly phoneOnly: boolean }) {
  const gt = useGT();
  const navigate = useNavigate();
  const api = usePacApi();
  const { computer } = usePacComputer();
  const { environment } = useSettingsScope();
  const retention = usePacResource<PacSessionRetention>(SESSIONS.retention);
  const archived = useArchivedThreadSnapshots(
    computer ? [computer.environmentId] : NO_ENVIRONMENTS,
  );
  const { deleteThread } = useThreadActions();
  const [showArchived, setShowArchived] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [savingRetention, setSavingRetention] = useState(false);
  const canDelete = useEnvironmentScope(
    computer?.environmentId ?? null,
    AuthOrchestrationOperateScope,
  );
  const [error, setError] = useState<unknown>(null);
  const config =
    computer && environment?.environmentId === computer.environmentId
      ? environment.serverConfig
      : null;
  const telemetry = config ? telemetryState(config.managedPolicy) : null;
  const archivedCount = archived.snapshots.reduce(
    (sum, entry) => sum + entry.snapshot.threads.length,
    0,
  );
  const keepLabel = (days: PacRetentionDays) =>
    days === 0 ? gt`Keep forever` : days === 365 ? gt`1 year` : gt`${{ count: days }} days`;

  const getSessions = (): DeletionEntry[] => {
    if (!computer) return [];
    const entry = (
      id: ThreadId,
      thread: Pick<
        OrchestrationV2ThreadShell,
        "worktreePath" | "title" | "projectId" | "lineage"
      > | null,
      archived: boolean,
    ): DeletionEntry => ({
      id,
      title: thread?.title || gt`Untitled session`,
      archived,
      linkedParent:
        thread?.lineage.sideChat || thread?.lineage.relationshipToParent === "subagent"
          ? thread.lineage.parentThreadId
          : null,
      worktree: thread?.worktreePath ?? null,
      automaticCleanup:
        !thread?.worktreePath || !config?.settings
          ? null
          : resolveWorktreeCleanup(config.settings, thread.projectId).worktreeOnDelete,
    });
    return [
      ...readEnvironmentThreadRefs(computer.environmentId).map((ref) =>
        entry(ref.threadId, readThreadShell(ref), false),
      ),
      ...archived.snapshots
        .filter((snapshot) => snapshot.environmentId === computer.environmentId)
        .flatMap((snapshot) =>
          snapshot.snapshot.threads.map((thread) => entry(thread.id, thread, true)),
        ),
    ];
  };

  const setRetention = async (days: PacRetentionDays) => {
    if (api === null || savingRetention) return;
    setSavingRetention(true);
    setError(null);
    try {
      await api.put(SESSIONS.retention, { days });
      retention.reload();
    } catch (cause) {
      setError(cause);
    }
    setSavingRetention(false);
  };
  const exportAll = async () => {
    if (api === null) return;
    setExporting(true);
    setError(null);
    try {
      const blob = await api.download(SESSIONS.export);
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `sessions-${new Date().toISOString().slice(0, 10)}.tar.gz`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (cause) {
      setError(cause);
    }
    setExporting(false);
  };
  return (
    <SettingsPageBody
      title={gt({ context: "PAC settings section" })`Data & privacy`}
      tag={<ScopeTag scope="computer" computer={computer} />}
    >
      <SettingsBlock title={gt`Session data`}>
        <SettingsLine
          id="session-retention"
          title={gt`Keep sessions for`}
          description={
            retention.data && retention.data.days !== 0 && retention.data.lastRunAt
              ? gt`Older sessions are archived. Last run archived ${{ count: retention.data.lastArchived }}.`
              : gt`Older sessions are archived; delete them from Archived sessions.`
          }
          control={
            <PacSelect
              label={gt`Keep sessions for`}
              disabled={!retention.data || api === null || savingRetention || retention.loading}
              value={String(retention.data?.days ?? 0)}
              options={PAC_RETENTION_DAYS.map((days) => ({
                value: String(days),
                label: keepLabel(days),
              }))}
              onChange={(value) => void setRetention(Number(value) as PacRetentionDays)}
            />
          }
        />
        <SettingsLine
          id="archived"
          title={gt`Archived sessions`}
          description={
            archived.error
              ? gt`Could not load archived sessions.`
              : archived.isLoading
                ? gt`Loading…`
                : gt`${plural({ count: archivedCount }, { one: part`${{ count: archivedCount }} session`, other: part`${{ count: archivedCount }} sessions` })}`
          }
          control={
            archived.error ? (
              <PillButton onClick={archived.refresh}>
                <T>Retry</T>
              </PillButton>
            ) : (
              <PillButton
                aria-expanded={showArchived}
                onClick={() => setShowArchived(!showArchived)}
              >
                {showArchived ? <T>Hide</T> : <T>View</T>}
              </PillButton>
            )
          }
        />
        {showArchived ? (
          <div data-pac-settings-row="" className="border-b border-foreground/6 py-2">
            <ArchivedThreadsPanel />
          </div>
        ) : null}
        <SettingsLine
          id="export-sessions"
          title={gt`Export all sessions`}
          description={gt`Packed as Markdown and JSON.`}
          control={
            <PillButton disabled={api === null || exporting} onClick={() => void exportAll()}>
              {exporting ? <Spinner size="sm" /> : null}
              <T>Export</T>
            </PillButton>
          }
        />
        <InlineError error={error ?? retention.error} />
      </SettingsBlock>

      <SettingsBlock
        id="authorised-devices"
        title={gt`Devices signed in to this computer`}
        action={
          <PillButton
            tone="ghost"
            className="min-h-8 px-2.5 text-xs"
            onClick={() => void navigate({ to: pacPagePath("settings", "hardware") })}
          >
            {gt`Devices and remote control`}
            <ChevronRightIcon />
          </PillButton>
        }
      >
        {computer ? (
          <PacAuthorizedDevices environmentId={computer.environmentId} />
        ) : (
          <SettingsNote>{gt`Choose a computer to see its devices.`}</SettingsNote>
        )}
      </SettingsBlock>

      <SettingsBlock id="product-analytics" title={gt`Usage data`}>
        <SettingsLine
          title={gt`Product analytics policy`}
          description={
            telemetry === null
              ? gt`Reconnect to check this computer’s policy.`
              : telemetry === "off"
                ? gt`This computer’s policy disables product analytics.`
                : gt`The policy permits analytics. The ACO server decides whether to collect usage data.`
          }
          control={
            <StatusText tone={telemetry === "off" ? "ok" : "off"}>
              {telemetry === null
                ? gt`Unknown`
                : telemetry === "off"
                  ? gt`Blocked`
                  : gt`Allowed by policy`}
            </StatusText>
          }
        />
        <SettingsLine
          title={gt`ACO server analytics`}
          description={
            telemetry === "off" ? (
              gt`The ACO server cannot enable analytics while this policy applies.`
            ) : (
              <details>
                <summary className="cursor-pointer">
                  <T>PAC cannot read the current setting. How to check</T>
                </summary>
                <p className="pt-1">
                  <T>
                    Ask the computer administrator to check <code>T3CODE_TELEMETRY_ENABLED</code>{" "}
                    and <code>DO_NOT_TRACK</code> in the ACO server’s startup environment.
                  </T>
                </p>
              </details>
            )
          }
          control={
            <StatusText tone={telemetry === "off" ? "ok" : "off"}>
              {telemetry === "off" ? gt`Off` : gt`Current status unknown`}
            </StatusText>
          }
        />
        {hasAppAnalytics() && <AnalyticsPreference permitted={telemetry === "unlocked"} />}
        {!phoneOnly && <PrivacyPolicy />}
      </SettingsBlock>

      <SessionDeletion
        key={computer?.environmentId}
        computer={computer}
        allowed={canDelete}
        disabled={api === null || exporting}
        archived={archived}
        getSessions={getSessions}
        remove={async (target) => {
          if (!readEnvironmentScope(target.environmentId, AuthOrchestrationOperateScope))
            return "denied";
          const result = await deleteThread(target);
          return result._tag === "Success" ? "deleted" : "failed";
        }}
      />
    </SettingsPageBody>
  );
}

function AnalyticsPreference({ permitted }: { permitted: boolean }) {
  const gt = useGT();
  const enabled = Boolean(useSyncExternalStore(appAnalytics.subscribe, appAnalytics.grant));
  const [failed, setFailed] = useState(false);
  const label = gt`Allow PostHog analytics on this device`;
  return (
    <SettingsLine
      title={label}
      description={
        <>
          {gt`Optional. Send page categories, actions, results, timing, version and a random ID to PostHog in the US. No chat or file content, URLs or replay. Turn off here at any time. See the privacy policy for retention.`}
          {appAnalytics.restricted() ? (
            <p>{gt`Your browser privacy settings block analytics.`}</p>
          ) : !permitted ? (
            <p>{gt`Paused until the computer’s policy allows analytics.`}</p>
          ) : null}
          {failed && (
            <p role="alert">{gt`Could not save your choice. Check local storage permissions.`}</p>
          )}
        </>
      }
      control={
        <Switch
          size="pac"
          aria-label={label}
          checked={enabled}
          disabled={!enabled && (!permitted || appAnalytics.restricted())}
          onCheckedChange={(value) => setFailed(!appAnalytics.enable(value))}
        />
      }
    />
  );
}

interface DeletionEntry {
  readonly id: ThreadId;
  readonly title: string;
  readonly archived: boolean;
  readonly linkedParent: ThreadId | null;
  readonly worktree: string | null;
  readonly automaticCleanup: boolean | null;
}

/** Confirmation and progress belong to the computer and exact set the user reviewed. */
export function SessionDeletion({
  computer,
  allowed: canDelete,
  disabled,
  archived,
  getSessions,
  remove,
}: {
  readonly computer: Pick<PacComputer, "label" | "environmentId"> | null;
  readonly allowed: boolean;
  readonly disabled: boolean;
  readonly archived: Pick<
    ReturnType<typeof useArchivedThreadSnapshots>,
    "error" | "isLoading" | "refresh"
  >;
  readonly getSessions: () => readonly DeletionEntry[];
  readonly remove: (target: ScopedThreadRef) => Promise<"deleted" | "failed" | "denied">;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const [pending, setPending] = useState<readonly DeletionEntry[] | null>(null);
  const [deleteMessage, setDeleteMessage] = useState<string | null>(null);
  const deleteAvailable =
    canDelete && !disabled && computer !== null && !archived.isLoading && !archived.error;
  const [deleteWord, setDeleteWord] = useState("");
  const [deleting, setDeleting] = useState<{ done: number; total: number } | null>(null);
  const currentEntries = () => {
    const entries = new Map<ThreadId, DeletionEntry>();
    for (const entry of getSessions()) {
      if (!entries.has(entry.id)) entries.set(entry.id, entry);
    }
    return entries;
  };
  const requestDeletion = () => {
    if (!computer || !deleteAvailable) return;
    const entries = currentEntries();
    setDeleteWord("");
    setDeleteMessage(entries.size === 0 ? gt`There are no sessions to delete.` : null);
    if (entries.size > 0) setPending([...entries.values()]);
  };
  const deleteAll = async () => {
    if (!computer || !pending || !deleteAvailable || deleting || deleteWord.trim() !== confirmWord)
      return;
    // Deleting a parent also deletes its side chats and subagents on the server.
    const latest = currentEntries();
    const reviewed = new Set(pending.map((entry) => entry.id));
    const changed = pending.some((entry) => {
      const current = latest.get(entry.id);
      return (
        !current ||
        entry.worktree !== current.worktree ||
        entry.automaticCleanup !== current.automaticCleanup
      );
    });
    const newChild = [...latest.values()].some(
      (entry) =>
        !reviewed.has(entry.id) && entry.linkedParent !== null && reviewed.has(entry.linkedParent),
    );
    if (changed || newChild) {
      setPending(null);
      setDeleteWord("");
      setDeleteMessage(
        gt`Sessions or cleanup rules changed. Review the list again before deleting.`,
      );
      return;
    }
    const environmentId = computer.environmentId;
    setDeleting({ done: 0, total: pending.length });
    let done = 0;
    let removed = 0;
    try {
      for (const entry of pending) {
        const result = await remove(scopeThreadRef(environmentId, entry.id));
        if (result === "denied") break;
        if (result === "deleted") removed++;
        done++;
        setDeleting({ done, total: pending.length });
      }
    } catch {
      // Connection loss can interrupt the batch. Report the partial result below.
    }
    archived.refresh();
    setDeleting(null);
    setPending(null);
    setDeleteWord("");
    setDeleteMessage(
      removed === pending.length
        ? gt`Sessions deleted.`
        : gt`Some sessions could not be deleted. Try again.`,
    );
  };
  const confirmWord = gt({ context: "word typed to confirm deleting all sessions" })`delete`;

  return (
    <>
      <SettingsBlock id="delete-sessions" title={gt`Permanent deletion`}>
        <SettingsLine
          title={gt`Delete all sessions`}
          description={
            !canDelete
              ? gt`You do not have permission to delete sessions on this computer.`
              : archived.error
                ? gt`Reload the archived session list before deleting.`
                : archived.isLoading
                  ? gt`Wait for archived sessions to load before deleting.`
                  : gt`To delete one session, use its menu. Deleting all includes archived sessions and applies worktree cleanup rules. This cannot be undone.`
          }
          control={
            <PillButton tone="danger" disabled={!deleteAvailable} onClick={requestDeletion}>
              <T>Delete all sessions</T>
            </PillButton>
          }
        />
        <PillButton
          tone="ghost"
          className="mt-2 self-start"
          onClick={() =>
            void navigate({
              to: pacPagePath("settings", "code/worktrees"),
              hash: "storage-worktrees",
              hashScrollIntoView: false,
            })
          }
        >
          <T>Review worktree cleanup rules</T>
        </PillButton>
        {deleteMessage && (
          <p role="status" className="pt-2 text-sm">
            {deleteMessage}
          </p>
        )}
      </SettingsBlock>

      <AlertDialog
        open={pending !== null}
        onOpenChange={(open) => {
          if (!open && !deleting) {
            setPending(null);
            setDeleteWord("");
          }
        }}
      >
        <AlertDialogPopup>
          <div className="min-h-0 overflow-y-auto">
            <AlertDialogHeader>
              <AlertDialogTitle>
                {gt`Delete sessions on ${{ computer: computer?.label ?? "" }} (${{ count: pending?.length ?? 0 }})?`}
              </AlertDialogTitle>
              <AlertDialogDescription>
                <T>
                  This also deletes linked side chats and subagents. Unused worktrees may be removed
                  by your cleanup rules. You cannot undo this.
                </T>
              </AlertDialogDescription>
            </AlertDialogHeader>
            <div className="flex flex-col gap-3 px-6 pb-4">
              {pending && <DeletionList entries={pending} />}
              <label
                id="pac-delete-instruction"
                htmlFor="pac-delete-sessions"
                className="text-sm font-medium"
              >
                {gt`Type ${{ word: confirmWord }} to confirm.`}
              </label>
              <Input
                id="pac-delete-sessions"
                aria-label={gt`Confirmation`}
                aria-describedby="pac-delete-instruction"
                disabled={deleting !== null}
                autoComplete="off"
                value={deleteWord}
                onChange={(event) => setDeleteWord(event.target.value)}
              />
              {deleting ? (
                <p className="pt-2 text-xs text-muted-foreground">
                  {gt`Deleting ${{ done: deleting.done }} of ${{ total: deleting.total }}…`}
                </p>
              ) : null}
            </div>
          </div>
          <AlertDialogFooter>
            <AlertDialogClose disabled={deleting !== null} render={<Button variant="outline" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              variant="destructive"
              disabled={!deleteAvailable || deleting !== null || deleteWord.trim() !== confirmWord}
              onClick={() => void deleteAll()}
            >
              {deleting ? <Spinner size="sm" /> : null}
              <T>Delete all</T>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}

function DeletionList({ entries }: { readonly entries: readonly DeletionEntry[] }) {
  const gt = useGT();
  const [limit, setLimit] = useState(50);
  return (
    <div className="max-h-44 overflow-y-auto rounded-lg border border-foreground/10 px-3">
      <ul aria-label={gt`Sessions to delete`} className="divide-y divide-foreground/10">
        {entries.slice(0, limit).map((entry) => (
          <li key={entry.id} className="py-2 text-sm wrap-anywhere">
            <div className="flex items-baseline justify-between gap-2">
              <bdi>{entry.title}</bdi>
              {entry.archived && (
                <span className="shrink-0 text-xs text-muted-foreground">
                  <T>Archived</T>
                </span>
              )}
            </div>
            {entry.worktree && (
              <p className="text-xs text-muted-foreground">
                {entry.automaticCleanup === null
                  ? gt`Cleanup rule unknown · ${{ path: entry.worktree }}`
                  : entry.automaticCleanup
                    ? gt`Automatic cleanup enabled · ${{ path: entry.worktree }}`
                    : gt`Automatic cleanup off · ${{ path: entry.worktree }}`}
              </p>
            )}
          </li>
        ))}
      </ul>
      {limit < entries.length && (
        <PillButton tone="ghost" onClick={() => setLimit(limit + 50)}>
          <T>Show more</T>
        </PillButton>
      )}
    </div>
  );
}
