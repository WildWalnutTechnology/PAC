import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, readdir, rename, stat, unlink } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { isAsset, problem, requireValue } from "./projects.js";
import { isAttachment } from "../public/kitData.js";

const types = {
  png: "image/png",
  jpg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  ogg: "audio/ogg",
  flac: "audio/flac",
  aac: "audio/aac",
  wav: "audio/wav",
  pdf: "application/pdf",
};
export const MAX_BYTES = 96 * 1024 * 1024;
const MAX_IMAGE = 30 * 1024 * 1024;
const typeOf = (id) => types[id.split(".").at(-1)];

function detect(head) {
  if (head.length < 12) return;
  if (head.subarray(0, 8).toString("hex") === "89504e470d0a1a0a") return "png";
  if (head.subarray(0, 3).toString("hex") === "ffd8ff") return "jpg";
  if (/^GIF8[79]a/.test(head.toString("ascii", 0, 6))) return "gif";
  const brand = head.toString("ascii", 4, 12);
  if (head.toString("ascii", 0, 4) === "RIFF" && brand.endsWith("WEBP")) return "webp";
  if (brand === "ftypqt  ") return "mov";
  if (brand.startsWith("ftyp") && /^(isom|iso[2-9]|mp4[12]|avc1|M4V |dash|MSNV)/.test(brand.slice(4)))
    return "mp4";
  if (head.readUInt32BE(0) === 0x1a45dfa3 && head.includes("webm")) return "webm";
}

function detectAttachment(head) {
  if (head.length < 12) return;
  const prefix = head.toString("latin1", 0, 12);
  if (/^%PDF-\d\.\d/.test(prefix)) return "pdf";
  if (prefix.startsWith("RIFF") && prefix.endsWith("WAVE")) return "wav";
  if (prefix.startsWith("OggS") && (head.includes("vorbis") || head.includes("OpusHead"))) return "ogg";
  if (prefix.endsWith("ftypM4A ")) return "m4a";
  if (prefix.startsWith("fLaC") && (head[4] & 0x7f) === 0 && head.readUIntBE(5, 3) === 34) return "flac";
  if (head[0] === 0xff && (head[1] & 0xf6) === 0xf0 && ((head[2] >> 2) & 0xf) < 13) return "aac";
  if (prefix.startsWith("ID3") || (head[0] === 0xff && (head[1] & 0xe6) === 0xe2)) return "mp3";
}

export const MAX_ATTACHMENT = 20 * 1024 * 1024;

export async function assetsAt(dir, attachments = false) {
  const valid = attachments ? isAttachment : isAsset;
  await mkdir(dir, { recursive: true });

  async function put(source, imageOnly = false) {
    const maxBytes = attachments ? MAX_ATTACHMENT : imageOnly ? MAX_IMAGE : MAX_BYTES;
    const tmp = join(dir, randomUUID() + ".upload");
    const hash = createHash("sha256");
    let size = 0;
    let head = Buffer.alloc(0);
    try {
      await pipeline(
        source,
        async function* (stream) {
          for await (const part of stream) {
            const chunk = Buffer.from(part);
            size += chunk.length;
            if (size > maxBytes) throw problem(413, "素材文件太大。");
            if (head.length < 512) head = Buffer.concat([head, chunk.subarray(0, 512 - head.length)]);
            hash.update(chunk);
            yield chunk;
          }
        },
        createWriteStream(tmp, { flags: "wx", mode: 0o600 }),
      );
      const ext = attachments ? detectAttachment(head) : detect(head);
      if (attachments && !ext) throw problem(415, "支持 PDF 文档和 MP3、M4A、WAV、OGG、AAC、FLAC 音频。");
      if (!ext || (imageOnly && !types[ext].startsWith("image/")))
        throw problem(415, "支持 PNG、JPG、WebP、GIF 图片和 MP4、MOV、WebM 视频。");
      if (types[ext].startsWith("image/") && size > MAX_IMAGE) throw problem(413, "图片不能超过 30 MB。");
      const id = hash.digest("hex") + "." + ext;
      await rename(tmp, join(dir, id));
      return { id, type: types[ext], size };
    } finally {
      await unlink(tmp).catch(() => {});
    }
  }

  async function list() {
    const names = (await readdir(dir)).filter(valid);
    const rows = [];
    for (let i = 0; i < names.length; i += 32) {
      rows.push(
        ...(await Promise.all(
          names.slice(i, i + 32).map(async (id) => {
            const info = await stat(join(dir, id));
            return { id, type: typeOf(id), size: info.size, updatedAt: info.mtime };
          }),
        )),
      );
    }
    return rows.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async function serve(id, req, res) {
    requireValue(valid(id));
    const file = join(dir, id);
    const { size } = await stat(file);
    const range = req.headers.range;
    let start = 0,
      end = size - 1;
    const headers = {
      "content-type": typeOf(id),
      ...(id.endsWith(".pdf") && { "content-disposition": "attachment" }),
      "accept-ranges": "bytes",
      "cache-control": "private, max-age=31536000, immutable",
    };
    if (range) {
      const parts = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (parts) {
        start = parts[1] ? Number(parts[1]) : Math.max(0, size - Number(parts[2]));
        if (parts[1] && parts[2]) end = Math.min(end, Number(parts[2]));
      }
      if (!parts || (!parts[1] && !parts[2]) || start > end || start >= size)
        return res.writeHead(416, { "content-range": "bytes */" + size }).end();
      headers["content-range"] = "bytes " + start + "-" + end + "/" + size;
    }
    res.writeHead(range ? 206 : 200, { ...headers, "content-length": end - start + 1 });
    if (req.method === "HEAD") return res.end();
    await pipeline(createReadStream(file, { start, end }), res);
  }
  const has = async (id) => valid(id) && (await stat(join(dir, id)).catch(() => null))?.isFile() === true;
  return { put, serve, list, has };
}
