import { strict as assert } from "node:assert";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import desktop from "../clients/desktop/src/connection.cjs";

const local = "http://127.0.0.1:23773";
const sampleLink = local + "/pair#token=example-code";

test("desktop only accepts an explicit loopback tunnel with a fragment pairing code", () => {
  assert.equal(desktop.parseLink(sampleLink).port, 23773);
  for (const link of [
    sampleLink.replace("127.0.0.1", "remote.example"),
    sampleLink.replace("127.0.0.1", "127.0.0.1@remote.example"),
    sampleLink.replace("127.0.0.1", "127.0.0.1.example"),
    sampleLink.replace("127.0.0.1", "127.1"),
    sampleLink.replace("23773", "65536"),
    sampleLink.replace("#", "?"),
    sampleLink.replace("/pair", "/another"),
    sampleLink + "&more=parameters",
    local,
  ])
    assert.throws(() => desktop.parseLink(link), /invalid/);
  assert.throws(() => desktop.cleanName(sampleLink), /name/);
});

test("the desktop server list persists only device metadata, even if passed a complete link", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "pac-servers-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "servers.json");
  const server = { name: "Studio", id: randomUUID(), port: 23773, environmentId: "example" };
  assert.deepEqual(desktop.readServers(file), []);
  desktop.writeServers(file, [{ ...server, link: sampleLink, ...desktop.parseLink(sampleLink) }]);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), [server]);
  assert.deepEqual(desktop.readServers(file), [server]);
  desktop.writeServers(file, []);
  assert.deepEqual(desktop.readServers(file), []);
});

test("reconnecting checks the tunnel identity without cookies and refuses a changed server", async () => {
  let requested = false;
  await assert.rejects(
    desktop.checkServer(23773, "studio", async (url, options) => {
      requested = true;
      assert.equal(url, local + "/.well-known/t3/environment");
      assert.equal(options.credentials, "omit");
      assert.equal(options.redirect, "error");
      return Response.json({ environmentId: "other" });
    }),
    /mismatch/,
  );
  assert.equal(requested, true);
});
