// npm install --prefix <tools> @meowsora/bloub@2.0.1 @meowsora/bloub-core@3.0.0
// node clients/packages/pac-mascot/export-spirits.mjs <tools>
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { spirits } from "@t3tools/pac-contracts/botAppearance";

const dir = NodePath.resolve(process.argv[2], "node_modules/@meowsora/bloub");
const read = (file) => NodeFS.readFileSync(NodePath.resolve(dir, file), "utf8");
if (JSON.parse(read("package.json")).version !== "2.0.1") throw new Error("Expected Bloub 2.0.1");
const { BotEngine, SHAPES } = await import(
  NodeURL.pathToFileURL(NodePath.resolve(dir, "dist/index.js")).href
);
const core = NodePath.resolve(dir, "../bloub-core");
if (JSON.parse(read(NodePath.join(core, "package.json"))).version !== "3.0.0")
  throw new Error("Expected Bloub Core 3.0.0");
const { SHAPES: shapesV3 } = await import(
  NodeURL.pathToFileURL(NodePath.join(core, "dist/index.js")).href
);
// Keep the six saved designs unchanged, including the retired jellyfish.
const legacy = new Set(["ghost", "cloud", "droplet", "triangle", "octopus", "jellyfish"]);
const eye = { w: 0.175, h: 0.36, open: 1 };
const neutral = { id: "neutral", gaze: { yaw: 0, pitch: 0, roll: 0 }, split: 16, eyes: [eye, eye] };
const license = read("LICENSE");
const notice = license.indexOf("MIT License\n\nCopyright");
if (notice === -1) throw new Error("Missing MIT notice for flat Bloub artwork");
const artwork = { license: license.slice(notice) };
if (read(NodePath.join(core, "LICENSE")).trim() !== artwork.license.trim())
  throw new Error("Review Bloub Core license before exporting");
for (const { id } of spirits) {
  const shape = (legacy.has(id) ? SHAPES : shapesV3).find((shape) => shape.id === id);
  // Both catalogs store clockwise radii. Match Buddy's 64 cubic segments for morphing.
  const radii = shape.radii.filter((_, i) => i % (shape.radii.length / 64) === 0);
  if (radii.length !== 64) throw new Error("Unexpected contour for " + id);
  const radius = legacy.has(id) ? 71 : Math.min(71, 75 / Math.max(...radii));
  const engine = new BotEngine(radius, "idle", radii, neutral);
  engine.setLook({ yaw: 0, pitch: 0, wander: 0, spin: 0, mix: 1, blink: 0 }, 0, 0);
  const frame = engine.sample(0);
  artwork[id] = {
    path: frame.bodyPath,
    eyes: frame.eyes.map((e) => Number(e.coefficients[4].toFixed(2))),
  };
}
NodeFS.writeFileSync(
  new URL("src/portrait/spiritArt.json", import.meta.url),
  JSON.stringify(artwork, null, 2) + "\n",
);
