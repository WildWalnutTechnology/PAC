import { $, clamp, icon, toast, uid } from "./common.js";
import { control, makeSurface, openEditor, pixels, slider, storeImage } from "./imageTools.js";
import { detectElements, extractElement, repairElements, textCandidate } from "./elementPixels.js";
import { matchTextStyle } from "./textStyle.js";
import { cleanLines, pixelBox } from "./textPatches.js";
import { textLayer } from "./textEditor.js";
import { readTextLines } from "./textRecognition.js";
import { identifyPortrait } from "./portrait.js";
import { portraitPixels } from "./portraitMatte.js";
import { bounds, drawText } from "./render.js";

function namedPart(part, index, shapes) {
  if (part.manual) return ["框选 " + part.key, "Scan"];
  if (shapes && part.shape)
    return part.shape.kind === "rect" ? ["矩形 " + (index + 1), "Square"] : ["椭圆 " + (index + 1), "Circle"];
  return ["图片 " + (index + 1), "Image"];
}

export function editElements(state, node, source) {
  const ui = openEditor(
    state,
    [node],
    "编辑元素",
    source,
    '<div class="element-options"><div class="image-tool-pair">' +
      control("read", "识别文字", "ScanText") +
      control("people", "识别人像", "ScanFace") +
      "</div>" +
      slider("tolerance", "背景容差", 18, 1, 100) +
      '<label class="element-switch"><input type="checkbox" checked name="geometry">将纯色形状转为可编辑图形</label>' +
      '<small role="status"></small></div>' +
      '<div class="element-heading"><b>选择要拆出的元素</b>' +
      control("select-all", "全不选") +
      "</div>" +
      '<div class="element-list"></div>' +
      "<small>点击图中元素可切换选择，拖动可框选。应用后保留原图，未选部分留在底图。</small>",
    "添加到画布",
    { extra: control("back", "撤销框选", "Undo2") + control("plate", "查看底图", "Eye", "secondary") },
  );
  const { preview, action, field, panel } = ui;
  const ctx = preview.getContext("2d");
  const base = pixels(source);
  const miniature = pixels(preview);
  const { width, height } = base;
  const area = bounds([node]);
  const options = $(".element-options", panel),
    list = $(".element-list", panel);
  const notice = $('[role="status"]', panel);
  const text = [],
    boxes = [];
  let request,
    portrait,
    guide,
    parts = [],
    labels,
    hover,
    sketch,
    plate;
  const shapes = () => field("geometry").checked;
  const selected = (items) => items.filter((v) => v.selected);
  const all = () => [...text, ...parts];
  const boxOf = (row) =>
    row.textRow ? row : { x: row.x / width, y: row.y / height, w: row.w / width, h: row.h / height };
  const setText = (id, title) => {
    $("span", action(id)).textContent = title;
  };
  const message = () => {
    if (request) return;
    const count = selected(all()).length;
    notice.textContent = all().length
      ? "已选 " + count + " 个元素，另含 1 张底图。"
      : "未找到独立元素，可框选区域或识别文字和人像。";
    setText("select-all", count === all().length ? "全不选" : "全选");
    setText("apply", count ? "添加 " + (count + 1) + " 个图层" : "添加到画布");
    action("apply").disabled = !count;
    action("plate").disabled = !count;
    action("back").disabled = !boxes.length;
    action("select-all").disabled = !all().length;
  };
  const cleaned = (lines) => (lines.length ? { width, height, data: cleanLines(base, lines) } : base);
  const makePlate = () => {
    const sheet = cleaned(selected(text));
    const data = repairElements(sheet, labels, selected(parts));
    const layer = makeSurface(width, height);
    layer.getContext("2d").putImageData(new ImageData(data, width, height), 0, 0);
    return { layer, sheet };
  };
  function outline(box, chosen, focused) {
    const { x, y, w, h } = pixelBox(box, preview.width, preview.height);
    const scale = preview.width / Math.max(1, preview.clientWidth);
    ctx.save();
    ctx.lineWidth = Math.max(1, scale * (focused ? 2 : 1));
    if (!chosen) ctx.setLineDash([4 * scale, 4 * scale]);
    ctx.strokeStyle = chosen ? "#397ef7" : "#8991a2";
    if (focused) {
      ctx.fillStyle = "#3986ff22";
      ctx.fillRect(x, y, w, h);
    }
    ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
    ctx.restore();
  }
  let proofKey = "",
    proof;
  function draw() {
    ctx.clearRect(0, 0, preview.width, preview.height);
    ctx.drawImage(plate ?? source, 0, 0, preview.width, preview.height);
    if (plate) return;
    const edits = selected(text).filter((row) => row.value !== row.to);
    const key = edits.map((row) => text.indexOf(row)).join(".");
    if (key !== proofKey) {
      proofKey = key;
      proof = null;
      if (edits.length) {
        try {
          proof = new ImageData(cleanLines(miniature, edits), miniature.width, miniature.height);
        } catch {
          notice.textContent = "无法预览文字，请缩小选区。";
        }
      }
    }
    if (proof) {
      ctx.putImageData(proof, 0, 0);
      for (const row of edits) {
        const n = textLayer(ctx, row, preview.width, preview.height);
        ctx.save();
        ctx.translate(n.x, n.y);
        ctx.fillStyle = n.color;
        drawText(ctx, n);
        ctx.restore();
      }
    }
    for (const row of all()) outline(boxOf(row), row.selected, hover === row);
    if (sketch?.box) outline(sketch.box, true, true);
  }
  function restore() {
    if (plate) {
      plate.width = plate.height = 0;
      plate = null;
    }
    action("plate").setAttribute("aria-pressed", "false");
    setText("plate", "查看底图");
  }
  const inputs = new Map();
  function choose(row) {
    restore();
    row.selected = !row.selected;
    inputs.get(row).checked = row.selected;
    message();
    draw();
  }
  function renderList() {
    inputs.clear();
    list.replaceChildren();
    for (const [index, row] of all().entries()) {
      const [title, glyph] = row.textRow
        ? ["文字 " + (index + 1), "Type"]
        : namedPart(row, index - text.length, shapes());
      const item = document.createElement("div");
      const label = document.createElement("label");
      const check = document.createElement("input");
      check.type = "checkbox";
      check.checked = row.selected;
      check.setAttribute("aria-label", title);
      check.onchange = () => choose(row);
      inputs.set(row, check);
      label.append(check);
      label.insertAdjacentHTML("beforeend", icon(glyph, 16));
      item.append(label);
      if (row.textRow) {
        const input = document.createElement("input");
        input.type = "text";
        input.maxLength = 500;
        input.setAttribute("aria-label", "校对" + title);
        input.value = row.to;
        input.oninput = () => {
          row.to = input.value;
          if (!row.selected) choose(row);
          restore();
          draw();
        };
        item.append(input);
      } else {
        label.append(title);
        const size = document.createElement("span");
        size.textContent = row.w + " × " + row.h;
        label.append(size);
      }
      item.onmouseenter = item.onfocusin = () => {
        hover = row;
        draw();
      };
      item.onmouseleave = item.onfocusout = () => {
        hover = null;
        draw();
      };
      list.append(item);
    }
    message();
    draw();
  }
  function detect() {
    restore();
    hover = null;
    // Do not re-detect glyphs as shapes when a title stays on the background.
    const visible = cleaned(text);
    const result = detectElements(visible, { tolerance: Number(field("tolerance").value), portrait, boxes });
    const identity = (row) => [row.x, row.y, row.w, row.h, !!row.manual].join();
    const before = new Map(parts.map((row) => [identity(row), row.selected]));
    parts = result.parts;
    labels = result.labels;
    for (const part of parts) part.selected = before.get(identity(part)) ?? true;
    renderList();
  }
  function cancel() {
    request?.abort();
    request = null;
    options.inert = false;
    list.inert = false;
    preview.inert = false;
    setText("read", "识别文字");
    setText("people", "识别人像");
    field("tolerance").disabled = !!portrait;
  }
  ui.onClose(() => {
    request?.abort();
    request = null;
    if (plate) plate.width = plate.height = 0;
  });
  ui.onClick("reset", () => {
    cancel();
    sketch = null;
    boxes.length = text.length = 0;
    parts = [];
    portrait = guide = null;
    action("people").setAttribute("aria-pressed", "false");
    field("tolerance").value = 18;
    field("tolerance").disabled = false;
    field("geometry").checked = true;
    ui.refresh();
    detect();
  });
  ui.onClick("back", () => {
    if (!request) {
      boxes.pop();
      detect();
    }
  });
  ui.onUndo(() => !request && boxes.length > 0);
  ui.onClick("select-all", () => {
    if (request) return;
    restore();
    const next = all().some((row) => !row.selected);
    for (const row of all()) {
      row.selected = next;
      inputs.get(row).checked = next;
    }
    message();
    draw();
  });
  ui.onClick("plate", () => {
    if (!plate) {
      plate = makePlate().layer;
      action("plate").setAttribute("aria-pressed", "true");
      setText("plate", "返回选区");
    } else restore();
    draw();
  });
  field("tolerance").onchange = detect;
  field("geometry").onchange = () => {
    restore();
    renderList();
  };
  preview.classList.add("element-sheet");

  const point = (e) => {
    const r = preview.getBoundingClientRect();
    const scale = Math.min(r.width / preview.width, r.height / preview.height);
    return {
      x: clamp(0.5 + (e.clientX - r.x - r.width / 2) / (preview.width * scale), 0, 1),
      y: clamp(0.5 + (e.clientY - r.y - r.height / 2) / (preview.height * scale), 0, 1),
    };
  };
  preview.onpointerdown = (e) => {
    if (request || plate || sketch || e.button !== 0) return;
    sketch = { id: e.pointerId, start: point(e) };
    preview.setPointerCapture(e.pointerId);
  };
  preview.onpointermove = (e) => {
    if (sketch?.id !== e.pointerId) return;
    const { x, y } = point(e),
      a = sketch.start;
    sketch.box = { x: Math.min(x, a.x), y: Math.min(y, a.y), w: Math.abs(x - a.x), h: Math.abs(y - a.y) };
    draw();
  };
  preview.onlostpointercapture = () => {
    sketch = null;
    draw();
  };
  preview.onpointerup = (e) => {
    if (sketch?.id !== e.pointerId) return;
    const {
      start: { x, y },
      box,
    } = sketch;
    sketch = null;
    if (box && box.w * preview.width >= 6 && box.h * preview.height >= 6) {
      if (boxes.length === 12) return toast("最多添加 12 个选区，请先撤销一个。");
      boxes.push(box);
      detect();
      list.lastChild?.scrollIntoView({ block: "nearest" });
    } else {
      const hit = (row) => {
        const b = boxOf(row);
        return x >= b.x && y >= b.y && x <= b.x + b.w && y <= b.y + b.h;
      };
      const idx =
        Math.min(height - 1, Math.floor(y * height)) * width + Math.min(width - 1, Math.floor(x * width));
      const found = text.find(hit) ?? parts.find((row) => row.key === labels[idx]) ?? parts.findLast(hit);
      if (found) choose(found);
    }
  };
  async function analyze(id, work) {
    if (request) return;
    restore();
    const run = (request = new AbortController());
    options.inert = list.inert = preview.inert = true;
    action("apply").disabled =
      action("plate").disabled =
      action("select-all").disabled =
      action("back").disabled =
        true;
    notice.textContent = "正在本机识别，点重置可以停止。";
    setText(id, "识别中…");
    try {
      const finish = await work(run.signal);
      run.signal.throwIfAborted();
      ui.check();
      finish();
      cancel();
      detect();
    } catch (error) {
      if (request !== run || !ui.active()) return;
      cancel();
      message();
      notice.textContent = error.message || "没有识别到内容，请在左侧框选。";
    }
  }
  ui.onClick("people", () => {
    if (portrait) {
      portrait = null;
      field("tolerance").disabled = false;
      action("people").setAttribute("aria-pressed", "false");
      return detect();
    }
    return analyze("people", async (signal) => {
      const result = guide ?? (await identifyPortrait(miniature, signal));
      return () => {
        guide = result;
        portrait = portraitPixels(base, guide, 0, 24);
        action("people").setAttribute("aria-pressed", "true");
      };
    });
  });
  ui.onClick("read", () =>
    analyze("read", async (signal) => {
      const shapesBeforeRecognition = (portrait || boxes.length ? detectElements(base) : { parts }).parts;
      const rows = (
        await readTextLines(source, "both", signal, (progress) => {
          if (!signal.aborted) notice.textContent = "文字识别 " + progress + "%";
        })
      )
        .filter((row) => textCandidate(row, shapesBeforeRecognition, width, height))
        .slice(0, 32);
      if (!rows.length) throw Error("未识别到文字。可使用「改文字」手动框选。");
      const sourceCtx = source.getContext("2d");
      const lines = rows.map((row) => {
        const b = pixelBox(row, width, height);
        const ink = sourceCtx.getImageData(b.x, b.y, b.w, b.h);
        const previous = text.find(
          (line) =>
            line.value === row.value && Math.abs(line.x - row.x) < 0.005 && Math.abs(line.y - row.y) < 0.005,
        );
        return (
          previous ?? {
            ...row,
            textRow: true,
            selected: true,
            to: row.value,
            ...matchTextStyle(ink, row.value),
          }
        );
      });
      cleaned(lines);
      return () => text.splice(0, text.length, ...lines);
    }),
  );
  ui.commit(async () => {
    const images = selected(parts),
      lines = selected(text);
    if (!lines.length && !images.length) throw Error("请先选择要拆出的元素。");
    if (lines.some((row) => !row.to.trim() || row.w * width < 4 * [...row.to.trim()].length))
      throw Error("请检查文字内容和长度。");
    if (state.doc.nodes.length + images.length + lines.length + 1 > 600)
      throw Error("页面空间不足，请减少图层数量。");
    const { layer, sheet } = makePlate();
    const upload = async (surface) => {
      try {
        const asset = await storeImage(surface);
        ui.check();
        return asset;
      } finally {
        surface.width = surface.height = 0;
      }
    };
    const w = clamp(Math.round(area.w), 1, 32768),
      h = clamp(Math.round(area.h), 1, 32768);
    const sx = w / width,
      sy = h / height;
    const fit = (box) => ({
      x: Math.round(box.x * sx),
      y: Math.round(box.y * sy),
      w: Math.max(1, Math.round((box.x + box.w) * sx) - Math.round(box.x * sx)),
      h: Math.max(1, Math.round((box.y + box.h) * sy) - Math.round(box.y * sy)),
    });
    const plateLayer = {
      id: uid(),
      kind: "image",
      name: "元素底图",
      asset: await upload(layer),
      x: 0,
      y: 0,
      w,
      h,
    };
    const layers = [];
    for (const [i, part] of images.entries()) {
      const layer = { id: uid(), name: namedPart(part, i, shapes())[0], ...fit(part) };
      if (part.shape && shapes()) Object.assign(layer, part.shape);
      else {
        const surface = makeSurface(part.w, part.h);
        const rgba = extractElement(sheet, labels, part, part.manual ? null : portrait);
        surface.getContext("2d").putImageData(new ImageData(rgba, part.w, part.h), 0, 0);
        layer.kind = "image";
        layer.asset = await upload(surface);
      }
      layers.push(layer);
    }
    for (const row of lines) layers.push({ id: uid(), ...textLayer(ctx, row, w, h) });
    ui.check();
    ui.canvas.add([plateLayer, ...layers]);
    ui.canvas.select([layers[0].id]);
  });
  detect();
}
