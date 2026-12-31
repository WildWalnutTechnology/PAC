// The enrolled computer owns the account. Never put enrollment or Router
// credentials in a container, its environment, or its persistent volume.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodeURL from "node:url";
import { docker, inspect, watchApp } from "../design-agents/watch.mjs";

import { account, chatTimeout, routerFetch } from "../design-agents/account.mjs";
import { createAgentBridge } from "./agents.mjs";
export { endpoint } from "../design-agents/account.mjs";

const name = "pac-app-catalog-opentv";
const paths = new Set([
  "/v1/models",
  "/v1/videos/generations",
  "/v1/images/generations",
  "/v1/media/status",
  "/v1/media/upload",
  "/v1/chat/completions",
]);
const maxBytes = 2097152;

export function approved(info, peers, owner, release) {
  const image = info?.Config?.Image;
  return (
    info?.State?.Running === true &&
    /^[a-f0-9]{64}$/.test(info.Id) &&
    info.Config.User === "node" &&
    info.Config.Labels?.["pac.app"] === "catalog.opentv" &&
    /^ghcr\.io\/pac\/opentv:\d+([.]\d+){3}$/.test(image) &&
    release?.image === image &&
    Array.isArray(release.ids) &&
    release.ids.includes(info.Image) &&
    peers?.[info.Id]?.Name === name &&
    Object.keys(peers).length === (owner ? 2 : 1) &&
    (!owner || Object.values(peers).some((peer) => peer.Name === owner))
  );
}

function localContainer(info) {
  const peers = inspect("network", name)?.Containers;
  const owner = NodeFS.existsSync("/.dockerenv") ? NodeOS.hostname() : null;
  const root = NodeOS.homedir() + "/.t3/pac/app-catalog";
  if (!NodeFS.existsSync(root)) return;
  for (const dir of NodeFS.readdirSync(root)) {
    if (!/^[a-f0-9]{64}$/.test(dir)) continue;
    const path = root + "/" + dir + "/catalog/opentv/pac-image.json";
    // Different catalog versions coexist during updates. A partial or
    // malformed entry cannot grant access or hide a valid release.
    let release;
    try {
      release = JSON.parse(NodeFS.readFileSync(path, "utf8"));
    } catch {
      continue;
    }
    if (approved(info, peers, owner, release)) return info.Id;
  }
}

export async function invoke(request, target, send = routerFetch, signal) {
  const { method, path, body } = request;
  if (!paths.has(path) || method !== (path === "/v1/models" ? "GET" : "POST"))
    throw Error("Invalid operation");
  const data = method === "POST" ? JSON.stringify(body) : undefined;
  if (data && Buffer.byteLength(data) > maxBytes) throw Error("Request too large");
  const timeout = AbortSignal.timeout(path === "/v1/chat/completions" ? chatTimeout : 180000);
  const response = await send(target.base + path, {
    method,
    body: data,
    redirect: "error",
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    headers: { "content-type": "application/json", authorization: "Bearer " + target.token },
  });
  return { status: response.status, body: JSON.stringify(await response.json()) };
}

export async function connect(
  cid,
  router = (request, signal) => invoke(request, account(), routerFetch, signal),
) {
  const agents = createAgentBridge();
  const active = new Map();
  const child = NodeChildProcess.spawn(docker, ["exec", "-i", cid, "node", "/app/router.mjs"], {
    stdio: ["pipe", "pipe", "ignore"],
  });
  child.stdin.on("error", () => child.kill());
  let buf = "";
  const dispatch = async (line) => {
    const request = JSON.parse(line);
    if (request.cancel === true) {
      active.get(request.id)?.abort();
      agents.cancel(request.id);
      return;
    }
    if (
      active.size >= 16 ||
      active.has(request.id) ||
      typeof request.id !== "string" ||
      request.id.length > 64
    )
      throw Error("Invalid request");
    const controller = new AbortController();
    active.set(request.id, controller);
    let result;
    try {
      result =
        request.path === "/v1/harness" || request.path === "/v1/harness/generate"
          ? await agents.invoke(request)
          : await router(request, controller.signal);
    } catch {
      result = { status: 502, body: '{"error":{"message":"PAC Router unavailable"}}' };
    } finally {
      active.delete(request.id);
    }
    if (child.stdin.writable)
      child.stdin.write(JSON.stringify({ id: request.id, ...result }) + "\n");
  };
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf("\n")) !== -1) {
      if (i > maxBytes + 1024) return child.kill();
      void dispatch(buf.slice(0, i)).catch(() => child.kill());
      buf = buf.slice(i + 1);
    }
    if (buf.length > maxBytes + 1024) child.kill();
  });
  await new Promise((resolve) => {
    child.once("close", resolve);
    child.once("error", resolve);
  });
  agents.close();
  for (const controller of active.values()) controller.abort();
}

if (process.argv[1] === NodeURL.fileURLToPath(import.meta.url)) {
  await watchApp("catalog.opentv", name, localContainer, connect);
}
