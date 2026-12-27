import type { EverythingCategory, EverythingSortKey, FileEntry } from "@t3tools/pac-contracts";

import { parentPath } from "./files.logic";

export interface HighlightSegment {
  readonly text: string;
  readonly match: boolean;
}

const MODIFIER_PREFIXES = ["ext:", "folder:", "dir:", "file:", "size:", "dm:", "path:"];

/** Extracts plain search needles from an Everything query for inline match highlighting. */
export function highlightTermsOf(query: string): string[] {
  const cleaned = query
    .trim()
    .split(/\s+/)
    .filter((raw) => raw.length > 0 && raw !== "|")
    .map((raw) => raw.replace(/^["']|["']$/g, ""))
    .filter((token) => {
      if (token.startsWith("!")) return false;
      const lower = token.toLowerCase();
      return !MODIFIER_PREFIXES.some((prefix) => lower.startsWith(prefix));
    })
    .map((token) => token.replaceAll("*", "").replaceAll("?", ""))
    .filter((token) => token.length > 0);
  return [...new Set(cleaned)];
}

/** Splits `text` into matched / unmatched segments for crisp Everything result highlighting. */
export function splitEverythingHighlights(
  text: string,
  terms: ReadonlyArray<string>,
  matchCase = false,
): ReadonlyArray<HighlightSegment> {
  if (terms.length === 0 || text.length === 0) return [{ text, match: false }];
  const haystack = matchCase ? text : text.toLowerCase();
  const ranges: Array<[number, number]> = [];
  for (const rawTerm of terms) {
    const needle = matchCase ? rawTerm : rawTerm.toLowerCase();
    if (!needle) continue;
    let index = haystack.indexOf(needle, 0);
    while (index >= 0) {
      ranges.push([index, index + needle.length]);
      index = haystack.indexOf(needle, index + needle.length);
    }
  }
  if (ranges.length === 0) return [{ text, match: false }];
  ranges.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const merged: Array<[number, number]> = [];
  for (const [start, end] of ranges) {
    const prev = merged.at(-1);
    if (prev && start <= prev[1]) {
      prev[1] = Math.max(prev[1], end);
    } else {
      merged.push([start, end]);
    }
  }
  const out: HighlightSegment[] = [];
  let cursor = 0;
  for (const [start, end] of merged) {
    if (start > cursor) out.push({ text: text.slice(cursor, start), match: false });
    out.push({ text: text.slice(start, end), match: true });
    cursor = end;
  }
  if (cursor < text.length) out.push({ text: text.slice(cursor), match: false });
  return out;
}

const FALLBACK_CATEGORY_PATTERNS: Record<Exclude<EverythingCategory, "all" | "folder">, RegExp> = {
  document:
    /\.(pdf|docx?|xlsx?|pptx?|odt|ods|odp|rtf|txt|md|markdown|csv|tsv|pages|numbers|key|epub)$/i,
  code: /\.(ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|kt|swift|c|cc|cpp|h|hpp|cs|rb|php|sh|zsh|bash|sql|json|yaml|yml|toml|xml|html|css|scss|less|vue|svelte|astro)$/i,
  image: /\.(png|jpe?g|gif|webp|svg|bmp|ico|avif|heic|heif|tiff?)$/i,
  video: /\.(mp4|mov|mkv|avi|webm|m4v|flv|wmv|mpeg|mpg)$/i,
  audio: /\.(mp3|wav|flac|aac|ogg|opus|m4a|wma|aiff?)$/i,
  archive: /\.(zip|tar|gz|tgz|bz2|xz|7z|rar|zst|dmg|iso)$/i,
};

/** Client-side filter/sort fallback when connected to an older ACO runtime without `/pac/files/everything`. */
export function filterAndSortEverythingFallback(
  entries: ReadonlyArray<FileEntry>,
  options: {
    readonly locale?: string;
    readonly category: EverythingCategory;
    readonly sort: EverythingSortKey;
    readonly descending: boolean;
  },
): FileEntry[] {
  const filtered = entries.filter((entry) => {
    if (options.category === "all") return true;
    if (options.category === "folder") return entry.type === "dir";
    if (entry.type !== "file") return false;
    return FALLBACK_CATEGORY_PATTERNS[options.category].test(entry.name);
  });
  const names = new Intl.Collator(options.locale);
  const dir = options.descending ? -1 : 1;
  return filtered.toSorted((left, right) => {
    if (options.sort === "size") {
      if (left.size !== right.size) return (left.size - right.size) * dir;
    } else if (options.sort === "mtime") {
      const diff = Date.parse(left.mtime) - Date.parse(right.mtime);
      if (diff !== 0) return diff * dir;
    } else if (options.sort === "path") {
      const cmp = names.compare(parentPath(left.path), parentPath(right.path));
      if (cmp !== 0) return cmp * dir;
    } else if (left.type !== right.type) {
      return left.type === "dir" ? -1 : 1;
    }
    return names.compare(left.name, right.name) * dir;
  });
}

export const EVERYTHING_CATEGORIES: ReadonlyArray<EverythingCategory> = [
  "all",
  "folder",
  "document",
  "code",
  "image",
  "video",
  "audio",
  "archive",
];

export const EVERYTHING_SYNTAX_EXAMPLES: ReadonlyArray<{
  readonly syntax: string;
  readonly key: "ext" | "folder" | "size" | "dm" | "not" | "or" | "path";
}> = [
  { syntax: "ext:pdf;md", key: "ext" },
  { syntax: "folder:", key: "folder" },
  { syntax: "size:>10mb", key: "size" },
  { syntax: "dm:today", key: "dm" },
  { syntax: "!draft", key: "not" },
  { syntax: "report | summary", key: "or" },
  { syntax: "path:Documents", key: "path" },
];
