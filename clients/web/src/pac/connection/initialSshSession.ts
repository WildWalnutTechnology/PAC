import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import {
  AuthSessionState,
  AuthStandardClientScopes,
  type ExecutionEnvironmentDescriptor,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

// The HTTP grant belongs only to the connection that just verified it.
const checked = new WeakMap<
  ExecutionEnvironmentDescriptor,
  {
    readonly baseUrl: string;
    readonly token: string;
    readonly state: AuthSessionState;
    readonly at: number;
  }
>();
const consumed = new WeakSet<ExecutionEnvironmentDescriptor>();
const reuseMs = 3_000;
const validSession = Schema.is(AuthSessionState);
const decodeExpiry = Schema.decodeUnknownOption(Schema.DateTimeUtcFromMillis);
const decodeWireExpiry = Schema.decodeUnknownOption(Schema.DateTimeUtcFromString);
const listeners = new Set<() => void>();

export function subscribeOpeningSession(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function rememberSshSession(
  descriptor: ExecutionEnvironmentDescriptor,
  baseUrl: string,
  token: string,
  answer: AuthSessionState | (Omit<AuthSessionState, "expiresAt"> & { readonly expiresAt: string }),
) {
  // The mobile bridge returns JSON. Electron's structured clone keeps the epoch
  // but drops the DateTime prototype. Validate both before reusing the grant.
  if (
    consumed.has(descriptor) ||
    !answer.authenticated ||
    !/^http:\/\/127\.0\.0\.1:\d+\/?$/u.test(baseUrl)
  )
    return;
  let state = answer;
  if (answer.expiresAt !== undefined) {
    const expiresAt = Option.getOrUndefined(
      typeof answer.expiresAt === "string"
        ? decodeWireExpiry(answer.expiresAt)
        : decodeExpiry(answer.expiresAt?.epochMilliseconds),
    );
    if (!expiresAt) return;
    state = { ...answer, expiresAt };
  }
  if (!validSession(state)) return;
  const granted = state.permissions ?? state.scopes ?? [];
  if (!AuthStandardClientScopes.every((scope) => granted.includes(scope))) return;
  const entry = { baseUrl, token, state, at: performance.now() };
  checked.set(descriptor, entry);
  for (const listener of listeners) listener();
  // A canceled preparation may never be consumed.
  globalThis.setTimeout(() => {
    if (checked.get(descriptor) !== entry) return;
    checked.delete(descriptor);
    for (const listener of listeners) listener();
  }, reuseMs);
}

// A slow forward can outlive the first check. Ask again in parallel with
// the document, never extending the original answer's lifetime.
export function refreshOpeningSession(prepared: PreparedConnection | null) {
  const bridge = window.desktopBridge;
  if (
    !bridge?.pac ||
    bridge.pac.remoteScreen?.standaloneWindow ||
    prepared?.target._tag !== "SshConnectionTarget"
  )
    return;
  const { descriptor, httpAuthorization, httpBaseUrl } = prepared;
  if (
    !descriptor ||
    consumed.has(descriptor) ||
    descriptor.environmentId !== prepared.environmentId ||
    httpAuthorization?._tag !== "Bearer" ||
    !/^http:\/\/127\.0\.0\.1:\d+\/?$/u.test(httpBaseUrl)
  )
    return;
  const previous = checked.get(descriptor);
  if (previous && performance.now() - previous.at < reuseMs / 2) return;
  checked.delete(descriptor);
  const token = httpAuthorization.token;
  void bridge.fetchSshSessionState(httpBaseUrl, token).then(
    (state) => rememberSshSession(descriptor, httpBaseUrl, token, state),
    () => {
      /* The connected read will check again. */
    },
  );
}

function matchingSession(prepared: PreparedConnection) {
  const { descriptor, httpAuthorization } = prepared;
  if (!descriptor) return;
  const entry = checked.get(descriptor);
  if (
    !entry ||
    prepared.target._tag !== "SshConnectionTarget" ||
    descriptor.environmentId !== prepared.environmentId ||
    prepared.httpBaseUrl !== entry.baseUrl ||
    httpAuthorization?._tag !== "Bearer" ||
    httpAuthorization.token !== entry.token
  )
    return;
  const age = performance.now() - entry.at;
  if (age < 0 || age >= reuseMs) return;
  return entry.state;
}

/** The Bot app talks to ACO over HTTP. It can use this live grant while the
 * separate RPC connection is still receiving the computer's configuration. */
export function openingBotSession(
  descriptor: ExecutionEnvironmentDescriptor,
  connection: { readonly baseUrl: string; readonly authorization: string | null },
) {
  const entry = checked.get(descriptor);
  if (
    !entry ||
    entry.baseUrl !== connection.baseUrl ||
    connection.authorization !== `Bearer ${entry.token}` ||
    performance.now() - entry.at >= reuseMs
  )
    return;
  const state = entry.state;
  if (state.expiresAt && DateTime.toEpochMillis(state.expiresAt) <= Date.now() + reuseMs) return;
  return state;
}

export const takeInitialSession = Effect.fn("pac.takeInitialSession")(function* (
  prepared: PreparedConnection,
) {
  const { descriptor } = prepared;
  if (!descriptor) return;
  consumed.add(descriptor);
  const state = matchingSession(prepared);
  checked.delete(descriptor);
  if (!state) return;
  const expires = state.expiresAt;
  if (expires && DateTime.toEpochMillis(expires) <= (yield* Clock.currentTimeMillis)) return;
  return state;
});
