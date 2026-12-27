// oxlint-disable effecttsgo/node-builtin-import -- PAC file reads run outside the Effect runtime.
import * as NodeFS from "node:fs";
import {
  type AppImageCatalog,
  type AppImageJob,
  type AppImageSubmission,
} from "@t3tools/pac-contracts";
import type { PacCaller } from "../module.ts";
import { PacHttpError } from "../util.ts";
export const IMAGE_BYTES = 30 * 1024 * 1024;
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
