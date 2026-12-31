import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { libraryAt } from "../src/library.js";
import { assetsAt } from "../src/assets.js";
import {
  availableFiles,
  categories,
  kitGuide,
  kitMedia,
  kitReference,
  needsKitPicker,
  newKit,
  section,
} from "../public/kitData.js";

const image = "a".repeat(64) + ".webp";
const video = "b".repeat(64) + ".mp4";
const audio = "c".repeat(64) + ".wav";
const pdf = "d".repeat(64) + ".pdf";
const owner = { kind: "user", id: "owner" };
test("canvas kit references contain one typed value, without kit prompts or unrelated files", () => {
  const item = {
    ...newKit("brand"),
    title: "Tea",
    logo: image,
    palette: ["#45ABcd"],
    prompt: "private",
  };
  const [logo, color, font, refs] = item.kit.sections;
  font.items.push({ name: "Inter" });
  refs.items.push(
    { name: "产品图", asset: image },
    { name: "镜头", asset: video },
    { name: "旁白", asset: audio },
    { name: "PDF", asset: pdf },
    { name: "网站", url: "https://example.test/" },
    { name: "无效链接", url: "javascript:alert(0)" },
    { name: "不支持的文件", asset: "../local" },
  );
  const reference = (type, title, fields) => ({ source: "asset", type, title, ...fields });
  assert.deepEqual(kitReference(item, logo, 0), reference("image", "Tea Logo", { asset: image }));
  assert.deepEqual(kitReference(item, color, 0), reference("color", "#45ABcd", { value: "#45ABcd" }));
  assert.deepEqual(kitReference(item, font, 0), reference("font", "Inter", { value: "Inter" }));
  assert.deepEqual(
    refs.items.map((_, i) => kitReference(item, refs, i)),
    [
      reference("image", "产品图", { asset: image }),
      reference("video", "镜头", { asset: video }),
      reference("audio", "旁白", { asset: audio }),
      reference("document", "PDF", { asset: pdf }),
      reference("link", "网站", { url: "https://example.test/" }),
      null,
      null,
    ],
  );
  assert.equal(kitReference(item, color, 1), null);
  assert.equal(kitReference(item, refs, -1), null);
});
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "art-kits-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const hub = { publish() {} };
  const library = await libraryAt(dir, hub);
  return { library, dir, hub };
}

test("kit sections survive restart, stale edits and updates from the legacy brand editor", async (t) => {
  const { library, dir, hub } = await fixture(t);
  const guide = newKit("brand");
  guide.palette = ["#6b3f13"];
  guide.logo = image;
  guide.prompt = "复古画面";
  const fonts = guide.kit.sections.find((s) => s.type === "font");
  fonts.items.push({ name: "Arial" });
  const references = guide.kit.sections.find((s) => s.type === "reference");
  references.items.push({ name: "Logo", asset: image }, { name: "参考文档", asset: pdf });
  const saved = await library.save(null, guide, owner);
  const changed = await library.save(
    saved.id,
    {
      type: "brand",
      version: saved.version,
      title: "旧编辑器",
      prompt: "纸张纹理",
      palette: ["#ffeeaa"],
      logo: image,
    },
    owner,
  );
  await assert.rejects(library.save(saved.id, saved, owner), /version/i);
  const restored = await libraryAt(dir, hub);
  const [item] = await restored.list();
  assert.equal(item.version, changed.version);
  assert.deepEqual(item.kit, guide.kit);
  assert.deepEqual(kitMedia(item), [{ asset: image, name: "旧编辑器 Logo" }]);
  assert.equal(kitGuide(item), "品牌「旧编辑器」\n纸张纹理\n配色 #ffeeaa\n字体 Arial");
  assert(!Object.hasOwn(item, "updatedBy"));
  const legacy = await restored.save(null, { type: "brand", title: "旧版", prompt: "木纹" }, owner);
  await assert.rejects(restored.save(legacy.id, { ...legacy, ...newKit("product") }, owner), /分类/);
});

test("all four categories accept empty drafts; nonvisual files, file names and URL references stay out of generation inputs", async (t) => {
  const { library } = await fixture(t);
  for (const category of Object.keys(categories)) {
    const item = newKit(category);
    const saved = await library.save(null, item, owner);
    assert.equal(saved.kit.category, category);
  }
  const item = newKit("character");
  const [images, sounds, movies] = item.kit.sections;
  images.items.push({ asset: image, name: "例图" });
  sounds.items.push({ asset: audio, name: "不要发送" });
  movies.items.push({ asset: video, name: "动作" });
  const reference = section("reference", "character");
  reference.items.push({ asset: pdf, name: "不要发送" }, { url: "https://example.test/brief", name: "地址" });
  item.kit.sections.push(reference);
  const saved = await library.save(null, item, owner);
  assert.deepEqual(
    kitMedia(saved).map((m) => m.asset),
    [image, video],
  );
  assert.equal(kitGuide(saved), "角色「未命名角色」");
  await assert.rejects(
    library.save(saved.id, { ...saved, kit: { ...saved.kit, category: "brand" } }, owner),
    /分类/,
  );
});

test("rejects malformed or excessive entries and unsupported link schemes", async (t) => {
  const { library } = await fixture(t);
  const invalid = (item) => assert.rejects(library.save(null, item, owner), (e) => e.status === 400);
  await invalid({ ...newKit("brand"), type: "skill" });
  for (const entry of [
    { asset: "../private", name: "invalid" },
    { asset: image, name: "" },
    { name: "missing" },
    { url: "javascript:alert(0)", name: "script" },
    { url: "file:///etc/hosts", name: "local" },
    { url: "https://user:pass@example.test/", name: "auth" },
  ]) {
    const item = newKit("custom");
    item.kit.sections[0].items.push(entry);
    await invalid(item);
  }
  const other = newKit("product");
  other.kit.sections[0].items.push({ asset: pdf, name: "不是图片" });
  await invalid(other);
  other.kit.sections[0].items = Array.from({ length: 41 }, () => ({
    asset: image,
    name: "重复图片",
  }));
  await invalid(other);
  const kit = newKit("brand");
  kit.kit.sections.push(section("color"));
  await invalid(kit);
});

test("kit picker preserves the draft, checks reference budgets and never selects documents", async (t) => {
  t.mock.method(globalThis, "fetch", async (path) => {
    assert.match(path, /^icons\.json\?/);
    return Response.json({ Sparkle: [] });
  });
  const { prepareItem } = await import("../public/library.js");
  const item = newKit("custom");
  item.kit.sections[0].items.push(
    { asset: image, name: "样图" },
    { asset: video, name: "镜头" },
    { asset: pdf, name: "正文" },
  );
  const draft = { kind: "chat", refs: [image], prompt: "海报", instanceId: "local" };
  assert.equal(needsKitPicker(item, draft), false);
  assert.deepEqual(prepareItem(item, draft), {
    ...draft,
    prompt: "自定义「未命名素材」\n\n海报",
    refs: [image, video],
  });
  assert.deepEqual(draft.refs, [image]);
  const imageDraft = { ...draft, kind: "image", refs: [] };
  assert(needsKitPicker(item, imageDraft));
  assert.throws(() => prepareItem(item, imageDraft), /参考帧/);
  assert.deepEqual(prepareItem(item, imageDraft, [image]).refs, [image]);
  assert.throws(() => prepareItem(item, draft, [pdf]), /重新选择/);
  const full = {
    ...draft,
    refs: Array.from({ length: 10 }, (_, i) => i.toString().repeat(64) + ".jpg"),
  };
  assert(needsKitPicker(item, full));
  assert.deepEqual(prepareItem(item, full, []).refs, full.refs);
  const patch = { ...imageDraft, patch: { x: 0 } };
  assert(needsKitPicker(item, patch));
  assert.throws(() => prepareItem(item, patch, [image]), /参考素材/);
  const skill = { type: "skill", title: "设计", kind: "chat", prompt: "设计要求" };
  assert.equal(needsKitPicker(skill, full), false);
  assert.deepEqual(prepareItem(skill, draft), {
    kind: "chat",
    prompt: "设计要求\n\n海报",
    refs: [image],
    personal: "设计",
  });
});

test("audio and PDF stay separate from canvas assets, and PDFs are downloads", async (t) => {
  const { dir } = await fixture(t);
  const files = await assetsAt(join(dir, "attachments"), true);
  const visual = await assetsAt(join(dir, "images"));
  const pdfBytes = Buffer.from("%PDF-1.7\nsample\n%%EOF");
  const wavBytes = Buffer.from("RIFF____WAVEfmt ____");
  const result = await files.put(Readable.from([pdfBytes]));
  assert.equal(result.type, "application/pdf");
  const wav = await files.put(Readable.from([wavBytes]));
  assert.equal(wav.type, "audio/wav");
  const character = newKit("character");
  character.kit.sections[1].items.push({ asset: wav.id, name: "旁白" });
  const cached = await files.list();
  assert.equal(availableFiles("reference", cached, [character]).length, 2);
  assert.deepEqual(availableFiles("audio", cached, [character]), [{ asset: wav.id, name: "旁白" }]);
  assert.deepEqual(availableFiles("logo", cached, [character]), []);
  const head = {};
  await files.serve(
    result.id,
    { method: "HEAD", headers: {} },
    {
      writeHead(code, headers) {
        assert.equal(code, 200);
        Object.assign(head, headers);
      },
      end() {},
    },
  );
  assert.equal(head["content-disposition"], "attachment");
  await assert.rejects(visual.put(Readable.from([pdfBytes])), (e) => e.status === 415);
  await assert.rejects(
    files.put(Readable.from([Buffer.from("<script>no</script>")])),
    (e) => e.status === 415,
  );
  assert.deepEqual(await visual.list(), []);
  await assert.rejects(visual.serve(result.id), (e) => e.status === 400);
});

test("saved vector marks and files round-trip through kits, including legacy renames", async (t) => {
  const { library, dir, hub } = await fixture(t);
  const item = newKit("brand");
  const logo = "a".repeat(64) + ".png";
  const asset = "b".repeat(64) + ".png";
  const vector = { colors: 7, smooth: true };
  item.logo = logo;
  item.logoVector = { colors: 2, smooth: false };
  const refs = item.kit.sections.find((g) => g.type === "reference");
  refs.items.push({ asset, name: "图形", vector });
  const record = await library.save(null, item, owner);
  await library.save(
    record.id,
    { type: "brand", title: "雪山", prompt: "使用雪线 标志", version: record.version, logo },
    owner,
  );
  const [again] = await (await libraryAt(dir, hub)).list();
  assert.deepEqual(kitMedia(again), [
    { asset: logo, name: "雪山 Logo", vector: item.logoVector },
    { asset, name: "图形", vector },
  ]);
  assert.deepEqual(
    kitReference(
      again,
      again.kit.sections.find((g) => g.type === "logo"),
      0,
    ).vector,
    item.logoVector,
  );
  assert.deepEqual(
    kitReference(
      again,
      again.kit.sections.find((g) => g.type === "reference"),
      0,
    ).vector,
    vector,
  );
  for (const wrong of [
    { colors: 2, smooth: 1 },
    { colors: 40, smooth: true },
    { ...vector, path: "<svg>" },
  ]) {
    await assert.rejects(library.save(null, { ...item, logoVector: wrong }, owner), /矢量/);
    refs.items[0].vector = wrong;
    await assert.rejects(library.save(null, item, owner), /矢量/);
  }
  refs.items[0] = { asset: image, name: "错误格式", vector };
  await assert.rejects(library.save(null, item, owner), /矢量/);
  await assert.rejects(library.save(null, { ...item, logo: image }, owner), /矢量/);
});

test("image and video kits use model-specific limits, preserve the last frame and opt into audio separately", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json({}));
  const { prepareItem } = await import("../public/library.js");
  const model = {
    model: "seedance-2.5",
    modes: ["first-last-frame", "image-to-video", "reference-to-video", "video-to-video"],
    maxReferenceImages: 30,
    maxReferenceVideos: 10,
    maxReferenceAudios: 10,
  };
  const router = { id: "gpt-image-2.6-flare", maxReferences: 16 };
  const caps = { image: { models: [router], router }, video: model, videoModels: [model] };
  const item = newKit("character");
  const [images, sounds, movies] = item.kit.sections;
  const photos = Array.from({ length: 16 }, (_, i) => i.toString(16).repeat(64) + ".png");
  images.items.push(...photos.map((asset, i) => ({ asset, name: "图片 " + i })));
  const imageDraft = { kind: "image", refs: [], prompt: "保留参考图" };
  assert.equal(needsKitPicker(item, imageDraft, null, caps), false);
  assert.deepEqual(prepareItem(item, imageDraft, undefined, caps).refs, photos);
  const doc = { projectBrand: { logo: image } };
  assert(needsKitPicker(item, imageDraft, doc, caps));
  assert.throws(() => prepareItem(item, imageDraft, photos, caps, doc), /参考素材/);
  const film = { kind: "video", refs: [], prompt: "镜头", mediaMode: "video-to-video" };
  sounds.items.push({ asset: audio, name: "声音" });
  movies.items.push({ asset: video, name: "片段" });
  assert(needsKitPicker(item, film, null, caps));
  assert.deepEqual(prepareItem(item, film, undefined, caps).refs, [...photos, video]);
  assert.deepEqual(prepareItem(item, film, [photos[0], video, audio], caps).refs, [photos[0], video, audio]);
  const frames = { kind: "video", refs: [image], prompt: "保持首尾", frameInput: "frames", tailOnly: true };
  const changed = prepareItem(item, frames, [photos[0]], caps);
  assert.deepEqual(changed.refs, [photos[0], image]);
  assert(!changed.tailOnly);
  assert.throws(() => prepareItem(item, frames, [video], caps), /参考素材/);
  assert.throws(() => prepareItem(item, { kind: "chat", refs: [] }, [audio], caps), /重新选择/);
});
test("raw AAC and FLAC are audio-only kit attachments", async (t) => {
  const { dir } = await fixture(t);
  const files = await assetsAt(join(dir, "attachments"), true);
  const visual = await assetsAt(join(dir, "assets"));
  for (const [ext, header] of [
    ["flac", "664c614300000022"],
    ["aac", "fff15080023ffc"],
  ]) {
    const bytes = Buffer.concat([Buffer.from(header, "hex"), Buffer.alloc(42)]);
    const saved = await files.put(Readable.from([bytes]));
    assert.equal(saved.type, "audio/" + ext);
    assert(saved.id.endsWith("." + ext));
    await assert.rejects(visual.put(Readable.from([bytes])), /支持 PNG/);
  }
  assert.equal((await files.list()).length, 2);
});
