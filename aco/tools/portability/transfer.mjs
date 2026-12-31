// A migration may outlive both servers. Only ciphertext crosses this transport.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeEvents from "node:events";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp2 from "node:http2";
import * as NodePath from "node:path";
import * as NodeStream from "node:stream";
import * as NodeTimersPromises from "node:timers/promises";
import { receiveArchive, sendArchive } from "./archive.mjs";
import { matchBasis, offerBasis } from "./basis.mjs";

const HASH = /^[a-f0-9]{64}$/u;
const MAX = 5 * 1024 * 1024;
// This is also the stream limit of the original ACO receiver. Bound the
// ciphertext held by each pipeline even when the disk outruns the network.
const PARALLEL = 4;
const PAGE = 8192;
const DEADLINE = 120_000;
const digest = (b) => NodeCrypto.createHash("sha256").update(b).digest("hex");
const encode = (value) => Buffer.from(JSON.stringify(value));
const roleError = () =>
  Object.assign(new Error("Migration is invalid or no longer authorized."), {
    code: "MIGRATION_FORBIDDEN",
  });
const broken = () => new Error("Invalid migration data.");

// Derive an independent, job-scoped identity. Reusing the cloud-link key could select an
// existing forced command in authorized_keys and send a transfer to the wrong listener.
function identity(job) {
  const seed = Buffer.from(
    NodeCrypto.hkdfSync(
      "sha256",
      Buffer.from(job.secret, "base64url"),
      job.id,
      "pac/portability/ssh/v1",
      32,
    ),
  );
  const curve = NodeCrypto.createECDH("prime256v1");
  curve.setPrivateKey(seed);
  const point = curve.getPublicKey();
  const b64 = (b) => b.toString("base64url");
  const key = NodeCrypto.createPrivateKey({
    format: "jwk",
    key: {
      kty: "EC",
      crv: "P-256",
      d: b64(seed),
      x: b64(point.subarray(1, 33)),
      y: b64(point.subarray(33)),
    },
  });
  const kind = "ecdsa-sha2-nistp256";
  const fields = [Buffer.from(kind), Buffer.from("nistp256"), point];
  const publicKey = Buffer.concat(
    fields.flatMap((bytes) => {
      const n = Buffer.alloc(4);
      n.writeUInt32BE(bytes.length);
      return [n, bytes];
    }),
  );
  return { key, line: kind + " " + publicKey.toString("base64") };
}

function keyFile(home) {
  const dir = NodePath.join(home, ".ssh");
  const file = NodePath.join(dir, "authorized_keys");
  const info = NodeFS.lstatSync(dir, { throwIfNoEntry: false });
  if (info && !info.isDirectory()) throw roleError();
  const stat = NodeFS.lstatSync(file, { throwIfNoEntry: false });
  if (stat && (!stat.isFile() || stat.nlink !== 1 || stat.size > 8 * 1024 * 1024))
    throw roleError();
  return { file, lines: stat ? NodeFS.readFileSync(file, "utf8") : "" };
}

// Also called once when the worker restarts after a crash. Retain unrelated lines verbatim.
export function clearTransferKeys(home, entry) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const { file, lines } = keyFile(home);
    const next = lines
      .split("\n")
      .filter((line) =>
        entry
          ? line !== entry
          : !(
              line.startsWith("restrict,expiry-time=") &&
              / pac-transfer:[a-zA-Z0-9-]{1,64}$/u.test(line)
            ),
      )
      .join("\n");
    if (lines === next) return;
    const tmp = file + "." + NodeCrypto.randomUUID();
    try {
      NodeFS.writeFileSync(tmp, next, { mode: 0o600, flag: "wx" });
      if (keyFile(home).lines !== lines) continue;
      NodeFS.renameSync(tmp, file);
      return;
    } finally {
      NodeFS.rmSync(tmp, { force: true });
    }
  }
  throw new Error("SSH authorizations changed while removing migration access.");
}

function authorize(home, job, socket) {
  NodeFS.mkdirSync(NodePath.join(home, ".ssh"), { recursive: true, mode: 0o700 });
  clearTransferKeys(home);
  const until = Math.min(job.expiresAt ?? Infinity, Date.now() + 24 * 3600_000);
  const expiry = new Date(until).toISOString().replace(/[-T:]/gu, "").slice(0, 14) + "Z";
  // Only a private Unix socket, never an HTTP listener or an unrestricted forwarding key.
  if (!/^\/tmp\/aco-xfer-[a-zA-Z0-9]+\/gate$/u.test(socket)) throw roleError();
  const command =
    "/opt/pac/node/bin/node -e 'const s=require(\x60net\x60).connect(\x60" +
    socket +
    "\x60);" +
    "process.stdin.pipe(s).pipe(process.stdout);s.on(\x60error\x60,()=>process.exit(1));s.on(\x60close\x60,()=>process.exit(0))'";
  const entry =
    'restrict,expiry-time="' +
    expiry +
    '",command="' +
    command +
    '" ' +
    identity(job).line +
    " pac-transfer:" +
    job.id;
  const { file, lines: before } = keyFile(home);
  NodeFS.appendFileSync(file, (before && !before.endsWith("\n") ? "\n" : "") + entry + "\n", {
    mode: 0o600,
    flag:
      NodeFS.constants.O_CREAT |
      NodeFS.constants.O_APPEND |
      NodeFS.constants.O_WRONLY |
      NodeFS.constants.O_NOFOLLOW,
  });
  return () => clearTransferKeys(home, entry);
}

function openWire(args) {
  const child = NodeChildProcess.spawn("/usr/bin/ssh", args, { stdio: ["pipe", "pipe", "ignore"] });
  const wire = NodeStream.Duplex.from({ readable: child.stdout, writable: child.stdin });
  child.on("error", () => wire.destroy(new Error("Migration SSH unavailable.")));
  wire.on("close", () => {
    if (child.exitCode === null) child.kill();
  });
  return wire;
}

function direct(job, config, signal) {
  const { hostname, user, hostKeys } = job.peer;
  const keys = (Array.isArray(hostKeys) ? hostKeys : [])
    .map((line) =>
      typeof line === "string" ? line.trim().split(/\s+/u).slice(0, 2).join(" ") : "",
    )
    .filter((key) =>
      /^(?:ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(?:256|384|521)) [a-zA-Z0-9+/]{43,}={0,3}$/u.test(
        key,
      ),
    );
  if (
    !keys.length ||
    typeof hostname !== "string" ||
    !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(hostname) ||
    typeof user !== "string" ||
    !/^[a-z_][a-z0-9_-]{0,31}$/u.test(user)
  )
    throw roleError();
  const dir = NodeFS.mkdtempSync("/tmp/aco-ssh-");
  const alias = "aco-" + job.id;
  let wire;
  try {
    const keyFile = NodePath.join(dir, "identity");
    const known = NodePath.join(dir, "known_hosts");
    NodeFS.writeFileSync(keyFile, identity(job).key.export({ format: "pem", type: "sec1" }), {
      mode: 0o600,
    });
    NodeFS.writeFileSync(known, keys.map((k) => alias + " " + k + "\n").join(""), { mode: 0o600 });
    const opts = [
      "BatchMode=yes",
      "ConnectTimeout=15",
      "ClearAllForwardings=yes",
      "IdentitiesOnly=yes",
      "IdentityAgent=none",
      "StrictHostKeyChecking=yes",
      "GlobalKnownHostsFile=/dev/null",
      "UserKnownHostsFile=" + known,
      "HostKeyAlias=" + alias,
      "ServerAliveInterval=15",
      "ServerAliveCountMax=2",
      "ProxyCommand=/opt/pac/bin/pac-node proxy --socks 127.0.0.1:1055 %h %p",
    ];
    wire = (config.openWire ?? openWire)([
      "-T",
      "-F",
      "none",
      ...opts.flatMap((o) => ["-o", o]),
      "-i",
      keyFile,
      "-l",
      user,
      hostname,
      "false",
    ]);
    wire.on("error", () => {});
    const session = NodeHttp2.connect("http://aco-transfer", {
      createConnection: () => wire,
      settings: { initialWindowSize: MAX * 2 },
    });
    session.on("error", () => {});
    const close = () => {
      // Let the stdio pipe tear down the session. A late GOAWAY could race ssh's exit.
      wire.destroy();
      NodeFS.rmSync(dir, { force: true, recursive: true });
    };
    signal.addEventListener("abort", close, { once: true });
    return {
      busy: 0,
      get live() {
        return !wire.destroyed && !session.destroyed && !session.closed;
      },
      async request(method, key, data, current) {
        current.throwIfAborted();
        const req = session.request(
          { ":method": method, ":path": "/" + key, authorization: "Bearer " + job.secret },
          { signal: AbortSignal.any([current, AbortSignal.timeout(DEADLINE)]) },
        );
        const status = await new Promise((resolve, reject) => {
          req.once("response", (headers) => resolve(headers[":status"]));
          req.once("error", reject);
          req.once("close", () => reject(new Error("Migration SSH disconnected.")));
          if (method !== "GET") req.resume();
          req.end(data);
        });
        if (method === "GET") {
          if (status === 200) return limited(req);
          req.resume();
          // Older receivers reject unknown verbs. Keep using their direct connection.
          if ([204, 400, 404, 405].includes(status)) return;
          throw new Error("Migration SSH request rejected.");
        }
        if (method === "HEAD" && status === 404) return false;
        if (status !== 204) throw new Error("Migration SSH request rejected.");
        return true;
      },
      close() {
        signal.removeEventListener("abort", close);
        close();
      },
    };
  } catch (error) {
    wire?.destroy();
    NodeFS.rmSync(dir, { force: true, recursive: true });
    throw error;
  }
}

// SSH and pac-node have per-connection flow control below HTTP/2. Open
// additional pinned connections only when a substantial upload is backed up.
// Keep the working ones warm across quiescence, with no new handshakes there.
function connections(job, config, signal) {
  const lanes = new Set();
  let expand = true;
  let queued = 0;
  function open() {
    const lane = direct(job, config, signal);
    lanes.add(lane);
    return lane;
  }
  function drop(lane) {
    lanes.delete(lane);
    lane.close();
  }
  open();
  return {
    async request(method, key, data, current, seed) {
      current.throwIfAborted();
      for (const lane of lanes) if (!lane.live) drop(lane);
      if (!lanes.size) open();
      queued += data?.length ?? 0;
      if (
        seed &&
        expand &&
        lanes.size < PARALLEL &&
        queued >= lanes.size * 4 * 1024 * 1024 &&
        Array.from(lanes).every((lane) => lane.busy)
      ) {
        try {
          open();
        } catch {
          expand = false;
        }
      }
      for (;;) {
        const lane = Array.from(lanes).sort((a, b) => a.busy - b.busy)[0];
        lane.busy++;
        try {
          return await lane.request(method, key, data, current);
        } catch (error) {
          drop(lane);
          expand = false;
          // Content-addressed blocks can be retried on another connection.
          // A final seal may already have been accepted. Leave it to send().
          if (!lanes.size || key === "final" || current.aborted) throw error;
        } finally {
          lane.busy--;
        }
      }
    },
    close() {
      for (const lane of lanes) drop(lane);
    },
  };
}

async function limited(stream) {
  const parts = [];
  let size = 0;
  for await (const part of stream) {
    size += part.length;
    if (size > MAX) throw broken();
    parts.push(part);
  }
  return Buffer.concat(parts, size);
}

function relay(job, config, signal) {
  const base = new URL(config.controlPlaneUrl);
  if (base.protocol !== "https:") throw roleError();
  return async (method, key, body) => {
    signal.throwIfAborted();
    if (!(HASH.test(key) || key === "final" || key === "seed") || body?.length > MAX)
      throw broken();
    const url = new URL("/api/runtime/portability/block/" + job.id + "/" + key, base);
    const headers = {
      authorization: "Bearer " + config.token,
      "x-pac-server-id": config.serverId,
      "x-pac-transfer-secret": job.secret,
      "content-type": "application/octet-stream",
    };
    for (let attempt = 0; ; attempt++) {
      try {
        const response = await (config.fetch ?? fetch)(url, {
          method,
          headers,
          body,
          redirect: "error",
          signal: AbortSignal.any([signal, AbortSignal.timeout(DEADLINE)]),
        });
        if (response.ok && method === "GET") return await limited(response.body);
        await response.body?.cancel();
        if (response.status === 404 && method !== "PUT") return false;
        if (response.ok) return true;
        if (response.status < 500 && response.status !== 429) throw roleError();
        throw new Error("Migration relay unavailable.");
      } catch (error) {
        if (error.code === "MIGRATION_FORBIDDEN") throw error;
        if (attempt >= 3)
          throw Object.assign(new Error("Migration relay unavailable."), {
            code: "MIGRATION_NETWORK",
          });
        await NodeTimersPromises.setTimeout(500 * 2 ** attempt, null, { signal });
      }
    }
  };
}

function windowFor(job, config, role, signal) {
  if (
    job?.role !== role ||
    config.serverId !== job[role + "Id"] ||
    !/^[a-zA-Z0-9-]{1,64}$/u.test(job.id) ||
    !/^[a-zA-Z0-9_-]{43}$/u.test(job.secret)
  )
    throw roleError();
  const remaining = (job.expiresAt ?? Date.now() + 24 * 3600_000) - Date.now();
  if (!Number.isSafeInteger(remaining) || remaining <= 0) throw roleError();
  const expiry = AbortSignal.timeout(Math.min(24 * 3600_000, remaining));
  return signal ? AbortSignal.any([signal, expiry]) : expiry;
}

// A producer awaits capacity, not every individual round trip. Every task
// catches its error immediately, even if the producer is still packing a file.
function pipeline(signal) {
  const pending = new Set();
  let failure;
  function check() {
    signal.throwIfAborted();
    if (failure) throw failure;
  }
  return {
    check,
    async enqueue(task) {
      check();
      const promise = task()
        .catch((error) => {
          failure ??= error;
        })
        .finally(() => pending.delete(promise));
      pending.add(promise);
      if (pending.size >= PARALLEL) {
        await Promise.race(pending);
        check();
      }
    },
    settle: () => Promise.all(pending),
    async drain() {
      await this.settle();
      check();
    },
  };
}

// The engine owns this handle for one migration and closes it even when
// stopping applications fails between seed and final. No global cache.
export function createSender() {
  return {
    seed: undefined,
    close() {
      this.seed?.channel?.close();
      this.seed = undefined;
    },
  };
}

export async function send({
  sender,
  reuseInstalled = false,
  file,
  build,
  job,
  config,
  round,
  onProgress,
  signal: external,
}) {
  if (round !== "seed" && round !== "final") throw broken();
  const signal = windowFor(job, config, "source", external);
  signal.throwIfAborted();
  const scope = digest(
    encode([
      job.id,
      job.secret,
      job.sourceId,
      job.targetId,
      job.peer,
      config.controlPlaneUrl,
      config.token,
    ]),
  );
  if (round === "seed" || sender?.seed?.scope !== scope) sender?.close();
  const seed = sender?.seed;
  let sent = 0;
  // Don't retry a failed direct route after the whole seed is already on R2.
  for (const useDirect of job.peer && (!seed || seed.channel) ? [true, false] : [false]) {
    let channel;
    let connecting = useDirect;
    const stop = new AbortController();
    const current = AbortSignal.any([signal, stop.signal]);
    const uploads = pipeline(current);
    const failures = new Set();
    try {
      if (useDirect) channel = seed?.channel ?? connections(job, config, signal);
      connecting = false;
      const forward = useDirect ? null : relay(job, config, current);
      const request = async (method, key, data) => {
        if (!useDirect) return forward(method, key, data);
        try {
          return await channel.request(method, key, data, current, round === "seed");
        } catch (error) {
          // Only the ACK may be lost. Every referenced block is already acknowledged,
          // so repeat the exact same index via the relay and never repack the source.
          if (key === "final") return relay(job, config, current)(method, key, data);
          failures.add(error);
          throw error;
        }
      };
      const prior = seed && Boolean(seed.channel) === useDirect;
      const cached = prior ? seed.cached : new Set();
      const has = async (hash) => {
        uploads.check();
        if (!HASH.test(hash)) throw broken();
        if (cached.has(hash)) return true;
        if (prior || (build && round === "seed")) return false;
        const exists = await request("HEAD", hash);
        if (exists) cached.add(hash);
        return exists;
      };
      const put = async (hash, bytes) => {
        if (bytes.length > MAX || !HASH.test(hash) || digest(bytes) !== hash) throw broken();
        // Deduplicate in-flight blocks too. No cache survives a failed attempt.
        cached.add(hash);
        await uploads.enqueue(async () => {
          await request("PUT", hash, bytes);
          current.throwIfAborted();
          sent += bytes.length;
          await onProgress?.(sent);
        });
      };
      // Negotiate only while the source is live. A relay retry always builds
      // self-contained blocks, even if a direct pre-copy already succeeded.
      let match;
      if (prior) match = seed.match;
      else if (useDirect && reuseInstalled && build && round === "seed" && sender)
        match = matchBasis(await request("GET", "basis-v1"), job.secret);
      const transport = { has, put, match };
      const blocks = build ? await build(transport) : await sendArchive({ file, ...transport });
      if (!Array.isArray(blocks) || blocks.length < 2) throw broken();
      const pages = [];
      if (round === "final" || !useDirect) {
        for (let i = 0; i < blocks.length; i += PAGE) {
          const data = encode(blocks.slice(i, i + PAGE));
          const hash = digest(data);
          await put(hash, data);
          pages.push(hash);
        }
      }
      // A published index must never reference an unacknowledged block or page.
      await uploads.drain();
      if (pages.length) await request("PUT", round, encode({ id: job.id, pages }));
      if (round === "seed" && sender) {
        sender.seed = { scope, channel, cached, match };
        channel = undefined;
      }
      return;
    } catch (error) {
      signal.throwIfAborted();
      if (!useDirect || !(connecting || failures.has(error))) throw error;
    } finally {
      stop.abort();
      channel?.close();
      await uploads.settle();
      if (sender && round === "final") sender.seed = undefined;
    }
  }
}

async function listen({ job, config, signal, store, onFinal, basisFile }) {
  const dir = NodeFS.mkdtempSync("/tmp/aco-xfer-");
  const socket = NodePath.join(dir, "gate");
  const expected = Buffer.from("Bearer " + job.secret);
  const sessions = new Set();
  const scanning = new AbortController();
  let offer;
  const server = NodeHttp2.createServer({
    settings: { initialWindowSize: MAX * 2, maxConcurrentStreams: PARALLEL },
  });
  let revoke;
  const close = async () => {
    scanning.abort();
    server.close();
    for (const session of sessions) session.destroy();
    NodeFS.rmSync(dir, { force: true, recursive: true });
    revoke?.();
    await offer;
  };
  server.on("session", (session) => {
    session.on("error", () => {});
    session.setLocalWindowSize(MAX * PARALLEL);
    session.setTimeout(DEADLINE, () => session.destroy());
    sessions.add(session);
    session.once("close", () => sessions.delete(session));
  });
  server.on("request", async (req, res) => {
    req.on("error", () => {});
    res.on("error", () => {});
    try {
      const token = Buffer.from(req.headers.authorization ?? "");
      if (
        signal.aborted ||
        token.length !== expected.length ||
        !NodeCrypto.timingSafeEqual(token, expected)
      )
        return res.writeHead(403).end();
      const key = req.url.slice(1);
      if (req.method === "GET" && key === "basis-v1" && basisFile) {
        offer ??= offerBasis({
          home: config.home,
          file: basisFile,
          secret: job.secret,
          signal: AbortSignal.any([signal, scanning.signal]),
        }).catch(() => undefined);
        const bytes = await offer;
        if (!bytes?.length) return res.writeHead(204).end();
        return res.writeHead(200).end(bytes);
      }
      if (req.method === "HEAD" && HASH.test(key))
        return res.writeHead((await store.has(key)) ? 204 : 404).end();
      if (req.method !== "PUT" || !(HASH.test(key) || key === "final"))
        return res.writeHead(400).end();
      const data = await limited(req);
      signal.throwIfAborted();
      if (key === "final") {
        const index = parseIndex(data, job);
        await store.seal(data);
        res.once("finish", () => onFinal(index));
      } else await store.put(key, data);
      res.writeHead(204).end();
    } catch {
      if (!res.destroyed) res.writeHead(400).end();
    }
  });
  try {
    server.listen(socket);
    await NodeEvents.once(server, "listening", { signal });
    revoke = authorize(config.home, job, socket);
    return close;
  } catch (error) {
    await close();
    throw error;
  }
}

function parseIndex(bytes, job) {
  const value = JSON.parse(bytes);
  if (
    value?.id !== job.id ||
    !Array.isArray(value.pages) ||
    !value.pages.length ||
    value.pages.length > 512 ||
    !value.pages.every((h) => typeof h === "string" && HASH.test(h))
  )
    throw broken();
  return value.pages;
}

async function blockStore(dir, job, onProgress, signal) {
  const folder = NodePath.join(dir, "blocks-" + job.id);
  await NodeFSP.mkdir(folder, { recursive: true, mode: 0o700 });
  if (!(await NodeFSP.lstat(dir)).isDirectory() || !(await NodeFSP.lstat(folder)).isDirectory())
    throw broken();
  let bytes = 0;
  let reserved = 0;
  return {
    async clear() {
      await NodeFSP.rm(folder, { force: true, recursive: true });
    },
    async seal(data) {
      const index = NodePath.join(folder, "final");
      const temp = NodePath.join(folder, NodeCrypto.randomUUID());
      try {
        await NodeFSP.writeFile(temp, data, { flag: "wx", mode: 0o600, signal, flush: true });
        try {
          await NodeFSP.link(temp, index);
        } catch (error) {
          if (error.code !== "EEXIST" || !(await this.sealed())?.equals(data)) throw broken();
        }
      } finally {
        await NodeFSP.rm(temp, { force: true });
      }
    },
    async sealed() {
      const path = NodePath.join(folder, "final");
      try {
        const fd = await NodeFSP.open(
          path,
          NodeFS.constants.O_RDONLY | NodeFS.constants.O_NOFOLLOW | NodeFS.constants.O_NONBLOCK,
        );
        try {
          const stat = await fd.stat();
          if (!stat.isFile() || stat.size > MAX) throw broken();
          return await fd.readFile({ signal });
        } finally {
          await fd.close();
        }
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    },
    async has(hash) {
      signal.throwIfAborted();
      if (!HASH.test(hash)) throw broken();
      try {
        return (await NodeFSP.lstat(NodePath.join(folder, hash))).isFile();
      } catch (error) {
        if (error.code === "ENOENT") return false;
        throw error;
      }
    },
    async put(hash, data) {
      signal.throwIfAborted();
      if (data.length > MAX || digest(data) !== hash) throw broken();
      const temp = NodePath.join(folder, NodeCrypto.randomUUID());
      reserved += data.length;
      try {
        const disk = await NodeFSP.statfs(folder);
        if (disk.bavail * disk.bsize < 1024 ** 3 + reserved)
          throw new Error("Insufficient staging space.");
        await NodeFSP.writeFile(temp, data, { flag: "wx", mode: 0o600, signal });
        await NodeFSP.rename(temp, NodePath.join(folder, hash));
      } finally {
        reserved -= data.length;
        await NodeFSP.rm(temp, { force: true });
      }
      bytes += data.length;
      await onProgress?.(bytes);
    },
    async ensure(hash, pull) {
      if (!(await this.has(hash))) {
        const data = await pull("GET", hash);
        if (!data) throw broken();
        await this.put(hash, data);
      }
    },
    async get(hash, pull) {
      await this.ensure(hash, pull);
      const fd = await NodeFSP.open(
        NodePath.join(folder, hash),
        NodeFS.constants.O_RDONLY | NodeFS.constants.O_NOFOLLOW | NodeFS.constants.O_NONBLOCK,
      );
      try {
        const s = await fd.stat();
        if (!s.isFile() || s.size > MAX) throw broken();
        const data = await fd.readFile({ signal });
        if (digest(data) !== hash) throw broken();
        return data;
      } finally {
        await fd.close();
      }
    },
  };
}

async function fetchMissing(blocks, store, pull, signal) {
  const batch = pipeline(signal);
  try {
    for (const { hash } of blocks) await batch.enqueue(() => store.ensure(hash, pull));
  } finally {
    await batch.drain();
  }
}

async function loadIndex(pages, store, pull) {
  const blocks = [];
  for (const hash of pages) {
    const list = JSON.parse(await store.get(hash, pull));
    if (
      !Array.isArray(list) ||
      list.length > PAGE ||
      !list.length ||
      !list.every(
        (block) =>
          typeof block?.hash === "string" &&
          HASH.test(block.hash) &&
          Number.isSafeInteger(block.size) &&
          block.size > 0 &&
          block.size <= MAX,
      )
    )
      throw broken();
    blocks.push(...list);
  }
  return blocks;
}

export async function receive({
  file,
  job,
  config,
  dir,
  onProgress,
  signal: external,
  onReady,
  basisFile,
}) {
  const signal = windowFor(job, config, "target", external);
  signal.throwIfAborted();
  const store = await blockStore(dir, job, onProgress, signal);
  const pending = Promise.withResolvers();
  const controller = new AbortController();
  const waiting = AbortSignal.any([signal, controller.signal]);
  let close;
  let polling;
  try {
    const sealed = await store.sealed();
    if (!sealed && job.peer?.direct) {
      try {
        close = await listen({ job, config, signal, store, onFinal: pending.resolve, basisFile });
      } catch {
        signal.throwIfAborted();
      }
    }
    if (!sealed) await onReady?.();
    const poll = async () => {
      const fetchBlock = relay(job, config, waiting);
      let seeded = false;
      for (;;) {
        waiting.throwIfAborted();
        const final = await fetchBlock("GET", "final");
        if (final) {
          const index = parseIndex(final, job);
          await store.seal(final);
          return { pages: index, viaRelay: true };
        }
        if (!seeded) {
          const seed = await fetchBlock("GET", "seed");
          if (seed) {
            const blocks = await loadIndex(parseIndex(seed, job), store, fetchBlock);
            await fetchMissing(blocks, store, fetchBlock, waiting);
            seeded = true;
          }
        }
        await NodeTimersPromises.setTimeout(3000, null, { signal: waiting });
      }
    };
    const fallback = async () => {
      for (;;) {
        try {
          return await poll();
        } catch (error) {
          waiting.throwIfAborted();
          if (!close || error.code !== "MIGRATION_NETWORK") throw error;
          await NodeTimersPromises.setTimeout(3000, null, { signal: waiting });
        }
      }
    };
    if (!sealed) polling = fallback();
    const { pages, viaRelay } = sealed
      ? { pages: parseIndex(sealed, job), viaRelay: true }
      : await Promise.race([pending.promise.then((pages) => ({ pages })), polling]);
    controller.abort();
    // A direct seal can race prefetch. No old writes may outlive store.clear().
    await polling?.catch(() => {});
    const pull = relay(job, config, signal);
    const blocks = await loadIndex(pages, store, pull);
    if (viaRelay) await fetchMissing(blocks, store, pull, signal);
    await receiveArchive({ file, blocks, get: (hash) => store.get(hash, pull) });
    await store.clear();
  } finally {
    controller.abort();
    await close?.();
    await polling?.catch(() => {});
  }
}
