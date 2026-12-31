// oxlint-disable effecttsgo/node-builtin-import -- plain TypeScript sync engine outside the Effect runtime.
/**
 * What the last sync of a checkout put on a device, kept across ACO restarts, plus the check that
 * the device still has it. The epoch on the device only changes when something syncs: a file edited,
 * reverted or removed there by hand leaves it alone. So a snapshot read from disk is used only after
 * the device has hashed the files that would be skipped.
 */
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeZlib from "node:zlib";

const DIRECTORY = "computer-link-sync-snapshots";
const VERSION = 1;
export const MAX_SNAPSHOT_FILES = 32;
export const MAX_SNAPSHOT_BYTES = 8 * 1024 * 1024;

/** `mode` is the permission bits the file was sent with. */
export interface SavedFile {
  sha256: string;
  mode: number;
}

export interface SavedSnapshot {
  epochId: string;
  remoteRoot: string;
  files: Map<string, SavedFile>;
}

/** Project, checkout, device. */
export type SnapshotKey = readonly [string, string, string];

export class SyncSnapshotStore {
  private readonly dir: string;

  constructor(dataDir: string) {
    this.dir = NodePath.join(dataDir, DIRECTORY);
  }

  private file(key: SnapshotKey): string {
    const name = NodeCrypto.createHash("sha256").update(JSON.stringify(key)).digest("hex");
    return NodePath.join(this.dir, `${name}.json`);
  }

  /** Undefined for anything but a complete snapshot of this key: the caller then syncs in full. */
  async load(key: SnapshotKey): Promise<SavedSnapshot | undefined> {
    try {
      const file = this.file(key);
      if ((await NodeFS.promises.stat(file)).size > MAX_SNAPSHOT_BYTES) return undefined;
      const raw = JSON.parse(await NodeFS.promises.readFile(file, "utf8")) as Record<
        string,
        unknown
      >;
      if (raw.version !== VERSION || JSON.stringify(raw.key) !== JSON.stringify(key)) {
        return undefined;
      }
      if (typeof raw.epochId !== "string" || !raw.epochId) return undefined;
      if (typeof raw.remoteRoot !== "string" || !Array.isArray(raw.files)) return undefined;
      const files = new Map<string, SavedFile>();
      for (const [path, sha256, mode] of raw.files as unknown[][]) {
        if (typeof path !== "string" || typeof sha256 !== "string" || typeof mode !== "number") {
          return undefined;
        }
        files.set(path, { sha256, mode });
      }
      return { epochId: raw.epochId, remoteRoot: raw.remoteRoot, files };
    } catch {
      return undefined;
    }
  }

  /** Best effort: without the file the next restart syncs in full. */
  async save(key: SnapshotKey, snapshot: SavedSnapshot): Promise<void> {
    const file = this.file(key);
    const temporary = `${file}.${NodeCrypto.randomBytes(6).toString("hex")}.tmp`;
    try {
      const text = JSON.stringify({
        version: VERSION,
        key,
        epochId: snapshot.epochId,
        remoteRoot: snapshot.remoteRoot,
        files: Array.from(snapshot.files, ([path, f]) => [path, f.sha256, f.mode]),
      });
      if (Buffer.byteLength(text) > MAX_SNAPSHOT_BYTES) return;
      await NodeFS.promises.mkdir(this.dir, { recursive: true, mode: 0o700 });
      await NodeFS.promises.writeFile(temporary, text, { mode: 0o600, flag: "wx" });
      await NodeFS.promises.rename(temporary, file);
      await this.prune();
    } catch {
      await NodeFS.promises.rm(temporary, { force: true }).catch(() => undefined);
    }
  }

  /** Keeps the newest files, counting temporary ones a killed process left behind. */
  private async prune(): Promise<void> {
    const names = await NodeFS.promises.readdir(this.dir);
    if (names.length <= MAX_SNAPSHOT_FILES) return;
    const aged = await Promise.all(
      names.map(async (name) => {
        const path = NodePath.join(this.dir, name);
        const st = await NodeFS.promises.stat(path).catch(() => undefined);
        return { path, mtimeMs: st?.mtimeMs ?? 0 };
      }),
    );
    aged.sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (const { path } of aged.slice(MAX_SNAPSHOT_FILES)) {
      await NodeFS.promises.rm(path, { force: true });
    }
  }
}

/** Linux refuses a single argument of 128 KiB, and the whole script travels as one. */
const CHECK_COMMAND_MAX_BYTES = 96 * 1024;

/** What a check prints last, when the marker on the device is still the one the sync started from. */
const SAME_EPOCH = "same-epoch";

/**
 * `c <mode> <list>` prints one digest over the hashes of the listed files, in order; `d <list>` one
 * over the names of the listed folders. Anything missing, linked or with other permissions cuts the
 * list short, so the digest cannot match. With U set (plain ssh) the modes are what tar left there.
 */
const CHECK_SCRIPT = `H=sha256sum
command -v sha256sum >/dev/null 2>&1 || H='shasum -a 256'
S='stat -c %a'
$S . >/dev/null 2>&1 || S='stat -f %Lp'
export H S
[ "$(id -u)" != 0 ] || U=
l() { printf %s "$1" | base64 -d | gzip -dc; }
c() {
  W=$1
  [ -z "$U" ] || W=$(printf %o "$((0$1 & ~0$(umask)))")
  l "$2" | W=$W xargs -0 /bin/sh -c '
for f; do [ -f "$f" ] && [ ! -L "$f" ] || exit 255; done
[ "$($S "$@" | sort -u)" = "$W" ] || exit 255
$H "$@" | cut -c1-64' sh 2>/dev/null | $H | cut -c1-64
}
d() {
  l "$1" | xargs -0 /bin/sh -c '
for f; do [ -d "$f" ] && [ ! -L "$f" ] || exit 255; done
printf "%s\\n" "$@"' sh 2>/dev/null | $H | cut -c1-64
}
`;

export interface DeviceCheck {
  command: string;
  /** What the command prints when every listed file is as it was sent. */
  expected: string;
}

/**
 * Shell commands (macOS, Linux) that prove the device has exactly these files, in real folders, and
 * that nobody else synced there meanwhile. `epochId` is hex; `umask` is for files tar unpacked.
 */
export function planDeviceChecks(
  files: ReadonlyMap<string, SavedFile>,
  epochId: string,
  umask = false,
): DeviceCheck[] {
  const start = `${umask ? "U=1" : "U="}\n${CHECK_SCRIPT}`;
  const end = `grep -Fq ${epochId} .pac-sync-state && echo ${SAME_EPOCH}\n`;
  const room = CHECK_COMMAND_MAX_BYTES - start.length - end.length;
  const calls: { line: string; digest: string }[] = [];
  /** `rows` pairs each path with what the device prints for it. */
  const add = (call: string, rows: (readonly [path: string, printed: string])[]): void => {
    const list = NodeZlib.gzipSync(rows.map(([path]) => `${path}\0`).join("")).toString("base64");
    const line = `${call} ${list}\n`;
    if (line.length > room && rows.length > 1) {
      const half = rows.length >> 1;
      add(call, rows.slice(0, half));
      add(call, rows.slice(half));
      return;
    }
    const printed = rows.map(([, text]) => `${text}\n`).join("");
    calls.push({ line, digest: NodeCrypto.createHash("sha256").update(printed).digest("hex") });
  };

  const folders = new Set<string>();
  const byMode = new Map<number, [string, string][]>();
  for (const [path, { sha256, mode }] of files) {
    for (let at = path.lastIndexOf("/"); at > 0; at = path.lastIndexOf("/", at - 1)) {
      const folder = `./${path.slice(0, at)}`;
      if (folders.has(folder)) break;
      folders.add(folder);
    }
    const rows = byMode.get(mode) ?? [];
    rows.push([`./${path}`, sha256]);
    byMode.set(mode, rows);
  }
  if (folders.size > 0) {
    add(
      "d",
      Array.from(folders, (folder) => [folder, folder] as const),
    );
  }
  for (const [mode, rows] of byMode) add(`c ${mode.toString(8)}`, rows);

  const checks: DeviceCheck[] = [];
  let lines = "";
  let expected = "";
  const flush = () => {
    if (lines) checks.push({ command: start + lines + end, expected: expected + SAME_EPOCH });
    lines = expected = "";
  };
  for (const { line, digest } of calls) {
    if (lines.length + line.length > room) flush();
    lines += line;
    expected += `${digest}\n`;
  }
  flush();
  return checks;
}
