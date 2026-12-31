// Keep OpenTV's standalone server and its request guard on loopback. Only
// translate same-origin requests from the isolated PAC App window.
import http from "node:http";
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";

import { bindPacRouter } from "./server/providers/pac-bridge.ts";

const token = randomBytes(32).toString("hex");
writeFileSync("/tmp/opentv-router-token", token, { mode: 0o600 });
bindPacRouter(token);
const { startServer } = await import("./server/index.ts");

const tv = await startServer({ port: 41730 });
const local = new URL(tv.url);
const gateway = http.createServer((req, res) => {
  const host = req.headers["x-forwarded-host"];
  const health = req.method === "GET" && req.url === "/api/health" && !host;
  if (
    !health &&
    (!/^catalog-opentv(?:\.[a-f0-9]{32})?\.localhost(?::\d+)?$/.test(host) ||
      req.headers["x-forwarded-proto"] !== "http" ||
      (req.headers.origin !== undefined && req.headers.origin !== "http://" + host) ||
      (!["GET", "HEAD"].includes(req.method) && !req.headers.origin))
  ) {
    res.writeHead(403).end();
    return;
  }
  const headers = { host: local.host };
  for (const key of Object.keys(req.headers)) {
    if (key.startsWith("x-opentv-")) headers[key] = req.headers[key];
  }
  for (const key of [
    "accept",
    "accept-language",
    "content-type",
    "content-length",
    "range",
    "if-range",
    "if-none-match",
    "if-modified-since",
    "sec-fetch-site",
  ]) {
    if (req.headers[key] !== undefined) headers[key] = req.headers[key];
  }
  if (req.headers.origin) headers.origin = local.origin;
  const upstream = http.request(local, { method: req.method, path: req.url, headers }, (reply) => {
    res.writeHead(reply.statusCode, reply.headers);
    reply.pipe(res);
    reply.on("error", () => res.destroy());
  });
  upstream.on("error", () => {
    if (!res.headersSent) res.writeHead(502);
    res.end();
  });
  res.on("close", () => upstream.destroy());
  req.pipe(upstream);
});
gateway.listen(8080, "0.0.0.0");
process.once("SIGTERM", async () => {
  gateway.close();
  await tv.close();
  process.exit(0);
});
