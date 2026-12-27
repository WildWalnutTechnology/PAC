import { parseAppSource, type AppSourceReference } from "@t3tools/pac-contracts";
import type { PacTool } from "../module.ts";
import { isRecord } from "../util.ts";

/** Only an explicit object and revision returned by the installed first-party action.
 * No argument fallback, title, path, cell, markdown, untrusted MCP metadata or response body. */
export function appReceipt(tool: PacTool, result: unknown): AppSourceReference | undefined {
  if (!tool.firstPartyApp || tool.source !== "app" || !isRecord(result)) return;
  const appId = tool.provider;
  if (appId === "pac.sheets" && Number.isSafeInteger(result.version)) {
    const id = tool.name === "pac_sheets_workbook_create" ? result.id : result.workbook;
    return parseAppSource({
      appId,
      id,
      revision: result.version,
      ...(tool.name === "pac_sheets_range_read" || tool.name === "pac_sheets_range_write"
        ? { sheetId: result.sheetId, range: result.range }
        : {}),
    });
  }
  if (
    appId === "pac.calendar" &&
    Number.isSafeInteger(result.version) &&
    (tool.name === "pac_calendar_events_create" || tool.name === "pac_calendar_events_update")
  ) {
    return parseAppSource({ appId, id: result.id, revision: result.version });
  }
  if (appId === "pac.docs" && typeof result.revision === "string") {
    // A comment or thread ID cannot identify a document.
    const id = tool.name === "pac_docs_doc_read" ? result.id : result.docId;
    return parseAppSource({ appId, id, revision: result.revision });
  }
}

export interface ReceiptRow {
  receipt_app: string | null;
  receipt_object: string | null;
  receipt_revision: string | null;
  receipt_sheet: string | null;
  receipt_range: string | null;
}

export function storedReceipt(row: ReceiptRow): AppSourceReference | undefined {
  if (!row.receipt_revision) return;
  return parseAppSource({
    appId: row.receipt_app,
    id: row.receipt_object,
    revision: row.receipt_app === "pac.docs" ? row.receipt_revision : Number(row.receipt_revision),
    ...(row.receipt_sheet ? { sheetId: row.receipt_sheet } : {}),
    ...(row.receipt_range ? { range: row.receipt_range } : {}),
  });
}
