import { msg } from "gt-react";
import { m } from "./messages";

/** Keep the canonical names for catalog compatibility and search. */
export const DOCS_SHORT_NAME = "Docs";

const names: ReadonlyMap<
  string,
  {
    name: string;
    aliases: readonly string[];
    upstream?: string;
  }
> = new Map([
  ["pac.board", { name: "PAC Board", aliases: ["画板", "白板", "Board"] }],
  ["pac.docs", { name: "PAC Docs", aliases: ["文档", "Documents", DOCS_SHORT_NAME] }],
  [
    "pac.paper",
    { name: "PAC Design", aliases: ["PAC Paper", "Paper Design", "OpenPaper", "Paper"] },
  ],
  [
    "pac.slides",
    { name: "PAC PPT", aliases: ["PAC Slides", "PPT", "演示文稿", "幻灯片", "Slides"] },
  ],
  ["pac.sheets", { name: "PAC Sheets", aliases: ["表格", "Sheets"] }],
  ["pac.calendar", { name: "Calendar", aliases: ["日历", "PAC Calendar"] }],
  ["pac.everything", { name: "Search", aliases: ["搜索"], upstream: "Everything" }],
  [
    "pac.vlc",
    {
      name: "VLC",
      aliases: ["Player", "VLC 媒体播放器", "VLC media player", "播放器"],
      upstream: "VLC",
    },
  ],
  [
    "catalog.open-design",
    { name: "Open Design", aliases: ["PAC Design"], upstream: "Open Design" },
  ],
  ["catalog.freshrss", { name: "PAC Reader", aliases: [], upstream: "FreshRSS" }],
]);

export function appName(id: string, fallback = id): string {
  // Resolve generic app labels at display time, just like the phone launcher.
  if (id === "pac.calendar") return m(msg("Calendar"));
  if (id === "pac.everything") return m(msg({ context: "name of the file search app" })`Search`);
  return names.get(id)?.name ?? fallback;
}

export function upstreamName(id: string): string | undefined {
  return names.get(id)?.upstream;
}

export function appNameAliases(id: string): readonly string[] {
  const entry = names.get(id);
  if (!entry) return [];
  if (id === "pac.calendar" || id === "pac.everything") {
    return [entry.name, ...entry.aliases, ...(entry.upstream ? [entry.upstream] : [])];
  }
  return entry.upstream ? [entry.upstream, ...entry.aliases] : entry.aliases;
}

export function withAppName<T extends { id: string; title: string }>(app: T): T {
  const title = appName(app.id, app.title);
  return title === app.title ? app : { ...app, title };
}

/** Windows can also be named after a document. Only replace a known app label. */
export function appWindowTitle(id: string, title: string): string {
  return !title || title === id || appNameAliases(id).includes(title) ? appName(id, title) : title;
}

// Older catalog summaries often start by repeating the original title.
export function appDescription(id: string, description: string): string {
  const entry = names.get(id);
  if (!entry) return description;
  const prefix = [entry.name, ...appNameAliases(id)].find(
    (name) =>
      description.startsWith(name + "：") ||
      description.startsWith(name + ": ") ||
      (id === "pac.paper" && description.startsWith(name + " 设计画布")),
  );
  const text = prefix ? description.slice(prefix.length + 1).trimStart() : description;
  // Installed manifests and offline catalog snapshots can predate the updated summaries.
  if (id === "pac.docs" && text.startsWith("对齐飞书文档的云文档。")) {
    return text
      .replace("对齐飞书文档的云文档。", "和团队一起撰写文档、添加评论，随时查看历史版本。支持")
      .replace("Word/Markdown", "DOCX/Markdown");
  }
  if (id === "pac.sheets" && text.startsWith("对齐飞书表格的电子表格。")) {
    return text
      .replace(
        "对齐飞书表格的电子表格。",
        "和团队一起编辑表格，用公式分析数据、用图表展示结果。支持 ",
      )
      .replace("Excel/CSV", "XLSX/CSV");
  }
  return text;
}
