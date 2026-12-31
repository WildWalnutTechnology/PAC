// ACO forwards decoded response bodies. Transfer the compressed payload explicitly
// over the cloud tunnel, then let the browser decompress and compile it.
import { copyFile, readFile, writeFile, readdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";

const root = new URL("../public/engine/", import.meta.url);
await copyFile(
  new URL("../node_modules/fflate/esm/browser.js", import.meta.url),
  new URL("pac-zip.js", root),
);
await copyFile(
  new URL("../node_modules/fflate/LICENSE", import.meta.url),
  new URL("fflate-LICENSE.txt", root),
);
const binaries = (await readdir(root)).filter((name) => name.endsWith(".wasm"));
if (binaries.length !== 1) throw new Error("Expected one presentation engine");
const [wasm] = binaries;
const digests = {};
const digest = (bytes) => createHash("sha256").update(bytes).digest("base64");
for (const path of [wasm, "fonts/NotoSansSC-Regular.ttf"]) {
  const content = await readFile(new URL(path, root));
  if (path === wasm && !WebAssembly.validate(content)) {
    throw new Error("The presentation engine is not a valid WebAssembly module");
  }
  const compressed = gzipSync(content, { level: 9 });
  await writeFile(new URL(path + ".gz", root), compressed);
  digests[path] = digest(compressed);
  digests[path + ":raw"] = digest(content);
  if (path === wasm) {
    const partSize = 1024 * 1024;
    const parts = [];
    for (let offset = 0; offset < compressed.length; offset += partSize) {
      const part = compressed.subarray(offset, offset + partSize);
      await writeFile(
        new URL(path + ".part" + parts.length + ".bin", root),
        part,
      );
      parts.push(digest(part));
    }
    digests[path + ":parts"] = parts;
  }
}
await writeFile(
  new URL("asset-hashes.js", root),
  "export default " + JSON.stringify(digests) + ";\n",
);
const html = await readFile(new URL(".upstream-index", root), "utf8");
const load = "const wasm = await init({ module_or_path: './" + wasm + "' });";
if (!html.includes(load))
  throw new Error("The engine loader changed; update the PAC asset loader.");
const loader =
  "import { engineAsset } from '../assets.js';\nconst transfer = new AbortController();\naddEventListener('pagehide', () => transfer.abort(), {once: true});\nconst progress = (done, total) => parent.postMessage({type:'deckcraft:transfer', done, total}, location.origin);\nconst wasm = await init({ module_or_path: await engineAsset('" +
  wasm +
  "', 'application/wasm', transfer.signal, progress) });";
const relay = `<script>
  const language = new URLSearchParams(location.search).get("pac_lang");
  document.documentElement.lang = language === "zh" ? "zh-Hans" : language || "en";
  const notifyFailure = () => parent.postMessage({type: "deckcraft:failed"}, location.origin);
  addEventListener("error", e => { if (!window.deckcraft && (e.message || e.target?.tagName === "SCRIPT")) notifyFailure(); }, true);
  addEventListener("unhandledrejection", () => { if (!window.deckcraft) notifyFailure(); });
  </script>`;
await writeFile(
  new URL("index.html", root),
  html
    .replace("<head>", "<head>" + relay)
    .replace(load, loader)
    .replace(/<link rel="preload"[^>]*as="fetch"[^>]*>/g, ""),
);
