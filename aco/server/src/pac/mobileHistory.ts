import type { PacMobileRegistration } from "@t3tools/pac-contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

export interface MobileHistoryRow {
  readonly sessionId: string;
  readonly installationId: string | null;
  readonly proofKey: string | null;
  readonly loginId: string | null;
  readonly deviceId: string | null;
  readonly kind: "phone" | "tablet";
  readonly os: string | null;
  readonly name: string | null;
  readonly issuedAt: string;
  readonly firstConnectedAt: string | null;
  readonly lastConnectedAt: string | null;
  readonly revokedAt: string | null;
  readonly expiresAt: string;
}

/** Installation and node IDs are presentation hints only. The server owns each grant and its lifetime. */
export function makeMobileHistory(sql: SqlClient.SqlClient) {
  let initialized = false;
  const ensureTable = Effect.fnUntraced(function* () {
    if (initialized) return;
    yield* sql`
      CREATE TABLE IF NOT EXISTS pac_mobile_sessions (
        session_id TEXT PRIMARY KEY REFERENCES auth_sessions(session_id) ON DELETE CASCADE,
        installation_id TEXT,
        device_id TEXT,
        kind TEXT CHECK (kind IN ('phone', 'tablet')),
        os TEXT,
        name TEXT,
        first_connected_at TEXT,
        forgotten INTEGER NOT NULL DEFAULT 0
      )
    `;
    yield* sql`
      CREATE TABLE IF NOT EXISTS pac_mobile_logins (
        session_id TEXT PRIMARY KEY REFERENCES auth_sessions(session_id) ON DELETE CASCADE,
        login_id TEXT NOT NULL
      )
    `;
    // Removing a visit must never restore the login that opened it.
    yield* sql`
      CREATE TABLE IF NOT EXISTS pac_mobile_revocations (login_id TEXT PRIMARY KEY)
    `;
    initialized = true;
  });

  const blocked = Effect.fn("pac.mobileHistory.blocked")(function* (loginId: string) {
    yield* ensureTable();
    const rows = yield* sql`SELECT 1 FROM pac_mobile_revocations WHERE login_id = ${loginId}`.pipe(
      NodeSqliteClient.readOnly,
    );
    return rows.length !== 0;
  });

  const bind = Effect.fn("pac.mobileHistory.bind")(function* (sessionId: string, loginId: string) {
    yield* ensureTable();
    yield* sql`INSERT INTO pac_mobile_logins (session_id, login_id) VALUES (${sessionId}, ${loginId})`;
  });

  const block = Effect.fn("pac.mobileHistory.block")(function* (loginId: string) {
    yield* ensureTable();
    yield* sql`INSERT OR IGNORE INTO pac_mobile_revocations (login_id) VALUES (${loginId})`;
  });

  const register = Effect.fn("pac.mobileHistory.register")(function* (
    sessionId: string,
    input: PacMobileRegistration,
  ) {
    yield* ensureTable();
    yield* sql`
      INSERT INTO pac_mobile_sessions (session_id, installation_id, device_id, kind, os, name, first_connected_at)
      SELECT session_id, ${input.installationId}, ${input.deviceId ?? null},
             ${input.kind}, ${input.os}, NULLIF(${input.name}, ''), last_connected_at
      FROM auth_sessions WHERE session_id = ${sessionId} AND revoked_at IS NULL
      ON CONFLICT(session_id) DO UPDATE SET
        device_id = COALESCE(excluded.device_id, pac_mobile_sessions.device_id),
        kind = excluded.kind,
        os = excluded.os,
        name = COALESCE(excluded.name, pac_mobile_sessions.name),
        first_connected_at = COALESCE(pac_mobile_sessions.first_connected_at, excluded.first_connected_at)
      WHERE pac_mobile_sessions.forgotten = 0
        AND pac_mobile_sessions.installation_id = excluded.installation_id
    `;
  });

  const list = Effect.fn("pac.mobileHistory.list")(function* () {
    yield* ensureTable();
    return yield* sql<MobileHistoryRow>`
      SELECT s.session_id AS sessionId, m.installation_id AS installationId, m.device_id AS deviceId,
             s.proof_key_thumbprint AS proofKey, l.login_id AS loginId,
             COALESCE(m.kind, CASE WHEN s.client_device_type = 'tablet' THEN 'tablet' ELSE 'phone' END) AS kind,
             COALESCE(m.os, s.client_os) AS os, COALESCE(m.name, s.client_label) AS name,
             s.issued_at AS issuedAt, m.first_connected_at AS firstConnectedAt, s.last_connected_at AS lastConnectedAt,
             s.revoked_at AS revokedAt, s.expires_at AS expiresAt
      FROM auth_sessions s LEFT JOIN pac_mobile_sessions m ON s.session_id = m.session_id
      LEFT JOIN pac_mobile_logins l ON l.session_id = s.session_id
      WHERE (s.client_device_type IN ('mobile', 'tablet') OR m.kind IS NOT NULL OR l.login_id IS NOT NULL)
        AND COALESCE(m.forgotten, 0) = 0
      ORDER BY COALESCE(s.last_connected_at, s.issued_at) DESC, s.session_id
    `.pipe(NodeSqliteClient.readOnly);
  });

  const forget = Effect.fn("pac.mobileHistory.forget")(function* (sessionId: string) {
    yield* ensureTable();
    // The server can still list the session, and account discovery can independently list its node.
    // Retain only those two keys to suppress both sources.
    yield* sql`
      INSERT INTO pac_mobile_sessions (session_id, forgotten) VALUES (${sessionId}, 1)
      ON CONFLICT(session_id) DO UPDATE SET
        forgotten = 1, installation_id = NULL, kind = NULL, os = NULL, name = NULL,
        first_connected_at = NULL
    `;
  });

  const forgottenDeviceIds = Effect.fn("pac.mobileHistory.forgottenDeviceIds")(function* () {
    yield* ensureTable();
    const rows = yield* sql<{ deviceId: string }>`
      SELECT device_id AS deviceId FROM pac_mobile_sessions
      WHERE device_id IS NOT NULL
      GROUP BY device_id HAVING MIN(forgotten) = 1
    `.pipe(NodeSqliteClient.readOnly);
    return rows.map((row) => row.deviceId);
  });

  const proofSessions = Effect.fn("pac.mobileHistory.proofSessions")(function* () {
    return yield* sql<{ sessionId: string; proofKey: string }>`
      SELECT session_id AS sessionId, proof_key_thumbprint AS proofKey
      FROM auth_sessions WHERE proof_key_thumbprint IS NOT NULL AND revoked_at IS NULL
    `.pipe(NodeSqliteClient.readOnly);
  });

  return { register, list, forget, forgottenDeviceIds, blocked, bind, block, proofSessions };
}
