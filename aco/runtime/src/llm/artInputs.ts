// oxlint-disable effecttsgo/global-date -- Short-lived upload references follow the Art gateway's job lifetimes.
import { LLM_API } from "@t3tools/pac-contracts";
import { isRecord, PacHttpError, randomId } from "../util.ts";
import type { Invoke } from "./media.ts";
import { httpsUrl, imageMime } from "./images.ts";

type Source = "image" | "video" | "audio";
export interface ArtUpload {
  kind: "image" | "video";
  model: string;
  revision: string;
}
interface Item extends ArtUpload {
  expires: number;
  type: Source;
  url: string;
}
const types = {
  "image/jpeg": ["image", "jpg"],
  "image/webp": ["image", "webp"],
  "image/png": ["image", "png"],
  "video/mp4": ["video", "mp4"],
  "video/webm": ["video", "webm"],
  "video/quicktime": ["video", "mov"],
  "audio/mpeg": ["audio", "mp3"],
  "audio/mp4": ["audio", "m4a"],
  "audio/wav": ["audio", "wav"],
  "audio/ogg": ["audio", "ogg"],
  "audio/aac": ["audio", "aac"],
  "audio/flac": ["audio", "flac"],
} as const;
const invalid = () =>
  new PacHttpError(400, "invalid_argument", "参考素材不是支持的图片、视频或音频。");
const tooLarge = () =>
  new PacHttpError(413, "too_large", "单张图片最多 8 MB，音频最多 20 MB，视频最多 96 MB。");
const mb = 1024 * 1024;

function detect(head: Buffer) {
  if (head.byteLength < 12) return;
  const img = imageMime(head);
  if (img) return img;
  const brand = head.toString("latin1", 4, 12);
  if (brand === "ftypqt  ") return "video/quicktime";
  if (/^ftyp(isom|iso[2-9]|mp4[12]|avc1|M4V |dash|MSNV)/.test(brand)) return "video/mp4";
  if (head.readUInt32BE(0) === 0x1a45dfa3 && head.includes("webm")) return "video/webm";
  const first = head.toString("latin1", 0, 4);
  if (first === "RIFF" && brand.endsWith("WAVE")) return "audio/wav";
  if (first === "OggS" && (head.includes("vorbis") || head.includes("OpusHead")))
    return "audio/ogg";
  if (brand === "ftypM4A ") return "audio/mp4";
  if (first === "fLaC" && ((head[4] ?? 0) & 0x7f) === 0 && head.readUIntBE(5, 3) === 34)
    return "audio/flac";
  if (head[0] === 0xff && ((head[1] ?? 0) & 0xf6) === 0xf0 && (((head[2] ?? 0) >> 2) & 0xf) < 13)
    return "audio/aac";
  if (first.startsWith("ID3") || (head[0] === 0xff && ((head[1] ?? 0) & 0xe6) === 0xe2))
    return "audio/mpeg";
}

// A browser never sees or supplies supplier upload URLs. Upload one referenced
// file at a time after the confirmation; a long clip need not fit into base64 JSON.
export function artInputs(invoke: Invoke, request: typeof fetch) {
  const items = new Map<string, Item>();
  let active = 0;
  const clean = () => {
    for (const [key, item] of items) if (item.expires <= Date.now()) items.delete(key);
  };
  async function upload(req: Request, intent: ArtUpload, accept: (type: Source) => boolean) {
    clean();
    if (active >= 3 || items.size >= 256)
      throw new PacHttpError(429, "busy", "正在处理其他参考素材，请稍后再试。");
    active++;
    try {
      const mime = req.headers.get("content-type")?.split(";")[0]?.trim();
      if (!mime || !Object.hasOwn(types, mime)) throw invalid();
      const [type, ext] = types[mime as keyof typeof types];
      if (!accept(type)) throw invalid();
      const limit = (type === "image" ? 8 : type === "audio" ? 20 : 96) * mb;
      if (Number(req.headers.get("content-length")) > limit) throw tooLarge();
      const reader = req.body?.getReader();
      if (!reader) throw invalid();
      let size = 0;
      const parts: Uint8Array[] = [];
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > limit) {
          await reader.cancel().catch(() => {});
          throw tooLarge();
        }
        parts.push(value);
      }
      const bytes = Buffer.concat(parts);
      if (detect(bytes.subarray(0, 512)) !== mime || !accept(type)) throw invalid();
      const ticket = await invoke(LLM_API.upload, {
        file_name: "reference." + ext,
        content_type: mime,
      });
      const put = isRecord(ticket) ? httpsUrl(ticket.upload_url) : undefined;
      const url = isRecord(ticket) ? httpsUrl(ticket.file_url) : undefined;
      if (!put || !url) throw new PacHttpError(503, "unavailable", "无法申请参考素材上传。");
      const sent = await request(put, {
        method: "PUT",
        headers: { "content-type": mime },
        body: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength),
        redirect: "error",
        signal: AbortSignal.any([req.signal, AbortSignal.timeout(120_000)]),
      }).catch(() => null);
      await sent?.body?.cancel();
      if (!sent?.ok) throw new PacHttpError(503, "unavailable", "参考素材上传失败，尚未提交生成。");
      const id = "pac-input-" + randomId(24);
      items.set(id, { ...intent, expires: Date.now() + 20 * 60_000, type, url });
      return { id };
    } finally {
      active--;
    }
  }
  function take(id: string, intent: ArtUpload) {
    const item = items.get(id);
    if (
      !item ||
      item.expires <= Date.now() ||
      item.model !== intent.model ||
      item.kind !== intent.kind ||
      item.revision !== intent.revision
    )
      throw new PacHttpError(400, "invalid_argument", "参考素材已失效，请重新选择。");
    items.delete(id);
    return { type: item.type, url: item.url };
  }
  return { upload, take };
}
