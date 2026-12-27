import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// Preserve the full PAC revision ledger, user edits, permissions and tombstones.
// Only the current live revisions need an EverOS projection. Never resurrect
// deleted content or try to delete old backend IDs from the new store.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`UPDATE pac_memory_changes SET uri=NULL, may_exist=0, put_acknowledged=0, recheck_at=NULL`;
  yield* sql`UPDATE pac_memory_writes SET uri=NULL, attempts=0, available_at=0,
    lease=NULL, lease_until=0, synced_revision=CASE WHEN forgotten=0 THEN 0 ELSE revision END`;
});
