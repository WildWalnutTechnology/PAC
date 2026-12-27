import { ui } from "./i18n";
import { download } from "./api";
import { canCreateImage } from "./commands";
import type { Sheet } from "./types";
import type { MenuItem } from "./ui";
import type { WorkbookController } from "./workbook";

export type ExportFormat = "xlsx" | "ods" | "csv" | "tsv";

export function exportUrl(ctl: WorkbookController, format: ExportFormat = "xlsx", sheet?: Sheet) {
  const query = new URLSearchParams({ format });
  if (sheet) query.set("sheet", sheet.id);
  if (ctl.versionId) query.set("version", ctl.versionId);
  return `api/workbooks/${ctl.id}/export?${query}`;
}

export function downloadItems(ctl: WorkbookController, sheet: Sheet, print: () => void, image: () => void): MenuItem[] {
  return [
    { label: ui("{0}（{1}）", "Excel", ".xlsx"), onClick: () => download(exportUrl(ctl)) },
    { label: ui("{0}（{1}）", "OpenDocument", ".ods"), onClick: () => download(exportUrl(ctl, "ods")) },
    { label: ui("CSV（当前工作表）"), onClick: () => download(exportUrl(ctl, "csv", sheet)) },
    { label: ui("TSV（当前工作表）"), onClick: () => download(exportUrl(ctl, "tsv", sheet)) },
    ...(canCreateImage(ctl) ? [{ label: ui("图片（当前工作表）"), onClick: image }] : []),
    { label: ui("PDF（打印为 PDF）"), onClick: print },
  ];
}
