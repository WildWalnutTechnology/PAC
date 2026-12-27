// 与文档图片使用相同的 10 MB 预算。批量上传按整条评论计算。
export const MAX_COMMENT_IMAGES = 4;
export const COMMENT_IMAGE_BYTES = 10 * 1024 * 1024;
export const MAX_COMMENT_BOXES = 12;
export const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];
export const isCommentImage = (id) => typeof id === "string" && /^[a-f0-9]{32}\.(png|jpg|gif|webp)$/.test(id);

// 框选坐标相对于图片本身，缩略图、放大图和手机共用。
export function validBoxes(boxes) {
  return Array.isArray(boxes) && boxes.length <= MAX_COMMENT_BOXES && boxes.every((box) => {
    if (!box || typeof box !== "object") return false;
    const { x, y, w, h } = box;
    return [x, y, w, h].every(Number.isFinite) && x >= 0 && y >= 0 && w > 0 && h > 0 &&
      x + w <= 1.000001 && y + h <= 1.000001;
  });
}
