import type { PacRemoteDownload } from "@t3tools/pac-bridge";
import type { PacScreenDriveEvent } from "@t3tools/pac-contracts";
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { useStableCallback } from "~/hooks/useStableCallback";
import type { ScreenSession } from "../connection/remoteScreenSession";

type State = { phase: "off" | "starting" | "failed" } | { phase: "mounted"; label: string };
type Grant = {
  broker: PacRemoteDownload;
  viewer: ScreenSession;
  share: number;
  ticket: string | null;
  timer?: number;
  queue: Promise<void>;
  pending: number;
};

/** Exactly one native grant per control window. A late picker or read cannot be
 * reused across tab changes, reconnects, permission changes or a renderer lock. */
export function useMappedDrive(
  allowed: boolean,
  deviceId: string,
  session: RefObject<ScreenSession | null>,
) {
  const [state, setState] = useState<State>({ phase: "off" });
  const active = useRef<Grant | null>(null);
  const current = useStableCallback(
    (grant: Grant) => active.current === grant && allowed && session.current === grant.viewer,
  );
  const stop = useStableCallback((failed = false) => {
    const grant = active.current;
    active.current = null;
    if (grant) {
      window.clearTimeout(grant.timer);
      if (grant.ticket) {
        grant.viewer.mapDrive(grant.share, false);
        void grant.broker({ action: "end", ticket: grant.ticket }).catch(() => null);
      }
    }
    setState({ phase: failed ? "failed" : "off" });
  });
  const timeout = useStableCallback((grant: Grant, mounting: boolean) => {
    window.clearTimeout(grant.timer);
    grant.timer = window.setTimeout(
      () => {
        if (active.current === grant) stop(mounting);
      },
      mounting ? 32_000 : 15 * 60_000,
    );
  });
  const start = useStableCallback(async () => {
    const broker = window.desktopBridge?.pac?.remoteDownload;
    const viewer = session.current;
    if (!allowed || !broker || !viewer || active.current) return;
    const share = crypto.getRandomValues(new Uint32Array(1))[0] || 1;
    const grant: Grant = {
      viewer,
      broker,
      share,
      ticket: null,
      queue: Promise.resolve(),
      pending: 0,
    };
    active.current = grant;
    setState({ phase: "starting" });
    const ticket = await broker({ action: "begin", kind: "share", deviceId, names: ["PAC"] }).catch(
      () => null,
    );
    if (!current(grant)) {
      if (ticket && ticket !== "canceled") void broker({ action: "end", ticket }).catch(() => null);
      return;
    }
    if (!ticket || ticket === "canceled") return stop(!ticket);
    grant.ticket = ticket;
    if (!viewer.mapDrive(share, true)) return stop(true);
    timeout(grant, true);
  });
  const receive = useStableCallback((event: PacScreenDriveEvent) => {
    const grant = active.current;
    if (!grant || !current(grant) || event.share !== grant.share || !grant.ticket) return;
    if (event.type === "drive_state") {
      if (event.state !== "mounted") return stop(event.state === "failed");
      setState({ phase: "mounted", label: event.label });
      timeout(grant, false);
      return;
    }
    const { ticket, share, viewer } = grant;
    if (grant.pending >= 8) {
      viewer.replyDrive(share, event.request, "");
      return;
    }
    grant.pending++;
    grant.queue = grant.queue.then(async () => {
      if (!current(grant)) return;
      const payload = await grant
        .broker({ action: "query", ticket, index: 0, query: event.query })
        .catch(() => null);
      grant.pending--;
      if (!current(grant)) return;
      if (payload === null || !viewer.replyDrive(share, event.request, payload)) return stop(true);
      if (state.phase === "mounted") timeout(grant, false);
    });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drop the native grant before a background tab can receive the next request
  useLayoutEffect(() => {
    if (!allowed && active.current) stop();
  }, [allowed, stop]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- page teardown must not leave a helper with access to the selection
  useEffect(() => {
    const reset = () => stop();
    window.addEventListener("pagehide", reset);
    return () => {
      window.removeEventListener("pagehide", reset);
      if (active.current) reset();
    };
  }, [stop]);
  return { state, start, stop, receive };
}
