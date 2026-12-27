import { isPhoneGate } from "../account/PhoneGate";
import type {
  PacComputerChecks,
  PacComputerPowerAction,
  PacComputerStatus,
  PacConnectionMode,
  PacConnectionState,
  PacNodeLogEntry,
  PacRouteInfo,
  PacSoftAction,
  PacTerminalMode,
} from "@t3tools/pac-bridge";
import { T, useGT, useMessages, useLocale } from "gt-react";
import {
  CableIcon,
  ChevronDownIcon,
  CopyIcon,
  EllipsisIcon,
  HistoryIcon,
  LifeBuoyIcon,
  PanelsTopLeftIcon,
  PowerIcon,
  PowerOffIcon,
  RotateCcwIcon,
  ServerCogIcon,
  SquareTerminalIcon,
} from "lucide-react";
import { type ReactNode, useState } from "react";
import { randomUUID } from "~/lib/utils";
import { useNowSecond } from "~/hooks/useNowSecond";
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
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuTrigger,
  MenuPopup,
  MenuItem,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
} from "~/components/ui/menu";
import { pacBridge } from "../account/pacAccountStore";
import { UpdateProgress } from "../updates/UpdateProgress";
import { systemUpdateFailureText } from "../updates/systemUpdateCopy";
import { ComputerStatusCard } from "./ComputerStatusCard";
import { LocalDiagnosis } from "./LocalDiagnosis";
import { RecoverySnapshots } from "./RecoverySnapshots";
import { RecoveryActivity, operationNote } from "./RecoveryActivity";
import { useComputerStatus, describeRecoveryError as describeError } from "./useComputerStatus";
import { type RecoveryContext, recoveryLogText } from "./recoveryReport";
import { isSoft, recoveryLocked, type RecoveryAction } from "./recoveryOperation.logic";
import { useConnectionLog } from "./PacConnectionLog";
import {
  DESTRUCTIVE_POWER_ACTIONS,
  diagnoseDisconnect,
  recommendRecovery,
  STALE_READING_MS,
} from "./disconnectDiagnosis.logic";

type Command = PacComputerPowerAction | PacSoftAction;
type Control = RecoveryAction | "restart-app";

function startRecoveryCommand(action: Command, sawTransition: boolean) {
  return { id: randomUUID(), action, startedAt: Date.now(), local: true, sawTransition };
}

const actionIcons = {
  "restart-app": PanelsTopLeftIcon,
  start: PowerIcon,
  shutdown: PowerIcon,
  restart: RotateCcwIcon,
  stop: PowerOffIcon,
  rescue: LifeBuoyIcon,
  "restart-runtime": ServerCogIcon,
  "reset-network": CableIcon,
  restore: HistoryIcon,
} as const;

export interface RecoverySources {
  readonly computerId: string;
  readonly entries: ReadonlyArray<PacNodeLogEntry>;
  readonly events: NonNullable<PacComputerStatus["monitor"]>["events"];
  readonly activity: readonly (string | { readonly event: string; readonly text: string } | null)[];
}

export interface ComputerRecoveryParts {
  readonly status: PacComputerStatus | null;
  readonly statusUnavailable: boolean;
  readonly route: PacRouteInfo | null;
  readonly refresh: () => void;
  readonly reading: boolean;
  readonly headline: string | null;
  readonly sentence: string | null;
  readonly lead: ReactNode;
  readonly tools: ReactNode;
  readonly confirming: boolean;
  readonly terminalShortcut: ReactNode;
  readonly actionError: string | null;
  readonly menu: ReactNode;
  readonly pending: boolean;
  readonly details: ReactNode;
  readonly confirmation: ReactNode;
  readonly sources: RecoverySources;
  readonly allowReconnect: boolean;
}

export function RecoveryActions({
  children,
  dashboard = true,
}: {
  readonly children: ReactNode;
  readonly dashboard?: boolean;
}) {
  if (!dashboard)
    return <div className="mt-2 flex flex-wrap items-center justify-center gap-2">{children}</div>;
  return <div className="flex min-w-0 flex-wrap items-center gap-2 wrap-anywhere">{children}</div>;
}

export function useComputerRecovery(input: {
  readonly computerId: string | null;
  readonly connectionState?: PacConnectionState | undefined;
  readonly retry: (() => void) | undefined;
  readonly label?: string;
  /** Group actions by device in connection details, including local PAC App restart. */
  readonly showControls?: boolean;
  readonly accessDenied?: boolean;
  readonly localSaveFailed?: boolean;
  readonly context?: RecoveryContext;
  /** The online computer picker offers only a normal terminal, restart and clean shutdown. */
  readonly remoteControl?: { readonly mode: PacConnectionMode };
}): ComputerRecoveryParts | null {
  const gt = useGT();
  const locale = useLocale();
  const resolve = useMessages();
  const now = useNowSecond();
  const bridge = pacBridge();
  const enabled = input.computerId !== null && bridge?.getComputerStatus !== undefined;
  const mode =
    input.connectionState && input.connectionState !== "ready"
      ? "switching"
      : (input.remoteControl?.mode ?? input.context?.mode ?? null);
  const {
    status: observed,
    error: readError,
    route,
    reading,
    refresh,
    operation: observedOperation,
    observe,
    rescue,
  } = useComputerStatus(enabled ? input.computerId : null, mode, input.retry);
  const entries = useConnectionLog(enabled && !input.remoteControl);
  const [busy, setBusy] = useState<Control | "terminal" | null>(null);
  const [confirming, setConfirming] = useState<Control | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [checks, setChecks] = useState<PacComputerChecks | null>(null);
  if (!enabled || input.computerId === null || bridge === null) return null;
  const computerId = input.computerId;
  const wrongHost = observed && `server-${observed.serverId}` !== computerId;
  const status = wrongHost ? null : observed;
  const operation = wrongHost ? null : observedOperation;
  const error = wrongHost
    ? { message: gt`Connection unverified`, at: observed.checkedAt }
    : readError;
  const online = !error && status?.power === "running" && !rescue;
  const target = input.label || computerId;
  const validChecks = checks && now - checks.checkedAt < 90_000 ? checks : null;
  const canOpenTerminal = !!bridge.openComputerTerminal && (!input.remoteControl || online);
  const report = status?.runtimeUpdate;
  const update =
    report &&
    !error &&
    status.power !== "stopped" &&
    !rescue &&
    now - Date.parse(report.at) < STALE_READING_MS
      ? report
      : null;
  const upgrading =
    update && update.phase !== "done" && update.phase !== "failed"
      ? { ...update, phase: update.phase }
      : null;
  const waiting = recoveryLocked(operation, now);
  // An absent first heartbeat also looks like startup. It cannot explain
  // a refused grant. Still respect real power operations and upgrades.
  const accessDenied =
    input.accessDenied &&
    !upgrading &&
    !waiting &&
    !rescue &&
    (!status || status.power === "unknown" || status.power === "running");
  const diagnosis = diagnoseDisconnect({
    status: accessDenied || (error && !rescue) ? null : status,
    canOpenTerminal,
  });
  const applyingUpdate = !!(
    upgrading &&
    ["backingUp", "installing", "restarting", "starting", "rollingBack"].includes(upgrading.phase)
  );
  const locked = !!error || status?.power === "busy" || waiting || applyingUpdate;
  const managed = status && status.provider !== "manual" && status.details?.managed !== false;
  const canRestore = !!(
    status &&
    !status.simulated &&
    ((status.provider === "contabo" && managed) || status.provider === "hostinger") &&
    typeof bridge.getComputerSnapshots === "function" &&
    typeof bridge.snapshotAction === "function"
  );
  const canRun = (action: Control) => {
    if (action === "restart-app") return !!input.showControls && !!bridge.restartPacApp;
    if (!status || (input.showControls && (error || status.simulated))) return false;
    if (input.remoteControl && (!online || (action !== "restart" && action !== "shutdown")))
      return false;
    if (action === "restore") return canRestore;
    if (isSoft(action))
      return (
        !!bridge.recoverComputer &&
        !rescue &&
        status.power !== "stopped" &&
        !!status.softRecovery?.actions.includes(action)
      );
    return !!(
      managed &&
      bridge.computerPower &&
      status.providerReachable &&
      status.actions.includes(action)
    );
  };
  const actionLabel = {
    ...powerActionLabels(gt),
    "restart-app": <T>Restart PAC App</T>,
    "restart-runtime": gt`Restart ACO service`,
    "reset-network": gt`Repair cloud network`,
    restore: gt`Restore from snapshot`,
  };
  // A failed provider read must not prevent a local restart.
  const unavailable = (action: Control) =>
    (action === "restart-app" ? waiting || !!upgrading : locked) || !canRun(action);
  const restartApp = async () => {
    if (busy || unavailable("restart-app") || !bridge.restartPacApp) return;
    setBusy("restart-app");
    setFailure(null);
    try {
      await bridge.restartPacApp();
      setConfirming(null);
    } catch (cause) {
      setFailure(
        String(cause).includes("PAC_INSTALL_BUSY")
          ? gt`Could not restart app`
          : describeError(cause),
      );
    }
    setBusy(null);
  };
  const runAction = async (action: Command) => {
    if (!status || busy || locked || !canRun(action)) return;
    const submitted = startRecoveryCommand(action, rescue);
    const { id } = submitted;
    setBusy(action);
    setFailure(null);
    setChecks(null);
    try {
      if (isSoft(action)) {
        const response = await bridge.recoverComputer!(computerId, action, id);
        observe({ ...submitted, state: "queued" }, { ...status, softRecovery: response });
      } else {
        const next = await bridge.computerPower!(computerId, action, id);
        observe({ ...submitted, state: "pending" }, next);
      }
      setConfirming(null);
    } catch (cause) {
      if (String(cause).includes("PAC_RECOVERY_REFUSED")) {
        setFailure(describeError(cause));
        refresh();
      } else {
        // A timeout, invalid reply or disconnection is ambiguous. Never POST again on a timer.
        observe({ ...submitted, state: "uncertain" });
        setConfirming(null);
      }
    }
    setBusy(null);
  };
  const openTerminal = async (mode: PacTerminalMode) => {
    const open = bridge.openComputerTerminal;
    if (!open || busy || (input.remoteControl && (!online || locked || mode !== "normal"))) return;
    setBusy("terminal");
    setFailure(null);
    try {
      await open(computerId, mode);
    } catch (cause) {
      setFailure(describeError(cause));
    }
    setBusy(null);
  };

  const pick = (action: Control) => {
    setFailure(null);
    setConfirming(action);
  };
  const actionButton = (action: Command | "restart-app", variant: "default" | "outline") => {
    const Icon = actionIcons[action];
    return (
      <Button
        key={action}
        size="multiline"
        variant={variant}
        disabled={unavailable(action) || !!busy}
        onClick={() => pick(action)}
      >
        <Icon aria-hidden />
        {action === "restart" && rescue ? gt`Restart to the normal system` : actionLabel[action]}
      </Button>
    );
  };
  const terminalMode: PacTerminalMode | null = !canOpenTerminal
    ? null
    : rescue
      ? "rescue"
      : !status || status.power === "running" || status.power === "unknown"
        ? "normal"
        : null;
  const terminalButton = (mode: PacTerminalMode, shortcut = false) => (
    <Button
      size={shortcut ? "sm-multiline" : "multiline"}
      variant={shortcut ? "ghost-muted" : rescue ? "default" : "outline"}
      disabled={!!busy || (input.remoteControl && locked)}
      title={rescue ? undefined : gt`Signs in as user pac`}
      onClick={() => void openTerminal(mode)}
    >
      {busy === "terminal" ? <Spinner size="sm" /> : <SquareTerminalIcon aria-hidden />}
      {shortcut ? (
        <>
          {gt`Remote terminal`}
          <span className="font-pac-mono text-xs">{"SSH"}</span>
        </>
      ) : (
        <T>Open terminal</T>
      )}
    </Button>
  );
  const terminal = terminalMode && terminalButton(terminalMode);
  const soft = status?.softRecovery;
  const lastHeartbeat = status?.monitor?.lastSeen;
  const freshRuntime =
    soft?.checkedAt && now - soft.checkedAt <= STALE_READING_MS ? soft.runtime : "unknown";
  const { reason, promoted } = recommendRecovery({
    diagnosis,
    paused: !!input.context?.paused,
    failedRead: !!error,
    checks: validChecks,
    runtime: freshRuntime,
    canRun,
  });
  const suggestion =
    reason &&
    {
      account: gt`Check your internet connection and PAC account.`,
      service: gt`The ACO service did not respond.`,
      route: gt`The connection route failed. Try reconnecting first.`,
      ready: gt`SSH and ACO responded. Reconnect to open the workspace.`,
      missing: gt`No authorized route to check. Reconnect to prepare one.`,
      paused: gt`Reconnect to resume this computer on this device.`,
    }[reason];
  const localSaveFailed =
    input.localSaveFailed && (diagnosis.kind === "link" || diagnosis.kind === "local");
  const primary =
    localSaveFailed && !unavailable("restart-app")
      ? "restart-app"
      : input.showControls && promoted !== "start"
        ? null
        : promoted;
  const lead =
    rescue && terminal
      ? terminal
      : primary && !waiting && !applyingUpdate
        ? actionButton(primary, "default")
        : null;
  const allowReconnect =
    !applyingUpdate &&
    (!waiting || operation?.state === "uncertain") &&
    !rescue &&
    diagnosis.kind !== "stopped" &&
    diagnosis.kind !== "installing";
  const recommended =
    locked || busy || !validChecks || !reason || reason === "account"
      ? null
      : promoted === "restart-runtime"
        ? { label: actionLabel[promoted], onClick: () => pick("restart-runtime") }
        : allowReconnect && input.retry && reason !== "service"
          ? { label: gt`Reconnect`, onClick: input.retry }
          : null;
  const showExit = !input.showControls && rescue && promoted !== "restart" && canRun("restart");
  const groups: ReadonlyArray<readonly [string, readonly Control[]]> = input.showControls
    ? [
        [gt`This device`, ["restart-app"]],
        [target, ["restart-runtime", "start", "restart", "shutdown"]],
      ]
    : [
        [gt`Repair`, ["restart-runtime", "reset-network"]],
        [gt`Power`, ["start", "restart", "shutdown"]],
        [gt`Advanced recovery`, ["rescue", "stop", "restore"]],
      ];
  const available = groups
    .map(([label, actions]) => ({
      label,
      actions: actions.filter(
        (action) => action !== primary && !(showExit && action === "restart") && canRun(action),
      ),
    }))
    .filter((group) => group.actions.length);
  const advanced = input.showControls
    ? (["reset-network", "rescue", "stop", "restore"] as const).filter(canRun)
    : [];
  const menuItem = (action: Control) => {
    const Icon = actionIcons[action];
    const destructive = action === "stop" || action === "restore" || action === "shutdown";
    return (
      <MenuItem
        key={action}
        disabled={!!busy || unavailable(action)}
        variant={destructive ? "destructive" : "default"}
        onClick={() => pick(action)}
      >
        <Icon aria-hidden />
        {input.showControls && action === "restart"
          ? rescue
            ? gt`Restart to the normal system`
            : gt`Restart cloud computer`
          : actionLabel[action]}
      </MenuItem>
    );
  };
  const menu =
    available.length || advanced.length ? (
      <Menu>
        {input.showControls ? (
          <MenuTrigger
            render={<Button size="sm-multiline" variant="ghost-muted" disabled={!!busy} />}
          >
            <PowerIcon aria-hidden />
            {gt`Device controls`}
            <ChevronDownIcon aria-hidden className="size-3" />
          </MenuTrigger>
        ) : (
          <MenuTrigger
            render={
              <Button
                size="icon-lg"
                variant="outline"
                aria-label={gt`More recovery options`}
                title={gt`More recovery options`}
                disabled={locked || !!busy}
              />
            }
          >
            <EllipsisIcon aria-hidden />
          </MenuTrigger>
        )}
        <MenuPopup
          align="end"
          data-pac-phone-account-menu={isPhoneGate() ? "" : undefined}
          className={input.showControls ? "min-w-48" : undefined}
        >
          {available.map((group, index) => (
            <MenuGroup key={group.actions[0]}>
              {index > 0 && <MenuSeparator />}
              <MenuGroupLabel>
                <span className="block truncate">{group.label}</span>
              </MenuGroupLabel>
              {group.actions.map(menuItem)}
            </MenuGroup>
          ))}
          {advanced.length > 0 && (
            <>
              {available.length > 0 && <MenuSeparator />}
              <MenuSub>
                <MenuSubTrigger>
                  <LifeBuoyIcon aria-hidden />
                  {gt`Advanced recovery`}
                </MenuSubTrigger>
                <MenuSubPopup>{advanced.map(menuItem)}</MenuSubPopup>
              </MenuSub>
            </>
          )}
        </MenuPopup>
      </Menu>
    ) : null;
  const tools = (
    <>
      {showExit && actionButton("restart", "outline")}
      {!rescue && terminal}
      {rescue && !error && status?.power === "rescue" && bridge.getComputerRootCredentials && (
        <CopyRootPassword
          read={() => bridge.getComputerRootCredentials!(computerId)}
          onError={setFailure}
        />
      )}
      {input.context && (
        <div className="flex min-w-0 flex-wrap items-center gap-0.5 @min-[32rem]/device:-mr-2 @min-[32rem]/device:ml-auto">
          <LocalDiagnosis
            key={JSON.stringify([computerId, operation?.id])}
            computerId={computerId}
            status={error ? null : status}
            context={input.context}
            entries={entries}
            onChecks={setChecks}
            locked={!!busy || rescue || status?.power === "stopped" || applyingUpdate}
            suggestion={suggestion}
            recommended={recommended}
          />
        </div>
      )}
    </>
  );
  const details = (
    <div className="grid w-full min-w-0 gap-3 text-left">
      {rescue && !input.remoteControl && (
        <p className="text-xs text-pac-muted">{gt`The rescue system takes root and the computer's root password.`}</p>
      )}
      {failure && !confirming && (
        <p role="alert" className="text-sm wrap-anywhere text-destructive">
          {failure}
        </p>
      )}
      {operation && (
        <RecoveryActivity operation={operation} label={actionLabel[operation.action]} />
      )}
      {upgrading && <UpdateProgress progress={upgrading} status={`ACO ${upgrading.target}`} />}
      {update?.phase === "failed" && (
        <p className="text-sm text-destructive" role="status">
          {systemUpdateFailureText(update.error, update.target, resolve)}
        </p>
      )}
      <ComputerStatusCard
        computerId={computerId}
        status={status}
        error={error}
        route={route}
        reading={reading}
        refresh={refresh}
        mode={mode}
        checks={validChecks}
        runtime={freshRuntime}
      />
    </div>
  );
  const restored = (state: "pending" | "uncertain") => {
    setConfirming(null);
    setChecks(null);
    observe({
      id: "",
      action: "restore",
      startedAt: Date.now(),
      previousRestore: status?.snapshotRestore?.id,
      state,
      local: true,
    });
  };
  const command = confirming === "restore" ? null : confirming;
  const confirm =
    command === null
      ? null
      : command === "restart-app"
        ? {
            title: actionLabel[command],
            description: gt`PAC App restarts. Local Agent sessions and terminals stop. Your cloud computers keep running.`,
          }
        : powerActionConfirm(gt, command);
  const confirmation =
    confirming === "restore" ? (
      <RecoverySnapshots
        computerId={computerId}
        label={target}
        disabled={locked || !canRestore}
        onClose={() => setConfirming(null)}
        onBusyChange={(value) => setBusy(value ? "restore" : null)}
        onSubmitted={() => restored("pending")}
        onUncertain={() => restored("uncertain")}
      />
    ) : (
      <AlertDialog
        open={command !== null}
        onOpenChange={(open) => !open && !busy && setConfirming(null)}
      >
        <AlertDialogPopup
          data-pac-phone-alert={isPhoneGate() ? "control" : undefined}
          data-danger={
            command &&
            command !== "restart-app" &&
            !isSoft(command) &&
            (DESTRUCTIVE_POWER_ACTIONS.has(command) || command === "shutdown")
              ? true
              : undefined
          }
          bottomStickOnMobile={!isPhoneGate()}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>{confirm?.title}</AlertDialogTitle>
            <AlertDialogDescription>
              <strong className="block wrap-anywhere">
                {command === "restart-app" ? gt`This device` : target}
              </strong>
              {confirm?.description}
              {input.remoteControl && (
                <span className="block">{gt`This will disconnect active sessions on this cloud computer.`}</span>
              )}
            </AlertDialogDescription>
            {command && unavailable(command) && (
              <p role="alert">{gt`This action is no longer available.`}</p>
            )}
            {operation?.state === "uncertain" && <p role="alert">{operationNote(gt, operation)}</p>}
          </AlertDialogHeader>
          {failure && (
            <p role="alert" className="px-6 text-sm wrap-anywhere text-destructive">
              {failure}
            </p>
          )}
          <AlertDialogFooter>
            <AlertDialogClose disabled={!!busy} render={<Button variant="outline" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              variant={
                command &&
                command !== "restart-app" &&
                !isSoft(command) &&
                (DESTRUCTIVE_POWER_ACTIONS.has(command) || command === "shutdown")
                  ? "destructive"
                  : "default"
              }
              disabled={!!busy || !command || unavailable(command)}
              onClick={() => {
                if (command === "restart-app") void restartApp();
                else if (command) void runAction(command);
              }}
            >
              {busy && <Spinner size="sm" />}
              {command ? actionLabel[command] : null}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    );
  const headline = {
    stopped: gt`The computer is off`,
    rescue: gt`The computer is in rescue mode`,
    error: gt`The provider reports an error`,
    unresponsive:
      reason || freshRuntime === "ok" ? null : gt`The computer is on, but not responding`,
    installing: gt`The computer is starting`,
    link: null,
    local: null,
  }[diagnosis.kind];
  const sentence = {
    stopped: canRun("start") ? gt`PAC will try to reconnect when the computer starts.` : null,
    rescue: gt`It runs the provider's rescue system. Restart it to return to PAC.`,
    error: status?.providerError ? recoveryLogText(status.providerError) : null,
    unresponsive:
      suggestion ??
      (lastHeartbeat == null
        ? gt`No heartbeat received.`
        : gt`No heartbeat since ${{ time: new Date(lastHeartbeat).toLocaleString(locale) }}.`),
    installing: gt`Wait for startup to finish before reconnecting.`,
    link:
      suggestion ?? gt`The computer checked in recently. Check the connection from this device.`,
    local: suggestion,
  }[diagnosis.kind];
  return {
    status: error ? null : status,
    statusUnavailable: !!error,
    route,
    reading,
    refresh,
    headline: accessDenied
      ? gt`Permission required`
      : upgrading
        ? gt`${{ name: target }} is updating its runtime`
        : waiting
          ? gt`Checking status…`
          : headline,
    sentence: accessDenied
      ? gt`This device does not have permission to access ${{ host: target }}`
      : upgrading || waiting || localSaveFailed
        ? null
        : sentence,
    lead,
    menu,
    confirming: confirming !== null,
    terminalShortcut: terminalMode === "normal" ? terminalButton(terminalMode, true) : null,
    actionError: confirming ? null : failure,
    pending: !!upgrading || waiting || diagnosis.kind === "installing",
    tools: input.remoteControl ? (
      <RecoveryActions>
        {terminal}
        {canRun("restart") && actionButton("restart", "outline")}
        {canRun("shutdown") && actionButton("shutdown", "outline")}
      </RecoveryActions>
    ) : (
      tools
    ),
    details,
    confirmation,
    allowReconnect,
    sources: {
      computerId,
      entries,
      events: status?.monitor?.events ?? [],
      activity: [
        operation && {
          event: JSON.stringify([operation.action, operation.startedAt, operation.state]),
          text: [actionLabel[operation.action], operationNote(gt, operation)].join(" · "),
        },
        validChecks && suggestion
          ? {
              event: JSON.stringify([validChecks.checkedAt, reason]),
              text: [gt`Connection checks`, suggestion].join(" · "),
            }
          : null,
        failure,
        update &&
          ["ACO " + update.target, update.phase, update.phase === "failed" && update.error]
            .filter(Boolean)
            .join(" · "),
      ],
    },
  };
}

function CopyRootPassword(props: {
  readonly read: () => Promise<{ readonly password: string }>;
  readonly onError: (message: string) => void;
}) {
  const [state, setState] = useState<"idle" | "busy" | "copied">("idle");
  return (
    <Button
      size="multiline"
      variant="outline"
      disabled={state === "busy"}
      onClick={() => {
        setState("busy");
        props
          .read()
          .then((credentials) => navigator.clipboard.writeText(credentials.password))
          .then(
            () => {
              setState("copied");
              window.setTimeout(() => setState("idle"), 3_000);
            },
            (cause: unknown) => {
              setState("idle");
              props.onError(describeError(cause));
            },
          );
      }}
    >
      {state === "busy" ? <Spinner size="sm" /> : <CopyIcon aria-hidden />}
      {state === "copied" ? <T>Copied</T> : <T>Copy root password</T>}
    </Button>
  );
}

function powerActionLabels(gt: ReturnType<typeof useGT>): Record<PacComputerPowerAction, string> {
  return {
    start: gt({ context: "computer power" })`Start`,
    shutdown: gt({ context: "computer power" })`Shut down`,
    stop: gt({ context: "computer power" })`Force power off`,
    restart: gt({ context: "computer power" })`Restart`,
    rescue: gt({ context: "computer power" })`Rescue mode`,
  };
}

function powerActionConfirm(
  gt: ReturnType<typeof useGT>,
  action: Command,
): { readonly title: string; readonly description: string } {
  return {
    "restart-runtime": {
      title: gt`Restart ACO service?`,
      description: gt`Running Agent tasks may stop. The computer stays on.`,
    },
    "reset-network": {
      title: gt`Repair cloud network?`,
      description: gt`This restarts network services on the computer. Other devices may disconnect briefly. Your connection mode stays the same.`,
    },
    start: {
      title: gt`Start the computer?`,
      description: gt`PAC will try to reconnect when the computer starts.`,
    },
    shutdown: {
      title: gt`Shut down the computer?`,
      description: gt`The system shuts down cleanly. Sessions on it stop.`,
    },
    stop: {
      title: gt`Force power off?`,
      description: gt`The power is cut at once. Unsaved work on the computer is lost.`,
    },
    restart: {
      title: gt`Restart the computer?`,
      description: gt`Running tasks will stop and unsaved work may be lost. PAC will try to reconnect.`,
    },
    rescue: {
      title: gt`Start rescue mode?`,
      description: gt`The computer restarts into the provider's rescue system. PAC is offline until you restart it.`,
    },
  }[action];
}
