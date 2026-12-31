import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

// Browser-only libraries. Do not expose arbitrary node_modules paths or
// download language data from a CDN when opening an offline ACO project.
const videoDir = fileURLToPath(new URL("../../bundles/", import.meta.resolve("mediabunny")));
const pdfDir = fileURLToPath(new URL("../", import.meta.resolve("pdfjs-dist")));
const pdfAssets =
  /^pdf\/(?:build\/pdf(?:\.worker)?\.min\.mjs|cmaps\/[A-Za-z0-9_-]+\.bcmap|standard_fonts\/[A-Za-z0-9_-]+\.(?:ttf|pfb)|wasm\/(?:(?:jbig2|openjpeg|qcms_bg)\.wasm|(?:jbig2|openjpeg)_nowasm_fallback\.js)|iccs\/CGATS001Compat-v2-micro\.icc)$/;
const ocrDir = fileURLToPath(new URL("../dist/", import.meta.resolve("tesseract.js")));
const portraitDir = fileURLToPath(new URL("./", import.meta.resolve("@mediapipe/selfie_segmentation")));
const portraitAssets =
  /^portrait\/selfie_segmentation(?:\.(?:js|tflite|binarypb)|_solution_(?:simd_)?wasm_bin\.(?:js|wasm|data))$/;
const coreDir = fileURLToPath(new URL("./", import.meta.resolve("tesseract.js-core")));
const data = new Map(
  ["chi_sim", "eng"].map((lang) => [
    "ocr/" + lang + ".traineddata.gz",
    fileURLToPath(
      new URL(
        (lang === "chi_sim" ? "./4.0.0/" : "./4.0.0_best_int/") + lang + ".traineddata.gz",
        import.meta.resolve("@tesseract.js-data/" + lang),
      ),
    ),
  ]),
);

export function viewerAsset(relative) {
  if (relative === "video/mediabunny.min.mjs" || relative === "video/mediabunny.worker.js")
    return resolve(videoDir, relative.slice("video/".length));
  if (portraitAssets.test(relative)) return resolve(portraitDir, relative.slice("portrait/".length));
  if (pdfAssets.test(relative)) return resolve(pdfDir, relative.slice(4));
  if (relative === "ocr/tesseract.esm.min.js" || relative === "ocr/worker.min.js")
    return resolve(ocrDir, relative.slice(4));
  if (/^ocr\/tesseract-core(?:-simd|-relaxedsimd)?-lstm\.wasm\.js$/.test(relative))
    return resolve(coreDir, relative.slice(4));
  return data.get(relative);
}

export function decoderContext(relative) {
  return (
    relative === "portrait.html" ||
    relative === "ocr/worker.min.js" ||
    relative === "pdf/build/pdf.worker.min.mjs"
  );
}
