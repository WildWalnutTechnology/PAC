import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeCrypto from "node:crypto";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeWorkerThreads from "node:worker_threads";
import { atomicJson } from "./home.mjs";
import {
  coordinate,
  ensureStarted,
  restartOriginal,
  recoverSwitch,
  checkStarted,
  finishAccepted,
} from "./engine.mjs";
import { clearTransferKeys } from "./transfer.mjs";
import { matchesRestore, retentionRequest } from "./retention.mjs";

const CHUNK = 4194304,
  UPLOAD_WINDOW = 36,
  base = "/pac/system/portability";
const exists = NodeFS.existsSync;
const read = (file) => JSON.parse(NodeFS.readFileSync(file, "utf8"));
const remove = (path) => NodeFS.rmSync(path, { recursive: true, force: true });
const validId = (id) => typeof id === "string" && /^[a-f0-9-]{36}$/i.test(id);
const error = (message, status = 409) => {
  throw Object.assign(new Error(message), { status });
};
function password(value) {
  if (
    typeof value !== "string" ||
    value.length < 12 ||
    value.length > 256 ||
    /[\r\n\0]/.test(value)
  )
    error("Use a password of 12–256 characters.", 400);
  return value;
}

function transfer(config, job, change, finish) {
  const worker = new NodeWorkerThreads.Worker(new URL("./engine.mjs", import.meta.url), {
    workerData: { acoTransfer: { config, job } },
  });
  let done = false;
  worker.on("message", ({ patch, result }) => {
    if (patch) change(patch);
    if (result) {
      done = true;
      finish(result);
    }
  });
  worker.on("error", () => {
    /* The exit handler checks persistent fences. */
  });
  worker.on("exit", () => {
    if (!done) finish(null);
  });
  return () => worker.postMessage("cancel", []);
}

export function createController(config, launch = transfer, services) {
  const root = NodePath.join(config.home, ".local/state/aco-portability");
  NodeFS.mkdirSync(root, { recursive: true, mode: 0o700 });
  if (NodeFS.realpathSync(root) !== root)
    throw new Error("Expected a private physical working directory.");
  NodeFS.chmodSync(root, 0o700);
  const statusFile = NodePath.join(root, "status.json"),
    restoreReceipt = NodePath.join(root, "retention-restore.json"),
    precopyReceipt = NodePath.join(root, "retention-precopy.json"),
    active = NodePath.join(root, "active"),
    hold = NodePath.join(root, "hold");
  // Keep the owner's pending upload or saved manual export intact. The
  // unattended backup uses its own private directory and only the active lock.
  const lock = exists(active) ? read(active) : null;
  const bootCheckUntil = Date.now() + 10 * 60_000;
  let retentionId = null,
    checkpointActive = false,
    stopPrecopy = null,
    retryPrecopyAt = 0,
    retryBackupAt = 0,
    nextRetentionCheck = 0;
  if (lock?.kind === "retention" || lock?.kind === "checkpoint") {
    if (!validId(lock.id)) throw new Error("Invalid backup identity.");
    retentionId = lock.id;
    checkpointActive = lock.kind === "checkpoint";
  }
  let job = exists(statusFile) ? read(statusFile) : null;
  if (job && !validId(job.id)) throw new Error("Invalid local transfer identity.");
  const awaitingRestore = () => job?.automatic === true && !job.confirmed;
  const work = () => NodePath.join(root, job.id);
  const file = () => NodePath.join(work(), "backup.aco");
  const fenced = () =>
    exists(hold) ||
    exists(NodePath.join(work(), "reverted")) ||
    exists(NodePath.join(work(), "accepted")) ||
    exists(NodePath.join(work(), "starting"));
  let cancel = null,
    polling = false;
  // Keep the updater out of the boot/receipt window even after the service
  // hold has been lifted. The worker may be restarted at any point here.
  const syncActive = () => {
    if (retentionId) return;
    if (awaitingRestore() || (job && ["running", "held"].includes(job.state))) {
      if (!exists(active)) atomicJson(active, { id: job.id, kind: job.kind });
    } else NodeFS.rmSync(active, { force: true });
  };
  const update = (patch) => {
    const next = { ...job, ...patch, updatedAt: new Date().toISOString() };
    atomicJson(statusFile, next);
    job = next;
    if (patch.state !== undefined) syncActive();
    return job;
  };
  const status = () => ({ supported: true, job });
  const busy = () =>
    !!retentionId ||
    !!cancel ||
    (!!job && ["pending", "running", "uploading", "held"].includes(job.state)) ||
    exists(hold);
  function discard() {
    if (job) remove(work());
    NodeFS.rmSync(statusFile, { force: true });
    job = null;
  }
  function prepare(kind, id = NodeCrypto.randomUUID()) {
    if (busy() || job?.state === "ready") error("Finish or remove the current transfer first.");
    stopPrecopy?.();
    if (job) discard();
    NodeFS.mkdirSync(NodePath.join(root, id), { mode: 0o700 });
    update({ id, kind, state: "pending", phase: "queued", bytes: 0 });
  }
  function run(input, finished) {
    stopPrecopy?.();
    atomicJson(active, { id: job.id, kind: job.kind });
    update({ state: "running", phase: "queued", error: undefined });
    try {
      cancel = launch(config, { ...job, ...input }, update, (result) => {
        cancel = null;
        const held = fenced();
        update(
          result ?? {
            state: held ? "held" : "failed",
            phase: held ? "held" : "failed",
            error: "ACO transfer interrupted.",
          },
        );
        finished?.();
      });
    } catch {
      cancel = null;
      const state = fenced() || job.kind === "target" ? "held" : "failed";
      update({ state, phase: state, error: "Could not start ACO transfer." });
      finished?.();
    }
    return job;
  }
  function command(body) {
    if (retentionId || awaitingRestore()) error("A backup is in progress.");
    if (body.action === "export") {
      const key = password(body.password);
      prepare("export");
      update({
        fileName:
          "ACO-" + new Date().toISOString().slice(0, 10) + "-" + job.id.slice(0, 8) + ".aco",
      });
      return run({ password: key });
    }
    if (body.action === "upload") {
      if (
        !Number.isSafeInteger(body.total) ||
        body.total < 24 ||
        !/^([0-9a-f]{64})$/.test(body.fingerprint)
      )
        error("Invalid backup file.", 400);
      const disk = NodeFS.statfsSync(root);
      if (body.total > disk.bavail * disk.bsize - 256 * 1024 * 1024)
        error("Not enough free storage.", 507);
      prepare("restore");
      NodeFS.closeSync(NodeFS.openSync(file(), "wx", 0o600));
      return update({
        state: "uploading",
        phase: "uploading",
        uploadWindow: UPLOAD_WINDOW,
        received: [],
        total: body.total,
        fingerprint: body.fingerprint,
        fileName: String(body.fileName ?? "backup.aco")
          .replace(/[\x00-\x1f/\\]/g, "")
          .slice(0, 256),
      });
    }
    if (!job || body.id !== job.id) error("Transfer not found.", 404);
    if (
      body.action === "cancel" &&
      cancel &&
      ["export", "restore"].includes(job.kind) &&
      !["restoring", "starting"].includes(job.phase)
    ) {
      cancel();
      return status();
    }
    if (body.action === "cancel" && job.state === "uploading") {
      remove(file());
      update({ state: "cancelled", phase: "cancelled" });
      return status();
    }
    if (body.action === "remove" && !busy()) {
      discard();
      return status();
    }
    if (
      body.action === "restore" &&
      body.confirm === true &&
      job.state === "uploading" &&
      job.bytes === job.total
    ) {
      const key = password(body.password);
      // A password or drain retry reuses the upload, never the previous
      // attempt's recovery decision.
      NodeFS.rmSync(NodePath.join(work(), "reverted"), { force: true });
      return run({ password: key });
    }
    error("Transfer state changed. Refresh and try again.");
  }
  // File length alone cannot prove that a sparse upload is complete. Only the
  // contiguous prefix can advance the restore gate. Keep the sparse tail bounded.
  function uploadSize() {
    const last = job.received?.at(-1);
    return last === undefined ? job.bytes : Math.min(job.total, last + CHUNK);
  }
  function part(id, offset, input) {
    if (retentionId || awaitingRestore()) error("A backup is in progress.");
    if (job?.id !== id) error("Transfer not found.", 404);
    if (!Number.isSafeInteger(offset) || offset < 0) error("Invalid offset.", 400);
    if (input) {
      if (
        job.state !== "uploading" ||
        offset % CHUNK !== 0 ||
        offset < job.bytes ||
        offset - job.bytes >= (job.uploadWindow ?? 1) * CHUNK ||
        job.received?.includes(offset) ||
        input.length !== Math.min(job.total - offset, CHUNK) ||
        !input.length
      )
        error("Upload offset mismatch.");
      if (
        !offset &&
        NodeCrypto.createHash("sha256").update(input.subarray(0, 65536)).digest("hex") !==
          job.fingerprint
      )
        error("Backup does not match the selected file.");
      const fd = NodeFS.openSync(file(), NodeFS.constants.O_WRONLY | NodeFS.constants.O_NOFOLLOW);
      try {
        const before = uploadSize();
        if (NodeFS.fstatSync(fd).size !== before) error("Upload changed.");
        try {
          let n = 0;
          while (n < input.length) {
            const count = NodeFS.writeSync(fd, input, n, input.length - n, offset + n);
            if (count === 0) throw new Error("Short write.");
            n += count;
          }
          NodeFS.fsyncSync(fd);
          const received = [...(job.received ?? []), offset].sort((a, b) => a - b);
          let bytes = job.bytes;
          while (received[0] === bytes) {
            received.shift();
            bytes = Math.min(job.total, bytes + CHUNK);
          }
          return update({ bytes, received });
        } catch (e) {
          NodeFS.ftruncateSync(fd, before);
          throw e;
        }
      } finally {
        NodeFS.closeSync(fd);
      }
    }
    if (job.state !== "ready" || offset >= job.bytes || job.kind !== "export")
      error("Backup is not ready.");
    const out = Buffer.alloc(Math.min(CHUNK, job.bytes - offset));
    const fd = NodeFS.openSync(file(), NodeFS.constants.O_RDONLY | NodeFS.constants.O_NOFOLLOW);
    try {
      if (NodeFS.readSync(fd, out, 0, out.length, offset) !== out.length)
        error("Incomplete archive.");
    } finally {
      NodeFS.closeSync(fd);
    }
    return out;
  }
  function recover() {
    if (!job) return syncActive();
    if (job.state === "uploading") {
      const info = NodeFS.lstatSync(file(), { throwIfNoEntry: false });
      if (!info?.isFile() || info.size < job.bytes)
        update({ state: "failed", phase: "failed", error: "Incomplete upload." });
      else if (info.size < uploadSize()) {
        NodeFS.truncateSync(file(), job.bytes);
        update({ received: [] });
      } else if (info.size > uploadSize()) NodeFS.truncateSync(file(), uploadSize());
    } else if (["pending", "running"].includes(job.state)) {
      const held = fenced();
      update({
        state: held || job.kind === "target" || awaitingRestore() ? "held" : "failed",
        phase: held || job.kind === "target" || awaitingRestore() ? "held" : "failed",
        error: "ACO transfer interrupted.",
      });
    }
    syncActive();
  }

  // Retain the outcome even if a later manual export replaces status.json.
  // A lost acknowledgement can only resend the receipt, never apply again.
  async function reportRestore() {
    if (!awaitingRestore() || !["complete", "failed", "cancelled"].includes(job.state)) return;
    const action = job.state === "complete" ? "restored" : "restore_failed";
    const id = job.id;
    if (exists(restoreReceipt)) {
      const receipt = read(restoreReceipt);
      if (receipt.id !== id || receipt.action !== action || receipt.serverId !== config.serverId)
        error("Recovery receipt mismatch.");
    } else {
      if (action === "restored") await ensureStarted(services);
      atomicJson(restoreReceipt, { id, action, serverId: config.serverId });
    }
    await retentionRequest(config, action, { id });
    update({ confirmed: true, state: job.state });
  }

  async function startRestore(restore) {
    if (awaitingRestore()) {
      if (!matchesRestore(job, restore)) {
        update({ state: "failed", phase: "failed" });
        remove(file());
        return reportRestore();
      }
    } else {
      const { id, sha256, bytes: total, expiresAt } = restore;
      if (exists(restoreReceipt)) {
        const previous = read(restoreReceipt);
        const success =
          previous.id === id &&
          previous.serverId === config.serverId &&
          previous.action === "restored";
        return retentionRequest(config, success ? "restored" : "restore_failed", { id });
      }
      if (job || expiresAt * 1000 <= Date.now() || exists(NodePath.join(root, id)))
        return retentionRequest(config, "restore_failed", { id });
      // The portability unit and first database migration start independently.
      if (
        !exists(NodePath.join(config.home, ".t3/userdata/statev2.sqlite")) &&
        Date.now() < bootCheckUntil
      )
        return;
      NodeFS.mkdirSync(NodePath.join(root, id), { mode: 0o700 });
      update({
        id,
        kind: "restore",
        automatic: true,
        sha256,
        total,
        state: "pending",
        phase: "queued",
        bytes: 0,
      });
    }
    // Passwords are transferred to the thread in memory only.
    await new Promise((done) =>
      run({ password: restore.password, expiresAt: restore.expiresAt }, done),
    );
    await reportRestore();
  }

  async function reconcileRetention() {
    const id = retentionId;
    const dir = NodePath.join(root, id);
    const marker = exists(hold) ? read(hold) : null;
    if (marker && (marker.kind !== "retention" || marker.id !== id))
      throw new Error("Unexpected hold during backup.");
    const remote = await retentionRequest(config, "poll");
    if (remote?.restore) error("Unexpected restore while the original is retained.");
    if (remote?.id && marker?.step === "retained") {
      // A lost receipt, service restart or provider reboot cannot authorize
      // new writes. Wait for the control plane to release this machine.
      if (remote.id === id && !remote.ready)
        await retentionRequest(config, "complete", { id, ...marker.receipt });
      return;
    }
    if (remote?.id === id) {
      if (remote.ready) return;
      // A fresh encryption salt cannot continue a partial stream. Retire the
      // interrupted upload and wait for a new job rather than overwriting it.
      await retentionRequest(config, "failed", { id });
      // Back off the expensive copy, not paid recovery acknowledgements.
      retryBackupAt = Date.now() + 15 * 60_000;
      nextRetentionCheck = 0;
    }
    if (marker || exists(NodePath.join(dir, "reverted")))
      await restartOriginal({ home: config.home, id, services });
    else if (remote?.resumeId) await ensureStarted(services);
    if (remote?.resumeId) await retentionRequest(config, "resumed", { id: remote.resumeId });
    remove(dir);
    retentionId = null;
    syncActive();
  }

  async function uploadRetention(remote) {
    const { id } = remote;
    let monitor;
    try {
      return await new Promise((resolve) => {
        const stop = launch(config, { ...remote, kind: "retention" }, () => {}, resolve);
        if (remote.precopy) stopPrecopy = stop;
        // Even during a long local volume copy or highly compressible stream,
        // renewal cancels the backup without waiting for the next PUT.
        let checking = false;
        monitor = setInterval(async () => {
          if (checking) return;
          checking = true;
          try {
            if (remote.precopy) {
              // A poll crossing expiry can allocate the final backup. Finish
              // this fallback first, unless the owner starts a migration.
              // Each PUT and completion rechecks the original grant.
              if ((await coordinate(config, { action: "poll" }))?.secret) stop();
              return;
            }
            const current = await retentionRequest(config, "poll");
            if (!current || current.id !== id || current.precopy !== remote.precopy) stop();
          } catch {
            // Upload authorization is also checked on every block and commit.
          } finally {
            checking = false;
          }
        }, 10_000);
      });
    } finally {
      clearInterval(monitor);
      stopPrecopy = null;
    }
  }

  // A checkpoint of a paid machine never has authority to keep it stopped.
  // Recover locally even if the control plane is unavailable after a crash.
  async function releaseCheckpoint(interrupted) {
    const id = retentionId;
    const dir = NodePath.join(root, id);
    const marker = exists(hold) ? read(hold) : null;
    if (marker && (marker.kind !== "retention" || marker.id !== id || marker.step === "retained"))
      error("Unexpected hold during checkpoint.");
    if (
      marker ||
      (interrupted &&
        (exists(NodePath.join(dir, "volumes/stopped.json")) ||
          exists(NodePath.join(dir, "reverted"))))
    ) {
      await restartOriginal({ home: config.home, id, services });
    }
    remove(dir);
    retentionId = null;
    checkpointActive = false;
    syncActive();
  }

  async function startPrecopy(remote) {
    // Restarting a partial encrypted stream needs a new ID and salt. A
    // finished stream only needs to replay the saved completion receipt.
    const { id } = remote;
    nextRetentionCheck = 0;
    let pending = exists(precopyReceipt) ? read(precopyReceipt) : null;
    if (pending?.id !== id) {
      atomicJson(precopyReceipt, { id });
      if (remote.checkpoint) {
        NodeFS.mkdirSync(NodePath.join(root, id), { mode: 0o700 });
        atomicJson(active, { id, kind: "checkpoint" });
        retentionId = id;
        checkpointActive = true;
      }
      const result = await uploadRetention(remote);
      pending = { id, receipt: result?.receipt };
      if (pending.receipt) atomicJson(precopyReceipt, pending);
      if (remote.checkpoint) await releaseCheckpoint(!result || result.state === "held");
    }
    if (pending.receipt && !!pending.receipt.checkpoint === remote.checkpoint) {
      await retentionRequest(config, "complete", { ...pending.receipt, id });
    } else {
      await retentionRequest(config, "failed", { id });
      retryPrecopyAt = Date.now() + 15 * 60_000;
      if (remote.checkpoint) {
        // A busy machine or low disk space may prevent a consistent snapshot.
        // Offer a file-only copy until the next full attempt.
        const fallback = await retentionRequest(config, "poll", { checkpoint: false });
        if (fallback?.precopy && !fallback.ready && fallback.id !== id && !busy())
          return startPrecopy(fallback);
      }
    }
    NodeFS.rmSync(precopyReceipt, { force: true });
    if (pending.receipt) return "waiting";
  }

  async function startRetention(remote) {
    const { id } = remote;
    // An exclusive mkdir prevents a remote ID collision from modifying an
    // existing manual transfer or its rollback data.
    NodeFS.mkdirSync(NodePath.join(root, id), { mode: 0o700 });
    atomicJson(active, { id, kind: "retention" });
    retentionId = id;
    await uploadRetention(remote);
    await reconcileRetention();
  }

  async function poll() {
    if (polling || cancel) return;
    polling = true;
    try {
      if (checkpointActive) await releaseCheckpoint(true);
      if (retentionId) return await reconcileRetention();
      if (awaitingRestore() && job.state !== "held") return await reportRestore();
      if (job?.state === "held") {
        const id = job.id;
        const marker = exists(hold) ? read(hold) : null;
        const recovery = { home: config.home, id, services };
        const reportRollback = async () => {
          if (job.kind === "target" || job.kind === "source") {
            const result = await coordinate(config, { action: "report", id, state: "failed" });
            if (!["cancelled", "failed"].includes(result?.state)) return;
          }
          update({ state: "failed", phase: "failed", error: "Interrupted transfer rolled back." });
          await reportRestore();
        };
        if (exists(NodePath.join(work(), "reverted"))) {
          await restartOriginal(recovery);
          await reportRollback();
          return;
        }
        if (
          !marker &&
          exists(NodePath.join(work(), "starting")) &&
          !exists(NodePath.join(work(), "accepted"))
        ) {
          try {
            await checkStarted(recovery);
          } catch (error) {
            if (exists(NodePath.join(work(), "accepted"))) throw error;
            await recoverSwitch(recovery);
            await reportRollback();
            return;
          }
        }
        if (exists(NodePath.join(work(), "accepted"))) {
          await finishAccepted(recovery);
          if (job.kind === "target") {
            const result = await coordinate(config, { action: "report", id, state: "completed" });
            if (result?.state !== "completed") return;
          }
          remove(NodePath.join(work(), "unpacked"));
          remove(NodePath.join(work(), "basis.bin"));
          remove(file());
          update({ state: "complete", phase: "complete", error: undefined });
          await reportRestore();
          return;
        }
        if (!marker && awaitingRestore()) {
          const current = await retentionRequest(config, "poll");
          return await startRestore(current?.restore);
        }
        if (!marker && job.kind === "target") {
          const current = await coordinate(config, { action: "poll", id });
          if (current?.secret) run(current);
          else if (["cancelled", "failed"].includes(current?.state)) {
            remove(NodePath.join(work(), "basis.bin"));
            update({ state: "failed", phase: "failed" });
          }
          return;
        }
        if (!marker || marker.id !== id) return;
        if (
          ["restoring", "rollback"].includes(marker.step) &&
          ["target", "restore"].includes(job.kind)
        ) {
          await recoverSwitch(recovery);
          await reportRollback();
          return;
        }
        if (marker.step === "stopping" || marker.step === "sealed") {
          if (job.kind === "source") {
            const result = await coordinate(config, { action: "poll", id });
            if (result?.state === "completed") {
              remove(NodePath.join(work(), "volumes"));
              update({ state: "complete", phase: "complete", error: undefined });
              return;
            }
            if (!["failed", "cancelled"].includes(result?.state)) {
              // The process can stop after persisting the final-file receipt
              // but before the control plane sees the source's seal.
              if (marker.step === "sealed" && result?.state === "transferring") {
                await coordinate(config, {
                  action: "report",
                  id,
                  state: "sealed",
                  bytes: job.bytes,
                });
                return;
              }
              if (marker.step !== "stopping") return;
              const confirmed = await coordinate(config, { action: "report", id, state: "failed" });
              if (confirmed?.state !== "failed") return;
            }
          }
          await restartOriginal(recovery);
          await reportRollback();
        }
        return;
      }
      if (exists(hold)) return;
      if (Date.now() >= nextRetentionCheck) {
        nextRetentionCheck =
          Date.now() < Math.max(bootCheckUntil, retryBackupAt) ? 0 : Date.now() + 5 * 60_000;
        // Older control planes may not support automatic backups. Do not
        // interfere with the existing owner-initiated migration channel.
        const backup = await retentionRequest(config, "poll").catch(() => undefined);
        if (backup !== undefined && !backup?.precopy && exists(precopyReceipt))
          NodeFS.rmSync(precopyReceipt, { force: true });
        if (backup && !cancel && !exists(active) && !exists(hold)) {
          if (backup.restore) return await startRestore(backup.restore);
          if (backup.resumeId) {
            // Reissue a lost receipt even when the backup never reached disk.
            nextRetentionCheck = 0;
            retryBackupAt = 0;
            await ensureStarted(services);
            if (!cancel && !exists(active) && !exists(hold))
              await retentionRequest(config, "resumed", { id: backup.resumeId });
            return;
          }
          if (!backup.ready && backup.expiresAt * 1000 > Date.now()) {
            if (backup.precopy) {
              if (!busy() && Date.now() >= retryPrecopyAt) return await startPrecopy(backup);
            } else if (Date.now() >= retryBackupAt) {
              return await startRetention(backup);
            }
          }
        }
      }
      const remote = await coordinate(config, { action: "poll" });
      if (!remote || !validId(remote.id) || !remote.secret || cancel) return;
      if (busy() || job?.state === "ready") {
        await coordinate(config, { action: "report", id: remote.id, state: "failed" });
        return;
      }
      // Poll quickly while the destination is preparing this job.
      // Idle machines keep the normal fleet-wide polling interval.
      if (remote.role === "source" && remote.state === "pending") return "waiting";
      if (job?.id === remote.id) {
        if (job.state === "failed")
          await coordinate(config, { action: "report", id: remote.id, state: "failed" });
        return;
      }
      if (remote.role === "source" && !["ready", "transferring"].includes(remote.state)) return;
      prepare(remote.role, remote.id);
      run(remote);
    } finally {
      polling = false;
    }
  }
  return { status, command, part, poll, recover, root };
}

export function serve(controller) {
  const sock = NodePath.join(controller.root, "api.sock");
  NodeFS.rmSync(sock, { force: true });
  const api = NodeHttp.createServer(async (req, res) => {
    res.setHeader("content-type", "application/json");
    try {
      const url = new URL(req.url, "http://localhost");
      const path = url.pathname;
      const parts = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > (req.method === "PUT" ? CHUNK : 8192)) error("Transfer part too large.", 413);
        parts.push(chunk);
      }
      const bytes = Buffer.concat(parts);
      if (path === base && req.method === "GET")
        return res.end(JSON.stringify(controller.status()));
      if (path === base && req.method === "POST") {
        let body;
        try {
          body = JSON.parse(bytes);
        } catch {
          error("Invalid transfer request.", 400);
        }
        if (!body || typeof body.action !== "string") error("Invalid action.", 400);
        return res.end(JSON.stringify(controller.command(body)));
      }
      if (path === base + "/unpack" && req.method === "GET") {
        res.setHeader("content-type", "application/octet-stream");
        return res.end(NodeFS.readFileSync(NodePath.join(import.meta.dirname, "archive.mjs")));
      }
      const match = path.match(/^\/pac\/system\/portability\/([0-9a-f-]{36})\/(chunk|download)$/i);
      if (!match) error("Not found.", 404);
      const offset = Number(url.searchParams.get("offset"));
      if (req.method === "PUT" && match[2] === "chunk")
        return res.end(JSON.stringify(controller.part(match[1], offset, bytes)));
      if (req.method === "GET" && match[2] === "download") {
        const data = controller.part(match[1], offset);
        res.setHeader("content-type", "application/octet-stream");
        return res.end(data);
      }
      error("Invalid method.", 405);
    } catch (e) {
      res.statusCode = e.status ?? 500;
      res.end(
        JSON.stringify({
          code: "transfer_failed",
          message: e.status ? e.message : "Transfer failed. Check available storage.",
        }),
      );
    }
  });
  return api.listen(sock);
}

if (import.meta.main) {
  process.umask(0o077);
  const env = Object.fromEntries(
    NodeFS.readFileSync("/etc/pac/runtime.env", "utf8")
      .split("\n")
      .flatMap((line) => {
        const match = line.match(/^(PAC_[A-Z_]+)='([^']+)'$/);
        return match ? [[match[1], match[2]]] : [];
      }),
  );
  const config = {
    home: NodeFS.realpathSync(NodeOS.homedir()),
    serverId: env.PAC_SERVER_ID,
    controlPlaneUrl: env.PAC_CONTROL_PLANE_URL,
    token: env.PAC_RUNTIME_TOKEN,
  };
  if (!config.serverId || !config.token || !config.controlPlaneUrl)
    throw new Error("Invalid PAC runtime settings.");
  const controller = createController(config);
  clearTransferKeys(config.home);
  controller.recover();
  serve(controller);
  const run = async () => {
    const next = await controller
      .poll()
      .catch(() => console.warn("ACO transfer coordination unavailable, retrying."));
    setTimeout(run, next === "waiting" ? 2000 : 30000);
  };
  void run();
}
