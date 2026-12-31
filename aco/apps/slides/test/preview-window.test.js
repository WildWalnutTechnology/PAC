import test from "node:test";
import assert from "node:assert/strict";
import { previewWindow } from "../public/preview-window.js";
import { softwareWebGL } from "../public/editor.js";

test("software rendering is opt-in by positive detection", () => {
  const gl = (renderer) => ({ getExtension: () => ({}), getParameter: () => renderer });
  assert.equal(softwareWebGL(gl("ANGLE (Google, Vulkan SwiftShader Device)")), true);
  assert.equal(softwareWebGL(gl("Mesa llvmpipe (LLVM 17)")), true);
  assert.equal(softwareWebGL(gl("ANGLE (Apple M2)")), false);
  assert.equal(softwareWebGL({ getExtension: () => null }), false);
  assert.equal(softwareWebGL({ getExtension() { throw Error("denied"); } }), false);
});

test("page flips reuse only the current revision and its two neighbors", async () => {
  const calls = [];
  const previews = previewWindow(async (page, version, signal) => {
    calls.push({ page, version, signal });
    return new Blob([version + page]);
  }, () => true);
  await previews.show(0, "a", 3);
  assert.equal(await (await previews.show(1, "a", 3)).text(), "a1");
  await previews.show(0, "a", 3);
  assert.deepEqual(calls.map((c) => c.page), [0, 1, 2]);
  assert.equal(calls[2].signal.aborted, true);
  assert.equal(await (await previews.show(1, "b", 3)).text(), "b1");
  assert(calls.every((c) => c.version === "b" || c.signal.aborted));
  previews.clear();
  assert(calls.every((c) => c.signal.aborted));
});

test("one active request per page, failed speculative reads can be retried", async () => {
  const calls = [];
  const gate = Promise.withResolvers();
  const previews = previewWindow(async (page) => {
    calls.push(page);
    if (page === 1 && calls.length === 2) return gate.promise;
    return new Blob([String(page)]);
  }, () => true);
  await previews.show(0, "a", 2);
  const next = previews.show(1, "a", 2);
  gate.reject(new Error("lost"));
  await assert.rejects(next, /lost/);
  assert.deepEqual(calls, [0, 1]);
  await previews.show(1, "a", 2);
  assert.deepEqual(calls, [0, 1, 1]);
});

test("no speculative read while hidden, with oversized images, or after navigation", async () => {
  const calls = [];
  let visible = false;
  const gate = Promise.withResolvers();
  const previews = previewWindow(async (page) => {
    calls.push(page);
    if (page === 1) return gate.promise;
    return { size: page === 3 ? 3000000 : 40 };
  }, () => visible);
  await previews.show(0, "a", 5);
  assert.deepEqual(calls, [0]);
  visible = true;
  const pending = previews.show(1, "a", 5);
  await previews.show(3, "a", 5);
  await previews.show(3, "a", 5);
  gate.resolve({ size: 1 });
  await pending;
  assert.deepEqual(calls, [0, 1, 3, 3]);
});
