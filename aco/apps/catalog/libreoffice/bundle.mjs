// Keep the exact fonts, CSS, icon, codecs and gamepad DB from the packaged app.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const target = "usr/share/selkies/selkies-dashboard";
const dest = join("result", target);
const old = join("original", target);
const dist = "addons/selkies-dashboard/dist";
const files = readdirSync(join(dist, "assets")).filter((f) => f.endsWith(".js"));
const one = (s, pattern) => {
  const matches = s.match(pattern);
  assert.equal(matches?.length, 1);
  return matches[0];
};
const page = readFileSync(join(old, "index.html"), "utf8");
const entry = one(files.join("\n"), /^index-[\w-]+\.js$/gm);
const previous = one(page, /assets\/index-[\w-]+\.js/g);
const core = readFileSync(join(dist, "selkies-core.js"));
const id = createHash("sha256").update(core).digest("hex").slice(0, 16);
const coreFile = "selkies-core-" + id + ".js";
const changed = page
  .replace(previous, "assets/" + entry)
  .replace(one(page, /src="selkies-core\.js"/g), 'src="' + coreFile + '"');
mkdirSync(join(dest, "assets"), { recursive: true });
for (const file of files) {
  if (file !== entry) assert.ok(page.includes("assets/" + file), file);
  copyFileSync(join(dist, "assets", file), join(dest, "assets", file));
}
writeFileSync(join(dest, coreFile), core);
writeFileSync(join(dest, "index.html"), changed);
