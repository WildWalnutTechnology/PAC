import { execFile } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { failure, MAX_FILE } from "./library.js";
import { validateFile } from "./pptx.js";

const run = promisify(execFile);
export const officeFilters = Object.freeze({
  ppt: "MS PowerPoint 97",
  pps: "MS PowerPoint 97 AutoPlay",
  pot: "MS PowerPoint 97 Vorlage",
  pptx: "Impress MS PowerPoint 2007 XML",
  ppsx: "Impress MS PowerPoint 2007 XML AutoPlay",
  potx: "Impress MS PowerPoint 2007 XML Template",
  odp: "impress8",
  otp: "impress8_template",
  pdf: 'impress_pdf_Export:{"ExportHiddenSlides":{"type":"boolean","value":"true"}}',
});
let ready = Promise.resolve(),
  pending = 0;

export async function convertPresentation(inputName, bytes, format) {
  if (!Object.hasOwn(officeFilters, format))
    throw failure(400, "不支持所选的文稿格式。");
  if (pending >= 2) throw failure(429, "云电脑正在转换文稿，请稍后重试。");
  validateFile(inputName, bytes);
  const extension = extname(inputName).toLowerCase();
  if (extension === "." + format) return bytes;
  pending++;
  const task = ready.then(async () => {
    const area = await mkdtemp(join(tmpdir(), "pac-slides-office-"));
    try {
      const profile = join(area, "profile"),
        out = join(area, "export");
      await mkdir(join(profile, "user"), { recursive: true });
      await mkdir(out);
      await writeFile(
        join(profile, "user", "registrymodifications.xcu"),
        '<?xml version="1.0" encoding="UTF-8"?><oor:items xmlns:oor="http://openoffice.org/2001/registry"><item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>3</value></prop><prop oor:name="DisableMacrosExecution" oor:op="fuse"><value>true</value></prop></item></oor:items>',
      );
      const input = join(area, "presentation" + extension);
      await writeFile(input, bytes);
      try {
        await run(
          process.env.PAC_SLIDES_SOFFICE || "soffice",
          [
            "-env:UserInstallation=" + pathToFileURL(profile).href,
            "--headless",
            "--nologo",
            "--norestore",
            "--nodefault",
            "--convert-to",
            format + ":" + officeFilters[format],
            "--outdir",
            out,
            input,
          ],
          {
            cwd: area,
            timeout: 120000,
            killSignal: "SIGKILL",
            maxBuffer: 256 * 1024,
            env: {
              ...process.env,
              SAL_USE_VCLPLUGIN: "svp",
              SAL_DISABLE_OPENCL: "1",
            },
          },
        );
      } catch (issue) {
        if (issue.code === "ENOENT")
          throw failure(503, "此安装尚未提供文稿格式转换器。");
        throw failure(422, "文稿转换未能完成，原始文件仍在。");
      }
      const path = join(out, "presentation." + format);
      const size = await stat(path).catch(() => null);
      if (!size?.isFile() || !size.size)
        throw failure(422, "转换器无法读取此文稿，原始文件仍在。");
      if (size.size > MAX_FILE)
        throw failure(413, "转换结果超过单份文稿的 96 MB 上限。");
      const result = await readFile(path);
      if (format === "pdf") {
        if (result.subarray(0, 5).toString() !== "%PDF-")
          throw failure(422, "无法生成幻灯片预览。");
      } else validateFile("presentation." + format, result);
      return result;
    } finally {
      await rm(area, { recursive: true, force: true });
    }
  });
  ready = task.catch(() => {});
  try {
    return await task;
  } finally {
    pending--;
  }
}
