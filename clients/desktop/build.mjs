import { packager } from "@electron/packager";
import { copyFileSync, cpSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { resolve, join } from "node:path";
import { execFileSync } from "node:child_process";
import pkg from "./package.json" with { type: "json" };

const stage = resolve("dist/source");
rmSync(stage, { recursive: true, force: true });
mkdirSync(stage + "/art", { recursive: true });
cpSync("src", stage + "/src", { recursive: true });
for (const file of ["LICENSE", "THIRD_PARTY_NOTICES.md"])
  copyFileSync("../../" + file, stage + "/" + file);
for (const mode of ["day", "night"]) {
  copyFileSync(
    "../web/src/pac/desktop/cloudscape-" + mode + ".webp",
    stage + "/art/" + mode + ".webp",
  );
}
const png = readFileSync("../web/public/pac-icons/icon-512x512.png");
writeFileSync(stage + "/art/pac.png", png);
const { name, version, main, productName } = pkg;
writeFileSync(stage + "/package.json", JSON.stringify({ name, productName, main, version }));
if (process.argv.includes("--stage")) process.exit(0);

// ICNS ic09 stores a 512px PNG with big-endian container and entry lengths.
const header = Buffer.alloc(16);
header.write("icns");
header.writeUInt32BE(png.length + 16, 4);
header.write("ic09", 8);
header.writeUInt32BE(png.length + 8, 12);
writeFileSync("dist/pac.icns", Buffer.concat([header, png]));

const apps = await packager({
  dir: stage,
  out: resolve("dist"),
  name: productName,
  executableName: productName,
  appBundleId: "computer.pac.community",
  appCategoryType: "public.app-category.developer-tools",
  icon: process.platform === "darwin" ? resolve("dist/pac.icns") : undefined,
  electronVersion: pkg.devDependencies.electron,
  // Use the same verified download and cache as the locked Electron installer.
  download: {
    cacheRoot: process.env.electron_config_cache,
    checksums: JSON.parse(readFileSync("node_modules/electron/checksums.json", "utf8")),
  },
  overwrite: true,
  prune: false,
  asar: true,
});
if (process.platform === "darwin") {
  // Changing the bundle identifier and icon invalidates the original bundle seal.
  // Re-seal this local build without looking up a signing identity or contacting Apple.
  const bundle = join(apps[0], productName + ".app");
  execFileSync(
    "/usr/bin/codesign",
    ["--force", "--deep", "--sign", "-", "--timestamp=none", bundle],
    { stdio: "inherit" },
  );
  execFileSync("/usr/bin/codesign", ["--verify", "--deep", bundle], { stdio: "inherit" });
}
console.log("Built", ...apps);
