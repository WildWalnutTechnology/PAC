import type { EnvironmentId } from "@t3tools/contracts";
import type { PacComputer as PacAccountComputer } from "@t3tools/pac-bridge";
import * as Option from "effect/Option";
import { useGT } from "gt-react";
import { ActivityIcon } from "lucide-react";

import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";
import { useEnvironments } from "~/state/environments";

import { usePacSnapshot } from "../account/pacAccountStore";
import { confirmedConnectionMode } from "../connection/computerSync.logic";
import { useRouteInfo } from "../connection/useRouteInfo";
import type { PacComputer } from "../workspace/computers.logic";
import { connectionReadout, type ConnectionReadout } from "./desktop.logic";

export type PeerTraffic = NonNullable<ConnectionReadout["traffic"]>;

/** The account computer behind an SSH environment, through its saved alias; null for any other. */
export function useAccountComputer(environmentId: EnvironmentId | null): PacAccountComputer | null {
  const { environments } = useEnvironments("all");
  const snapshot = usePacSnapshot();
  if (environmentId === null || snapshot === null) return null;
  const environment = environments.find((entry) => entry.environmentId === environmentId);
  const profile = environment ? Option.getOrNull(environment.entry.profile) : null;
  if (profile?._tag !== "SshConnectionProfile") return null;
  return (
    snapshot.computers.find((computer) => computer.target.alias === profile.target.alias) ?? null
  );
}

export function useConnectionReadout(
  computer: PacComputer | null,
  liveReadout = false,
  snapshot = false,
) {
  const account = useAccountComputer(computer?.environmentId ?? null);
  const { sample } = useRouteInfo(
    computer?.status === "online" ? (account?.id ?? null) : null,
    account ? confirmedConnectionMode(account) : null,
    snapshot ? "snapshot" : liveReadout ? "live" : "periodic",
  );
  return {
    ...connectionReadout(computer?.status ?? "offline", sample?.info ?? null),
    traffic: sample?.traffic ?? null,
  };
}

/** Top right of the desktop: "● 已连接 直连 · 18 ms". */
export function ConnectionReadoutView(props: {
  readonly readout: ConnectionReadout;
  readonly menubar?: boolean;
}) {
  const gt = useGT();
  const { readout } = props;
  const status =
    readout.tone === "online"
      ? gt`Connected`
      : readout.tone === "connecting"
        ? gt`Connecting…`
        : gt`Offline`;
  const path =
    readout.path === "direct"
      ? gt({ context: "connection path, peer to peer" })`Direct`
      : readout.path === "relay"
        ? readout.relayRegion
          ? gt`Relay ${{ region: readout.relayRegion }}`
          : gt({ context: "connection path through a relay server" })`Relay`
        : null;
  const detail = [path, readout.latencyMs === null ? null : `${readout.latencyMs} ms`]
    .filter((part) => part !== null)
    .join(" · ");
  const dot = (
    <span
      aria-hidden
      className={cn(
        "size-2 rounded-full",
        readout.tone === "online"
          ? "bg-success"
          : readout.tone === "connecting"
            ? "bg-warning"
            : "bg-muted-foreground",
      )}
    />
  );
  if (props.menubar) {
    return (
      <Tooltip>
        <TooltipTrigger
          render={
            <div data-pac-connection-readout="" className="flex items-center gap-3 tabular-nums" />
          }
        >
          <span className="flex items-center gap-2">
            {dot}
            <span className="@max-[740px]/menubar:sr-only">{status}</span>
          </span>
          {path && (
            <span className="max-w-[16cqi] truncate opacity-80 @max-[960px]/menubar:sr-only">
              {path}
            </span>
          )}
          {readout.latencyMs !== null && (
            <span className="flex items-center gap-1.5 @max-[620px]/menubar:sr-only">
              <ActivityIcon aria-hidden size={18} strokeWidth={1.65} className="opacity-80" />
              {readout.latencyMs} ms
            </span>
          )}
        </TooltipTrigger>
        <TooltipPopup side="bottom">{[status, detail].filter(Boolean).join(" · ")}</TooltipPopup>
      </Tooltip>
    );
  }
  return (
    <div className="flex shrink-0 items-center gap-2" data-pac-connection-readout="">
      {dot}
      <span className="text-sm text-foreground">{status}</span>
      {detail ? <span className="font-mono text-sm text-muted-foreground">{detail}</span> : null}
    </div>
  );
}
