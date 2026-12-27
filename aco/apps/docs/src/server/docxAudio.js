import { readFile, stat } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { EmbeddedFileRun } from "docx/embedded-files";
import { audioAsset, audioTarget } from "../shared/audio.js";
import { linkedAudioPath, matchesAudio } from "./linkedAudio.js";

const icon = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAYAAABXAvmHAAAA7klEQVR4nO3X2w0DIQxE0S0itaX/EtJBovxGG/Bj7BkQSP6Fe6SVFq7H83WtPPQANcDbOFIAa3QJhhkOgSiEpyBq8W6EWrgbohxvQqjHTxFbA9jRJgQk/rtYCBigCWECuDf+XZ2IEkAxYggIbTpa1YhyQBGiF1AAuQWEN/QuJIICACG4AABEA5BA6ACCkAM4n1Aing/InEcHAOJvActfJc5lril+CFj+QbPFk3L5R30I0BDvAqT+C13xM4AS4m/j9gAFxLDPAmAipm1WQDfE3OQFdCBcPRFAFSTUkQGgIKnzEYAIBnYmGtA+9IDsfADXvIiApWR+2gAAAABJRU5ErkJggg==", "base64");

export async function prepareAudio(root, assetsDir, docId, warnings) {
  let remaining = 50 * 1024 * 1024;
  async function visit(node) {
    const link = node.type === "text" && node.marks?.find((m) => m.type === "link");
    const src = node.type === "fileBlock" ? node.attrs?.src : link?.attrs?.href;
    const asset = audioAsset(src);
    const target = docId && audioTarget(src);
    if (asset || target) {
      const path = asset ? join(assetsDir, asset) : linkedAudioPath(assetsDir, docId, target);
      const info = await stat(path).catch((error) => {
        if (error.code !== "ENOENT") throw error;
        return null;
      });
      if (!info && target) {
        warnings.missingAudio++;
        return;
      }
      if (!info || !info.size) throw Object.assign(new Error("音频文件已丢失，请重新上传后再导出"), { status: 422 });
      remaining -= info.size;
      if (remaining < 0) throw Object.assign(new Error("Word 内嵌音频合计超过 50 MB，请分篇导出"), { status: 413 });
      const ext = extname(asset || target).toLowerCase();
      const name = basename(target || node.attrs?.name || asset).replace(/\.[^.]*$/, "")
        .replace(/[\\/:*?"<>|\x00-\x1f\u202a-\u202e]/g, "_").slice(0, 100);
      const fileName = (name || "audio") + ext;
      const data = await readFile(path);
      if (!matchesAudio(data, ext)) {
        throw Object.assign(new Error(`音频内容与格式不符：${fileName}`), { status: 422 });
      }
      node.audioRun = new EmbeddedFileRun({
        fileName, data, altText: fileName,
        preview: { type: "png", data: icon }, transformation: { width: 18, height: 18 },
      });
    }
    for (const child of node.content ?? []) await visit(child);
  }
  await visit(root);
}
