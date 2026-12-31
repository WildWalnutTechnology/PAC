// This end of docker exec -i runs as the app user, on a container-only Unix socket.
import * as NodeNet from "node:net";
import * as NodeFS from "node:fs";
import * as NodeReadline from "node:readline";
const dir = "/app/.od/agent-home/pac-bin";
const socket = "/tmp/pac-design.sock";
NodeFS.mkdirSync(dir, { recursive: true, mode: 0o700 });
NodeFS.rmSync(socket, { force: true });
const clients = new Map();
let seq = 0;
const server = NodeNet.createServer((client) => {
  const id = ++seq;
  clients.set(id, client);
  let body = "";
  client.setEncoding("utf8");
  client.on("error", () => client.destroy());
  client.on("close", () => {
    if (clients.delete(id)) console.log(JSON.stringify({ id, cancel: true }));
  });
  client.on("data", (chunk) => {
    body += chunk;
    if (body.length > 2000000) return client.destroy();
    if (!body.includes("\n")) return;
    client.pause();
    try {
      console.log(JSON.stringify({ id, request: JSON.parse(body) }));
    } catch {
      client.destroy();
    }
  });
});
server.maxConnections = 16;
for await (const line of NodeReadline.createInterface({ input: process.stdin })) {
  const { id, ...data } = JSON.parse(line);
  if (data.files) {
    for (const [name, text] of Object.entries(data.files)) {
      const path = dir + "/" + name;
      NodeFS.writeFileSync(path + ".new", text, { mode: 0o700 });
      NodeFS.renameSync(path + ".new", path);
    }
    NodeFS.writeFileSync(dir + "/providers.json.new", JSON.stringify(data.providers));
    NodeFS.renameSync(dir + "/providers.json.new", dir + "/providers.json");
    const agents = new Set([
      "claude",
      "codex",
      "pac-image",
      "pac-video",
      "pac-router",
      ...data.providers.map(([, bin]) => bin),
    ]);
    for (const entry of NodeFS.readdirSync(dir, { withFileTypes: true })) {
      if (
        entry.isSymbolicLink() &&
        !agents.has(entry.name) &&
        NodeFS.readlinkSync(dir + "/" + entry.name) === "cli.mjs"
      )
        NodeFS.unlinkSync(dir + "/" + entry.name);
    }
    for (const agent of agents) {
      NodeFS.rmSync(dir + "/" + agent, { force: true });
      NodeFS.symlinkSync("cli.mjs", dir + "/" + agent);
    }
    server.listen(socket);
    continue;
  }
  const client = clients.get(id);
  if (!client) continue;
  const packet = JSON.stringify(data) + "\n";
  if (data.exit !== undefined) {
    clients.delete(id);
    client.end(packet);
  } else client.write(packet);
}
server.close();
for (const client of clients.values()) client.destroy();
