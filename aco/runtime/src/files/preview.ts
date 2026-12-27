// oxlint-disable effecttsgo/node-builtin-import -- Thumbnails and open-with on the real disk.
/**
 * 5.11 预览和打开方式: built-in preview kinds, desktop apps per file kind, the
 * Agent 电脑, and image thumbnails via sips / vipsthumbnail / ImageMagick.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import type { FileOpenWith } from "@t3tools/pac-contracts";

import { PacHttpError } from "../util.ts";
import { isTextName } from "./paths.ts";
import { fileResponse } from "./service.ts";

const IMAGE = /\.(png|jpe?g|gif|webp|bmp|heic|avif|tiff?)$/i;
const MARKDOWN = /\.(md|markdown)$/i;
const AUDIO = /\.(mp3|wav|m4a|ogg|flac|aac)$/i;
const VIDEO = /\.(mp4|mov|webm|m4v)$/i;

/** An app that opens some file kinds: from its manifest's `opens` (installed or in the catalog). */
export interface OpenWithCandidate {
  appId: string;
  title: string;
  extensions: readonly string[];
  installed: boolean;
}

/** Formats that need professional software, opened inside the Agent 电脑. */
const COMPUTER =
  /\.(psd|ai|indd|dwg|dxf|blend|kra|xcf|pptx?|key|odp|vsdx?|mpp|prproj|aep|cdr|epub|mobi)$/i;

export function previewKind(name: string): FileOpenWith["preview"] {
  if (IMAGE.test(name) || /\.svg$/i.test(name)) return "image";
  if (/\.pdf$/i.test(name)) return "pdf";
  if (MARKDOWN.test(name)) return "markdown";
  if (AUDIO.test(name)) return "audio";
  if (VIDEO.test(name)) return "video";
  if (/\.(txt|log|csv|tsv|json|ya?ml|toml|ini|xml)$/i.test(name)) return "text";
  if (isTextName(name)) return "code";
  return null;
}

export function openWith(path: string, candidates: readonly OpenWithCandidate[]): FileOpenWith {
  const name = NodePath.posix.basename(path);
  const ext = NodePath.posix.extname(name).toLowerCase();
  const seen = new Set<string>();
  return {
    path,
    preview: previewKind(name),
    apps: candidates
      .filter((app) => ext !== "" && app.extensions.includes(ext))
      // Installed apps first; one entry per app.
      .toSorted((a, b) => Number(b.installed) - Number(a.installed))
      .filter((app) => !seen.has(app.appId) && seen.add(app.appId))
      .map((app) => ({ appId: app.appId, title: app.title, installed: app.installed })),
    computer: COMPUTER.test(name) || previewKind(name) === null,
  };
}

let thumbTool: Promise<"sips" | "vipsthumbnail" | "magick" | "convert" | null> | undefined;

function which(command: string): Promise<boolean> {
  return new Promise((resolve) =>
    NodeChildProcess.execFile("which", [command], { timeout: 2000 }, (error) => resolve(!error)),
  );
}

async function findThumbTool() {
  thumbTool ??= (async () => {
    if (await which("sips")) return "sips" as const; // macOS
    if (await which("vipsthumbnail")) return "vipsthumbnail" as const;
    if (await which("magick")) return "magick" as const;
    if (await which("convert")) return "convert" as const;
    return null;
  })();
  return thumbTool;
}

function exec(command: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) =>
    NodeChildProcess.execFile(command, args, { timeout: 20_000 }, (error) =>
      error ? reject(error) : resolve(),
    ),
  );
}

/** GET /pac/files/thumb : a cached thumbnail, the image itself when small, or 404. */
export async function thumbnail(
  abs: string,
  name: string,
  cacheDir: string,
  size: number,
): Promise<Response> {
  if (!IMAGE.test(name))
    throw new PacHttpError(404, "no_thumbnail", "No thumbnail for this kind of file.");
  const stat = await NodeFS.promises.stat(abs).catch(() => undefined);
  if (!stat?.isFile()) throw new PacHttpError(404, "not_found", "No such file.");
  const edge = Math.min(Math.max(32, Math.round(size) || 256), 1024);
  const key = NodeCrypto.createHash("sha1")
    .update(`${abs}\0${stat.size}\0${stat.mtimeMs}\0${edge}`)
    .digest("hex");
  const dir = NodePath.join(cacheDir, "thumbs");
  const out = NodePath.join(dir, `${key}.jpg`);
  const headers = { "cache-control": "private, max-age=3600" };
  if (NodeFS.existsSync(out))
    return fileResponse(out, `${key}.jpg`, NodeFS.statSync(out), { inline: true }, headers);
  const tool = await findThumbTool();
  if (tool) {
    await NodeFS.promises.mkdir(dir, { recursive: true });
    const temp = `${out}.${process.pid}.tmp.jpg`;
    try {
      if (tool === "sips")
        await exec("sips", ["-s", "format", "jpeg", "-Z", String(edge), abs, "--out", temp]);
      else if (tool === "vipsthumbnail")
        await exec("vipsthumbnail", [abs, "-s", String(edge), "-o", temp]);
      else
        await exec(tool, [
          `${abs}[0]`,
          "-auto-orient",
          "-thumbnail",
          `${edge}x${edge}>`,
          "-quality",
          "80",
          temp,
        ]);
      await NodeFS.promises.rename(temp, out);
      return fileResponse(out, `${key}.jpg`, NodeFS.statSync(out), { inline: true }, headers);
    } catch {
      await NodeFS.promises.rm(temp, { force: true });
    }
  }
  if (stat.size <= 4 * 1024 * 1024 && /\.(png|jpe?g|gif|webp)$/i.test(name)) {
    return fileResponse(abs, name, stat, { inline: true }, headers);
  }
  throw new PacHttpError(404, "no_thumbnail", "No thumbnail tool on this computer.");
}
