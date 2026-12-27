import type { PacDeviceNode } from "@t3tools/pac-bridge";
import { T, useGT } from "gt-react";
import { HardDriveIcon, LaptopIcon, MonitorIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import { PacMorphIcon } from "~/pac/PacMorphIcon";

import { DialogTitle } from "~/components/ui/dialog";
import { Switch } from "~/components/ui/switch";
import { cn } from "~/lib/utils";

import { pacBridge } from "../account/pacAccountStore";
import { AccountDeviceRemoval } from "../connection/PacAccountDevices";
import {
  CloudControlActivityList,
  GatewayControlRow,
  useCloudControl,
} from "../connection/PacCloudControl";
import { ConnectionLogList, pendingGatewayLink } from "../connection/PacConnectionLog";
import { ConnectionProgressBar, useConnectionProgress } from "../connection/ConnectionProgress";
import { deviceConnectionPhase } from "../connection/connectionProgress.logic";
import { DeviceNodeRetry, useDeviceNodeText } from "../connection/PacDeviceNodeSection";
import { BootOnlineRow } from "../connection/PacBootOnline";
import { ScreenControlRows } from "../connection/PacScreenControl";
import type { CloudReach, UnifiedOtherDevice } from "./hardwareDevices.logic";
import {
  CollapsibleSettingsBlock,
  CopyPillButton,
  MiniBadge,
  PillButton,
  SettingsLine,
  StatusText,
  type PacTone,
} from "./ui";

const NODE_TONE: Record<PacDeviceNode["state"], PacTone> = {
  off: "off",
  connecting: "warn",
  connected: "ok",
  offline: "error",
};

/**
 * A device's status as the cloud computer sees it, for when that differs from "online": the
 * workspace pickers mark the device unavailable for the same reasons. Null when it can take work.
 */
export function useCloudReachStatus(
  reach: CloudReach | null | undefined,
  computerName: string | null | undefined,
  node?: PacDeviceNode | null,
  computerId?: string | null,
): { readonly label: string; readonly tone: PacTone; readonly note?: string } | null {
  const gt = useGT();
  if (reach === null || reach === undefined) {
    return computerName ? { label: gt`Connection unverified`, tone: "off" } : null;
  }
  if (reach === "reachable") return null;
  const computer = computerName || gt`The cloud computer`;
  switch (reach) {
    case "offline": {
      // The node is still opening its channel: a wait that progresses, not a broken connection.
      const pending = node == null ? null : pendingGatewayLink(node, computerId ?? null);
      if (pending !== null) {
        return {
          label: gt`Setting up the connection`,
          tone: "warn",
          note: gt`${{ computer }} has not accepted this device's key yet. The node retries by itself, usually within a minute.`,
        };
      }
      return {
        label: gt`Cloud computer can't reach it`,
        tone: "error",
        note: gt`${{ computer }} can't reach this device right now, so Agents can't work on it.`,
      };
    }
    case "control-off":
      return {
        label: gt`Control off`,
        tone: "off",
        note: gt`“Let cloud computers control this device” is off.`,
      };
    case "not-set-up":
      return {
        label: gt`Setting up`,
        tone: "warn",
        note: gt`${{ computer }} is still setting up access to this device.`,
      };
  }
}

/** Sign-in card shown at the top of the device list when the desktop App is not signed in. */
export function ThisDeviceSignInCard() {
  const gt = useGT();
  const bridge = pacBridge();
  if (bridge === null) return null;
  return (
    <div className="flex flex-wrap items-center gap-3.5 rounded-pac-card border border-foreground/10 bg-card px-5 py-4">
      <span className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-foreground/10 bg-secondary/60">
        <LaptopIcon className="size-4 text-foreground/80" />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex items-center gap-2">
          <span className="truncate text-sm font-semibold text-foreground">{gt`This device`}</span>
          <MiniBadge>{gt`This device`}</MiniBadge>
        </div>
        <span className="text-xs text-muted-foreground">
          {gt`Sign in to join this device to your account's private network.`}
        </span>
      </div>
      <PillButton onClick={() => void bridge.signIn()}>
        <T>Sign in with browser</T>
      </PillButton>
    </div>
  );
}

function DeviceControlLine(props: Parameters<typeof SettingsLine>[0]) {
  return (
    <SettingsLine
      {...props}
      className="flex-nowrap border-0 py-2.5 [&>div:first-child]:min-w-0 [&_.text-muted-foreground]:text-xs [&_.text-muted-foreground]:leading-5"
    />
  );
}

/**
 * Local device identity, remote permissions and diagnostics in their own rows.
 */
export function ThisDeviceCard(props: {
  readonly node: PacDeviceNode;
  readonly onReconnected?: (() => void) | undefined;
  /** What the cloud computer says about this device (see `cloudReachFor`); null when unknown. */
  readonly reach?: CloudReach | null;
  readonly computerName?: string | null;
  /** The cloud computer these cards belong to: which gateway channel "pending" refers to. */
  readonly computerId?: string | null;
  readonly extraBody?: ReactNode;
  readonly dialogArtwork?: ReactNode;
  readonly visual?: boolean;
}) {
  const gt = useGT();
  const { node } = props;
  const { state, detail } = useDeviceNodeText(node);
  const compact = Boolean(props.dialogArtwork);
  const control = useCloudControl(node, compact);
  const [expanded, setExpanded] = useState(!props.visual);
  // On the private network is not enough: say what the cloud computer (and so the workspace) sees.
  const reachStatus = useCloudReachStatus(props.reach, props.computerName, node, props.computerId);
  const cloudStatus = node.state === "connected" ? reachStatus : null;
  const statusLabel =
    cloudStatus?.label ??
    (props.reach === "reachable" && node.state === "connected" ? gt`Connected` : state);
  const computerId = props.computerId ?? null;
  const progress = useConnectionProgress(
    `this-device:${computerId ?? ""}`,
    deviceConnectionPhase({
      nodeState: node.state,
      reach: props.reach ?? null,
      channelPending: pendingGatewayLink(node, computerId) !== null,
    }),
  );

  const summary = node.error ?? cloudStatus?.note ?? node.address ?? detail;
  const retry =
    node.state === "offline" || (node.state === "connected" && props.reach === "offline") ? (
      <DeviceNodeRetry onReconnected={props.onReconnected} />
    ) : null;
  const MachineIcon = /mac[\s-]*(mini|studio)/i.test(node.hostname ?? "")
    ? HardDriveIcon
    : MonitorIcon;

  const copyAddress = node.address ? (
    <CopyPillButton
      compact
      text={node.address}
      label={gt`Copy IP`}
      copiedLabel={gt`Copied`}
      ariaLabel={gt`Copy private network IP`}
    />
  ) : null;
  const ControlRow = compact ? DeviceControlLine : SettingsLine;
  const controls = (
    <>
      <ControlRow
        title={compact ? gt`Cloud computer control` : gt`Let cloud computers control this device`}
        description={control.status}
        control={
          <Switch
            size="pac"
            checked={control.enabled}
            disabled={control.busy || !control.available}
            onCheckedChange={control.set}
            aria-label={gt`Let cloud computers control this device`}
          />
        }
      />
      <ScreenControlRows
        node={node}
        Row={ControlRow}
        compact={compact}
        showGrantedPermissions={false}
        renderAction={({ label, disabled, onClick }) => (
          <PillButton
            className={compact ? "min-h-7 shrink-0 px-3 text-xs font-medium" : ""}
            disabled={disabled}
            onClick={onClick}
          >
            {label}
          </PillButton>
        )}
      />
    </>
  );

  if (props.dialogArtwork) {
    return (
      <div className="grid min-h-0 overflow-y-auto overscroll-contain sm:grid-cols-[216px_minmax(0,1fr)]">
        <aside className="flex min-w-0 flex-col gap-3 bg-muted/60 px-5 py-5 sm:border-e sm:py-6">
          <div className="flex min-w-0 flex-wrap gap-3 max-sm:pe-8 sm:sticky sm:top-0 sm:flex-col sm:gap-4">
            <div className="max-sm:w-20 max-sm:shrink-0 max-sm:[&>[data-cb-art]]:h-16 [&>[data-cb-art]]:bg-transparent">
              {props.dialogArtwork}
            </div>
            <div className="flex min-w-0 flex-1 flex-col gap-2">
              <DialogTitle>{node.hostname ?? gt`This device`}</DialogTitle>
              <div className="flex flex-wrap items-center gap-2">
                {node.hostname ? <MiniBadge>{gt`This device`}</MiniBadge> : null}
                <StatusText tone={cloudStatus?.tone ?? NODE_TONE[node.state]}>
                  {statusLabel}
                </StatusText>
                {retry}
              </div>
              {node.address ? (
                <div className="flex flex-wrap items-center gap-x-1 text-pac-sm tabular-nums text-muted-foreground wrap-anywhere">
                  {node.address}
                  {copyAddress}
                </div>
              ) : null}
              {node.error || cloudStatus?.note ? (
                <p className="text-pac-sm wrap-anywhere text-muted-foreground">
                  {node.error ?? cloudStatus?.note}
                </p>
              ) : null}
              {progress ? <ConnectionProgressBar progress={progress} /> : null}
            </div>
            <div className="max-sm:w-full [&>[data-pac-connection-log]]:border-b-0 [&>[data-pac-connection-log]]:border-t [&>[data-pac-connection-log]]:pb-0">
              <ConnectionLogList node={node} computerId={computerId} progress={progress} />
            </div>
          </div>
        </aside>
        <div className="min-w-0 px-5 pt-5 pb-2 sm:px-6 sm:pt-6">
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded((value) => !value)}
            className="mb-2 flex min-h-6 max-w-[calc(100%-2rem)] items-center gap-2 rounded-md font-semibold text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            {gt`Remote control`}
            <PacMorphIcon name={expanded ? "down" : "right"} className="text-muted-foreground" />
          </button>
          {expanded ? (
            <>
              <div className="pb-4">{controls}</div>
              <div className="border-t border-foreground/10 pt-4 pb-2 has-[>h3:only-child]:hidden">
                <h3 className="mb-1 text-xs font-medium text-muted-foreground">{gt`Advanced`}</h3>
                <BootOnlineRow node={node} Row={DeviceControlLine} />
                {node.cloudControl.gatewayEnabled !== undefined && (
                  <div className="[&>div]:border-0 [&_p]:text-xs [&_p]:leading-5">
                    <GatewayControlRow node={node} />
                  </div>
                )}
                {props.extraBody}
              </div>
            </>
          ) : null}
          <div className="border-t border-foreground/10">
            <div className="-mx-2">
              <CloudControlActivityList node={node} collapseHistory />
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2.5">
      <div className="rounded-pac-card border border-foreground/10 bg-card">
        {props.visual ? (
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded((value) => !value)}
            className="block w-full rounded-pac-card text-left outline-none hover:bg-foreground/3 focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
          >
            <ComputerTileContent
              icon={<MachineIcon size={44} strokeWidth={1.75} />}
              title={node.hostname ?? gt`This device`}
              status={
                <StatusText tone={cloudStatus?.tone ?? NODE_TONE[node.state]}>
                  {statusLabel}
                </StatusText>
              }
              accessory={
                <PacMorphIcon
                  name={expanded ? "down" : "right"}
                  className="text-muted-foreground"
                />
              }
            />
          </button>
        ) : (
          <div className="flex flex-wrap items-center gap-3.5 px-5 py-4">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-foreground/10 bg-secondary/60">
              <LaptopIcon className="size-4 text-foreground/80" />
            </span>
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="truncate text-sm font-semibold text-foreground">
                  {node.hostname ?? gt`This device`}
                </span>
                <MiniBadge>{gt`This device`}</MiniBadge>
                <StatusText tone={cloudStatus?.tone ?? NODE_TONE[node.state]}>
                  {statusLabel}
                </StatusText>
              </div>
              <span className={cn("text-xs text-muted-foreground", !expanded && "truncate")}>
                {summary}
              </span>
            </div>
            {copyAddress}
            {retry}
            <button
              type="button"
              aria-expanded={expanded}
              aria-label={expanded ? gt`Collapse` : gt`Expand`}
              onClick={() => setExpanded((value) => !value)}
              className="flex size-8 pointer-coarse:size-11 items-center justify-center rounded-full text-muted-foreground hover:bg-foreground/6 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
            >
              <PacMorphIcon name={expanded ? "down" : "right"} />
            </button>
          </div>
        )}

        {props.visual && retry ? (
          <div className="flex flex-wrap items-center justify-center gap-2 px-4 pb-4">{retry}</div>
        ) : null}
        {progress !== null ? (
          <ConnectionProgressBar
            progress={progress}
            className={props.visual ? "px-4 pb-4" : "px-5 pb-4"}
          />
        ) : null}

        {expanded ? (
          <div className="flex flex-col border-t border-foreground/6 px-5 py-2 [&>:last-child]:border-b-0">
            {controls}
            <BootOnlineRow node={node} Row={SettingsLine} />
            {props.visual ? (
              <CollapsibleSettingsBlock title={gt`Advanced`}>
                {node.address ? (
                  <SettingsLine
                    title={node.address}
                    control={
                      <CopyPillButton
                        compact
                        text={node.address}
                        label={gt`Copy IP`}
                        copiedLabel={gt`Copied`}
                        ariaLabel={gt`Copy private network IP`}
                      />
                    }
                  />
                ) : null}
                <GatewayControlRow node={node} />
                {props.extraBody}
                <ConnectionLogList node={node} computerId={computerId} progress={progress} />
              </CollapsibleSettingsBlock>
            ) : (
              <>
                <GatewayControlRow node={node} />
                {props.extraBody}
              </>
            )}
          </div>
        ) : null}
      </div>
      <div
        className={cn(
          "rounded-pac-card",
          (!props.visual || expanded) && "border border-foreground/10 bg-card px-3",
        )}
      >
        <CloudControlActivityList
          node={node}
          collapseHistory
          showHistory={!props.visual || expanded}
        />
        {props.visual ? null : (
          <div className="border-t border-foreground/6 px-2">
            <ConnectionLogList node={node} computerId={computerId} progress={progress} />
          </div>
        )}
      </div>
    </div>
  );
}

export function ComputerTileContent(props: {
  readonly icon: ReactNode;
  readonly title: string;
  readonly status: ReactNode;
  readonly accessory?: ReactNode;
}) {
  return (
    <>
      <span
        aria-hidden
        className="m-2 grid h-28 place-items-center rounded-lg bg-secondary/65 text-foreground/75"
      >
        {props.icon}
      </span>
      <span className="flex min-w-0 items-center justify-between gap-3 px-4 pt-1 pb-3">
        <span className="grid min-w-0 gap-1">
          <span className="truncate text-sm font-semibold">{props.title}</span>
          {props.status}
        </span>
        {props.accessory}
      </span>
    </>
  );
}

/** Device card for another account device on the private network (without a NODES hardware card). */
export function AccountOnlyDeviceCard({
  item,
  computerName,
  visual,
  action,
  footer,
}: {
  readonly item: Exclude<UnifiedOtherDevice, { kind: "hardware" }>;
  readonly computerName?: string | null;
  readonly visual?: boolean;
  /** Next to the device's name (remote control). */
  readonly action?: ReactNode;
  /** Under the device's row, always shown (its version). */
  readonly footer?: ReactNode;
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const { accountLine: line, reach, title } = item;
  const description = item.kind === "linked" ? item.device.hostname : item.accountLine.description;
  const reachStatus = useCloudReachStatus(reach, computerName);
  const online = reach === null ? line?.device.online : item.online;
  const status = (
    <StatusText tone={reachStatus?.tone ?? (online ? "ok" : "off")}>
      {reachStatus?.label ?? (online ? gt`Online` : gt`Offline`)}
    </StatusText>
  );
  return (
    <div className="rounded-pac-card border border-foreground/10 bg-card">
      {visual ? (
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
          className="block w-full rounded-pac-card text-left outline-none hover:bg-foreground/3 focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <ComputerTileContent
            icon={<MonitorIcon size={44} strokeWidth={1.75} />}
            title={title}
            status={status}
            accessory={
              <PacMorphIcon name={expanded ? "down" : "right"} className="text-muted-foreground" />
            }
          />
        </button>
      ) : null}
      {!visual || expanded ? (
        <div className="flex flex-wrap items-center gap-3.5 px-5 py-4">
          {visual ? (
            <span className="min-w-0 flex-1 text-xs text-muted-foreground">{description}</span>
          ) : (
            <>
              <span className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-foreground/10 bg-secondary/60">
                <MonitorIcon className="size-4 text-foreground/80" />
              </span>
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="truncate text-sm font-semibold text-foreground">{title}</span>
                  {status}
                </div>
                <span className="truncate text-xs text-muted-foreground">{description}</span>
              </div>
            </>
          )}
          {action}
          {line?.device.address ? (
            <CopyPillButton
              compact
              text={line.device.address}
              label={gt`Copy IP`}
              copiedLabel={gt`Copied`}
              ariaLabel={gt`Copy IP for ${{ device: title }}`}
            />
          ) : null}
          {line ? (
            <AccountDeviceRemoval line={line}>
              {(open) => (
                <PillButton
                  tone="danger"
                  onClick={open}
                  aria-label={gt`Remove ${{ device: title }}`}
                >
                  <T>Remove</T>
                </PillButton>
              )}
            </AccountDeviceRemoval>
          ) : null}
        </div>
      ) : null}
      {footer ? <div className="border-t border-foreground/6 px-5">{footer}</div> : null}
    </div>
  );
}
