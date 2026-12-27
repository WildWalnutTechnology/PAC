import { useGT } from "gt-react";
import { ChevronDownIcon } from "lucide-react";
import { useEffect, useEffectEvent, useImperativeHandle, useState, type Ref } from "react";
import { createPortal } from "react-dom";

import {
  Combobox,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxSearchInput,
  ComboboxTrigger,
} from "~/components/ui/combobox";
import { Input } from "~/components/ui/input";
import { Switch } from "~/components/ui/switch";

import type { ScreenInput } from "../connection/remoteScreenSession";
import { PillButton } from "../settings/ui";
import { RemoteTouchPad } from "./RemoteTouchPad";
import {
  gamepadInput,
  PAD_ACTIONS,
  PAD_CONTROLS,
  PAD_LAYOUTS,
  PAD_PROFILE_NAME_LIMIT,
  PAD_PROFILE_SLOTS,
  type PadCursor,
  type PadLayout,
  type PadProfiles,
  parsePadProfiles,
} from "./remoteGamepad.logic";

interface RemoteGamepadProps {
  readonly deviceId: string;
  readonly sessionKey: number;
  readonly active: boolean;
  readonly send: (input: ScreenInput) => void;
  readonly onCursor?: ((point: PadCursor | null) => void) | undefined;
  readonly touch?: {
    readonly target: HTMLElement | null;
    readonly allowed: boolean;
    readonly active: boolean;
    readonly showScreen: () => void;
    readonly open?: Ref<() => void>;
  };
}

export function RemoteGamepad(props: RemoteGamepadProps) {
  return <GamepadSettings key={`${props.deviceId}:${props.sessionKey}`} {...props} />;
}

function GamepadSettings(props: RemoteGamepadProps) {
  const gt = useGT();
  const storageKey = `pac:gamepad:v1:${props.deviceId}`;
  const [settings, setSettings] = useState(() => {
    try {
      return parsePadProfiles(window.localStorage.getItem(storageKey));
    } catch {
      return parsePadProfiles(null);
    }
  });
  const { active, profiles } = settings;
  const profile = profiles[active]!;
  const { layout } = profile;
  const [enabled, setEnabled] = useState(false);
  const [touch, setTouch] = useState(false);
  const [status, setStatus] = useState<"waiting" | "connected" | "blocked" | "disconnected">(
    "waiting",
  );
  const showTouch = () => {
    if (!props.touch?.allowed || !props.touch.target) return;
    setTouch(true);
    setEnabled(false);
    setStatus("waiting");
    props.touch.showScreen();
  };
  useImperativeHandle(props.touch?.open, () => showTouch);
  const [editing, setEditing] = useState(false);
  const supported = typeof navigator.getGamepads === "function";
  const send = useEffectEvent(props.send);
  const cursor = useEffectEvent((point: PadCursor | null) => props.onCursor?.(point));
  const save = (next: PadProfiles) => {
    setSettings(next);
    try {
      window.localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      // The mapping still works for this session if storage is blocked.
    }
  };
  const edit = (change: Partial<typeof profile>) =>
    save({ active, profiles: profiles.with(active, { ...profile, ...change }) });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- only an opted-in session may detect a gamepad and forward its events
  useEffect(() => {
    if (!enabled) return;
    const input = gamepadInput(layout, send, cursor);
    const listeners = new AbortController();
    const options = { signal: listeners.signal };
    let handle: number | undefined;
    let selected: number | undefined;
    const pause = () => {
      if (handle !== undefined) cancelAnimationFrame(handle);
      handle = undefined;
      input.reset();
    };
    const stop = (reason: "disconnected" | "blocked") => {
      pause();
      listeners.abort();
      setStatus(reason);
      setEnabled(false);
    };
    const read = () => {
      try {
        return navigator.getGamepads();
      } catch {
        stop("blocked");
        return null;
      }
    };
    const frame = (time: number) => {
      handle = undefined;
      if (document.hidden || !document.hasFocus()) return pause();
      const pads = read();
      if (!pads || selected === undefined) return;
      const pad = pads[selected];
      if (!pad?.connected || pad.mapping !== "standard") return stop("disconnected");
      input.sample(pad, time);
      handle = requestAnimationFrame(frame);
    };
    const resume = () => {
      if (document.hidden || !document.hasFocus()) return pause();
      if (selected === undefined) {
        const pads = read();
        if (!pads) return;
        selected = pads.find((pad) => pad?.connected && pad.mapping === "standard")?.index;
        setStatus(selected === undefined ? "waiting" : "connected");
      }
      if (props.active && selected !== undefined && handle === undefined)
        handle = requestAnimationFrame(frame);
    };
    window.addEventListener("gamepadconnected", resume, options);
    window.addEventListener(
      "gamepaddisconnected",
      (event) => {
        if (selected === event.gamepad.index) stop("disconnected");
      },
      options,
    );
    window.addEventListener("focus", resume, options);
    window.addEventListener("blur", pause, options);
    document.addEventListener("visibilitychange", resume, options);
    resume();
    return () => {
      pause();
      listeners.abort();
    };
  }, [enabled, props.active, layout]);

  return (
    <div className="flex min-w-0 flex-col gap-2">
      {props.touch && (
        <label className="flex min-h-9 items-center justify-between gap-3 text-sm pointer-coarse:min-h-11">
          {gt`On-screen gamepad`}
          <Switch
            size="pac"
            aria-label={gt`On-screen gamepad`}
            checked={touch}
            disabled={!touch && !props.touch.allowed}
            onCheckedChange={(next) => {
              if (next) showTouch();
              else setTouch(false);
            }}
          />
        </label>
      )}
      {touch &&
        props.touch?.target &&
        props.touch.active &&
        createPortal(
          <RemoteTouchPad
            deviceId={props.deviceId}
            active
            layout={layout}
            send={props.send}
            onCursor={props.onCursor}
            onClose={() => setTouch(false)}
          />,
          props.touch.target,
        )}
      <label className="flex min-h-9 items-center justify-between gap-3 text-sm pointer-coarse:min-h-11">
        {gt`Gamepad mapping`}
        <Switch
          size="pac"
          aria-label={gt`Gamepad mapping`}
          checked={enabled}
          disabled={!supported}
          onCheckedChange={(next) => {
            setStatus("waiting");
            setEnabled(next);
            if (next) setTouch(false);
          }}
        />
      </label>
      <p role="status" className="text-xs leading-4 text-muted-foreground">
        {!supported || status === "blocked"
          ? gt`This window cannot access gamepads.`
          : status === "disconnected"
            ? gt`Gamepad disconnected. Reconnect it and turn mapping back on.`
            : enabled && status === "waiting"
              ? gt`Connect a standard gamepad, then press and release a button.`
              : enabled && !props.active
                ? gt`Gamepad connected. Return to the remote screen to play.`
                : gt`The left stick sends keys. The right stick moves the pointer.`}
      </p>
      {(supported || props.touch) && (
        <>
          <div className="grid gap-1.5">
            <span className="text-xs text-muted-foreground">{gt`Button profiles`}</span>
            <div role="group" aria-label={gt`Button profiles`} className="grid grid-cols-4 gap-1">
              {PAD_PROFILE_SLOTS.map((slot, index) => {
                const label = profiles[index]!.name.trim() || String(slot);
                return (
                  <PillButton
                    key={slot}
                    className="min-w-0 px-1.5 text-xs"
                    tone={active === index ? "primary" : "ghost"}
                    aria-pressed={active === index}
                    title={label}
                    onClick={() => save({ active: index, profiles })}
                  >
                    <bdi className="truncate">{label}</bdi>
                  </PillButton>
                );
              })}
            </div>
          </div>
          <div className="flex flex-wrap gap-1">
            <PillButton
              className="px-2.5 text-xs"
              tone="ghost"
              aria-expanded={editing}
              onClick={() => setEditing(!editing)}
            >
              {editing ? gt`Hide mapping` : gt`Customize buttons`}
              <ChevronDownIcon className={editing ? "rotate-180" : undefined} />
            </PillButton>
          </div>
          {editing && (
            <>
              <Input
                key={active}
                aria-label={gt`Profile name`}
                placeholder={gt`Profile name`}
                autoComplete="off"
                maxLength={PAD_PROFILE_NAME_LIMIT}
                value={profile.name}
                onChange={(event) => edit({ name: event.currentTarget.value })}
              />
              <PadEditor layout={layout} onChange={(next) => edit({ layout: next })} />
            </>
          )}
        </>
      )}
    </div>
  );
}

function PadEditor(props: {
  readonly layout: PadLayout;
  readonly onChange: (next: PadLayout) => void;
}) {
  const gt = useGT();
  const labels: Record<string, string> = {
    None: gt`Unassigned`,
    MouseLeft: gt`Left click`,
    MouseMiddle: gt`Middle click`,
    MouseRight: gt`Right click`,
    ArrowUp: "↑",
    ArrowDown: "↓",
    ArrowLeft: "←",
    ArrowRight: "→",
    ShiftLeft: "Shift",
    ControlLeft: "Ctrl",
    AltLeft: "Alt",
  };
  const actionLabel = (key: string) => labels[key] ?? key.replace(/^(Key|Digit)/u, "");
  return (
    <>
      <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
        {gt`Reset layout`}
        <PillButton className="px-3 text-xs" onClick={() => props.onChange(PAD_LAYOUTS.wasd)}>
          {gt`WASD`}
        </PillButton>
        <PillButton className="px-3 text-xs" onClick={() => props.onChange(PAD_LAYOUTS.arrows)}>
          {PAD_LAYOUTS.arrows.slice(-4).map(actionLabel).join(" ")}
        </PillButton>
      </div>
      <div className="grid grid-cols-2 gap-1.5">
        {PAD_CONTROLS.map((button, index) => {
          const value = props.layout[index] ?? "None";
          return (
            <Combobox
              key={button}
              items={PAD_ACTIONS}
              itemToStringLabel={actionLabel}
              value={value}
              onValueChange={(next) => {
                if (next && PAD_ACTIONS.includes(next))
                  props.onChange(props.layout.with(index, next));
              }}
            >
              <ComboboxTrigger
                render={
                  <PillButton className="min-w-0 justify-between gap-1 rounded-lg px-2 text-xs" />
                }
                aria-label={gt`Map gamepad button ${{ button }}`}
              >
                <span className="shrink-0">{button}</span>
                <span className="truncate font-normal text-muted-foreground">
                  {actionLabel(value)}
                </span>
              </ComboboxTrigger>
              <ComboboxPopup data-pac-single-choice="">
                <ComboboxSearchInput placeholder={gt`Find a key or mouse button`} />
                <ComboboxEmpty>{gt`No matching keys`}</ComboboxEmpty>
                <ComboboxList scrollAreaClassName="max-h-60">
                  {(key: string) => (
                    <ComboboxItem key={key} value={key}>
                      {actionLabel(key)}
                    </ComboboxItem>
                  )}
                </ComboboxList>
              </ComboboxPopup>
            </Combobox>
          );
        })}
      </div>
    </>
  );
}
