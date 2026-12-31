// oxlint-disable effecttsgo/node-builtin-import -- Spawns one fixed local helper outside Effect.
/**
 * 代理: the user's own upstream (a home IP) for the parts of the computer they choose.
 * /opt/pac/bin/aco-desktop-ip (aco/tools/desktop-ip.py) owns the files, the checks and the
 * rollback; it runs as this user. The login travels on stdin, never in arguments or logs.
 */
import * as NodeChildProcess from "node:child_process";

import { PAC_PROXY_ERRORS, type PacProxyError, type PacProxyStatus } from "@t3tools/pac-contracts";

import { isRecord, PacHttpError } from "../util.ts";

export const PROXY_CTL = "/opt/pac/bin/aco-desktop-ip";

/** The helper's stdout, or null when it is not on this computer or gave no answer. */
export type ProxyRunner = (input: string) => Promise<string | null>;

export const runProxyCtl: ProxyRunner = (input) =>
  new Promise((resolve) => {
    let stdout = "";
    const child = NodeChildProcess.spawn(PROXY_CTL, ["api"], {
      stdio: ["pipe", "pipe", "ignore"],
      timeout: 90_000,
    });
    child.stdout.on("data", (chunk: Buffer) => {
      stdout = (stdout + chunk.toString()).slice(-65_536);
    });
    // The helper can exit before it reads the request.
    child.stdin.on("error", () => undefined);
    child.once("error", () => resolve(null));
    child.once("close", (code) => resolve(code === 0 ? stdout : null));
    child.stdin.end(input);
  });

const UNSUPPORTED: PacProxyStatus = {
  supported: false,
  configured: false,
  enabled: false,
  running: false,
  routed: false,
  proxy: null,
  targets: [],
  rotating: false,
};

const isProxyError = (value: unknown): value is PacProxyError =>
  (PAC_PROXY_ERRORS as readonly unknown[]).includes(value);

async function ask(run: ProxyRunner, request: unknown): Promise<PacProxyStatus | null> {
  const output = await run(JSON.stringify(request));
  let answer: unknown;
  try {
    answer = output === null ? null : JSON.parse(output);
  } catch {
    answer = null; // a helper from before `api` prints its usage
  }
  if (!isRecord(answer)) return null;
  if (answer.error !== undefined) {
    const reason = isProxyError(answer.error) ? answer.error : "failed";
    throw new PacHttpError(
      reason === "invalid" ? 400 : 409,
      "proxy_failed",
      `The proxy change failed (${reason}).`,
      { reason },
    );
  }
  return answer as unknown as PacProxyStatus;
}

export const proxyStatus = async (run: ProxyRunner, check: boolean): Promise<PacProxyStatus> =>
  (await ask(run, { action: "status", check })) ?? UNSUPPORTED;

const ACTIONS = ["save", "targets", "on", "off", "remove"];

/** Applies one PacProxyChange; the helper checks every value again before it writes. */
export async function changeProxy(run: ProxyRunner, body: unknown): Promise<PacProxyStatus> {
  if (!isRecord(body) || !ACTIONS.includes(String(body.action))) {
    throw new PacHttpError(400, "invalid_argument", "Unknown proxy action.");
  }
  const status = await ask(run, body);
  if (!status) {
    throw new PacHttpError(409, "proxy_failed", "This computer has no proxy support yet.", {
      reason: "unsupported",
    });
  }
  return status;
}
