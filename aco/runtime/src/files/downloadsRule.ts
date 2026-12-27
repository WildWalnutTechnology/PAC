// oxlint-disable effecttsgo/node-builtin-import -- plain file reads and writes in the home folder, outside Effect.
/**
 * 下载: what an agent fetches from the web for the user lands in ~/Downloads, the 下载 place of
 * the 文件 page. The rule lives as a PAC-kept block in each Harness's user-level instruction file,
 * next to (never inside) the block the user edits in 记忆与指令, so a Harness started outside PAC
 * follows it too. The rest of those files is untouched.
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const BEGIN = "<!-- PAC:downloads begin (kept by PAC, edits are replaced) -->";
const END = "<!-- PAC:downloads end -->";

export const DOWNLOADS_RULE = `## Downloads

Files you download from the internet for the user (documents, PDFs, papers, reports, datasets, spreadsheets, images, audio, video, archives, installers) go in \`~/Downloads\`, the 下载 (Downloads) folder of PAC's Files page. Do not leave them in the working directory, a scratch or temp folder, or \`/tmp\`.

- Keep the original file name. If the name is taken, add " (2)", " (3)", … before the extension instead of overwriting.
- Work on the file from there, and give the user its full path.
- A browser you drive (Playwright, the Agent computer's Chrome) saves its downloads to \`~/Downloads\` too.
- Not covered: dependencies, package installs, git clones, model weights, tool caches, and files the user or the project's instructions put somewhere else.`;

/** Claude Code and Codex always; other Harnesses only once they are set up on this computer. */
const RULE_FILES: ReadonlyArray<{ readonly file: string; readonly onlyIfPresent?: string }> = [
  { file: ".claude/CLAUDE.md" },
  { file: ".codex/AGENTS.md" },
  { file: ".gemini/GEMINI.md", onlyIfPresent: ".gemini" },
  { file: ".config/opencode/AGENTS.md", onlyIfPresent: ".config/opencode" },
];

/** The content with the PAC downloads block set to `text` (added at the end when missing). */
export function withDownloadsBlock(content: string, text: string = DOWNLOADS_RULE): string {
  const block = `${BEGIN}\n${text.trim()}\n${END}`;
  const start = content.indexOf(BEGIN);
  const end = start < 0 ? -1 : content.indexOf(END, start + BEGIN.length);
  if (start >= 0 && end >= 0) {
    const before = content.slice(0, start).replace(/\n+$/u, "");
    const after = content.slice(end + END.length).replace(/^\n+/u, "");
    return [before, block, after].filter((part) => part.length > 0).join("\n\n") + "\n";
  }
  const base = content.replace(/\n+$/u, "");
  return base.length > 0 ? `${base}\n\n${block}\n` : `${block}\n`;
}

function readFile(path: string): string | null {
  try {
    return NodeFS.readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

/** Puts the rule in every Harness instruction file under `homeDir`; the files it changed. */
export function ensureDownloadsRule(homeDir: string): string[] {
  const changed: string[] = [];
  for (const { file, onlyIfPresent } of RULE_FILES) {
    if (onlyIfPresent && !NodeFS.existsSync(NodePath.join(homeDir, onlyIfPresent))) continue;
    const path = NodePath.join(homeDir, file);
    const current = readFile(path) ?? "";
    const next = withDownloadsBlock(current);
    if (next === current) continue;
    NodeFS.mkdirSync(NodePath.dirname(path), { recursive: true });
    NodeFS.writeFileSync(path, next, "utf8");
    changed.push(file);
  }
  return changed;
}
