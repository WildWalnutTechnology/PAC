import type { PacProgress } from "@t3tools/pac-contracts";
import { part, plural, T, useGT, useMessages } from "gt-react";
import {
  AlertTriangleIcon,
  AppWindowIcon,
  CheckCircle2Icon,
  CircleDashedIcon,
  CloudIcon,
  LaptopIcon,
  XCircleIcon,
} from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { getClientSettings } from "~/hooks/useSettings";
import { addWorkspaceToast } from "../workspace/workspaceToast";
import { showPacSystemNotification, systemAllowed } from "../settings/notificationPrefs";
import { announceUpdates } from "./updateNotices";

import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Spinner } from "~/components/ui/spinner";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";
import { useDesktopUpdateState } from "~/state/desktopUpdate";

import { PacMorphIcon } from "../PacMorphIcon";
import {
  dismissSystemUpdateFailure,
  UPDATE_REQUESTED,
  type SystemUpdatePhase,
} from "../settings/systemUpdate";
import {
  systemUpdateConfirmedText,
  systemUpdateFailureText,
  systemUpdatePendingText,
  systemUpdateReconnectText,
  systemUpdateTimeoutText,
} from "./systemUpdateCopy";
import { progressPercent, type UpdateProgressView } from "./progress.logic";
import { usePacAppRestarting } from "./pacAppRestart";
import {
  approvePacAppUpdate,
  clearPacUpdateRun,
  runPacUpdates,
  usePacUpdateBusy,
} from "./updateAllRun";
import { UpdateProgress } from "./UpdateProgress";
import {
  pacUpdateStatus,
  runKinds,
  type PacAppApproval,
  type PacAppRequired,
  type PacUpdateKind,
  type PacUpdateRun,
  type PacUpdateStep,
  type PacUpdates,
} from "./updates.logic";
import { useAppUpdateCheck } from "./useAppUpdateCheck";
import { usePacUpdates } from "./usePacUpdates";

/**
 * The rail's update notice: shown while the cloud system, this App or installed apps have a newer
 * version, it says how many and opens a list of them with one button that updates everything.
 */
export function PacUpdatesRail({ noticesOnly = false }: { noticesOnly?: boolean }) {
  const gt = useGT();
  const {
    updates,
    computerLabel,
    source,
    phase,
    run,
    connected,
    liveSystemProgress,
    liveDesktopProgress,
    liveAppProgress,
    appStatusPending,
    checkingCatalog,
    catalogAvailable,
    reload,
    environmentId,
  } = usePacUpdates(true);
  const resolve = useMessages();
  const [openFor, setOpenFor] = useState<string | null>(null);
  const activeRun = run !== null && !run.finished;
  const liveAppEntries = Object.entries(liveAppProgress);
  const status = pacUpdateStatus(
    phase,
    run,
    !!liveDesktopProgress || liveAppEntries.length > 0,
    appStatusPending,
  );
  const running = status === "running";
  const failed = status === "failed";
  const pending = status === "pending";
  const needsApproval = status === "approval";
  const requiredOnly = updates.count === 0 && updates.appRequired !== null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- delivers new software offers to OS and in-app notification surfaces.
  useEffect(() => {
    if (
      !environmentId ||
      !connected ||
      (status !== "available" && status !== "done") ||
      openFor === source.key
    )
      return;
    if (!systemAllowed(environmentId, "software-update")) return;
    const offers = { system: updates.system, apps: catalogAvailable ? updates.apps : [] };
    announceUpdates(source.key, offers, (versions) => {
      const title = gt`Updates available`;
      const description = [computerLabel, ...versions].filter(Boolean).join(" · ");
      const open = () => {
        if (run?.finished) clearPacUpdateRun(source.key);
        setOpenFor(source.key);
      };
      if (
        (document.hidden || !document.hasFocus()) &&
        showPacSystemNotification(
          { environmentId, event: "software-update" },
          title,
          description,
          open,
        )
      )
        return true;
      if (document.hidden || !getClientSettings().inAppNotificationsEnabled) return false;
      addWorkspaceToast({ title, description, actionProps: { children: gt`View`, onClick: open } });
      return true;
    });
  }, [
    environmentId,
    connected,
    catalogAvailable,
    status,
    openFor,
    source.key,
    updates,
    gt,
    computerLabel,
    run,
  ]);
  // The download in flight, so the rail shows how far it is without opening the dialog.
  const activeStep = activeRun
    ? run.kinds.map((kind) => run.steps[kind]).find((step) => step?.state === "running")
    : undefined;
  const passiveProgress = liveSystemProgress ?? liveAppEntries[0]?.[1] ?? liveDesktopProgress;
  const progress =
    activeRun && run.steps.pacApp?.state === "running" && liveDesktopProgress
      ? liveDesktopProgress
      : (activeStep?.progress ?? passiveProgress);
  const runningPercent = progress ? progressPercent(progress) : null;
  if (updates.count === 0 && !requiredOnly && status === "available" && openFor !== source.key)
    return null;

  const label = running
    ? gt`Updating…`
    : status === "ready"
      ? gt`Update ready to restart`
      : pending
        ? systemUpdatePendingText(resolve)
        : failed
          ? gt`Update failed`
          : needsApproval
            ? gt`Approval needed`
            : run !== null
              ? gt`Updated`
              : requiredOnly
                ? gt`Update required`
                : gt`${plural({ count: updates.count }, { one: part`${{ count: updates.count }} update`, other: part`${{ count: updates.count }} updates` })}`;
  const statusLabel = runningPercent === null ? label : `${label} ${Math.floor(runningPercent)}%`;
  const icon = running
    ? "loader-circle"
    : failed || pending || needsApproval || requiredOnly
      ? "circle-alert"
      : run
        ? "check"
        : "circle-arrow-up";

  const updateAll = () =>
    void runPacUpdates({ source, updates, bridge: window.desktopBridge, onChanged: reload });
  const approveApp = (approval: PacAppApproval) =>
    void approvePacAppUpdate({ source, approval, onChanged: reload });

  return (
    <>
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              aria-label={statusLabel}
              aria-haspopup="dialog"
              hidden={noticesOnly}
              data-pac-updates=""
              onClick={() => {
                if (!running) reload();
                setOpenFor(source.key);
              }}
              className={cn(
                "relative mt-2 grid size-11 shrink-0 place-items-center self-center rounded-lg text-pac-action outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus motion-reduce:transition-none",
                failed
                  ? "bg-pac-bad/12 hover:bg-pac-bad/20"
                  : needsApproval || requiredOnly
                    ? "bg-pac-warn/14 text-pac-warn-text hover:bg-pac-warn/22"
                    : "bg-pac-action/14 hover:bg-pac-action/22",
              )}
            />
          }
        >
          <PacMorphIcon
            name={icon}
            size={24}
            className={running ? "motion-safe:animate-spin" : undefined}
          />
          {running && runningPercent !== null ? (
            <span
              aria-hidden
              className="absolute -bottom-1 rounded-sm bg-sidebar px-1 font-mono text-3xs leading-4 tabular-nums text-foreground"
            >
              {Math.floor(runningPercent)}%
            </span>
          ) : null}
          {!running && run === null && updates.count > 0 ? (
            <span
              aria-hidden
              className="absolute -right-1 -top-1 grid min-w-4 place-items-center rounded-full bg-pac-bad px-1 text-3xs font-semibold leading-4 text-white tabular-nums"
            >
              {updates.count}
            </span>
          ) : null}
        </TooltipTrigger>
        <TooltipPopup side="right">{statusLabel}</TooltipPopup>
      </Tooltip>
      <PacUpdatesDialog
        open={openFor === source.key}
        onOpenChange={(next) => {
          setOpenFor(next ? source.key : null);
          if (!next) {
            clearPacUpdateRun(source.key);
            if (failed) dismissSystemUpdateFailure(source.key);
          }
        }}
        updates={updates}
        computerLabel={computerLabel}
        run={run}
        systemPhase={phase}
        connected={connected}
        liveAppProgress={liveAppProgress}
        appStatusPending={appStatusPending}
        catalogUnavailable={computerLabel !== null && !catalogAvailable}
        checkingCatalog={checkingCatalog}
        liveDesktopProgress={liveDesktopProgress}
        onUpdateAll={updateAll}
        onApproveApp={approveApp}
      />
    </>
  );
}

/** A minimum version is a reason to check, not yet an installable update. */
function RequiredAppAction({
  primary,
  required,
}: {
  readonly primary: boolean;
  readonly required: PacAppRequired;
}) {
  const gt = useGT();
  const busy = usePacUpdateBusy();
  const { manual, checking, pending, failure, noOffer, onClick } = useAppUpdateCheck(
    useDesktopUpdateState(),
    required,
  );
  return (
    <>
      {failure ? (
        <p role="alert" className="order-first w-full text-sm wrap-anywhere text-pac-bad-text">
          {failure}
        </p>
      ) : noOffer ? (
        <p
          role="status"
          className="order-first w-full text-sm text-muted-foreground"
        >{gt`No available updates found`}</p>
      ) : null}
      <Button
        variant={primary ? "default" : "outline"}
        disabled={busy || pending || checking}
        onClick={onClick}
      >
        {pending || checking ? <Spinner aria-hidden className="size-4" /> : null}
        {checking ? gt`Checking…` : manual ? <T>Download PAC</T> : gt`Check for Updates`}
      </Button>
    </>
  );
}

/** The list of what will be updated, and its progress once the run has started. */
export function PacUpdatesDialog(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly updates: PacUpdates;
  readonly computerLabel: string | null;
  readonly run: PacUpdateRun | null;
  readonly systemPhase: SystemUpdatePhase;
  readonly connected: boolean;
  readonly liveDesktopProgress: UpdateProgressView | null;
  readonly liveAppProgress?: Readonly<Record<string, PacProgress>>;
  readonly appStatusPending?: boolean;
  readonly catalogUnavailable?: boolean;
  readonly checkingCatalog?: boolean;
  readonly onUpdateAll: () => void;
  readonly onApproveApp?: (approval: PacAppApproval) => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const { updates, run, systemPhase } = props;
  const restarting = usePacAppRestarting();
  const liveSystem =
    systemPhase.kind === "waiting"
      ? systemPhase.progress
      : systemPhase.kind === "starting"
        ? UPDATE_REQUESTED
        : null;
  const liveAppEntries = Object.entries(props.liveAppProgress ?? {});
  const status = pacUpdateStatus(
    systemPhase,
    run,
    !!props.liveDesktopProgress || liveAppEntries.length > 0,
    props.appStatusPending,
  );
  const ready = status === "ready";
  const running = status === "running";
  const failed = status === "failed";
  const unconfirmed = status === "pending";
  const needsApproval = status === "approval";
  const kinds: PacUpdateKind[] = run !== null ? [...run.kinds] : [];
  if (run === null) {
    if (updates.system || liveSystem !== null || failed || systemPhase.kind === "timeout")
      kinds.push("system");
    if (updates.apps.length > 0 || liveAppEntries.length > 0 || props.appStatusPending)
      kinds.push("apps");
    if (updates.pacApp || props.liveDesktopProgress) kinds.push("pacApp");
  } else if (
    !kinds.includes("system") &&
    (systemPhase.kind === "notInstalled" || systemPhase.kind === "failed")
  ) {
    // ACO can fail on its own while only apps update. Closing dismisses it, so name it first.
    kinds.unshift("system");
  }
  const restartsApp = kinds.includes("pacApp");
  const canRun = runKinds(updates).length > 0;
  const needsApp = !updates.pacApp && updates.appRequired;

  const row = (kind: PacUpdateKind): ReactNode => {
    const runStep = run?.steps[kind] ?? null;
    if (kind === "system") {
      const target = systemPhase.kind === "waiting" ? systemPhase.target : updates.system?.to;
      const reconnecting = systemPhase.kind === "waiting" && systemPhase.reconnecting;
      const confirmed = systemPhase.kind === "waiting" && systemPhase.confirmed;
      const passiveStep: PacUpdateStep | null =
        liveSystem !== null
          ? {
              state: "running",
              detail: confirmed
                ? systemUpdateConfirmedText(resolve)
                : reconnecting
                  ? systemUpdateReconnectText(resolve)
                  : ready
                    ? gt`ACO ${{ version: target ?? "" }} is downloaded and will restart once the computer is idle. Click Update all to restart now.`
                    : systemPhase.kind === "waiting" && systemPhase.scheduled
                      ? gt`The ACO Update Service starts the update within about 5 minutes.`
                      : gt`Updating to ${{ version: target ?? "" }} in the background…`,
              progress: confirmed ? null : liveSystem,
            }
          : systemPhase.kind === "notInstalled"
            ? {
                state: "failed",
                detail: systemUpdateFailureText(systemPhase.error, systemPhase.target, resolve),
              }
            : systemPhase.kind === "timeout"
              ? { state: "unconfirmed", detail: systemUpdateTimeoutText(resolve) }
              : systemPhase.kind === "failed" && !runStep
                ? {
                    state: "failed",
                    detail:
                      systemPhase.error instanceof Error
                        ? systemPhase.error.message
                        : gt`Update failed`,
                  }
                : null;
      return (
        <UpdateRow
          key={kind}
          icon={<CloudIcon />}
          title={gt`Cloud system`}
          subtitle={props.computerLabel ? gt`ACO on ${{ computer: props.computerLabel }}` : "ACO"}
          versions={
            updates.system
              ? `${updates.system.from ?? "?"} → ${updates.system.to}`
              : target
                ? `→ ${target}`
                : null
          }
          note={gt`The runtime restarts; running sessions stop for a minute or two.`}
          step={passiveStep ?? runStep}
        />
      );
    }
    if (kind === "pacApp") {
      const downloading: PacUpdateStep | null = props.liveDesktopProgress
        ? {
            state: "running",
            detail: gt`Downloading…`,
            progress: props.liveDesktopProgress,
          }
        : null;
      return (
        <UpdateRow
          key={kind}
          icon={<LaptopIcon />}
          title={gt`PAC`}
          subtitle={gt`This device`}
          versions={updates.pacApp ? `${updates.pacApp.from} → ${updates.pacApp.to}` : null}
          note={gt`Installs last and restarts the App.`}
          step={downloading ?? runStep}
        />
      );
    }
    const firstLiveApp = liveAppEntries[0];
    const passiveAppStep: PacUpdateStep | null = props.appStatusPending
      ? { state: "unconfirmed", detail: systemUpdateTimeoutText(resolve) }
      : runStep === null && firstLiveApp !== undefined
        ? {
            state: "running",
            detail: gt`Updating ${{ app: updates.apps.find((a) => a.id === firstLiveApp[0])?.title ?? firstLiveApp[0] }}…`,
            progress: firstLiveApp[1],
          }
        : null;
    return (
      <UpdateRow
        key={kind}
        icon={<AppWindowIcon />}
        title={gt`Apps`}
        subtitle={
          updates.apps.length > 0
            ? gt`${plural({ count: updates.apps.length }, { one: part`${{ count: updates.apps.length }} app has a new version`, other: part`${{ count: updates.apps.length }} apps have a new version` })}`
            : props.appStatusPending
              ? systemUpdatePendingText(resolve)
              : gt`Updating in the background`
        }
        versions={null}
        note={
          updates.apps.length > 0 ? (
            <ul className="flex flex-col gap-0.5">
              {updates.apps.map((app) => (
                <li key={app.id} className="flex justify-between gap-3">
                  <span className="truncate">{app.title}</span>
                  <span className="shrink-0 font-mono">
                    {app.from ?? "?"} → {app.to}
                  </span>
                </li>
              ))}
            </ul>
          ) : null
        }
        step={runStep ?? passiveAppStep}
        approving={running || restarting}
        onApproveApp={props.onApproveApp}
      />
    );
  };

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            {running
              ? gt`Updating…`
              : unconfirmed
                ? systemUpdatePendingText(resolve)
                : failed
                  ? gt`Update failed`
                  : ready
                    ? gt`Update ready to restart`
                    : run === null
                      ? needsApp && !canRun
                        ? gt`Update required`
                        : gt`Updates available`
                      : needsApproval
                        ? gt`Approval needed`
                        : gt`Update finished`}
          </DialogTitle>
          <DialogDescription>
            {running ? (
              <T>
                You can close this window; the update keeps going and the left bar shows its
                progress.
              </T>
            ) : run === null && canRun ? (
              <T>
                Update everything in one go: the cloud system first, then the apps, then this App.
              </T>
            ) : null}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-2">
            {updates.appRequired ? (
              <div
                role="status"
                className="flex gap-2.5 rounded-md border border-pac-warn/30 bg-pac-warn/8 px-3 py-2.5 text-xs text-pac-warn-text"
              >
                <AlertTriangleIcon aria-hidden className="mt-px size-4 shrink-0" />
                <p>
                  {gt`This cloud computer requires PAC ${{ minimum: updates.appRequired.minimum }} or later. You’re using ${{ current: updates.appRequired.current }}.`}
                </p>
              </div>
            ) : null}
            {props.catalogUnavailable &&
            !running &&
            !run &&
            !props.appStatusPending &&
            !updates.appRequired ? (
              <p role="status" className="text-sm text-muted-foreground">
                {gt`Apps`} ·{" "}
                {props.checkingCatalog ? gt`Checking…` : gt`No update information available.`}
              </p>
            ) : null}
            {kinds.length > 0 ? (
              kinds.map(row)
            ) : updates.appRequired || props.catalogUnavailable ? null : (
              <p className="text-sm text-muted-foreground">
                <T>Everything is up to date.</T>
              </p>
            )}
          </div>
        </DialogPanel>
        <DialogFooter>
          {run === null ? (
            <>
              <Button variant="outline" onClick={() => props.onOpenChange(false)}>
                {running ? gt`Close` : gt`Later`}
              </Button>
              {needsApp && !running ? (
                window.__pacFormFactor !== undefined ? (
                  <p role="status" className="order-first w-full text-sm text-muted-foreground">
                    {gt`To update PAC on this device, use the same channel you installed it from.`}
                  </p>
                ) : (
                  <RequiredAppAction key={needsApp.minimum} required={needsApp} primary={!canRun} />
                )
              ) : null}
              {canRun || running ? (
                <Button
                  disabled={
                    !canRun ||
                    !!props.appStatusPending ||
                    !!props.checkingCatalog ||
                    restarting ||
                    running ||
                    (!props.connected && (updates.system !== null || updates.apps.length > 0))
                  }
                  onClick={props.onUpdateAll}
                >
                  {running ? <Spinner className="size-4" /> : null}
                  {running
                    ? gt`Updating…`
                    : restartsApp
                      ? gt`Update all and restart`
                      : gt`Update all`}
                </Button>
              ) : null}
            </>
          ) : (
            <Button disabled={running} onClick={() => props.onOpenChange(false)}>
              {running ? <Spinner className="size-4" /> : null}
              {running ? gt`Updating…` : gt`Done`}
            </Button>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function UpdateRow(props: {
  readonly icon: ReactNode;
  readonly title: string;
  readonly subtitle: string;
  readonly versions: string | null;
  readonly note: ReactNode;
  readonly step: PacUpdateStep | null;
  readonly approving?: boolean;
  readonly onApproveApp?: ((approval: PacAppApproval) => void) | undefined;
}) {
  const { step } = props;
  return (
    <div className="flex gap-3 rounded-pac-card border border-foreground/8 px-3.5 py-3">
      <span className="mt-0.5 shrink-0 text-muted-foreground [&>svg]:size-4.5">{props.icon}</span>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex items-baseline justify-between gap-3">
          <span className="text-sm font-medium text-foreground">{props.title}</span>
          {props.versions ? (
            <span className="shrink-0 font-mono text-xs text-muted-foreground">
              {props.versions}
            </span>
          ) : null}
        </div>
        <span className="text-xs text-muted-foreground">{props.subtitle}</span>
        {step === null || step.state === "queued" ? (
          props.note ? (
            <div className="text-xs text-muted-foreground">{props.note}</div>
          ) : null
        ) : (
          <>
            <p
              className={cn(
                "whitespace-pre-line text-xs",
                step.state === "failed"
                  ? "text-pac-bad-text"
                  : step.state === "approval"
                    ? "text-pac-warn-text"
                    : "text-muted-foreground",
              )}
            >
              {step.detail}
            </p>
            {step.state === "running" && step.progress ? (
              <UpdateProgress progress={step.progress} className="mt-1" />
            ) : null}
            {step.approvals && step.approvals.length > 0 ? (
              <div className="mt-1.5 flex flex-col gap-2">
                {step.approvals.map((item) => (
                  <div
                    key={item.id}
                    className="flex flex-col gap-2 rounded-md border border-pac-warn/30 bg-pac-warn/8 px-3 py-2.5"
                  >
                    <div className="flex flex-col gap-0.5">
                      <span className="text-xs font-medium text-foreground">{item.title}</span>
                      <p className="whitespace-pre-line text-xs text-muted-foreground">
                        {item.message}
                      </p>
                    </div>
                    {props.onApproveApp ? (
                      <div className="flex justify-end">
                        <Button
                          size="xs"
                          disabled={props.approving}
                          onClick={() => props.onApproveApp?.(item)}
                        >
                          <T>Approve and update</T>
                        </Button>
                      </div>
                    ) : null}
                  </div>
                ))}
              </div>
            ) : null}
          </>
        )}
      </div>
      {step !== null ? <StepIcon state={step.state} /> : null}
    </div>
  );
}

function StepIcon(props: { readonly state: PacUpdateStep["state"] }) {
  const gt = useGT();
  switch (props.state) {
    case "queued":
      return (
        <CircleDashedIcon
          aria-label={gt`Waiting`}
          className="mt-0.5 size-4 shrink-0 text-muted-foreground"
        />
      );
    case "running":
      return <Spinner className="mt-0.5 size-4 shrink-0" />;
    case "unconfirmed":
      return (
        <CircleDashedIcon
          aria-label={gt`Waiting`}
          className="mt-0.5 size-4 shrink-0 text-pac-warn-text"
        />
      );
    case "approval":
      return (
        <AlertTriangleIcon
          aria-label={gt`Approval needed`}
          className="mt-0.5 size-4 shrink-0 text-pac-warn-text"
        />
      );
    case "done":
      return (
        <CheckCircle2Icon aria-label={gt`Done`} className="mt-0.5 size-4 shrink-0 text-pac-ok" />
      );
    case "failed":
      return (
        <XCircleIcon aria-label={gt`Failed`} className="mt-0.5 size-4 shrink-0 text-pac-bad-text" />
      );
  }
}
