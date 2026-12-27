// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers, effecttsgo/global-date -- local filesystem sync for the OpenMausBot subprocess outside the Effect runtime.
/**
 * Mirrors workspace-level T3 provider sign-ins (Antigravity, Cursor / Grok Build) into OpenMausBot
 * and lists CLI home/key env vars to forward so Bots share the workspace's login state.
 */
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { request, type MausEndpoint } from "./openMausHost.ts";

/**
 * Harness CLI environment variables forwarded from the ACO server process to OpenMausBot so custom
 * home/config/key overrides stay aligned with the workspace.
 */
export const SHARED_AUTH_ENV_KEYS = [
  "GROK_HOME",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_STATE_HOME",
  "XDG_CACHE_HOME",
  "OPENCODE_HOME",
  "PI_CODING_AGENT_DIR",
  "KIMI_CODE_HOME",
  "FACTORY_HOME_OVERRIDE",
  "DSH_HOME",
  "HERMES_HOME",
  "CURSOR_API_KEY",
  "GROK_BUILD_API_KEY",
] as const;

export type SharedAuthInstanceId = "antigravity" | "grokBuild";

const ANTIGRAVITY_INSTANCE_HASH = NodeCrypto.createHash("sha256")
  .update("antigravity")
  .digest("hex");
const GROK_BUILD_INSTANCE_HASH = NodeCrypto.createHash("sha256").update("grokBuild").digest("hex");
const CURSOR_BINDING_HASH = NodeCrypto.createHash("sha256").update("6:cursorcursor").digest("hex");

const ANTIGRAVITY_TOKEN_FILES = ["antigravity-oauth-token", "acp_token.json"] as const;
const MAX_ANTIGRAVITY_TOKEN_BYTES = 256 * 1024;
const MAX_GROK_BUILD_CREDENTIAL_BYTES = 64_000;
const SYNC_MARKER_SUFFIX = ".pac-synced";

interface SyncTarget {
  instanceId: SharedAuthInstanceId;
  source: string;
  target: string;
  maxBytes: number;
  validate?: (bytes: Buffer) => boolean;
}

function sha256Hex(bytes: Buffer): string {
  return NodeCrypto.createHash("sha256").update(bytes).digest("hex");
}

function readRegularFile(path: string, maxBytes: number): Buffer | null {
  try {
    const stat = NodeFS.lstatSync(path);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size === 0 || stat.size > maxBytes) {
      return null;
    }
    return NodeFS.readFileSync(path);
  } catch {
    return null;
  }
}

/** No regular file is there: signed out, or replaced by something that is never followed. */
function isGone(path: string): boolean {
  try {
    return !NodeFS.lstatSync(path).isFile();
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "ENOENT" || code === "ENOTDIR";
  }
}

function ensurePrivateDir(dir: string): void {
  NodeFS.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stat = NodeFS.lstatSync(dir);
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw new Error(`Shared auth target directory must be a real directory: ${dir}`);
  }
  try {
    NodeFS.chmodSync(dir, 0o700);
  } catch {
    // Best effort on filesystems that ignore POSIX modes.
  }
}

function writePrivateAtomic(path: string, content: Buffer | string): void {
  const dir = NodePath.dirname(path);
  ensurePrivateDir(dir);
  const tmp = `${path}.tmp-${process.pid}-${NodeCrypto.randomBytes(6).toString("hex")}`;
  NodeFS.writeFileSync(tmp, content, { mode: 0o600 });
  try {
    try {
      NodeFS.chmodSync(tmp, 0o600);
    } catch {
      // Best effort.
    }
    NodeFS.renameSync(tmp, path);
  } catch (error) {
    try {
      NodeFS.rmSync(tmp, { force: true });
    } catch {
      // Ignore cleanup error.
    }
    throw error;
  }
}

function isValidGrokBuildCredential(bytes: Buffer): boolean {
  try {
    const parsed: unknown = JSON.parse(bytes.toString("utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return false;
    const record = parsed as Record<string, unknown>;
    const apiKey = typeof record.apiKey === "string" ? record.apiKey.trim() : "";
    if (!apiKey || apiKey.length > 4_096) return false;
    if (
      typeof record.apiKeyExpiresAtMs === "number" &&
      Number.isFinite(record.apiKeyExpiresAtMs) &&
      record.apiKeyExpiresAtMs <= Date.now()
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function syncTargets(t3StateDir: string, ombDataDir: string): SyncTarget[] {
  const t3AntigravityAcp = NodePath.join(
    t3StateDir,
    "providers",
    "antigravity",
    ANTIGRAVITY_INSTANCE_HASH,
    "antigravity-acp",
  );
  const ombAntigravityAcp = NodePath.join(
    ombDataDir,
    "providers",
    "antigravity",
    ANTIGRAVITY_INSTANCE_HASH,
    "antigravity-acp",
  );
  const targets: SyncTarget[] = ANTIGRAVITY_TOKEN_FILES.map((file) => ({
    instanceId: "antigravity" as const,
    source: NodePath.join(t3AntigravityAcp, file),
    target: NodePath.join(ombAntigravityAcp, file),
    maxBytes: MAX_ANTIGRAVITY_TOKEN_BYTES,
  }));
  targets.push({
    instanceId: "grokBuild",
    source: NodePath.join(t3StateDir, "secrets", `provider-auth-${CURSOR_BINDING_HASH}.bin`),
    target: NodePath.join(
      ombDataDir,
      "providers",
      "grok-build",
      GROK_BUILD_INSTANCE_HASH,
      "credentials.json",
    ),
    maxBytes: MAX_GROK_BUILD_CREDENTIAL_BYTES,
    validate: isValidGrokBuildCredential,
  });
  return targets;
}

function syncOne(item: SyncTarget): boolean {
  const markerPath = item.target + SYNC_MARKER_SUFFIX;
  const sourceBytes = readRegularFile(item.source, item.maxBytes);
  if (sourceBytes && (!item.validate || item.validate(sourceBytes))) {
    const existingTarget = readRegularFile(item.target, item.maxBytes);
    const sourceHash = sha256Hex(sourceBytes);
    if (existingTarget && sha256Hex(existingTarget) === sourceHash) {
      if (!NodeFS.existsSync(markerPath)) {
        try {
          writePrivateAtomic(markerPath, sourceHash);
        } catch {
          // Non-fatal marker update.
        }
      }
      return false;
    }
    // Engines renew their own copy in place. While the source is still the one already synced, a
    // different target is that renewal: overwriting it would trigger a re-probe that renews it
    // again, looping forever.
    if (
      existingTarget &&
      (!item.validate || item.validate(existingTarget)) &&
      readRegularFile(markerPath, 128)?.toString("utf8").trim() === sourceHash
    ) {
      return false;
    }
    writePrivateAtomic(item.target, sourceBytes);
    writePrivateAtomic(markerPath, sourceHash);
    return true;
  }

  // T3's copy expired while the engine kept renewing its own: that login is still good. A sign-out
  // removes the source and ends both.
  if (sourceBytes && NodeFS.existsSync(markerPath)) {
    const renewed = readRegularFile(item.target, item.maxBytes);
    const synced = readRegularFile(markerPath, 128)?.toString("utf8").trim();
    if (renewed && sha256Hex(renewed) !== synced && (!item.validate || item.validate(renewed)))
      return false;
  }

  // A source that cannot be read right now, or is being rewritten, is not a sign-out.
  if (!sourceBytes && !isGone(item.source)) return false;

  // Source is missing or invalid (e.g., user signed out in T3). Remove the synced copy only if PAC
  // created it, preserving any manually configured standalone credential.
  if (NodeFS.existsSync(markerPath)) {
    const hadTarget = NodeFS.existsSync(item.target);
    NodeFS.rmSync(item.target, { force: true });
    NodeFS.rmSync(markerPath, { force: true });
    return hadTarget;
  }
  return false;
}

/**
 * Mirrors T3's state-dir provider credentials into OpenMausBot's data directory.
 * Returns the OpenMausBot instance IDs whose credential files were added, updated or removed.
 */
export function syncSharedProviderAuth(input: {
  t3StateDir?: string | undefined;
  ombDataDir: string;
  log?: ((message: string, detail?: Record<string, unknown>) => void) | undefined;
}): { changed: SharedAuthInstanceId[] } {
  const t3StateDir = input.t3StateDir?.trim();
  if (!t3StateDir) return { changed: [] };
  const changed = new Set<SharedAuthInstanceId>();
  for (const item of syncTargets(t3StateDir, input.ombDataDir)) {
    try {
      if (syncOne(item)) changed.add(item.instanceId);
    } catch (error) {
      input.log?.("pac.omb: shared provider auth sync failed", {
        instanceId: item.instanceId,
        error: String(error),
      });
    }
  }
  return { changed: Array.from(changed) };
}

/**
 * Asks a running OpenMausBot instance to drop cached auth verdicts and re-probe models for the
 * given built-in instances after their shared credentials changed.
 */
export async function refreshSharedInstances(
  endpoint: MausEndpoint,
  instanceIds: readonly SharedAuthInstanceId[],
  options: {
    signal?: AbortSignal | undefined;
    log?: ((message: string, detail?: Record<string, unknown>) => void) | undefined;
  } = {},
): Promise<void> {
  const reqOpts = options.signal ? { signal: options.signal } : {};
  for (const instanceId of instanceIds) {
    if (options.signal?.aborted) return;
    const encoded = encodeURIComponent(instanceId);
    try {
      await request(endpoint, `instances/${encoded}/check`, {}, reqOpts);
    } catch (error) {
      options.log?.("pac.omb: instance auth check refresh failed", {
        instanceId,
        error: String(error),
      });
    }
    if (options.signal?.aborted) return;
    try {
      await request(endpoint, `instances/${encoded}/refresh-models`, {}, reqOpts);
    } catch (error) {
      options.log?.("pac.omb: instance model refresh failed", {
        instanceId,
        error: String(error),
      });
    }
  }
}

/**
 * Watches T3's credential directories so sign-ins and sign-outs in the workspace propagate to a
 * running OpenMausBot instance without restarting it.
 */
export function watchSharedProviderAuth(input: {
  t3StateDir?: string | undefined;
  ombDataDir: string;
  onChanged: (instanceIds: SharedAuthInstanceId[]) => void;
  log?: ((message: string, detail?: Record<string, unknown>) => void) | undefined;
  debounceMs?: number | undefined;
}): { close(): void } {
  const t3StateDir = input.t3StateDir?.trim();
  if (!t3StateDir) return { close() {} };

  const debounceMs = input.debounceMs ?? 300;
  const watchers = new Map<string, NodeFS.FSWatcher>();
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const antigravityDir = NodePath.join(
    t3StateDir,
    "providers",
    "antigravity",
    ANTIGRAVITY_INSTANCE_HASH,
    "antigravity-acp",
  );
  const watchCandidates = [
    t3StateDir,
    NodePath.join(t3StateDir, "secrets"),
    NodePath.join(t3StateDir, "providers"),
    NodePath.join(t3StateDir, "providers", "antigravity"),
    NodePath.join(t3StateDir, "providers", "antigravity", ANTIGRAVITY_INSTANCE_HASH),
    antigravityDir,
  ];

  const attachWatchers = () => {
    if (closed) return;
    for (const dir of watchCandidates) {
      if (watchers.has(dir) || !NodeFS.existsSync(dir)) continue;
      try {
        const watcher = NodeFS.watch(dir, () => {
          scheduleSync();
        });
        watcher.on("error", () => {
          watcher.close();
          watchers.delete(dir);
        });
        watchers.set(dir, watcher);
      } catch {
        // Directory may disappear or not support fs.watch; ignore.
      }
    }
  };

  const scheduleSync = () => {
    if (closed) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      if (closed) return;
      attachWatchers();
      const { changed } = syncSharedProviderAuth({
        t3StateDir,
        ombDataDir: input.ombDataDir,
        log: input.log,
      });
      if (changed.length > 0) input.onChanged(changed);
    }, debounceMs);
  };

  attachWatchers();
  // Cover a login between the initial credential scan and fs.watch becoming active.
  scheduleSync();

  return {
    close() {
      closed = true;
      if (timer) {
        clearTimeout(timer);
        timer = undefined;
      }
      for (const watcher of watchers.values()) {
        try {
          watcher.close();
        } catch {
          // Ignore close errors.
        }
      }
      watchers.clear();
    },
  };
}
