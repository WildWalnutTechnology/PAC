// oxlint-disable effecttsgo/node-builtin-import -- plain file reads and writes in the home folder, outside Effect.
/**
 * 记忆与指令 · 全局指令: one text every Harness on this computer reads. It lives as a marked
 * block in each Harness's user-level instruction file (Claude Code `~/.claude/CLAUDE.md`, Codex
 * `~/.codex/AGENTS.md`), so it works without PAC in the loop; the rest of those files is untouched.
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { INSTRUCTIONS_MAX, type GlobalInstructions } from "@t3tools/pac-contracts";

import { PacHttpError } from "../util.ts";

const BEGIN = "<!-- PAC:instructions begin (edited in PAC settings) -->";
const END = "<!-- PAC:instructions end -->";

export const HARNESS_INSTRUCTION_FILES = [".claude/CLAUDE.md", ".codex/AGENTS.md"] as const;

/** The managed block's text in a file's content; "" when there is none. */
export function readManagedBlock(content: string): string {
  const start = content.indexOf(BEGIN);
  const end = content.indexOf(END, start + BEGIN.length);
  if (start < 0 || end < 0) return "";
  return content.slice(start + BEGIN.length, end).trim();
}

/** The file content with the managed block replaced (or appended, or removed when text is empty). */
export function writeManagedBlock(content: string, text: string): string {
  const start = content.indexOf(BEGIN);
  const end = start < 0 ? -1 : content.indexOf(END, start + BEGIN.length);
  const block = text.trim().length > 0 ? `${BEGIN}\n${text.trim()}\n${END}` : "";
  if (start >= 0 && end >= 0) {
    const before = content.slice(0, start).replace(/\n+$/u, "");
    const after = content.slice(end + END.length).replace(/^\n+/u, "");
    return [before, block, after].filter((part) => part.length > 0).join("\n\n") + "\n";
  }
  if (block.length === 0) return content;
  const base = content.replace(/\n+$/u, "");
  return base.length > 0 ? `${base}\n\n${block}\n` : `${block}\n`;
}

function readFile(path: string): string {
  try {
    return NodeFS.readFileSync(path, "utf8");
  } catch {
    return "";
  }
}

export function readGlobalInstructions(homeDir: string): GlobalInstructions {
  const files = HARNESS_INSTRUCTION_FILES.map((file) => NodePath.join(homeDir, file));
  const text =
    files.map((file) => readManagedBlock(readFile(file))).find((block) => block.length > 0) ?? "";
  return { content: text, files: [...HARNESS_INSTRUCTION_FILES], max: INSTRUCTIONS_MAX };
}

export function writeGlobalInstructions(homeDir: string, content: unknown): GlobalInstructions {
  if (typeof content !== "string")
    throw new PacHttpError(400, "invalid_argument", "content must be a string.");
  if (content.length > INSTRUCTIONS_MAX) {
    throw new PacHttpError(
      400,
      "too_long",
      PacHttpError.text`Instructions are limited to ${INSTRUCTIONS_MAX} characters.`,
    );
  }
  for (const file of HARNESS_INSTRUCTION_FILES) {
    const path = NodePath.join(homeDir, file);
    const current = readFile(path);
    const next = writeManagedBlock(current, content);
    if (next === current) continue;
    NodeFS.mkdirSync(NodePath.dirname(path), { recursive: true });
    NodeFS.writeFileSync(path, next, "utf8");
  }
  return readGlobalInstructions(homeDir);
}
