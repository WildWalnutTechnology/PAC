// Read only the default instance on this computer. Neither a container nor
// the generated prompt chooses an executable, instance, secret or variable.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

const home = NodeFS.realpathSync(NodeOS.homedir());
const tools = NodePath.join(home, ".t3/tools");
const state = NodePath.join(home, ".t3/userdata");

function executable(path) {
  const stat = NodeFS.statSync(path, { throwIfNoEntry: false });
  return stat?.isFile() && (stat.mode & 0o111) !== 0;
}

function record(dir, name) {
  const path = NodePath.join(dir, name);
  if (NodeFS.realpathSync(path) !== path) throw Error("Unexpected symlink");
  return JSON.parse(NodeFS.readFileSync(path, "utf8"));
}

// Follow the same atomic active pointers and completed install records as
// CodexInstallation and AntigravityInstallation. Ignore partial downloads.
function managed(agent) {
  if (agent !== "codex" && agent !== "agy") return;
  try {
    let path;
    if (agent === "codex") {
      const root = NodePath.join(tools, "codex");
      const { version } = record(root, "active.json");
      if (!/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(version)) return;
      const dir = NodePath.join(root, version);
      const installed = record(dir, ".install-complete.json");
      const manifest = record(dir, "codex-package.json");
      if (
        installed.version !== version ||
        manifest.version !== version ||
        manifest.target !== installed.target ||
        manifest.entrypoint !== "bin/codex"
      )
        return;
      path = NodePath.join(dir, "bin/codex");
    } else {
      // oxlint-disable-next-line t3code/no-global-process-runtime -- The standalone systemd bridge runs directly in Node without Effect.
      const root = NodePath.join(tools, "antigravity-acp", process.platform + "-" + process.arch);
      const { releaseId } = record(root, "active.json");
      if (!/^[a-f0-9]{64}$/.test(releaseId)) return;
      const dir = NodePath.join(root, "versions", releaseId);
      const installed = record(dir, ".install-complete.json");
      path = NodePath.join(dir, "antigravity");
      if (
        installed.releaseId !== releaseId ||
        installed.executable?.name !== "antigravity" ||
        installed.executable.bytes !== NodeFS.statSync(path).size
      )
        return;
    }
    if (executable(path) && NodeFS.realpathSync(path) === path) return path;
  } catch {
    // A missing pointer is normal on a PATH-only install.
  }
}

export function cliPath(agent) {
  const active = managed(agent);
  if (active) return active;
  const local = NodePath.join(home, ".local/bin", agent);
  for (const bin of [
    local,
    "/opt/pac/node/bin/" + agent,
    "/usr/local/bin/" + agent,
    "/usr/bin/" + agent,
  ]) {
    if (!executable(bin)) continue;
    // A server-only Codex launcher is not an interactive CLI.
    if (agent === "codex" && NodePath.basename(NodeFS.realpathSync(bin)) === "codex-app-server") {
      const full = NodePath.join(home, ".codex/packages/app-server-daemon/current/bin/codex");
      if (executable(full)) return full;
      continue;
    }
    return bin;
  }
}

// Match the ACO provider registry. Pacli is a separate Pi instance and
// the ACP registry uses a distinct instance for each installed CLI.
const instances = new Map([
  ["claude", ["claudeAgent"]],
  ["codex", ["codex"]],
  ["cursor-agent", ["cursor"]],
  ["opencode", ["opencode"]],
  ["grok", ["grok"]],
  ["kiro-cli", ["kiro"]],
  ["agy", ["antigravity"]],
  ["muse", ["muse"]],
  ["fx", ["fx"]],
  ["pi", ["pi"]],
  ["pacli", ["pacli", "pi"]],
  ["devin", ["acpRegistry_devin", "acpRegistry"]],
  ["gemini", ["acpRegistry_gemini", "acpRegistry"]],
]);
export function providerInstance(agent) {
  const [instanceId, driver = instanceId] = instances.get(agent) ?? [];
  return { instanceId, driver };
}

// PAC_HARNESS_CLIS apiKey.env and settingsSecrets.ts. Only pass the one
// explicitly configured variable to the matching vendor at execution time.
const keys = new Map([
  ["claude", "ANTHROPIC_API_KEY"],
  ["cursor-agent", "CURSOR_API_KEY"],
  ["grok", "XAI_API_KEY"],
  ["kiro-cli", "KIRO_API_KEY"],
  ["muse", "META_API_KEY"],
]);
const encode = (name) => Buffer.from(name).toString("base64url");

function checkSecret(path) {
  const stat = NodeFS.lstatSync(path);
  if (
    !stat.isFile() ||
    stat.uid !== process.getuid() ||
    stat.mode & 0o077 ||
    !stat.size ||
    stat.size > 16384 ||
    NodeFS.realpathSync(path) !== path
  )
    throw Error("PAC CLI login unavailable");
}

// ProviderCredentialStore hashes (driver, bindingId). Only the built-in
// cursor instance is bound to this bridge, never a caller-provided instance.
const cursorLogin = NodePath.join(
  state,
  "secrets",
  "provider-auth-" +
    NodeCrypto.createHash("sha256").update("6:cursorcursor").digest("hex") +
    ".bin",
);

export function binding(agent, includeValue) {
  const { instanceId, driver } = providerInstance(agent);
  if (!instanceId) throw Error("Invalid PAC CLI");
  const name = keys.get(agent);
  const file = NodePath.join(state, "settings.json");
  if (!NodeFS.existsSync(file)) return {};
  const instance = record(state, "settings.json").providerInstances?.[instanceId];
  if (!instance) return {};
  if (
    instance.driver !== driver ||
    instance.enabled === false ||
    instance.config?.enabled === false
  )
    throw Error("Inactive PAC CLI");
  if (!name) return {};
  const configured = (instance.environment ?? []).filter((row) => row.name === name);
  const browserLogin =
    !configured.length && agent === "cursor-agent" && NodeFS.existsSync(cursorLogin);
  if (!configured.length && !browserLogin) return {};
  const [row] = configured;
  if (
    (!browserLogin &&
      (configured.length !== 1 ||
        row.sensitive !== true ||
        row.valueRedacted !== true ||
        row.value !== "")) ||
    instance.config?.binaryPath?.trim() ||
    instance.environment?.some((item) => /_(BASE_URL|ENDPOINT|PROXY)$/.test(item.name))
  )
    throw Error("Unsupported PAC CLI login");
  const path = browserLogin
    ? cursorLogin
    : NodePath.join(
        state,
        "secrets",
        "provider-env-" + encode(instanceId) + "-" + encode(name) + ".bin",
      );
  checkSecret(path);
  if (browserLogin) {
    // Cursor's browser sign-in is held by the PAC SDK, separately from
    // cursor-agent's own login. Never export the credential record itself.
    const login = JSON.parse(NodeFS.readFileSync(path, "utf8"));
    if (
      login?.version !== 1 ||
      !/^https:\/\/api2\.cursor\.sh\/?$/.test(login.backendUrl) ||
      (login.apiKeyExpiresAtMs !== undefined &&
        (!Number.isFinite(login.apiKeyExpiresAtMs) || login.apiKeyExpiresAtMs <= Date.now()))
    )
      return {};
    if (typeof login.apiKey !== "string" || !login.apiKey.trim() || /[\x00\r\n]/.test(login.apiKey))
      throw Error("Invalid PAC CLI login");
    return includeValue ? { name, value: login.apiKey } : { name };
  }
  if (!includeValue) return { name };
  const value = NodeFS.readFileSync(path, "utf8").trim();
  if (!value || /[\x00\r\n]/.test(value)) throw Error("Invalid PAC CLI login");
  return { name, value };
}
