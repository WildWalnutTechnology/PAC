import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { useMediaQuery } from "~/hooks/useMediaQuery";
import { getDocumentActivity, subscribeDocumentActivity } from "~/lib/documentActivity";
import type { TimelineEntry } from "~/session-logic";
import { schedulePhoneReplyCheck } from "../connection/phoneRecovery";
import { isPacProduct } from "../product";

const characters = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const maxPlaybackFrames = 48;

function canAnimateReply() {
  const { visible, focused } = getDocumentActivity();
  return visible && focused;
}

export class ReplyPlayback {
  readonly prefixes = new Map<string, number | "existing">();
  readonly receiptUntil = new Map<string, number>();
  private readonly events = new EventTarget();
  subscribe = (listener: () => void) => {
    this.events.addEventListener("drained", listener);
    return () => this.events.removeEventListener("drained", listener);
  };
  drained() {
    this.events.dispatchEvent(new Event("drained"));
  }
}
const noSubscription = () => () => {};

/** A receipt may live below a separate tool group, outside the component painting its reply. */
export function usePacReplyReceipt(playback: ReplyPlayback | null, id: string, length: number) {
  const phase = useSyncExternalStore(playback?.subscribe ?? noSubscription, () => {
    if (!playback) return "idle";
    const prefix = playback.prefixes.get(id);
    if (prefix !== "existing" && (prefix ?? 0) < length) return "pending";
    return playback.receiptUntil.get(id) === 0 ? "idle" : "recent";
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- expire the receipt after its final text has painted, including virtualized remounts
  useLayoutEffect(() => {
    if (!playback || phase !== "recent") return;
    const until = playback.receiptUntil.get(id) ?? Date.now() + 3000;
    playback.receiptUntil.set(id, until);
    const expire = () => {
      playback.receiptUntil.set(id, 0);
      playback.drained();
    };
    const remaining = until - Date.now();
    if (remaining <= 0) {
      expire();
      return;
    }
    const timeout = window.setTimeout(expire, remaining);
    return () => window.clearTimeout(timeout);
  }, [playback, id, phase]);
  return phase;
}

/** The opening snapshot is history, even if its run is still active. Only subsequent text is new. */
export function usePacReplyTurn(
  identity: string,
  entries: readonly TimelineEntry[],
  working: boolean,
  syncing: boolean,
) {
  const prompt = entries.findLastIndex(
    (entry) => entry.kind === "message" && entry.message.role === "user",
  );
  const user = entries[prompt];
  const key = user?.kind === "message" ? user.message.id : undefined;
  const ids = new Set<string>();
  if (isPacProduct()) {
    for (let i = prompt + 1; i < entries.length; i++) {
      const entry = entries[i]!;
      if (entry.kind === "sent-message") ids.add(entry.id);
      if (entry.kind === "message" && entry.message.role === "assistant") ids.add(entry.message.id);
    }
  }
  const createTurn = (existing: boolean, live: boolean) => {
    const painted = new ReplyPlayback();
    if (existing) {
      for (let i = prompt + 1; i < entries.length; i++) {
        const entry = entries[i]!;
        const id = entry.kind === "message" ? entry.message.id : entry.id;
        if (!ids.has(id)) continue;
        painted.prefixes.set(id, "existing");
        if (entry.kind !== "message" || !entry.message.streaming) painted.receiptUntil.set(id, 0);
      }
    }
    return { identity, key, live, syncing, painted };
  };
  const [previous, setTurn] = useState(() => createTurn(true, working));
  let turn = previous;
  if (identity !== turn.identity || key !== turn.key || syncing !== turn.syncing) {
    const opening = identity !== turn.identity || turn.key === undefined || syncing || turn.syncing;
    turn = createTurn(opening, working || !opening);
    setTurn(turn);
  } else if (working && !turn.live) {
    turn = { ...turn, live: true };
    setTurn(turn);
  }
  return { ids, painted: turn.live && !syncing ? turn.painted : null };
}

/** The virtualized row resumes from the last visible prefix, including during the final flush. */
export function usePacedReplyText(
  text: string,
  painted: ReplyPlayback | null,
  id: string,
  streaming = false,
  environmentId?: string,
) {
  const incoming = streaming && painted && environmentId ? text : "";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancel the phone's probe timer on new server text, completion or row removal.
  useEffect(() => {
    if (environmentId && id && incoming) return schedulePhoneReplyCheck(environmentId);
  }, [environmentId, id, incoming]);
  const reduced = useMediaQuery("(prefers-reduced-motion: reduce)");
  const [visible, setVisible] = useState(() => {
    const prefix = painted?.prefixes.get(id);
    return painted && !reduced && prefix !== "existing" ? text.slice(0, prefix ?? 0) : text;
  });
  const progress = useRef({
    text,
    visible,
    painted,
    id,
    cancel: undefined as (() => void) | undefined,
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- one browser paint per grapheme step, across network chunks
  useLayoutEffect(() => {
    const state = progress.current;
    if (state.painted !== painted || state.id !== id) {
      state.cancel?.();
      state.painted = painted;
      state.id = id;
      state.text = text;
    }
    // A reconnect can briefly supply an older prefix. Only the final snapshot can retract it.
    if (painted && streaming && text.length < state.text.length && state.text.startsWith(text))
      return;
    state.text = text;
    const finish = () => {
      state.cancel?.();
      state.visible = state.text;
      painted?.prefixes.set(id, state.text.length);
      painted?.drained();
      setVisible(state.text);
    };
    if (
      !painted ||
      painted.prefixes.get(id) === "existing" ||
      reduced ||
      !canAnimateReply() ||
      !text.startsWith(state.visible)
    ) {
      finish();
      return;
    }
    if (state.cancel || state.visible === text) return;
    // A large burst must finish in a bounded number of paints. Shrinking the
    // step with every paint turns the tail into seconds of Markdown rerenders.
    let step = 1;
    const advance = () => {
      const pending = state.text.slice(state.visible.length);
      step = Math.max(step, Math.ceil(pending.length / maxPlaybackFrames));
      const last = characters.segment(pending).containing(step - 1);
      if (!last || last.index + last.segment.length === pending.length) {
        finish();
        return;
      }
      const end = state.visible.length + last.index + last.segment.length;
      state.visible = state.text.slice(0, end);
      painted.prefixes.set(id, end);
      setVisible(state.visible);
      frame = requestAnimationFrame(paint);
    };
    // Commit before the virtual list measures this frame, so a second height
    // change cannot land in the middle of its ResizeObserver delivery.
    const paint = () => flushSync(advance);
    let frame = requestAnimationFrame(paint);
    const unsubscribe = subscribeDocumentActivity(() => {
      if (!canAnimateReply()) finish();
    });
    state.cancel = () => {
      cancelAnimationFrame(frame);
      unsubscribe();
      state.cancel = undefined;
    };
  }, [text, painted, id, reduced, streaming]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- release a frame owned by this row on unmount
  useLayoutEffect(() => {
    const state = progress.current;
    return () => state.cancel?.();
  }, []);
  return painted && !reduced ? visible : text;
}
