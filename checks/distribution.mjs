import assert from "node:assert/strict";
import { existsSync, readFileSync, realpathSync, readdirSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const root = realpathSync(fileURLToPath(new URL("../", import.meta.url)));
const read = name => readFileSync(join(root, name), "utf8");

test("public instructions and third-party notices link to shipped files", () => {
  for (const file of ["README.md", "README.zh-CN.md", "README.en.md", "docs/operations.md", "docs/self-hosting.md", "docs/ubuntu.md",
    "docs/showcase/README.md", "clients/desktop/README.md", "clients/native/README.md", "aco/apps/README.md",
    "THIRD_PARTY_NOTICES.md", "shared/pac-analytics/README.md"]) {
    const refs = [...read(file).matchAll(/(?:\]\(|(?:href|src|srcset)=")([^)"\s]+)/g)];
    for (const [, href] of refs) {
      if (/^(?:https?:|mailto:)/.test(href)) continue;
      const [link, anchor] = href.split("#");
      const target = link ? resolve(root, dirname(file), link) : join(root, file);
      assert.ok(existsSync(target) && realpathSync(target).startsWith(root + sep), file + " → " + href);
      if (anchor && target.endsWith(".md")) {
        const headings = [...readFileSync(target, "utf8").matchAll(/^#{1,6} (.+)$/gm)];
        const ids = headings.map(([, h]) => h.toLowerCase().replace(/[^\p{L}\p{N}\p{M} _-]/gu, "").replaceAll(" ", "-"));
        assert.ok(ids.includes(anchor), file + " → " + href);
      }
    }
  }
});

test("the repository opens in English and links back from the Chinese guide", () => {
  assert.ok(read("README.md").includes("## Deploy"));
  assert.ok(read("README.md").includes("[简体中文](README.zh-CN.md)"));
  assert.ok(read("README.zh-CN.md").includes("## 开始部署"));
  assert.ok(read("README.zh-CN.md").includes("[English](README.md)"));
});

test("both README tours have full-sized JPEGs in the offline gallery", () => {
  for (const [doc, language] of [["README.md", "en"], ["README.zh-CN.md", "zh"]]) {
    const images = [...read(doc).matchAll(/(?:!\[[^\]]+\]\(|src=")([^)"\s]+\.jpg)/g)].map(m => m[1]);
    for (const subject of ["bots", "ppt"]) {
      for (const mode of ["light", "dark"]) {
        const name = ["pac", subject, mode, language].join("-") + ".webp";
        assert.ok(read(doc).includes("docs/showcase/" + name));
        const data = readFileSync(join(root, "docs/showcase", name));
        assert.equal(data.toString("ascii", 8, 12), "WEBP");
      }
    }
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
  assert.deepEqual(catalog.sort(), ["art", "board", "calendar", "docs", "everything", "paper", "sheets", "slides", "vlc"]);
  for (const dir of catalog) {
    const manifest = JSON.parse(read("aco/apps/" + dir + "/pac-app.json"));
    assert.match(manifest.runtime.image, /^localhost\/pac-community\/[a-z-]+:[0-9.]+$/);
    assert.ok(existsSync(join(root, "aco/apps", dir, "Dockerfile")));
  }
});

test("the desktop and ACO source tree excludes platform infrastructure and private clients", () => {
  for (const path of ["platform", "clients/ios", "clients/ipad", "clients/mobile", "clients/mobile-nitro",
    "clients/web/src/pac/settings/iphonePreferences.css", "clients/web/src/pac/shell/pacPhone.css",
    "clients/web/src/pac/desktop/systemPhone.css", "clients/web/src/pac/desktop/systemPhoneHardware.css",
    "clients/openmausbot/PacPhoneActivity.tsx", "shared/pac-node/cmd/pac-net-ios",
    "shared/pac-node/internal/mobile", ".github/workflows", ".env", "infra"]) {
    assert.equal(existsSync(join(root, path)), false, path);
  }
  for (const path of ["clients/native/src", "clients/desktop/src/connection.cjs",
    "t3/native/apple-speech/AppleSpeech.swift", "t3/native/browser-secret/main.c",
    "t3/assets/pac/pac-macos-1024.png", "t3/assets/pac/pac-windows.ico",
    "t3/assets/pac/pac-universal-1024.png", "checks/integration/aco.mjs",
    "clients/web/src/pac", "aco/runtime/src/mail/module.ts", "aco/image/self-host/build.py",
    "aco/release/openmausbot/stage.sh", "shared/pac-node/go.mod", "tools/build-bots.sh"]) {
    assert.ok(existsSync(join(root, path)), path);
  }
  for (const file of ["tools/build.mjs", "tools/start.mjs", "aco/runtime/src/apps/docker.ts",
    "aco/runtime/src/ingress/module.ts", "clients/web/src/pac/web/WebGate.tsx"]) {
    assert.doesNotMatch(read(file), /https?:\/\/(?:[a-z0-9.-]+\.)?pac\.computer\b|checkout\.stripe\.com/i);
  }
});

test("the native desktop tools find their source inputs", async () => {
  const { desktopBuildVersion, isPacDesktopBuild } = await import("../clients/scripts/desktop-product.ts");
  if (isPacDesktopBuild()) {
    assert.equal(desktopBuildVersion(root), read("clients/scripts/desktop-version").trim());
  }
  const icons = read("clients/scripts/export-pac-icons.mjs");
  assert.ok(icons.includes("../native/package.json"));
  assert.doesNotMatch(icons, /"clients", "(?:ios|ipad|mobile)"/);
  assert.ok(existsSync(join(root, "clients/native/resources/mac-locales")));
});

test("both install guides cover the product, prerequisites, private pairing and service limits", () => {
  for (const file of ["README.md", "README.zh-CN.md"]) {
    const doc = read(file);
    for (const term of ["Claude Code", "PAC BOT", "PAC ADE", "PAC Design", "PAC Art", "PAC Docs", "PAC Sheet",
      "PAC PPT", "pac_mail_status", "https://www.pac.computer/computers/new", "8 GB", "root",
      "pnpm install --frozen-lockfile", "pnpm build", "npm ci", "npm run build",
      "ssh -NT", "pnpm pair", "pnpm build:bots", "pnpm test:smoke", "THIRD_PARTY_NOTICES.md"]) {
      assert.ok(doc.includes(term), file + " needs " + term);
    }
    assert.match(doc, /4 (?:CPU cores|核 CPU)/);
    assert.equal(doc.match(/\bMobile\b/g)?.length, 1);
    assert.doesNotMatch(doc, /platform\/(?:site|control-plane)|clients\/(?:mobile|ios|ipad)\//);
  }
});
