import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeTimersPromises from "node:timers/promises";
import { packVerifiedStream } from "./archive.mjs";

const base = "/api/runtime/retention";
const partSize = 8 * 1024 * 1024;
const sha = () => NodeCrypto.createHash("sha256");
const invalid = () => new Error("Could not confirm the backup status.");
const interrupted = () => Object.assign(invalid(), { retryDownload: true });
const validId = (value) =>
  typeof value === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);
const hex = (value) => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);

function request(config, path, { method, headers, body, signal }) {
  const url = new URL(base + path, config.controlPlaneUrl);
  if (url.protocol !== "https:") throw invalid();
  return (config.fetch ?? fetch)(url, {
    method,
    redirect: "error",
    signal,
    headers: { ...headers, authorization: "Bearer " + config.token },
    body,
  });
}

export async function retentionRequest(config, action, params = {}) {
  const capabilities =
    action === "poll" ? { precopy: true, checkpoint: params.checkpoint !== false } : {};
  const response = await request(config, "", {
    method: "POST",
    signal: AbortSignal.timeout(action === "complete" ? 120000 : 20000),
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...params, ...capabilities, serverId: config.serverId, action }),
  });
  if (!response.ok) throw invalid();
  const result = await response.json();
  if (action !== "poll") {
    if (result?.ok !== true) throw invalid();
    return;
  }
  const job = result?.job;
  if (job === null) {
    if (result.restore != null) {
      const { id, bytes, sha256, password, expiresAt } = result.restore;
      if (
        result.resumeId != null ||
        !validId(id) ||
        !hex(password) ||
        !hex(sha256) ||
        !Number.isSafeInteger(bytes) ||
        bytes < 57 ||
        bytes > 2 * 1024 ** 4 ||
        !Number.isSafeInteger(expiresAt)
      )
        throw invalid();
      return { restore: { id, bytes, sha256, password, expiresAt } };
    }
    if (result.resumeId == null) return null;
    if (!validId(result.resumeId)) throw invalid();
    return { resumeId: result.resumeId };
  }
  if (
    !validId(job?.id) ||
    !Number.isSafeInteger(job.expiresAt) ||
    (job.precopy !== undefined && typeof job.precopy !== "boolean") ||
    (job.checkpoint !== undefined && typeof job.checkpoint !== "boolean") ||
    (job.checkpoint && (!job.precopy || !capabilities.checkpoint)) ||
    (job.ready !== true && !hex(job.password))
  )
    throw invalid();
  return {
    id: job.id,
    expiresAt: job.expiresAt,
    precopy: job.precopy === true,
    checkpoint: job.checkpoint === true,
    ready: job.ready === true,
    password: job.password,
  };
}

export function matchesRestore(job, restore) {
  return (
    restore?.id === job.id &&
    restore.sha256 === job.sha256 &&
    restore.bytes === job.total &&
    restore.expiresAt * 1000 > Date.now()
  );
}

export async function confirmRestore(config, job) {
  const current = (await retentionRequest(config, "poll"))?.restore;
  if (!matchesRestore(job, current) || current.password !== job.password) throw invalid();
}

// Only append complete, bounded parts. After a restart, the full-file digest
// includes the already staged prefix. Neither disk length nor a remote 200
// alone is evidence that it is safe to stop the target.
export async function downloadRestore({ config, job, file, signal, onProgress }) {
  const dir = NodePath.dirname(file);
  if (NodeFS.realpathSync(dir) !== dir) throw invalid();
  const flags = NodeFS.constants;
  const fd = NodeFS.openSync(
    file,
    flags.O_RDWR | flags.O_CREAT | flags.O_NOFOLLOW | flags.O_NONBLOCK,
    0o600,
  );
  try {
    const info = NodeFS.fstatSync(fd);
    if (!info.isFile() || info.nlink !== 1 || info.size > job.total) throw invalid();
    const start = info.size === job.total ? job.total : info.size - (info.size % partSize);
    NodeFS.ftruncateSync(fd, start);
    const disk = NodeFS.statfsSync(dir);
    if (job.total - start + 256 * 1024 ** 2 > disk.bavail * disk.bsize)
      throw new Error("Not enough storage for the retained backup.");
    const buffer = Buffer.allocUnsafe(partSize);
    for (let offset = start; offset < job.total; offset += partSize) {
      signal.throwIfAborted();
      if (job.expiresAt * 1000 <= Date.now()) throw invalid();
      const size = Math.min(partSize, job.total - offset);
      const response = await request(config, "/restore/" + job.id + "/" + offset / partSize, {
        method: "GET",
        signal: AbortSignal.any([signal, AbortSignal.timeout(120000)]),
        headers: { "x-pac-server-id": config.serverId },
      }).catch(() => null);
      if (!response || response.status === 429 || response.status >= 500) {
        await response?.body?.cancel().catch(() => {});
        throw interrupted();
      }
      if (response.status !== 200 || !response.body) throw invalid();
      let length = 0;
      // A transport failure after headers is just as retryable as a failed
      // GET. A fully received response with the wrong size is not.
      const reader = response.body.getReader();
      try {
        for (;;) {
          const { done, value } = await reader.read().catch(() => {
            throw interrupted();
          });
          if (done) break;
          if (value.byteLength > size - length) {
            await reader.cancel().catch(() => {});
            throw invalid();
          }
          buffer.set(value, length);
          length += value.byteLength;
        }
      } finally {
        reader.releaseLock();
      }
      if (length !== size) throw invalid();
      if (NodeFS.writeSync(fd, buffer, 0, size, offset) !== size) throw invalid();
      onProgress(offset + size);
    }
    NodeFS.fsyncSync(fd);
    const digest = sha();
    for (let offset = 0; offset < job.total; offset += partSize) {
      signal.throwIfAborted();
      const size = Math.min(partSize, job.total - offset);
      if (NodeFS.readSync(fd, buffer, 0, size, offset) !== size) throw invalid();
      digest.update(buffer.subarray(0, size));
    }
    if (NodeFS.fstatSync(fd).size !== job.total || digest.digest("hex") !== job.sha256)
      throw invalid();
  } finally {
    NodeFS.closeSync(fd);
  }
}

// A timed-out PUT may have committed. Replay the identical bytes at the same
// index. Never replay the stream under a different lease or advance on failure.
async function upload(config, job, index, body, checksum, signal) {
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    if (job.expiresAt * 1000 <= Date.now()) throw invalid();
    const response = await request(config, "/block/" + job.id + "/" + index, {
      method: "PUT",
      signal: AbortSignal.any([signal, AbortSignal.timeout(120000)]),
      headers: {
        "content-type": "application/octet-stream",
        "content-length": String(body.length),
        "x-pac-server-id": config.serverId,
        "x-pac-sha256": checksum,
      },
      body,
    }).catch(() => null);
    if (response?.ok) {
      if ((await response.json())?.ok !== true) throw invalid();
      return;
    }
    await response?.body?.cancel().catch(() => {});
    if (attempt >= 5 || (response && response.status !== 429 && response.status < 500))
      throw invalid();
    await NodeTimersPromises.setTimeout(1000 * 2 ** attempt, undefined, { signal });
  }
}

export async function backupStream({ config, job, roots, metadata, signal, stage }) {
  if (job.checkpoint && (!stage || metadata.precopy || !roots.some((r) => r.name === "volumes")))
    throw invalid();
  const digest = sha(),
    manifest = sha();
  const part = Buffer.allocUnsafe(partSize);
  let blocks = 0,
    bytes = 0,
    used = 0;
  const flush = async () => {
    if (used === 0) return;
    const body = part.subarray(0, used);
    const checksum = sha().update(body).digest("hex");
    await upload(config, job, blocks, body, checksum, signal);
    digest.update(body);
    manifest.update(checksum);
    bytes += used;
    blocks++;
    used = 0;
  };
  const expandedBytes = await packVerifiedStream({
    roots,
    password: job.password,
    metadata,
    stage,
    onProgress: () => {
      signal.throwIfAborted();
      stage?.signal.throwIfAborted();
    },
    async write(frame) {
      for (let offset = 0; offset < frame.length;) {
        signal.throwIfAborted();
        const length = frame.copy(part, used, offset);
        offset += length;
        used += length;
        if (used === partSize) await flush();
      }
    },
  });
  await flush();
  return {
    ...(job.checkpoint ? { checkpoint: true } : {}),
    bytes,
    expandedBytes,
    blocks,
    sha256: digest.digest("hex"),
    manifestSha256: manifest.digest("hex"),
  };
}
