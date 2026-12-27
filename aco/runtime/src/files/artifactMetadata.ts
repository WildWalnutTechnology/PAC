// oxlint-disable effecttsgo/node-builtin-import -- File versions are local filesystem snapshots.
import * as NodeFS from "node:fs";

import type { FileArtifact } from "@t3tools/pac-contracts";

import type { PacDb } from "../store/sqlite.ts";
import { isContentSkipped, snippetAround, tokensOf } from "./searchIndex.ts";

export type ArtifactDetails = Pick<
  FileArtifact,
  "title" | "description" | "purpose" | "projectId" | "projectTitle"
>;

// Keep the digest after the snapshot expires. A rebuild of either FTS index
// must never remove the description or make it apply to new bytes at this path.
export const ARTIFACT_METADATA_MIGRATION = `
  ALTER TABLE artifacts ADD COLUMN purpose TEXT;
  ALTER TABLE artifacts ADD COLUMN project_id TEXT;
  ALTER TABLE artifacts ADD COLUMN project_title TEXT;
  ALTER TABLE artifacts ADD COLUMN content_sha256 TEXT;
  ALTER TABLE artifacts ADD COLUMN content_size INTEGER;
  ALTER TABLE artifacts ADD COLUMN content_stamp TEXT;
  UPDATE artifacts SET (content_sha256, content_size) =
    (SELECT sha256, size FROM versions WHERE version_id = artifacts.version_id);
  CREATE INDEX artifacts_by_content ON artifacts(path, content_sha256, id);
  CREATE VIRTUAL TABLE fts_artifacts USING fts5(
    title, purpose, description, project_title, content='artifacts', content_rowid='id', tokenize='trigram'
  );
  INSERT INTO fts_artifacts(fts_artifacts) VALUES ('rebuild');
  CREATE TRIGGER artifact_insert AFTER INSERT ON artifacts BEGIN
    -- A rolled-back runtime only supplies version_id.
    UPDATE artifacts SET (content_sha256, content_size) =
      (SELECT sha256, size FROM versions WHERE version_id = new.version_id)
      WHERE id = new.id AND new.content_sha256 IS NULL AND new.version_id IS NOT NULL;
    INSERT INTO fts_artifacts(rowid, title, purpose, description, project_title)
    VALUES (new.id, new.title, new.purpose, new.description, new.project_title);
  END;
  CREATE TRIGGER artifact_delete AFTER DELETE ON artifacts BEGIN
    INSERT INTO fts_artifacts(fts_artifacts, rowid, title, purpose, description, project_title)
    VALUES ('delete', old.id, old.title, old.purpose, old.description, old.project_title);
  END;
  CREATE TRIGGER artifact_update AFTER UPDATE OF title, purpose, description, project_title ON artifacts
    WHEN old.title IS NOT new.title OR old.purpose IS NOT new.purpose
      OR old.description IS NOT new.description OR old.project_title IS NOT new.project_title BEGIN
    INSERT INTO fts_artifacts(fts_artifacts, rowid, title, purpose, description, project_title)
    VALUES ('delete', old.id, old.title, old.purpose, old.description, old.project_title);
    INSERT INTO fts_artifacts(rowid, title, purpose, description, project_title)
    VALUES (new.id, new.title, new.purpose, new.description, new.project_title);
  END;
`;

export async function contentStamp(abs: string) {
  const stat = await NodeFS.promises.lstat(abs, { bigint: true });
  if (!stat.isFile()) return undefined;
  return {
    key: [stat.size, stat.dev, stat.ino, stat.mtimeNs, stat.ctimeNs].join(":"),
    size: Number(stat.size),
  };
}

/** A heading is evidence about this snapshot. Never copy chat messages or arbitrary file bodies. */
export async function documentHeading(rel: string, blob: string): Promise<string | undefined> {
  if (!/\.(?:md|markdown)$/i.test(rel) || isContentSkipped(rel) || /(^|\/)\./.test(rel))
    return undefined;
  const handle = await NodeFS.promises.open(blob, "r").catch(() => undefined);
  if (!handle) return undefined;
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(2048), 0, 2048, 0);
    const heading = /^#{1,3}[ \t]+([^\r\n]{1,180})\r?$/m.exec(
      buffer.toString("utf8", 0, bytesRead),
    );
    return heading?.[1]?.trim() || undefined;
  } finally {
    await handle.close();
  }
}

export function artifactPaths(
  db: PacDb,
  query: string,
  limit: number,
  under: string,
  schema: "main" | "file_search",
): string[] {
  const tokens = tokensOf(query);
  if (!tokens.length) return [];
  const long = tokens.filter((token) => /^.{3}/u.test(token));
  const short = tokens.filter((token) => !long.includes(token));
  const filters = ["a.content_sha256 IS NOT NULL"];
  const params: string[] = [];
  if (long.length) {
    filters.push("fts_artifacts MATCH ?");
    params.push(long.map((token) => `"${token.replaceAll('"', '""')}"`).join(" AND "));
  }
  for (const token of short) {
    filters.push(
      "instr(lower(concat_ws(' ', a.title, a.purpose, a.description, a.project_title)), ?) > 0",
    );
    params.push(token);
  }
  if (under) {
    filters.push("(a.path = ? OR instr(a.path, ?) = 1)");
    params.push(under, under + "/");
  }
  const from = long.length
    ? "fts_artifacts JOIN artifacts a ON a.id = fts_artifacts.rowid"
    : "artifacts a";
  // A missing output retains its chat card. Rank known live paths ahead of
  // these cards without excluding a fresh write that the crawler hasn't seen.
  return db
    .all<{ path: string }>(
      `SELECT a.path FROM ${from} WHERE ${filters.join(" AND ")}
       GROUP BY a.path
       ORDER BY EXISTS(SELECT 1 FROM ${schema}.fts_index_docs d WHERE d.path = a.path) DESC,
                MAX(a.id) DESC LIMIT ?`,
      ...params,
      limit,
    )
    .map((row) => row.path);
}

export function artifactSnippet(artifact: FileArtifact, query: string) {
  const tokens = tokensOf(query);
  const text = [artifact.title, artifact.purpose, artifact.description, artifact.projectTitle]
    .filter(Boolean)
    .join(" · ");
  // A historical row may have matched. Only disclose text from the current version.
  const lower = text.toLowerCase();
  return tokens.every((token) => lower.includes(token)) ? snippetAround(text, tokens) : undefined;
}
