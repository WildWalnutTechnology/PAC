import { spawnSync } from "node:child_process";
import { cpSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { verifyWebAssets } from "./verify-web-assets.mjs";
import manifest from "../package.json" with { type: "json" };

process.chdir(fileURLToPath(new URL("../", import.meta.url)));
const env = {
  ...process.env,
  APP_VERSION: manifest.version,
  T3CODE_WEB_SOURCEMAP: process.env.T3CODE_WEB_SOURCEMAP ?? "0",
  VITE_PAC_PRODUCT: "1",
  VITE_PAC_WEB: "1",
  VITE_PAC_COMMUNITY: "1",
  VITE_PAC_ACO_VERSION: manifest.acoVersion,
  VITE_HTTP_URL: "",
  VITE_WS_URL: "",
  T3CODE_PACK_EXE: "",
  T3CODE_TELEMETRY_CHANNEL: "dev",
};
for (const [dir, task] of [["clients/web", "build"], ["aco/server", "build:bundle"]]) {
  const child = spawnSync(process.execPath, ["--run", task], { cwd: dir, env, stdio: "inherit" });
  if (child.error) throw child.error;
  if (child.status !== 0) process.exit(child.status ?? 1);
}
cpSync("clients/web/dist", "aco/server/dist/client", { recursive: true });
for (const file of ["bin.mjs", "client/index.html"]) {
  if (!existsSync("aco/server/dist/" + file)) throw new Error("Missing build output " + file);
}
verifyWebAssets("aco/server/dist/client/assets");
