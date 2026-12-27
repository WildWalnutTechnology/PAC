import { trackScopedSubmission } from "../submissionAnalytics";
import { usePacWorkspaceId } from "../workspaceScope";
import type {
  PacComputerSnapshots,
  PacSnapshotSchedule,
  PacSnapshotScheduleKind,
} from "@t3tools/pac-bridge";
import { T, useGT, useLocale } from "gt-react";
import { HardDriveIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useState, useSyncExternalStore } from "react";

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
import { Spinner } from "~/components/ui/spinner";

import { pacBridge } from "../account/pacAccountStore";
import { localMinuteToUtc, SNAPSHOT_LOCAL_MINUTE } from "./snapshots.logic";
import {
  InlineError,
  PacSelect,
  PillButton,
  SettingsBlock,
  SettingsLine,
  SettingsNote,
} from "./ui";

// One shared read per computer, so the page and its dialogs see the same list.
const cache = new Map<string, { value: PacComputerSnapshots | null; error: unknown }>();
const listeners = new Map<() => void, string>();
const emit = () => {
  for (const listener of listeners.keys()) listener();
};
function load(computerId: string) {
  const loading = { value: null, error: null };
  cache.set(computerId, loading);
  emit();
  pacBridge()
    ?.getComputerSnapshots(computerId)
    .then(
      (value) => {
        if (cache.get(computerId) !== loading) return;
        cache.set(computerId, { value, error: null });
        emit();
      },
      (error: unknown) => {
        if (cache.get(computerId) !== loading) return;
        cache.set(computerId, { value: null, error });
        emit();
      },
    );
}
function useSnapshots(computerId: string) {
  return useSyncExternalStore(
    (listener) => {
      listeners.set(listener, computerId);
      if (!cache.has(computerId)) load(computerId);
      return () => {
        listeners.delete(listener);
        // Keep one read across resubscriptions, but reopen with fresh eligibility after reinstall.
        queueMicrotask(() => {
          if (![...listeners.values()].includes(computerId)) cache.delete(computerId);
        });
      };
    },
    () => cache.get(computerId) ?? null,
  );
}

interface SnapshotTarget {
  readonly computerId: string;
  readonly computerName: string;
}

/** Hosted snapshots restore the whole computer, independently of downloadable home folders. */
export function SnapshotsBlock(props: SnapshotTarget) {
  const gt = useGT();
  const entry = useSnapshots(props.computerId);
  const data = entry?.value ?? null;
  const title = gt`Whole-computer snapshots`;

  if (data === null && !entry?.error) {
    return (
      <SettingsBlock title={title}>
        <SettingsLine title={gt`Reading snapshots…`} control={<Spinner size="sm" />} />
      </SettingsBlock>
    );
  }
  if (data === null) {
    return (
      <SettingsBlock title={title}>
        <SettingsLine
          title={gt`Couldn't load snapshots.`}
          control={
            <PillButton
              disabled={!pacBridge()}
              onClick={() => load(props.computerId)}
            >{gt`Retry`}</PillButton>
          }
        />
      </SettingsBlock>
    );
  }
  if (!data.supported) {
    return data.reason ? (
      <SettingsBlock title={title}>
        <SettingsNote>{data.reason}</SettingsNote>
      </SettingsBlock>
    ) : null;
  }
  return <SnapshotList key={props.computerId} {...props} data={data} title={title} />;
}

function SnapshotList(
  props: SnapshotTarget & { readonly data: PacComputerSnapshots; readonly title: string },
) {
  const gt = useGT();
  const locale = useLocale();
  const dateTime = (at: number) =>
    new Date(at).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" });
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [pending, setPending] = useState<{
    action: "delete" | "restore";
    id: string;
    label: string;
  } | null>(null);
  const { data, title } = props;
  const target = pending && data.snapshots.find((snapshot) => snapshot.id === pending.id);
  const restoreBlocked =
    pending?.action === "restore" && (!target || !!target.restoreBlockedReason);
  const environmentId = usePacWorkspaceId();
  const bridge = pacBridge();
  const act = async (
    key: "create" | "schedule" | "restore" | "delete",
    run: () => Promise<PacComputerSnapshots | PacSnapshotSchedule>,
  ) => {
    setBusy(key);
    setError(null);
    const original = cache.get(props.computerId);
    let ok = true;
    try {
      const operation =
        key === "restore" ? "snapshot_restore_request" : (`snapshot_${key}` as const);
      const result = await trackScopedSubmission(environmentId, operation, run);
      if (cache.get(props.computerId) === original) {
        const value = "snapshots" in result ? result : { ...data, schedule: result };
        cache.set(props.computerId, { value, error: null });
        emit();
      }
    } catch (cause) {
      if (key === "restore") {
        // A missing acknowledgement is not permission to send another rollback.
        setPending(null);
        setError(
          String(cause).includes("PAC_RECOVERY_REFUSED")
            ? gt`This action is no longer available.`
            : gt`No confirmation yet. Check the log before repeating this action.`,
        );
      } else setError(cause);
      ok = false;
    }
    setBusy(null);
    return ok;
  };
  const full = data.keep > 0 && data.snapshots.length >= data.keep;
  const snapshotLabel = (snapshot: PacComputerSnapshots["snapshots"][number]) =>
    snapshot.createdAt === null ? snapshot.name || snapshot.id : dateTime(snapshot.createdAt);
  const scheduleLabel = (kind: PacSnapshotScheduleKind) => {
    const time = new Date(2000, 0, 1, 0, SNAPSHOT_LOCAL_MINUTE).toLocaleTimeString(locale, {
      hour: "2-digit",
      minute: "2-digit",
    });
    return kind === "off"
      ? gt({ context: "automatic snapshots" })`Off`
      : kind === "daily"
        ? gt`Daily ${{ time }}`
        : gt`Weekly ${{ time }}`;
  };

  return (
    <SettingsBlock
      title={title}
      action={
        <PillButton
          tone="ghost"
          disabled={bridge === null || busy !== null || full}
          title={full ? gt`Delete a snapshot first to make room.` : undefined}
          onClick={() =>
            void act("create", () => bridge!.snapshotAction(props.computerId, "create", null))
          }
        >
          {busy === "create" ? <Spinner size="sm" /> : <PlusIcon />}
          <T>Create now</T>
        </PillButton>
      }
    >
      {full ? <SettingsNote>{gt`Delete a snapshot first to make room.`}</SettingsNote> : null}
      <SettingsLine
        title={gt`Automatic snapshots`}
        description={
          data.schedule.lastError
            ? gt`Last automatic snapshot failed: ${{ reason: data.schedule.lastError }}`
            : data.schedule.nextAt !== null
              ? gt`Saves the whole computer on a schedule. Next: ${{ time: dateTime(data.schedule.nextAt) }}.`
              : gt`Saves the whole computer on a schedule; restore any time.`
        }
        control={
          <PacSelect
            label={gt`Automatic snapshots`}
            value={data.schedule.schedule}
            disabled={bridge === null || busy !== null}
            options={(["off", "daily", "weekly"] as const).map((value) => ({
              value,
              label: scheduleLabel(value),
            }))}
            onChange={(schedule) =>
              void act("schedule", () =>
                bridge!.setSnapshotSchedule(
                  props.computerId,
                  schedule,
                  localMinuteToUtc(SNAPSHOT_LOCAL_MINUTE, new Date().getTimezoneOffset()),
                ),
              )
            }
          />
        }
      />
      {data.snapshots.map((snapshot) => (
        <SettingsLine
          key={snapshot.id}
          leading={<HardDriveIcon className="size-4 shrink-0 text-muted-foreground" />}
          title={snapshotLabel(snapshot)}
          description={[
            snapshot.auto ? gt`Automatic` : gt({ context: "snapshot made by hand" })`Manual`,
            snapshot.auto || !snapshot.name ? null : snapshot.name,
            snapshot.expiresAt === null
              ? null
              : gt`kept until ${{ date: dateTime(snapshot.expiresAt) }}`,
            snapshot.restoreBlockedReason,
          ]
            .filter(Boolean)
            .join(" · ")}
          control={
            <>
              <PillButton
                tone="ghost"
                aria-label={gt`Delete snapshot ${{ name: snapshotLabel(snapshot) }}`}
                disabled={bridge === null || busy !== null}
                onClick={() => {
                  setError(null);
                  setPending({ action: "delete", id: snapshot.id, label: snapshotLabel(snapshot) });
                }}
              >
                <Trash2Icon />
              </PillButton>
              <PillButton
                tone="ghost"
                aria-label={gt`Restore snapshot ${{ name: snapshotLabel(snapshot) }}`}
                disabled={bridge === null || busy !== null || !!snapshot.restoreBlockedReason}
                onClick={() => {
                  setError(null);
                  setPending({
                    action: "restore",
                    id: snapshot.id,
                    label: snapshotLabel(snapshot),
                  });
                }}
              >
                <T>Restore</T>
              </PillButton>
            </>
          }
        />
      ))}
      {data.snapshots.length === 0 ? (
        <SettingsNote>
          <T>No snapshots yet.</T>
        </SettingsNote>
      ) : null}
      {!pending ? <InlineError error={error} /> : null}
      <AlertDialog
        open={pending !== null}
        onOpenChange={(open) => {
          if (!open && busy === null) {
            setError(null);
            setPending(null);
          }
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {pending?.action === "delete"
                ? gt`Delete a snapshot of ${{ computer: props.computerName }}?`
                : gt`Restore ${{ computer: props.computerName }} from a snapshot?`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {pending?.action === "delete"
                ? gt`Snapshot “${{ name: pending.label }}” will be permanently deleted. Current files stay on the computer.`
                : pending
                  ? gt`The whole computer goes back to ${{ time: pending.label }}. Everything changed since then is lost, and the computer restarts.`
                  : null}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="px-6">
            {restoreBlocked && (
              <InlineError
                error={target?.restoreBlockedReason || gt`This action is no longer available.`}
              />
            )}
            <InlineError error={error} />
          </div>
          <AlertDialogFooter>
            <AlertDialogClose disabled={busy !== null} render={<Button variant="outline" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              variant="destructive"
              disabled={busy !== null || pending === null || bridge === null || restoreBlocked}
              onClick={() => {
                if (!bridge || !pending || busy !== null || restoreBlocked) return;
                void act(pending.action, () =>
                  bridge.snapshotAction(props.computerId, pending.action, pending.id),
                ).then((done) => done && setPending(null));
              }}
            >
              {busy !== null ? <Spinner size="sm" /> : null}
              {pending?.action === "delete" ? <T>Delete snapshot</T> : <T>Restore</T>}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </SettingsBlock>
  );
}
