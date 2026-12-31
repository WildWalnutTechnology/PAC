// Loaded by the staged OpenMausBot server. PAC's HTTP tools and installed providers
// use host loopback, so restrict the data tree without changing the network or login.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

// oxlint-disable-next-line t3code/no-global-process-runtime -- This module runs inside the standalone upstream Node service, outside the ACO Effect runtime.
const platform = process.platform;
let policy;

export function configureMemoryFiles(dataDir, directChatOf) {
  const data = NodeFS.realpathSync(dataDir);
  const pac = process.env.PAC_OMB_VAULT_DIR;
  const root = pac ? NodeFS.realpathSync(pac) : data;
  if (
    root === NodePath.parse(root).root ||
    (root !== data && NodePath.join(root, "openmausbot", "home") !== data)
  )
    throw new Error("Unexpected PAC Bot data directory");
  policy = { data, root, directChatOf };
}

const validId = (id) => typeof id === "string" && /^[\w-]{1,128}$/.test(id);

function folders({ data, directChatOf }, turn, box) {
  const shares = [];
  const grant = (name, readOnly = false) => {
    const dir = NodePath.join(data, name);
    if (!NodeFS.existsSync(dir)) return;
    if (NodeFS.realpathSync(dir) !== dir || !NodeFS.lstatSync(dir).isDirectory())
      throw new Error("Invalid Bot workspace");
    shares.push({ dir, readOnly });
  };
  for (const name of ["providers", "tools", "skills", "attachments", "engines"])
    grant(name, name !== "providers" && name !== "engines");
  if (validId(turn?.botId) && validId(turn.threadId)) {
    const { botId, threadId } = turn;
    if (directChatOf(botId, threadId)) grant(NodePath.join("workspaces", botId));
    grant(NodePath.join("task-workspaces", botId, threadId));
    // Only the session directory selected by the Pi driver and Claude's per-turn hook.
    for (const file of box?.rw ?? []) {
      const relative = NodePath.relative(data, file);
      if (/^pi-sessions\/[\w-]+\/[a-f0-9]{64}$/.test(relative)) grant(relative);
    }
    for (const file of box?.ro ?? []) {
      const relative = NodePath.relative(data, file);
      if (/^hook-tokens\/[a-f0-9]+$/.test(relative)) grant(relative, true);
    }
  }
  return shares;
}

export function memoryLaunch(command, args, options, owner, turn) {
  if (owner !== "bot" && !options.botWork && !turn && !options.box) return [command, args];
  if (!policy) throw new Error("Bot memory isolation is not configured");
  const { root } = policy;
  const shares = folders(policy, turn, options.box);
  if (platform === "linux") {
    const mounts = [
      "--die-with-parent",
      "--unshare-user",
      "--unshare-pid",
      "--cap-drop",
      "ALL",
      "--bind",
      "/",
      "/",
      // A plain bind is mounted nodev, so shells could not open /dev/null.
      "--dev-bind",
      "/dev",
      "/dev",
      "--proc",
      "/proc",
      "--tmpfs",
      root,
    ];
    for (const { dir, readOnly } of shares)
      mounts.push(readOnly ? "--ro-bind" : "--bind", dir, dir);
    mounts.push("--remount-ro", root, "--chdir", options.cwd ?? "/", "--", command, ...args);
    return ["/usr/bin/bwrap", mounts];
  }
  if (platform === "darwin") {
    const below = (dir) => "(subpath " + JSON.stringify(dir) + ")";
    const deny = (operation, exceptions) =>
      "(deny " +
      operation +
      " (require-all " +
      below(root) +
      exceptions.map(({ dir }) => " (require-not " + below(dir) + ")").join("") +
      "))";
    const profile = [
      "(version 1)",
      "(allow default)",
      deny("file-read*", shares),
      deny(
        "file-write*",
        shares.filter((s) => !s.readOnly),
      ),
    ].join("\n");
    return ["/usr/bin/sandbox-exec", ["-p", profile, command, ...args]];
  }
  throw new Error("Bot memory isolation unavailable on this platform");
}
