import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeUtil from "node:util";

// oxlint-disable-next-line t3code/no-global-process-runtime -- The native compiler targets the actual host; this script has no Effect runtime.
const hostArch = process.arch;
// oxlint-disable-next-line t3code/no-global-process-runtime -- Native compilation only runs on the actual Linux host.
const hostPlatform = process.platform;

const { values } = NodeUtil.parseArgs({
  options: { output: { type: "string" }, arch: { type: "string", default: hostArch } },
});

if (hostPlatform === "linux") {
  const machine = { x64: 62, arm64: 183 }[values.arch];
  if (machine === undefined) throw new Error(`Unsupported Linux architecture: ${values.arch}`);
  // PAC: a cross build names a compiler and pkg-config for the target; host builds are unchanged.
  const cross = values.arch !== hostArch;
  const compiler = (cross && process.env.PAC_CROSS_CC) || process.env.CC || "cc";
  const pkgConfig = (cross && process.env.PAC_CROSS_PKG_CONFIG) || "pkg-config";
  const root = NodeURL.fileURLToPath(
    new URL("../../../t3/native/browser-secret/", import.meta.url),
  );
  const source = NodePath.resolve(root, "main.c");
  const output = values.output ?? NodePath.resolve(root, "build", values.arch, "t3-browser-secret");
  const matchesArchitecture = (file) => {
    const header = NodeFS.readFileSync(file).subarray(0, 20);
    return header.toString("hex", 0, 6) === "7f454c460201" && header.readUInt16LE(18) === machine;
  };
  let current = false;
  try {
    current =
      NodeFS.statSync(output).mtimeMs >=
        Math.max(
          NodeFS.statSync(source).mtimeMs,
          NodeFS.statSync(NodeURL.fileURLToPath(import.meta.url)).mtimeMs,
        ) && matchesArchitecture(output);
  } catch {}
  if (!current) {
    let flags;
    try {
      flags = NodeChildProcess.execFileSync(pkgConfig, ["--cflags", "--libs", "libsecret-1"], {
        encoding: "utf8",
      })
        .trim()
        .split(/\s+/);
    } catch (cause) {
      throw new Error(
        "Building the Linux browser import helper requires pkg-config and libsecret development headers (Ubuntu/Debian: libsecret-1-dev).",
        { cause },
      );
    }
    NodeFS.mkdirSync(NodePath.dirname(output), { recursive: true });
    const temporary = `${output}.${process.pid}.tmp`;
    try {
      NodeChildProcess.execFileSync(
        compiler,
        ["-std=c11", "-O2", "-Wall", "-Wextra", "-Werror", source, "-o", temporary, ...flags],
        { stdio: "inherit" },
      );
      if (!matchesArchitecture(temporary))
        throw new Error(`C compiler did not produce a Linux ${values.arch} executable.`);
      NodeFS.renameSync(temporary, output);
    } finally {
      NodeFS.rmSync(temporary, { force: true });
    }
  }
}
