import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeChildProcess from "node:child_process";
import * as NodeUtil from "node:util";
import * as NodeTimersPromises from "node:timers/promises";
import * as NodeWorkerThreads from "node:worker_threads";
import { pack, unpack } from "./archive.mjs";
import { backupStream, confirmRestore, downloadRestore, retentionRequest } from "./retention.mjs";
import { readBasis } from "./basis.mjs";
import { writeReadable } from "./readable.mjs";
import {
  captureVolumes,
  prepareVolumeImages,
  restoreVolumes,
  resumeVolumes,
  undoVolumes,
  commitVolumes,
} from "./volumes.mjs";
import { createSender, receive, send } from "./transfer.mjs";
import {
  atomicJson,
  assertUnusedTarget,
  checkQueue,
  ensureDirectories,
  excludeHome,
  legacyThemeStage,
  prepareHome,
  replaceHome,
  undoHome,
} from "./home.mjs";

const request = NodeUtil.promisify(NodeChildProcess.execFile);
const rootOf = (home) => NodePath.join(home, ".local/state/aco-portability");
const exists = NodeFS.existsSync;
const clean = (dir) => NodeFS.rmSync(dir, { recursive: true, force: true });
const terminal = (state) => ["failed", "cancelled", "completed"].includes(state);

export async function coordinate(config, input) {
  const url = new URL("/api/runtime/portability", config.controlPlaneUrl);
  if (url.protocol !== "https:") throw new Error("An HTTPS control plane is required.");
  const response = await (config.fetch ?? fetch)(url, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(20000),
    headers: { "content-type": "application/json", authorization: "Bearer " + config.token },
    body: JSON.stringify({ serverId: config.serverId, ...input }),
  });
  if (!response.ok) throw new Error("Could not confirm the transfer status.");
  const { job } = await response.json();
  if (
    job &&
    (!/^[a-z0-9-]{6,64}$/i.test(job.id) ||
      !["source", "target"].includes(job.role) ||
      job[job.role + "Id"] !== config.serverId ||
      (input.id && job.id !== input.id))
  )
    throw new Error("Invalid transfer status.");
  return job;
}

const unit = async (action) =>
  request("systemctl", ["--user", action, "t3code.service"], { timeout: 120000 });
async function probe(path) {
  const response = await fetch("http://127.0.0.1:3773/pac/system/update-" + path, {
    redirect: "error",
    signal: AbortSignal.timeout(4000),
  });
  if (!response.ok) throw new Error("ACO health check failed.");
  return response.json();
}

const system = {
  async idle() {
    const status = await probe("busy");
    return status.busy === false && !status.requestedAt && status.dispatch?.paused === false;
  },
  async stop({ idleOnly = false } = {}) {
    if (exists("/var/lib/pac-agent/dispatch-hold")) throw new Error("Finish the ACO update first.");
    const deadline = Date.now() + 60000;
    for (let i = 0; Date.now() < deadline; i++) {
      const status = await probe("busy");
      if (status.dispatch?.paused === true && status.busy === false && !status.requestedAt) {
        await unit("stop");
        return;
      }
      if (idleOnly && (status.busy || status.requestedAt)) break;
      await NodeTimersPromises.setTimeout(i < 8 ? 250 : 1000);
    }
    throw new Error("Finish active work or updates before transferring.");
  },
  async start({ paused = false } = {}) {
    await unit("start");
    const deadline = Date.now() + 90000;
    for (let i = 0; Date.now() < deadline; i++) {
      const status = await probe("health").catch(() => null);
      if (status && !status.failures?.length && (paused || !status.dispatchPaused)) return;
      await NodeTimersPromises.setTimeout(i < 16 ? 250 : 1000);
    }
    throw new Error("ACO did not start cleanly.");
  },
  forceStop: () => unit("stop"),
};

export async function restartOriginal({ home, id, services = system }) {
  const root = rootOf(home);
  const dir = NodePath.join(root, id, "volumes");
  if (exists(NodePath.join(dir, "stopped.json"))) await resumeVolumes({ dir, run: services.run });
  atomicJson(NodePath.join(root, id, "reverted"), { id });
  NodeFS.rmSync(NodePath.join(home, ".t3/pac/.aco-dispatch-paused"), { force: true });
  NodeFS.rmSync(NodePath.join(root, "hold"), { force: true });
  await services.start();
}

// A lease may have been granted but never received. The independent updater's
// heartbeat does not prove that the ACO server can actually accept work.
export async function ensureStarted(services = system) {
  await services.start();
}

export async function recoverSwitch({ home, id, services = system }) {
  const root = rootOf(home);
  const previous = NodePath.join(root, "previous", id);
  const incoming = NodePath.join(root, id, "unpacked/home");
  atomicJson(NodePath.join(root, "hold"), { id, step: "rollback" });
  await services.forceStop();
  undoHome({ home, incoming, previous });
  await undoVolumes({ rollbackDir: NodePath.join(previous, "volumes"), run: services.run });
  NodeFS.rmSync(NodePath.join(root, id, "starting"), { force: true });
  await restartOriginal({ home, id, services });
}

export async function checkStarted({ home, id, services = system }) {
  await services.start({ paused: true });
  atomicJson(NodePath.join(rootOf(home), id, "accepted"), { id });
}

export async function finishAccepted({ home, id, services = system }) {
  const rollbackDir = NodePath.join(rootOf(home), "previous", id, "volumes");
  await commitVolumes({ rollbackDir, run: services.run });
  NodeFS.rmSync(NodePath.join(home, ".t3/pac/.aco-dispatch-paused"), { force: true });
}

function releaseOf(home) {
  const file = NodePath.join(home, ".t3/service.env");
  return exists(file)
    ? NodeFS.readFileSync(file, "utf8").match(/\/opt\/pac\/runtime\/([0-9.]+)\//)?.[1]
    : undefined;
}

export async function runTransfer({
  config,
  job,
  report,
  signal = new AbortController().signal,
  services = system,
}) {
  const { home } = config;
  const root = rootOf(home),
    dir = NodePath.join(root, job.id),
    hold = NodePath.join(root, "hold");
  const file = NodePath.join(dir, "backup.aco"),
    basisFile = NodePath.join(dir, "basis.bin"),
    unpacked = NodePath.join(dir, "unpacked"),
    volumes = NodePath.join(dir, "volumes");
  const t3BaseDir = NodePath.join(home, ".t3"),
    dataDir = NodePath.join(t3BaseDir, "pac");
  const pause = NodePath.join(dataDir, ".aco-dispatch-paused");
  const previous = NodePath.join(root, "previous", job.id),
    incoming = NodePath.join(unpacked, "home");
  const retention = job.kind === "retention";
  const checkpoint = retention && job.precopy === true && job.checkpoint === true;
  const precopy = retention && job.precopy === true && !checkpoint;
  const automatic = job.kind === "restore" && job.automatic === true;
  const local = job.kind === "export" || job.kind === "restore" || retention;
  const source = job.kind === "source",
    target = job.kind === "target";
  const password = local ? job.password : job.secret;
  let stopped = false,
    sealing = false,
    applying = false,
    accepted = false,
    volumesBackup,
    restore,
    started = false;
  let progressAt = 0,
    networkAt = 0,
    networkBytes = 0;
  const reuse = new Map();
  const sender = createSender();
  let prepared;
  const phase = (phase, extra = {}) => report({ phase, ...extra });
  const status = (state, bytes) =>
    coordinate(config, { action: state ? "report" : "poll", id: job.id, state, bytes });
  const expect = async (state, bytes) => {
    const current = await status(state, bytes);
    if (current?.state !== state)
      throw new Error("Migration stopped by the owner or control plane.");
    return current;
  };
  const bytes = (value) => {
    signal.throwIfAborted();
    // The authenticated footer can arrive within the last progress interval.
    if ((job.kind === "restore" && value === job.total) || Date.now() - progressAt >= 500) {
      progressAt = Date.now();
      report({ bytes: value });
    }
  };
  const uploaded = async (value) => {
    bytes(networkBytes + value);
    if (Date.now() - networkAt > 10000) {
      networkAt = Date.now();
      await expect("transferring", networkBytes + value);
    }
  };
  const stop = async () => {
    signal.throwIfAborted();
    phase("stopping");
    if (exists(hold) || exists(pause) || exists("/var/lib/pac-agent/dispatch-hold"))
      throw new Error("ACO is already paused.");
    NodeFS.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    atomicJson(hold, { id: job.id, kind: job.kind, step: "stopping" });
    stopped = true;
    NodeFS.writeFileSync(pause, job.id, { flag: "wx", mode: 0o600 });
    await services.stop({ idleOnly: checkpoint });
    checkQueue(home);
    signal.throwIfAborted();
  };
  const start = async () => {
    NodeFS.rmSync(pause, { force: true });
    NodeFS.rmSync(hold, { force: true });
    await services.start();
    stopped = false;
  };
  const archive = async (seed, stage) => {
    const skipped = [];
    const metadata = {
      format: precopy ? "aco-home-precopy-v1" : "aco-home-v1",
      createdAt: new Date().toISOString(),
      version: releaseOf(home),
      skipped,
    };
    const roots = [
      {
        name: "home",
        path: home,
        online: precopy ? signal : undefined,
        exclude: excludeHome,
        skipStage: legacyThemeStage,
        onSkip: (path, reason) => skipped.push({ path, reason }),
      },
    ];
    if (precopy) {
      // An online export has no application-wide consistency boundary. Give
      // it a distinct format so older importers also reject it before stop().
      metadata.precopy = true;
      metadata.summary = {
        warnings: [
          "Online fallback for offline file recovery only. Files and SQLite snapshots were taken at different times. Application volumes are not included.",
        ],
      };
      skipped.push({ path: "volumes", reason: "applications were still running" });
    } else if (!seed || prepared?.images.length) {
      roots.push({ name: "volumes", path: volumes, exclude: (path) => path === "stopped.json" });
      if (!source && !retention) {
        phase("readable");
        const destination = NodePath.join(dir, "readable");
        const summary = await writeReadable({
          home,
          dataDir,
          t3BaseDir,
          destination,
          volumesDir: volumes,
        });
        metadata.summary = summary;
        roots.push({ name: "readable", path: destination });
      }
    }
    if (retention) return backupStream({ config, job, roots, metadata, signal, stage });
    if (source) {
      phase("transferring");
      // No traffic during app shutdown. Do not insert a stale heartbeat
      // immediately before the final receipt on a slow route.
      if (!seed) networkAt = Date.now();
      let sent = 0;
      let reusedBytes = 0;
      let reusedFiles = 0;
      await send({
        sender,
        reuseInstalled: true,
        job,
        config,
        round: seed ? "seed" : "final",
        signal,
        onProgress: (value) => {
          sent = value;
          return uploaded(value);
        },
        build: async ({ match, ...transport }) => {
          skipped.length = 0;
          reusedBytes = reusedFiles = 0;
          return pack({
            ...transport,
            match:
              match &&
              ((rel, fd, size) => {
                const reference = match(rel, fd, size);
                if (reference) {
                  reusedBytes += size;
                  reusedFiles++;
                }
                return reference;
              }),
            roots,
            password,
            reuse,
            metadata,
            onProgress: () => signal.throwIfAborted(),
          });
        },
      });
      networkBytes += sent;
      report({ reusedBytes, reusedFiles });
    } else {
      phase("packing");
      await pack({ roots, file, password, metadata, onProgress: bytes });
    }
    report({ skipped: skipped.length + (metadata.summary?.warnings?.length ?? 0) });
  };

  try {
    phase("checking");
    ensureDirectories(home);
    if (precopy) {
      signal.throwIfAborted();
      const receipt = await archive(true);
      signal.throwIfAborted();
      return { state: "complete", phase: "complete", receipt };
    }
    if (automatic) {
      assertUnusedTarget(home);
      phase("downloading");
      await downloadRestore({ config, job, file, signal, onProgress: bytes });
    }
    if (source || job.kind === "export" || retention) {
      if (source) {
        await expect("transferring");
        networkAt = Date.now();
        // Pull the helper and capture immutable images while the old machine
        // still serves requests. Revalidate the inventory after the fence.
        prepared = await prepareVolumeImages({ dir: volumes, home, run: services.run }).catch(
          () => undefined,
        );
        signal.throwIfAborted();
        // A live file may change during this optional pass. Only the stopped
        // final pass can publish the manifest the target restores.
        try {
          await archive(true);
        } catch {
          signal.throwIfAborted();
          await expect("transferring");
        }
        await expect("transferring", networkBytes);
      }
      if (checkpoint) {
        if (services.idle && !(await services.idle())) throw new Error("ACO is busy.");
        prepared = await prepareVolumeImages({ dir: volumes, home, run: services.run });
        const grant = await retentionRequest(config, "poll");
        if (
          grant?.id !== job.id ||
          !grant.checkpoint ||
          grant.password !== job.password ||
          (services.idle && !(await services.idle()))
        )
          throw new Error("Checkpoint no longer available.");
      }
      await stop();
      phase("apps");
      const capture = checkpoint
        ? AbortSignal.any([signal, AbortSignal.timeout(180_000)])
        : undefined;
      volumesBackup = await captureVolumes({
        dir: volumes,
        home,
        run: services.run,
        prepared,
        signal: capture,
      });
      const receipt = await archive(
        false,
        checkpoint
          ? {
              file,
              signal: capture,
              async resume() {
                await volumesBackup.resume();
                volumesBackup = undefined;
                await start();
                clean(volumes);
                signal.throwIfAborted();
              },
            }
          : undefined,
      );
      signal.throwIfAborted();
      if (checkpoint) return { state: "complete", phase: "complete", receipt };
      if (retention) {
        // Keep stopped.json for the paid reboot. Drop all temporary plaintext
        // archives before the controller may acknowledge a verified backup.
        for (const name of NodeFS.readdirSync(volumes))
          if (name !== "stopped.json") clean(NodePath.join(volumes, name));
        atomicJson(hold, { id: job.id, kind: job.kind, step: "retained", receipt });
        return { state: "held", phase: "held" };
      }
      if (!source) {
        await volumesBackup.resume();
        await start();
        clean(volumes);
        clean(NodePath.join(dir, "readable"));
        const size = NodeFS.statSync(file).size;
        return { state: "ready", phase: "ready", bytes: size, total: size };
      }
      // Persist the hold *before* the commit request. A lost response must
      // never bring an old writer back while its replacement may be live.
      atomicJson(hold, { id: job.id, kind: job.kind, step: "sealed" });
      sealing = true;
      const current = await status("sealed", networkBytes);
      if (!["sealed", "restoring", "completed"].includes(current?.state))
        throw new Error("Source transfer was not sealed.");
      return { state: "held", phase: "held", bytes: networkBytes };
    }
    if (target) {
      phase("transferring");
      const controller = new AbortController();
      let polling = false;
      const monitor = setInterval(async () => {
        if (polling) return;
        polling = true;
        try {
          const current = await status();
          if (!current || terminal(current.state)) controller.abort();
        } catch {
          /* Expiring credentials still bound the wait. */
        } finally {
          polling = false;
        }
      }, 5000);
      try {
        if (!exists(file))
          await receive({
            file,
            basisFile,
            job,
            config,
            dir: NodePath.join(dir, "blocks"),
            signal: AbortSignal.any([signal, controller.signal]),
            onProgress: bytes,
            onReady: () => (job.state === "pending" ? expect("ready") : undefined),
          });
      } finally {
        clearInterval(monitor);
      }
      clean(NodePath.join(dir, "blocks"));
    }
    phase("checking");
    clean(unpacked);
    const stage = () =>
      unpack({
        file,
        password,
        destination: unpacked,
        onProgress: bytes,
        resolveReference: target ? (entry) => readBasis(basisFile, entry) : undefined,
      });
    // Only the private staging tree can be written before the source seal.
    // Drain both operations before rollback so neither can race cleanup.
    const confirm = async (waiting) => {
      if (!target) return;
      for (let i = 0; ; i++) {
        waiting.throwIfAborted();
        const current = await status();
        waiting.throwIfAborted();
        if (current?.state === "sealed" || current?.state === "restoring") break;
        if (!current || terminal(current.state) || Date.now() > job.expiresAt)
          throw new Error("Source did not confirm it stopped.");
        await NodeTimersPromises.setTimeout(i < 3 ? 200 : 1000, undefined, { signal: waiting });
      }
      await expect("restoring");
    };
    const staging = new AbortController();
    const [staged, confirmed] = await Promise.allSettled([
      stage().catch((error) => {
        staging.abort();
        throw error;
      }),
      confirm(AbortSignal.any([signal, staging.signal])),
    ]);
    if (staged.status === "rejected") throw staged.reason;
    if (confirmed.status === "rejected") throw confirmed.reason;
    const metadata = staged.value;
    if (metadata?.precopy || metadata?.format === "aco-home-precopy-v1")
      throw new Error("This online fallback is for offline file recovery only.");
    if (metadata?.format !== "aco-home-v1" || !Array.isArray(metadata.skipped))
      throw new Error("Invalid ACO backup.");
    ensureDirectories(incoming, true);
    const version = releaseOf(home);
    if (
      version &&
      metadata.version &&
      version.localeCompare(metadata.version, "en", { numeric: true }) < 0
    )
      throw new Error("Update the destination ACO first.");
    report({ skipped: metadata.skipped.length });
    if (automatic) {
      await confirmRestore(config, job);
      assertUnusedTarget(home);
      // The authenticated staging tree is complete. Release the encrypted
      // download before the Docker import needs more space.
      clean(file);
    }
    await stop();
    if (automatic) assertUnusedTarget(home);
    NodeFS.mkdirSync(previous, { recursive: true, mode: 0o700 });
    await prepareHome({ home, incoming, previous });
    if (automatic) await confirmRestore(config, job);
    signal.throwIfAborted();
    phase("restoring");
    atomicJson(hold, { id: job.id, kind: job.kind, step: "restoring" });
    applying = true;
    restore = await restoreVolumes({
      dir: NodePath.join(unpacked, "volumes"),
      home,
      replace: !automatic,
      rollbackDir: NodePath.join(previous, "volumes"),
      run: services.run,
    });
    // A large image load can outlast a grant. Roll back new volumes if the
    // target was revoked while Docker was importing them.
    if (automatic) {
      await confirmRestore(config, job);
      assertUnusedTarget(home, job.id);
    }
    replaceHome({ home, incoming, previous });
    phase("starting");
    started = true;
    atomicJson(NodePath.join(dir, "starting"), { id: job.id });
    NodeFS.rmSync(hold, { force: true });
    await checkStarted({ home, id: job.id, services });
    stopped = false;
    accepted = true;
    await finishAccepted({ home, id: job.id, services });
    if (target) await expect("completed");
    clean(unpacked);
    if (target) clean(basisFile);
    clean(file);
    return { state: "complete", phase: "complete" };
  } catch (error) {
    // A precopy never owns a transfer directory, user job or write fence.
    if (precopy) return { state: "failed", phase: "failed" };
    if (automatic && error?.retryDownload && !stopped && !applying)
      return { state: "held", phase: "downloading" };
    let held =
      accepted || exists(NodePath.join(dir, "accepted")) || error instanceof AggregateError;
    if (sealing) {
      const current = await status().catch(() => null);
      held = !["failed", "cancelled"].includes(current?.state);
    }
    if (!held) {
      try {
        if (started) {
          atomicJson(hold, { id: job.id, kind: job.kind, step: "rollback" });
          await (services.forceStop ?? services.stop)();
          stopped = true;
        }
        if (applying) {
          undoHome({ home, incoming, previous });
          await restore?.rollback();
          NodeFS.rmSync(NodePath.join(dir, "starting"), { force: true });
        }
        await volumesBackup?.resume();
        if (stopped) {
          atomicJson(NodePath.join(dir, "reverted"), { id: job.id });
          await start();
        }
      } catch {
        held = true;
      }
    }
    if (!held) {
      if (!applying && job.kind === "restore" && !automatic) clean(previous);
      if (!local) {
        atomicJson(NodePath.join(dir, "reverted"), { id: job.id });
        const failed = await status("failed").catch(() => null);
        held = !["failed", "cancelled"].includes(failed?.state);
      }
      clean(unpacked);
      clean(volumes);
      clean(NodePath.join(dir, "blocks"));
      clean(basisFile);
      clean(NodePath.join(dir, "readable"));
      if (job.kind !== "restore" || automatic) clean(file);
    }
    if (
      held &&
      !accepted &&
      !exists(hold) &&
      !exists(NodePath.join(dir, "reverted")) &&
      !exists(NodePath.join(dir, "accepted"))
    )
      atomicJson(hold, { id: job.id, kind: job.kind, step: "review" });
    const retry = job.kind === "restore" && !automatic && !applying && !held && !signal.aborted;
    const state = held ? "held" : signal.aborted ? "cancelled" : retry ? "uploading" : "failed";
    const message = held
      ? "Transfer paused. Check both computers before restarting."
      : signal.aborted
        ? undefined
        : error?.code === "ENOSPC"
          ? "Not enough free storage."
          : error instanceof Error &&
              !error.message.includes("\n") &&
              !error.message.startsWith("Command failed")
            ? error.message.slice(0, 220)
            : "ACO transfer failed. Check storage, databases and app status.";
    return {
      state,
      phase: state,
      error: message,
      ...(retry ? { bytes: NodeFS.statSync(file).size } : {}),
    };
  } finally {
    sender.close();
  }
}

if (NodeWorkerThreads.parentPort && NodeWorkerThreads.workerData?.acoTransfer) {
  const controller = new AbortController();
  NodeWorkerThreads.parentPort.on("message", () => controller.abort());
  const result = await runTransfer({
    ...NodeWorkerThreads.workerData.acoTransfer,
    signal: controller.signal,
    report: (patch) => NodeWorkerThreads.parentPort.postMessage({ patch }, []),
  });
  NodeWorkerThreads.parentPort.postMessage({ result }, []);
  NodeWorkerThreads.parentPort.close();
}
