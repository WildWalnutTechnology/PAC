import { msg } from "gt-react";
import { m } from "../messages";

export const CREATE_APP_SLASH_COMMAND = "create-app" as const;

export interface ParsedCreateAppCommand {
  readonly idea: string;
}

/**
 * Parses `/create-app` or `/create-app <idea>` at the start of a composer message.
 * Returns `{ idea }` (empty string when bare `/create-app` was submitted) or `null`.
 */
export function parseCreateAppCommand(prompt: string): ParsedCreateAppCommand | null {
  const trimmedStart = prompt.trimStart();
  const match = /^\/create-app(?=$|\s)([\s\S]*)$/i.exec(trimmedStart);
  if (!match) return null;
  return { idea: (match[1] ?? "").trim() };
}

/**
 * Expands a non-empty `/create-app <idea>` command into a structured request that guides
 * any Agent (Codex, Claude Code, Antigravity, Bots) through the `pac-create-app` workflow.
 */
export function expandCreateAppPrompt(idea: string): string {
  const trimmed = idea.trim();
  if (!trimmed)
    return m(
      msg`I want to use the ${{ skill: "pac-create-app" }} skill to create a personal app for PAC with a live web interface, MCP tools and persistent storage in ${{ path: "~/pac-apps/" }} on my cloud computer. Ask what I want to build first and suggest some ideas.`,
    );
  return m(
    msg`Use the ${{ skill: "pac-create-app" }} skill to create a personal app for PAC in ${{ path: "~/pac-apps/" }} on my cloud computer, with a live web interface, MCP tools and persistent storage. My idea is ${{ idea: trimmed }}. Explain the app directory and its MCP tools, then install it with ${{ install: "pac_app_install" }} and open it on this cloud computer with ${{ open: "pac_desktop_open" }}.`,
  );
}
