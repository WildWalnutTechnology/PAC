// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- synchronous marker reads on the process hot path.
/**
 * Git for device link folders (`~/computers/<slug>/<name>`, marker `.pac-link.json`): the
 * repository is on the device, so source-control git runs there over `ssh <slug>` and device
 * paths in its output map back onto the link folder.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

const DEVICE_MARKER = ".pac-device.json";
const PROJECT_MARKERS = [".pac-link.json", ".kelaodeyun-project.json"] as const;

/** Same options as the computer-link service; the generated ssh config adds ControlMaster. */
const LINKED_DEVICE_SSH_OPTIONS = ["-o", "BatchMode=yes", "-o", "ConnectTimeout=10"] as const;

export interface LinkedDeviceFolder {
  /** ssh `Host` alias of the device. */
  readonly slug: string;
  /** `~/computers/<slug>/<name>` on this machine. */
  readonly localRoot: string;
  /** The project's path on the device, as linked (`/…`, `~` or `~/…`). */
  readonly remotePath: string;
  /** `/`-separated path of cwd below localRoot; empty for the root itself. */
  readonly subPath: string;
}

const MARKER_TTL_MS = 10_000;
const markerCache = new Map<string, { readonly at: number; readonly value: unknown }>();

const readJson = (file: string, now: number): unknown => {
  const cached = markerCache.get(file);
  if (cached && now - cached.at < MARKER_TTL_MS) return cached.value;
  let value: unknown = null;
  try {
    value = JSON.parse(NodeFS.readFileSync(file, "utf8"));
  } catch {
    value = null;
  }
  markerCache.set(file, { at: now, value });
  return value;
};

const SLUG = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;
/** POSIX device paths only: a Windows device's ssh shell does not take this quoting. */
const POSIX_REMOTE_PATH = /^(?:\/|~\/|~$)/u;

/** The link folder cwd is in, or null for any other folder. */
export function resolveLinkedDeviceFolder(
  cwd: string,
  options: { readonly home?: string; readonly now?: number; readonly sftp?: boolean } = {},
): LinkedDeviceFolder | null {
  if (!NodePath.isAbsolute(cwd)) return null;
  const computers = NodePath.join(options.home ?? NodeOS.homedir(), "computers");
  const relative = NodePath.relative(computers, NodePath.resolve(cwd));
  if (!relative || relative.startsWith("..") || NodePath.isAbsolute(relative)) return null;
  const [slug, name, ...rest] = relative.split(NodePath.sep);
  if (!slug || !name || !SLUG.test(slug) || rest.includes("..")) return null;
  const now = options.now ?? Date.now();
  const device = readJson(NodePath.join(computers, slug, DEVICE_MARKER), now);
  if (device === null || typeof device !== "object") return null;
  const deviceSlug = (device as { slug?: unknown }).slug;
  if (deviceSlug !== undefined && deviceSlug !== slug) return null;
  const localRoot = NodePath.join(computers, slug, name);
  for (const markerName of PROJECT_MARKERS) {
    const marker = readJson(NodePath.join(localRoot, markerName), now);
    const remotePath = (marker as { remotePath?: unknown } | null)?.remotePath;
    if (
      typeof remotePath === "string" &&
      remotePath.length <= 1024 &&
      (POSIX_REMOTE_PATH.test(remotePath) ||
        (options.sftp && /^[A-Za-z]:[\\/]/u.test(remotePath))) &&
      !/[\u0000-\u001f\u007f]/u.test(remotePath)
    ) {
      return { slug, localRoot, remotePath, subPath: rest.join("/") };
    }
  }
  return null;
}

/** Forgets cached markers; for tests and after linking or unlinking a project. */
export function clearLinkedDeviceMarkerCache(): void {
  markerCache.clear();
}

const singleQuote = (text: string): string => `'${text.replace(/'/gu, `'\\''`)}'`;
const doubleQuote = (text: string): string => `"${text.replace(/(["\\$`])/gu, "\\$1")}"`;

/** A device directory as a shell word: a leading `~` stays outside the quotes so it expands. */
export function remoteDirectoryWord(path: string): string {
  if (/^[A-Za-z0-9_./~:-]+$/u.test(path)) return path;
  if (path === "~") return "~";
  if (path.startsWith("~/")) return `~/${doubleQuote(path.slice(2))}`;
  return doubleQuote(path);
}

export const joinRemotePath = (root: string, subPath: string): string =>
  subPath === "" ? root : `${root.replace(/\/+$/u, "")}/${subPath}`;

/** Shell command printing the device's physical path of the link's root. */
const remoteRootProbeCommand = (folder: LinkedDeviceFolder): string =>
  `cd ${remoteDirectoryWord(folder.remotePath)} && pwd -P`;

/** Repository selectors and per-call tuning a git call may carry; everything else stays here. */
const FORWARDED_ENV = /^(?:GIT_[A-Z0-9_]+|LANGUAGE|LC_ALL)$/u;
const CONFIG_KEY = /^GIT_CONFIG_KEY_(\d+)$/u;

export interface RemoteGitInvocation {
  readonly _tag: "Remote";
  readonly command: "ssh";
  readonly args: ReadonlyArray<string>;
  /** Maps device paths in git's output back onto the link folder. */
  readonly translateOutput: (text: string) => string;
}

export interface UnsupportedRemoteGit {
  readonly _tag: "Unsupported";
  readonly detail: string;
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

/**
 * Replaces `from` with `to` where it is a whole path or a path prefix, so `/a/repo` does not
 * rewrite `/a/repo-2`.
 */
export const replacePathPrefix = (text: string, from: string, to: string): string =>
  from === "" || from === to
    ? text
    : text.replace(new RegExp(`${escapeRegExp(from)}(?=$|[/\\0\\n\\r\\t"' :])`, "gu"), to);

/**
 * Builds the ssh call that runs `git <args>` in the device's copy of cwd.
 * `remoteRoot` is the device's physical path of the link root (see remoteRootProbeCommand).
 * Fails when the call names a file on this machine (a scratch index, a private object store, a
 * worktree path): those features cannot reach the device's repository.
 */
export function buildRemoteGitInvocation(input: {
  readonly folder: LinkedDeviceFolder;
  readonly remoteRoot: string;
  readonly args: ReadonlyArray<string>;
  readonly env: NodeJS.ProcessEnv;
  readonly localPathPrefixes: ReadonlyArray<string>;
}): RemoteGitInvocation | UnsupportedRemoteGit {
  const { folder, remoteRoot } = input;
  const toRemote = (value: string) => replacePathPrefix(value, folder.localRoot, remoteRoot);
  // Paths in the link folder map onto the device; any other path here cannot.
  const namesLocalFile = (value: string) => {
    const outsideLink = replacePathPrefix(value, folder.localRoot, "");
    return input.localPathPrefixes.some((prefix) => prefix !== "" && outsideLink.includes(prefix));
  };

  const configArgs: string[] = [];
  const envWords: string[] = [];
  for (const [key, value] of Object.entries(input.env)) {
    if (value === undefined || !FORWARDED_ENV.test(key)) continue;
    if (key === "GIT_CONFIG_COUNT" || key.startsWith("GIT_CONFIG_VALUE_")) continue;
    // Bounds repository discovery by folders of this machine; the device has none of them.
    if (key === "GIT_CEILING_DIRECTORIES") continue;
    const configIndex = CONFIG_KEY.exec(key)?.[1];
    if (configIndex !== undefined) {
      // `-c` works whatever GIT_CONFIG_COUNT the device's environment has.
      const configValue = input.env[`GIT_CONFIG_VALUE_${configIndex}`] ?? "";
      if (namesLocalFile(configValue)) {
        return { _tag: "Unsupported", detail: `${value} names a file on the cloud computer.` };
      }
      configArgs.push("-c", `${value}=${toRemote(configValue)}`);
      continue;
    }
    if (namesLocalFile(value)) {
      return { _tag: "Unsupported", detail: `${key} names a file on the cloud computer.` };
    }
    envWords.push(`${key}=${singleQuote(toRemote(value))}`);
  }
  const args: string[] = [];
  for (const arg of input.args) {
    if (namesLocalFile(arg)) {
      return { _tag: "Unsupported", detail: "The command names a file on the cloud computer." };
    }
    args.push(toRemote(arg));
  }

  const directory = remoteDirectoryWord(joinRemotePath(remoteRoot, folder.subPath));
  const script = [
    `cd ${directory}`,
    "&&",
    "exec",
    ...(envWords.length > 0 ? ["env", ...envWords] : []),
    "git",
    ...[...configArgs, ...args].map(singleQuote),
  ].join(" ");

  const logicalRoot = folder.remotePath.startsWith("/") ? folder.remotePath : null;
  return {
    _tag: "Remote",
    command: "ssh",
    args: [...LINKED_DEVICE_SSH_OPTIONS, "--", folder.slug, script],
    translateOutput: (text) => {
      let translated = replacePathPrefix(text, remoteRoot, folder.localRoot);
      if (logicalRoot !== null && logicalRoot !== remoteRoot) {
        translated = replacePathPrefix(translated, logicalRoot, folder.localRoot);
      }
      return translated;
    },
  };
}

/** Paths that exist only on this machine: a git call naming one cannot run on the device. */
const localPathPrefixes = (): ReadonlyArray<string> => [NodeOS.homedir(), NodeOS.tmpdir()];

/**
 * Operations of the local search index (`WorkspaceSearchIndex.*`, the `WorkspaceEntries` scans
 * behind it) read this machine's files and must keep running here. Everything else asks about
 * the workspace, and a device link folder's workspace is the device's: the tree's ignore
 * labels, the file listing and the git state all come from the device's repository.
 */
export const isLocalOnlyGitOperation = (operation: string): boolean =>
  operation.startsWith("Workspace") &&
  operation !== "WorkspaceEntries.list" &&
  operation !== "WorkspaceEntries.listIgnoredFiles";

/** Synchronous check, so git calls outside link folders stay exactly as they were. */
export const isLinkedDeviceGitCall = (operation: string, cwd: string): boolean =>
  !isLocalOnlyGitOperation(operation) && resolveLinkedDeviceFolder(cwd) !== null;

export interface LinkedDeviceGitFailure {
  readonly _tag: "Failed";
  /** 255 when the device could not be reached, as ssh reports it; 128 otherwise, like git. */
  readonly exitCode: number;
  readonly stderr: string;
}

export interface LinkedDeviceGitCall extends RemoteGitInvocation {
  /** The ssh client runs here: the link folder exists on this machine, its subfolders may not. */
  readonly spawnCwd: string;
}

const REMOTE_ROOT_TTL_MS = 5 * 60_000;
const remoteRoots = new Map<string, { readonly root: string; readonly at: number }>();

export type RemoteRootProbe = (
  folder: LinkedDeviceFolder,
) => Promise<{ readonly code: number | null; readonly stdout: string; readonly stderr: string }>;

const probeRemoteRoot: RemoteRootProbe = (folder) =>
  new Promise((resolve) => {
    NodeChildProcess.execFile(
      "ssh",
      [...LINKED_DEVICE_SSH_OPTIONS, "--", folder.slug, remoteRootProbeCommand(folder)],
      { cwd: folder.localRoot, timeout: 15_000, maxBuffer: 64 * 1024, encoding: "utf8" },
      (error, stdout, stderr) => {
        const code = error === null ? 0 : typeof error.code === "number" ? error.code : null;
        resolve({ code, stdout, stderr });
      },
    );
  });

/** The device's physical path of the link root, so git's absolute paths can map back. */
async function resolveRemoteRoot(
  folder: LinkedDeviceFolder,
  probe: RemoteRootProbe = probeRemoteRoot,
): Promise<string | LinkedDeviceGitFailure> {
  const key = `${folder.slug}\0${folder.remotePath}`;
  const cached = remoteRoots.get(key);
  if (cached && Date.now() - cached.at < REMOTE_ROOT_TTL_MS) return cached.root;
  const result = await probe(folder);
  const root = result.code === 0 ? result.stdout.replace(/\r?\n$/u, "") : "";
  if (!root.startsWith("/") || /[\r\n]/u.test(root)) {
    const detail = result.stderr.trim();
    return {
      _tag: "Failed",
      exitCode: result.code === 0 || (result.code !== null && result.code !== 255) ? 128 : 255,
      stderr: `fatal: cannot reach ${folder.remotePath} on device ${folder.slug}${detail ? `: ${detail}` : "."}`,
    };
  }
  remoteRoots.set(key, { root, at: Date.now() });
  return root;
}

/** Forgets resolved device roots; for tests. */
export function clearLinkedDeviceRootCache(): void {
  remoteRoots.clear();
}

/**
 * How to run one git call: null when cwd is not a device link folder (run git here), the ssh
 * call that runs it on the device, or the failure to report instead of running anything.
 * `env` holds only the call's own git settings, never this machine's inherited environment.
 */
export async function prepareLinkedDeviceGit(input: {
  readonly operation: string;
  readonly cwd: string;
  readonly args: ReadonlyArray<string>;
  readonly env: NodeJS.ProcessEnv;
  readonly probe?: RemoteRootProbe;
}): Promise<LinkedDeviceGitCall | LinkedDeviceGitFailure | null> {
  if (isLocalOnlyGitOperation(input.operation)) return null;
  const folder = resolveLinkedDeviceFolder(input.cwd);
  if (folder === null) return null;
  const remoteRoot = await resolveRemoteRoot(folder, input.probe);
  if (typeof remoteRoot !== "string") return remoteRoot;
  const invocation = buildRemoteGitInvocation({
    folder,
    remoteRoot,
    args: input.args,
    env: input.env,
    localPathPrefixes: localPathPrefixes(),
  });
  if (invocation._tag === "Unsupported") {
    return {
      _tag: "Failed",
      exitCode: 128,
      stderr: `fatal: ${invocation.detail} This is not available for a project linked from a device.`,
    };
  }
  return { ...invocation, spawnCwd: folder.localRoot };
}
