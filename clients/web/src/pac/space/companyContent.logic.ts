import type { DesktopState, ToolCallRecord } from "@t3tools/pac-contracts";
import { isObject } from "effect/Predicate";
import { parsePacAppHref } from "../workspace/pacAppHref";
import type { SpaceNode } from "./spaceOverview.types";

import { projectItem, type ProjectItem } from "../workspace/projectItems.logic";
export {
  companyApps,
  projectItem,
  type CompanyApp,
  type ProjectItem,
} from "../workspace/projectItems.logic";

export function itemsFromMessage(text: string, threadId: string | undefined, date: string) {
  const items: ProjectItem[] = [];
  if (!text.includes("pac-app:")) return items;
  const body = text
    .slice(0, 32000)
    .replace(/\x60\x60\x60[\s\S]*?(?:\x60\x60\x60|$)|\x60[^\x60\n]*\x60/gu, "");
  for (const link of body.matchAll(/\[([^\]\n]{1,256})\]\((pac-app:[^)\s]{1,1024})\)/gu)) {
    const parsed = parsePacAppHref(link[2]!);
    if (!parsed) continue;
    const label = link[1]!.replace(/^(打开|查看|编辑)\s*《(.+)》$/u, "$2");
    const item = projectItem(parsed.appId, parsed.target, label, threadId, date);
    if (item) items.push(item);
  }
  return items;
}

function resultOf(output: unknown) {
  if (!isObject(output)) return {};
  if (output.isError || output.error || output.ok === false) return null;
  if (isObject(output.structuredContent)) return output.structuredContent;
  const block: unknown = Array.isArray(output.content) ? output.content[0] : output.content;
  const value = isObject(block) ? block.text : block;
  if (typeof value !== "string" || value.length > 16384) return output;
  try {
    const parsed: unknown = JSON.parse(value);
    if (isObject(parsed)) return parsed.error || parsed.ok === false ? null : parsed;
  } catch {
    // Some successful calls return plain text. Use only the explicit input target.
  }
  return {};
}

// Read only the object addressed by an actual operation, never the contents
// of a list or a workspace-wide search result.
export function itemFromAction(
  toolName: string | null,
  input: unknown,
  output: unknown,
  threadId: string,
  date: string,
) {
  if (!isObject(input)) return;
  const method = toolName?.split(/__|\./u).at(-1);
  const name = method === "pac_call" ? input.name : method;
  const args = method === "pac_call" ? input.arguments : input;
  if (
    typeof name !== "string" ||
    !isObject(args) ||
    !/^pac_(?:desktop_open|app_open|docs_|paper_|sheets_)/u.test(name)
  )
    return;
  const result = resultOf(output);
  if (!result) return;
  if (name === "pac_desktop_open" || name === "pac_app_open")
    return projectItem(args.appId, args.target, args.title, threadId, date);
  if (name.startsWith("pac_docs_")) {
    if (name === "pac_docs_doc_delete") return;
    const doc = /^pac_docs_doc_(?:read|outline|create|import|update)$/u.test(name);
    return projectItem(
      "pac.docs",
      result.docId ?? args.docId ?? (doc ? (result.id ?? args.id) : undefined),
      doc ? (result.title ?? args.title) : undefined,
      threadId,
      date,
    );
  }
  if (name.startsWith("pac_paper_")) {
    if (name === "pac_paper_delete_document") return;
    // An artboard, layer or page name is not the design file name.
    const document = /^pac_paper_(?:get_basic_info|(?:create|rename|get|replace)_document)$/u.test(
      name,
    );
    const meta = isObject(result.meta) ? result.meta : document ? result : undefined;
    return projectItem(
      "pac.paper",
      args.id ?? args.docId ?? meta?.id,
      meta?.name ?? (document ? args.name : undefined),
      threadId,
      date,
    );
  }
  if (name.startsWith("pac_sheets_"))
    return projectItem(
      "pac.sheets",
      result.workbook ??
        (name === "pac_sheets_workbook_create" ? result.id : undefined) ??
        args.workbook ??
        args.workbookId,
      result.title ?? (name === "pac_sheets_workbook_create" ? args.title : undefined),
      threadId,
      date,
    );
}

export function projectContent(
  nodes: readonly SpaceNode[],
  evidence: readonly ProjectItem[],
  desktop: DesktopState | undefined,
  calls: readonly ToolCallRecord[] = [],
) {
  const sessions = new Set(
    nodes.flatMap((n) => (n.kind === "session" && n.threadId ? [n.threadId] : [])),
  );
  const unique = new Map<string, ProjectItem>();
  function include(item: ProjectItem | undefined) {
    if (!item || (item.threadId && !sessions.has(item.threadId))) return;
    const key = item.appId + ":" + item.target;
    const prev = unique.get(key);
    if (!prev) unique.set(key, item);
    else {
      const [older, newer] = (prev.date ?? "") > (item.date ?? "") ? [item, prev] : [prev, item];
      unique.set(key, { ...older, ...newer });
    }
  }
  for (const item of evidence) include(item);
  for (const call of calls) {
    if (call.status !== "ok" || !call.threadId || !call.reference) continue;
    include(
      projectItem(call.reference.appId, call.reference.id, undefined, call.threadId, call.at),
    );
  }
  const owners = new Map<string, string>();
  for (const space of desktop?.spaces ?? []) {
    const id = space.agent?.threadId ?? space.boundThreadId;
    if (!id || !sessions.has(id)) continue;
    owners.set(space.spaceId, id);
    const live = space.liveContext;
    if (live) include(projectItem(live.appId, live.target, live.title, id, live.updatedAt));
  }
  for (const win of desktop?.windows ?? []) {
    const id = win.threadId ?? (win.spaceId && owners.get(win.spaceId));
    if (id) include(projectItem(win.appId, win.target, win.title, id, win.openedAt));
  }
  return [...unique.values()].sort((a, b) => (b.date ?? "").localeCompare(a.date ?? ""));
}

export function workspaceSession(nodes: readonly SpaceNode[], preferred?: string, cwd?: string) {
  let latest: SpaceNode | undefined;
  for (const n of nodes) {
    if (n.kind !== "session" || !n.threadId || !n.sessionRootId || n.archivedSession || n.subagent)
      continue;
    if (cwd && n.cwd && n.cwd !== cwd) continue;
    if (n.threadId === preferred) return n.threadId;
    if (!latest || (n.date ?? "") > (latest.date ?? "")) latest = n;
  }
  return latest?.threadId;
}
