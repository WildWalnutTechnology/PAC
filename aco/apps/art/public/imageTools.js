import { imagePanel } from "./layerPanel.js";
import { sharpen } from "./photoPixels.js";
import { activeMedia } from "./mediaModels.js";
import { $, $$, clamp, dialog, onPanelClose, download, esc, icon, toast, uid } from "./common.js";
import { bounds, layerName, picture, raster, toBlob, upload } from "./render.js";
import { textControls, setupTextEditor } from "./textEditor.js";
import { identifyPortrait } from "./portrait.js";
import { portraitPixels } from "./portraitMatte.js";
import { setupExpand } from "./expand.js";
import { angleControls, setupOrbit } from "./viewpoint.js";
import {
  adjustPixels,
  automaticLight,
  fillMask,
  gifWriter,
  selectRegion,
  separateColors,
  vectorMap,
  vectorSVG,
} from "./imagePixels.js";

export const imageTools = [
  ["quick-edit", "快捷编辑", "WandSparkles"],
  ["erase", "智能消除", "Eraser"],
  ["crop", "裁剪", "Crop"],
  ["outpaint", "扩图改比例", "Expand"],
  ["adjust-color", "调色", "SlidersHorizontal"],
  ["replace-text", "改文字", "Type"],
  ["angles", "多角度", "Box"],
  ["vectorize", "矢量化", "PenTool"],
  ["move", "移动位置", "Move"],
  ["transform", "翻转与旋转", "FlipHorizontal2"],
  ["split-layers", "拆分图层", "Layers"],
  ["gif", "GIF动图", "ImagePlay"],
];

export const control = (key, title, glyph = "", cls = "") =>
  '<button type="button" data-image-action="' +
  key +
  '" class="' +
  cls +
  '" title="' +
  esc(title) +
  '">' +
  (glyph ? icon(glyph, 16) : "") +
  "<span>" +
  esc(title) +
  "</span></button>";
export const slider = (key, label, value, min = -100, max = 100, unit = "", step = 1) =>
  '<label class="image-range"><span>' +
  label +
  '</span><output data-unit="' +
  unit +
  '">' +
  value +
  unit +
  '</output><input aria-label="' +
  label +
  '" type="range" name="' +
  key +
  '" step="' +
  step +
  '" min="' +
  min +
  '" max="' +
  max +
  '" value="' +
  value +
  '"></label>';
export const combo = (key, label, choices) =>
  '<label class="image-choice">' +
  label +
  '<select name="' +
  key +
  '">' +
  choices.map(([value, title]) => '<option value="' + esc(value) + '">' + esc(title) + "</option>").join("") +
  "</select></label>";
export const makeSurface = (width, height) => {
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(width));
  c.height = Math.max(1, Math.round(height));
  return c;
};
export const pixels = (c) => c.getContext("2d").getImageData(0, 0, c.width, c.height);
export const draw = (c, src) => {
  const ctx = c.getContext("2d");
  ctx.clearRect(0, 0, c.width, c.height);
  ctx.drawImage(src, 0, 0, c.width, c.height);
};
function scaled(source, edge) {
  const scale = Math.min(1, edge / Math.max(source.width, source.height));
  const c = makeSurface(source.width * scale, source.height * scale);
  draw(c, source);
  return c;
}
export function rasterAt(node, edge) {
  const b = bounds([node]);
  return raster([node], { area: b, scale: Math.min(1, edge / Math.max(b.w, b.h)) });
}
function saveFile(blob, name) {
  const url = URL.createObjectURL(blob);
  download(url, name);
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
export async function storeImage(surface) {
  const png = await toBlob(surface);
  return upload(png.size > 30 * 1024 * 1024 ? await toBlob(surface, "image/webp") : png);
}

export function openEditor(state, nodes, title, source, controls, label = "应用", options = {}) {
  const doc = state.doc,
    canvas = state.canvas,
    node = nodes[0];
  const before = nodes.map((n) => JSON.stringify(n));
  const modal = dialog(
    title,
    '<div class="image-tool-layout"><div class="image-tool-stage"></div><section class="image-tool-controls">' +
      controls +
      "</section></div>",
    (options.noReset ? "" : control("reset", "重置", "RotateCcw")) +
      '<span class="spacer"></span>' +
      (options.extra ?? "") +
      control("apply", label, "", "primary"),
  );
  modal.dataset.panel = "image-tool";
  const stage = $(".image-tool-stage", modal);
  const preview = scaled(source, 720);
  stage.append(preview);
  // The app reuses one dialog. Release decoded images and mask history as
  // soon as the editor is closed, even if another panel is never opened.
  const onClose = (fn) => onPanelClose(modal, stage, fn);
  onClose(() => {
    if (!modal.open && stage.isConnected) {
      modal.replaceChildren();
      delete modal.dataset.panel;
    }
  });
  const field = (name) => $('[name="' + name + '"]', modal);
  const action = (name) => $('[data-image-action="' + name + '"]', modal);
  const panel = $(".image-tool-controls", modal);
  const active = () => stage.isConnected && modal.open && doc === state.doc;
  function check() {
    if (!active() || !nodes.every((n, i) => doc.nodes.includes(n) && JSON.stringify(n) === before[i]))
      throw Error("图层已更新，请重新选择。");
  }
  const onClick = (name, fn) => {
    action(name).onclick = async () => {
      try {
        check();
        await fn();
      } catch (error) {
        if (active()) toast(error.message);
      }
    };
  };
  const commit = (fn, key = "apply") =>
    onClick(key, async () => {
      const elements = $$("button,input,select,textarea", modal).filter(
        (el) => !el.disabled && el.dataset.act !== "close",
      );
      const button = action(key);
      const text = $("span", button);
      const previous = text.textContent;
      elements.forEach((el) => (el.disabled = true));
      stage.inert = true;
      text.textContent = "处理中…";
      try {
        await fn();
        if (active()) modal.close();
      } finally {
        stage.inert = false;
        elements.forEach((el) => (el.disabled = false));
        text.textContent = previous;
      }
    });
  const refresh = () => {
    for (const input of $$('input[type="range"]', panel)) {
      const output = $("output", input.parentElement);
      output.value = input.value + output.dataset.unit;
    }
  };
  panel.addEventListener("input", refresh);
  const add = (items) => {
    check();
    const area = bounds([node]);
    const name = layerName(node)
      .replace(/\.[a-z0-9]{3,4}$/i, "")
      .slice(0, 100);
    canvas.add(
      items.map(({ asset, suffix = title }) => ({
        kind: "image",
        id: uid(),
        asset,
        name: name + " · " + suffix,
        x: 0,
        y: 0,
        w: clamp(area.w, 1, 32768),
        h: clamp(area.h, 1, 32768),
      })),
    );
  };
  function onUndo(canUndo) {
    const undo = (event) => {
      if (
        !active() ||
        event.defaultPrevented ||
        !(event.ctrlKey || event.metaKey) ||
        event.shiftKey ||
        event.key.toLowerCase() !== "z" ||
        event.target.closest("textarea,input:not([type=range]),[contenteditable=true]") ||
        !canUndo()
      )
        return;
      event.preventDefault();
      action("back").click();
    };
    document.addEventListener("keydown", undo);
    onClose(() => document.removeEventListener("keydown", undo));
  }
  return {
    modal,
    panel,
    onUndo,
    stage,
    preview,
    canvas,
    field,
    action,
    onClick,
    onClose,
    commit,
    check,
    active,
    refresh,
    add,
  };
}

function colorEditor(state, node, source) {
  const groups = [
    [
      "光线",
      "Contrast",
      [
        ["brightness", "亮度"],
        ["exposure", "曝光", 0, -2, 2, " EV", 0.1],
        ["contrast", "对比度"],
        ["highlights", "高光"],
        ["shadows", "阴影"],
      ],
    ],
    [
      "色彩",
      "Blend",
      [
        ["vibrance", "自然饱和度"],
        ["saturation", "饱和度"],
        ["warmth", "色温"],
        ["tint", "色调"],
      ],
    ],
    ["细节", "Focus", [["sharpness", "锐化", 0, 0, 100]]],
    ["效果", "Aperture", [["vignette", "暗角"]]],
  ];
  const properties = groups.flatMap(([, , rows]) => rows);
  const html = groups
    .map(
      ([title, , rows]) =>
        '<section class="tune-group" aria-label="' +
        title +
        '">' +
        rows.map(([key, name, value = 0, ...settings]) => slider(key, name, value, ...settings)).join("") +
        "</section>",
    )
    .join("");
  const ui = openEditor(state, [node], "调色", source, html, "应用", {
    extra: control("compare", "查看原图", "PanelRight") + control("auto", "自动调色", "WandSparkles"),
  });
  const { head, close } = imagePanel(ui, node, "color");
  head.insertBefore(ui.action("auto"), close);
  ui.stage.append(ui.action("compare"));
  const nav = document.createElement("div");
  nav.className = "tune-tabs";
  nav.innerHTML = groups
    .map(
      ([label, glyph], i) =>
        '<button aria-label="' +
        label +
        '" title="' +
        label +
        '" aria-pressed="' +
        (i === 0) +
        '">' +
        icon(glyph, 16) +
        "</button>",
    )
    .join("");
  head.after(nav);
  const sections = $$(".tune-group", ui.panel),
    shortcuts = $$("button", nav);
  const mark = (index) => shortcuts.forEach((b, i) => b.setAttribute("aria-pressed", String(i === index)));
  for (const [index, btn] of shortcuts.entries())
    btn.onclick = () => {
      const first = $("input", sections[index]);
      ui.panel.scrollTop +=
        sections[index].getBoundingClientRect().top - ui.panel.getBoundingClientRect().top;
      mark(index);
      first.focus({ preventScroll: true });
    };
  ui.panel.onfocusin = (e) => mark(sections.indexOf(e.target.closest(".tune-group")));
  const original = pixels(ui.preview),
    ctx = ui.preview.getContext("2d");
  const values = () => Object.fromEntries(properties.map(([key]) => [key, +ui.field(key).value]));
  function apply(picture, settings) {
    adjustPixels(picture.data, settings, picture.width);
    if (settings.sharpness)
      picture.data.set(sharpen(picture.data, picture.width, picture.height, settings.sharpness));
    return picture;
  }
  function paint() {
    const copy = new ImageData(original.data.slice(), original.width, original.height);
    ctx.putImageData(apply(copy, values()), 0, 0);
    ui.action("compare").setAttribute("aria-pressed", "false");
  }
  function set(values) {
    for (const [key] of properties) ui.field(key).value = values[key] ?? 0;
    ui.refresh();
    paint();
  }
  ui.panel.oninput = paint;
  for (const [key] of properties) {
    const input = ui.field(key);
    input.parentElement.title = "双击重置";
    input.parentElement.ondblclick = (e) => {
      e.preventDefault();
      input.value = 0;
      ui.refresh();
      paint();
    };
  }
  ui.onClick("compare", () => {
    if (ui.action("compare").getAttribute("aria-pressed") === "true") return paint();
    ctx.putImageData(original, 0, 0);
    ui.action("compare").setAttribute("aria-pressed", "true");
  });
  ui.onClick("reset", () => set({}));
  ui.onClick("auto", () => set(automaticLight(original.data)));
  ui.commit(async () => {
    const settings = values();
    if (!Object.values(settings).some(Boolean)) return;
    const result = apply(pixels(source), settings);
    const surface = makeSurface(source.width, source.height);
    surface.getContext("2d").putImageData(result, 0, 0);
    ui.add([{ asset: await storeImage(surface) }]);
  });
}

function transformEditor(state, node, source) {
  const ui = openEditor(
    state,
    [node],
    "翻转与旋转",
    source,
    '<div class="image-tool-pair">' +
      control("flipX", "水平翻转", "FlipHorizontal2") +
      control("flipY", "垂直翻转", "FlipVertical2") +
      control("left", "左转 90°", "RotateCcw") +
      control("right", "右转 90°", "RotateCw") +
      "</div>" +
      slider("angle", "旋转角度", 0, -180, 180, "°"),
  );
  const angle = ui.field("angle");
  const original = { angle: node.angle ?? 0, flipX: !!node.flipX, flipY: !!node.flipY };
  let settings;
  const normalize = (v) => ((v + 540) % 360) - 180;
  function paint() {
    angle.value = settings.angle;
    ui.refresh();
    for (const key of ["flipX", "flipY"]) ui.action(key).setAttribute("aria-pressed", String(settings[key]));
    const rad = (settings.angle * Math.PI) / 180;
    const cos = Math.abs(Math.cos(rad)),
      sin = Math.abs(Math.sin(rad));
    const { width, height } = ui.preview;
    const scale = Math.min(
      (ui.stage.clientWidth - 30) / (width * cos + height * sin),
      (ui.stage.clientHeight - 30) / (height * cos + width * sin),
    );
    ui.preview.style.width = width * scale + "px";
    ui.preview.style.height = height * scale + "px";
    ui.preview.style.transform =
      "rotate(" +
      settings.angle +
      "deg) scale(" +
      (settings.flipX ? -1 : 1) +
      "," +
      (settings.flipY ? -1 : 1) +
      ")";
  }
  ui.stage.classList.add("image-transform");
  const reset = () => {
    settings = { ...original, angle: normalize(original.angle) };
    paint();
  };
  reset();
  const observer = new ResizeObserver(paint);
  observer.observe(ui.stage);
  ui.onClose(() => observer.disconnect());
  for (const key of ["flipX", "flipY"])
    ui.onClick(key, () => {
      settings[key] = !settings[key];
      paint();
    });
  for (const key of ["left", "right"])
    ui.onClick(key, () => {
      settings.angle = normalize(settings.angle + (key === "right" ? 90 : -90));
      paint();
    });
  angle.oninput = () => {
    settings.angle = +angle.value;
    paint();
  };
  ui.onClick("reset", reset);
  ui.commit(() => ui.canvas.mutate(() => Object.assign(node, settings)));
}

function vectorEditor(state, node, source) {
  const ui = openEditor(
    state,
    [node],
    "矢量化",
    source,
    slider("colors", "颜色数量", 8, 2, 32) +
      combo("detail", "细节", [
        [256, "标准"],
        [512, "精细"],
        [768, "超精细"],
      ]) +
      '<label class="image-loop"><input type="checkbox" name="smooth" checked>平滑轮廓</label>' +
      "<p>按颜色描摹轮廓，生成可缩放的 SVG。适合标志、图标和色块插画。</p>",
    "下载 SVG",
    { extra: control("compare", "查看原图", "Eye") + control("add-vector", "放入画布", "Plus", "secondary") },
  );
  const image = new Image();
  image.alt = "矢量化预览";
  ui.stage.append(image);
  let file, timer, sample;
  function render() {
    sample = scaled(source, Number(ui.field("detail").value));
    const area = bounds([node]);
    const svg = vectorSVG(
      pixels(sample).data,
      sample.width,
      sample.height,
      +ui.field("colors").value,
      Math.ceil(area.w),
      Math.ceil(area.h),
      ui.field("smooth").checked,
    );
    file = new Blob([svg], { type: "image/svg+xml" });
    if (image.src) URL.revokeObjectURL(image.src);
    image.src = URL.createObjectURL(file);
    image.hidden = false;
    ui.preview.hidden = true;
    ui.action("compare").setAttribute("aria-pressed", "false");
    ui.action("apply").disabled = false;
    ui.action("add-vector").disabled = false;
  }
  ui.panel.oninput = () => {
    clearTimeout(timer);
    ui.action("apply").disabled = true;
    ui.action("add-vector").disabled = true;
    timer = setTimeout(render, 120);
  };
  ui.onClick("reset", () => {
    clearTimeout(timer);
    ui.field("colors").value = 8;
    ui.field("detail").value = 256;
    ui.field("smooth").checked = true;
    ui.refresh();
    render();
  });
  ui.onClick("compare", () => {
    image.hidden = !image.hidden;
    ui.preview.hidden = !image.hidden;
    ui.action("compare").setAttribute("aria-pressed", String(image.hidden));
  });
  ui.modal.addEventListener(
    "close",
    () => {
      clearTimeout(timer);
      URL.revokeObjectURL(image.src);
    },
    { once: true },
  );
  render();
  ui.commit(() => saveFile(file, "PAC-Art.svg"));
  ui.commit(async () => {
    const colors = +ui.field("colors").value,
      smooth = ui.field("smooth").checked;
    const { width: w, height: h } = sample;
    const data = vectorMap(pixels(sample).data, w, h, colors);
    const palette = makeSurface(w, h);
    palette.getContext("2d").putImageData(new ImageData(data, w, h), 0, 0);
    const asset = await storeImage(palette);
    const area = bounds([node]);
    ui.check();
    ui.canvas.add([
      {
        kind: "image",
        id: uid(),
        asset,
        vector: { colors, smooth },
        x: 0,
        y: 0,
        w: clamp(area.w, 1, 32768),
        h: clamp(area.h, 1, 32768),
        name: layerName(node).slice(0, 100) + " · 矢量图",
      },
    ]);
  }, "add-vector");
}

function cutLayer(data, width, height, labels, index) {
  const layer = makeSurface(width, height);
  const ctx = layer.getContext("2d");
  const image = ctx.createImageData(width, height);
  const src = new Uint32Array(data.buffer, data.byteOffset, data.length / 4);
  const dst = new Uint32Array(image.data.buffer);
  for (let i = 0; i < labels.length; i++) if (labels[i] === index) dst[i] = src[i];
  ctx.putImageData(image, 0, 0);
  return layer;
}

function regionTools(state, node, source, id, title, direct) {
  const split = id === "split-layers",
    move = id === "move";
  const canRepair = !split && activeMedia({ kind: "image" }, state.caps)?.maxReferences > 0;
  const ui = openEditor(
    state,
    [node],
    title,
    source,
    (split
      ? combo("method", "拆分方式", [
          ["colors", "按颜色"],
          ["mask", "前景与背景"],
        ]) +
        '<div class="image-by-color">' +
        slider("colors", "图层数量", 3, 2, 8) +
        '<div class="image-channels"></div></div>'
      : "") +
      '<div class="image-mask">' +
      '<div class="image-tool-pair">' +
      control("brush", "画笔", "Paintbrush") +
      control("unmask", "擦除", "Eraser") +
      control("rect", "框选", "Scan") +
      control("lasso", "套索", "Lasso") +
      "</div>" +
      control("magic", "魔棒", "WandSparkles") +
      slider("size", "画笔大小", 32, 3, 140) +
      slider("tolerance", "颜色容差", 30, 0, 130) +
      '<div class="image-tool-pair">' +
      control("portrait", "选取人物", "ScanFace") +
      control("subject", "选取主体", "Focus") +
      "</div>" +
      (split
        ? '<label class="image-loop"><input type="checkbox" name="inpaint">用周围像素补全背景</label>'
        : "") +
      '<div class="image-tool-pair">' +
      control("back", "撤销", "Undo2") +
      control("invert", "反选", "RefreshCw") +
      "</div>" +
      "</div>" +
      (canRepair
        ? '<label class="image-loop"><input type="checkbox" name="repair">用 AI 修补复杂背景</label>' +
          '<textarea name="repairNote" rows="3" hidden maxlength="900" aria-label="补充修补说明" placeholder="描述背景、纹理或需要保留的细节…"></textarea>' +
          "<small>可先检查参数，确认生成后将使用 ACO 额度。</small>"
        : "") +
      "<p></p>",
    split ? "拆分图层" : "应用",
    { extra: split ? "" : control("preview", move ? "拖动选区" : "预览效果", move ? "Move" : "Eye") },
  );
  const { preview, panel, field, action, onClick } = ui;
  if (canRepair)
    field("repair").onchange = () => {
      field("repairNote").hidden = !field("repair").checked;
      $("span", action("apply")).textContent = field("repair").checked ? "下一步" : "应用";
    };
  const { width, height } = preview;
  const ctx = preview.getContext("2d", { willReadFrequently: true });
  const original = pixels(preview);
  const full = pixels(source);
  const mask = makeSurface(width, height);
  const brush = mask.getContext("2d", { willReadFrequently: true });
  const previous = [];
  const usingColors = () => split && field("method").value === "colors";
  const note = $("p", panel);
  const ring = document.createElement("i");
  ring.className = "image-brush-ring";
  ring.hidden = true;
  ui.stage.append(ring);
  let tool = "brush",
    origin,
    moved,
    part,
    background,
    offsetX = 0,
    offsetY = 0,
    drag;
  const isEditing = () => !part;
  function paintMask() {
    ctx.putImageData(original, 0, 0);
    ctx.globalAlpha = 0.52;
    ctx.drawImage(mask, 0, 0);
    ctx.globalAlpha = 1;
  }
  let channels, colorCount;
  function segments() {
    const count = +field("colors").value;
    if (colorCount !== count) {
      channels = separateColors(full.data, count);
      colorCount = count;
    }
    return channels;
  }
  function colorLayers() {
    const { palette, labels } = segments();
    draw(preview, source);
    const list = $(".image-channels", panel);
    list.replaceChildren();
    palette.forEach((color, index) => {
      const swatch = document.createElement("button");
      swatch.type = "button";
      swatch.style.backgroundColor = "rgb(" + color.join(",") + ")";
      swatch.title = "预览图层 " + (index + 1);
      swatch.setAttribute("aria-label", swatch.title);
      swatch.onclick = () => {
        const all = swatch.getAttribute("aria-pressed") === "true";
        for (const el of list.children) el.setAttribute("aria-pressed", String(el === swatch && !all));
        draw(preview, all ? source : cutLayer(full.data, source.width, source.height, labels, index));
      };
      list.append(swatch);
    });
  }
  function selectTool(mode) {
    tool = mode;
    for (const key of ["brush", "unmask", "rect", "lasso", "magic"])
      action(key).setAttribute("aria-pressed", String(key === mode));
    field("size").parentElement.hidden = !["brush", "unmask"].includes(tool);
    field("tolerance").parentElement.hidden = !split && tool !== "magic";
  }
  function edit() {
    part = background = drag = null;
    const colors = usingColors();
    if (split) $(".image-by-color", panel).hidden = !colors;
    $(".image-mask", panel).hidden = colors;
    preview.style.cursor = colors ? "default" : "crosshair";
    action("back").disabled = !previous.length;
    if (!split) $("span", action("preview")).textContent = move ? "拖动选区" : "预览效果";
    note.textContent = colors
      ? "点击色块预览单层，再次点击查看全部。拆分后保留原图和各层颜色。"
      : split
        ? "选取主体或手动涂抹。标记区域与剩余画面分别保存为透明图层。"
        : move
          ? "标记想移动的物体，点击「拖动选区」后在图上拖动。"
          : "标记要去除的区域，应用后用周围的像素填补。适合杂点和简单背景。";
    if (colors) colorLayers();
    else paintMask();
  }
  function remember() {
    previous.push(pixels(mask));
    if (previous.length > 12) previous.shift();
    action("back").disabled = false;
  }
  function mark(labels, invert = false) {
    const selection = brush.createImageData(width, height);
    for (let i = 0; i < labels.length; i++)
      if (Boolean(labels[i]) !== invert) {
        selection.data[i * 4] = 109;
        selection.data[i * 4 + 1] = 68;
        selection.data[i * 4 + 2] = 255;
        selection.data[i * 4 + 3] = 255;
      }
    brush.putImageData(selection, 0, 0);
    paintMask();
  }
  function selection(w = width, h = height) {
    const scaledMask = makeSurface(w, h);
    draw(scaledMask, mask);
    const data = pixels(scaledMask).data;
    const labels = new Uint8Array(w * h);
    for (let i = 0; i < labels.length; i++) labels[i] = data[4 * i + 3] >= 128 ? 1 : 0;
    return labels;
  }
  const requireMask = (labels) => {
    if (!labels.includes(1) || !labels.includes(0)) throw Error("请先在图中选择部分区域。");
  };
  let identifying, person;
  function cancelPortrait() {
    if (!identifying) return;
    identifying.abort();
    identifying = null;
    if (ui.active()) {
      $("span", action("portrait")).textContent = "选取人物";
      action("apply").disabled = false;
      if (!split) action("preview").disabled = false;
    }
  }
  ui.onClose(cancelPortrait);
  onClick("portrait", async () => {
    if (identifying) return cancelPortrait();
    const run = (identifying = new AbortController());
    $("span", action("portrait")).textContent = "取消识别";
    action("apply").disabled = true;
    if (!split) action("preview").disabled = true;
    try {
      if (!person) {
        const guide = await identifyPortrait(original, run.signal);
        if (identifying !== run || !ui.active()) return;
        const data = portraitPixels(original, guide, 0, 70);
        person = Uint8Array.from({ length: width * height }, (_, i) => (data[4 * i + 3] >= 128 ? 1 : 0));
      }
      requireMask(person);
      ui.check();
      remember();
      mark(person);
    } catch (error) {
      if (!run.signal.aborted) throw error;
    } finally {
      if (identifying === run) cancelPortrait();
    }
  });
  function reset() {
    cancelPortrait();
    if (split) field("inpaint").checked = false;
    previous.length = 0;
    offsetX = offsetY = 0;
    brush.clearRect(0, 0, width, height);
    if (canRepair) {
      field("repair").checked = false;
      field("repairNote").value = "";
      field("repair").onchange();
    }
    selectTool("brush");
    for (const input of $$('input[type="range"]', panel)) input.value = input.defaultValue;
    ui.refresh();
    edit();
  }
  for (const key of ["brush", "unmask", "rect", "lasso", "magic"]) onClick(key, () => selectTool(key));
  onClick("reset", reset);
  onClick("back", () => {
    cancelPortrait();
    if (previous.length) brush.putImageData(previous.pop(), 0, 0);
    edit();
  });
  onClick("invert", () => {
    cancelPortrait();
    remember();
    mark(selection(), true);
  });
  onClick("subject", () => {
    cancelPortrait();
    remember();
    const edges = [0, width - 1, width * (height - 1), width * height - 1];
    mark(selectRegion(original.data, width, height, edges, +field("tolerance").value), true);
  });
  if (split) {
    field("method").onchange = () => {
      cancelPortrait();
      edit();
    };
    let timer;
    field("colors").oninput = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (ui.active() && usingColors()) colorLayers();
      }, 90);
    };
  }
  const position = (e) => {
    const r = preview.getBoundingClientRect();
    return {
      x: clamp(Math.floor(((e.clientX - r.left) * width) / r.width), 0, width - 1),
      y: clamp(Math.floor(((e.clientY - r.top) * height) / r.height), 0, height - 1),
    };
  };
  function paintResult() {
    draw(preview, background);
    if (move) ctx.drawImage(part, offsetX, offsetY);
  }
  if (!split)
    onClick("preview", () => {
      if (!isEditing()) return edit();
      const labels = selection();
      requireMask(labels);
      part = cutLayer(original.data, width, height, labels, 1);
      background = makeSurface(width, height);
      background
        .getContext("2d")
        .putImageData(new ImageData(fillMask(original.data, width, height, labels), width, height), 0, 0);
      $(".image-mask", panel).hidden = true;
      $("span", action("preview")).textContent = "修改选区";
      preview.style.cursor = move ? "move" : "default";
      note.textContent = move
        ? "拖动选区调整位置，画面之外的部分将被裁去。"
        : "预览修补效果，原图会保留在画布上。";
      paintResult();
    });
  function stroke(p) {
    if (tool === "rect") {
      brush.putImageData(previous.at(-1), 0, 0);
      brush.fillRect(origin.x, origin.y, p.x - origin.x, p.y - origin.y);
    } else if (tool === "lasso") {
      // Keep only the area inside the current polygon. Restoring the mask
      // avoids filling the convex hull as the pointer doubles back.
      brush.putImageData(previous.at(-1), 0, 0);
      brush.lineTo(p.x, p.y);
      brush.fill("evenodd");
    } else {
      brush.lineTo(p.x + 0.5, p.y + 0.5);
      brush.stroke();
    }
    paintMask();
  }
  preview.onpointerdown = (e) => {
    if (drag != null || e.button !== 0 || usingColors() || (!isEditing() && !move)) return;
    const p = position(e);
    if (isEditing()) {
      cancelPortrait();
      remember();
      if (tool === "magic") {
        const labels = selectRegion(
          original.data,
          width,
          height,
          [p.y * width + p.x],
          +field("tolerance").value,
        );
        const existing = selection();
        for (let i = 0; i < labels.length; i++) labels[i] |= existing[i];
        return mark(labels);
      }
      origin = p;
      brush.fillStyle = brush.strokeStyle = "#6d44ff";
      brush.lineJoin = brush.lineCap = "round";
      brush.lineWidth = (+field("size").value * width) / preview.getBoundingClientRect().width;
      brush.globalCompositeOperation = tool === "unmask" ? "destination-out" : "source-over";
      brush.beginPath();
      brush.moveTo(p.x, p.y);
      stroke(p);
    } else moved = { x: p.x - offsetX, y: p.y - offsetY };
    drag = e.pointerId;
    preview.setPointerCapture(drag);
  };
  preview.onpointermove = (e) => {
    ring.hidden = !isEditing() || usingColors() || (tool !== "brush" && tool !== "unmask");
    if (!ring.hidden) {
      const bounds = ui.stage.getBoundingClientRect();
      ring.style.width = ring.style.height = field("size").value + "px";
      ring.style.left = e.clientX - bounds.left + "px";
      ring.style.top = e.clientY - bounds.top + "px";
    }
    if (drag !== e.pointerId) return;
    const p = position(e);
    if (isEditing()) {
      stroke(p);
      if (tool === "lasso") {
        ctx.save();
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = 1.5;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(p.x, p.y);
        ctx.lineTo(origin.x, origin.y);
        ctx.stroke();
        ctx.restore();
      }
    } else {
      offsetX = p.x - moved.x;
      offsetY = p.y - moved.y;
      paintResult();
    }
  };
  ui.onUndo(() => drag == null && !usingColors() && isEditing());
  preview.onpointerleave = () => {
    ring.hidden = true;
  };
  preview.onpointercancel = () => {
    if (isEditing() && drag != null && previous.length) {
      brush.putImageData(previous.pop(), 0, 0);
      action("back").disabled = !previous.length;
      paintMask();
    }
  };
  preview.onlostpointercapture = () => {
    if (isEditing() && tool === "lasso") paintMask();
    drag = null;
  };
  reset();
  ui.commit(async () => {
    const { width: w, height: h } = source;
    const labels = usingColors() ? null : selection(w, h);
    if (labels) {
      requireMask(labels);
      if (!labels.some((v, i) => v && full.data[i * 4 + 3])) throw Error("选区中没有可见像素。");
      if (split && !labels.some((v, i) => !v && full.data[i * 4 + 3])) throw Error("请留出部分可见背景。");
    }
    if (split) {
      const set = labels ? { labels, palette: ["背景", "主体"] } : segments();
      if (set.palette.length < 2) throw Error("颜色不足，试试「前景与背景」手动选区。");
      if (state.doc.nodes.length + set.palette.length > 600) throw Error("画布容量不足，请先减少图层数量。");
      const layers = [];
      for (const [i, color] of set.palette.entries()) {
        ui.check();
        let layer;
        if (i === 0 && labels && field("inpaint").checked) {
          layer = makeSurface(w, h);
          layer.getContext("2d").putImageData(new ImageData(fillMask(full.data, w, h, labels), w, h), 0, 0);
        } else layer = cutLayer(full.data, w, h, set.labels, i);
        const asset = await storeImage(layer);
        layer.width = layer.height = 0;
        const suffix =
          typeof color === "string"
            ? color
            : "#" + color.map((c) => c.toString(16).padStart(2, "0")).join("");
        layers.push({ asset, suffix });
      }
      ui.add(layers);
    } else {
      if (move && (isEditing() || (!offsetX && !offsetY)))
        throw Error("点击「拖动选区」，再拖动到新的位置。");
      const result = makeSurface(w, h);
      const out = result.getContext("2d");
      out.putImageData(new ImageData(fillMask(full.data, w, h, labels), w, h), 0, 0);
      if (move)
        out.drawImage(
          cutLayer(full.data, w, h, labels, 1),
          Math.round((offsetX * w) / width),
          Math.round((offsetY * h) / height),
        );
      const asset = await storeImage(result);
      ui.check();
      if (canRepair && field("repair").checked) {
        // Use the local fill as a clean plate. The ACO result is composited
        // only in the affected rectangle, never over the rest of the image.
        let left = w,
          top = h,
          right = 0,
          bottom = 0;
        for (let i = 0; i < labels.length; i++)
          if (labels[i]) {
            const x = i % w,
              y = Math.floor(i / w);
            left = Math.min(left, x);
            top = Math.min(top, y);
            right = Math.max(right, x + 1);
            bottom = Math.max(bottom, y + 1);
          }
        const patch = { x: left / w, y: top / h, w: (right - left) / w, h: (bottom - top) / h };
        const coords = [patch.x, patch.y, patch.w, patch.h].map((v) => Math.round(v * 100) + "%").join("、");
        const shape = makeSurface(w, h);
        const shapeContext = shape.getContext("2d"),
          bitmap = shapeContext.createImageData(w, h);
        const white = new Uint32Array(bitmap.data.buffer);
        for (let i = 0; i < labels.length; i++) if (labels[i]) white[i] = 0xffffffff;
        shapeContext.putImageData(bitmap, 0, 0);
        patch.shape = await upload(await toBlob(shape));
        ui.check();
        return direct(
          {
            kind: "image",
            refs: [asset],
            patch,
            prompt:
              "只修复参考图矩形区域内的背景，左、上、宽、高分别为 " +
              coords +
              "。消除填补痕迹，延续周围的纹理、光影与透视。保留现有主体的位置、形状以及完整构图。" +
              (field("repairNote").value.trim() ? "补充说明：" + field("repairNote").value.trim() : ""),
          },
          true,
        );
      }
      ui.add([{ asset }]);
    }
  });
}

function gifEditor(state, nodes, frames) {
  const ui = openEditor(
    state,
    nodes,
    "GIF动图",
    frames[0],
    '<div class="image-frame-head"><strong>动画帧</strong>' +
      control("add", "添加图片", "Plus") +
      '<input name="files" type="file" accept="image/png,image/jpeg,image/webp,image/gif" multiple hidden></div>' +
      '<div class="image-frames"></div><div class="image-frame-order">' +
      control("earlier", "前移", "ChevronLeft") +
      control("later", "后移", "ChevronRight") +
      control("delete", "移除", "Trash2") +
      "</div>" +
      combo("motion", "单图效果", [
        ["zoom", "缓慢推进"],
        ["pan", "左右平移"],
        ["reveal", "淡入淡出"],
      ]) +
      combo("size", "最长边", [
        [480, "480 px"],
        [720, "720 px"],
        [320, "320 px"],
      ]) +
      slider("delay", "每帧时长", frames.length > 1 ? 500 : 100, 40, 2000, " ms") +
      '<label class="image-loop"><input type="checkbox" name="repeat" checked>循环播放</label><p></p>',
    "放入画布",
    { noReset: true, extra: control("download", "下载 GIF", "Download") },
  );
  const { preview, field, onClick, action, panel } = ui;
  field("delay").step = 10;
  const thumbnails = $(".image-frames", panel);
  const note = $("p", panel);
  const play = document.createElement("button");
  play.type = "button";
  play.className = "image-play";
  ui.stage.append(play);
  const total = () => (frames.length === 1 ? 16 : frames.length);
  const ctx = preview.getContext("2d", { willReadFrequently: true });
  let timer,
    current = 0,
    playing = false,
    adding = false;
  function render(index) {
    const frame = frames.length === 1 ? frames[0] : frames[index];
    const { width, height } = preview;
    const motion = frames.length === 1 ? field("motion").value : "";
    const t = (1 - Math.cos((2 * Math.PI * index) / total())) / 2;
    const zoom = motion === "zoom" ? 1 + 0.16 * t : motion === "pan" ? 1.2 : 1;
    const scale = Math.min(width / frame.width, height / frame.height) * zoom;
    const w = frame.width * scale,
      h = frame.height * scale;
    const x = (width - w) * (motion === "pan" ? t : 0.5);
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, width, height);
    if (motion === "reveal") ctx.globalAlpha = 1 - t * 0.9;
    ctx.drawImage(frame, x, (height - h) / 2, w, h);
    ctx.globalAlpha = 1;
  }
  function pause() {
    clearTimeout(timer);
    playing = false;
    play.innerHTML = icon("Play", 16) + "播放";
  }
  let playhead = 0;
  function tick() {
    if (!ui.active()) return;
    render(playhead);
    if (playhead === total() - 1 && !field("repeat").checked) {
      playhead = 0;
      return pause();
    }
    playhead = (playhead + 1) % total();
    timer = setTimeout(tick, +field("delay").value);
  }
  function update() {
    pause();
    const scale = Math.min(1, +field("size").value / Math.max(frames[0].width, frames[0].height));
    preview.width = Math.max(1, Math.round(frames[0].width * scale));
    preview.height = Math.max(1, Math.round(frames[0].height * scale));
    current = Math.min(current, frames.length - 1);
    playhead = current;
    field("motion").parentElement.hidden = frames.length > 1;
    action("earlier").disabled = current === 0;
    action("later").disabled = current === frames.length - 1;
    action("delete").disabled = frames.length === 1;
    action("add").disabled = frames.length >= 24;
    thumbnails.replaceChildren();
    frames.forEach((frame, i) => {
      const b = document.createElement("button");
      b.type = "button";
      b.setAttribute("aria-label", "第 " + (i + 1) + " 帧");
      b.setAttribute("aria-pressed", String(current === i));
      b.append(scaled(frame, 80));
      b.onclick = () => {
        current = i;
        update();
      };
      thumbnails.append(b);
    });
    render(current);
    note.textContent =
      preview.width +
      " × " +
      preview.height +
      " · " +
      total() +
      " 帧 · " +
      Number(((total() * +field("delay").value) / 1000).toFixed(2)) +
      " 秒";
  }
  play.onclick = () => {
    if (playing) return pause();
    play.innerHTML = icon("Square", 16) + "暂停";
    playing = true;
    tick();
  };
  ui.onClose(pause);
  function reorder(delta) {
    const next = current + delta;
    if (next < 0 || next >= frames.length) return;
    [frames[next], frames[current]] = [frames[current], frames[next]];
    current = next;
    update();
  }
  onClick("earlier", () => reorder(-1));
  onClick("later", () => reorder(1));
  onClick("delete", () => {
    if (frames.length > 1) frames.splice(current, 1);
    update();
  });
  onClick("add", () => field("files").click());
  field("files").onchange = async (e) => {
    const files = [...e.target.files];
    e.target.value = "";
    if (adding || !files.length) return;
    if (frames.length + files.length > 24) return toast("一次最多使用 24 张图片。");
    if (files.some((f) => f.size > 30 * 1024 * 1024 || !/^image\/(png|jpeg|webp|gif)$/.test(f.type)))
      return toast("请选择 30 MB 以内的 PNG、JPG、WebP 或 GIF。");
    const added = [];
    adding = true;
    try {
      for (const file of files) {
        const url = URL.createObjectURL(file);
        try {
          const image = await picture(url);
          if (!ui.active()) return;
          added.push(scaled(image, 720));
        } finally {
          URL.revokeObjectURL(url);
        }
      }
      frames.push(...added);
      if (ui.active()) update();
    } catch (error) {
      if (ui.active()) toast(error.message);
    } finally {
      adding = false;
    }
  };
  panel.oninput = (e) => {
    if (e.target !== field("files")) update();
  };
  update();
  const encode = async () => {
    if (adding) throw Error("正在添加图片，请稍候。");
    pause();
    const { width, height } = preview;
    const writer = gifWriter(width, height, +field("delay").value, field("repeat").checked);
    try {
      for (let i = 0; i < total(); i++) {
        note.textContent = "正在编码 " + (i + 1) + " / " + total();
        render(i);
        writer.frame(pixels(preview).data);
        await new Promise((resolve) => setTimeout(resolve, 0));
        ui.check();
      }
      return writer.blob();
    } finally {
      if (ui.active()) render(current);
    }
  };
  ui.commit(async () => {
    const file = await encode();
    const asset = await upload(file);
    ui.check();
    ui.canvas.add([
      { id: uid(), kind: "image", name: "GIF动图", asset, w: preview.width, h: preview.height, x: 0, y: 0 },
    ]);
  });
  ui.commit(async () => saveFile(await encode(), "PAC-Art.gif"), "download");
}

function generationEditor(state, node, source, id, title, direct) {
  const extend = id === "outpaint",
    angles = id === "angles";
  const ratios = activeMedia({ kind: "image" }, state.caps)?.ratios?.filter((ratio) =>
    /^[1-9]\d{0,2}:[1-9]\d{0,2}$/.test(ratio),
  );
  const options = ratios?.length ? ratios : ["1:1", "4:3", "3:4", "16:9", "9:16", "3:2", "2:3"];
  const controls = extend
    ? combo(
        "ratio",
        "目标比例",
        options.map((r) => [r, r]),
      ) +
      slider("zoom", "原图占比", 90, 30, 100, "%") +
      slider("x", "水平位置", 50, 0, 100, "%") +
      slider("y", "垂直位置", 50, 0, 100, "%") +
      "<small>拖动原图可移动位置，拖动四角可调整原图占比。</small>"
    : angles
      ? angleControls(slider, combo, control)
      : textControls(control, combo);
  const ui = openEditor(
    state,
    [node],
    title,
    source,
    controls +
      '<label>补充描述<textarea class="full-input" maxlength="1500" name="prompt" rows="3" placeholder="可选"></textarea></label>' +
      "<p>下一步可检查参考图与参数，确认生成后才会使用 ACO 额度。</p>",
    id === "replace-text" ? "用 ACO 编辑" : "下一步",
    { extra: id === "replace-text" ? control("local-text", "生成文字图层", "Layers", "secondary") : "" },
  );
  const { field } = ui;
  const lines = id === "replace-text" ? setupTextEditor(ui, source, storeImage) : null;
  if (angles) {
    imagePanel(ui, node, "angles");
    const view = scaled(source, 720);
    ui.stage.append(view);
    $(".angle-mode", ui.panel).after(ui.preview);
  }
  const direction = angles ? setupOrbit(ui, source) : null;
  const frame = extend ? setupExpand(ui, source) : null;
  ui.commit(async () => {
    let prompt;
    if (extend) {
      prompt =
        "扩展画面为 " +
        field("ratio").value +
        "，在参考图的透明区域自然延续原有场景，严格保留原图位置、尺度、主体、风格与文字。";
    } else if (angles) {
      prompt = direction();
    } else {
      const changes = lines();
      if (changes.some((row) => !row.from || !row.to)) throw Error("请填写原文字和新文字。");
      prompt =
        changes.map(({ from, to }) => "将图中「" + from + "」改为「" + to + "」").join("，") +
        "。保持原有字体、字重、颜色、排版和其他内容不变。";
      if ((prompt + field("prompt").value.trim()).length > 4000) throw Error("文字太多，请分次编辑。");
    }
    const reference = extend ? frame() : source;
    const id =
      !extend && !node.angle && !node.crop && !node.flipX && !node.flipY && (node.opacity ?? 1) === 1
        ? node.asset
        : await storeImage(reference);
    ui.check();
    direct(
      {
        kind: "image",
        prompt: prompt + field("prompt").value.trim(),
        refs: [id],
        ratio: extend ? field("ratio").value : "",
      },
      true,
    );
  });
}

export async function runImageTool(id, state, { run, direct }) {
  const { doc, canvas } = state;
  const nodes = canvas?.picked() ?? [];
  const node = nodes[0];
  const title = id === "edit-elements" ? "编辑元素" : imageTools.find(([key]) => key === id)?.[1];
  if (!title) throw Error("找不到此工具。");
  if (!node || nodes.some((n) => n.kind !== "image" || n.hidden)) return toast("请先选中图片。");
  if (nodes.some((n) => n.locked)) return toast("请先解锁图片。");
  if (id !== "gif" && nodes.length !== 1) return toast("请选择一张图片。");
  if (id === "quick-edit" || id === "crop") return run(id);
  const initial = nodes.map((n) => JSON.stringify(n));
  const active = () =>
    doc === state.doc &&
    canvas === state.canvas &&
    nodes.every(
      (n, i) => doc.nodes.includes(n) && canvas.picked().includes(n) && JSON.stringify(n) === initial[i],
    );
  if (id === "gif") {
    if (nodes.length > 24) return toast("一次最多使用 24 张图片。");
    const frames = [];
    for (const n of nodes) {
      frames.push(await rasterAt(n, 720));
      if (!active()) return;
    }
    return gifEditor(state, nodes, frames);
  }
  const edge = id === "vectorize" || id === "transform" ? 768 : id === "adjust-color" ? 4096 : 2160;
  const source = await rasterAt(
    id === "transform" ? { ...node, angle: 0, flipX: false, flipY: false } : node,
    edge,
  );
  if (!active()) return;
  if (id === "edit-elements") {
    const { editElements } = await import("./elementEditor.js");
    if (active()) return editElements(state, node, source);
    return;
  }
  if (id === "adjust-color") return colorEditor(state, node, source);
  if (id === "transform") return transformEditor(state, node, source);
  if (id === "vectorize") return vectorEditor(state, node, source);
  if (["erase", "move", "split-layers"].includes(id))
    return regionTools(state, node, source, id, title, direct);
  return generationEditor(state, node, source, id, title, direct);
}
