// Create an offline reading copy while the source is stopped. The native backup remains authoritative.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

const hash = (str) => NodeCrypto.createHash("sha256").update(str).digest("hex");
const botPeer = (id) =>
  "bot-" + (/^[a-zA-Z0-9_-]+$/u.test(id) ? id : "~" + Buffer.from(id).toString("base64url"));
const label = (title, id) =>
  String(title || "Untitled")
    .replace(/[^\p{L}\p{N}_ -]+/gu, "-")
    .slice(0, 42)
    .trim() +
  "-" +
  hash(String(id)).slice(0, 16);

function stat(path) {
  return NodeFS.lstatSync(path, { throwIfNoEntry: false });
}

function check(path) {
  if (!stat(path)) return false;
  if (!stat(path).isFile() || NodeFS.realpathSync(path) !== path)
    throw new Error("Expected a regular source file without symbolic links.");
  return true;
}

function* files(root, subdir = "") {
  const dir = NodePath.join(root, subdir);
  if (!stat(dir)) return;
  if (!stat(dir).isDirectory() || NodeFS.realpathSync(dir) !== dir)
    throw new Error("Expected a physical source directory.");
  for (const entry of NodeFS.readdirSync(dir, { withFileTypes: true })) {
    const path = NodePath.join(subdir, entry.name);
    if (entry.isDirectory()) yield* files(root, path);
    else if (entry.isFile()) yield path;
  }
}

function readJson(path, fallback) {
  return check(path) ? JSON.parse(NodeFS.readFileSync(path, "utf8")) : fallback;
}

function save(path, bytes) {
  NodeFS.mkdirSync(NodePath.dirname(path), { recursive: true, mode: 0o700 });
  NodeFS.writeFileSync(path, bytes, { mode: 0o600, flag: "wx" });
}

function json(path, value) {
  save(path, JSON.stringify(value, null, 2) + "\n");
}

function lines(path, rows) {
  let count = 0;
  for (const row of rows) {
    if (!count) save(path, "");
    NodeFS.appendFileSync(path, JSON.stringify(row) + "\n");
    count++;
  }
  return count;
}

function database(file, read) {
  if (!check(file)) return false;
  for (const suffix of ["-wal", "-shm", "-journal"]) check(file + suffix);
  const db = new NodeSqlite.DatabaseSync(file, { readOnly: true });
  try {
    db.exec("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON;");
    const tables = new Set(
      db
        .prepare("SELECT name FROM sqlite_schema WHERE type='table'")
        .all()
        .map((row) => row.name),
    );
    read(db, tables);
    return true;
  } finally {
    db.close();
  }
}

function transcript(out, source, thread, messages) {
  const prefix = NodePath.join(out.destination, "sessions", source, label(thread.title, thread.id));
  save(prefix + ".md", `# ${thread.title || thread.id}\n\n`);
  save(prefix + ".jsonl", "");
  let count = 0;
  for (const row of messages) {
    const message = row.payload_json
      ? JSON.parse(row.payload_json)
      : row.json
        ? JSON.parse(row.json)
        : row;
    NodeFS.appendFileSync(prefix + ".jsonl", JSON.stringify(message) + "\n");
    const text = message.text ?? message.body ?? row.text ?? "";
    const sender = message.role ?? message.sender_label ?? row.role ?? "";
    const created = message.createdAt ?? message.created_at ?? row.created_at ?? message.at ?? "";
    NodeFS.appendFileSync(prefix + ".md", `## ${sender} · ${created}\n\n${text}\n\n`);
    for (const item of Array.isArray(message.attachments) ? message.attachments : []) {
      const name = item?.name || item?.id || item?.path;
      if (name) NodeFS.appendFileSync(prefix + ".md", `- ${name}\n`);
    }
    count++;
  }
  const path = NodePath.relative(out.destination, prefix);
  NodeFS.appendFileSync(
    out.sessions,
    JSON.stringify({ ...thread, source, path, messages: count }) + "\n",
  );
  out.counts.conversations++;
  out.counts.messages += count;
  if (thread.archivedAt) out.counts.archived++;
}

function t3(out, db, tables, version) {
  const v2 = tables.has("orchestration_v2_projection_threads");
  const threads = v2 ? "orchestration_v2_projection_threads" : "projection_threads";
  const messages = v2 ? "orchestration_v2_projection_messages" : "projection_thread_messages";
  if (tables.has("projection_projects")) {
    for (const project of db.prepare("SELECT * FROM projection_projects").iterate()) {
      if (project.owner_bot_id) out.owners.set(project.project_id, project.owner_bot_id);
    }
    lines(
      NodePath.join(out.destination, version, "projects.jsonl"),
      db.prepare("SELECT * FROM projection_projects WHERE deleted_at IS NULL").iterate(),
    );
  }
  if (tables.has(threads)) {
    const read = db.prepare(
      `SELECT * FROM ${messages} WHERE thread_id=? ORDER BY created_at, rowid`,
    );
    for (const row of db.prepare(`SELECT * FROM ${threads} WHERE deleted_at IS NULL`).iterate()) {
      transcript(
        out,
        version,
        {
          id: row.thread_id,
          title: row.title,
          projectId: row.project_id,
          botId: out.owners.get(row.project_id),
          archivedAt: row.archived_at,
          createdAt: row.created_at,
          updatedAt: row.updated_at,
        },
        read.iterate(row.thread_id),
      );
    }
  } else {
    out.warnings.push(`${version} has no supported conversation tables. See its native database.`);
  }
  if (tables.has("scheduled_tasks")) {
    out.counts.automations += lines(
      NodePath.join(out.destination, version, "automations.jsonl"),
      db
        .prepare(
          "SELECT task_id,title,prompt,enabled,schedule_json,project_id,thread_id,created_at,updated_at FROM scheduled_tasks",
        )
        .iterate(),
    );
  }
}

// Mirror the registry-folder read policy. On older versions registry.db is only a
// cache. Once the folder switches layout, that database owns the thread list.
function registry(base, kind) {
  const owners = readJson(NodePath.join(base, kind + "s.json"), []);
  const needsRows = owners.filter(
    (owner) =>
      "threadsIn" in owner || (!(kind === "group" && owner.dm) && !Array.isArray(owner.tasks)),
  );
  if (!needsRows.length) return owners;
  const marked = needsRows.some((owner) => "threadsIn" in owner);
  const available = database(NodePath.join(base, "registry.db"), (db, tables) => {
    if (!marked && db.prepare("PRAGMA user_version").get().user_version < 3) {
      const layout =
        tables.has("registry_meta") &&
        db.prepare("SELECT value FROM registry_meta WHERE key='layout'").get()?.value;
      if (!layout || layout === "json" || layout === '"json"') return;
    }
    const rows = db.prepare(
      "SELECT record FROM threads WHERE owner_kind=? AND owner_id=? ORDER BY seq",
    );
    for (const owner of needsRows) {
      owner.tasks = rows
        .all(kind, owner.id)
        .map((row) => JSON.parse(row.record))
        .filter((task) => task.deletedAt == null);
    }
  });
  if (marked && !available) throw new Error("Missing OpenMausBot thread registry.");
  return owners;
}

function agents(out, dataDir) {
  const base = NodePath.join(dataDir, "openmausbot", "home");
  const bots = NodePath.join(out.destination, "bots");
  const links = new Map();
  const memories = new Map();
  function agent(id) {
    const folder = NodePath.join(bots, label(id, id));
    memories.set("p" + hash(botPeer(id)), folder);
    return folder;
  }
  database(NodePath.join(dataDir, "bots.sqlite"), (db, tables) => {
    if (tables.has("bot")) {
      for (const row of db.prepare("SELECT * FROM bot WHERE deleted_at IS NULL").iterate()) {
        const folder = agent(row.bot_id);
        json(NodePath.join(folder, "pac.json"), row);
        if (tables.has("persona"))
          lines(
            NodePath.join(folder, "persona.jsonl"),
            db.prepare("SELECT * FROM persona WHERE bot_id=? ORDER BY version").iterate(row.bot_id),
          );
        if (tables.has("bot_session"))
          lines(
            NodePath.join(folder, "sessions.jsonl"),
            db.prepare("SELECT * FROM bot_session WHERE bot_id=?").iterate(row.bot_id),
          );
      }
    }
    if (tables.has("channel") && tables.has("message")) {
      const read = db.prepare(
        "SELECT * FROM message WHERE channel_id=? AND withdrawn=0 ORDER BY seq",
      );
      for (const row of db.prepare("SELECT * FROM channel WHERE deleted_at IS NULL").iterate())
        transcript(
          out,
          "channels",
          { id: row.channel_id, title: row.title, members: JSON.parse(row.bot_ids) },
          read.iterate(row.channel_id),
        );
    }
  });
  for (const bot of registry(base, "bot")) {
    const folder = agent(bot.id);
    const { id, name, title, description, soul, modelSelection, createdAt } = bot;
    json(NodePath.join(folder, "profile.json"), {
      id,
      name,
      title,
      description,
      soul,
      modelSelection,
      createdAt,
    });
    if (bot.threadId) links.set(bot.threadId, { botId: id, title: name });
    for (const task of bot.tasks ?? []) {
      links.set(task.threadId, {
        botId: id,
        title: task.title || name,
        archivedAt: task.archivedAt,
      });
    }
  }
  for (const room of registry(base, "group")) {
    const link = { groupId: room.id, members: room.memberIds, title: room.name };
    if (room.threadId) links.set(room.threadId, link);
    for (const task of room.tasks ?? [])
      links.set(task.threadId, {
        ...link,
        title: task.title || room.name,
        archivedAt: task.archivedAt,
      });
  }
  for (const [filename, key] of [
    ["routines", "routines"],
    ["routines-events", "routines"],
    ["webhooks", "webhooks"],
    ["webhooks-events", "webhooks"],
    ["app-triggers", "triggers"],
    ["app-triggers-events", "triggers"],
    ["calendar-calls", "calls"],
  ]) {
    const record = readJson(NodePath.join(base, filename + ".json"), []);
    const rows = Array.isArray(record) ? record : record[key];
    if (!Array.isArray(rows)) throw new Error("Cannot read Bot automations.");
    if (!rows.length) continue;
    // Do not duplicate sealed secrets, secret hashes or event payloads in the routing index.
    const records =
      key === "routines"
        ? rows
        : rows.map(({ id, name, title, enabled, botId, threadId, automationId, nextRunAt }) => ({
            id,
            name,
            title,
            enabled,
            botId,
            threadId,
            automationId,
            nextRunAt,
          }));
    json(
      NodePath.join(bots, (filename === "routines" ? "automations" : filename) + ".json"),
      records,
    );
    out.counts.automations += rows.length;
  }
  const done = new Set();
  database(NodePath.join(base, "messages.db"), (db) => {
    const rows = db.prepare("SELECT * FROM messages WHERE thread_id=? ORDER BY rowid");
    for (const { thread_id: id } of db
      .prepare("SELECT DISTINCT thread_id FROM messages")
      .iterate()) {
      transcript(out, "bots", { id, ...links.get(id) }, rows.iterate(id));
      done.add(id);
    }
  });
  for (const [id, thread] of links) {
    if (done.has(id) || !/^[\w-]+$/u.test(id)) continue;
    const legacy = readJson(NodePath.join(base, `messages-${id}.json`), null);
    if (legacy)
      transcript(out, "bots", { id, ...thread }, Array.isArray(legacy) ? legacy : legacy.messages);
  }
  for (const id of out.owners.values()) agent(id);
  for (const dir of ["workspaces", "task-workspaces"]) {
    const root = NodePath.join(base, dir);
    for (const file of files(root)) {
      const [id, ...parts] = file.split(NodePath.sep);
      const path = parts.join("/");
      if (dir === "workspaces" && !/^(?:MEMORY\.md|(?:memory|threads)\/.+\.md)$/u.test(path))
        continue;
      if (dir === "task-workspaces" && !/^[\w-]+\/(?:MEMORY\.md|memory\/.+\.md)$/u.test(path))
        continue;
      save(NodePath.join(agent(id), dir, ...parts), NodeFS.readFileSync(NodePath.join(root, file)));
      out.counts.memoryFiles++;
    }
  }
  const everos = NodePath.join(dataDir, "everos-v2");
  for (const file of files(everos)) {
    if (!file.endsWith(".md")) continue;
    const folder = file
      .split(NodePath.sep)
      .map((part) => memories.get(part))
      .find(Boolean);
    save(
      NodePath.join(folder ?? out.destination, "everos", file),
      NodeFS.readFileSync(NodePath.join(everos, file)),
    );
    out.counts.memoryFiles++;
  }
  out.counts.bots = memories.size;
  json(
    NodePath.join(bots, "partitions.json"),
    Array.from(memories, ([project, folder]) => ({
      project,
      folder: NodePath.relative(out.destination, folder),
    })),
  );
}

function csv(sheet, file) {
  const rows = new Map();
  let width = 0,
    height = 0;
  for (const [ref, value] of Object.entries(sheet.cells ?? {})) {
    const match = /^([A-Z]{1,3})([1-9][0-9]{0,6})$/u.exec(ref);
    if (!match) return false;
    const col = [...match[1]].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);
    const row = Number(match[2]);
    width = Math.max(width, col);
    height = Math.max(height, row);
    // A sparse cell near the edge must not expand into a multi-gigabyte CSV.
    if (width * height > 5_000_000) return false;
    if (!rows.has(row)) rows.set(row, new Map());
    const escaped = String(value ?? "").replaceAll('"', '""');
    const literal = typeof value === "string" && /^\s*[=+@-]/u.test(value);
    rows.get(row).set(col, '"' + (literal ? "'" : "") + escaped + '"');
  }
  save(file, "\uFEFF");
  let chunk = "";
  for (let i = 1; i <= height; i++) {
    const cells = Array(width).fill("");
    for (const [col, value] of rows.get(i) ?? []) cells[col - 1] = value;
    chunk += cells.join(",") + "\r\n";
    if (chunk.length >= 65536) {
      NodeFS.appendFileSync(file, chunk);
      chunk = "";
    }
  }
  if (chunk) NodeFS.appendFileSync(file, chunk);
  return true;
}

function eventIcs(event, stamp) {
  const escape = (s) =>
    String(s)
      .replaceAll("\\", "\\\\")
      .replace(/\r\n?|\n/g, "\\n")
      .replace(/[,;]/g, "\\$&");
  const date = (v) =>
    new Date(v)
      .toISOString()
      .replace(/[-:]/g, "")
      .replace(/\.\d+Z$/, "Z");
  const { allDay, start, end } = event;
  const until = allDay ? Date.parse(end || start) + 86400000 : end || Date.parse(start) + 3600000;
  const format = (v) => (allDay ? ";VALUE=DATE:" + date(v).slice(0, 8) : ":" + date(v));
  const parts = [
    "BEGIN:VEVENT",
    "UID:" + escape(event.id) + "@aco",
    "DTSTAMP:" + date(stamp),
    "DTSTART" + format(start),
    "DTEND" + format(until),
    "SUMMARY:" + escape(event.title),
    "DESCRIPTION:" + escape(event.notes || ""),
    "LOCATION:" + escape(event.location || ""),
    "END:VEVENT",
  ];
  return parts
    .map((part) => {
      let bytes = 0,
        text = "";
      for (const char of part) {
        const size = Buffer.byteLength(char);
        if (bytes + size > 75) {
          text += "\r\n ";
          bytes = 1;
        }
        text += char;
        bytes += size;
      }
      return text + "\r\n";
    })
    .join("");
}

function readEntry(fd, entry, output) {
  const buffer = Buffer.alloc(Math.min(1024 * 1024, entry.size));
  let position = 0;
  while (position < entry.size) {
    const count = NodeFS.readSync(
      fd,
      buffer,
      0,
      Math.min(buffer.length, entry.size - position),
      entry.start + position,
    );
    if (!count) throw new Error("Incomplete volume archive.");
    output(buffer.subarray(0, count));
    position += count;
  }
}

async function office(out, volumesDir) {
  if (!volumesDir) return;
  const inventory = readJson(NodePath.join(volumesDir, "inventory.json"), null);
  if (!inventory) return;
  const { tarEntries } = await import("./volumes.mjs");
  const apps = NodePath.join(out.destination, "apps");
  const calendar = NodePath.join(apps, "calendar.ics");
  const stamp = Date.now();
  const paper = NodePath.join(out.destination, ".openpaper.db");
  const folders = {
    "pac.docs": "docs",
    "pac.sheets": "workbooks",
    "pac.calendar": "events",
    "pac.board": "boards",
  };
  for (const volume of inventory.volumes) {
    if (volume.name.endsWith("-snapshot") || volume.labels?.["pac.snapshot.version"]) continue;
    const app =
      volume.labels?.["pac.app"] ?? volume.name.replace(/^pac-app-pac-([a-z]+)-data$/u, "pac.$1");
    if (!Object.hasOwn(folders, app) && app !== "pac.paper") continue;
    if (!/^volume-[0-9]+\.tar$/u.test(volume.file)) throw new Error("Invalid volume archive name.");
    const file = NodePath.join(volumesDir, volume.file);
    if (!check(file)) throw new Error("Missing app data during readable export.");
    const fd = NodeFS.openSync(file, "r");
    try {
      for (const entry of tarEntries(file)) {
        if (app === "pac.paper" && /^openpaper\.db(?:-wal)?$/u.test(entry.name)) {
          const target = paper + (entry.name.endsWith("-wal") ? "-wal" : "");
          save(target, "");
          readEntry(fd, entry, (data) => NodeFS.appendFileSync(target, data));
          continue;
        }
        if (
          !entry.name.startsWith(folders[app] + "/") ||
          entry.name.includes("/._") ||
          !/^[a-z]+\/[^/]+\.json$/u.test(entry.name)
        )
          continue;
        if (entry.size > 128 * 1024 * 1024) {
          out.warnings.push(
            `${volume.name} has a large record available in its original data volume only.`,
          );
          continue;
        }
        const data = Buffer.alloc(entry.size);
        let pos = 0;
        readEntry(fd, entry, (chunk) => {
          pos += chunk.copy(data, pos);
        });
        const row = JSON.parse(data.toString("utf8"));
        const base = NodePath.join(apps, folders[app], label(row.title, entry.name));
        if (app === "pac.docs") {
          const { id, title, parentId, createdAt, updatedAt, trashedAt } = row;
          json(base + ".json", { id, title, parentId, createdAt, updatedAt, trashedAt });
          out.counts.documents++;
        } else if (app === "pac.calendar") {
          const { id, title, start, end, allDay, notes, location } = row;
          json(base + ".json", { id, title, start, end, allDay, notes, location });
          if (!out.counts.events)
            save(calendar, "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//PAC//ACO//EN\r\n");
          NodeFS.appendFileSync(calendar, eventIcs(row, stamp));
          out.counts.events++;
        } else if (app === "pac.sheets") {
          save(base + ".json", data);
          for (const [index, sheet] of row.sheets.entries()) {
            const csvPath = NodePath.join(base, label(sheet.name, index) + ".csv");
            if (!csv(sheet, csvPath))
              out.warnings.push(
                `CSV skipped for a sparse or unsupported sheet in ${NodePath.relative(out.destination, base)}.json`,
              );
          }
          out.counts.workbooks++;
        } else {
          save(base + ".json", data);
          out.counts.boards++;
        }
      }
    } finally {
      NodeFS.closeSync(fd);
    }
  }
  if (out.counts.events) NodeFS.appendFileSync(calendar, "END:VCALENDAR\r\n");
  if (stat(paper)) {
    try {
      database(paper, (db) => {
        for (const row of db
          .prepare("SELECT id,name,doc_json FROM docs WHERE trashed=0")
          .iterate()) {
          json(
            NodePath.join(apps, "paper", label(row.name, row.id) + ".json"),
            JSON.parse(row.doc_json),
          );
          out.counts.designs++;
        }
      });
    } finally {
      for (const suffix of ["", "-wal", "-shm"]) NodeFS.rmSync(paper + suffix, { force: true });
    }
  }
}

function* inventory(root, pattern) {
  for (const file of files(root)) {
    if (!pattern || pattern.test(file)) yield { file, bytes: stat(NodePath.join(root, file)).size };
  }
}

export async function writeReadable({ home, dataDir, t3BaseDir, destination, volumesDir }) {
  // Resolve OS aliases such as /var once. Reject links within any of the input trees.
  const root = NodeFS.realpathSync(home);
  const underHome = (source) => {
    const name = NodePath.relative(home, source);
    if (name === ".." || name.startsWith(".." + NodePath.sep))
      throw new Error("Invalid ACO data directory.");
    return NodePath.join(root, name);
  };
  const base = underHome(t3BaseDir);
  const data = underHome(dataDir);
  NodeFS.mkdirSync(destination, { mode: 0o700 });
  const out = {
    destination: NodeFS.realpathSync(destination),
    owners: new Map(),
    sessions: NodePath.join(destination, "sessions", "index.jsonl"),
    counts: {
      conversations: 0,
      archived: 0,
      messages: 0,
      bots: 0,
      memoryFiles: 0,
      automations: 0,
      skills: 0,
      attachments: 0,
      documents: 0,
      markdown: 0,
      presentations: 0,
      workbooks: 0,
      events: 0,
      boards: 0,
      designs: 0,
    },
    warnings: [],
  };
  const { counts, warnings } = out;
  try {
    save(out.sessions, "");
    const user = NodePath.join(base, "userdata");
    for (const name of ["statev2", "state"])
      database(NodePath.join(user, name + ".sqlite"), (db, tables) => t3(out, db, tables, name));
    counts.attachments = lines(
      NodePath.join(destination, "attachments.jsonl"),
      inventory(NodePath.join(user, "attachments")),
    );
    agents(out, data);
    for (const folder of ["skills", "skills-disabled"]) {
      const source = NodePath.join(root, ".pac", folder);
      for (const file of files(source)) {
        if (!file.endsWith(".md")) continue;
        save(
          NodePath.join(destination, folder, file),
          NodeFS.readFileSync(NodePath.join(source, file)),
        );
        if (file.endsWith("SKILL.md")) counts.skills++;
      }
    }
    database(NodePath.join(data, "memory.sqlite"), (db, tables) => {
      if (tables.has("skill_disabled"))
        counts.skills += lines(
          NodePath.join(destination, "skills-disabled.jsonl"),
          db.prepare("SELECT * FROM skill_disabled").iterate(),
        );
    });
    counts.markdown = lines(
      NodePath.join(destination, "apps", "markdown.jsonl"),
      inventory(NodePath.join(root, "文档"), /\.md$/iu),
    );
    counts.presentations = lines(
      NodePath.join(destination, "apps", "presentations.jsonl"),
      inventory(NodePath.join(root, "Documents", "演示文稿")),
    );
    await office(out, volumesDir && stat(volumesDir) ? NodeFS.realpathSync(volumesDir) : null);
    if (counts.documents)
      warnings.push(
        "Document text is in the home Markdown mirror where available. Versions, comments and non-mirrored documents require the native Docs volume.",
      );
    const result = { counts, warnings };
    json(NodePath.join(destination, "index.json"), result);
    save(
      NodePath.join(destination, "README.md"),
      `# ACO 离线阅读副本

先查看 index.json 中的数量和转换提示。可用文本编辑器打开 Markdown、JSON 和 JSONL。JSONL 每行一条独立记录。请妥善保管解密后的个人数据。

- 对话目录 sessions/index.jsonl 包含来源、原始 ID、归档时间和对应路径。每条对话的 Markdown 适合阅读，JSONL 保留消息数据。attachments.jsonl 记录主目录 .t3/userdata/attachments 中的附件。BOTS 原始附件在各自应用数据中。
- bots 目录按助手分开。partitions.json 列明独立的记忆分区。其他 EverOS 记忆按原有目录结构保留。技能的原始文件在主目录 .pac 中。
- apps 下的表格 CSV 将公式等潜在指令作为文本。工作簿 JSON 保留原公式及样式。日历可用 ICS 导入。画板和设计稿使用原生 JSON。
- 文档的 Markdown 镜像和图片位于主目录「文档」，以卷内的原始文档为准。PowerPoint 原件位于主目录 Documents/演示文稿。完整的版本、附件、权限和其他应用数据在原始卷中。
- 本目录供离线查看。恢复 ACO 时请使用完整的加密备份。
`,
    );
    return result;
  } catch (error) {
    NodeFS.rmSync(destination, { recursive: true, force: true });
    throw error;
  }
}
