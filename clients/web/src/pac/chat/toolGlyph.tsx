import {
  toolGroupAction,
  workEntryDisplayIndicatesToolFailure,
} from "@t3tools/client-runtime/work-log/presentation";
import {
  Archive,
  Blocks,
  FileOutput,
  MessageSquare,
  Trash2,
  CodeXml,
  Eye,
  FilePenLine,
  FileSearch,
  Globe,
  Image,
  Layers,
  ListTree,
  Scan,
  SlidersHorizontal,
  TriangleAlert,
} from "lucide-react";
import { observeVisibleAnimation } from "~/lib/visibleAnimation";
import type { WorkLogEntry } from "~/session-logic";
import "./toolGlyph.css";

const operations = {
  read: Eye,
  edit: FilePenLine,
  search: FileSearch,
  web: Globe,
  jsx: CodeXml,
  hierarchy: ListTree,
  layout: Layers,
  inspect: SlidersHorizontal,
  screenshot: Scan,
  image: Image,
  plugin: Blocks,
  export: FileOutput,
  archive: Archive,
  remove: Trash2,
  comment: MessageSquare,
  warning: TriangleAlert,
};

type Operation = keyof typeof operations | "execute";

const toolKinds: Readonly<Record<string, Operation>> = {
  get_jsx: "jsx",
  write_html: "edit",
  find_nodes: "search",
  get_tokens: "inspect",
  get_guide: "read",
  list_resources: "hierarchy",
  open_file: "read",
  create_file: "edit",
  create_folder: "hierarchy",
  create_page: "layout",
  arrange_pages: "layout",
  update_pages: "layout",
  move_resources: "hierarchy",
  rename_nodes: "edit",
  rename_resource: "edit",
  set_tokens: "edit",
  create_tokens: "edit",
  export: "export",
  export_combined_pdf: "export",
  delete_nodes: "remove",
  archive_resources: "archive",
  unarchive_resources: "archive",
  list_comment_threads: "comment",
  list_comment_thread_authors: "comment",
  get_comment_thread: "comment",
  set_comment_thread_status: "comment",
  finish_working_on_nodes: "layout",
  set_text_content: "edit",
  update_styles: "edit",
  create_artboard: "layout",
  duplicate_nodes: "layout",
  move_nodes: "layout",
  get_children: "hierarchy",
  get_tree_summary: "hierarchy",
  get_selection: "inspect",
  get_node_info: "inspect",
  get_basic_info: "inspect",
  get_computed_styles: "inspect",
  get_font_family_info: "inspect",
  get_screenshot: "screenshot",
  get_fill_image: "image",
  read: "read",
  read_file: "read",
  write: "edit",
  edit: "edit",
  multiedit: "edit",
  write_file: "edit",
  apply_patch: "edit",
  grep: "search",
  glob: "search",
  web_search: "web",
  bash: "execute",
  shell: "execute",
  exec_command: "execute",
  js: "execute",
};

export function pacToolOperation(entry: WorkLogEntry): Operation | undefined {
  if (entry.sourceActivityKind === "runtime.warning") return "warning";
  if (entry.itemType === "dynamic_tool") {
    const data = entry.toolData;
    const legacyName =
      data && typeof data === "object" && "tool" in data
        ? data.tool
        : data && typeof data === "object" && "toolName" in data
          ? data.toolName
          : undefined;
    const name =
      (entry.structuredPayload?.type === "dynamic_tool"
        ? entry.structuredPayload.toolName
        : undefined) ??
      (typeof legacyName === "string" ? legacyName : (entry.toolTitle ?? entry.label));
    const token = name.toLowerCase().split(/__|\./).at(-1) ?? "";
    if (Object.hasOwn(toolKinds, token)) return toolKinds[token];
  }
  if (entry.itemType === "file_search") return "search";
  if (entry.viewedImagePath) return "image";
  switch (toolGroupAction(entry)) {
    case "read":
      return "read";
    case "edit":
      return "edit";
    case "command":
      return "execute";
    case "code-search":
      return "search";
    case "search":
      return "web";
    default:
      return undefined;
  }
}

export function commandGlyphState(entry: WorkLogEntry, live: boolean) {
  const status = entry.toolLifecycleStatus;
  if (status === "declined" || status === "stopped") return status;
  if (workEntryDisplayIndicatesToolFailure(entry)) return "failed";
  const item = entry.structuredPayload ?? entry.projectedItem?.item;
  if (item?.status === "waiting" || item?.status === "pending") return "waiting";
  if (status === "inProgress") return live ? "running" : "idle";
  return status ?? "idle";
}

const commandMarks = {
  running: "M13 18h7",
  idle: "M13 18h7",
  waiting: "M14 13v6m4-6v6",
  completed: "m12 16 3 3 6-7",
  failed: "m14 13 6 6m0-6-6 6",
  declined: "M13 16a4 4 0 1 0 8 0a4 4 0 1 0-8 0m1 3 6-6",
  stopped: "M13 13h7v7h-7z",
};

export function PacToolGlyph({
  operation,
  entry,
  live,
  className,
}: {
  operation: Operation;
  entry: WorkLogEntry;
  live: boolean;
  className: string;
}) {
  if (operation !== "execute") {
    const Icon = operations[operation];
    return (
      <Icon data-pac-operation={operation} className={className} strokeWidth={1.75} aria-hidden />
    );
  }
  const state = commandGlyphState(entry, live);
  return (
    <svg
      data-pac-command={state}
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      ref={state === "running" ? observeVisibleAnimation : undefined}
    >
      <path d="m3 5 6 6-6 6" />
      <path data-command-mark="" d={commandMarks[state]} />
    </svg>
  );
}
