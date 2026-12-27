/** Git unified patches have two independent line counters. Hunk headers restart them.
 * The raw patch stays selectable, including metadata for empty, renamed and binary files. */
export type PatchLine = {
  readonly offset: number;
  readonly number: number | null;
  readonly kind: "add" | "remove" | "context" | "info";
  readonly text: string;
};

export function patchLines(diff: string, limit: number) {
  const rows: PatchLine[] = [];
  let oldLine = 0,
    newLine = 0;
  let inHunk = false;
  let offset = 0;
  while (rows.length < limit && offset < diff.length) {
    const start = offset;
    const end = diff.indexOf("\n", offset);
    const line = diff.slice(offset, end < 0 ? diff.length : end).replace(/\r$/u, "");
    offset = end < 0 ? diff.length : end + 1;
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/u.exec(line);
    if (header) {
      inHunk = true;
      oldLine = Number(header[1]);
      newLine = Number(header[2]);
    } else if (line.startsWith("diff --git ")) {
      inHunk = false;
    } else if (inHunk && line.startsWith("+")) {
      rows.push({ offset: start, kind: "add", number: newLine++, text: line });
      continue;
    } else if (inHunk && line.startsWith("-")) {
      rows.push({ offset: start, kind: "remove", number: oldLine++, text: line });
      continue;
    } else if (inHunk && line.startsWith(" ")) {
      oldLine++;
      rows.push({ offset: start, kind: "context", number: newLine++, text: line });
      continue;
    }
    rows.push({ offset: start, kind: "info", number: null, text: line });
  }
  return { rows, more: offset < diff.length };
}

/** The file and its stats are already in the row above a per-file diff.
 * Collapse only the preamble of a single text patch. A binary or rename-only
 * change may consist entirely of headers, so keep those in the main view. */
export function filePatch(diff: string, limit: number) {
  const { rows, more } = patchLines(diff, limit);
  const hunk = rows.findIndex(
    (row) => row.kind === "info" && /^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/u.test(row.text),
  );
  const first = hunk >= 0 ? rows[hunk] : undefined;
  if (
    !first ||
    !rows[hunk + 1] ||
    rows.slice(1, hunk).some((row) => row.text.startsWith("diff --git "))
  ) {
    return { rows, more, metadata: "" };
  }
  // Keep function names attached to their hunks.
  const start = first.text.endsWith(" @@") ? hunk + 1 : hunk;
  return {
    rows: rows.slice(start),
    more,
    metadata: rows
      .slice(0, start)
      .map((row) => row.text)
      .join("\n"),
  };
}
