import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// PAC explicit memories move from OpenViking files to MemPalace drawers: viking://
// destinations are unreachable, so every live row is queued for replayMemory to re-file.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`UPDATE pac_memory_writes SET synced_revision=0,attempts=0,available_at=0,
    uri=CASE WHEN uri LIKE 'viking://%' THEN NULL ELSE uri END WHERE forgotten=0`;
  yield* sql`UPDATE pac_memory_changes SET uri=NULL WHERE uri LIKE 'viking://%'`;
});
