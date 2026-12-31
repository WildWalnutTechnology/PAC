import { deflateRawSync, inflateRawSync, inflateRaw } from "node:zlib";
import { promisify, isDeepStrictEqual } from "node:util";
import { layerContent, geometry } from "../public/versionedLayer.js";

// The revision and its prior canvases share one atomic VersionedStore write.
// Snapshots contain no conversations, comments, receipts or account data.
const MAX_BYTES = 3 * 1024 * 1024;
const MAX_ENTRIES = 60;
const pagesOf = (doc) => doc.pages ?? [{ id: "main", title: "页面 1" }];
const pageOf = (doc, page) => (page.id === (doc.pageId ?? "main") ? doc : page);
const content = (page) => JSON.stringify({ nodes: page.nodes, background: page.background ?? "auto" });

function change(a, b) {
  const before = new Map(a.nodes.map((n) => [n.id, n]));
  const next = new Map(b.nodes.map((n) => [n.id, n]));
  const count = a.nodes.filter((n) => !next.has(n.id)).length;
  const added = b.nodes.filter((n) => !before.has(n.id)).length;
  if (added && count) return "替换图层";
  if (added) return "新增 " + added + " 个图层";
  if (count) return "移除 " + count + " 个图层";
  if (a.background !== b.background) return "更改背景";
  if (a.nodes.some((n, i) => b.nodes[i]?.id !== n.id)) return "调整图层顺序";
  if (a.nodes.some((n) => next.get(n.id)?.hidden !== n.hidden)) return "更改可见性";
  if (a.nodes.some((n) => next.get(n.id)?.locked !== n.locked)) return "更改锁定状态";
  if (a.nodes.some((n) => next.get(n.id)?.text !== n.text)) return "编辑文字";
  return "调整图层";
}

export function nextHistory(previous, next) {
  if (!previous) return [];
  const current = new Map(pagesOf(next).map((page) => [page.id, pageOf(next, page)]));
  const list = [];
  for (const page of pagesOf(previous)) {
    const after = current.get(page.id);
    if (!after) continue;
    const before = pageOf(previous, page);
    if (before.nodes === after.nodes && before.background === after.background) continue;
    const raw = content(before);
    if (raw === content(after)) continue;
    const data = deflateRawSync(raw, { level: 1 }).toString("base64");
    list.push({
      pageId: page.id,
      version: previous.version,
      updatedAt: previous.updatedAt,
      count: before.nodes.length,
      action: change(before, after),
      data,
    });
  }
  let bytes = 0;
  const result = [];
  for (const row of [...list, ...(previous._artHistory ?? [])]) {
    if (!current.has(row.pageId)) continue;
    if (row.data.length > MAX_BYTES) continue;
    if (bytes + row.data.length > MAX_BYTES || result.length >= MAX_ENTRIES) break;
    result.push(row);
    bytes += row.data.length;
  }
  return result;
}

export function historyList(doc, pageId) {
  return (doc._artHistory ?? [])
    .filter((row) => row.pageId === pageId)
    .map(({ version, updatedAt, count, action }) => ({ version, updatedAt, count, action }));
}
const decompress = promisify(inflateRaw);

function layerChange(before, after) {
  if (before.text !== after.text) return "编辑文字";
  if (before.asset !== after.asset) return "替换素材";
  if (before.w !== after.w || before.h !== after.h) return "调整尺寸";
  if (before.x !== after.x || before.y !== after.y) return "移动图层";
  if (before.name !== after.name) return "重命名";
  if (before.angle !== after.angle) return "旋转图层";
  return "调整样式";
}

// Walk one page's bounded history only on explicit request. Inflate a single
// revision at a time off the event loop. Omit duplicates, unrelated changes
// and any older, deleted object which happened to use the same id.
export async function layerHistoryList(doc, pageId, current) {
  const result = [];
  let newer = layerContent(current);
  for (const row of doc._artHistory ?? []) {
    if (row.pageId !== pageId) continue;
    const raw = await decompress(Buffer.from(row.data, "base64"), { maxOutputLength: MAX_BYTES });
    const node = JSON.parse(raw.toString("utf8")).nodes.find((n) => n.id === current.id);
    if (!node || node.kind !== current.kind) break;
    const earlier = layerContent(node);
    if (isDeepStrictEqual(earlier, newer)) continue;
    result.push({
      version: row.version,
      updatedAt: row.updatedAt,
      geometry: geometry(node),
      action: layerChange(earlier, newer),
    });
    newer = earlier;
  }
  return result;
}
export function historyPage(doc, pageId, version) {
  const entry = doc._artHistory?.find((row) => row.pageId === pageId && row.version === version);
  if (!entry) return;
  const data = inflateRawSync(Buffer.from(entry.data, "base64"), { maxOutputLength: MAX_BYTES });
  return JSON.parse(data.toString("utf8"));
}
export function publicProject(doc) {
  if (doc) delete doc._artHistory;
  return doc;
}
export function publicConflict(error) {
  if (error?.code === "version_conflict") publicProject(error.latest);
  throw error;
}
