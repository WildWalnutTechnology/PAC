// Started inside the reviewed container by ACO over docker exec -i.
// The only token here is local to this process and OpenTV, never a PAC key.
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { createInterface } from "node:readline";

function authorized(req) {
  try {
    const token = readFileSync("/tmp/opentv-router-token", "utf8");
    return (
      token.length === 64 && req.headers.authorization === "Bearer " + token && !req.headers.origin
    );
  } catch {
    return false;
  }
}
const pending = new Map();
const server = createServer(async (req, res) => {
  const reject = (code, message) =>
    res
      .writeHead(code, { "content-type": "application/json" })
      .end(JSON.stringify({ error: { message } }));
  if (!authorized(req)) return reject(403, "Forbidden");
  if (pending.size >= 16) return reject(429, "PAC Router busy");
  const chunks = [];
  let size = 0;
  try {
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 2097152) return reject(413, "Request too large");
      chunks.push(chunk);
    }
    const body = size ? JSON.parse(Buffer.concat(chunks).toString()) : undefined;
    const id = randomUUID();
    const line = JSON.stringify({ id, method: req.method, path: req.url, body });
    const long = req.url === "/v1/harness/generate" || req.url === "/v1/chat/completions";
    const timer = setTimeout(() => reject(504, "PAC Router timeout"), long ? 910000 : 185000);
    res.once("close", () => {
      clearTimeout(timer);
      if (pending.delete(id)) process.stdout.write(JSON.stringify({ id, cancel: true }) + "\n");
    });
    pending.set(id, res);
    process.stdout.write(line + "\n");
  } catch {
    reject(400, "Invalid request");
  }
});
createInterface({ input: process.stdin })
  .on("line", (line) => {
    const { id, status, body } = JSON.parse(line);
    const res = pending.get(id);
    pending.delete(id);
    res
      ?.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" })
      .end(body);
  })
  .on("close", () => process.exit(0));
server.listen(41731, "127.0.0.1");
