/** How the App reads `pac-node`: its restart backoff and the path it reports to a peer. */

/** Restart after a crash: 1 s doubling to 60 s, the upper half of each step randomised. */
export function restartDelayMs(failures: number, random: number): number {
  const ceiling = Math.min(60_000, 1_000 * 2 ** Math.max(0, failures - 1));
  return Math.round(ceiling / 2 + (ceiling / 2) * random);
}

export interface PacNodePath {
  readonly path: "direct" | "relay" | "unknown";
  /** Region of the relay the traffic goes through. */
  readonly relay: string | null;
  readonly rxBytes?: number;
  readonly txBytes?: number;
  readonly latencyMs: number | null;
}

/** The body of pac-node's `GET /path?host=…&ping=1`. */
export function parsePeerPath(body: unknown): PacNodePath {
  const value = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
  const path = value.path === "direct" || value.path === "relay" ? value.path : "unknown";
  return {
    path,
    ...(typeof value.rx_bytes === "number" &&
    Number.isSafeInteger(value.rx_bytes) &&
    value.rx_bytes >= 0 &&
    typeof value.tx_bytes === "number" &&
    Number.isSafeInteger(value.tx_bytes) &&
    value.tx_bytes >= 0
      ? { rxBytes: value.rx_bytes, txBytes: value.tx_bytes }
      : {}),
    relay: path === "relay" && typeof value.relay === "string" && value.relay ? value.relay : null,
    latencyMs:
      typeof value.latency_ms === "number" && value.latency_ms > 0
        ? Math.round(value.latency_ms)
        : null,
  };
}

export interface PacNodeUpInput {
  readonly stateDir: string;
  readonly controlUrl: string;
  readonly authKeyFile: string;
  /** This device's name in the private network. */
  readonly hostname: string;
  readonly socksPort: number;
  readonly statusPort: number;
}

export const pacNodeUpArgs = (input: PacNodeUpInput): ReadonlyArray<string> => [
  "up",
  "--state-dir",
  input.stateDir,
  "--control-url",
  input.controlUrl,
  "--authkey-file",
  input.authKeyFile,
  "--hostname",
  input.hostname,
  "--socks",
  `127.0.0.1:${input.socksPort}`,
  "--status",
  `127.0.0.1:${input.statusPort}`,
];

export const isNodeRunning = (body: unknown): boolean =>
  typeof body === "object" &&
  body !== null &&
  (body as { backend_state?: unknown }).backend_state === "Running";
