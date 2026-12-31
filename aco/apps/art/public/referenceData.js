import { audioPattern } from "./assetTypes.js";
// Project references are distinct from generated results, private collections and
// the small subset of files a user explicitly attaches to a generation request.
export const MAX_REFERENCES = 240;
const suffixes = {
  image: /\.(png|jpg|gif|webp)$/,
  video: /\.(mp4|webm|mov)$/,
  document: /\.pdf$/,
  audio: audioPattern,
};
export const sourceLabels = { file: "文件", link: "链接", asset: "资产", connector: "连接器" };
export const referenceTypes = {
  image: "图片",
  video: "视频",
  document: "文档",
  color: "颜色",
  font: "字体",
  audio: "音频",
  link: "链接",
};
export const isMediaReference = (ref) => ref.type === "image" || ref.type === "video";
export const referenceKey = (row) => row.asset || row.url || row.type + ":" + row.value;
export const referenceMime = "application/x-pac-reference";
export function safeLink(value) {
  if (
    typeof value !== "string" ||
    value.length > 1600 ||
    !/^https?:\/\//i.test(value) ||
    Array.from(value).some((ch) => ch.charCodeAt(0) < 32)
  )
    return;
  try {
    const url = new URL(value);
    if (url.hostname && !url.username && !url.password && url.href.length <= 1600) return url.href;
  } catch {}
}
// Only store path-generation parameters for a local lossless sampling
// image. Arbitrary SVG/XML from a file or a dropped reference is never run.
export function validVector(vector, asset) {
  return (
    !!vector &&
    typeof asset === "string" &&
    asset.endsWith(".png") &&
    typeof vector.smooth === "boolean" &&
    Number.isInteger(vector.colors) &&
    vector.colors >= 2 &&
    vector.colors <= 32 &&
    Object.keys(vector).every((k) => k === "smooth" || k === "colors")
  );
}
export function cleanReference(row) {
  if (
    !row ||
    typeof row !== "object" ||
    typeof row.source !== "string" ||
    typeof row.type !== "string" ||
    !Object.hasOwn(sourceLabels, row.source) ||
    !Object.hasOwn(referenceTypes, row.type) ||
    typeof row.title !== "string" ||
    row.title.length > 240 ||
    !row.title.trim()
  )
    throw Error("请检查参考名称和类型。");
  const { source, type, asset, value } = row;
  const next = { source, type, title: row.title.trim() };
  if (row.vector !== undefined) {
    if (type !== "image" || !validVector(row.vector, asset)) throw Error("请检查矢量图层。");
    next.vector = { colors: row.vector.colors, smooth: row.vector.smooth };
  }
  if (row.url !== undefined) {
    next.url = safeLink(row.url);
    if (!next.url) throw Error("请使用不含账号密码的 HTTP 或 HTTPS 链接。");
  }
  if (Object.hasOwn(suffixes, type)) {
    if (
      typeof asset !== "string" ||
      !/^[a-f0-9]{64}\.[a-z0-9]{3,4}$/.test(asset) ||
      !suffixes[type].test(asset)
    )
      throw Error("参考文件格式不匹配。");
    next.asset = asset;
  } else if (type === "link") {
    if (!next.url) throw Error("请填写链接。");
  } else {
    if (
      typeof value !== "string" ||
      !value.trim() ||
      value.length > 200 ||
      (type === "color" && !/^#[a-f0-9]{6}$/i.test(value))
    )
      throw Error("请检查颜色或字体。");
    next.value = value.trim();
  }
  return next;
}
export function referenceList(rows = []) {
  if (!Array.isArray(rows) || rows.length > MAX_REFERENCES)
    throw Error("每个项目最多保存 " + MAX_REFERENCES + " 项参考。");
  const clean = rows.map(cleanReference);
  if (new Set(clean.map(referenceKey)).size !== clean.length) throw Error("参考素材重复。");
  return clean;
}
