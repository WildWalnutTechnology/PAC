#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- Standalone CI check outside Effect.
/**
 * A rolled back computer opens migrated databases with the server before: list each destructive file in
 * destructive-migrations.json, and each server migration since 0.5.48 in the updater's ACO_ROLLBACK_MIGRATIONS.
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const root = NodePath.resolve(import.meta.dirname, "../..");
const ROOTS = ["aco/runtime/src", "aco/server/src/persistence/Migrations"];
const DESTRUCTIVE = /\b(DROP\s+(TABLE|COLUMN)|RENAME\s+(COLUMN|TO))\b/i;
const listFile = NodePath.join(root, "aco/release/destructive-migrations.json");
const listed: Record<string, string> = JSON.parse(NodeFS.readFileSync(listFile, "utf8"));

function* sources(dir: string): Generator<string> {
  for (const entry of NodeFS.readdirSync(dir, { withFileTypes: true })) {
    const path = NodePath.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "node_modules") yield* sources(path);
    } else if (/\.ts$/.test(entry.name) && !/\.test\.ts$/.test(entry.name)) yield path;
  }
}

const found = new Set<string>();
for (const base of ROOTS) {
  for (const file of sources(NodePath.join(root, base))) {
    if (DESTRUCTIVE.test(NodeFS.readFileSync(file, "utf8")))
      found.add(NodePath.relative(root, file).split(NodePath.sep).join("/"));
  }
}

const unlisted = [...found].filter((file) => !listed[file]?.trim()).sort();
const stale = Object.keys(listed)
  .filter((file) => !found.has(file))
  .sort();
for (const file of unlisted)
  console.error(
    `${file}: drops or renames a table or column; list it in aco/release/destructive-migrations.json`,
  );
for (const file of stale)
  console.error(
    `aco/release/destructive-migrations.json: ${file} no longer has a destructive migration; remove it`,
  );

/** The last migration of ACO 0.5.48, the oldest release the updater prepares a database for. */
const LAST_UNLISTED_ID = 182;
const manifest = [
  ...NodeFS.readFileSync(
    NodePath.join(root, "aco/server/src/persistence/Migrations.ts"),
    "utf8",
  ).matchAll(/\[\s*(\d+),\s*"(\w+)",\s*\(\) =>\s*import\("([^"]+)"\)/g),
].map(([, id, name, file]) => ({ id: Number(id), name: name!, file: file! }));
const rollback = /^ACO_ROLLBACK_MIGRATIONS="\n([^"]*)"$/m.exec(
  NodeFS.readFileSync(NodePath.join(root, "aco/image/bootstrap.sh"), "utf8"),
)?.[1];
const newer = manifest.filter(({ id }) => id > LAST_UNLISTED_ID);
const forgotten = (rollback ?? "").split("\n").filter(Boolean);
const mistakes = newer
  .filter(
    ({ id, name }) =>
      !forgotten.some((line) => /^[\d.]+:/.test(line) && line.endsWith(`:${id}:${name}`)),
  )
  .map(({ id, name }) => `${id}_${name} is missing; the release before could not be restored`);
if (newer.length === 0 || forgotten.length !== newer.length)
  mistakes.push(
    `lists ${forgotten.length} migrations, the server has ${newer.length} since ${LAST_UNLISTED_ID}`,
  );
for (const { id, name, file } of newer) {
  const text = NodeFS.readFileSync(NodePath.join(root, "aco/server/src/persistence", file), "utf8");
  // After a rollback the next upgrade runs it a second time.
  for (const [statement, kind, object] of text.matchAll(
    /CREATE\s+(?:UNIQUE\s+)?(TABLE|INDEX|TRIGGER)\s+(?!IF\s+NOT\s+EXISTS)(\w+)/gi,
  ))
    if (!new RegExp(`DROP\\s+${kind}\\s+IF\\s+EXISTS\\s+${object}\\b`, "i").test(text))
      mistakes.push(`${id}_${name} cannot run twice: ${statement}`);
  if (/\bADD\s+COLUMN\b/i.test(text) && !/table_info/i.test(text))
    mistakes.push(`${id}_${name} cannot run twice: ADD COLUMN without a table_info check`);
}
for (const mistake of mistakes)
  console.error(`aco/image/bootstrap.sh ACO_ROLLBACK_MIGRATIONS: ${mistake}`);

if (unlisted.length || stale.length || mistakes.length) process.exitCode = 1;
else console.log(`${found.size} destructive migrations, all listed.`);
