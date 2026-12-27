// oxlint-disable effecttsgo/node-builtin-import -- Desktop launchers resolve Linux command paths outside Effect.
import * as NodePath from "node:path";

const chromeNames = new Set([
  "chrome",
  "google-chrome",
  "google-chrome-stable",
  "chromium",
  "chromium-browser",
]);

export function browserProgram(program: string): "browser" | "chrome" | undefined {
  const name = NodePath.basename(program).toLowerCase();
  if (name === "browser" || name === "pac-open-url") return "browser";
  return chromeNames.has(name) ? "chrome" : undefined;
}
