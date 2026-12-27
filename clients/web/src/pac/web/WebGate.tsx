import { defaultStringifySearch, useLocation, useRouter } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { useEffect, useState, type ReactNode } from "react";
import { useEnvironments } from "~/state/environments";
import { ChatLoadingLogo } from "../chat/ChatLoadingLogo";
import { ConnectionFlight } from "../onboarding/ConnectionParticles";
import { ConnectionIntro } from "../onboarding/ConnectionIntro";
import { PacBackdrop, PacPillButton } from "../onboarding/PacBackdrop";
import { finishPacBoot } from "../onboarding/pacBootHandoff";
import {
  closeOnboarding,
  useOnboardingEntry,
  useOnboardingOpened,
} from "../onboarding/onboardingStore";
import { PacWorkspace } from "../PacWorkspace";
import { useConnectionAnalytics } from "../WorkspaceAnalytics";
import { pacPagePath } from "../pages.logic";
import { isPacWeb } from "../product";
import { usePaperTouch } from "../shell/pacPhone";
import { PacLogoMark } from "../shell/PacStatusLogo";
import { usePacApiFor, usePacEnteredComputer } from "../usePacApi";
import type { PacComputer } from "../workspace/computers.logic";
import { watchWebSignOut } from "./browserSession";
import {
  requestedWebHome,
  resumableWebPath,
  watchWebPairingRetry,
  webDesktop,
  webReconnectPath,
} from "./navigation";

export function WebUnavailable({ signIn = false }: { readonly signIn?: boolean }) {
  const gt = useGT();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listen for fresh pairing links only while the failed web sign-in is visible.
  useEffect(() => (signIn && isPacWeb() ? watchWebPairingRetry() : undefined), [signIn]);
  return (
    <PacBackdrop variant="boot" className="items-center justify-center gap-6 px-6 text-center">
      <PacLogoMark width={80} state="offline" />
      <h1 className="text-xl font-medium" role="alert">
        {signIn ? gt`Connection failed` : <T>This computer is offline.</T>}
      </h1>
      <div className="flex flex-wrap justify-center gap-3">
        <PacPillButton
          variant="primary"
          onClick={() => window.location.replace(webReconnectPath())}
        >
          <T>Reconnect</T>
        </PacPillButton>
      </div>
    </PacBackdrop>
  );
}

export function WebGate({
  authenticated,
  children,
}: {
  readonly authenticated: boolean;
  readonly children: ReactNode;
}) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- release the HTML splash on both the sign-in and workspace routes
  useEffect(() => finishPacBoot(), []);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribe to sign-out on this computer's other browser tabs
  useEffect(() => (authenticated ? watchWebSignOut() : undefined), [authenticated]);
  if (!authenticated) return children;
  return <WebComputer>{children}</WebComputer>;
}

/** An authenticated browser can report the handshake, but has no provider status bridge. */
function WebConnecting({ computer }: { readonly computer: PacComputer }) {
  return (
    <main
      data-pac-cloud-connection=""
      className="grid h-dvh place-items-center overflow-y-auto bg-pac-base py-6 text-pac-fg scrollbar-gutter-both"
    >
      <div className="w-full min-w-0 max-w-4xl">
        <ConnectionIntro
          name={computer.label}
          targetOs={computer.os ?? "linux"}
          step={computer.status === "online" ? "sync" : "secure"}
        />
      </div>
    </main>
  );
}

function WebComputer({ children }: { readonly children: ReactNode }) {
  const { computer } = usePacEnteredComputer();
  const { isReady, environments } = useEnvironments();
  const id = computer?.environmentId;
  useConnectionAnalytics(
    id ?? null,
    environments?.find((item) => item.environmentId === id),
  );
  const [entered, setEntered] = useState(false);
  if (computer?.status === "online" && !entered) setEntered(true);
  // Keep the mounted window tree through a transient disconnect.
  if (!entered && !isReady) return <ChatLoadingLogo />;
  if (!entered && (!computer || computer.status === "offline")) return <WebUnavailable />;
  return (
    <ConnectionFlight ready={computer?.status === "online"}>
      {!entered && computer?.status === "connecting" ? (
        <WebConnecting computer={computer} />
      ) : computer ? (
        <WebWorkspace key={computer.environmentId} computer={computer}>
          {children}
        </WebWorkspace>
      ) : (
        <ChatLoadingLogo />
      )}
    </ConnectionFlight>
  );
}

function readVisit(environmentId: string) {
  try {
    return localStorage.getItem("pac:web:visit:" + environmentId);
  } catch {
    return null;
  }
}

function saveVisit(environmentId: string, path: string) {
  const destination = resumableWebPath(path, environmentId);
  if (!destination) return;
  try {
    localStorage.setItem("pac:web:visit:" + environmentId, destination);
  } catch {
    // Private browsing can disable storage.
  }
}

function WebWorkspace({
  computer,
  children,
}: {
  readonly computer: PacComputer;
  readonly children: ReactNode;
}) {
  const { environmentId } = computer;
  const router = useRouter();
  const path = useLocation({ select: (location) => location.pathname });
  const target = useLocation({ select: (location) => location.search.target });
  const [visit] = useState(() => resumableWebPath(readVisit(environmentId), environmentId));
  const [entering, setEntering] = useState(() => requestedWebHome() && path === webDesktop);
  const restoring = entering && visit !== null && visit !== webDesktop;
  const touch = usePaperTouch();
  const firstVisit = !touch && !visit && entering;
  const api = usePacApiFor(firstVisit ? environmentId : null);
  const setup = useOnboardingEntry(api);
  const reopened = useOnboardingOpened(touch ? null : environmentId) !== undefined;
  const showGuide =
    reopened ||
    (firstVisit &&
      setup?.status === "ready" &&
      !setup.state.firstRunCompletedAt &&
      !setup.state.firstRunDeferredAt);
  const loading = restoring || (firstVisit && (!setup || setup.status === "loading"));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- consume the saved destination only on an explicit visit to the computer root
  useEffect(() => {
    if (!restoring) return;
    void router.navigate({ href: visit, replace: true }).finally(() => setEntering(false));
  }, [restoring, visit, router]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- remember only the working page and folder on this computer
  useEffect(() => {
    if (loading || showGuide) return;
    const folder =
      path.startsWith("/pac/files/") && target ? defaultStringifySearch({ target }) : "";
    saveVisit(environmentId, path + folder);
  }, [environmentId, path, target, loading, showGuide]);

  if (loading) return restoring ? <ChatLoadingLogo /> : <WebConnecting computer={computer} />;
  if (showGuide) {
    const proceed = (to: string) => {
      saveVisit(environmentId, webDesktop);
      if (reopened) closeOnboarding(environmentId);
      setEntering(false);
      if (to !== path) void router.navigate({ to });
    };
    return (
      <PacBackdrop variant="boot" className="items-center justify-center px-6 text-center">
        <PacLogoMark width={96} state="connected" />
        <p className="mt-7 max-w-full truncate font-pac-mono text-sm text-pac-muted">
          {window.location.hostname}
        </p>
        <h1 className="mt-3 text-2xl font-medium tracking-tight">
          <T>Your computer is ready</T>
        </h1>
        <p className="mt-3 max-w-md text-balance text-sm leading-relaxed text-pac-muted">
          <T>
            Open files and apps on your desktop. Set up an agent to start chatting and give it
            tasks.
          </T>
        </p>
        <div className="mt-7 flex flex-wrap justify-center gap-3">
          <PacPillButton variant="primary" onClick={() => proceed(webDesktop)}>
            <T>Open desktop</T>
          </PacPillButton>
          <PacPillButton
            variant="outline"
            onClick={() => proceed(pacPagePath("settings", "agents/tools"))}
          >
            <T>Set up an agent</T>
          </PacPillButton>
        </div>
      </PacBackdrop>
    );
  }
  return <PacWorkspace environmentId={environmentId}>{children}</PacWorkspace>;
}
