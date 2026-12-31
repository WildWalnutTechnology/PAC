// Run after pnpm build on an idle Linux host. All state belongs to this invocation.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import desktop from "../../clients/desktop/src/connection.cjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const launcher = join(root, "tools/start.mjs");

async function availablePort(port) {
  const probe = createServer();
  probe.listen(port, "127.0.0.1");
  await once(probe, "listening");
  const chosen = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  return chosen;
}

// Exercise the desktop connection module with a disposable, single-origin cookie store.
function testSession(origin) {
  let cookie = "";
  return {
    cookies: { async flushStore() {} },
    async clearData() {
      cookie = "";
    },
    async fetch(url, options = {}) {
      assert.equal(new URL(url).origin, origin);
      const headers = new Headers(options.headers);
      if (cookie) headers.set("cookie", cookie);
      const response = await fetch(url, {
        ...options,
        headers,
        redirect: "error",
        signal: options.signal ?? AbortSignal.timeout(15000),
      });
      const cookies = response.headers.getSetCookie();
      if (cookies.length) cookie = cookies.map((c) => c.split(";", 1)[0]).join("; ");
      return response;
    },
  };
}

test("pair with a local ACO build, restart, reconnect and sign out", async (t) => {
  assert.equal(process.platform, "linux", "Run on the Linux server as a regular user");
  assert.notEqual(process.getuid(), 0, "Run as the regular ACO user");
  for (const file of ["bin.mjs", "client/index.html"]) {
    assert.ok(existsSync(join(root, "aco/server/dist", file)), "Run pnpm build first");
  }
  await availablePort(3774).catch((cause) => {
    throw new Error("Device port 3774 is unavailable. Use an idle test host.", { cause });
  });
  const port = await availablePort(0);
  const origin = desktop.originOf(port);
  const home = mkdtempSync(join(tmpdir(), "pac-check-"));
  const data = join(home, "data");
  const env = {
    HOME: home,
    PATH: process.env.PATH,
    LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH,
    LANG: "C.UTF-8",
    PAC_DATA_DIR: data,
    PAC_PORT: String(port),
  };

  let server;
  async function stop() {
    if (!server?.pid || server.exitCode !== null || server.signalCode !== null) return;
    const done = once(server, "close");
    const pid = server.pid;
    // The launcher and server run in their own process group.
    try {
      process.kill(-pid, "SIGTERM");
    } catch (error) {
      if (error.code !== "ESRCH") throw error;
    }
    const timer = setTimeout(() => {
      try {
        process.kill(-pid, "SIGKILL");
      } catch (error) {
        if (error.code !== "ESRCH") throw error;
      }
    }, 10000);
    try {
      await done;
    } finally {
      clearTimeout(timer);
    }
  }
  const signals = ["SIGINT", "SIGHUP", "SIGTERM"];
  async function cleanup() {
    await stop();
    rmSync(home, { recursive: true, force: true });
  }
  const interrupt = () => void cleanup().finally(() => process.exit(1));
  for (const signal of signals) process.once(signal, interrupt);
  t.after(async () => {
    for (const signal of signals) process.off(signal, interrupt);
    await cleanup();
  });

  async function start() {
    // Startup output contains a one-time link. Never send it to the test reporter.
    server = spawn(process.execPath, [launcher], {
      cwd: root,
      detached: true,
      env,
      stdio: ["ignore", "pipe", "ignore"],
    });
    await once(server, "spawn");
    let ready = false;
    let tail = "";
    server.stdout.on("data", (chunk) => {
      if (ready) return;
      const line = tail + chunk;
      ready = line.includes("Pairing URL");
      tail = ready ? "" : line.slice(-16);
    });
    for (let n = 0; !ready && n < 180; n++) {
      if (server.exitCode !== null || server.signalCode !== null) break;
      await delay(250);
    }
    assert.ok(ready, "ACO did not start in the temporary profile");
    const ui = await fetch(origin, { redirect: "error", signal: AbortSignal.timeout(10000) });
    assert.equal(ui.status, 200);
    const asset = (await ui.text()).match(/<script[^>]+src="(\/assets\/[\w.-]+\.js)"/)?.[1];
    assert.ok(asset, "Missing PAC renderer entry point");
    const entry = await fetch(origin + asset, {
      redirect: "error",
      signal: AbortSignal.timeout(10000),
    });
    assert.equal(entry.status, 200);
    assert.match(entry.headers.get("content-type") ?? "", /javascript/);
    await entry.body?.cancel();
  }

  await start();
  const pairing = spawnSync(process.execPath, [launcher, "pair"], {
    cwd: root,
    env,
    encoding: "utf8",
    timeout: 20000,
  });
  assert.equal(pairing.status, 0, "Could not create a pairing link");
  const link = pairing.stdout.match(/http:\/\/127\.0\.0\.1:\d+\/pair#token=[\w-]+/)?.[0];
  assert.ok(link, "Missing pairing link");
  assert.equal(desktop.parseLink(link).port, port);
  const session = testSession(origin);
  const entry = await desktop.connect({ name: "Test", link }, [], () => session);
  await assert.rejects(
    desktop.connect({ name: "Duplicate", link }, [], () => testSession(origin)),
    /expired/,
  );
  t.diagnostic("Renderer loaded, pairing succeeded, reused link rejected");

  const post = (endpoint, body) =>
    session.fetch(origin + endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: origin },
      body: JSON.stringify(body),
    });
  const folder = await post("/pac/files/ops", {
    op: "mkdir",
    path: "Documents/pac-check",
    exclusive: true,
  });
  assert.equal(folder.status, 200);
  assert.ok(existsSync(join(data, "workspace/Documents/pac-check")));
  const catalog = await session.fetch(origin + "/pac/apps/catalog");
  const ids = new Set((await catalog.json()).apps.map((app) => app.id));
  for (const app of ["paper", "art", "docs", "sheets", "slides"]) {
    assert.ok(ids.has("pac." + app), "Missing app " + app);
  }
  const file = join(home, "servers.json");
  desktop.writeServers(file, [entry]);
  await stop();
  await start();
  const [saved] = desktop.readServers(file);
  await desktop.connect({ saved }, [saved], () => session);
  const files = await session.fetch(origin + "/pac/files/list?path=Documents");
  assert.ok((await files.json()).entries.some((f) => f.name === "pac-check" && f.type === "dir"));
  assert.equal((await post("/pac/web-logout", {})).status, 200);
  await assert.rejects(desktop.connect({ saved }, [saved], () => session), /expired/);
  t.diagnostic("App catalog available, folder and session survived restart, sign-out confirmed");
});
