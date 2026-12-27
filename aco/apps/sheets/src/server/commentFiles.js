import { open } from "node:fs/promises";
import { validImages } from "../shared/comments.js";

const invalid = () => Object.assign(new Error("评论图片不存在、已损坏或格式不符，请重新添加"), {
  status: 422, code: "invalid_comment_image",
});

// 附件接口也接收普通文件，不能只根据上传者给出的文件名和类型把附件当作图片。
export function matchesHeader(type, header) {
  switch (type.toLowerCase()) {
    case "image/png": return header.toString("hex", 0, 8) === "89504e470d0a1a0a";
    case "image/jpeg":
    case "image/jpg": return header.toString("hex", 0, 3) === "ffd8ff";
    case "image/gif": return /^GIF8[79]a$/.test(header.toString("latin1", 0, 6));
    case "image/webp": return header.toString("latin1", 0, 4) === "RIFF" && header.toString("latin1", 8, 12) === "WEBP";
    case "image/bmp": return header.toString("latin1", 0, 2) === "BM";
    default: return false;
  }
}

export async function checkCommentFiles(svc, id, items) {
  const checked = new Set();
  for (const it of items) {
    if (!it?.images?.length) continue;
    if (!validImages(it.images)) throw invalid();
    for (const image of it.images) {
      const key = JSON.stringify(image);
      if (checked.has(key)) continue;
      try {
        const meta = await svc.fileMeta(id, image.id);
        if (["id", "type", "name", "size"].some((k) => meta[k] !== image[k])) throw invalid();
        const file = await open(meta.path, "r");
        try {
          if ((await file.stat()).size !== meta.size) throw invalid();
          const header = Buffer.alloc(12);
          const { bytesRead } = await file.read(header, 0, 12, 0);
          if (bytesRead < 12 || !matchesHeader(meta.type, header)) throw invalid();
        } finally {
          await file.close();
        }
      } catch {
        throw invalid();
      }
      checked.add(key);
    }
  }
}
