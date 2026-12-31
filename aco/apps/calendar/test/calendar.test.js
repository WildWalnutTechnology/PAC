// The rules in src/model.js, then the real server on a free port with a temp data dir.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startLocalApp, stop } from "../../../app-sdk/test/local-app.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { collect, parsePRs } from "../public/work.js";
import { eventsBetween, listRange, mergeEvent, normalizeEvent } from "../src/model.js";

test("work history separates overdue, completed, PR and ordinary events", () => {
  const key = date => date.toISOString().slice(0, 10);
  const task = normalizeEvent({ title: "Review", allDay: true, start: "2026-06-01", assignee: "me" });
  const finished = mergeEvent(task, { assignee: "agent", completedAt: "2026-06-03T01:00:00Z" });
  const pr = { url: "https://github.com/Org/Repo/pull/42", title: "Ship", createdAt: finished.completedAt };
  const rows = parsePRs(JSON.stringify([pr, pr]));
  assert.equal(rows.length, 1);
  assert.throws(() => parsePRs(JSON.stringify([{ ...pr, url: "invalid" }])));
  const activity = collect([task, finished, ...rows, ...rows, { title: "Meeting" }], new Date("2026-06-04"), key);
  assert.deepEqual(activity.pending, { me: [task], agent: [] });
  assert.deepEqual(activity.days.get("2026-06-01").late, [task]);
  assert.deepEqual(activity.days.get("2026-06-03").done, [finished, rows[0]]);
  assert.equal(mergeEvent(finished, { completedAt: null }).completedAt, undefined);
  assert.throws(() => mergeEvent(task, { assignee: "other" }));
  assert.throws(() => mergeEvent(task, { prUrl: pr.url }));
  assert.equal(normalizeEvent({ ...rows[0], prUrl: pr.url + "?x" }).prUrl, rows[0].prUrl);
});

test("normalizeEvent checks titles and times", () => {
  assert.deepEqual(normalizeEvent({ title: " 周会 ", start: "2026-11-16T15:00:00+08:00" }), {
    title: "周会",
    start: "2026-11-16T07:00:00.000Z",
    allDay: false,
  });
  assert.deepEqual(normalizeEvent({ title: "出差", start: "2026-11-16", end: "2026-11-18", allDay: true }), {
    title: "出差",
    start: "2026-11-16",
    end: "2026-11-18",
    allDay: true,
  });
  assert.throws(() => normalizeEvent({ start: "2026-11-16T15:00:00Z" }), /标题/);
  assert.throws(() => normalizeEvent({ title: "x", start: "明天" }), /不是有效的时间/);
  assert.throws(
    () => normalizeEvent({ title: "x", start: "2026-11-16T15:00:00Z", end: "2026-11-16T14:00:00Z" }),
    /早于/,
  );
});

test("mergeEvent changes only given fields and null clears", () => {
  const current = {
    title: "评审",
    start: "2026-11-16T07:00:00.000Z",
    end: "2026-11-16T08:00:00.000Z",
    allDay: false,
    location: "三楼",
  };
  assert.deepEqual(mergeEvent(current, { title: "推理成本评审", location: null }), {
    title: "推理成本评审",
    start: "2026-11-16T07:00:00.000Z",
    end: "2026-11-16T08:00:00.000Z",
    allDay: false,
  });
});

test("eventsBetween keeps overlapping events, soonest first", () => {
  const events = [
    { title: "b", start: "2026-11-16T09:00:00.000Z", allDay: false },
    { title: "a", start: "2026-11-16T07:00:00.000Z", end: "2026-11-16T10:00:00.000Z", allDay: false },
    { title: "old", start: "2026-11-10T07:00:00.000Z", allDay: false },
  ];
  const from = Date.parse("2026-11-16T08:00:00.000Z");
  const to = Date.parse("2026-11-17T00:00:00.000Z");
  assert.deepEqual(
    eventsBetween(events, from, to).map((event) => event.title),
    ["a", "b"],
  );
  assert.throws(() => listRange({ from: "2026-11-16", to: "2026-11-15" }), /晚于/);
});

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
let child;
let base;
let dataDir;

async function rpc(method, params, id = 1) {
  const res = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-pac-visitor": JSON.stringify({ kind: "bot", id: "b1", label: "agenda-bot" }),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });
  return res.json();
}
const call = async (name, args) => (await rpc("tools/call", { name, arguments: args })).result;

before(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "pac-calendar-"));
  ({ child, base } = await startLocalApp(root, dataDir, "src/server.js"));
});

after(async () => {
  await stop(child);
  await rm(dataDir, { recursive: true, force: true });
});

test("MCP assignment and completion are visible to the work view", async () => {
  const task = (await call("events.create", {
    title: "Check release", start: "2020-01-01", allDay: true, assignee: "agent",
  })).structuredContent;
  const updated = (await call("events.update", {
    id: task.id, expectedVersion: task.version, completedAt: "2026-12-01T00:00:00Z",
  })).structuredContent;
  const { items } = await (await fetch(base + "/api/work")).json();
  assert.equal(updated.assignee, "agent");
  assert.equal(updated.completedAt, "2026-12-01T00:00:00.000Z");
  assert.deepEqual(items.find(x => x.id === task.id), updated);
  await call("events.delete", { id: task.id, expectedVersion: updated.version });
});

test("MCP tools: create, list, versioned update and delete", async () => {
  const init = await rpc("initialize", { protocolVersion: "2025-03-26" });
  assert.equal(init.result.serverInfo.name, "pac.calendar");
  const tools = (await rpc("tools/list", {})).result.tools.map((t) => t.name);
  assert.deepEqual(tools.sort(), ["events.create", "events.delete", "events.list", "events.update"]);

  const start = new Date(Date.now() + 2 * 3_600_000).toISOString();
  const created = (await call("events.create", { title: "推理成本评审", start })).structuredContent;
  assert.equal(created.version, 1);
  const bridge = await fetch(`${base}/pac-bridge.js`);
  assert.match(bridge.headers.get("content-type"), /javascript/);
  assert.match(await bridge.text(), /export function createPacAppBridge/);
  const target = await call("events.list", { id: created.id, from: "2000-01-01", to: "2000-01-02" });
  assert.deepEqual(target.structuredContent.events, [created]);
  assert.equal((await call("events.list", { id: "../invalid" })).isError, true);
  assert.equal(created.updatedBy.label, "agenda-bot");

  const listed = (await call("events.list", {})).structuredContent.events;
  assert.deepEqual(
    listed.map((event) => event.title),
    ["推理成本评审"],
  );

  const updated = (
    await call("events.update", { id: created.id, expectedVersion: 1, location: "三楼" })
  ).structuredContent;
  assert.equal(updated.version, 2);
  assert.equal(updated.location, "三楼");

  const stale = await call("events.update", { id: created.id, expectedVersion: 1, title: "x" });
  assert.equal(stale.isError, true);
  assert.equal(stale.structuredContent.error, "version_conflict");
  assert.equal(stale.structuredContent.latestVersion, 2);

  const missingVersion = await call("events.delete", { id: created.id });
  assert.equal(missingVersion.isError, true);

  const deleted = (await call("events.delete", { id: created.id, expectedVersion: 2 }))
    .structuredContent;
  assert.equal(deleted.deleted, created.id);
  assert.equal((await call("events.list", {})).structuredContent.events.length, 0);
});

test("HTTP API for the window: create, conflict on a stale PATCH, delete", async () => {
  const start = new Date(Date.now() + 3_600_000).toISOString();
  const res = await fetch(`${base}/api/events`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ title: "座舱周会", start }),
  });
  assert.equal(res.status, 201);
  const event = await res.json();
  assert.equal(res.headers.get("x-pac-event-id"), event.id);
  assert.equal(res.headers.get("x-pac-revision"), "1");
  const ok = await fetch(`${base}/api/events/${event.id}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ expectedVersion: 1, title: "座舱周会（改）" }),
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("x-pac-revision"), "2");
  const conflict = await fetch(`${base}/api/events/${event.id}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ expectedVersion: 1, title: "又改" }),
  });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.headers.has("x-pac-revision"), false);
  assert.equal((await conflict.json()).latest.title, "座舱周会（改）");
  const bad = await fetch(`${base}/api/events`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ title: "", start }),
  });
  assert.equal(bad.status, 400);
  const gone = await fetch(`${base}/api/events/${event.id}?expectedVersion=2`, { method: "DELETE" });
  assert.equal(gone.status, 200);
  const missing = await fetch(`${base}/api/events/${event.id}`);
  assert.equal(missing.status, 404);
});

test("a pre-registered calendar edit survives restart, while old and deleted edits do not replay", async () => {
  const resource = "event_1";
  const headers = {
    "x-pac-visitor": JSON.stringify({ kind: "user", id: "owner", label: "You" }),
    "x-pac-edit-resource": resource,
    "x-pac-edit-id": "a".repeat(32),
  };
  const probe = (id) => fetch(`${base}/_pac/edit/${resource}`, { method: "HEAD", headers: { "x-pac-edit-probe": id } });
  const invalid = await fetch(`${base}/api/events`, {
    method: "POST", headers: { ...headers, "x-pac-edit-resource": "x".repeat(65) },
    body: JSON.stringify({ title: "Invalid ID", start: "2026-12-20T12:00:00Z" }),
  });
  assert.equal(invalid.status, 400);
  const saved = await fetch(`${base}/api/events`, {
    method: "POST", headers, body: JSON.stringify({ title: "Meeting", start: "2026-12-20T12:00:00Z" }),
  });
  assert.equal((await saved.json()).id, resource);
  assert.equal(saved.headers.get("x-pac-edit-id"), headers["x-pac-edit-id"]);
  await stop(child);
  ({ child, base } = await startLocalApp(root, dataDir, "src/server.js"));
  assert.equal((await probe(headers["x-pac-edit-id"])).headers.get("x-pac-revision"), "1");
  const updated = await fetch(`${base}/api/events/${resource}`, {
    method: "PATCH", headers: { ...headers, "x-pac-edit-id": "b".repeat(32) },
    body: JSON.stringify({ title: "Rescheduled", expectedVersion: 1 }),
  });
  assert.equal(updated.status, 200);
  assert.equal((await probe("a".repeat(32))).headers.get("x-pac-edit-status"), "absent");
  assert.equal((await probe("b".repeat(32))).headers.get("x-pac-revision"), "2");
  assert.equal((await fetch(`${base}/api/events/${resource}?expectedVersion=2`, { method: "DELETE" })).status, 200);
  assert.equal((await probe("b".repeat(32))).headers.get("x-pac-edit-status"), "absent");
});
