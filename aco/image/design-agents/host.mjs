// Runs as the PAC user. Only the vendor CLIs handle their own credentials.
// There is no host listener. The sole peer is a pinned Open Design daemon, by immutable ID.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeEvents from "node:events";
import { docker, inspect, watchApp } from "./watch.mjs";

import { providers, plainArgs, statusArgs, validModelId } from "./providers.mjs";
import { modelArgs } from "./models.mjs";
import { createHarness, env } from "./harness.mjs";
import { chatTimeout } from "./account.mjs";
import { routeDesign } from "./router.mjs";
import { pacLogo } from "./picker.mjs";

const plain = new Set(providers.map(([, bin]) => bin));
const image =
  "ghcr.io/nexu-io/od:0.27.1@sha256:e60aec9fb7e07af9f11de58eff62a546c82421d3a24aa57a353b4c2808a1d85c";
const home = NodeOS.homedir();
const read = (name) => NodeFS.readFileSync(NodePath.join(import.meta.dirname, name), "utf8");

export function approved(info) {
  return (
    info?.State?.Running === true &&
    /^[0-9a-f]{64}$/.test(info.Id) &&
    info.Config?.Image === image &&
    info.Config.Labels?.["pac.app"] === "catalog.open-design" &&
    info.Config.Labels?.["com.docker.compose.service"] === "daemon" &&
    info.Config.Env?.includes("PAC_DESIGN_AGENTS=t3") &&
    info.HostConfig?.ReadonlyRootfs === true &&
    info.Config.User === "open-design"
  );
}

const project = "pac-app-catalog-open-design";
const network = project + "_default";
export function soleOwner(peers, hostname) {
  // A test computer can share the Docker daemon with other computers. Never attach
  // their accounts to a neighbor's app, even if both use the same Compose name.
  const owners = Object.values(peers).filter(
    (peer) => peer.Name !== project + "-daemon-1" && peer.Name !== project + "-web-1",
  );
  return owners.length === 1 && owners[0].Name === hostname;
}

function localApp(info) {
  const file = NodePath.join(home, ".t3/pac/apps/catalog-open-design/pac-compose.yml");
  return (
    approved(info) &&
    info.Config.Labels["com.docker.compose.project"] === project &&
    info.Config.Labels["com.docker.compose.project.config_files"] === file &&
    NodeFS.existsSync(file) &&
    info.NetworkSettings?.Networks?.[network] &&
    (!NodeFS.existsSync("/.dockerenv") ||
      soleOwner(inspect("network", network)?.Containers ?? {}, NodeOS.hostname()))
  );
}

const guidance =
  "You are working in an isolated Open Design project. Use only the design MCP tools list_files, read_file, write_file, generate_image and generate_video with relative paths. For requested media call generate_image or generate_video with the project's selected model instead of shell commands or remote placeholder URLs. Save the requested deliverables in the project. Do not access host files or run shell commands.";
export function invocation(cid, request) {
  const { agent, op, prompt, cwd, model } = request;
  if (!/^[0-9a-f]{64}$/.test(cid) || (agent !== "claude" && agent !== "codex" && !plain.has(agent)))
    throw Error("Invalid agent");
  const claude = agent === "claude";
  if (op === "version") return ["--version"];
  if (op === "models") return modelArgs(agent);
  if (op === "status") return statusArgs(agent);
  if (op !== "generate" || typeof prompt !== "string" || !prompt.trim() || prompt.length > 1500000)
    throw Error("Invalid prompt");
  if (
    typeof cwd !== "string" ||
    (!/^\/app\/\.od\/projects\/[A-Za-z0-9_-][A-Za-z0-9_.-]{0,127}$/.test(cwd) &&
      !/^\/tmp\/od-conn-test-[a-zA-Z0-9]{6}$/.test(cwd))
  )
    throw Error("Choose an Open Design project");
  if (plain.has(agent)) return plainArgs(agent, model);
  const args = [
    "exec",
    "-i",
    "--workdir",
    cwd,
    cid,
    "/usr/local/bin/node",
    "/app/.od/agent-home/pac-bin/files.mjs",
    ...(/^[a-f0-9-]{36}$/.test(request.grantId) && typeof request.grantId === "string"
      ? [request.grantId]
      : []),
  ];
  const selected = [];
  if (model && model !== "default") {
    if (!validModelId(model, agent)) throw Error("Invalid model");
    selected.push("--model", model);
  }
  // No flags, session IDs, configuration, environment or executable paths from the app.
  if (claude) {
    return [
      "-p",
      "--output-format",
      "stream-json",
      "--verbose",
      "--no-session-persistence",
      "--setting-sources",
      "",
      "--disable-slash-commands",
      "--tools",
      "",
      "--permission-mode",
      "dontAsk",
      "--strict-mcp-config",
      "--mcp-config",
      JSON.stringify({ mcpServers: { design: { command: docker, args } } }),
      "--allowedTools",
      "mcp__design__list_files,mcp__design__read_file,mcp__design__write_file,mcp__design__generate_image,mcp__design__generate_video",
      "--append-system-prompt",
      guidance,
      ...selected,
    ];
  }
  return [
    "exec",
    "--disable",
    "view_image",
    "--disable",
    "image_generation",
    "--disable",
    "multi_agent",
    "-c",
    'web_search="disabled"',
    "--json",
    "--sandbox",
    "read-only",
    "--skip-git-repo-check",
    "--ephemeral",
    "--ignore-user-config",
    "--ignore-rules",
    "-c",
    "project_doc_max_bytes=0",
    "--disable",
    "memories",
    "--disable",
    "shell_tool",
    "--disable",
    "plugins",
    "--disable",
    "apps",
    "-c",
    "mcp_servers.design.command=" + JSON.stringify(docker),
    "-c",
    "mcp_servers.design.args=" + JSON.stringify(args),
    "-c",
    "mcp_servers.design.required=true",
    "-c",
    'mcp_servers.design.enabled_tools=["list_files","read_file","write_file","generate_image","generate_video"]',
    "-c",
    'mcp_servers.design.tools.write_file.approval_mode="approve"',
    "-c",
    'mcp_servers.design.tools.read_file.approval_mode="approve"',
    "-c",
    'mcp_servers.design.tools.list_files.approval_mode="approve"',
    "-c",
    'mcp_servers.design.tools.generate_image.approval_mode="approve"',
    "-c",
    'mcp_servers.design.tools.generate_video.approval_mode="approve"',
    "-c",
    "mcp_servers.design.tool_timeout_sec=1930",
    "-c",
    "developer_instructions=" + JSON.stringify(guidance),
    ...selected,
    "-",
  ];
}

// The host and the isolated app must load the same set of client files.
export function clientFiles() {
  const files = [
    "cli.mjs",
    "files.mjs",
    "adapter.mjs",
    "assets.mjs",
    "media.mjs",
    "picker.mjs",
    "locale.mjs",
    "library.mjs",
    "controls.json",
    "translations.json",
    "library.json",
  ];
  return {
    "pac-logo.json": JSON.stringify(pacLogo),
    ...Object.fromEntries(files.map((name) => [name, read(name)])),
  };
}

export async function connect(cid, supportsAdapter = true, route = routeDesign) {
  const link = NodeChildProcess.spawn(
    docker,
    ["exec", "-i", cid, "/usr/local/bin/node", "--input-type=module", "-e", read("link.mjs")],
    { env, stdio: ["pipe", "pipe", "ignore"] },
  );
  link.stdin.on("error", () => link.kill());
  const send = (msg) => {
    if (link.stdin.destroyed) return;
    if (link.stdin.writableLength > 4000000) {
      link.kill();
      return;
    }
    link.stdin.write(JSON.stringify(msg) + "\n");
  };
  // Register stable definitions. Open Design probes --version on every rescan
  // and treats exit 127 as unavailable. Older Compose files only know MCP.
  send({
    providers: supportsAdapter ? providers : [],
    files: clientFiles(),
  });
  // The startup probe, the picker and Settings can overlap. Avoid repeatedly
  // starting every CLI for the same version while the user is choosing one.
  const harness = createHarness(send);
  const tasks = new Map();
  function dispatch({ id, request, cancel }) {
    if (!Number.isSafeInteger(id)) return;
    if (cancel) {
      tasks.get(id)?.abort();
      harness.cancel(id);
      return;
    }
    if (harness.has(id) || tasks.has(id) || harness.size + tasks.size >= 16)
      return send({ id, exit: 1 });
    if (["image", "video", "upload", "text", "text-models", "media-models"].includes(request?.op)) {
      const controller = new AbortController();
      tasks.set(id, controller);
      const signal = AbortSignal.any([
        controller.signal,
        AbortSignal.timeout(
          request.op === "video" ? 1800000 : request.op === "text" ? chatTimeout : 420000,
        ),
      ]);
      void route(request, signal)
        .then((result) => send({ id, ...result, exit: 0 }))
        .catch((error) =>
          send({
            id,
            err:
              /^PAC Router HTTP [0-9]{3}$/.test(error.message) ||
              error.message === "Choose a PAC Router model marked Vision for image attachments."
                ? error.message
                : "PAC Router request failed. Check the selected model and account quota.",
            exit: 1,
          }),
        )
        .finally(() => tasks.delete(id));
      return;
    }
    let args;
    try {
      args = invocation(cid, request);
    } catch {
      return send({ id, err: "Invalid PAC design request or project directory.\n", exit: 1 });
    }
    harness.run(id, request, args);
  }
  let buf = "";
  link.stdout.setEncoding("utf8");
  link.stdout.on("data", (data) => {
    buf += data;
    if (buf.length > 2200000) return link.kill();
    let end;
    while ((end = buf.indexOf("\n")) !== -1) {
      const line = buf.slice(0, end);
      buf = buf.slice(end + 1);
      try {
        dispatch(JSON.parse(line));
      } catch {
        link.kill();
        return;
      }
    }
  });
  try {
    await NodeEvents.once(link, "close");
  } finally {
    harness.close();
    for (const controller of tasks.values()) controller.abort();
  }
}

if (process.argv[1] === NodeURL.fileURLToPath(import.meta.url)) {
  await watchApp(
    "catalog.open-design",
    project + "-daemon-1",
    (info) => localApp(info) && info,
    (info) =>
      connect(
        info.Id,
        info.Config.Cmd?.some((arg) => arg.includes("pac-bin/adapter.mjs")) === true,
      ),
  );
}
