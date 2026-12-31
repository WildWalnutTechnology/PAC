// oxlint-disable effecttsgo/node-builtin-import -- PAC file reads run outside the Effect runtime.
import * as NodeFS from "node:fs";
import {
  LLM_API,
  type AppImageCatalog,
  type AppImageJob,
  type AppImageModel,
  type AppImageSubmission,
} from "@t3tools/pac-contracts";
import type { PacCaller } from "../module.ts";
import { isRecord, PacHttpError } from "../util.ts";
import type { Invoke } from "./media.ts";
import { drawSvg, svgModel } from "./svg.ts";

/** GPT image models take pixels instead of a ratio. */
const GPT_SIZES: Record<string, string> = {
  "1:1": "1024x1024",
  "16:9": "1344x768",
  "9:16": "768x1344",
  "4:3": "1152x864",
  "3:4": "864x1152",
};
const COMMON_RATIOS = ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3"];
const isGpt = (id: string) => id.startsWith("gpt-image-");
export const IMAGE_BYTES = 30 * 1024 * 1024;
const REFERENCE_BYTES = 8 * 1024 * 1024;
const MAX_REFERENCES = 6;
const EXTENSIONS: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
};

export interface AppImagesService {
  catalog(): Promise<AppImageCatalog>;
  start(input: unknown, caller: PacCaller): Promise<AppImageSubmission>;
  status(id: string, caller: PacCaller): Promise<AppImageJob>;
  file(id: string, caller: PacCaller): Promise<{ bytes: Buffer; mimeType: string }>;
}

export function imageMime(head: Buffer): string | undefined {
  if (head.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))) return "image/png";
  if (head.subarray(0, 3).equals(Buffer.from("ffd8ff", "hex"))) return "image/jpeg";
  if (/^GIF8[79]a/.test(head.toString("latin1", 0, 6))) return "image/gif";
  if (head.toString("latin1", 0, 4) === "RIFF" && head.toString("latin1", 8, 12) === "WEBP")
    return "image/webp";
  return undefined;
}

/** Reads an image without following into pipes or devices. */
export async function readImageFile(path: string, limit = IMAGE_BYTES) {
  const file = await NodeFS.promises
    .open(path, NodeFS.constants.O_RDONLY | NodeFS.constants.O_NONBLOCK)
    .catch(() => {
      throw new PacHttpError(404, "not_found", "找不到这张图片，或者没有读取权限。");
    });
  try {
    const stat = await file.stat();
    if (!stat.isFile()) throw new PacHttpError(400, "invalid_args", "要指向一个图片文件。");
    if (stat.size > limit)
      throw new PacHttpError(
        413,
        "too_large",
        PacHttpError.text`图片不能超过 ${limit / 1024 / 1024}MB。`,
      );
    const bytes = await file.readFile();
    const mimeType = imageMime(bytes);
    if (!mimeType)
      throw new PacHttpError(400, "invalid_args", "只支持 png / jpeg / gif / webp 图片。");
    return { bytes, mimeType };
  } finally {
    await file.close();
  }
}

const validRatio = (value: unknown): value is string =>
  typeof value === "string" && /^[1-9]\d?:[1-9]\d?$/.test(value);

/** The Router fields for a ratio. Models that take pixels get the closest supported size. */
export function ratioFields(model: string, ratio: string): Record<string, unknown> {
  if (!isGpt(model)) return { aspect_ratio: ratio };
  const value = (r: string) => {
    const [w, h] = r.split(":").map(Number);
    return Math.log(w! / h!);
  };
  const best = Object.keys(GPT_SIZES).reduce((a, b) =>
    Math.abs(value(b) - value(ratio)) < Math.abs(value(a) - value(ratio)) ? b : a,
  );
  return { size: GPT_SIZES[best] };
}

export function describeImage(row: unknown): AppImageModel | undefined {
  if (!isRecord(row) || row.kind !== "image" || row.available === false) return;
  if (typeof row.id !== "string" || !/^[a-z0-9.-]{1,100}$/.test(row.id)) return;
  const specs = isRecord(row.specs) ? row.specs : {};
  if (Array.isArray(specs.modes) && !specs.modes.includes("text-to-image")) return;
  const prices = Object.fromEntries(
    Object.entries(isRecord(specs.prices) ? specs.prices : {}).filter(
      (entry): entry is [string, number] => typeof entry[1] === "number" && entry[1] > 0,
    ),
  );
  const defaultResolution =
    typeof specs.defaultResolution === "string" && specs.defaultResolution in prices
      ? specs.defaultResolution
      : (Object.keys(prices)[0] ?? null);
  const flat = typeof row.usdPerImage === "number" && row.usdPerImage > 0 ? row.usdPerImage : null;
  const edits = Array.isArray(specs.modes) && specs.modes.includes("image-to-image");
  return {
    id: row.id,
    ratios: isGpt(row.id)
      ? Object.keys(GPT_SIZES)
      : Array.isArray(specs.ratios)
        ? specs.ratios.filter(validRatio)
        : COMMON_RATIOS,
    prices,
    defaultResolution,
    usd: defaultResolution ? prices[defaultResolution]! : flat,
    upTo: Array.isArray(specs.qualities),
    maxReferences:
      edits && typeof specs.maxReferenceImages === "number"
        ? Math.min(MAX_REFERENCES, specs.maxReferenceImages)
        : 0,
  };
}

const invalid = (message: string) => new PacHttpError(400, "invalid_argument", message);
export const httpsUrl = (value: unknown) => {
  if (typeof value !== "string" || !URL.canParse(value)) return;
  const url = new URL(value);
  return url.protocol === "https:" && !url.username && !url.password ? url.href : undefined;
};

export function routerLastFrame(reply: unknown) {
  return isRecord(reply) &&
    reply.status === "completed" &&
    reply.tool === "router" &&
    (reply.model === "happywan" || reply.model === "happywan-prime")
    ? httpsUrl(reply.last_frame_url)
    : undefined;
}

export function createAppImages(options: {
  invoke: Invoke;
  request: typeof fetch;
  defaultModel: () => string;
  enabled: () => boolean;
  beginSvg: () => void | (() => void);
  direct: (
    caller: PacCaller,
    kind: "image",
    model: string,
    fields: Record<string, unknown>,
  ) => Promise<{ id: string }>;
  status: (id: string, caller: PacCaller) => Promise<unknown>;
}) {
  const { invoke, request } = options;

  async function catalog(): Promise<AppImageCatalog> {
    if (!options.enabled())
      throw new PacHttpError(403, "media_disabled", "Image generation is turned off in Settings.");
    const reply = await invoke(LLM_API.models);
    const rows = isRecord(reply) && Array.isArray(reply.data) ? reply.data : [];
    const svg = svgModel(rows);
    return {
      models: rows.map(describeImage).filter((model) => model !== undefined),
      defaultModel: options.defaultModel(),
      ...(svg ? { svgModel: svg } : {}),
    };
  }

  /** Router takes references only as files in its own storage. Uploading is free. */
  async function upload(bytes: Buffer, mimeType: string): Promise<string> {
    const extension = EXTENSIONS[mimeType];
    if (!extension) throw invalid("References must be png, jpeg or webp pictures.");
    if (bytes.length > REFERENCE_BYTES)
      throw new PacHttpError(413, "too_large", "A reference picture cannot exceed 8MB.");
    const ticket = await invoke(LLM_API.upload, {
      file_name: `reference.${extension}`,
      content_type: mimeType,
    });
    const put = isRecord(ticket) ? httpsUrl(ticket.upload_url) : undefined;
    const file = isRecord(ticket) ? httpsUrl(ticket.file_url) : undefined;
    const sent =
      put && file
        ? await request(put, {
            method: "PUT",
            headers: { "content-type": mimeType },
            body: new Uint8Array(bytes),
            redirect: "error",
            signal: AbortSignal.timeout(60_000),
          }).catch(() => undefined)
        : undefined;
    await sent?.body?.cancel();
    if (!sent?.ok || !file)
      throw new PacHttpError(503, "unavailable", "Could not upload the reference picture.");
    return file;
  }

  const inline = (value: unknown) => {
    const match =
      typeof value === "string" && value.length < REFERENCE_BYTES * 1.4
        ? /^data:image\/(?:png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value)
        : null;
    const bytes = Buffer.from(match?.[1] ?? "", "base64");
    const mimeType = imageMime(bytes);
    if (!mimeType) throw invalid("References must be png, jpeg or webp data URLs.");
    return { bytes, mimeType };
  };

  async function start(input: unknown, caller: PacCaller) {
    if (!isRecord(input)) throw invalid("Expected an image request.");
    const { model: id, prompt, ratio, resolution, references = [] } = input;
    if (typeof prompt !== "string" || prompt.trim().length < 2 || prompt.length > 4000)
      throw invalid("Describe the picture in 2 to 4000 characters.");
    if (input.kind === "svg") {
      if (caller.kind !== "user") throw new PacHttpError(403, "forbidden", "User only.");
      if (
        prompt.length > 1200 ||
        Object.keys(input).some((k) => !["kind", "model", "prompt"].includes(k))
      )
        throw invalid("Expected an SVG prompt up to 1200 characters.");
      const model = (await catalog()).svgModel;
      if (!model || model !== id)
        throw new PacHttpError(503, "svg_unavailable", "SVG model unavailable.");
      const release = options.beginSvg();
      try {
        return await drawSvg(invoke, { kind: "svg", model, prompt });
      } finally {
        release?.();
      }
    }
    const model = (await catalog()).models.find((entry) => entry.id === id);
    if (!model)
      throw new PacHttpError(503, "media_unavailable", "This image model is not available.");
    if (!validRatio(ratio) || !model.ratios.includes(ratio))
      throw invalid("This model does not support that ratio.");
    if (
      resolution !== undefined &&
      (typeof resolution !== "string" || !Object.hasOwn(model.prices, resolution))
    )
      throw invalid("This model does not support that size.");
    if (!Array.isArray(references) || references.length > model.maxReferences)
      throw invalid(`This model takes up to ${model.maxReferences} reference pictures.`);
    const files = references.map(inline);
    const urls = await Promise.all(files.map((file) => upload(file.bytes, file.mimeType)));
    const { id: job } = await options.direct(caller, "image", model.id, {
      prompt: prompt.trim(),
      ...ratioFields(model.id, ratio),
      ...(resolution === undefined ? {} : { resolution }),
      ...(urls.length > 0 ? { mode: "image-to-image", reference_image_urls: urls } : {}),
    });
    return { id: job };
  }

  /** What the page needs to know. Supplier addresses and paths stay here. */
  async function status(id: string, caller: PacCaller): Promise<AppImageJob> {
    const reply = await options.status(id, caller);
    const state = isRecord(reply) ? reply.status : undefined;
    if (state === "completed") return { id, status: "completed" };
    if (state === "pending") return { id, status: "pending" };
    const error = isRecord(reply) && typeof reply.error === "string" ? reply.error : "failed";
    return { id, status: "failed", error };
  }

  async function file(id: string, caller: PacCaller, lastFrame = false) {
    const reply = await options.status(id, caller);
    if (!isRecord(reply) || reply.status !== "completed")
      throw new PacHttpError(
        409,
        isRecord(reply) && reply.status === "pending" ? "pending" : "failed",
        "This picture is not ready.",
      );
    const first: unknown = Array.isArray(reply.data) ? reply.data[0] : undefined;
    if (!lastFrame && isRecord(first) && typeof first.path === "string")
      return readImageFile(first.path);
    const url = lastFrame
      ? routerLastFrame(reply)
      : isRecord(first)
        ? httpsUrl(first.url)
        : undefined;
    if (lastFrame && !url) throw new PacHttpError(409, "not_ready", "该视频没有可下载的尾帧。");
    const response = url
      ? await request(url, { redirect: "error", signal: AbortSignal.timeout(60_000) }).catch(
          () => undefined,
        )
      : undefined;
    if (!response?.ok || !response.body) {
      await response?.body?.cancel();
      throw new PacHttpError(503, "unavailable", "Could not download the picture. Try again.");
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > IMAGE_BYTES) throw new PacHttpError(413, "too_large", "The picture is too large.");
      chunks.push(chunk);
    }
    const bytes = Buffer.concat(chunks);
    const mimeType = imageMime(bytes);
    if (!mimeType) throw new PacHttpError(503, "unavailable", "The model returned no picture.");
    return { bytes, mimeType };
  }

  return { catalog, start, status, file, upload, inline };
}
