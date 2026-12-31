export const maxFileSize = 20 * 1024 * 1024;
export const attachment = (id) => "api/attachments/" + encodeURIComponent(id);
const resource = (dir) => new URL("./pdf/" + dir, import.meta.url).href;

export async function loadPdf(source, signal) {
  const { getDocument, GlobalWorkerOptions } = await import("./pdf/build/pdf.min.mjs");
  signal.throwIfAborted();
  GlobalWorkerOptions.workerSrc = resource("build/pdf.worker.min.mjs");
  if (!(source instanceof Blob) && !/^[a-f0-9]{64}\.pdf$/.test(source)) throw Error("请选择 PDF 文件。");
  const blob =
    source instanceof Blob
      ? source
      : await fetch(attachment(source), { signal }).then((r) => {
          if (!r.ok) throw Error("无法读取 PDF。");
          return r.blob();
        });
  if (blob.size > maxFileSize) throw Error("PDF 文件不能超过 20 MB。");
  const data = new Uint8Array(await blob.arrayBuffer());
  signal.throwIfAborted();
  return getDocument({
    data,
    cMapUrl: resource("cmaps/"),
    cMapPacked: true,
    standardFontDataUrl: resource("standard_fonts/"),
    wasmUrl: resource("wasm/"),
    iccUrl: resource("iccs/"),
    maxImageSize: 32000000,
    enableXfa: false,
    stopAtErrors: true,
  });
}

export async function extractPdfText(page) {
  const result = await page.getTextContent().catch(() => ({ items: [] }));
  return result.items
    .map((i) => (i.str ?? "") + (i.hasEOL ? "\n" : ""))
    .join("")
    .trim();
}
