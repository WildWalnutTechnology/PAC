import assert from "node:assert/strict";
import { test } from "node:test";
import { createBoardDraft } from "../src/client/boardDraft.js";

function session(t, overrides = {}, children = []) {
  const writes = [], acknowledgements = [];
  const draft = createBoardDraft({ id: "phone", version: 4, children }, {
    save: async (id, version, next, theme) => {
      writes.push({ id, version, children: next, theme });
      return { id, version: version + 1, children: next, theme };
    },
    load: async () => assert.fail("unexpected load"),
    onSaved: (saved, replacement) => acknowledgements.push({ saved, replacement }),
    onError: (error) => assert.fail(error),
    ...overrides,
  });
  t.after(() => draft.dispose());
  return { writes, acknowledgements, draft };
}

test("the timer saves the latest stroke even when the editor reuses its objects", async (t) => {
  const done = Promise.withResolvers();
  const { draft } = session(t, { delay: 0, onSaved: done.resolve });
  const stroke = { id: "ink", points: [[4, 1]] };
  draft.update([stroke]);
  stroke.points.push([8, 9]);
  draft.update([stroke]);
  stroke.points.length = 0;
  const result = await done.promise;
  assert.equal(result.id, "phone");
  assert.deepEqual(result.children, [{ id: "ink", points: [[4, 1], [8, 9]] }]);
  await draft.flush();
  assert.equal(draft.dirty, false);
});

test("an edit arriving during a save gets the next version and a switching view can await both", async (t) => {
  const first = Promise.withResolvers();
  const calls = [];
  const { draft } = session(t, {
    async save(id, version, children, theme) {
      calls.push([id, version, children.length, theme]);
      if (version === 4) await first.promise;
      return { id, version: version + 1 };
    },
  });
  draft.update([{ id: "a" }]);
  const flushing = draft.flush();
  draft.update([{ id: "a" }, { id: "b" }], "dark");
  assert.equal(draft.version, 4);
  assert.equal(draft.flush(), flushing);
  first.resolve();
  await flushing;
  assert.equal(draft.version, 6);
  assert.deepEqual(calls, [["phone", 4, 1, undefined], ["phone", 5, 2, { themeColorMode: "dark" }]]);
  assert.equal(draft.dirty, false);
});

test("undo during a request is a real edit, even when it matches the previous baseline", async (t) => {
  const { writes, draft } = session(t);
  draft.update([{ id: "undo" }]);
  const flushing = draft.flush();
  draft.update([]);
  await flushing;
  assert.deepEqual(writes.map((w) => w.children.length), [1, 0]);
});

test("a conflict keeps deletions, server additions and a newer local edit", async (t) => {
  const calls = [];
  const { draft, acknowledgements } = session(t, {
    async save(id, version, children) {
      if (version === 4) throw Object.assign(new Error("conflict"), { status: 409 });
      calls.push([version, children.map((node) => node.id)]);
      return { id, version: version + 1, children };
    },
    async load(id) {
      return { id, version: 6, children: [{ id: "removed" }, { id: "remote" }] };
    },
  }, [{ id: "removed" }]);
  draft.update([{ id: "draw" }]);
  const flushing = draft.flush();
  draft.update([{ id: "draw" }, { id: "second" }]);
  await flushing;
  assert.deepEqual(calls, [[6, ["draw", "remote"]], [7, ["draw", "second", "remote"]]]);
  assert.deepEqual(acknowledgements[0].replacement.children.map((n) => n.id), calls[1][1]);
  assert.equal(draft.dirty, false);
});

test("a failed save keeps unsent changes for retry", async (t) => {
  let attempts = 0;
  const { draft } = session(t, {
    async save(id, version, children) {
      if (++attempts === 1) throw new Error("offline");
      assert.deepEqual(children, [{ id: "item" }]);
      return { id, version: version + 1, children };
    },
  });
  draft.update([{ id: "item" }]);
  await assert.rejects(draft.flush(), /offline/);
  assert.equal(draft.dirty, true);
  await draft.flush();
  assert.equal(attempts, 2);
  assert.equal(draft.dirty, false);
});

test("a second conflict rebases the original edits on the newest board without reviving remote removals", async (t) => {
  const calls = [];
  const { draft, acknowledgements } = session(t, {
    async save(id, version, children, theme, previous) {
      calls.push([version, children.map((n) => n.id), JSON.parse(previous).children.map((n) => n.id)]);
      if (version < 6) throw Object.assign(new Error("conflict"), { status: 409 });
      return { id, version: version + 1 };
    },
    async load(id) {
      return calls.length === 1 ? { id, version: 5, children: [{ id: "temporary" }] }
        : { id, version: 6, children: [{ id: "latest" }] };
    },
  });
  draft.update([{ id: "mine" }]);
  const saving = draft.flush();
  draft.update([{ id: "mine" }, { id: "more" }]);
  await saving;
  assert.deepEqual(calls, [
    [4, ["mine"], []],
    [5, ["mine", "temporary"], ["temporary"]],
    [6, ["mine", "latest"], ["latest"]],
    [7, ["mine", "more", "latest"], ["mine", "latest"]],
  ]);
  assert.equal(acknowledgements.length, 2);
  assert.equal(draft.dirty, false);
});

test("an old board's response cannot update a new board", async (t) => {
  const { draft, acknowledgements } = session(t);
  draft.update([{ id: "old" }]);
  const flushing = draft.flush();
  draft.dispose();
  await flushing;
  assert.deepEqual(acknowledgements, []);
});

test("unchanged, selection-only and canceled changes do not write", async (t) => {
  const { draft, writes } = session(t);
  draft.update([]);
  draft.update([{ id: "temp" }]);
  draft.update([]);
  await draft.flush();
  assert.equal(writes.length, 0);
});

// Like fixAutosize, measurement mutates the Plait objects in place, returning
// a new array only when a shape has been adjusted.
const label = () => ({ id: "label", points: [[0, 0], [20, 10]], pacAutosize: true });
function measure(children) {
  if (!children[0].pacAutosize) return children;
  delete children[0].pacAutosize;
  children[0].points[1] = [80, 32];
  return [...children];
}

test("iPhone open, viewport changes and reapplying a remote snapshot never save text measurements", async (t) => {
  for (let open = 0; open < 2; open++) {
    const source = [label()];
    const { draft, writes } = session(t, { previewAutosize: true }, source);
    const rendered = draft.autosize(source, undefined, measure);
    assert.deepEqual(rendered[0].points[1], [80, 32]);
    assert.deepEqual(source, [label()]);
    draft.update(structuredClone(rendered));
    draft.update(structuredClone(rendered), { themeColorMode: "default" }, true);
    assert.equal(draft.dirty, false);
    await draft.flush();
    assert.deepEqual(writes, []);
  }
});

test("a viewport event still saves a direct file import and an explicit theme edit", async (t) => {
  const { draft, writes } = session(t, { previewAutosize: true });
  const imported = [{ id: "file" }];
  draft.update(imported, "dark", true);
  await draft.flush();
  draft.update(imported, "default");
  await draft.flush();
  assert.deepEqual(writes.map((write) => write.theme.themeColorMode), ["dark", "default"]);
  assert.deepEqual(writes[0].children, imported);
});

test("iPhone autosaves real edits without resizing untouched shapes", async (t) => {
  const source = [label()];
  const first = Promise.withResolvers();
  const { draft, writes } = session(t, { previewAutosize: true, delay: 0, onSaved: first.resolve }, source);
  const rendered = draft.autosize(source, undefined, measure);
  const stroke = { id: "ink", points: [[1, 2]] };
  rendered.unshift(stroke);
  draft.update(rendered);
  await first.promise;
  await draft.flush();
  assert.deepEqual(writes[0].children, [stroke, label()]);
  draft.update(rendered);
  assert.equal(draft.dirty, false);
  rendered[1].points[1] = [120, 40];
  draft.update(rendered);
  await draft.flush();
  assert.deepEqual(writes[1].children, rendered);
  assert.equal(writes[1].version, 5);
});

test("a measured label does not overwrite another device's edit on a conflict", async (t) => {
  const source = [label()];
  const remote = { id: "label", points: [[0, 0], [80, 32]] };
  const { draft, acknowledgements } = session(t, {
    previewAutosize: true,
    async save(id, version, children) {
      if (version === 4) throw Object.assign(new Error("conflict"), { status: 409 });
      return { id, version: version + 1, children };
    },
    async load(id) { return { id, version: 6, children: [remote] }; },
  }, source);
  const rendered = draft.autosize(source, undefined, measure);
  draft.update([...rendered, { id: "ink" }]);
  const saving = draft.flush();
  draft.update([...rendered, { id: "ink" }, { id: "more" }]);
  await saving;
  const merged = [remote, { id: "ink" }, { id: "more" }];
  assert.deepEqual(acknowledgements[0].replacement.children, merged);
  assert.deepEqual(acknowledgements[1].saved.children, merged);
  draft.update(merged);
  assert.equal(draft.dirty, false);
});

test("desktop and iPad keep persisting their text measurements", async (t) => {
  const source = [label()];
  const { draft, writes } = session(t, {}, source);
  const rendered = draft.autosize(source, undefined, measure);
  await draft.flush();
  assert.deepEqual(writes[0].children, rendered);
  assert.equal(writes[0].children[0].pacAutosize, undefined);
  assert.deepEqual(writes[0].children[0].points[1], [80, 32]);
});

test("a legacy theme survives a cross-device edit and a conflict as a Plait theme", async (t) => {
  const { draft, acknowledgements } = session(t, {
    async save(id, version, children, theme) {
      if (version === 4) throw Object.assign(new Error("conflict"), { status: 409 });
      assert.deepEqual(theme, { themeColorMode: "starry" });
      return { id, version: version + 1, children, theme };
    },
    async load(id) {
      return { id, version: 5, children: [], theme: "starry" };
    },
  });
  draft.update([{ id: "first" }]);
  await draft.flush();
  assert.deepEqual(acknowledgements[0].replacement.theme, { themeColorMode: "starry" });
  assert.equal(draft.dirty, false);
});

test("同一标题和描述遇到连续版本冲突，仅暂存最后一次未写入的本地文字，不把草稿同步给其他人", async (t) => {
  const { createMindmapData, change, rename, annotate } = await import("@t3tools/pac-mindmap/model");
  const root = createMindmapData().children[0];
  const id = root.children[0].id;
  const edit = (text, description) => change(root, id, (node) => annotate(rename(node, text), { description }));
  const mine = edit("本地标题", "本地说明");
  const recovered = [];
  let conflicts = 0;
  const { draft, acknowledgements } = session(t, {
    async save(boardId, version, children) {
      if (version < 6) throw Object.assign(new Error("conflict"), { status: 409 });
      assert.ok(!JSON.stringify(children).includes("本地"));
      return { id: boardId, version: version + 1, children };
    },
    async load(boardId) {
      const version = 5 + conflicts++;
      return { id: boardId, version, children: [edit("服务器版本" + version, "远端说明")] };
    },
    onConflict: (entries) => recovered.push(...entries),
  }, [root]);
  draft.update([mine]);
  await draft.flush();
  assert.deepEqual(recovered, [{ id, rootId: root.id, text: "本地标题", description: "本地说明" }]);
  assert.equal(acknowledgements[0].replacement.children[0].children[0].data.topic.children[0].text, "服务器版本6");
  assert.equal(draft.dirty, false);
});

test("同一网址竞争时保留本地链接草稿，与修改其他字段互不干扰", async () => {
  const { mergeElements } = await import("../src/shared/ops.js");
  const { createMindmapData, annotate, change, label } = await import("@t3tools/pac-mindmap/model");
  const root = createMindmapData().children[0];
  const source = root.children[0];
  const edit = (fields) => change(root, source.id, (item) => annotate(item, fields));
  const link = "https://example.org/plan";
  const other = "https://example.org/schedule";
  const drafts = [];
  const [merged] = mergeElements([root], [edit({ link })], [edit({ link: other })], drafts);
  assert.equal(merged.children[0].pacNote.link, other);
  assert.deepEqual(drafts, [{ id: source.id, rootId: root.id, text: label(source), link }]);
  const [next] = mergeElements([root], [edit({ link })], [edit({ description: "新说明" })], drafts);
  assert.deepEqual(next.children[0].pacNote, { link, description: "新说明" });
  assert.equal(drafts.length, 1);
});

test("原生画板上的富文本主题沿用本地合并规则，避免产生不能恢复的草稿", async () => {
  const { mergeElements } = await import("../src/shared/ops.js");
  const { createMindmapData } = await import("@t3tools/pac-mindmap/model");
  const root = createMindmapData().children[0];
  const edit = (text) => {
    const next = structuredClone(root);
    next.children[0].data.topic.children = [{ text, bold: true }];
    return next;
  };
  const drafts = [];
  const [next] = mergeElements([root], [edit("本地富文本")], [edit("其他富文本")], drafts);
  assert.deepEqual(next.children[0].data.topic.children, [{ text: "本地富文本", bold: true }]);
  assert.deepEqual(drafts, []);
});
