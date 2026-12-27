import { ui, sheetError, uiLocale } from "./i18n";
import { revisionDiff } from "../shared/revisionDiff.js";
import { checkProtection } from "../shared/protection.js";
import { HttpError, request } from "./api";
import { getVisitor } from "./Mention";
import { confirmDialog, toast } from "./ui";
import type { Revision } from "./HistoryList";
import type { Differences } from "./RevisionChanges";
import type { Sheet } from "./types";
import type { WorkbookController } from "./workbook";
import { isVersion, type SavedVersion } from "./versions";

export type RevisionData = { version: number; at: string; title: string; sheets: Sheet[]; saved?: SavedVersion };
export const conflict = ui("表格已更新，请重新核对后再还原");

export async function readRevision(id: string, v: Revision, signal: AbortSignal): Promise<RevisionData> {
  const base = "api/workbooks/" + id;
  const init = { signal, cache: "no-store" as const };
  if (!v.saved) return request<RevisionData>(base + "/history/" + encodeURIComponent(v.id), init);
  const saved = await request<SavedVersion & { title: string; sheets: Sheet[] }>(base + "/versions/" + encodeURIComponent(v.id), init);
  if (!isVersion(saved) || saved.deletedAt || saved.id !== v.id || saved.revision !== v.saved.revision ||
      saved.sheets?.length !== saved.sheetCount) throw new Error(ui("请重新选择已保存版本"));
  return { version: saved.docVersion, at: saved.at, title: saved.title, sheets: saved.sheets, saved: v.saved };
}

export function restoreBlock(ctl: WorkbookController, data: RevisionData) {
  if (ctl.readOnly) return ui("请先返回源表格");
  if (ctl.saveState !== "saved") return ui("当前改动尚未保存，保存完成后才能还原");
  try {
    checkProtection(ctl.base, null, { type: "restoreWorkbook", sheets: data.sheets }, getVisitor());
    return "";
  } catch (e) {
    return e instanceof Error ? sheetError(e.message) : ui("没有权限还原受保护的内容");
  }
}

export async function restoreRevision(ctl: WorkbookController, v: Revision, data: RevisionData, diff: Differences, expectedVersion: number) {
  if (v.saved || data.saved) throw new Error(ui("已保存版本仅支持按范围还原"));
  const guard = () => {
    if (ctl.base.version !== expectedVersion) throw new Error(conflict);
    const message = restoreBlock(ctl, data);
    if (message) throw new Error(message);
  };
  guard();
  const message = [
    ui("版本 {0} → {1}，{2} 个单元格会变化。", expectedVersion, v.version, diff.count.toLocaleString(uiLocale)),
    ...diff.areas.slice(0, 3),
    ...(diff.areas.length > 3 ? [ui("另有 {0} 项变化", diff.areas.length - 3)] : []),
    ui("会先保留当前版本，再还原整份表格。还原后无法直接撤销，可通过历史记录找回。"),
  ].join("\n");
  if (!await confirmDialog({ title: ui("还原到此版本"), message, okText: ui("还原") })) return false;
  guard();
  let receipt = 0;
  try {
    const result = await request<{ version: number }>(`api/workbooks/${ctl.id}/history/${v.id}/restore`, {
      method: "POST", json: { expectedVersion }, signal: AbortSignal.timeout(60000),
    });
    if (Number.isSafeInteger(result.version) && result.version > expectedVersion) receipt = result.version;
  } catch (error) {
    if (error instanceof HttpError && error.status === 409) {
      await ctl.refresh();
      throw new Error(conflict);
    }
    if (error instanceof HttpError && error.status < 500) throw error;
  }
  await ctl.refresh();
  // 回执中断时只读取确认。绝不在未知结果时自动重放还原。
  if (!receipt && ctl.base.version > expectedVersion) {
    const result = revisionDiff(ctl.base, data);
    if (!result.count && !result.areas.length) receipt = ctl.base.version;
  }
  if (!receipt) throw new Error(ui("未能确认还原结果，请刷新并核对当前版本"));
  ctl.clearUndoAfterRestore();
  if (ctl.base.version < receipt) throw new Error(ui("已还原，正在等待最新内容同步，请刷新后核对"));
  toast(ctl.base.version === receipt ? ui("已还原到版本 {0}", v.version) : ui("已还原，之后表格有新的修改"));
  return true;
}
