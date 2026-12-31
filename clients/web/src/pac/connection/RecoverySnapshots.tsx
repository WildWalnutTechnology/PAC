import type { PacComputerSnapshots } from "@t3tools/pac-bridge";
import { T, useGT, useLocale } from "gt-react";
import { useEffect, useId, useRef, useState } from "react";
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
import { useNowSecond } from "~/hooks/useNowSecond";

import { pacBridge } from "../account/pacAccountStore";

interface RecoverySnapshotProps {
  readonly computerId: string;
  readonly label: string;
  readonly disabled: boolean;
  readonly onSubmitted: () => void;
  readonly onUncertain: () => void;
  readonly onBusyChange: (busy: boolean) => void;
  readonly onClose: () => void;
}

type Snapshot = PacComputerSnapshots["snapshots"][number];
const CONFIRM_FOR_MS = 5 * 60_000;

/** Never carry a selection, confirmation or late reply over to a different target. */
export function RecoverySnapshots(props: RecoverySnapshotProps) {
  return <RestoreDialog key={props.computerId} {...props} />;
}

function RestoreDialog(props: RecoverySnapshotProps) {
  const { computerId, onBusyChange, onClose, onSubmitted, onUncertain } = props;
  const phone = false;
  // A rename invalidates an open confirmation, but must not drop an already-sent operation.
  const [label] = useState(props.label);
  const disabled = props.disabled || label !== props.label;
  const gt = useGT();
  const locale = useLocale();
  const now = useNowSecond();
  const group = useId();
  const cancel = useRef<HTMLButtonElement>(null);
  const mounted = useRef(false);
  const sent = useRef(false);
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState(false);
  const [list, setList] = useState<PacComputerSnapshots | "error" | null>(null);
  const [selected, setSelected] = useState<Snapshot | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [confirmation, setConfirmation] = useState("");
  const [expiresAt] = useState(() => Date.now() + CONFIRM_FOR_MS);
  const [bridge] = useState(pacBridge);
  const request = useRef<{ attempt: number; result: Promise<PacComputerSnapshots> } | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- read the provider's current snapshots only while this dialog is mounted
  useEffect(() => {
    mounted.current = true;
    const read = bridge?.getComputerSnapshots;
    if (read) {
      if (request.current?.attempt !== attempt)
        request.current = { attempt, result: read(computerId) };
      void request.current.result.then(
        (value) => {
          if (mounted.current) setList(value);
        },
        () => {
          if (mounted.current) setList("error");
        },
      );
    }
    return () => {
      mounted.current = false;
    };
  }, [bridge, computerId, attempt]);

  function retryRead() {
    if (list !== "error" || sent.current || bridge !== pacBridge()) return;
    setList(null);
    setAttempt((count) => count + 1);
  }

  function back() {
    if (busy) return;
    if (confirming && !refused) {
      setConfirmation("");
      setConfirming(false);
    } else if (!sent.current || refused) {
      onClose();
    }
  }

  const expired = (snapshot: Snapshot, at: number) =>
    snapshot.expiresAt !== null && snapshot.expiresAt <= at;
  const stale = now >= expiresAt || (selected !== null && expired(selected, now));
  const available =
    typeof bridge?.getComputerSnapshots === "function" &&
    typeof bridge.snapshotAction === "function";
  const status =
    !available || list === "error"
      ? gt`Couldn't load snapshots.`
      : list === null
        ? gt`Reading snapshots…`
        : !list.supported
          ? gt`This computer does not support snapshot restore.`
          : list.snapshots.length === 0
            ? gt`No snapshots yet.`
            : null;
  const blocked = false;
  const ready =
    (!disabled) &&
    !busy &&
    !refused &&
    !stale &&
    !!selected &&
    !selected.restoreBlockedReason &&
    !!label.trim() &&
    confirmation === label;
  const describe = (snapshot: Snapshot) =>
    snapshot.createdAt === null
      ? snapshot.name || snapshot.id
      : new Date(snapshot.createdAt).toLocaleString(locale, {
          dateStyle: "medium",
          timeStyle: "short",
        });
  const submit = async () => {
    if (!ready || sent.current || !selected || !bridge || bridge !== pacBridge()) return;
    if (Date.now() >= expiresAt || expired(selected, Date.now())) return;
    sent.current = true;
    setBusy(true);
    onBusyChange(true);
    let accepted = false;
    try {
      await bridge.snapshotAction(computerId, "restore", selected.id);
      accepted = true;
    } catch (cause) {
      if (String(cause).includes("PAC_RECOVERY_REFUSED")) {
        if (!mounted.current) return;
        setRefused(true);
        setBusy(false);
        onBusyChange(false);
        return;
      }
      // A lost response may follow a successful rollback. Reconcile through status, never resend.
    }
    if (!mounted.current || bridge !== pacBridge()) return;
    onBusyChange(false);
    if (accepted) onSubmitted();
    else onUncertain();
  };

  return (
    <AlertDialog open onOpenChange={(open) => !open && (!sent.current || refused) && onClose()}>
      <AlertDialogPopup
        initialFocus={cancel}
        className="sm:max-w-[25rem]"
        data-pac-phone-entry={(undefined)}
        bottomStickOnMobile={!phone}
      >

        {((
          <AlertDialogHeader className="shrink-0 text-left">
            <AlertDialogTitle>{gt`Restore ${{ computer: label }} from a snapshot?`}</AlertDialogTitle>
            <AlertDialogDescription>
              {selected
                ? gt`The whole computer goes back to ${{ time: describe(selected) }}. Everything changed since then is lost, and the computer restarts.`
                : gt`Restoring replaces all files and restarts the computer. Changes made after the snapshot will be lost.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
        ))}
        <div
          data-snapshot-content={(undefined)}
          className="grid min-h-0 gap-4 overflow-y-auto px-6 pb-6 text-sm"
        >
          {((status ? (
            <p role="status" className="text-pac-muted">
              {status}
            </p>
          ) : list && list !== "error" ? (
            <>
              {((
                <fieldset
                  disabled={busy || disabled || refused || now >= expiresAt}
                  className="grid min-w-0 gap-1"
                >
                  <legend className={("sr-only")}>
                    {(gt`Whole-computer snapshots`)}
                  </legend>
                  {list.snapshots.map((snapshot) => (
                    <label
                      key={snapshot.id}
                      className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg px-3 py-2 hover:bg-pac-fg/5 has-checked:bg-pac-fg/8 has-disabled:cursor-default has-disabled:opacity-55"
                    >
                      <input
                        name={group}
                        type="radio"
                        checked={selected?.id === snapshot.id}
                        disabled={expired(snapshot, now) || Boolean(snapshot.restoreBlockedReason)}
                        onChange={() => {
                          setSelected(snapshot);
                          setConfirmation("");
                        }}
                      />
                      <span className="grid min-w-0 gap-0.5 wrap-anywhere">
                        <span>{describe(snapshot)}</span>
                        <span className="text-xs text-pac-muted">
                          {expired(snapshot, now)
                            ? gt`Expired`
                            : snapshot.auto
                              ? gt`Automatic`
                              : snapshot.createdAt && snapshot.name
                                ? snapshot.name
                                : gt({ context: "snapshot made by hand" })`Manual`}
                        </span>
                        {snapshot.restoreBlockedReason && (
                          <span className="text-xs">{snapshot.restoreBlockedReason}</span>
                        )}
                      </span>

                    </label>
                  ))}
                </fieldset>
              ))}
              {stale ? (
                <p role="alert" className="text-pac-bad-text">
                  <T>This selection has expired. Reopen the snapshot list to check again.</T>
                </p>
              ) : refused || (disabled && !busy) ? (
                <p role="alert">
                  <T>This action is no longer available.</T>
                </p>
              ) : selected && (true) ? (
                <label className="grid gap-2 wrap-anywhere">
                  {gt`Type ${{ computer: label }} to confirm.`}
                  <Input
                    placeholder={(undefined)}
                    autoComplete="off"
                    spellCheck={false}
                    disabled={busy}
                    value={confirmation}
                    onChange={(event) => setConfirmation(event.currentTarget.value)}
                  />
                </label>
              ) : null}
            </>
          ) : null))}
        </div>

        <AlertDialogFooter variant="bare">
          {((
            <AlertDialogClose ref={cancel} disabled={busy} render={<Button variant="outline" />}>
              {(<T>Cancel</T>)}
            </AlertDialogClose>
          ))}
          {(((status === null ? (
            <Button
              data-snapshot-restore={(undefined)}
              variant="destructive-outline"
              disabled={!ready}
              onClick={() => void submit()}
            >
              {busy ? <Spinner size="sm" /> : (null)}
              <T>Restore</T>
            </Button>
          ) : null)))}
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
