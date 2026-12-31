// oxlint-disable effecttsgo/node-builtin-import -- PAC Files uses local file descriptors.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import type { FilesService } from "../files/service.ts";
import type { PacCaller } from "../module.ts";
import { isRecord, PacHttpError } from "../util.ts";

export type MailFiles = Pick<FilesService, "resolveForCaller" | "recordSource" | "sourceFor">;
const invalid = () =>
  new PacHttpError(
    400,
    "invalid_attachment",
    "Choose up to 5 regular files in Downloads, Desktop or Documents, at most 4 MiB in total.",
  );

export async function outgoingFiles(
  files: MailFiles | undefined,
  caller: PacCaller,
  paths: unknown,
) {
  if (paths === undefined) return undefined;
  if (!files || !Array.isArray(paths) || paths.length > 5) throw invalid();
  const attachments: { name: string; data: string }[] = [];
  let remaining = 4 * 1024 * 1024;
  for (const path of paths) {
    if (typeof path !== "string") throw invalid();
    const { rel, abs } = await files.resolveForCaller(path, caller, "read");
    if (
      !/^(Downloads|Desktop|Documents)\//.test(rel) ||
      rel.split("/").some((part) => part.startsWith(".")) ||
      (await NodeFSP.realpath(abs)) !== abs
    )
      throw invalid();
    const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = NodeFSP.constants;
    const file = await NodeFSP.open(abs, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > remaining) throw invalid();
      const data = Buffer.alloc(stat.size);
      let offset = 0;
      while (offset < stat.size) {
        const { bytesRead } = await file.read(data, offset, stat.size - offset, offset);
        if (!bytesRead) throw invalid();
        offset += bytesRead;
      }
      remaining -= data.length;
      attachments.push({ name: NodePath.basename(rel), data: data.toString("base64") });
    } finally {
      await file.close();
    }
  }
  return attachments;
}

export async function downloadFile(
  files: MailFiles | undefined,
  caller: PacCaller,
  result: Record<string, unknown>,
) {
  if (
    !files ||
    typeof result.name !== "string" ||
    typeof result.data !== "string" ||
    result.data.length > 12 * 1024 * 1024
  )
    throw invalid();
  const bytes = Buffer.from(result.data, "base64");
  if (bytes.length !== result.size) throw invalid();
  const { abs: dir } = await files.resolveForCaller("Downloads", caller, "write");
  await NodeFSP.mkdir(dir, { recursive: true });
  if ((await NodeFSP.realpath(dir)) !== dir) throw invalid();
  const safeName = result.name
    .replace(/[/\\\p{Cc}\p{Cf}]/gu, "_")
    .trim()
    .replace(/^\.+/, "");
  const parsed = NodePath.parse(
    safeName && Buffer.byteLength(safeName) <= 230 ? safeName : "attachment",
  );
  for (let i = 1; i <= 1000; i++) {
    const name = i === 1 ? parsed.base : parsed.name + " (" + i + ")" + parsed.ext;
    const path = NodePath.join(dir, name);
    try {
      await NodeFSP.writeFile(path, bytes, { flag: "wx", mode: 0o600 });
    } catch (error) {
      if (isRecord(error) && error.code === "EEXIST") continue;
      throw error;
    }
    files.recordSource(path, files.sourceFor(caller, "PAC Mail"));
    return { path, size: bytes.length, untrusted: true };
  }
  throw new PacHttpError(409, "conflict", "No free attachment name in Downloads.");
}
