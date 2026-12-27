import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import pkg from "./package.json" with { type: "json" };

const name = pkg.productName;
const dir = join(process.cwd(), "dist", [name, process.platform, process.arch].join("-"));
const file =
  process.platform === "darwin"
    ? join(dir, name + ".app", "Contents/MacOS", name)
    : join(dir, process.platform === "win32" ? name + ".exe" : name);
if (!existsSync(file)) throw new Error("Build PAC Community first with npm run build");
const client = spawn(file, [], { stdio: "inherit" });
client.on("exit", (code) => {
  process.exitCode = code ?? 1;
});
