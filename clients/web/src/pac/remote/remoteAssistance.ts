import type {
  PacAssistanceLocalRequest,
  PacAssistanceState,
  PacScreenMode,
} from "@t3tools/pac-contracts";
import { isAssistanceDeviceCode } from "@t3tools/pac-contracts";
import type { ScreenInput } from "../connection/remoteScreenSession";
import type { AssistanceFiles } from "./remoteAssistanceFiles";
import { ASSISTANCE_BUFFER_LIMIT } from "./assistanceFilePackets";
import {
  createAssistancePeer,
  type AssistancePeer,
  type AssistancePeerEndReason,
} from "./remoteAssistancePeer";
import { openAssistanceSource, type AssistanceSource } from "./remoteAssistanceSource";

export type AssistanceView =
  | { phase: "starting" | "ended" | "failed" | "relay-unavailable" }
  | { phase: "waiting"; code: string; expiresAt: number; saved: boolean }
  | { phase: "requested"; email: string; expiresAt: number }
  | { phase: "joining"; expiresAt: number }
  | { phase: "connecting" | "sharing"; mode: PacScreenMode; email?: string; expiresAt: number };

export type AssistanceCall = (request: PacAssistanceLocalRequest) => Promise<PacAssistanceState>;

export const assistanceCode = (value: string) => {
  const compact = value.trim().replaceAll(/[ -]/gu, "").toUpperCase();
  return /^[0-9A-HJKMNP-TV-Z]{12}$/u.test(compact) ? compact : null;
};

export type AssistanceStart =
  | { source: AssistanceSource; revision?: string }
  | Omit<Extract<PacAssistanceLocalRequest, { action: "join" }>, "action">;

/** Pause before opening a native picker. Peer messages, including cancellation and
 * channel closure, cannot release a pause requested by the host. */
export function assistanceHostInput(deliver: (input: ScreenInput) => void, signal: AbortSignal) {
  let transfer: AssistanceFiles | undefined;
  let paused = false;
  const prompt = () => {
    const phase = transfer?.snapshot().phase;
    return phase === "pending" || phase === "received";
  };
  return {
    attach(files: AssistanceFiles) {
      if (signal.aborted || transfer) return;
      transfer = files;
      const reset = () => {
        if (prompt()) deliver({ kind: "reset" });
      };
      signal.addEventListener("abort", files.subscribe(reset), { once: true });
      reset();
    },
    setPaused(files: AssistanceFiles, next: boolean) {
      if (signal.aborted || transfer !== files || paused === next) return false;
      const { phase, size } = files.snapshot();
      const savePrompt = phase === "pending" && size > ASSISTANCE_BUFFER_LIMIT;
      if (next ? phase !== "idle" && !savePrompt : prompt()) return false;
      paused = next;
      deliver({ kind: "reset" });
      return !signal.aborted;
    },
    input(input: ScreenInput) {
      if (signal.aborted) return;
      if (input.kind === "reset" || (!paused && !prompt())) deliver(input);
    },
  };
}

/** One button press, one participant. Only the host can approve a particular requester.
 * Polls keep running while the host waits for OS consent or either peer gathers candidates. */
export function startAssistance(
  start: AssistanceStart,
  callbacks: {
    call: AssistanceCall;
    change: (view: AssistanceView) => void;
    video: (stream: MediaStream) => void;
    files: (transfer: AssistanceFiles) => void;
  },
) {
  const host = "source" in start;
  const saved = host && start.revision !== undefined;
  const source = host ? start.source : null;
  const pending = new AbortController();
  const { signal } = pending;
  let token: string | undefined;
  let email: string | undefined;
  let grant: PacScreenMode | undefined;
  let allowFiles = false;
  let hostInput: ReturnType<typeof assistanceHostInput> | undefined;
  let peer: AssistancePeer | undefined;
  let negotiating = false;
  let acceptedAnswer = false;
  let connected = false;
  let approving = false;
  let approved = false;
  let expiresAt = 0;
  let pollTimer: number | undefined;
  let lifetime: number | undefined;
  let heartbeat: number | undefined;
  let reading: Promise<PacAssistanceState> | undefined;
  const close = (reason?: "ended" | "failed" | "relay-unavailable") => {
    if (signal.aborted) return;
    pending.abort();
    window.clearTimeout(pollTimer);
    window.clearTimeout(lifetime);
    window.clearTimeout(heartbeat);
    peer?.close();
    if (token) void callbacks.call({ action: "end", token }).catch(() => {});
    if (reason) callbacks.change({ phase: reason });
  };
  const fail = () => close("failed");
  const ended = () => close("ended");
  const showConnection = () => {
    if (!grant || signal.aborted) return;
    callbacks.change({
      phase: connected ? "sharing" : "connecting",
      mode: grant,
      expiresAt,
      ...(email ? { email } : {}),
    });
  };
  const connectedPeer = () => {
    connected = true;
    showConnection();
  };
  const establish = async (state: PacAssistanceState) => {
    if (!token || !state.mode || !state.iceServers?.length) throw new Error("Incomplete approval");
    const local = source ? await openAssistanceSource(source, state.mode, signal, fail) : null;
    signal.throwIfAborted();
    if (local) hostInput = assistanceHostInput(local.input, signal);
    const options = {
      mode: state.mode,
      iceServers: state.iceServers,
      connected: connectedPeer,
      ended: (reason: AssistancePeerEndReason) => {
        if (reason === "no-route") close("relay-unavailable");
        else if (connected) ended();
        else fail();
      },
      ...(allowFiles
        ? {
            files(files: AssistanceFiles) {
              if (signal.aborted) return;
              hostInput?.attach(files);
              callbacks.files(files);
            },
          }
        : {}),
    };
    if (local && hostInput) {
      peer = createAssistancePeer({
        ...options,
        role: "host",
        canvas: local.canvas,
        input: hostInput.input,
      });
      const sdp = await peer.offer();
      signal.throwIfAborted();
      const result = await callbacks.call({ action: "offer", token, sdp });
      if (result.phase === "ended") ended();
    } else {
      if (!state.sdp) throw new Error("Missing offer");
      peer = createAssistancePeer({
        ...options,
        role: "guest",
        video(stream) {
          if (!signal.aborted) callbacks.video(stream);
        },
      });
      const sdp = await peer.answer(state.sdp);
      signal.throwIfAborted();
      const result = await callbacks.call({ action: "answer", token, sdp });
      if (result.phase === "ended") ended();
    }
  };

  const observe = (state: PacAssistanceState) => {
    if (signal.aborted) return;
    if (state.phase === "ended" || state.expiresAt <= Date.now()) return ended();
    window.clearTimeout(heartbeat);
    // Never let an active peer connection outlive its account authorization.
    heartbeat = window.setTimeout(fail, 30_000);
    if (state.expiresAt !== expiresAt) {
      expiresAt = state.expiresAt;
      window.clearTimeout(lifetime);
      lifetime = window.setTimeout(ended, Math.max(0, expiresAt - Date.now()));
    }
    if (host && email && state.guestEmail && email !== state.guestEmail) return fail();
    if (state.phase === "waiting") {
      if (!host || email || approved) return fail();
      if (state.code) {
        if (saved ? !isAssistanceDeviceCode(state.code) : assistanceCode(state.code) !== state.code)
          return fail();
        callbacks.change({ phase: "waiting", code: state.code, expiresAt, saved });
      }
      return;
    }
    if (state.phase === "requested") {
      if (approved) return fail();
      if (!host) return callbacks.change({ phase: "joining", expiresAt });
      if (!state.guestEmail) return fail();
      email = state.guestEmail;
      if (!approving) callbacks.change({ phase: "requested", email, expiresAt });
      return;
    }
    if (!state.mode || (grant && state.mode !== grant)) return fail();
    if (state.files && state.mode !== "control") return fail();
    if (grant && allowFiles !== (state.files === true)) return fail();
    if (host && (!approved || !grant || !email)) return fail();
    grant = state.mode;
    allowFiles = state.files === true;
    showConnection();
    if (!negotiating && (host || state.sdp)) {
      negotiating = true;
      void establish(state).catch(fail);
    } else if (host && state.sdp && !acceptedAnswer) {
      if (!peer || state.phase !== "connected") return fail();
      acceptedAnswer = true;
      void peer.accept(state.sdp).catch(fail);
    }
  };
  const schedule = () => {
    if (signal.aborted || approving) return;
    window.clearTimeout(pollTimer);
    pollTimer = window.setTimeout(() => void poll().catch(fail), connected ? 10_000 : 2_000);
  };
  const poll = async () => {
    if (!token || signal.aborted || approving) return;
    const wasApproved = approved;
    reading = callbacks.call({ action: "poll", token });
    const state = await reading;
    reading = undefined;
    if (signal.aborted || approving || wasApproved !== approved) return;
    observe(state);
    schedule();
  };
  const begin = async () => {
    const state = await callbacks.call(
      host
        ? {
            action: "create",
            deviceId: start.source.deviceId,
            ...(start.revision === undefined
              ? {}
              : { access: { type: "saved", revision: start.revision } }),
          }
        : { action: "join", ...start },
    );
    token = state.token;
    if (signal.aborted) {
      if (token) await callbacks.call({ action: "end", token });
      return;
    }
    if (!token || (host ? state.phase !== "waiting" || !state.code : state.phase !== "requested"))
      return fail();
    observe(state);
    schedule();
  };
  callbacks.change({ phase: "starting" });
  void begin().catch(fail);
  return {
    close: () => close(),
    setHostPaused(files: AssistanceFiles, paused: boolean) {
      return hostInput?.setPaused(files, paused) ?? false;
    },
    approve(mode: PacScreenMode, requester: string, files = false) {
      if (
        !host ||
        !token ||
        !email ||
        requester !== email ||
        approving ||
        approved ||
        signal.aborted
      )
        return;
      approving = true;
      grant = mode;
      allowFiles = files && mode === "control";
      window.clearTimeout(pollTimer);
      showConnection();
      const participant = token;
      // Complete the outstanding read before changing phase in the desktop broker.
      void Promise.resolve(reading)
        .then(async (previous) => {
          if (signal.aborted) return;
          if (previous && (previous.phase !== "requested" || previous.guestEmail !== requester))
            return fail();
          const state = await callbacks.call(
            mode === "control" && allowFiles
              ? { action: "approve", mode, token: participant, files: true }
              : { action: "approve", mode, token: participant },
          );
          if (signal.aborted) return;
          if (state.phase !== "approved" || state.mode !== mode) return fail();
          approving = false;
          approved = true;
          observe(state);
          schedule();
        })
        .catch(fail);
    },
    send(input: ScreenInput) {
      if (!host && connected && grant === "control" && !signal.aborted) peer?.send(input);
    },
  };
}
