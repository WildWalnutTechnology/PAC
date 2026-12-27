import { createHash } from "node:crypto";
import { McpToolError } from "@t3tools/pac-app-sdk";
import { discussionSnapshot } from "../shared/comments.js";

const digest = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

// The selection bridge hashes the same complete ProseMirror JSON, including marks and block IDs.
export const bodyRevision = (doc) => digest(doc.toJSON());

export function metaRevision(meta) {
  return digest([
    meta.id, meta.title, meta.parentId, meta.order, meta.icon, meta.cover, meta.coverY,
    meta.starred, meta.width, meta.fontSize, meta.trashedAt, meta.source,
    // 后加的开关只在打开时参与计算，已有文档的版本号不变。
    ...(meta.headingNumbers || meta.hideInfo ? [!!meta.headingNumbers, !!meta.hideInfo] : []),
    ...(meta.versionOf ? [meta.versionOf, meta.versionName ?? ""] : []),
  ]);
}

export function commentsRevision(map) {
  return digest(discussionSnapshot(map));
}

export function checkRevision(current, expected, visitor, field = "revision") {
  if (expected === undefined && visitor?.kind === "user") return;
  if (typeof expected !== "string" || !expected) {
    throw Object.assign(new McpToolError("请先读取文档版本，无法核对时仅生成草稿。", {
      field, next: "reread", fallback: "draft",
    }), { code: "version_required", status: 428 });
  }
  if (expected !== current) {
    throw Object.assign(new McpToolError("版本已变更，请重读并核对。修改重叠时保留草稿，交给用户决定。", {
      field, [field]: current, next: field === "blockRevision" ? "review" : "reread",
    }), { code: "version_conflict", status: 409 });
  }
}
