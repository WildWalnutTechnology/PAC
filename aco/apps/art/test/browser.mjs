// Run with PAC_ART_CHROME set to an installed Chrome or Chromium executable.
import assert from "node:assert/strict";
import { test } from "node:test";
import { once } from "node:events";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { chromium } from "playwright-core";
import { createArtServer } from "../src/server.js";
import { encodeWav } from "../public/audioEffects.js";

const caps = {
  revision: "revision",
  agents: [
    { instanceId: "first", name: "Codex", defaultModel: "default", models: ["default"], preferred: true },
    { instanceId: "second", name: "Pacli", defaultModel: "own", models: ["own", "other"], preferred: false },
  ],
  image: {
    order: ["codex", "router"],
    installed: { codex: true, antigravity: false },
    model: "test-image",
    router: { id: "test-image", maxReferences: 3, ratios: ["1:1", "4:3"], prices: { "2K": 1 } },
  },
  video: {
    model: "test-video",
    ratios: ["16:9", "9:16"],
    durations: [5, 10],
    resolutions: ["720p"],
    modes: ["text-to-video", "image-to-video", "first-last-frame"],
  },
};
const sample = fileURLToPath(new URL("../public/templates/alpine.webp", import.meta.url));
async function capture(p, name) {
  if (!process.env.PAC_ART_SHOTS) return;
  await p.mouse.move(0, 0);
  await p.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all(
      [...document.images]
        .filter((img) => img.getBoundingClientRect().top < innerHeight)
        .map((img) => img.decode()),
    );
  });
  await p.screenshot({ path: join(process.env.PAC_ART_SHOTS, name + ".png"), animations: "disabled" });
}

async function setup(t, media, scene = false) {
  const dir = await mkdtemp(join(tmpdir(), "art-browser-"));
  const { server, hub } = await createArtServer({ dir, local: true });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port + "/";
  t.after(async () => {
    hub.close();
    server.closeAllConnections();
    server.close();
    await rm(dir, { recursive: true, force: true });
  });
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.PAC_ART_CHROME,
    args: ["--disable-background-networking", "--no-first-run", "--force-prefers-reduced-motion"],
  });
  t.after(() => browser.close());
  const context = await browser.newContext({
    viewport: scene ? { width: 1728, height: 960 } : { width: 1320, height: 900 },
    deviceScaleFactor: scene ? 1280 / 1728 : 1,
    locale: "zh-CN",
    reducedMotion: "reduce",
  });
  const errors = [];
  context.on("page", (p) => {
    p.on("pageerror", (e) => errors.push(e.stack || e.message));
    p.setDefaultTimeout(10000);
  });
  t.after(() => assert.deepEqual(errors, []));
  if (media) await context.route("**/~pac/art**", media);
  const p = await context.newPage();
  await p.goto(base);
  await p.locator("#prompt").waitFor();
  const click = (action, root = "") =>
    p
      .locator(root + ' [data-act="' + action + '"]:visible')
      .first()
      .click();
  const saved = () => p.locator('#save[title="已自动保存"]').waitFor();
  const read = () =>
    p.evaluate(async () =>
      (await fetch("api/projects/" + new URL(location.href).searchParams.get("pac_target"))).json(),
    );
  return { p, click, saved, read, context };
}

test("manual design works without any gateway, with history, export, reload and small screens", async (t) => {
  const { p, click, saved, read } = await setup(t);
  await click("new");
  await p.locator("#viewport").waitFor();
  const drag = async (a, b, x, y) => {
    await p.mouse.move(a, b);
    await p.mouse.down();
    await p.mouse.move(x, y, { steps: 8 });
    await p.mouse.up();
  };
  await p.keyboard.press("r");
  await drag(580, 220, 830, 380);
  await saved();
  const rectangle = (await read()).nodes[0];
  assert.equal(rectangle.w, 250);
  await p.keyboard.press("Control+d");
  await p.keyboard.press("Control+a");
  await p.keyboard.press("Control+g");
  await saved();
  const nodes = (await read()).nodes;
  assert(nodes[0].group && nodes[0].group === nodes[1].group);
  await p.keyboard.press("Control+Shift+g");
  await p.keyboard.press("Delete");
  assert.equal(await p.locator(".node").count(), 0);
  await click("undo");
  assert.equal(await p.locator(".node").count(), 2);
  await click("redo");
  await p.keyboard.press("t");
  await p.mouse.click(600, 230);
  await p.locator(".node textarea").fill("PAC Art 测试");
  await p.keyboard.press("Control+Enter");
  await p.locator(".node.text").dblclick();
  await p.locator(".node textarea").fill("第二稿");
  await p.keyboard.press("Control+Enter");
  await saved();
  assert.equal((await read()).nodes[0].text, "第二稿");
  await p.keyboard.press("p");
  await drag(700, 310, 860, 430);
  await saved();
  assert((await read()).nodes[1].points.length > 2);
  await p.locator("#files").setInputFiles(sample);
  await p.locator(".node.image").waitFor();
  await click("crop", "#context");
  const box = await p.locator(".crop-area").boundingBox();
  await drag(box.x + 8, box.y + 8, box.x + box.width * 0.5, box.y + box.height * 0.5);
  await click("confirm", "#modal");
  await saved();
  const image = (await read()).nodes.at(-1);
  assert(image.w < 310 && image.h < 220);
  await click("zoom");
  await p.locator("#menu button").filter({ hasText: "放大" }).click();
  const handle = await p.locator('[data-handle="se"]').boundingBox();
  await drag(handle.x + 5, handle.y + 5, handle.x + 42, handle.y + 42);
  await saved();
  assert((await read()).nodes.at(-1).w > image.w);
  await click("export", ".studio-right");
  const download = p.waitForEvent("download");
  await click("confirm", "#modal");
  const output = await download;
  assert.equal(await output.failure(), null);
  assert.match(output.suggestedFilename(), /\.png$/);
  const bytes = await readFile(await output.path());
  assert.equal(bytes.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  await p.reload();
  await p.locator(".node.image").waitFor();
  assert.equal(await p.locator(".node").count(), 3);
  await p.setViewportSize({ width: 390, height: 844 });
  await click("toggle-chat", "#chat");
  await click("project-menu");
  await p.locator("#menu button").first().click();
  await p.locator("#prompt").waitFor();
  await p.locator("#prompt").fill("离线草稿");
  await click("send");
  await p.locator("#modal .warning").waitFor();
  assert.equal(await p.locator("#prompt").inputValue(), "离线草稿");
});

async function sampleVideo(p, hue = 0) {
  // Use the browser's own encoder to exercise real media decoding and seeking.
  return Buffer.from(
    await p.evaluate(async (hue) => {
      const canvas = document.createElement("canvas");
      canvas.width = 320;
      canvas.height = 180;
      const ctx = canvas.getContext("2d"),
        stream = canvas.captureStream(15);
      const recorder = new MediaRecorder(stream, { mimeType: "video/webm;codecs=vp8" });
      const data = [];
      recorder.ondataavailable = (e) => data.push(e.data);
      const stopped = new Promise((resolve) => {
        recorder.onstop = resolve;
      });
      recorder.start();
      for (let i = 0; i < 45; i++) {
        ctx.fillStyle = "hsl(" + (hue + i * 4) + " 70% 50%)";
        ctx.fillRect(0, 0, 320, 180);
        await new Promise(requestAnimationFrame);
      }
      recorder.stop();
      await stopped;
      stream.getTracks().forEach((track) => track.stop());
      return Array.from(new Uint8Array(await new Blob(data).arrayBuffer()));
    }, hue),
  );
}

test("first and last frames, video playback, and extracting an editable still on the canvas", async (t) => {
  let payload, video;
  const { p, click, saved, read } = await setup(t, async (r) => {
    const path = new URL(r.request().url()).pathname;
    if (path.endsWith("/art")) return r.fulfill({ json: caps });
    if (r.request().method() === "POST") {
      payload = r.request().postDataJSON();
      return r.fulfill({ json: { id: "pac-media-movie" } });
    }
    if (path.endsWith("/video")) return r.fulfill({ contentType: "video/webm", body: video });
    return r.fulfill({ json: { status: "completed", renderer: "router", model: caps.video.model } });
  });
  await click("more-tools");
  await p.locator("[data-act=quick][data-id=video]").click();
  video = await sampleVideo(p);
  await click("attach");
  await p
    .locator("#files")
    .setInputFiles([sample, fileURLToPath(new URL("../public/templates/juju.webp", import.meta.url))]);
  await p.locator(".attachment img").nth(1).waitFor();
  await p.locator('[data-field="duration"]').selectOption("5");
  await p.locator('[data-field="resolution"]').selectOption("720p");
  await p.locator("#prompt").fill("镜头推近");
  await click("send");
  await p.locator(".node.video").waitFor();
  assert.equal(payload.kind, "video");
  assert.equal(payload.duration, 5);
  assert.equal(payload.resolution, "720p");
  assert.equal(payload.references.length, 2);
  assert(!("ratio" in payload));
  await p.locator(".node video").evaluate(async (v) => {
    v.muted = true;
    await v.play();
  });
  await p.waitForFunction(() => document.querySelector(".node video").currentTime > 0.05);
  await p.locator(".node video").evaluate((v) => v.pause());
  await click("capture", "#context");
  await p.locator(".node.image").waitFor();
  await saved();
  const doc = await read();
  assert.deepEqual(
    doc.nodes.map((n) => n.kind),
    ["video", "image"],
  );
  assert.equal(doc.messages.at(-1).agent, "test-video");
});

test("a second window observes the same submission and a paused lookup resumes without another POST", async (t) => {
  const release = Promise.withResolvers();
  const submitted = Promise.withResolvers();
  let posts = 0,
    downloads = 0,
    offline = true;
  t.after(() => release.resolve());
  const { p, context, click, saved, read } = await setup(t, async (r) => {
    const path = new URL(r.request().url()).pathname;
    if (r.request().method() === "POST") {
      posts++;
      submitted.resolve();
      await release.promise;
      return r.fulfill({ json: { id: "pac-media-shared" } });
    }
    if (path.endsWith("/art")) return r.fulfill({ json: caps });
    if (path.endsWith("/image")) {
      downloads++;
      return r.fulfill({ contentType: "image/webp", body: await readFile(sample) });
    }
    if (offline) return r.abort("failed");
    return r.fulfill({ json: { status: "completed" } });
  });
  await click("more-tools");
  await p.locator("[data-act=quick][data-id=image]").click();
  await p.locator("#prompt").fill("mountain");
  await click("send");
  await submitted.promise;
  const second = await context.newPage();
  await second.goto(p.url());
  await second.getByText("等待任务回执，请勿重复提交。").waitFor();
  release.resolve();
  await p.locator("[data-act=resume]").waitFor();
  await second.locator("[data-act=resume]").waitFor();
  offline = false;
  await click("resume");
  await p.locator(".node.image").waitFor();
  await second.locator(".node.image").waitFor();
  await saved();
  assert.equal((await read()).nodes.length, 1);
  assert.equal(posts, 1);
  assert.equal(downloads, 1);
  for (const page of [p, second]) assert.equal(await page.locator("#save-alert").isVisible(), false);
});

test("brand colors, uploaded logos and skills can be reused and never submit on their own", async (t) => {
  const { p, click } = await setup(t, async (r) => {
    assert.equal(r.request().method(), "GET");
    await r.fulfill({ json: caps });
  });
  await p.locator("[data-act=page][data-id=brand]").click();
  await click("new-item");
  await p.locator(".item-form [name=title]").fill("Mori");
  await p.locator(".item-form textarea").fill("木色与亚麻纸");
  await p.locator(".item-form input[type=file]").setInputFiles(sample);
  await click("logo-colors", "#modal");
  await p.waitForFunction(() => document.querySelector(".brand-colors input").value !== "#182b37");
  const primary = await p.locator(".brand-colors input").first().inputValue();
  await click("save-item", "#modal");
  await p.locator(".saved-grid article").waitFor();
  await click("apply-item");
  assert.match(await p.locator("#prompt").inputValue(), /Mori.*\n木色与亚麻纸\n配色/);
  assert((await p.locator("#prompt").inputValue()).includes(primary));
  await p.locator(".attachment img").waitFor();
  await p.locator("#prompt").fill("设计礼盒，三种配色");
  await click("add-menu");
  await p.getByRole("button", { name: "创作模式", exact: true }).click();
  await p.getByRole("button", { name: "保存为设计技能" }).click();
  await p.locator(".item-form [name=title]").fill("礼盒");
  await click("save-item", "#modal");
  await p.locator("#modal").waitFor({ state: "hidden" });
  await p.reload();
  await click("add-menu");
  await p.locator("#menu button").filter({ hasText: "我的素材" }).click();
  await p.getByRole("button", { name: "礼盒", exact: true }).click();
  assert.equal(await p.locator("#prompt").inputValue(), "设计礼盒，三种配色");
});

test("reference colors can become a brand guide and the planning agent receives only a summary", async (t) => {
  const posts = [];
  const { p, click, saved } = await setup(t, async (r) => {
    if (r.request().method() === "POST") {
      posts.push(r.request().postDataJSON());
      return r.fulfill({ json: { id: "pac-plan-colors" } });
    }
    if (r.request().url().endsWith("/art")) return r.fulfill({ json: caps });
    return r.fulfill({ json: { status: "completed", reply: "请保留蓝色主调。" } });
  });
  await click("new");
  await p.locator("#viewport").waitFor();
  await p.locator("#files").setInputFiles(sample);
  await p.locator(".node.image").waitFor();
  await click("more", "#context");
  await p.getByRole("button", { name: "提取品牌配色" }).click();
  await p.locator(".brand-colors input").first().waitFor();
  const colors = await p.locator(".brand-colors input").evaluateAll((els) => els.map((el) => el.value));
  assert(colors.length >= 2 && colors.length <= 5);
  await click("save-item", "#modal");
  await p.locator("#modal").waitFor({ state: "hidden" });
  await click("to-prompt", "#context");
  await p.locator(".attachment img").waitFor();
  await p.locator("#prompt").fill("按参考图配色给建议");
  await click("send");
  await p.getByText("请保留蓝色主调。").waitFor();
  await saved();
  assert.equal(posts.length, 1);
  const ref = JSON.parse(posts[0].context).references[0];
  assert(ref.width > 0 && ref.height > 0);
  assert.deepEqual(ref.palette, colors);
  assert(!("references" in posts[0]));
  assert(!JSON.stringify(posts[0]).includes("data:image/"));
  assert.equal(await p.evaluate(async () => (await (await fetch("api/library")).json()).items.length), 1);
});

test("an agent design does not render without a user action, reload resumes one receipt, and references edit the selection", async (t) => {
  const posts = [];
  let pending = true;
  let editRequested = false;
  const { p, click, saved, read } = await setup(t, async (route) => {
    const req = route.request(),
      path = new URL(req.url()).pathname;
    if (req.method() === "POST") {
      posts.push(req.postDataJSON());
      if (posts.at(-1).prompt === "把标题改成春天") editRequested = true;
      return route.fulfill({
        json: { id: path.endsWith("/chat") ? "pac-plan-1" : "pac-media-" + posts.length },
      });
    }
    if (path.endsWith("/art")) return route.fulfill({ json: caps });
    if (path.endsWith("/pac-plan-1") && editRequested)
      return route.fulfill({
        json: {
          status: "completed",
          reply: '换个标题。\nEDIT|[{"layer":1,"text":"春天","color":"#ea3434"}]',
        },
      });
    if (path.endsWith("/pac-plan-1"))
      return route.fulfill({
        json: {
          status: "completed",
          reply:
            '户外主题，蓝色为主。\nIMAGE|4:3|雪山海报\nLAYOUT|[{"kind":"text","x":50,"y":100,"w":400,"h":80,"color":"#153261","fontSize":60,"text":"Alpine"}]',
        },
      });
    if (path.endsWith("/image"))
      return route.fulfill({ contentType: "image/webp", body: await readFile(sample) });
    return route.fulfill({ json: { status: pending ? "pending" : "completed" } });
  });
  if (process.env.PAC_ART_SHOTS) {
    await p.locator("[data-act=provider]").filter({ hasText: "Codex" }).waitFor();
    await capture(p, "home");
    await p.emulateMedia({ colorScheme: "dark" });
    await p.locator('html[data-theme="dark"]').waitFor();
    await capture(p, "home-dark");
    await p.emulateMedia({ colorScheme: "light" });
    await p.locator('html[data-theme="light"]').waitFor();
    const desktop = p.viewportSize();
    await p.setViewportSize({ width: 390, height: 844 });
    await capture(p, "mobile");
    await p.setViewportSize(desktop);
  }
  await click("provider");
  await p.locator("#menu button").filter({ hasText: "Pacli" }).click();
  await p.locator("#prompt").fill("设计雪山海报");
  await click("send");
  await p.locator(".proposal").first().waitFor();
  assert.equal(posts[0].instanceId, "second");
  assert.equal(posts[0].model, "own");
  await p.locator('[data-act="proposal"]').nth(1).click();
  assert.equal(await p.locator(".node.text").innerText(), "Alpine");
  await click("proposal");
  assert.equal(posts.length, 1);
  await click("send");
  await p.locator('[data-act="stop"]').waitFor();
  await saved();
  assert.equal(posts[1].ratio, "4:3");
  pending = false;
  await p.reload();
  await p.locator(".node.image").waitFor();
  assert.equal(posts.length, 2);
  await capture(p, "canvas");
  await click("region", "#context");
  await p.locator(".dialog-body input").fill("云朵变成金色");
  await click("confirm", "#modal");
  await click("send");
  await p.locator(".node.image").nth(1).waitFor();
  await saved();
  assert.equal(posts.length, 3);
  assert.equal(posts[2].tool, "router");
  assert.match(posts[2].references[0], /^data:image\//);
  assert.equal((await read()).messages.at(-1).job.state, "completed");
  await click("new-chat", "#chat");
  assert.equal(await p.locator(".assistant-message").count(), 0);
  await click("chat-history", "#chat");
  await p.locator("#menu button").first().click();
  assert.equal(await p.locator(".assistant-message").count(), 3);
  await p.locator(".node.text").click();
  await p.locator("#prompt").fill("把标题改成春天");
  await click("send");
  await p.getByRole("button", { name: "查看修改" }).click();
  assert.equal(await p.locator(".node.text").innerText(), "Alpine");
  await click("confirm", "#modal");
  assert.equal(await p.locator(".node.text").innerText(), "春天");
  await click("undo");
  assert.equal(await p.locator(".node.text").innerText(), "Alpine");
});

async function scene(p, label) {
  if (!process.env.PAC_ART_SHOTS) return;
  await p.mouse.move(0, 0);
  await p.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all(
      ["skill-previews", "tools-preview"].map((k) => {
        const i = new Image();
        i.src = "templates/" + k + ".webp";
        return i.decode();
      }),
    );
  });
  await p.screenshot({
    path: join(process.env.PAC_ART_SHOTS, label + ".jpg"),
    type: "jpeg",
    quality: 86,
    animations: "disabled",
  });
}

test("skills, slash completion, bookmarks, templates and importing a personal skill", async (t) => {
  const posts = [];
  const { p, click } = await setup(
    t,
    async (route) => {
      const req = route.request();
      if (req.method() === "POST") {
        posts.push(req.postDataJSON());
        return route.fulfill({ json: { id: "pac-plan-brand" } });
      }
      if (req.url().endsWith("/art")) return route.fulfill({ json: caps });
      return route.fulfill({
        json: {
          status: "completed",
          reply: "三种方案供选择。\nNEXT|把第一种改成深绿\nTITLE|海湾面包店标志系统",
        },
      });
    },
    true,
  );
  await p.locator("[data-act=provider]").filter({ hasText: "Codex" }).waitFor();
  await scene(p, "welcome");
  const mockup = p.locator("[data-act=quick][data-id=mockup]");
  assert(await mockup.isVisible());
  assert.equal(await mockup.innerText(), "实物效果");
  await click("more-tools");
  assert(await p.locator("[data-act=quick][data-id=image]").isVisible());
  await click("more-tools");
  await click("preferences");
  await p.locator("#preferences [data-tool=router]").filter({ hasText: "PAC Router · test-image" }).waitFor();
  await p.locator("#preferences [data-tab=video]").click();
  await p.getByText("test-video", { exact: false }).waitFor();
  await click("close-prefs");
  const prompt = p.locator("#prompt");
  await prompt.fill("/logo");
  await p.locator("#suggestions .choice-row").first().waitFor();
  await scene(p, "slash");
  await prompt.press("Enter");
  await p.locator(".skill-token").waitFor();
  assert.equal(await prompt.inputValue(), "");
  await prompt.press("Tab");
  assert.match(await prompt.inputValue(), /Logo 系统/);
  await click("remove-skill");
  await prompt.fill("");
  await p.locator("[data-act=page][data-id=skills]").click();
  await p.locator(".skill-tile").first().waitFor();
  await scene(p, "skills");
  await p.emulateMedia({ colorScheme: "dark" });
  await p.locator('html[data-theme="dark"]').waitFor();
  await scene(p, "skills-dark");
  await p.emulateMedia({ colorScheme: "light" });
  await p.locator(".skill-search input").fill("海报");
  assert((await p.locator(".skill-tile").count()) < 30);
  await p.locator(".skill-tile [data-act=recipe][data-id=editorial]").waitFor();
  await p.locator(".skill-search input").fill("");
  await click("skill-filter");
  await p.keyboard.press("ArrowDown");
  await p.keyboard.press("ArrowDown");
  await p.keyboard.press("Enter");
  assert((await p.locator(".skill-tile").count()) >= 3);
  await click("skill-filter");
  await p.keyboard.press("Enter");
  const id = "[data-id=identity]";
  const tile = p.locator(".skill-tile").filter({ has: p.locator("[data-id=identity]") });
  await tile.hover();
  await tile.locator(".save-recipe").click();
  await p.locator("[data-tab='1']").first().click();
  assert.equal(await p.locator(".skill-tile").count(), 1);
  await p.locator("#skill-browser [data-tab='0']").click();
  await p.locator("[data-act=recipe]" + id).click();
  assert.equal(await p.locator(".variants button").count(), 6);
  const start = p.locator(".skill-brief button[type=submit]");
  assert(await start.isDisabled());
  await p.locator("[data-variant='1']").click();
  assert.match(await p.locator(".chosen-variant").innerText(), /服装配饰/);
  await p.locator("[data-variant='0']").click();
  await p.locator("[name=brief]").fill("海湾面包店，专做手作面包和海盐卷。只做一张标志系统板。");
  await p.locator("[name=style]").fill("面团割纹和海浪共用一条线，海军蓝和黄油白。");
  await scene(p, "recipe");
  await p.locator(".add-brief input").setInputFiles(sample);
  await p.locator(".brief-images img").waitFor();
  assert.equal(posts.length, 0);
  await start.click();
  await p.locator(".continue-design").waitFor();
  await scene(p, "thread");
  assert.equal(posts.length, 1);
  assert.match(posts[0].prompt, /食材形态/);
  assert.doesNotMatch(await p.locator(".user-message").innerText(), /食材形态/);
  assert.match(await p.locator(".user-message").innerText(), /面团割纹/);
  await click("retry");
  await p.locator(".skill-token [data-act=recipe]").click();
  assert.equal(
    await p
      .locator("[name=brief]")
      .inputValue()
      .then((text) => text.split("\n")[0]),
    "海湾面包店，专做手作面包和海盐卷。只做一张标志系统板。",
  );
  await p.keyboard.press("Escape");
  assert.equal(posts.length, 1);
  assert.equal(JSON.parse(posts[0].context).designSkill.template, "餐饮服务");
  assert.equal(JSON.parse(posts[0].context).references.length, 1);
  await p.locator("#thread-title").filter({ hasText: "海湾面包店标志系统" }).waitFor();
  await click("continue-design");
  assert.equal(await prompt.inputValue(), "把第一种改成深绿");
  assert.equal(posts.length, 1);
  await click("project-menu", "#chat");
  await p.locator("#menu button").first().click();
  await p.locator("[data-act=page][data-id=skills]").click();
  await click("skill-more");
  const chooser = p.waitForEvent("filechooser");
  await p.getByText("导入技能").click();
  await (
    await chooser
  ).setFiles({ name: "海岸.md", mimeType: "text/markdown", buffer: Buffer.from("构图使用斜向海岸线") });
  await p.locator(".item-form").waitFor();
  assert.equal(await p.locator(".item-form textarea").inputValue(), "构图使用斜向海岸线");
  await click("save-item");
  await p.locator(".saved-grid article").waitFor();
  assert.equal(posts.length, 1);
  await p.setViewportSize({ width: 390, height: 844 });
  await p.locator("#skill-browser [data-tab='0']").click();
  await p.locator("[data-act=recipe]" + id).click();
  await p.locator("[name=brief]").fill("海边面包店");
  await start.scrollIntoViewIfNeeded();
  assert(await start.isVisible());
  assert(await p.locator("#modal").evaluate((el) => el.scrollWidth === el.clientWidth));
  await scene(p, "recipe-small");
});

test("interactive design brief, shared reference, explicit approval, revisions and quick edit", async (t) => {
  const posts = [];
  let mediaReady = false;
  const clarifications = [
    {
      text: "这次开业需要哪些物料？",
      multi: true,
      options: ["主视觉海报", "门头横幅", "菜单", "社媒宣传图"],
      input: "其他物料…",
    },
    { text: "视觉风格走哪个方向？", options: ["山野自然", "复古手作", "现代都市"] },
    { text: "目前有哪些品牌素材？", options: ["有标志", "只有店名"] },
    { text: "日期和地址怎么写？", options: ["预留位置"], input: "现在提供…" },
  ];
  const replies = [
    [
      "先确认几个影响画面的细节。",
      ...clarifications.map((q) => "QUESTION|" + JSON.stringify(q)),
      "IMAGE|1:1|must never render",
    ].join("\n"),
    "先定标志，再做开业海报与社媒图。\nTITLE|山野开业季\nIMAGE|1:1|山形和杯沿组成松绿色标志\nIMAGE|4:3|沿用标志，海报标题为开业" +
      "，保持主色和文字一致".repeat(12) +
      "。不要出现地址。\nREFERENCE|1",
    "我会保留版式，单独改变配色。\nIMAGE|4:3|仅将深绿换成海军蓝，其他元素保持不变。",
  ];
  let plans = 0;
  const { p, click, read, saved } = await setup(
    t,
    async (route) => {
      const req = route.request(),
        path = new URL(req.url()).pathname;
      if (req.method() === "POST") {
        posts.push(req.postDataJSON());
        return route.fulfill({
          json: { id: path.endsWith("/chat") ? "pac-plan-" + plans++ : "pac-media-" + posts.length },
        });
      }
      if (path.endsWith("/art")) return route.fulfill({ json: caps });
      if (path.includes("pac-plan-"))
        return route.fulfill({
          json: { status: "completed", reply: replies[Number(path.split("-").at(-1))] },
        });
      if (path.endsWith("/image"))
        return route.fulfill({
          contentType: "image/webp",
          body: await readFile(
            path.includes("media-3") ? sample : new URL("../public/templates/juju.webp", import.meta.url),
          ),
        });
      return route.fulfill({
        json: { status: mediaReady ? "completed" : "pending", renderer: "router", model: "test-image" },
      });
    },
    true,
  );
  const prompt = p.locator("#prompt");
  await prompt.fill("帮山野咖啡做开业物料，先问我关键问题。");
  await prompt.press("Enter");
  const card = p.locator("#questions");
  await card.waitFor();
  assert.equal(await p.locator(".proposal").count(), 0);
  await p.locator("[data-q='0'] [data-answer='0']").click();
  await p.locator("[data-q='0'] [data-answer='0']").press("d");
  assert.equal(await p.locator("[data-q='0'] [data-answer='3']").getAttribute("aria-pressed"), "true");
  await scene(p, "questions");
  await p.setViewportSize({ width: 390, height: 844 });
  assert(await p.locator("#questions").evaluate((el) => el.scrollWidth === el.clientWidth));
  await p.emulateMedia({ colorScheme: "dark" });
  await p.locator('html[data-theme="dark"]').waitFor();
  await scene(p, "questions-small-dark");
  await p.emulateMedia({ colorScheme: "light" });
  await p.setViewportSize({ width: 1728, height: 960 });
  await click("submit-q");
  await p.locator("[data-q='1'] [data-answer='0']").click();
  await p.locator("[data-q='2'] [data-answer='1']").click();
  assert.equal(await card.locator(".counter").innerText(), "4 / 4");
  await p.locator("[data-q='3'] input").fill("1月6日，不写地址");
  await click("submit-q");
  const produce = p.locator("[data-act=produce]");
  await produce.first().waitFor();
  assert.equal(posts.length, 2);
  assert.match(posts[1].prompt, /主视觉海报、社媒宣传图/);
  assert.match(posts[1].prompt, /1月6日/);
  assert.equal(await p.locator("#thread-title").textContent(), "山野开业季");
  const detail = p.locator(".prompt-detail");
  assert.equal(await detail.locator("p").isVisible(), false);
  await detail.locator("summary").click();
  assert.match(await detail.locator("p").innerText(), /不要出现地址/);
  assert(await produce.nth(1).isDisabled());
  await p.locator(".share-first").click();
  assert(await detail.locator("p").isVisible());
  assert(await produce.nth(1).isEnabled());
  await p.locator(".share-first").click();
  assert(await produce.nth(1).isDisabled());
  await produce.first().click();
  await p.locator(".media-slot").waitFor();
  assert.equal(posts.length, 3);
  await scene(p, "rendering");
  mediaReady = true;
  await p.locator(".node.image").first().waitFor();
  await saved();
  assert.equal(posts.length, 3);
  assert.equal(await p.locator(".proposal-refs img").count(), 1);
  await produce.nth(1).click();
  await p.locator(".node.image").nth(1).waitFor();
  await saved();
  assert.equal(posts[3].references.length, 1);
  assert.equal(posts[3].tool, "router");
  const doc = await read();
  assert.equal(doc.nodes.length, 2);
  assert(doc.nodes[1].x >= doc.nodes[0].x + doc.nodes[0].w);
  await scene(p, "set");
  await p.locator('[data-act="continue-design"]').last().click();
  assert.match(await prompt.inputValue(), /三镜头视频分镜/);
  assert.equal(await p.locator(".inline-ref").count(), 1);
  assert.equal(posts.length, 4);
  await click("remove-ref");
  await prompt.fill("");
  await p.locator(".node.image").first().click();
  await p.locator(".inline-ref").waitFor();
  await prompt.fill("/logo");
  await p.locator("#suggestions .choice-row").first().waitFor();
  await scene(p, "slash-studio");
  await prompt.press("Escape");
  await prompt.fill("");
  await click("quick-edit", "#context");
  await p.locator("#inline-edit [data-act=hint]").last().click();
  await scene(p, "quick-edit");
  await click("cancel-edit");
  await click("remove-ref");
  await prompt.fill("@");
  await p.locator("#suggestions .choice-row").first().waitFor();
  await prompt.press("ArrowDown");
  await prompt.press("Enter");
  await p.locator(".inline-ref").waitFor();
  await prompt.fill("只改颜色，保留原版");
  await click("send");
  await produce.nth(2).waitFor();
  assert.equal(posts.length, 5);
  assert.equal(JSON.parse(posts[4].context).references.length, 1);
  assert(!("references" in posts[4]));
  assert.equal((await read()).nodes.length, 2);
  await produce.nth(2).click();
  await p.locator(".node.image").nth(2).waitFor();
  await saved();
  assert.deepEqual((await read()).nodes.slice(0, 2), doc.nodes);
  assert.equal(posts.length, 6);
  await p.reload();
  await p.locator(".node.image").nth(2).waitFor();
  assert.equal(posts.length, 6);
});

// Optional replay uses synthetic design briefs previously sent to the user's
// chosen text Agent. Browser tests never call a live media provider.
const fixture = process.env.PAC_ART_LIVE_FIXTURE
  ? JSON.parse(await readFile(process.env.PAC_ART_LIVE_FIXTURE, "utf8"))
  : {
      discover: "先选择参考。\nDISCOVER|蓝色 iOS 效率工具",
      directions:
        "|方向|特点|\n|---|---|\n|A|规则|\n|B|留白|\n|C|刻度|\n" +
        ["深海秩序", "静夜留白", "蓝色刻度"]
          .map(
            (s, i) =>
              "IMAGE|4:3|同一首页，" +
              s +
              "\nLABEL|" +
              (i + 1) +
              "|" +
              s +
              "\nOPTION|" +
              (i + 1) +
              "|" +
              (i === 1 ? "*" : "") +
              s +
              "的对比说明",
          )
          .join("\n"),
      boards: ["首页布局", "快速记录", "容错状态"]
        .map((s, i) => "IMAGE|4:3|" + s + "验证板\nLABEL|" + (i + 1) + "|" + s)
        .join("\n"),
      questions:
        'QUESTION|{"text":"色卡比例","options":["1:1","4:5","3:4","2:3","9:16"]}\nQUESTION|{"text":"色卡样式","options":["比例拼色","等分拼色","几何构图","圆角长条"]}',
      palette:
        'PALETTE|{"title":"溪岸茶室","ratio":"4:5","layout":"cards","colors":[["#18574F","深茶","主色"],["#FAF3DE","纸白","纸色"],["#C48736","琥珀","装饰"],["#D8D5C9","浅灰","分区"],["#292D29","墨色","正文"]]}',
      prototype:
        "SCREENSET|" +
        JSON.stringify({
          title: "岛时",
          accent: "#36BCFF",
          background: "#0A2245",
          pages: [
            { title: "首页", items: ["今日三件事", "时间轴"], links: [["＋ 快速记录", 2]] },
            {
              title: "快速记录",
              items: ["准备提案"],
              links: [
                ["保存", 3],
                ["返回", 1],
              ],
            },
            { title: "已保存", items: ["16:00"], links: [["返回今日", 4]] },
            { title: "首页", items: ["16:00 提案"], links: [["重置", 1]] },
          ],
        }),
      film: 'SHOT|[0,0.8,"轮廓","计时器"]\nSHOT|[0.8,1.6,"特写"]\nSHOT|[1.6,2.4,"落版"]\nMOTION|{"title":"TIK","form":"box","detail":"25:00","ratio":"16:9"}',
    };
async function replayDesign(t, replies) {
  const plans = [],
    renders = [];
  const fixtures = ["alpine", "bloom", "palm", "juju", "moon", "mori"];
  const ui = await setup(
    t,
    async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      if (path.endsWith("/art")) return route.fulfill({ json: caps });
      if (request.method() === "POST") {
        const chat = path.endsWith("/chat");
        const n = (chat ? plans : renders).push(request.postDataJSON()) - 1;
        return route.fulfill({ json: { id: (chat ? "pac-plan-" : "pac-media-") + n } });
      }
      if (path.includes("pac-plan-"))
        return route.fulfill({
          json: { status: "completed", reply: replies[Number(path.split("-").at(-1))] },
        });
      if (path.endsWith("/image")) {
        const index = Number(path.split("/").at(-2).split("-").at(-1));
        return route.fulfill({
          contentType: "image/webp",
          body: await readFile(new URL("../public/templates/" + fixtures[index] + ".webp", import.meta.url)),
        });
      }
      return route.fulfill({ json: { status: "completed", renderer: "router", model: "test-image" } });
    },
    true,
  );
  await ui.p.locator("[data-act=provider]").filter({ hasText: "Codex" }).waitFor();
  async function ask(text) {
    await ui.p.locator("#prompt").fill(text);
    await ui.click("send");
  }
  return { ...ui, plans, renders, ask };
}

test("direction choices keep references, compare alternatives and lead to a working prototype", async (t) => {
  const { p, click, saved, read, plans, renders, ask } = await replayDesign(t, [
    fixture.discover,
    fixture.directions,
    fixture.boards,
    fixture.lock ?? "视觉规范已锁定。",
    fixture.handoff ?? "开发交接文档。",
    fixture.prototype,
  ]);
  await ask("App 视觉方向，岛时，iOS 待办和时间轴。");
  const ref = p.locator("[data-inspo]");
  await ref.nth(2).waitFor();
  assert.equal(await ref.count(), 3);
  assert(await p.locator("[data-act=send-ref]").isDisabled());
  await ref.nth(2).click();
  assert.equal(await p.locator(".selected-count").innerText(), "1 个已选中");
  await scene(p, "ref-choose");
  await click("send-ref");
  const produce = p.locator("[data-act=produce]");
  await produce.nth(2).waitFor();
  const context = (i) => JSON.parse(plans[i].context);
  assert.equal(context(1).references.length, 1);
  assert.equal(context(1).designSkill.stage, "directions");
  assert.equal(await p.locator(".comparison").count(), 1);
  assert.equal(await p.locator("#questions [data-answer]").count(), 3);
  assert.equal(renders.length, 0);
  async function confirm(i) {
    await produce.nth(i).click();
    await p.locator(".node.image").nth(i).waitFor();
    await saved();
    assert.equal(renders.length, i + 1);
  }
  for (let i = 0; i < 3; i++) await confirm(i);
  assert.equal(await p.locator("#questions img").count(), 3);
  assert.deepEqual(renders[1].references, renders[0].references);
  await scene(p, "direction-results");
  const select = async (i, match) => {
    const option = p.locator('#questions [data-answer="' + i + '"]');
    await option.filter({ hasText: match }).waitFor();
    await option.click();
    await click("submit-q");
  };
  await select(1, /静夜留白/);
  await produce.nth(5).waitFor();
  assert.equal(context(2).designSkill.stage, "validate");
  assert.match(context(2).designSkill.selectedDirection, /静夜留白/);
  assert.equal(context(2).references[0].name, "静夜留白");
  for (let i = 3; i < 6; i++) await confirm(i);
  await p.locator("#questions").filter({ hasText: "确认并锁定" }).waitFor();
  const boards = (await read()).nodes;
  assert(boards[3].y >= Math.max(...boards.slice(0, 3).map((n) => n.y + n.h)));
  assert(boards.slice(3).every((n) => n.y === boards[3].y));
  await scene(p, "validation");
  await select(0, /锁定/);
  await select(2, /交接包/);
  await p.locator("#questions [data-answer='0']").filter({ hasText: "实现速查表" }).click();
  await select(2, /原型/);
  await p.locator(".prototype-card").waitFor();
  assert.match(context(5).decisions.direction, /静夜留白/);
  assert.match(context(5).decisions.brief, /待办和时间轴/);
  assert(context(5).decisions.approved);
  assert.match(plans[5].prompt, /实现速查表、可点击 HTML 原型/);
  assert.deepEqual(
    plans.slice(3).map((x) => JSON.parse(x.context).designSkill.stage),
    ["lock", "handoff", "prototype"],
  );
  await saved();
  const doc = await read();
  assert.equal(doc.nodes.filter((n) => n.kind === "frame" && n.prototypeOf).length, 4);
  assert.equal(renders.length, 6);
  await click("screen-play");
  await p.locator("#prototype-view").waitFor();
  assert(await p.locator("#prompt").isVisible());
  await click("proto-full");
  assert(!(await p.locator("#prompt").isVisible()));
  await p.keyboard.press("Escape");
  assert(await p.locator("#prompt").isVisible());
  await p.locator("[data-simulation='3']").click();
  await p.locator(".proto-empty").filter({ hasText: "加载失败" }).waitFor();
  await p.locator(".proto-phone [data-target='2']").click();
  assert.equal(await p.locator(".proto-sheet h2").innerText(), "快速记录");
  await scene(p, "prototype-entry");
  await p.locator(".sheet-veil").click({ position: { x: 30, y: 20 } });
  assert.equal(await p.locator(".proto-empty b").innerText(), "加载失败");
  await p.locator(".proto-phone [data-target='2']").click();
  await p.locator(".proto-sheet textarea").fill("准备午后评审");
  await p.locator(".proto-sheet [data-commit='0']").click();
  await p.locator(".proto-item").filter({ hasText: "准备午后评审" }).first().waitFor();
  assert.equal(await p.locator(".proto-phone h1").innerText(), "已保存");
  await p.locator("[data-reset]").click();
  await scene(p, "prototype");
  await p.locator(".proto-panel [data-conflict]").click();
  await p.locator(".proto-conflict").waitFor();
  await p.locator(".sheet-veil").click({ position: { x: 18, y: 19 } });
  await p.locator(".proto-panel [data-sheet]").click();
  await p.locator(".proto-sheet").waitFor();
  await p.locator("[data-reset]").click();
  assert(!(await p.locator(".proto-sheet").count()));
  await p.setViewportSize({ width: 390, height: 844 });
  assert(await p.locator("#prototype-view .dialog-body").evaluate((el) => el.scrollWidth === el.clientWidth));
  await scene(p, "prototype-small");
  const dl = p.waitForEvent("download");
  await click("proto-save");
  const html = await readFile(await (await dl).path(), "utf8");
  assert(!/<script/i.test(html));
  assert.match(html, /href="#page-2"/);
  const offline = await p.context().newPage();
  await offline.setContent(html);
  await offline.locator("#page-1 a").first().click();
  await offline.locator("#page-2").waitFor();
  await offline.close();
  await click("close", "#prototype-view");
  await p.setViewportSize({ width: 1728, height: 960 });
  await p.reload();
  await p.locator(".prototype-card").waitFor();
  assert.equal((await read()).nodes.length, doc.nodes.length);
  assert.equal(plans.length, 6);
});

test("palette questions yield editable exact colors, CSS export and no render request", async (t) => {
  const { p, click, read, saved, plans, renders, ask } = await replayDesign(t, [
    fixture.questions,
    fixture.palette,
  ]);
  await ask("为溪岸茶室做配色方案生成器，保留指定颜色，先问比例。");
  await p.locator("[data-q='0'] [data-answer='4']").waitFor();
  assert.equal(await p.locator("[data-q='1'] [data-answer]").count(), 4);
  await p.locator("[data-q='0'] [data-answer]").filter({ hasText: "4:5" }).click();
  await p.locator("[data-q='1'] [data-answer='3']").click();
  await click("submit-q");
  await p.locator(".palette-card").waitFor();
  await saved();
  assert.equal(await p.locator("[data-act=swatch-copy]").count(), 5);
  const doc = await read();
  assert.equal(doc.nodes.filter((n) => n.kind === "rect").length, 5);
  assert(doc.nodes.some((n) => n.kind === "rect" && n.color === "#18574F" && n.radius > 0));
  assert.equal(doc.nodes[0].w / doc.nodes[0].h, 0.8);
  assert.equal(renders.length, 0);
  assert.equal(plans.length, 2);
  await scene(p, "palette");
  await p.evaluate(() =>
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async (text) => {
          window.copiedCSS = text;
        },
      },
    }),
  );
  await click("swatch-css");
  assert.match(await p.evaluate(() => window.copiedCSS), /--color-01: #18574F/);
  await click("swatch-save");
  await p.locator("#modal[open]").waitFor();
  await click("close", "#modal");
  await p.reload();
  await p.locator(".palette-card").waitFor();
  assert.deepEqual((await read()).nodes, doc.nodes);
});

test("code film records locally, trims a copy and prepares a retake without submitting", async (t) => {
  const { p, click, plans, renders, ask, saved, read } = await replayDesign(t, [fixture.film]);
  await ask("3D 产品展示，用代码制作 TIK 的无声预演。");
  await p.locator(".shot-line").nth(2).waitFor();
  assert.equal(JSON.parse(plans[0].context).designSkill.film, "product-3d");
  await click("film-play");
  await p.locator(".motion-screen").waitFor();
  await p.locator("[data-shot='1']").click();
  assert.equal(await p.locator("[data-shot='1']").getAttribute("aria-pressed"), "true");
  await scene(p, "film-record");
  await p.locator("[data-shot='2']").click();
  await scene(p, "film-end");
  await click("movie-add");
  await p
    .locator(".node.video")
    .waitFor({ timeout: 20000 })
    .catch(async (err) => {
      throw Error(
        err.message +
          " " +
          (await p.locator(".record-status").textContent()) +
          " " +
          (await p.locator("#toast").textContent()),
      );
    });
  await saved();
  const initial = (await read()).nodes[0];
  assert.match(initial.asset, /\.(mp4|webm)$/);
  await click("clip-edit", "#context");
  await p.locator(".clip-strip").waitFor();
  await p.locator("[aria-label='入点秒数']").fill("0.2");
  await p.locator("[aria-label='出点秒数']").fill("1.1");
  await p.locator("[aria-label='出点秒数']").press("Tab");
  await click("clip-next");
  await p.waitForFunction(() => !document.querySelector(".clip-surface video").seeking);
  await scene(p, "film-trim");
  await click("clip-snap");
  await p.locator(".node.image").waitFor({ state: "attached" });
  await click("clip-copy");
  await p
    .locator(".node.video")
    .nth(1)
    .waitFor()
    .catch(async (err) => {
      throw Error(err.message + " " + (await p.locator(".record-status").textContent()));
    });
  await saved();
  const doc = await read();
  assert.deepEqual(doc.nodes[0], initial);
  assert.notEqual(doc.nodes[2].asset, initial.asset);
  await click("clip-remake", "#context");
  await click("clip-redo");
  await p.locator("#modal").waitFor({ state: "hidden" });
  await p.locator(".attachment img").first().waitFor();
  assert.equal(plans.length, 1);
  assert.equal(renders.length, 0);
  await p.reload();
  await p.locator(".node.video").nth(1).waitFor();
  await p
    .locator(".node.video video")
    .nth(1)
    .evaluate(async (v) => {
      v.muted = true;
      await v.play();
    });
  await p.waitForFunction(() => document.querySelectorAll(".node.video video")[1].currentTime > 0.05);
  assert.equal((await read()).nodes.length, 3);
});

test("motion brief sorts first and last frame roles and preserves them across follow-up", async (t) => {
  const { p, plans, renders, click, read, saved } = await replayDesign(t, [
    'QUESTION|{"text":"运动节奏？","options":["慢速","快速"]}',
    "VIDEO|16:9|安静的移动镜头",
  ]);
  await p.locator("[data-act=page][data-id=skills]").click();
  await p.locator("[data-act=recipe][data-id=motion]").first().click();
  await p.locator("[data-variant='1']").click();
  const start = p.locator(".skill-brief [type=submit]");
  assert(await start.isDisabled());
  await p.locator("[data-slot='0'] input").setInputFiles(sample);
  await p.locator("[data-slot='0'] img").waitFor();
  await p
    .locator("[data-slot='1'] input")
    .setInputFiles(fileURLToPath(new URL("../public/templates/juju.webp", import.meta.url)));
  await p.locator("[data-slot='1'] img").waitFor();
  await scene(p, "motion-fields");
  await start.click();
  await p.locator("[data-q='0'] [data-answer='0']").click();
  await click("submit-q");
  await p.locator(".proposal").waitFor();
  await saved();
  const messages = (await read()).messages;
  assert.deepEqual(messages[1].job.roles, ["start", "end"]);
  assert.deepEqual(messages[3].job.roles, ["start", "end"]);
  assert.deepEqual(messages[3].refs, messages[1].refs);
  assert.match(JSON.parse(plans[0].context).references[0].name, /首帧/);
  assert.equal(await p.locator(".proposal-refs img").count(), 2);
  assert.equal(renders.length, 0);
});

test("restaurant web prototype supports more than eight connected pages, review, canvas and offline navigation", async (t) => {
  const web =
    fixture.web ??
    "SCREENSET|" +
      JSON.stringify({
        title: "立夏食堂",
        accent: "#18574F",
        background: "#FAF3DE",
        pages: Array.from({ length: 11 }, (_, i) => ({
          title: ["立夏食堂", "番茄面", "购物车", "模拟下单回执"][i] || "页面 " + (i + 1),
          items: ["番茄面 ¥18", "已售罄"],
          links: [
            ["继续", ((i + 1) % 11) + 1],
            ["返回菜单", 1],
          ],
        })),
      });
  const { p, ask, plans, renders, click, saved, read } = await replayDesign(t, [web]);
  await ask("为立夏食堂制作餐厅点餐系统前端设计，可点击 HTML 原型。");
  await p.locator(".prototype-card").waitFor();
  await saved();
  assert.equal(JSON.parse(plans[0].context).designSkill.viewport, "web");
  const doc = await read();
  assert.equal(doc.nodes.filter((n) => n.kind === "frame").length, 11);
  await p
    .locator(".node.frame")
    .first()
    .click({ position: { x: 6, y: 6 } });
  await click("prototype-preview", "#context");
  await p.locator('#prototype-view[data-panel="web-prototype"]').waitFor();
  const panel = p.locator(".proto-phone");
  assert(await panel.evaluate((el) => el.clientWidth > 600));
  await scene(p, "web-order");
  for (const page of [2, 3, 4])
    await panel
      .locator('[data-target="' + page + '"]')
      .first()
      .click();
  assert.equal(await panel.locator("h1").innerText(), "模拟下单回执");
  await p.locator("[data-simulation='3']").click();
  await p.locator("[data-retry]").click();
  assert.equal(await panel.locator("h1").innerText(), "模拟下单回执");
  await p.locator("[data-page='10']").click();
  assert.match(await p.locator(".screen-index").innerText(), /^11 \/ 11/);
  const download = p.waitForEvent("download");
  await click("proto-save");
  const html = await readFile(await (await download).path(), "utf8");
  const offline = await p.context().newPage();
  await offline.setContent(html);
  await offline.locator("#page-1 a[href='#page-2']").first().click();
  await offline.locator("#page-2").waitFor();
  await offline.close();
  await click("close", "#prototype-view");
  assert.equal(plans.length, 1);
  assert.equal(renders.length, 0);
});

test("Skill Creator asks about the workflow, previews and saves a private skill only on request", async (t) => {
  const questions =
    fixture.maker ??
    [
      'QUESTION|{"text":"要哪些内容？","multi":true,"options":["主标题","提炼简介","信息区","版式建议"]}',
      'QUESTION|{"text":"缺失如何处理？","options":["先问","标记"]}',
      'QUESTION|{"text":"固定风格？","multi":true,"options":["美术馆展签","自由变化"]}',
    ].join("\n");
  const draft =
    fixture.skill ??
    'SKILLFILE|{"title":"纸窗展签","description":"展签及海报建议","prompt":"缺少日期和地址时先追问，不虚构。","example":"摄影小展，四月开放。"}';
  const { p, plans, renders, click } = await replayDesign(t, [questions, draft]);
  const library = () => p.evaluate(async () => (await (await fetch("api/library")).json()).items);
  await p.locator("[data-act=page][data-id=skills]").click();
  await click("skill-filter");
  await p.getByRole("button", { name: "精选技能" }).click();
  assert.equal(await p.locator(".skill-tile").count(), 66);
  await p.locator('[data-group="品牌"]').click();
  await p.locator(".skill-search input").fill("品牌识别");
  await p.locator("[data-act=recipe][data-id=identity]").first().waitFor();
  await click("create-skill");
  await p.locator(".create-personal").waitFor();
  await scene(p, "creator-welcome");
  assert.match(await p.locator(".skill-token").innerText(), /Skill Creator/);
  await p.locator("#prompt").fill("整理一个展览海报文案和版式建议技能，叫纸窗展签。");
  await click("send");
  await p.locator("#questions").waitFor();
  assert.equal(await p.locator("#questions [data-q]").count(), 3);
  for (let i = 0; i < 4; i++) await p.locator("[data-q='0'] [data-answer='" + i + "']").click();
  await click("submit-q");
  await p.locator("[data-q='1'] [data-answer='0']").click();
  await p.locator("[data-q='2'] [data-answer='0']").click();
  await click("submit-q");
  await p.locator(".draft-card").waitFor();
  assert(JSON.parse(plans[1].context).designSkill.createSkill);
  assert.equal((await library()).length, 0);
  await scene(p, "creator-review");
  await click("draft-defer");
  assert.equal((await library()).length, 0);
  await click("draft-save");
  assert.equal(await p.locator(".item-form [name=title]").inputValue(), "纸窗展签");
  await click("save-item", "#modal");
  await p.locator("#modal").waitFor({ state: "hidden" });
  const saved = await library();
  assert.equal(saved.length, 1);
  assert.equal(saved[0].kind, "chat");
  await click("draft-example");
  await p.waitForFunction(() => document.querySelector("#prompt")?.value.includes("日期"));
  assert.equal(plans.length, 2);
  assert.equal(renders.length, 0);
});

test("inspiration supports local files, a removable selection and skipping without references", async (t) => {
  const { p, ask, plans, renders, click } = await replayDesign(t, [fixture.discover, fixture.directions]);
  await ask("App 视觉方向，想先选参考。");
  await p.locator("[data-inspo]").nth(2).waitFor();
  await p.locator(".inspo-sources input").setInputFiles(sample);
  await p.locator(".inspo-picks img").waitFor();
  await p.locator("[data-source=suggested]").click();
  await p.locator("[data-inspo='2']").click();
  assert.equal(await p.locator(".inspo-picks button").count(), 2);
  await p.locator("[data-drop='0']").click();
  await p.setViewportSize({ width: 390, height: 844 });
  assert(await p.locator("#modal .dialog-body").evaluate((el) => el.scrollWidth === el.clientWidth));
  await scene(p, "inspo-small");
  await click("skip-ref");
  await p.locator(".proposal").first().waitFor();
  assert.equal(JSON.parse(plans[1].context).references.length, 0);
  assert.equal(renders.length, 0);
});

test("prototype revisions retain page context, exclude unsaved test data and compare versions in split view", async (t) => {
  const newPage = fixture.revision ?? fixture.prototype.replaceAll("已保存", "记录成功");
  const { p, click, saved, read, plans, renders, ask } = await replayDesign(t, [fixture.prototype, newPage]);
  await ask("App 核心页面，帮我做岛时可点击 HTML 原型。");
  await p.locator(".prototype-card").waitFor();
  await saved();
  await click("screen-play");
  const pane = p.locator("#prototype-view");
  await pane.locator("[data-target='2']").click();
  await pane.locator("textarea").fill("不发送的演示内容");
  await pane.locator("[data-commit='0']").click();
  await pane.locator(".proto-item").filter({ hasText: "不发送的演示内容" }).first().waitFor();
  await click("proto-edit");
  const prompt = p.locator("#prompt");
  assert.match(await prompt.inputValue(), /第 3 页/);
  await prompt.press("End");
  await prompt.pressSequentially("标题改为记录成功。");
  await click("send");
  await pane.locator(".proto-main h1").filter({ hasText: "记录成功" }).waitFor();
  await saved();
  assert.equal(plans.length, 2);
  assert.equal(renders.length, 0);
  assert(!JSON.stringify(plans[1]).includes("不发送的演示内容"));
  const { revision } = JSON.parse(plans[1].context).designSkill;
  assert.equal(revision.page, 3);
  assert.equal(revision.pages.length, 4);
  assert.equal((await read()).nodes.filter((n) => n.kind === "frame").length, 8);
  await pane.locator("select").selectOption("0");
  assert.equal(await pane.locator("h1").innerText(), "已保存");
  await pane.locator("select").selectOption("1");
  assert.equal(await pane.locator("h1").innerText(), "记录成功");
  await scene(p, "prototype-revision");
  await click("close", "#prototype-view");
});

test("extended skills filter by channel and only approved source rows are added to the request", async (t) => {
  const { p, click, plans, renders } = await replayDesign(t, ["已按选中的记录完成分析。"]);
  await p.locator("[data-act=page][data-id=skills]").click();
  await p.locator(".skill-tile").first().waitFor();
  await click("skill-filter");
  await p.locator("#menu button").filter({ hasText: "精选技能" }).click();
  assert.equal(await p.locator(".skill-tile").count(), 66);
  await click("skill-filter");
  await p.locator("#menu button").filter({ hasText: "扩展技能" }).click();
  assert((await p.locator(".skill-tile").count()) >= 67);
  await p.locator('[data-group="视频创作"]').click();
  await p.locator(".skill-search input").fill("全球AIGC视频制作研究");
  await p.locator('[data-id="film-study"][data-act=recipe]').waitFor();
  await p.locator(".skill-search input").fill("创意与投放数据复盘迭代");
  await p.locator('[data-id="review"][data-act=recipe]').click();
  const description = p.locator("[name=brief]");
  const start = p.locator(".skill-brief button[type=submit]");
  await description.fill("根据点击数据给出建议。");
  await p.locator(".brief-source input[type=file]").setInputFiles({
    name: "brief.csv",
    mimeType: "text/csv",
    buffer: Buffer.from('广告,展示,点击\n第一版,100,2\n"第二版,横幅",200,8\n不要发送此行,300,12'),
  });
  const fields = p.locator(".brief-source input[type=number]");
  await fields.last().fill("2");
  assert(await start.isDisabled());
  assert.equal(plans.length, 0);
  await scene(p, "data-import");
  await p.locator(".brief-source button").filter({ hasText: "插入描述" }).click();
  assert.match(await description.inputValue(), /广告\t展示\t点击/);
  assert.doesNotMatch(await description.inputValue(), /不要发送此行/);
  assert.equal(plans.length, 0);
  await start.click();
  await p.locator(".assistant-message").filter({ hasText: "选中的记录" }).first().waitFor();
  assert.equal(plans.length, 1);
  assert.equal(renders.length, 0);
  assert.match(plans[0].prompt, /第二版,横幅\t200\t8/);
  assert(!JSON.stringify(plans[0]).includes("不要发送此行"));
});

test("ad review checks input, asks for the format, shows the dashboard on canvas and exports safe offline HTML", async (t) => {
  const { p, click, plans, renders, saved, read } = await replayDesign(t, [
    fixture.reportQuestion ??
      '数据已核对。\nQUESTION|{"text":"交付形式","options":["画布可视化 HTML 看板","详细报告和一分钟复盘","两者都要"]}',
    fixture.report ?? "A 的每单成本较低。",
    fixture.experiment ?? "只改「杯口B」点击后的落地页首屏，保持其余变量不变。",
  ]);
  await p.locator("[data-act=page][data-id=skills]").click();
  await p.locator('[data-id="review"][data-act=recipe]').click();
  assert.equal(await p.locator(".brief-slot input[type=file]").count(), 2);
  await p
    .locator("[name=brief]")
    .fill(
      "虚构茶饮品牌溪岸，同一人群同一版位，投放目标是下单。只用这份模拟数据，比较 A、B 的点击率、点击到下单转化率、每单成本，判断下一轮只改哪一个变量。希望得到可查看的复盘和下一步选择，不生成新广告。",
    );
  await p.locator(".brief-source input[type=file]").setInputFiles({
    name: "demo.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(
      "日期,素材,曝光,点击,下单,花费(元)\n2026-12-01,河岸A,12000,360,24,288\n2026-12-01,杯口B,10000,500,15,300\n2026-12-02,河岸A,13000,390,26,312\n2026-12-02,杯口B,12000,600,18,360\n2026-12-03,河岸A,10000,300,20,240\n2026-12-03,杯口B,14000,700,21,420\n",
    ),
  });
  await p.locator(".brief-source button").filter({ hasText: "插入描述" }).click();
  await p.locator(".skill-brief button[type=submit]").click();
  await p.locator("#questions [data-answer='0']").first().click();
  assert.equal(await p.locator(".review-card").count(), 0);
  await click("submit-q");
  await p.locator(".review-card").waitFor();
  await saved();
  assert.equal(plans.length, 2);
  assert.equal(renders.length, 0);
  for (const plan of plans) assert.equal(JSON.parse(plan.context).designSkill.metrics.count, 6);
  const metrics = JSON.parse(plans[1].context).designSkill.metrics;
  assert.deepEqual(
    metrics.rows.map((r) => r.cpa),
    [12, 20],
  );
  const doc = await read();
  assert.equal(doc.nodes.filter((n) => n.reportOf && n.kind === "frame").length, 1);
  assert(
    await p
      .locator(".node.frame")
      .first()
      .evaluate((el) => {
        const frame = el.getBoundingClientRect(),
          view = el.closest("#viewport").getBoundingClientRect();
        return (
          frame.x >= view.x &&
          frame.right <= view.right &&
          frame.top >= view.top &&
          frame.bottom <= view.bottom
        );
      }),
  );
  await scene(p, "review-board");
  await click("review-open");
  const panel = p.locator(".pac-review");
  assert.equal(await panel.locator(".series section").count(), 4);
  const tops = await panel
    .locator(".series section")
    .evaluateAll((els) => els.map((el) => el.getBoundingClientRect().top));
  assert.equal(tops[0], tops[1]);
  assert(tops[2] > tops[0]);
  assert.equal(tops[2], tops[3]);
  assert.equal(await panel.locator(".funnels section").count(), 2);
  assert.match(await panel.locator(".series").innerText(), /83\.3 单/);
  assert.match(await panel.locator(".funnels").innerText(), /0\.20%/);
  assert.equal(await panel.locator(".daily svg circle").count(), 12);
  assert.match(await panel.locator(".kpis").innerText(), /71,000/);
  assert.match(await panel.locator(".series").innerText(), /6\.67%/);
  assert.match(await panel.locator(".series").innerText(), /¥12\.00/);
  assert(await panel.locator(".kpis b").evaluateAll((items) => items.every((el) => el.clientHeight < 48)));
  await scene(p, "review-dashboard");
  await panel.locator(".daily").scrollIntoViewIfNeeded();
  await scene(p, "review-trend");
  const download = p.waitForEvent("download");
  await click("proto-save");
  const html = await readFile(await (await download).path(), "utf8");
  assert(!/<script/i.test(html));
  const off = await p.context().newPage();
  await off.setContent(html);
  assert.equal(await off.locator(".series section").count(), 4);
  await off.locator(".daily summary").click();
  assert.equal(await off.locator(".daily tbody tr").count(), 3);
  await off.locator("summary").filter({ hasText: "逐项数据" }).click();
  assert(!(await off.locator(".pac-review>details .comparison").first().isVisible()));
  await off.close();
  await click("close", "#prototype-view");
  await p
    .locator(".node.frame")
    .first()
    .click({ position: { x: 6, y: 6 } });
  await click("report-preview", "#context");
  await panel.waitFor();
  await click("close", "#prototype-view");
  assert.equal(plans.length, 2);
  const choice = p.locator("#questions [data-answer='0']").first();
  assert.match(await choice.innerText(), /杯口B/);
  await choice.click();
  await click("submit-q");
  await p
    .getByText(/落地页首屏/)
    .last()
    .waitFor();
  await p.waitForFunction(() => document.querySelector("#questions").hidden);
  await saved();
  assert.equal(plans.length, 3);
  const record = JSON.parse(plans[2].context).designSkill;
  assert.equal(record.metrics.count, 6);
  assert.equal(record.stage, "lock");
  assert.match(record.format, /只记录/);
  assert.equal(renders.length, 0);
  assert.equal(await p.locator(".review-card").count(), 1);
  assert.equal((await read()).nodes.filter((n) => n.reportOf && n.kind === "frame").length, 1);
  assert.equal(await p.locator("[data-act=deliver-doc]").count(), 0);
  await scene(p, "review-experiment");
});

const menuItem = (p, name) => p.locator("#menu").getByRole("button", { name, exact: true });
const goTo = (p, id) => p.locator('.sidebar nav [data-id="' + id + '"]').click();
const returnHome = async (p, click) => {
  await click("project-menu");
  await menuItem(p, "返回首页").click();
  await p.locator(".welcome").waitFor();
};

test("desktop home suggestions, view filters, soft deletion and restoration survive a fresh project", async (t) => {
  const { p, click, saved } = await setup(t);
  await p.setViewportSize({ width: 1728, height: 906 });
  await capture(p, "desktop-home");
  for (const [selector, expected] of [
    [".sidebar", 240],
    ["#compose", 760],
    [".shortcuts", 1376],
  ]) {
    const box = await p.locator(selector).boundingBox();
    assert.equal(Math.round(box.width), expected);
  }
  assert.equal(Math.round((await p.locator(".tool-picture").first().boundingBox()).y), 478);
  for (const name of ["电商", "社交媒体", "品牌", "创意", "网站", "视频创作"]) {
    await p.locator(".ideas").getByRole("button", { name, exact: true }).click();
    assert.equal(await p.locator(".idea-sample").count(), 3);
    await p.keyboard.press("Escape");
  }
  await p.locator('.ideas [data-index="3"]').click();
  await capture(p, "desktop-ideas");
  await p.locator(".idea-sample").first().click();
  await p.locator(".skill-token").waitFor();
  assert.match(await p.locator("#prompt").inputValue(), /品牌/);
  await click("collapse", ".sidebar");
  await p.locator(".expand").waitFor();
  await click("collapse");
  await click("new");
  await saved();
  await capture(p, "desktop-workspace");
  await returnHome(p, click);
  await goTo(p, "projects");
  await capture(p, "desktop-projects");
  await click("project-more", "#project-list");
  await menuItem(p, "添加星标").click();
  await p.locator("#project-list article[data-id] .cover svg").waitFor();
  await click("filter", ".project-options");
  assert.equal(await p.locator(".create-project").count(), 0);
  await p.getByRole("searchbox").fill("不匹配的搜索词");
  await p.getByText("没有匹配的项目").waitFor();
  await p.getByRole("searchbox").fill("");
  await click("project-view");
  await p.locator(".project-grid.rows").waitFor();
  await click("project-more", "#project-list");
  await menuItem(p, "移到回收站").click();
  await p.getByText("还没有星标项目").waitFor();
  await p.getByRole("button", { name: "回收站" }).click();
  await click("project-more", "#project-list");
  await menuItem(p, "恢复项目").click();
  await p.getByText("回收站为空").waitFor();
  await p.getByRole("button", { name: "返回项目" }).click();
  await p.locator("#project-list article[data-id] .cover").click();
  await saved();
});

test("desktop page tabs keep independent drawings, comment threads, drafts, saved view and undo", async (t) => {
  const { p, click, saved, read } = await setup(t);
  await p.setViewportSize({ width: 1728, height: 906 });
  await click("new");
  await saved();
  await p.locator("#files").setInputFiles(sample);
  await p.locator(".node.image").waitFor();
  await p.getByRole("button", { name: "新建标签页" }).click();
  await p.getByRole("tab", { name: "页面 2" }).dblclick();
  const input = p.getByRole("textbox", { name: "页面名称" });
  await input.fill("海报");
  await input.press("Enter");
  assert.equal(await p.locator(".node").count(), 0);
  await click("comments");
  await p.mouse.click(780, 280);
  const comment = p.getByRole("textbox", { name: "评论内容" });
  await comment.fill("版面再宽一些");
  await comment.press("Enter");
  await comment.fill("保留留白");
  await comment.press("Enter");
  await saved();
  await capture(p, "desktop-comments");
  const doc = await read();
  assert.equal(doc.pages[1].comments[0].posts.length, 2);
  assert.equal(doc.pages[0].nodes.length, 1);
  await p.getByRole("button", { name: "标记为已解决" }).click();
  await p.getByRole("tab", { name: "页面 1" }).click();
  await p.locator(".node.image").waitFor();
  await p.getByRole("tab", { name: "海报" }).click();
  await saved();
  await p.reload();
  await p.getByRole("tab", { name: "海报", selected: true }).waitFor();
  assert.equal((await read()).pages[1].comments[0].resolved, true);
  await p.getByRole("tab", { name: "页面 1" }).click({ button: "right" });
  await p.locator("#menu button").filter({ hasText: "复制页面" }).click();
  await p.getByRole("tab", { name: /副本/ }).waitFor();
  await saved();
  assert.notEqual((await read()).nodes[0].id, doc.pages[0].nodes[0].id);
  await p.locator("#prompt").fill("保留对话草稿");
  await click("image", ".rail");
  await p.locator("#dock textarea").fill("临时画面");
  await click("generation-options");
  await capture(p, "desktop-image-options");
  await p.getByRole("button", { name: "16:9(2K)", exact: true }).click();
  assert.equal(await p.locator(".frame-size").innerText(), "2048 × 1152");
  await click("close-dock");
  assert.equal(await p.locator("#prompt").inputValue(), "保留对话草稿");
  await p.locator(".node.image").first().click();
  await p.keyboard.press("Delete");
  await saved();
  assert.equal((await read()).nodes.length, 0);
  await click("undo");
  await saved();
  assert.equal((await read()).nodes.length, 1);
});

test("desktop local photo tools create new assets, preserve the original, support undo and restore on reload", async (t) => {
  const { p, click, saved, read } = await setup(t);
  await p.setViewportSize({ width: 1440, height: 900 });
  for (const key of ["mockup", "clarify", "cutout"]) {
    await p.locator('.shortcuts [data-id="' + key + '"]').click();
    await p.locator(".tool-drop input").setInputFiles(sample);
    await p.locator(".image-tool-stage canvas").waitFor();
    const target = p.locator(".image-tool-stage canvas");
    if (key === "mockup") {
      await p.locator('[name="scene"]').selectOption("2");
      await p.locator('[name="scale"]').fill("75");
    }
    if (key === "cutout") {
      await p.locator('[data-image-action="recover"]').click();
      await target.click();
      await p.locator('[data-image-action="back"]').click();
    }
    await capture(p, "desktop-" + key);
    await p.locator('[data-image-action="apply"]').click();
    await p.locator("#modal").waitFor({ state: "hidden" });
    await saved();
    const { nodes } = await read();
    assert.equal(nodes.length, 2, key);
    assert.notEqual(nodes[0].asset, nodes[1].asset);
    if (key === "clarify") assert.equal(nodes[1].w, nodes[0].w * 2);
    if (key === "mockup") assert.equal(nodes[1].w, nodes[1].h);
    await click("undo");
    await saved();
    assert.equal((await read()).nodes.length, 1);
    await click("redo");
    await saved();
    await p.reload();
    await p.locator(".node.image").nth(1).waitFor();
    assert.equal((await read()).nodes[1].asset, nodes[1].asset);
    await returnHome(p, click);
  }
});

test("desktop generation separates local output preferences, confirms the count, and stops after a rejected submission", async (t) => {
  const posts = [];
  const { p, click, saved, read } = await setup(t, async (r) => {
    const path = new URL(r.request().url()).pathname;
    if (path.endsWith("/art")) return r.fulfill({ json: caps });
    if (r.request().method() === "POST") {
      posts.push(r.request().postDataJSON());
      if (posts.length === 2) return r.fulfill({ status: 429, json: { message: "生成队列已满" } });
      return r.fulfill({ json: { id: "pac-media-new" + posts.length } });
    }
    if (path.endsWith("/image"))
      return r.fulfill({ contentType: "image/webp", body: await readFile(sample) });
    return r.fulfill({ json: { status: "completed", renderer: "codex" } });
  });
  await p.setViewportSize({ width: 1728, height: 906 });
  await click("new");
  await saved();
  await p.locator("#prompt").fill("保留在对话中的草稿");
  await click("image", ".rail");
  await click("generation-options");
  await p.locator('[data-output-quality="中"]').click();
  await capture(p, "desktop-output-panel");
  await p.getByRole("button", { name: "3:2", exact: true }).click();
  assert.equal(await p.locator(".frame-size").innerText(), "1536 × 1024");
  await click("generation-options");
  const w = p.getByLabel("输出宽度"),
    h = p.getByLabel("输出高度");
  await p.getByLabel("锁定宽高比").click();
  await w.fill("480");
  assert.equal(await h.inputValue(), "320");
  await w.press("Enter");
  await click("generation-count");
  await menuItem(p, "3 张").click();
  await p.locator("#prompt").fill("三张海报");
  await click("send", "#dock");
  await click("cancel", "#modal");
  assert.equal(posts.length, 0);
  await click("send", "#dock");
  await click("ok", "#modal");
  await p.getByText("生成队列已满", { exact: false }).first().waitFor();
  await p.locator(".node.image").waitFor();
  await saved();
  assert.equal(posts.length, 2);
  assert.equal(posts[0].ratio, "4:3");
  assert(!("output" in posts[0]));
  const doc = await read();
  assert.equal(doc.nodes[0].w, 480);
  assert.equal(doc.nodes[0].h, 320);
  assert.equal(await p.locator("#prompt").inputValue(), "保留在对话中的草稿");
  await p.reload();
  await p.locator(".node.image").waitFor();
  assert.equal(posts.length, 2);
});

test("desktop navigation restores routes, visible page and separate generator drafts", async (t) => {
  const { p, click, saved } = await setup(t);
  await click("more-tools");
  await p.locator("#menu.utilities-popup").waitFor();
  await click("more-tools");
  await p.locator("#menu").waitFor({ state: "hidden" });
  await goTo(p, "skills");
  await p.locator("#skill-browser").waitFor();
  await p.reload();
  await p.locator("#skill-browser").waitFor();
  await goTo(p, "projects");
  await p.locator(".create-project").waitFor();
  await p.goBack();
  await p.locator("#skill-browser").waitFor();
  await p.goForward();
  await p.locator(".create-project").waitFor();
  await click("new", ".sidebar");
  await saved();
  await p.getByRole("button", { name: "新建标签页" }).click();
  await saved();
  const newPage = p.url();
  assert(new URL(newPage).searchParams.get("art_page"));
  await p.locator("#prompt").fill("原始对话");
  await click("image", ".rail");
  await p.locator("#dock textarea").fill("图像草稿");
  await click("image", ".rail");
  assert.equal(await p.locator("#dock textarea").inputValue(), "图像草稿");
  await click("generators", ".rail");
  await p.locator("#menu button").filter({ hasText: "视频生成" }).click();
  await p.locator("#dock textarea").fill("视频草稿");
  await p.locator("#dock textarea").press("Escape");
  assert.equal(await p.locator("#chat textarea").inputValue(), "原始对话");
  await click("image", ".rail");
  assert.equal(await p.locator("#dock textarea").inputValue(), "图像草稿");
  await click("generators", ".rail");
  await p.locator("#menu button").filter({ hasText: "视频生成" }).click();
  assert.equal(await p.locator("#dock textarea").inputValue(), "视频草稿");
  await click("return-chat");
  await p.goBack();
  await p.locator("#project-list").waitFor();
  await p.goForward();
  await p.getByRole("tab", { name: "页面 2", selected: true }).waitFor();
  assert.equal(p.url(), newPage);
  await p.getByRole("tab", { name: "页面 1" }).click();
  await saved();
  await p.goto(newPage);
  await p.getByRole("tab", { name: "页面 2", selected: true }).waitFor();
});

test("desktop personal profile, preferences and scheduling retain changes and trial only prepares a draft", async (t) => {
  const { p, click, saved, read } = await setup(t);
  await p.setViewportSize({ width: 1728, height: 906 });
  await goTo(p, "profile");
  await p.locator(".profile-avatar").waitFor();
  await capture(p, "desktop-profile");
  await p.getByRole("button", { name: "编辑资料", exact: true }).click();
  await p.locator("#modal [name=nickname]").fill("设计师");
  await p.locator("#modal [name=bio]").fill("海报与插画");
  await p.locator("#modal [data-submit]").click();
  await p.getByText("海报与插画", { exact: true }).waitFor();
  await goTo(p, "arti");
  await p.locator(".arti-overview").waitFor();
  await capture(p, "desktop-arti");
  await p.locator("[data-arti=add]").first().click();
  await p.locator("#modal [name=note]").fill("主色使用海蓝色");
  await p.locator("#modal [data-submit]").click();
  await p.getByText("主色使用海蓝色").waitFor();
  const toggle = p.locator("[data-arti=toggle][data-key=memory]");
  const before = await toggle.getAttribute("aria-checked");
  await toggle.click();
  await p
    .locator('[data-arti=toggle][data-key=memory][aria-checked="' + (before === "false") + '"]')
    .waitFor();
  await p.reload();
  await p.getByText("主色使用海蓝色").waitFor();
  assert.notEqual(await toggle.getAttribute("aria-checked"), before);
  await p.locator(".art-account").getByText("设计师").waitFor();
  await goTo(p, "schedules");
  await p.locator(".schedule-intro").waitFor();
  await capture(p, "desktop-schedules");
  await p.locator("[data-schedule=new]").click();
  await p.locator("#modal [name=title]").fill("海报设计");
  await p.locator("#modal [name=prompt]").fill("一张海洋主题海报");
  await p.locator("#modal [name=clock]").fill("10:15");
  await capture(p, "desktop-schedule-edit");
  await p.locator("[data-schedule=save]").click();
  await p.locator(".schedule-rows").waitFor();
  await p.locator("[data-schedule=details]").click();
  await p.getByText("暂无运行记录").waitFor();
  await click("close", "#modal");
  const scheduleMenu = async (name) => {
    await p.locator("[data-schedule=more]").click();
    await menuItem(p, name).click();
  };
  await scheduleMenu("暂停");
  await p.getByText(/已暂停/).waitFor();
  await scheduleMenu("恢复排期");
  await p
    .locator(".schedule-rows")
    .getByText(/手动执行/)
    .waitFor();
  const download = p.waitForEvent("download");
  await scheduleMenu("导出日历");
  const contents = await readFile(await (await download).path(), "utf8");
  assert.match(contents, /RRULE:FREQ=DAILY/);
  await scheduleMenu("试运行");
  await p.locator("[data-schedule=confirm]").click();
  await saved();
  await p.locator("#chat textarea").waitFor();
  assert.equal(await p.locator("#prompt").inputValue(), "一张海洋主题海报");
  assert.equal((await read()).messages.length, 0);
});

test("desktop asset kits turn real uploads into project references, saved pins support Board navigation", async (t) => {
  const { p, click, saved, read } = await setup(t);
  await p.setViewportSize({ width: 1728, height: 906 });
  await goTo(p, "assets");
  for (const id of ["character", "product", "custom", "brand"]) {
    await p.locator('[data-category="' + id + '"]').click();
    await p.locator('[data-category="' + id + '"][aria-selected=true]').waitFor();
  }
  await p.locator("[data-kit=create]").first().click();
  await p.locator(".kit-name").waitFor();
  await capture(p, "desktop-assets");
  await p.locator(".kit-name").fill("雪山品牌");
  await p.getByLabel("设计指南").fill("使用清透的蓝色");
  const chooser = p.waitForEvent("filechooser");
  await p.locator("[data-kit=upload]").click();
  await (await chooser).setFiles(sample);
  await p.locator("[data-kit=preview]").first().waitFor();
  await goTo(p, "projects");
  await p.locator("#project-list").waitFor();
  await p.goBack();
  await p.locator(".kit-name").waitFor();
  assert.equal(await p.locator(".kit-name").inputValue(), "雪山品牌");
  assert.equal(await p.getByLabel("设计指南").inputValue(), "使用清透的蓝色");
  await p.locator("[data-kit=project]").click();
  await saved();
  await p.locator(".attachment img").first().waitFor();
  assert.equal((await read()).nodes.length, 1);
  await returnHome(p, click);
  const pin = p.locator("[data-discover=pinterest]");
  await pin.click();
  await p.locator(".discover-bar [data-add]").click();
  await p.locator(".discover-editor [name=link]").fill("https://www.pinterest.com/pin/12345/");
  await p.locator(".discover-editor [name=title]").fill("雪山光影");
  await p.locator(".discover-editor [name=folder]").fill("灵感参考");
  await p.locator(".discover-editor [name=attachment]").setInputFiles(sample);
  await p.locator(".discover-editor [type=submit]").click();
  await p.getByText("雪山光影").first().waitFor();
  await p.reload();
  await pin.click();
  await p.getByRole("button", { name: "Boards", exact: true }).click();
  await p.getByText("灵感参考").first().click();
  await p.getByText("雪山光影").first().waitFor();
  await p.getByText("雪山光影").first().scrollIntoViewIfNeeded();
  await capture(p, "desktop-pins");
});

test("desktop voice input requires confirmation, stays in the draft and aborts on navigation", async (t) => {
  const { p, click, saved, read } = await setup(t);
  // No device is ever opened. The API object emits deterministic recognition events.
  await p.evaluate(() => {
    window.recognizers = [];
    window.SpeechRecognition = class {
      start() {
        window.recognizers.push(this);
      }
      stop() {
        this.onend();
      }
      abort() {
        this.aborted = true;
        this.onend();
      }
    };
  });
  await click("new");
  await saved();
  const voice = p.locator("[data-act=voice]");
  await voice.click();
  await click("cancel", "#modal");
  assert.equal(await p.evaluate(() => window.recognizers.length), 0);
  const listen = async () => {
    await voice.click();
    await click("ok", "#modal");
    await p.locator('[data-act=voice][aria-pressed="true"]').waitFor();
  };
  await listen();
  await p.evaluate(() => window.recognizers.at(-1).onresult({ results: [[{ transcript: "一张蓝色海报" }]] }));
  await voice.click();
  assert.equal(await p.locator("#prompt").inputValue(), "一张蓝色海报");
  assert(await p.locator("[data-act=send]").isVisible());
  assert.equal((await read()).messages.length, 0);
  await p.locator("#prompt").fill("");
  await listen();
  await p.keyboard.press("Escape");
  assert.equal(await p.locator("#prompt").inputValue(), "");
  assert(await p.evaluate(() => window.recognizers.at(-1).aborted));
  await listen();
  await p.evaluate(() => window.recognizers.at(-1).onerror({ error: "not-allowed" }));
  await p.getByText(/没有麦克风权限/).waitFor();
  await listen();
  await returnHome(p, click);
  assert(await p.evaluate(() => window.recognizers.at(-1).aborted));
  await p.evaluate(() => window.recognizers.at(-1).onresult({ results: [[{ transcript: "延迟识别" }]] }));
  assert.equal(await p.locator("#prompt").inputValue(), "");
});

test("desktop utilities open all twelve editors, apply local edits, download files and stage ACO prompts", async (t) => {
  const { p, click, saved, read } = await setup(t);
  await p.setViewportSize({ width: 1440, height: 900 });
  const action = (key) => p.locator('[data-image-action="' + key + '"]').click();
  const modal = p.locator("#modal");
  const drag = async (target, sx = 0.35, sy = 0.3, ex = 0.49, ey = 0.48) => {
    const { x, y, width, height } = await target.boundingBox();
    await p.mouse.move(x + width * sx, y + height * sy);
    await p.mouse.down();
    await p.mouse.move(x + width * ex, y + height * ey, { steps: 5 });
    await p.mouse.up();
  };
  let sampleId;
  const ids = [
    "quick-edit",
    "crop",
    "adjust-color",
    "transform",
    "erase",
    "move",
    "split-layers",
    "vectorize",
    "gif",
    "outpaint",
    "angles",
    "replace-text",
  ];
  for (const key of ids) {
    await click("more-tools");
    assert.equal(await p.locator("#menu [data-act=source-tool]").count(), 12);
    if (key === "quick-edit") await capture(p, "desktop-more-tools");
    await p.locator('#menu [data-id="' + key + '"]').click();
    if (key === ids[0]) await p.locator(".tool-drop input").setInputFiles(sample);
    else await p.locator('.tool-assets [data-asset="' + sampleId + '"]').click();
    await saved();
    const before = await read();
    sampleId ??= before.nodes[0].asset;
    assert.equal(before.nodes.length, 1);
    if (key === "quick-edit") {
      await p.locator("#inline-edit").waitFor();
      await click("cancel-edit");
    } else if (key === "crop") {
      await p.locator(".crop-area").waitFor();
      await drag(p.locator(".crop-area"), 0.2, 0.2, 0.8, 0.8);
      await click("confirm", "#modal");
    } else {
      await p.locator("#modal[data-panel=image-tool][open]").waitFor();
      const target = p.locator(key === "angles" ? ".orbit-control" : ".image-tool-stage canvas").first();
      if (key === "adjust-color") {
        const image = () => target.evaluate((c) => c.toDataURL());
        const initial = await image();
        for (const [key, value] of [
          ["exposure", "0.4"],
          ["vibrance", "24"],
          ["vignette", "51"],
          ["brightness", "8"],
        ]) {
          const prior = await image();
          await p.locator('#modal [name="' + key + '"]').fill(value);
          assert(prior !== (await image()), key + " must affect preview pixels");
        }
        const edited = await image();
        await action("compare");
        assert(initial === (await image()));
        await action("compare");
        assert(edited === (await image()));
      }
      if (key === "transform") await action("right");
      if (["erase", "move"].includes(key)) {
        await action("rect");
        await drag(target);
        await action("preview");
        if (key === "move") await drag(target, 0.4, 0.4, 0.56, 0.5);
      }
      if (key === "outpaint") {
        const zoom = modal.locator("[name=zoom]");
        const x = modal.locator("[name=x]");
        await drag(target, 0.5, 0.5, 0.56, 0.54);
        assert(+(await x.inputValue()) > 50);
        await action("reset");
        assert.equal(await x.inputValue(), "50");
        // The sample is 603x428, fitted to 90% of a square preview.
        await drag(target, 0.95, 0.819, 0.81, 0.71);
        assert(+(await zoom.inputValue()) < 82);
        await target.press("ArrowRight");
        assert(+(await x.inputValue()) > 0);
      }
      if (key === "angles") {
        await action("subject");
        await modal.getByRole("button", { name: "侧面", exact: true }).click();
        const yaw = modal.locator("[name=yaw]");
        assert.equal(await yaw.inputValue(), "90");
        await drag(target, 0.5, 0.5, 0.65, 0.4);
        assert(+(await yaw.inputValue()) > 90);
        const last = await yaw.inputValue();
        await action("camera");
        assert.equal(await yaw.inputValue(), "45");
        await action("subject");
        assert.equal(await yaw.inputValue(), last);
        await action("camera");
        await target.press("ArrowUp");
        await modal.locator("[name=scale]").fill("125");
        await capture(p, "desktop-angles");
      }
      if (key === "replace-text") {
        await p.locator("[name=from]").fill("Alpine");
        await p.locator("[name=to]").fill("Blue");
      }
      if (key === "gif" || key === "vectorize") {
        const download = p.waitForEvent("download");
        await action(key === "gif" ? "download" : "apply");
        const bytes = await readFile(await (await download).path());
        assert.match(bytes.subarray(0, 120).toString(), key === "gif" ? /^GIF89a/ : /<svg/);
        assert(bytes.length > 100);
      } else {
        if (["adjust-color", "move", "split-layers", "outpaint"].includes(key))
          await capture(p, "desktop-" + key);
        await action("apply");
      }
    }
    await modal.waitFor({ state: "hidden" });
    await saved();
    const result = await read();
    assert.equal(result.messages.length, 0);
    if (key === "crop") assert(result.nodes[0].w < before.nodes[0].w);
    if (key === "transform") assert.equal(result.nodes[0].angle, 90);
    if (["adjust-color", "move", "erase", "split-layers"].includes(key)) {
      assert(result.nodes.length > 1);
      assert.equal(result.nodes[0].asset, before.nodes[0].asset);
      assert.notEqual(result.nodes[1].asset, before.nodes[0].asset);
    }
    if (["outpaint", "angles", "replace-text"].includes(key)) {
      await p.locator("#dock .attachment img").waitFor();
      assert.match(await p.locator("#prompt").inputValue(), /扩展画面|相机视角|Blue/);
      if (key === "angles") {
        assert.match(await p.locator("#prompt").inputValue(), /相机.*45 度.*15 度.*125%/);
        assert(
          (await p.locator("#dock .attachment img").first().getAttribute("src")).endsWith(
            before.nodes[0].asset,
          ),
        );
      }
      await click("close-dock");
    }
    await returnHome(p, click);
  }
});

test("desktop responsive workspace keeps primary controls reachable across light, dark and narrow windows", async (t) => {
  const { p, click, saved } = await setup(t);
  const issues = [];
  const widths = [1728, 1440, 1280, 1100, 1024, 900, 815, 768, 390];
  const fit = async (screen, selectors, groups = []) => {
    const report = await p.evaluate(
      ({ selectors, groups }) => {
        const issues = [];
        const size = (selector) => {
          const box = document.querySelector(selector)?.getBoundingClientRect();
          if (!box?.width || !box?.height) return;
          return box;
        };
        for (const selector of selectors) {
          const box = size(selector);
          if (!box) {
            issues.push("missing " + selector);
            continue;
          }
          if (box.left < -1 || box.right > innerWidth + 1 || box.top < -1 || box.bottom > innerHeight + 1)
            issues.push([selector, box.left, box.right, box.top, box.bottom]);
        }
        for (const [a, b] of groups) {
          const first = size(a),
            second = size(b);
          if (!first || !second) continue;
          if (
            Math.min(first.right, second.right) - Math.max(first.left, second.left) > 1 &&
            Math.min(first.bottom, second.bottom) - Math.max(first.top, second.top) > 1
          )
            issues.push("overlap " + a + " " + b);
        }
        for (const selector of [
          "#page",
          "#studio",
          "#chat-input .composer",
          ".composer-tools",
          "#dock .composer-tools",
          ".studio-right",
          ".rail",
        ]) {
          const el = document.querySelector(selector);
          if (el?.clientWidth && el.scrollWidth > el.clientWidth + 3)
            issues.push("overflow " + selector + " " + el.scrollWidth + " / " + el.clientWidth);
        }
        return issues;
      },
      { selectors, groups },
    );
    if (report.length) issues.push([screen, ...report]);
  };
  const size = (width) =>
    p.setViewportSize({ width, height: width === 390 ? 844 : width >= 1440 ? 906 : 768 });
  for (const width of widths) {
    await size(width);
    await fit("home " + width, ["#compose", ".ideas", ".tool-head", "[data-act=more-tools]"]);
    if ([815, 1280, 390].includes(width)) await capture(p, "desktop-home-" + width);
  }
  await size(1728);
  await p.emulateMedia({ colorScheme: "dark" });
  await p.locator(':root[data-theme="dark"]').waitFor();
  const contrast = async (selector, pseudo) =>
    p
      .locator(selector)
      .first()
      .evaluate((el, part) => {
        function y(css) {
          const rgb = css
            .match(/[\d.]+/g)
            .slice(0, 3)
            .map((channel) => {
              const value = Number(channel) / 255;
              return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
            });
          return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
        }
        const fg = y(getComputedStyle(el, part).color);
        const bg = y(getComputedStyle(el.closest(".composer")).backgroundColor);
        return (fg + 0.05) / (bg + 0.05);
      }, pseudo);
  assert((await contrast(".write-brief .tab-hint", null)) >= 4.5);
  await capture(p, "desktop-home-dark");
  await click("new");
  await saved();
  assert((await contrast("#chat-input textarea", "::placeholder")) >= 4.5);
  await capture(p, "desktop-workspace-dark");
  await p.emulateMedia({ colorScheme: "light" });
  for (const width of widths) {
    await size(width);
    if (width === 390 && (await p.locator("#chat").isVisible())) await click("toggle-chat");
    await fit(
      "workspace " + width,
      [".studio-right", ".rail", ".bottom-left", "[data-act=share]", ".generator-trigger"],
      [
        [".rail", ".bottom-left"],
        [".rail", ".undo-tools"],
        [".workspace-sources", ".workspace-exports"],
      ],
    );
    if ([1728, 1280, 815, 390].includes(width)) await capture(p, "desktop-canvas-" + width);
    await click("image", ".rail");
    await fit(
      "generator " + width,
      ["#dock", "#dock .composer", "[data-act=generation-options]", "[data-act=send]"],
      [
        [".rail", "#dock"],
        ["#dock", ".bottom-left"],
      ],
    );
    if ([1728, 1280, 815, 390].includes(width)) await capture(p, "desktop-generator-" + width);
    await click("generation-options");
    await fit("options " + width, ["#preferences"]);
    await p.keyboard.press("Escape");
    await click("close-dock");
  }
  assert.deepEqual(issues, []);
});

test("desktop reference panel persists uploads and links, filters them and shares space with kits and clips", async (t) => {
  const { p, click, read, saved } = await setup(t);
  await p.setViewportSize({ width: 1728, height: 906 });
  await click("new");
  await saved();
  const toolbar = p.locator(".workspace-sources");
  const panel = p.locator("#reference-panel");
  const header = await toolbar.boundingBox();
  const ref = (key) =>
    panel
      .locator('[data-reference="' + key + '"]')
      .first()
      .click();
  await click("toggle-refs", ".workspace-sources");
  await p.getByText("从参考素材开始").waitFor();
  await capture(p, "desktop-sources");
  assert.deepEqual(await toolbar.boundingBox(), header);
  const box = await panel.boundingBox();
  assert.deepEqual([box.x, box.y, box.width], [400, 40, 320]);
  const edge = panel.getByRole("separator");
  await edge.press("ArrowRight");
  assert.equal((await panel.boundingBox()).width, 332);
  await edge.press("ArrowLeft");
  await ref("link");
  await p.locator("#modal input").fill("https://example.org/design");
  await click("ok", "#modal");
  await p.getByText("https://example.org/design").waitFor();
  await panel.locator("input[type=file]").setInputFiles(sample);
  await p.locator(".ref-art img").waitFor();
  await saved();
  assert.equal((await read()).references.length, 2);
  await ref("filter");
  await p.locator(".ref-options [value=image]").check();
  assert.equal(await p.locator(".ref-hit").count(), 1);
  await p.keyboard.press("Escape");
  await ref("use");
  assert.equal(await p.locator(".attachment img").count(), 1);
  await click("remove-ref");
  await p.locator(".ref-hit").dragTo(p.locator("#viewport"));
  await p.locator(".node.image").waitFor();
  await saved();
  assert.equal((await read()).nodes.length, 1);
  await click("library", ".workspace-sources");
  await p.locator(".kit-shelf").waitFor();
  await panel.locator("[data-kit=create]").first().click();
  await p.locator(".kit-name").waitFor();
  await p.locator(".kit-name").fill("年报素材");
  await click("pinterest", ".workspace-sources");
  await panel.getByText("Pins", { exact: true }).waitFor();
  await capture(p, "desktop-source-pinterest");
  await click("clips", ".workspace-sources");
  await panel.locator("[data-filter]").waitFor();
  await capture(p, "desktop-source-clips");
  await click("library", ".workspace-sources");
  await panel.getByText("年报素材").first().waitFor();
  await capture(p, "desktop-source-kits");
  await click("toggle-refs", ".workspace-sources");
  await ref("filter");
  await p.locator(".ref-options [value=image]").uncheck();
  await p.keyboard.press("Escape");
  await p.locator(".ref-hit").filter({ hasText: "example.org" }).click();
  assert.equal(await p.locator("#prompt").inputValue(), "https://example.org/design");
  await p.reload();
  await saved();
  await click("toggle-refs", ".workspace-sources");
  await p.getByText("https://example.org/design").waitFor();
  assert.equal(await p.locator(".ref-hit").count(), 2);
  await p
    .locator(".ref-grid article")
    .filter({ hasText: "example.org" })
    .locator("[data-reference=more]")
    .click();
  await menuItem(p, "从参考移除").click();
  await saved();
  assert.equal((await read()).references.length, 1);
  assert.equal((await read()).nodes.length, 1);
});

test("desktop Arti review and research limits can be adjusted separately", async (t) => {
  const { p } = await setup(t);
  await goTo(p, "arti");
  for (const [key, value] of [
    ["review", "0"],
    ["research", "6"],
  ]) {
    await p.locator('[data-arti=frequency][data-key="' + key + '"]').click();
    const range = p.locator("#arti-limit");
    assert.equal(await range.inputValue(), "1");
    await range.fill(value);
    await p.locator("[data-save-frequency]").click();
    await p.locator("#modal").waitFor({ state: "hidden" });
  }
  await p.reload();
  for (const [key, value] of [
    ["review", "0"],
    ["research", "6"],
  ]) {
    await p.locator('[data-arti=frequency][data-key="' + key + '"]').click();
    assert.equal(await p.locator("#arti-limit").inputValue(), value);
    await p.keyboard.press("Escape");
  }
});

test("desktop audio generator creates a WAV, adds it to references, and keeps it after reload", async (t) => {
  const { p, click, read, saved } = await setup(t);
  await p.setViewportSize({ width: 1728, height: 906 });
  await click("new");
  await saved();
  await click("generators", ".rail");
  await capture(p, "desktop-generator-menu");
  await menuItem(p, "音频生成").click();
  await p.locator("#modal [name=description]").fill("轻柔的海浪声");
  await p.locator("[data-effect=surf]").click();
  await p.locator("#modal [name=duration]").fill("2");
  await p.locator("[data-audio=generate]").click();
  await p.locator(".sound-wave").waitFor();
  await capture(p, "desktop-audio");
  const request = p.waitForEvent("download");
  await p.locator("[data-audio=download]").click();
  const file = await readFile(await (await request).path());
  assert.equal(file.subarray(0, 4).toString(), "RIFF");
  assert.equal(file.subarray(8, 12).toString(), "WAVE");
  await p.locator("[data-audio=save]").click();
  await p.locator(".ref-hit").waitFor();
  await saved();
  const doc = await read();
  assert.equal(doc.references.length, 1);
  assert.equal(doc.references[0].type, "audio");
  assert.equal(doc.messages.length, 0);
  await p.reload();
  await saved();
  await click("toggle-refs", ".workspace-sources");
  await p.locator(".ref-hit").click();
  await p.locator("#modal audio").waitFor();
  await p.waitForFunction(() => document.querySelector("#modal audio").duration === 2);
});

test("desktop generation frame moves, survives a reload in the same tab, and stays out of the shared document", async (t) => {
  const { p, click, read, saved, context } = await setup(t);
  await p.setViewportSize({ width: 1728, height: 906 });
  await click("new");
  await saved();
  await p.keyboard.press("a");
  const frame = p.locator(".draft-frame");
  await frame.waitFor();
  await p.locator("#dock textarea").fill("一张可移动的海报");
  await capture(p, "desktop-frame");
  await click("close-dock");
  await capture(p, "desktop-frame-closed");
  await frame.click();
  assert.equal(await p.locator("#prompt").inputValue(), "一张可移动的海报");
  const a = await frame.boundingBox();
  assert.deepEqual([a.x, a.y, a.width].map(Math.round), [766, 175, 596]);
  assert.equal(await p.locator("#zoom").innerText(), "58%");
  const startX = a.x + a.width / 2,
    startY = a.y + 50;
  await p.mouse.move(startX, startY);
  await p.mouse.down();
  await p.mouse.move(startX + 150, startY + 20, { steps: 6 });
  await p.mouse.up();
  const after = await frame.boundingBox();
  assert(Math.abs(after.x - a.x - 150) < 1);
  await click("close-dock");
  await capture(p, "desktop-frame-saved");
  assert(!JSON.stringify(await read()).includes("一张可移动的海报"));
  await p.reload();
  await frame.waitFor();
  assert(Math.abs((await frame.boundingBox()).x - after.x) < 1);
  const other = await context.newPage();
  await other.goto(p.url());
  await other.locator("#viewport").waitFor();
  assert.equal(await other.locator(".draft-frame").count(), 0);
  await other.close();
  await frame.click();
  assert.equal(await p.locator("#prompt").inputValue(), "一张可移动的海报");
  await p.getByRole("button", { name: "新建标签页" }).click();
  await p.getByRole("tab", { name: "页面 2", selected: true }).waitFor();
  assert.equal(await frame.count(), 0);
  assert(await p.locator("#dock").isHidden());
  await p.getByRole("tab", { name: "页面 1" }).click();
  await frame.click({ button: "right" });
  await menuItem(p, "删除草稿").click();
  assert.equal(await frame.count(), 0);
  await saved();
  await p.reload();
  await saved();
  assert.equal(await frame.count(), 0);
});

test("desktop generated fonts remain editable, render in PNG exports and persist across projects", async (t) => {
  const { p, click, saved, read } = await setup(t);
  await p.setViewportSize({ width: 1728, height: 906 });
  await click("new");
  await saved();
  const action = (key) =>
    p
      .locator('[data-type-action="' + key + '"]')
      .first()
      .click();
  await click("generators", ".rail");
  await menuItem(p, "字体生成").click();
  await p.getByLabel("描述字体风格").fill("宽体、粗笔画、圆角");
  await p.locator(".type-refs input").setInputFiles(sample);
  await p.locator(".type-thumb img").waitFor();
  await action("generate");
  await p.getByLabel("字体名称").fill("North Wind");
  await p.getByLabel("预览文字").fill("DESIGN BOARD");
  await p.locator("[data-axis=weight]").fill("110");
  await capture(p, "desktop-font");
  await action("save");
  await p.locator(".type-choice").waitFor();
  await action("apply");
  await p.locator(".node.text").waitFor();
  await saved();
  const first = (await read()).nodes[0];
  assert.equal(first.typeFace.name, "North Wind");
  assert.equal(first.typeFace.weight, 110);
  assert.equal(first.text, "DESIGN BOARD");
  const typeface = p.locator(".node.text").first();
  await p.waitForFunction(() =>
    Array.from(document.fonts).some((f) => f.family.includes("PACType") && f.status === "loaded"),
  );
  assert.match(await typeface.evaluate((el) => getComputedStyle(el).fontFamily), /PACType/);
  await click("export", ".studio-right");
  const output = p.waitForEvent("download");
  await click("confirm", "#modal");
  const custom = await readFile(await (await output).path());
  await p.locator(".node.text").click();
  await p.locator("#context select[data-field=font]").selectOption("serif");
  await saved();
  assert.equal((await read()).nodes[0].typeFace, undefined);
  await click("export", ".studio-right");
  const plain = p.waitForEvent("download");
  await click("confirm", "#modal");
  assert(!(await readFile(await (await plain).path())).equals(custom));
  await click("undo");
  await saved();
  await p.reload();
  await p.locator(".node.text").waitFor();
  assert.match(await typeface.evaluate((el) => getComputedStyle(el).fontFamily), /PACType/);
  await typeface.dblclick();
  await p.locator(".node textarea").fill("STUDIO");
  await p.keyboard.press("Control+Enter");
  await saved();
  assert.equal((await read()).nodes[0].typeFace.name, "North Wind");
  await returnHome(p, click);
  await click("new");
  await saved();
  await click("generators", ".rail");
  await menuItem(p, "字体生成").click();
  await action("library");
  await action("load");
  await action("apply");
  await p.locator(".node.text").waitFor();
  await saved();
  assert.equal((await read()).nodes[0].typeFace.name, "North Wind");
});

test("desktop extend video extracts the real ending, precise editing stages a selection without submitting", async (t) => {
  const { p, click, saved, read } = await setup(t);
  await p.setViewportSize({ width: 1728, height: 906 });
  const posts = [];
  p.on("request", (r) => {
    if (r.url().includes("~pac/art") && r.method() === "POST") posts.push(r.url());
  });
  const video = await sampleVideo(p);
  await p.locator('.shortcuts [data-id="extend"]').click();
  await p
    .locator(".tool-drop input")
    .setInputFiles({ name: "color.webm", mimeType: "video/webm", buffer: video });
  await p.locator("#compose .attachment img").waitFor();
  const last = await p.locator("#compose .attachment img").evaluate(async (img) => {
    await img.decode();
    const c = document.createElement("canvas");
    const ctx = c.getContext("2d");
    ctx.drawImage(img, 0, 0);
    return [img.naturalWidth, img.naturalHeight, ...ctx.getImageData(1, 1, 1, 1).data];
  });
  assert.deepEqual(last.slice(0, 2), [320, 180]);
  assert(last[3] > last[2], "the last frame should be green, the first is red");
  assert.match(await p.locator("#prompt").inputValue(), /从原片最后一帧/);
  await capture(p, "desktop-extend-video");
  await p.reload();
  await p.locator('.shortcuts [data-id="edit"]').click();
  await p.locator(".tool-drop input").setInputFiles(sample);
  await p.locator(".crop-area canvas").waitFor();
  const b = await p.locator(".crop-area canvas").boundingBox();
  await p.mouse.move(b.x + b.width * 0.2, b.y + b.height * 0.3);
  await p.mouse.down();
  await p.mouse.move(b.x + b.width * 0.7, b.y + b.height * 0.6, { steps: 6 });
  await p.mouse.up();
  await p.getByLabel("局部修改描述").fill("把云朵换成金色");
  await capture(p, "desktop-precise-edit");
  await click("confirm", "#modal");
  await p.locator(".attachment img").waitFor();
  assert.match(await p.locator("#prompt").inputValue(), /20%、30%、50%、30%.*把云朵换成金色/);
  await saved();
  const project = await read();
  assert.equal(project.nodes.length, 1);
  assert.equal(project.messages.length, 0);
  assert.deepEqual(posts, []);
});

test("desktop share links restore the selected page without carrying unrelated query parameters", async (t) => {
  const { p, context, click, saved } = await setup(t);
  await p.goto(p.url() + "?preview=abc#preview");
  await click("new");
  await saved();
  await p.getByRole("button", { name: "新建标签页" }).click();
  await p.getByRole("tab", { name: "页面 2", selected: true }).waitFor();
  await saved();
  const current = new URL(p.url());
  assert.equal(current.searchParams.get("preview"), "abc");
  await p.evaluate(() =>
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: async (link) => (window.copiedLink = link) },
    }),
  );
  await click("share");
  await capture(p, "desktop-share");
  await click("copy-link");
  await p.waitForFunction(() => window.copiedLink);
  const link = new URL(await p.evaluate(() => window.copiedLink));
  assert.equal(link.hash, "");
  assert.deepEqual([...link.searchParams.keys()], ["pac_target", "art_page"]);
  for (const key of link.searchParams.keys())
    assert.equal(link.searchParams.get(key), current.searchParams.get(key));
  const other = await context.newPage();
  await other.goto(link.href);
  await other.getByRole("tab", { name: "页面 2", selected: true }).waitFor();
  await other.close();
});

test("desktop secondary pages fit standard laptop windows and expose working keyboard controls", async (t) => {
  const { p } = await setup(t);
  const issues = [];
  const pages = [
    ["skills", ".skill-grid > :first-child"],
    ["assets", "#kits-page button"],
    ["profile", ".profile-avatar"],
    ["schedules", ".schedule-intro"],
    ["arti", ".arti-overview"],
    ["projects", ".create-project"],
  ];
  for (const [view, selector] of pages) {
    await p.setViewportSize({ width: 1728, height: 906 });
    await p.emulateMedia({ colorScheme: "light" });
    await goTo(p, view);
    await p.locator(selector).first().waitFor();
    if (view === "skills") {
      await capture(p, "desktop-skills");
      const rect = await p.locator(selector).first().boundingBox();
      assert(Math.abs(rect.x - 300) < 2);
      assert(Math.abs(rect.width - 330) < 2);
    }
    for (const width of [1728, 1440, 1280, 1024]) {
      await p.setViewportSize({ width, height: width === 1728 ? 906 : 768 });
      await p.emulateMedia({ colorScheme: width === 1280 ? "dark" : "light" });
      if (width === 1280) await capture(p, "desktop-" + view + "-dark");
      const overflow = await p.evaluate(() => {
        const el = document.querySelector("#page");
        return el.scrollWidth - el.clientWidth;
      });
      if (overflow > 1) issues.push([view, width, overflow]);
    }
  }
  assert.deepEqual(issues, []);
  await goTo(p, "home");
  const menu = p.locator("#menu");
  await p.locator("[data-act=more-tools]").focus();
  await p.keyboard.press("Enter");
  await menu.waitFor();
  await p.keyboard.press("ArrowDown");
  assert.equal(await menu.locator("button:focus").count(), 1);
  await p.keyboard.press("Escape");
  await menu.waitFor({ state: "hidden" });
  assert.equal(await p.locator("[data-act=more-tools]").getAttribute("aria-expanded"), "false");
});

test("desktop Tab quick edits, @ mentions and M marks use original-image coordinates and submit once", async (t) => {
  const posts = [];
  const { p, click, saved, read } = await setup(t, async (r) => {
    if (r.request().method() === "POST") {
      posts.push(r.request().postDataJSON());
      return r.fulfill({ json: { id: "pac-media-mark" } });
    }
    const url = new URL(r.request().url()).pathname;
    if (url.endsWith("/art")) return r.fulfill({ json: caps });
    if (url.endsWith("/image")) return r.fulfill({ contentType: "image/webp", body: await readFile(sample) });
    return r.fulfill({ json: { status: "completed", renderer: "router", model: caps.image.router.id } });
  });
  await p.setViewportSize({ width: 1728, height: 906 });
  await click("new");
  await saved();
  await p.locator("#files").setInputFiles(sample);
  const img = p.locator(".node.image").first();
  await img.waitFor();
  await img.click();
  await p.keyboard.press("Tab");
  const editText = p.locator("#inline-edit textarea");
  await editText.fill("请保留左侧标题");
  await p.locator("#inline-edit [data-act=next-edit-hints]").click();
  await p.locator("#inline-edit [data-act=hint]").first().click();
  assert.equal(await editText.inputValue(), "请保留左侧标题，保持构图，将光线改为");
  await p.keyboard.press("Escape");
  await p.locator("#inline-edit").waitFor({ state: "hidden" });
  await p.keyboard.press("Shift+Digit2");
  await p.locator("#suggestions:popover-open").waitFor();
  await p.keyboard.press("Escape");
  await p.locator("#prompt").fill("");
  await p.locator("#prompt").blur();
  await p.keyboard.press("m");
  await p.locator('#viewport[data-tool="mark"]').waitFor();
  const b = await img.boundingBox();
  const point = async (x, y) => p.mouse.click(b.x + b.width * x, b.y + b.height * y);
  await point(0.25, 0.35);
  await p.getByLabel("标记描述").fill("把天空改成橙色");
  await p.keyboard.press("Enter");
  assert.equal(posts.length, 0);
  await point(0.7, 0.8);
  await p.getByLabel("标记描述").fill("背包换成白色");
  await capture(p, "desktop-mark");
  assert.equal(await p.locator(".mark-pin").count(), 2);
  assert.equal(await p.locator(".mark-chips > span").count(), 2);
  await p.keyboard.press("Enter");
  await p.keyboard.press("Escape");
  await p.keyboard.down("Control");
  await point(0.5, 0.2);
  await p.keyboard.up("Control");
  await p.getByLabel("标记描述").fill("不保留这个标记");
  await p.getByLabel("移除当前标记").click();
  assert.equal(await p.locator(".mark-pin").count(), 2);
  const from = await p.locator(".mark-pin").last().boundingBox();
  await p.mouse.move(from.x + 10, from.y + 10);
  await p.mouse.down();
  await p.mouse.move(b.x + b.width * 0.8, b.y + b.height * 0.6, { steps: 5 });
  await p.mouse.up();
  await saved();
  const before = await read();
  assert.equal(before.messages.length, 0);
  assert.equal(before.nodes.length, 1);
  assert(!JSON.stringify(before).includes("背包换成白色"));
  assert.equal(posts.length, 0);
  await click("send");
  await p.locator(".node.image").nth(1).waitFor();
  assert.equal(posts.length, 1);
  assert.equal(posts[0].kind, "image");
  assert.equal(posts[0].references.length, 1);
  assert.match(posts[0].prompt, /标记 1.*距左 2[45].*距上 3[45].*把天空改成橙色/);
  assert.match(posts[0].prompt, /标记 2.*距左 (79|80).*距上 (59|60).*背包换成白色/);
  assert(!posts[0].prompt.includes("不保留这个标记"));
  assert.equal(await p.locator(".mark-pin").count(), 0);
});

test("desktop exports real layered images, multi-page PDF, slides and self-contained layouts", async (t) => {
  const { p, click, saved } = await setup(t);
  await p.setViewportSize({ width: 1728, height: 906 });
  await click("new");
  await saved();
  await p.keyboard.press("r");
  await p.mouse.move(720, 230);
  await p.mouse.down();
  await p.mouse.move(1360, 590, { steps: 8 });
  await p.mouse.up();
  await p.keyboard.press("t");
  await p.mouse.click(775, 295);
  await p.locator(".node textarea").fill("山与海 · PAC Art");
  await p.keyboard.press("Control+Enter");
  await saved();
  const render = async (type, scope, ext = type) => {
    await click("export", ".studio-right");
    const modal = p.locator("#modal");
    await modal.locator("[name=scope]").selectOption(scope);
    await modal.locator("[name=type]").selectOption(type);
    if (type === "pptx-text") await capture(p, "desktop-export");
    const download = p.waitForEvent("download");
    await click("confirm", "#modal");
    const result = await download;
    assert.equal(await result.failure(), null);
    assert(result.suggestedFilename().endsWith("." + ext));
    const bytes = await readFile(await result.path());
    if (process.env.PAC_ART_SHOTS)
      await result.saveAs(join(process.env.PAC_ART_SHOTS, "desktop-export-" + type + "." + ext));
    return bytes;
  };
  const psd = await render("psd", "all");
  assert.equal(psd.toString("ascii", 0, 4), "8BPS");
  assert.equal(psd.readUInt32BE(14), 360);
  assert.equal(psd.readUInt32BE(18), 640);
  await p.getByRole("button", { name: "新建标签页" }).click();
  await p.getByRole("tab", { name: "页面 2", selected: true }).waitFor();
  await p.locator("#files").setInputFiles(sample);
  await p.locator(".node.image").waitFor();
  await saved();
  const pdf = await render("pdf", "pages");
  assert.equal(pdf.toString("ascii", 0, 5), "%PDF-");
  assert.match(pdf.toString("latin1"), /\/Count\s+2\b/);
  for (const type of ["pptx", "pptx-text"]) {
    const pptx = await render(type, "pages", "pptx");
    assert.equal(pptx.toString("ascii", 0, 2), "PK");
    assert(pptx.includes(Buffer.from("ppt/slides/slide2.xml")));
  }
  const html = (await render("html", "pages")).toString("utf8");
  assert(!/<script\b/i.test(html));
  assert.match(html, /data:image\//);
  const documentPage = await p.context().newPage();
  await documentPage.setContent(html);
  assert.equal(await documentPage.locator("svg").count(), 2);
  assert.equal(await documentPage.locator("svg text").first().textContent(), "山与海 · PAC Art");
  assert.equal(await documentPage.locator("svg text").first().locator("tspan").count(), 1);
  await capture(documentPage, "desktop-export-view");
  await documentPage.close();
});

test("desktop minimap navigates by dragging and keyboard, generated files can be filtered and reinserted", async (t) => {
  const { p, click, saved, read } = await setup(t, async (r) => {
    const url = new URL(r.request().url()).pathname;
    if (url.endsWith("/art")) return r.fulfill({ json: caps });
    if (r.request().method() === "POST") return r.fulfill({ json: { id: "pac-media-map" } });
    if (url.endsWith("/image")) return r.fulfill({ contentType: "image/webp", body: await readFile(sample) });
    return r.fulfill({ json: { status: "completed", renderer: "router", model: caps.image.router.id } });
  });
  await p.setViewportSize({ width: 1728, height: 906 });
  await click("new");
  await saved();
  await click("zoom");
  await menuItem(p, "小地图").click();
  await p.locator("#minimap .overview-empty").waitFor();
  await p.keyboard.press("a");
  await p.locator("#prompt").fill("徒步节海报");
  await click("send");
  await p.locator(".node.image").waitFor();
  await saved();
  await p.locator(".overview-map canvas").waitFor();
  await capture(p, "desktop-minimap");
  const camera = () => p.locator("#world").evaluate((el) => el.style.transform);
  const before = await camera();
  const rect = await p.locator(".overview-map").boundingBox();
  const x = rect.x + rect.width * 0.5,
    y = rect.y + rect.height * 0.5;
  await p.mouse.move(x, y);
  await p.mouse.down();
  await p.mouse.move(x + 50, y + 25, { steps: 8 });
  await p.mouse.up();
  assert.notEqual(await camera(), before);
  const after = await camera();
  await p.locator(".overview-map").press("ArrowRight");
  assert.notEqual(await camera(), after);
  await p.locator('[data-overview-action="fit"]').click();
  await click("layers");
  await p.locator("#minimap").waitFor({ state: "hidden" });
  await click("generated-files", "#layer-panel");
  const panel = p.locator("#generated-files");
  await panel.locator("[data-file]").waitFor();
  await capture(p, "desktop-generated-files");
  await panel.locator("[name=kind]").selectOption("video");
  assert.equal(await panel.locator("[data-file]").count(), 0);
  await panel.locator("[name=kind]").selectOption("image");
  await panel.locator("input").fill("徒步节");
  await panel.locator("[data-overview-action=preview]").click();
  await p.locator("#modal .preview img").waitFor();
  await p.keyboard.press("Escape");
  const downloaded = p.waitForEvent("download");
  await panel.locator("[data-overview-action=download]").click();
  assert.equal(await (await downloaded).failure(), null);
  await panel.locator("[data-overview-action=place]").click();
  await p.locator(".node.image").nth(1).waitFor();
  await saved();
  assert.equal((await read()).nodes.length, 2);
  assert.equal(await panel.locator("[data-file]").count(), 1);
  await panel.locator("[data-overview-action=close]").click();
  await panel.waitFor({ state: "hidden" });
});

test("desktop crop sizes, presets, draggable corners, nudges and source recovery", async (t) => {
  const { p, click, saved, read } = await setup(t);
  await p.setViewportSize({ width: 1728, height: 906 });
  await click("new");
  await saved();
  await p.locator("#files").setInputFiles(sample);
  await p.locator(".node.image").waitFor();
  await saved();
  const initial = (await read()).nodes[0];
  await click("crop", "#context");
  await p.getByLabel("裁剪比例").selectOption({ label: "16:9" });
  const box = p.locator(".crop-box");
  const dimensions = await box.boundingBox();
  assert(Math.abs(dimensions.width / dimensions.height - 16 / 9) < 0.02);
  const handle = await box.locator('[data-corner="se"]').boundingBox();
  await p.mouse.move(handle.x + 6, handle.y + 6);
  await p.mouse.down();
  await p.mouse.move(handle.x - 60, handle.y - 35, { steps: 5 });
  await p.mouse.up();
  const smaller = await box.boundingBox();
  assert(smaller.width < dimensions.width);
  assert(Math.abs(smaller.width / smaller.height - 16 / 9) < 0.02);
  await p.getByRole("button", { name: "裁剪网格" }).click();
  assert(await box.evaluate((el) => el.classList.contains("no-grid")));
  await p.getByLabel("裁剪宽度").fill("320");
  await p.getByLabel("裁剪宽度").press("Enter");
  assert.equal(await p.getByLabel("裁剪高度").inputValue(), "180");
  const left = await box.evaluate((el) => el.style.left);
  await box.press("ArrowRight");
  assert.notEqual(await box.evaluate((el) => el.style.left), left);
  await p.getByRole("button", { name: "裁剪网格" }).click();
  await capture(p, "desktop-crop");
  await click("confirm", "#modal");
  await saved();
  const node = (await read()).nodes[0];
  assert(Math.abs(node.w - 320) < 0.01 && Math.abs(node.h - 180) < 0.01);
  assert.equal(node.asset, initial.asset);
  await p.locator(".node.image").click({ button: "right" });
  await menuItem(p, "恢复裁剪").click();
  await saved();
  const restored = (await read()).nodes[0];
  assert.equal(restored.crop, undefined);
  assert(Math.abs(restored.w - initial.w) < 0.01);
  assert(Math.abs(restored.x - initial.x) < 0.01);
});

test("desktop @ chooses an available Agent model, checked conversation steps become a reusable skill", async (t) => {
  const posts = [];
  const { p, click, saved } = await setup(t, async (route) => {
    const req = route.request();
    const url = new URL(req.url()).pathname;
    if (req.method() === "POST") {
      posts.push(req.postDataJSON());
      return route.fulfill({ json: { id: "pac-plan-" + posts.length } });
    }
    if (url.endsWith("/art")) return route.fulfill({ json: caps });
    return route.fulfill({
      json: {
        status: "completed",
        reply: posts.length === 1 ? "海报用暖色的几何形状。" : "这条回复不保存。",
      },
    });
  });
  await p.setViewportSize({ width: 1728, height: 906 });
  const field = p.locator("#prompt");
  await click("new");
  await saved();
  await p.locator(".composer [data-act=provider]").waitFor();
  await field.fill("@");
  await p.locator("#suggestions").getByRole("button", { name: "模型", exact: true }).click();
  await capture(p, "desktop-mention-model");
  await p.locator("#suggestions .choice-row").filter({ hasText: "other" }).click();
  await p.locator(".model-mention").getByText("Pacli · other").waitFor();
  await click("clear-model");
  await field.fill("@other");
  await p.locator("#suggestions .choice-row").filter({ hasText: "other" }).click();
  await field.fill("制作暖色旅行海报");
  await click("send");
  await p.locator("[data-act=thread-skill]").waitFor();
  assert.equal(posts[0].model, "other");
  assert.equal(posts[0].instanceId, "second");
  await field.fill("改成海蓝色，保留留白");
  await click("send");
  await p.locator("[data-act=thread-skill]").nth(1).waitFor();
  await field.fill("/");
  await p.locator("#suggestions [data-action=from-chat]").click();
  const inputs = p.locator(".thread-skill input");
  assert.equal(await inputs.count(), 4);
  assert.equal(await inputs.nth(3).isChecked(), false);
  await inputs.nth(1).check();
  await capture(p, "desktop-chat-skill");
  await click("review-skill");
  const brief = await p.locator(".item-form textarea").inputValue();
  assert.match(brief, /旅行海报/);
  assert.match(brief, /几何形状/);
  assert.match(brief, /海蓝色/);
  assert.doesNotMatch(brief, /不保存/);
  await p.locator(".item-form [name=title]").fill("旅行案例流程");
  await click("save-item");
  await p.locator(".item-form").waitFor({ state: "hidden" });
  await click("new-chat");
  await field.fill("/旅行案例流程");
  await p.locator("#suggestions .choice-row").filter({ hasText: "旅行案例流程" }).click();
  assert.equal(await field.inputValue(), brief);
  assert.equal(posts.length, 2);
  await returnHome(p, click);
  await p.reload();
  await click("new");
  await p.locator(".composer [data-act=provider]").getByText("Codex").waitFor();
  await field.fill("/");
  await p.locator("#suggestions:popover-open").waitFor();
  assert.equal(await p.locator("#suggestions [data-action=from-chat]").count(), 0);
});

function makeReferencePdf(brand = false) {
  const text = (value, art) => {
    const stream = brand ? art + "\n" : "BT /F1 22 Tf 36 126 Td (" + value + ") Tj ET\n";
    return "<< /Length " + stream.length + " >>\nstream\n" + stream + "endstream";
  };
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Count 2 /Kids [3 0 R 4 0 R] >>",
    ...[5, 6].map(
      (id) =>
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 320 250] /Resources << /Font << /F1 7 0 R >> >> /Contents " +
        id +
        " 0 R >>",
    ),
    text(
      "First page only",
      [
        "0.03 0.15 0.20 rg 0 0 320 250 re f",
        "0.81 0.94 0.50 rg 32 165 24 55 re f 59 165 24 39 re f",
        "BT /F1 32 Tf 30 122 Td (Northline) Tj ET",
        "1 1 1 rg BT /F1 10 Tf 32 36 Td (Brand guidelines    /    2026) Tj ET",
      ].join("\n"),
    ),
    text(
      "PAC Art project brief",
      [
        "0.03 0.15 0.20 rg 26 127 121 67 re f",
        "0.81 0.94 0.50 rg 157 127 121 67 re f",
        "0 0 0 rg BT /F1 13 Tf 26 205 Td (Font: Helvetica) Tj ET",
        "BT /F1 12 Tf 26 109 Td (#082633) Tj ET",
        "BT /F1 12 Tf 157 109 Td (#CFF080) Tj ET",
        "BT /F1 12 Tf 26 36 Td (Use lime on deep blue.) Tj ET",
      ].join("\n"),
    ),
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  const offsets = [];
  let src = "%PDF-1.4\n";
  objects.forEach((body, i) => {
    offsets.push(src.length);
    src += i + 1 + " 0 obj\n" + body + "\nendobj\n";
  });
  const xref = src.length;
  src +=
    "xref\n0 8\n0000000000 65535 f \n" +
    offsets.map((o) => String(o).padStart(10, "0") + " 00000 n \n").join("");
  src += "trailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n" + xref + "\n%%EOF\n";
  return { name: "项目说明.pdf", mimeType: "application/pdf", buffer: Buffer.from(src) };
}
test("desktop PDF import keeps only the chosen text in the draft, saved files can also become canvas pages", async (t) => {
  const { p, click, saved, read } = await setup(t);
  await p.setViewportSize({ width: 1728, height: 906 });
  const requests = [];
  p.on("request", (req) => {
    if (req.url().includes("~pac/art") && req.method() === "POST") requests.push(req.url());
  });
  await click("new");
  await saved();
  await p.locator("#prompt").fill("已有设计要求");
  await click("add-menu");
  const selected = p.waitForEvent("filechooser");
  await menuItem(p, "上传文件").click();
  await (await selected).setFiles(makeReferencePdf());
  const panel = p.locator(".pdf-preview");
  await panel.locator("canvas").waitFor();
  assert.equal(await panel.locator("textarea").inputValue(), "First page only");
  await panel.locator("[data-next]").click();
  await p.waitForFunction(
    () => document.querySelector(".pdf-preview textarea")?.value === "PAC Art project brief",
  );
  await panel.locator('[name="picture"]').uncheck();
  await capture(p, "desktop-pdf");
  await click("pdf-use");
  await panel.waitFor({ state: "hidden" });
  await saved();
  assert.equal(
    await p.locator("#prompt").inputValue(),
    "已有设计要求\n\n参考资料（第 2 页）\nPAC Art project brief",
  );
  assert.equal(await p.locator(".attachment").count(), 0);
  const doc = await read();
  assert.equal(doc.references.length, 1);
  assert.equal(doc.references[0].type, "document");
  assert.equal(doc.nodes.length, 0);
  await click("toggle-refs", ".workspace-sources");
  await p.getByTitle("项目说明.pdf").click();
  await panel.locator("canvas").waitFor();
  await click("pdf-place");
  await p.locator(".node.image").waitFor();
  await saved();
  const updated = await read();
  assert.equal(updated.nodes[0].kind, "image");
  assert.match(updated.nodes[0].name, /第 1 页/);
  assert.equal(updated.references.length, 2);
  await p.reload();
  await p.locator(".node.image").waitFor();
  assert.equal((await read()).references.length, 2);
  assert.deepEqual(requests, []);
  await p
    .locator("#files")
    .setInputFiles({ name: "bad.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.7 broken") });
  await panel.getByText("无法读取 PDF，请确认文件完整。").waitFor();
  assert(await p.locator("[data-act=pdf-use]").isDisabled());
  await p.keyboard.press("Escape");
  assert.equal((await read()).references.length, 2);
});

test("desktop smart guides snap on drag, release with Alt and support equal gaps and undo", async (t) => {
  const { p, click, read, saved } = await setup(t);
  await p.setViewportSize({ width: 1728, height: 906 });
  await click("new");
  await saved();
  const draw = async (x, y, w, h) => {
    await p.keyboard.press("r");
    await p.mouse.move(x, y);
    await p.mouse.down();
    await p.mouse.move(x + w, y + h, { steps: 5 });
    await p.mouse.up();
  };
  await draw(620, 220, 160, 120);
  await draw(960, 405, 150, 120);
  await draw(1370, 495, 140, 120);
  const rows = p.locator(".node.rect");
  const box = async (i) => await rows.nth(i).boundingBox();
  const start = async (i) => {
    const b = await box(i);
    await p.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await p.mouse.down();
  };
  await start(1);
  await p.mouse.move(1035, 283, { steps: 5 });
  await p.locator("#smart-guides i").first().waitFor();
  assert.equal((await box(1)).y, 220);
  if (process.env.PAC_ART_SHOTS)
    await p.screenshot({
      path: join(process.env.PAC_ART_SHOTS, "desktop-guides.png"),
      animations: "disabled",
    });
  await p.keyboard.down("Alt");
  await p.mouse.move(1035, 284);
  assert.equal(await p.locator("#smart-guides i").count(), 0);
  await p.mouse.up();
  await p.keyboard.up("Alt");
  await saved();
  assert.equal((await box(1)).y, 224);
  await p.keyboard.press("Control+a");
  await click("arrange");
  await menuItem(p, "顶部对齐").click();
  await saved();
  const items = (await read()).nodes;
  assert.equal(new Set(items.map((n) => n.y)).size, 1);
  await click("arrange");
  await menuItem(p, "水平等距").click();
  await saved();
  const [a, b, c] = (await read()).nodes;
  assert.equal(b.x - a.x - a.w, c.x - b.x - b.w);
  await p.keyboard.press("Control+z");
  await saved();
  assert.deepEqual((await read()).nodes, items);
  assert.equal(await p.locator("#smart-guides i").count(), 0);
});

test("desktop resolution presets show exact dimensions, download a real 8K PNG and add a 4K copy", async (t) => {
  const { p, saved, read } = await setup(t);
  await p.setViewportSize({ width: 1440, height: 900 });
  // A wide banner exercises the full horizontal resolution with a small memory footprint.
  const bytes = await p.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 640;
    canvas.height = 80;
    const ctx = canvas.getContext("2d");
    const gradient = ctx.createLinearGradient(0, 0, 640, 80);
    gradient.addColorStop(0, "#051e51");
    gradient.addColorStop(1, "#a4d5ea");
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, 640, 80);
    ctx.fillStyle = "white";
    ctx.font = "600 42px sans-serif";
    ctx.fillText("PAC ART", 32, 56);
    return canvas.toDataURL().split(",")[1];
  });
  await p.locator('.shortcuts [data-id="clarify"]').click();
  await p
    .locator(".tool-drop input")
    .setInputFiles({ name: "wide.png", mimeType: "image/png", buffer: Buffer.from(bytes, "base64") });
  const scale = p.locator('.image-tool-controls select[name="scale"]');
  for (const [key, expected] of [
    ["2k", "2048 × 256"],
    ["4k", "3840 × 480"],
    ["8k", "7680 × 960"],
  ]) {
    await scale.selectOption(key);
    assert.equal(await p.locator(".result-size").textContent(), "输出 " + expected + " px");
  }
  const wait = p.waitForEvent("download");
  await p.locator('[data-image-action="download"]').click();
  const file = await wait;
  const png = await readFile(await file.path());
  assert.equal(png.subarray(1, 4).toString(), "PNG");
  assert.equal(png.readUInt32BE(16), 7680);
  assert.equal(png.readUInt32BE(20), 960);
  if (process.env.PAC_ART_SHOTS) await file.saveAs(join(process.env.PAC_ART_SHOTS, "desktop-upscale-8k.png"));
  await p.locator("#modal").waitFor({ state: "hidden" });
  await saved();
  assert.equal((await read()).nodes.length, 1);
  await p.locator(".node.image").first().click();
  await p.locator('#context [data-act="upscale"]').click();
  await scale.selectOption("4k");
  await p.locator('[data-image-action="apply"]').click();
  await p.locator(".node.image").nth(1).waitFor();
  await saved();
  const nodes = (await read()).nodes;
  assert.deepEqual(
    nodes.map((n) => [n.w, n.h]),
    [
      [640, 80],
      [3840, 480],
    ],
  );
  assert.deepEqual(
    await p
      .locator(".node.image img")
      .nth(1)
      .evaluate(async (img) => {
        await img.decode();
        return [img.naturalWidth, img.naturalHeight];
      }),
    [3840, 480],
  );
});

test("desktop offline English and Chinese image text becomes editable layers with original, undo and manual repair", async (t) => {
  const { p, click, read, saved } = await setup(t);
  const origin = new URL(p.url()).origin;
  const unexpected = [];
  const files = [];
  await p.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin && /^https?:/.test(url.protocol)) {
      unexpected.push(url.origin);
      return route.abort();
    }
    if (url.pathname.includes("/ocr/")) files.push(url.pathname.slice(5));
    return route.continue();
  });
  await p.setViewportSize({ width: 1728, height: 906 });
  const buffer = await p.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 1200;
    canvas.height = 550;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, 1200, 550);
    ctx.font = "bold 98px Arial";
    ctx.fillStyle = "#113360";
    ctx.fillText("SUMMER SALE", 115, 200);
    ctx.font = '72px "PingFang SC", "WenQuanYi Zen Hei", sans-serif';
    ctx.fillText("夏日设计展", 125, 395);
    return canvas.toDataURL().split(",")[1];
  });
  const file = { name: "poster.png", mimeType: "image/png", buffer: Buffer.from(buffer, "base64") };
  await click("more-tools");
  await p.locator('#menu [data-id="replace-text"]').click();
  await p.locator(".tool-drop input").setInputFiles(file);
  const action = (key) => p.locator('[data-image-action="' + key + '"]').click();
  const found = p.locator(".found-text button");
  const from = p.locator("#modal input[name=from]"),
    to = p.locator("#modal input[name=to]");
  const local = p.locator('[data-image-action="local-text"]');
  await local.waitFor();
  assert(await local.isDisabled());
  assert.equal(files.length, 0);
  await action("scan");
  await found.filter({ hasText: "SUMMER SALE" }).first().waitFor({ timeout: 40000 });
  const list = await found.allTextContents();
  assert(
    list.some((row) => row.includes("设计展")),
    JSON.stringify(list),
  );
  assert(files.includes("eng.traineddata.gz") && files.includes("chi_sim.traineddata.gz"));
  assert.deepEqual(unexpected, []);
  await found.filter({ hasText: "SUMMER SALE" }).first().click();
  assert.equal(await from.inputValue(), "SUMMER SALE");
  await to.fill("AUTUMN SALE");
  const weight = p.locator('[data-image-action="bold"]');
  assert.equal(await weight.getAttribute("aria-pressed"), "true");
  await action("bold");
  assert.equal(await weight.getAttribute("aria-pressed"), "false");
  await action("bold");
  await action("italic");
  assert.equal(await p.locator('[data-image-action="italic"]').getAttribute("aria-pressed"), "true");
  await action("italic");
  await found.filter({ hasText: "设计展" }).first().click();
  await to.fill("秋日设计展");
  await p.locator('#modal input[name="ink"]').fill("#a63628");
  await capture(p, "desktop-text-recognition");
  await local.click();
  await p.locator(".node.text").nth(1).waitFor();
  await saved();
  const [image, cleaned, latin, chinese] = (await read()).nodes;
  assert.notEqual(cleaned.asset, image.asset);
  assert.equal(latin.text, "AUTUMN SALE");
  assert.equal(latin.color, "#113360");
  assert.equal(latin.bold, true);
  assert.ok(latin.fontSize > 85 && latin.fontSize < 106, JSON.stringify(latin));
  assert.equal(chinese.bold, false);
  assert.equal(chinese.text, "秋日设计展");
  assert.equal(chinese.color, "#a63628");
  assert.deepEqual(
    await p
      .locator(".node.image img")
      .nth(1)
      .evaluate(async (img) => {
        await img.decode();
        const s = document.createElement("canvas");
        s.width = 1200;
        s.height = 550;
        const ctx = s.getContext("2d");
        ctx.drawImage(img, 0, 0);
        return [...ctx.getImageData(180, 170, 1, 1).data];
      }),
    [255, 255, 255, 255],
  );
  await capture(p, "desktop-text-layers");
  await click("undo");
  await saved();
  assert.equal((await read()).nodes.length, 1);
  await click("redo");
  await saved();
  await p.reload();
  const layer = p.locator(".node.text").filter({ hasText: "秋日设计展" });
  await layer.dblclick();
  await p.locator(".node.text textarea").fill("春日设计展");
  await p.locator(".node.text textarea").blur();
  await saved();
  assert.equal((await read()).nodes[3].text, "春日设计展");
  await returnHome(p, click);
  await click("more-tools");
  await p.locator('#menu [data-id="replace-text"]').click();
  await p.locator(".tool-drop input").setInputFiles(file);
  const canvas = p.locator(".image-tool-stage canvas");
  const b = await canvas.boundingBox();
  await p.mouse.move(b.x + b.width * 0.07, b.y + b.height * 0.18);
  await p.mouse.down();
  await p.mouse.move(b.x + b.width * 0.79, b.y + b.height * 0.44, { steps: 6 });
  await p.mouse.up();
  await to.fill("POSTER");
  await local.click();
  await p.locator(".node.text").waitFor();
  await saved();
  assert.equal((await read()).nodes[2].text, "POSTER");
  assert.deepEqual(unexpected, []);
});

test("desktop project-wide brand uses a saved guide across pages, supports opt-in logos and one-turn overrides", async (t) => {
  const jobs = [];
  const { p, click, saved, read } = await setup(t, async (r) => {
    const path = new URL(r.request().url()).pathname;
    if (path.endsWith("/art")) return r.fulfill({ json: caps });
    if (r.request().method() === "POST") {
      jobs.push(r.request().postDataJSON());
      return r.fulfill({ json: { id: (path.endsWith("/chat") ? "pac-plan-" : "pac-media-") + jobs.length } });
    }
    if (path.endsWith("/image"))
      return r.fulfill({ contentType: "image/webp", body: await readFile(sample) });
    return r.fulfill({
      json: {
        status: "completed",
        reply: "已记录本次设计要求。",
        renderer: "router",
        model: caps.image.router.id,
      },
    });
  });
  await p.setViewportSize({ width: 1728, height: 906 });
  await click("new");
  await saved();
  await p.locator("#files").setInputFiles(sample);
  await p.locator(".node.image").waitFor();
  await saved();
  const logo = (await read()).nodes[0].asset;
  const seed = await p.evaluate(async (logo) => {
    const saved = await fetch("api/library", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        type: "brand",
        title: "雪山视觉",
        prompt: "使用海军蓝，不要霓虹色",
        palette: ["#123456"],
        logo,
      }),
    });
    return saved.json();
  }, logo);
  assert(seed.id);
  await click("kit-picker");
  await p.locator("[data-kit=bind]").click();
  const brand = p.locator(".project-brand");
  await brand.locator("input[type=checkbox]").check();
  await capture(p, "desktop-project-brand");
  await click("brand-save", "#modal");
  await saved();
  assert.equal((await read()).projectBrand.logo, logo);
  assert.equal(jobs.length, 0);
  await p.getByRole("button", { name: "新建标签页" }).click();
  await saved();
  await p.reload();
  await p.locator(".brand-badge").waitFor();
  await p.locator("#prompt").fill("列出项目主色");
  await click("send");
  await p.getByText("已记录本次设计要求。", { exact: true }).first().waitFor();
  assert.equal(jobs[0].prompt, "列出项目主色");
  assert.match(JSON.parse(jobs[0].context).projectBrand, /雪山视觉.*\n使用海军蓝.*\n配色 #123456/);
  await click("new-chat");
  await click("skip-brand");
  await p.locator("#prompt").fill("忽略品牌单独测试");
  await click("send");
  await p.getByText("已记录本次设计要求。", { exact: true }).first().waitFor();
  assert.equal(JSON.parse(jobs[1].context).projectBrand, undefined);
  await saved();
  await p.keyboard.press("Escape");
  await p.locator("#prompt").blur();
  await click("image", ".rail");
  await p.locator(".brand-badge img").waitFor();
  await click("preferences");
  const prefs = p.locator("#preferences");
  assert(await prefs.locator("[data-tool=codex]").isDisabled());
  assert(await prefs.locator("[data-tool=auto]").isDisabled());
  assert(!(await prefs.locator("[data-tool=router]").isDisabled()));
  await p.keyboard.press("Escape");
  await click("generation-options");
  await prefs.getByText("模型分辨率").waitFor();
  await prefs.getByText("2K", { exact: true }).click();
  await prefs.waitFor({ state: "hidden" });
  await p.locator("#dock #prompt").waitFor();
  await p.locator("#prompt").fill("一张夏日海报");
  await click("send");
  await p.locator(".node.image").waitFor();
  await saved();
  assert.equal(jobs[2].references.length, 1);
  assert.equal(jobs[2].tool, "router");
  assert.equal(jobs[2].resolution, "2K");
  assert.equal(jobs[2].prompt.split("使用海军蓝").length, 2);
  await click("project-brand");
  await click("brand-unset", "#modal");
  await saved();
  assert.equal((await read()).projectBrand, undefined);
  await p.reload();
  await p.locator("#viewport").waitFor();
  assert.equal(await p.locator(".brand-badge").count(), 0);
});

test("desktop vectors survive reload as real paths and mixed SVG exports retain selectable text and one photo", async (t) => {
  const { p, click, saved, read } = await setup(t);
  await p.setViewportSize({ width: 1728, height: 906 });
  await click("more-tools");
  await p.locator('#menu [data-id="vectorize"]').click();
  await p.locator(".tool-drop input").setInputFiles(sample);
  const action = (key) => p.locator('[data-image-action="' + key + '"]').click();
  await p.locator('#modal input[name="colors"]').fill("6");
  await action("add-vector");
  const layer = p.locator(".node.image[data-vector]");
  await layer.locator('img[data-vector="ready"]').waitFor();
  await saved();
  const { nodes } = await read();
  assert.equal(nodes.length, 2);
  assert.deepEqual(nodes[1].vector, { colors: 6, smooth: true });
  assert.notEqual(nodes[0].asset, nodes[1].asset);
  await p.reload();
  await layer.locator('img[data-vector="ready"]').waitFor();
  await layer.click();
  await capture(p, "desktop-vector");
  const single = p.waitForEvent("download");
  await click("vector-download");
  const original = await single;
  const vector = await readFile(await original.path(), "utf8");
  assert.match(vector, /<path fill="rgb/);
  assert(!vector.includes("<image"));
  await click("save-asset");
  await p.locator("[data-act=save-kit]:enabled").waitFor();
  await p.locator('.canvas-save-kit input[name="title"]').fill("雪线品牌");
  assert(await p.locator(".canvas-save-kit [name=logo]").isChecked());
  await capture(p, "desktop-save-asset");
  await click("save-kit", "#modal");
  await p.locator("#modal").waitFor({ state: "hidden" });
  await p.keyboard.press("t");
  await p.mouse.click(710, 155);
  await p.locator(".node textarea").fill("Snow & Light");
  await p.keyboard.press("Control+Enter");
  await saved();
  await click("export", ".studio-right");
  await p.locator('#modal select[name="scope"]').selectOption("all");
  await p.locator('#modal select[name="type"]').selectOption("svg");
  const mixed = p.waitForEvent("download");
  await click("confirm", "#modal");
  const file = await mixed;
  const contents = await readFile(await file.path(), "utf8");
  assert(!contents.includes("api/assets"));
  assert(!contents.includes("<script"));
  assert.match(contents, /Snow &amp; Light/);
  const report = await p.evaluate(async (xml) => {
    const parsed = new DOMParser().parseFromString(xml, "image/svg+xml");
    const url = URL.createObjectURL(new Blob([xml], { type: "image/svg+xml" }));
    const image = new Image();
    image.src = url;
    await image.decode();
    URL.revokeObjectURL(url);
    return [
      parsed.querySelectorAll("parsererror").length,
      parsed.querySelectorAll("path").length,
      parsed.querySelectorAll("image").length,
      parsed.querySelectorAll("text").length,
      image.naturalWidth,
    ];
  }, contents);
  assert.deepEqual(report.slice(0, 4), [0, 6, 1, 1]);
  assert(report[4] > 1000);
  if (process.env.PAC_ART_SHOTS) {
    await file.saveAs(join(process.env.PAC_ART_SHOTS, "desktop-export-svg.svg"));
    await original.saveAs(join(process.env.PAC_ART_SHOTS, "desktop-vector-layer.svg"));
  }
  await returnHome(p, click);
  await goTo(p, "assets");
  await p.locator(".kit-vector").waitFor();
  assert.equal(await p.locator(".kit-name").inputValue(), "雪线品牌");
  await p.locator(".kit-entry [data-kit=preview]").first().click();
  const kitDownload = p.waitForEvent("download");
  await p.locator("#modal [data-kit=svg]").click();
  const repeated = await readFile(await (await kitDownload).path(), "utf8");
  const paths = (svg) => svg.match(/<path[^>]*>/g);
  assert.equal(paths(repeated)?.length, 6);
  assert.deepEqual(paths(repeated), paths(vector));
  await click("close", "#modal");
  await p.locator("[data-kit=project]").click();
  await p.locator(".node.image img[data-vector=ready]").waitFor();
  await saved();
  assert.deepEqual((await read()).nodes[0].vector, nodes[1].vector);
});

test("desktop searchable layers reorder, retain focus, preview history after reload, restore, undo and copy as a new page", async (t) => {
  const { p, click, saved, read } = await setup(t);
  await p.setViewportSize({ width: 1728, height: 906 });
  await click("new");
  await saved();
  await p.locator("#files").setInputFiles(sample);
  await p.locator(".node.image").waitFor();
  await saved();
  const initial = await read();
  await p.keyboard.press("r");
  await p.mouse.move(1080, 380);
  await p.mouse.down();
  await p.mouse.move(1490, 640, { steps: 5 });
  await p.mouse.up();
  await saved();
  const two = await read();
  await click("layers", ".bottom-left");
  const layerButtons = p.locator('#layer-panel [data-act="select-layer"]');
  assert.equal(await layerButtons.count(), 2);
  await layerButtons.first().focus();
  await p.keyboard.press("F2");
  await p.getByLabel("重命名图层").fill("背景色块");
  await p.keyboard.press("Enter");
  await layerButtons.filter({ hasText: "背景色块" }).waitFor();
  await saved();
  const search = p.getByLabel("搜索图层");
  await search.fill("背景");
  assert.equal(await layerButtons.count(), 1);
  await search.press("ArrowDown");
  assert.equal(await layerButtons.first().evaluate((el) => el === document.activeElement), true);
  await search.fill("");
  await capture(p, "desktop-layers");
  const first = await layerButtons.first().boundingBox(),
    second = await layerButtons.last().boundingBox();
  await p.mouse.move(first.x + 28, first.y + first.height / 2);
  await p.mouse.down();
  await p.mouse.move(second.x + 22, second.y + second.height - 3, { steps: 15 });
  await p.mouse.move(second.x + 23, second.y + second.height - 2);
  await p.mouse.up();
  await saved();
  const moved = await read();
  assert.equal(moved.nodes[0].name, "背景色块");
  assert.equal(moved.nodes[1].id, initial.nodes[0].id);
  await click("hide-layer", "#layer-panel");
  await saved();
  const hidden = await read();
  assert.equal(hidden.nodes[1].hidden, true);
  await p.reload();
  await p.locator("#viewport").waitFor();
  await click("layers", ".bottom-left");
  await click("canvas-history", "#layer-panel");
  const entry = (version) => p.locator('.layer-history [data-version="' + version + '"]');
  await entry(initial.version).click();
  const restore = p.locator("#modal [data-act=restore-version]");
  await p.locator(".history-preview canvas").waitFor();
  await capture(p, "desktop-layer-history");
  await restore.click();
  await saved();
  assert.deepEqual((await read()).nodes, initial.nodes);
  await click("undo");
  await saved();
  assert.deepEqual((await read()).nodes, hidden.nodes);
  await click("canvas-history", "#layer-panel");
  await entry(two.version).click();
  await click("copy-version", "#modal");
  await saved();
  const split = await read();
  assert.equal(split.pages.length, 2);
  assert.deepEqual(
    split.nodes.map((n) => n.kind),
    ["image", "rect"],
  );
  assert.notEqual(split.nodes[0].id, two.nodes[0].id);
  assert.deepEqual(split.pages[0].nodes, hidden.nodes);
  assert.equal(split.pages[0].comments.length, 0);
  assert.equal(split.messages.length, 0);
  await p.reload();
  await p.locator(".node.rect").waitFor();
  assert.equal((await read()).pages.length, 2);
});

test("desktop scan-only PDF supports opt-in offline OCR, cancellation on navigation and correctable text", async (t) => {
  const { p, click, saved, read, context } = await setup(t);
  await p.setViewportSize({ width: 1728, height: 906 });
  const seen = [],
    unexpected = [];
  await context.route("**/*", (r) => {
    const u = new URL(r.request().url());
    if (u.hostname !== "127.0.0.1") {
      unexpected.push(u.hostname);
      return r.abort();
    }
    if (u.pathname.includes("/ocr/")) seen.push(u.pathname);
    return r.continue();
  });
  await click("new");
  await saved();
  const bytes = await p.evaluate(async () => {
    const { slidesPdf } = await import("./documentExport.js");
    const pages = ["OLD VERSION", "SUMMER SALE"].map((text) => ({
      area: { x: 0, y: 0, w: 900, h: 380 },
      nodes: [
        { kind: "text", x: 80, y: 100, w: 760, h: 140, fontSize: 80, text, color: "#142841", bold: true },
      ],
    }));
    return [
      ...new Uint8Array(await (await slidesPdf(pages, { scale: 2, background: "#ffffff" })).arrayBuffer()),
    ];
  });
  await p
    .locator("#files")
    .setInputFiles({ name: "印刷品.pdf", mimeType: "application/pdf", buffer: Buffer.from(bytes) });
  const panel = p.locator(".pdf-preview");
  const button = panel.locator("[data-scan]");
  await button.waitFor();
  assert.equal(seen.length, 0);
  await button.click();
  await panel.locator("[data-next]").click();
  await panel.locator("canvas").waitFor();
  assert.equal(await panel.locator("textarea").inputValue(), "");
  await button.click();
  await p.waitForFunction(
    () => document.querySelector(".pdf-preview textarea")?.value.includes("SUMMER SALE"),
    null,
    { timeout: 45000 },
  );
  assert(await panel.locator("[name=text]").isChecked());
  assert(seen.some((path) => path.endsWith("eng.traineddata.gz")));
  await panel.locator("[name=picture]").uncheck();
  await capture(p, "desktop-scanned-pdf");
  await panel.locator("textarea").fill("END OF SUMMER SALE");
  await click("pdf-use");
  await panel.waitFor({ state: "hidden" });
  await saved();
  assert.equal(await p.locator("#prompt").inputValue(), "参考资料（第 2 页）\nEND OF SUMMER SALE");
  assert.equal((await read()).references.length, 1);
  assert.deepEqual(unexpected, []);
});
test("desktop delegations surface when due, support filtering and pausing without any model request", async (t) => {
  const { p } = await setup(t);
  await p.setViewportSize({ width: 1440, height: 870 });
  const media = [];
  p.on("request", (req) => {
    if (req.url().includes("~pac/art") && req.method() === "POST") media.push(req.url());
  });
  await p.clock.install({ time: new Date("2029-07-01T08:45:00") });
  await goTo(p, "schedules");
  const add = async (title, clock) => {
    await p.locator("[data-schedule=new]").click();
    await p.locator("#modal [name=title]").fill(title);
    await p.locator("#modal [name=prompt]").fill("准备一份海报设计方案");
    await p.locator("#modal [name=clock]").fill(clock);
    await p.locator("[data-schedule=save]").click();
    await p.locator(".schedule-rows").getByText(title, { exact: true }).waitFor();
  };
  await add("每日海报", "09:00");
  await add("周末灵感", "10:00");
  const badge = p.locator('.sidebar nav [data-id="schedules"][data-due="1"]');
  assert.equal(await badge.count(), 0);
  await p.clock.fastForward(16 * 60 * 1000);
  await badge.waitFor();
  const due = p.locator("[data-schedule=due]");
  await due.click();
  assert.equal(await p.locator(".schedule-rows [data-task]:visible").count(), 1);
  await capture(p, "desktop-delegation-due");
  await goTo(p, "projects");
  await badge.waitFor();
  await goTo(p, "schedules");
  await p.locator(".schedule-rows .due [data-schedule=more]").click();
  await menuItem(p, "暂停").click();
  await badge.waitFor({ state: "hidden" });
  await p.locator(".schedule-rows").getByText("已暂停", { exact: false }).waitFor();
  await goTo(p, "home");
  await p.waitForFunction(
    () => document.querySelector(".sidebar nav [data-id=schedules]")?.title === "设计委托",
  );
  assert.equal(await badge.count(), 0);
  assert.deepEqual(media, []);
});
test("desktop local portrait segmentation retains hair and face, removes varied backgrounds, supports manual fallback and reload", async (t) => {
  const { p, saved, read, click, context } = await setup(t);
  const requests = [];
  await context.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.hostname !== "127.0.0.1" && /^https?:/.test(url.protocol)) {
      requests.push(url.origin);
      return route.abort();
    }
    return route.continue();
  });
  await p.setViewportSize({ width: 1728, height: 906 });
  const image = await p.evaluate(async () => {
    const img = new Image();
    img.src = "./templates/tool-scenes.webp";
    await img.decode();
    const s = document.createElement("canvas");
    s.width = 683;
    s.height = 383;
    s.getContext("2d").drawImage(img, 0, 0);
    return s.toDataURL().split(",")[1];
  });
  const file = { name: "portrait.png", mimeType: "image/png", buffer: Buffer.from(image, "base64") };
  const start = async () => {
    await p.locator('.shortcuts [data-id="cutout"]').click();
    await p.locator(".tool-drop input").setInputFiles(file);
  };
  await start();
  const ctl = (key) => p.locator('[data-image-action="' + key + '"]');
  const done = ctl("apply");
  await done.waitFor();
  await p.waitForFunction(() => !document.querySelector('[data-image-action="apply"]')?.disabled, null, {
    timeout: 40000,
  });
  const info = await p.locator("[data-cutout-info]").textContent();
  assert.equal(await ctl("portrait").getAttribute("aria-pressed"), "true", info);
  assert.equal(await p.locator('iframe[title="本机人像分割"]').count(), 0);
  const sample = async (selector) =>
    p
      .locator(selector)
      .last()
      .evaluate(async (el) => {
        if (el.tagName === "IMG") await el.decode();
        const c = document.createElement("canvas");
        c.width = 683;
        c.height = 383;
        const ctx = c.getContext("2d");
        ctx.drawImage(el, 0, 0, 683, 383);
        const { data } = ctx.getImageData(0, 0, 683, 383);
        const at = (x, y) => data[(y * 683 + x) * 4 + 3];
        const mask = data.filter((_, i) => i % 4 === 3);
        return {
          sky: at(57, 115),
          trees: at(646, 350),
          face: at(385, 100),
          hair: at(300, 121),
          top: at(403, 262),
          soft: mask.filter((a) => a > 5 && a < 250).length,
        };
      });
  const source = ".image-tool-stage canvas";
  const mask = await sample(source);
  await capture(p, "desktop-portrait");
  assert(
    mask.face > 245 && mask.hair > 200 && mask.sky < 5 && mask.trees < 36 && mask.soft > 400,
    JSON.stringify(mask),
  );
  await ctl("color").click();
  assert.equal(await ctl("portrait").getAttribute("aria-pressed"), "false");
  await ctl("portrait").click();
  await ctl("erase").click();
  const b = await p.locator(source).boundingBox();
  await p.mouse.click(b.x + (b.width * 385) / 683, b.y + (b.height * 100) / 383);
  assert((await sample(source)).face < 10);
  await ctl("back").click();
  assert.deepEqual(await sample(source), mask);
  await done.click();
  await p.locator("#modal").waitFor({ state: "hidden" });
  await saved();
  const doc = await read();
  assert.equal(doc.nodes.length, 2);
  assert.notEqual(doc.nodes[0].asset, doc.nodes[1].asset);
  await p.reload();
  await p.locator(".node.image img").nth(1).waitFor();
  const stored = await sample(".node.image img");
  assert.deepEqual(stored, mask);
  await returnHome(p, click);
  for (const id of ["split-layers", "move", "erase"]) {
    await click("more-tools");
    await p.locator('#menu [data-id="' + id + '"]').click();
    await p.locator(".tool-drop input").setInputFiles(file);
    if (id === "split-layers") {
      await p.locator("#modal [name=method]").selectOption("mask");
      await p.locator("#modal [name=inpaint]").check();
    }
    await ctl("portrait").click();
    await p.locator('[data-image-action="back"]:enabled').waitFor({ timeout: 40000 });
    if (id === "split-layers") await capture(p, "desktop-subject-mask");
    else {
      await ctl("preview").click();
      if (id === "move") {
        const r = await p.locator(source).boundingBox();
        await p.mouse.move(r.x + r.width * 0.55, r.y + r.height * 0.5);
        await p.mouse.down();
        await p.mouse.move(r.x + r.width * 0.31, r.y + r.height * 0.5, { steps: 5 });
        await p.mouse.up();
      }
    }
    await done.click();
    await p.locator("#modal").waitFor({ state: "hidden" });
    await saved();
    const changed = await read();
    assert.equal(changed.nodes.length, id === "split-layers" ? 3 : 2);
    assert.equal(changed.nodes[0].asset, doc.nodes[0].asset);
    assert.notEqual(changed.nodes[1].asset, doc.nodes[0].asset);
    if (id === "split-layers") {
      const front = await sample(".node.image img");
      assert.equal(front.face, 255);
      assert.equal(front.sky, 0);
      const back = await sample(".node.image:nth-child(2) img");
      assert.equal(back.face, 255);
      assert.equal(changed.nodes[1].x, changed.nodes[2].x);
      assert.equal(changed.nodes[1].y, changed.nodes[2].y);
    }
    await returnHome(p, click);
  }
  await context.route("**/portrait/selfie_segmentation.js", (r) => r.abort());
  await start();
  await p.getByText("人像识别不可用，请尝试拾取背景色。").waitFor();
  assert(await done.isEnabled());
  assert(await p.getByLabel("背景颜色", { exact: true }).isVisible());
  await p.keyboard.press("Escape");
  assert.deepEqual(requests, []);
});

test("desktop merge layers in place, undo, keep originals and file a canvas image in existing assets", async (t) => {
  const { p, click, saved, read } = await setup(t);
  await p.setViewportSize({ width: 1728, height: 906 });
  await click("new");
  await saved();
  await p.keyboard.press("r");
  await p.mouse.move(1000, 330);
  await p.mouse.down();
  await p.mouse.move(1320, 491, { steps: 5 });
  await p.mouse.up();
  await p.keyboard.press("Control+d");
  await saved();
  const orig = (await read()).nodes;
  assert.equal(orig.length, 2);
  const flatten = async (keep) => {
    await p.keyboard.press("Control+a");
    await click("flatten", "#context");
    const checkbox = p.locator("dialog[open] .flatten-dialog input");
    await checkbox.waitFor();
    assert(await checkbox.isChecked());
    if (!keep) {
      await checkbox.uncheck();
      await capture(p, "desktop-merge-layers");
    }
    await click("apply-merge", "#modal");
    await p.locator("#modal").waitFor({ state: "hidden" });
    await p.locator(".node.image.chosen").waitFor();
    await saved();
    return (await read()).nodes;
  };
  const first = await flatten(false);
  assert.equal(first.length, 1);
  assert.equal(first[0].kind, "image");
  assert.equal(first[0].x, Math.min(...orig.map((n) => n.x)));
  assert.equal(first[0].x + first[0].w, Math.max(...orig.map((n) => n.x + n.w)));
  await click("undo");
  await p.locator(".node.rect").first().waitFor();
  await saved();
  assert.deepEqual((await read()).nodes, orig);
  const added = await flatten(true);
  assert.equal(added.length, 3);
  assert.deepEqual(added.slice(0, 2), orig);
  assert.equal(added[2].asset, first[0].asset);
  const saveImage = async (create) => {
    await click("more", "#context");
    await menuItem(p, "保存到我的资产").click();
    await p.locator("[data-act=save-kit]:enabled").waitFor();
    const form = p.locator(".canvas-save-kit");
    if (create) {
      await form.locator("input[name=title]").fill("海报品牌");
      await form.locator("input[name=logo]").check();
    } else {
      assert(await form.locator("input[name=title]").isHidden());
      assert(await form.locator("input[name=logo]").isHidden());
      assert.equal(await form.locator("select[name=target] option:checked").textContent(), "海报品牌");
      await form.locator("select[name=category]").selectOption("custom");
      assert(await form.locator("input[name=title]").isVisible());
      await form.locator("select[name=category]").selectOption("brand");
      await form.locator("input[name=entry]").fill("备选");
    }
    await click("save-kit", "#modal");
    await p.locator("#modal").waitFor({ state: "hidden" });
  };
  await saveImage(true);
  await p.keyboard.press("Control+a");
  const fourth = await flatten(true);
  assert.equal(fourth.length, 4);
  assert.notEqual(fourth[3].asset, added[2].asset);
  await saveImage(false);
  await returnHome(p, click);
  await goTo(p, "assets");
  await p.locator(".kit-name").waitFor();
  assert.equal(await p.locator(".kit-name").inputValue(), "海报品牌");
  assert.equal(await p.locator(".kit-entry").count(), 2);
  assert.equal(await p.locator(".kit-entry input").first().inputValue(), "备选");
});

test("desktop drawing exposes pencil settings before a stroke and exports inset borders with transparent centers", async (t) => {
  const { p, click, saved, read } = await setup(t);
  await p.setViewportSize({ width: 1728, height: 906 });
  await click("new");
  await saved();
  const set = async (key, value) => {
    const field = p.locator('#context [data-prop="' + key + '"]');
    await field.fill(String(value));
    if (await field.evaluate((el) => el.type === "number")) await field.blur();
  };
  const draw = async (key, x, y, w, h) => {
    if (key) await p.keyboard.press(key);
    await p.mouse.move(x, y);
    await p.mouse.down();
    await p.mouse.move(x + w, y + h, { steps: 7 });
    await p.mouse.up();
    await saved();
  };
  await p.keyboard.press("f");
  await p.mouse.click(590, 146);
  await saved();
  const board = (await read()).nodes[0];
  assert.deepEqual([board.w, board.h], [1024, 1024]);
  await p.keyboard.press("p");
  await p.locator("#context [data-act=finish-brush]").waitFor();
  await set("color", "#1664d2");
  await set("stroke", 21);
  await set("opacity", 50);
  await capture(p, "desktop-pencil");
  assert.equal((await read()).nodes.length, 1);
  await draw(null, 680, 213, 263, 92);
  await draw("p", 680, 255, 263, 92);
  assert.deepEqual(
    (await read()).nodes.slice(1).map((n) => [n.color, n.stroke, n.opacity]),
    [
      ["#1664d2", 21, 0.5],
      ["#1664d2", 21, 0.5],
    ],
  );
  await draw("o", 1000, 420, 200, 160);
  await set("strokeColor", "#cc3300");
  await set("stroke", 9);
  await click("no-fill", "#context");
  await p.locator(".node.ellipse svg path:only-child").waitFor();
  await saved();
  const ellipse = (await read()).nodes.at(-1);
  assert.deepEqual([ellipse.noFill, ellipse.stroke, ellipse.strokeColor], [true, 9, "#cc3300"]);
  await draw("r", 680, 420, 200, 160);
  await set("radius", 32);
  await set("stroke", 10);
  await set("strokeColor", "#cc3300");
  await click("no-fill", "#context");
  await p.locator(".node.rect svg path:only-child").waitFor();
  await saved();
  await capture(p, "desktop-shape");
  const render = async (type) => {
    await click("export", "#context");
    await p.locator('#modal select[name="type"]').selectOption(type === "png" ? "image/png" : type);
    const file = p.waitForEvent("download");
    await click("confirm", "#modal");
    const bytes = await readFile(await (await file).path());
    return p.evaluate(
      async ({ src, type }) => {
        const image = new Image();
        image.src = "data:image/" + (type === "svg" ? "svg+xml" : "png") + ";base64," + src;
        await image.decode();
        const canvas = document.createElement("canvas");
        canvas.width = 200;
        canvas.height = 160;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(image, 0, 0, 200, 160);
        return [
          [0, 0],
          [5, 80],
          [100, 80],
          [100, 3],
        ].map(([x, y]) => [...ctx.getImageData(x, y, 1, 1).data]);
      },
      { src: bytes.toString("base64"), type },
    );
  };
  const outline = [
    [0, 0, 0, 0],
    [204, 51, 0, 255],
    [0, 0, 0, 0],
    [204, 51, 0, 255],
  ];
  assert.deepEqual(await render("png"), outline);
  assert.deepEqual(await render("svg"), outline);
  await set("stroke", 0);
  await saved();
  assert.equal((await read()).nodes.at(-1).noFill, false);
  await click("undo");
  await saved();
  await p.reload();
  await p.locator(".node.rect svg path:only-child").waitFor();
  assert.equal((await read()).nodes.at(-1).strokeColor, "#cc3300");
});

test("desktop standalone console stays clean from home through all six sections and a disconnected canvas", async (t) => {
  const { p, click, saved } = await setup(t);
  const problems = [];
  const submissions = [];
  p.on("console", (entry) => {
    if (entry.type() === "error") problems.push(entry.text().slice(0, 300));
  });
  p.on("response", (res) => {
    if (res.status() >= 400) problems.push([res.status(), new URL(res.url()).pathname]);
  });
  p.on("request", (req) => {
    if (req.method() === "POST" && req.url().includes("~pac/art"))
      submissions.push(new URL(req.url()).pathname);
  });
  await p.setViewportSize({ width: 1728, height: 906 });
  const gateway = p.waitForResponse((res) => res.url().endsWith("/~pac/art"));
  await p.reload();
  assert.deepEqual(await (await gateway).json(), { standalone: true });
  await p.locator("#prompt").waitFor();
  for (const [id, target] of [
    ["projects", ".create-project"],
    ["skills", ".skill-grid > :first-child"],
    ["assets", "#kits-page button"],
    ["profile", ".profile-avatar"],
    ["arti", ".arti-overview"],
    ["schedules", ".schedule-intro"],
    ["home", ".welcome"],
  ]) {
    await goTo(p, id);
    await p.locator(target).first().waitFor();
  }
  await click("new");
  await saved();
  await click("project-menu");
  await menuItem(p, "连接设置").click();
  await p.getByText(/未连接到 ACO 创作服务/).waitFor();
  await click("refresh", "#modal");
  await p.getByText(/未连接到 ACO 创作服务/).waitFor();
  await click("done", "#modal");
  await p.keyboard.press("a");
  await p.locator("#stage .draft-frame").first().waitFor();
  await p.keyboard.press("Escape");
  await returnHome(p, click);
  assert.deepEqual(submissions, []);
  assert.deepEqual(problems, []);
});

test("desktop brand book reviews pages, approved fonts, colors and a drawn logo region before saving the kit", async (t) => {
  const { p, click } = await setup(t);
  await p.setViewportSize({ width: 1728, height: 906 });
  const generated = [];
  p.on("request", (r) => {
    if (r.url().includes("~pac/art") && r.method() === "POST") generated.push(r.url());
  });
  await goTo(p, "assets");
  await p.locator("[data-kit=create]").first().click();
  await p.locator(".kit-name").waitFor();
  await p.locator(".kit-name").fill("Northline");
  await p.getByLabel("设计指南").fill("始终保留旧说明。");
  const choose = async () => {
    const chooser = p.waitForEvent("filechooser");
    await p.locator("[data-kit=upload]").click();
    await (await chooser).setFiles({ ...makeReferencePdf(true), name: "Northline.pdf" });
    await p.locator(".book-page canvas:visible").waitFor();
    await p.locator("#modal[open] [data-act=book-apply]:enabled").waitFor();
  };
  const panel = p.locator("#modal[open] .book-review");
  await choose();
  assert.equal(await panel.locator("[data-total]").textContent(), "/ 2");
  assert.equal(await panel.locator('[data-color="#082633"]').getAttribute("aria-pressed"), "true");
  assert.equal(await panel.locator('[data-color="#cff080"]').getAttribute("aria-pressed"), "true");
  assert.equal(await panel.locator("[data-family=Helvetica]").getAttribute("aria-pressed"), "true");
  assert.match(await panel.locator("[name=guide]").inputValue(), /Use lime on deep blue/);
  await click("book-cancel", "#modal");
  await panel.waitFor({ state: "hidden" });
  assert.equal(await p.locator(".kit-entry,.kit-swatch").count(), 0);
  assert.equal(await p.getByLabel("设计指南", { exact: true }).inputValue(), "始终保留旧说明。");
  await choose();
  await panel.locator("[data-next]").click();
  await panel.locator("input[name=page]:enabled").waitFor();
  assert.equal(await panel.locator("[name=page]").inputValue(), "2");
  await panel.locator("[name=guide]").fill("Use lime on deep blue.");
  await capture(p, "desktop-brand-book");
  await panel.locator("[data-prev]").click();
  await panel.locator("input[name=page]:enabled").waitFor();
  assert.equal(await panel.locator("[name=guide]").inputValue(), "Use lime on deep blue.");
  const b = await panel.locator("canvas").boundingBox();
  await p.mouse.move(b.x + b.width * 0.085, b.y + b.height * 0.09);
  await p.mouse.down();
  await p.mouse.move(b.x + b.width * 0.28, b.y + b.height * 0.36, { steps: 7 });
  await p.mouse.up();
  assert(await panel.locator("[name=logo]").isChecked());
  await capture(p, "desktop-brand-logo");
  await click("book-apply", "#modal");
  await panel.waitFor({ state: "hidden" });
  await p.locator(".kit-status").getByText("已保存").waitFor();
  await p.reload();
  await p.locator(".kit-entry img").first().waitFor();
  const library = () => p.evaluate(async () => (await (await fetch("api/library")).json()).items[0]);
  const item = await library();
  assert.equal(item.title, "Northline");
  assert.equal(item.prompt, "始终保留旧说明。\nUse lime on deep blue.");
  assert.deepEqual(item.palette, ["#082633", "#cff080"]);
  assert.deepEqual(item.kit.sections.find((g) => g.type === "font").items, [{ name: "Helvetica" }]);
  assert.match(item.kit.sections.find((g) => g.type === "reference").items[0].asset, /\.pdf$/);
  assert.match(item.logo, /\.png$/);
  const [w, h] = await p.locator(".kit-entry img").evaluate(async (img) => {
    await img.decode();
    return [img.naturalWidth, img.naturalHeight];
  });
  assert(w > 370 && w < 420 && h > 400 && h < 450);
  await capture(p, "desktop-brand-imported");
  await p.locator('.kit-entry [data-kit=preview][title="Northline"]').click();
  await panel.locator("canvas:visible").waitFor();
  assert.equal(await panel.locator("[name=logo]").count(), 0);
  await click("book-cancel", "#modal");
  assert.deepEqual(await library(), item);
  assert.equal(generated.length, 0);
});

test("desktop brand book paginates scanned guides, recognizes a selected page offline and can save just the PDF", async (t) => {
  const { p, click } = await setup(t);
  await p.setViewportSize({ width: 1280, height: 768 });
  await p.emulateMedia({ colorScheme: "dark" });
  const { bytes } = await p.evaluate(async () => {
    const { slidesPdf } = await import("./documentExport.js");
    const pages = Array.from({ length: 13 }, (_, i) => ({
      area: { x: 0, y: 0, w: 600, h: 256 },
      nodes: [
        {
          kind: "text",
          x: 50,
          y: 80,
          w: 520,
          h: 110,
          fontSize: 54,
          text: i === 12 ? "SUMMER SALE" : "WINTER",
          color: "#153e65",
          bold: true,
        },
      ],
    }));
    return {
      bytes: [
        ...new Uint8Array(await (await slidesPdf(pages, { scale: 1, background: "#ffffff" })).arrayBuffer()),
      ],
    };
  });
  await goTo(p, "assets");
  await p.locator("[data-kit=create]").first().click();
  const choose = async (buffer) => {
    const chooser = p.waitForEvent("filechooser");
    await p.locator("[data-kit=upload]").click();
    await (await chooser).setFiles({ name: "Scans.pdf", mimeType: "application/pdf", buffer });
  };
  await choose(Buffer.from("%PDF-1.7 broken"));
  const panel = p.locator("#modal[open] .book-review");
  await panel.getByText(/无法显示此页/).waitFor();
  await click("book-cancel", "#modal");
  await choose(Buffer.from(bytes));
  await panel.locator("[data-more]:enabled").waitFor();
  assert.match(await panel.locator("[data-progress]").innerText(), /12 \/ 13/);
  await panel.locator("[data-more]").click();
  await panel.getByText("已解析 13 / 13 页").waitFor();
  const index = panel.locator("[name=page]");
  await index.fill("13");
  await index.press("Enter");
  const scan = panel.locator("[data-scan]:enabled");
  await scan.waitFor();
  assert.equal(await panel.locator("[name=guide]").inputValue(), "");
  await scan.click();
  await p.waitForFunction(
    () => document.querySelector(".book-fields textarea")?.value.includes("SUMMER"),
    null,
    { timeout: 20000 },
  );
  assert.doesNotMatch(await panel.locator("[name=guide]").inputValue(), /WINTER/);
  await capture(p, "desktop-brand-scans-dark");
  await click("book-original", "#modal");
  await panel.waitFor({ state: "hidden" });
  await p.locator(".kit-status").getByText("已保存").waitFor();
  const row = await p.evaluate(async () => (await (await fetch("api/library")).json()).items[0]);
  assert.deepEqual(row.palette, []);
  assert.equal(row.prompt, "");
  assert.equal(row.title, "未命名");
  assert.equal(row.logo, undefined);
  assert.match(row.kit.sections.flatMap((s) => s.items)[0].asset, /\.pdf$/);
});

test("desktop custom mockup prints another image with four perspective handles, downloads unmarked pixels and restores the photo", async (t) => {
  const { p, click, saved, read } = await setup(t);
  await p.setViewportSize({ width: 1728, height: 906 });
  const input = await p.evaluate(async () => {
    const photo = new Image();
    photo.src = "templates/mockups.webp";
    await photo.decode();
    const side = Math.floor(photo.naturalWidth / 2) - 2;
    const c = document.createElement("canvas");
    c.width = c.height = 612;
    c.getContext("2d").drawImage(photo, 1, 1, side, side, 0, 0, 612, 612);
    return c.toDataURL("image/png").split(",")[1];
  });
  await p.locator(".shortcuts [data-id=mockup]").click();
  await p
    .locator(".tool-drop input")
    .setInputFiles({ name: "帆布照片.png", mimeType: "image/png", buffer: Buffer.from(input, "base64") });
  const modal = p.locator("#modal[open]");
  const action = (id) => modal.locator('[data-image-action="' + id + '"]');
  const field = (name) => modal.locator('[name="' + name + '"]');
  const stage = modal.locator(".image-tool-stage canvas");
  const corner = modal.locator(".print-outline button");
  await field("scene").selectOption("custom");
  await corner.first().waitFor();
  assert(await action("apply").isDisabled());
  const upload = p.waitForEvent("filechooser");
  await action("print-file").click();
  await (await upload).setFiles(sample);
  await modal.locator("[data-image-action=download]:enabled").waitFor();
  const rect = await stage.boundingBox();
  const targets = [
    [0.31, 0.46],
    [0.675, 0.423],
    [0.713, 0.794],
    [0.32, 0.839],
  ];
  for (let i = 0; i < 4; i++) {
    const box = await corner.nth(i).boundingBox();
    await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await p.mouse.down();
    await p.mouse.move(rect.x + targets[i][0] * rect.width, rect.y + targets[i][1] * rect.height, {
      steps: 6,
    });
    await p.mouse.up();
  }
  const point = await corner.first().boundingBox();
  await corner.first().press("Shift+ArrowDown");
  assert((await corner.first().boundingBox()).y > point.y + 4);
  await field("scale").fill("91");
  await field("opacity").fill("88");
  await field("scene").selectOption("2");
  assert.equal(await corner.first().isVisible(), false);
  await field("scene").selectOption("custom");
  await corner.first().waitFor();
  await p.mouse.move(rect.x + rect.width * 0.52, rect.y + rect.height * 0.6);
  await p.mouse.down();
  await p.mouse.move(rect.x + rect.width * 0.535, rect.y + rect.height * 0.62, { steps: 4 });
  await p.mouse.up();
  assert.notEqual(await field("x").inputValue(), "0");
  await capture(p, "desktop-custom-mockup");
  await field("handles").uncheck();
  await corner.first().waitFor({ state: "hidden" });
  const ref = await stage.evaluate((c) => c.toDataURL("image/png").split(",")[1]);
  assert.notEqual(ref, input);
  await field("handles").check();
  await corner.first().waitFor();
  const download = p.waitForEvent("download");
  await action("download").click();
  const exported = await download;
  const blob = await readFile(await exported.path());
  assert(
    blob.equals(Buffer.from(ref, "base64")),
    "The exported PNG must match the artwork canvas without any positioning controls.",
  );
  if (process.env.PAC_ART_SHOTS) await exported.saveAs(join(process.env.PAC_ART_SHOTS, "desktop-print.png"));
  await modal.waitFor({ state: "hidden" });
  await saved();
  const original = (await read()).nodes[0];
  await p.locator("#files").setInputFiles(sample);
  await p.locator(".node.image").nth(1).waitFor();
  await p.locator(".node.image").first().click();
  await click("more", "#context");
  await menuItem(p, "实物效果").click();
  await corner.first().waitFor();
  await field("designLayer").selectOption("0");
  await modal.locator("[data-image-action=apply]:enabled").waitFor();
  await action("apply").click();
  await modal.waitFor({ state: "hidden" });
  await saved();
  const doc = await read();
  assert.deepEqual(doc.nodes[0], original);
  assert.equal(doc.nodes.length, 3);
  assert.deepEqual([doc.nodes[2].w, doc.nodes[2].h], [612, 612]);
  assert.notEqual(doc.nodes[2].asset, original.asset);
  await click("undo");
  await saved();
  assert.equal((await read()).nodes.length, 2);
});

test("desktop lasso handles a concave region, undo and local motion, and only stages a typed repair request", async (t) => {
  const posts = [];
  const { p, click, saved, read } = await setup(t, (r) => {
    if (r.request().method() === "POST") posts.push(r.request().url());
    return r.fulfill({ json: caps });
  });
  await p.setViewportSize({ width: 1728, height: 906 });
  await click("more-tools");
  await p.locator("#menu [data-id=move]").click();
  await p.locator(".tool-drop input").setInputFiles(sample);
  const modal = p.locator("#modal[open]");
  const action = (id) => modal.locator('[data-image-action="' + id + '"]').click();
  await action("lasso");
  const stage = modal.locator(".image-tool-stage canvas");
  const b = await stage.boundingBox();
  const to = (x, y) => p.mouse.move(b.x + x * b.width, b.y + y * b.height, { steps: 4 });
  const colors = () =>
    stage.evaluate((c) =>
      [
        [0.23, 0.35],
        [0.49, 0.35],
        [0.7, 0.35],
      ].map(([x, y]) => [
        ...c.getContext("2d").getImageData(Math.floor(x * c.width), Math.floor(y * c.height), 1, 1).data,
      ]),
    );
  const before = await colors();
  const select = async () => {
    await to(0.17, 0.2);
    await p.mouse.down();
    for (const q of [
      [0.76, 0.2],
      [0.76, 0.48],
      [0.58, 0.48],
      [0.58, 0.275],
      [0.4, 0.275],
      [0.4, 0.48],
      [0.17, 0.48],
    ])
      await to(...q);
    await p.mouse.up();
  };
  await select();
  const mask = await colors();
  assert.deepEqual(mask[1], before[1]);
  assert.notDeepEqual(mask[0], before[0]);
  assert.notDeepEqual(mask[2], before[2]);
  await p.keyboard.press("Control+z");
  assert.deepEqual(await colors(), before);
  await select();
  await capture(p, "desktop-lasso");
  await action("preview");
  await to(0.23, 0.35);
  await p.mouse.down();
  await to(0.28, 0.42);
  await p.mouse.up();
  await modal.locator("[name=repair]").check();
  const note = modal.locator("[name=repairNote]");
  await note.fill("保留背后的雪线");
  await note.press("End");
  await p.keyboard.type(" extra");
  await note.press("ControlOrMeta+z");
  assert.equal(await note.inputValue(), "保留背后的雪线");
  await action("apply");
  await modal.waitFor({ state: "hidden" });
  await saved();
  assert.match(await p.locator("#prompt").inputValue(), /保留背后的雪线/);
  assert.equal((await read()).nodes.length, 1);
  assert.deepEqual(posts, []);
});

test("desktop point text fits on click, remains editable on reload, and dragged boxes keep their width", async (t) => {
  const { p, click, saved, read } = await setup(t);
  await p.setViewportSize({ width: 1728, height: 906 });
  await click("new");
  await saved();
  const text = p.locator(".node.text");
  const field = text.locator("textarea");
  const commit = async (value) => {
    await field.fill(value);
    await p.keyboard.press("Control+Enter");
    await saved();
    return (await read()).nodes.at(-1);
  };
  await p.keyboard.press("t");
  await p.mouse.click(510, 216);
  const title = await commit("山与海 · PAC Art");
  assert.equal(title.autoWidth, true);
  assert.ok(title.w > 290 && title.h < 90);
  await p.reload();
  await text.first().dblclick();
  const longer = await commit("山与海 · PAC Art Gallery");
  assert.ok(longer.w > title.w && longer.h === title.h);
  const font = p.locator('#context [data-prop="fontSize"]');
  await font.fill("58");
  await font.press("Tab");
  await saved();
  const larger = (await read()).nodes[0];
  assert.ok(larger.w > longer.w && larger.h > longer.h);
  await click("edit-text", "#context");
  await field.fill("one\ntwo\nthree\nfour\nfive\nsix");
  await p.keyboard.press("Escape");
  await saved();
  assert.deepEqual((await read()).nodes[0], larger);
  await text.first().dblclick();
  const two = await commit("山与海 · PAC Art\nGallery");
  assert.ok(two.h > larger.h && two.w < larger.w);
  await p.keyboard.press("t");
  await p.mouse.move(510, 494);
  await p.mouse.down();
  await p.mouse.move(700, 560, { steps: 5 });
  await p.mouse.up();
  const box = await commit("Pacific Coast Design Festival");
  assert.equal(box.w, 190);
  assert.ok(!box.autoWidth && box.h > 100);
  await capture(p, "desktop-text-wrap");
  await text.last().dblclick();
  const edited = await commit("End");
  assert.equal(edited.w, box.w);
});

test("desktop edit elements splits a bilingual poster into independent shapes, letters and a repaired plate", async (t) => {
  const { p, click, saved, read, context } = await setup(t);
  await p.setViewportSize({ width: 1728, height: 906 });
  const network = [];
  await context.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (/^https?:/.test(url.protocol) && url.hostname !== "127.0.0.1") {
      network.push(url.origin);
      return route.abort();
    }
    return route.continue();
  });
  const encoded = await p.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = 1200;
    c.height = 720;
    const ctx = c.getContext("2d");
    ctx.fillStyle = "#fff7ed";
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.fillStyle = "#112e5c";
    ctx.font = "bold 98px Arial";
    ctx.fillText("SUMMER SALE", 80, 150);
    ctx.font = '72px "PingFang SC", "WenQuanYi Zen Hei", sans-serif';
    ctx.fillText("夏日设计展", 90, 268);
    ctx.fillStyle = "#f25739";
    ctx.fillRect(90, 355, 590, 258);
    ctx.fillStyle = "#337ee0";
    ctx.beginPath();
    ctx.arc(936, 469, 148, 0, 2 * Math.PI);
    ctx.fill();
    return c.toDataURL().split(",")[1];
  });
  await click("new");
  await saved();
  await p
    .locator("#files")
    .setInputFiles({ name: "show.png", mimeType: "image/png", buffer: Buffer.from(encoded, "base64") });
  await p.locator(".node.image").waitFor();
  await saved();
  const original = (await read()).nodes[0];
  const toolbar = p.locator("#context");
  for (const width of [1728, 1440, 1280, 1100, 1024]) {
    await p.setViewportSize({ width, height: 906 });
    assert(await toolbar.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), "overflow " + width);
  }
  await p.setViewportSize({ width: 1728, height: 906 });
  await capture(p, "desktop-image-tools");
  await click("edit-elements", "#context");
  const act = (id) => p.locator('[data-image-action="' + id + '"]').click();
  const list = p.locator(".element-list");
  const texts = list.locator("input[type=text]");
  await act("read");
  await texts.first().waitFor({ timeout: 45000 });
  const identified = await texts.evaluateAll((inputs) => inputs.map((i) => i.value));
  assert(identified.includes("SUMMER SALE") && identified.includes("夏日设计展"), JSON.stringify(identified));
  await capture(p, "desktop-elements-found");
  const rows = await list.locator("label").allTextContents();
  assert.ok(
    rows.some((s) => s.includes("矩形")) && rows.some((s) => s.includes("椭圆")),
    JSON.stringify({ rows, identified }),
  );
  await texts.nth(identified.indexOf("SUMMER SALE")).fill("AUTUMN SALE");
  await texts.nth(identified.indexOf("夏日设计展")).fill("秋日设计展");
  await capture(p, "desktop-elements");
  await act("select-all");
  assert.ok(await p.locator('[data-image-action="apply"]').isDisabled());
  await act("select-all");
  const square = list.locator("label").filter({ hasText: "矩形" }).first();
  await square.click();
  await act("plate");
  const colors = await p.locator(".element-sheet").evaluate((el) => {
    const ctx = el.getContext("2d");
    return [
      [0.24, 0.64],
      [0.76, 0.67],
      [0.18, 0.18],
    ].map(([x, y]) => Array.from(ctx.getImageData(el.width * x, el.height * y, 1, 1).data));
  });
  assert.deepEqual(colors, [
    [242, 87, 57, 255],
    [255, 247, 237, 255],
    [255, 247, 237, 255],
  ]);
  await square.click();
  await act("apply");
  await p.locator("#modal").waitFor({ state: "hidden" });
  await saved();
  const doc = await read();
  assert.deepEqual(doc.nodes[0], original);
  assert.deepEqual(doc.nodes.map((n) => n.kind).sort(), [
    "ellipse",
    "image",
    "image",
    "rect",
    "text",
    "text",
  ]);
  assert.deepEqual(
    doc.nodes
      .filter((n) => n.kind === "text")
      .map((n) => n.text)
      .sort(),
    ["AUTUMN SALE", "秋日设计展"],
  );
  const heading = doc.nodes.find((n) => n.text === "AUTUMN SALE");
  assert.ok(heading.bold && !heading.italic, JSON.stringify(heading));
  // Chromium on Linux can map both sans and Arial to Liberation Sans. Only
  // accept that alias when the source and edited glyphs match pixel for pixel.
  if (heading.font !== "arial") {
    assert.equal(heading.font, "sans");
    const sameGlyphs = await p.evaluate(async (node) => {
      const { textFont } = await import("./textLayout.js");
      const c = document.createElement("canvas");
      c.width = 1200;
      c.height = 300;
      const ctx = c.getContext("2d");
      function draw(font) {
        ctx.clearRect(0, 0, c.width, c.height);
        ctx.font = textFont({ ...node, font, fontSize: 98 });
        ctx.fillText("SUMMER SALE", 80, 120);
        ctx.fillText(node.text, 80, 260);
        return c.toDataURL();
      }
      return draw(node.font) === draw("arial");
    }, heading);
    assert.ok(sameGlyphs, JSON.stringify(heading));
  }
  const rect = doc.nodes.find((n) => n.kind === "rect");
  const plate = doc.nodes[1];
  const circle = doc.nodes.find((n) => n.kind === "ellipse");
  assert.ok(Math.abs(rect.x - plate.x - (90 * original.w) / 1200) < 2);
  assert.ok(Math.abs(circle.w - (296 * original.w) / 1200) < 3);
  assert.equal(plate.w, original.w);
  const shape = p.locator('[data-node="' + rect.id + '"]');
  await shape.click();
  await p.keyboard.press("Shift+ArrowDown");
  await saved();
  const moved = (await read()).nodes;
  assert.deepEqual(
    moved,
    doc.nodes.map((n) => (n.id === rect.id ? { ...n, y: n.y + 10 } : n)),
  );
  await capture(p, "desktop-element-layers");
  await p.reload();
  await shape.waitFor();
  assert.deepEqual((await read()).nodes, moved);
  await p.locator(".node.text").first().dblclick();
  await p.locator(".node textarea").fill("AUTUMN");
  await p.keyboard.press("Control+Enter");
  await saved();
  assert((await read()).nodes.some((n) => n.text === "AUTUMN"));
  assert.deepEqual(network, []);
});

test("desktop edit elements crops transparent items, previews a person and cancels safely", async (t) => {
  const { p, click, saved, read } = await setup(t);
  await p.setViewportSize({ width: 1440, height: 900 });
  const [sheet, person] = await p.evaluate(async () => {
    const c = document.createElement("canvas");
    c.width = 683;
    c.height = 383;
    const ctx = c.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(48, 93, 150, 190);
    const grad = ctx.createLinearGradient(364, 60, 610, 319);
    grad.addColorStop(0, "#9949ba");
    grad.addColorStop(1, "#ee8188");
    ctx.fillStyle = grad;
    ctx.roundRect(364, 60, 246, 259, 18);
    ctx.fill();
    const sheet = c.toDataURL().split(",")[1];
    const img = new Image();
    img.src = "./templates/tool-scenes.webp";
    await img.decode();
    ctx.drawImage(img, 0, 0);
    return [sheet, c.toDataURL().split(",")[1]];
  });
  const upload = async (name, img) => {
    await p
      .locator("#files")
      .setInputFiles({ name, mimeType: "image/png", buffer: Buffer.from(img, "base64") });
    await click("edit-elements", "#context");
    await p.locator(".element-sheet").waitFor();
  };
  await click("new");
  await saved();
  const act = (id) => p.locator('[data-image-action="' + id + '"]').click();
  const rows = p.locator(".element-list label");
  await upload("items.png", sheet);
  assert.equal(await rows.count(), 2);
  await p.locator('input[name="geometry"]').uncheck();
  const view = await p.locator(".element-sheet").boundingBox();
  await p.mouse.move(view.x + 0.09 * view.width, view.y + 0.27 * view.height);
  await p.mouse.down();
  await p.mouse.move(view.x + 0.2 * view.width, view.y + 0.43 * view.height, { steps: 6 });
  await p.mouse.up();
  assert.ok((await rows.allTextContents()).some((s) => s.includes("框选")));
  await p.keyboard.press("ControlOrMeta+z");
  assert.equal(await rows.count(), 2);
  await act("apply");
  await p.locator("#modal").waitFor({ state: "hidden" });
  await saved();
  const items = (await read()).nodes;
  assert.equal(items.length, 4);
  assert.deepEqual(
    items
      .slice(2)
      .map((n) => [n.w, n.h])
      .sort(),
    [
      [150, 190],
      [246, 259],
    ],
  );
  assert.ok(items.every((n) => n.kind === "image"));
  const alphas = await p.locator(".node.image img").evaluateAll(async (imgs) =>
    Promise.all(
      imgs.map(async (img) => {
        await img.decode();
        const c = document.createElement("canvas");
        c.width = img.naturalWidth;
        c.height = img.naturalHeight;
        const ctx = c.getContext("2d");
        ctx.drawImage(img, 0, 0);
        const data = ctx.getImageData(0, 0, c.width, c.height).data;
        let count = 0;
        for (let i = 3; i < data.length; i += 4) count += data[i];
        return count;
      }),
    ),
  );
  assert.equal(alphas[1], 0);
  assert.equal(alphas[0], alphas[2] + alphas[3]);
  await click("undo");
  await saved();
  assert.equal((await read()).nodes.length, 1);
  await p.keyboard.press("Escape");
  await upload("person.png", person);
  await act("people");
  await p.locator('[data-image-action="people"][aria-pressed="true"]').waitFor({ timeout: 40000 });
  assert.ok(await rows.count());
  await capture(p, "desktop-elements-portrait");
  await act("apply");
  await p.locator("#modal").waitFor({ state: "hidden" });
  await saved();
  const changed = (await read()).nodes;
  assert.ok(changed.length >= 4);
  const subject = changed.slice(3).find((n) => n.w > 150 && n.h > 220);
  assert.ok(subject && subject.w < 683 && subject.kind === "image");
  await p.locator('[data-node="' + subject.id + '"]').click();
  await click("edit-elements", "#context");
  await act("read");
  await p.keyboard.press("Escape");
  await p.locator("#modal").waitFor({ state: "hidden" });
  assert.deepEqual((await read()).nodes, changed);
});

test("desktop restores only the selected layer, with undo, keyboard navigation and a locked copy", async (t) => {
  const { p, read, click, saved } = await setup(t);
  await p.setViewportSize({ width: 1728, height: 906 });
  await click("new");
  await saved();
  await p.keyboard.press("t");
  await p.mouse.click(540, 298);
  const edit = async (value) => {
    await p.locator(".node textarea").fill(value);
    await p.keyboard.press("Control+Enter");
    await saved();
  };
  await edit("山与海 · 第一稿");
  await p.keyboard.press("r");
  await p.mouse.click(950, 535);
  await saved();
  const draft = await read();
  const title = draft.nodes[0],
    panel = draft.nodes[1];
  const el = (id) => p.locator('[data-node="' + id + '"]');
  await el(title.id).dblclick();
  await edit("山与海 · 新标题");
  await el(panel.id).click();
  await p.keyboard.press("Shift+ArrowRight");
  await saved();
  const changed = await read();
  assert.equal(changed.nodes[1].x, panel.x + 10);
  await click("layers", ".bottom-left");
  const row = p.locator('[data-layer="' + title.id + '"]');
  await row.locator('[data-act="layer-menu"]').click();
  await menuItem(p, "图层历史").click();
  const current = p.locator(".layer-history [data-version]").first();
  await current.waitFor();
  const restore = p.locator('[data-act="restore-version"]');
  const copy = p.locator('[data-act="copy-version"]');
  assert.ok(await restore.isDisabled());
  await current.press("ArrowDown");
  await p.locator('[data-act="restore-version"]:enabled').waitFor();
  const picked = p.locator(".layer-history [aria-pressed=true]");
  assert.equal(await picked.getAttribute("data-version"), String(draft.version));
  await capture(p, "desktop-object-history");
  await restore.click();
  await saved();
  const restored = await read();
  assert.deepEqual(restored.nodes, [title, changed.nodes[1]]);
  assert.deepEqual(restored.messages, changed.messages);
  await click("undo");
  await saved();
  assert.deepEqual((await read()).nodes, changed.nodes);
  await row.locator('[data-act="lock-layer"]').click();
  await saved();
  const locked = await read();
  assert.equal(locked.nodes[0].locked, true);
  await click("more", "#context");
  await menuItem(p, "图层历史").click();
  await p.locator('.layer-history [data-version="' + draft.version + '"]').click();
  await p.locator('[data-act="copy-version"]:enabled').waitFor();
  assert.ok(await restore.isDisabled());
  await copy.click();
  await saved();
  const fresh = await read();
  assert.equal(fresh.nodes.length, 3);
  assert.deepEqual(fresh.nodes.slice(0, 2), locked.nodes);
  assert.equal(fresh.nodes[2].text, title.text);
  assert.notEqual(fresh.nodes[2].id, title.id);
  assert.equal(fresh.nodes[2].locked, undefined);
  assert.equal(fresh.pages.length, 1);
});

test("desktop layer search can jump across pages, preserve visibility and match long text by keyboard", async (t) => {
  const { p, read, click, saved } = await setup(t);
  await p.setViewportSize({ width: 1440, height: 900 });
  await click("new");
  await saved();
  const createTitle = async (message) => {
    await p.keyboard.press("t");
    await p.mouse.click(765, 348);
    await p.locator(".node textarea").fill(message);
    await p.keyboard.press("Control+Enter");
    await saved();
  };
  await createTitle("山与海 · 第一版海报\n在山峰旁边看大海，计划在周末与伙伴一起徒步。\nSUMMER EXHIBITION");
  const first = await read();
  const layer = first.nodes[0];
  const newPage = p.getByRole("button", { name: "新建标签页" });
  await newPage.click();
  await p.getByRole("tab", { name: "页面 2", selected: true }).waitFor();
  await createTitle("山与海 · 第二版海报");
  const second = await read();
  await click("layers", ".bottom-left");
  const search = p.getByLabel("搜索图层");
  await search.fill("山与海");
  const jumps = p.locator("#layer-panel [data-other-page]");
  assert.equal(await jumps.count(), 1);
  await capture(p, "desktop-layer-search");
  await search.fill("exhibition");
  assert.equal(await jumps.count(), 1);
  await search.press("ArrowDown");
  assert(await jumps.evaluate((el) => document.activeElement === el));
  assert.equal((await read()).pageId, second.pageId);
  await p.keyboard.press("Enter");
  await p.getByRole("tab", { name: "页面 1", selected: true }).waitFor();
  await saved();
  assert.equal((await read()).pageId, first.pageId);
  const selected = p.locator("#layer-panel .layer.on");
  assert.equal(await selected.getAttribute("data-layer"), layer.id);
  assert.equal(await search.inputValue(), "exhibition");
  await click("hide-layer", "#layer-panel");
  await saved();
  await search.fill("第二版");
  await jumps.click();
  await saved();
  assert.equal((await read()).pageId, second.pageId);
  await search.fill("第一版");
  await search.press("Enter");
  await saved();
  const result = await read();
  assert.equal(result.pageId, first.pageId);
  assert.equal(result.nodes[0].hidden, true);
  assert.deepEqual(result.pages.find((r) => r.id === second.pageId).nodes, second.nodes);
  await search.fill("不会匹配");
  await p.getByText("未找到图层", { exact: true }).waitFor();
  await search.fill("");
  assert.equal(await jumps.count(), 0);
});

test("desktop publish picks highlights and cover, previews, remixes only selected pixels, and revokes a link", async (t) => {
  const { p, click, saved, read, context } = await setup(t, undefined, true);
  const open = async () => {
    await click("share");
    await p.getByRole("tab", { name: "发布", exact: true }).click();
    await p.locator("[data-publish]").click();
    await p.locator(".publish-layout").waitFor();
  };
  await click("new");
  await saved();
  await open();
  assert(await p.locator("[data-confirm]").isDisabled());
  await p.keyboard.press("Escape");
  await p.locator("#files").setInputFiles(sample);
  await p.locator(".node.image").waitFor();
  await p
    .locator("#files")
    .setInputFiles(fileURLToPath(new URL("../public/templates/juju.webp", import.meta.url)));
  await p.locator(".node.image").nth(1).waitFor();
  await saved();
  const source = await read();
  await open();
  await p.locator(".publish-grid button").nth(2).click();
  await p.locator("[aria-label='设为封面 2']").click();
  await p.getByRole("textbox", { name: "标题" }).fill("光影两面");
  await p.getByPlaceholder("简要描述你的作品").fill("从雪山到海岸，一组关于光和色彩的旅行海报。");
  await p.locator(".publish-hero img").waitFor();
  await capture(p, "desktop-publish");
  await p.locator("[data-preview]").click();
  await p.locator(".publish-preview img").first().waitFor();
  await capture(p, "desktop-work");
  assert.equal(await p.locator(".work-show output").innerText(), "2 / 2");
  await p.locator(".work-display").press("ArrowLeft");
  assert.equal(await p.locator(".work-show output").innerText(), "1 / 2");
  await p.locator("[data-return]").click();
  await p.getByPlaceholder("简要描述你的作品").fill("亮点与封面 · <img src=x>");
  await p.locator("[data-confirm]").click();
  const link = p.getByLabel("分享链接");
  await link.waitFor();
  const url = await link.inputValue();
  assert.equal(new URL(url).pathname, "/work.html");
  assert(!url.includes(source.id));
  const other = await context.newPage();
  await other.goto(url);
  await other.locator(".work-current img").waitFor();
  assert.equal(await other.locator(".work-show h1").innerText(), "光影两面");
  assert.equal(await other.locator(".work-show header p").innerText(), "亮点与封面 · <img src=x>");
  assert.equal(await other.locator(".work-show header p img").count(), 0);
  const download = other.waitForEvent("download");
  await other.locator("[data-save-work]").click();
  const html = await readFile(await (await download).path(), "utf8");
  assert(
    html.includes("data:image/webp;base64,") &&
      !html.includes("api/assets/") &&
      !html.includes("<img src=x>"),
  );
  await other.locator("[data-remix]").click();
  await other.locator(".node.image").nth(1).waitFor();
  assert.notEqual(new URL(other.url()).searchParams.get("pac_target"), source.id);
  assert.equal((await read()).version, source.version);
  const profile = await context.newPage();
  await profile.goto(new URL("/?art_view=profile", url).href);
  await profile.locator(".profile-publication").waitFor();
  assert.equal(await profile.locator(".profile-publication").getAttribute("href"), url);
  await profile.close();
  await p.getByRole("tab", { name: "发布" }).click();
  await p.locator("[data-withdraw]").click();
  await p.locator("[data-withdraw]").click();
  await p.getByRole("button", { name: "去发布" }).waitFor();
  await other.goto(url);
  await other.getByText("返回 PAC Art").waitFor();
  assert.equal(await other.locator(".work-show").count(), 0);
  await other.close();
});

test("desktop authoring switches between five modes and Agent Plus produces editable slides and websites", async (t) => {
  const deck = {
    title: "海湾手记",
    accent: "#1d594b",
    pages: [
      { title: "在海湾看见四季", label: "海湾手记   /   自然观察", points: ["沿潮间带，记录风与水的变化。"] },
      {
        title: "同一片滩涂的三个时刻",
        label: "现场观察",
        points: ["日出前，潮水覆盖礁石。", "正午退潮，水洼间显露出大片海草。", "傍晚，归巢的水鸟越过栈桥。"],
      },
      { title: "下次观察从哪里开始？", label: "现场观察", points: ["带一本手记，从最近的岸线开始。"] },
    ],
  };
  const { p, click, ask, plans, renders, saved, read } = await replayDesign(t, [
    "请查看演示文稿。\nDECK|" + JSON.stringify(deck),
    fixture.prototype,
    fixture.film,
  ]);
  await click("new");
  await p.locator("#viewport").waitFor();
  const option = (key) => p.locator('#art-modes [data-option="' + key + '"]');
  const choose = async (key) => {
    await click("mode");
    await option(key).click();
  };
  const prompt = p.locator("#prompt");
  await prompt.fill("海湾的光线随潮汐变换");
  await click("mode");
  assert.equal(await p.locator("#art-modes button").count(), 5);
  await capture(p, "desktop-modes");
  await p.keyboard.press("ArrowDown");
  await p.keyboard.press("Enter");
  await p.locator(".mode").filter({ hasText: "Agent Plus" }).waitFor();
  await choose("image");
  assert.equal(await p.locator("#compose").getAttribute("data-kind"), "image");
  await click("attach", "#compose");
  const [picker] = await Promise.all([p.waitForEvent("filechooser"), menuItem(p, "上传图片").click()]);
  await picker.setFiles(sample);
  await p.locator(".attachment img").waitFor();
  for (const key of ["video", "film", "chat", "plus"]) {
    await choose(key);
    assert.equal(await prompt.inputValue(), "海湾的光线随潮汐变换");
    assert.equal(await p.locator(".attachment img").count(), 1);
  }
  await click("remove-ref");
  assert.equal(plans.length + renders.length, 0);
  await ask("将海湾手记做成三页 PPT");
  await p.locator(".art-deck").waitFor();
  assert.equal(JSON.parse(plans[0].context).designSkill.output, "editable-presentation");
  await click("deck-play");
  await p.locator(".deck-stage canvas").waitFor();
  await capture(p, "desktop-agent-plus");
  await p.keyboard.press("ArrowRight");
  assert.equal(await p.locator(".deck-pager output").innerText(), "2 / 3");
  await click("close", "#modal");
  await click("deck-insert");
  await p.locator("#page-tabs [data-page]").nth(3).waitFor();
  await saved();
  const doc = await read();
  assert.equal(doc.pages.length, 4);
  assert.equal(doc.messages.at(-1).job.deckPages.length, 3);
  assert(doc.nodes.some((n) => n.kind === "text" && n.text === "在海湾看见四季"));
  await p.reload();
  await p.locator(".art-deck").waitFor();
  await click("deck-insert");
  assert.equal(await p.locator("#page-tabs [data-page]").count(), 4);
  const [download] = await Promise.all([p.waitForEvent("download"), click("deck-save")]);
  assert.equal(download.suggestedFilename(), "海湾手记.pptx");
  const bytes = await readFile(await download.path());
  assert.equal(bytes.subarray(0, 2).toString(), "PK");
  assert(bytes.includes(Buffer.from("ppt/slides/slide3.xml")));
  await choose("plus");
  await ask("制作可以点击的网页，展示岛时和添加日程的流程");
  await p.locator(".prototype-card").waitFor();
  assert.equal(JSON.parse(plans[1].context).designSkill.viewport, "web");
  await choose("film");
  await ask("做一段计时器产品展示");
  await p.locator("[data-act=film-play]").waitFor();
  assert.equal(JSON.parse(plans[2].context).designSkill.film, "product-3d");
  assert.equal(renders.length, 0);
});

test("desktop preview quotes each ACO operation and does not post a cancelled draft", async (t) => {
  const posts = [];
  const { p, click } = await setup(t, async (r) => {
    if (r.request().method() !== "GET") posts.push(r.request().url());
    await r.fulfill({
      json: {
        ...caps,
        preview: true,
        agents: [
          {
            instanceId: "planner",
            name: "PAC Router",
            models: ["draft-model"],
            defaultModel: "draft-model",
            preferred: true,
            rates: { "draft-model": { input: 0.05, output: 0.25 } },
          },
        ],
        image: {
          ...caps.image,
          order: ["router"],
          router: { ...caps.image.router, defaultResolution: "2K" },
        },
        video: {
          ...caps.video,
          usdPerSecond: { "720p": 0.03 },
          defaultResolution: "720p",
          defaultDuration: 5,
        },
      },
    });
  });
  await p.locator(".provider").filter({ hasText: "PAC Router" }).waitFor();
  await click("new");
  await p.locator("#viewport").waitFor();
  await p.locator("#prompt").fill("做一张创作海报");
  for (const [key, quote] of [
    ["chat", "draft-model"],
    ["image", "预计 $1.00"],
    ["video", "预计 $0.15"],
  ]) {
    if (key !== "chat") {
      await click("mode");
      await p.locator('#art-modes [data-option="' + key + '"]').click();
    }
    await click("send");
    assert((await p.locator("#modal p").innerText()).includes(quote));
    await click("close", "#modal");
    assert.equal(await p.locator("#prompt").inputValue(), "做一张创作海报");
  }
  assert.deepEqual(posts, []);
});

test("desktop Router accepts model-specific video, image and audio inputs only after review", async (t) => {
  const staged = [],
    generations = [];
  const seed = {
    ...caps.video,
    model: "seedance-2.5",
    modes: [...caps.video.modes, "reference-to-video", "video-to-video", "video-extend", "draft-to-video"],
    maxReferenceVideos: 10,
    maxReferenceAudios: 10,
    maxReferenceImages: 30,
    optionalReferencePrompt: true,
    inputVideoCap: 30,
    defaultDuration: 4,
    durations: [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
    auto: true,
    upTo: true,
    audio: true,
    audioDefault: false,
    resolutions: ["480p", "720p", "1080p", "4k"],
    defaultResolution: "480p",
    usdPerSecond: { "480p": 0.12, "720p": 0.26, "1080p": 0.65, "4k": 1.02 },
  };
  let video;
  const paused = Promise.withResolvers();
  let waitUpload = true;
  t.after(() => paused.resolve());
  const { p, click, read, saved } = await setup(t, async (r) => {
    const request = r.request(),
      path = new URL(request.url()).pathname;
    if (path.endsWith("/art"))
      return r.fulfill({ json: { ...caps, preview: true, videoModels: [caps.video, seed] } });
    if (path.endsWith("/references")) {
      staged.push({ headers: request.headers(), length: request.postDataBuffer()?.length });
      if (waitUpload && staged.length === 2) {
        await paused.promise;
        return r.abort().catch(() => {});
      }
      return r.fulfill({ json: { id: "pac-input-" + staged.length } });
    }
    if (path.endsWith("/generate")) {
      generations.push(request.postDataJSON());
      return r.fulfill({ json: { id: "pac-media-mixed" } });
    }
    if (path.endsWith("/video")) return r.fulfill({ contentType: "video/webm", body: video });
    return r.fulfill({ json: { status: "completed", renderer: "router", model: seed.model } });
  });
  await click("new");
  await p.locator("#viewport").waitFor();
  video = await sampleVideo(p);
  await click("mode");
  await p.locator('#art-modes [data-option="video"]').click();
  await click("preferences");
  await p.locator('#preferences [data-media-id="seedance-2.5"]').click();
  await click("generation-options");
  await p.locator('#preferences [data-video-group="video-to-video"]').click();
  await p.locator("#preferences [data-video-audio]").click();
  assert.equal(await p.locator("#preferences [data-video-audio]").getAttribute("aria-checked"), "true");
  await capture(p, "desktop-router-edit-settings");
  await p.locator('#preferences [data-option="resolution"][data-value="1080p"]').click();
  await click("attach");
  await p.locator("#files").setInputFiles([
    { name: "source.webm", mimeType: "video/webm", buffer: video },
    { name: "reference.webp", mimeType: "image/webp", buffer: await readFile(sample) },
    {
      name: "sample.wav",
      mimeType: "audio/wav",
      buffer: Buffer.from(encodeWav(new Float32Array(16_000))),
    },
  ]);
  await p.locator("#compose .attachment").nth(2).waitFor();
  const chips = p.locator("#compose .attachment");
  assert.equal(await chips.first().getAttribute("draggable"), "true");
  await chips.nth(2).dragTo(chips.first());
  assert.equal(await chips.first().locator(".input-audio").count(), 1);
  await chips.nth(1).press("Alt+ArrowRight");
  assert.equal(await chips.nth(2).locator("video").count(), 1);
  assert(await chips.nth(2).evaluate((el) => el === document.activeElement));
  await click("send");
  assert.match(await p.locator("#modal p").innerText(), /仅使用所选素材/);
  const review = p.locator("#modal .review-refs [data-review]");
  assert.deepEqual(await review.allTextContents(), ["音频 1", "图片 1", "视频 1"]);
  await review.first().click();
  const listen = p.locator("#modal .review-player audio[controls]");
  await listen.evaluate(async (audio) => {
    audio.muted = true;
    await audio.play();
  });
  assert(await listen.evaluate((audio) => audio.duration > 0 && !audio.paused));
  await review.nth(2).click();
  await p.locator("#modal .review-player video[controls]").waitFor();
  assert.equal(await listen.count(), 0);
  await capture(p, "desktop-router-review");
  await review.nth(1).click();
  await p.locator("#modal .review-player img").waitFor();
  assert.equal(await p.locator("#modal .review-player video").count(), 0);
  await click("cancel", "#modal");
  assert.equal(staged.length, 0);
  await p.locator("#prompt").fill("把视频背景换成湖畔，保留原来的运镜。");
  await capture(p, "desktop-router-inputs");
  await click("send");
  const description = await p.locator("#modal p").innerText();
  for (const word of ["1080p", "1 张参考图", "1 段视频", "1 段音频", "带声音", "预留上限"])
    assert(description.includes(word), description);
  await click("cancel", "#modal");
  assert.equal(staged.length, 0);
  assert.equal(generations.length, 0);
  await click("send");
  await click("ok", "#modal");
  await p.locator(".reference-progress output").filter({ hasText: "1 / 3" }).waitFor();
  await capture(p, "desktop-router-upload");
  await click("stop-upload", "#modal");
  await p.locator("#toast").filter({ hasText: "已取消上传" }).waitFor();
  paused.resolve();
  waitUpload = false;
  assert.equal(staged.length, 2);
  staged.length = 0;
  assert.equal(generations.length, 0);
  assert.equal((await read()).messages.length, 0);
  assert.equal(await p.locator("#compose .attachment").count(), 3);
  assert.match(await p.locator("#prompt").inputValue(), /湖畔/);
  await click("send");
  await click("ok", "#modal");
  await p.locator(".node.video").waitFor();
  await saved();
  assert.deepEqual(
    staged.map((x) => x.headers["content-type"]),
    ["audio/wav", "image/webp", "video/webm"],
  );
  assert(
    staged.every(
      (x) =>
        x.headers["x-art-model"] === seed.model &&
        x.headers["x-art-revision"] === caps.revision &&
        x.headers["x-art-kind"] === "video" &&
        x.length > 0,
    ),
  );
  assert.equal(generations.length, 1);
  const [payload] = generations;
  assert.equal(payload.model, seed.model);
  assert.equal(payload.mode, "video-to-video");
  assert.equal(payload.resolution, "1080p");
  assert.equal(payload.audio, true);
  assert.deepEqual(payload.references, ["pac-input-1", "pac-input-2", "pac-input-3"]);
  const doc = await read();
  assert(!JSON.stringify(doc).includes("pac-input-"));
  const last = doc.messages.at(-1);
  assert.equal(last.job.mediaModel, seed.model);
  assert.equal(last.job.mediaMode, "video-to-video");
  assert.equal(last.refs.length, 3);
  assert.deepEqual(
    last.refs.map((id) => id.split(".").at(-1)),
    ["wav", "webp", "webm"],
  );
  await click("extend", "#context");
  await p.locator("#modal [data-clip-model=frame]").waitFor();
  await capture(p, "desktop-video-extend");
  await p.locator('#modal [data-clip-model="0"]').click();
  await p.locator("#dock .attachment video").waitFor();
  await click("send", "#dock");
  assert((await p.locator("#modal p").innerText()).includes(seed.model));
  await click("cancel", "#modal");
  assert.equal(generations.length, 1);
  assert.equal(staged.length, 3);
  await p.reload();
  await p.locator(".node.video").waitFor();
  assert.equal(generations.length, 1);
});

test("desktop Router quality controls preserve the exact original and restore a reviewed draft", async (t) => {
  const requests = [];
  const original = await readFile(sample);
  const gpt = {
    id: "gpt-image-2.6-flare",
    modes: ["text-to-image", "image-to-image"],
    ratios: ["1:1", "16:9", "9:16"],
    maxReferences: 16,
    prices: {},
    defaultResolution: null,
    qualities: ["auto", "low", "medium", "high"],
    backgrounds: ["auto", "transparent", "opaque"],
    formats: ["png", "jpeg", "webp"],
    imageHolds: { lowOutput: 0.01, output: 0.1, input: 0.02, lowInput: 0.005 },
    upTo: true,
  };
  const { p, click, saved, read } = await setup(t, async (r) => {
    const req = r.request(),
      path = new URL(req.url()).pathname;
    if (path.endsWith("/art"))
      return r.fulfill({
        json: {
          ...caps,
          preview: true,
          image: { ...caps.image, order: ["router"], models: [caps.image.router, gpt] },
        },
      });
    if (path.endsWith("/generate")) {
      requests.push(req.postDataJSON());
      return r.fulfill({ json: { id: "pac-media-original" } });
    }
    if (path.endsWith("/image")) return r.fulfill({ contentType: "image/webp", body: original });
    return r.fulfill({ json: { status: "completed", renderer: "router", model: gpt.id } });
  });
  await click("new");
  await p.locator("#viewport").waitFor();
  await click("mode");
  await p.locator('#art-modes [data-option="image"]').click();
  await click("preferences");
  await p.locator('#preferences [data-media-id="gpt-image-2.6-flare"]').click();
  await click("generation-options");
  const native = (key) => p.locator('#preferences [data-native="' + key + '"]');
  await native("background").selectOption("transparent");
  await native("format").selectOption("png");
  await p.locator('#preferences [data-native=size][data-value="1536x1024"]').click();
  await p.locator('#preferences [data-native="quality"][data-value="high"]').click();
  await capture(p, "desktop-router-native");
  await p.locator("#preferences .local-output summary").click();
  await capture(p, "desktop-router-quality");
  await p.locator('#preferences [data-output-preset="1"]').click();
  await p.locator("#prompt").fill("高山度假海报，青绿色雪峰。");
  await click("send");
  const msg = await p.locator("#modal p").innerText();
  assert(msg.includes("$0.20"), msg);
  await click("ok", "#modal");
  await p.locator(".node.image").waitFor();
  await saved();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].model, gpt.id);
  assert.equal(requests[0].quality, "high");
  assert.equal(requests[0].size, "1536x1024");
  assert.equal(requests[0].format, "png");
  assert.equal(requests[0].background, "transparent");
  assert(!requests[0].ratio);
  const doc = await read(),
    m = doc.messages.at(-1);
  assert.equal(m.job.settings.quality, "high");
  assert.equal(m.job.output.w, 1536);
  assert.notEqual(m.original, m.result);
  assert.deepEqual(
    await (await p.request.get(new URL("api/assets/" + m.original, p.url()).href)).body(),
    original,
  );
  await p.reload();
  await p.locator(".assistant-message .result").waitFor();
  await click("layers");
  await click("generated-files", "#layer-panel");
  const panel = p.locator("#generated-files");
  await panel.locator("input").fill("gpt image");
  await panel.locator("[data-file]").waitFor();
  const fileDownload = p.waitForEvent("download");
  await panel.locator("[data-overview-action=download]").click();
  assert.deepEqual(await readFile(await (await fileDownload).path()), original);
  await panel.locator("[data-overview-action=details]").click();
  await p.locator(".render-details [data-act=canvas-file], #modal [data-act=canvas-file]").first().waitFor();
  await p.keyboard.press("Escape");
  await panel.locator("[data-overview-action=close]").click();
  await p.locator(".assistant-message").last().hover();
  await click("generation-details");
  await p.locator(".render-details img").waitFor();
  assert((await p.locator(".render-details").innerText()).includes("1536 × 1024"));
  await capture(p, "desktop-generation-details");
  const download = p.waitForEvent("download");
  await click("model-file", "#modal");
  assert.deepEqual(await readFile(await (await download).path()), original);
  await click("restore-parameters", "#modal");
  await p.locator("#dock #prompt").waitFor();
  assert.equal(await p.locator("#prompt").inputValue(), m.job.prompt);
  await click("generation-options");
  assert.equal(await native("background").inputValue(), "transparent");
  assert.equal(await native("format").inputValue(), "png");
  assert.equal(
    await p.locator("#preferences [data-native=size][aria-pressed=true]").getAttribute("data-value"),
    "1536x1024",
  );
  assert.equal(
    await p.locator("#preferences [data-native=quality][aria-pressed=true]").getAttribute("data-value"),
    "high",
  );
  assert.equal(requests.length, 1);
});

test("desktop Router sends a matching mask and preserves pixels outside the selected area", async (t) => {
  const requests = [];
  const image = {
    id: "gemini-nano-banana-3",
    mask: true,
    maskHold: 0.7,
    maxReferences: 14,
    modes: ["text-to-image", "image-to-image", "upscale"],
    defaultResolution: "1K",
    prices: { "1K": 0.03, "2K": 0.04, "4K": 0.1, "8K": 0.33 },
    ratios: ["1:1", "4:3", "16:9"],
  };
  let red;
  const { p, click, saved, read } = await setup(t, async (r) => {
    const req = r.request(),
      path = new URL(req.url()).pathname;
    if (path.endsWith("/art"))
      return r.fulfill({
        json: {
          ...caps,
          preview: true,
          image: { ...caps.image, models: [image], router: image, model: image.id, order: ["router"] },
        },
      });
    if (path.endsWith("/generate")) {
      requests.push(req.postDataJSON());
      return r.fulfill({ json: { id: "pac-media-mask" } });
    }
    if (path.endsWith("/image")) return r.fulfill({ contentType: "image/png", body: red });
    return r.fulfill({ json: { status: "completed", renderer: "router", model: image.id } });
  });
  red = Buffer.from(
    await p.evaluate(() => {
      const c = document.createElement("canvas"),
        ctx = c.getContext("2d");
      ctx.fillStyle = "#ff0000";
      ctx.fillRect(0, 0, c.width, c.height);
      return c.toDataURL().split(",")[1];
    }),
    "base64",
  );
  await p.locator('.shortcuts [data-id="edit"]').click();
  await p.locator(".tool-drop input").setInputFiles(sample);
  const b = await p.locator(".crop-area canvas").boundingBox();
  await p.mouse.move(b.x + 0.2 * b.width, b.y + 0.3 * b.height);
  await p.mouse.down();
  await p.mouse.move(b.x + 0.7 * b.width, b.y + 0.6 * b.height, { steps: 6 });
  await p.mouse.up();
  await p.getByLabel("局部修改描述").fill("将选区替换成红色");
  await click("confirm", "#modal");
  await p.locator(".attachment img").waitFor();
  await click("generation-options");
  assert.equal(await p.locator("#preferences [data-native=maskStyle]").inputValue(), "mask");
  await p.locator("#preferences [data-native=thinkingLevel]").selectOption("medium");
  assert.equal(await p.locator('#preferences [data-option=resolution][data-value="4K"]').count(), 0);
  await click("close-options");
  await click("send");
  const review = await p.locator("#modal p").innerText();
  assert(review.includes("$0.70") && review.includes("蒙版"), review);
  await click("ok", "#modal");
  await p.locator(".node.image").nth(1).waitFor();
  await saved();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].thinkingLevel, "medium");
  assert.match(requests[0].mask, /^data:image\/png/);
  const m = (await read()).messages.at(-1);
  assert(m.original && m.original !== m.result);
  const [first, mask, out] = await p.evaluate(
    async (sources) =>
      Promise.all(
        sources.map(async (src) => {
          const img = new Image();
          img.src = src;
          await img.decode();
          const c = document.createElement("canvas");
          c.width = img.naturalWidth;
          c.height = img.naturalHeight;
          const ctx = c.getContext("2d");
          ctx.drawImage(img, 0, 0);
          return {
            w: c.width,
            h: c.height,
            corner: [...ctx.getImageData(1, 1, 1, 1).data],
            inside: [...ctx.getImageData(c.width * 0.45, c.height * 0.45, 1, 1).data],
          };
        }),
      ),
    [requests[0].references[0], requests[0].mask, "api/assets/" + m.result],
  );
  assert.equal(first.w, mask.w);
  assert.equal(first.h, mask.h);
  assert.deepEqual(mask.corner, [0, 0, 0, 255]);
  assert.deepEqual(mask.inside, [255, 255, 255, 255]);
  assert.deepEqual(first.corner, out.corner);
  assert.deepEqual(out.inside, [255, 0, 0, 255]);
  assert(!JSON.stringify(m).includes("data:image/"));
});

test("desktop Router keeps Seedance drafting and 4K finalization as separate confirmations", async (t) => {
  const requests = [];
  const seed = {
    ...caps.video,
    model: "seedance-2.5",
    draft: true,
    modes: [...caps.video.modes, "draft-to-video"],
    defaultDuration: 4,
    durations: [4, 5, 6],
    auto: true,
    upTo: true,
    audio: true,
    audioDefault: false,
    resolutions: ["480p", "720p", "1080p", "4k"],
    defaultResolution: "480p",
    usdPerSecond: { "480p": 0.12, "720p": 0.26, "1080p": 0.65, "4k": 1.02 },
  };
  let clip;
  const { p, click, saved, read } = await setup(t, async (r) => {
    const req = r.request(),
      path = new URL(req.url()).pathname;
    if (path.endsWith("/art"))
      return r.fulfill({ json: { ...caps, preview: true, video: seed, videoModels: [seed] } });
    if (path.endsWith("/generate")) {
      requests.push(req.postDataJSON());
      return r.fulfill({ json: { id: "pac-media-draft" + requests.length } });
    }
    if (path.endsWith("/video")) return r.fulfill({ contentType: "video/webm", body: clip });
    return r.fulfill({
      json: {
        status: "completed",
        renderer: "router",
        model: seed.model,
        canFinalize: requests.length === 1,
      },
    });
  });
  await click("new");
  await p.locator("#viewport").waitFor();
  clip = await sampleVideo(p);
  await click("mode");
  await p.locator('#art-modes [data-option="video"]').click();
  await click("generation-options");
  await p.locator("#preferences .advanced-video summary").click();
  await p.locator("#preferences [data-native=draft]").selectOption("true");
  const slider = p.locator("#preferences [data-video-time]");
  await slider.press("Home");
  for (let n = 0; n < 6 && (await slider.getAttribute("aria-valuetext")) !== "6s"; n++)
    await slider.press("ArrowRight");
  assert.equal(await slider.getAttribute("aria-valuetext"), "6s");
  await click("close-options");
  await p.locator("#prompt").fill("湖面伴随微风泛起涟漪");
  await click("send");
  assert((await p.locator("#modal p").innerText()).includes("480p"));
  await click("ok", "#modal");
  await p.locator(".node.video").waitFor();
  await saved();
  assert.equal(requests[0].draft, true);
  assert.equal(requests[0].resolution, "480p");
  await p.reload();
  await p.locator(".assistant-message").last().hover();
  await click("finish-draft");
  await p.locator('#modal [data-final-size="4k"]').waitFor();
  await capture(p, "desktop-router-draft");
  await p.locator('#modal [data-final-size="4k"]').click();
  await p.locator("#modal [data-act=ok]").waitFor();
  const confirm = await p.locator("#modal p").innerText();
  assert(confirm.includes("$6.12") && confirm.includes("草稿"), confirm);
  await click("cancel", "#modal");
  assert.equal(requests.length, 1);
  await p.locator(".assistant-message").last().hover();
  await click("finish-draft");
  await p.locator('#modal [data-final-size="4k"]').click();
  await click("ok", "#modal");
  await p
    .locator(".node.video")
    .nth(1)
    .waitFor({ timeout: 5000 })
    .catch(async (error) => {
      throw Error(
        [
          error.message,
          requests.length,
          (await read()).messages.map((m) => m.job?.state).join("|"),
          await p.locator("body").innerText(),
        ].join("\n"),
      );
    });
  await saved();
  assert.equal(requests.length, 2);
  assert.equal(requests[1].draftJob, "pac-media-draft1");
  assert.equal(requests[1].mode, "draft-to-video");
  assert.equal(requests[1].resolution, "4k");
  assert(!requests[1].duration && !requests[1].references && !requests[1].draft);
  const doc = await read();
  assert.equal(doc.messages.at(-1).job.draftOf, doc.messages[1].id);
});

test("desktop Router first and last frame order survives typed upload, swap and mode changes", async (t) => {
  const requests = [];
  const model = {
    ...caps.video,
    model: "veo-3.1",
    defaultResolution: "720p",
    defaultDuration: 4,
    usdPerSecond: { "720p": 0.2 },
    modes: [...caps.video.modes, "reference-to-video"],
    maxReferenceImages: 3,
    refSeconds: 8,
    durations: [4, 6, 8],
  };
  const { p, click } = await setup(t, (r) => {
    const req = r.request();
    if (req.method() === "POST") requests.push(req.url());
    return r.fulfill({ json: { ...caps, preview: true, video: model, videoModels: [model] } });
  });
  await click("new");
  await p.locator("#viewport").waitFor();
  await click("mode");
  await p.locator('#art-modes [data-option="video"]').click();
  const slot = (kind) => p.locator('#compose [data-ref-type="' + kind + '"]');
  const load = async (kind, file) => {
    await slot(kind).click();
    await menuItem(p, "上传图片").click();
    assert.equal(
      await p.locator("#files").getAttribute("accept"),
      "image/png,image/jpeg,image/webp,image/gif",
    );
    await p.locator("#files").setInputFiles(file);
  };
  await slot("image").waitFor();
  assert.equal(await slot("video").count(), 0);
  await click("generation-options");
  await p.locator("[data-video-group=frames]").click();
  await p.locator("#video-time").press("End");
  assert.equal(await p.locator("#video-time").getAttribute("aria-valuetext"), "8s");
  await click("close-options");
  await load("end", sample);
  const attachments = p.locator("#compose .attachment");
  await attachments.first().waitFor();
  assert.equal(await attachments.first().locator("small").innerText(), "尾帧");
  const src = (i) => attachments.nth(i).locator("img").getAttribute("src");
  const end = await src(0);
  await p.locator("#prompt").fill("从高山松林平滑过渡到一张清晨的明信片");
  await click("send");
  await p.getByText("已添加尾帧，请再添加首帧。", { exact: true }).waitFor();
  assert.equal(await p.locator("#modal[open]").count(), 0);
  await load("start", sample.replace("alpine.webp", "palm.webp"));
  await attachments.nth(1).waitFor();
  const start = await src(0);
  assert.notEqual(start, end);
  assert.equal(await src(1), end);
  await click("swap-frames");
  assert.equal(await src(0), end);
  assert.equal(await src(1), start);
  await capture(p, "desktop-router-frames");
  await click("remove-ref", "#compose");
  await slot("start").waitFor();
  assert.equal(await src(0), start);
  await load("start", sample);
  await attachments.nth(1).waitFor();
  await click("generation-options");
  await p.locator("[data-video-group=references]").click();
  assert.deepEqual(await attachments.locator("small").allTextContents(), ["参考 1", "参考 2"]);
  assert.equal(await p.locator("#preferences output").innerText(), "8s");
  await click("close-options");
  await click("send");
  const info = await p.locator("#modal p").innerText();
  assert(info.includes("8 秒") && info.includes("2 张参考图") && info.includes("$1.60"), info);
  await click("cancel", "#modal");
  await click("video-library");
  await p.locator('.kit-shelf [role="tab"][aria-selected=true]').filter({ hasText: "角色" }).waitFor();
  assert.equal(requests.length, 0);
});

for (const failAt of [0, 3])
  test(
    "desktop Router ten-image batch from home " +
      (failAt ? "stops on a rejected request" : "uses exactly one reviewed batch"),
    async (t) => {
      const requests = [];
      const original = await readFile(sample);
      const router = { ...caps.image.router, prices: { "2K": 0.125 }, defaultResolution: "2K" };
      const { p, click, saved, read } = await setup(t, (r) => {
        const req = r.request(),
          path = new URL(req.url()).pathname;
        if (path.endsWith("/art"))
          return r.fulfill({
            json: {
              ...caps,
              preview: true,
              image: { ...caps.image, order: ["router"], router, models: [router] },
            },
          });
        if (path.endsWith("/generate")) {
          requests.push(req.postDataJSON());
          if (requests.length === failAt) return r.fulfill({ status: 422, json: { error: "额度不足" } });
          return r.fulfill({ json: { id: "pac-media-batch-" + requests.length } });
        }
        if (path.endsWith("/image")) return r.fulfill({ contentType: "image/webp", body: original });
        return r.fulfill({ json: { status: "completed", renderer: "router", model: router.id } });
      });
      await click("media-mode");
      await click("mode");
      await p.locator('#art-modes [data-option="image"]').click();
      await click("generation-options");
      assert.equal(await p.locator("#preferences .batch-counts button").count(), 10);
      await p.locator('#preferences [data-native=count][data-value="10"]').click();
      await p.locator("#prompt").fill("雪山滑雪季活动海报，简洁蓝白配色");
      await click("send");
      const info = await p.locator("#modal p").innerText();
      assert(info.includes("$1.25") && info.includes("10 次生成") && info.includes("10 张"), info);
      if (!failAt) await capture(p, "desktop-router-batch");
      await click("cancel", "#modal");
      assert.equal(requests.length, 0);
      assert(!p.url().includes("pac_target"));
      await click("send");
      await click("ok", "#modal");
      await p.locator("#viewport").waitFor();
      await p
        .locator(".node.image")
        .nth((failAt ? failAt - 1 : 10) - 1)
        .waitFor({ timeout: 25000 });
      await saved();
      const data = await read();
      assert.equal(requests.length, failAt || 10);
      assert.equal(data.messages.filter((m) => m.job?.state === "failed").length, failAt ? 1 : 0);
      assert.equal(data.nodes.filter((n) => n.kind === "image").length, failAt ? failAt - 1 : 10);
      assert(requests.every((r) => r.model === router.id && !r.count));
      await p.reload();
      await p.locator(".node.image").first().waitFor();
      assert.equal(requests.length, failAt || 10);
    },
  );

test("desktop Router model-returned last frame is saved, downloadable and reusable without another submission", async (t) => {
  const original = await readFile(sample),
    requests = [];
  const m = {
    ...caps.video,
    model: "happywan",
    returnLastFrame: true,
    watermark: true,
    defaultDuration: 5,
    defaultResolution: "720p",
    usdPerSecond: { "720p": 0.1 },
  };
  let clip;
  const { p, click, saved, read } = await setup(t, (r) => {
    const req = r.request(),
      pathname = new URL(req.url()).pathname;
    if (pathname.endsWith("/art")) return r.fulfill({ json: { ...caps, video: m, videoModels: [m] } });
    if (pathname.endsWith("/generate")) {
      requests.push(req.postDataJSON());
      return r.fulfill({ json: { id: "pac-media-last" } });
    }
    if (pathname.endsWith("/video")) return r.fulfill({ body: clip, contentType: "video/webm" });
    if (pathname.endsWith("/last-frame")) return r.fulfill({ body: original, contentType: "image/webp" });
    return r.fulfill({
      json: { status: "completed", renderer: "router", model: m.model, hasLastFrame: true },
    });
  });
  await click("new");
  await p.locator("#viewport").waitFor();
  clip = await sampleVideo(p);
  await click("mode");
  await p.locator('#art-modes [data-option="video"]').click();
  await click("generation-options");
  await p.locator("#preferences .advanced-video summary").click();
  await p.locator("#preferences [data-native=returnLastFrame]").selectOption("true");
  await click("close-options");
  await p.locator("#prompt").fill("晨光缓缓照亮雪山，特写渐渐拉远。");
  await click("send");
  await click("ok", "#modal");
  await p.locator(".node.video").waitFor();
  await saved();
  assert.equal(requests[0].returnLastFrame, true);
  const project = await read();
  const frame = project.messages.at(-1).lastFrame;
  assert.match(frame, /\.webp$/);
  await p.reload();
  await p.locator(".assistant-message").last().hover();
  await click("generation-details");
  await p.locator(".render-last-frame img").waitFor();
  const file = p.waitForEvent("download");
  await click("download-frame", "#modal");
  assert.deepEqual(await readFile(await (await file).path()), original);
  await click("use-frame", "#modal");
  await p.locator("#dock .attachment img").waitFor();
  assert((await p.locator("#dock .attachment img").getAttribute("src")).endsWith(frame));
  await click("send", "#dock");
  assert((await p.locator("#modal p").innerText()).includes("1 张参考图"));
  await click("cancel", "#modal");
  assert.equal(requests.length, 1);
});
test("desktop Router custom pixels, locked ratio, invalid sizes and mode-specific quotes", async (t) => {
  const models = [
    {
      ...caps.image.router,
      id: "gpt-image-2.6-sunburst",
      upTo: true,
      qualities: ["auto", "high", "medium", "low"],
      prices: {},
      imageHolds: { lowOutput: 0.05, output: 0.1, input: 0.12, lowInput: 0.05 },
    },
    { ...caps.image.router, id: "muse-image-2", prices: {}, usd: 0.02, sizes: ["square", "square_hd"] },
  ];
  const requests = [];
  const { p, click } = await setup(t, (r) => {
    if (r.request().method() === "POST") requests.push(r.request().url());
    return r.fulfill({
      json: {
        ...caps,
        image: { ...caps.image, order: ["router"], router: models[0], model: models[0].id, models },
      },
    });
  });
  await click("new");
  await p.locator("#viewport").waitFor();
  await click("mode");
  await p.locator('#art-modes [data-option="image"]').click();
  await p.locator("#prompt").fill("水彩纸张质感，橘色纸船");
  await click("generation-options");
  const w = p.getByLabel("原生宽度"),
    h = p.getByLabel("原生高度");
  await p.locator("[data-pixel-lock]").click();
  await w.fill("2048");
  assert.equal(await h.inputValue(), "2048");
  assert.equal(await p.locator(".native-rate small").innerText(), "预留上限 $0.20");
  await w.fill("4096");
  assert((await p.locator(".pixel-error").innerText()).includes("3840"));
  await w.press("Enter");
  assert(await p.locator("#preferences:popover-open").isVisible());
  await w.fill("1536");
  await w.press("Enter");
  await click("send");
  assert((await p.locator("#modal p").innerText()).includes("1536×1536"));
  await click("cancel", "#modal");
  await click("preferences");
  await p.locator('#preferences [data-media-id="muse-image-2"]').click();
  await click("generation-options");
  await w.fill("2048");
  await h.fill("3072");
  assert((await p.locator(".pixel-error").innerText()).includes("4,608,000"));
  await h.fill("1536");
  await h.press("Enter");
  await click("send");
  assert((await p.locator("#modal p").innerText()).includes("2048×1536"));
  await click("cancel", "#modal");
  assert.equal(requests.length, 0);
});

test("desktop Router catalog searches capabilities, keeps one local choice per kind and resets stale selections", async (t) => {
  const images = Array.from({ length: 14 }, (_, i) => ({
    ...caps.image.router,
    id: "model-" + (i + 1),
    modes: ["text-to-image", "image-to-image"],
    mask: i === 13,
  }));
  const videos = [
    { ...caps.video, model: "veo-3.1-lite" },
    { ...caps.video, model: "happywan", returnLastFrame: true, watermark: true },
  ];
  let changed = false;
  const { p, click, context, read } = await setup(t, (r) => {
    const models = changed ? images.slice(0, -1) : images;
    return r.fulfill({
      json: {
        ...caps,
        revision: changed ? "rev2" : "rev1",
        image: { ...caps.image, order: ["router"], model: models[0].id, router: models[0], models },
        video: videos[0],
        videoModels: videos,
      },
    });
  });
  await p.setViewportSize({ width: 1024, height: 768 });
  await click("new");
  await p.locator("#chat-input .provider").waitFor();
  await click("mode");
  await p.locator('#art-modes [data-option="image"]').click();
  await click("generation-options");
  await click("open-media", "#preferences");
  const opts = p.locator("#preferences .model-option"),
    search = p.getByRole("searchbox", { name: "搜索模型" });
  assert.equal(await opts.count(), 14);
  await search.fill("蒙版");
  assert.equal(await opts.count(), 1);
  assert.equal(await opts.first().getAttribute("data-media-id"), "model-14");
  await search.fill("");
  await search.press("ArrowDown");
  await p.keyboard.press("End");
  assert.equal(await p.locator(".model-option:focus").getAttribute("data-media-id"), "model-14");
  await p.keyboard.press("Enter");
  await p.locator('#compose .media-preference[title="Model 14"]').waitFor();
  await p.reload();
  await p.locator("#chat-input .provider").waitFor();
  await click("preferences");
  const selected = () =>
    p.locator("#preferences [data-media-id][aria-current=true]").getAttribute("data-media-id");
  assert.equal(await selected(), "model-14");
  await p.locator("#preferences [data-tab=image]").press("ArrowRight");
  await search.fill("图生视频");
  assert.equal(await opts.count(), 2);
  await search.fill("返回尾帧");
  await search.press("Enter");
  await click("preferences");
  assert.equal(await selected(), "model-14");
  await p.locator("#preferences [data-tab=video]").click();
  assert.equal(await selected(), "happywan");
  const other = await context.newPage();
  await other.goto(p.url());
  await other.locator("#chat-input .provider").waitFor();
  await other.locator("#compose [data-act=preferences]").click();
  assert.equal(
    await other.locator("#preferences [data-media-id][aria-current=true]").getAttribute("data-media-id"),
    "model-1",
  );
  await other.close();
  changed = true;
  await p.reload();
  await p.locator("#chat-input .provider").waitFor();
  await click("preferences");
  assert.equal(await selected(), "model-1");
  assert.equal(await opts.count(), 13);
  assert.equal((await read()).messages.length, 0);
});

test("desktop camera moves stay editable in the video brief and send only once after confirmation", async (t) => {
  const submitted = [];
  const video = {
    ...caps.video,
    model: "veo-3.1-lite",
    defaultResolution: "720p",
    defaultDuration: 5,
    usdPerSecond: { "720p": 0.03 },
  };
  const { p, click, read, saved } = await setup(t, async (r) => {
    if (r.request().method() === "GET") return r.fulfill({ json: { ...caps, video, videoModels: [video] } });
    submitted.push(r.request().postDataJSON());
    return r.fulfill({ status: 400, json: { message: "测试停止" } });
  });
  await p.setViewportSize({ width: 1728, height: 904 });
  await click("new");
  await p.locator("#chat-input .provider").waitFor();
  await click("mode");
  await p.locator('#art-modes [data-option="video"]').click();
  const menu = p.locator("#camera-moves");
  const trigger = p.locator(".camera-trigger");
  const chip = p.locator(".camera-chip");
  const input = p.locator("#prompt");
  await trigger.click();
  assert.equal(await menu.locator("button").count(), 11);
  assert.equal((await menu.boundingBox()).width, 312);
  await capture(p, "desktop-router-camera");
  await menu.getByText("环绕主体运镜", { exact: true }).click();
  await chip.waitFor();
  assert.equal(await input.inputValue(), "");
  assert(await p.locator("#compose [data-act=send]").isDisabled());
  await input.fill("纸船经过一座小桥");
  await chip.click();
  assert.equal(await menu.locator('[aria-pressed="true"]').innerText(), "环绕主体运镜");
  assert(Math.abs((await chip.boundingBox()).x - (await menu.boundingBox()).x) < 2);
  await capture(p, "desktop-router-camera-chip");
  await p.keyboard.press("ArrowRight");
  await p.keyboard.press("Enter");
  assert.equal(await chip.innerText(), "固定镜头");
  await input.press("ControlOrMeta+a");
  await input.press("ArrowLeft");
  assert.equal(await input.evaluate((el) => el.selectionStart), 0);
  await input.press("Backspace");
  assert.equal(await chip.count(), 0);
  assert.equal(await input.inputValue(), "纸船经过一座小桥");
  await trigger.click();
  await p.keyboard.press("End");
  await p.keyboard.press("Escape");
  assert.equal(await chip.count(), 0);
  await p.setViewportSize({ width: 1024, height: 768 });
  await p.emulateMedia({ colorScheme: "dark" });
  await trigger.click();
  await menu.getByText("跟随拍摄", { exact: true }).click();
  assert.equal(await chip.innerText(), "跟随拍摄");
  assert(await p.locator(".composer-tools").evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  await click("send");
  assert.match(await p.locator("#modal p").innerText(), /跟随拍摄/);
  await click("cancel", "#modal");
  assert.equal(submitted.length, 0);
  await click("send");
  await click("ok", "#modal");
  await p.locator(".assistant-message [data-act=retry]").last().waitFor({ state: "attached" });
  await p.locator(".assistant-message").last().hover();
  await saved();
  assert.equal(submitted.length, 1);
  assert.equal(submitted[0].prompt, "镜头运动采用跟随拍摄。\n纸船经过一座小桥");
  assert.equal(submitted[0].cameraMove, undefined);
  const job = (await read()).messages.at(-1).job;
  assert.equal(job.prompt, "纸船经过一座小桥");
  assert.equal(job.settings.cameraMove, "跟随拍摄");
  await click("retry");
  assert.equal(await chip.innerText(), "跟随拍摄");
  assert.equal(await input.inputValue(), "纸船经过一座小桥");
  assert.equal(submitted.length, 1);
});

test("desktop media quick menu offers a separate Seedance Draft choice and opens the searchable catalog", async (t) => {
  const seed = {
    ...caps.video,
    model: "seedance-2.5",
    draft: true,
    defaultResolution: "720p",
    defaultDuration: 5,
    resolutions: ["480p", "720p", "1080p"],
    usdPerSecond: { "480p": 0.05, "720p": 0.1, "1080p": 0.2 },
    modes: [...caps.video.modes, "draft-to-video"],
  };
  const videos = [{ ...seed, model: "veo-3.1-fast", draft: false }, seed];
  const submitted = [];
  const { p, click } = await setup(t, async (r) => {
    if (r.request().method() !== "GET") submitted.push(r.request().url());
    return r.fulfill({ json: { ...caps, video: videos[0], videoModels: videos } });
  });
  await p.setViewportSize({ width: 1440, height: 900 });
  await click("new");
  await p.locator("#chat-input .provider").waitFor();
  await click("mode");
  await p.locator('#art-modes [data-option="video"]').click();
  await p.locator("#prompt").fill("白色纸船");
  await click("camera-moves");
  await p.getByText("推进", { exact: true }).click();
  await click("preferences");
  const pop = p.locator("#preferences");
  const selected = () => pop.locator(".model-option[aria-selected=true]").innerText();
  assert.equal((await pop.boundingBox()).width, 244);
  assert.equal(await pop.locator("[data-media-id]").count(), 2);
  await pop.locator("[data-draft-id]").click();
  await p.locator('.media-preference[title="Seedance 2.5 Draft"]').waitFor();
  assert.match(await p.locator(".generation-summary").innerText(), /480p/);
  assert.equal(await p.locator(".camera-chip").innerText(), "推进");
  await click("send");
  assert.match(await p.locator("#modal p").innerText(), /草稿.*480p.*\$0\.25/);
  await click("cancel", "#modal");
  await click("preferences");
  assert.equal(await selected(), "Seedance 2.5 Draft");
  await pop.locator('[data-media-id="seedance-2.5"]').click();
  assert.match(await p.locator(".generation-summary").innerText(), /720p/);
  await click("preferences");
  assert.equal(await selected(), "Seedance 2.5");
  await p.keyboard.press("/");
  const search = pop.getByRole("searchbox");
  assert(await search.evaluate((el) => el === document.activeElement));
  await search.fill("veo");
  await search.press("Enter");
  await p.locator('.media-preference[title="Veo 3.1 Fast"]').waitFor();
  assert.equal(await p.locator("#prompt").inputValue(), "白色纸船");
  assert.deepEqual(submitted, []);
});

test("desktop Agent orders media preferences, pins two media models with @ and restores reviewed proposals", async (t) => {
  const choices = ["first-image", "second-image", "third-image"].map((id, i) => ({
    ...caps.image.router,
    id,
    modes: ["text-to-image", "image-to-image"],
    ratios: ["1:1"],
    defaultResolution: "2K",
    prices: { "2K": (i + 1) * 0.125 },
  }));
  const videos = ["first-video", "second-video"].map((model, i) => ({
    ...caps.video,
    model,
    defaultResolution: "720p",
    defaultDuration: 5,
    usdPerSecond: { "720p": (i + 1) * 0.03 },
  }));
  const chat = [],
    generations = [];
  let expired = false;
  const { p, click, saved, read } = await setup(t, async (route) => {
    const r = route.request();
    if (r.method() === "POST") {
      if (r.url().endsWith("/chat")) {
        chat.push(r.postDataJSON());
        return route.fulfill({ json: { id: "pac-plan-" + chat.length } });
      }
      generations.push(r.postDataJSON());
      return route.fulfill({ status: 400, json: { message: "已完成本地核对" } });
    }
    if (r.url().endsWith("/art"))
      return route.fulfill({
        json: {
          ...caps,
          preview: true,
          image: {
            ...caps.image,
            order: ["router"],
            models: expired ? choices.slice(0, -1) : choices,
            model: choices[0].id,
            router: choices[0],
          },
          video: videos[0],
          videoModels: videos,
        },
      });
    return route.fulfill({
      json: { status: "completed", reply: "两份独立方案。\nIMAGE|1:1|一只纸船\nVIDEO|16:9|纸船轻轻漂流" },
    });
  });
  await p.setViewportSize({ width: 1728, height: 906 });
  await click("new");
  await p.locator("#chat-input .provider").waitFor();
  const pref = p.locator("#preferences");
  const select = (id) => pref.locator('[data-media-id="' + id + '"]').click();
  const summary = () => pref.locator(".model-option[aria-selected=true]").allTextContents();
  await click("preferences");
  assert.equal((await pref.boundingBox()).width, 300);
  assert.equal((await pref.boundingBox()).height, 364);
  assert.equal(await pref.locator("[data-auto]").getAttribute("aria-checked"), "true");
  assert.equal((await summary()).length, 3);
  await pref.locator("[data-auto]").click();
  await select("first-image");
  await select("second-image");
  await select("third-image");
  assert.equal((await summary()).length, 2);
  assert.equal(await pref.locator("[aria-current=true]").getAttribute("data-media-id"), "second-image");
  await capture(p, "desktop-agent-media-prefs");
  await p.keyboard.press("Escape");
  const field = p.locator("#prompt");
  const pin = async (id) => {
    await field.fill("@" + id);
    await p.locator("#suggestions .choice-row").filter({ hasText: id }).click();
  };
  await pin("first-image");
  await pin("third-image");
  assert.equal(await p.locator("[data-pin=image]").count(), 1);
  await pin("second-video");
  assert.equal(await p.locator("[data-pin]").count(), 2);
  await field.press("Backspace");
  assert.equal(await p.locator("[data-pin=video]").count(), 0);
  await pin("second-video");
  await field.fill("分别给我图片和视频方案");
  await capture(p, "desktop-agent-media-lock");
  await click("send");
  assert.match(await p.locator("#modal p").innerText(), /third-image、second-video/);
  await click("ok", "#modal");
  const cards = p.locator(".proposal");
  await cards.nth(1).waitFor();
  await saved();
  assert.equal(chat.length, 1);
  assert.equal(chat[0].model, "default");
  assert.equal(chat[0].prompt, "分别给我图片和视频方案");
  assert.deepEqual(JSON.parse(chat[0].context).designSkill.mediaPreferences, {
    image: { required: "third-image" },
    video: { required: "second-video" },
  });
  assert.deepEqual((await read()).messages.at(-1).job.mediaPins, {
    image: "third-image",
    video: "second-video",
  });
  assert.match(await cards.nth(0).innerText(), /third-image.*\$0\.375/);
  assert.match(await cards.nth(1).innerText(), /second-video.*\$0\.30/);
  await capture(p, "desktop-agent-media-prices");
  await p.reload();
  await cards.nth(1).waitFor();
  await click("preferences");
  assert.equal((await summary()).length, 2);
  await pref.locator("[data-auto]").click();
  await p.keyboard.press("Escape");
  assert.match(await cards.nth(0).innerText(), /third-image/);
  assert.match(await cards.nth(1).innerText(), /second-video/);
  await cards.nth(1).locator("[data-act=produce]").click();
  assert.match(await p.locator("#modal p").innerText(), /second-video.*\$0\.30/);
  await click("cancel", "#modal");
  assert.deepEqual(generations, []);
  expired = true;
  await p.reload();
  await cards.nth(0).waitFor();
  assert.match(await cards.nth(0).innerText(), /指定的模型已不可用/);
  assert(await cards.nth(0).locator("[data-act=produce]").isDisabled());
  await cards.nth(1).locator("[data-act=produce]").click();
  const sent = p.waitForRequest((r) => r.url().endsWith("/~pac/art/generate") && r.method() === "POST");
  await click("ok", "#modal");
  await sent;
  await p.getByText("已完成本地核对", { exact: false }).waitFor();
  await saved();
  assert.equal(generations.length, 1);
  assert.equal(generations[0].model, "second-video");
  assert.equal(chat.length, 1);
});

test("desktop photo toolbar sends native Router upscale and transparent edits through a reviewed draft", async (t) => {
  const requests = [];
  const original = await readFile(sample);
  const nano = {
    id: "gemini-nano-banana-3",
    modes: ["text-to-image", "image-to-image", "upscale"],
    defaultResolution: "1K",
    prices: { "1K": 0.03, "2K": 0.05, "4K": 0.15, "8K": 0.3 },
    maxReferences: 14,
    ratios: ["1:1", "4:3", "16:9"],
    backgrounds: ["auto", "opaque", "transparent"],
    upscaleHold: 0.75,
  };
  const other = {
    ...nano,
    id: "seedream-5.5",
    modes: ["text-to-image", "image-to-image"],
    formats: ["png", "jpeg"],
  };
  const { p, click, saved, read } = await setup(t, async (r) => {
    const req = r.request(),
      path = new URL(req.url()).pathname;
    if (path.endsWith("/art"))
      return r.fulfill({
        json: {
          ...caps,
          preview: true,
          image: { ...caps.image, models: [nano, other], router: nano, model: nano.id, order: ["router"] },
        },
      });
    if (path.endsWith("/generate")) {
      requests.push(req.postDataJSON());
      return r.fulfill({ json: { id: "pac-media-photo-" + requests.length } });
    }
    if (path.endsWith("/image")) return r.fulfill({ contentType: "image/webp", body: original });
    return r.fulfill({ json: { status: "completed", renderer: "router", model: requests.at(-1).model } });
  });
  await click("new");
  await p.locator("#viewport").waitFor();
  await p.locator("#files").setInputFiles(sample);
  await p.locator(".node.image").waitFor();
  await click("upscale", "#context");
  const select = p.locator("#modal [name=photoModel]");
  assert.equal(await select.inputValue(), nano.id);
  const label = p.locator("#modal [data-photo-rate]");
  for (const scale of ["2k", "8k", "4k"]) {
    await p.locator("#modal [name=scale]").selectOption(scale);
    assert((await label.innerText()).includes("原生放大 " + scale.toUpperCase()));
  }
  assert((await label.innerText()).includes("$0.75"));
  await capture(p, "desktop-image-upsample");
  await p.locator("#modal [data-image-action=ai]").click();
  await p.locator("#dock .attachment img").waitFor();
  assert.equal(requests.length, 0);
  await click("send", "#dock");
  assert.match(await p.locator("#modal p").innerText(), /高清放大.*4K.*\$0\.75/);
  await click("ok", "#modal");
  await p.locator(".node.image").nth(1).waitFor();
  await saved();
  assert.equal(requests.length, 1);
  const first = requests[0];
  assert.equal(first.mode, "upscale");
  assert.equal(first.resolution, "4K");
  assert.equal(first.format, "png");
  assert.equal(first.model, nano.id);
  assert.equal(first.references.length, 1);
  assert(!first.background && !first.ratio);
  assert.equal((await read()).messages.at(-1).job.mediaMode, "upscale");
  await p.locator(".node.image").last().click();
  await click("remove-bg", "#context");
  await select.selectOption(other.id);
  assert.match(await label.innerText(), /透明背景/);
  await capture(p, "desktop-image-transparent");
  await p.locator("#modal [data-image-action=ai]").click();
  await p.locator("#dock .attachment img").waitFor();
  await click("send", "#dock");
  assert((await p.locator("#modal p").innerText()).includes(other.id));
  await click("ok", "#modal");
  await p.locator(".node.image").nth(2).waitFor();
  await saved();
  assert.equal(requests.length, 2);
  const second = requests[1];
  assert.equal(second.model, other.id);
  assert.equal(second.background, "transparent");
  assert.equal(second.format, "png");
  assert.equal(second.references.length, 1);
});

test("desktop video kits and mentions respect per-type limits and require an explicit audio selection", async (t) => {
  const model = {
    ...caps.video,
    model: "seedance-2.5-flash",
    modes: [...caps.video.modes, "reference-to-video"],
    maxReferenceImages: 10,
    maxReferenceVideos: 5,
    maxReferenceAudios: 5,
    optionalReferencePrompt: true,
    defaultResolution: "720p",
    defaultDuration: 5,
    usdPerSecond: { "720p": 0.17 },
  };
  const posts = [];
  const { p, click } = await setup(t, (r) => {
    if (r.request().method() === "POST") posts.push(r.request().url());
    return r.fulfill({ json: { ...caps, video: model, videoModels: [model] } });
  });
  await p.setViewportSize({ width: 1440, height: 906 });
  await click("new");
  await p.locator("#viewport").waitFor();
  const store = async (name, data) => {
    const res = await p.request.post(new URL("api/" + name, p.url()).href, { data });
    assert(res.ok(), await res.text());
    return (await res.json()).id;
  };
  const photo = await store("assets", await readFile(sample));
  const clip = await store("assets", await sampleVideo(p));
  const audio = await store(
    "attachments",
    Buffer.concat([Buffer.from("664c614300000022", "hex"), Buffer.alloc(42)]),
  );
  const { newKit } = await import("../public/kitData.js");
  const item = newKit("character");
  item.title = "松林角色";
  item.kit.sections.forEach((section, index) =>
    section.items.push({ name: ["山峰", "山风", "沿途记录"][index], asset: [photo, audio, clip][index] }),
  );
  await store("library", item);
  await click("mode");
  await p.locator('#art-modes [data-option="video"]').click();
  await p.locator("#prompt").fill("@松林角色");
  await p.locator("#suggestions .choice-row").filter({ hasText: "松林角色" }).click();
  const panel = p.locator(".kit-checks");
  await panel.locator("video").waitFor();
  assert(await panel.getByLabel("山峰").isChecked());
  assert(await panel.getByLabel("沿途记录").isChecked());
  assert(!(await panel.getByLabel("山风").isChecked()));
  await panel.getByLabel("山风").check();
  await capture(p, "desktop-router-kit");
  await p.locator("#modal [data-kit=use]").click();
  await p.locator("#compose .attachment").nth(2).waitFor();
  await click("send");
  const quote = await p.locator("#modal p").innerText();
  for (const part of ["1 张参考图", "1 段视频", "1 段音频", model.model]) assert(quote.includes(part), quote);
  await click("cancel", "#modal");
  await p
    .locator("#compose .attachment")
    .filter({ has: p.locator(".input-audio") })
    .locator("button")
    .click();
  await p.locator("#prompt").fill("@山风");
  await p.locator("#suggestions .choice-row").filter({ hasText: "FLAC" }).click();
  await p.locator("#compose .input-audio").waitFor();
  assert.equal(await p.locator("#prompt").inputValue(), "");
  await click("send");
  assert.match(await p.locator("#modal p").innerText(), /仅使用所选素材/);
  await click("cancel", "#modal");
  assert.deepEqual(posts, []);
});

for (const count of [16, 70]) {
  test(
    "desktop Router reviews, sorts and persists " + count + " ordered inputs, without sending excess assets",
    async (t) => {
      const mixed = count === 70;
      const gpt = {
        ...caps.image.router,
        id: "gpt-image-2.6-flare",
        modes: ["text-to-image", "image-to-image"],
        maxReferences: 16,
        prices: {},
        qualities: ["low", "high"],
        imageHolds: { lowInput: 0.05, lowOutput: 0.05, input: 0.12, output: 0.1 },
        upTo: true,
      };
      const happy = {
        ...caps.video,
        model: "happywan",
        modes: [...caps.video.modes, "reference-to-video"],
        maxReferenceImages: 50,
        maxReferenceVideos: 10,
        maxReferenceAudios: 10,
        inputVideoCap: 45,
        usdPerSecond: { "720p": 0.1 },
        defaultDuration: 5,
        defaultResolution: "720p",
      };
      const model = mixed ? happy.model : gpt.id;
      const rows = {
        ...caps,
        preview: true,
        image: { ...caps.image, model: gpt.id, router: gpt, models: [gpt] },
        video: happy,
        videoModels: [happy],
      };
      const uploads = [],
        requests = [];
      const response = await readFile(sample);
      let clip;
      const { p, click, read, saved } = await setup(t, async (r) => {
        const req = r.request(),
          path = new URL(req.url()).pathname;
        if (path.endsWith("/art")) return r.fulfill({ json: rows });
        if (path.endsWith("/references")) {
          uploads.push(req.headers()["content-type"]);
          return r.fulfill({ json: { id: "pac-input-ref-" + uploads.length } });
        }
        if (path.endsWith("/generate")) {
          requests.push(req.postDataJSON());
          return r.fulfill({ json: { id: "pac-media-many" } });
        }
        if (path.endsWith("/image")) return r.fulfill({ contentType: "image/webp", body: response });
        if (path.endsWith("/video")) return r.fulfill({ contentType: "video/webm", body: clip });
        return r.fulfill({ json: { status: "completed", renderer: "router", model } });
      });
      await p.setViewportSize({ width: 1280, height: 780 });
      await click("new");
      await p.locator("#viewport").waitFor();
      await click("mode");
      await p.locator('#art-modes [data-option="' + (mixed ? "video" : "image") + '"]').click();
      if (mixed) await p.locator('#compose [data-ref-type="image"]').click();
      else await click("attach", "#compose");
      await menuItem(p, "上传图片").click();
      const n = mixed ? 50 : 16;
      const tiles = await p.evaluate((n) => {
        const c = document.createElement("canvas");
        c.width = c.height = 96;
        const ctx = c.getContext("2d");
        return Array.from({ length: n }, (_, i) => {
          ctx.fillStyle = "hsl(" + i * 19 + " 46% 37%)";
          ctx.fillRect(0, 0, 96, 96);
          ctx.font = "bold 42px system-ui";
          ctx.textAlign = "center";
          ctx.fillStyle = "white";
          ctx.fillText(String(i + 1), 48, 64);
          return c.toDataURL().split(",")[1];
        });
      }, n + 1);
      const files = tiles.map((data, i) => ({
        name: "tile-" + i + ".png",
        mimeType: "image/png",
        buffer: Buffer.from(data, "base64"),
      }));
      const extra = files.pop();
      const picker = p.locator("#files");
      let stored = 0;
      const held = Promise.withResolvers(),
        resume = Promise.withResolvers();
      t.after(() => resume.resolve());
      await p.route("**/api/assets", async (route) => {
        if (route.request().method() === "POST" && ++stored === 2 && !mixed) {
          held.resolve();
          await resume.promise;
        }
        await route.continue().catch(() => {});
      });
      await p.locator("#prompt").fill("参考素材测试");
      await picker.setInputFiles(files);
      const chips = p.locator("#compose .attachment");
      if (!mixed) {
        await held.promise;
        try {
          assert(await p.locator('#compose [data-act="send"]').isDisabled());
          await p.locator("#prompt").press("Enter");
          assert.equal(await p.locator("#modal[open]").count(), 0);
          assert.equal(uploads.length, 0);
        } finally {
          resume.resolve();
        }
      }
      await chips.nth(n - 1).waitFor({ state: "attached", timeout: 16000 });
      const ids = () =>
        chips.locator("img").evaluateAll((nodes) => nodes.map((node) => node.src.split("/").at(-1)));
      const expected = await ids();
      assert.equal(expected.length, n);
      await picker.setInputFiles(extra);
      await p.locator("#toast").filter({ hasText: "上限" }).waitFor();
      assert.equal(await chips.count(), n);
      assert.equal(stored, n);
      if (mixed) {
        const videos = await Promise.all(Array.from({ length: 10 }, (_, i) => sampleVideo(p, i * 36)));
        assert.equal(new Set(videos.map((buffer) => buffer.toString("base64"))).size, 10);
        clip = videos[0];
        await p.locator('#compose [data-ref-type="video"]').click();
        await menuItem(p, "上传视频").click();
        await picker.setInputFiles(
          videos.map((buffer, i) => ({ name: "clip-" + i + ".webm", mimeType: "video/webm", buffer })),
        );
        await chips.nth(59).waitFor({ state: "attached" });
        await p.locator('#compose [data-ref-type="audio"]').click();
        await menuItem(p, "上传音频").click();
        await picker.setInputFiles(
          videos.map((_, i) => ({
            name: "audio-" + i + ".wav",
            mimeType: "audio/wav",
            buffer: Buffer.from(encodeWav(new Float32Array(16000 + i))),
          })),
        );
        await chips.nth(69).waitFor({ state: "attached" });
      }
      const strip = p.locator("#compose .attachments");
      assert(await strip.evaluate((el) => el.scrollHeight > el.clientHeight));
      await chips.first().press("Alt+End");
      expected.push(expected.shift());
      assert.deepEqual(await ids(), expected);
      assert(await strip.evaluate((el) => el.scrollTop > 0));
      await chips.last().press("Alt+Home");
      expected.unshift(expected.pop());
      await chips.first().press("Alt+ArrowRight");
      [expected[0], expected[1]] = [expected[1], expected[0]];
      assert.deepEqual(await ids(), expected);
      await p.locator("#prompt").fill("使用第一张参考图的色彩，生成拼贴海报" + (mixed ? "视频" : ""));
      await p.emulateMedia({ colorScheme: "dark" });
      await p.locator('html[data-theme="dark"]').waitFor();
      await capture(p, "desktop-router-many-" + count);
      await click("send", "#compose");
      const cards = p.locator("#modal [data-review]");
      await cards.nth(count - 1).waitFor({ state: "attached" });
      assert.equal(await cards.count(), count);
      if (mixed) assert.equal(await cards.last().textContent(), "音频 10");
      await cards.first().click();
      await p.locator("#modal .review-player img").waitFor();
      await capture(p, "desktop-router-many-review-" + count);
      assert.equal(uploads.length, 0);
      await click("ok", "#modal");
      await p.locator(mixed ? ".node.video" : ".node.image").waitFor({ timeout: 25000 });
      await saved();
      assert.equal(uploads.length, count);
      assert.equal(requests.length, 1);
      assert.equal(requests[0].model, model);
      assert.deepEqual(
        requests[0].references,
        Array.from({ length: count }, (_, i) => "pac-input-ref-" + (i + 1)),
      );
      const last = (await read()).messages.at(-1);
      assert.equal(last.refs.length, count);
      assert.deepEqual(last.refs.slice(0, n), expected);
      await p.reload();
      await p.locator(mixed ? ".node.video" : ".node.image").waitFor();
      assert.deepEqual((await read()).messages.at(-1).refs, last.refs);
      await click("sent-references", "#chat");
      await cards.last().click();
      const player = p.locator("#modal .review-player");
      await player.locator(mixed ? "audio" : "img").waitFor();
      assert.equal(await cards.count(), count);
      assert.equal(
        (await player.locator(mixed ? "audio" : "img").getAttribute("src")).split("/").at(-1),
        last.refs.at(-1),
      );
      if (mixed) await capture(p, "desktop-router-history");
      await click("close", "#modal");
      assert.equal(requests.length, 1);
    },
  );
}

test("desktop media slots choose canvas or library assets without changing layers or losing an end frame", async (t) => {
  const requests = [];
  const { p, click, saved, read } = await setup(t, (r) => {
    if (r.request().method() !== "GET") requests.push(r.request().url());
    return r.fulfill({
      json: {
        ...caps,
        preview: true,
        videoModels: [caps.video],
        image: { ...caps.image, models: [caps.image.router] },
      },
    });
  });
  await click("new");
  await p.locator("#viewport").waitFor();
  await p.locator("#files").setInputFiles([sample, sample.replace("alpine.webp", "palm.webp")]);
  const images = p.locator("#world .node.image");
  await images.nth(1).waitFor();
  await saved();
  const initial = (await read()).nodes;
  const choose = async (kind) => {
    await click("mode", "#compose");
    await p.locator('#art-modes [data-option="' + kind + '"]').click();
  };
  await choose("image");
  await p.locator("#prompt").fill("保留来源图片的色彩。");
  await click("attach", "#compose");
  const popup = p.locator("#menu:popover-open");
  assert.deepEqual(await popup.locator("button").allTextContents(), ["上传图片", "我的素材", "从画布选择"]);
  const box = await popup.boundingBox();
  await capture(p, "desktop-attach-menu");
  assert(Math.abs(box.width - 116) < 3 && Math.abs(box.height - 106) < 3, JSON.stringify(box));
  await p.keyboard.press("ArrowUp");
  await p.keyboard.press("Enter");
  const tip = p.locator(".reference-mode");
  await tip.waitFor();
  assert.match(await tip.innerText(), /图片\/视频选择模式/);
  await images.first().hover();
  await capture(p, "desktop-attach-canvas");
  await p.keyboard.press("Delete");
  assert.equal(await images.count(), 2);
  await p.keyboard.press("Escape");
  await tip.waitFor({ state: "detached" });
  assert.equal(await p.locator("#compose .attachment").count(), 0);
  await click("attach", "#compose");
  await menuItem(p, "从画布选择").click();
  await images.last().click();
  await tip.waitFor({ state: "detached" });
  const refs = p.locator("#compose .attachment");
  await refs.first().waitFor();
  assert((await refs.first().locator("img").getAttribute("src")).endsWith(initial[1].asset));
  assert.equal(await p.locator("#prompt").inputValue(), "保留来源图片的色彩。");
  await click("remove-ref", "#compose");
  await choose("video");
  const slot = (k) => p.locator('#compose [data-ref-type="' + k + '"]');
  await slot("end").click();
  await menuItem(p, "我的素材").click();
  await p.locator(".kit-shelf [data-kit=search-files]").click();
  const library = p.locator("#modal .slot-library");
  await library.locator("[data-asset]").first().waitFor();
  await library.locator("input").fill("alpine");
  assert.equal(await library.locator("[data-asset]").count(), 1);
  await p.emulateMedia({ colorScheme: "dark" });
  await p.locator('html[data-theme="dark"]').waitFor();
  await capture(p, "desktop-attach-library");
  await library.locator("[data-asset]").click();
  assert.equal(await refs.first().locator("small").innerText(), "尾帧");
  await slot("start").click();
  await menuItem(p, "从画布选择").click();
  await images.first().click();
  await tip.waitFor();
  await p.locator("#toast").filter({ hasText: "已在参考素材" }).waitFor();
  await tip.getByRole("button", { name: "退出" }).click();
  await tip.waitFor({ state: "detached" });
  await slot("start").click();
  await menuItem(p, "从画布选择").click();
  await p.keyboard.press("ArrowRight");
  await p.keyboard.press("Enter");
  await refs.nth(1).waitFor();
  assert.deepEqual(await refs.locator("small").allTextContents(), ["首帧", "尾帧"]);
  const order = await refs.locator("img").evaluateAll((items) => items.map((el) => el.src.split("/").at(-1)));
  assert.deepEqual(order, [initial[1].asset, initial[0].asset]);
  await refs.first().locator("button").click();
  assert.equal(await refs.first().locator("small").innerText(), "尾帧");
  await p.locator("#viewport").click({ position: { x: 60, y: 120 } });
  await images.last().click();
  await p.locator('#context [data-act="animate"]').waitFor();
  await click("to-prompt", "#context");
  await refs.nth(1).waitFor();
  assert.deepEqual(await refs.locator("small").allTextContents(), ["首帧", "尾帧"]);
  assert.deepEqual(
    await refs.locator("img").evaluateAll((items) => items.map((el) => el.src.split("/").at(-1))),
    order,
  );
  assert.deepEqual((await read()).nodes, initial);
  assert.equal(requests.length, 0);
});

test("desktop video and audio slots filter My Assets, reject mismatched canvas items and keep model-specific inputs", async (t) => {
  const model = {
    ...caps.video,
    model: "seedance-2.5-flash",
    maxReferenceImages: 10,
    maxReferenceVideos: 5,
    maxReferenceAudios: 5,
    modes: [...caps.video.modes, "reference-to-video", "video-extend", "video-to-video"],
  };
  const requests = [];
  const { p, click, read, saved } = await setup(t, (r) => {
    if (r.request().method() !== "GET") requests.push(r.request().url());
    return r.fulfill({ json: { ...caps, preview: true, video: model, videoModels: [model] } });
  });
  await click("new");
  await p.locator("#viewport").waitFor();
  const video = await sampleVideo(p);
  const audio = Buffer.from(encodeWav(new Float32Array(32000)));
  const wav = await p.request.post(new URL("api/attachments", p.url()).href, {
    data: audio,
    headers: { "content-type": "application/octet-stream" },
  });
  assert(wav.ok());
  await p.locator("#files").setInputFiles([
    { name: "film.webm", mimeType: "video/webm", buffer: video },
    { name: "alpine.webp", mimeType: "image/webp", buffer: await readFile(sample) },
  ]);
  await p.locator("#world .node.image").waitFor();
  await saved();
  const initial = (await read()).nodes;
  await click("mode", "#compose");
  await p.locator('#art-modes [data-option="video"]').click();
  const slot = (type) => p.locator('#compose [data-ref-type="' + type + '"]');
  const modal = p.locator("#modal");
  await slot("audio").click();
  assert.deepEqual(await p.locator("#menu button").allTextContents(), ["上传音频", "我的素材"]);
  await menuItem(p, "我的素材").click();
  await p.locator(".kit-shelf [data-kit=search-files]").click();
  const cards = modal.locator(".slot-library button[data-asset]");
  await cards.first().waitFor();
  assert.equal(await cards.count(), 1);
  assert.match(await cards.first().getAttribute("data-asset"), /\.wav$/);
  await cards.first().click();
  await p.locator("#compose .input-audio").waitFor();
  await slot("video").click();
  await menuItem(p, "我的素材").click();
  await p.locator(".kit-shelf [data-kit=search-files]").click();
  await cards.first().waitFor();
  assert.equal(await cards.count(), 1);
  assert.match(await cards.first().getAttribute("data-asset"), /\.webm$/);
  await click("close", "#modal");
  await slot("video").click();
  await menuItem(p, "从画布选择").click();
  await p.locator("#world .node.image").click();
  await p.locator("#toast").filter({ hasText: "请选择画布上的视频" }).waitFor();
  await p.locator("#world .node.video").click();
  await p.locator("#compose .attachment video").waitFor();
  await slot("image").click();
  await menuItem(p, "从画布选择").click();
  await p.locator("#world .node.image").click();
  await p.locator("#compose .attachment img").waitFor();
  assert.equal(await p.locator("#compose .attachment").count(), 3);
  const attachedVideo = p.locator("#compose .attachment").filter({ has: p.locator("video") });
  await attachedVideo.locator("button").click();
  await p.locator("#viewport").click({ position: { x: 60, y: 120 } });
  await p.locator("#world .node.video").click({ position: { x: 20, y: 18 } });
  await p.locator('#context [data-act="capture"]').waitFor();
  assert.equal(await p.locator("#context [data-act=to-prompt]").count(), 1);
  await click("to-prompt", "#context");
  await attachedVideo.waitFor();
  assert(
    (await attachedVideo.locator("video").getAttribute("src")).includes(
      initial.find((n) => n.kind === "video").asset,
    ),
  );
  assert.equal(await p.locator("#compose .attachment").count(), 3);
  assert.deepEqual((await read()).nodes, initial);
  assert.equal(requests.length, 0);
});

test("desktop My Assets adds checked references from the kit shelf to a generator, while cancellation and stale slots add nothing", async (t) => {
  const requests = [];
  const model = {
    ...caps.image.router,
    id: "wan2.7-image",
    modes: ["text-to-image", "image-to-image"],
    maxReferences: 4,
  };
  const { p, click } = await setup(t, (r) => {
    if (r.request().method() !== "GET") requests.push(r.request().url());
    return r.fulfill({
      json: {
        ...caps,
        preview: true,
        image: { ...caps.image, order: ["router"], model: model.id, models: [model], router: model },
        videoModels: [caps.video],
      },
    });
  });
  const store = async (name, data) => {
    const res = await p.request.post(new URL("api/" + name, p.url()).href, { data });
    assert(res.ok(), await res.text());
    return (await res.json()).id;
  };
  const { newKit } = await import("../public/kitData.js");
  const pics = await Promise.all(
    ["alpine", "palm", "juju"].map((n) =>
      readFile(sample.replace("alpine", n)).then((data) => store("assets", data)),
    ),
  );
  for (const k of ["character", "product"]) {
    const kit = newKit(k);
    kit.title = k === "character" ? "旅行灵感" : "纸艺样品";
    for (const i of k === "character" ? [0, 1] : [2])
      kit.kit.sections[0].items.push({ asset: pics[i], name: ["雪山", "棕榈", "纸样"][i] });
    await store("library", kit);
  }
  await click("new");
  await p.locator("#viewport").waitFor();
  await click("mode", "#compose");
  await p.locator('#art-modes [data-option="image"]').click();
  await p.locator("#prompt").fill("制作一本旅行手册");
  const shelf = p.locator(".kit-shelf"),
    refs = p.locator("#compose .attachment img");
  const confirm = shelf.locator('[data-kit="confirm-media"]');
  async function open() {
    await click("attach", "#compose");
    await menuItem(p, "我的素材").click();
    await confirm.waitFor({ timeout: 3000 });
    assert.equal(await shelf.locator('[role="tab"][aria-selected=true]').innerText(), "角色");
    assert(await confirm.isDisabled());
    const target = shelf.getByRole("button", { name: "旅行灵感", exact: true });
    await target.waitFor();
    if ((await refs.count()) === 0) await capture(p, "desktop-attach-shelf");
    await target.click();
  }
  const boxes = shelf.getByRole("checkbox");
  await open();
  assert.equal(await boxes.count(), 2);
  await boxes.first().click();
  assert.equal(await confirm.textContent(), "添加到生成器 (1)");
  await shelf.locator("[data-kit=cancel-media]").click();
  assert.equal(await refs.count(), 0);
  await open();
  await boxes.last().click();
  await boxes.first().press("Space");
  assert.equal(await confirm.innerText(), "添加到生成器 (2)");
  await capture(p, "desktop-attach-checked");
  await shelf.getByRole("tab", { name: "产品" }).click();
  await shelf.getByRole("button", { name: "纸艺样品", exact: true }).click();
  await boxes.first().click();
  assert.equal(await confirm.innerText(), "添加到生成器 (3)");
  assert.equal(await refs.count(), 0);
  await confirm.click();
  await refs.nth(2).waitFor();
  assert.deepEqual(await refs.evaluateAll((list) => list.map((n) => n.src.split("/").at(-1))), [
    pics[1],
    pics[0],
    pics[2],
  ]);
  assert.equal(await p.locator("#prompt").inputValue(), "制作一本旅行手册");
  await open();
  assert(await boxes.first().isDisabled());
  await click("mode", "#compose");
  await p.locator('#art-modes [data-option="chat"]').click();
  await confirm.waitFor({ state: "detached" });
  for (let i = 0; i < 3; i++) await click("remove-ref", "#compose");
  await click("mode", "#compose");
  await p.locator('#art-modes [data-option="video"]').click();
  await p.setViewportSize({ width: 1024, height: 720 });
  await p.emulateMedia({ colorScheme: "dark" });
  await p.locator('html[data-theme="dark"]').waitFor();
  await p.locator("#compose [data-ref-type=end]").click();
  await menuItem(p, "我的素材").click();
  await shelf.getByRole("button", { name: "旅行灵感", exact: true }).click();
  await boxes.first().click();
  await boxes.last().click();
  assert.equal(await boxes.first().getAttribute("aria-checked"), "false");
  assert.equal(await confirm.innerText(), "添加到生成器 (1)");
  assert(await shelf.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  await capture(p, "desktop-attach-shelf-dark");
  await confirm.click();
  assert.equal(await refs.count(), 1);
  assert((await refs.first().getAttribute("src")).endsWith(pics[1]));
  assert.equal(await p.locator("#compose .attachment small").innerText(), "尾帧");
  assert.equal(requests.length, 0);
});

test("desktop reuse restores Router reference mode and can switch back to a text-only video", async (t) => {
  const requests = [];
  const model = {
    ...caps.video,
    model: "veo-3.1",
    defaultResolution: "720p",
    defaultDuration: 4,
    usdPerSecond: { "720p": 0.2 },
    modes: [...caps.video.modes, "reference-to-video"],
    maxReferenceImages: 3,
    refSeconds: 8,
    durations: [4, 6, 8],
  };
  let clip;
  const { p, click, saved, read } = await setup(t, async (r) => {
    const req = r.request();
    const route = new URL(req.url()).pathname;
    if (route.endsWith("/art"))
      return r.fulfill({ json: { ...caps, preview: true, video: model, videoModels: [model] } });
    if (route.endsWith("/generate")) {
      requests.push(req.postDataJSON());
      return r.fulfill({ json: { id: "pac-media-restored" } });
    }
    if (route.endsWith("/video")) return r.fulfill({ contentType: "video/webm", body: clip });
    return r.fulfill({ json: { status: "completed", renderer: "router", model: model.model } });
  });
  await click("new");
  await p.locator("#viewport").waitFor();
  clip = await sampleVideo(p);
  await click("mode");
  await p.locator('#art-modes [data-option="video"]').click();
  await p.locator('#compose [data-ref-type="image"]').click();
  await menuItem(p, "上传图片").click();
  await p.locator("#files").setInputFiles(sample);
  await p.locator("#compose .attachment").waitFor();
  await p.locator("#prompt").fill("清晨的山林在云雾中逐渐显现");
  await click("send");
  await click("ok", "#modal");
  await p.locator(".node.video").waitFor();
  await saved();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].mode, "reference-to-video");
  const prev = (await read()).messages.at(-1);
  await p.reload();
  await p.locator(".assistant-message").last().hover();
  assert.equal(await p.locator(".assistant-message [data-act=use-result]").count(), 1);
  await click("use-result");
  assert((await p.locator("#compose .attachment video").getAttribute("src")).includes(prev.result));
  await click("remove-ref", "#compose");
  await p.locator(".assistant-message").last().hover();
  await click("generation-details");
  await click("restore-parameters", "#modal");
  await p.locator("#dock #prompt").waitFor();
  assert.equal(await p.locator("#dock .attachment small").innerText(), "参考 1");
  await click("remove-ref", "#dock");
  assert.equal(await p.locator("#dock .attachment").count(), 0);
  await click("send", "#dock");
  const line = await p.locator("#modal p").innerText();
  assert(!line.includes("参考图"), line);
  await click("cancel", "#modal");
  await p.locator('#dock [data-ref-type="image"]').click();
  await menuItem(p, "上传图片").click();
  await p.locator("#files").setInputFiles(sample.replace("alpine.webp", "palm.webp"));
  await p.locator("#dock .attachment small").waitFor();
  assert.equal(await p.locator("#dock .attachment small").innerText(), "参考 1");
  assert.deepEqual((await read()).messages.at(-1).refs, prev.refs);
  assert.equal(requests.length, 1);
});

test("desktop multi-selection references preserve individual media, reject the entire overflow and still offer a composite", async (t) => {
  const model = {
    ...caps.video,
    model: "seedance-2.5",
    maxReferenceImages: 30,
    maxReferenceVideos: 10,
    maxReferenceAudios: 10,
    modes: [...caps.video.modes, "reference-to-video", "video-extend", "video-to-video"],
  };
  const small = { ...caps.image.router, maxReferences: 1 };
  const requests = [];
  const { p, click, saved, read } = await setup(t, (r) => {
    if (r.request().method() !== "GET") requests.push(r.request().url());
    return r.fulfill({
      json: {
        ...caps,
        preview: true,
        video: model,
        videoModels: [model],
        image: { ...caps.image, router: small, models: [small] },
      },
    });
  });
  await click("new");
  await p.locator("#viewport").waitFor();
  const video = await sampleVideo(p);
  await p.locator("#files").setInputFiles([
    { name: "mountain.webp", mimeType: "image/webp", buffer: await readFile(sample) },
    { name: "pac.webm", mimeType: "video/webm", buffer: video },
    {
      name: "coast.webp",
      mimeType: "image/webp",
      buffer: await readFile(sample.replace("alpine.webp", "palm.webp")),
    },
  ]);
  await p.locator("#world .node.image").nth(1).waitFor();
  await saved();
  const initial = (await read()).nodes;
  const choose = async (kind) => {
    await click("mode", "#compose");
    await p.locator('#art-modes [data-option="' + kind + '"]').click();
  };
  const select = async (withVideo) => {
    await p.locator("#viewport").click({ position: { x: 60, y: 120 } });
    await p.locator("#world .node.image").first().click();
    await p
      .locator("#world .node.image")
      .last()
      .click({ modifiers: ["Shift"] });
    if (withVideo) await p.locator("#world .node.video").click({ modifiers: ["Shift"] });
    await p.locator('#context [data-act="flatten"]').waitFor();
    await click("to-prompt", "#context");
    await p.locator("#menu button").filter({ hasText: "分别引用" }).waitFor();
  };
  const refs = p.locator("#compose .attachment");
  await choose("image");
  await select(false);
  await p.keyboard.press("Enter");
  await p.locator("#toast").filter({ hasText: "数量已达上限" }).waitFor();
  assert.equal(await refs.count(), 0);
  await click("to-prompt", "#context");
  await p.keyboard.press("ArrowDown");
  await p.keyboard.press("Enter");
  await refs.first().waitFor();
  assert.match(await refs.locator("img").getAttribute("src"), /\.png$/);
  assert.equal(await refs.count(), 1);
  await click("remove-ref", "#compose");
  await choose("video");
  await select(true);
  await p.locator("#toast").waitFor({ state: "hidden" });
  await capture(p, "desktop-attach-multiple");
  await p.locator("#menu button").filter({ hasText: "分别引用" }).click();
  await refs.nth(2).waitFor();
  const files = await refs
    .locator("video,img")
    .evaluateAll((rows) => rows.map((n) => n.src.split("/").at(-1)));
  assert.deepEqual(
    files,
    initial.map((n) => n.asset),
  );
  assert.equal(await refs.locator("video").count(), 1);
  await capture(p, "desktop-attach-individual");
  await click("to-prompt", "#context");
  await p.keyboard.press("Enter");
  assert.equal(await refs.count(), 3);
  assert.deepEqual((await read()).nodes, initial);
  assert.equal(requests.length, 0);
});

test("desktop social crop presets lock real geometry, support keyboard controls and keep the source through undo", async (t) => {
  const { p, click, read, saved } = await setup(t);
  await p.setViewportSize({ width: 1440, height: 900 });
  await click("new");
  await p.locator("#viewport").waitFor();
  await p.locator("#files").setInputFiles(sample);
  await p.locator(".node.image").waitFor();
  await saved();
  const original = (await read()).nodes[0];
  await click("crop", "#context");
  const panel = p.locator(".crop-channels");
  const ratio = p.getByLabel("裁剪比例");
  await panel.waitFor();
  const channels = panel.locator("[data-channel]");
  assert.equal(await channels.count(), 11);
  const lock = p.getByRole("button", { name: "锁定比例" });
  const sampleBox = () => p.locator(".crop-box").boundingBox();
  const before = await sampleBox();
  await lock.click();
  await p.getByLabel("裁剪宽度").fill("300");
  await p.getByLabel("裁剪宽度").press("Enter");
  const locked = await sampleBox();
  assert(Math.abs(locked.width / locked.height - before.width / before.height) < 0.02);
  await lock.click();
  await p.getByLabel("裁剪宽度").fill("150");
  await p.getByLabel("裁剪宽度").press("Enter");
  assert.equal(await lock.getAttribute("aria-pressed"), "false");
  assert(Math.abs((await sampleBox()).height - locked.height) < 0.2);
  await p.getByRole("button", { name: "重置裁剪" }).click();
  const names = new Set();
  assert.equal(await panel.locator(".crop-group:not(:first-child) [role=option]").count(), 31);
  for (const channel of (await channels.all()).slice(1)) {
    await channel.click();
    const name = (await channel.textContent()).trim();
    const choices = panel.getByRole("listbox", { name, exact: true }).getByRole("option");
    assert((await choices.count()) >= 2);
    names.add(name);
    for (const option of await choices.all()) {
      const label = await option.locator("small").innerText();
      await option.click();
      const [x, y] = label.split(":").map(Number);
      const shape = await sampleBox();
      assert(Math.abs(shape.width / shape.height - x / y) < 0.025, label);
      assert.equal(await ratio.locator("option:checked").textContent(), label);
      assert.equal(await panel.locator("[role=option][aria-selected=true]").count(), 1);
      assert.equal(await lock.getAttribute("aria-pressed"), "true");
    }
    await channel.click();
  }
  assert.equal(names.size, 10);
  assert(names.has("Facebook"));
  const insta = panel.getByRole("button", { name: "Instagram" });
  await insta.press("ArrowRight");
  await p.keyboard.press("ArrowDown");
  await p.keyboard.press("Enter");
  assert.equal(await ratio.locator("option:checked").textContent(), "1:1");
  await p.mouse.move(0, 0);
  await capture(p, "desktop-crop-channels");
  await p.keyboard.press("ArrowLeft");
  assert(await insta.evaluate((el) => el === document.activeElement));
  await insta.press("ArrowLeft");
  assert.equal(await insta.getAttribute("aria-expanded"), "false");
  await p.emulateMedia({ colorScheme: "dark" });
  await p.setViewportSize({ width: 1024, height: 720 });
  await panel.getByRole("button", { name: "LinkedIn" }).click();
  const r = await panel.boundingBox(),
    area = await p.locator(".crop-area").boundingBox();
  assert(
    r.y > 0 && r.y + r.height < 720 && r.x > area.x + area.width && r.x + r.width < 1024,
    JSON.stringify({ r, area }),
  );
  await panel
    .getByRole("listbox", { name: "LinkedIn" })
    .getByRole("option", { name: /个人主页横幅/ })
    .click();
  await capture(p, "desktop-crop-channels-dark");
  const width = p.getByLabel("裁剪宽度");
  await width.fill("320");
  await width.press("Enter");
  assert.equal(await p.getByLabel("裁剪高度").inputValue(), "80");
  await click("confirm", "#modal");
  await saved();
  const crop = (await read()).nodes[0];
  assert(Math.abs(crop.w - 320) < 0.01 && Math.abs(crop.h - 80) < 0.01);
  assert.equal(crop.asset, original.asset);
  await p.keyboard.press("Control+z");
  await saved();
  assert.deepEqual((await read()).nodes[0], original);
});

async function screenVideo(p, image = false) {
  return Buffer.from(
    await p.evaluate(async (image) => {
      const c = document.createElement("canvas");
      c.width = 320;
      c.height = 180;
      const ctx = c.getContext("2d");
      const soundtrack = new AudioContext();
      await soundtrack.resume();
      const out = soundtrack.createMediaStreamDestination();
      const signal = soundtrack.createConstantSource();
      signal.offset.value = 0.0001;
      signal.connect(out);
      signal.start();
      const stream = c.captureStream(18);
      stream.addTrack(out.stream.getAudioTracks()[0]);
      const movie = new MediaRecorder(stream, { mimeType: "video/webm;codecs=vp8,opus" });
      const parts = [];
      movie.ondataavailable = (e) => parts.push(e.data);
      const end = new Promise((resolve) => (movie.onstop = resolve));
      const img = new Image();
      if (image) {
        img.src = image;
        await img.decode();
      }
      movie.start();
      for (let i = 0; i < 47; i++) {
        ctx.fillStyle = "#00ff00";
        ctx.fillRect(0, 0, c.width, c.height);
        ctx.fillStyle = "#fa0924";
        ctx.fillRect(68 + i, 42, 128, 92);
        if (image)
          ctx.drawImage(
            img,
            Math.round(28 * (1 - Math.cos((i / 46) * Math.PI))),
            0,
            683,
            383,
            0,
            0,
            320,
            180,
          );
        await new Promise(requestAnimationFrame);
      }
      movie.stop();
      await end;
      for (const track of stream.getTracks()) track.stop();
      signal.stop();
      await soundtrack.close();
      return Array.from(new Uint8Array(await new Blob(parts).arrayBuffer()));
    }, image),
  );
}

test("desktop video pipeline encodes a moving transparent subject, keeps all primary sound and scales frames", async (t) => {
  const { p } = await setup(t);
  const data = await screenVideo(p);
  const upload = await p.request.post(new URL("api/assets", p.url()).href, { data });
  assert(upload.ok());
  const { id } = await upload.json();
  const results = await p.evaluate(async (asset) => {
    const { processClip } = await import("./videoProcess.js");
    const { videoFrame, releaseVideo, seekVideo } = await import("./render.js");
    const { Input, BlobSource, ALL_FORMATS } = await import("./video/mediabunny.min.mjs");
    const results = [];
    for (const effect of ["cutout", "enhance"]) {
      const scale = effect === "enhance" ? 2 : 1;
      const options = {
        effect,
        subject: "color",
        key: "#00ff00",
        tolerance: 20,
        feather: 15,
        background: "transparent",
        sound: true,
        sharpness: 50,
        width: 320 * scale,
        height: 180 * scale,
      };
      const result = await processClip(asset, 320, 180, options, new AbortController().signal, () => {});
      const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(result.blob) });
      const url = URL.createObjectURL(result.blob);
      const v = await videoFrame(url);
      const read = async (t) => {
        await seekVideo(v, t);
        const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
        ctx.drawImage(v, 0, 0, 320, 180);
        const px = (x) => [...ctx.getImageData(x, 80, 1, 1).data];
        return [px(8), px(154), px(85)];
      };
      const sound = await input.getPrimaryAudioTrack();
      results.push({
        width: v.videoWidth,
        height: v.videoHeight,
        seconds: v.duration,
        audio: !!sound,
        frames: result.frames,
        type: result.blob.type,
        first: await read(0.015),
        last: await read(v.duration * 0.9),
      });
      releaseVideo(v);
      URL.revokeObjectURL(url);
      input.dispose();
    }
    return results;
  }, id);
  t.diagnostic(JSON.stringify(results));
  const [cut, large] = results;
  assert.equal(cut.type, "video/webm");
  for (const r of results) {
    assert(r.seconds > 0.2 && r.seconds < 4);
    assert.equal(r.audio, true);
    assert(r.frames >= 5);
    assert(r.first[1][0] > 190 && r.first[1][3] > 245);
  }
  assert.equal(large.width, 640);
  assert.equal(large.height, 360);
  assert(large.first[0][1] > 190 && large.first[0][3] > 245);
  assert(Math.abs(cut.seconds - large.seconds) < 0.15);
  assert(cut.first[0][3] < 12);
  assert(cut.first[2][3] > 240 && cut.last[2][3] < 12);
});

async function openTestVideo(t, image = false, backdrop = false) {
  const { p, click, saved, read, context } = await setup(t);
  const outside = [];
  context.on("request", (req) => {
    const u = new URL(req.url());
    if (req.method() === "GET" && u.pathname === "/~pac/art" && u.hostname === "127.0.0.1") return;
    if (u.pathname.includes("~pac/art") || (u.protocol.startsWith("http") && u.hostname !== "127.0.0.1"))
      outside.push(req.method() + " " + u.origin + u.pathname);
  });
  await click("new");
  await p.locator("#viewport").waitFor();
  if (backdrop) {
    await p.locator("#files").setInputFiles(sample);
    await p.locator("#world .node.image img").waitFor();
    await saved();
  }
  const buffer = await screenVideo(p, image);
  await p.locator("#files").setInputFiles({ name: "参考镜头.webm", mimeType: "video/webm", buffer });
  await p.locator("#world .node.video").waitFor();
  await saved();
  const panel = p.locator("#modal[data-panel=video-editor]");
  const ready = async () => {
    await panel.locator('[data-act="clip-process"]:enabled,.clip-status:not(:empty)').first().waitFor();
    await p.waitForFunction(
      () => {
        const btn = document.querySelector('[data-act="clip-process"]');
        const info = document.querySelector(".clip-status")?.textContent;
        return (btn && !btn.disabled) || (info && !info.includes("正在"));
      },
      null,
      { timeout: 35000 },
    );
    assert(
      await panel.locator('[data-act="clip-process"]').isEnabled(),
      await panel.locator(".clip-status").textContent(),
    );
  };
  const run = async () => {
    await ready();
    await click("clip-process", "#modal");
    await p.waitForFunction(
      () => document.querySelector(".video-editor")?.dataset.state !== "processing",
      null,
      { timeout: 50000 },
    );
    assert.equal(
      await p.locator(".video-editor").getAttribute("data-state"),
      "result",
      await p.locator(".clip-status").textContent(),
    );
    return panel.locator("video");
  };
  return { p, click, saved, read, panel, ready, run, outside };
}

test("desktop video cutout picks a key, compares, renders full alpha, saves and restores moving video without any cloud request", async (t) => {
  const { p, click, saved, read, panel, ready, run, outside } = await openTestVideo(t);
  const original = (await read()).nodes[0];
  await p.setViewportSize({ width: 1440, height: 910 });
  await click("clip-cutout", "#context");
  await ready();
  const color = panel.locator('[data-pick="color"]');
  assert.equal(await color.getAttribute("aria-pressed"), "true");
  await panel.locator("[data-pipette]").click();
  await panel.locator(".clip-pair").click({ position: { x: 12, y: 65 } });
  await ready();
  assert.equal(await panel.locator("[data-pipette]").getAttribute("aria-pressed"), "false");
  assert(Number.parseInt((await panel.locator("[name=key]").inputValue()).slice(3, 5), 16) > 235);
  await panel.locator('[name="time"]').press("ArrowRight");
  await ready();
  await panel.locator('[name="split"]').press("ArrowRight");
  assert.equal(await panel.locator('[name="split"]').inputValue(), "41");
  await capture(p, "desktop-video-key");
  const player = await run();
  assert.match(await panel.locator(".clip-status").textContent(), /透明背景.*保留原声/);
  const check = async (v) =>
    v.evaluate(async (video) => {
      video.muted = true;
      await video.play();
      video.pause();
      await new Promise((resolve, reject) => {
        video.addEventListener("seeked", resolve, { once: true });
        video.addEventListener("error", reject, { once: true });
        video.currentTime = video.duration / 2;
      });
      const c = document.createElement("canvas");
      c.width = 320;
      c.height = 180;
      const ctx = c.getContext("2d");
      ctx.drawImage(video, 0, 0);
      return [ctx.getImageData(15, 56, 1, 1).data[3], ctx.getImageData(143, 99, 1, 1).data[3]];
    });
  const [bg, fg] = await check(player);
  assert(bg < 16 && fg > 245, JSON.stringify({ bg, fg }));
  await capture(p, "desktop-video-transparent");
  const pending = p.waitForEvent("download");
  await click("clip-save", "#modal");
  const file = await pending;
  assert.match(file.suggestedFilename(), /\.webm$/);
  const bytes = await readFile(await file.path());
  await click("clip-place", "#modal");
  await p.locator(".node.video").nth(1).waitFor();
  await saved();
  const doc = await read();
  assert.deepEqual(doc.nodes[0], original);
  assert.notEqual(doc.nodes[1].asset, original.asset);
  assert.deepEqual(
    bytes,
    await (await p.request.get(new URL("api/assets/" + doc.nodes[1].asset, p.url()).href)).body(),
  );
  await p.reload();
  const result = p.locator(".node.video video").nth(1);
  await result.waitFor();
  const [b, f] = await check(result);
  assert(b < 16 && f > 245, JSON.stringify({ b, f }));
  assert.deepEqual(outside, []);
});
test("desktop video enhancement can cancel a conversion, change settings and add a larger copy with no sound", async (t) => {
  const { p, click, saved, read, panel, ready, run, outside } = await openTestVideo(t);
  await p.emulateMedia({ colorScheme: "dark" });
  await p.setViewportSize({ width: 1024, height: 720 });
  await click("clip-enhance", "#context");
  await ready();
  await panel.locator('[name="scale"]').selectOption("1080p");
  await ready();
  await capture(p, "desktop-video-enhance-dark");
  await click("clip-process", "#modal");
  await click("clip-stop", "#modal");
  await panel.getByText("已取消处理，原片不变。").waitFor();
  assert.equal((await read()).nodes.length, 1);
  await panel.locator('[name="scale"]').selectOption("2");
  await panel.locator('[name="sharpness"]').press("ArrowRight");
  await panel.locator('[name="sound"]').uncheck();
  const res = await run();
  assert.match(await panel.locator(".clip-status").innerText(), /无音轨/);
  assert.deepEqual(await res.evaluate((v) => [v.videoWidth, v.videoHeight]), [640, 360]);
  const pending = p.waitForEvent("download");
  await click("clip-save", "#modal");
  const file = await pending;
  const { Input, ALL_FORMATS, BufferSource } = await import("mediabunny");
  const check = new Input({
    source: new BufferSource(await readFile(await file.path())),
    formats: ALL_FORMATS,
  });
  assert.equal(await check.getPrimaryAudioTrack(), null);
  check.dispose();
  await click("clip-return", "#modal");
  assert.equal(await panel.locator('[name="sharpness"]').inputValue(), "51");
  await run();
  await click("clip-place", "#modal");
  await p.locator(".node.video").nth(1).waitFor();
  await saved();
  assert.deepEqual(
    (await read()).nodes.map((n) => [n.w, n.h]),
    [
      [320, 180],
      [640, 360],
    ],
  );
  await p.keyboard.press("Control+z");
  await saved();
  assert.equal((await read()).nodes.length, 1);
  assert.deepEqual(outside, []);
});
test("desktop video portrait mode follows a face across the clip and releases the local segmentation model", async (t) => {
  const { p, click, saved, read, panel, ready, run, outside } = await openTestVideo(
    t,
    "./templates/tool-scenes.webp",
  );
  await p.setViewportSize({ width: 1440, height: 900 });
  await click("clip-cutout", "#context");
  await panel.locator("[data-pick=portrait]").click();
  await ready();
  const fraction = await panel
    .locator(".clip-pair canvas")
    .first()
    .evaluate((c) => {
      const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
      let sum = 0;
      for (let i = 3; i < d.length; i += 4) sum += Number(d[i] > 150);
      return (4 * sum) / d.length;
    });
  assert(fraction > 0.015 && fraction < 0.92, String(fraction));
  await capture(p, "desktop-video-subject");
  await panel.locator('[data-pick="solid"]').click();
  await ready();
  await panel.locator('[name="fill"]').fill("#eedca8");
  await ready();
  const result = await run();
  await capture(p, "desktop-video-backdrop");
  const px = await result.evaluate((v) => {
    const ctx = document.createElement("canvas").getContext("2d");
    ctx.drawImage(v, 0, 0, 320, 180);
    return [...ctx.getImageData(2, 2, 1, 1).data];
  });
  assert(
    Math.abs(px[0] - 238) < 20 && Math.abs(px[1] - 220) < 20 && Math.abs(px[2] - 168) < 20,
    JSON.stringify(px),
  );
  await click("close", "#modal");
  await p.locator('iframe[title="本机视频人像分割"]').first().waitFor({ state: "detached" });
  await saved();
  assert.equal((await read()).nodes.length, 1);
  assert.deepEqual(outside, []);
});

test("desktop video cutout composites the visible canvas artwork behind all frames without changing its source", async (t) => {
  const { p, click, saved, read, panel, ready, run, outside } = await openTestVideo(t, false, true);
  const doc = await read();
  await click("clip-cutout", "#context");
  await ready();
  await panel.locator('[data-pick="photo"]').click();
  await ready();
  const photo = panel.getByRole("combobox", { name: "选择背景图片" });
  assert.equal(await photo.locator("option").count(), 1);
  assert.match(await photo.textContent(), /alpine/i);
  const sampleFrame = async (el) =>
    el.evaluate((source) => {
      const c = document.createElement("canvas");
      c.width = 320;
      c.height = 180;
      const ctx = c.getContext("2d");
      ctx.drawImage(source, 0, 0, c.width, c.height);
      return [
        [22, 30],
        [274, 112],
        [135, 98],
      ].map(([x, y]) => [...ctx.getImageData(x, y, 1, 1).data]);
    });
  const before = await sampleFrame(panel.locator("canvas").first());
  assert(before[0][3] === 255 && before[0][1] < 253 && before[2][0] > 215, JSON.stringify(before));
  await capture(p, "desktop-video-photo");
  const result = await run();
  const after = await sampleFrame(result);
  for (const [i, pixel] of after.entries())
    pixel.forEach((value, k) =>
      assert(Math.abs(before[i][k] - value) < 36, JSON.stringify({ before, after })),
    );
  await click("close", "#modal");
  await saved();
  assert.deepEqual((await read()).nodes, doc.nodes);
  assert.deepEqual(outside, []);
});

test("desktop toolbar customization supports pinned commands, drag, keys, persistence, overflow, and reset without editing the project", async (t) => {
  const { p, click, read, saved } = await setup(t);
  await p.setViewportSize({ width: 1500, height: 980 });
  await click("new");
  await p.locator("#viewport").waitFor();
  await p.locator("#files").setInputFiles(sample);
  const img = p.locator("#world .node.image");
  await img.waitFor();
  await saved();
  const original = await read();
  const bar = p.locator("#context");
  const items = () => bar.locator("button").evaluateAll((els) => els.map((el) => el.dataset.act));
  const standard = await items();
  const modal = p.locator('#modal[data-panel="tool-order"]');
  const open = async () => {
    await click("more", "#context");
    await menuItem(p, "自定义工具栏").click();
    await modal.waitFor();
  };
  const pin = (id) => modal.locator('[data-pin-tool="' + id + '"]');
  const preview = (id) => modal.locator('[data-tool-id="' + id + '"]');
  const save = async () => {
    await modal.getByRole("button", { name: "保存", exact: true }).click();
    await modal.waitFor({ state: "hidden" });
  };
  const names = modal.getByRole("switch", { name: "显示工具名称" });
  await open();
  assert.equal(await modal.locator("[data-pin-tool]").count(), 20);
  assert.equal(await pin("edit-elements").getAttribute("aria-pressed"), "true");
  await capture(p, "desktop-toolbar");
  await pin("angles").click();
  await names.uncheck();
  await modal.getByRole("button", { name: "取消" }).click();
  assert.deepEqual(await items(), standard);
  await open();
  assert(await names.isChecked());
  assert.equal(await pin("angles").getAttribute("aria-pressed"), "false");
  await pin("upscale").click();
  await pin("to-prompt").click();
  await pin("angles").click();
  await preview("angles").press("Alt+Home");
  await preview("angles").press("Alt+ArrowRight");
  await preview("angles").dragTo(preview("mark-image"));
  assert.equal(await modal.locator("[data-tool-id]").first().getAttribute("data-tool-id"), "angles");
  await names.uncheck();
  await save();
  assert.equal(await bar.locator("button span").count(), 0);
  const newOrder = await items();
  assert.equal(newOrder[1], "angles");
  assert(!newOrder.includes("to-prompt") && !newOrder.includes("upscale"));
  await click("more", "#context");
  assert.equal(await menuItem(p, "引用").count(), 1);
  assert.equal(await menuItem(p, "提升清晰度").count(), 1);
  await p.keyboard.press("Escape");
  await p.reload();
  await img.click();
  await bar.waitFor();
  assert.deepEqual(await items(), newOrder);
  await capture(p, "desktop-toolbar-compact");
  await click("angles", "#context");
  await p.locator("#modal[open]").waitFor();
  await click("close", "#modal");
  await p.emulateMedia({ colorScheme: "dark" });
  await p.setViewportSize({ width: 1100, height: 780 });
  await open();
  assert.equal(await names.isChecked(), false);
  assert.equal(await pin("angles").getAttribute("aria-pressed"), "true");
  await names.check();
  const unpinned = await modal
    .locator("[data-pin-tool][aria-pressed=false]")
    .evaluateAll((els) => els.map((el) => el.dataset.pinTool));
  for (const id of unpinned) await pin(id).click();
  await capture(p, "desktop-toolbar-dark");
  await save();
  const stage = p.locator("#stage");
  for (const width of [1728, 1440, 1280, 1100, 1024]) {
    await p.setViewportSize({ width, height: 810 });
    await p.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
    );
    const box = await bar.boundingBox(),
      bounds = await stage.boundingBox();
    assert(
      box.x > bounds.x && box.x + box.width < bounds.x + bounds.width,
      JSON.stringify({ width, box, bounds }),
    );
    assert.equal(await bar.locator("button span:visible").count(), 21);
    const more = await bar.locator("[data-act=more]").boundingBox();
    assert(more.x >= box.x && more.x + more.width <= box.x + box.width, JSON.stringify({ more, box }));
  }
  await bar.locator("button").first().press("Home");
  await p.keyboard.press("ArrowRight");
  assert.equal(await bar.locator("button:focus").getAttribute("data-act"), "angles");
  await p.keyboard.press("End");
  await p.keyboard.press("ArrowLeft");
  assert.equal(await bar.locator("button:focus").getAttribute("data-act"), "gif");
  assert(await bar.evaluate((el) => el.scrollLeft > 0));
  await capture(p, "desktop-toolbar-scroll");
  await open();
  await modal.getByRole("button", { name: "恢复默认" }).click();
  await save();
  assert.deepEqual(await items(), standard);
  await saved();
  assert.deepEqual((await read()).nodes, original.nodes);
  assert.equal((await read()).revision, original.revision);
});
test("desktop toolbar keeps image and video settings separate and ignores stale keys", async (t) => {
  const { p, click, read, saved } = await openTestVideo(t, false, true);
  await p.evaluate(() =>
    localStorage.setItem(
      "art:toolbar-video",
      JSON.stringify({
        order: ["extend", "evil", "extend", "to-prompt", "clip-enhance", "clip-cutout"],
        names: false,
      }),
    ),
  );
  await p.reload();
  const video = p.locator("#world .node.video");
  const img = p.locator("#world .node.image");
  await video.click({ position: { x: 20, y: 25 } });
  const items = () => p.locator("#context button").evaluateAll((els) => els.map((el) => el.dataset.act));
  assert.deepEqual(await items(), ["preview", "extend", "to-prompt", "clip-enhance", "clip-cutout", "more"]);
  await click("more", "#context");
  await menuItem(p, "自定义工具栏").click();
  const modal = p.locator('#modal[data-panel="tool-order"]');
  await modal.locator('[data-pin-tool="clip-edit"]').click();
  await modal.locator('[data-tool-id="clip-edit"]').press("Alt+Home");
  await modal.getByRole("switch").check();
  await capture(p, "desktop-toolbar-video");
  await modal.locator("[data-apply-order]").click();
  assert.equal((await items())[1], "clip-edit");
  await img.click();
  assert((await items()).includes("edit-elements"));
  assert(!(await items()).includes("clip-edit"));
  await video.click({ position: { x: 28, y: 20 } });
  assert.equal((await items())[1], "clip-edit");
  await saved();
  assert.equal((await read()).nodes.length, 2);
});

test("desktop color sidebar makes automatic and manual edits, compares, exports the preview pixels, cancels and undoes", async (t) => {
  const { p, click, read, saved } = await setup(t);
  await p.emulateMedia({ colorScheme: "dark" });
  await p.setViewportSize({ width: 1280, height: 800 });
  await click("new");
  await p.locator("#viewport").waitFor();
  await p.locator("#files").setInputFiles(sample);
  await p.locator("#world .node.image img").waitFor();
  await saved();
  const original = await read();
  const panel = p.locator("#modal[open] .layer-sidebar");
  const open = async () => {
    await click("more", "#context");
    await menuItem(p, "调色").click();
    await panel.waitFor();
  };
  const act = (id) => p.locator('#modal [data-image-action="' + id + '"]').click();
  const snapshot = (canvas) =>
    canvas.evaluate((el) => {
      const canvas = document.createElement("canvas");
      canvas.width = el.naturalWidth || el.width;
      canvas.height = el.naturalHeight || el.height;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(el, 0, 0);
      return canvas.toDataURL();
    });
  const current = () => snapshot(p.locator(".image-tool-stage canvas"));
  const originalFile = await snapshot(p.locator(".node.image img"));
  await open();
  const base = await current();
  await act("auto");
  const auto = await current();
  assert(base !== auto);
  assert.equal(await panel.locator("[name=sharpness]").inputValue(), "18");
  await act("reset");
  assert((await current()) === base);
  await act("auto");
  const field = async (name, value) => {
    const input = panel.locator('[name="' + name + '"]');
    const before = await current();
    await input.fill(value);
    assert(before !== (await current()), name + " missing");
  };
  await panel.getByRole("button", { name: "细节" }).click();
  await field("sharpness", "80");
  await panel.getByRole("button", { name: "色彩" }).click();
  await field("warmth", "28");
  await field("tint", "-15");
  const edited = await current();
  assert(edited !== auto);
  await capture(p, "desktop-adjust-split");
  await act("compare");
  assert((await current()) === base);
  await act("compare");
  assert((await current()) === edited);
  await act("apply");
  await p.locator(".node.image").nth(1).waitFor();
  await saved();
  const doc = await read();
  assert.deepEqual(doc.nodes[0], original.nodes[0]);
  const copy = p.locator(".node.image img").nth(1);
  await copy.evaluate((img) => img.decode());
  assert(edited === (await snapshot(copy)), "PNG should match the full size preview");
  assert((await snapshot(p.locator(".node.image img").first())) === originalFile);
  await click("undo");
  await saved();
  assert.deepEqual((await read()).nodes, original.nodes);
  await p.locator(".node.image").click();
  await open();
  await act("auto");
  await panel.getByRole("button", { name: "取消" }).click();
  await saved();
  assert.deepEqual((await read()).nodes, original.nodes);
});

// Opt-in desktop check of the inventory currently returned by a local development
// preview. Only the catalog GET uses its port, all edits use setup's empty server.
if (process.env.PAC_ART_CATALOG_PORT) {
  test("desktop live catalog covers every advertised image and video path using only a local submission sink", async (t) => {
    const { checkDesktopCatalog } = await import("./checkDesktopCatalog.mjs");
    await checkDesktopCatalog(t, { setup, sample, sampleVideo, capture });
  });
}

test("desktop connection settings select both tab models, retain a prompt and filter unavailable entries on refresh", async (t) => {
  const images = [
    { ...caps.image.router, id: "test-image", modes: ["text-to-image", "image-to-image"] },
    { ...caps.image.router, id: "seedream-5.5", modes: ["text-to-image", "image-to-image"] },
  ];
  const videos = [
    { ...caps.video, model: "veo-3.1-lite" },
    { ...caps.video, model: "happywan-prime" },
  ];
  const methods = [];
  let reduced = false;
  const { p, context, click, read } = await setup(t, (route) => {
    methods.push(route.request().method());
    const list = reduced ? images.slice(0, 1) : images;
    return route.fulfill({
      json: {
        ...caps,
        preview: true,
        image: { ...caps.image, order: ["router"], router: list[0], model: list[0].id, models: list },
        video: videos[0],
        videoModels: videos,
      },
    });
  });
  await click("new");
  await p.locator("#chat-input .provider").waitFor();
  const open = async (page) => {
    await page.locator('[data-act="project-menu"]:visible').first().click();
    await menuItem(page, "连接设置").click();
    await page.locator(".window-models").waitFor();
  };
  const image = p.getByRole("combobox", { name: "本窗口图片模型" });
  const video = p.getByRole("combobox", { name: "本窗口视频模型" });
  await open(p);
  for (const input of [image, video]) assert.equal(await input.locator("option").count(), 3);
  await image.selectOption("seedream-5.5");
  await video.selectOption("happywan-prime");
  await click("done", "#modal");
  await click("mode");
  await p.locator("#art-modes [data-option=image]").click();
  const display = p.locator("#compose .media-preference");
  assert.equal(await display.getAttribute("title"), "Seedream 5.5");
  await p.locator("#prompt").fill("保留输入的描述，切换出图模型");
  await open(p);
  await image.selectOption("test-image");
  await click("done", "#modal");
  assert.equal(await display.getAttribute("title"), "Test Image");
  assert.equal(await p.locator("#prompt").inputValue(), "保留输入的描述，切换出图模型");
  await open(p);
  await image.selectOption("seedream-5.5");
  await click("done", "#modal");
  await p.reload();
  await p.locator("#chat-input .provider").waitFor();
  await open(p);
  assert.equal(await video.inputValue(), "happywan-prime");
  assert.equal(await image.inputValue(), "seedream-5.5");
  const other = await context.newPage();
  await other.goto(p.url());
  await other.locator("#chat-input .provider").waitFor();
  await open(other);
  for (const type of ["image", "video"])
    assert.equal(await other.locator('[data-window-model="' + type + '"]').inputValue(), "");
  await other.close();
  reduced = true;
  await click("refresh", "#modal");
  await p.waitForFunction(() => document.querySelector("[data-window-model=image]")?.options.length === 2);
  assert.equal(await image.inputValue(), "");
  assert.equal(await video.inputValue(), "happywan-prime");
  await video.selectOption("");
  await click("done", "#modal");
  await click("mode");
  await p.locator("#art-modes [data-option=video]").click();
  assert.equal(await display.getAttribute("title"), "Veo 3.1 Lite");
  assert.deepEqual((await read()).messages, []);
  assert(methods.length >= 4 && methods.every((m) => m === "GET"));
});

async function talkStage(t, catalog) {
  const source = {
    ...caps.video,
    model: "veo-3.1-lite",
    durations: [4, 6, 8],
    defaultDuration: 4,
    defaultResolution: "720p",
    audio: true,
    audioRates: { "720p": 0.05 },
    usdPerSecond: { "720p": 0.03 },
  };
  const frame = {
    ...caps.video,
    model: "wan2.6-video",
    durations: [5, 10, 15],
    defaultResolution: "720p",
    maxReferenceAudios: 1,
    maxReferenceVideos: 5,
    modes: ["text-to-video", "image-to-video", "reference-to-video"],
    usdPerSecond: { "720p": 0.1 },
  };
  const multi = {
    ...source,
    model: "happywan-prime",
    modes: [...source.modes, "reference-to-video"],
    durations: [2, 5, 8, 12, 20, 45],
    maxReferenceImages: 50,
    maxReferenceVideos: 10,
    maxReferenceAudios: 10,
  };
  const requests = [],
    staged = [];
  let video;
  const scene = await setup(t, async (r) => {
    const req = r.request(),
      url = new URL(req.url()).pathname;
    if (url.endsWith("/art"))
      return r.fulfill({
        json: catalog ?? {
          ...caps,
          preview: true,
          video: source,
          videoModels: [source, frame, multi, caps.video],
        },
      });
    if (url.endsWith("/references")) {
      staged.push(req.headers()["content-type"]);
      return r.fulfill({ json: { id: "pac-input-" + staged.length } });
    }
    if (url.endsWith("/generate")) {
      requests.push(req.postDataJSON());
      return r.fulfill({ json: { id: "pac-media-speaking" } });
    }
    if (url.endsWith("/video")) return r.fulfill({ contentType: "video/webm", body: video });
    return r.fulfill({ json: { status: "completed", renderer: "router", model: requests.at(-1).model } });
  });
  const { p, click, saved } = scene;
  const panel = p.locator("#modal .talking");
  const models = panel.locator("[name=model]");
  const am = async () => models.locator("option").evaluateAll((opts) => opts.map((o) => o.value));
  const picture = await p.evaluate(async () => {
    const img = new Image();
    img.src = "./templates/tool-scenes.webp";
    await img.decode();
    const c = document.createElement("canvas");
    c.width = 683;
    c.height = 383;
    c.getContext("2d").drawImage(img, 0, 0);
    return c.toDataURL().split(",")[1];
  });
  await click("new");
  await p.locator("#viewport").waitFor();
  video = await sampleVideo(p);
  const photo = { name: "test-face.png", mimeType: "image/png", buffer: Buffer.from(picture, "base64") };
  await p.locator("#files").setInputFiles(photo);
  await p.locator("#world .node.image").waitFor();
  await saved();
  return { ...scene, requests, staged, panel, models, am, photo };
}

test("desktop talking video runs @lip-sync with a script, keeps voice controls and opens the real cost review before any request", async (t) => {
  const { p, click, read, saved, requests, staged, panel, am } = await talkStage(t);
  const prompt = p.locator("#prompt");
  await prompt.fill("欢迎来到纸艺工坊。 @lip-sync");
  const command = p.getByRole("option", { name: /口播视频/ });
  await command.waitFor();
  await prompt.press("Enter");
  await panel.waitFor();
  assert.deepEqual(await am(), ["veo-3.1-lite", "happywan-prime"]);
  assert.equal(await panel.locator("[name=script]").inputValue(), "欢迎来到纸艺工坊。");
  const prepare = p.locator('[data-act="talk-prepare"]');
  assert(await prepare.isEnabled());
  assert.match(await p.locator(".talk-price").innerText(), /\$0\.20 .*4 秒.*带声音/);
  await panel.locator("[name=amount]").press("ArrowLeft");
  assert.equal(await panel.locator("output").innerText(), "95%");
  await panel.locator("[name=head]").selectOption("轻微");
  await panel.locator("[name=voice]").selectOption("活泼");
  await capture(p, "desktop-talking-script");
  await panel.locator("[name=cast]").selectOption("pair");
  assert(await prepare.isDisabled());
  await panel.locator("[name=reply]").fill("今天折什么呢？");
  await panel.locator("[name=duration]").selectOption("8");
  await prepare.click();
  await panel.waitFor({ state: "hidden" });
  const text = await prompt.inputValue();
  assert.match(text, /左侧人物说「欢迎来到纸艺工坊。」/);
  assert.match(text, /右侧人物回答「今天折什么呢？/);
  assert.match(text, /语气活泼.*95%.*动作轻微/);
  await click("send");
  assert.match(await p.locator("#modal p").innerText(), /\$0\.40/);
  assert.deepEqual(requests, []);
  assert.deepEqual(staged, []);
  await click("ok", "#modal");
  await p.locator(".node.video").waitFor();
  await saved();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].model, "veo-3.1-lite");
  assert.equal(requests[0].duration, 8);
  assert.equal(requests[0].audio, true);
  assert.equal(requests[0].references.length, 1);
  assert.equal((await read()).nodes.length, 2);
});

test("desktop talking video maps a recording to Wan or a compatible multi-reference model, handles overly long audio and cancels without posting", async (t) => {
  const { p, click, read, requests, staged, panel, models, am, photo } = await talkStage(t);
  const open = async () => {
    await click("more", "#context");
    await p.locator("#menu button").filter({ hasText: "口播视频" }).click();
    await panel.waitFor();
    await panel.locator('[data-source="file"]').click();
  };
  const sound = (seconds) => ({
    name: "voice.wav",
    mimeType: "audio/wav",
    buffer: Buffer.from(encodeWav(new Float32Array(seconds * 44100))),
  });
  const pick = panel.locator(".talk-recording input");
  const duration = panel.locator("[name=duration]");
  const prepare = p.locator('[data-act="talk-prepare"]');
  await open();
  assert.deepEqual(await am(), ["wan2.6-video", "happywan-prime"]);
  assert(await prepare.isDisabled());
  await pick.setInputFiles(sound(16));
  await panel.getByText(/录音超过/).waitFor();
  assert(await prepare.isDisabled());
  await models.selectOption("happywan-prime");
  assert.equal(await duration.inputValue(), "20");
  assert(await prepare.isEnabled());
  await panel.locator(".talk-photo input").setInputFiles(photo);
  await click("talk-cancel", "#modal");
  assert.equal((await read()).nodes.length, 1);
  assert.equal((await read()).messages.length, 0);
  assert.deepEqual(staged, []);
  await p.setViewportSize({ width: 1024, height: 716 });
  await p.emulateMedia({ colorScheme: "dark" });
  await open();
  await pick.setInputFiles(sound(12));
  await duration.locator('option[value="15"]').waitFor({ state: "attached" });
  await p.waitForFunction(() => document.querySelector(".talking audio")?.duration === 12);
  assert.equal(await duration.inputValue(), "15");
  assert.equal(await duration.locator("option").count(), 1);
  assert.match(await p.locator(".talk-price").innerText(), /\$1\.50/);
  const heard = await panel.locator("audio").evaluate(async (el) => {
    el.muted = true;
    await el.play();
    const ok = !el.paused;
    el.pause();
    return ok;
  });
  assert(heard);
  await capture(p, "desktop-talking-audio");
  assert(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  await prepare.click();
  await panel.waitFor({ state: "hidden" });
  await click("send");
  const refs = p.locator("#modal .review-refs [data-review]");
  assert.deepEqual(await refs.allTextContents(), ["首帧", "音频 1"]);
  assert.deepEqual(staged, []);
  assert.deepEqual(requests, []);
  await capture(p, "desktop-talking-review");
  await click("ok", "#modal");
  await p.locator(".node.video").waitFor();
  assert.deepEqual(staged, ["image/png", "audio/wav"]);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].model, "wan2.6-video");
  assert.equal(requests[0].duration, 15);
  assert.equal(requests[0].mode, "image-to-video");
  assert.equal(requests[0].audio, undefined);
  assert.match(requests[0].prompt, /参考录音/);
});

if (process.env.PAC_ART_CATALOG_PORT) {
  test("desktop live catalog checks the speech and recording video selectors without contacting a supplier", async (t) => {
    const { readDesktopCatalog } = await import("./checkDesktopCatalog.mjs");
    const { caps } = await readDesktopCatalog();
    const { p, click, requests, staged, panel, models, am, photo } = await talkStage(t, caps);
    const scriptModels = caps.videoModels.filter((m) => m.modes.includes("image-to-video") && m.audio);
    const soundModels = caps.videoModels.filter(
      (m) =>
        m.maxReferenceAudios &&
        (m.model === "wan2.6-video" || (m.maxReferenceImages && m.modes.includes("reference-to-video"))),
    );
    const voice = {
      name: "test-voice.wav",
      mimeType: "audio/wav",
      buffer: Buffer.from(encodeWav(new Float32Array(44100 * 3))),
    };
    const panelButton = p.locator('[data-act="talk-prepare"]');
    for (const record of [false, true]) {
      const list = record ? soundModels : scriptModels;
      for (const { model } of list) {
        const prompt = p.locator("#prompt");
        await prompt.fill("@lip-sync");
        await p.getByRole("option", { name: /口播视频/ }).click();
        await panel.waitFor();
        if (!(await panel.locator("select[name=picture]").inputValue()))
          await panel.locator(".talk-photo input").setInputFiles(photo);
        if (record) {
          await panel.locator('[data-source="file"]').click();
          await panel.locator(".talk-recording input").setInputFiles(voice);
          await p.waitForFunction(() => document.querySelector(".talking audio")?.duration === 3);
        } else await panel.locator("[name=script]").fill("欢迎来到纸艺工坊。");
        assert.deepEqual(
          await am(),
          list.map((row) => row.model),
        );
        await models.selectOption(model);
        const estimate = (await p.locator(".talk-price").innerText()).split(" · ")[0];
        assert.match(estimate, /\$/);
        if (record && model === "happywan-prime") await capture(p, "desktop-talking-live");
        await panelButton.click();
        await click("send", "#compose");
        const review = await p.locator("#modal p").first().innerText();
        assert.ok(
          review.includes(estimate) && review.includes(model),
          [record, model, estimate, review].join(" "),
        );
        assert.equal(await p.locator("#modal [data-review]").count(), record ? 2 : 1);
        await click("close", "#modal");
        await click("close-dock");
      }
      t.diagnostic((record ? "recordings " : "scripts ") + list.map((r) => r.model).join(", "));
    }
    assert.deepEqual(staged, []);
    assert.deepEqual(requests, []);
  });
}

test("desktop talking kit keeps voice selection explicit, never substitutes a clip, and permits review and cancellation", async (t) => {
  const { p, click, requests, staged, panel, models, photo, read } = await talkStage(t);
  const store = async (name, data) => {
    const response = await p.request.post(new URL("api/" + name, p.url()).href, { data });
    assert(response.ok(), await response.text());
    return (await response.json()).id;
  };
  const portrait = await store("assets", photo.buffer);
  const sound = await store("attachments", Buffer.from(encodeWav(new Float32Array(44100 * 3))));
  const clip = await store("assets", await sampleVideo(p));
  const { newKit } = await import("../public/kitData.js");
  const kit = newKit("character");
  kit.title = "纸艺讲师";
  kit.kit.sections.forEach((group, i) =>
    group.items.push({ name: ["正面照片", "开场白", "录制花絮"][i], asset: [portrait, sound, clip][i] }),
  );
  await store("library", kit);
  const uploads = [];
  p.on("request", (req) => {
    if (req.method() === "POST" && /\/api\/(assets|attachments)$/.test(req.url())) uploads.push(req.url());
  });
  await p.locator("#prompt").fill("@口播");
  await p.getByRole("option", { name: /口播视频/ }).click();
  const frame = panel.getByRole("combobox", { name: "参考画面" });
  await frame.selectOption({ label: "纸艺讲师 · 正面照片" });
  assert.equal(await frame.locator("optgroup option").count(), 1);
  await panel.locator('[data-source="file"]').click();
  const voice = panel.getByRole("combobox", { name: "角色录音" });
  assert.equal(await voice.inputValue(), "");
  assert.equal(await voice.locator("optgroup option").count(), 1);
  const prepare = p.locator('[data-act="talk-prepare"]');
  assert(await prepare.isDisabled());
  assert.equal(await panel.locator("audio").getAttribute("src"), null);
  await voice.selectOption({ label: "纸艺讲师 · 开场白" });
  await p.waitForFunction(() => document.querySelector(".talking audio")?.duration === 3);
  await models.selectOption("happywan-prime");
  assert(await prepare.isEnabled());
  await voice.selectOption("");
  assert(await prepare.isDisabled());
  assert.equal(await panel.locator("audio").getAttribute("src"), null);
  await voice.selectOption({ label: "纸艺讲师 · 开场白" });
  await p.waitForFunction(() => document.querySelector(".talking audio")?.duration === 3);
  await capture(p, "desktop-talking-kit");
  await prepare.click();
  await click("send");
  const refs = p.locator("#modal .review-refs [data-review]");
  assert.deepEqual(await refs.allTextContents(), ["图片 1", "音频 1"]);
  await refs.last().click();
  assert.equal(await p.locator("#modal audio").getAttribute("src"), "api/attachments/" + sound);
  await click("cancel", "#modal");
  assert.deepEqual(uploads, []);
  assert.deepEqual(staged, []);
  assert.deepEqual(requests, []);
  assert.equal((await read()).messages.length, 0);
});
