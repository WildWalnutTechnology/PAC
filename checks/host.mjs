import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { loadCatalog } from "../aco/runtime/src/apps/catalog.ts";
import { mailRequest } from "../aco/runtime/src/mail/module.ts";
import { buildArgs, DockerDriver, runArgs } from "../aco/runtime/src/apps/docker.ts";
import { connectionModule } from "../aco/runtime/src/connection/module.ts";
import { ingressModule, readIngressConfig } from "../aco/runtime/src/ingress/module.ts";
import { createLlmModule } from "../aco/runtime/src/llm/module.ts";
import { maintenanceModule, runtimeReleaseOfProcess } from "../aco/runtime/src/maintenance/module.ts";
import { EverOSClient } from "../aco/runtime/src/memory/everos.ts";
import { eventAccess } from "../aco/runtime/src/system/eventAccess.ts";
import { webAccessModule } from "../aco/runtime/src/web-access/module.ts";

function temporaryDirectory(t) {
  const path = mkdtempSync(join(tmpdir(), "pac-host-check-"));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  return path;
}

test("hosted services stay disabled even with inherited enrollment settings", async (t) => {
  t.mock.method(globalThis, "fetch", async () => {
    throw new Error("Unexpected network access");
  });
  for (const [key, value] of Object.entries({
    PAC_COMMUNITY: "1",
    PAC_CONTROL_PLANE_URL: "https://example.invalid",
    PAC_SERVER_ID: "test",
    PAC_RUNTIME_TOKEN: "test",
    PAC_APPS_CATALOG_URL: "https://example.invalid/apps",
    T3CODE_RELAY_URL: "https://example.invalid",
    T3CODE_CLERK_PUBLISHABLE_KEY: "test",
    T3CODE_CLERK_CLI_OAUTH_CLIENT_ID: "test",
    T3CODE_RELAY_CLIENT_OTLP_TRACES_URL: "https://example.invalid/traces",
    T3CODE_RELAY_CLIENT_OTLP_TRACES_DATASET: "test",
    T3CODE_RELAY_CLIENT_OTLP_TRACES_TOKEN: "test",
  })) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
  const cloud = await import("../aco/server/src/cloud/publicConfig.ts");
  assert.equal(cloud.hasCloudPublicConfig, false);
  assert.equal(cloud.resolveRelayClientTracingConfig(), null);
  assert.equal(readIngressConfig(), undefined);
  await assert.rejects(mailRequest({}, "status", {}), { status: 503, code: "not_configured" });
  const { acoVersion } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url)));
  assert.equal(runtimeReleaseOfProcess(process.execPath, {
    PAC_COMMUNITY: "1", PAC_COMMUNITY_ACO_VERSION: acoVersion,
  }), acoVersion);
  assert.equal(ingressModule.service().status().configured, false);
  assert.equal(ingressModule.service().oauthCallback(), undefined);
  assert.deepEqual(await new EverOSClient({}).quota(), {
    state: "ineligible",
    limitUsd: 0,
    spentUsd: 0,
    remainingUsd: 0,
  });
  for (const route of [
    ...connectionModule.routes(),
    ...maintenanceModule.routes({}),
    ...eventAccess({}).routes,
  ])
    assert.doesNotMatch(route.path, /heartbeat|feedback|email|\/update$/);
  const dataDir = temporaryDirectory(t);
  const llm = createLlmModule(undefined, globalThis.fetch, { installed: async () => ({ codex: false, antigravity: false }) });
  await llm.start({ dataDir, homeDir: dataDir, getService: () => undefined });
  try {
    const routes = llm.routes();
    const put = routes.find((r) => r.method === "PUT");
    const get = routes.find((r) => r.method === "GET" && r.path === put.path);
    const settings = await (await get.handle()).json();
    assert.equal(settings.billingSource, "none");
    assert.equal(settings.routerAvailable, false);
    assert.ok(!settings.preferences.image.includes("router"));
    assert.equal(settings.preferences.videoModel, null);
    assert.equal(settings.preferences.audioModel, null);
    assert.deepEqual(llm.tools()[0].inputSchema.properties.kind.enum, ["image"]);
    const update = await put.handle(
      requestWithJson(put.path, {
        revision: settings.revision,
        preferences: { ...settings.preferences, image: ["router", "codex"], videoModel: "disabled" },
      }),
    );
    const saved = (await update.json()).preferences;
    assert.deepEqual(saved.image, ["codex"]);
    assert.equal(saved.videoModel, null);
    assert.deepEqual((await (await get.handle()).json()).preferences, saved);
    assert.deepEqual(
      llm.tools().map((tool) => tool.name),
      ["pac_media_generate", "pac_llm_status"],
    );
  } finally {
    await llm.stop();
  }
  assert.equal(globalThis.fetch.mock.callCount(), 0);
});

test("managed connections stay off independently of local authentication", async () => {
  const policy = await import("../aco/server/src/policy/managedLimits.ts");
  const defaults = { document: undefined };
  assert.equal(policy.allowsConnect(defaults), false);
  assert.equal(policy.allowsConnect({ document: { limits: { connect: true } } }), false);
  assert.equal(policy.allowsAuthPolicy(defaults, "loopback-browser"), true);
  assert.equal(policy.allowsAuthPolicy(defaults, "desktop-managed-local"), true);
  // T3 uses the remote-client permission when issuing a one-time pairing link on loopback.
  assert.equal(policy.allowsRemoteClients(defaults), true);
  assert.equal(
    policy.allowsRemoteClients({ document: { limits: { clients: ["local-browser"] } } }),
    false,
  );
  const proxy = readFileSync(
    new URL("../aco/server/src/device/DeviceHubProxy.ts", import.meta.url),
    "utf8",
  );
  assert.match(proxy, /PAC_COMMUNITY === "1" && hubPath\.includes\("\/webrtc\/"\)/);
  assert.match(proxy, /authenticateMediaRequest\(/);
});

test("the pairing command and startup link match the desktop input format", async () => {
  const { formatIssuedPairingCredential } = await import("../aco/server/src/cliAuthFormat.ts");
  const { buildPairingUrl } = await import("../aco/server/src/startupAccess.ts");
  const { parseLink } = await import("../clients/desktop/src/connection.cjs");
  const DateTime = createRequire(new URL("../aco/server/package.json", import.meta.url))(
    "effect/DateTime",
  );
  const sample = {
    id: "fixture",
    credential: "one_time_fixture",
    scopes: [],
    expiresAt: DateTime.makeUnsafe(1893456000000),
  };
  const baseUrl = "http://127.0.0.1:23773";
  const output = formatIssuedPairingCredential(sample, { baseUrl });
  const link = output.match(/^Pair URL: (\S+)$/m)?.[1];
  assert.equal(link, buildPairingUrl(baseUrl, sample.credential));
  assert.deepEqual(parseLink(link), { port: 23773, credential: sample.credential });
  assert.equal(output.split(sample.credential).length, 2);
  assert.equal(new URL(link).search, "");
});

function requestWithJson(path, data) {
  return new Request(new URL(path, "http://127.0.0.1"), {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(data),
  });
}

test("local sign-out revokes only same-origin sessions", async () => {
  const routes = webAccessModule.routes();
  const status = routes.find((route) => route.path.endsWith("/status"));
  assert.equal((await (await status.handle()).json()).origin, null);
  const logout = routes.find((route) => route.method === "POST");
  const url = new URL(logout.path, "https://127.0.0.1:3773");
  let revocations = 0;
  const endBrowserSession = async () => {
    revocations++;
    return ["session"];
  };
  const send = (origin) =>
    logout.handle(new Request(url, { method: "POST", headers: { origin } }), {
      url,
      endBrowserSession,
    });
  assert.equal((await send("https://example.invalid")).status, 403);
  assert.equal(revocations, 0);
  const result = await send(url.origin);
  assert.equal(result.status, 200);
  assert.equal(revocations, 1);
  assert.match(result.headers.get("set-cookie"), /Max-Age=0; HttpOnly; SameSite=Lax; Secure/);
});

test("bundled apps use only a local image or Dockerfile, without invoking Docker", async (t) => {
  const manifestDir = temporaryDirectory(t);
  const image = "localhost/pac-community/calendar:1";
  const layout = {
    manifestDir,
    id: "pac.calendar",
    slug: "calendar",
    manifest: { id: "pac.calendar", version: "1.0.0", runtime: { image, port: 8080 } },
  };
  const commands = [];
  let present = false;
  const driver = new DockerDriver(async (args) => {
    commands.push(args);
    return { code: args[0] === "image" && !present ? 1 : 0, stdout: "", stderr: "" };
  });
  await assert.rejects(driver.ensureImage(layout), /Dockerfile missing/);
  writeFileSync(join(manifestDir, "Dockerfile"), "FROM scratch\n");
  await driver.ensureImage(layout);
  present = true;
  await driver.ensureImage(layout);
  assert.deepEqual(
    commands.map((args) => args[0]),
    ["image", "image", "build", "image"],
  );
  assert.ok(commands[2].includes(image));
  assert.ok(runArgs(layout).includes("--pull=never"));
});

test("all nine self-hosted applications load with their local build contexts", (t) => {
  const previous = process.env.PAC_COMMUNITY;
  process.env.PAC_COMMUNITY = "1";
  t.after(() => {
    if (previous === undefined) delete process.env.PAC_COMMUNITY;
    else process.env.PAC_COMMUNITY = previous;
  });
  const root = fileURLToPath(new URL("../aco/apps/", import.meta.url));
  const entries = loadCatalog(root);
  const names = ["art", "board", "calendar", "docs", "everything", "paper", "sheets", "slides", "vlc"];
  assert.deepEqual(entries.map(({ manifest }) => manifest.id).sort(), names.map(name => "pac." + name));
  for (const { dir, manifest } of entries) {
    const { image } = manifest.runtime;
    const recipe = join(dir, "Dockerfile");
    const args = buildArgs(image, dir, recipe);
    const source = readFileSync(recipe, "utf8");
    for (const [name, folder] of [
      ["sdk", join(root, "../app-sdk")],
      ["pac-mindmap", join(root, "mindmap")],
      ["pac-window", join(root, "native-window")],
    ]) {
      if (source.includes("--from=" + name + " ")) assert.ok(args.includes(name + "=" + folder), manifest.id + " needs " + name);
    }
    assert.equal(args.at(-1), dir);
    assert.equal(args[2], image);
  }
});
