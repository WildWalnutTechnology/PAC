// oxlint-disable effecttsgo/node-builtin-import -- Docker pulls use a local Unix socket outside Effect.
/**
 * Streams `docker pull` byte progress from the local Docker Engine socket (`POST /images/create`).
 * When the socket is unavailable or requires registry credentials, callers fall back to the CLI.
 */
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";

import type { PacProgress } from "@t3tools/pac-contracts";

import { isRecord } from "../util.ts";

export type PullImage = (
  image: string,
  onProgress: (progress: PacProgress) => void,
  options?: { timeoutMs?: number },
) => Promise<boolean>;

interface LayerState {
  current: number;
  total: number;
  done: boolean;
}

/**
 * Aggregates Docker Engine NDJSON pull events across all layers into one `PacProgress` stream
 * (bytes downloaded, total when known, sliding-window speed, and extraction phase).
 */
export class DockerPullProgressTracker {
  private readonly layers = new Map<string, LayerState>();
  private readonly samples: Array<{ readonly at: number; readonly bytes: number }> = [];
  private readonly now: () => number;
  private readonly intervalMs: number;
  private readonly windowMs: number;
  private readonly report: (progress: PacProgress) => void;
  private reportedAt = Number.NEGATIVE_INFINITY;
  private lastPhase: PacProgress["phase"] | null = null;
  private extractionStarted = false;

  constructor(input: {
    readonly report: (progress: PacProgress) => void;
    readonly now?: () => number;
    readonly intervalMs?: number;
    readonly windowMs?: number;
  }) {
    this.report = input.report;
    this.now = input.now ?? Date.now;
    this.intervalMs = input.intervalMs ?? 250;
    this.windowMs = input.windowMs ?? 3_000;
    this.samples.push({ at: this.now(), bytes: 0 });
  }

  /** Consumes one parsed JSON event from Docker Engine `/images/create`. */
  onEvent(event: unknown): void {
    if (!isRecord(event)) return;
    const status = typeof event.status === "string" ? event.status : "";
    const id = typeof event.id === "string" ? event.id : "";
    if (!id) return;
    const detail = isRecord(event.progressDetail) ? event.progressDetail : undefined;
    const current =
      typeof detail?.current === "number" && Number.isFinite(detail.current) && detail.current >= 0
        ? detail.current
        : undefined;
    const total =
      typeof detail?.total === "number" && Number.isFinite(detail.total) && detail.total > 0
        ? detail.total
        : undefined;

    const layer = this.layers.get(id) ?? { current: 0, total: 0, done: false };
    let changed = false;

    if (status === "Downloading") {
      if (total !== undefined && total > layer.total) {
        layer.total = total;
        changed = true;
      }
      if (current !== undefined && current > layer.current) {
        layer.current = layer.total > 0 ? Math.min(current, layer.total) : current;
        changed = true;
      }
      this.layers.set(id, layer);
    } else if (
      status === "Download complete" ||
      status === "Verifying Checksum" ||
      status === "Extracting" ||
      status === "Pull complete" ||
      status === "Already exists"
    ) {
      if (layer.total > 0) layer.current = layer.total;
      layer.done = true;
      if (status === "Extracting" || status === "Pull complete") this.extractionStarted = true;
      this.layers.set(id, layer);
      changed = true;
    } else if (status === "Pulling fs layer" || status === "Waiting") {
      if (!this.layers.has(id)) {
        this.layers.set(id, layer);
      }
    }

    if (changed) this.maybeEmit(false);
  }

  flush(): void {
    this.maybeEmit(true);
  }

  private speed(at: number, transferred: number): number | undefined {
    const first = this.samples[0];
    if (!first || at - first.at < 250) return undefined;
    return Math.max(0, Math.round(((transferred - first.bytes) * 1000) / (at - first.at)));
  }

  private maybeEmit(force: boolean): void {
    let transferred = 0;
    let total = 0;
    let totalKnown = true;
    let anyDownloading = false;
    for (const layer of this.layers.values()) {
      transferred += layer.current;
      total += layer.total;
      // A queued layer has no size yet. Counting it as zero can show 100% halfway through a pull.
      if (layer.total === 0 && (!layer.done || layer.current > 0)) totalKnown = false;
      if (!layer.done) anyDownloading = true;
    }
    const at = this.now();
    this.samples.push({ at, bytes: transferred });
    while (this.samples.length > 2 && at - this.samples[1]!.at >= this.windowMs) {
      this.samples.shift();
    }

    const phase: PacProgress["phase"] =
      !anyDownloading && this.extractionStarted ? "installing" : "downloading";
    const phaseChanged = phase !== this.lastPhase;
    if (!force && !phaseChanged && at - this.reportedAt < this.intervalMs) return;

    this.reportedAt = at;
    this.lastPhase = phase;
    if (phase === "installing") {
      this.report({ phase: "installing" });
      return;
    }
    const bytesPerSecond = this.speed(at, transferred);
    this.report({
      phase: "downloading",
      transferred,
      ...(totalKnown && total > 0 ? { total } : {}),
      ...(bytesPerSecond !== undefined ? { bytesPerSecond } : {}),
    });
  }
}

/** Splits an image reference into Docker Engine `/images/create` query parameters. */
export function imageCreateParams(image: string): { fromImage: string; tag?: string } {
  const trimmed = image.trim();
  if (trimmed.includes("@")) return { fromImage: trimmed };
  const lastSlash = trimmed.lastIndexOf("/");
  const lastColon = trimmed.lastIndexOf(":");
  if (lastColon > lastSlash) {
    return { fromImage: trimmed.slice(0, lastColon), tag: trimmed.slice(lastColon + 1) };
  }
  return { fromImage: trimmed, tag: "latest" };
}

function dockerSocketPath(): string | null {
  const host = process.env.DOCKER_HOST?.trim();
  if (host) {
    if (!host.startsWith("unix://")) return null;
    const socket = host.slice("unix://".length);
    return NodeFS.existsSync(socket) ? socket : null;
  }
  return NodeFS.existsSync("/var/run/docker.sock") ? "/var/run/docker.sock" : null;
}

/**
 * Pulls `image` through the local Docker Unix socket, streaming layer byte progress.
 * Returns true if the pull succeeded; returns false when the socket is absent or failed so the
 * caller can fall back to `docker pull` (e.g. for credential helpers or custom `PAC_DOCKER_BIN`).
 */
export const pullImageViaSocket: PullImage = (image, onProgress, options) => {
  if (process.env.PAC_DOCKER_BIN) return Promise.resolve(false);
  const socketPath = dockerSocketPath();
  if (!socketPath) return Promise.resolve(false);

  const { fromImage, tag } = imageCreateParams(image);
  const params = new URLSearchParams({ fromImage });
  if (tag) params.set("tag", tag);

  return new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      resolve(ok);
    };
    const tracker = new DockerPullProgressTracker({ report: onProgress });
    const req = NodeHttp.request(
      {
        socketPath,
        method: "POST",
        path: `/images/create?${params.toString()}`,
        timeout: options?.timeoutMs ?? 40 * 60_000,
      },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          finish(false);
          return;
        }
        let buffer = "";
        let hadError = false;
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          buffer += chunk;
          let newline = buffer.indexOf("\n");
          while (newline !== -1) {
            const line = buffer.slice(0, newline).trim();
            buffer = buffer.slice(newline + 1);
            if (line) {
              try {
                const parsed: unknown = JSON.parse(line);
                if (isRecord(parsed) && typeof parsed.error === "string") {
                  hadError = true;
                } else {
                  tracker.onEvent(parsed);
                }
              } catch {
                // Ignore malformed partial lines.
              }
            }
            newline = buffer.indexOf("\n");
          }
        });
        res.on("end", () => {
          if (buffer.trim()) {
            try {
              const parsed: unknown = JSON.parse(buffer.trim());
              if (isRecord(parsed) && typeof parsed.error === "string") hadError = true;
              else tracker.onEvent(parsed);
            } catch {
              // ignore
            }
          }
          if (!hadError) tracker.flush();
          finish(!hadError);
        });
        res.on("error", () => finish(false));
      },
    );
    req.on("timeout", () => {
      req.destroy();
      finish(false);
    });
    req.on("error", () => finish(false));
    req.end();
  });
};
