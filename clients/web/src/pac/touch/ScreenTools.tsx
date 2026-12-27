import type { PacLinkedDevice } from "@t3tools/pac-contracts";
import { useGT } from "gt-react";
import {
  Gamepad2Icon,
  KeyboardIcon,
  LayoutPanelTopIcon,
  LogOutIcon,
  MonitorIcon,
  MinimizeIcon,
  ZoomInIcon,
  SlidersHorizontalIcon,
  TouchpadIcon,
  WifiOffIcon,
  XIcon,
} from "lucide-react";
import { useImperativeHandle, useState, type ReactNode, type Ref, type RefObject } from "react";

import { usePacCompact } from "../shell/pacPhone";
import { PhoneScreenTools } from "./PhoneScreenTools";
import { ScreenStreamChoices, ScreenGestureHint, type TouchStream } from "./ScreenStreamChoices";
import { keyCombos } from "../connection/remoteScreenKeys";
import { ScreenKeyboard, type KeyTarget } from "./ScreenKeyboard";
import { desktopKeys } from "./screenKeys";
import "./screenTools.css";

interface TouchSurface {
  readonly keyboardRef?: Ref<HTMLDivElement>;
  readonly touchMode: "direct" | "trackpad";
  readonly setTouchMode: (mode: "direct" | "trackpad") => void;
  readonly zoomed: boolean;
  readonly toggleZoom: () => void;
}

/** Both margins can move the pointer. Label only the thumb area below the picture. */
export function ScreenTrackpad({
  surface,
  ...props
}: {
  readonly surface: RefObject<HTMLDivElement | null>;
  readonly aspect: number | null;
  readonly zoom: number;
}) {
  const gt = useGT();
  const height = props.aspect
    ? `max(0px, 50cqh - ${(50 * props.zoom) / props.aspect}cqw - 22px)`
    : 0;
  return (
    <div ref={surface} aria-hidden="true" className="pointer-events-none absolute inset-0">
      <div data-pac-trackpad-space="top" style={{ height }}>
        <div data-pac-trackpad-upper="" />
      </div>
      <div data-pac-trackpad-space="bottom" style={{ height }}>
        <div data-pac-trackpad="">
          <TouchpadIcon size={23} strokeWidth={1.5} />
          <span>{gt`Trackpad`}</span>
        </div>
      </div>
    </div>
  );
}

/** Leave the picture and controls in place while a fresh probe is in flight.
 * The disconnect button must remain reachable, including on the side rail. */
export function ScreenLinkNotice() {
  const gt = useGT();
  return (
    <div data-pac-screen-stalled="" role="status">
      <span>
        <WifiOffIcon size={18} aria-hidden="true" />
        {gt`Connection interrupted. Retrying…`}
      </span>
    </div>
  );
}

/** A read-only viewer keeps local zoom and session settings. It never mounts a
 * keyboard or shortcuts, including when control is revoked with a sheet open. */
export type ScreenToolsProps = KeyTarget & {
  readonly os: PacLinkedDevice["os"];
  readonly surface?: TouchSurface;
  readonly controls?: ReactNode;
  readonly stream?: TouchStream | undefined;
  readonly toggleKeyboard?: Ref<() => void>;
  readonly onShowGamepad?: (() => void) | undefined;
  readonly showDetails?: () => void;
  readonly roundTripMs?: number | null;
  readonly fps?: number | null;
  readonly resolution?: string | null;
  readonly browser?: boolean;
  readonly details?: { readonly content: ReactNode; readonly close: () => void } | null;
  readonly viewOnly?: boolean;
  readonly stalled?: boolean;
  readonly onDisconnect?: () => void;
};

export function ScreenTools(props: ScreenToolsProps) {
  const phone = usePacCompact();
  return phone ? (
    <PhoneScreenTools key={props.viewOnly ? "watching" : "control"} {...props} />
  ) : (
    <TabletScreenTools {...props} />
  );
}

function TabletScreenTools(props: ScreenToolsProps) {
  const gt = useGT();
  const [active, setActive] = useState<"keyboard" | "actions" | null>(null);
  const panel = props.details ? "details" : active;
  const setPanel = (next: typeof active) => {
    props.details?.close();
    setActive(next);
  };
  useImperativeHandle(props.toggleKeyboard, () => () => {
    if (!props.viewOnly && !props.stalled && panel !== "actions" && panel !== "details")
      setPanel(panel === "keyboard" ? null : "keyboard");
  });
  const sheet = panel === "details" ? gt`Connection details` : gt`Actions`;
  const { surface } = props;
  const trackpad = surface?.touchMode === "trackpad";
  const keys = desktopKeys(props.os);

  return (
    <>
      {!props.viewOnly && panel === "keyboard" && (
        <ScreenKeyboard
          keyboardRef={surface?.keyboardRef ?? null}
          stalled={props.stalled === true}
          mac={props.os === "darwin"}
          onKeys={props.onKeys}
          onPaste={props.onPaste}
          close={() => setPanel(null)}
        />
      )}
      {(panel === "actions" || panel === "details") && (
        <button
          type="button"
          aria-label={gt`Dismiss`}
          disabled={props.stalled}
          tabIndex={-1}
          data-pac-screen-dismiss=""
          onClick={() => setPanel(null)}
        />
      )}
      {(panel === "actions" || panel === "details") && (
        <section aria-label={sheet} data-pac-screen-actions="" key={panel} inert={props.stalled}>
          <div className="flex items-center justify-between">
            <h3 className="font-semibold">{sheet}</h3>
            {panel === "actions" && !props.stalled && props.roundTripMs != null && (
              <span className="ms-auto truncate px-2 text-xs text-white/70">
                {gt`Round trip`}{" "}
                <span className="text-white tabular-nums">{props.roundTripMs} ms</span>
              </span>
            )}
            <button
              type="button"
              className="grid size-11 shrink-0 place-items-center"
              onClick={() => setPanel(null)}
              aria-label={gt`Close`}
            >
              <XIcon size={18} />
            </button>
          </div>
          {props.details ? (
            props.details.content
          ) : (
            <>
              {surface && !props.viewOnly && (
                <>
                  <div data-pac-screen-mode="">
                    <button
                      type="button"
                      aria-pressed={!trackpad}
                      onClick={() => surface.setTouchMode("direct")}
                    >{gt`Direct touch`}</button>
                    <button
                      type="button"
                      aria-pressed={trackpad}
                      onClick={() => surface.setTouchMode("trackpad")}
                    >{gt`Trackpad`}</button>
                  </div>
                  <p className="mb-3 text-xs leading-5 text-white/70">
                    <ScreenGestureHint trackpad={trackpad} quick={!!props.toggleKeyboard} />
                  </p>
                </>
              )}
              {props.stream && (
                <ScreenStreamChoices
                  stream={props.stream}
                  resolution={props.resolution}
                  fps={props.fps}
                  stalled={props.stalled}
                />
              )}
              {props.controls}
              {!props.viewOnly && (
                <div data-pac-screen-combos="">
                  {props.onShowGamepad && (
                    <button
                      type="button"
                      className="col-span-2 flex items-center justify-center gap-2"
                      disabled={props.stalled}
                      onClick={() => {
                        setPanel(null);
                        props.onShowGamepad?.();
                      }}
                    >
                      <Gamepad2Icon size={18} />
                      {gt`On-screen gamepad`}
                    </button>
                  )}
                  {keyCombos(props.os).map((combo) => (
                    <button
                      key={combo.id}
                      type="button"
                      onClick={() => {
                        props.onKeys(combo.codes);
                        setPanel(null);
                      }}
                    >
                      {combo.label.replace("⌥", "Alt").replace("⌃", "Ctrl")}
                    </button>
                  ))}
                </div>
              )}
            </>
          )}
        </section>
      )}
      <div
        data-pac-screen-tools=""
        role="toolbar"
        aria-label={props.viewOnly ? gt`View only` : gt`Remote control`}
      >
        <button
          type="button"
          aria-expanded={panel === "actions"}
          disabled={props.stalled}
          onClick={() => setPanel(panel === "actions" ? null : "actions")}
        >
          <SlidersHorizontalIcon />
          <span>{gt`Actions`}</span>
        </button>
        {!props.viewOnly && (
          <button
            type="button"
            aria-expanded={panel === "keyboard"}
            disabled={props.stalled}
            onClick={() => setPanel(panel === "keyboard" ? null : "keyboard")}
          >
            <KeyboardIcon />
            <span>{gt`Keyboard`}</span>
          </button>
        )}
        {surface && (
          <button
            type="button"
            disabled={props.stalled}
            onClick={() => {
              setPanel(null);
              surface.toggleZoom();
            }}
          >
            {surface.zoomed ? <MinimizeIcon /> : <ZoomInIcon />}
            <span>{surface.zoomed ? gt`Fit to window` : gt`Zoom in`}</span>
          </button>
        )}
        {!props.viewOnly && (
          <button
            type="button"
            disabled={props.stalled}
            onClick={() => {
              setPanel(null);
              props.onKeys(keys.desktop);
            }}
          >
            <MonitorIcon />
            <span>{gt`Show desktop`}</span>
          </button>
        )}
        {!props.viewOnly && (
          <button
            type="button"
            disabled={props.stalled}
            onClick={() => {
              setPanel(null);
              props.onKeys(keys.windows);
            }}
          >
            <LayoutPanelTopIcon />
            <span>{props.os === "linux" ? gt`Switch windows` : gt`All windows`}</span>
          </button>
        )}
        {props.onDisconnect && (
          <button type="button" data-pac-rail-exit="" onClick={props.onDisconnect}>
            <LogOutIcon />
            <span>{gt`Disconnect`}</span>
          </button>
        )}
      </div>
    </>
  );
}
