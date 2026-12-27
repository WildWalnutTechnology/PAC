// oxlint-disable effecttsgo/global-date, effecttsgo/node-builtin-import -- Reads host details via node:os, node:fs and child_process outside Effect.
/**
 * GET /pac/system/details: extended host details for the 工作电脑 desktop app — per-core CPU,
 * mounted volumes, network interfaces, top processes, user/shell/timezone and hardware metadata.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import type {
  PacCpuCore,
  PacMountInfo,
  PacNetworkInterface,
  PacProcessUsage,
  PacSystemDetails,
} from "@t3tools/pac-contracts";

import { hostPlatform } from "../util.ts";
import { cpuPercent, readCpuTimes, type CpuTimes } from "./cpu.ts";
import { computerCgroup } from "./container.ts";
import { listProcesses, processControls, processScanFailed } from "./processes.ts";

const CACHE_MS = 4_000;
const TOP_PER_METRIC = 12;

const IGNORED_FS = new Set([
  "tmpfs",
  "devtmpfs",
  "overlay",
  "squashfs",
  "proc",
  "sysfs",
  "cgroup",
  "cgroup2",
  "devfs",
  "autofs",
  "udev",
  "none",
  "efivarfs",
  "tracefs",
  "debugfs",
  "pstore",
  "mqueue",
  "hugetlbfs",
  "fusectl",
  "securityfs",
  "configfs",
  "binfmt_misc",
  "ramfs",
  "nsfs",
]);

const IGNORED_MOUNT_PREFIXES = [
  "/dev",
  "/proc",
  "/sys",
  "/run",
  "/snap/",
  "/System/Volumes/VM",
  "/System/Volumes/Preboot",
  "/System/Volumes/Update",
  "/System/Volumes/xarts",
  "/System/Volumes/iSCPreboot",
  "/System/Volumes/Hardware",
  "/System/Volumes/FieldService",
];

const GENERIC_MODELS = new Set([
  "to be filled by o.e.m.",
  "default string",
  "not specified",
  "system product name",
  "none",
]);

const run = (command: string, args: string[], timeout: number) =>
  new Promise<string | undefined>((resolve) => {
    NodeChildProcess.execFile(
      command,
      args,
      { env: { ...process.env, LC_ALL: "C" }, timeout, maxBuffer: 4 << 20 },
      (error, stdout) => resolve(error ? undefined : stdout),
    );
  });

const readText = (path: string) => NodeFS.promises.readFile(path, "utf8").catch(() => undefined);

const percentOf = (used: number, total: number) =>
  total > 0 ? Math.round((used / total) * 1000) / 10 : 0;

/** Parses POSIX `df -kP` output, skipping virtual filesystems and macOS helper volumes. */
export function parseDfOutput(text: string): PacMountInfo[] {
  const out: PacMountInfo[] = [];
  const seenMounts = new Set<string>();
  const lines = text.split("\n");
  for (let index = 1; index < lines.length; index += 1) {
    const line = lines[index]?.trim();
    if (!line) continue;
    const match = /^(\S+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)%\s+(.+)$/.exec(line);
    if (!match) continue;
    const filesystem = match[1]!;
    const totalKb = Number(match[2]);
    const usedKb = Number(match[3]);
    const availableKb = Number(match[4]);
    const mount = match[6]!.trim();
    if (
      !Number.isFinite(totalKb) ||
      totalKb <= 0 ||
      IGNORED_FS.has(filesystem.toLowerCase()) ||
      filesystem.startsWith("map ") ||
      IGNORED_MOUNT_PREFIXES.some((prefix) => mount === prefix || mount.startsWith(`${prefix}/`)) ||
      seenMounts.has(mount)
    ) {
      continue;
    }
    seenMounts.add(mount);
    const totalBytes = totalKb * 1024;
    const usedBytes = Math.max(0, usedKb * 1024);
    const availableBytes = Math.max(0, availableKb * 1024);
    out.push({
      filesystem,
      mount,
      totalBytes,
      usedBytes,
      availableBytes,
      percent: percentOf(usedBytes, totalBytes),
    });
  }
  return out;
}

/** Parses `ps -axo pid=,pcpu=,pmem=,rss=,comm=`, returning total process count and top CPU/RAM rows. */
export function parsePsProcesses(text: string): { top: PacProcessUsage[]; total: number } {
  const all: PacProcessUsage[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const match = /^(\d+)\s+([\d.]+)\s+([\d.]+)\s+(\d+)\s+(.+)$/.exec(line);
    if (!match) continue;
    const pid = Number(match[1]);
    const cpuPercentValue = Number(match[2]);
    const memoryPercent = Number(match[3]);
    const rssKb = Number(match[4]);
    const comm = match[5]!.trim();
    if (!Number.isFinite(pid) || !comm) continue;
    all.push({
      pid,
      name: NodePath.basename(comm),
      cpuPercent: Number.isFinite(cpuPercentValue) ? Math.round(cpuPercentValue * 10) / 10 : 0,
      memoryPercent: Number.isFinite(memoryPercent) ? Math.round(memoryPercent * 10) / 10 : 0,
      rssBytes: Number.isFinite(rssKb) ? rssKb * 1024 : 0,
    });
  }
  const picked = new Map<number, PacProcessUsage>();
  for (const row of all
    .toSorted((a, b) => b.cpuPercent - a.cpuPercent || b.rssBytes - a.rssBytes)
    .slice(0, TOP_PER_METRIC)) {
    picked.set(row.pid, row);
  }
  for (const row of all
    .toSorted((a, b) => b.rssBytes - a.rssBytes || b.cpuPercent - a.cpuPercent)
    .slice(0, TOP_PER_METRIC)) {
    picked.set(row.pid, row);
  }
  return { top: [...picked.values()], total: all.length };
}

/** Extracts non-internal network interfaces, IPv4 before IPv6, skipping IPv6 link-local rows. */
export function collectNetworkInterfaces(
  interfaces: NodeJS.Dict<NodeOS.NetworkInterfaceInfo[]>,
): PacNetworkInterface[] {
  const out: PacNetworkInterface[] = [];
  for (const [name, entries] of Object.entries(interfaces)) {
    if (!entries) continue;
    for (const entry of entries) {
      if (entry.internal) continue;
      if (entry.family !== "IPv4" && entry.family !== "IPv6") continue;
      if (entry.family === "IPv6" && entry.address.toLowerCase().startsWith("fe80:")) continue;
      out.push({
        name,
        family: entry.family,
        address: entry.address,
        cidr: entry.cidr ?? null,
        mac: entry.mac,
        internal: entry.internal,
      });
    }
  }
  return out.toSorted(
    (a, b) =>
      (a.family === b.family ? 0 : a.family === "IPv4" ? -1 : 1) ||
      a.name.localeCompare(b.name) ||
      a.address.localeCompare(b.address),
  );
}

/** Computes per-core CPU busy percentages between samples; falls back to boot averages on first read. */
export function computePerCoreCpu(
  previous: ReadonlyArray<CpuTimes> | undefined,
  cpus: ReadonlyArray<Pick<NodeOS.CpuInfo, "model" | "speed" | "times">>,
): { cores: PacCpuCore[]; samples: CpuTimes[] } {
  const samples = cpus.map((cpu) => readCpuTimes([cpu]));
  const cores: PacCpuCore[] = cpus.map((cpu, index) => ({
    model: cpu.model.trim(),
    speedMHz: cpu.speed,
    percent: cpuPercent(previous?.[index] ?? { busy: 0, total: 0 }, samples[index]!),
  }));
  return { cores, samples };
}

function cleanHardwareLabel(value: string | undefined): string | null {
  const trimmed = value?.replace(/\0/g, "").trim();
  if (!trimmed || GENERIC_MODELS.has(trimmed.toLowerCase())) return null;
  return trimmed;
}

/** The model ACO writes to /etc/machine-info (aco_identity in aco/image/bootstrap.sh). */
export function acoHardwareModel(machineInfo: string | undefined): string | null {
  if (!/^CHASSIS=PAC$/m.test(machineInfo ?? "")) return null;
  return cleanHardwareLabel(/^HARDWARE_MODEL="?([^"\n]+)"?$/m.exec(machineInfo ?? "")?.[1]);
}

async function readHardwareMetadata(
  platform: NodeJS.Platform,
): Promise<{ model: string | null; virtualization: string | null }> {
  if (platform === "darwin") {
    const model = cleanHardwareLabel(await run("sysctl", ["-n", "hw.model"], 1500));
    return { model, virtualization: null };
  }
  if (platform === "linux") {
    // An ACO system names its own hardware; the firmware tables only show the provider's hypervisor.
    const branded = acoHardwareModel(await readText("/etc/machine-info"));
    if (branded) return { model: branded, virtualization: null };
    const [product, vendor, deviceTree, virt] = await Promise.all([
      readText("/sys/devices/virtual/dmi/id/product_name"),
      readText("/sys/devices/virtual/dmi/id/sys_vendor"),
      readText("/proc/device-tree/model"),
      run("systemd-detect-virt", [], 1500),
    ]);
    const cleanedProduct = cleanHardwareLabel(product) ?? cleanHardwareLabel(deviceTree);
    const cleanedVendor = cleanHardwareLabel(vendor);
    const model =
      cleanedProduct &&
      cleanedVendor &&
      !cleanedProduct.toLowerCase().includes(cleanedVendor.toLowerCase())
        ? `${cleanedVendor} ${cleanedProduct}`
        : (cleanedProduct ?? cleanedVendor);
    const cleanedVirt = virt?.trim();
    const virtualization = cleanedVirt && cleanedVirt !== "none" ? cleanedVirt : null;
    return { model, virtualization };
  }
  return { model: null, virtualization: null };
}

function readUserInfo(homeDir: string): PacSystemDetails["user"] {
  try {
    const info = NodeOS.userInfo();
    return {
      username: info.username,
      homeDir: info.homedir || homeDir,
      shell: info.shell ?? null,
      uid: info.uid,
      gid: info.gid,
    };
  } catch {
    return {
      username: process.env.USER ?? process.env.USERNAME ?? "",
      homeDir,
      shell: process.env.SHELL ?? null,
      uid: -1,
      gid: -1,
    };
  }
}

export function detailsReporter(options: { homeDir: string }) {
  let cached: { at: number; value: PacSystemDetails } | undefined;
  let pending: Promise<PacSystemDetails> | undefined;
  let lastPerCore: CpuTimes[] | undefined;
  let hardwarePromise: Promise<{ model: string | null; virtualization: string | null }> | undefined;

  const read = async (): Promise<PacSystemDetails> => {
    const platform = hostPlatform();
    hardwarePromise ??= readHardwareMetadata(platform);
    const [hardwareMeta, dfOut, psOut] = await Promise.all([
      hardwarePromise,
      run("df", ["-kP"], 3000),
      run("ps", ["-axo", "pid=,pcpu=,pmem=,rss=,comm="], 3000),
    ]);
    const cpus = NodeOS.cpus();
    const perCore = computePerCoreCpu(lastPerCore, (await computerCgroup()) ? [] : cpus);
    lastPerCore = perCore.samples;
    const speeds = cpus.map((cpu) => cpu.speed).filter((speed) => speed > 0);
    const cpuSpeedMHz =
      speeds.length > 0
        ? Math.round(speeds.reduce((sum, speed) => sum + speed, 0) / speeds.length)
        : null;
    const parsedPs = psOut ? parsePsProcesses(psOut) : null;
    const now = new Date();
    const bootTime = new Date(now.getTime() - Math.round(NodeOS.uptime()) * 1000).toISOString();
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

    return {
      user: readUserInfo(options.homeDir),
      timezone,
      bootTime,
      nodeVersion: process.version,
      hardware: {
        model: hardwareMeta.model,
        virtualization: hardwareMeta.virtualization,
        cpuSpeedMHz,
        perCore: perCore.cores,
      },
      mounts: dfOut ? parseDfOutput(dfOut) : [],
      networkInterfaces: collectNetworkInterfaces(NodeOS.networkInterfaces()),
      topProcesses: parsedPs?.top ?? [],
      processCount: parsedPs?.total ?? null,
      checkedAt: now.toISOString(),
    };
  };

  const report = (refresh: boolean): Promise<PacSystemDetails> => {
    if (!refresh && cached && Date.now() - cached.at < CACHE_MS) {
      return Promise.resolve(cached.value);
    }
    pending ??= read()
      .then((value) => {
        cached = { at: Date.now(), value };
        return value;
      })
      .finally(() => {
        pending = undefined;
      });
    return pending;
  };

  return async (refresh = false, controls = false): Promise<PacSystemDetails> => {
    const details = await report(refresh || controls);
    if (!controls) return details;
    if (!details.topProcesses.length) throw processScanFailed();
    return {
      ...details,
      topProcesses: processControls(details.topProcesses, await listProcesses()),
    };
  };
}
