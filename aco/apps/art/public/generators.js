import { isAudioAsset } from "./assetTypes.js";
import { $, clamp, esc, icon, menu, toast } from "./common.js";
import { activeMedia, batchCounts, videoMode, defaultVideoRatio, sizeNames } from "./mediaModels.js";
import { pinnedDraft, generationSettings } from "./generationData.js";
import { validOutput } from "./output.js";
import { bounds } from "./render.js";

const media = ["image", "video"];
const coordinate = (n) => Math.round(clamp(n, -900000, 900000));
const size = (d, caps) => {
  if (d.output?.w) return { w: d.output.w, h: d.output.h };
  if (d.kind === "image" && /^\d{1,4}x\d{1,4}$/.test(d.size)) {
    const [w, h] = d.size.split("x").map(Number);
    if (w > 0 && h > 0 && Math.max(w, h) <= 8192) return { w, h };
  }
  const model = activeMedia(d, caps);
  const fallback =
    d.kind === "video"
      ? defaultVideoRatio(model, videoMode(d, model), d.refs) || "16:9"
      : sizeNames[d.size]?.match(/\d+:\d+/)?.[0] || "1:1";
  const [a, b] = (d.ratio || fallback).split(":").map(Number);
  const ratio = a > 0 && b > 0 ? clamp(a / b, 0.1, 10) : 1;
  const max = d.kind === "video" ? 1280 : 1024;
  return { w: Math.round(max * Math.min(1, ratio)), h: Math.round(max / Math.max(1, ratio)) };
};

// Keep unsent descriptions private to this browser tab. Only confirmed jobs
// may enter the shared project document. Never recover a patch or a charge.
function savedDraft(d) {
  if (
    !d ||
    !media.includes(d.kind) ||
    d.patch ||
    typeof d.prompt !== "string" ||
    d.prompt.length > 4000 ||
    !Array.isArray(d.refs) ||
    d.refs.length > (d.kind === "image" ? 16 : 70) ||
    !d.refs.every(
      (id) =>
        typeof id === "string" &&
        (/^[\da-f]{64}\.(gif|jpg|webp|png)$/.test(id) ||
          (d.kind === "video" && (/^[\da-f]{64}\.(mp4|webm|mov)$/.test(id) || isAudioAsset(id)))),
    )
  )
    return;
  const result = { kind: d.kind, prompt: d.prompt, refs: [...d.refs], ...generationSettings(d) };
  if (d.kind === "video" && ["references", "frames"].includes(d.frameInput)) result.frameInput = d.frameInput;
  if (d.kind === "video" && d.tailOnly && d.refs.length) result.tailOnly = true;
  if (d.skipProjectBrand === true) result.skipProjectBrand = true;
  for (const k of [
    "tool",
    "mediaModel",
    "mediaMode",
    "quality",
    "size",
    "background",
    "format",
    "resolution",
    "duration",
    "ratio",
  ])
    if (typeof d[k] === "string" && d[k].length <= 60) result[k] = d[k];
  if (result.kind === "video" && result.mediaMode === "reference-to-video") {
    result.frameInput = "references";
    delete result.mediaMode;
  }
  if (typeof d.audio === "boolean") result.audio = d.audio;
  if (typeof d.promptExpansion === "boolean") result.promptExpansion = d.promptExpansion;
  if (Number.isInteger(d.seed)) result.seed = d.seed;
  if (typeof d.negativePrompt === "string" && d.negativePrompt.length <= 2000)
    result.negativePrompt = d.negativePrompt;
  if (d.kind === "image" && validOutput(d.output)) result.output = d.output;
  if (d.kind === "image" && batchCounts.includes(d.count)) result.count = d.count;
  return result;
}

export function mountGenerators(state) {
  const { doc, canvas, actions } = state;
  const view = $("#viewport"),
    layer = $("#draft-frames");
  const key = "pac-art-generators-" + doc.id;
  const frames = new Map();
  const idFor = (kind, page = doc.pageId) => page + "/" + kind;
  let active, gesture, saveTimer, lastHTML;
  try {
    const rows = JSON.parse(sessionStorage.getItem(key) ?? "[]");
    if (Array.isArray(rows))
      for (const row of rows.slice(0, 64)) {
        if (!row || !doc.pages.some((p) => p.id === row.pageId) || ![row.x, row.y].every(Number.isFinite))
          continue;
        const draft = savedDraft(row.draft);
        if (draft)
          frames.set(idFor(draft.kind, row.pageId), {
            pageId: row.pageId,
            x: coordinate(row.x),
            y: coordinate(row.y),
            ...size(draft, state.caps),
            draft,
          });
      }
  } catch {}
  const current = () => [...frames.values()].filter((f) => f.pageId === doc.pageId);
  function save() {
    clearTimeout(saveTimer);
    const records = [];
    for (const [id, f] of frames) {
      if (!doc.pages.some((p) => p.id === f.pageId)) {
        frames.delete(id);
        continue;
      }
      const draft = savedDraft(pinnedDraft(f.draft, state.caps));
      if (draft) records.push({ x: f.x, y: f.y, pageId: f.pageId, draft });
    }
    try {
      if (records.length) sessionStorage.setItem(key, JSON.stringify(records));
      else sessionStorage.removeItem(key);
    } catch {}
  }
  function debounce() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(save, 250);
  }
  function position() {
    const { x, y, z } = canvas.camera();
    for (const el of layer.children) {
      const f = frames.get(el.dataset.frame);
      if (!f) continue;
      Object.assign(el.style, {
        left: x + z * f.x + "px",
        top: y + z * f.y + "px",
        width: z * f.w + "px",
        height: z * f.h + "px",
      });
    }
  }
  function draw() {
    const html = current()
      .map((f) => {
        const d = f.draft,
          video = d.kind === "video",
          selected = f === active;
        const name = video ? "视频生成" : "图像生成";
        const label = d.output?.w
          ? d.output.w + " × " + d.output.h
          : d.size && d.size !== "auto"
            ? sizeNames[d.size] || d.size.replace("x", " × ")
            : [d.ratio === "adaptive" ? "智能匹配" : d.ratio, d.resolution].filter(Boolean).join(" · ") ||
              (video ? "自动" : "自动匹配");
        return (
          '<button class="draft-frame' +
          (selected ? " generator-frame" : "") +
          '" data-frame="' +
          esc(idFor(d.kind)) +
          '" aria-label="' +
          name +
          '草稿" aria-pressed="' +
          selected +
          '">' +
          (selected
            ? '<span class="frame-caption">' +
              icon(video ? "Video" : "Image", 13) +
              (video ? "Video Generator" : "Image Generator") +
              '<span class="spacer"></span><span class="frame-size">' +
              esc(label) +
              "</span></span>"
            : "") +
          (video
            ? icon("Video", 80)
            : '<svg class="draft-art" aria-hidden="true" viewBox="0 0 128 88"><circle cx="90" cy="13" r="11"/><path d="M3 76 45 11Q49 5 53 11L82 57 88 48Q93 39 98 48L124 76Q128 83 120 83H8Q-1 83 3 76Z"/></svg>') +
          "</button>"
        );
      })
      .join("");
    if (!gesture && html !== lastHTML) {
      layer.innerHTML = html;
      lastHTML = html;
    }
    position();
  }
  function update() {
    const d = state.draft;
    if (state.panel !== "dock" || !media.includes(d.kind) || d.patch) {
      const fit = active?.pageId === doc.pageId && canvas.visible().length && !state.sending;
      active = undefined;
      draw();
      save();
      if (fit) canvas.fit([...canvas.visible(), ...current()]);
      return;
    }
    const key = idFor(d.kind);
    let frame = frames.get(key);
    const { w, h } = size(d, state.caps);
    const refocus = !frame || frame !== active || frame.w !== w || frame.h !== h;
    if (!frame) {
      const occupied = [...canvas.visible(), ...current()];
      const area = bounds(occupied);
      frame = {
        pageId: doc.pageId,
        x: occupied.length ? coordinate(area.x + area.w + 48) : 0,
        y: occupied.length ? coordinate(area.y) : 0,
        w,
        h,
      };
      frames.set(key, frame);
    }
    if (frame.w !== w || frame.h !== h) {
      // Keep the left edge anchored when widening a frame beside existing work.
      frame.y = coordinate(frame.y + (frame.h - h) / 2);
    }
    Object.assign(frame, { w, h, draft: d });
    active = frame;
    draw();
    if (refocus) canvas.frameGenerator(frame);
    debounce();
  }
  function remove(frame) {
    if (!frame) return;
    frames.delete(idFor(frame.draft.kind, frame.pageId));
    if (frame === active) {
      active = undefined;
      actions.run("close-dock").catch((e) => toast(e.message));
    }
    draw();
    save();
  }
  function activate(frame) {
    if (state.sending || frame.pageId !== doc.pageId) return;
    if (frame === active) return $("#prompt")?.focus();
    canvas.setTool("select");
    actions.direct(frame.draft, true);
  }
  function target(e) {
    return frames.get(e.target.closest("[data-frame]")?.dataset.frame);
  }
  layer.onpointerdown = (e) => {
    const f = target(e);
    if (!f || e.button !== 0 || gesture || state.sending) return;
    e.stopPropagation();
    const el = e.target.closest("button");
    const from = canvas.point(e);
    gesture = { id: e.pointerId, from, el, f, x: f.x, y: f.y, moved: false };
    el.setPointerCapture(e.pointerId);
  };
  layer.onpointermove = (e) => {
    const g = gesture;
    if (!g || g.id !== e.pointerId) return;
    e.stopPropagation();
    const point = canvas.point(e);
    const dx = point.x - g.from.x,
      dy = point.y - g.from.y;
    if (!g.moved && Math.hypot(dx, dy) * canvas.camera().z < 4) return;
    g.moved = true;
    g.f.x = coordinate(g.x + dx);
    g.f.y = coordinate(g.y + dy);
    position();
  };
  layer.onpointerup = layer.onpointercancel = (e) => {
    if (!gesture || gesture.id !== e.pointerId) return;
    e.stopPropagation();
    const { f, moved, x, y } = gesture;
    gesture = undefined;
    if (e.type === "pointercancel") Object.assign(f, { x, y });
    else if (!moved) activate(f);
    draw();
    save();
  };
  layer.onclick = (e) => {
    const f = target(e);
    if (f && e.detail === 0) activate(f);
  };
  layer.oncontextmenu = (e) => {
    const f = target(e);
    if (!f) return;
    e.preventDefault();
    e.stopPropagation();
    menu(
      { left: e.clientX, top: e.clientY, bottom: e.clientY },
      [
        ["继续编辑", "Pencil", "edit"],
        ["删除草稿", "Trash2", "delete"],
      ],
      (key) => (key === "edit" ? activate(f) : remove(f)),
    );
  };
  layer.onkeydown = (e) => {
    const f = target(e);
    if (!f) return;
    if (e.key === "Backspace" || e.key === "Delete") {
      e.preventDefault();
      e.stopPropagation();
      remove(f);
    }
    if (e.key === " ") e.stopPropagation();
  };
  const resize = new ResizeObserver(() => {
    if (active && state.panel === "dock" && !gesture) canvas.frameGenerator(active);
  });
  resize.observe(view);
  view.addEventListener("camera-change", position);
  window.addEventListener("pagehide", save);
  draw();
  return {
    update,
    debounce,
    save,
    pageChanged() {
      if (state.panel === "dock") actions.run("close-dock").catch((e) => toast(e.message));
      active = undefined;
      gesture = undefined;
      draw();
      save();
    },
    draft(kind) {
      return frames.get(idFor(kind))?.draft;
    },
    placement(d) {
      if (d.kind !== active?.draft.kind || d.patch) return;
      const { x, y, w, h } = active;
      return { x, y, w, h };
    },
    accepted(kind) {
      const f = frames.get(idFor(kind));
      if (f) remove(f);
    },
    dispose() {
      resize.disconnect();
      view.removeEventListener("camera-change", position);
      window.removeEventListener("pagehide", save);
      save();
    },
  };
}
