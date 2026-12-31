import { spawn } from "node:child_process";
import { convertPresentation } from "./convert.js";
import { failure } from "./library.js";

function rasterPage(pdf, page) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      "pdftoppm",
      [
        "-f",
        String(page),
        "-l",
        String(page),
        "-scale-to",
        "1280",
        "-singlefile",
        "-png",
        "-",
      ],
      {
        stdio: ["pipe", "pipe", "ignore"],
        timeout: 30000,
        killSignal: "SIGKILL",
      },
    );
    const chunks = [];
    let size = 0;
    child.stdout.on("data", (chunk) => {
      size += chunk.length;
      if (size > 12 * 1024 * 1024) child.kill("SIGKILL");
      else chunks.push(chunk);
    });
    child.on("error", () =>
      reject(failure(503, "此安装暂时无法生成页面预览。")),
    );
    child.stdin.on("error", () => {});
    child.on("close", (code) => {
      const bytes = Buffer.concat(chunks);
      if (
        code !== 0 ||
        !bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))
      )
        reject(failure(422, "无法生成这页的预览。"));
      else resolve(bytes);
    });
    child.stdin.end(pdf);
  });
}

// Bound decoded memory per app instance. Only PDFs and pages for recently viewed revisions are retained.
export function previewRenderer() {
  const docs = new Map();
  let busy = Promise.resolve(),
    pending = 0;
  return async (name, bytes, revision, page) => {
    if (!Number.isInteger(page) || page < 1 || page > 10000)
      throw failure(400, "幻灯片页码无效。");
    let doc = docs.get(revision);
    if (!doc) {
      if (docs.size >= 2) docs.delete(docs.keys().next().value);
      doc = { pdf: convertPresentation(name, bytes, "pdf"), pages: new Map() };
      docs.set(revision, doc);
      doc.pdf.catch(() => {
        if (docs.get(revision) === doc) docs.delete(revision);
      });
    }
    const pdf = await doc.pdf;
    if (doc.pages.has(page)) return doc.pages.get(page);
    if (pending >= 5) throw failure(429, "正在生成其他页面，请稍后重试。");
    pending++;
    const job = busy.then(() => rasterPage(pdf, page));
    busy = job
      .catch(() => {})
      .finally(() => {
        pending--;
      });
    if (doc.pages.size >= 5) doc.pages.delete(doc.pages.keys().next().value);
    doc.pages.set(page, job);
    try {
      return await job;
    } catch (issue) {
      doc.pages.delete(page);
      throw issue;
    }
  };
}
