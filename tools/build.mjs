import { spawnSync } from "node:child_process";
import { cpSync, existsSync, readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import manifest from "../package.json" with { type: "json" };

process.chdir(fileURLToPath(new URL("../", import.meta.url)));
const env = {
  ...process.env,
  APP_VERSION: manifest.version,
  VITE_PAC_PRODUCT: "1",
  VITE_PAC_WEB: "1",
  VITE_PAC_ACO_VERSION: manifest.version,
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
// A transitive import can silently reintroduce device mirroring into the web bundle.
const assets = "aco/server/dist/client/assets/";
for (const file of readdirSync(assets)) {
  if (file.endsWith(".js") && /\b(?:RTCPeerConnection|RTCSessionDescription|RTCIceCandidate)\b/.test(readFileSync(assets + file, "utf8"))) {
    throw new Error("Unexpected WebRTC code in " + file);
  }
}
