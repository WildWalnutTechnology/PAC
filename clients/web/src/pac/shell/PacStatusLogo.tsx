import { useAtomValue } from "@effect/atom-react";
import { connectionErrorText } from "@t3tools/client-runtime/connection";
import type { EnvironmentId } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { type Msg, msg, useGT, useMessages } from "gt-react";

import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { useEnvironments } from "~/state/environments";
import { environmentThreadShells } from "~/state/threads";

import { savedPacEnvironments } from "../account/PacAccountHost";
import { usePacSnapshot } from "../account/pacAccountStore";
import { usePacConnection } from "../connection/computerActions";
import { usePacComputer } from "../usePacApi";
import { countRunningSessions, type PacLogoState, resolvePacLogoStatus } from "./logoState.logic";
import { ThemeLogo } from "./ThemeLogo";
import "./pacLogo.css";

const STATE_LABELS = {
  connected: msg({ context: "PAC connection state" })`Connected`,
  working: msg({ context: "PAC connection state: a session is running" })`Working`,
  connecting: msg({ context: "PAC connection state" })`Connecting`,
  offline: msg({ context: "PAC connection state" })`Offline`,
  error: msg({ context: "PAC connection state" })`Connection problem`,
} as const satisfies Record<PacLogoState, string | Msg>;

const NO_SESSIONS = Atom.make(0).pipe(Atom.withLabel("pac-running-sessions:none"));
const runningSessionsAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) =>
    countRunningSessions(get(environmentThreadShells.environmentThreadsAtom(environmentId))),
  ).pipe(Atom.withLabel(`pac-running-sessions:${environmentId}`)),
);

/** The logo drawn in one of the five connection states. */
export function PacLogoMark(props: { readonly state: PacLogoState; readonly width?: number }) {
  const width = props.width ?? 38;
  const animated = props.state === "working" || props.state === "connecting";
  return (
    <span data-pac-logo-glow={props.state} className="block">
      <ThemeLogo data-pac-logo={props.state} width={width}>
        {animated ? <span aria-hidden data-pac-logo-light="" /> : null}
      </ThemeLogo>
    </span>
  );
}

/** The current computer's connection, read from the account bridge, the connection and its sessions. */
function usePacLogoStatus() {
  const m = useMessages();
  const snapshot = usePacSnapshot();
  const { computer } = usePacComputer();
  const { environments } = useEnvironments();
  const attempts = usePacConnection((state) => state.attempts);
  const environment = environments.find((entry) => entry.environmentId === computer?.environmentId);
  const alias = environment ? savedPacEnvironments([environment])[0]?.alias : undefined;
  const pacComputer = snapshot?.computers.find((entry) =>
    alias === undefined ? false : entry.target.alias === alias,
  );
  // Before any environment exists, the attempt in flight is the one that matters.
  const relevantAttempts =
    pacComputer !== undefined
      ? [attempts[pacComputer.id]].filter((attempt) => attempt !== undefined)
      : environment === undefined
        ? Object.values(attempts)
        : [];
  const failed = relevantAttempts.find((attempt) => attempt.status === "failed");
  const runningSessions = useAtomValue(
    computer ? runningSessionsAtom(computer.environmentId) : NO_SESSIONS,
  );
  return resolvePacLogoStatus({
    account: snapshot ? { status: snapshot.account.status, error: snapshot.account.error } : null,
    computer: environment
      ? {
          phase: environment.connection.phase,
          error: connectionErrorText(environment.connection, m),
          ...(environment.connection.awaitingApproval ? { awaitingApproval: true } : {}),
        }
      : null,
    routePreparing:
      pacComputer?.connectionState === "switching" ||
      relevantAttempts.some((attempt) => attempt.status !== "failed"),
    routeError: failed?.status === "failed" ? (failed.error ?? m(msg("Could not connect."))) : null,
    runningSessions,
  });
}

/** The rail's logo: the connection state at a glance; the error state opens its reason on click. */
export function PacStatusLogo() {
  const gt = useGT();
  const m = useMessages();
  const { computer } = usePacComputer();
  const status = usePacLogoStatus();
  const label = computer
    ? `${m(STATE_LABELS[status.state])} · ${computer.label}`
    : m(STATE_LABELS[status.state]);
  if (status.state === "error") {
    return (
      <Popover>
        <PopoverTrigger
          render={
            <button
              type="button"
              aria-label={label}
              className="flex size-10 items-center justify-center rounded-lg outline-none hover:bg-sidebar-row-hover focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-sidebar-foreground/40"
            />
          }
        >
          <PacLogoMark state="error" />
        </PopoverTrigger>
        <PopoverPopup side="right" align="start">
          <p className="text-sm font-medium">{label}</p>
          <p className="mt-1 max-w-72 text-sm text-muted-foreground">
            {status.reason ?? gt`The connection failed. Try reconnecting from the workspace.`}
          </p>
        </PopoverPopup>
      </Popover>
    );
  }
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <div
            role="img"
            aria-label={label}
            className="flex size-10 items-center justify-center text-sidebar-foreground"
          />
        }
      >
        <PacLogoMark state={status.state} />
      </TooltipTrigger>
      <TooltipPopup side="right">{label}</TooltipPopup>
    </Tooltip>
  );
}
