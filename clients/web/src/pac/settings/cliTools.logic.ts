/** CLI 工具: filters, counts and groups for the settings page. */
import {
  PAC_CLI_TOOL_CATEGORIES,
  type PacCliTool,
  type PacCliToolCategory,
} from "@t3tools/pac-contracts";
import { compareDisplayNames } from "../messages";

export type CliToolFilter = "all" | "updates" | "sign-in";

/** Signed out or the sign-in stopped working; "can't tell" does not count. */
export const cliToolNeedsSignIn = (tool: PacCliTool): boolean =>
  tool.auth?.state === "signed-out" || tool.auth?.state === "expired";

export const cliToolHasUpdate = (tool: PacCliTool): boolean => tool.update !== undefined;

export function cliToolCounts(tools: ReadonlyArray<PacCliTool>): Record<CliToolFilter, number> {
  return {
    all: tools.length,
    updates: tools.filter(cliToolHasUpdate).length,
    "sign-in": tools.filter(cliToolNeedsSignIn).length,
  };
}

const matches = (tool: PacCliTool, filter: CliToolFilter) =>
  filter === "all"
    ? true
    : filter === "updates"
      ? cliToolHasUpdate(tool)
      : cliToolNeedsSignIn(tool);

/** The tools a filter shows, grouped in the page's fixed category order, by name inside a group. */
export function groupCliTools(
  tools: ReadonlyArray<PacCliTool>,
  filter: CliToolFilter,
): ReadonlyArray<{ readonly category: PacCliToolCategory; readonly tools: PacCliTool[] }> {
  return PAC_CLI_TOOL_CATEGORIES.flatMap((category) => {
    const inGroup = tools
      .filter((tool) => tool.category === category && matches(tool, filter))
      .sort((left, right) => compareDisplayNames(left.name, right.name));
    return inGroup.length > 0 ? [{ category, tools: inGroup }] : [];
  });
}
