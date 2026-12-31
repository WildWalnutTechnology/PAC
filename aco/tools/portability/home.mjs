// Identity and boot files are owned by the destination, even for an archive made by its owner.
import * as NodeFS from "node:fs";
import * as NodeCrypto from "node:crypto";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as NodeChildProcess from "node:child_process";
import { holdBots } from "./holdBots.mjs";

const transient = [
  "openmausbot-server.lease",
  "engine-runs",
  "listen-url.json",
  "engine-launches.json",
  "prepared-threads.json",
].map((name) => ".t3/pac/openmausbot/home/" + name);
// Rebuild paths and text from the incoming home. Never carry over the destination's old index.
transient.push(".t3/pac/file-search");
const retain = [
  ".local/state/aco-portability",
  ".local/state/aco-update",
  ".local/share/aco-portability",
  ".local/share/aco-components",
  ".local/share/pac-design-agents",
  ".local/share/pac-opentv-router",
  ".config/systemd",
  ".config/pac/cli.json",
  ".cache",
  ".t3/service.env",
  ".t3/runtime",
  ".t3/pac/exports",
  ".t3/pac/.aco-dispatch-paused",
  ".t3/pac/computer-link",
  ".t3/userdata/server-runtime.json",
  ".t3/userdata/environment-id",
  ".t3/userdata/anonymous-id",
  ...["sessions.json", "environment-id", ".backups"].map(
    (name) => ".t3/pac/openmausbot/home/" + name,
  ),
  ".t3/userdata/server-owner.sqlite",
  ".t3/userdata/server-owner-machines",
  ".ssh/authorized_keys",
  ".ssh/authorized_keys2",
  ".ssh/pac_device_access",
  ".ssh/pac_device_access.pub",
  ".ssh/pac_devices.conf",
  ".ssh/pac_known_hosts",
  ".ssh/pac_cloud_known_hosts",
  ".t3/caches",
  ".t3/tools",
  ".t3/userdata/logs",
  ".npm/_cacache",
  ".bun/install/cache",
  ".t3/pac/.aco-recovery.json",
  ".t3/.aco-recovery.json",
  ".t3/userdata/.aco-recovery.json",
  ".aco-recovery.json",
  ".t3/userdata/server-owner.sqlite-shm",
  ".t3/userdata/server-owner.sqlite-wal",
];
const ancestors = new Set(
  retain.flatMap((p) =>
    p
      .split("/")
      .slice(1)
      .map((_, i) =>
        p
          .split("/")
          .slice(0, i + 1)
          .join("/"),
      ),
  ),
);
const secrets = ".t3/userdata/secrets";
ancestors.add(secrets);
const stat = (path) => NodeFS.lstatSync(path, { throwIfNoEntry: false });
// An interrupted legacy theme install could leave a root-only mktemp
// directory in the home. Never delete it or infer ownership from its name.
export function legacyThemeStage(rel, info) {
  return (
    /^\.appearance-[a-zA-Z0-9]{6}$/u.test(rel) &&
    info?.uid === 0 &&
    info.isDirectory() &&
    (info.mode & 0o777) === 0o700
  );
}
export function excludeHome(name) {
  // Codex creates a fresh command shim directory and lock per running process.
  // Neither those links into /opt nor the stale locks can be reused after boot.
  if (
    /^(?:\.codex|\.t3\/pac\/openmausbot\/home\/providers\/[^/]+\/[0-9a-f]{64}\/codex)\/tmp\/arg0-linux\/codex-arg0[a-zA-Z0-9]{6}$/u.test(
      name,
    )
  )
    return true;
  if (name.startsWith(secrets + "/"))
    return !/^(?:source-control|github-token|bitbucket|mcp-env|mcp-project|mcp-client-oauth|provider-env|provider-auth|provider-config|usage-limit-source|text-generator|voice-cloud|device-host|simlock-device-host|issue-tracker)-[A-Za-z0-9_-]+\.bin$/.test(
      name.slice(secrets.length + 1),
    );
  return retain.includes(name) || transient.includes(name);
}

export function atomicJson(file, data) {
  const temp = file + ".tmp";
  NodeFS.rmSync(temp, { force: true });
  const fd = NodeFS.openSync(temp, "wx", 0o600);
  try {
    NodeFS.writeFileSync(fd, JSON.stringify(data));
    NodeFS.fsyncSync(fd);
  } finally {
    NodeFS.closeSync(fd);
  }
  NodeFS.renameSync(temp, file);
  const parent = NodeFS.openSync(NodePath.dirname(file), "r");
  try {
    NodeFS.fsyncSync(parent);
  } finally {
    NodeFS.closeSync(parent);
  }
}

function requireRegular(file) {
  const info = stat(file);
  if (!info?.isFile() || info.nlink !== 1 || NodeFS.realpathSync(file) !== file)
    throw new Error("Invalid database in ACO backup.");
}

export function ensureDirectories(home, importing = false) {
  if (!stat(home)?.isDirectory() || NodeFS.realpathSync(home) !== home)
    throw new Error("Invalid ACO home.");
  for (const rel of ancestors) {
    const dir = stat(NodePath.join(home, rel));
    if (dir && !dir.isDirectory()) throw new Error("Unsafe ACO directory: " + rel);
  }
  if (importing) {
    if (stat(NodePath.join(home, secrets)))
      for (const name of NodeFS.readdirSync(NodePath.join(home, secrets))) {
        const rel = NodePath.join(secrets, name);
        if (excludeHome(rel)) throw new Error("Unexpected machine credentials.");
        requireRegular(NodePath.join(home, rel));
      }
    for (const rel of [...retain, ...transient])
      if (stat(NodePath.join(home, rel))) throw new Error("Unexpected machine settings in backup.");
    for (const suffix of ["-wal", "-shm", "-journal"]) {
      for (const rel of core)
        if (stat(NodePath.join(home, rel) + suffix)) throw new Error("Unexpected SQLite sidecar.");
    }
  }
  requireRegular(NodePath.join(home, core[0]));
}

const core = [
  ".t3/userdata/statev2.sqlite",
  ".t3/userdata/state.sqlite",
  ".t3/pac/bots.sqlite",
  ".t3/pac/devices.sqlite",
];
const authTables = ["auth_sessions", "auth_pairing_links", "auth_connect_devices"];
const table = (db, name) =>
  db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);

// Match settings.py's factory launchers against system files and fixed commands.
// The checksum inside a user-writable launcher alone cannot prove its origin.
const shortcuts = new Map([
  ["软件管理.desktop", "/usr/local/share/applications/pac-software.desktop"],
  ["Blender.desktop", "/usr/local/share/applications/pac-blender.desktop"],
  ["Godot.desktop", "/usr/local/share/applications/pac-godot.desktop"],
  ["LibreOffice.desktop", "/usr/share/applications/libreoffice-startcenter.desktop"],
  ["Google Chrome.desktop", ["/usr/local/bin/pac-software --browser", "google-chrome"]],
  ["ImageMagick.desktop", ["/usr/bin/display-im7.q16 -nostdin %F", "display-im7.q16"]],
  [
    "FFmpeg.desktop",
    [
      "/usr/bin/xfce4-terminal --disable-server --title=FFmpeg --execute /usr/local/bin/pac-software --ffmpeg",
      "/opt/pac/desktop-apps/ffmpeg.svg",
    ],
  ],
]);

function factoryShortcut(folder, name) {
  const source = shortcuts.get(name);
  if (!source) return false;
  const file = NodePath.join(folder, name);
  const info = stat(file);
  if (!info?.isFile() || info.nlink !== 1 || info.size > 256 * 1024 || !(info.mode & 0o100))
    return false;
  const content = Array.isArray(source)
    ? Buffer.from(
        `[Desktop Entry]\nType=Application\nName=${name.slice(0, -8)}\nExec=${source[0]}\nIcon=${source[1]}\nTerminal=false\n`,
      )
    : NodeFS.readFileSync(source);
  const digest = NodeCrypto.createHash("sha256").update(content).digest("hex");
  const expected = Buffer.concat([Buffer.from("# PAC software " + digest + "\n"), content]);
  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = NodeFS.constants;
  const fd = NodeFS.openSync(file, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
  try {
    const current = NodeFS.fstatSync(fd);
    return (
      current.dev === info.dev &&
      current.ino === info.ino &&
      current.size === expected.length &&
      NodeFS.readFileSync(fd).equals(expected)
    );
  } finally {
    NodeFS.closeSync(fd);
  }
}

// The control plane already binds the new purchase and first registration.
// Independently refuse an unattended import after local use, even when the
// server still has a queued restore. Manual, confirmed imports are unaffected.
export function assertUnusedTarget(home, stagingId) {
  const used = () => {
    throw new Error("The recovery destination is already in use.");
  };
  ensureDirectories(home);
  const previous = NodePath.join(home, ".local/state/aco-portability/previous");
  if (stat(previous)) {
    if (!stagingId || !stat(previous).isDirectory()) used();
    const entries = NodeFS.readdirSync(previous);
    if (entries.length !== 1 || entries[0] !== stagingId) used();
  }
  for (const name of NodeFS.readdirSync(home)) {
    if (name.startsWith(".")) {
      if ([".env", ".git", ".aws", ".kube", ".gnupg"].includes(name)) used();
      continue;
    }
    const entry = NodePath.join(home, name);
    if (!stat(entry)?.isDirectory()) used();
    for (const file of NodeFS.readdirSync(entry)) {
      if (name !== "应用程序" || !factoryShortcut(entry, file)) used();
    }
  }
  const ssh = NodePath.join(home, ".ssh");
  if (stat(ssh) && NodeFS.readdirSync(ssh).some((name) => name.startsWith("id_"))) used();
  const keys = NodePath.join(home, secrets);
  if (stat(keys) && NodeFS.readdirSync(keys).some((name) => !excludeHome(secrets + "/" + name)))
    used();
  const check = (path, names) => {
    const file = NodePath.join(home, path);
    if (!stat(file)) return;
    requireRegular(file);
    const db = new NodeSqlite.DatabaseSync(file, { readOnly: true });
    try {
      db.exec("PRAGMA trusted_schema=OFF");
      for (const name of names) {
        if (table(db, name) && db.prepare("SELECT 1 FROM " + name + " LIMIT 1").get()) used();
      }
    } finally {
      db.close();
    }
  };
  for (const db of core.slice(0, 2))
    check(db, [
      "auth_sessions",
      "orchestration_v2_projection_messages",
      "projection_thread_messages",
      "scheduled_tasks",
    ]);
  check(".t3/pac/bots.sqlite", ["message", "bot_session"]);
  check(".t3/pac/devices.sqlite", ["device_job"]);
}

export function checkQueue(home) {
  const file = NodePath.join(home, ".t3/pac/devices.sqlite");
  if (!stat(file)) return;
  requireRegular(file);
  const db = new NodeSqlite.DatabaseSync(file, { readOnly: true });
  try {
    db.exec("PRAGMA trusted_schema=OFF");
    if (
      table(db, "device_job") &&
      db.prepare("SELECT 1 FROM device_job WHERE request_enc IS NOT NULL LIMIT 1").get()
    ) {
      throw new Error("Drain or cancel pending device jobs before transferring.");
    }
  } finally {
    db.close();
  }
}

// Never attach an incoming database to the live connection. Keep the destination
// account sessions (including the one performing this restore) and signing keys.
function retainAccess(current, incoming) {
  const original = new NodeSqlite.DatabaseSync(NodePath.join(current, core[0]), { readOnly: true });
  const copy = new NodeSqlite.DatabaseSync(NodePath.join(incoming, core[0]));
  try {
    original.exec("PRAGMA trusted_schema=OFF");
    copy.exec("PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=OFF; BEGIN");
    for (const name of authTables) {
      const exists = table(original, name);
      if (!table(copy, name)) {
        if (exists) throw new Error("Incompatible ACO authentication schema.");
        continue;
      }
      if (copy.prepare("SELECT 1 FROM sqlite_master WHERE type='trigger' AND tbl_name=?").get(name))
        throw new Error("Unexpected authentication trigger.");
      copy.exec("DELETE FROM " + name);
      if (!exists) continue;
      const columns = (db) =>
        db
          .prepare("PRAGMA table_info(" + name + ")")
          .all()
          .map((c) => c.name);
      const keys = columns(original);
      if (JSON.stringify(keys) !== JSON.stringify(columns(copy)))
        throw new Error("Incompatible ACO authentication schema.");
      const insert = copy.prepare(
        "INSERT INTO " + name + " VALUES (" + keys.map(() => "?").join(",") + ")",
      );
      const read = original.prepare("SELECT * FROM " + name);
      read.setReadBigInts(true);
      for (const row of read.iterate()) insert.run(...keys.map((k) => row[k]));
    }
    copy.exec("COMMIT");
  } finally {
    original.close();
    copy.close();
  }
}

// Reuse the updater's receipt isolation policy. The original databases and the
// encrypted input remain unchanged. The review list is saved with the rollback.
export async function prepareHome({ home, incoming, previous }) {
  ensureDirectories(home);
  ensureDirectories(incoming, true);
  checkQueue(home);
  checkQueue(incoming);
  const dataDir = NodePath.join(incoming, ".t3/pac");
  const actions = stat(dataDir) ? await holdBots({ dataDir }) : [];
  const dbs = core.filter((rel) => !!stat(NodePath.join(incoming, rel)));
  for (const rel of dbs) requireRegular(NodePath.join(incoming, rel));
  const helper = NodePath.join(import.meta.dirname, "data_snapshot.py");
  const policy = stat(helper) ? helper : NodePath.join(import.meta.dirname, "../data_snapshot.py");
  NodeChildProcess.execFileSync(
    "python3",
    [
      "-IB",
      "-c",
      `
import json, pathlib, runpy, sys
tool=runpy.run_path(sys.argv[1])
base=pathlib.Path(sys.argv[2])
with open(sys.argv[3],"x") as f:
    json.dump([tool["isolate"](base/name,name) for name in sys.argv[4:]], f)
`,
      policy,
      incoming,
      NodePath.join(previous, "review.json"),
      ...dbs,
    ],
    { stdio: "pipe", timeout: 600000 },
  );
  atomicJson(NodePath.join(previous, "bots.json"), actions);
  retainAccess(home, incoming);
}

// An undo record precedes each rename. Existing PAC bootstrap subdirectories are
// never replaced wholesale, so an interrupted switch can still boot the worker.
export function replaceHome({ home, incoming, previous }) {
  const journal = NodePath.join(previous, "moves.jsonl");
  const saved = NodePath.join(previous, "home");
  NodeFS.mkdirSync(saved, { mode: 0o700 });
  const move = (from, to, rel) => {
    const src = NodePath.join(from, rel),
      dst = NodePath.join(to, rel);
    NodeFS.mkdirSync(NodePath.dirname(dst), { recursive: true, mode: 0o700 });
    if (stat(dst)) throw new Error("Destination changed during restore.");
    NodeFS.appendFileSync(journal, JSON.stringify({ rel, save: to === saved }) + "\n", {
      flush: true,
      mode: 0o600,
    });
    NodeFS.renameSync(src, dst);
  };
  const swap = (parent) => {
    const before = NodePath.join(home, parent),
      after = NodePath.join(incoming, parent);
    const names = new Set([
      ...NodeFS.readdirSync(before),
      ...(stat(after) ? NodeFS.readdirSync(after) : []),
    ]);
    for (const name of names) {
      const rel = NodePath.join(parent, name);
      if (excludeHome(rel) && !transient.includes(rel)) continue;
      const src = NodePath.join(incoming, rel),
        dst = NodePath.join(home, rel);
      if (!parent && legacyThemeStage(rel, stat(dst))) {
        if (stat(src)) throw new Error("An old theme installer directory conflicts with " + rel);
        continue;
      }
      if (ancestors.has(rel)) {
        if (!stat(dst)) NodeFS.mkdirSync(dst, { mode: 0o700 });
        swap(rel);
        continue;
      }
      if (stat(dst)) move(home, saved, rel);
      if (stat(src)) move(incoming, home, rel);
    }
  };
  swap("");
}

export function undoHome({ home, incoming, previous }) {
  const journal = NodePath.join(previous, "moves.jsonl");
  if (!stat(journal)) return;
  const saved = NodePath.join(previous, "home");
  const entries = NodeFS.readFileSync(journal, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  for (const { rel, save } of entries.reverse()) {
    if (
      !rel ||
      rel.split("/").some((p) => !p || p === "." || p === "..") ||
      (excludeHome(rel) && !transient.includes(rel)) ||
      ancestors.has(rel)
    )
      throw new Error("Invalid rollback entry.");
    const src = NodePath.join(save ? saved : home, rel),
      dst = NodePath.join(save ? home : incoming, rel);
    if (!stat(src)) continue;
    if (stat(dst)) {
      // On recovery the second half of this pair may already have run.
      if (!save && !stat(NodePath.join(saved, rel))) continue;
      if (!save) throw new Error("Rollback destination changed.");
      const residue = NodePath.join(previous, "incomplete", rel);
      NodeFS.mkdirSync(NodePath.dirname(residue), { recursive: true, mode: 0o700 });
      if (stat(residue)) throw new Error("Rollback needs review.");
      NodeFS.renameSync(dst, residue);
    }
    NodeFS.mkdirSync(NodePath.dirname(dst), { recursive: true, mode: 0o700 });
    NodeFS.renameSync(src, dst);
  }
}
