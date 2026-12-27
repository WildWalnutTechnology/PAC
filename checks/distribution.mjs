import assert from "node:assert/strict";
import { existsSync, readFileSync, realpathSync, readdirSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const root = realpathSync(fileURLToPath(new URL("../", import.meta.url)));
const read = name => readFileSync(join(root, name), "utf8");

test("public instructions and third-party notices link to shipped files", () => {
  for (const file of ["README.md", "README.zh-CN.md", "README.en.md", "docs/operations.md", "docs/ubuntu.md",
    "docs/showcase/README.md", "clients/desktop/README.md", "aco/apps/README.md",
    "THIRD_PARTY_NOTICES.md", "shared/pac-analytics/README.md"]) {
    const refs = [...read(file).matchAll(/(?:\]\(|(?:href|src|srcset)=")([^)"\s]+)/g)];
    for (const [, href] of refs) {
      if (/^(?:https?:|mailto:|#)/.test(href)) continue;
      const target = resolve(root, dirname(file), href.split("#")[0]);
      assert.ok(existsSync(target) && realpathSync(target).startsWith(root + sep), file + " → " + href);
    }
  }
});

test("the repository opens in English and links back from the Chinese guide", () => {
  assert.ok(read("README.md").includes("## Deploy"));
  assert.ok(read("README.md").includes('href="README.zh-CN.md">简体中文</a>'));
  assert.ok(read("README.zh-CN.md").includes("## 开始部署"));
  assert.ok(read("README.zh-CN.md").includes('href="README.md">English</a>'));
});

test("both README tours have full-sized JPEGs in the offline gallery", () => {
  for (const [doc, language] of [["README.md", "en"], ["README.zh-CN.md", "zh"]]) {
    const images = [...read(doc).matchAll(/!\[[^\]]+\]\(([^)]+)\)/g)].map(m => m[1]);
    assert.equal(images.length, 6);
    for (const panel of ["hero", "ade", "plan", "data", "drive", "connect"]) {
      const name = "pac-" + panel + "-" + language + ".jpg";
      assert.ok(images.some(src => src.endsWith("/" + name)), name);
      const bytes = readFileSync(join(root, "docs/showcase", name));
      assert.equal(bytes.readUInt16BE(0), 0xffd8, name);
      assert.equal(bytes.readUInt16BE(bytes.length - 2), 0xffd9, name);
      const frame = bytes.indexOf(Buffer.from([0xff, 0xc0]));
      assert.ok(frame > 0 && bytes.readUInt16BE(frame + 5) >= 1400 &&
        bytes.readUInt16BE(frame + 7) >= 1400 && bytes.length < 1024 * 1024, name);
    }
  }
});

test("the local app catalog uses source builds and local names", () => {
  const catalog = readdirSync(join(root, "aco/apps")).filter(dir =>
    existsSync(join(root, "aco/apps", dir, "pac-app.json")));
  assert.deepEqual(catalog.sort(), ["board", "calendar", "docs", "sheets"]);
  for (const dir of catalog) {
    const manifest = JSON.parse(read("aco/apps/" + dir + "/pac-app.json"));
    assert.match(manifest.runtime.image, /^localhost\/pac-community\/[a-z-]+:[0-9.]+$/);
    assert.ok(existsSync(join(root, "aco/apps", dir, "Dockerfile")));
  }
});

test("the distribution excludes managed infrastructure, updater and payment paths", () => {
  for (const path of ["platform", "aco/image", "clients/desktop/src/pac", "shared/pac-node",
    ".github/workflows", "aco/runtime/src/apps/publishedCatalog.ts",
    "aco/runtime/src/apps/downloadImage.ts", "clients/packages/pac-account"]) {
    assert.equal(existsSync(join(root, path)), false, path);
  }
  for (const file of ["tools/build.mjs", "tools/start.mjs", "aco/runtime/src/apps/docker.ts",
    "aco/runtime/src/ingress/module.ts", "clients/web/src/pac/web/WebGate.tsx"]) {
    assert.doesNotMatch(read(file), /https?:\/\/(?:[a-z0-9.-]+\.)?pac\.computer\b|checkout\.stripe\.com/i);
  }
});
