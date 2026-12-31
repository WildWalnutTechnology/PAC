import { hasBorder, shapeMarkup, shapeStyle } from "./shape.js";
import { fontFamily } from "./typeFace.js";
import { $, $$, clamp, uid, esc, mediaURL, storage } from "./common.js";
import { snapMove } from "./alignment.js";
import { bounds, layerName, vectorPicture } from "./render.js";
import { applyLayerChanges, fonts, pointTextSize } from "./textLayout.js";

function makeNode(node) {
  const el = document.createElement("div");
  el.dataset.node = node.id;
  el.className = "node " + node.kind;
  if (node.kind === "image" || node.kind === "video") {
    const media = document.createElement(node.kind === "image" ? "img" : "video");
    el.dataset.media = node.asset;
    if (node.vector) el.dataset.vector = JSON.stringify(node.vector);
    media.draggable = false;
    media.src = mediaURL(node.asset);
    if (node.kind === "video") {
      media.controls = true;
      media.preload = "metadata";
      media.playsInline = true;
    } else {
      media.alt = layerName(node);
      media.decoding = "async";
      if (node.vector)
        vectorPicture(node, media).catch(() => {
          media.src = mediaURL(node.asset);
        });
    }
    el.append(media);
  }
  return el;
}
const px = (n) => n + "px";
function styleNode(el, n) {
  el.hidden = !!n.hidden;
  el.classList.toggle("locked", !!n.locked);
  el.style.cssText = "";
  Object.assign(el.style, {
    left: px(n.x),
    top: px(n.y),
    width: px(n.w),
    height: px(n.h),
    opacity: n.opacity ?? 1,
    transform:
      "rotate(" + (n.angle || 0) + "deg) scale(" + (n.flipX ? -1 : 1) + "," + (n.flipY ? -1 : 1) + ")",
  });
  const color = n.color || (n.kind === "frame" ? "#ffffff" : "#161619");
  if (n.kind === "text") {
    el.textContent = n.text;
    Object.assign(el.style, {
      color,
      fontSize: px(n.fontSize ?? 48),
      fontFamily: fontFamily(n, fonts[n.font || "sans"]),
      fontWeight: n.bold ? 700 : 400,
      fontStyle: n.italic ? "italic" : "normal",
      textAlign: n.align ?? "left",
    });
  } else if (n.kind === "path" || n.kind === "line") {
    const points =
      n.kind === "path"
        ? n.points
        : [
            [0, 0],
            [1, 1],
          ];
    const coords = points.map((p) => p[0] * n.w + "," + p[1] * n.h).join(" ");
    el.innerHTML =
      '<svg width="100%" height="100%" overflow="visible"><polyline fill="none" stroke-linecap="round" stroke-linejoin="round" points="' +
      coords +
      '" stroke="' +
      esc(color) +
      '" stroke-width="' +
      Number(n.stroke || 3) +
      '"/></svg>';
  } else if (n.kind === "image") {
    const [x, y, w, h] = n.crop ?? [0, 0, 1, 1];
    Object.assign(el.firstChild.style, {
      width: 100 / w + "%",
      height: 100 / h + "%",
      left: (-100 * x) / w + "%",
      top: (-100 * y) / h + "%",
    });
  } else if (n.kind !== "video") {
    if (hasBorder(n)) {
      el.style.backgroundColor = "transparent";
      const markup = shapeMarkup(n);
      if (el.dataset.regions !== markup) {
        el.innerHTML =
          '<svg width="100%" height="100%" viewBox="0 0 ' +
          Number(n.w) +
          " " +
          Number(n.h) +
          '" preserveAspectRatio="none" style="display:block">' +
          markup +
          "</svg>";
        el.dataset.regions = markup;
      }
    } else {
      if (el.dataset.regions) {
        el.replaceChildren();
        delete el.dataset.regions;
      }
      el.style.backgroundColor = color;
    }
    el.style.borderRadius = n.kind === "ellipse" ? "50%" : px(n.radius || 0);
  }
}

function contained(board, node) {
  return (
    node.id !== board.id &&
    node.x + node.w / 2 >= board.x &&
    node.y + node.h / 2 >= board.y &&
    node.x + node.w / 2 < board.x + board.w &&
    node.y + node.h / 2 < board.y + board.h
  );
}
const intersect = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const rect = (a, b) => ({
  x: Math.min(a.x, b.x),
  y: Math.min(a.y, b.y),
  w: Math.max(1, Math.abs(a.x - b.x)),
  h: Math.max(1, Math.abs(a.y - b.y)),
});
const limit = (n) => clamp(n, -1e6, 1e6);

export function createCanvas(doc, events) {
  const view = $("#viewport"),
    world = $("#world"),
    slots = $("#media-slots"),
    box = $("#selection"),
    marquee = $("#marquee"),
    guides = $("#smart-guides");
  let pageId = doc.pageId;
  const viewKey = () => "view-" + doc.id + (!pageId || pageId === "main" ? "" : "/" + pageId);
  const stored = storage.get(viewKey(), null);
  const camera = stored ?? { x: 0, y: 0, z: 1 };
  const selected = new Set();
  const pencil = { stroke: 4, opacity: 1 };
  const ink = () =>
    getComputedStyle(view).colorScheme === "dark" && doc.background === "auto" ? "#f1f3f7" : "#1b1b1e";
  const brush = () => (tool === "path" ? { kind: "path", color: ink(), ...pencil } : null);
  function styleProperty(key, value) {
    const list = editable(),
      node = list[0];
    if (
      ((!node && brush()) || (node?.kind === "path" && list.length === 1)) &&
      ["opacity", "stroke", "color"].includes(key)
    ) {
      pencil[key] = value;
      if (!node) return highlight();
    }
    if (node) patch(shapeStyle(node, key, value));
  }
  const histories = new Map(),
    points = new Map();
  function historyFor(id) {
    if (!histories.has(id)) histories.set(id, { undo: [], redo: [] });
    return histories.get(id);
  }
  let { undo, redo } = historyFor(pageId);
  let tool = "select",
    drag,
    lastTap,
    panKey = false,
    clipboard,
    pinch,
    frame,
    editField;
  const abort = new AbortController(),
    signal = abort.signal;
  const nodes = () => doc.nodes;
  const visible = () => nodes().filter((n) => !n.hidden);
  const picked = () => nodes().filter((n) => selected.has(n.id));
  const editable = () => picked().filter((n) => !n.locked);
  const snapshot = ({ nodes, background } = doc) => JSON.stringify({ nodes, background });
  const pos = (e) => {
    const r = view.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const at = (p) => ({ x: (p.x - camera.x) / camera.z, y: (p.y - camera.y) / camera.z });
  const center = () => ({ x: view.clientWidth / 2, y: view.clientHeight / 2 });
  const select = (ids) => {
    selected.clear();
    for (const n of nodes()) if (ids.includes(n.id)) selected.add(n.id);
  };
  // A fitted view tracks the drawable area when a sidebar opens or resizes.
  // User zoom, pan, a focused layer, or a generator frame keeps its own camera.
  function applyCamera(fitted = false) {
    camera.fitted = fitted;
    world.style.transform = "translate(" + px(camera.x) + "," + px(camera.y) + ") scale(" + camera.z + ")";
    world.style.setProperty("--inverse", 1 / camera.z);
    slots.style.transform = world.style.transform;
    slots.style.setProperty("--inverse", 1 / camera.z);
    view.style.setProperty("--grid-size", px(20 * camera.z));
    view.style.setProperty("--grid-pos", px(camera.x) + " " + px(camera.y));
    $("#zoom").textContent = Math.round(camera.z * 100) + "%";
    drawSelection();
    view.dispatchEvent(new Event("camera-change"));
  }
  function zoom(value, p = center()) {
    const old = at(p);
    camera.z = clamp(value, 0.025, 8);
    camera.x = p.x - old.x * camera.z;
    camera.y = p.y - old.y * camera.z;
    applyCamera();
  }
  function fit(list = visible()) {
    const b = bounds(list);
    camera.z = list.length
      ? clamp(Math.min((view.clientWidth - 128) / b.w, (view.clientHeight - 168) / b.h), 0.025, 1.5)
      : 1;
    camera.x = view.clientWidth / 2 - (b.x + b.w / 2) * camera.z;
    camera.y = view.clientHeight / 2 - (b.y + b.h / 2) * camera.z;
    const all = visible();
    applyCamera(list.length === all.length && list.every((n, i) => n === all[i]));
  }

  function drawSelection() {
    const list = picked().filter((n) => !n.hidden);
    box.hidden = !list.length || !!editField || tool !== "select";
    if (box.hidden) {
      $("#context").classList.remove("on-image");
      return;
    }
    const b = bounds(list);
    Object.assign(box.style, {
      left: px(camera.x + b.x * camera.z),
      top: px(camera.y + b.y * camera.z),
      width: px(b.w * camera.z),
      height: px(b.h * camera.z),
    });
    box.classList.toggle(
      "fixed",
      list.some((n) => n.locked),
    );
    box.dataset.measure = Math.round(b.w) + " × " + Math.round(b.h);
    const single = list.length === 1 && list[0].kind === "image";
    box.dataset.name = single ? layerName(list[0]) : "";
    const toolbar = $("#context");
    toolbar.classList.toggle("on-image", single);
    if (single) {
      toolbar.style.setProperty("--object-center", px(camera.x + (b.x + b.w / 2) * camera.z));
      toolbar.style.setProperty("--object-top", px(camera.y + b.y * camera.z));
    }
  }
  function highlight() {
    for (const el of world.children) el.classList.toggle("chosen", selected.has(el.dataset.node));
    drawSelection();
    events.selection(picked());
  }
  function paint() {
    for (const id of selected) if (!nodes().some((n) => n.id === id)) selected.delete(id);
    const saved = new Map([...world.children].map((el) => [el.dataset.node, el]));
    for (let i = 0; i < nodes().length; i++) {
      const n = nodes()[i];
      let el = saved.get(n.id);
      if (
        el &&
        (!el.classList.contains(n.kind) ||
          (n.asset && (el.dataset.media !== n.asset || el.dataset.vector !== JSON.stringify(n.vector))))
      ) {
        el.remove();
        el = null;
      }
      if (!el) el = makeNode(n);
      if (world.children[i] !== el) world.insertBefore(el, world.children[i] ?? null);
      saved.delete(n.id);
      styleNode(el, n);
    }
    for (const el of saved.values()) el.remove();
    view.style.backgroundColor = doc.background === "auto" ? "" : doc.background;
    $("#empty").hidden = !!nodes().length || tool !== "select";
    highlight();
    $('[data-act="undo"]').disabled = !undo.length;
    $('[data-act="redo"]').disabled = !redo.length;
  }
  function record(before, id = pageId) {
    const history = historyFor(id);
    history.undo.push(before);
    if (history.undo.length > 60) history.undo.shift();
    history.redo.length = 0;
    events.change();
  }
  function finish(before) {
    if (before !== snapshot()) record(before);
    paint();
  }
  function mutate(fn) {
    const before = snapshot();
    fn();
    finish(before);
  }
  function restore(from, to) {
    if (!from.length) return;
    to.push(snapshot());
    Object.assign(doc, JSON.parse(from.pop()));
    paint();
    events.change();
  }
  function setTool(next) {
    tool = next;
    view.dataset.tool = next;
    for (const b of $$("[data-tool]")) b.classList.toggle("active", b.dataset.tool === next);
    if (tool !== "select") selected.clear();
    $("#empty").hidden = !!nodes().length || tool !== "select";
    highlight();
  }

  function insert(page, list, point) {
    if (list.length + page.nodes.length > 600) throw Error("画布已满，请新建页面。");
    const b = bounds(list);
    const existing = page.nodes.filter((n) => !n.hidden);
    const area = bounds(existing);
    const c = page === doc ? at(center()) : { x: 0, y: 0 };
    const target =
      point ??
      (existing.length ? { x: area.x + area.w + 48, y: area.y } : { x: c.x - b.w / 2, y: c.y - b.h / 2 });
    for (const n of list) {
      n.x = limit(Math.round(n.x - b.x + target.x));
      n.y = limit(Math.round(n.y - b.y + target.y));
      page.nodes.push(n);
    }
  }
  function add(list, point, focus = true) {
    if (!list.length) return;
    setTool("select");
    mutate(() => {
      insert(doc, list, point);
      select(list.map((n) => n.id));
    });
    if (focus) fit(!point && visible().length <= 6 ? visible() : list);
  }
  function addToPage(list, id, point, focus = true) {
    if (!id || id === pageId) return add(list, point, focus);
    const page = doc.pages.find((p) => p.id === id);
    if (!page) throw Error("原页面已删除，请从素材库重新添加。");
    if (!list.length) return;
    const before = snapshot(page);
    insert(page, list, point);
    historyFor(id).fitNext = true;
    record(before, id);
  }

  // Additional boards from a direction review go under the earlier row.
  // Never reposition existing work, including boards the user moved by hand.
  function boardPoint(m, occupied = visible()) {
    if (!m.job?.source || !occupied.length) return;
    const source = doc.messages.find((row) => row.id === m.job.source && row.conversation === m.conversation);
    if (source?.job?.stage !== "validate") return;
    const peers = occupied.filter((node) => node.boardOf === source.id);
    const area = bounds(occupied);
    if (!peers.length) return { x: area.x, y: area.y + area.h + 48 };
    const row = bounds(peers);
    // Include any overlapping or rotated layers in the reserved area.
    const rest = occupied.filter((n) => bounds([n]).y + bounds([n]).h > row.y);
    const reserved = bounds(rest);
    return { x: Math.max(row.x + row.w, reserved.x + reserved.w) + 48, y: row.y };
  }

  function placeResult(n, m) {
    const other = m.pageId && m.pageId !== pageId && doc.pages.find((p) => p.id === m.pageId);
    const board = boardPoint(m, other ? other.nodes.filter((node) => !node.hidden) : visible());
    const point = board || m.job?.placement;
    if (board) n.boardOf = m.job.source;
    if (other) return addToPage([n], other.id, point);
    add([n], point, !point);
    if (board) {
      const all = visible();
      fit(all.length <= 8 ? all : all.filter((item) => item.boardOf === n.boardOf));
    }
  }

  function showPending(frameView = false) {
    const media = doc.messages.filter(
      (m) =>
        (!m.pageId || m.pageId === pageId) &&
        m.job?.state === "pending" &&
        ["image", "video"].includes(m.job.kind),
    );
    slots.replaceChildren();
    view.classList.toggle("rendering", !!media.length);
    if (!media.length) return;
    const existing = visible();
    const area = bounds(existing);
    let x = existing.length ? area.x + area.w + 48 : 0;
    const reserved = [...existing];
    const placeholders = media.map((m) => {
      const [w, h] = (m.job.ratio || "").split(":").map(Number);
      const ratio = w > 0 && h > 0 ? clamp(w / h, 0.4, 2.5) : m.job.kind === "video" ? 16 / 9 : 1;
      const edge = clamp(area.h || 800, 380, 1600);
      const point = boardPoint(m, reserved);
      const box = {
        x,
        y: area.y,
        w: edge * Math.min(1, ratio),
        h: edge / Math.max(1, ratio),
        ...m.job.placement,
        ...(point && { ...point, boardOf: m.job.source }),
      };
      reserved.push(box);
      const slot = document.createElement("div");
      slot.className = "media-slot";
      Object.assign(slot.style, { left: px(box.x), top: px(box.y), width: px(box.w), height: px(box.h) });
      slot.innerHTML = "<span>生成中</span>";
      slots.append(slot);
      x += box.w + 48;
      return box;
    });
    if (frameView && !drag && !editField)
      fit([...(existing.length <= 6 ? existing : existing.slice(-1)), ...placeholders]);
  }
  function editText(n) {
    if (n.locked || n.kind !== "text" || editField) return;
    const el = $('[data-node="' + n.id + '"]', world);
    const field = document.createElement("textarea");
    field.value = n.text;
    field.maxLength = 8000;
    let width = n.w,
      height = n.h,
      canceled = false;
    field.setAttribute("aria-label", "编辑文字");
    const before = snapshot();
    editField = field;
    el.replaceChildren(field);
    drawSelection();
    field.focus();
    field.select();
    field.oninput = () => {
      const size = n.autoWidth ? pointTextSize(n, field.value) : n;
      width = size.w;
      el.style.width = px(width);
      field.style.height = "1px";
      height = Math.min(32768, Math.max(size.h, field.scrollHeight));
      el.style.height = px(height);
      field.style.height = "100%";
    };
    field.onkeydown = (e) => {
      if (e.isComposing) return;
      if (e.key === "Escape") {
        canceled = true;
        field.blur();
      }
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) field.blur();
    };
    field.onblur = () => {
      if (!canceled) Object.assign(n, { text: field.value.slice(0, 8000), w: width, h: height });
      editField = null;
      finish(before);
    };
  }
  function groupIds(n, solo) {
    return !solo && n.group
      ? nodes()
          .filter((other) => other.group === n.group)
          .map((other) => other.id)
      : [n.id];
  }
  function down(e) {
    const marked = e.target.closest("[data-node]")?.dataset.node;
    const subject = marked && nodes().find((n) => n.id === marked && n.kind === "image");
    if (
      e.button === 0 &&
      !panKey &&
      (tool === "mark" || (tool === "select" && subject && (e.metaKey || e.ctrlKey) && !e.shiftKey))
    ) {
      e.preventDefault();
      lastTap = null;
      events.mark?.(subject, at(pos(e)));
      return;
    }
    if (tool === "comment" && e.button === 0 && !panKey) {
      e.preventDefault();
      const p = at(pos(e));
      view.dispatchEvent(new CustomEvent("comment-point", { detail: { x: limit(p.x), y: limit(p.y) } }));
      return;
    }
    const video = e.target.closest("video");
    if (
      e.button === 2 ||
      e.target.closest("textarea") ||
      (video &&
        selected.has(e.target.closest("[data-node]")?.dataset.node) &&
        e.clientY > video.getBoundingClientRect().bottom - 48)
    )
      return;
    const p = pos(e);
    points.set(e.pointerId, p);
    if (points.size >= 2) {
      guides.replaceChildren();
      if (drag?.before) Object.assign(doc, JSON.parse(drag.before));
      drag = null;
      marquee.hidden = true;
      const [a, b] = points.values();
      pinch = {
        distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
        z: camera.z,
        world: at({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }),
      };
      view.setPointerCapture(e.pointerId);
      paint();
      return;
    }
    const target = e.target.closest("[data-node]")?.dataset.node;
    const repeat =
      target &&
      tool === "select" &&
      lastTap?.target === target &&
      e.timeStamp - lastTap.time < 380 &&
      Math.hypot(p.x - lastTap.x, p.y - lastTap.y) < 6;
    lastTap = { ...p, time: e.timeStamp, target };
    if (repeat) {
      e.preventDefault();
      lastTap = null;
      const n = nodes().find((n) => n.id === e.target.closest("[data-node]")?.dataset.node);
      if (n?.kind === "text") {
        points.clear();
        return editText(n);
      }
      if (n?.asset) {
        points.clear();
        return events.action("preview", n);
      }
    }
    e.preventDefault();
    document.activeElement?.blur();
    view.setPointerCapture(e.pointerId);
    const origin = at(p),
      handle = e.target.dataset.handle;
    const start = { x: limit(origin.x), y: limit(origin.y) };
    const n = nodes().find((n) => n.id === e.target.closest("[data-node]")?.dataset.node);
    const base = { start, p, pointer: e.pointerId, before: snapshot() };
    if (
      tool === "hand" ||
      panKey ||
      e.button === 1 ||
      (e.pointerType === "touch" && tool === "select" && !n && !handle)
    ) {
      drag = { ...base, type: "pan", cam: { ...camera } };
      view.classList.add("panning");
    } else if (handle && editable().length) {
      drag = {
        ...base,
        type: "scale",
        handle,
        originals: structuredClone(editable()),
        b: bounds(editable()),
      };
    } else if (tool === "mark" || tool === "comment") {
      points.delete(e.pointerId);
      return;
    } else if (tool !== "select") {
      // A hand-drawn placement fixes the current view. Reopening a drawing
      // must preserve its zoom instead of fitting the first tiny layer.
      camera.fitted = false;
      if (nodes().length >= 600) {
        points.delete(e.pointerId);
        events.action("full");
        return;
      }
      const color =
        tool === "frame" ? "#ffffff" : ["text", "path", "line"].includes(tool) ? ink() : "#a4c5ff";
      const item = { id: uid(), kind: tool, x: start.x, y: start.y, w: 1, h: 1, color };
      if (tool === "text")
        Object.assign(item, { text: "输入文字", fontSize: 42, w: 290, h: 64, autoWidth: true });
      if (tool === "path")
        Object.assign(item, {
          ...pencil,
          points: [
            [0, 0],
            [1, 1],
          ],
        });
      if (tool === "line") item.stroke = 3;
      if (tool === "frame") nodes().unshift(item);
      else nodes().push(item);
      drag = { ...base, type: "create", item, coords: [start] };
      select([item.id]);
      paint();
    } else if (n) {
      const ids = groupIds(n, e.metaKey || e.ctrlKey || e.altKey);
      if (e.shiftKey)
        for (const id of ids) {
          if (selected.has(id)) selected.delete(id);
          else selected.add(id);
        }
      else if (!selected.has(n.id) || e.metaKey || e.ctrlKey) select(ids);
      const frames = editable().filter((item) => item.kind === "frame");
      const moving = nodes().filter(
        (item) => !item.locked && (selected.has(item.id) || frames.some((f) => contained(f, item))),
      );
      const moved = new Set(moving);
      const targets = storage.get("guides", true)
        ? visible()
            .filter((item) => !moved.has(item))
            .map((n) => bounds([n]))
        : [];
      drag = {
        ...base,
        type: "move",
        originals: structuredClone(moving),
        targets,
        b: bounds(moving.filter((item) => !item.hidden)),
      };
      highlight();
    } else {
      if (!e.shiftKey) selected.clear();
      drag = { ...base, type: "box", originalIds: [...selected] };
      highlight();
    }
  }
  function showGuides(lines) {
    guides.replaceChildren(
      ...lines.map(({ axis, line, from, to }) => {
        const el = document.createElement("i");
        const v = axis === "y",
          length = px((to - from) * camera.z + 12);
        Object.assign(el.style, {
          left: px(Math.round(camera.x + (v ? line : from) * camera.z) - (v ? 0 : 6)),
          top: px(Math.round(camera.y + (v ? from : line) * camera.z) - (v ? 6 : 0)),
          width: v ? "1px" : length,
          height: v ? length : "1px",
        });
        return el;
      }),
    );
  }
  function move(e) {
    if (!points.has(e.pointerId)) return;
    const p = pos(e);
    points.set(e.pointerId, p);
    if (pinch && points.size >= 2) {
      const [a, b] = points.values();
      camera.z = clamp((pinch.z * Math.hypot(a.x - b.x, a.y - b.y)) / pinch.distance, 0.025, 8);
      camera.x = (a.x + b.x) / 2 - pinch.world.x * camera.z;
      camera.y = (a.y + b.y) / 2 - pinch.world.y * camera.z;
      return applyCamera();
    }
    const d = drag;
    if (!d || d.pointer !== e.pointerId) return;
    const raw = at(p);
    const q = { x: limit(raw.x), y: limit(raw.y) };
    const dx = q.x - d.start.x,
      dy = q.y - d.start.y;
    if (d.type === "pan") {
      camera.x = d.cam.x + p.x - d.p.x;
      camera.y = d.cam.y + p.y - d.p.y;
      return applyCamera();
    }
    if (d.type === "box") {
      const r = rect(d.p, p);
      Object.assign(marquee.style, { left: px(r.x), top: px(r.y), width: px(r.w), height: px(r.h) });
      marquee.hidden = false;
      const area = rect(d.start, q);
      const found = visible().filter((n) => !n.locked && intersect(area, n));
      select([...d.originalIds, ...found.flatMap((n) => groupIds(n))]);
    } else if (d.type === "create") {
      const n = d.item;
      if (n.kind === "path") {
        if (d.coords.length < 8192) d.coords.push(q);
        const xs = d.coords.map((c) => c.x),
          ys = d.coords.map((c) => c.y);
        n.x = Math.min(...xs);
        n.y = Math.min(...ys);
        n.w = Math.max(1, Math.max(...xs) - n.x);
        n.h = Math.max(1, Math.max(...ys) - n.y);
        n.points = d.coords.map((c) => [clamp((c.x - n.x) / n.w, 0, 1), clamp((c.y - n.y) / n.h, 0, 1)]);
      } else {
        const r = rect(d.start, q);
        if (n.kind !== "text" || r.w > 30) {
          Object.assign(n, r);
          if (n.kind === "text") delete n.autoWidth;
        }
        if (n.kind === "text") n.h = Math.max(n.h, 64);
        if (n.kind === "line") n.flipY = dx * dy < 0;
        if (e.shiftKey && ["rect", "ellipse"].includes(n.kind)) n.h = n.w;
      }
    } else {
      const b = d.b;
      let offset;
      if (d.type === "move") {
        const snap = !e.altKey && Math.hypot(dx, dy) * camera.z >= 3;
        offset = snapMove(b, snap ? d.targets : [], Math.round(dx), Math.round(dy), camera.z, e.shiftKey);
        showGuides(offset.guides);
      }
      for (const old of d.originals) {
        const n = nodes().find((item) => item.id === old.id);
        if (d.type === "move") {
          n.x = limit(old.x + offset.x);
          n.y = limit(old.y + offset.y);
        } else {
          const left = d.handle.includes("w"),
            top = d.handle.includes("n");
          let sx = clamp((b.w + (left ? -dx : dx)) / b.w, 0.01, 32768 / b.w);
          let sy = clamp((b.h + (top ? -dy : dy)) / b.h, 0.01, 32768 / b.h);
          const uniform = d.originals.length > 1 || n.asset || n.kind === "text" || n.angle;
          if (e.shiftKey !== !!uniform) sx = sy = Math.min(sx, sy);
          const x = b.x + (left ? b.w : 0),
            y = b.y + (top ? b.h : 0);
          n.x = limit(x + (old.x - x) * sx);
          n.y = limit(y + (old.y - y) * sy);
          n.w = clamp(old.w * sx, 1, 32768);
          n.h = clamp(old.h * sy, 1, 32768);
          if (n.kind === "text") {
            n.fontSize = clamp((old.fontSize || 48) * sy, 4, 1600);
            if (old.autoWidth && sx !== sy) delete n.autoWidth;
            else if (old.autoWidth) n.autoWidth = true;
          }
        }
      }
    }
    if (!frame)
      frame = requestAnimationFrame(() => {
        frame = 0;
        paint();
      });
  }
  function up(e) {
    points.delete(e.pointerId);
    if (points.size < 2) pinch = null;
    if (!drag || e.pointerId !== drag.pointer) return;
    const d = drag;
    drag = null;
    guides.replaceChildren();
    if (frame) {
      cancelAnimationFrame(frame);
      frame = 0;
    }
    marquee.hidden = true;
    view.classList.remove("panning");
    if (e.type === "pointercancel") {
      Object.assign(doc, JSON.parse(d.before));
      return paint();
    }
    if (d.type === "create") {
      const n = d.item;
      if (n.w < 4 && n.h < 4 && n.kind !== "path") {
        n.w = n.kind === "frame" ? 1024 : 240;
        n.h = n.kind === "frame" ? 1024 : n.kind === "line" ? 1 : 180;
      }
      n.w = clamp(n.w, 1, 32768);
      n.h = clamp(n.h, 1, 32768);
      setTool("select");
    }
    finish(d.before);
    if ((d.type === "move" || d.type === "box") && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
      const chosen = picked();
      events.pointed?.(chosen.length === 1 && ["image", "video"].includes(chosen[0].kind) ? chosen[0] : null);
    }
    if (d.item?.kind === "text") editText(d.item);
  }

  function patch(values) {
    mutate(() => editable().forEach((n) => applyLayerChanges(n, values)));
  }
  function command(name) {
    const ids = new Set(editable().map((n) => n.id));
    if (name === "undo") return restore(undo, redo);
    if (name === "redo") return restore(redo, undo);
    if (name === "fit") return fit();
    if (name === "zoom-in" || name === "zoom-out") return zoom(camera.z * (name === "zoom-in" ? 1.25 : 0.8));
    if (name === "actual") return zoom(1);
    if (name === "copy") {
      clipboard = structuredClone(picked());
      return;
    }
    if (name === "paste" || name === "duplicate") {
      const source = name === "duplicate" ? picked() : clipboard;
      if (!source?.length) return;
      const copy = structuredClone(source),
        groups = new Map();
      for (const n of copy) {
        n.id = uid();
        if (n.group) {
          if (!groups.has(n.group)) groups.set(n.group, uid());
          n.group = groups.get(n.group);
        }
      }
      const b = bounds(copy);
      add(copy, { x: b.x + 24 / camera.z, y: b.y + 24 / camera.z }, false);
      if (name === "paste") clipboard = structuredClone(copy);
      return;
    }
    if (!selected.size) return;
    if (name === "group") return patch({ group: uid() });
    if (name === "ungroup") return patch({ group: undefined });
    if (name === "edit-text") return editText(picked()[0]);
    if (name === "fit-selection") return fit(picked());
    mutate(() => {
      const list = nodes();
      if (name === "delete") doc.nodes = list.filter((n) => !ids.has(n.id));
      if (name === "lock" || name === "hide") {
        const key = name === "lock" ? "locked" : "hidden";
        const value = !picked().every((n) => n[key]);
        for (const n of picked()) n[key] = value;
      }
      if (name === "front" || name === "back") {
        const others = list.filter((n) => !ids.has(n.id));
        doc.nodes = name === "front" ? others.concat(editable()) : editable().concat(others);
      }
      if (name === "raise" || name === "lower") {
        const step = name === "raise" ? 1 : -1;
        for (let i = step > 0 ? list.length - 2 : 1; i >= 0 && i < list.length && list[i + step]; i -= step) {
          if (ids.has(list[i].id) && !ids.has(list[i + step].id))
            [list[i], list[i + step]] = [list[i + step], list[i]];
        }
      }
      for (const n of editable()) {
        if (name === "rotate") n.angle = ((n.angle ?? 0) + 90) % 360;
        if (name === "flip") n.flipX = !n.flipX;
      }
    });
  }
  function keydown(e) {
    if (
      e.defaultPrevented ||
      e.target.closest("input,textarea,select,[contenteditable],#questions") ||
      $("dialog[open], :popover-open") ||
      e.isComposing ||
      drag
    )
      return;
    const mod = e.metaKey || e.ctrlKey,
      k = e.key.toLowerCase();
    if (k === " ") {
      e.preventDefault();
      panKey = true;
      view.classList.add("hand");
      return;
    }
    if (k === "escape") {
      setTool("select");
      selected.clear();
      highlight();
      events.action("escape");
      return;
    }
    if (mod && k === "a") {
      e.preventDefault();
      select(visible().map((n) => n.id));
      highlight();
      return;
    }
    const cmd = mod
      ? {
          z: e.shiftKey ? "redo" : "undo",
          y: "redo",
          d: "duplicate",
          c: "copy",
          g: e.shiftKey ? "ungroup" : "group",
          0: "fit",
          1: "actual",
          "=": "zoom-in",
          "-": "zoom-out",
        }[k]
      : { delete: "delete", backspace: "delete", "[": "lower", "]": "raise", 1: "fit" }[k];
    if (cmd) {
      e.preventDefault();
      command(cmd);
      return;
    }
    if (mod) return;
    if (
      k === "tab" &&
      !e.shiftKey &&
      tool === "select" &&
      picked().length === 1 &&
      picked()[0].kind === "image" &&
      !picked()[0].locked &&
      !e.target.closest("button,a")
    ) {
      e.preventDefault();
      return events.action("quick-edit");
    }
    if (k === "@" || k === "m") {
      e.preventDefault();
      return events.action(k === "@" ? "open-mention" : "mark-image");
    }
    const next = {
      v: "select",
      h: "hand",
      f: "frame",
      r: "rect",
      o: "ellipse",
      t: "text",
      p: "path",
      l: "line",
    }[k];
    if (next) return setTool(next);
    if (k === "a" || k === "s") {
      e.preventDefault();
      events.action(k === "a" ? "image" : "video");
      return;
    }
    if (k.startsWith("arrow") && selected.size) {
      e.preventDefault();
      const delta = e.shiftKey ? 10 : 1;
      mutate(() =>
        editable().forEach((n) => {
          n.x = limit(n.x + (k === "arrowleft" ? -delta : k === "arrowright" ? delta : 0));
          n.y = limit(n.y + (k === "arrowup" ? -delta : k === "arrowdown" ? delta : 0));
        }),
      );
    }
  }

  window.addEventListener("pagehide", () => storage.set(viewKey(), camera), { signal });
  window.addEventListener(
    "blur",
    () => {
      panKey = false;
      view.classList.remove("hand");
    },
    { signal },
  );
  view.addEventListener("pointerdown", down, { signal });
  view.addEventListener("pointermove", move, { signal });
  view.addEventListener("pointerup", up, { signal });
  view.addEventListener("pointercancel", up, { signal });
  view.addEventListener(
    "contextmenu",
    (e) => {
      e.preventDefault();
      const id = e.target.closest("[data-node]")?.dataset.node;
      if (id && !selected.has(id)) {
        select([id]);
        highlight();
      }
      events.context({ left: e.clientX, top: e.clientY, bottom: e.clientY });
    },
    { signal },
  );
  view.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey || (!e.deltaX && Math.abs(e.deltaY) >= 45 && Number.isInteger(e.deltaY)))
        zoom(camera.z * Math.exp(-e.deltaY * (e.ctrlKey ? 0.012 : 0.002)), pos(e));
      else {
        camera.x -= e.deltaX || (e.shiftKey ? e.deltaY : 0);
        camera.y -= e.shiftKey ? 0 : e.deltaY;
        applyCamera();
      }
    },
    { passive: false, signal },
  );
  document.addEventListener("keydown", keydown, { signal });
  window.addEventListener(
    "keyup",
    (e) => {
      if (e.key === " ") {
        panKey = false;
        view.classList.remove("hand");
      }
    },
    { signal },
  );
  const resize = new ResizeObserver(() => {
    if (camera.fitted && !drag && !editField && view.clientWidth && view.clientHeight) fit();
    else drawSelection();
  });
  resize.observe(view);
  function activatePage() {
    storage.set(viewKey(), camera);
    pageId = doc.pageId;
    const history = historyFor(pageId);
    ({ undo, redo } = history);
    selected.clear();
    lastTap = null;
    setTool("select");
    events.pointed?.(null);
    paint();
    const previous = storage.get(viewKey(), null);
    if (previous && !previous.fitted && !history.fitNext) {
      Object.assign(camera, previous);
      applyCamera();
    } else fit();
    history.fitNext = false;
    showPending(true);
  }
  paint();
  if (stored && !stored.fitted) applyCamera();
  else fit();
  showPending(true);
  return {
    fit,
    camera: () => ({ ...camera }),
    brush,
    styleProperty,
    frameGenerator(b) {
      camera.z = clamp(Math.min((view.clientWidth - 96) / b.w, (view.clientHeight * 0.658) / b.h), 0.025, 8);
      camera.x = view.clientWidth / 2 - (b.x + b.w / 2) * camera.z;
      camera.y = view.clientHeight / 2 + 20 - (b.y + b.h / 2) * camera.z;
      applyCamera();
    },
    showPending,
    placeResult,
    add,
    addToPage,
    activatePage,
    forgetPage: (id) => histories.delete(id),
    centerPoint(p, offset = 0) {
      camera.x = center().x - p.x * camera.z - offset;
      camera.y = center().y - p.y * camera.z;
      applyCamera();
    },
    command,
    setTool,
    patch,
    picked,
    visible,
    paint,
    mutate,
    contained,
    point: (e) => at(pos(e)),
    select(ids, focus = false) {
      setTool("select");
      select(ids);
      highlight();
      if (focus) fit(picked());
    },
    reset() {
      histories.clear();
      if (pageId !== doc.pageId) return activatePage();
      ({ undo, redo } = historyFor(pageId));
      selected.clear();
      paint();
    },
    busy: () => !!drag || !!editField,
    close() {
      storage.set(viewKey(), camera);
      abort.abort();
      resize.disconnect();
      if (frame) cancelAnimationFrame(frame);
    },
  };
}
