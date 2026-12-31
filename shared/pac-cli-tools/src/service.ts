// oxlint-disable effecttsgo/global-date, effecttsgo/extends-native-error -- Plain in-memory cache and errors shared with the desktop outside Effect.
/**
 * CLI 工具 for one machine: the latest scan kept for 10 minutes (a scan runs a few dozen short
 * commands), one scan at a time, and Homebrew / npm installs and upgrades. The cloud computer's runtime and
 * the desktop App (for the device it runs on) both use it.
 */
import * as NodeOS from "node:os";

import {
  marketCliCommand,
  marketCliPackage,
  PAC_CLI_INSTALL_CATALOG,
  type PacCliToolsReport,
  type PacCliToolUpdateResult,
} from "@t3tools/pac-contracts";

import { installCliTool, scanCliTools, upgradeCliTool, type ScanOptions } from "./scan.ts";

const FRESH_MS = 10 * 60_000;

export class CliToolsError extends Error {
  readonly code: "not_found" | "not_updatable" | "already_installed" | "not_installable" | "busy";
  constructor(code: CliToolsError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

export interface CliToolsService {
  /** The cached answer while it is fresh; `refresh` scans again (and refreshes Homebrew first). */
  report(refresh?: boolean): Promise<PacCliToolsReport>;
  install(id: string): Promise<PacCliToolUpdateResult>;
  /** Upgrades one tool, then re-reads just that tool into the cached answer. */
  update(id: string): Promise<PacCliToolUpdateResult>;
}

export function createCliToolsService(
  options: {
    home?: string;
    scan?: (options: ScanOptions) => Promise<PacCliToolsReport>;
    install?: typeof installCliTool;
    upgrade?: typeof upgradeCliTool;
  } = {},
): CliToolsService {
  const home = options.home ?? NodeOS.homedir();
  const scan = options.scan ?? scanCliTools;
  const runInstall = options.install ?? installCliTool;
  const upgrade = options.upgrade ?? upgradeCliTool;
  let cached: { report: PacCliToolsReport; at: number } | null = null;
  let running: Promise<PacCliToolsReport> | null = null;
  // Whether the scan in flight refreshes the package indexes.
  let runningRefresh = false;
  const updating = new Set<string>();
  let installing = false;

  const report = (refresh = false): Promise<PacCliToolsReport> => {
    if (!refresh && cached && Date.now() - cached.at < FRESH_MS) {
      return Promise.resolve(cached.report);
    }
    if (running !== null) {
      // A refresh asked for during a plain scan still gets its refresh, after that scan.
      if (!refresh || runningRefresh) return running;
      return running.then(
        () => report(true),
        () => report(true),
      );
    }
    runningRefresh = refresh;
    running = scan({ home, refresh })
      .then((next) => {
        cached = { report: next, at: Date.now() };
        return next;
      })
      .finally(() => {
        running = null;
      });
    return running;
  };

  const rescan = async (id: string) => {
    const after = await scan({ home, only: (candidate) => candidate === id });
    const fresh = after.tools.find((entry) => entry.id === id);
    // A full scan that started before the change finished would put the old entry back.
    if (running !== null) await running.catch(() => undefined);
    if (cached) {
      const previous = cached.report;
      const tools = previous.tools.flatMap((entry) =>
        entry.id === id ? (fresh ? [fresh] : []) : [entry],
      );
      if (fresh && !previous.tools.some((entry) => entry.id === id)) tools.push(fresh);
      // Installing Node can enable npm installs. The focused scan probes every manager, but
      // doesn't see the other installed commands, so remove them from its fresh plans.
      const installPlans = { ...after.installPlans };
      for (const entry of tools) {
        delete installPlans[entry.id];
        delete installPlans[entry.command];
      }
      cached = { at: cached.at, report: { ...previous, tools, installPlans } };
    }
    return fresh;
  };

  const install = async (id: string): Promise<PacCliToolUpdateResult> => {
    const pkg = marketCliPackage(id);
    const item = pkg
      ? { name: pkg.name, command: marketCliCommand(pkg) }
      : PAC_CLI_INSTALL_CATALOG.find((entry) => entry.id === id);
    if (!item) throw new CliToolsError("not_found", "Unknown CLI tool.");
    if (installing || updating.size > 0)
      throw new CliToolsError("busy", "A CLI installation or update is already running.");
    installing = true;
    try {
      const current = await report();
      const matches = (tool: PacCliToolsReport["tools"][number]) =>
        tool.id === id || (pkg && tool.source === pkg.manager && tool.packageName === pkg.name);
      if (current.tools.some((tool) => matches(tool) || tool.command === item.command)) {
        throw new CliToolsError("already_installed", `${item.name} is already installed.`);
      }
      if (
        !(pkg ? current.marketManagers?.includes(pkg.manager) : current.installPlans?.[id]?.canRun)
      ) {
        throw new CliToolsError("not_installable", `${item.name} requires manual installation.`);
      }
      const result = await runInstall(id, { home });
      // A market package can resolve to a known command with a different catalog ID.
      if (pkg && running) await running.catch(() => undefined);
      if (pkg) cached = null;
      const tool = pkg ? (await report()).tools.find(matches) : await rescan(id);
      if (result.ok && !tool) {
        return {
          ok: false,
          installFailure: "missing-command",
          output: `Installation finished but ${item.command} could not be found. Check your PATH.`,
        };
      }
      return { ...result, ...(tool ? { tool } : {}) };
    } finally {
      installing = false;
    }
  };

  const update = async (id: string): Promise<PacCliToolUpdateResult> => {
    const tool = (await report()).tools.find((entry) => entry.id === id);
    if (!tool) throw new CliToolsError("not_found", `No CLI tool ${id} on this computer`);
    if (!tool.update?.canRun) {
      throw new CliToolsError("not_updatable", `${tool.name} has no update PAC can run`);
    }
    if (installing || updating.has(id))
      throw new CliToolsError("busy", "A CLI installation or update is already running.");
    updating.add(id);
    try {
      const result = await upgrade(tool, { home });
      const fresh = await rescan(id);
      return { ...result, ...(fresh ? { tool: fresh } : {}) };
    } finally {
      updating.delete(id);
    }
  };

  return { report, install, update };
}
