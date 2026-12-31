import { useEffect, useRef } from "react";

import { usePacApi, usePacResource } from "../usePacApi";
import { subscribeBotUnreadStale, useLiveBotUnread } from "./botRoster";

const REFRESH_MS = 30_000;

/**
 * How many conversations of the computer's Bot app wait for the person. When the embedded Bot app
 * is live for this computer, its roster report keeps the badge in real-time sync (clearing as soon
 * as a conversation is read); otherwise the shell falls back to `/pac/omb/summary`.
 */
export function useHomeBotUnread(): number {
  const api = usePacApi();
  const liveUnread = useLiveBotUnread(api?.connection.baseUrl ?? null);
  const summary = usePacResource<{ unread?: number }>("/pac/omb/summary", {
    persist: false,
    reportRefreshErrors: false,
    // On iPhone the home and the navigation badges mount together. Share
    // that initial read. Explicit refreshes below always bypass reuse.
    ...(({})),
  });
  const { reload } = summary;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the computer's Bot app again on a timer and visibility return while the shell is mounted
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === "visible") reload();
    };
    const timer = setInterval(refresh, REFRESH_MS);
    const stopStale = subscribeBotUnreadStale(refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(timer);
      stopStale();
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [reload]);
  const previousLive = useRef<number | null>(liveUnread);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reconciles cached server summary with live iframe unread transitions
  useEffect(() => {
    if (previousLive.current !== liveUnread) {
      previousLive.current = liveUnread;
      reload();
    }
  }, [liveUnread, reload]);
  return liveUnread ?? summary.data?.unread ?? 0;
}
