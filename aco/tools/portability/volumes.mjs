// Pre-copy immutable images while apps run. Only the isolated helper sees the
// volume contents, after all writers stop. Nothing in the backup runs on the host.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as NodeStreamPromises from "node:stream/promises";

const projectKey = "com.docker.compose.project";
const helperTag = "busybox:1.36";
const imageId = /^sha256:[a-f0-9]{64}$/;
const appId = /^[a-z0-9][a-z0-9._-]{0,62}$/;
const project = /^pac-app-[a-z0-9][a-z0-9-]{0,49}$/;
const namePattern = /^pac-app-[a-z0-9][a-zA-Z0-9_.-]{1,248}$/;
const appProject = (id) =>
  "pac-app-" +
  id
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 50)
    .replace(/-+$/, "");
const lines = (value) => value.trim().split("\n").filter(Boolean);

function check(condition, message = "Invalid ACO application backup") {
  if (!condition) throw new Error(message);
}

// Keep space for restarting the original and persisting its receipt. The
// encrypted packer has its own reserve, but image and volume tar files come first.
async function saveTar(child, output) {
  try {
    const folder = NodePath.dirname(output);
    async function* guarded(input) {
      let remaining = 0;
      for await (const chunk of input) {
        if (remaining < chunk.length) {
          const disk = NodeFS.statfsSync(folder);
          remaining = Math.min(8 * 1024 ** 2, disk.bavail * disk.bsize - 256 * 1024 ** 2);
          check(remaining >= chunk.length, "Not enough disk space to back up applications.");
        }
        remaining -= chunk.length;
        yield chunk;
      }
    }
    await NodeStreamPromises.pipeline(
      child.stdout,
      guarded,
      NodeFS.createWriteStream(output, { flags: "wx", mode: 0o600 }),
    );
  } catch (error) {
    child.kill();
    throw error;
  }
}

async function docker(args, { output, input, stream, signal } = {}) {
  const fd = input ? NodeFS.openSync(input, "r") : undefined;
  let child;
  try {
    child = NodeChildProcess.spawn(process.env.PAC_DOCKER_BIN || "docker", args, {
      stdio: [stream ? "pipe" : input ? fd : "ignore", "pipe", "pipe"],
      timeout: input || output || stream ? 3_600_000 : 300_000,
      signal,
    });
  } finally {
    if (fd !== undefined) NodeFS.closeSync(fd);
  }
  let stdout = "";
  let stderr = "";
  if (!output)
    child.stdout.setEncoding("utf8").on("data", (chunk) => {
      if (stdout.length > 16 * 1024 * 1024) child.kill();
      else stdout += chunk;
    });
  child.stderr.setEncoding("utf8").on("data", (chunk) => {
    stderr = (stderr + chunk).slice(-512);
  });
  const done = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) => {
      if (code === 0) resolve(stdout.trim());
      else
        reject(
          Object.assign(new Error(`Docker ${args[0]} failed`), {
            missing: /No such (image|object)/i.test(stderr),
          }),
        );
    });
  });
  if (!stream && !output) return done;
  const [command, write] = await Promise.allSettled([
    done,
    output ? saveTar(child, output) : NodeStreamPromises.pipeline(stream, child.stdin),
  ]);
  if (output && write.status === "rejected") throw write.reason;
  if (command.status === "rejected") throw command.reason;
  if (write.status === "rejected") throw write.reason;
  return command.value;
}

function registryApps(dataDir) {
  const file = NodePath.join(dataDir, "registry.sqlite");
  if (!NodeFS.lstatSync(file, { throwIfNoEntry: false })) return [];
  check(NodeFS.lstatSync(file).isFile());
  const db = new NodeSqlite.DatabaseSync(file, { readOnly: true });
  try {
    db.exec("PRAGMA trusted_schema=OFF");
    const present = (table) =>
      db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
    const apps = present("apps")
      ? db
          .prepare("SELECT id,manifest FROM apps")
          .all()
          .filter((row) => JSON.parse(row.manifest).kind !== "link")
      : [];
    if (present("retained_custom_apps"))
      apps.push(...db.prepare("SELECT id FROM retained_custom_apps").all());
    return apps;
  } finally {
    db.close();
  }
}

function managedVolume(name, labels) {
  if (typeof name !== "string") return false;
  if (name === "pac-linux-shared") return labels?.["pac.shared"] === "linux";
  if (!namePattern.test(name)) return false;
  const id = labels?.["pac.app"];
  const group = labels?.[projectKey];
  if (group) return project.test(group) && name.startsWith(group + "_");
  if (!appId.test(id ?? "")) return false;
  const prefix = appProject(id);
  return (
    name.startsWith(prefix + "-") || (name.startsWith(prefix + "_") && name.endsWith("-snapshot"))
  );
}

function labelsFor(input) {
  const labels = {};
  for (const key of [
    "pac.app",
    "pac.shared",
    "pac.snapshot.version",
    projectKey,
    "com.docker.compose.volume",
    "com.docker.compose.version",
    "com.docker.compose.config-hash",
  ]) {
    const value = input?.[key];
    if (value !== undefined) {
      check(typeof value === "string" && value.length < 512 && !/[\x00-\x1f]/.test(value));
      labels[key] = value;
    }
  }
  return labels;
}

function local(volume) {
  check(
    volume.Driver === "local" && Object.keys(volume.Options ?? {}).length === 0,
    `Unsupported external Docker volume: ${volume.Name}`,
  );
}

async function discover(run, dataDir) {
  const apps = registryApps(dataDir);
  let names;
  try {
    names = lines(await run(["volume", "ls", "-q"]));
  } catch (error) {
    if (error.code === "ENOENT" && !apps.length) return { volumes: [], containers: [], images: [] };
    throw error;
  }
  const volumes = [];
  for (const name of names
    .filter((n) => n.startsWith("pac-app-") || n === "pac-linux-shared")
    .sort()) {
    const [item] = JSON.parse(await run(["volume", "inspect", name]));
    if (!managedVolume(name, item.Labels)) {
      check(
        !apps.some(
          ({ id }) =>
            name.startsWith(appProject(id) + "-") || name.startsWith(appProject(id) + "_"),
        ),
        `Cannot confirm ownership of an installed app volume: ${name}`,
      );
      continue;
    }
    local(item);
    volumes.push({ name, labels: labelsFor(item.Labels), file: `volume-${volumes.length}.tar` });
  }
  const selected = new Set(volumes.map((v) => v.name));
  const containers = [];
  const images = new Map();
  for (const id of lines(
    await run(["container", "ls", "-aq", "--no-trunc", "--filter", "label=pac.app"]),
  )) {
    check(/^[a-f0-9]{64}$/.test(id));
    const [item] = JSON.parse(await run(["container", "inspect", id]));
    const mounted = item.Mounts.filter((m) => m.Type === "volume").map((m) => m.Name);
    const app = item.Config.Labels?.["pac.app"];
    const name = item.Name.slice(1);
    if (
      !appId.test(app ?? "") ||
      !(name === appProject(app) || item.Config.Labels[projectKey] === appProject(app))
    ) {
      check(!mounted.some((v) => selected.has(v)), "Another container uses an ACO volume");
      continue;
    }
    check(
      mounted.every((v) => selected.has(v)),
      `Unmanaged or anonymous volume for ${app}`,
    );
    check(!item.State.Paused && !item.State.Restarting && !item.State.Dead, `Unstable app: ${app}`);
    const always = item.HostConfig?.RestartPolicy?.Name === "always";
    // Compose services and stateful workloads may need a long flush. Preserve
    // their grace period and always defer to an explicit Docker stop policy.
    const simpleServer = ["httpd", "nginx", "caddy"].includes(NodePath.basename(item.Path ?? ""));
    const longGrace =
      item.Config.StopTimeout == null &&
      (Boolean(item.Config.Labels[projectKey]) || (mounted.length > 0 && !simpleServer));
    containers.push({ id, app, name, running: item.State.Running, always, longGrace });
    const ref = item.Config.Image;
    // Digest-pinned catalog images are pulled by the manager using their original
    // manifests. Locally built and private tags may no longer exist upstream.
    if (!ref.includes("@sha256:") && !app.startsWith("pac.")) {
      check(
        imageId.test(item.Image) && (!images.has(ref) || images.get(ref).id === item.Image),
        `Cannot resolve the installed image for ${app}`,
      );
      if (!images.has(ref))
        images.set(ref, { app, ref, id: item.Image, file: `image-${images.size}.tar` });
    }
  }
  const owners = new Set(containers.map((c) => c.id));
  for (const name of selected) {
    const attached = await run([
      "container",
      "ls",
      "-aq",
      "--no-trunc",
      "--filter",
      "volume=" + name,
    ]);
    check(
      lines(attached).every((id) => owners.has(id)),
      "Another container uses an ACO volume",
    );
  }
  for (const row of apps) {
    const manifest = row.manifest && JSON.parse(row.manifest);
    if (
      manifest?.runtime?.image &&
      !row.id.startsWith("pac.") &&
      !manifest.runtime.image.includes("@sha256:") &&
      !images.has(manifest.runtime.image)
    ) {
      const ref = manifest.runtime.image;
      check(validTag(ref));
      const id = await getImage(run, ref);
      check(id, `Missing image for ${row.id}`);
      images.set(ref, { app: row.id, ref, id, file: `image-${images.size}.tar` });
    }
  }
  return { volumes, containers, images: [...images.values()] };
}

async function getImage(run, ref) {
  try {
    const id = await run(["image", "inspect", "--format", "{{.Id}}", ref]);
    check(imageId.test(id));
    return id;
  } catch (error) {
    if (error.missing) return null;
    throw error;
  }
}

// docker load can convert an OCI manifest to Docker v2. The manifest ID then
// changes even when the image the app actually executes is identical.
async function imageContent(run, id) {
  const [item] = JSON.parse(await run(["image", "inspect", id]));
  const layers = item.RootFS?.Layers;
  check(
    item.Id === id && item.Config && Array.isArray(layers) && layers.every((l) => imageId.test(l)),
  );
  const config = JSON.stringify(
    [item.Os, item.Architecture, item.Variant, item.Config, layers],
    (_, value) =>
      value && typeof value === "object" && !Array.isArray(value)
        ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
        : value,
  );
  return "sha256:" + NodeCrypto.createHash("sha256").update(config).digest("hex");
}

async function helper(run) {
  let id = await getImage(run, helperTag);
  if (!id) {
    await run(["pull", helperTag]);
    id = await getImage(run, helperTag);
  }
  check(id, "Docker volume helper unavailable");
  return id;
}

async function transfer(run, image, name, file, restore = false) {
  const args = [
    "run",
    "--rm",
    "--network",
    "none",
    "--read-only",
    "--security-opt",
    "no-new-privileges",
    "--cap-drop",
    "ALL",
    "--cap-add",
    "DAC_OVERRIDE",
    "--pids-limit",
    "32",
    "--mount",
    `type=volume,source=${name},target=/data,volume-nocopy${restore ? "" : ",readonly"}`,
  ];
  if (restore) {
    await run(
      [
        ...args,
        "-i",
        "--cap-add",
        "CHOWN",
        "--cap-add",
        "FOWNER",
        "--entrypoint",
        "sh",
        image,
        "-ec",
        "cd /data && find . -mindepth 1 -delete && tar xpf -",
      ],
      { input: file },
    );
  } else {
    await run([...args, "--entrypoint", "tar", image, "cf", "-", "-C", "/data", "."], {
      output: file,
    });
  }
}

function validTag(tag) {
  return (
    typeof tag === "string" && /^[a-z0-9][a-zA-Z0-9.:/_-]{0,300}$/.test(tag) && !imageId.test(tag)
  );
}

function fileAt(dir, name) {
  const file = NodePath.join(dir, name);
  const info = NodeFS.lstatSync(file);
  check(info.isFile() && info.nlink === 1 && info.size > 0);
  return file;
}

function readInventory(dir) {
  check(NodeFS.lstatSync(dir).isDirectory());
  const file = fileAt(dir, "inventory.json");
  check(NodeFS.lstatSync(file).size <= 8 * 1024 * 1024);
  const record = JSON.parse(NodeFS.readFileSync(file, "utf8"));
  check(
    record.version === 1 &&
      Array.isArray(record.volumes) &&
      Array.isArray(record.containers) &&
      Array.isArray(record.images),
  );
  const names = new Set();
  for (const c of record.containers) {
    check(typeof c.app === "string" && appId.test(c.app) && typeof c.running === "boolean");
  }
  for (const [i, v] of record.volumes.entries()) {
    v.labels = labelsFor(v.labels);
    check(v.file === `volume-${i}.tar` && managedVolume(v.name, v.labels) && !names.has(v.name));
    names.add(v.name);
    fileAt(dir, v.file);
  }
  for (const [i, v] of record.images.entries()) {
    check(
      v.file === `image-${i}.tar` &&
        validTag(v.ref) &&
        imageId.test(v.id) &&
        (v.content === undefined || imageId.test(v.content)) &&
        appId.test(v.app) &&
        !v.app.startsWith("pac."),
    );
    fileAt(dir, v.file);
  }
  return record;
}

async function resume(run, containers) {
  const failed = [];
  for (const { id, app, always, running } of containers) {
    try {
      check(/^[a-f0-9]{64}$/.test(id));
      const [info] = JSON.parse(await run(["container", "inspect", id]));
      check(typeof app === "string" && appId.test(app) && info.Config.Labels?.["pac.app"] === app);
      if (running && !info.State.Running) await run(["start", id]);
      if (always && info.HostConfig.RestartPolicy.Name !== "always")
        await run(["update", "--restart=always", id]);
    } catch {
      failed.push(app);
    }
  }
  check(failed.length === 0, `Could not restart apps: ${failed.join(", ")}`);
}

// Only for a source-side directory created by this process, never an imported archive.
export async function resumeVolumes({ dir, run = docker }) {
  const file = fileAt(dir, "stopped.json");
  await resume(run, JSON.parse(NodeFS.readFileSync(file, "utf8")));
}

async function saveImage(run, dir, image) {
  check(validTag(image.ref));
  image.content = await imageContent(run, image.id);
  await run(["image", "save", image.id], { output: NodePath.join(dir, image.file) });
}

// This cache never comes from an archive. A changed Docker tag, file, or
// inventory order during pre-copy must not select the wrong image at cutover.
function imageStamp(file) {
  const info = NodeFS.lstatSync(file, { bigint: true });
  check(info.isFile() && info.nlink === 1n && info.size > 0n);
  return [info.dev, info.ino, info.size, info.ctimeNs].join(":");
}

export async function prepareVolumeImages({
  dir,
  home,
  dataDir = NodePath.join(home, ".t3/pac"),
  run = docker,
}) {
  const { images, volumes } = await discover(run, dataDir);
  if (volumes.length) await helper(run);
  NodeFS.mkdirSync(dir, { mode: 0o700 });
  try {
    for (const image of images) {
      await saveImage(run, dir, image);
      image.stamp = imageStamp(NodePath.join(dir, image.file));
    }
    return { identity: localIdentity(dir), images };
  } catch (error) {
    NodeFS.rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}

async function stopApps(run, running, stopped) {
  // Keep the order within a Compose application. Drain every in-flight stop
  // before attempting a restart, even if a sibling command failed.
  const groups = Array.from(Map.groupBy(running, (c) => c.app).values());
  for (let offset = 0; offset < groups.length; offset += 4) {
    const results = await Promise.allSettled(
      groups.slice(offset, offset + 4).map(async (group) => {
        for (const container of group) {
          stopped.push(container);
          // Unlike unless-stopped, always would otherwise restart on reboot.
          if (container.always) await run(["update", "--restart=no", container.id]);
          if (container.running)
            await run(["stop", ...(container.longGrace ? ["--time", "60"] : []), container.id]);
        }
      }),
    );
    const failed = results.find((r) => r.status === "rejected");
    if (failed) throw failed.reason;
  }
}

export async function captureVolumes({
  dir,
  home,
  dataDir = NodePath.join(home, ".t3/pac"),
  run = docker,
  prepared,
  signal,
}) {
  // A checkpoint may abandon reads. Stop and restart commands must still
  // drain in order, even after the time budget for copying is exhausted.
  const read = signal
    ? (args, options) => {
        signal.throwIfAborted();
        return run(args, { ...options, signal });
      }
    : run;
  if (prepared) check(prepared.identity === localIdentity(dir));
  else NodeFS.mkdirSync(dir, { mode: 0o700 });
  const inventory = await discover(read, dataDir);
  const tool = inventory.volumes.length ? await helper(read) : null;
  const running = inventory.containers.filter((c) => c.running || c.always);
  const stopped = [];
  for (const [i, cached] of (prepared?.images ?? []).entries()) {
    const file = NodePath.join(dir, cached.file);
    const image = inventory.images[i];
    if (image?.id === cached.id && image.ref === cached.ref && imageStamp(file) === cached.stamp)
      image.content = cached.content;
    else NodeFS.unlinkSync(file);
  }
  for (const image of inventory.images) if (!image.content) await saveImage(read, dir, image);
  signal?.throwIfAborted();
  NodeFS.writeFileSync(NodePath.join(dir, "stopped.json"), JSON.stringify(running), {
    mode: 0o600,
    flag: "wx",
    flush: true,
  });
  try {
    await stopApps(run, running, stopped);
    for (const v of inventory.volumes) {
      check(
        !(await read(["container", "ls", "-q", "--filter", `volume=${v.name}`])),
        `Volume still in use: ${v.name}`,
      );
      await transfer(read, tool, v.name, NodePath.join(dir, v.file));
    }
    NodeFS.writeFileSync(
      NodePath.join(dir, "inventory.json"),
      JSON.stringify({ version: 1, ...inventory }),
      {
        mode: 0o600,
        flag: "wx",
      },
    );
    return { resume: () => resume(run, stopped), inventory };
  } catch (error) {
    try {
      await resume(run, stopped);
    } catch (failure) {
      throw new AggregateError([error, failure], "Application restart needs review.", {
        cause: failure,
      });
    }
    throw error;
  }
}

function readPart(file, start, size) {
  const fd = NodeFS.openSync(file, "r");
  try {
    const part = Buffer.alloc(size);
    check(NodeFS.readSync(fd, part, 0, size, start) === size);
    return part;
  } finally {
    NodeFS.closeSync(fd);
  }
}

// Read USTAR file offsets, never extracting archive names to the host.
export function* tarEntries(file) {
  const end = NodeFS.lstatSync(file).size;
  const fd = NodeFS.openSync(file, "r");
  try {
    const header = Buffer.alloc(512);
    const field = (p, n) => header.toString("utf8", p, p + n).split("\0", 1)[0];
    for (let p = 0; p < end;) {
      check(NodeFS.readSync(fd, header, 0, 512, p) === 512);
      if (!header.some(Boolean)) return;
      const sum = parseInt(field(148, 8), 8);
      header.fill(32, 148, 156);
      check(header.reduce((a, b) => a + b, 0) === sum);
      const size =
        header[124] === 128 ? Number(header.readBigUInt64BE(128)) : parseInt(field(124, 12), 8);
      check(Number.isSafeInteger(size) && size >= 0 && p + 512 + size <= end);
      const prefix = field(345, 155);
      const name = ((prefix ? prefix + "/" : "") + field(0, 100)).replace(/^\.\//, "");
      if ([0, 48].includes(header[156])) yield { name, start: p + 512, size };
      p += 512 + Math.ceil(size / 512) * 512;
    }
  } finally {
    NodeFS.closeSync(fd);
  }
}

function header(name, size) {
  const block = Buffer.alloc(512);
  const octal = (value, width) => value.toString(8).padStart(width, "0") + "\0";
  check(name.length < 100 && size < 8 ** 11);
  block.write(name);
  block.write("0000600\x000000000\x000000000\x00", 100);
  block.write(octal(size, 11), 124);
  block.write(octal(0, 11), 136);
  block.fill(32, 148, 156);
  block[156] = 48;
  block.write("ustar\x0000", 257);
  block.write(
    octal(
      block.reduce((a, b) => a + b, 0),
      6,
    ),
    148,
  );
  return block;
}

// Docker load normally imports every tag in the tar, including OCI annotations.
// Rebuild just one manifest and the referenced blobs with a temporary tag instead.
async function* sanitizedImage(file, tag) {
  const parts = new Map();
  for (const entry of tarEntries(file)) {
    check(parts.size < 65_536 && !parts.has(entry.name));
    parts.set(entry.name, entry);
  }
  const manifest = parts.get("manifest.json");
  check(manifest && manifest.size < 1024 * 1024);
  const records = JSON.parse(readPart(file, manifest.start, manifest.size));
  check(Array.isArray(records) && records.length === 1);
  const [{ Config, Layers }] = records;
  check(Array.isArray(Layers) && Layers.length <= 1024);
  const padding = (size) => Buffer.alloc((512 - (size % 512)) % 512);
  for (const name of new Set([Config, ...Layers])) {
    const item = parts.get(name);
    check(
      item?.size &&
        /^(?:blobs\/sha256\/[a-f0-9]{64}|[a-f0-9]{64}(?:\.json|\/layer\.tar))$/.test(name),
    );
    yield header(name, item.size);
    yield* NodeFS.createReadStream(file, { start: item.start, end: item.start + item.size - 1 });
    yield padding(item.size);
  }
  const payload = Buffer.from(JSON.stringify([{ Config, Layers, RepoTags: [tag] }]));
  yield header("manifest.json", payload.length);
  yield payload;
  yield padding(payload.length);
  yield Buffer.alloc(1024);
}

async function importImage(run, dir, image, add) {
  const installed = await getImage(run, image.ref);
  if (installed === image.id) return;
  if (installed && image.content && (await imageContent(run, installed)) === image.content) return;
  check(!installed, `Image tag already in use: ${image.ref}`);
  const tag = "pac-portability:" + NodeCrypto.randomUUID();
  await run(["image", "load", "--quiet"], {
    stream: sanitizedImage(NodePath.join(dir, image.file), tag),
  });
  try {
    const loaded = await getImage(run, tag);
    check(loaded, "Could not import application image");
    if (image.content)
      check(
        (await imageContent(run, loaded)) === image.content,
        "Imported application image mismatch",
      );
    check(!(await getImage(run, image.ref)), `Image tag already in use: ${image.ref}`);
    add({ ref: image.ref, id: loaded });
    await run(["image", "tag", loaded, image.ref]);
  } finally {
    await run(["image", "rm", tag]);
  }
}

// Only the local rollback directory, created outside the unpack root, contains
// a journal. A copied or renamed journal cannot authorize changes to this host.
function localIdentity(dir) {
  const stat = NodeFS.lstatSync(dir);
  check(stat.isDirectory() && stat.uid === process.getuid() && !(stat.mode & 0o077));
  return [NodeFS.realpathSync(dir), stat.dev, stat.ino].join(":");
}

function saveJournal(dir, journal) {
  const next = NodePath.join(dir, "next-" + NodeCrypto.randomUUID());
  NodeFS.writeFileSync(next, JSON.stringify(journal), { mode: 0o600, flag: "wx", flush: true });
  NodeFS.renameSync(next, NodePath.join(dir, "journal.json"));
  const folder = NodeFS.openSync(dir, "r");
  try {
    NodeFS.fsyncSync(folder);
  } finally {
    NodeFS.closeSync(folder);
  }
}

export async function undoVolumes({ rollbackDir, run = docker }) {
  const path = NodePath.join(rollbackDir, "journal.json");
  if (!NodeFS.existsSync(path)) return;
  const journal = JSON.parse(NodeFS.readFileSync(fileAt(rollbackDir, "journal.json"), "utf8"));
  check(journal.identity === localIdentity(rollbackDir), "Unrecognized Docker rollback directory");
  if (journal.done) return;
  const previous = NodePath.join(rollbackDir, "before");
  const { changes, added, token } = journal;
  const save = () => saveJournal(rollbackDir, journal);
  while (changes.length) {
    const { name, old, labels, created } = changes.at(-1);
    check(managedVolume(name, labels));
    check(
      !(await run(["container", "ls", "-q", "--filter", "volume=" + name])),
      "Volume still in use: " + name,
    );
    const exists = lines(await run(["volume", "ls", "-q"])).includes(name);
    if (old || exists) {
      const [current] = JSON.parse(await run(["volume", "inspect", name]));
      local(current);
      if (old) {
        check(
          /^volume-[0-9]+\.tar$/.test(old) &&
            managedVolume(name, current.Labels) &&
            current.CreatedAt === created &&
            imageId.test(journal.tool),
        );
        await transfer(run, journal.tool, name, fileAt(previous, old), true);
      } else {
        check(current.Labels["pac.portability"] === token);
        await run(["volume", "rm", name]);
      }
    }
    changes.pop();
    save();
  }
  while (added.length) {
    const { ref, id } = added.at(-1);
    check(validTag(ref) && imageId.test(id));
    if ((await getImage(run, ref)) === id) await run(["image", "rm", ref]);
    added.pop();
    save();
  }
  if (!journal.committed && NodeFS.existsSync(NodePath.join(previous, "stopped.json")))
    await resumeVolumes({ dir: previous, run });
  journal.done = true;
  save();
}

// Only retire the previous containers after the new service has proven healthy.
// A crash during cleanup can replay this operation without re-importing a volume.
export async function commitVolumes({ rollbackDir, run = docker }) {
  const path = NodePath.join(rollbackDir, "journal.json");
  if (!NodeFS.existsSync(path)) return;
  const journal = JSON.parse(NodeFS.readFileSync(fileAt(rollbackDir, "journal.json"), "utf8"));
  check(journal.identity === localIdentity(rollbackDir), "Unrecognized Docker rollback directory");
  if (journal.done || journal.committed) return;
  if (journal.retire?.length) {
    const ids = new Set(
      lines(await run(["container", "ls", "-aq", "--no-trunc", "--filter", "label=pac.app"])),
    );
    for (const { id, app, name } of journal.retire) {
      check(/^[a-f0-9]{64}$/.test(id));
      if (!ids.has(id)) continue;
      const [item] = JSON.parse(await run(["container", "inspect", id]));
      check(
        !item.State.Running && item.Config.Labels["pac.app"] === app && item.Name === "/" + name,
      );
      await run(["container", "rm", id]);
    }
  }
  journal.committed = true;
  saveJournal(rollbackDir, journal);
}

export async function restoreVolumes({
  dir,
  home,
  dataDir = NodePath.join(home, ".t3/pac"),
  replace = false,
  rollbackDir = dir + ".previous",
  run = docker,
}) {
  const inventory = readInventory(dir);
  const target = await discover(run, dataDir);
  const names = new Set(
    lines(
      await run(["volume", "ls", "-q"]).catch((error) => {
        if (
          error.code === "ENOENT" &&
          !inventory.volumes.length &&
          !inventory.images.length &&
          !inventory.containers.length
        )
          return "";
        throw error;
      }),
    ),
  );
  check(
    replace === true || (!target.volumes.length && !target.containers.length),
    "Confirm replacement of the existing ACO apps first",
  );
  const existing = new Map(target.volumes.map((v) => [v.name, v]));
  for (const item of inventory.volumes) {
    const old = existing.get(item.name);
    if (!names.has(item.name)) continue;
    check(
      old &&
        ["pac.app", "pac.shared", projectKey].every((key) => old.labels[key] === item.labels[key]),
      `Refusing to overwrite unrelated volume: ${item.name}`,
    );
  }
  const tool = inventory.volumes.length ? await helper(run) : null;
  NodeFS.mkdirSync(rollbackDir, { mode: 0o700 });
  const token = NodeCrypto.randomUUID();
  const journal = { identity: localIdentity(rollbackDir), token, tool, changes: [], added: [] };
  const save = () => saveJournal(rollbackDir, journal);
  const rollback = async () => {
    await undoVolumes({ rollbackDir, run });
    journal.done = true;
  };
  save();
  try {
    const previous =
      target.volumes.length || target.containers.length
        ? await captureVolumes({ dir: NodePath.join(rollbackDir, "before"), home, dataDir, run })
        : null;
    for (const image of inventory.images)
      await importImage(run, dir, image, (entry) => {
        journal.added.push(entry);
        save();
      });
    for (const { name, file, labels } of inventory.volumes) {
      const old = previous?.inventory.volumes.find((v) => v.name === name);
      if (!old) {
        journal.changes.push({ name, labels });
        save();
        const args = ["volume", "create", "--label", `pac.portability=${token}`];
        for (const [key, value] of Object.entries(labels)) args.push("--label", key + "=" + value);
        await run([...args, name]);
      }
      const [current] = JSON.parse(await run(["volume", "inspect", name]));
      local(current);
      check(
        old ? managedVolume(name, current.Labels) : current.Labels["pac.portability"] === token,
      );
      if (old) {
        journal.changes.push({ name, labels, old: old.file, created: current.CreatedAt });
        save();
      }
      check(
        !(await run(["container", "ls", "-q", "--filter", `volume=${name}`])),
        `Volume still in use: ${name}`,
      );
      await transfer(run, tool, name, NodePath.join(dir, file), true);
    }
    journal.retire = previous?.inventory.containers ?? [];
    save();
    return {
      runningApps: [...new Set(inventory.containers.filter((c) => c.running).map((c) => c.app))],
      commit: () => commitVolumes({ rollbackDir, run }),
      rollback,
    };
  } catch (error) {
    try {
      await rollback();
    } catch (failure) {
      throw new AggregateError(
        [error, failure],
        `Application rollback needs review: ${rollbackDir}`,
        { cause: failure },
      );
    }
    throw error;
  }
}
