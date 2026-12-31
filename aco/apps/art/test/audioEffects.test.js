import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { test } from "node:test";
import {
  describeEffect,
  effects,
  encodeWav,
  sampleRate,
  synthesizeEffect,
  wavePeaks,
} from "../public/audioEffects.js";
import { isAttachment } from "../public/kitData.js";
import { assetsAt, MAX_ATTACHMENT } from "../src/assets.js";

test("descriptions map local sound keywords to visible controls, including duration limits", () => {
  for (const { id, title } of effects) assert.equal(describeEffect(title).id, id);
  assert.deepEqual(describeEffect("远处 4.5 秒轻柔的海浪声"), {
    id: "surf",
    duration: 4.5,
    intensity: 32,
    brightness: 20,
  });
  assert.deepEqual(describeEffect("heavy rain, crisp, 52 seconds"), {
    id: "rain",
    duration: 30,
    intensity: 88,
    brightness: 90,
  });
  assert.deepEqual(describeEffect("清脆的相机快门，0.1 秒"), {
    id: "shutter",
    duration: 0.25,
    brightness: 90,
  });
  assert.deepEqual(describeEffect("没有可匹配音效"), {});
});

test("every preset produces finite, distinct, faded PCM with repeatable and variable takes", () => {
  const previews = [];
  for (const effect of effects) {
    const options = { id: effect.id, duration: 0.25, seed: 114 };
    const pcm = synthesizeEffect(options);
    assert.equal(pcm.length, sampleRate / 4);
    assert.ok(pcm[0] === 0 && pcm.at(-1) === 0);
    assert.ok(pcm.every((v) => Number.isFinite(v) && Math.abs(v) < 0.8));
    assert.ok(pcm.some((v) => Math.abs(v) > 0.1));
    assert.deepEqual(pcm, synthesizeEffect(options));
    assert.notDeepEqual(pcm, synthesizeEffect({ ...options, seed: 115 }));
    for (const other of previews) assert.notDeepEqual(pcm, other);
    previews.push(pcm);
  }
  const options = { id: "wind", duration: 1 };
  for (const duration of [0, -1, NaN, Infinity, 31, "30"])
    assert.throws(() => synthesizeEffect({ ...options, duration }), RangeError);
  for (const patch of [{ id: "unknown" }, { intensity: -1 }, { brightness: 101 }])
    assert.throws(() => synthesizeEffect({ ...options, ...patch }), RangeError);
});

test("intensity, filtering and displayed peaks reflect the rendered waveform", () => {
  const options = { id: "white", duration: 1, seed: 91 };
  const quiet = synthesizeEffect({ ...options, intensity: 20 });
  const loud = synthesizeEffect({ ...options, intensity: 90 });
  const peak = (samples) => samples.reduce((max, v) => Math.max(max, Math.abs(v)), 0);
  assert.ok(peak(loud) > peak(quiet) * 2);
  assert.equal(peak(wavePeaks(loud, 120)), peak(loud));
  assert.deepEqual([...wavePeaks([0, -0.5, 0.25, 0, -1, 0], 3)], [0.5, 0.25, 1]);
  const motion = (pcm) => pcm.reduce((sum, v, i) => sum + Math.abs(v - (pcm[i - 1] || 0)), 0);
  const bright = synthesizeEffect({ ...options, brightness: 100 });
  const muffled = synthesizeEffect({ ...options, brightness: 0 });
  assert.ok(motion(bright) > motion(muffled) * 2);
});

test("export is PCM16 little-endian WAV accepted by the local project attachment store", async (t) => {
  const pcm = synthesizeEffect({ id: "surf", duration: 30, seed: 2402 });
  const data = Buffer.from(encodeWav(pcm));
  assert.equal(data.toString("ascii", 0, 4), "RIFF");
  assert.equal(data.readUInt32LE(4), data.length - 8);
  assert.equal(data.toString("ascii", 8, 16), "WAVEfmt ");
  assert.equal(data.readUInt32LE(16), 16);
  assert.equal(data.readUInt16LE(20), 1);
  assert.equal(data.readUInt16LE(22), 1);
  assert.equal(data.readUInt32LE(24), sampleRate);
  assert.equal(data.readUInt32LE(28), sampleRate * 2);
  assert.equal(data.readUInt16LE(32), 2);
  assert.equal(data.readUInt16LE(34), 16);
  assert.equal(data.toString("ascii", 36, 40), "data");
  assert.equal(data.readUInt32LE(40), pcm.length * 2);
  assert.equal(data.length, 44 + 30 * sampleRate * 2);
  assert.ok(data.length < MAX_ATTACHMENT);
  for (let i = 0; i < pcm.length; i += 427)
    assert.equal(data.readInt16LE(44 + i * 2), Math.round(pcm[i] * 32767) || 0);
  const dir = await mkdtemp(join(tmpdir(), "pac-art-sound-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = await assetsAt(dir, true);
  const file = await store.put(Readable.from([data]));
  assert.ok(isAttachment(file.id) && file.id.endsWith(".wav"));
  assert.equal(file.type, "audio/wav");
  assert.equal(file.size, data.length);
  assert.deepEqual(await store.put(Readable.from([data])), file);
  assert.equal((await store.list()).length, 1);
});
