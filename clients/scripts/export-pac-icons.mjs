// Renders the Pac app icons from the logo paths (Paper p-7-0, node JCE-1).
// Run from the repository root: node clients/scripts/export-pac-icons.mjs
// Use --check to compare the generated assets without modifying the checkout.
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const require = NodeModule.createRequire(import.meta.url);
const sharp =
  process.env.SHARP_PATH === undefined
    ? NodeModule.createRequire(new URL("../native/package.json", import.meta.url))("sharp")
    : require(process.env.SHARP_PATH);
const repoRoot = NodePath.resolve(
  NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
  "../..",
);

const INK = "#F2F1EC";
const BODY = "#000000";
const LOGO_PATHS = [
  "M55,446 L55,232 C55,130 140,72 232,72 C292,72 336,100 362,132",
  "M150,315 C190,345 222,357 258,357 C340,357 392,300 452,228 C512,158 560,96 620,96 C688,96 732,160 780,215 C840,282 900,371 1000,371 C1060,371 1100,346 1122,315",
  "M648,336 C700,300 740,260 780,215 C840,150 900,72 1000,72 C1056,72 1100,96 1122,124",
];
// The logo's own box: x 55..1122, y 72..446.
const LOGO = { x: 55, y: 72, width: 1067, height: 374 };

/** The mark, `width` px wide, centred in a `size` square; `stroke` is in logo units. */
function mark(size, width, stroke, offsetY = 0) {
  const scale = width / LOGO.width;
  const tx = (size - width) / 2 - LOGO.x * scale;
  const ty = (size - LOGO.height * scale) / 2 - LOGO.y * scale + offsetY;
  return `<g transform="translate(${tx} ${ty}) scale(${scale})" fill="none" stroke="${INK}" stroke-width="${stroke}" stroke-linecap="round" stroke-linejoin="round">${LOGO_PATHS.map((d) => `<path d="${d}"/>`).join("")}</g>`;
}

/** Small sizes get a heavier line. Platforms that mask their own icons use radius 0. */
function tileSvg(size, radius = size * 0.2237) {
  const small = size <= 48;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
<rect width="${size}" height="${size}" rx="${radius}" fill="${BODY}"/>
${mark(size, size * (small ? 0.74 : 0.66), small ? 92 : 46)}
</svg>`;
}

/** macOS: an 824 px body inset 100 px on a 1024 px canvas, with the system-style shadow. */
function macSvg() {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
<defs><filter id="s" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur in="SourceAlpha" stdDeviation="14"/><feOffset dy="12"/><feComponentTransfer><feFuncA type="linear" slope="0.32"/></feComponentTransfer><feMerge><feMergeNode/><feMergeNode in="SourceGraphic"/></feMerge></filter></defs>
<rect x="100" y="100" width="824" height="824" rx="185" fill="${BODY}" filter="url(#s)"/>
<rect x="101" y="101" width="822" height="822" rx="184" fill="none" stroke="#FFFFFF" stroke-opacity="0.1" stroke-width="2"/>
${mark(1024, 560, 46)}
</svg>`;
}

const png = (svg, size) => sharp(Buffer.from(svg)).resize(size, size).png().toBuffer();

/** An .ico that holds PNG images. */
function ico(images) {
  const header = Buffer.alloc(6 + 16 * images.length);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach(({ size, data }, index) => {
    const at = 6 + 16 * index;
    header.writeUInt8(size >= 256 ? 0 : size, at);
    header.writeUInt8(size >= 256 ? 0 : size, at + 1);
    header.writeUInt16LE(1, at + 4);
    header.writeUInt16LE(32, at + 6);
    header.writeUInt32LE(data.length, at + 8);
    header.writeUInt32LE(offset, at + 12);
    offset += data.length;
  });
  return Buffer.concat([header, ...images.map((image) => image.data)]);
}

const tile = async (size) => ({ size, data: await png(tileSvg(size), size) });

const assets = NodePath.join(repoRoot, "t3", "assets", "pac");
const web = NodePath.join(repoRoot, "clients", "web", "public");
const desktopIcons = NodePath.join(web, "pac-icons");
const check = process.argv.includes("--check");
if (!check) {
  NodeFS.mkdirSync(assets, { recursive: true });
  NodeFS.mkdirSync(desktopIcons, { recursive: true });
}

function emit(file, contents) {
  if (!check) {
    NodeFS.writeFileSync(file, contents);
    return;
  }
  if (!NodeFS.existsSync(file) || !NodeFS.readFileSync(file).equals(Buffer.from(contents))) {
    console.error("Outdated PAC icon: " + NodePath.relative(repoRoot, file));
    process.exitCode = 1;
  }
}

emit(
  NodePath.join(assets, "logo.svg"),
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="30 47 1117 424" fill="none" stroke="${INK}" stroke-width="42" stroke-linecap="round" stroke-linejoin="round">\n${LOGO_PATHS.map((d) => `  <path d="${d}"/>`).join("\n")}\n</svg>\n`,
);
emit(NodePath.join(assets, "pac-macos-1024.png"), await png(macSvg(), 1024));
emit(NodePath.join(assets, "pac-universal-1024.png"), (await tile(1024)).data);
emit(
  NodePath.join(assets, "pac-windows.ico"),
  ico(await Promise.all([16, 24, 32, 48, 64, 128, 256].map(tile))),
);
function emitWebIcon(name, contents) {
  emit(NodePath.join(web, name), contents);
  emit(NodePath.join(desktopIcons, name), contents);
}

emitWebIcon("favicon.ico", ico(await Promise.all([16, 32, 48].map(tile))));
for (const [name, size] of [
  ["favicon-16x16.png", 16],
  ["favicon-32x32.png", 32],
  ["apple-touch-icon.png", 180],
  ["icon-192x192.png", 192],
  ["icon-512x512.png", 512],
]) {
  emitWebIcon(name, (await tile(size)).data);
}
if (!process.exitCode)
  console.log(check ? "PAC icons are up to date." : "PAC desktop and web icons exported.");
