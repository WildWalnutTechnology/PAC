import type { AuthSessionId } from "@t3tools/contracts";
import type { ScreenShareTickets } from "@t3tools/pac-aco-runtime/computer-link/screenShare.ts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";

import * as SessionStore from "../auth/SessionStore.ts";

// One server can host several sockets for a session. Scope the listeners to its
// store so the same session ID on another server can never receive this signal.
type Sockets = Set<Deferred.Deferred<void>>;
type Store = SessionStore.SessionStore["Service"];
const byStore = new WeakMap<Store, Map<string, Sockets>>();
const pendingTickets = new WeakMap<Store, readonly ScreenShareTickets[]>();
const connectionEvents = new WeakMap<Store, (online: boolean) => void>();

/** Aggregate RPC and media channels. No session identity enters the system history. */
export function bindConnectionEvents(store: Store, record: (online: boolean) => void) {
  connectionEvents.set(store, record);
  return () => {
    if (connectionEvents.get(store) === record) connectionEvents.delete(store);
  };
}

export function bindDeviceTickets(store: Store, tickets: readonly ScreenShareTickets[]) {
  pendingTickets.set(store, tickets);
}

export const trackSessionDisconnect = Effect.fnUntraced(function* (sessionId: string) {
  const store = yield* SessionStore.SessionStore;
  const signal = yield* Deferred.make<void>();
  yield* Effect.acquireRelease(
    Effect.sync(() => {
      const sessions = byStore.get(store) ?? new Map<string, Sockets>();
      byStore.set(store, sessions);
      if (!sessions.size) connectionEvents.get(store)?.(true);
      const sockets = sessions.get(sessionId) ?? new Set<Deferred.Deferred<void>>();
      sessions.set(sessionId, sockets);
      sockets.add(signal);
      return { sessions, sockets };
    }),
    ({ sessions, sockets }) =>
      Effect.sync(() => {
        sockets.delete(signal);
        if (sockets.size === 0 && sessions.get(sessionId) === sockets) {
          sessions.delete(sessionId);
          if (!sessions.size) connectionEvents.get(store)?.(false);
        }
      }),
  );
  return Deferred.await(signal);
});

// Screen and terminal sockets can outlive the RPC socket. Keep the session
// connected until its last channel closes, even during an RPC reconnect.
export const withMediaSession = Effect.fnUntraced(function* <A, E, R>(
  store: Store,
  sessionId: AuthSessionId,
  serve: Effect.Effect<A, E, R>,
) {
  const disconnect = yield* trackSessionDisconnect(sessionId).pipe(
    Effect.provideService(SessionStore.SessionStore, store),
  );
  const stop = Effect.raceFirst(disconnect, store.awaitInvalidation(sessionId).pipe(Effect.ignore));
  return yield* Effect.acquireUseRelease(
    store.markConnected(sessionId),
    () => Effect.raceFirst(stop, serve),
    () => store.markDisconnected(sessionId),
  );
});

export const disconnectMobileSession = Effect.fn("Pac.disconnectMobileSession")(function* (
  sessionId: string,
) {
  const store = yield* SessionStore.SessionStore;
  for (const tickets of pendingTickets.get(store) ?? []) tickets.invalidateSession(sessionId);
  const sessions = byStore.get(store);
  const sockets = sessions?.get(sessionId);
  if (!sockets) return 0;
  // Detach first: a reconnect during teardown belongs to the next generation.
  sessions?.delete(sessionId);
  if (!sessions?.size) connectionEvents.get(store)?.(false);
  const count = sockets.size;
  for (const socket of sockets) Deferred.doneUnsafe(socket, Effect.void);
  return count;
});
