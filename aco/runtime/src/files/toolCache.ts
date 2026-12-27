// oxlint-disable effecttsgo/node-builtin-import -- Inspect the tool's on-disk cache marker.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const signature = Buffer.from("Signature: 8a477f597d28d172789f06886806bc55");
const goHeader = Buffer.from(
  "This directory holds cached build artifacts from the Go build system.\n",
);

/** CACHEDIR.TAG applies to its whole subtree. A filename or a symlink alone is not a tag. */
export async function taggedCache(dir: string, entries?: readonly NodeFS.Dirent[]) {
  const name = "CACHEDIR.TAG";
  if (entries && !entries.some((entry) => entry.name === name && entry.isFile())) return false;
  return hasHeader(NodePath.join(dir, name), signature);
}

export function goBuildCache(dir: string) {
  return hasHeader(NodePath.join(dir, "README"), goHeader);
}

async function hasHeader(path: string, header: Buffer) {
  try {
    if (!(await NodeFS.promises.lstat(path)).isFile()) return false;
    const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = NodeFS.constants;
    const file = await NodeFS.promises.open(path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
    try {
      const buffer = Buffer.alloc(header.length);
      const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
      return bytesRead === header.length && buffer.equals(header);
    } finally {
      await file.close();
    }
  } catch {
    return false;
  }
}

/** Only implicit copies. Never use this test to delete files or refuse an explicit delivery. */
export async function inToolCache(home: string, rel: string, tags = new Map<string, boolean>()) {
  const parts = rel.split("/");
  parts.pop();
  if (parts.includes("node_modules") || parts.includes("__pycache__")) return true;
  let dir = home;
  for (const part of parts) {
    dir = NodePath.join(dir, part);
    if (!tags.has(dir)) tags.set(dir, await taggedCache(dir));
    if (tags.get(dir)) return true;
  }
  return false;
}
