import {
  AuthAccessReadScope,
  AuthAccessWriteScope,
  AuthOrchestrationReadScope,
  type AuthSessionId,
} from "@t3tools/contracts";
import type { PacMobileAccess } from "@t3tools/pac-contracts";
import {
  mobileGroups,
  mobileRegistration,
} from "@t3tools/pac-aco-runtime/computer-link/mobileAccess.ts";
import { isRecord } from "@t3tools/pac-aco-runtime/util.ts";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import { disconnectMobileSession } from "./mobileDisconnect.ts";
import { makeMobileHistory } from "./mobileHistory.ts";

export class MobileAccessError extends Schema.TaggedError<MobileAccessError>()(
  "MobileAccessError",
  {
    code: Schema.Literals([
      "invalid_request",
      "invalid_registration",
      "scope_required",
      "device_changed",
      "still_authorized",
      "login_revoked",
      "mobile_access_failed",
    ]),
    stage: Schema.optionalKey(Schema.String),
    cause: Schema.optionalKey(Schema.Defect()),
  },
) {}

const problem = (code: MobileAccessError["code"]) => new MobileAccessError({ code });
const isMobileAccessError = Schema.is(MobileAccessError);
const failure = (stage: string) => (cause: unknown) =>
  isMobileAccessError(cause)
    ? cause
    : new MobileAccessError({ code: "mobile_access_failed", stage, cause });
type Caller = EnvironmentAuth.AuthenticatedSession;
type Exchange = ReturnType<
  EnvironmentAuth.EnvironmentAuth["Service"]["exchangeBootstrapCredentialForAccessToken"]
>;
type Operation<A = void> = Effect.Effect<A, MobileAccessError>;

export class MobileAccess extends Context.Service<
  MobileAccess,
  {
    readonly check: (loginId: unknown) => Operation;
    readonly exchange: (
      loginId: string,
      issue: Exchange,
    ) => Effect.Effect<Effect.Success<Exchange>, Effect.Error<Exchange> | MobileAccessError>;
    readonly register: (caller: Caller, body: unknown) => Operation;
    readonly list: (caller: Caller) => Operation<PacMobileAccess>;
    readonly manage: (caller: Caller, body: unknown) => Operation;
  }
>()("t3/pac/mobileAccessService/MobileAccess") {}

const make = Effect.gen(function* () {
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const sessions = yield* SessionStore.SessionStore;
  const sql = yield* SqlClient.SqlClient;
  const digest = yield* Digest.Digest;
  const history = makeMobileHistory(sql);
  const gate = yield* Semaphore.make(1);

  // The opaque login marker can only deny a repeat exchange. It never grants access.
  const check = Effect.fn("MobileAccess.check")(
    function* (loginId: unknown) {
      if (typeof loginId !== "string" || !/^[a-f0-9]{64}$/u.test(loginId))
        return yield* problem("invalid_request");
      if (yield* history.blocked(loginId)) return yield* problem("login_revoked");
    },
    Effect.mapError(failure("check-login")),
  );

  // The native preflight is an optimization. Check again before spending the ordinary
  // bootstrap credential, with revocation excluded until this session is bound.
  const exchange = Effect.fn("MobileAccess.exchange")(function* (loginId: string, issue: Exchange) {
    yield* check(loginId);
    const result = yield* issue;
    const session = yield* sessions
      .verify(result.access_token)
      .pipe(Effect.mapError(failure("verify-login")));
    yield* history.bind(session.sessionId, loginId).pipe(
      Effect.onError(() => sessions.revoke(session.sessionId).pipe(Effect.ignore)),
      Effect.mapError(failure("bind-login")),
    );
    return result;
  }, gate.withPermits(1));

  const register = Effect.fn("MobileAccess.register")(
    function* (caller: Caller, body: unknown) {
      if (!caller.scopes.includes(AuthOrchestrationReadScope))
        return yield* problem("scope_required");
      const input = mobileRegistration(body);
      if (!input) return yield* problem("invalid_registration");
      yield* history.register(caller.sessionId, input);
    },
    gate.withPermits(1),
    Effect.mapError(failure("register")),
  );

  const proofScope = Effect.fnUntraced(function* (active: ReadonlyMap<string, unknown>) {
    const byProof = new Map<string, Set<string>>();
    for (const row of yield* history.proofSessions()) {
      if (!active.has(row.sessionId)) continue;
      const ids = byProof.get(row.proofKey) ?? new Set<string>();
      ids.add(row.sessionId);
      byProof.set(row.proofKey, ids);
    }
    return (key: string, ids: readonly string[]) => {
      const scope = byProof.get(key);
      return scope
        ? scope.size === ids.length && ids.every((id) => scope.has(id))
        : ids.length === 0;
    };
  });

  const deviceKey = (proof: string) =>
    digest.digestHex(Digest.sha256, new TextEncoder().encode("pac.mobile-device.v1:" + proof)).pipe(
      Effect.map((id) => "trust:" + id),
      Effect.mapError(failure("identify-trust")),
    );

  const snapshot = Effect.fnUntraced(function* (caller: Caller) {
    const rows = yield* history.list().pipe(Effect.mapError(failure("read-history")));
    const clients = yield* auth
      .listClientSessions(caller.sessionId)
      .pipe(Effect.mapError(failure("read-sessions")));
    const active = new Map(clients.map((s) => [String(s.sessionId), s]));
    const grants = yield* auth.listConnectDevices().pipe(Effect.mapError(failure("read-trust")));
    const trusted = [];
    for (const grant of grants) {
      const proofKey = grant.proofKeyThumbprint;
      const client = grant.client;
      if (
        client?.deviceType !== "mobile" &&
        client?.deviceType !== "tablet" &&
        !rows.some((row) => row.proofKey === proofKey)
      )
        continue;
      const approvedAt = DateTime.formatIso(grant.approvedAt);
      trusted.push({
        key: yield* deviceKey(proofKey),
        proofKey,
        approvedAt,
        kind: client?.deviceType === "tablet" ? ("tablet" as const) : ("phone" as const),
        os: client?.os ?? null,
        name: client?.label ?? null,
      });
    }
    const groups = mobileGroups(rows, active, trusted);
    if (groups.some((g) => g.proofKey)) {
      const covers = yield* proofScope(active).pipe(Effect.mapError(failure("read-key-scope")));
      for (const { device, proofKey } of groups) {
        if (!proofKey) continue;
        if (!device.trusted) device.key = yield* deviceKey(proofKey);
        // A proof key can also have non-mobile sessions that are absent from this page.
        if (!covers(proofKey, device.sessionIds)) device.revokeMode = "sessions";
      }
    }
    return { groups, active };
  });

  const list = Effect.fn("MobileAccess.list")(
    function* (caller: Caller) {
      if (!caller.scopes.includes(AuthAccessReadScope)) return yield* problem("scope_required");
      const { groups } = yield* snapshot(caller);
      return {
        devices: groups.map((g) => g.device),
        canManage: caller.scopes.includes(AuthAccessWriteScope),
        forgottenDeviceIds: yield* history.forgottenDeviceIds(),
      };
    },
    Effect.mapError(failure("read-forgotten")),
  );

  const manage = Effect.fn("MobileAccess.manage")(function* (caller: Caller, body: unknown) {
    if (
      !caller.scopes.includes(AuthAccessReadScope) ||
      !caller.scopes.includes(AuthAccessWriteScope)
    )
      return yield* problem("scope_required");
    if (!isRecord(body)) return yield* problem("invalid_request");
    const { key, action, sessionIds, revokeMode } = body;
    const { groups, active } = yield* snapshot(caller);
    const target = groups.find((g) => g.device.key === key);
    if (!target || target.device.current) return yield* problem("device_changed");
    const ids = target.device.sessionIds;
    if (action === "forget") {
      if (ids.length || target.device.trusted) return yield* problem("still_authorized");
      yield* sql
        .withTransaction(Effect.forEach(target.records, history.forget, { discard: true }))
        .pipe(Effect.mapError(failure("forget")));
      return;
    }
    if (
      (action !== "disconnect" && action !== "revoke") ||
      (!ids.length &&
        !(action === "revoke" && target.device.trusted && target.device.revokeMode === "device")) ||
      !Array.isArray(sessionIds) ||
      ids.length !== sessionIds.length ||
      ids.some((id, i) => id !== sessionIds[i]) ||
      (action === "revoke" &&
        ((revokeMode ?? "sessions") !== target.device.revokeMode ||
          body.trustedSince !==
            (target.device.trusted ? target.device.firstAuthorizedAt : undefined)))
    )
      return yield* problem("device_changed");

    const confirmed: AuthSessionId[] = [];
    for (const id of ids) {
      const session = active.get(id);
      if (!session || session.current) return yield* problem("device_changed");
      confirmed.push(session.sessionId);
    }
    if (action === "disconnect") {
      for (const id of confirmed)
        yield* disconnectMobileSession(id).pipe(
          Effect.provideService(SessionStore.SessionStore, sessions),
        );
      return;
    }
    const proof = target.proofKey;
    if (proof && target.device.revokeMode === "device") {
      const unchanged = Effect.gen(function* () {
        const clients = yield* auth.listClientSessions(caller.sessionId);
        const covers = yield* proofScope(new Map(clients.map((s) => [String(s.sessionId), s])));
        if (target.device.trusted) {
          const grants = yield* auth.listConnectDevices();
          if (
            !grants.some(
              (g) =>
                g.proofKeyThumbprint === proof &&
                DateTime.formatIso(g.approvedAt) === target.device.firstAuthorizedAt,
            )
          )
            return false;
        }
        return covers(proof, ids);
      }).pipe(
        Effect.mapError((cause) => new EnvironmentAuth.ServerAuthSessionsListError({ cause })),
      );
      if (
        !(yield* auth
          .revokeConnectDevice(proof, unchanged)
          .pipe(Effect.mapError(failure("revoke-trust"))))
      )
        return yield* problem("device_changed");
      return;
    }
    if (target.loginId)
      yield* history.block(target.loginId).pipe(Effect.mapError(failure("block-login")));
    // Another management surface may already have ended one of the confirmed sessions.
    // Finish the rest before checking the postcondition.
    const results = yield* Effect.forEach(confirmed, (id) => Effect.result(auth.revokeSession(id)));
    const remaining = yield* auth
      .listClientSessions(caller.sessionId)
      .pipe(Effect.mapError(failure("verify-revocation")));
    if (remaining.some((session) => confirmed.includes(session.sessionId))) {
      const failed = results.find((result) => result._tag === "Failure");
      if (failed) return yield* failure("revoke-session")(failed.failure);
      return yield* problem("device_changed");
    }
  }, gate.withPermits(1));

  return MobileAccess.of({ check, exchange, register, list, manage });
});

export const layer = Layer.effect(MobileAccess, make).pipe(Layer.provide(Digest.layerWebCrypto));
