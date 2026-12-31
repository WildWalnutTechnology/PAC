import { activeMedia, mediaModels, modelName } from "./mediaModels.js";
import { aspectFor } from "./output.js";
import { mediaQuote } from "./quotes.js";
import { customPrint, printOptions } from "./mockup.js";
import { portraitPixels } from "./portraitMatte.js";
import { identifyPortrait } from "./portrait.js";
import { $, clamp, uid, download, mediaURL } from "./common.js";
import { picture, toBlob, upload } from "./render.js";
import {
  openEditor,
  storeImage,
  rasterAt,
  slider,
  combo,
  control,
  makeSurface,
  pixels,
  draw,
} from "./imageTools.js";
import { borderSample, matteImage, sharpen, printScenes, scaledDimensions } from "./photoPixels.js";

export const photoTools = {
  cutout: ["发丝去背", "移除背景，保留主体、发丝和半透明边缘，使用透明背景。"],
  clarify: ["变清晰", "提升清晰度和纹理细节，减少压缩痕迹，保持构图、文案、色彩与主体不变。"],
  mockup: ["实物效果", "将我的设计印在实物上，保留设计内容和颜色，表现真实的表面纹理、材质与光影。"],
};

function relativePoint(canvas, e) {
  const rect = canvas.getBoundingClientRect();
  const s = Math.min(rect.width / canvas.width, rect.height / canvas.height);
  return [
    clamp((e.clientX - rect.x - (rect.width - canvas.width * s) / 2) / (canvas.width * s), 0, 1),
    clamp((e.clientY - rect.y - (rect.height - canvas.height * s) / 2) / (canvas.height * s), 0, 1),
  ];
}

function cutout(ui, source) {
  const { preview, field, action, onClick, panel } = ui;
  const original = pixels(source);
  const sample = pixels(preview);
  const defaultColor = borderSample(original.data, source.width, source.height);
  let color = defaultColor,
    point = null,
    mode = "color",
    current = null;
  const strokes = [];
  const feedback = $("[data-cutout-info]", panel);
  const auto = action("portrait");
  let guide,
    scanning,
    usePortrait = false,
    cache;
  function render(full = false) {
    const originalPixels = full ? original : sample;
    const { width: w, height: h } = originalPixels;
    const pos = point && [
      Math.min(w - 1, Math.floor(point[0] * w)),
      Math.min(h - 1, Math.floor(point[1] * h)),
    ];
    const opacity = +field("threshold").value,
      softness = +field("softness").value;
    const tolerance = +field("tolerance").value,
      feather = +field("feather").value;
    const key = usePortrait
      ? "subject:" + opacity + ":" + softness
      : JSON.stringify([color, tolerance, feather, pos]);
    let mask = !full && cache?.key === key ? cache.mask : null;
    if (!mask) {
      const output = usePortrait
        ? portraitPixels(originalPixels, guide, opacity, softness)
        : matteImage(originalPixels.data, w, h, color, tolerance, feather, pos);
      mask = new ImageData(output, w, h);
      if (!full) cache = { key, mask };
    }
    const target = full ? makeSurface(w, h) : preview;
    const ctx = target.getContext("2d");
    ctx.putImageData(mask, 0, 0);
    const pattern = ctx.createPattern(source, "no-repeat");
    pattern.setTransform(new DOMMatrix().scale(w / source.width, h / source.height));
    for (const stroke of strokes) {
      ctx.save();
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.lineWidth = stroke.width * w;
      if (stroke.mode === "erase") ctx.globalCompositeOperation = "destination-out";
      else ctx.strokeStyle = pattern;
      ctx.beginPath();
      const [start, ...rest] = stroke.points;
      ctx.moveTo(start[0] * w, start[1] * h);
      if (!rest.length) ctx.lineTo(start[0] * w + 0.01, start[1] * h);
      for (const [x, y] of rest) ctx.lineTo(x * w, y * h);
      ctx.stroke();
      ctx.restore();
    }
    action("back").disabled = !strokes.length;
    field("color").value = "#" + color.map((x) => x.toString(16).padStart(2, "0")).join("");
    return target;
  }
  function select(next) {
    mode = next;
    for (const key of ["color", "erase", "recover"])
      action(key).setAttribute("aria-pressed", String(key === mode));
    preview.style.cursor = mode === "color" ? "copy" : "crosshair";
  }
  function setMethod(isPortrait, note) {
    usePortrait = isPortrait;
    auto.setAttribute("aria-pressed", String(isPortrait));
    $("span", auto).textContent = scanning ? "取消识别" : "人像识别";
    for (const name of ["threshold", "softness"]) field(name).parentElement.hidden = !isPortrait;
    for (const name of ["tolerance", "feather"]) field(name).parentElement.hidden = isPortrait;
    field("color").parentElement.hidden = isPortrait;
    for (const name of ["apply", "download"]) action(name).disabled = !!scanning;
    feedback.textContent =
      note ||
      (isPortrait
        ? "已在本机识别人像。可调整边缘，或用笔刷补回细节。"
        : "点击背景色或在图片上取色。可用笔刷修整边缘。");
    select(isPortrait ? "recover" : "color");
    render();
  }
  function cancel() {
    scanning?.abort();
    scanning = null;
  }
  function useColor() {
    cancel();
    setMethod(false);
  }
  async function detect() {
    if (scanning) return useColor();
    if (guide) return setMethod(true);
    const request = (scanning = new AbortController());
    setMethod(false, "正在本机识别人像，可随时切换为拾取背景。");
    try {
      const found = await identifyPortrait(sample, request.signal);
      if (request !== scanning || !ui.active()) return;
      guide = found;
      scanning = null;
      setMethod(true);
    } catch (error) {
      if (request !== scanning || !ui.active()) return;
      scanning = null;
      setMethod(false, error.message);
    }
  }
  ui.onClose(cancel);
  onClick("portrait", detect);
  onClick("color", useColor);
  for (const key of ["erase", "recover"])
    onClick(key, () => {
      if (scanning) useColor();
      select(key);
    });
  ui.onUndo(() => !current && strokes.length > 0);
  onClick("back", () => {
    strokes.pop();
    render();
  });
  onClick("reset", () => {
    strokes.length = 0;
    color = defaultColor;
    point = null;
    cancel();
    for (const el of panel.querySelectorAll("input[type=range]")) el.value = el.defaultValue;
    ui.refresh();
    setMethod(!!guide);
  });
  panel.addEventListener("input", (e) => {
    if (scanning) useColor();
    if (e.target === field("color")) {
      point = null;
      color = e.target.value
        .slice(1)
        .match(/../g)
        .map((c) => parseInt(c, 16));
    }
    render();
  });
  preview.onpointerdown = (e) => {
    if (e.button !== 0 || current) return;
    const p = relativePoint(preview, e);
    if (mode === "color") {
      if (scanning) useColor();
      point = p;
      const i =
        4 *
        (Math.min(source.height - 1, Math.floor(p[1] * source.height)) * source.width +
          Math.min(source.width - 1, Math.floor(p[0] * source.width)));
      color = Array.from(original.data.subarray(i, i + 3));
      render();
      return;
    }
    preview.setPointerCapture(e.pointerId);
    current = { mode, width: +field("size").value / preview.width, points: [p] };
    strokes.push(current);
    render();
  };
  preview.onpointermove = (e) => {
    if (!current || !preview.hasPointerCapture(e.pointerId)) return;
    current.points.push(relativePoint(preview, e));
    render();
  };
  preview.onlostpointercapture = () => {
    current = null;
  };
  void detect();
  return () => render(true);
}

// Use narrow strips with a one pixel halo for the sharpening pass. Holding
// multiple full ImageData copies can exhaust memory on high resolution photos.
function detailSurface(source, width, height, amount) {
  const result = makeSurface(width, height);
  const ctx = result.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw Error("浏览器内存不足，请降低输出尺寸。");
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(source, 0, 0, width, height);
  if (!amount) return result;
  let previous;
  for (let y = 0; y < height; y += 192) {
    const top = y > 0 ? 1 : 0,
      lines = Math.min(192, height - y),
      bottom = lines + y < height ? 1 : 0;
    const strip = ctx.getImageData(0, y - top, width, top + lines + bottom);
    if (previous) strip.data.set(previous);
    previous = strip.data.slice(4 * width * (top + lines - 1), 4 * width * (top + lines));
    const data = sharpen(strip.data, width, strip.height, amount);
    ctx.putImageData(new ImageData(data, width, strip.height), 0, y - top, 0, top, width, lines);
  }
  return result;
}

function enhance(ui, source) {
  function render(full = false) {
    const { preview, field } = ui;
    const strength = +field("strength").value;
    const [width, height] = scaledDimensions(source.width, source.height, field("scale").value);
    $(".result-size", ui.panel).textContent = "输出 " + width + " × " + height + " px";
    const s = Math.min(
      width / source.width,
      height / source.height,
      4000 / Math.max(source.width, source.height),
      1,
    );
    const w = full ? Math.max(1, Math.round(source.width * s)) : preview.width;
    const h = full ? Math.max(1, Math.round(source.height * s)) : preview.height;
    const buffer = detailSurface(source, w, h, strength);
    if (full && w === width && h === height) return buffer;
    const output = full ? makeSurface(width, height) : preview;
    const ctx = output.getContext("2d");
    if (!ctx) throw Error("浏览器内存不足，请降低输出尺寸。");
    ctx.imageSmoothingQuality = "high";
    draw(output, buffer);
    buffer.width = buffer.height = 0;
    return output;
  }
  ui.panel.addEventListener("input", () => render());
  ui.onClick("reset", () => {
    ui.field("scale").value = "2";
    ui.field("strength").value = 90;
    ui.refresh();
    render();
  });
  const compare = ui.action("compare");
  compare.onpointerdown = (e) => {
    compare.setPointerCapture(e.pointerId);
    draw(ui.preview, source);
  };
  compare.onlostpointercapture = () => render();
  compare.onkeydown = (e) => {
    if (e.key === " ") draw(ui.preview, source);
  };
  compare.onkeyup = () => render();
  ui.field("scale").value = "2";
  render();
  return () => render(true);
}

function mockup(ui, source, sheet, node) {
  const { field, preview } = ui;
  const custom = customPrint(ui, source, node);
  if (ui.canvas.visible().some((n) => n.kind === "image" && n.id !== node.id))
    field("scene").value = "custom";
  const side = Math.floor(sheet.naturalWidth / 2) - 2;
  preview.width = preview.height = side;
  function render() {
    if (custom.render()) return;
    if (preview.width !== side || preview.height !== side) preview.width = preview.height = side;
    const index = Number(field("scene").value);
    const scene = printScenes[index];
    const ctx = preview.getContext("2d");
    ctx.drawImage(
      sheet,
      (index % 2) * (side + 2) + 1,
      Math.floor(index / 2) * (side + 2) + 1,
      side,
      side,
      0,
      0,
      side,
      side,
    );
    ctx.save();
    const pw = scene.w * side,
      ph = scene.h * side;
    ctx.translate(scene.x * side, scene.y * side);
    ctx.beginPath();
    ctx.rect(-pw / 2, -ph / 2, pw, ph);
    ctx.clip();
    ctx.translate((+field("x").value * pw) / 100, (+field("y").value * ph) / 100);
    ctx.rotate((+field("rotation").value * Math.PI) / 180);
    ctx.globalAlpha = +field("opacity").value / 100;
    ctx.globalCompositeOperation = field("ink").value;
    ctx.imageSmoothingQuality = "high";
    const scale = (Math.min(pw / source.width, ph / source.height) * +field("scale").value) / 100;
    const w = source.width * scale,
      h = source.height * scale;
    if (index !== 2) ctx.drawImage(source, -w / 2, -h / 2, w, h);
    else {
      // Map the print columns onto the front arc of the mug.
      const radius = side * 0.25;
      const arc = Math.min(1.36, w / (2 * radius));
      // Rasterize the entire print before blending. Overlapping fractional
      // columns multiplied directly into the photo create dark seams.
      const columns = Math.max(1, Math.round(2 * radius * Math.sin(arc)));
      const layer = makeSurface(columns, Math.ceil(h) + 4);
      const ink = layer.getContext("2d");
      const destToSource = (x) =>
        source.width * (0.5 + Math.asin(((2 * x) / columns - 1) * Math.sin(arc)) / (2 * arc));
      for (let x = 0; x < columns; x++) {
        const left = destToSource(x);
        const offset = (x - columns / 2) / radius;
        ink.drawImage(
          source,
          left,
          0,
          destToSource(x + 1) - left,
          source.height,
          x,
          3 - offset * offset * 3,
          1,
          h,
        );
      }
      ctx.drawImage(layer, -columns / 2, -h / 2 - 3);
    }
    ctx.restore();
    return preview;
  }
  let start;
  preview.style.cursor = "move";
  preview.onpointerdown = (e) => {
    preview.setPointerCapture(e.pointerId);
    if (custom.selected()) return custom.begin(e);
    start = { p: relativePoint(preview, e), x: +field("x").value, y: +field("y").value };
  };
  preview.onpointermove = (e) => {
    if (custom.selected()) return custom.move(e);
    if (!start || !preview.hasPointerCapture(e.pointerId)) return;
    const p = relativePoint(preview, e),
      scene = printScenes[+field("scene").value];
    field("x").value = start.x + ((p[0] - start.p[0]) * 100) / scene.w;
    field("y").value = start.y + ((p[1] - start.p[1]) * 100) / scene.h;
    ui.refresh();
    render();
  };
  preview.onlostpointercapture = () => {
    start = null;
  };
  ui.panel.addEventListener("input", render);
  ui.onClick("reset", () => {
    for (const input of ui.panel.querySelectorAll('input[type="range"]')) input.value = input.defaultValue;
    field("ink").selectedIndex = 0;
    if (custom.selected()) custom.reset();
    ui.refresh();
    render();
  });
  render();
  return () => (custom.selected() ? custom.result() : render());
}

const controls = {
  cutout:
    '<div class="image-tool-pair">' +
    control("portrait", "人像识别", "ScanFace") +
    control("color", "拾取背景", "Pipette") +
    "</div>" +
    '<label class="image-tool-pair">背景颜色<input name="color" type="color" aria-label="背景颜色"></label>' +
    slider("threshold", "去底强度", 0, -65, 65) +
    slider("softness", "边缘过渡", 70, 0, 100) +
    slider("tolerance", "去底强度", 28, 0, 160) +
    slider("feather", "边缘过渡", 20, 1, 100) +
    '<div class="image-tool-pair">' +
    control("erase", "擦除", "Eraser") +
    control("recover", "恢复", "Brush") +
    "</div>" +
    slider("size", "笔刷", 26, 2, 160, " px") +
    control("back", "撤销一笔", "Undo2") +
    '<p data-cutout-info role="status"></p>',
  clarify:
    combo("scale", "输出分辨率", [
      [1, "原始尺寸"],
      [2, "2 ×"],
      [4, "4 ×"],
      ["2k", "2K · 2048 px"],
      ["4k", "4K · 3840 px"],
      ["8k", "8K · 7680 px"],
    ]) +
    slider("strength", "锐化强度", 90, 0, 250, "%") +
    '<div class="result-size"></div>' +
    control("compare", "按住对比原图", "Eye") +
    "<p>本机锐化并按长边等比缩放。2K、4K 和 8K 可直接下载原尺寸 PNG。需要重建细节时可交给 ACO。</p>",
  mockup:
    combo("scene", "实物", [...printScenes.map((s, i) => [i, s.name]), ["custom", "当前照片"]]) +
    printOptions() +
    combo("ink", "印刷效果", [
      ["multiply", "正片叠底"],
      ["source-over", "原色"],
      ["soft-light", "柔光"],
    ]) +
    slider("scale", "缩放", 88, 10, 240, "%") +
    slider("x", "水平", 0, -60, 60, "%") +
    slider("y", "垂直", 0, -60, 60, "%") +
    slider("rotation", "旋转", 0, -180, 180, "°") +
    slider("opacity", "不透明度", 100, 5, 100, "%") +
    "<p>在预览中拖动图案调整位置。</p>",
};
// A local sharpen can have any output size. A Router upsample has discrete
// resolutions and takes one unmodified image, never the project logo.
function photoSettings(key, model, width, height, scale) {
  if (!model) return {};
  const base = { mediaModel: model.id, tool: "router", skipProjectBrand: true };
  if (key === "clarify" && model.modes?.includes("upscale")) {
    const edge = Math.max(...scaledDimensions(width, height, scale));
    const resolution = edge <= 2048 ? "2K" : edge <= 3840 ? "4K" : "8K";
    return { ...base, mediaMode: "upscale", resolution, format: "png" };
  }
  return {
    ...base,
    ratio: aspectFor(width, height, model.ratios ?? []),
    ...(key === "cutout" &&
      model.backgrounds?.includes("transparent") && {
        background: "transparent",
        ...(model.formats?.includes("png") && { format: "png" }),
      }),
  };
}

function photoSelector(key, models) {
  if (!models.length) return "";
  const entries = models.map((model) => {
    const type =
      key === "clarify" && model.modes?.includes("upscale")
        ? " · 高清放大"
        : key === "cutout" && model.backgrounds?.includes("transparent")
          ? " · 透明"
          : "";
    return [model.id, modelName(model.id) + type];
  });
  return (
    '<div class="photo-router">' +
    combo("photoModel", "ACO 模型", entries) +
    "<small data-photo-rate></small></div>"
  );
}

export async function runPhotoTool(key, state, direct) {
  const { doc, canvas } = state;
  const [node] = canvas.picked();
  if (node?.kind !== "image" || canvas.picked().length !== 1 || node.hidden)
    throw Error("请先选中一张图片。");
  const [title, prompt] = photoTools[key];
  const snapshot = JSON.stringify(node);
  const [source, sheet] = await Promise.all([
    key === "clarify" &&
    !node.angle &&
    !node.flipX &&
    !node.flipY &&
    !node.crop &&
    (node.opacity ?? 1) === 1 &&
    node.w <= 8192 &&
    node.h <= 8192
      ? picture(mediaURL(node.asset)).then((image) =>
          image.width === node.w && image.height === node.h ? image : rasterAt(node, 4000),
        )
      : rasterAt(node, key === "clarify" ? 4000 : 2400),
    key === "mockup" ? picture("templates/mockups.webp") : undefined,
  ]);
  if (
    doc !== state.doc ||
    !doc.nodes.includes(node) ||
    !canvas.picked().includes(node) ||
    JSON.stringify(node) !== snapshot
  )
    return;
  const models = state.caps?.image?.models
    ? mediaModels(state.caps, "image").filter((m) => m.maxReferences)
    : [];
  const current = activeMedia(state.draft.kind === "image" ? state.draft : { kind: "image" }, state.caps);
  const ui = openEditor(
    state,
    [node],
    title,
    source,
    controls[key] + photoSelector(key, models),
    "应用到画布",
    {
      extra: control("download", "下载 PNG", "Download") + control("ai", "用 ACO 编辑", "Sparkles"),
    },
  );
  const render =
    key === "cutout"
      ? cutout(ui, source)
      : key === "clarify"
        ? enhance(ui, source)
        : mockup(ui, source, sheet, node);
  const select = ui.field("photoModel");
  const settings = () =>
    photoSettings(
      key,
      models.find((m) => m.id === select?.value),
      source.width,
      source.height,
      ui.field("scale")?.value,
    );
  if (select) {
    select.value = current?.id ?? "";
    const update = () => {
      const opts = settings();
      ui.action("ai").disabled = !opts.mediaModel;
      const quote = mediaQuote({ kind: "image", ...opts }, state.caps, 1);
      const mode =
        opts.mediaMode === "upscale"
          ? "原生放大 " + opts.resolution
          : opts.background === "transparent"
            ? "透明背景"
            : "图生图";
      $("[data-photo-rate]", ui.panel).textContent = opts.mediaModel
        ? [mode, quote?.label, "提交前可调整"].filter(Boolean).join(" · ")
        : "请选择支持参考图的模型";
    };
    select.addEventListener("change", update);
    ui.field("scale")?.addEventListener("change", update);
    ui.action("reset").addEventListener("click", update);
    update();
  }
  ui.commit(async () => {
    const surface = render();
    try {
      const blob = await toBlob(surface);
      ui.check();
      const url = URL.createObjectURL(blob);
      download(url, "PAC-Art-" + surface.width + "x" + surface.height + ".png");
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    } finally {
      surface.width = surface.height = 0;
    }
  }, "download");
  ui.commit(async () => {
    const surface = render();
    try {
      const large = surface.width * surface.height > 16_000_000;
      const asset = large ? await upload(await toBlob(surface, "image/webp")) : await storeImage(surface);
      ui.check();
      canvas.add([
        {
          id: uid(),
          asset,
          kind: "image",
          name: title + " · " + (node.name || "原图").slice(0, 100),
          x: 0,
          y: 0,
          w: surface.width,
          h: surface.height,
        },
      ]);
    } finally {
      if (surface !== ui.preview) surface.width = surface.height = 0;
    }
  });
  ui.commit(async () => {
    const custom = key === "mockup" && ui.field("scene").value === "custom";
    const guide = custom ? render() : source;
    let asset;
    try {
      asset = guide instanceof HTMLImageElement ? node.asset : await storeImage(guide);
    } finally {
      if (custom) guide.width = guide.height = 0;
    }
    ui.check();
    const scene = custom
      ? "沿用参考图中图案在实物上的位置、角度和透视，保留底图和图案细节，优化表面融合。"
      : key === "mockup"
        ? "实物为" + printScenes[+ui.field("scene").value].name + "。"
        : "";
    const resolution =
      key === "clarify" ? scaledDimensions(source.width, source.height, ui.field("scale").value) : null;
    const opts = settings();
    const requested = resolution && !opts.mediaMode ? "目标尺寸 " + resolution.join(" × ") + " 像素。" : "";
    direct({ kind: "image", prompt: scene + requested + prompt, refs: [asset], ...opts }, true);
  }, "ai");
}
