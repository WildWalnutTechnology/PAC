import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";

const directory = new URL("../public/engine/fonts/", import.meta.url);
const base = "https://cdn.jsdelivr.net/npm/@expo-google-fonts/noto-sans-sc@0.4.4/";
await mkdir(directory, { recursive: true });
for (const [name, path, digest, local] of [
  [
    "NotoSansSC-Regular.ttf",
    "400Regular/NotoSansSC_400Regular.ttf",
    "d45f67f0a7c0ca3f256950777ce6a61cc7ce5f9696d02900cbbaac25f8aa7d16",
    process.env.PAC_SLIDES_FONT,
  ],
  [
    "OFL.txt",
    "LICENSE_FONT",
    "1c05c68c34f9708415aada51f17e1b0092d2cea709bf4a94cd38114f9e73d7d9",
    process.env.PAC_SLIDES_FONT_LICENSE,
  ],
]) {
  const target = new URL(name, directory);
  const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
  const cached = await readFile(target).catch(() => null);
  if (cached && sha(cached) === digest) continue;
  const bytes = local
    ? await readFile(local)
    : await fetch(base + path, { signal: AbortSignal.timeout(120000) }).then(async (res) => {
        if (!res.ok) throw new Error(`Font download returned HTTP ${res.status}`);
        return Buffer.from(await res.arrayBuffer());
      });
  if (sha(bytes) !== digest) throw new Error(`Font checksum mismatch: ${name}`);
  await writeFile(target, bytes);
}
