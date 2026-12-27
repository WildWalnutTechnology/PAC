import { issueRemoteWebSocketTicket } from "@t3tools/client-runtime/authorization";
import type {
  Connectivity,
  ConnectionTarget,
  ConnectionTransientError,
  NetworkStatus,
  PreparedConnection,
} from "@t3tools/client-runtime/connection";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Redacted from "effect/Redacted";
import * as Scope from "effect/Scope";

import { useSelectedComputer } from "../workspaceScope";

const selectedPhone = (target: ConnectionTarget) =>
  target._tag === "SshConnectionTarget" &&
  typeof window !== "undefined" &&
  window.__pacFormFactor === "phone" &&
  document.visibilityState === "visible" &&
  useSelectedComputer.getState().enteredId === target.environmentId;

type OpenSession = NonNullable<Connectivity.Connectivity["Service"]["openSession"]>;
const retryCooldown = Duration.toNanosUnsafe(Duration.minutes(1));
const latestFallback = Duration.toNanosUnsafe(Duration.seconds(7));

function activeSocketUrl(prepared: PreparedConnection) {
  const { target, httpBaseUrl, httpAuthorization, socketUrl } = prepared;
  if (
    !selectedPhone(target) ||
    httpAuthorization?._tag !== "Bearer" ||
    prepared.socketHeaders !== undefined ||
    !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/?$/u.test(httpBaseUrl) ||
    !socketUrl.startsWith(httpBaseUrl.replace(/^http/u, "ws").replace(/\/?$/u, "/")) ||
    !URL.canParse(socketUrl)
  )
    return undefined;
  const url = new URL(socketUrl);
  if (url.pathname !== "/ws" || !url.searchParams.get("wsTicket") || url.searchParams.has("dpop"))
    return undefined;
  return url;
}

/** For an unanswered RPC, race a replacement only after the same host has
 * answered a separate request quickly. The current socket stays usable. */
export function makePhoneRequestHandoff() {
  let last: { id: string; at: bigint } | undefined;
  return (prepared: PreparedConnection) =>
    Effect.gen(function* () {
      if (!activeSocketUrl(prepared)) return false;
      const now = yield* Clock.monotonicTimeNanos;
      const id = prepared.target.environmentId;
      if (last?.id === id && now - last.at < retryCooldown) return false;
      last = { id, at: now };
      return true;
    });
}

/** Keep a slow SSH socket alive while a silent first frame gets one alternative.
 * Only the existing loopback forward and session are eligible. Each socket has
 * its own RPC ticket. Never repeat SSH login, pairing or application commands. */
export function makePhoneSessionOpener(): OpenSession {
  let last: { id: string; at: bigint } | undefined;
  return (prepared, connect, announce) => {
    const { target, httpBaseUrl, httpAuthorization } = prepared;
    const url = activeSocketUrl(prepared);
    if (!url || httpAuthorization?._tag !== "Bearer") return undefined;
    return Effect.gen(function* () {
      const owner = yield* Scope.Scope;
      const primaryScope = yield* Scope.fork(owner);
      const primary = yield* connect(prepared).pipe(Scope.provide(primaryScope));
      yield* announce(primary);
      let backupScope: Scope.Closeable | undefined;
      const backup = Effect.gen(function* () {
        const start = yield* Clock.monotonicTimeNanos;
        if (last?.id === target.environmentId && start - last.at < retryCooldown)
          return yield* Effect.never;
        yield* Effect.sleep("5 seconds");
        const now = yield* Clock.monotonicTimeNanos;
        if (
          now - start > latestFallback ||
          !selectedPhone(target) ||
          (yield* primary.inboundFrames) > 0
        )
          return yield* Effect.never;
        last = { id: target.environmentId, at: now };
        const issued = yield* issueRemoteWebSocketTicket({
          httpBaseUrl,
          bearerToken: httpAuthorization.token,
          use: "rpc",
          timeoutMs: 2_000,
        });
        if (!selectedPhone(target) || (yield* primary.inboundFrames) > 0)
          return yield* Effect.never;
        const replacement = new URL(url);
        replacement.searchParams.set("wsTicket", Redacted.value(issued.ticket));
        backupScope = yield* Scope.fork(owner);
        const second = yield* connect({ ...prepared, socketUrl: replacement.href }).pipe(
          Scope.provide(backupScope),
        );
        yield* second.ready;
        if (!selectedPhone(target)) {
          yield* Scope.close(backupScope, Exit.void);
          return yield* Effect.never;
        }
        return second;
      });
      // The original remains authoritative on errors. The alternate is never
      // published while pending, and can't delay or mask a refusal.
      const winner = yield* Effect.raceFirst(
        primary.ready.pipe(Effect.as(primary)),
        backup.pipe(Effect.catch(() => Effect.never)),
      );
      if (winner !== primary) yield* announce(winner);
      const losing = winner === primary ? backupScope : primaryScope;
      if (losing) {
        yield* Scope.close(losing, Exit.void).pipe(
          Effect.forkScoped({ startImmediately: true, uninterruptible: true }),
        );
      }
      return winner;
    });
  };
}

export const openPhoneSession = makePhoneSessionOpener();

const pendingChecks = new Map<string, () => void>();

/** A live subscription can stop receiving text without an outstanding RPC.
 * Only the supervisor that was listening when that text arrived may act. */
export function waitForPhoneReplyPause(prepared: PreparedConnection) {
  const { target } = prepared;
  if (
    target._tag !== "SshConnectionTarget" ||
    typeof window === "undefined" ||
    window.__pacFormFactor !== "phone"
  )
    return undefined;
  return Effect.callback<void>((resume) => {
    const clear = () => {
      if (pendingChecks.get(target.environmentId) === check)
        pendingChecks.delete(target.environmentId);
    };
    const check = () => {
      if (!selectedPhone(target)) return;
      clear();
      resume(Effect.void);
    };
    pendingChecks.set(target.environmentId, check);
    return Effect.sync(clear);
  });
}

/** One check per pause. No polling between replies or while idle. */
export function schedulePhoneReplyCheck(environmentId: string) {
  const check = pendingChecks.get(environmentId);
  if (!check) return;
  const timer = window.setTimeout(() => {
    if (pendingChecks.get(environmentId) === check) check();
  }, 2400);
  return () => window.clearTimeout(timer);
}

function foregroundRetryStep(failures: number, setupMs: number) {
  // A single short wait for a dropped connection. For quick failures
  // start at 1–2s, growing gradually to avoid sudden jumps in latency.
  if (setupMs < 4_000) {
    if (failures === 0) return -1;
    return Math.max(0, Math.min(4, (failures - 5) / 6));
  }
  const step = Math.min(4, Math.floor((failures + 4) / 8));
  if (failures < 4) return -2; // 250–500ms after a slow first attempt.

  // A relay can spend 10s waiting for the cloud before reporting failure.
  // Credit time already spent waiting. When each connection takes several
  // seconds just to fail, double the next wait only every twelve attempts.
  // A fast failure still uses the ordinary schedule.
  const ceilingMs = 2_000 * 2 ** step;
  if (setupMs >= ceilingMs) return 0;
  return Math.min(Math.floor((failures - 4) / 12), setupMs >= ceilingMs / 2 ? step - 1 : step);
}

function nativePath() {
  const check = window.desktopBridge?.pac?.hasUsableNetworkPath;
  if (!check) return Effect.undefined;
  return Effect.tryPromise({ try: () => check(), catch: () => "path unavailable" as const }).pipe(
    Effect.timeoutOrElse({ duration: "250 millis", orElse: () => Effect.undefined }),
    Effect.orElseSucceed(() => undefined),
  );
}

/** Override the supervisor's timing only on the visible, selected phone workspace. */
export const phoneRetryStep = Effect.fn("PhoneRecovery.retryStep")(function* (
  target: ConnectionTarget,
  error: ConnectionTransientError,
  step: number,
  failedSetupMs = 0,
) {
  if (!selectedPhone(target) || error.httpStatus !== undefined || error.failureCause !== undefined)
    return undefined;
  switch (error.reason) {
    case "network":
    case "transport":
    case "timeout":
      break;
    case "remote-unavailable":
      // SSH setup wraps both a silent tunnel and explicit HTTP refusals.
      if (/\[ssh_http:|(?:The computer answered|HTTP) \d{3}/u.test(error.detail)) return undefined;
      break;
    default:
      return undefined;
  }
  const retry = foregroundRetryStep(step, failedSetupMs);
  // A dropped session gets its fast first retry even on an old path hint.
  // After that, avoid polling an absent radio every second. A usable
  // path wakes this wait. A missed event still leaves a bounded retry.
  if (step > 0 && retry < 3 && (yield* nativePath()) === false)
    return Math.max(retry, step < 3 ? 2 : 3);
  return retry;
});

/** The radio may never report a route change after an upstream outage.
 * Only during a long wait, accept a fresh account response after a failed
 * grant or a real tab selection. Keep the same budget for both signals. */
export function makePhoneRetryHint() {
  let next = 0n;
  return (target: ConnectionTarget, delayMs: number) => {
    if (delayMs < 1_000 || !selectedPhone(target)) return undefined;
    return Effect.gen(function* () {
      if ((yield* Clock.currentTimeNanos) < next) return yield* Effect.never;
      yield* Effect.callback<void>((resume) => {
        const wake = () => {
          if (!selectedPhone(target)) return;
          clear();
          resume(Effect.void);
        };
        const click = (event: MouseEvent) => {
          if (
            !event.isTrusted ||
            event.defaultPrevented ||
            !(event.target instanceof Element) ||
            !event.target.closest("[data-pac-touch-tab]")
          )
            return;
          wake();
        };
        const clear = () => {
          window.removeEventListener("click", click);
          window.removeEventListener("pac:account-reachable", wake);
        };
        window.addEventListener("pac:account-reachable", wake);
        window.addEventListener("click", click, { passive: true });
        return Effect.sync(clear);
      });
      if ((yield* nativePath()) !== true || !selectedPhone(target)) return yield* Effect.never;
      next = (yield* Clock.currentTimeNanos) + Duration.toNanosUnsafe(Duration.seconds(15));
    });
  };
}

/** A page created after the last path change may start with a stale offline
 * flag. In a disagreement, try the connection and let its result decide. */
export function phoneNetworkStatus(reported: NetworkStatus): Effect.Effect<NetworkStatus> {
  if (reported !== "offline" || typeof window === "undefined" || window.__pacFormFactor !== "phone")
    return Effect.succeed(reported);
  return nativePath().pipe(Effect.map((usable) => (usable ? "unknown" : "offline")));
}

/** WKWebView can stay online across a switch from Wi-Fi to cellular. The native
 * path signal wakes a sleeping retry or probes a live socket without closing it. */
export function watchPhoneConnectionPath(wake: () => void) {
  if (typeof window === "undefined" || window.__pacFormFactor !== "phone") return;
  const listener = () => {
    if (document.visibilityState === "visible") wake();
  };
  window.addEventListener("pac:network-path-changed", listener);
  return () => window.removeEventListener("pac:network-path-changed", listener);
}
