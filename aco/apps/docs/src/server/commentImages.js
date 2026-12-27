import { createHash, randomUUID } from "node:crypto";
import { mkdir, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { readJsonBody } from "@t3tools/pac-app-sdk";
import { COMMENT_IMAGE_BYTES, MAX_COMMENT_IMAGES, isCommentImage, validBoxes } from "../shared/commentImages.js";

// 图片和普通的 api/assets 分开。只有仍然可阅读此文档并且当前讨论仍引用它才能读取。
export const commentImageDir = (assetsDir, id) =>
  join(assetsDir, "..", "comment-images", createHash("sha256").update(id).digest("hex"));

export function hasCommentImage(document, id) {
  for (const thread of document.getMap("comments").values()) {
    if (thread.private) continue;
    if (thread.messages.some((m) => m.images?.some((image) => image.id === id))) return true;
  }
  return false;
}

function invalid(message) {
  throw Object.assign(new Error(message), { code: "invalid_args", status: 400 });
}

function imageFormat(data, type) {
  const tag = data.toString("latin1", 0, 12);
  if (type === "image/png" && tag.startsWith("\x89PNG\r\n\x1a\n") && data.toString("ascii", 12, 16) === "IHDR") return "png";
  if (type === "image/jpeg" && tag.startsWith("\xff\xd8\xff")) return "jpg";
  if (type === "image/gif" && /^GIF8[79]a/.test(tag)) return "gif";
  if (type === "image/webp" && tag.startsWith("RIFF") && tag.slice(8) === "WEBP") return "webp";
  invalid("请使用 PNG、JPEG、GIF 或 WebP 图片");
}

export async function discardImages(dir, images) {
  for (const { id } of images) {
    if (isCommentImage(id)) await unlink(join(dir, id)).catch((error) => {
      if (error.code !== "ENOENT") console.error("[docs] comment image cleanup failed", error.code);
    });
  }
}

// 纯文字仍走原来的 JSON。图片随消息一起提交，不先把尚未发送的草稿传到服务器。
export async function postComment(req, readRawBody, dir, commit) {
  const type = req.headers["content-type"] ?? "";
  if (!/^multipart\/form-data\b/i.test(type)) {
    const payload = await readJsonBody(req) ?? {};
    if (payload.images !== undefined) invalid("请随评论上传图片");
    return commit(payload, []);
  }
  const raw = await readRawBody(req, COMMENT_IMAGE_BYTES + 128 * 1024);
  let payload, files;
  try {
    const form = await new Response(raw, { headers: { "content-type": type } }).formData();
    const json = form.get("comment");
    if (typeof json !== "string" || json.length > 64000) throw new Error();
    payload = JSON.parse(json);
    files = form.getAll("image");
  } catch {
    invalid("无法读取评论和图片，请重新选择");
  }
  if (!files.length || files.length > MAX_COMMENT_IMAGES || !Array.isArray(payload?.boxes) ||
      payload.boxes.length !== files.length || payload.images !== undefined) invalid("请核对评论图片数量");
  const parts = [];
  let total = 0;
  for (const [i, file] of files.entries()) {
    if (!(file instanceof Blob) || file.size < 16 || (total += file.size) > COMMENT_IMAGE_BYTES) invalid("评论图片内容无效或合计超过 10 MB");
    const data = Buffer.from(await file.arrayBuffer());
    const ext = imageFormat(data, file.type);
    const boxes = payload.boxes[i];
    if (!validBoxes(boxes)) invalid("请核对图片标注范围");
    const id = randomUUID().replaceAll("-", "") + "." + ext;
    parts.push({ data, image: { id, boxes: boxes.map(({ x, y, w, h }) => ({ x, y, w, h })) } });
  }
  const saved = [];
  try {
    await mkdir(dir, { recursive: true });
    for (const { data, image } of parts) {
      await writeFile(join(dir, image.id), data, { flag: "wx" });
      saved.push(image);
    }
    return await commit(payload, saved);
  } catch (error) {
    // 保存未确认时协同文档仍可能落盘，不能让该条评论丢图。
    if (error.code !== "save_unconfirmed") await discardImages(dir, saved);
    throw error;
  }
}
