// Recognition is opt-in, runs entirely on this origin, and is stopped when
// the associated editor is closed. Only the language packs are reusable.
export async function readTextLines(source, language, signal, progress) {
  const { default: ocr } = await import("./ocr/tesseract.esm.min.js");
  signal.throwIfAborted();
  const path = new URL("./ocr", import.meta.url).href;
  const languages = language === "both" ? ["chi_sim", "eng"] : [language];
  let worker, fail;
  const failed = new Promise((_, reject) => {
    fail = reject;
  });
  const guard = () => fail(new Error("识别未能完成，请重新识别或手动框选。"));
  const timer = setTimeout(guard, 60000);
  signal.addEventListener("abort", guard, { once: true });
  const image = document.createElement("canvas");
  try {
    const created = ocr.createWorker(languages, ocr.OEM.LSTM_ONLY, {
      workerPath: path + "/worker.min.js",
      corePath: path,
      langPath: path,
      workerBlobURL: false,
      cacheMethod: "none",
      errorHandler: guard,
      logger: (info) => {
        if (info.status === "recognizing text" && !signal.aborted) progress(Math.round(info.progress * 100));
      },
    });
    try {
      worker = await Promise.race([created, failed]);
    } catch (error) {
      created.then(
        (w) => w.terminate(),
        () => {},
      );
      throw error;
    }
    signal.throwIfAborted();
    const scale = Math.min(2, Math.max(1, 1400 / Math.max(source.width, source.height)));
    image.width = Math.round(source.width * scale);
    image.height = Math.round(source.height * scale);
    const ctx = image.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, image.width, image.height);
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(source, 0, 0, image.width, image.height);
    const { data } = await Promise.race([
      worker.recognize(image, { tessedit_pageseg_mode: ocr.PSM.SPARSE_TEXT }, { blocks: true, text: true }),
      failed,
    ]);
    signal.throwIfAborted();
    return (data.blocks ?? [])
      .flatMap((block) => block.paragraphs ?? [])
      .flatMap((p) => p.lines ?? [])
      .flatMap((line) => {
        const { x0, y0, x1, y1 } = line.bbox;
        const value = line.text
          .trim()
          .replace(/([\p{Script=Han}])\s+(?=\p{Script=Han})/gu, "$1")
          .slice(0, 500);
        if (!value || x1 - x0 < 5 || y1 - y0 < 5) return [];
        const pad = Math.max(2, Math.round((y1 - y0) * 0.075));
        const x = Math.max(0, x0 - pad) / image.width,
          y = Math.max(0, y0 - pad) / image.height;
        return [
          {
            x,
            y,
            w: Math.min(image.width, x1 + pad) / image.width - x,
            h: Math.min(image.height, y1 + pad) / image.height - y,
            value,
          },
        ];
      })
      .slice(0, 100);
  } finally {
    signal.removeEventListener("abort", guard);
    clearTimeout(timer);
    image.width = image.height = 0;
    if (worker) await worker.terminate();
  }
}
