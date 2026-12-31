// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- Private pipe to the packaged file helper, canceled independently of the renderer.
import * as NodeChildProcess from "node:child_process";
import { isPacScreenDrivePayload, type PacScreenDriveQuery } from "@t3tools/pac-contracts";

export type FolderSource = (query: PacScreenDriveQuery) => Promise<string | null>;

/** One helper pins the directory for the whole grant. The broker serializes requests.
 * Malformed, late and unsolicited responses terminate the pipe without logging any data. */
export async function openFolderSource(
  program: string,
  directory: string,
  signal: AbortSignal,
): Promise<FolderSource | null> {
  if (signal.aborted) return null;
  const child = NodeChildProcess.spawn(program, ["folder-source"], {
    stdio: ["pipe", "pipe", "ignore"],
    windowsHide: true,
  });
  let stopped = false;
  let output = "";
  let pending: ((answer: unknown) => void) | null = null;
  function close() {
    if (stopped) return;
    stopped = true;
    signal.removeEventListener("abort", close);
    pending?.(undefined);
    child.stdin.destroy();
    child.stdout.destroy();
    child.kill();
  }
  signal.addEventListener("abort", close, { once: true });
  child.once("exit", close);
  child.on("error", close);
  child.stdin.on("error", close);
  child.stdout.on("error", close);
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (data: string) => {
    output += data;
    if (!pending || output.length > 43700) return close();
    const index = output.indexOf("\n");
    if (index < 0) return;
    if (index !== output.length - 1) return close();
    try {
      pending(JSON.parse(output));
      output = "";
    } catch {
      close();
    }
  });
  function send(value: string | PacScreenDriveQuery): Promise<unknown> {
    if (stopped || pending || signal.aborted) return Promise.resolve(undefined);
    return new Promise((resolve) => {
      const timeout = setTimeout(close, 8000);
      timeout.unref();
      pending = (answer) => {
        clearTimeout(timeout);
        pending = null;
        resolve(answer);
      };
      child.stdin.write(JSON.stringify(value) + "\n");
    });
  }
  if ((await send(directory)) !== true || stopped) {
    close();
    return null;
  }
  return async (query) => {
    const result = await send(query);
    if (stopped) return null;
    if (result === null) return "";
    if (isPacScreenDrivePayload(result)) return result;
    close();
    return null;
  };
}
