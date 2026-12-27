import { appUsage } from "../analytics";
import type { EnvironmentId } from "@t3tools/contracts";
import {
  PAC_SCREEN_MAX_TABS,
  isScreenTargetId,
  type PacLinkedDevice,
  type PacRemoteScreenBridge,
  type PacScreenMode,
  type PacScreenTab,
} from "@t3tools/pac-contracts";
import { useGT } from "gt-react";
import { Columns2Icon, Grid2X2Icon, MonitorIcon, PlusIcon, XIcon } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode, type RefCallback } from "react";
import {
  Menu,
  MenuItem,
  MenuPopup,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "~/components/ui/menu";
import { useStableCallback } from "~/hooks/useStableCallback";
import { cn } from "~/lib/utils";
import { usePacSnapshot } from "../account/pacAccountStore";
import { remoteScreenBlocker } from "../connection/remoteScreenAccess";
import { findLocalLinkedDevice, localDeviceIdentity } from "../workspace/computerLink.logic";
import { usePacComputerLink } from "../workspace/useComputerLink";

export type RemoteTab = Pick<PacLinkedDevice, "id" | "slug" | "name"> & {
  readonly mode: PacScreenMode;
};
export type RemoteSessionControls = {
  readonly foreground: boolean;
  readonly wall: boolean;
  readonly expanded: boolean;
  readonly disconnect: RefCallback<() => void>;
  readonly onReconnect?: () => void;
  readonly open: () => void;
  readonly next: (() => void) | undefined;
  readonly onCompact: (compact: boolean) => void;
};

const button =
  "flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-full px-2 text-xs text-muted-foreground hover:bg-foreground/6 hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-pressed:bg-foreground/10 aria-pressed:text-foreground disabled:opacity-40";

/** Fetch the list only after an explicit request. Opening the list or wall never requests a screen. */
function DeviceChoices(props: {
  environmentId: EnvironmentId;
  mode: PacScreenMode;
  tabs: readonly RemoteTab[];
  choose: (device: RemoteTab) => void;
}) {
  const gt = useGT();
  const { state, loading, reload, error } = usePacComputerLink(props.environmentId);
  const snapshot = usePacSnapshot();
  const devices = state?.available ? state.devices : [];
  const self = findLocalLinkedDevice(devices, localDeviceIdentity(snapshot?.deviceNode));
  const choices = devices.filter(
    (d) =>
      d.id !== self?.id &&
      isScreenTargetId(d.id) &&
      !props.tabs.some((entry) => entry.id === d.id) &&
      devices.filter((other) => other.slug === d.slug || other.id === d.id).length === 1 &&
      !remoteScreenBlocker(d, null, "view"),
  );
  if (!choices.length) {
    if (loading) return <MenuItem disabled>{gt`Connecting…`}</MenuItem>;
    if (error) return <MenuItem onClick={reload}>{gt`Retry`}</MenuItem>;
    return <MenuItem disabled>{gt`No other devices are available.`}</MenuItem>;
  }
  return choices.map(({ id, slug, name, ...rest }) => {
    const select = (mode: PacScreenMode) => props.choose({ id, slug, name, mode });
    const label = (
      <>
        <MonitorIcon />
        <span className="min-w-0 truncate">{name}</span>
      </>
    );
    if (props.mode === "view" || remoteScreenBlocker(rest, null, "control")) {
      return (
        <MenuItem key={id} onClick={() => select("view")}>
          {label}
          <span className="ml-auto text-xs text-muted-foreground">{gt`View only`}</span>
        </MenuItem>
      );
    }
    return (
      <MenuSub key={id}>
        <MenuSubTrigger>{label}</MenuSubTrigger>
        <MenuSubPopup>
          <MenuItem onClick={() => select("control")}>{gt`Control`}</MenuItem>
          <MenuItem onClick={() => select("view")}>{gt`View only`}</MenuItem>
        </MenuSubPopup>
      </MenuSub>
    );
  });
}

/** Fit as much of each landscape desktop as possible, including on a portrait display. */
function useWallLayout(count: number, active: boolean) {
  const [aspect, setAspect] = useState(16 / 9);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the standalone window can move between landscape and portrait displays
  useEffect(() => {
    if (!active) return;
    const resize = () => setAspect(window.innerWidth / Math.max(1, window.innerHeight - 42));
    resize();
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, [active]);
  if (!active) return undefined;
  let columns = 1,
    best = 0;
  for (let n = 1; n <= count; n++) {
    const width = Math.min(aspect / n, 16 / 9 / Math.ceil(count / n));
    if (width >= best) {
      best = width;
      columns = n;
    }
  }
  const rows = Math.ceil(count / columns);
  const width = "(100vw - " + (columns + 1) * 8 + "px) / " + columns;
  const height = "(100dvh - " + (42 + (rows + 1) * 8) + "px) / " + rows;
  return {
    gridTemplateColumns:
      "repeat(" + columns + ", minmax(0,min(" + width + ", (" + height + ") * 16 / 9)))",
    gridTemplateRows:
      "repeat(" + rows + ", minmax(0,min(" + height + ", (" + width + ") * 9 / 16)))",
  };
}

async function setNativeTab(
  bridge: PacRemoteScreenBridge | null,
  environmentId: EnvironmentId,
  { id: deviceId, slug, mode }: RemoteTab,
  open: boolean,
) {
  try {
    return (await bridge?.setSessionTab?.(environmentId, { deviceId, slug, mode }, open)) === true;
  } catch {
    // The renderer or its native bridge may already be closing.
    return false;
  }
}

/** Keep a single keyed surface per approved session. Switching tabs or entering the wall
 * must never reopen an approved screen or create a second control request. */
export function RemoteSessions(props: {
  readonly initial: RemoteTab;
  readonly environmentId: EnvironmentId;
  readonly bridge: PacRemoteScreenBridge | null;
  readonly onClose: () => void;
  readonly render: (
    tab: RemoteTab,
    controls: RemoteSessionControls,
    close: () => void,
  ) => ReactNode;
}) {
  const gt = useGT();
  const id = useId();
  const [tabs, setTabs] = useState(() => [props.initial]);
  const disconnect = useRef(new Map<string, () => void>());
  const [selected, setSelected] = useState(props.initial.id);
  const [expanded, setExpanded] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [wall, setWall] = useState(false);
  const [compact, setCompact] = useState(false);
  const [failed, setFailed] = useState(false);
  const pending = useRef(false);
  const opened = useRef(new Set<RemoteTab>());
  const mounted = useRef(false);
  const strip = useRef<HTMLDivElement>(null);
  const { environmentId, bridge } = props;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- extra device pins are valid only while their original workspace is mounted
  useEffect(() => {
    mounted.current = true;
    const pins = opened.current;
    return () => {
      mounted.current = false;
      for (const tab of pins) void setNativeTab(bridge, environmentId, tab, false);
      pins.clear();
    };
  }, [bridge, environmentId]);
  const select = (target: string, focusTab = false) => {
    setSelected(target);
    setWall(false);
    setChoosing(false);
    window.requestAnimationFrame(() => {
      const tab = strip.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
      tab?.scrollIntoView({ block: "nearest", inline: "nearest" });
      if (focusTab) tab?.focus({ preventScroll: true });
      else if (!document.querySelector('[role="menu"]'))
        document
          .getElementById(id + target)
          ?.querySelector<HTMLCanvasElement>('canvas[role="application"]')
          ?.focus({ preventScroll: true });
    });
  };
  const activate = useStableCallback(({ deviceId, mode, slug }: PacScreenTab) => {
    if (tabs.some((tab) => tab.id === deviceId && tab.mode === mode && tab.slug === slug))
      select(deviceId);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the desktop device picker may refocus an existing tab in this window
  useEffect(() => bridge?.onSelectTab?.(activate), [bridge, activate]);
  const choose = async (tab: RemoteTab) => {
    if (pending.current || tabs.length >= PAC_SCREEN_MAX_TABS || tabs.some((t) => t.id === tab.id))
      return;
    if (props.initial.mode === "view" && tab.mode !== "view") return;
    setFailed(false);
    if (bridge?.standaloneWindow && (tab.mode === "control" || bridge.setSessionTab)) {
      pending.current = true;
      const granted = await setNativeTab(bridge, environmentId, tab, true);
      pending.current = false;
      if (!granted) {
        if (mounted.current) setFailed(true);
        return;
      }
      if (!mounted.current) {
        void setNativeTab(bridge, environmentId, tab, false);
        return;
      }
      opened.current.add(tab);
    }
    appUsage(environmentId).action(`remote_${tab.mode}_requested`);
    setTabs((current) => [...current, tab]);
    select(tab.id);
  };
  const close = useStableCallback((tab: RemoteTab) => {
    if (!tabs.includes(tab)) return;
    if (opened.current.delete(tab) || (bridge?.standaloneWindow && tab.id === props.initial.id))
      void setNativeTab(bridge, environmentId, tab, false);
    if (tabs.length === 1) return props.onClose();
    const remaining = tabs.filter((t) => t !== tab);
    setTabs(remaining);
    if (remaining.length === 1) setWall(false);
    if (tab.id === selected)
      select(remaining[Math.min(tabs.indexOf(tab), remaining.length - 1)]!.id);
  });
  const requestClose = (tab: RemoteTab) => {
    const finish = disconnect.current.get(tab.id);
    if (finish) finish();
    else close(tab);
  };
  const move = useStableCallback((from: string, amount: number, focusTab: boolean = false) => {
    const i = tabs.findIndex((t) => t.id === from);
    select(tabs[(i + amount + tabs.length) % tabs.length]!.id, focusTab);
  });
  const register = useStableCallback((target: string, finish: (() => void) | null) => {
    if (finish) disconnect.current.set(target, finish);
    else disconnect.current.delete(target);
  });
  const visible = expanded && !compact;
  const layout = useWallLayout(tabs.length, wall);
  return (
    <div
      className="flex h-dvh min-w-0 flex-col overflow-hidden bg-background text-foreground"
      data-pac-sessions=""
    >
      {visible && (
        <div
          data-pac-native-titlebar=""
          className="flex min-w-0 shrink-0 items-center gap-1 border-b border-foreground/10 px-2 py-1"
        >
          <div
            ref={strip}
            role="tablist"
            aria-label={gt`Device tabs`}
            data-pac-titlebar-control=""
            className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto"
          >
            {tabs.map((tab) => {
              const active = selected === tab.id;
              return (
                <div
                  key={tab.id}
                  className={cn(
                    "flex min-w-0 shrink-0 items-center rounded-full pr-1 text-xs",
                    active && !wall
                      ? "bg-foreground/10 text-foreground"
                      : "text-muted-foreground hover:bg-foreground/5",
                  )}
                >
                  <button
                    type="button"
                    role="tab"
                    id={id + "-tab-" + tab.id}
                    aria-controls={id + tab.id}
                    aria-selected={active && !wall}
                    tabIndex={active ? 0 : -1}
                    onClick={() => select(tab.id)}
                    onKeyDown={(event) => {
                      const key = event.key;
                      if (key === "ArrowLeft" || key === "ArrowRight")
                        move(tab.id, key === "ArrowRight" ? 1 : -1, true);
                      else if (key === "Home" || key === "End")
                        select(tabs[key === "Home" ? 0 : tabs.length - 1]!.id, true);
                      else if (key === "Delete") requestClose(tab);
                      else return;
                      event.stopPropagation();
                      event.preventDefault();
                    }}
                    className="flex h-8 max-w-48 min-w-0 items-center gap-1.5 rounded-full px-2.5 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  >
                    <MonitorIcon className="size-3.5 shrink-0" />
                    <span className="truncate">{tab.name}</span>
                  </button>
                  <button
                    type="button"
                    aria-label={gt`Disconnect ${{ device: tab.name }}`}
                    onClick={() => requestClose(tab)}
                    className="grid size-6 shrink-0 place-items-center rounded-full hover:bg-foreground/10 focus-visible:bg-foreground/10"
                  >
                    <XIcon className="size-3.5" />
                  </button>
                </div>
              );
            })}
          </div>
          <Menu open={choosing} onOpenChange={setChoosing}>
            <MenuTrigger
              data-pac-titlebar-control=""
              aria-label={gt`Add a device`}
              render={<button type="button" className={button} />}
              disabled={tabs.length >= PAC_SCREEN_MAX_TABS}
            >
              <PlusIcon className="size-4" />
            </MenuTrigger>
            <MenuPopup align="end" className="max-w-80">
              {choosing && (
                <DeviceChoices
                  environmentId={environmentId}
                  mode={props.initial.mode}
                  tabs={tabs}
                  choose={(tab) => void choose(tab)}
                />
              )}
            </MenuPopup>
          </Menu>
          {tabs.length > 1 ? (
            <button
              type="button"
              data-pac-titlebar-control=""
              aria-pressed={wall}
              aria-label={gt`Screen wall`}
              onClick={() => setWall(!wall)}
              className={button}
            >
              <Grid2X2Icon className="size-4" />
              <span className="hidden sm:inline">{gt`Screen wall`}</span>
            </button>
          ) : (
            <button
              type="button"
              data-pac-titlebar-control=""
              aria-label={gt`Hide device tabs`}
              onClick={() => setExpanded(false)}
              className={button}
            >
              <Columns2Icon className="size-4" />
            </button>
          )}
        </div>
      )}
      {failed && (
        <span
          role="status"
          className="px-4 py-2 text-xs text-warning"
        >{gt`Could not open a new device tab.`}</span>
      )}
      <div
        className={cn(
          "min-h-0 flex-1",
          wall
            ? "grid place-content-center gap-2 overflow-hidden bg-foreground/[0.025] p-2"
            : "flex",
        )}
        style={layout}
      >
        {tabs.map((tab) => {
          const foreground = selected === tab.id && !wall && !choosing;
          return (
            <div
              key={tab.id}
              id={id + tab.id}
              role={visible && !wall ? "tabpanel" : undefined}
              aria-labelledby={visible && !wall ? id + "-tab-" + tab.id : undefined}
              className={cn(
                "relative min-h-0 min-w-0 flex-1 overflow-hidden",
                wall && "rounded-xl border border-border bg-black",
                !wall && selected !== tab.id && "hidden",
              )}
            >
              <div inert={!foreground} className="flex size-full min-h-0 flex-col">
                {props.render(
                  tab,
                  {
                    foreground,
                    wall,
                    expanded: visible,
                    disconnect: (finish) => register(tab.id, finish),
                    onReconnect: () => {
                      if (foreground && bridge?.standaloneWindow && tab.mode === "control")
                        void setNativeTab(bridge, environmentId, tab, true);
                    },
                    open: () => {
                      setExpanded(true);
                      setChoosing(true);
                    },
                    next: tabs.length > 1 ? () => move(tab.id, 1) : undefined,
                    onCompact: setCompact,
                  },
                  () => close(tab),
                )}
              </div>
              {wall && (
                <button
                  type="button"
                  className="absolute inset-0 z-40 flex items-end rounded-xl p-2 outline-none hover:ring-2 hover:ring-inset hover:ring-foreground/30 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  onClick={() => select(tab.id)}
                >
                  <span className="truncate rounded-full bg-black/65 px-2.5 py-1 text-xs text-white">
                    {tab.name}
                  </span>
                </button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
