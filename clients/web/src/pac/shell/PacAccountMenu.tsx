import type { PacConnectionMode } from "@t3tools/pac-bridge";
import { useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import {
  ActivityIcon,
  ChevronRightIcon,
  CircleUserRoundIcon,
  LogOutIcon,
  MonitorIcon,
  SettingsIcon,
} from "lucide-react";
import { useState } from "react";

import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "~/components/ui/collapsible";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { useMediaQuery } from "~/hooks/useMediaQuery";
import { cn } from "~/lib/utils";

import { AccountAvatar } from "../account/AccountAvatar";
import { pacBridge } from "../account/pacAccountStore";
import type { PacApi } from "../api";
import { ConnectionModePicker } from "../connection/ConnectionModePicker";
import { changeConnectionMode } from "../connection/computerActions";
import { useConnectionModeChange } from "../connection/useConnectionModeChange";
import { useAccountComputer, useConnectionReadout } from "../desktop/ConnectionReadout";
import { useLiveSystemInfo } from "../desktop/useLiveSystemInfo";
import { pacPagePath } from "../pages.logic";
import { isPacWeb } from "../product";
import { signOutWebComputer } from "../web/browserSession";
import { usePacApiFor, usePacComputer } from "../usePacApi";
import { accountMeters, AccountResourceRing, AccountResourceRows } from "./AccountResources";
import {
  accountMenuConnection,
  formatPeerRate,
  formatPeerTraffic,
  latencyLabel,
  type AccountMenuConnection,
} from "./accountMenu.logic";
import { usePacAccount, type PacAccount } from "./accountBridge";
import { usePacCompact } from "./pacPhone";

const TONE_DOT = {
  online: "bg-success",
  connecting: "bg-warning",
  offline: "bg-muted-foreground",
} as const;
const LATENCY_RING_MAX_MS = 500;
const LATENCY_WARNING_MAX_MS = 800;

function useConnectionWords(connection: AccountMenuConnection) {
  const gt = useGT();
  const status =
    connection.tone === "online"
      ? gt`Connected`
      : connection.tone === "connecting"
        ? gt`Connecting…`
        : gt`Offline`;
  const path =
    connection.path === "direct"
      ? gt({ context: "connection path, peer to peer" })`Direct`
      : connection.path === "relay"
        ? gt({ context: "connection path through a relay server" })`Relay`
        : null;
  return { status, path };
}

function Row(props: { readonly label: string; readonly children: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-1 text-sm">
      <span className="shrink-0 text-muted-foreground">{props.label}</span>
      <span className="min-w-0 truncate text-right">{props.children}</span>
    </div>
  );
}

const ACTION_CLASS =
  "flex min-h-9 w-full items-center gap-2 rounded-lg px-3 py-1 text-left text-sm outline-none hover:bg-accent focus-visible:bg-accent [&>svg]:size-4 [&>svg]:shrink-0";

export function PacAccountMenu(props: {
  readonly onOpenSettings: () => void;
  readonly settingsActive: boolean;
  /** Where the menu opens from the button: above it in the rail, below it at a phone's top edge. */
  readonly popupSide?: "top" | "bottom";
}) {
  const router = useRouter();
  const account = usePacAccount();
  const { computer } = usePacComputer();
  const wide = useMediaQuery("md");
  const compact = usePacCompact();
  const systemApi = usePacApiFor(
    wide && !compact && props.popupSide !== "bottom" && computer?.status === "online"
      ? computer.environmentId
      : null,
  );
  const readout = useConnectionReadout(computer, true);
  const accountComputer = useAccountComputer(computer?.environmentId ?? null);
  const bridge = pacBridge();
  const accountComputerId = accountComputer?.id ?? null;
  return (
    <PacAccountMenuView
      key={accountComputerId ?? computer?.environmentId}
      {...props}
      account={account}
      systemApi={systemApi}
      computerLabel={computer?.label ?? null}
      traffic={readout.traffic}
      connection={accountMenuConnection(readout, accountComputer)}
      onOpenNetwork={() => void router.navigate({ to: pacPagePath("settings", "network") })}
      onOpenAccount={() => void router.navigate({ to: pacPagePath("settings", "account") })}
      onSignOut={
        isPacWeb()
          ? signOutWebComputer
          : bridge !== null && account !== null
            ? () => bridge.signOut()
            : null
      }
      onSetMode={
        bridge !== null && accountComputerId !== null
          ? (mode) => changeConnectionMode(accountComputerId, mode)
          : null
      }
    />
  );
}

export function PacAccountMenuView(props: {
  readonly account: PacAccount | null;
  /** The current computer; null when there is none yet. */
  readonly computerLabel: string | null;
  readonly connection: AccountMenuConnection;
  readonly systemApi?: PacApi | null;
  readonly traffic?: import("../desktop/ConnectionReadout").PeerTraffic | null;
  readonly onOpenAccount: () => void;
  readonly onOpenNetwork?: () => void;
  readonly onOpenSettings: () => void;
  readonly settingsActive?: boolean;
  /** Null where signing out is not possible (outside the App, or signed out). */
  readonly onSignOut: (() => Promise<void>) | null;
  /** Only account computers have an editable mode. */
  readonly onSetMode?: ((mode: PacConnectionMode) => Promise<void>) | null;
  readonly popupSide?: "top" | "bottom";
}) {
  const gt = useGT();
  const { account, computerLabel, connection, onSignOut } = props;
  const change = useConnectionModeChange(connection.mode, props.onSetMode ?? null);
  const words = useConnectionWords(connection);
  const [open, setOpen] = useState(false);
  const [connectionOpen, setConnectionOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const online = computerLabel !== null && connection.tone === "online";
  const showResources = props.popupSide !== "bottom" && computerLabel !== null;
  const info = useLiveSystemInfo(online && showResources ? (props.systemApi ?? null) : null);
  const meters = accountMeters(info);
  const speed = online && connection.path === "direct" ? props.traffic : null;
  const latency = online ? connection.latencyMs : null;
  // Keep a gap at both ends of the ring's scale.
  const fillHeight =
    latency === null
      ? 0
      : 90 - (80 * Math.min(LATENCY_RING_MAX_MS, Math.max(0, latency))) / LATENCY_RING_MAX_MS;
  const latencyColor =
    latency === null || latency <= 100
      ? "stroke-success"
      : latency <= LATENCY_WARNING_MAX_MS
        ? "stroke-warning"
        : "stroke-destructive";
  const speedLabel = speed ? formatPeerTraffic(speed) : null;
  const accountName = account?.name ?? account?.email ?? gt`Account`;
  const connectionSummary = [
    connection.path === "relay" && connection.relayRegion === "PAC 443"
      ? gt`Relay ${{ region: connection.relayRegion }}`
      : (words.path ?? words.status),
    connection.latencyMs === null ? null : latencyLabel(connection.latencyMs),
  ]
    .filter(Boolean)
    .join(" · ");
  const routeText =
    connection.path === "relay" && connection.relayRegion
      ? gt`Relay ${{ region: connection.relayRegion }}`
      : words.path;
  const note =
    connection.mode === "gateway"
      ? gt`PAC won’t try a direct connection, even if the relay is unavailable.`
      : connection.mode === "direct"
        ? (change.deviceNotice ??
          (connection.path === "relay"
            ? gt`Currently using an encrypted relay. Auto may try a direct connection again.`
            : null))
        : null;

  const changeOpen = (next: boolean) => {
    setOpen(next);
    if (!next) {
      setConnectionOpen(false);
      setConfirming(false);
      change.cancel();
      setError(null);
    }
  };

  return (
    <Tooltip disabled={open}>
      <Popover open={open} onOpenChange={changeOpen}>
        <PopoverTrigger
          render={
            <TooltipTrigger
              render={
                <button
                  type="button"
                  data-pac-account-menu=""
                  aria-label={
                    computerLabel === null
                      ? accountName
                      : `${accountName} · ${computerLabel} · ${words.status}`
                  }
                  className={cn(
                    "flex size-11 shrink-0 items-center justify-center rounded-lg outline-none hover:bg-sidebar-row-hover focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-sidebar-foreground/40 data-popup-open:bg-sidebar-row-active",
                    props.settingsActive && "bg-sidebar-row-active",
                  )}
                />
              }
            />
          }
        >
          <span
            className={cn("relative grid place-items-center", showResources ? "size-9" : "size-8")}
          >
            {showResources ? (
              <AccountResourceRing meters={meters} />
            ) : (
              <svg
                aria-hidden="true"
                viewBox="0 0 40 40"
                fill="none"
                className="pointer-events-none absolute inset-0 size-full"
                strokeWidth="2"
              >
                <circle cx="20" cy="20" r="19" className="stroke-sidebar-foreground/20" />
                <circle
                  cx="20"
                  cy="20"
                  r="19"
                  data-pac-latency-fill=""
                  style={{ clipPath: `inset(${100 - fillHeight}% 0 0 0)` }}
                  className={cn(
                    latencyColor,
                    "transition-[clip-path,stroke] duration-500 ease-out motion-reduce:transition-none",
                  )}
                />
              </svg>
            )}
            <AccountAvatar account={account} className="size-6 text-xs leading-4" />
            {computerLabel !== null ? (
              <span
                aria-hidden
                className={cn(
                  "absolute size-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 ring-sidebar",
                  showResources ? "top-[82.4%] left-[82.4%]" : "top-[83.6%] left-[83.6%]",
                  TONE_DOT[connection.tone],
                )}
              />
            ) : null}
          </span>
        </PopoverTrigger>
        <PopoverPopup
          data-pac-account-panel=""
          aria-label={accountName}
          side={props.popupSide ?? "top"}
          align={props.popupSide === "bottom" ? "end" : "start"}
          sideOffset={8}
          width="md"
          padding="none"
        >
          <div className="p-2">
            <div className="flex items-center gap-2 px-3 py-2">
              <AccountAvatar account={account} className="size-8 shrink-0 text-sm" />
              <div className="min-w-0">
                <p className="truncate text-sm font-medium">{accountName}</p>
                {account !== null && account.name !== null ? (
                  <p className="truncate text-sm text-muted-foreground">{account.email}</p>
                ) : null}
              </div>
            </div>

            <div className="my-1 border-t border-border" />
            {computerLabel !== null ? (
              <Collapsible open={connectionOpen} onOpenChange={setConnectionOpen}>
                <CollapsibleTrigger className={cn(ACTION_CLASS, "group")}>
                  <ActivityIcon aria-hidden />
                  <span className="shrink-0">
                    {showResources
                      ? gt({ context: "current computer resource usage" })`Performance`
                      : gt`Connection`}
                  </span>
                  <span className="ml-auto truncate text-xs text-muted-foreground tabular-nums">
                    {connectionSummary}
                  </span>
                  <ChevronRightIcon
                    aria-hidden
                    className="text-muted-foreground group-data-panel-open:rotate-90"
                  />
                </CollapsibleTrigger>
                <CollapsiblePanel data-pac-account-connection="">
                  <div className="mx-3 mb-1 border-l border-border pl-3">
                    <div className="flex items-center gap-2 pb-1">
                      <span
                        aria-hidden
                        className={cn("size-2 shrink-0 rounded-full", TONE_DOT[connection.tone])}
                      />
                      <span className="min-w-0 truncate text-sm font-medium">{computerLabel}</span>
                      <span className="ml-auto shrink-0 text-sm text-muted-foreground">
                        {words.status}
                      </span>
                    </div>
                    {showResources && <AccountResourceRows info={info} meters={meters} />}
                    {speedLabel ? (
                      <p className="py-1 text-right text-xs tabular-nums">{speedLabel}</p>
                    ) : null}
                    {routeText !== null ? (
                      <Row label={gt({ context: "how traffic reaches the computer" })`Route`}>
                        {routeText}
                      </Row>
                    ) : null}
                    {connection.latencyMs !== null ? (
                      <Row label={gt`Latency`}>
                        <span className="font-mono tabular-nums">
                          {latencyLabel(connection.latencyMs)}
                        </span>
                      </Row>
                    ) : null}
                    {connection.mode !== null ? (
                      <div className="flex flex-wrap items-center justify-between gap-2 py-1 text-sm">
                        <span className="text-muted-foreground">{gt`Connection mode`}</span>
                        <ConnectionModePicker
                          label={gt`Connection mode`}
                          mode={change.submitting ? "switching" : connection.mode}
                          disabled={change.confirming}
                          onChange={change.onChange}
                        />
                      </div>
                    ) : null}
                    {change.confirming ? (
                      <div className="mt-1 rounded-md bg-muted/60 px-2 py-2 text-sm">
                        <p className="font-medium">{gt`Switch to Auto?`}</p>
                        <p className="pt-0.5 text-xs leading-5 text-muted-foreground">
                          {change.autoWarning}
                        </p>
                        <div className="flex justify-end gap-2 pt-2">
                          <button
                            type="button"
                            disabled={change.submitting}
                            className="rounded-md px-2 py-1 text-muted-foreground outline-none hover:bg-accent focus-visible:bg-accent"
                            onClick={change.cancel}
                          >
                            {gt`Cancel`}
                          </button>
                          <button
                            type="button"
                            disabled={change.submitting}
                            data-pac-account-use-auto=""
                            className="rounded-md px-2 py-1 text-destructive outline-none hover:bg-destructive/10 focus-visible:bg-destructive/10"
                            onClick={change.confirm}
                          >
                            {gt`Use Auto`}
                          </button>
                        </div>
                      </div>
                    ) : null}
                    {change.error !== null ? (
                      <p className="pt-1 text-xs leading-5 text-destructive">{change.error}</p>
                    ) : null}
                    {!change.confirming && !change.submitting && note !== null ? (
                      <p className="pt-1 text-xs leading-5 text-muted-foreground">{note}</p>
                    ) : null}
                    {props.onOpenNetwork ? (
                      <button
                        type="button"
                        className={cn(ACTION_CLASS, "mt-1 justify-between px-0")}
                        onClick={() => {
                          changeOpen(false);
                          props.onOpenNetwork?.();
                        }}
                      >
                        {gt`Network management`}
                        <ChevronRightIcon aria-hidden />
                      </button>
                    ) : null}
                  </div>
                </CollapsiblePanel>
              </Collapsible>
            ) : null}

            <div>
              <button
                type="button"
                className={ACTION_CLASS}
                onClick={() => {
                  changeOpen(false);
                  props.onOpenAccount();
                }}
              >
                <CircleUserRoundIcon aria-hidden />
                {gt`Profile`}
              </button>
              <button
                type="button"
                className={ACTION_CLASS}
                aria-current={props.settingsActive ? "page" : undefined}
                onClick={() => {
                  changeOpen(false);
                  props.onOpenSettings();
                }}
              >
                <SettingsIcon aria-hidden />
                {gt`Settings`}
              </button>
            </div>
            {onSignOut !== null ? (
              <div className="mt-1 border-t border-border pt-1">
                {confirming ? (
                  <div className="flex items-center gap-2 px-2 py-1.5 text-sm">
                    <span className="min-w-0 flex-1">{gt`Sign out of this device?`}</span>
                    <button
                      type="button"
                      className="shrink-0 rounded-md px-2 py-1 text-muted-foreground outline-none hover:bg-accent focus-visible:bg-accent"
                      onClick={() => setConfirming(false)}
                    >
                      {gt`Cancel`}
                    </button>
                    <button
                      type="button"
                      data-pac-account-sign-out-confirm=""
                      className="shrink-0 rounded-md px-2 py-1 text-destructive outline-none hover:bg-destructive/10 focus-visible:bg-destructive/10"
                      onClick={() => {
                        setError(null);
                        onSignOut().then(
                          () => changeOpen(false),
                          (cause: unknown) =>
                            setError(cause instanceof Error ? cause.message : String(cause)),
                        );
                      }}
                    >
                      {gt`Sign out`}
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    data-pac-account-sign-out=""
                    className={ACTION_CLASS}
                    onClick={() => setConfirming(true)}
                  >
                    <LogOutIcon aria-hidden />
                    {gt`Sign out`}
                  </button>
                )}
                {error !== null ? (
                  <p role="alert" className="px-3 py-1 text-sm text-destructive">
                    {error}
                  </p>
                ) : null}
              </div>
            ) : null}
          </div>
        </PopoverPopup>
      </Popover>
      {showResources ? (
        <TooltipPopup
          side="right"
          align="end"
          sideOffset={24}
          variant="rail"
          className="overflow-hidden"
        >
          <div className={cn("w-62 max-w-full px-1 pt-1.5 text-xs", speed && "pb-1.5")}>
            <div className="flex items-center gap-1.5">
              <MonitorIcon size={16} aria-hidden className="shrink-0" />
              <span className="min-w-0 flex-1 truncate text-sm font-semibold">{computerLabel}</span>
              <span
                aria-hidden
                className={cn("size-1.5 shrink-0 rounded-full", TONE_DOT[connection.tone])}
              />
              <span className="text-muted-foreground tabular-nums">{connectionSummary}</span>
            </div>
            <AccountResourceRows info={info} meters={meters} />
            {speed && (
              <div className="flex justify-between border-t border-border pt-2 text-muted-foreground tabular-nums">
                <span>↓ {formatPeerRate(speed.down)}</span>
                <span>↑ {formatPeerRate(speed.up)}</span>
              </div>
            )}
          </div>
        </TooltipPopup>
      ) : (
        <TooltipPopup side="right" variant="rail">
          <span className="block">{connectionSummary}</span>
          {speedLabel ? <span className="block tabular-nums">{speedLabel}</span> : null}
        </TooltipPopup>
      )}
    </Tooltip>
  );
}
