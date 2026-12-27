import { ui, listSeparator } from "./i18n";
import { parseRange } from "../shared/formula.js";
import { api } from "./api";
import { buildClip, clearInternalClip, getInternalClip } from "./clipboard";
import { canCopy, canCreateImage, type Ctx } from "./commands";
import type { Raw, Style } from "./types";

export type CellInfo = Pick<Style, "nf" | "quotePrefix" | "files" | "link"> & { image?: string | null };
export type CellEntry = {
  ref: string; sheet: string; before: Raw | null; after: Raw | null; at: string; by: string;
  beforeInfo?: CellInfo; afterInfo?: CellInfo; version?: number;
  kind?: "restore" | "pivot" | "undo"; restoredVersion?: number;
};
export const historyImageUrl = (id: string, key: string) => api(`api/workbooks/${id}/cellhistory/${encodeURIComponent(key)}`);

function dataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error(ui("无法读取图片")));
    reader.readAsDataURL(blob);
  });
}

export async function copyHistoricalCell(ctx: Ctx, cell: string, value: Raw | null, info: CellInfo | undefined, signal: AbortSignal) {
  const { ctl, sheet } = ctx;
  if (!canCopy(ctl)) throw new Error(ui("表格创建者已关闭复制权限"));
  const { image, ...content } = info ?? {};
  const style: Style = content;
  const fields: Record<string, Blob> = {};
  const missing = ui("历史图片已失效，无法复制");
  if (image === null) throw new Error(missing);
  if (image) {
    const response = await fetch(historyImageUrl(ctl.id, image) + "?copy=1", { signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]) });
    if (!response.ok) throw new Error(response.status === 403 ? ui("表格创建者已关闭复制权限") : missing);
    const blob = await response.blob();
    if (!/^image\/(png|jpeg|bmp|webp|gif)$/.test(blob.type) || !blob.size) throw new Error(missing);
    style.img = await dataUrl(blob);
    if (blob.type === "image/png" && canCreateImage(ctl)) fields["image/png"] = blob;
  }
  if (!canCopy(ctl)) throw new Error(ui("表格创建者已关闭复制权限"));
  signal.throwIfAborted();
  const cells = value == null ? {} : { [cell]: value };
  const fallback = info?.files?.map((v) => v.name).join(listSeparator) || info?.link || (image ? ui("[图片]") : "");
  const source = { ...sheet, cells, styles: { [cell]: style }, merges: [], validations: [] };
  const { text, html } = buildClip(source, { [cell]: value ?? fallback }, parseRange(cell), false, new Set());
  const copied = getInternalClip();
  try {
    // 同一工作簿粘贴时恢复原始公式、文本标记、链接、图片和附件。其他应用可以读取显示文本。
    if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined") {
      if (image || info?.files?.length || info?.link || !navigator.clipboard?.writeText) throw new Error();
      await navigator.clipboard.writeText(text);
      return;
    }
    fields["text/plain"] = new Blob([text], { type: "text/plain" });
    fields["text/html"] = new Blob([html], { type: "text/html" });
    await navigator.clipboard.write([new ClipboardItem(fields)]);
  } catch {
    if (copied === getInternalClip()) clearInternalClip();
    throw new Error(ui("未能写入剪贴板，请检查浏览器复制权限"));
  }
}
