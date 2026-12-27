// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- Bounded local probes and report timestamp outside Effect.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import type { PacDoctorCheck, PacDoctorReport } from "@t3tools/pac-contracts";

import {
  findChrome,
  missingPackages,
  nodeDesktopHost,
  type DesktopHost,
} from "../computer/desktop.ts";
import type { ComputerModuleService } from "../computer/module.ts";
import type { DesktopDiagnostic } from "../computer/diagnostic.ts";
import type { PacRuntimeContext } from "../module.ts";
import { defaultRun, type Run } from "./capabilities.ts";

type Result = Omit<PacDoctorCheck, "id" | "durationMs">;
const pass = { status: "pass" } as const;
const elapsed = (start: number) => Math.round(performance.now() - start);

async function measure(
  id: PacDoctorCheck["id"],
  probe: () => Result | Promise<Result>,
): Promise<PacDoctorCheck> {
  const start = performance.now();
  try {
    const result = await probe();
    return { id, ...result, durationMs: elapsed(start) };
  } catch {
    // Never return command output, files, tokens, module errors or a screenshot.
    return { id, status: "fail", reason: "failed", durationMs: elapsed(start) };
  }
}

async function storage(dataDir: string): Promise<Result> {
  const dir = await NodeFSP.mkdtemp(NodePath.join(dataDir, ".doctor-"));
  try {
    const path = NodePath.join(dir, "probe");
    const value = NodeCrypto.randomBytes(32);
    await NodeFSP.writeFile(path, value, { mode: 0o600, flag: "wx" });
    return value.equals(await NodeFSP.readFile(path)) ? pass : { status: "fail", reason: "failed" };
  } finally {
    await NodeFSP.rm(dir, { recursive: true, force: true });
  }
}

async function docker(run: Run): Promise<Result> {
  if ((await run("docker", ["--version"])) === null) return { status: "warn", reason: "missing" };
  // Probe the local engine. A CLI version and the cached tool:docker label say nothing about it.
  const host = process.env.DOCKER_HOST?.trim() || "unix:///var/run/docker.sock";
  if (
    !host.startsWith("unix:///") ||
    (process.env.DOCKER_CONTEXT && process.env.DOCKER_CONTEXT !== "default")
  )
    return { status: "warn", reason: "unsupported" };
  const version = await run("docker", [
    "--host",
    host,
    "version",
    "--format",
    "{{.Server.Version}}",
  ]);
  return version?.trim() ? pass : { status: "fail", reason: "unreachable" };
}

async function screen(ctx: PacRuntimeContext, requested: boolean, host: DesktopHost) {
  const components = await measure("components", () => {
    if (host.platform !== "linux") return { status: "skipped", reason: "unsupported" };
    if (missingPackages(host).length || !findChrome(host, "stable"))
      return { status: "fail", reason: "missing" };
    if (!ctx.getService<ComputerModuleService>("computer")?.probeDesktop)
      return { status: "fail", reason: "unavailable" };
    return pass;
  });
  const skip = !requested ? "not_requested" : components.reason;
  let limits: Extract<DesktopDiagnostic, { state: "ok" }>["limits"];
  const desktop = await measure("desktop", async () => {
    if (skip)
      return { status: requested && skip === "unsupported" ? "warn" : "skipped", reason: skip };
    const result = await ctx.getService<ComputerModuleService>("computer")?.probeDesktop?.();
    if (result?.state === "busy") return { status: "warn", reason: "busy" };
    if (result?.state !== "ok") return { status: "fail", reason: "failed" };
    limits = result.limits;
    return pass;
  });
  const isolation = await measure("isolation", () => {
    if (desktop.status !== "pass")
      return { status: "skipped", reason: desktop.reason ?? "unavailable" };
    return limits ? { ...pass, ...limits } : { status: "warn", reason: "unavailable" };
  });
  return [components, desktop, isolation];
}

/** Every call starts fresh. Simultaneous requests for the same check share only in-flight work. */
export function createDoctor(
  ctx: PacRuntimeContext,
  run: Run = defaultRun,
  host = nodeDesktopHost(),
) {
  const pending = new Map<boolean, Promise<PacDoctorReport>>();
  const check = async (desktop: boolean): Promise<PacDoctorReport> => {
    const start = performance.now();
    const checkedAt = new Date().toISOString();
    const [runtime, data, engine, display] = await Promise.all([
      measure("runtime", () => {
        const failures = ctx.moduleFailures?.() ?? [];
        if (!failures.length) return pass;
        return {
          status: failures.some((item) => item.critical) ? "fail" : "warn",
          reason: "unavailable",
        };
      }),
      measure("storage", () => storage(ctx.dataDir)),
      measure("docker", () => docker(run)),
      screen(ctx, desktop, host),
    ]);
    const checks = [runtime, data, engine, ...display];
    const status = checks.some((item) => item.status === "fail")
      ? "fail"
      : checks.some((item) => item.status === "warn")
        ? "warn"
        : "pass";
    return { status, checkedAt, durationMs: elapsed(start), checks };
  };
  return (desktop = false) => {
    let current = pending.get(desktop);
    if (!current) {
      current = check(desktop).finally(() => pending.delete(desktop));
      pending.set(desktop, current);
    }
    return current;
  };
}
