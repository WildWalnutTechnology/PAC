import type RFB from "@novnc/novnc";
import { isMacPlatform } from "@t3tools/shared/keybindings";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { usePaperTouch } from "../shell/pacPhone";
import { ScreenTools } from "../touch/ScreenTools";
import type { PacApi } from "../api";
import { useRemoteKeyboardCapture } from "../connection/remoteKeyboardCapture";
import { sendVncKeys } from "../touch/screenKeys";
import { computerConnectionRetry } from "./computerConnectionRetry";
import { rememberComputerPicture } from "./computerPicture";
import { vncUrl, type ComputerMediaViewer } from "./vncAccess";

const loadRfb = () => import("@novnc/novnc");
const XK_CONTROL_L = 0xffe3;

export type VncState = "connecting" | "connected" | "disconnected";

/**
 * noVNC scaled into its box. Read-only unless `viewOnly` is false (this viewer holds control).
 * Reconnects after drops while mounted; a paste sends this device's clipboard first, and on a
 * Mac, ⌘ shortcuts become Ctrl ones, since the remote desktop is Linux.
 */
export function VncView(props: {
  readonly api: PacApi;
  readonly browser?: boolean;
  readonly desktopId?: string | undefined;
  readonly viewer?: ComputerMediaViewer | undefined;
  readonly viewOnly: boolean;
  /** Where the last frame is kept for the next window on this desktop. */
  readonly pictureKey?: string | null;
  readonly onState: (state: VncState) => void;
  readonly onClipboard: (text: string) => void;
}) {
  const touch = usePaperTouch();
  const [connected, setConnected] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const rfbRef = useRef<RFB | null>(null);
  const viewOnlyRef = useRef(props.viewOnly);
  const [focused, setFocused] = useState(false);
  const reportState = useEffectEvent((state: VncState) => {
    if (touch) setConnected(state === "connected");
    props.onState(state);
  });
  const reportClipboard = useEffectEvent(props.onClipboard);
  const keepPicture = useEffectEvent((canvas: Element | null) =>
    rememberComputerPicture(props.pictureKey ?? null, canvas),
  );
  const { api, desktopId, browser } = props;
  const { viewerId, connectionId, expectedGeneration } = props.viewer ?? {};

  useRemoteKeyboardCapture(!props.viewOnly && focused);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mirrors control into the live noVNC client
  useEffect(() => {
    viewOnlyRef.current = props.viewOnly;
    if (rfbRef.current) {
      rfbRef.current.viewOnly = props.viewOnly;
      if (!props.viewOnly) rfbRef.current.focus?.();
    }
  }, [props.viewOnly]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- holds the VNC connection to the Agent 电脑 open
  useEffect(() => {
    const container = containerRef.current;
    if (container === null) return;
    const mediaViewer =
      viewerId && connectionId ? { viewerId, connectionId, expectedGeneration } : undefined;
    const isMac = isMacPlatform(navigator.platform);
    const retry = computerConnectionRetry(() => connect());
    // noVNC takes its canvas out of the container before it reports a disconnect.
    let showing: Element | null = null;

    const connect = async (): Promise<void> => {
      reportState("connecting");
      let rfb: RFB;
      try {
        const [url, { default: Rfb }] = await Promise.all([
          vncUrl(api, desktopId, retry.signal, mediaViewer, browser),
          loadRfb(),
        ]);
        if (retry.signal.aborted) return;
        rfb = new Rfb(container, url, { shared: true });
      } catch {
        if (retry.signal.aborted) return;
        reportState("disconnected");
        retry.schedule();
        return;
      }
      rfb.scaleViewport = true;
      // An unchanged Agent desktop may keep the very first Tight JPEG for the whole session.
      rfb.qualityLevel = browser ? 4 : 9;
      rfb.background = "transparent";
      rfb.viewOnly = viewOnlyRef.current;
      rfb.addEventListener("connect", () => {
        if (rfbRef.current !== rfb) return;
        retry.connected();
        showing = container.querySelector("canvas");
        if (!rfb.viewOnly) rfb.focus?.();
        reportState("connected");
      });
      rfb.addEventListener("disconnect", () => {
        if (retry.signal.aborted || rfbRef.current !== rfb) return;
        keepPicture(showing);
        showing = null;
        rfbRef.current = null;
        reportState("disconnected");
        retry.schedule();
      });
      rfb.addEventListener("clipboard", (event) => {
        if (rfbRef.current !== rfb || rfb.viewOnly) return;
        reportClipboard((event as CustomEvent<{ readonly text: string }>).detail.text);
      });
      rfbRef.current = rfb;
      retry.connecting(() => {
        if (rfbRef.current !== rfb) return;
        rfbRef.current = null;
        reportState("disconnected");
        retry.schedule();
        rfb.disconnect();
      });
    };

    const onKey = (event: KeyboardEvent) => {
      const remote = rfbRef.current;
      if (!remote || remote.viewOnly) return;
      if (isMac && event.key === "Meta") {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (event.type !== "keydown" || event.altKey || event.key.length !== 1) return;
      const letter = event.key.toLowerCase();
      if (letter < "a" || letter > "z") return;
      const command = isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
      if (!command || (!isMac && letter !== "v")) return;
      event.preventDefault();
      event.stopPropagation();
      const press = () => {
        if (rfbRef.current !== remote || remote.viewOnly) return;
        if (isMac) remote.sendKey(XK_CONTROL_L, "ControlLeft", true);
        remote.sendKey(letter.charCodeAt(0), `Key${letter.toUpperCase()}`);
        if (isMac) remote.sendKey(XK_CONTROL_L, "ControlLeft", false);
      };
      if (letter !== "v" || !navigator.clipboard?.readText) {
        press();
        return;
      }
      void navigator.clipboard
        .readText()
        .then((text) => {
          if (rfbRef.current === remote && !remote.viewOnly) remote.clipboardPasteFrom(text);
        })
        .catch(() => undefined)
        .finally(press);
    };
    container.addEventListener("keydown", onKey, true);
    container.addEventListener("keyup", onKey, true);
    void connect();
    return () => {
      retry.dispose();
      container.removeEventListener("keydown", onKey, true);
      container.removeEventListener("keyup", onKey, true);
      keepPicture(showing);
      try {
        if (rfbRef.current && mediaViewer) rfbRef.current.viewOnly = true;
        rfbRef.current?.disconnect();
      } catch {
        // already closed
      }
      rfbRef.current = null;
    };
  }, [api, desktopId, browser, viewerId, connectionId, expectedGeneration]);

  const picture = (
    <div
      ref={containerRef}
      role="application"
      data-keybinding-capture={!props.viewOnly ? "" : undefined}
      onFocus={() => setFocused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setFocused(false);
        }
      }}
      className="size-full"
      data-pac-vnc=""
    />
  );
  if (!touch) return picture;
  return (
    <div data-pac-screen-frame="" className="size-full">
      <div data-pac-screen-picture="">{picture}</div>
      {connected && !props.viewOnly && (
        <ScreenTools
          os="linux"
          browser={props.browser === true}
          onKeys={(codes) => sendVncKeys(rfbRef.current, codes)}
          onPaste={(text) => {
            const remote = rfbRef.current;
            if (!remote || remote.viewOnly) return false;
            remote.clipboardPasteFrom(text);
            sendVncKeys(remote, ["ControlLeft", "KeyV"]);
            return true;
          }}
        />
      )}
    </div>
  );
}
