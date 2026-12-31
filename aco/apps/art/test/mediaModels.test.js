import assert from "node:assert/strict";
import { test } from "node:test";
import { proposalFor } from "../public/workflow.js";
import { restoreAgentMedia, routingContext } from "../public/agentMedia.js";
import { validPins } from "../public/generationData.js";
import { mediaChoices, renderRequest } from "../public/creative.js";
import { generationInfo, reuseMedia } from "../public/generationData.js";
import {
  acceptsReference,
  canSwitchTo,
  compatibleReferences,
  changeModel,
  defaultVideoRatio,
  modelKeywords,
  restoreSelection,
  useModel,
  videoMode,
  videoTiming,
} from "../public/mediaModels.js";
import { nativePresets, nativeSizeError } from "../public/nativeSize.js";
import { mediaQuote } from "../public/quotes.js";

const veo = {
  model: "veo-3.1-lite",
  modes: ["text-to-video", "image-to-video", "first-last-frame"],
  ratios: ["16:9", "9:16"],
  frameRatios: ["adaptive", "16:9", "9:16"],
  resolutions: ["720p", "1080p"],
  defaultResolution: "720p",
  durations: [4, 6, 8],
  defaultDuration: 4,
  usdPerSecond: { "720p": 0.03, "1080p": 0.065 },
  audio: true,
  audioDefault: false,
};
const wan = {
  ...veo,
  model: "wan2.6-video",
  modes: ["text-to-video", "image-to-video", "reference-to-video"],
  frameRatios: [],
  durations: [5, 10, 15],
  defaultDuration: 5,
  refDurations: [5, 10],
  maxReferenceVideos: 5,
  maxReferenceAudios: 1,
  audio: false,
};
const seed = {
  ...veo,
  model: "seedance-2.5",
  modes: [...veo.modes, "reference-to-video", "video-to-video", "video-extend", "draft-to-video"],
  ratios: [...veo.ratios, "adaptive"],
  frameRatios: [],
  defaultDuration: 4,
  auto: true,
  durations: [4, 5, 6, 7, 8, 9, 10],
  maxReferenceImages: 30,
  maxReferenceVideos: 10,
  maxReferenceAudios: 10,
  draft: true,
};
const gpt = {
  id: "gpt-image-2.6-flare",
  maxReferences: 8,
  modes: ["text-to-image", "image-to-image"],
  ratios: ["1:1", "16:9"],
  qualities: ["low", "high", "auto"],
  backgrounds: ["transparent", "opaque"],
  mask: true,
  markup: true,
  upTo: true,
  imageHolds: { input: 0.02, output: 0.15, lowInput: 0.01, lowOutput: 0.05 },
};
const caps = {
  revision: "r1",
  video: veo,
  videoModels: [veo, wan, seed],
  image: { order: ["router"], router: gpt, model: gpt.id, models: [gpt] },
};
const draft = (model, refs = [], rest = {}) => ({
  kind: "video",
  prompt: "镜头推进",
  refs,
  mediaModel: model.model,
  ...rest,
});

test("a reference-only duration replaces an obsolete text duration in quotes, settings and submission", () => {
  const d = draft(wan, ["one.mp4"], { duration: "15" });
  const opts = mediaChoices("video", caps, "", 1, d);
  assert.deepEqual(opts.durations, [5, 10]);
  assert.equal(videoTiming(d, wan).value, 5);
  assert.equal(renderRequest(d, caps, d.refs).duration, undefined);
  assert.deepEqual(mediaQuote(d, caps), { model: wan.model, specs: "720p · 5 秒", label: "预计 $0.15" });
  d.duration = "10";
  assert.equal(renderRequest(d, caps, d.refs).duration, 10);
  assert.equal(mediaQuote(d, caps).label, "预计 $0.30");
  d.refs = ["input.png", "music.wav"];
  assert.equal(videoMode(d, wan), "image-to-video");
  assert.equal(defaultVideoRatio(wan, videoMode(d, wan), d.refs), "adaptive");
  assert.equal(acceptsReference(d, caps, "second.wav"), false);
});
test("Seedance edits reserve the auto maximum even after selecting a duration in another mode", () => {
  const d = draft(seed, ["input.mp4"], { mediaMode: "video-to-video", duration: "6", ratio: "16:9" });
  const opts = mediaChoices("video", caps, "", 1, d);
  assert.deepEqual(opts.durations, []);
  assert.equal(opts.auto, true);
  const request = renderRequest(d, caps, d.refs);
  assert.equal(request.duration, undefined);
  assert.equal(request.ratio, undefined);
  assert.match(mediaQuote(d, caps).specs, /最多 10 秒/);
  assert.equal(mediaQuote(d, caps).label, "预留上限 $0.30");
  d.mediaMode = "video-extend";
  assert.equal(renderRequest(d, caps, d.refs).duration, 6);
  assert.match(mediaQuote(d, caps).specs, /6 秒/);
});
test("reusing a reference video can switch to text then back to references without mutating history", () => {
  const source = draft(seed, ["one.png"], { frameInput: "references", cameraMove: "推进", duration: "4" });
  const payload = renderRequest(source, caps, source.refs);
  const job = {
    kind: source.kind,
    prompt: source.prompt,
    ...generationInfo(source, payload, mediaQuote(source, caps)),
  };
  const d = reuseMedia({ job, refs: source.refs }, caps);
  assert.deepEqual(renderRequest(d, caps, d.refs), payload);
  d.refs.pop();
  assert.equal(videoMode(d, seed), "text-to-video");
  assert.equal(renderRequest(d, caps, d.refs).mode, undefined);
  assert.deepEqual(source.refs, ["one.png"]);
  d.refs.push("next.png");
  assert.equal(videoMode(d, seed), "reference-to-video");
  assert.equal(d.cameraMove, "推进");
});
test("a model override cannot silently reinterpret an unpaired last frame or lose references", () => {
  const d = draft(veo, ["last.png"], {
    frameInput: "frames",
    tailOnly: true,
    audio: false,
    duration: "8",
    seed: 0,
  });
  assert.equal(canSwitchTo(d, caps, wan.model), false);
  assert.equal(canSwitchTo(d, caps, seed.model), true);
  changeModel(d, caps, seed.model);
  d.mediaModel = seed.model;
  assert.equal(d.tailOnly, true);
  assert.equal(d.duration, "8");
  assert.equal(d.audio, false);
  assert.equal(d.seed, undefined);
  assert.throws(() => renderRequest(d, caps, d.refs), /首帧/);
  assert.deepEqual(d.refs, ["last.png"]);
  const mix = draft(seed, ["first.png", "music.wav", "input.mp4"], { frameInput: "references" });
  assert.equal(canSwitchTo(mix, caps, veo.model), false);
  assert.equal(canSwitchTo(mix, caps, wan.model), false);
  assert.equal(compatibleReferences(mix, caps), true);
  mix.refs = Array.from({ length: 30 }, (_, i) => i + ".png");
  assert.equal(acceptsReference(mix, caps, "outside.png"), false);
  assert.equal(acceptsReference(mix, caps, "one.wav"), true);
});
test("only current, enabled per-tab overrides are recovered and account defaults are left intact", (t) => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  const values = new Map();
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    value: { getItem: (k) => values.get(k), setItem: (k, v) => values.set(k, v) },
  });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "sessionStorage", original);
    else delete globalThis.sessionStorage;
  });
  const state = { draft: draft(veo), caps };
  useModel(state, "video", seed.model);
  useModel(state, "image", gpt.id, "router");
  assert.deepEqual(restoreSelection(caps), { video: seed.model, image: gpt.id });
  assert.equal(restoreSelection({ ...caps, revision: "r2" }), undefined);
  assert.deepEqual(restoreSelection({ ...caps, videoModels: [] }), { image: gpt.id });
  assert.deepEqual(restoreSelection({ ...caps, videoModels: [] }, state.caps), { image: gpt.id });
  assert.equal(restoreSelection({ ...caps, revision: "r2" }, state.caps), undefined);
  assert.equal(caps.video.model, veo.model);
  assert.equal(caps.selection, undefined);
  assert.throws(() => useModel(state, "image", wan.model), /不可用/);
  assert.throws(() => renderRequest(state.draft, { ...caps, videoModels: [] }, []), /不可用/);
});
test("native image sizes, mask holds and batch pricing use original pixels rather than canvas size", () => {
  for (const [, size] of nativePresets) assert.equal(nativeSizeError(size, gpt), "", size);
  for (const size of ["64x64", "3840x3840", "3840x600", "1025x1024", "1024xNotANumber"])
    assert.ok(nativeSizeError(size, gpt), size);
  const d = {
    kind: "image",
    mediaModel: gpt.id,
    prompt: "纸舟",
    refs: ["lake.png"],
    size: "2048x2048",
    quality: "high",
    patch: {},
    maskStyle: "markup",
    output: { w: 1024, h: 1024 },
  };
  assert.equal(mediaQuote(d, caps).label, "预留上限 $0.64");
  const data = renderRequest(d, caps, ["pac-input-not-persisted"]);
  const job = {
    kind: d.kind,
    prompt: d.prompt,
    ...generationInfo(d, { ...data, markup: "private" }, mediaQuote(d, caps)),
  };
  assert.equal(JSON.stringify(job).includes("pac-input"), false);
  assert.equal(JSON.stringify(job).includes("private"), false);
  assert.equal(reuseMedia({ job, refs: d.refs }, caps).size, d.size);
  assert.equal(mediaQuote({ ...d, patch: undefined, count: 10 }, caps).label, "预留上限 $6.20");
  assert.match(modelKeywords(gpt), /透明背景/);
  assert.match(modelKeywords(seed), /首尾帧/);
});

test("Agent soft choices respect capabilities, strict mentions never switch a model", () => {
  const preferences = { auto: false, image: [], video: [veo.model, seed.model] };
  const options = { ...caps, agentMedia: preferences };
  const video = {
    id: "plan",
    role: "assistant",
    text: "VIDEO|16:9|画面推进",
    refs: ["lake.mp4", "boat.png"],
    job: { kind: "chat" },
  };
  const recommended = proposalFor(video, 0, [], options);
  assert.equal(recommended.model, seed.model);
  assert.deepEqual(recommended.draft.refs, video.refs);
  assert.equal(recommended.allowed, true);
  assert.equal(renderRequest(recommended.draft, options, video.refs).mode, "reference-to-video");
  assert.deepEqual(routingContext({}, options), { video: { preferred: preferences.video } });
  const soft = proposalFor({ ...video, refs: [] }, 0, [], options);
  assert.equal(soft.model, veo.model);
  video.job.mediaPins = { video: veo.model };
  assert.deepEqual(routingContext(video.job, options), { video: { required: veo.model } });
  const pinned = proposalFor(video, 0, [], options);
  assert.equal(pinned.model, veo.model);
  assert.equal(pinned.allowed, false);
  assert.equal(pinned.pinned, true);
  assert.throws(() => renderRequest(pinned.draft, options, video.refs), /不支持/);
  const missing = { ...options, videoModels: [seed] };
  assert.equal(proposalFor(video, 0, [], missing).unavailable, true);
  assert.throws(() => routingContext(video.job, missing), /不可用/);
  assert.deepEqual(restoreAgentMedia(missing, options).video, [seed.model]);
  assert.equal(validPins(video.job.mediaPins), true);
  assert.equal(validPins({ image: "https://example.test" }), false);
  assert.equal(validPins({ instanceId: veo.model }), false);
});
test("Agent preferences and explicit image overrides keep real quote and submission aligned", () => {
  const third = { ...gpt, id: "new-model", maxReferences: 1 };
  const choices = { auto: false, image: [third.id, gpt.id], video: [] };
  const models = { ...caps, image: { ...caps.image, models: [gpt, third] }, agentMedia: choices };
  const item = {
    id: "plan",
    role: "assistant",
    text: "IMAGE|16:9|晴天",
    refs: ["a.png", "b.png"],
    job: { kind: "chat" },
  };
  const a = proposalFor(item, 0, [], models);
  assert.equal(a.model, gpt.id);
  assert.equal(renderRequest(a.draft, models, item.refs).model, gpt.id);
  assert.equal(mediaQuote(a.draft, models).model, gpt.id);
  const b = proposalFor({ ...item, refs: ["a.png"] }, 0, [], models);
  assert.equal(b.model, third.id);
  const strict = proposalFor(
    { ...item, job: { kind: "chat", mediaPins: { image: third.id } } },
    0,
    [],
    models,
  );
  assert.equal(strict.model, third.id);
  assert.equal(strict.clip, true);
  assert.equal(strict.allowed, false);
  assert.deepEqual(strict.draft.refs, item.refs);
});

test("project logo counts toward an Agent proposal, without duplicate references or silent overrides", () => {
  const small = { ...gpt, id: "one-image", maxReferences: 1 };
  const models = {
    ...caps,
    image: { ...caps.image, models: [small, gpt] },
    agentMedia: { auto: false, image: [small.id, gpt.id] },
  };
  const project = { projectBrand: { logo: "logo.png" } };
  const item = { id: "p", text: "IMAGE|16:9|新的产品图", refs: ["photo.png"], job: { kind: "chat" } };
  const withLogo = proposalFor(item, 0, [], models, "", project);
  assert.equal(withLogo.model, gpt.id);
  assert.deepEqual(withLogo.references, ["photo.png", "logo.png"]);
  assert.deepEqual(withLogo.draft.refs, ["photo.png"]);
  const strict = proposalFor(
    { ...item, job: { ...item.job, mediaPins: { image: small.id } } },
    0,
    [],
    models,
    "",
    project,
  );
  assert(!strict.allowed && strict.clip);
  const skipped = proposalFor(
    { ...item, job: { ...item.job, skipProjectBrand: true } },
    0,
    [],
    models,
    "",
    project,
  );
  assert.equal(skipped.model, small.id);
  assert.equal(skipped.draft.skipProjectBrand, true);
  const same = proposalFor({ ...item, refs: ["logo.png"] }, 0, [], models, "", project);
  assert.deepEqual(same.references, ["logo.png"]);
  assert.equal(same.model, small.id);
});
