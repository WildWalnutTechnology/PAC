// oxlint-disable effecttsgo/node-builtin-import -- Private loopback endpoint and temporary home for the live desktop check.
import * as NodeEvents from "node:events";
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import type { PacLogger } from "../module.ts";
import { sleep } from "../util.ts";
import { DesktopSupervisor } from "./desktop.ts";
import { RfbClient } from "./rfb.ts";

export type DesktopDiagnostic =
  | { state: "busy" | "failed" }
  | { state: "ok"; limits?: { memoryMiB: number; tasks: number } };

// A key alone cannot pass. The click first has to focus the input on the private page.
const page = `<!doctype html><body style="background:#307567"><input id="field"><script>
const field=document.querySelector("input")
document.onclick=()=>{field.focus();document.body.style.background="#6a2451"}
field.oninput=()=>{if(field.value==="a")document.body.style.background="#2465a8"}
</script>`;

async function waitForFrame(rfb: RfbClient, rgb: number[]) {
  const until = performance.now() + 4000;
  do {
    const { width, height, rgba } = await rfb.capture(1500);
    const offset = 4 * (Math.floor(height / 2) * width + Math.floor(width / 3));
    if (rgb.every((n, index) => rgba[offset + index] === n)) return { width, height };
    await sleep(50);
  } while (performance.now() < until);
  throw new Error("Desktop action not confirmed");
}

/** No shared login, no customer URLs, no access to a running screen. No frame leaves this call. */
export async function diagnoseDesktop(slots: number, log: PacLogger): Promise<DesktopDiagnostic> {
  const dataDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "aco-doctor-"));
  const bridge = new DesktopSupervisor({ dataDir, slots, log, diagnostic: true });
  const server = NodeHttp.createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" });
    response.end(page);
  });
  let rfb: RfbClient | undefined;
  try {
    server.listen(0, "127.0.0.1");
    await NodeEvents.EventEmitter.once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") return { state: "failed" };
    const session = await bridge.ensure();
    await bridge.openUrl(`http://127.0.0.1:${address.port}/`);
    rfb = await RfbClient.connect(session.socket, 3000, false);
    const { width, height } = await waitForFrame(rfb, [48, 117, 103]);
    const x = Math.floor(width / 2);
    const y = Math.floor(height / 2);
    rfb.pointer(x, y, 1);
    rfb.pointer(x, y, 0);
    await waitForFrame(rfb, [106, 36, 81]);
    rfb.key(97, true);
    rfb.key(97, false);
    await waitForFrame(rfb, [36, 101, 168]);
    const scope = session.scope;
    return {
      state: "ok",
      ...(scope ? { limits: { memoryMiB: scope.memoryMiB, tasks: scope.tasks } } : {}),
    };
  } catch {
    return { state: "failed" };
  } finally {
    server.close();
    server.closeAllConnections();
    await rfb?.close().catch(() => undefined);
    await bridge.stop();
    await NodeFSP.rm(dataDir, { recursive: true, force: true, maxRetries: 3 });
  }
}
