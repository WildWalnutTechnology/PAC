/** The built-in preview without React: front matter, code fences, which text gets which look. */

/** `---` front matter at the top of a Markdown file, split from the body. */
export function splitFrontMatter(text: string): {
  readonly fields: ReadonlyArray<readonly [string, string]>;
  readonly body: string;
} {
  const match = /^﻿?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  if (!match) return { fields: [], body: text };
  const fields: Array<readonly [string, string]> = [];
  for (const line of match[1]!.split(/\r?\n/)) {
    const pair = /^([A-Za-z0-9_.-]+)\s*:\s*(.*)$/.exec(line);
    if (pair) fields.push([pair[1]!, pair[2]!.replace(/^(["'])(.*)\1$/, "$2")]);
    else if (line.trim() !== "" && fields.length > 0) {
      // A continued value (a list item, a wrapped line) belongs to the field above.
      const [key, value] = fields.pop()!;
      fields.push([key, value === "" ? line.trim() : `${value} ${line.trim()}`]);
    }
  }
  return { fields, body: text.slice(match[0].length) };
}

const LANGUAGES: Record<string, string> = {
  cjs: "js",
  mjs: "js",
  htm: "html",
  kt: "kotlin",
  py: "python",
  rb: "ruby",
  rs: "rust",
  sh: "bash",
  zsh: "bash",
  yml: "yaml",
  h: "c",
};

/** The fence language for a file name ("a.tsx" → "tsx"); "" when it has no extension. */
export function fenceLanguage(name: string): string {
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return "";
  const extension = name.slice(dot + 1).toLowerCase();
  if (!/^[a-z0-9+#-]{1,12}$/.test(extension)) return "";
  return LANGUAGES[extension] ?? extension;
}

/** `text` as one fenced block, with a fence longer than any run of backticks inside it. */
export function fenced(text: string, language: string): string {
  let longest = 0;
  for (const run of text.match(/`+/g) ?? []) longest = Math.max(longest, run.length);
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}${language}\n${text.replace(/\n$/, "")}\n${fence}`;
}

/** Above this, code is shown plain: highlighting a huge file stalls the page. */
export const HIGHLIGHT_LIMIT_CHARS = 300_000;

/** JSON on one line reads better indented; anything that does not parse is left as it is. */
export function prettyJson(text: string): string {
  if (text.length > HIGHLIGHT_LIMIT_CHARS || text.includes("\n  ")) return text;
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}
