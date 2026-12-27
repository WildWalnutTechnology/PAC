// 副本保留工作表的内容、版式和日期值，不沿用原来的协作关系。
import { constants } from "node:fs";
import { copyFile, link, mkdir, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { cellLink, linkPosition } from "../shared/links.js";

export function copiedSheets(source) {
  const sheets = structuredClone(source.sheets);
  for (const sheet of sheets) {
    sheet.comments = {};
    sheet.protected = [];
    delete sheet.protectSheet;
    for (const style of Object.values(sheet.styles)) {
      if (style?.remind) delete style.remind;
      if (source.id && style?.link) {
        const ref = linkPosition(style.link);
        if (ref?.target === source.id && ref.position.sheet && !ref.position.version && !ref.position.view && !ref.position.comment)
          style.link = cellLink(ref.position.sheet, ref.position.range);
      }
    }
  }
  return sheets;
}

export function copyTitle(title, fallback) {
  if (title === undefined) return fallback.slice(0, 200);
  if (typeof title !== "string" || !title.trim() || title.trim().length > 200)
    throw Object.assign(new Error("请填写 1 到 200 个字符的名称"), { status: 400, code: "bad_title" });
  return title.trim();
}

function unavailable() {
  return Object.assign(new Error("原表中有附件缺失或不完整，请检查附件后重试"), { status: 422, code: "bad_attachment" });
}

function referencedFiles(sheets) {
  const files = new Set();
  for (const sheet of sheets) {
    for (const style of Object.values(sheet.styles)) {
      if (!style?.files) continue;
      if (!Array.isArray(style.files)) throw unavailable();
      for (const file of style.files) {
        if (typeof file?.id !== "string" || !/^f[a-z0-9]{1,64}$/.test(file.id)) throw unavailable();
        files.add(file.id);
      }
    }
  }
  return files;
}

// 上传后的附件不再原地修改，重命名只改样式。优先给新目录添加独立的硬链接，
// 不支持硬链接时再复制文件。删除任意一个工作簿都不会使另一份丢失附件。
async function copyAttachment(from, to, id) {
  const src = join(from, id), dest = join(to, id);
  try {
    const meta = JSON.parse(await readFile(src + ".json", "utf8"));
    if (meta.id !== id || (await stat(src)).size !== meta.size) throw unavailable();
    try {
      await link(src, dest);
    } catch (error) {
      if (!["EPERM", "EXDEV", "EOPNOTSUPP", "ENOSYS", "EMLINK"].includes(error.code)) throw error;
      await copyFile(src, dest, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
    }
    await copyFile(src + ".json", dest + ".json", constants.COPYFILE_EXCL);
  } catch (error) {
    if (error.code === "ENOENT" || error instanceof SyntaxError) throw unavailable();
    throw error;
  }
}

// 只带走当前版本仍引用的附件，全部就绪后才写入新工作簿。
export async function withCopiedFiles(sheets, from, to, commit) {
  if (!from) return commit();
  const files = referencedFiles(sheets);
  if (!files.size) return commit();
  await mkdir(to);
  try {
    for (const id of files) await copyAttachment(from, to, id);
    return await commit();
  } catch (error) {
    await rm(to, { recursive: true, force: true });
    throw error;
  }
}
