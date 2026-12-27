import { appUsage } from "../analytics";
import { usePacWorkspaceId } from "../workspaceScope";
import { part, plural, T, useGT } from "gt-react";
import { useLayoutEffect, useRef, useState } from "react";

import { canCheckForUpdate, installDesktopUpdate } from "~/components/desktopUpdate.logic";
import { Spinner } from "~/components/ui/spinner";
import { formatBytes } from "~/lib/formatBytes";
import { ensureLocalApi } from "~/localApi";
import { useDesktopUpdateState } from "~/state/desktopUpdate";

import { pacAppVersionLabel } from "../appVersion";
import { ThemeLogo } from "../shell/ThemeLogo";
import { restartPacApp } from "../updates/pacAppRestart";
import { pacInstallError, pacOfferChangedText } from "../updates/pacInstall";
import { isPacUpdateBusy, usePacUpdateBusy } from "../updates/updateAllRun";
import { desktopUpdateProgress, progressPercent, secondsLeft } from "../updates/progress.logic";
import { ProgressBar } from "../updates/UpdateProgress";
import type { PacUpdates } from "../updates/updates.logic";
import { useAppUpdateCheck } from "../updates/useAppUpdateCheck";
import { updateSummary } from "./data.logic";
import { PillButton, StatusText } from "./ui";
import { UpdateIcon } from "./UpdateRows";

/** The PAC App on this device: its version, whether a newer one exists, and installing it. */
export function AppUpdateCard({
  updates,
  compact = false,
}: {
  readonly updates: PacUpdates;
  /** One row inside a software update group instead of a standalone card. */
  readonly compact?: boolean;
}) {
  const gt = useGT();
  const environmentId = usePacWorkspaceId();
  const updateState = useDesktopUpdateState();
  const mobile = window.__pacFormFactor !== undefined;
  const update = updateSummary(updateState);
  const busy = usePacUpdateBusy();
  const check = useAppUpdateCheck(updateState, updates.appRequired);
  const offer = check.manual ? null : updates.pacApp;
  const action = offer?.action;
  const installVersion = offer?.action === "install" ? offer.to : null;
  const installable = useRef<string | null>(null);
  // The confirmation may outlive the selected computer, the offer, or this card.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- invalidate pending confirmations when the committed install target changes
  useLayoutEffect(() => {
    installable.current = installVersion;
    return () => {
      installable.current = null;
    };
  }, [installVersion]);
  const [updatePending, setUpdatePending] = useState(false);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const handleUpdate = async () => {
    if (updatePending || check.pending || isPacUpdateBusy()) return;
    setUpdateError(null);
    if (!offer) return check.onClick();
    const bridge = window.desktopBridge;
    const target = offer.to;
    const fallback =
      action === "install" ? gt`Could not install update` : gt`Could not download update`;
    if (!bridge) {
      setUpdateError(fallback);
      return;
    }
    const runUpdate = async () => {
      if (action === "install") {
        const confirmed = await ensureLocalApi().dialogs.confirm(gt`Install update and restart?`);
        if (!confirmed) return;
        if (installable.current !== target || isPacUpdateBusy()) {
          setUpdateError(installable.current !== target ? pacOfferChangedText() : fallback);
          return;
        }
      }
      appUsage(environmentId).action("desktop_update_requested");
      const result =
        action === "install"
          ? await restartPacApp(
              () => installDesktopUpdate(bridge, target),
              () => installable.current === target,
            )
          : await bridge.downloadUpdate();
      const error = pacInstallError(result, target);
      if (!result.accepted || !result.completed || error) setUpdateError(error ?? fallback);
    };
    setUpdatePending(true);
    await runUpdate()
      .catch((error: unknown) => {
        setUpdateError(error instanceof Error && error.message.trim() ? error.message : fallback);
      })
      .finally(() => setUpdatePending(false));
  };
  const status = updateState?.status;
  const progress = desktopUpdateProgress(updateState);
  const downloadPercent = progress ? progressPercent(progress) : null;
  const bytes = status === "downloading" ? updateState?.downloadProgress : undefined;
  const remaining = progress ? secondsLeft(progress) : null;
  const timeLeft =
    remaining === null
      ? null
      : remaining < 60
        ? gt`${plural({ count: remaining }, { other: part`about ${{ count: remaining }} s left` })}`
        : gt`${plural({ count: Math.ceil(remaining / 60) }, { other: part`about ${{ count: Math.ceil(remaining / 60) }} min left` })}`;
  const updateLabel = check.checking
    ? gt`Checking…`
    : status === "downloading"
      ? gt`Downloading…`
      : action === "install"
        ? gt`Install`
        : action === "download"
          ? gt`Download`
          : gt`Check for Updates`;
  const updateFailure =
    updateError ?? (offer ? (status === "error" ? updateState?.message : null) : check.failure);

  return (
    <div
      className={
        compact
          ? "flex flex-wrap items-center gap-x-4 gap-y-3 px-5 py-4"
          : "flex flex-wrap items-center gap-4 rounded-pac-card border border-foreground/10 bg-card px-6 py-6"
      }
    >
      {compact ? (
        <UpdateIcon>
          <ThemeLogo className="h-2.5 w-7 text-foreground" />
        </UpdateIcon>
      ) : (
        <ThemeLogo className="h-5 w-14 shrink-0 text-foreground" />
      )}
      <div
        className={
          compact ? "flex min-w-32 flex-1 flex-col gap-0.5" : "flex min-w-32 flex-1 flex-col gap-1"
        }
      >
        {compact ? (
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <span className="text-sm font-semibold leading-5 text-foreground">{gt`PAC App`}</span>
            <span className="font-mono text-xs leading-4 text-muted-foreground tabular-nums">
              {pacAppVersionLabel(updateState)}
            </span>
          </div>
        ) : (
          <>
            <span className="text-lg font-semibold text-foreground">{"PAC"}</span>
            <span className="text-xs text-muted-foreground">
              {gt`Personal Agent Computer · version ${{ version: pacAppVersionLabel(updateState) }}`}
            </span>
          </>
        )}
      </div>
      {mobile ? (
        updates.appRequired ? (
          <StatusText tone="warn">{gt`Update required`}</StatusText>
        ) : null
      ) : (
        <>
          <StatusText tone={updates.appRequired ? "warn" : update.tone}>
            {downloadPercent !== null
              ? gt`Downloading ${{ version: updateState?.availableVersion ?? "" }} · ${{ percent: Math.floor(downloadPercent) }}%`
              : progress
                ? gt`Downloading…`
                : updates.appRequired && !offer
                  ? check.noOffer
                    ? gt`No available updates found`
                    : gt`Update required`
                  : action === "download"
                    ? gt`Version ${{ version: offer?.to ?? "" }} is available`
                    : action === "install"
                      ? gt`Version ${{ version: offer?.to ?? "" }} is ready to install`
                      : status === "up-to-date"
                        ? gt`Up to date`
                        : update.kind === "manual"
                          ? gt`Updates come from the website`
                          : null}
          </StatusText>
          <PillButton
            disabled={
              busy ||
              updatePending ||
              check.pending ||
              check.checking ||
              (!check.manual && !canCheckForUpdate(updateState))
            }
            onClick={() => void handleUpdate()}
          >
            {updatePending || check.pending || check.checking ? <Spinner aria-hidden /> : null}
            {check.manual ? <T>Download</T> : updateLabel}
          </PillButton>
          {progress ? (
            <div className="flex basis-full flex-col gap-1.5">
              <ProgressBar label={gt`Update download progress`} percent={downloadPercent} />
              {bytes ? (
                <div className="flex items-baseline justify-between gap-3 font-mono text-pac-sm leading-4.5 text-muted-foreground tabular-nums">
                  <span>
                    {bytes.total > 0
                      ? gt`${{ transferred: formatBytes(bytes.transferred) }} of ${{ total: formatBytes(bytes.total) }}`
                      : formatBytes(bytes.transferred)}
                  </span>
                  <span>
                    {bytes.bytesPerSecond > 0
                      ? gt`${{ speed: formatBytes(bytes.bytesPerSecond) }}/s`
                      : null}
                    {timeLeft ? ` · ${timeLeft}` : null}
                  </span>
                </div>
              ) : null}
            </div>
          ) : null}
          {updateFailure ? (
            <p role="alert" className="basis-full text-sm text-destructive">
              {updateFailure}
            </p>
          ) : null}
        </>
      )}
    </div>
  );
}
