import type { EnvironmentId } from "@t3tools/contracts";
import {
  isScreenTargetId,
  type PacComputerLinkState,
  type PacLinkedDevice,
  type PacRemoteWindowAction,
} from "@t3tools/pac-contracts";
import { useGT, useLocale } from "gt-react";
import {
  EllipsisIcon,
  EyeIcon,
  FolderSyncIcon,
  MonitorIcon,
  PowerIcon,
  StarIcon,
  StarOffIcon,
  TerminalIcon,
  Trash2Icon,
} from "lucide-react";
import { useState } from "react";

import {
  Command,
  CommandGroup,
  CommandGroupLabel,
  CommandInput,
  CommandItem,
  CommandList,
} from "~/components/ui/command";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "~/components/ui/menu";
import { CloudComputerActions } from "../remote/CloudComputerActions";
import { DeviceForwardDialog, ForwardMenuItem } from "../remote/DevicePortForwards";
import { useOpenRemoteScreen } from "../remote/openRemoteScreen";
import { AssistanceButton } from "../remote/AssistanceButton";
import { LockClientButton } from "../remote/LockClientButton";
import { useTerminalAccess } from "../remote/RemoteTerminal";
import { canWakeDevice, WakeDeviceDialog } from "../remote/WakeDeviceDialog";
import { PillButton, Segmented } from "../settings/ui";
import { PacLocalTag } from "../shell/PacComputerFilter";
import { localDeviceIdentity } from "./computerLink.logic";
import { pacPlatformLabel } from "./computers.logic";
import { PacPlaceIcon } from "./PlaceIcon";
import {
  encodeDeviceRemoteTarget,
  offlineWakeTargets,
  type PacRemoteControlTarget,
  type PacRemotePickerTarget,
  type WakeTarget,
} from "./remoteControlTargets.logic";
import { useRemoteHistory } from "./remoteHistory";
import { usePacSnapshot } from "../account/pacAccountStore";

type Click = { readonly timeStamp: number };
type Filter = "all" | "favorites" | "recent";

export function RemoteDeviceMenu(props: {
  readonly environmentId: EnvironmentId;
  readonly device: PacLinkedDevice;
  readonly label: string;
  readonly screen?: "control" | "view" | "none";
  readonly open: (action: PacRemoteWindowAction, event: Click) => void;
  readonly favorite?: boolean | undefined;
  readonly onToggle?: (() => void) | undefined;
}) {
  const gt = useGT();
  const label = gt`Remote actions for ${{ device: props.label }}`;
  const terminal = useTerminalAccess(props);
  const [menuOpen, setMenuOpen] = useState(false);
  const [forwardOpen, setForwardOpen] = useState(false);
  const forwards = props.device.online && isScreenTargetId(props.device.id);
  const [wakeOpen, setWakeOpen] = useState(false);
  const wake = canWakeDevice(props.device);
  return (
    <>
      <Menu onOpenChange={setMenuOpen}>
        <MenuTrigger
          render={
            <PillButton
              tone="ghost"
              className="size-8 min-h-8 shrink-0 px-0 pointer-coarse:size-11"
              aria-label={label}
              title={label}
            />
          }
        >
          <EllipsisIcon />
        </MenuTrigger>
        <MenuPopup align="end">
          {(props.screen ?? "control") === "control" && (
            <MenuItem onClick={(event) => props.open("control", event)}>
              <MonitorIcon />
              {gt`Remote control`}
            </MenuItem>
          )}
          {props.screen !== "none" && (
            <MenuItem onClick={(event) => props.open("view", event)}>
              <EyeIcon />
              {gt`View only`}
            </MenuItem>
          )}
          <MenuItem onClick={(event) => props.open("files", event)}>
            <FolderSyncIcon />
            {gt`Transfer files`}
          </MenuItem>
          {terminal && (
            <MenuItem onClick={(event) => props.open("terminal", event)}>
              <TerminalIcon />
              {gt`Remote terminal`}
            </MenuItem>
          )}
          {forwards && menuOpen && (
            <ForwardMenuItem
              environmentId={props.environmentId}
              onClick={() => setForwardOpen(true)}
            />
          )}
          {wake && (
            <MenuItem onClick={() => setWakeOpen(true)}>
              <PowerIcon />
              {props.device.online ? gt`Set up Wake-on-LAN` : gt`Wake computer`}
            </MenuItem>
          )}
          {props.onToggle && (
            <>
              <MenuSeparator />
              <MenuItem onClick={props.onToggle}>
                {props.favorite ? <StarOffIcon /> : <StarIcon />}
                {props.favorite ? gt`Remove from favorites` : gt`Add to favorites`}
              </MenuItem>
            </>
          )}
        </MenuPopup>
      </Menu>
      {forwards && forwardOpen && (
        <DeviceForwardDialog
          environmentId={props.environmentId}
          onClose={() => setForwardOpen(false)}
        />
      )}
      {wake && wakeOpen && (
        <WakeDeviceDialog
          device={props.device}
          environmentId={props.environmentId}
          open={wakeOpen}
          onOpenChange={setWakeOpen}
        />
      )}
    </>
  );
}

function WakeItem({
  target,
  link,
  localId,
}: {
  readonly target: WakeTarget;
  readonly link: PacComputerLinkState | null | undefined;
  readonly localId: string | undefined;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  return (
    <>
      <CommandItem
        className="min-w-0 flex-1 pointer-coarse:min-h-11"
        value={target.key}
        onClick={() => setOpen(true)}
      >
        <PacPlaceIcon kind="device" os={target.os} className="size-4 shrink-0" />
        <span className="min-w-0 flex-1 truncate">{target.label}</span>
        <PowerIcon className="size-3.5 shrink-0" />
        <span className="shrink-0 text-xs text-muted-foreground">{gt`Wake computer`}</span>
      </CommandItem>
      {open && (
        <WakeDeviceDialog
          device={target.device}
          environmentId={target.hostEnvironmentId}
          helpers={
            link?.canRelayWake && link.available ? link.devices.filter((d) => d.id !== localId) : []
          }
          open
          onOpenChange={setOpen}
        />
      )}
    </>
  );
}

function matchesQuery(target: PacRemotePickerTarget | WakeTarget, needle: string): boolean {
  return [
    target.label,
    target.os,
    pacPlatformLabel(target.os),
    target.kind === "cloud" ? target.platform : target.slug,
  ].some((part) => part?.toLowerCase().includes(needle));
}

export function RemoteTargetList(props: {
  readonly environmentId: EnvironmentId;
  readonly targets: readonly PacRemotePickerTarget[];
  readonly onSelect: (target: PacRemoteControlTarget, event: Click) => void;
  readonly onClose?: () => void;
  readonly inline?: boolean;
  readonly devicesOnly?: boolean;
  readonly links?: Readonly<Record<string, PacComputerLinkState | null>>;
}) {
  const gt = useGT();
  const locale = useLocale();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const history = useRemoteHistory(props.environmentId);
  const openRemote = useOpenRemoteScreen();
  const localId = localDeviceIdentity(usePacSnapshot()?.deviceNode)?.deviceId;
  const local = props.targets.find((target) => target.kind === "device" && target.isLocal);
  // A Mac without Accessibility is not a local control target, but can still share for viewing.
  const host = local?.kind === "device" ? local.hostEnvironmentId : props.environmentId;
  const linked = props.links?.[host];
  const localDevices = linked?.available
    ? linked.devices.filter((entry) => entry.id === localId)
    : [];
  const active = history ? filter : "all";
  const prefix = props.devicesOnly ? encodeDeviceRemoteTarget(props.environmentId, "") : undefined;
  const recent = history?.recent.filter(({ key }) => !prefix || key.startsWith(prefix)) ?? [];
  const needle = query.trim().toLowerCase();
  const offline =
    props.links && !props.devicesOnly && history
      ? offlineWakeTargets(props.targets, props.links, localId).filter(({ device }) =>
          canWakeDevice(device),
        )
      : [];
  const matched = [...props.targets, ...offline].filter((target) => matchesQuery(target, needle));
  const byKey = new Map(matched.map((target) => [target.key, target]));
  const filtered =
    active === "all"
      ? matched
      : (active === "recent" ? recent.map(({ key }) => key) : (history?.favorites ?? [])).flatMap(
          (key) => byKey.get(key) ?? [],
        );
  const groups =
    active === "all" && !props.devicesOnly
      ? [
          { label: gt`Cloud computers`, targets: filtered.filter((item) => item.kind === "cloud") },
          {
            label: gt`Devices`,
            targets: filtered.filter((item) => item.kind === "device" || item.kind === "tools"),
          },
          { label: gt`Offline`, targets: filtered.filter((item) => item.kind === "wake") },
        ]
      : [{ label: null, targets: filtered }];
  const open = (target: PacRemotePickerTarget, action: PacRemoteWindowAction, event: Click) => {
    if (target.kind === "tools" && action !== "files" && action !== "terminal") return;
    props.onClose?.();
    if (action === "control") {
      if (target.kind !== "tools") props.onSelect(target, event);
    } else {
      if (target.kind === "cloud" || target.isLocal) return;
      openRemote({
        environmentId: target.hostEnvironmentId,
        deviceId: target.deviceId,
        slug: target.slug,
        name: target.label,
        action,
        clickedAt: performance.timeOrigin + event.timeStamp,
      });
    }
  };

  const renderTarget = (target: PacRemotePickerTarget | WakeTarget) => {
    const favorite = history?.favorites.includes(target.key);
    const toggle = favorite
      ? gt`Remove ${{ device: target.label }} from favorites`
      : gt`Add ${{ device: target.label }} to favorites`;
    const record = active === "recent" ? recent.find((entry) => entry.key === target.key) : null;
    const mode =
      target.kind === "tools"
        ? "files"
        : target.kind === "device" && target.viewOnly
          ? "view"
          : (record?.mode ?? "control");
    return (
      <div key={target.key} className="flex items-center">
        {target.kind === "wake" ? (
          <WakeItem
            target={target}
            link={props.links?.[target.hostEnvironmentId]}
            localId={localId}
          />
        ) : (
          <CommandItem
            className="min-w-0 flex-1 pointer-coarse:min-h-11"
            value={target.key}
            onClick={(event) => open(target, mode, event)}
          >
            <PacPlaceIcon
              kind={target.kind === "tools" ? "device" : target.kind}
              os={target.os}
              badge={target.kind === "cloud"}
              className="size-4 shrink-0 text-muted-foreground"
            />
            <span className="min-w-0 flex-1">
              <span className="block truncate">{target.label}</span>
              {record && (
                <span className="block truncate text-xs text-muted-foreground tabular-nums">
                  {new Date(record.at).toLocaleString(locale, {
                    dateStyle: "short",
                    timeStyle: "short",
                  })}
                </span>
              )}
            </span>
            {target.kind === "device" && target.isLocal ? <PacLocalTag /> : null}
            <span className="shrink-0 text-xs text-muted-foreground">
              {mode === "files"
                ? gt`Transfer files`
                : mode === "view"
                  ? gt`View only`
                  : target.kind === "cloud"
                    ? gt`Cloud computer`
                    : (pacPlatformLabel(target.os) ?? target.os)}
            </span>
            <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-success" />
          </CommandItem>
        )}
        {target.kind === "cloud" && (
          <CloudComputerActions environmentId={target.environmentId} label={target.label} />
        )}
        {(target.kind === "device" || target.kind === "tools") && !target.isLocal && (
          <RemoteDeviceMenu
            device={target.device}
            screen={target.kind === "tools" ? "none" : target.viewOnly ? "view" : "control"}
            environmentId={target.hostEnvironmentId}
            label={target.label}
            open={(action, event) => open(target, action, event)}
          />
        )}
        {history && (
          <PillButton
            tone="ghost"
            className="size-8 min-h-8 shrink-0 px-0 text-muted-foreground aria-pressed:text-foreground pointer-coarse:size-11"
            title={toggle}
            aria-label={toggle}
            aria-pressed={favorite}
            onClick={() => history.toggleFavorite(target.key)}
          >
            <StarIcon fill={favorite ? "currentColor" : "none"} />
          </PillButton>
        )}
      </div>
    );
  };

  return (
    <Command
      mode="none"
      value={query}
      onValueChange={setQuery}
      aria-label={gt`Choose a computer to control`}
    >
      <CommandInput autoFocus={!props.inline} placeholder={gt`Search computers…`} />
      {history && (
        <div className="flex flex-wrap items-center justify-between gap-1 px-3 py-1">
          <Segmented<Filter>
            label={gt`Filter computers`}
            value={active}
            onChange={setFilter}
            options={[
              { value: "all", label: gt`All` },
              { value: "favorites", label: gt`Favorites` },
              { value: "recent", label: gt`Recent` },
            ]}
          />
          <div className="flex items-center gap-1">
            {active === "recent" && recent.length > 0 && (
              <PillButton
                tone="ghost"
                className="size-8 min-h-8 px-0 pointer-coarse:size-11"
                title={gt`Clear connection history`}
                aria-label={gt`Clear connection history`}
                onClick={() => history.clearRecent(prefix)}
              >
                <Trash2Icon />
              </PillButton>
            )}
            {!props.devicesOnly && <LockClientButton />}
          </div>
        </div>
      )}
      <CommandList className="min-h-0 max-h-80 overflow-y-auto">
        {filtered.length === 0 ? (
          <div role="status" className="px-3 py-6 text-center text-sm text-muted-foreground">
            {needle
              ? gt`No matching computers`
              : active === "favorites"
                ? gt`No favorite computers are online.`
                : active === "recent"
                  ? gt`No recent computers are online.`
                  : gt`No computers are available for remote control.`}
          </div>
        ) : (
          groups.map(
            (group) =>
              group.targets.length > 0 && (
                <CommandGroup key={group.label ?? active}>
                  {group.label && <CommandGroupLabel>{group.label}</CommandGroupLabel>}
                  {group.targets.map(renderTarget)}
                </CommandGroup>
              ),
          )
        )}
      </CommandList>
      {!props.devicesOnly && (
        <AssistanceButton
          environmentId={host}
          device={
            local?.kind === "device"
              ? local.device
              : localDevices.length === 1
                ? localDevices[0]
                : undefined
          }
        />
      )}
    </Command>
  );
}
