import { $, $$, clamp, esc, toast } from "./common.js";
import { layerName, picture } from "./render.js";
import { combo, control, makeSurface, pixels, rasterAt, draw } from "./imageTools.js";
import { guessSurface, surfaceMatrix, surfacePoint, transferPrint, validSurface } from "./printSurface.js";

export function printOptions() {
  return (
    '<div class="print-controls" hidden>' +
    '<input hidden type="file" name="designFile" accept="image/png,image/jpeg,image/webp,image/gif">' +
    control("print-file", "上传图案", "Upload") +
    combo("designLayer", "画布图案", [["", "选择图片"]]) +
    '<small role="status">把图案放到当前照片上。可以拖动四角修正透视，拖动图案调整位置。</small>' +
    '<label class="image-loop"><input name="handles" type="checkbox" checked>显示定位线</label></div>'
  );
}
export function customPrint(ui, source, node) {
  const { field, panel, preview, stage, action, active } = ui;
  const options = $(".print-controls", panel),
    statusLabel = $("[role=status]", options);
  const file = field("designFile"),
    layers = field("designLayer"),
    handles = field("handles");
  const other = ui.canvas.visible().filter((n) => n.kind === "image" && n.id !== node.id);
  layers.innerHTML += other
    .map((n, i) => '<option value="' + i + '">' + esc(layerName(n)) + "</option>")
    .join("");
  layers.parentElement.hidden = !other.length;
  const outline = document.createElement("div");
  outline.className = "print-outline";
  outline.hidden = true;
  outline.innerHTML =
    '<svg viewBox="0 0 100 100" preserveAspectRatio="none"><polygon fill="none" vector-effect="non-scaling-stroke"/></svg>' +
    ["左上", "右上", "右下", "左下"]
      .map((c) => '<button type="button" aria-label="定位' + c + '角" title="拖动或用方向键微调"></button>')
      .join("");
  stage.append(outline);
  const selected = () => field("scene").value === "custom";
  const buttons = $$("button", outline);
  const layer = makeSurface(1, 1);
  let design,
    loadId = 0,
    quad,
    initial,
    pending = 0,
    drag,
    working = false;
  function hint(message) {
    statusLabel.textContent = message;
    for (const k of ["apply", "download", "ai"]) action(k).disabled = selected() && (!design || working);
  }
  function dimensions() {
    const rect = preview.getBoundingClientRect(),
      base = stage.getBoundingClientRect();
    const scale = Math.min(rect.width / preview.width, rect.height / preview.height);
    const w = preview.width * scale,
      h = preview.height * scale;
    return {
      left: rect.left - base.left + (rect.width - w) / 2,
      top: rect.top - base.top + (rect.height - h) / 2,
      w,
      h,
    };
  }
  function position(e) {
    const rect = stage.getBoundingClientRect(),
      { left, top, w, h } = dimensions();
    return [clamp((e.clientX - rect.left - left) / w, 0, 1), clamp((e.clientY - rect.top - top) / h, 0, 1)];
  }
  function positionHandles() {
    if (!active() || !selected() || !quad || !handles.checked) {
      outline.hidden = true;
      return;
    }
    const { left, top, w, h } = dimensions();
    outline.hidden = false;
    Object.assign(outline.style, { left: left + "px", top: top + "px", width: w + "px", height: h + "px" });
    $("polygon", outline).setAttribute("points", quad.map(([x, y]) => x * 100 + "," + y * 100).join(" "));
    buttons.forEach((b, i) => {
      b.style.left = quad[i][0] * 100 + "%";
      b.style.top = quad[i][1] * 100 + "%";
    });
  }
  function paint(canvas) {
    draw(canvas, source);
    if (!design) return canvas;
    const { width: w, height: h } = canvas;
    if (layer.width !== w || layer.height !== h) {
      layer.width = w;
      layer.height = h;
    }
    const ctx = canvas.getContext("2d"),
      ink = layer.getContext("2d");
    const buffer = ink.createImageData(w, h);
    const params = Object.fromEntries(["x", "y", "scale", "rotation"].map((k) => [k, +field(k).value]));
    transferPrint(buffer.data, w, h, design, quad, params);
    ink.putImageData(buffer, 0, 0);
    ctx.save();
    ctx.globalAlpha = +field("opacity").value / 100;
    ctx.globalCompositeOperation = field("ink").value;
    ctx.drawImage(layer, 0, 0);
    ctx.restore();
    return canvas;
  }
  function update() {
    if (pending || !selected()) return;
    pending = requestAnimationFrame(() => {
      pending = 0;
      if (!active() || !selected()) return;
      paint(preview);
      positionHandles();
    });
  }
  function place(i, point) {
    const next = quad.slice();
    next[i] = point;
    if (!validSurface(next)) return;
    quad = next;
    positionHandles();
    update();
  }
  for (const [i, b] of buttons.entries()) {
    b.onpointerdown = (e) => {
      if (e.button !== 0) return;
      b.setPointerCapture(e.pointerId);
      e.preventDefault();
    };
    b.onpointermove = (e) => {
      if (b.hasPointerCapture(e.pointerId)) place(i, position(e));
    };
    b.onkeydown = (e) => {
      const dir = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
      if (!dir) return;
      e.preventDefault();
      place(
        i,
        quad[i].map((v, k) =>
          clamp(v + (dir[k] * (e.shiftKey ? 10 : 1)) / (k ? source.height : source.width), 0, 1),
        ),
      );
    };
  }
  const resize = new ResizeObserver(positionHandles);
  resize.observe(preview);
  ui.onClose(() => {
    loadId++;
    cancelAnimationFrame(pending);
    resize.disconnect();
    layer.width = layer.height = 0;
    design = null;
  });
  async function read(name, prepare) {
    const id = ++loadId;
    working = true;
    hint("正在读取图案…");
    try {
      const canvas = await prepare();
      if (!active() || id !== loadId) return;
      design = pixels(canvas);
      canvas.width = canvas.height = 0;
      hint(name + " · 在照片上拖动图案，拖动四角调整透视。");
      update();
    } catch (e) {
      if (active() && id === loadId) {
        hint("读取失败，请换一张 PNG、JPG 或 WebP 图。");
        toast(e.message);
      }
    } finally {
      if (active() && id === loadId) {
        working = false;
        hint(statusLabel.textContent);
      }
    }
  }
  function loadFile(f) {
    if (!f) return;
    layers.value = "";
    return read(f.name, async () => {
      if (!/^image\/(png|jpeg|webp|gif)$/.test(f.type) || f.size > 20 * 1024 * 1024)
        throw Error("请上传 20 MB 以内的 PNG、JPG、WebP 或 GIF。");
      const url = URL.createObjectURL(f);
      try {
        const img = await picture(url),
          scale = Math.min(1, 2400 / Math.max(img.naturalWidth, img.naturalHeight));
        const canvas = makeSurface(img.naturalWidth * scale, img.naturalHeight * scale);
        draw(canvas, img);
        return canvas;
      } finally {
        URL.revokeObjectURL(url);
      }
    });
  }
  ui.onClick("print-file", () => {
    file.value = "";
    file.click();
  });
  file.onchange = () => loadFile(file.files[0]);
  layers.onchange = () => {
    if (!layers.value) return;
    const otherNode = other[Number(layers.value)];
    return read(layerName(otherNode), () => rasterAt(otherNode, 2400));
  };
  stage.ondragover = (e) => {
    if (selected()) {
      e.preventDefault();
      e.stopPropagation();
    }
  };
  stage.ondrop = (e) => {
    if (!selected()) return;
    e.preventDefault();
    e.stopPropagation();
    loadFile(e.dataTransfer.files[0]);
  };
  function reset() {
    if (!initial) {
      const scale = 112 / Math.max(source.width, source.height);
      const copy = makeSurface(source.width * scale, source.height * scale);
      draw(copy, source);
      initial = guessSurface(pixels(copy).data, copy.width, copy.height);
      copy.width = copy.height = 0;
    }
    quad = structuredClone(initial);
    handles.checked = true;
    update();
  }
  function render() {
    options.hidden = !selected();
    if (!selected()) {
      outline.hidden = true;
      for (const k of ["apply", "ai", "download"]) action(k).disabled = false;
      return false;
    }
    if (!quad) reset();
    const f = Math.min(1, 980 / Math.max(source.width, source.height));
    const w = Math.max(1, Math.round(source.width * f)),
      h = Math.max(1, Math.round(source.height * f));
    if (preview.width !== w || preview.height !== h) {
      preview.width = w;
      preview.height = h;
    }
    hint(statusLabel.textContent);
    update();
    return true;
  }
  return {
    render,
    selected,
    reset,
    begin(e) {
      if (!design || e.button !== 0) return;
      preview.setPointerCapture(e.pointerId);
      const matrix = surfaceMatrix(quad);
      drag = { x: +field("x").value, y: +field("y").value, uv: surfacePoint(matrix, ...position(e)), matrix };
    },
    move(e) {
      if (!drag || !preview.hasPointerCapture(e.pointerId)) return;
      const [u, v] = surfacePoint(drag.matrix, ...position(e));
      if (!Number.isFinite(u + v)) return;
      field("x").value = drag.x + (u - drag.uv[0]) * 100;
      field("y").value = drag.y + (v - drag.uv[1]) * 100;
      ui.refresh();
      update();
    },
    result() {
      if (!design || working) throw Error("请先选择一份图案。");
      return paint(makeSurface(source.width, source.height));
    },
  };
}
