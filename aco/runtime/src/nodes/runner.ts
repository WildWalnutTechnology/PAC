// oxlint-disable effecttsgo/node-builtin-import -- plain TypeScript PAC module outside the Effect runtime.
/**
 * `pac run --on <device> -- <command>` (ARCHITECTURE 02 · 2.10 图 2-6): sync the project to the
 * device's exec workdir (respecting .gitignore), run the command on the terminal stream with live
 * output, then bring new and changed files back into the project, recorded with source "设备名 · 会话".
 * Never falls back to another device or the cloud CPU silently.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import type { DeviceRunEvent, DeviceRunRequest } from "@t3tools/pac-contracts";

import type { NodeService } from "./channel.ts";

const SKIP_DIRS = new Set([
  ".git",
  "node_modules",
  "__pycache__",
  ".venv",
  ".pac-run",
  ".DS_Store",
]);
const MAX_SYNC_BYTES = 2 * 1024 ** 3;

function run(
  cmd: string,
  args: string[],
  options: NodeChildProcess.SpawnOptions = {},
): Promise<{ code: number; stdout: Buffer; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = NodeChildProcess.spawn(cmd, args, {
      ...options,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const out: Buffer[] = [];
    let err = "";
    child.stdout?.on("data", (d: Buffer) => out.push(d));
    child.stderr?.on("data", (d: Buffer) => (err += d.toString()));
    child.on("error", reject);
    child.on("close", (code) =>
      resolve({ code: code ?? -1, stdout: Buffer.concat(out), stderr: err }),
    );
    child.stdin?.end();
  });
}

/** Files to sync: git's view (tracked + untracked, minus ignored) in a repo, else a walk minus the usual junk. */
export async function projectFiles(dir: string): Promise<string[]> {
  if (NodeFS.existsSync(NodePath.join(dir, ".git"))) {
    const r = await run("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
      cwd: dir,
    });
    if (r.code === 0)
      return r.stdout
        .toString("utf8")
        .split("\0")
        .filter(
          (f) =>
            f &&
            NodeFS.existsSync(NodePath.join(dir, f)) &&
            NodeFS.statSync(NodePath.join(dir, f)).isFile(),
        );
  }
  const out: string[] = [];
  const walk = (rel: string) => {
    for (const entry of NodeFS.readdirSync(NodePath.join(dir, rel), { withFileTypes: true })) {
      if (SKIP_DIRS.has(entry.name)) continue;
      const child = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(child);
      else if (entry.isFile()) out.push(child);
    }
  };
  walk("");
  return out;
}

/** Packs files into a tar with the system tar (GNU on the cloud computer, bsdtar on macOS). */
export async function packTar(dir: string, files: string[], out: string): Promise<void> {
  const list = `${out}.list`;
  NodeFS.writeFileSync(list, files.map((f) => `${f}\0`).join(""));
  try {
    const r = await run("tar", ["-cf", out, "-C", dir, "--null", "-T", list]);
    if (r.code !== 0) throw new Error(`tar failed: ${r.stderr.trim()}`);
  } finally {
    NodeFS.rmSync(list, { force: true });
  }
}

/**
 * Unpacks the device's tar into a scratch dir, then moves every regular file
 * into the project (paths re-checked here: the device is not trusted to stay inside).
 */
export async function unpackInto(
  tarPath: string,
  projectDir: string,
  scratch: string,
): Promise<string[]> {
  NodeFS.mkdirSync(scratch, { recursive: true });
  const r = await run("tar", ["-xf", tarPath, "-C", scratch]);
  if (r.code !== 0) throw new Error(`tar failed: ${r.stderr.trim()}`);
  const moved: string[] = [];
  const root = NodeFS.realpathSync(projectDir);
  const walk = (rel: string) => {
    for (const entry of NodeFS.readdirSync(NodePath.join(scratch, rel), { withFileTypes: true })) {
      const child = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(child);
        continue;
      }
      if (!entry.isFile()) continue;
      const target = NodePath.resolve(root, child);
      const inside = NodePath.relative(root, target);
      if (inside.startsWith("..") || NodePath.isAbsolute(inside)) continue;
      NodeFS.mkdirSync(NodePath.dirname(target), { recursive: true });
      // A symlink in the project must not redirect the write outside it.
      try {
        if (NodeFS.lstatSync(target).isSymbolicLink()) NodeFS.rmSync(target);
      } catch {
        // new file
      }
      try {
        NodeFS.renameSync(NodePath.join(scratch, child), target);
      } catch {
        NodeFS.copyFileSync(NodePath.join(scratch, child), target);
      }
      moved.push(child);
    }
  };
  walk("");
  return moved;
}

export interface RunContext {
  node: NodeService;
  homeDir: string;
  dataDir: string;
  botId?: string;
}

/** Resolves the project dir: relative to home, or absolute inside home. */
export function resolveProjectDir(homeDir: string, projectDir: string): string {
  const resolved = NodePath.resolve(homeDir, projectDir || ".");
  const rel = NodePath.relative(homeDir, resolved);
  if (rel.startsWith("..") || NodePath.isAbsolute(rel))
    throw new Error("projectDir must be inside the home directory");
  if (!NodeFS.existsSync(resolved) || !NodeFS.statSync(resolved).isDirectory())
    throw new Error(`${projectDir} is not a directory`);
  return resolved;
}

/** The whole pac run flow; every step is reported through emit. Resolves with the exit code. */
export async function runOnDevice(
  ctx: RunContext,
  request: DeviceRunRequest,
  emit: (event: DeviceRunEvent) => void,
): Promise<number> {
  // Every run ends with an exit event; errors come right before it.
  const fail = (code: string, message: string, exit = 1) => {
    emit({ type: "error", code, message });
    emit({ type: "exit", code: exit });
    return exit;
  };
  let projectDir: string;
  try {
    projectDir = resolveProjectDir(ctx.homeDir, request.projectDir);
  } catch (error) {
    return fail("bad_request", (error as Error).message, 2);
  }
  const command = request.command;
  if (!command || (Array.isArray(command) && command.length === 0))
    return fail("bad_request", "command is required", 2);
  const need = [...new Set(request.need ?? [])];
  const doSync = request.sync !== false;
  const doPull = request.pull !== false && doSync;
  const runNeed = [...need, doSync ? "run" : "exec.stream"];

  // 1. pick the device (2.11); a named one is used or refused, never replaced.
  const selection = ctx.node.select(runNeed, request.device ? { named: request.device } : {});
  const chosen = selection.candidates[0];
  if (!chosen) {
    const why = selection.excluded.map((e) => `${e.name}：${e.reason}`).join("；");
    if (request.device && selection.excluded.length === 0)
      return fail("not_found", `没有叫「${request.device}」的协同设备`);
    return fail(
      "no_device",
      `没有能跑这条命令的协同设备${why ? `（${why}）` : ""}。不会在云电脑上代跑，请换一台设备或修改授权。`,
    );
  }
  emit({ type: "device", deviceId: chosen.deviceId, name: chosen.name, reasons: chosen.reasons });
  const base = {
    ...(request.threadId ? { threadId: request.threadId } : {}),
    ...(ctx.botId ? { botId: ctx.botId } : {}),
    initiator: (ctx.botId ? "bot" : "agent") as "bot" | "agent",
  };
  const timeoutMs = Math.max(10, request.timeoutSec ?? 3600) * 1000;
  const remoteDir = `.pac-run/${safeSegment(NodePath.basename(projectDir))}-${NodeCrypto.createHash("sha256").update(projectDir).digest("hex").slice(0, 8)}`;
  const scratch = NodePath.join(ctx.dataDir, "tmp", "pac-run", NodeCrypto.randomUUID());
  NodeFS.mkdirSync(scratch, { recursive: true });
  try {
    // 2. sync the project over
    if (doSync) {
      const files = await projectFiles(projectDir);
      let bytes = 0;
      for (const f of files) bytes += NodeFS.statSync(NodePath.join(projectDir, f)).size;
      if (bytes > MAX_SYNC_BYTES)
        return fail(
          "too_large",
          `项目有 ${(bytes / 1024 ** 3).toFixed(1)} GB，超过同步上限；把大数据集留在设备上，在项目配置里写明位置`,
        );
      const tarPath = NodePath.join(scratch, "push.tar");
      await packTar(projectDir, files, tarPath);
      const pushed = await ctx.node.invoke(
        chosen.deviceId,
        "sync.push",
        { dir: remoteDir },
        { ...base, sendFile: tarPath, timeoutMs },
      );
      if (pushed.status !== "ok")
        return fail(
          pushed.errorCode ?? pushed.status,
          `同步到设备失败：${pushed.errorMessage ?? pushed.status}`,
          pushed.status === "denied" ? 126 : 1,
        );
      emit({ type: "sync", files: files.length, bytes });
    }
    // 3. run on the terminal stream, output live
    const ran = await ctx.node.invoke(
      chosen.deviceId,
      "exec.stream",
      { cmd: command, ...(doSync ? { cwd: remoteDir } : {}) },
      {
        ...base,
        timeoutMs,
        needs: need,
        terminal: {
          onOutput: (fd, data) => emit({ type: "output", fd, data: data.toString("utf8") }),
        },
      },
    );
    if (ran.status !== "ok") {
      const denied = ran.status === "denied";
      return fail(
        ran.errorCode ?? ran.status,
        `${denied ? "设备拒绝了这条命令" : "命令没有跑完"}：${ran.errorMessage ?? ran.status}`,
        denied ? 126 : 1,
      );
    }
    const exitCode = Number((ran.result as { exit_code?: unknown } | undefined)?.exit_code ?? 0);
    // 4. bring artifacts back into the project
    if (doPull) {
      const pulled = await ctx.node.invoke(
        chosen.deviceId,
        "sync.pull",
        { dir: remoteDir },
        { ...base, timeoutMs, rawArtifact: true },
      );
      if (pulled.status !== "ok") {
        emit({
          type: "error",
          code: pulled.errorCode ?? pulled.status,
          message: `产物没能传回：${pulled.errorMessage ?? pulled.status}`,
        });
      } else if (pulled.artifactPath) {
        try {
          const moved = await unpackInto(
            pulled.artifactPath,
            projectDir,
            NodePath.join(scratch, "pull"),
          );
          for (const rel of moved)
            ctx.node.recordDeviceSource(
              NodePath.join(projectDir, rel),
              chosen.deviceId,
              chosen.name,
              base,
            );
          emit({ type: "artifacts", files: moved });
        } finally {
          NodeFS.rmSync(pulled.artifactPath, { force: true });
        }
      } else {
        emit({ type: "artifacts", files: [] });
      }
    }
    emit({ type: "exit", code: exitCode });
    return exitCode;
  } catch (error) {
    return fail("internal", (error as Error).message);
  } finally {
    NodeFS.rmSync(scratch, { recursive: true, force: true });
  }
}

function safeSegment(name: string): string {
  return (
    name
      .replace(/[^\w.-]+/g, "_")
      .replace(/^\.+/, "")
      .slice(0, 60) || "project"
  );
}

/** Where the `pac` CLI finds the runtime: ~/.config/pac/cli.json (0600). */
export function writeCliConfig(homeDir: string, url: string, token: string): string {
  const dir = NodePath.join(homeDir, ".config", "pac");
  NodeFS.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = NodePath.join(dir, "cli.json");
  NodeFS.writeFileSync(file, `${JSON.stringify({ url, token }, null, 2)}\n`, { mode: 0o600 });
  NodeFS.chmodSync(file, 0o600);
  return file;
}
