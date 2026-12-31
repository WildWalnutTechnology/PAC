import {
  COMPUTER,
  type ComputerControlRequest,
  type ComputerControlState,
  type ComputerFocusBrowserRequest,
} from "@t3tools/pac-contracts";
import { useGT } from "gt-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { useStableCallback } from "~/hooks/useStableCallback";
import { isPacApiError, PacApiError, type PacApi } from "../api";
import type { ComputerMediaViewer } from "./vncAccess";
import { viewerDeviceLabel } from "./desktop.logic";
import { deviceViewerId } from "./desktopViewer";

/** A viewer is shared across windows. Only the event stream that took control may send input. */
export function useComputerControl(options: {
  readonly api: PacApi | null;
  readonly desktopId: string | undefined;
  readonly interactive: boolean;
  readonly browser: boolean;
  readonly consumeTakeover: () => boolean;
}) {
  const gt = useGT();
  const { api, desktopId, interactive, browser } = options;
  const [viewerId] = useState(deviceViewerId);
  const live = useRef<string | null>(null);
  const [connection, setConnection] = useState<
    (ComputerMediaViewer & { allowTakeover: boolean }) | null
  >(null);
  const connectionId = connection?.connectionId;
  const [snapshot, setSnapshot] = useState<ComputerControlState | null>(null);
  const [pending, setPending] = useState<ComputerControlRequest["action"] | null>(null);
  const [takeCompleted, setTakeCompleted] = useState(false);
  const [focused, setFocused] = useState<number | null>(null);
  const [browserUnavailable, setBrowserUnavailable] = useState(false);

  const disconnect = useStableCallback(() => {
    live.current = null;
    setTakeCompleted(false);
    setFocused(null);
    setConnection(null);
    setSnapshot(null);
    setPending(null);
  });
  const connect = (id: string) => {
    if (live.current === id) return;
    if (live.current !== null) disconnect();
    live.current = id;
    setConnection({ viewerId, connectionId: id, allowTakeover: options.consumeTakeover() });
  };

  const update = useStableCallback(
    (next: ComputerControlState, source: "start" | "event" | "reply") => {
      if (source !== "start" && !live.current) return;
      setSnapshot((previous) => {
        if (previous && previous.generation > next.generation) return previous;
        const same = previous?.generation === next.generation;
        if (same && source === "start") return previous;
        // A generic start response has no connection identity. On older ACO versions only
        // this window's acknowledged takeover can grant input, never a matching device id.
        const confirmed = same && previous.canControl === true;
        const canControl =
          source !== "start" && next.controller === viewerId && (next.canControl ?? confirmed);
        return { ...next, canControl };
      });
    },
  );

  const controlled = Boolean(
    interactive &&
    api &&
    connectionId &&
    snapshot?.canControl &&
    (pending === null || pending === "release"),
  );
  const control = snapshot && !controlled ? { ...snapshot, canControl: false } : snapshot;
  // Keep the handback dialog mounted while the server decides, but stop input on submit.
  const lease =
    controlled && pending === null && connectionId && control
      ? { viewerId, connectionId, expectedGeneration: control.generation }
      : null;

  const postControl = async (request: ComputerControlRequest) => {
    if (!api || !interactive || !control || !connectionId || connectionId !== live.current)
      throw new Error(gt`Offline`);
    const expectedGeneration = control.generation;
    setPending(request.action);
    const send = async () => {
      const next = await api.post<ComputerControlState>(
        COMPUTER.control,
        { ...request, connectionId, expectedGeneration },
        desktopId ? { query: { desktopId } } : undefined,
      );
      if (live.current !== connectionId)
        throw new PacApiError({
          kind: "aborted",
          message:
            request.action === "release"
              ? gt`The connection changed. Check whether control was handed back.`
              : gt`The request was cancelled.`,
        });
      // Old ACO's explicit take increments once, or confirms the same holder after a
      // queued handover. A second window taking over during the wait increments again.
      const legacyTake =
        request.action === "take" &&
        (next.generation === expectedGeneration + 1 ||
          (control.controller === viewerId && next.generation === expectedGeneration));
      const canControl = request.action !== "release" && (next.canControl ?? legacyTake);
      update({ ...next, canControl }, "reply");
    };
    await send()
      .catch((cause: unknown) => {
        if (live.current === connectionId) {
          // ACO released the desktop before trying to notify the task. An error
          // from that second step must never reopen the old input stream.
          if (
            request.action === "release" &&
            isPacApiError(cause) &&
            cause.code === "resume_unconfirmed"
          )
            setSnapshot((current) =>
              current?.generation === expectedGeneration
                ? { ...current, canControl: false }
                : current,
            );
        }
        throw cause;
      })
      .finally(() => {
        if (live.current === connectionId) {
          setPending(null);
          if (browser) setTakeCompleted(true);
        }
      });
  };

  const label = viewerDeviceLabel(navigator.userAgent);
  const labelFields = label !== null ? { label } : {};
  const takeRequest = { viewerId, action: "take", ...labelFields } as const;
  const takeForBrowser = useEffectEvent(() => {
    if (!control || pending || lease || connectionId !== live.current) return;
    // A failed or superseded request leaves the browser disconnected until the user retries.
    void postControl(takeRequest).catch(() => undefined);
  });
  const browserConnection =
    browser && interactive && api && control && !browserUnavailable ? connectionId : undefined;
  // Passive reconnects must respect even a sibling connection on the same device.
  const occupied = !connection?.allowTakeover && control?.controller != null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- claim once per live browser connection, never fight a newer controller
  useEffect(() => {
    if (browserConnection && !takeCompleted && !occupied) takeForBrowser();
  }, [browserConnection, takeCompleted, occupied]);

  const generation = browser && !browserUnavailable ? lease?.expectedGeneration : undefined;
  const existingOnly = connection?.allowTakeover === false;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- raise and maximize Chrome only after ACO has granted this connection input
  useEffect(() => {
    if (!api || !connectionId || generation === undefined || live.current !== connectionId) return;
    const controller = new AbortController();
    const grant = {
      viewerId,
      connectionId,
      expectedGeneration: generation,
    } satisfies ComputerFocusBrowserRequest;
    // Returning to a previously open window must not recreate Chrome after it was closed.
    const focus: ComputerFocusBrowserRequest = existingOnly
      ? { ...grant, existingOnly: true }
      : grant;
    void api.post(COMPUTER.focusBrowser, focus, { signal: controller.signal }).then(
      () => {
        if (!controller.signal.aborted) setFocused(generation);
      },
      (cause: unknown) => {
        if (controller.signal.aborted || live.current !== connectionId) return;
        // Older ACO versions already start Chrome maximized but lack the focus endpoint.
        if (isPacApiError(cause) && cause.status === 404) {
          setFocused(generation);
          return;
        }
        // Free this exact grant immediately. Closing the event stream also releases it if
        // the reply is lost, and keeps automatic reconnects stopped until the user retries.
        setBrowserUnavailable(true);
        void api.post(COMPUTER.control, { ...grant, action: "release" }).catch(() => undefined);
      },
    );
    return () => controller.abort();
  }, [api, connectionId, generation, viewerId, existingOnly]);

  return {
    viewerId,
    connection,
    control,
    lease,
    connect,
    disconnect,
    update,
    postControl,
    takeRequest,
    busy: pending !== null,
    browserReady: generation !== undefined && focused === generation,
    browserUnavailable,
    browserFailed:
      browserUnavailable ||
      (!!browserConnection && !pending && !lease && (takeCompleted || occupied)),
  };
}
