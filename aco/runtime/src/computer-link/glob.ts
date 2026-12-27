/**
 * `**`-aware glob matching on slash-separated relative paths, mirroring the pac-node
 * ws-rpc `matchGlob` in Go: `**` spans zero or more segments, other segments use
 * path.Match semantics (`*`, `?`, `[...]` within one segment). A pattern without `/`
 * matches the basename at any depth.
 */

/** Directories the workspace tools always skip (same list as pac-node defaultIgnoredDirs). */
export const WS_IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  "target",
  ".next",
  ".nuxt",
  ".venv",
  "__pycache__",
  ".turbo",
  ".cache",
  "DerivedData",
  ".cdp-profile",
  ".playwright-mcp",
  ".browser-profile",
]);

/** OS metadata files skipped by workspace globbing so Finder/Explorer noise never tops mtime lists. */
export const WS_IGNORED_FILES = new Set([".DS_Store", "Thumbs.db"]);

const REGEX_SPECIALS = /[.+^${}()|\\]/gu;

function segmentToRegExpSource(seg: string): string {
  let out = "";
  for (let i = 0; i < seg.length; i++) {
    const c = seg[i]!;
    if (c === "*") {
      out += "[^/]*";
    } else if (c === "?") {
      out += "[^/]";
    } else if (c === "[") {
      const end = seg.indexOf("]", i + 1);
      if (end === -1) {
        out += "\\[";
        continue;
      }
      let cls = seg.slice(i + 1, end);
      if (cls.startsWith("!") || cls.startsWith("^")) {
        cls = `^${cls.slice(1)}`;
      }
      out += `[${cls.replace(/\\/gu, "\\\\")}]`;
      i = end;
    } else {
      out += c.replace(REGEX_SPECIALS, "\\$&");
    }
  }
  return out;
}

/**
 * A RegExp over a whole slash-separated relative path implementing `matchGlob` semantics.
 * Without `/` in the pattern it matches the basename at any depth.
 */
export function globToRegExp(pattern: string): RegExp {
  if (!pattern.includes("/")) {
    return new RegExp(`^(?:.*/)?${segmentToRegExpSource(pattern)}$`, "u");
  }
  const parts = pattern.split("/");
  const out: string[] = ["^"];
  for (const [idx, part] of parts.entries()) {
    if (part === "**") {
      if (idx > 0) out.push("/");
      out.push("(?:[^/]+/)*");
    } else {
      if (idx > 0 && parts[idx - 1] !== "**") out.push("/");
      out.push(segmentToRegExpSource(part));
    }
  }
  out.push("$");
  return new RegExp(out.join(""), "u");
}

/** Same semantics as `globToRegExp(pattern).test(slashPath)`. */
export function matchGlob(pattern: string, slashPath: string): boolean {
  if (!pattern) return true;
  return globToRegExp(pattern).test(slashPath);
}
