import { canSpeak } from "./talkingData.js";
import { $, $$, button, dialog, esc, icon, mediaURL, storage } from "./common.js";

// The toolbar uses the same action IDs as the canvas and its More menu.
// Keep raw preferences independent of a document and the active ACO's capabilities.
const choices = {
  image: [
    ["upscale", "ImageUpscale", "变清晰"],
    ["remove-bg", "Scissors", "去背景"],
    ["erase", "Eraser", "智能消除"],
    ["edit-elements", "Layers", "编辑元素"],
    ["replace-text", "Type", "改文字"],
    ["angles", "Box", "多角度"],
    ["mockup", "Shirt", "实物效果"],
    ["move", "Move", "移动位置"],
    ["outpaint", "Expand", "扩图改比例"],
    ["adjust-color", "SlidersHorizontal", "调色"],
    ["crop", "Crop", "裁剪"],
    ["vectorize", "PenTool", "矢量化"],
    ["transform", "FlipHorizontal2", "翻转与旋转"],
    ["to-prompt", "AtSign", "引用"],
    ["mark-image", "MapPin", "标记 (M)"],
    ["region", "PencilLine", "局部修改"],
    ["animate", "ImagePlay", "图生视频"],
    ["original", "Download", "下载原图"],
    ["split-layers", "Layers", "拆分图层"],
    ["gif", "ImagePlay", "GIF动图"],
    ["talking", "AudioLines", "口播视频"],
  ],
  video: [
    ["to-prompt", "AtSign", "引用视频"],
    ["clip-edit", "Scissors", "视频剪辑"],
    ["clip-remake", "Clapperboard", "片段重拍"],
    ["video-edit", "WandSparkles", "视频编辑"],
    ["extend", "Film", "延长视频"],
    ["clip-enhance", "ImageUpscale", "视频变清晰"],
    ["clip-cutout", "ScanFace", "视频去背景"],
    ["capture", "Camera", "提取当前帧"],
    ["original", "Download", "下载原片"],
  ],
};
const fixed = { image: ["quick-edit", "MessageSquarePlus", "快捷编辑"], video: ["preview", "Play", "播放"] };
const standard = {
  image: [
    "to-prompt",
    "quick-edit",
    "mark-image",
    "edit-elements",
    "replace-text",
    "upscale",
    "remove-bg",
    "region",
    "animate",
    "crop",
    "original",
  ],
  video: ["to-prompt", "preview", ...choices.video.slice(1).map(([id]) => id)],
};
const compact = new Set(["to-prompt", "mark-image", "crop", "original", "capture"]);
const key = (kind) => "toolbar-" + kind;
const divider = '<i class="divider"></i>';
const hasTool = (state, id) =>
  id === "talking"
    ? canSpeak(state.caps)
    : id !== "video-edit" || state.caps?.videoModels?.some((m) => m.modes.includes("video-to-video"));
const descriptor = (kind, id) =>
  fixed[kind][0] === id ? fixed[kind] : choices[kind].find((t) => t[0] === id);
const defaults = (kind) => standard[kind].filter((id) => id !== fixed[kind][0]);
function preference(kind) {
  const saved = storage.get(key(kind), null);
  if (!Array.isArray(saved?.order) || typeof saved.names !== "boolean") return null;
  const order = [...new Set(saved.order.filter((id) => choices[kind].some(([key]) => key === id)))];
  return { order, names: saved.names };
}
export function editableBar(list) {
  const n = list[0];
  return list.length === 1 && !n.locked && !n.vector && (n.kind === "image" || n.kind === "video");
}

export function mediaBar(state, kind) {
  const config = preference(kind);
  const ids = config ? [fixed[kind][0], ...config.order] : standard[kind];
  const html = ids
    .filter((id) => hasTool(state, id))
    .map((id) => {
      const [action, glyph, label] = descriptor(kind, id);
      const line = config
        ? id === fixed[kind][0] && ids.length > 1
        : kind === "image" && (id === "to-prompt" || id === "animate");
      return (
        button(action, glyph, label, config ? "arranged" : "", config?.names ?? !compact.has(id)) +
        (line ? divider : "")
      );
    });
  return html.join("") + button("more", "Ellipsis", "更多");
}

export function toolbarMenu(state, list, rows) {
  if (!editableBar(list)) return rows;
  const kind = list[0].kind;
  const config = preference(kind);
  // Unpinning a command only moves it to More, including across ACO switches.
  const unpinned = config
    ? defaults(kind).filter(
        (id) => hasTool(state, id) && !config.order.includes(id) && !rows.some((row) => row?.[2] === id),
      )
    : [];
  return [
    ["自定义工具栏", "SlidersHorizontal", "customize-toolbar"],
    ...unpinned.map((id) => {
      const [, glyph, label] = descriptor(kind, id);
      return [label, glyph, id];
    }),
    "-",
    ...rows,
  ];
}

// A long toolbar stays in the viewport when the selected picture sits near an edge.
const tracked = new WeakSet();
export function fitBar(bar) {
  bar.scrollLeft = 0;
  if (tracked.has(bar)) return;
  tracked.add(bar);
  const size = () => {
    bar.style.setProperty("--bar-half", Math.ceil(bar.offsetWidth / 2 + 12) + "px");
  };
  const observer = new ResizeObserver(size);
  observer.observe(bar);
  bar.addEventListener(
    "wheel",
    (e) => {
      if (!e.deltaY || e.deltaX || e.ctrlKey || e.metaKey || bar.scrollWidth <= bar.clientWidth + 1) return;
      e.preventDefault();
      e.stopPropagation();
      bar.scrollLeft += e.deltaY;
    },
    { passive: false },
  );
  bar.addEventListener("keydown", (e) => {
    const buttons = $$("button", bar);
    const pos = buttons.indexOf(e.target);
    if (pos < 0 || e.altKey || e.ctrlKey || e.metaKey) return;
    const i = { ArrowLeft: pos - 1, ArrowRight: pos + 1, Home: 0, End: buttons.length - 1 }[e.key];
    if (typeof i !== "number") return;
    e.preventDefault();
    e.stopPropagation();
    buttons[(i + buttons.length) % buttons.length].focus();
  });
}

const gripMessage = "拖动调整顺序，也可按住 Alt 并使用左右方向键";
function previewTool(tool, names, active) {
  const [id, glyph, label] = tool;
  return (
    '<button type="button" ' +
    (active ? 'data-tool-id="' + id + '" draggable="true"' : 'tabindex="-1" class="tool-lead"') +
    ' aria-label="' +
    esc(label) +
    '" title="' +
    esc(label + (active ? " · " + gripMessage : "")) +
    '">' +
    icon(glyph, 16) +
    (names ? "<span>" + esc(label) + "</span>" + (id === "quick-edit" ? "<kbd>Tab</kbd>" : "") : "") +
    "</button>"
  );
}
function pinButton([id, glyph, label]) {
  return (
    '<button type="button" data-pin-tool="' +
    id +
    '">' +
    icon(glyph, 16) +
    "<span>" +
    esc(label) +
    "</span>" +
    icon("Pin", 14) +
    "</button>"
  );
}
export function customizeBar(state, list, changed) {
  if (!editableBar(list)) return;
  const node = list[0],
    { kind } = node;
  const previous = preference(kind);
  const tools = choices[kind].filter(([id]) => hasTool(state, id));
  const available = (id) => tools.some(([key]) => key === id);
  let order = (previous?.order ?? defaults(kind)).filter(available);
  let dragged,
    pristine = !previous;
  const image =
    kind === "image" && node.asset ? '<img alt="" draggable="false" src="' + mediaURL(node.asset) + '">' : "";
  const modal = dialog(
    "自定义工具栏",
    "<p>选择要在" +
      (kind === "image" ? "图片" : "视频") +
      "工具栏中显示的工具，拖动上方工具调整顺序。</p>" +
      '<div class="tool-sample">' +
      image +
      '<div class="tool-strip" aria-label="工具栏预览"><div role="toolbar" aria-label="已固定的工具"></div></div></div>' +
      '<div class="tool-pins">' +
      tools.map(pinButton).join("") +
      '</div><div class="tool-sr" role="status"></div>',
    '<label class="tool-names"><input type="checkbox" role="switch">显示工具名称</label>' +
      '<button type="button" data-reset-order>恢复默认</button><button type="button" class="secondary" data-abort-order>取消</button>' +
      '<button type="button" class="primary" data-apply-order>保存</button>',
  );
  modal.dataset.panel = "tool-order";
  const strip = $(".tool-strip", modal),
    preview = $('[role="toolbar"]', strip),
    pins = $(".tool-pins", modal),
    toggle = $(".tool-names input", modal);
  const announce = $('[role="status"]', modal);
  toggle.checked = previous?.names ?? true;
  function draw(focus, scroll) {
    preview.innerHTML =
      previewTool(fixed[kind], toggle.checked, false) +
      (order.length ? divider : "") +
      order.map((id) => previewTool(descriptor(kind, id), toggle.checked, true)).join("");
    for (const btn of $$("[data-pin-tool]", pins)) {
      const pinned = order.includes(btn.dataset.pinTool);
      btn.setAttribute("aria-pressed", String(pinned));
      btn.title = (pinned ? "取消固定" : "固定到工具栏") + " · " + btn.textContent;
    }
    if (focus) {
      const control = $('[data-tool-id="' + focus + '"]', preview);
      if (!control) return;
      if (!scroll) control.focus({ preventScroll: true });
      control.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }
  function move(id, to) {
    const i = order.indexOf(id);
    if (i < 0 || to < 0 || to >= order.length || i === to) return;
    order.splice(i, 1);
    order.splice(to, 0, id);
    pristine = false;
    draw(id);
    announce.textContent =
      descriptor(kind, id)[2] + "，第 " + (to + 1) + " 位，共 " + order.length + " 个工具";
  }
  preview.onkeydown = (e) => {
    const id = e.target.dataset.toolId;
    if (!id) return;
    const pos = order.indexOf(id);
    const to = { ArrowLeft: pos - 1, ArrowRight: pos + 1, Home: 0, End: order.length - 1 }[e.key];
    if (typeof to !== "number") return;
    e.preventDefault();
    e.stopPropagation();
    if (e.altKey) move(id, to);
    else $$("[data-tool-id]", preview)[to]?.focus();
  };
  const mime = "application/x-pac-art-tool";
  const clear = () => {
    dragged = null;
    for (const b of $$(".dragging,.target", preview)) b.classList.remove("dragging", "target");
  };
  preview.ondragstart = (e) => {
    const tool = e.target.closest("[data-tool-id]");
    if (!tool) return;
    dragged = tool.dataset.toolId;
    tool.classList.add("dragging");
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData(mime, "move");
  };
  strip.ondragover = (e) => {
    if (!dragged || !e.dataTransfer.types.includes(mime)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    const rect = strip.getBoundingClientRect();
    if (e.clientX < rect.left + 24) strip.scrollLeft -= 20;
    if (e.clientX > rect.right - 24) strip.scrollLeft += 20;
    const target = e.target.closest("[data-tool-id]");
    for (const b of $$(".target", preview)) if (b !== target) b.classList.remove("target");
    if (target && target.dataset.toolId !== dragged) target.classList.add("target");
  };
  strip.ondrop = (e) => {
    if (!dragged || !e.dataTransfer.types.includes(mime)) return;
    e.preventDefault();
    const id = dragged;
    const target = e.target.closest("[data-tool-id]");
    clear();
    move(
      id,
      target ? order.indexOf(target.dataset.toolId) : e.target.closest(".tool-lead") ? 0 : order.length - 1,
    );
  };
  preview.ondragend = clear;
  pins.onclick = (e) => {
    const id = e.target.closest("[data-pin-tool]")?.dataset.pinTool;
    if (!available(id)) return;
    const i = order.indexOf(id);
    if (i < 0) order.push(id);
    else order.splice(i, 1);
    pristine = false;
    draw(i < 0 ? id : undefined, true);
  };
  toggle.onchange = () => {
    pristine = false;
    draw();
  };
  $("[data-reset-order]", modal).onclick = () => {
    order = defaults(kind).filter(available);
    toggle.checked = true;
    pristine = true;
    draw();
    strip.scrollLeft = 0;
  };
  $("[data-abort-order]", modal).onclick = () => modal.close();
  $("[data-apply-order]", modal).onclick = () => {
    const result = order.slice();
    // Preserve the prior preference for video-to-video when this ACO cannot use it.
    for (const [i, id] of (previous?.order ?? defaults(kind)).entries())
      if (!available(id)) result.splice(i, 0, id);
    storage.set(key(kind), pristine ? null : { order: result, names: toggle.checked });
    modal.close();
    changed();
  };
  draw();
}
