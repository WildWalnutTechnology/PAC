import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { personalAt } from "../src/personal.js";
import {
  calendarText,
  commentDraft,
  delegationStatus,
  explicitMemory,
  localTime,
  memoryContext,
  nextDailyStart,
  nextSlot,
  referenceTopic,
  reviewCanvas,
} from "../public/personalModel.js";

const owner = { kind: "user", id: "a", label: "用户" };
async function fixture(t, projects, now) {
  const dir = await mkdtemp(join(tmpdir(), "art-personal-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { access: await personalAt(dir, projects, now), dir };
}

test("personal memory never crosses visitor or agent and disabling it takes effect on the next request", async (t) => {
  const { access, dir } = await fixture(t);
  const scope = "test/agent-1";
  const data = await access(owner, "arti", scope);
  data.memories = [
    { id: "note", group: "审美偏好", text: "浅棕", enabled: true },
    { id: "private", group: "基础信息", text: "不可用", enabled: false },
  ];
  const saved = await access(owner, "arti", scope, data);
  assert.deepEqual(await access(owner, "features", scope), {
    instanceId: scope,
    features: saved.features,
    daily: { review: 1, research: 1 },
  });
  for (const part of ["context", "features"])
    await assert.rejects(access(owner, part, scope, saved), { status: 400 });
  const reopened = await personalAt(dir);
  assert.deepEqual((await reopened(owner, "context", scope)).preferences, [["审美偏好", "浅棕"]]);
  for (const [who, key] of [
    [owner, "agent-2"],
    [{ ...owner, id: "other" }, scope],
    [owner, ""],
  ])
    assert.equal((await access(who, "context", key)).preferences, undefined);
  await assert.rejects(access({ kind: "bot", id: owner.id }, "arti", scope), { status: 403 });
  await assert.rejects(access(owner, "arti", "other", data), { status: 400 });
  await assert.rejects(access(owner, "arti", scope, data), { code: "version_conflict" });
  saved.features.memory = false;
  const disabled = await access(owner, "arti", scope, saved);
  assert.equal((await access(owner, "context", scope)).preferences, undefined);
  disabled.memories = [];
  const removed = await access(owner, "arti", scope, disabled);
  assert.ok(removed.events.some((event) => event.action.includes("删除记忆")));
  assert.doesNotMatch(JSON.stringify(removed), /浅棕|不可用/);
});

test("daily prompts are atomic, local-day aware and isolated from user edits, other agents and manual actions", async (t) => {
  let now = Date.parse("2028-01-02T15:59:59.000Z");
  const { access, dir } = await fixture(t, undefined, () => now);
  const original = await access(owner, "arti", "a");
  const claim = (id = "a", user = owner, store = access) =>
    store(user, "arti", id, { instanceId: id, requestTips: ["review", "research"], offset: -480 });
  for (let i = 0; i < 3; i++) await access(owner, "features", "a");
  const tabs = await Promise.all([claim(), claim(), claim()]);
  assert.deepEqual(
    tabs.flatMap((entry) => entry.granted),
    ["review", "research"],
  );
  const reopened = await personalAt(dir, undefined, () => now);
  assert.deepEqual((await claim("a", owner, reopened)).granted, []);
  assert.deepEqual((await claim("b")).granted, ["review", "research"]);
  assert.deepEqual((await claim("a", { ...owner, id: "b" })).granted, ["review", "research"]);
  const saved = await access(owner, "arti", "a", { ...original, daily: { review: 2, research: 0 } });
  assert.deepEqual((await reopened(owner, "features", "a")).daily, { review: 2, research: 0 });
  assert.deepEqual((await claim()).granted, ["review"]);
  assert.deepEqual((await claim()).granted, []);
  now += 1000;
  assert.deepEqual((await claim()).granted, ["review"]);
  await access(owner, "arti", "a", { ...saved, features: { ...saved.features, review: false } });
  assert.deepEqual((await claim()).granted, []);
});

test("daily settings reject bad ranges, invalid tip types and cross-agent writes", async (t) => {
  const { access } = await fixture(t);
  const data = await access(owner, "arti", "a");
  for (const review of [-1, 9, 0.5, "2", null]) {
    await assert.rejects(access(owner, "arti", "a", { ...data, daily: { review, research: 0 } }), {
      status: 400,
    });
  }
  const request = { instanceId: "a", requestTips: ["review"], offset: 0 };
  for (const patch of [
    { offset: 1500 },
    { instanceId: "b" },
    { requestTips: ["memory"] },
    { requestTips: ["__proto__"] },
  ])
    await assert.rejects(access(owner, "arti", "a", { ...request, ...patch }), { status: 400 });
  const saved = await access(owner, "arti", "a", { ...data, daily: { review: 8, research: 0 } });
  assert.ok(saved.events.some((e) => e.action.includes("每日触发 8 次")));
  const tabs = await Promise.all(Array.from({ length: 10 }, () => access(owner, "arti", "a", request)));
  assert.equal(tabs.flatMap((entry) => entry.granted).length, 8);
});

test("local research requires a matching topic on the visible page", () => {
  const examples = [{ title: "户外旅行海报", category: "设计" }];
  const doc = { title: "未命名设计", messages: [{ text: "户外" }], nodes: [{ hidden: true, text: "旅行" }] };
  assert.equal(referenceTopic(doc, examples), "");
  doc.nodes.push({ name: "海报" });
  assert.equal(referenceTopic(doc, examples), "海报");
});

test("learning counts successful skills in distinct projects for just the selected agent", async (t) => {
  const message = (instanceId, recipe, state = "completed") => ({
    job: { kind: "chat", instanceId, recipe, state, prompt: "原始项目指令" },
  });
  const projects = {
    list: async () => Array.from({ length: 30 }, (_, i) => ({ id: String(i), archived: i === 0 })),
    read: async (id) => ({
      messages: [
        message("B", "listing"),
        message("A", "ny-social", "failed"),
        ...(+id <= 4 ? [message("A", "cover")] : []),
        ...(+id <= 3 ? [message("A", "identity"), message("A", "identity")] : []),
      ],
    }),
  };
  const { access } = await fixture(t, projects);
  const data = await access(owner, "arti", "A");
  const scan = await access(owner, "arti", "A", { ...data, learn: true });
  assert.deepEqual(scan.discoveries, { checked: 24, matches: [["cover", 4]] });
  assert.doesNotMatch(JSON.stringify(scan), /原始项目指令/);
  assert.equal((await access(owner, "arti", "B")).discoveries, null);
  assert.equal((await access(owner, "context", "A")).preferences, undefined);
  const saved = await access(owner, "arti", "A", { ...scan, discoveries: { matches: [["other", 15]] } });
  assert.deepEqual(saved.discoveries, scan.discoveries);
  const off = await access(owner, "arti", "A", { ...saved, features: { ...saved.features, skills: false } });
  await assert.rejects(access(owner, "arti", "A", { ...off, learn: true }), { status: 400 });
  const removed = await access(owner, "arti", "A", { ...off, forgetSkills: true });
  assert.equal(removed.discoveries, null);
  assert.ok(removed.events.some((e) => e.action.includes("清除技能学习记录")));
});

test("profile rejects executable links and schedules reject invalid dates, media paths and lost writes", async (t) => {
  const { access } = await fixture(t);
  const profile = await access(owner, "profile");
  await assert.rejects(access(owner, "profile", "", { ...profile, website: "javascript:alert(1)" }), {
    status: 400,
  });
  const task = {
    id: "test",
    title: "周报",
    prompt: "整理周报",
    agent: "",
    refs: [],
    project: "",
    icon: "Zap",
    start: "2028-01-31T09:00",
    period: "monthly",
    paused: false,
    budget: 99,
    history: [],
  };
  const put = (changes) => access(owner, "schedules", "", { version: 0, tasks: [{ ...task, ...changes }] });
  for (const changes of [
    { start: "2027-02-29T09:00" },
    { refs: ["../private"] },
    { budget: -1 },
    { period: "__proto__" },
    { icon: "constructor" },
  ])
    await assert.rejects(put(changes), { status: 400 });
  assert.deepEqual((await put({})).tasks, [task]);
  await assert.rejects(put({ title: "新周报" }), { code: "version_conflict" });
  assert.equal((await access({ ...owner, id: "b" }, "schedules")).tasks.length, 0);
  assert.deepEqual(JSON.parse(JSON.stringify(await access(owner, "dates"))), {
    dates: [{ start: task.start, period: task.period }],
  });
  assert.deepEqual(await access({ ...owner, id: "b" }, "dates"), { dates: [] });
  await assert.rejects(access(owner, "dates", "", { version: 1, tasks: [] }), { status: 400 });
  await access(owner, "schedules", "", { version: 1, tasks: [{ ...task, paused: true }] });
  assert.deepEqual(await access(owner, "dates"), { dates: [] });
});

test("a short month does not move the next recurring delegation, and a one-time date never repeats", () => {
  const task = { start: "2028-01-31T09:00", period: "monthly" };
  const leap = nextSlot(task, new Date(task.start));
  assert.equal(localTime(leap), "2028-02-29T09:00");
  assert.equal(localTime(nextSlot(task, leap)), "2028-03-31T09:00");
  assert.equal(nextSlot({ ...task, period: "once" }, leap), undefined);
  assert.equal(
    localTime(nextSlot({ ...task, period: "weekly" }, new Date("2028-02-05T09:00"))),
    "2028-02-07T09:00",
  );
});

test("a trial does not clear a due delegation, and a pause does not count as a run", () => {
  const now = new Date("2028-01-31T10:00");
  assert.equal(nextDailyStart("09:00", now), "2028-02-01T09:00");
  assert.equal(nextDailyStart("11:00", now), "2028-01-31T11:00");
  const task = { start: "2028-01-31T09:00", period: "daily", history: [{ at: +now, trial: true }] };
  assert.match(delegationStatus(task, now), /待手动执行/);
  assert.equal(delegationStatus({ ...task, paused: true }, now), "已暂停");
  task.history.unshift({ at: +now, trial: false });
  assert.equal(delegationStatus(task, now), "2028-02-01 09:00 · 手动执行");
  assert.equal(delegationStatus({ ...task, period: "once" }, now), "已创建对话");
});

test("calendar exports preserve end-of-month plans, escape user input, and fold UTF-8 safely", () => {
  const task = {
    start: "2028-01-31T09:00",
    period: "monthly",
    id: "my-task",
    title: "节日,节气;\\\rBEGIN:VEVENT\n" + "设计".repeat(24),
  };
  const raw = calendarText(task, new Date("2027-12-01T01:12:35.000Z"));
  assert.ok(raw.split("\r\n").every((line) => Buffer.byteLength(line) <= 75));
  assert.equal(raw.match(/^BEGIN:VEVENT$/gm)?.length, 1);
  const data = raw.replaceAll("\r\n ", "");
  assert.ok(data.includes("SUMMARY:节日\\,节气\\;\\\\\\nBEGIN:VEVENT\\n" + "设计".repeat(24)));
  assert.match(data, /DTSTART:20280131T090000/);
  assert.match(data, /DTSTAMP:20271201T011235Z/);
  assert.match(data, /RRULE:FREQ=MONTHLY;BYMONTHDAY=28,29,30,31;BYSETPOS=-1/);
  assert.doesNotMatch(calendarText({ ...task, period: "once" }), /RRULE/);
});

test("collections are private and accept only valid media and web links", async (t) => {
  const { access } = await fixture(t);
  const clip = { id: "source", title: "参考", source: "pinterest", url: "https://example.org/a" };
  const put = (...clips) => access(owner, "clips", "", { version: 0, clips });
  for (const changes of [
    { url: "javascript:alert(1)" },
    { url: "https://foo:secret@example.org" },
    { url: "https://example.org/a\nb" },
    { url: "" },
    { asset: "../source" },
    { board: "a".repeat(61) },
    { source: "other" },
  ])
    await assert.rejects(put({ ...clip, ...changes }), { status: 400 });
  await assert.rejects(put(clip, clip), { status: 400 });
  const media = {
    id: "a",
    title: "本地图片",
    source: "clips",
    asset: "a".repeat(64) + ".png",
    board: "春季",
  };
  const saved = await put(clip, media);
  assert.deepEqual(saved.clips, [{ ...clip, board: "" }, media]);
  assert.deepEqual((await access({ ...owner, id: "other" }, "clips")).clips, []);
  await assert.rejects(put(clip), { code: "version_conflict" });
});

test("context includes only explicitly enabled, bounded records from the active agent", () => {
  const item = { group: "基础信息", enabled: true };
  const data = {
    instanceId: "A",
    features: { memory: true },
    memories: [
      { ...item, text: "本项目", enabled: false },
      { ...item, text: "\u0001".repeat(600) },
      ...Array.from({ length: 6 }, (_, i) => ({ ...item, text: String(i).repeat(600) })),
      { ...item, text: "简短偏好" },
    ],
  };
  const rows = memoryContext(data, "A");
  assert.ok(JSON.stringify(rows).length <= 1800);
  assert.deepEqual(
    rows.map(([, value]) => value),
    ["0".repeat(600), "1".repeat(600), "简短偏好"],
  );
  assert.equal(memoryContext(data, "B"), undefined);
  assert.equal(memoryContext({ ...data, instanceId: "" }, ""), undefined);
});

test("saving a preference requires a dedicated memory instruction", () => {
  for (const text of [undefined, "请不要记住：蓝色", "示例“记住：颜色”", "记住：", "记住:   "])
    assert.equal(explicitMemory(text), undefined);
  assert.equal(explicitMemory("  请记住：偏爱蓝色\n以及青绿色"), "偏爱蓝色\n以及青绿色");
  assert.equal(explicitMemory("记住: 简洁"), "简洁");
});

test("review offers no edits for locked layers and quotes only open comments on the current page", () => {
  const row = { x: 0, y: 0, w: 300, h: 100 };
  const node = { kind: "text", id: "a", ...row, text: "白字", color: "#ffffff" };
  const doc = {
    nodes: [{ kind: "frame", ...row, id: "bg" }, node, { ...node, id: "hidden", hidden: true }],
    pages: [
      { id: "other", comments: [{ posts: [{ text: "另一页" }] }] },
      {
        id: "now",
        comments: [
          { x: 20, y: 30, posts: [{ text: "改色" }, { text: "蓝色" }] },
          { resolved: true, posts: [{ text: "已解决" }] },
        ],
      },
    ],
    pageId: "now",
  };
  assert.deepEqual(
    reviewCanvas(doc).map((issue) => issue.patch),
    [{ color: "#000000" }],
  );
  assert.equal(node.color, "#ffffff");
  node.locked = true;
  assert.equal(reviewCanvas(doc)[0].patch, undefined);
  doc.nodes[0].kind = "image";
  assert.equal(reviewCanvas(doc).length, 0);
  assert.match(commentDraft(doc), /改色.*蓝色/);
  assert.doesNotMatch(commentDraft(doc), /另一页|已解决/);
});
