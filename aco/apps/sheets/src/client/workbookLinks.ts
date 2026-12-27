import { ui } from "./i18n";
import { appLinkBase } from "@t3tools/pac-app-sdk/browser";
import { linkPosition } from "../shared/links.js";
import { promptDialog, toast } from "./ui";

export type WorkbookPosition = {
  sheet?: string; range?: string; comment?: string; version?: string; view?: string;
};

export async function copyWorkbookLink(target: string, position: WorkbookPosition, label: string) {
  const params = new URLSearchParams({ target });
  for (const [key, value] of Object.entries(position)) if (value) params.set(key, value);
  const base = appLinkBase("pac.sheets");
  const link = base + "?" + params;
  const internal = base === "pac.sheets";
  const hint = ui("在同一台云电脑的表格搜索框粘贴打开");
  try {
    await navigator.clipboard.writeText(link);
    toast(internal ? ui("已复制{0}位置，{1}", label, hint) : ui("已复制{0}链接", label));
  } catch {
    await promptDialog({ title: internal ? ui("复制{0}位置", label) : ui("复制{0}链接", label),
      label: internal ? ui("请手动复制，{0}", hint) : ui("请手动复制以下链接"), value: link, okText: ui("完成") });
  }
}

export type PositionLink = { target: string | null; position: WorkbookPosition & { name?: string; scope?: string } };

// 只识别本站的表格入口和 PAC 自身的位置标识。任意带 target 参数的网页仍然是普通网页。
export function readCellLink(text: string): PositionLink | null {
  let value = text.trim();
  if (value.startsWith("https://")) {
    const base = appLinkBase("pac.sheets");
    if (base !== "pac.sheets" && value.startsWith(base + "?")) value = "pac.sheets" + value.slice(base.length);
  }
  return linkPosition(value) as PositionLink | null;
}

// Never navigate to a pasted address. Only transfer the supported identifiers
// to the receiver's current, authenticated workbook navigation.
export function readWorkbookLink(text: string) {
  if (!text.trim().startsWith("pac.sheets?") && !text.trim().startsWith("https://")) return null;
  const match = readCellLink(text);
  if (!match?.target) return null;
  return { target: match.target, position: match.position };
}
