// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- Probes the host with child_process outside Effect.
/**
 * 04 · 4.10 自动选机器: capability labels for this environment — OS, GPU, toolchains —
 * so a scheduler (or an Agent choosing where to delegate) can prefer a machine with a GPU,
 * a given OS or a toolchain. Probes are cheap and cached.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeOS from "node:os";

import type { EnvironmentCapabilities, GpuInfo } from "@t3tools/pac-contracts";

import { hostArch, hostPlatform } from "../util.ts";

export type { EnvironmentCapabilities, GpuInfo };

export type Run = (file: string, args: string[]) => Promise<string | null>;

export const defaultRun: Run = (file, args) =>
  new Promise((resolve) => {
    NodeChildProcess.execFile(file, args, { timeout: 4000, maxBuffer: 1 << 20 }, (error, stdout) =>
      resolve(error ? null : String(stdout)),
    );
  });

/** Version probes: name → [command, args, how to pick the version out of the output]. */
const TOOLCHAINS: Record<string, [string, string[]]> = {
  node: ["node", ["--version"]],
  python: ["python3", ["--version"]],
  go: ["go", ["version"]],
  rust: ["rustc", ["--version"]],
  java: ["java", ["-version"]],
  docker: ["docker", ["--version"]],
  git: ["git", ["--version"]],
  cuda: ["nvcc", ["--version"]],
  claude: ["claude", ["--version"]],
  codex: ["codex", ["--version"]],
};

export const firstVersion = (text: string): string =>
  /(\d+\.\d+(?:\.\d+)?)/.exec(text)?.[1] ?? text.trim().split("\n")[0]!.slice(0, 40);

export function parseNvidiaSmi(csv: string): GpuInfo[] {
  return csv
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [name, memory] = line.split(",").map((part) => part.trim());
      const mb = Number.parseInt(memory ?? "", 10);
      return {
        vendor: "nvidia" as const,
        name: name ?? "NVIDIA GPU",
        ...(Number.isFinite(mb) ? { memoryMb: mb } : {}),
      };
    });
}

export function parseMacDisplays(json: string): GpuInfo[] {
  try {
    const items =
      (
        JSON.parse(json) as {
          SPDisplaysDataType?: { sppci_model?: string; spdisplays_vendor?: string }[];
        }
      ).SPDisplaysDataType ?? [];
    return items.map((item) => {
      const name = item.sppci_model ?? "GPU";
      const vendorText = `${item.spdisplays_vendor ?? ""} ${name}`.toLowerCase();
      const vendor: GpuInfo["vendor"] = vendorText.includes("apple")
        ? "apple"
        : vendorText.includes("amd") || vendorText.includes("radeon")
          ? "amd"
          : vendorText.includes("intel")
            ? "intel"
            : vendorText.includes("nvidia")
              ? "nvidia"
              : "other";
      return { vendor, name };
    });
  } catch {
    return [];
  }
}

export async function probeCapabilities(
  run: Run = defaultRun,
  platform: NodeJS.Platform = hostPlatform(),
): Promise<EnvironmentCapabilities> {
  const gpus: GpuInfo[] = [];
  const smi = await run("nvidia-smi", [
    "--query-gpu=name,memory.total",
    "--format=csv,noheader,nounits",
  ]);
  if (smi) gpus.push(...parseNvidiaSmi(smi));
  if (gpus.length === 0 && platform === "darwin") {
    const displays = await run("system_profiler", ["SPDisplaysDataType", "-json"]);
    if (displays) gpus.push(...parseMacDisplays(displays));
  }
  const toolchains: Record<string, string> = {};
  await Promise.all(
    Object.entries(TOOLCHAINS).map(async ([name, [file, args]]) => {
      const out = await run(file, args);
      if (out !== null) toolchains[name] = firstVersion(out);
    }),
  );
  const os = { platform, release: NodeOS.release(), arch: hostArch() };
  const labels = [
    `os:${platform}`,
    `arch:${hostArch()}`,
    ...(gpus.length > 0 ? ["gpu", ...new Set(gpus.map((gpu) => `gpu:${gpu.vendor}`))] : []),
    ...Object.keys(toolchains).map((name) => `tool:${name}`),
  ];
  return {
    os,
    cpus: NodeOS.cpus().length,
    memoryMb: Math.round(NodeOS.totalmem() / 1024 / 1024),
    gpus,
    toolchains,
    labels,
    probedAt: new Date().toISOString(),
  };
}

/** True when `caps` carries every label in `required` (e.g. ["gpu:nvidia", "tool:cuda"]). */
export const satisfies = (
  caps: Pick<EnvironmentCapabilities, "labels">,
  required: readonly string[],
) => required.every((label) => caps.labels.includes(label));
