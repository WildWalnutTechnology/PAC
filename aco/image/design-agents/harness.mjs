// Both creative apps launch only these installed PAC CLIs. No container
// supplies a command line, environment, working directory or login material.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { binding, cliPath } from "./installation.mjs";
import { cliModel, machineModels, modelArgs, parseModels } from "./models.mjs";
import { providers, plainArgs, loginState, agyAnswer } from "./providers.mjs";

export const harnesses = [
  ["claude", "claude", "Claude Code"],
  ["codex", "codex", "Codex"],
  ...providers,
];
const agents = new Set(harnesses.map(([, bin]) => bin));
const plain = new Set(providers.map(([, bin]) => bin));
const home = NodeOS.homedir();
export const env = {
  HOME: home,
  PATH: home + "/.local/bin:/opt/pac/node/bin:/usr/local/bin:/usr/bin:/bin",
  LANG: "C.UTF-8",
  TERM: "dumb",
  NO_COLOR: "1",
  PACLI_HOST: "hosted",
  MUSE_NO_AUTO_UPDATE: "1",
  OPENCODE_DISABLE_AUTOUPDATE: "1",
  OPENCODE_PERMISSION: '{"*":"deny"}',
  DISABLE_AUTOUPDATER: "1",
  CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
};

export function createHarness(send) {
  const clients = new Map();
  const probes = new Map();
  // Resolve SDK model variants only for an actual generation request. The
  // lookup runs under the same restrictions as that turn. Its output and
  // login stay on the host, and a cancel never starts a second process.
  const variants = new Map();
  function run(id, request, args) {
    const { agent, op, prompt } = request;
    if (!agents.has(agent) || clients.has(id) || clients.size >= 16) return send({ id, exit: 1 });
    const cursorProbe = agent === "cursor-agent" && op === "models";
    let executable;
    let login;
    try {
      executable = cliPath(agent);
      if (!executable) return send({ id, err: "command not found\n", exit: 127 });
      login = op === "version" ? {} : binding(agent, op === "generate" || cursorProbe);
    } catch {
      return send({ id, exit: 1, err: "Check the default PAC CLI login.\n" });
    }
    if (op === "status" && login.name)
      return send({ id, out: agent === "claude" ? '{"loggedIn":true}\n' : "Logged in\n", exit: 0 });
    if (op === "status" && !args.length) return send({ id, out: "Unchecked\n", exit: 2 });
    const catalog = op === "models" && request.details === true;
    if (catalog) {
      const models = machineModels(agent);
      if (models.length || !args.length) return send({ id, models, exit: 0 });
    }
    if (op === "models" && !args.length) return send({ id, exit: 1 });
    // Do not reuse a previous PAC account's model list or retain its API key.
    const scope =
      agent === "cursor-agent" && login.value
        ? NodeCrypto.createHash("sha256").update(login.value).digest("hex")
        : undefined;
    const grouped =
      op === "generate" && (agent === "agy" || agent === "cursor-agent") && request.model;
    const known = grouped && variants.get(agent);
    const resolveVariant =
      grouped &&
      request.model !== "default" &&
      (known?.scope !== scope || !(known?.until > Date.now()));
    const generation = op === "generate" && !resolveVariant;
    const stamp =
      op === "version" || op === "models"
        ? NodeFS.statSync(executable, { throwIfNoEntry: false })?.ctimeMs
        : undefined;
    const key = agent + ":" + op;
    if (op === "version" && stamp === undefined) {
      probes.delete(key);
      return send({ id, err: "command not found\n", exit: 127 });
    }
    const cached = probes.get(key);
    if (
      stamp !== undefined &&
      cached?.stamp === stamp &&
      cached.scope === scope &&
      cached.executable === executable &&
      cached.until > Date.now()
    )
      return send({ id, ...(catalog ? { models: cached.models } : { out: cached.out }), exit: 0 });
    const cwd = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "pac-harness-"));
    const original = args;
    if (resolveVariant) args = modelArgs(agent);
    else if (grouped) args = plainArgs(agent, cliModel(agent, request.model, known?.models));
    const restricted =
      (cursorProbe && login.value) ||
      (op === "generate" && plain.has(agent) && agent !== "pi" && agent !== "pacli");
    if (restricted) {
      args.unshift("-I", NodePath.join(import.meta.dirname, "restrict.py"), agent, executable);
      executable = "/usr/bin/python3";
      if (args.includes("--prompt-file"))
        NodeFS.writeFileSync(NodePath.join(cwd, "prompt.txt"), prompt, { mode: 0o600 });
    }
    const child = NodeChildProcess.spawn(executable, args, {
      env: { ...env, TMPDIR: cwd, ...(login.value ? { [login.name]: login.value } : {}) },
      cwd,
      detached: true,
    });
    // 'exit' can precede 'close' while a pipe drains. Keep cancellation
    // authoritative even after the lookup process can no longer be killed.
    let stopped = false;
    const stop = () => {
      stopped = true;
      if (child.pid && child.exitCode === null && child.signalCode === null) {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {
          /* already closed */
        }
      }
    };
    clients.set(id, stop);
    // A native Open Design turn can run its CLI and then wait for a video task.
    const timer = setTimeout(
      stop,
      generation ? (request.grantId ? 50 * 60 * 1000 : 15 * 60 * 1000) : 12000,
    );
    child.stdin.on("error", () => {});
    child.on("error", () => {
      /* close reports spawn errors too */
    });
    const structured = generation && agent === "agy";
    child.stdin.end(
      structured
        ? JSON.stringify({ event: "user", message: { content: prompt } }) + "\n"
        : generation && !args.includes("--prompt-file")
          ? prompt
          : "",
    );
    let stdout = "";
    let bytes = 0;
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (out) => {
      if (stopped) return;
      if (generation) {
        bytes += Buffer.byteLength(out);
        if (bytes > 4 * 1024 * 1024) stop();
        else if (structured) stdout += out;
        else if (login.value) {
          // A diagnostic can echo the key, even across stream chunk boundaries.
          stdout += out;
          const end = stdout.lastIndexOf("\n") + 1;
          if (end) {
            send({ id, out: stdout.slice(0, end).replaceAll(login.value, "[redacted]") });
            stdout = stdout.slice(end);
          }
        } else send({ id, out });
      } else if (stdout.length < (op === "models" || resolveVariant ? 512000 : 64000))
        stdout += out;
    });
    // Login status can include the user's email, plan and account ID. Return a boolean only.
    if (op === "version" || (op === "status" && agent === "cursor-agent")) {
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (out) => {
        if (stdout.length < 16000) stdout += out;
      });
    } else child.stderr.resume();
    child.on("close", (code) => {
      clearTimeout(timer);
      clients.delete(id);
      NodeFS.rmSync(cwd, { force: true, recursive: true });
      if (stopped) return send({ id, exit: 1, err: "PAC CLI request stopped.\n" });
      if (resolveVariant || op === "models") {
        if (code === null) return send({ id, exit: 1, err: "PAC CLI model lookup stopped.\n" });
        const parsed = code === 0 ? parseModels(agent, stdout) : [];
        const models = login.value
          ? parsed.filter(
              ({ id, label }) => !id.includes(login.value) && !label.includes(login.value),
            )
          : parsed;
        if (resolveVariant) {
          variants.set(agent, {
            models,
            scope,
            until: Date.now() + (models.length ? 300000 : 5000),
          });
          return run(id, request, original);
        }
        const out = models.map((row) => row.id).join("\n");
        if (code === 0 && out)
          probes.set(key, { executable, stamp, scope, out, models, until: Date.now() + 30000 });
        send({ id, ...(catalog ? { models } : { out }), exit: code === 0 ? 0 : 1 });
      } else if (op === "status") {
        const state = loginState(agent, code, stdout);
        if (state === "unknown") return send({ id, out: "Unchecked\n", exit: 2 });
        const ok = state === "ready";
        const out =
          agent === "claude"
            ? JSON.stringify({ loggedIn: ok })
            : ok
              ? "Logged in"
              : "Not logged in";
        send({ id, out: out + "\n", exit: ok ? 0 : 1 });
      } else if (op === "version") {
        const version = stdout.match(/(?:^|[^0-9])v?(\d+\.\d+\.\d+)\b/)?.[1];
        if (!version || code !== 0) return send({ id, err: "command not found\n", exit: 127 });
        const out =
          (agent === "claude"
            ? version + " (Claude Code)"
            : agent === "codex"
              ? "codex-cli " + version
              : version) + "\n";
        probes.set(key, { executable, stamp, out, until: Date.now() + 60000 });
        send({ id, out, exit: 0 });
      } else {
        if (code === 0 && structured) {
          const out = agyAnswer(stdout);
          if (!out)
            return send({ id, exit: 1, err: "No Antigravity response. Check the CLI login.\n" });
          send({ id, out });
        }
        if (code === 0 && login.value && stdout)
          send({ id, out: stdout.replaceAll(login.value, "[redacted]") });
        send({
          id,
          exit: code === 0 ? 0 : 1,
          ...(code === 0
            ? {}
            : { err: "PAC CLI failed. Check this computer's agent login and project.\n" }),
        });
      }
    });
  }
  return {
    run,
    has: (id) => clients.has(id),
    get size() {
      return clients.size;
    },
    cancel: (id) => clients.get(id)?.(),
    close: () => {
      for (const stop of clients.values()) stop();
    },
  };
}
