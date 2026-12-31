// Both ACO and PAC App can consume a prebuilt UI without installing workspace packages.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

// Match the analytics sender and its SDK. The PostHog connector, icon and translations are valid.
const telemetry =
  /\bi\.posthog\.com\b|\bposthog-js\b|\bposthog\.init\b|\bphc_[\w-]{16,}|\bapp_(?:first_open|opened|snapshot|active|load)\b/i;

export function checkBotUi(directory) {
  const index = NodeFS.readFileSync(NodePath.join(directory, "index.html"), "utf8");
  const entry = index.match(/<script\b[^>]*\bsrc=["']\.\/(assets\/[\w.-]+\.js)["']/i)?.[1];
  if (!entry || !NodeFS.statSync(NodePath.join(directory, entry)).isFile()) {
    throw new Error("Missing BOTS entry script");
  }
  for (const file of NodeFS.readdirSync(directory, { recursive: true, withFileTypes: true })) {
    const path = NodePath.join(file.parentPath, file.name);
    if (file.isSymbolicLink()) throw new Error("Unexpected link in BOTS UI: " + path);
    if (!file.isFile() || !/\.(?:[cm]?js|html?)$/i.test(file.name)) continue;
    if (telemetry.test(NodeFS.readFileSync(path, "utf8"))) {
      throw new Error("Unexpected upstream analytics in BOTS UI: " + path);
    }
  }
}

if (import.meta.main) checkBotUi(process.argv[2]);
