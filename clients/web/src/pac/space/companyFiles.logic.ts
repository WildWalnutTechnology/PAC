import type { ProjectEntry } from "@t3tools/contracts";
import type { FileEntry } from "@t3tools/pac-contracts";
import { fileNameCollator } from "../files/fileNameCollator";
import { baseName, parentPath } from "../files/files.logic";
import type { SpaceNode } from "./spaceOverview.types";

export interface CompanyFile {
  readonly name: string;
  readonly path: string;
  readonly date: string | undefined;
}

function validPath(path: string) {
  return (
    !/^(?:[a-z]:|~[\\/])/iu.test(path) &&
    !path.split(/[\\/]/u).some((part) => !part || part.startsWith("."))
  );
}

// Only the current checkout belongs in this list. Older versions, removed files and
// outputs from other worktrees remain available in the project history.
export function companyFiles(
  workspace: string,
  entries: readonly ProjectEntry[],
  nodes: readonly SpaceNode[],
  homeRoot: string | undefined,
  metadata: readonly FileEntry[],
) {
  const paths = new Map<string, string | undefined>();
  const dates = new Map<string, string>();
  for (const node of nodes) {
    if (node.kind === "file" && node.cwd === workspace && node.path && node.date)
      dates.set(node.path, node.date);
  }
  for (const entry of entries) {
    if (entry.kind !== "file" || !validPath(entry.path)) continue;
    paths.set(entry.path, dates.get(entry.path));
  }
  if (homeRoot) {
    const prefix = homeRoot + "/";
    for (const entry of metadata) {
      if (entry.type !== "file" || !entry.path.startsWith(prefix)) continue;
      const relative = entry.path.slice(prefix.length);
      if (validPath(relative)) paths.set(relative, entry.mtime);
    }
  }
  const files: CompanyFile[] = [];
  const names = new Set<string>();
  const duplicates = new Set<string>();
  for (const [path, date] of paths) {
    const name = baseName(path);
    if (names.has(name)) duplicates.add(name);
    names.add(name);
    files.push({ path, name, date });
  }
  const byName = fileNameCollator("variant");
  files.sort(
    (a, b) =>
      (b.date ?? "").localeCompare(a.date ?? "") ||
      byName.compare(a.name, b.name) ||
      byName.compare(parentPath(a.path), parentPath(b.path)),
  );
  return { files, duplicates };
}
