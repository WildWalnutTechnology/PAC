import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import type { ProjectId } from "@t3tools/contracts";

import { pacMemoryPolicy } from "./policy.ts";
import { botPeerId, peerSegment } from "./wings.ts";

export function memoryPeer(projectId: string, ownerBotId?: string | null) {
  return ownerBotId
    ? botPeerId(ownerBotId)
    : `project-${Buffer.from(projectId, "utf8").toString("hex")}`;
}

export function spaceMemoryPeer(spaceId: string): string {
  return "space-" + peerSegment(spaceId);
}

export function spaceIdOfPeer(peer: string): string {
  if (!peer.startsWith("space-")) return peer;
  const id = peer.slice("space-".length);
  return id.startsWith("~") ? Buffer.from(id.slice(1), "base64url").toString("utf8") : id;
}

export const ProjectMemoryPeer = Context.Reference<
  (id: ProjectId) => Effect.Effect<string | undefined>
>("pac/ProjectMemoryPeer", { defaultValue: () => () => Effect.undefined });

export const layer = Layer.effect(
  ProjectMemoryPeer,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    return (id: ProjectId) =>
      sql<{
        owner: string | null;
      }>`SELECT owner_bot_id AS owner FROM projection_projects p WHERE project_id=${id} AND deleted_at IS NULL
    AND (${pacMemoryPolicy() ? 1 : 0}=1 OR owner_bot_id IS NOT NULL OR EXISTS(SELECT 1 FROM pac_bot_tasks t WHERE t.project_id=p.project_id))`.pipe(
        Effect.map((rows) => (rows[0] ? memoryPeer(id, rows[0].owner) : undefined)),
        Effect.orDie,
      );
  }),
);
