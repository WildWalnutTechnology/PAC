import type { OrchestrationV2TurnItem } from "@t3tools/contracts";
import { extractMarkdownLinkHrefs, parseMarkdownFileLink } from "@t3tools/shared/markdownLinks";
import { workspaceRelativeFilePath } from "@t3tools/shared/path";
import { commandIndicatesFailure } from "@t3tools/shared/toolOutput";
import { isObject } from "effect/Predicate";
import type { WorkTurn } from "./spaceOverview.types";

// Start with the assistant's final answer. A cited file is a candidate, not
// a delivery, until a successful write in the very same run confirms it.
function replyPaths(text: string) {
  const paths = new Set<string>();
  const body = text.replace(/\x60\x60\x60[\s\S]*?(?:\x60\x60\x60|$)/gu, "");
  for (const href of extractMarkdownLinkHrefs(body)) {
    const link = parseMarkdownFileLink(href);
    if (link) paths.add(link.path);
  }
  for (const match of body.matchAll(/\x60([^\x60\r\n]{1,1024}\.\w{1,16})\x60/gu))
    paths.add(match[1]!);
  // Some providers give the user an unformatted absolute path.
  for (const match of body.matchAll(
    /(?:^|[\s:：])(~?\/(?!\/)[^\r\n\x60。，；<>]{1,1024}?\.\w{1,16})(?=$|[\s。，；,])/gu,
  ))
    paths.add(match[1]!);
  return paths;
}

type Tool = Extract<OrchestrationV2TurnItem, { type: "dynamic_tool" }>;
function workspaceWrite(item: Tool) {
  const name = item.toolName?.split(/__|\./u).at(-1);
  if (name === "pac_ws_write") return true;
  if (name !== "pac_call" || !isObject(item.input)) return false;
  return (
    item.input.name === "pac_ws_write" ||
    (item.input.truncated === true &&
      typeof item.input.summary === "string" &&
      item.input.summary.includes('"name":"pac_ws_write"'))
  );
}

// PAC returns the write receipt directly or inside an MCP content block.
// Keep only the path. The write payload itself can be a very large document.
function receiptPath(value: unknown) {
  if (!isObject(value) || value.isError || value.error || value.ok === false) return;
  const block: unknown = Array.isArray(value.content) ? value.content[0] : value.content;
  const content = isObject(block) ? block.text : block;
  let receipt: unknown = value;
  if (typeof content === "string" && content.length <= 8192) {
    try {
      receipt = JSON.parse(content);
    } catch {
      return;
    }
  }
  if (
    isObject(receipt) &&
    typeof receipt.path === "string" &&
    typeof receipt.sizeBytes === "number" &&
    receipt.sizeBytes >= 0 &&
    !receipt.error &&
    receipt.ok !== false
  )
    return receipt.path;
}

function copiedTo(
  item: Extract<OrchestrationV2TurnItem, { type: "command_execution" }>,
  path: string,
) {
  if (commandIndicatesFailure(item) || !path.includes("/")) return false;
  // A path used as an input, or printed by ls/cat, is not an output.
  for (const match of item.input.matchAll(
    /(?:^|[;&|\n])\s*(?:scp|cp|mv)\s+([^;&|\r\n]{1,2048})/gu,
  )) {
    const args = match[1]!.match(/"[^"]*"|'[^']*'|[^\s"']+/gu);
    if (!args || args.length < 2) continue;
    const [from, to] = args.slice(-2).map((arg) => arg.replace(/^["']|["']$/gu, ""));
    if (!from || !to || from.startsWith("-")) continue;
    const target = to.endsWith("/") ? to + from.split("/").at(-1) : to;
    if (target === path || (path.startsWith("~/") && target.endsWith(":" + path.slice(2))))
      return true;
  }
  return false;
}

export async function withDeliveredFiles(
  turns: WorkTurn[],
  finalReplies: ReadonlyMap<string, string>,
  items: readonly OrchestrationV2TurnItem[],
  load: (item: OrchestrationV2TurnItem) => Promise<OrchestrationV2TurnItem | null>,
  projectRoot: string | undefined,
) {
  const pending = new Map<string, Set<string>>();
  for (const [runId, text] of finalReplies) {
    const paths = replyPaths(text);
    if (paths.size) pending.set(runId, paths);
  }
  const delivered = new Map<string, Set<string>>();
  // Fetch only the small number of omitted write receipts for actual replies.
  let reads = 0;
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!;
    if (!item.runId || item.status !== "completed") continue;
    const paths = pending.get(item.runId);
    if (!paths?.size) continue;
    const files = delivered.get(item.runId) ?? new Set<string>();
    if (item.type === "dynamic_tool" && workspaceWrite(item)) {
      let path = receiptPath(item.output);
      if (!path && item.outputOmitted && reads < 4) {
        reads++;
        const detail = await load(item);
        if (
          detail?.type !== item.type ||
          detail.status !== "completed" ||
          detail.threadId !== item.threadId ||
          detail.runId !== item.runId ||
          detail.id !== item.id ||
          !workspaceWrite(detail)
        )
          continue;
        path = receiptPath(detail.output);
      }
      if (!path || path.split(/[\\/]/u).includes("..")) continue;
      for (const mentioned of paths) {
        if (mentioned === path || workspaceRelativeFilePath(mentioned, projectRoot) === path) {
          files.add(path);
          paths.delete(mentioned);
        }
      }
    } else if (item.type === "command_execution") {
      for (const path of paths) {
        if (copiedTo(item, path)) {
          files.add(workspaceRelativeFilePath(path, projectRoot) ?? path);
          paths.delete(path);
        }
      }
    }
    if (files.size) delivered.set(item.runId, files);
  }
  return turns.map((turn) => {
    const files = delivered.get(turn.runId);
    return files ? { ...turn, deliveredFiles: [...files] } : turn;
  });
}
