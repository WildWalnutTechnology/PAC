import { useLocation, useNavigate } from "@tanstack/react-router";
import { ThemeSkinProvider } from "../themes/ThemeSkinProvider";
import { useGT } from "gt-react";
import { lazy, type ReactNode, Suspense, useEffect, useState } from "react";

import { useThreadSelectionStore } from "~/threadSelectionStore";
import { useEnvironments } from "~/state/environments";
import { useConnectionAnalytics, WorkspaceAnalytics } from "../WorkspaceAnalytics";
import { useBotFrame } from "../bots/botFrame";
import { useOpeningBotGrant } from "../bots/useOpeningBotGrant";

import { PacAccountHost, savedPacEnvironments } from "../account/PacAccountHost";
import { ConnectionLog } from "../connection/ConnectionScreen";
import { isPhoneGate, PhoneBoot } from "../account/PhoneGate";
import { hasCloudConnectionScreen, PacFirstRun } from "../account/PacFirstRun";
import { pacBridge, readPacSnapshot, usePacSnapshot } from "../account/pacAccountStore";
import { pacEntryView } from "../account/chooseComputer.logic";
import { PacLoader } from "../cache/PacLoading";
import { RemoteScreenLoading } from "../remote/RemoteScreenLoading";
import { remoteWindowFailure } from "../remote/remoteBoot";
import { RemoteComputerUnavailable } from "../remote/RemoteUnavailable";
import { UploadConflictHost } from "../files/UploadConflictHost";
import { MobileRegistration } from "../connection/MobileRegistration";
import { DesktopSessions } from "../desktop/DesktopSessions";
import { handleRestartRequest } from "../updates/updateAllRun";
import {
  clearConnectionChoice,
  cancelConnectionChoice,
  requestConnect,
  usePacConnection,
  type ComputerAttempt,
} from "../connection/computerActions";
import { isPacProduct, isPacWeb } from "../product";
import { WebGate } from "../web/WebGate";
import { PAC_FULLSCREEN_PAGES, pacPageOfPath, pacPagePath } from "../pages.logic";
import { useDuoChrome } from "../touch/useDuoLayout";
import { usePacNewProjectDialog } from "../newProjectDialog";
import { closeWorkspaceScreen } from "../shell/workspaceScreenStore";
import { closePacRemoteControlPicker } from "../workspace/pacRemoteControlPickerStore";
import { useMemoryIdentity } from "../memory/useMemoryIdentity";
import { PacWorkspace } from "../PacWorkspace";
import { useSelectedComputer } from "../workspaceScope";
import { workTaskRoute } from "../workspace/workTask";
import { usePacWorkspaceSidebarStore } from "../shell/workspaceSidebarStore";
import {
  leavePacComputer,
  usePacApiFor,
  usePacComputer,
  usePacEnteredComputer,
} from "../usePacApi";
import { companionView, onboardingGateView } from "./onboarding.logic";
import { ComputerSetupPage } from "./ComputerSetupPage";
import {
  closeOnboarding,
  openOnboarding,
  loadOnboardingState,
  isReturningPacAccount,
  rememberReturningPacAccount,
  readOnboardingKnownDone,
  rememberOnboardingDone,
  locallyDeferred,
  rememberLocalDeferral,
  useOnboardingEntry,
  useOnboardingOpened,
} from "./onboardingStore";
import { ConnectionFlight } from "./ConnectionParticles";
import { OnboardingWait } from "./OnboardingWait";
import { PacBackdrop } from "./PacBackdrop";
import { finishPacBoot } from "./pacBootHandoff";
import { trackPhoneTextSize, usePacCompact, usePaperTouch } from "../shell/pacPhone";
import { PacOfflineAlerts } from "../shell/PacOfflineAlerts";

const OnboardingGuide = lazy(() =>
  import("./index").then((module) => ({ default: module.OnboardingGuide })),
);

function connectionStage(attempt: ComputerAttempt | undefined, hasApi: boolean) {
  if (attempt?.status === "failed") return attempt.stage;
  if (attempt?.status === "waiting-for-gateway") return "gateway";
  if (attempt?.stage === "preparing-route") return "route";
  if (attempt?.stage === "retrying") return "retrying";
  return hasApi ? "sync" : "ssh";
}

function BootLog() {
  const gt = useGT();
  return <ConnectionLog detail={gt`Reading the account and the saved computers`} showCurrent />;
}

/** A computer that is updating or did not answer is asked again this often. */
const ASK_AGAIN_MS = 15_000;

/**
 * Around everything the root route draws. In the PAC product nothing of the App is mounted (no
 * page, sidebar, settings, command palette, shortcut or dialog host) until the account is signed
 * in, a cloud computer is chosen and its first-run guide is finished or explicitly deferred.
 */
export function PacAppGate(props: {
  readonly children: ReactNode;
  readonly authenticated: boolean;
}) {
  return isPacProduct() ? (
    <ThemeSkinProvider>
      <PhoneTextSize />
      {(isPacWeb()
        ? props.authenticated
        : !document.documentElement.hasAttribute("data-pac-remote-boot")) && <PacOfflineAlerts />}
      {isPacWeb() ? (
        <WebGate authenticated={props.authenticated}>
          <MobileRegistration />
          <DesktopSessions>{props.children}</DesktopSessions>
        </WebGate>
      ) : (
        <PacGate>
          {window.__pacFormFactor && <MobileRegistration />}
          {props.children}
        </PacGate>
      )}
    </ThemeSkinProvider>
  ) : (
    props.children
  );
}

// Account, computer selection and connection run before the workspace mounts.
function PhoneTextSize() {
  const compact = usePacCompact();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mirror WKWebView Dynamic Type for gates, the shell and portals
  useEffect(() => {
    if (compact) return trackPhoneTextSize(document.documentElement);
  }, [compact]);
  return null;
}

/** The gate itself, whatever the product. */
export function PacGate(props: { readonly children: ReactNode }) {
  const navigate = useNavigate();
  // The login and computer picker can be on screen before PacShell mounts.
  const fullscreen = useLocation({
    select: ({ pathname }) => {
      const page = pacPageOfPath(pathname);
      return page !== null && PAC_FULLSCREEN_PAGES.has(page.id);
    },
  });
  useDuoChrome(!fullscreen);
  const keepComputerPage = useLocation({
    select: ({ pathname }) =>
      pathname === pacPagePath("computers") ||
      pathname === pacPagePath("desktop") ||
      pathname === pacPagePath("desktop", "snapshot"),
  });
  const remoteWindow = document.documentElement.hasAttribute("data-pac-remote-boot");
  const bridge = pacBridge();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- register the main process restart guard for this window
  useEffect(() => bridge?.onRestartRequest?.(handleRestartRequest), [bridge]);
  const choice = usePacConnection((state) => state.choice);
  const snapshot = usePacSnapshot();
  const { environments, isReady } = useEnvironments("all");
  const { computer: entered } = usePacEnteredComputer();
  const { computer: resolved } = usePacComputer();
  const savedComputers = savedPacEnvironments(environments);
  const alias = savedComputers.find(
    (saved) => saved.environmentId === entered?.environmentId,
  )?.alias;
  const accountComputer = snapshot?.computers.find((candidate) => candidate.target.alias === alias);
  const accountComputerId = accountComputer?.id ?? null;
  // The saved connection can outlive its account while the catalog is being reconciled.
  const computer =
    bridge && snapshot?.computersLoaded && !remoteWindow && accountComputerId === null
      ? null
      : entered;
  const environmentId = computer?.environmentId ?? null;
  const api = usePacApiFor(environmentId);
  const touch = usePaperTouch();
  const entry = useOnboardingEntry(touch ? null : api);
  const opened = useOnboardingOpened(touch ? null : environmentId);
  // Wait for the selected computer to be reachable. An empty name clears a
  // removed display name while a missing account must not change anything.
  useMemoryIdentity(
    api,
    (touch ? computer?.status === "online" : entry?.status === "ready") &&
      alias &&
      accountComputerId &&
      snapshot?.computersLoaded &&
      snapshot.account.status === "signed-in" &&
      snapshot.account.user
      ? (snapshot.account.user.name ?? "")
      : null,
  );
  const finished = entry?.status === "ready" && entry.state.firstRunCompletedAt !== null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- remembers in local storage that this computer's guide is done, so the next start does not wait for it
  useEffect(() => {
    if (finished && environmentId !== null) rememberOnboardingDone(environmentId);
  }, [environmentId, finished]);

  const entryView = pacEntryView({
    hasBridge: bridge !== null,
    snapshot,
    environmentsReady: isReady,
    hasComputer: computer !== null,
  });
  // The computer the App was open on in this run: losing its connection later does not close it.
  const [openOn, setOpenOn] = useState<string | null>(null);
  // Restore only the last entered phone workspace after the account confirms ownership.
  // Its home can already show local apps and the live connection indicator during SSH setup.
  const restoringPhone =
    isPhoneGate() &&
    !remoteWindow &&
    !choice &&
    openOn === null &&
    snapshot?.account.status === "signed-in" &&
    snapshot.computersLoaded &&
    !snapshot.computersError &&
    accountComputer?.connectionState === "ready";
  const view =
    entryView !== "computer" || computer === null
      ? null
      : touch
        ? companionView(computer.status, openOn === computer.environmentId, restoringPhone)
        : onboardingGateView({
            computer,
            entry,
            opened: opened !== undefined,
            knownDone: readOnboardingKnownDone(computer.environmentId),
            locallyDeferred: locallyDeferred(computer.environmentId),
            wasOpen: openOn === computer.environmentId,
          });
  // Browser localhost has no account onboarding, but still owns its routes and workspace.
  const workspaceId = environmentId ?? (!bridge ? (resolved?.environmentId ?? null) : null);
  const openingWorkspace =
    (view === "app" || entryView === "app") && !choice && workspaceId !== null;
  const switchingWorkspace =
    openingWorkspace && !remoteWindow && openOn !== null && openOn !== workspaceId;
  if (
    openingWorkspace &&
    !switchingWorkspace &&
    openOn !== workspaceId &&
    !(restoringPhone && computer?.status === "connecting")
  ) {
    setOpenOn(workspaceId);
  }
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- leaves the previous computer's route before mounting the new workspace
  useEffect(() => {
    if (!switchingWorkspace) return;
    let active = true;
    const task = useSelectedComputer.getState().workTask;
    const ready =
      task && task.environmentId === workspaceId
        ? navigate({ ...workTaskRoute(task), search: {}, replace: true })
        : keepComputerPage
          ? Promise.resolve()
          : navigate({ to: "/", search: {}, replace: true });
    void ready.then(() => {
      if (!active) return;
      if (task && useSelectedComputer.getState().workTask === task) {
        useSelectedComputer.setState({ workTask: undefined });
      }
      // These stores outlive the React tree. Keep drafts and data caches, drop transient UI.
      closeWorkspaceScreen();
      closePacRemoteControlPicker();
      usePacNewProjectDialog.getState().close();
      useThreadSelectionStore.getState().clearSelection();
      usePacWorkspaceSidebarStore.getState().resetComputers();
      setOpenOn(workspaceId);
    });
    return () => {
      active = false;
    };
  }, [workspaceId, keepComputerPage, navigate, switchingWorkspace]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands the HTML boot shell off only after React has mounted its destination
  useEffect(() => {
    if (entryView !== "boot") finishPacBoot();
  }, [entryView]);

  const askAgain = api !== null && (view === "outdated" || view === "failed") ? api : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the computer's runtime again on a timer while it is updating or not answering
  useEffect(() => {
    if (askAgain === null) return;
    const timer = window.setInterval(() => void loadOnboardingState(askAgain), ASK_AGAIN_MS);
    return () => window.clearInterval(timer);
  }, [askAgain]);

  const email =
    snapshot?.account.status === "signed-in" ? (snapshot.account.user?.email ?? null) : null;
  // Older clients only recorded progress per environment. Match it to an owned computer
  // before carrying it over to the account.
  const ownedComputers = savedComputers.filter((saved) =>
    snapshot?.computers.some((computer) => computer.target.alias === saved.alias),
  );
  const ownedComputerDone = ownedComputers.some(
    (saved) =>
      readOnboardingKnownDone(saved.environmentId) ||
      (finished && saved.environmentId === environmentId),
  );
  const cloudDone = snapshot?.account.user?.onboardingDone;
  const returning =
    cloudDone === true || Boolean(email && (isReturningPacAccount(email) || ownedComputerDone));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- remembers confirmed completion across sign-outs and changes to the computer list
  useEffect(() => {
    if (touch || !email || !returning) return;
    rememberReturningPacAccount(email);
    if (cloudDone === false) void bridge?.markOnboardingComplete?.(email).catch(() => undefined);
  }, [bridge, cloudDone, email, returning, touch]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a pending connection belongs to the account that selected it
  useEffect(() => {
    // End the workspace for pending commands and file actions outside the React tree too.
    if (!remoteWindow && bridge && snapshot?.account.status === "signed-out") leavePacComputer();
    if (
      choice &&
      snapshot &&
      (snapshot.account.status !== "signed-in" ||
        choice.email !== email ||
        (snapshot.computersLoaded && !snapshot.computers.some((item) => item.id === choice.id)))
    )
      clearConnectionChoice();
  }, [choice, snapshot, email, remoteWindow, bridge]);
  const linkRequest = snapshot?.openComputerRequest;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- consume an OS link once in the main window, after account and saved connections are available
  useEffect(() => {
    if (
      linkRequest === undefined ||
      !isReady ||
      !email ||
      remoteWindow ||
      !bridge?.takeComputerLink
    )
      return;
    void bridge
      .takeComputerLink(linkRequest)
      .then((id) => {
        const latest = readPacSnapshot();
        if (
          !id ||
          pacBridge() !== bridge ||
          latest?.account.status !== "signed-in" ||
          latest.account.user?.email !== email ||
          !latest.computersLoaded
        )
          return;
        const target = latest.computers.find((item) => item.id === id);
        if (target) requestConnect(target);
      })
      .catch(() => undefined);
  }, [bridge, email, isReady, linkRequest, remoteWindow]);
  const picked =
    choice && choice.email === email
      ? snapshot?.computers.find((item) => item.id === choice.id)
      : undefined;
  const focusId = picked?.id ?? accountComputerId;
  const attempt = usePacConnection((state) => (focusId ? state.attempts[focusId] : undefined));
  const noticeFor = usePacConnection((state) => state.noticeFor);
  const trackedId =
    picked && picked.id !== accountComputerId
      ? savedComputers.find((item) => item.alias === picked.target.alias)?.environmentId
      : workspaceId;
  useConnectionAnalytics(
    remoteWindow || noticeFor ? null : (focusId ?? workspaceId),
    environments.find((item) => item.environmentId === trackedId),
    attempt?.status,
  );
  const readyToEnter = Boolean(
    picked &&
    !choice?.guideFrom &&
    picked.id === accountComputerId &&
    !attempt &&
    noticeFor !== picked.id &&
    view === "app" &&
    // The authorized ACO API can answer before the first RPC config snapshot arrives.
    (computer?.status === "online" || (computer?.status === "connecting" && finished)),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- release the pending picker choice once the selected workspace is mounted
  useEffect(() => {
    if (readyToEnter && usePacConnection.getState().choice === choice) clearConnectionChoice();
  }, [choice, readyToEnter]);
  const chooseAnother = () => {
    cancelConnectionChoice();
    if (opened !== "welcome") leavePacComputer();
  };

  const returnToWorkspace = () => {
    clearConnectionChoice();
    if (environmentId) closeOnboarding(environmentId);
    void navigate({ to: "/", replace: true });
  };

  const cloudConnection =
    snapshot?.account.status === "signed-in" && hasCloudConnectionScreen(focusId);
  const inSetupPage = (setup: ReactNode, connecting: boolean) => {
    if (isPhoneGate() || (connecting && cloudConnection)) return setup;
    return snapshot?.account.status === "signed-in" ? (
      <PacFirstRun
        returning={opened !== "welcome" && (returning || snapshot?.account.user == null)}
        connecting={connecting}
        activeComputerId={focusId}
        setup={setup}
      />
    ) : (
      <ComputerSetupPage>{setup}</ComputerSetupPage>
    );
  };

  const [workspaceReveal, setWorkspaceReveal] = useState<"pending" | "playing" | "done">("pending");
  const workspaceReady =
    view === "app" &&
    computer?.status === "online" &&
    !choice &&
    snapshot?.account.status === "signed-in";
  if (workspaceReveal === "pending") {
    if (entryView === "sign-in" || entryView === "choose" || view === "guide" || choice) {
      setWorkspaceReveal("done");
    } else if (workspaceReady) {
      setWorkspaceReveal(
        !remoteWindow &&
          !cloudConnection &&
          !touch &&
          returning &&
          readOnboardingKnownDone(computer.environmentId)
          ? "playing"
          : "done",
      );
    }
  } else if (workspaceReveal === "playing" && !workspaceReady) {
    setWorkspaceReveal("done");
  }

  // A saved workspace mounts immediately to warm its cached pages. Cover only the
  // initial connection, never a later reconnect while the user is working.
  const restoringCloud =
    workspaceReveal === "pending" &&
    !restoringPhone &&
    !remoteWindow &&
    !choice &&
    view === "app" &&
    cloudConnection &&
    computer?.status === "connecting" &&
    attempt?.status !== "failed"
      ? snapshot?.computers.find((item) => item.id === accountComputerId)
      : null;
  const botsPage = useLocation({
    select: ({ pathname }) =>
      pathname === pacPagePath("bots", "chats") || pathname === pacPagePath("bots"),
  });
  const openingBot = useOpeningBotGrant(restoringCloud && botsPage ? environmentId : null);
  const botFrame = useBotFrame(!!openingBot);
  const liveBots =
    openingBot &&
    botFrame?.ready &&
    !botFrame.failed &&
    new URL(openingBot.connection.baseUrl).origin === botFrame.origin;
  const body = (): ReactNode => {
    if (remoteWindow && isReady && snapshot?.account.status === "signed-in") {
      const failure = remoteWindowFailure(environments);
      if (failure) return <RemoteComputerUnavailable {...failure} />;
    }
    if (
      remoteWindow &&
      (entryView === "boot" || (view === "connecting" && !choice && attempt?.status !== "failed"))
    ) {
      return <RemoteScreenLoading />;
    }
    if (
      picked &&
      !readyToEnter &&
      (entryView === "choose" || entryView === "computer") &&
      (attempt ||
        choice?.guideFrom ||
        accountComputerId !== picked.id ||
        view === "app" ||
        view === "connecting")
    ) {
      const reason =
        attempt?.status === "failed"
          ? "failed"
          : !attempt && picked.id === accountComputerId && computer?.status === "offline"
            ? "unreachable"
            : "connecting";
      // A picker selection can change before the previously opened workspace is unmounted.
      const sameComputer = picked.id === accountComputerId;
      const pickedId = sameComputer
        ? environmentId
        : savedComputers.find((item) => item.alias === picked.target.alias)?.environmentId;
      const pickedEnvironment = environments.find((env) => env.environmentId === pickedId);
      return inSetupPage(
        <OnboardingWait
          fullScreen={cloudConnection}
          key={picked.id}
          computerId={picked.id}
          attemptCount={attempt?.count}
          connectionStage={
            attempt
              ? connectionStage(attempt, false)
              : picked.connectionState !== "ready"
                ? "confirming"
                : "runtime"
          }
          alias={picked.target.alias}
          computerLabel={picked.label}
          targetOs={pickedEnvironment?.serverConfig?.environment.platform.os}
          environment={sameComputer ? pickedEnvironment : undefined}
          reason={reason}
          detail={attempt?.status === "failed" ? attempt.error : null}
          onRetry={() => {
            // A computer that is not ready is not tried; read its state again instead.
            if (picked.connectionState !== "ready") void bridge?.refreshComputers();
            requestConnect(picked, { retry: true });
          }}
          onChooseAnother={chooseAnother}
        />,
        reason === "connecting",
      );
    }
    if (
      entryView === "computer" &&
      opened === "welcome" &&
      environmentId &&
      snapshot?.account.status === "signed-in"
    ) {
      return (
        <PacFirstRun
          returning={false}
          onExitGuide={returnToWorkspace}
          onConnect={(target) => {
            if (target.id === accountComputerId && computer?.status === "online") {
              openOnboarding(environmentId, "harness");
            } else {
              requestConnect(target, { guideFrom: environmentId });
            }
          }}
        />
      );
    }
    if (switchingWorkspace || readyToEnter) {
      if (isPhoneGate()) return <PhoneBoot />;
      return (
        <PacBackdrop variant="boot" className="items-center justify-center">
          <PacLoader size="lg" />
        </PacBackdrop>
      );
    }
    if (entryView === "app" || view === "app") {
      if (remoteWindow)
        return (
          <>
            {workspaceId && <WorkspaceAnalytics environmentId={workspaceId} mode="viewer" />}
            {props.children}
          </>
        );
      if (workspaceId === null && !isReady)
        return isPhoneGate() ? <PhoneBoot /> : <PacLoader size="lg" />;
      return workspaceId === null ? (
        <>
          {props.children}
          <UploadConflictHost />
        </>
      ) : (
        <PacWorkspace key={workspaceId} environmentId={workspaceId}>
          {props.children}
        </PacWorkspace>
      );
    }
    if (entryView === "boot" && isPhoneGate()) return <PhoneBoot />;
    if (entryView === "boot")
      return (
        <PacBackdrop variant="boot" className="items-center justify-center px-6">
          <BootLog />
        </PacBackdrop>
      );
    if (entryView !== "computer" || computer === null || view === null)
      return <PacFirstRun returning={returning || snapshot?.account.user == null} />;
    if (view !== "guide") {
      // A saved phone target can be waiting on the account before SSH can even
      // start. Retry that read without attempting to use an unconfirmed host.
      if (isPhoneGate() && !snapshot?.computersLoaded && snapshot?.computersError) {
        return (
          <OnboardingWait
            computerLabel={computer.label}
            alias={alias}
            reason="unreachable"
            detail={snapshot.computersError}
            onRetry={() => void bridge?.refreshComputers().catch(() => undefined)}
            onChooseAnother={chooseAnother}
          />
        );
      }
      const connecting = attempt?.status === "connecting";
      return inSetupPage(
        <OnboardingWait
          fullScreen={cloudConnection && attempt?.status !== "failed"}
          key={accountComputerId}
          computerId={accountComputerId}
          attemptCount={attempt?.count}
          connectionStage={
            connecting || view === "connecting" || attempt?.status === "failed"
              ? connectionStage(attempt, !!api)
              : undefined
          }
          environment={environments.find((env) => env.environmentId === environmentId)}
          alias={alias}
          computerLabel={computer.label}
          reason={connecting ? "connecting" : view}
          detail={
            connecting
              ? null
              : attempt?.status === "failed"
                ? attempt.error
                : entry?.status === "error"
                  ? entry.message
                  : null
          }
          onRetry={() => {
            if (computer.status !== "online" && accountComputerId !== null) {
              const target = snapshot?.computers.find((item) => item.id === accountComputerId);
              if (target) requestConnect(target, { retry: true });
            } else if (api !== null) {
              void loadOnboardingState(api);
            }
          }}
          onChooseAnother={chooseAnother}
        />,
        connecting || (view === "connecting" && attempt?.status !== "failed"),
      );
    }
    // A deferred setup may be resumed from Settings without trapping the user in the guide.
    const onPurpose = opened !== undefined || finished;
    return (
      <PacBackdrop variant="setup" className="pt-7">
        <Suspense fallback={null}>
          <OnboardingGuide
            computer={computer}
            api={api}
            entry={entry}
            step={opened ?? null}
            onChooseComputer={
              onPurpose
                ? snapshot?.account.status === "signed-in"
                  ? () => openOnboarding(computer.environmentId, "welcome")
                  : returnToWorkspace
                : chooseAnother
            }
            onFinished={returnToWorkspace}
            onDesktop={() => {
              if (entry?.status === "ready" && entry.state.firstRunDeferredAt === undefined) {
                rememberLocalDeferral(computer.environmentId);
              }
              clearConnectionChoice();
              closeOnboarding(computer.environmentId);
              void navigate({ to: pacPagePath("desktop"), search: {}, replace: true });
            }}
            close={onPurpose ? returnToWorkspace : null}
          />
        </Suspense>
      </PacBackdrop>
    );
  };

  return (
    <ConnectionFlight ready={workspaceReady || readyToEnter || switchingWorkspace}>
      {/* The main window owns initial registrations and consent. Remote windows share its catalog. */}
      {remoteWindow ? null : <PacAccountHost />}
      {/* Park live app documents across the wait screen and keyed workspace remount. */}
      {remoteWindow || (bridge && snapshot?.account.status !== "signed-in") ? (
        body()
      ) : (
        <DesktopSessions
          key={email}
          owned={bridge && snapshot?.computersLoaded && isReady ? ownedComputers : null}
        >
          {body()}
        </DesktopSessions>
      )}
      {restoringCloud && !liveBots && (
        <div className="fixed inset-0 z-50">
          <OnboardingWait
            key={restoringCloud.id}
            fullScreen
            computerId={restoringCloud.id}
            computerLabel={computer?.label || restoringCloud.label}
            alias={restoringCloud.target.alias}
            reason="connecting"
            attemptCount={attempt?.count}
            environment={environments.find((env) => env.environmentId === environmentId)}
            connectionStage={connectionStage(attempt, !!api)}
            onRetry={() => requestConnect(restoringCloud, { retry: true })}
            onChooseAnother={chooseAnother}
          />
        </div>
      )}
      {workspaceReveal === "playing" && workspaceReady ? (
        <div
          aria-hidden="true"
          data-pac-workspace-reveal=""
          className="pointer-events-none fixed inset-0 z-50 grid place-items-center bg-background"
          onAnimationEnd={(event) => {
            if (event.target === event.currentTarget) setWorkspaceReveal("done");
          }}
        >
          <PacLoader size="lg" />
        </div>
      ) : null}
    </ConnectionFlight>
  );
}
