// oxlint-disable effecttsgo/node-builtin-import -- Runs the host Android SDK outside Effect.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { CLOUD_SIMULATOR_NAME, type CloudSimulatorStatus } from "@t3tools/pac-contracts";

import { parseMeminfo } from "../system/memory.ts";
import { hostArch, hostPlatform, PacHttpError } from "../util.ts";
import type { CloudSimulatorHost } from "./module.ts";

const fs = NodeFS.promises;
const GIB = 1024 ** 3;
// Android 17 phone AVDs require 4 GiB. Leave 2 GiB for the host and emulator overhead.
const GUEST_MEMORY_MIB = 4096;
const REQUIRED_MEMORY = 6 * GIB;
const REQUIRED_DISK = 16 * GIB;
const IMAGE = "system-images;android-37.2;google_apis_playstore_ps16k;x86_64";
const TOOLS_URL =
  "https://dl.google.com/android/repository/commandlinetools-linux-15859902_latest.zip";
const TOOLS_SHA256 = "4e4c464f145a7512b57d088ac6c278c03c9eea610886b35a5e0804e74eedf583";
const SHORT_TIMEOUT = 10_000;

function run(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  options: { signal?: AbortSignal; timeout?: number; input?: string } = {},
): Promise<string> {
  return new Promise((resolveOutput, reject) => {
    const child = NodeChildProcess.execFile(
      command,
      args,
      {
        env,
        signal: options.signal,
        timeout: options.timeout ?? SHORT_TIMEOUT,
        killSignal: "SIGKILL",
        maxBuffer: 4 * 1024 ** 2,
      },
      (error, stdout, stderr) =>
        error
          ? reject(new Error(command + " failed: " + (stderr.trim() || error.message).slice(-800)))
          : resolveOutput(stdout + stderr),
    );
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(options.input);
  });
}

const readableText = (path: string) => fs.readFile(path, "utf8").catch(() => null);
const pathExists = (path: string) =>
  fs.lstat(path).then(
    () => true,
    () => false,
  );
const accessible = (path: string, mode: number) =>
  fs.access(path, mode).then(
    () => true,
    () => false,
  );

async function diskAvailable(path: string): Promise<number | null> {
  try {
    const { bavail, bsize } = await fs.statfs(path);
    return bavail * bsize;
  } catch (error) {
    const parent = NodePath.dirname(path);
    return (error as NodeJS.ErrnoException).code === "ENOENT" && parent !== path
      ? diskAvailable(parent)
      : null;
  }
}

async function kvmAvailable(): Promise<boolean> {
  try {
    const kvm = await fs.open("/dev/kvm", "r+");
    try {
      return (await kvm.stat()).isCharacterDevice();
    } finally {
      await kvm.close();
    }
  } catch {
    return false;
  }
}

async function isRunning(): Promise<boolean> {
  const pids = await fs.readdir("/proc");
  for (const pid of pids) {
    if (!/^\d+$/.test(pid)) continue;
    const command = await readableText(NodePath.join("/proc", pid, "cmdline"));
    if (!command) continue;
    const [executable, ...args] = command.split("\0");
    if (!/(?:^|\/)(?:emulator|qemu-system-[^/]+)$/.test(executable ?? "")) continue;
    if (
      args.includes("@" + CLOUD_SIMULATOR_NAME) ||
      args.some((arg, index) => arg === "-avd" && args[index + 1] === CLOUD_SIMULATOR_NAME)
    ) {
      return true;
    }
  }
  return false;
}

export function cloudSimulatorHost(fallbackHome: string): CloudSimulatorHost {
  const home = process.env.HOME || fallbackHome;
  const configuredSdk = process.env.ANDROID_HOME?.trim() || process.env.ANDROID_SDK_ROOT?.trim();
  const sdk = configuredSdk || NodePath.join(home, "Android", "Sdk");
  const otherSdk = NodePath.join(home, "Library", "Android", "sdk");
  const configuredAvds = process.env.ANDROID_AVD_HOME?.trim();
  const emulatorHome = process.env.ANDROID_EMULATOR_HOME?.trim();
  const avds =
    configuredAvds ||
    NodePath.join(
      process.env.ANDROID_USER_HOME?.trim() ||
        NodePath.join(process.env.ANDROID_SDK_HOME?.trim() || home, ".android"),
      "avd",
    );
  const managed = NodePath.join(avds, ".pac-cloud-android");
  const device = NodePath.join(managed, CLOUD_SIMULATOR_NAME + ".avd");
  const entry = NodePath.join(avds, CLOUD_SIMULATOR_NAME + ".ini");
  const tools = NodePath.join(sdk, "cmdline-tools", "latest");
  const sdkmanager = NodePath.join(tools, "bin", "sdkmanager");
  const avdmanager = NodePath.join(tools, "bin", "avdmanager");
  const emulator = NodePath.join(sdk, "emulator", "emulator");
  const config = NodePath.join(device, "config.ini");
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: home,
    ANDROID_HOME: sdk,
    ANDROID_SDK_ROOT: sdk,
  };
  const java = process.env.JAVA_HOME ? NodePath.join(process.env.JAVA_HOME, "bin", "java") : "java";

  const sdkToolsAvailable = async () =>
    (
      await Promise.all(
        [sdkmanager, avdmanager].map((file) => accessible(file, NodeFS.constants.X_OK)),
      )
    ).every(Boolean);

  const ownsEntry = async () => {
    const text = await readableText(entry);
    return text !== null && text.split(/\r?\n/).includes("path=" + device);
  };

  const check = async (): Promise<CloudSimulatorStatus> => {
    const result: CloudSimulatorStatus = {
      state: "unsupported",
      availableMemoryBytes: null,
      requiredMemoryBytes: REQUIRED_MEMORY,
      availableDiskBytes: null,
      requiredDiskBytes: REQUIRED_DISK,
    };
    if (hostPlatform() !== "linux" || hostArch() !== "x64") return result;

    const [meminfo, sdkDisk, avdDisk] = await Promise.all([
      readableText("/proc/meminfo"),
      diskAvailable(sdk),
      diskAvailable(avds),
    ]);
    result.availableMemoryBytes = parseMeminfo(meminfo ?? "").MemAvailable ?? null;
    result.availableDiskBytes =
      sdkDisk === null || avdDisk === null ? null : Math.min(sdkDisk, avdDisk);
    const withState = (state: CloudSimulatorStatus["state"]) => ({ ...result, state });

    if (await ownsEntry()) return withState("installed");
    if (
      !NodePath.isAbsolute(sdk) ||
      !NodePath.isAbsolute(avds) ||
      (emulatorHome &&
        !configuredAvds &&
        NodePath.resolve(emulatorHome, "avd") !== NodePath.resolve(avds)) ||
      (process.env.ANDROID_HOME &&
        process.env.ANDROID_SDK_ROOT &&
        NodePath.resolve(process.env.ANDROID_HOME) !==
          NodePath.resolve(process.env.ANDROID_SDK_ROOT)) ||
      (await pathExists(entry)) ||
      ((await pathExists(tools)) && !(await sdkToolsAvailable())) ||
      (!configuredSdk &&
        ((await pathExists(NodePath.join(otherSdk, "platform-tools", "adb"))) ||
          (await pathExists(NodePath.join(otherSdk, "emulator", "emulator")))))
    ) {
      return withState("device-conflict");
    }
    if (result.availableMemoryBytes === null || result.availableDiskBytes === null) {
      return withState("resources-unavailable");
    }
    if (result.availableMemoryBytes < REQUIRED_MEMORY) return withState("insufficient-memory");
    if (result.availableDiskBytes < REQUIRED_DISK) return withState("insufficient-storage");
    if (!(await kvmAvailable())) return withState("no-kvm");

    const [version, ffmpeg] = await Promise.all([
      run(java, ["-version"], env).catch(() => ""),
      run("ffmpeg", ["-hide_banner", "-encoders"], env).catch(() => ""),
    ]);
    const major = /version "(\d+)/.exec(version)?.[1];
    if (!major || Number(major) < 17) return withState("missing-java");

    const paths = (env.PATH ?? "/usr/local/bin:/usr/bin:/bin")
      .split(":")
      .filter(NodePath.isAbsolute);
    for (const name of ["curl", "unzip"]) {
      const installed = await Promise.all(
        paths.map((path) => accessible(NodePath.join(path, name), NodeFS.constants.X_OK)),
      );
      if (!installed.some(Boolean)) return withState("missing-tools");
    }
    if (!/\blibx264\b/.test(ffmpeg)) return withState("missing-tools");
    return withState("ready");
  };

  const installTools = async (signal: AbortSignal) => {
    if (await sdkToolsAvailable()) return;
    await fs.mkdir(NodePath.dirname(tools), { recursive: true });
    const work = await fs.mkdtemp(NodePath.join(NodePath.dirname(tools), ".pac-tools-"));
    try {
      const archive = NodePath.join(work, "tools.zip");
      await run(
        "curl",
        [
          "--fail",
          "--silent",
          "--show-error",
          "--location",
          "--proto",
          "=https",
          "--output",
          archive,
          TOOLS_URL,
        ],
        env,
        { signal, timeout: 5 * 60_000 },
      );
      const hash = NodeCrypto.createHash("sha256");
      for await (const chunk of NodeFS.createReadStream(archive, { signal })) hash.update(chunk);
      if (hash.digest("hex") !== TOOLS_SHA256)
        throw new Error("Android SDK tools checksum mismatch.");
      await run("unzip", ["-q", archive, "-d", work], env, { signal, timeout: 60_000 });
      await fs.rename(NodePath.join(work, "cmdline-tools"), tools);
    } finally {
      await fs.rm(work, { recursive: true, force: true });
    }
  };

  return {
    check,
    async install(signal) {
      await installTools(signal);
      await run(sdkmanager, ["--sdk_root=" + sdk, "platform-tools", "emulator", IMAGE], env, {
        signal,
        timeout: 20 * 60_000,
        input: "y\n".repeat(64),
      });
      const acceleration = await run(emulator, ["-accel-check"], env, { signal });
      if (!/^0\r?$/m.test(acceleration)) throw new Error("KVM acceleration is unavailable.");

      await fs.mkdir(managed, { recursive: true, mode: 0o700 });
      await fs.rm(device, { recursive: true, force: true });
      const staging = await fs.mkdtemp(NodePath.join(managed, ".avd-"));
      try {
        await run(
          avdmanager,
          [
            "create",
            "avd",
            "--name",
            CLOUD_SIMULATOR_NAME,
            "--package",
            IMAGE,
            "--device",
            "pixel_6",
            "--path",
            device,
          ],
          { ...env, ANDROID_AVD_HOME: staging },
          { signal, timeout: 60_000, input: "no\n" },
        );
        const settings = await fs.readFile(config, "utf8");
        const overrides = [
          "hw.ramSize=" + GUEST_MEMORY_MIB,
          "hw.gpu.enabled=yes",
          "hw.gpu.mode=software",
        ];
        const keys = new Set(overrides.map((line) => line.split("=")[0]));
        const lines = settings
          .trimEnd()
          .split(/\r?\n/)
          .filter((line) => !keys.has(line.split("=")[0]));
        await fs.writeFile(config, [...lines, ...overrides, ""].join("\n"));
        signal.throwIfAborted();

        // Publish the registry entry only after the image and config are complete.
        const stagedEntry = NodePath.join(staging, CLOUD_SIMULATOR_NAME + ".ini");
        await fs.link(stagedEntry, entry);
      } catch (error) {
        await fs.rm(device, { recursive: true, force: true });
        throw error;
      } finally {
        await fs.rm(staging, { recursive: true, force: true });
      }
    },
    async remove() {
      if (!(await ownsEntry())) return;
      const staging = await fs.mkdtemp(NodePath.join(avds, ".pac-remove-"));
      const stagedEntry = NodePath.join(staging, CLOUD_SIMULATOR_NAME + ".ini");
      try {
        await fs.rename(entry, stagedEntry);
        try {
          if (await isRunning()) {
            throw new PacHttpError(
              409,
              "simulator_running",
              "Shut down the simulator in the Devices panel before removing it.",
            );
          }
          await fs.rm(device, { recursive: true, force: true });
        } catch (error) {
          await fs.link(stagedEntry, entry);
          throw error;
        }
      } finally {
        await fs.rm(staging, { recursive: true, force: true });
      }
    },
  };
}
