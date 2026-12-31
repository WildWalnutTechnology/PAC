import assert from "node:assert/strict";
import { encodeWav } from "../public/audioEffects.js";

const idOf = (m) => m.id ?? m.model;
const groupOf = {
  "image-to-video": "frames",
  "first-last-frame": "frames",
  "reference-to-video": "references",
  "video-to-video": "video-to-video",
  "video-extend": "video-extend",
};
function inputs(model, mode) {
  if (mode.startsWith("text-")) return [];
  if (mode === "first-last-frame") return ["start", "end"];
  if (mode === "image-to-video") return ["start"];
  if (mode === "upscale" || mode === "image-to-image") return ["image"];
  assert(groupOf[mode], "New media mode: " + mode);
  const types = [];
  if (mode !== "reference-to-video" || model.maxReferenceVideos) types.push("video");
  if (model.maxReferenceImages) types.push("image");
  if (model.maxReferenceAudios && model.model !== "wan2.6-video") types.push("audio");
  return types;
}

export async function readDesktopCatalog() {
  const port = Number(process.env.PAC_ART_CATALOG_PORT);
  assert(Number.isInteger(port) && port > 0 && port <= 65535);
  const origin = "http://127.0.0.1:" + port;
  const res = await fetch(origin + "/~pac/art", { redirect: "error", signal: AbortSignal.timeout(45000) });
  assert(res.ok);
  const caps = await res.json();
  assert(caps.preview && caps.image.models.length && caps.videoModels.length);
  return { origin, caps };
}

export async function checkDesktopCatalog(t, { setup, sample, sampleVideo, capture }) {
  const { origin, caps } = await readDesktopCatalog();
  const submits = [],
    staged = [],
    other = [];
  let draftModel;
  const receipt = "pac-media-catalog-draft";
  const { p, click, saved } = await setup(t, (route) => {
    const req = route.request();
    const url = new URL(req.url());
    assert.notEqual(url.origin, origin);
    if (req.method() === "GET" && url.pathname === "/~pac/art") return route.fulfill({ json: caps });
    if (req.method() === "POST" && url.pathname.endsWith("/references")) {
      staged.push({
        model: req.headers()["x-art-model"],
        type: req.headers()["content-type"]?.split("/")[0],
      });
      return route.fulfill({ json: { id: "pac-input-ref" + staged.length } });
    }
    if (req.method() === "POST" && url.pathname.endsWith("/generate")) {
      const body = req.postDataJSON();
      submits.push(body);
      if (body.draft) {
        draftModel = body.model;
        return route.fulfill({ json: { id: receipt } });
      }
      // Stop at the local gateway boundary. There is no connection to a provider.
      return route.fulfill({ status: 422, json: { code: "test_only", message: "已在本地检查生成参数。" } });
    }
    if (draftModel && req.method() === "GET" && url.pathname.endsWith("/" + receipt)) {
      return route.fulfill({
        json: { status: "completed", renderer: "router", model: draftModel, canFinalize: true },
      });
    }
    if (draftModel && req.method() === "GET" && url.pathname.endsWith("/" + receipt + "/video")) {
      return route.fulfill({ contentType: "video/webm", body: fixtures.video.buffer });
    }
    other.push(req.method() + " " + url.pathname.slice(0, 24));
    return route.abort();
  });
  const base = new URL("/", p.url()).href;
  const fixtures = {
    image: sample,
    start: sample,
    end: sample.replace("alpine.webp", "palm.webp"),
    video: { name: "studio.webm", mimeType: "video/webm", buffer: await sampleVideo(p) },
    audio: {
      name: "silence.wav",
      mimeType: "audio/wav",
      buffer: Buffer.from(encodeWav(new Float32Array(16000))),
    },
  };
  const rows = [...caps.image.models, ...caps.videoModels];
  const failures = [],
    done = [];
  p.setDefaultTimeout(4900);
  const modal = p.locator("#modal[open]");
  const popup = p.locator("#preferences:popover-open");
  const review = async (model, mode) => {
    const kind = model.model ? "video" : "image",
      id = idOf(model);
    await p.goto(base);
    await p.locator("#prompt").waitFor();
    await click("new");
    await p.locator("#viewport").waitFor();
    await click("mode");
    await p.locator('#art-modes [data-option="' + kind + '"]').click();
    await click("preferences");
    await popup.locator('[data-media-id="' + id + '"]').click();
    if (mode === "draft-to-video") {
      const n = submits.length;
      await click("generation-options");
      await popup.locator(".advanced-video summary").click();
      await popup.locator("[data-native=draft]").selectOption("true");
      await click("close-options", "#preferences");
      await p.locator("#prompt").fill("沿湖面拍摄远处雪山。");
      await click("send", "#compose");
      assert((await modal.locator("p").first().innerText()).includes("480p"));
      await click("ok", "#modal");
      await p.locator(".node.video").waitFor({ timeout: 8500 });
      await saved();
      assert.equal(submits[n].draft, true);
      assert.equal(submits[n].resolution, "480p");
      assert.equal(draftModel, id);
      await p.reload();
      await p.locator(".assistant-message").last().hover();
      await click("finish-draft");
      const size = model.resolutions.includes("4k") ? "4k" : "1080p";
      await modal.locator('[data-final-size="' + size + '"]').click();
      const description = await modal.locator("p").first().innerText();
      assert(description.includes("草稿") && description.includes("$"));
      assert.equal(submits.length, n + 1);
      await capture(p, "desktop-router-matrix-draft");
      const final = p.waitForResponse((r) => r.url().endsWith("/~pac/art/generate"));
      await click("ok", "#modal");
      assert.equal((await final).status(), 422);
      assert.equal(submits.length, n + 2);
      const sent = submits.at(-1);
      assert.equal(sent.mode, mode);
      assert.equal(sent.model, id);
      assert.equal(sent.resolution, size);
      assert.equal(sent.draftJob, receipt);
      assert(!sent.references && !sent.draft && !sent.duration);
      return;
    }
    const group = groupOf[mode];
    if (group || mode === "upscale") {
      await click("generation-options");
      if (group) {
        const selector = popup.locator('[data-video-group="' + group + '"]');
        if (await selector.count()) await selector.click();
      } else {
        const field = popup.locator('select[data-native="mediaMode"]');
        if (!(await field.isVisible()) && (await popup.locator("details:not([open]) summary").count()))
          await popup.locator("details:not([open]) summary").first().click();
        await field.selectOption("upscale");
      }
      await click("close-options", "#preferences");
    }
    const types = inputs(model, mode);
    const count = submits.length;
    const uploads = staged.length;
    for (const [i, type] of types.entries()) {
      if (kind === "video") {
        await p.locator('#compose [data-ref-type="' + type + '"]').click();
      } else await click("attach", "#compose");
      const [chooser] = await Promise.all([
        p.waitForEvent("filechooser"),
        p.locator("#menu button").filter({ hasText: /上传/ }).first().click(),
      ]);
      await chooser.setFiles(fixtures[type]);
      await p.locator("#compose .attachment").nth(i).waitFor();
    }
    await p.locator("#prompt").fill("薄雾清晨的高山湖泊，远处有橙色纸船。");
    await click("send", "#compose");
    const description = await modal.locator("p").first().innerText();
    assert(
      description.includes(id) && description.includes("$"),
      "Review must name the exact model and price",
    );
    assert.equal(submits.length, count);
    assert.equal(staged.length, uploads);
    if (id === "happywan-prime" && mode === "video-to-video") await capture(p, "desktop-router-matrix-edit");
    if (id === "veo-3.1-fast" && mode === "video-extend") await capture(p, "desktop-router-matrix-extend");
    if (id === "wan3.0-video" && mode === "first-last-frame")
      await capture(p, "desktop-router-matrix-frames");
    const request = p.waitForResponse((r) => r.url().endsWith("/~pac/art/generate"));
    await click("ok", "#modal");
    assert.equal((await request).status(), 422);
    await saved();
    assert.equal(submits.length, count + 1);
    const sent = submits.at(-1);
    assert.equal(sent.model, id);
    assert.equal(sent.kind, kind);
    assert.equal(sent.references?.length ?? 0, types.length);
    const implicit =
      kind === "image"
        ? ["text-to-image", "image-to-image"]
        : ["text-to-video", "image-to-video", "first-last-frame"];
    assert.equal(sent.mode ?? implicit[types.length], mode);
    if (types.includes("video") || types.includes("audio")) {
      assert.deepEqual(
        staged.slice(uploads),
        types.map((type) => ({ model: id, type })),
      );
    }
    if (mode === "first-last-frame") assert.notEqual(sent.references[0], sent.references[1]);
  };
  for (const model of rows) {
    const id = idOf(model);
    for (const mode of model.modes) {
      try {
        await review(model, mode);
        done.push([id, mode]);
        console.log("verified", id, mode);
      } catch (e) {
        const error = [
          id,
          mode,
          e.message.slice(0, 220),
          e.stack?.split("\n").find((l) => l.includes("checkDesktopCatalog.mjs")),
          await p.locator("#toast").textContent(),
        ];
        failures.push(error);
        console.log("failed", ...error);
      }
    }
  }
  assert.deepEqual(other, []);
  assert.deepEqual(failures, []);
  assert.equal(new Set(done.map(([id]) => id)).size, rows.length);
  assert.equal(submits.length, done.length + done.filter(([, mode]) => mode === "draft-to-video").length);
  t.diagnostic(
    rows.length +
      " models, " +
      done.length +
      " modes, " +
      submits.length +
      " browser requests, " +
      staged.length +
      " local fixture receipts, no remote writes",
  );
}
