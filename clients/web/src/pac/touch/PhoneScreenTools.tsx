import { Dialog } from "@base-ui/react/dialog";
import { useGT } from "gt-react";
import {
  ActivityIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  ChevronRightIcon,
  CopyIcon,
  EllipsisIcon,
  Gamepad2Icon,
  KeyboardIcon,
  LayoutPanelTopIcon,
  LogOutIcon,
  MinimizeIcon,
  MonitorIcon,
  MousePointer2Icon,
  PlusIcon,
  RotateCwIcon,
  SearchIcon,
  SignalIcon,
  TouchpadIcon,
  XIcon,
  ZoomInIcon,
} from "lucide-react";
import { useState, useContext, useImperativeHandle } from "react";
import { ScreenStreamChoices, ScreenGestureHint } from "./ScreenStreamChoices";
import { PhoneWindowNavigation } from "./PhoneWindowNavigation";

import { keyCombos } from "../connection/remoteScreenKeys";
import { usePhonePageBack } from "../shell/PhoneNavigation";
import { ScreenKeyboard } from "./ScreenKeyboard";
import type { ScreenToolsProps } from "./ScreenTools";
import { desktopKeys } from "./screenKeys";
import "./phoneScreen.css";

type Panel = "keyboard" | "actions" | "details" | "combos" | null;

/** All input still goes through the live session's lease-checked key and clipboard handlers. */
export function PhoneScreenTools(props: ScreenToolsProps) {
  const gt = useGT();
  const [panel, setPanel] = useState<Panel>(null);
  const { surface, viewOnly, stalled, browser } = props;
  const active = props.details ? "details" : panel;
  const modal = active && active !== "keyboard";
  const show = (next: Panel) => {
    if (props.details) props.details.close();
    setPanel(next);
  };
  const back = () => show(active === "combos" ? "actions" : null);
  usePhonePageBack(active ? back : null);
  const keyboardOpen = !viewOnly && active === "keyboard";
  const keyboard = () => show(keyboardOpen ? null : "keyboard");
  useImperativeHandle(props.toggleKeyboard, () => () => {
    if (!viewOnly && !stalled && !modal) keyboard();
  });
  const details = () => {
    if (props.showDetails) {
      setPanel(null);
      props.showDetails();
    } else show("details");
  };
  const trackpad = surface?.touchMode === "trackpad";
  const zoomLabel = surface?.zoomed ? gt`Fit to window` : gt`Zoom in`;
  const Zoom = surface?.zoomed ? MinimizeIcon : ZoomInIcon;
  const keys = desktopKeys(props.os);
  const shortcut = (codes: readonly string[]) => {
    if (viewOnly || stalled) return;
    props.onKeys(codes);
    show(null);
  };
  const title =
    active === "details"
      ? gt`Connection details`
      : active === "combos"
        ? gt`Keyboard shortcuts`
        : gt`Actions`;
  const metrics = props.roundTripMs != null && !stalled ? props.roundTripMs + " ms" : null;
  const actions = (
    <button
      type="button"
      aria-label={gt`Actions`}
      aria-expanded={!!modal}
      disabled={stalled}
      onClick={() => show("actions")}
    >
      <EllipsisIcon />
    </button>
  );
  const windowNav = useContext(PhoneWindowNavigation);
  const disconnect = props.onDisconnect ?? windowNav?.close;
  return (
    <>
      {keyboardOpen && (
        <ScreenKeyboard
          phone
          keyboardRef={surface?.keyboardRef ?? null}
          stalled={!!stalled}
          mac={props.os === "darwin"}
          onKeys={props.onKeys}
          onPaste={props.onPaste}
          close={back}
        />
      )}
      {browser && keyboardOpen ? null : browser && !viewOnly ? (
        <div data-phone-browser-bar="" data-phone-chrome="">
          <div data-phone-address="">
            <button type="button" disabled={stalled} onClick={keyboard} aria-label={gt`Keyboard`}>
              <KeyboardIcon size={21} />
            </button>
            <button
              type="button"
              disabled={stalled}
              onClick={() => {
                props.onKeys(["ControlLeft", "KeyL"]);
                keyboard();
              }}
            >
              <SearchIcon size={17} />
              {gt`Search or enter address`}
            </button>
            <button
              type="button"
              disabled={stalled}
              onClick={() => shortcut(["ControlLeft", "KeyR"])}
              aria-label={gt`Reload`}
            >
              <RotateCwIcon size={18} />
            </button>
          </div>
          <div role="toolbar" aria-label={gt`Navigation`}>
            <button
              type="button"
              disabled={stalled}
              aria-label={gt`Back`}
              onClick={() => shortcut(["AltLeft", "ArrowLeft"])}
            >
              <ArrowLeftIcon />
            </button>
            <button
              type="button"
              disabled={stalled}
              aria-label={gt`Forward`}
              onClick={() => shortcut(["AltLeft", "ArrowRight"])}
            >
              <ArrowRightIcon />
            </button>
            <button
              type="button"
              disabled={stalled}
              aria-label={gt`New tab`}
              onClick={() => shortcut(["ControlLeft", "KeyT"])}
            >
              <PlusIcon />
            </button>
            <button
              type="button"
              disabled={stalled}
              aria-label={gt`Next tab`}
              onClick={() => shortcut(["ControlLeft", "Tab"])}
            >
              <CopyIcon />
            </button>
            {actions}
          </div>
        </div>
      ) : (
        <div
          data-phone-stream-tools=""
          role="toolbar"
          aria-label={viewOnly ? gt`View only` : gt`Remote control`}
        >
          <button
            type="button"
            disabled={stalled}
            aria-label={gt`Connection details`}
            onClick={details}
          >
            <SignalIcon size={19} />
            <span>
              {stalled
                ? gt`Reconnecting…`
                : (metrics ?? (viewOnly ? gt`View only` : gt`Connected`))}
            </span>
          </button>
          {!viewOnly && (
            <button type="button" disabled={stalled} aria-label={gt`Keyboard`} onClick={keyboard}>
              <KeyboardIcon />
            </button>
          )}
          {surface && !viewOnly && (
            <button
              type="button"
              disabled={stalled}
              aria-label={trackpad ? gt`Direct touch` : gt`Trackpad`}
              onClick={() => surface.setTouchMode(trackpad ? "direct" : "trackpad")}
            >
              {trackpad ? <TouchpadIcon /> : <MousePointer2Icon />}
            </button>
          )}
          {surface && (
            <button
              type="button"
              disabled={stalled}
              aria-label={zoomLabel}
              onClick={surface.toggleZoom}
            >
              <Zoom />
            </button>
          )}
          {actions}
          {stalled && disconnect && (
            <button type="button" aria-label={gt`Disconnect`} onClick={disconnect}>
              <LogOutIcon />
            </button>
          )}
        </div>
      )}
      <Dialog.Root
        open={!!modal}
        onOpenChange={(open) => {
          if (!open) back();
        }}
      >
        <Dialog.Portal>
          <Dialog.Backdrop data-phone-stream-dim="" />
          <Dialog.Popup data-phone-stream-sheet="">
            <header>
              <Dialog.Close aria-label={gt`Close`}>
                <XIcon size={19} />
              </Dialog.Close>
              <Dialog.Title>{title}</Dialog.Title>
            </header>
            {active === "details" ? (
              (props.details?.content ?? (
                <div data-phone-stream-options="">
                  <div>
                    {gt`Round trip`}
                    <span>{metrics ?? gt`Unavailable`}</span>
                  </div>
                  {props.resolution && (
                    <div>
                      {gt`Resolution`}
                      <span>{props.resolution}</span>
                    </div>
                  )}
                  {props.fps != null && (
                    <div>
                      {gt`Frame rate`}
                      <span>{props.fps} fps</span>
                    </div>
                  )}
                  <div>
                    {gt`Input mode`}
                    <span>
                      {viewOnly ? gt`View only` : trackpad ? gt`Trackpad` : gt`Direct touch`}
                    </span>
                  </div>
                </div>
              ))
            ) : active === "combos" && !viewOnly ? (
              <div data-phone-stream-options="">
                {keyCombos(props.os).map((combo) => (
                  <button
                    type="button"
                    key={combo.id}
                    disabled={stalled}
                    onClick={() => shortcut(combo.codes)}
                  >
                    {combo.label.replace("⌥", "Alt").replace("⌃", "Ctrl")}
                  </button>
                ))}
              </div>
            ) : (
              <>
                {!viewOnly && surface && (
                  <>
                    <div data-phone-stream-modes="">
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
                    <p>
                      <ScreenGestureHint trackpad={trackpad} quick={!!props.toggleKeyboard} />
                    </p>
                  </>
                )}
                {props.stream && (
                  <ScreenStreamChoices
                    phone
                    stream={props.stream}
                    resolution={props.resolution}
                    fps={props.fps}
                    stalled={stalled}
                  />
                )}
                <div data-phone-stream-options="">
                  {!viewOnly && (
                    <button type="button" disabled={stalled} onClick={keyboard}>
                      <KeyboardIcon />
                      {gt`Keyboard`}
                    </button>
                  )}
                  {!viewOnly && props.onShowGamepad && (
                    <button
                      type="button"
                      disabled={stalled}
                      onClick={() => {
                        show(null);
                        props.onShowGamepad?.();
                      }}
                    >
                      <Gamepad2Icon />
                      {gt`On-screen gamepad`}
                    </button>
                  )}
                  {surface && (
                    <button
                      type="button"
                      disabled={stalled}
                      onClick={() => {
                        surface.toggleZoom();
                        show(null);
                      }}
                    >
                      <Zoom />
                      {zoomLabel}
                    </button>
                  )}
                  {!viewOnly && (
                    <>
                      <button
                        type="button"
                        disabled={stalled}
                        onClick={() => shortcut(keys.desktop)}
                      >
                        <MonitorIcon />
                        {gt`Show desktop`}
                      </button>
                      <button
                        type="button"
                        disabled={stalled}
                        onClick={() => shortcut(keys.windows)}
                      >
                        <LayoutPanelTopIcon />
                        {props.os === "linux" ? gt`Switch windows` : gt`All windows`}
                      </button>
                      <button type="button" disabled={stalled} onClick={() => show("combos")}>
                        <KeyboardIcon />
                        {gt`Keyboard shortcuts`}
                        <ChevronRightIcon className="ms-auto" />
                      </button>
                    </>
                  )}
                  <button type="button" disabled={stalled} onClick={details}>
                    <ActivityIcon />
                    {gt`Connection details`}
                    <span className="ms-auto">{metrics}</span>
                    <ChevronRightIcon />
                  </button>
                </div>
                {props.controls}
              </>
            )}
            {disconnect && active === "actions" && (
              <button
                data-phone-stream-disconnect=""
                type="button"
                onClick={() => {
                  show(null);
                  disconnect();
                }}
              >{gt`Disconnect`}</button>
            )}
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
}
