const { randomUUID } = require("node:crypto");
const { readFileSync, writeFileSync, renameSync } = require("node:fs");

// Accept exactly what tools/start.mjs pair prints. Do not normalize hosts or follow redirects.
function parseLink(value) {
  if (typeof value !== "string" || value.length > 200) throw new Error("invalid");
  const match = /^http:\/\/127\.0\.0\.1:([1-9]\d{3,4})\/pair#token=([A-Za-z0-9_-]{8,80})$/.exec(
    value.trim(),
  );
  const port = Number(match?.[1]);
  if (!match || port < 1024 || port > 65535) throw new Error("invalid");
  return { port, credential: match[2] };
}

function cleanName(value) {
  const name = typeof value === "string" ? value.trim() : "";
  if (!name || name.length > 48 || /[\u0000-\u001f\u007f]|#token=|:\/\//i.test(name))
    throw new Error("name");
  return name;
}

function originOf(port) {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("invalid");
  return "http://127.0.0.1:" + port;
}

function record({ id, name, port, environmentId }) {
  if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(id)) throw new Error("invalid");
  if (typeof environmentId !== "string" || !/^[\w.:-]{1,160}$/.test(environmentId))
    throw new Error("invalid");
  originOf(port);
  return { id, name: cleanName(name), port, environmentId };
}

function readServers(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8")).map(record);
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw new Error("storage");
  }
}

function writeServers(file, items) {
  const temporary = file + "." + randomUUID();
  writeFileSync(temporary, JSON.stringify(items.map(record)), { mode: 0o600 });
  renameSync(temporary, file);
}

async function checkServer(port, expectedId, request = fetch) {
  // Probe without session cookies, in case a local tunnel was redirected to another ACO.
  const response = await request(originOf(port) + "/.well-known/t3/environment", {
    redirect: "error",
    credentials: "omit",
    signal: AbortSignal.timeout(9000),
  });
  if (!response.ok) throw new Error("offline");
  const { environmentId } = await response.json();
  if (expectedId && environmentId !== expectedId) throw new Error("mismatch");
  return environmentId;
}

async function connect({ saved, name, link }, servers, useSession) {
  const pairing = link === undefined ? null : parseLink(link);
  const port = pairing?.port ?? saved?.port;
  const label = cleanName(name ?? saved?.name);
  if (servers.some((s) => s.id !== saved?.id && s.port === port)) throw new Error("inUse");
  const environmentId = await checkServer(port, saved?.environmentId);
  const entry = record({ id: saved?.id ?? randomUUID(), name: label, port, environmentId });
  const session = useSession(entry);
  const origin = originOf(port);
  const options = {
    credentials: "include",
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(15000),
  };
  try {
    if (pairing) {
      const result = await session.fetch(origin + "/api/auth/browser-session", {
        ...options,
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: origin },
        body: JSON.stringify({ credential: pairing.credential }),
      });
      if (!result.ok || !(await result.json()).authenticated) throw new Error("expired");
    }
    const state = await session.fetch(origin + "/api/auth/session", options);
    if (!state.ok || !(await state.json()).authenticated) throw new Error("expired");
    await session.cookies.flushStore();
    return entry;
  } catch (error) {
    if (!saved) await session.clearData();
    throw error;
  }
}

module.exports = {
  parseLink,
  cleanName,
  originOf,
  readServers,
  writeServers,
  checkServer,
  connect,
};
