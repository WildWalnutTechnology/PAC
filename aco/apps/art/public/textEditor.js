import { $, clamp, uid, toast } from "./common.js";
import { drawText } from "./render.js";
import { fontEntries } from "./fontFamilies.js";
import { textFont } from "./textLayout.js";
import { matchTextStyle } from "./textStyle.js";
import { cleanLines, pixelBox } from "./textPatches.js";
import { readTextLines } from "./textRecognition.js";

export function textControls(control, combo) {
  return (
    '<div class="read-type">' +
    combo("language", "识别语言", [
      ["both", "中文和英文"],
      ["chi_sim", "中文"],
      ["eng", "英文"],
    ]) +
    control("scan", "识别图片文字", "ScanText", "secondary") +
    '<small role="status">在本机识别，也可以直接拖动框选文字。</small>' +
    '<div class="found-text" hidden></div></div>' +
    '<label>原文字<input type="text" class="full-input" name="from" maxlength="500" placeholder="识别后可以校对"></label>' +
    '<label>新文字<input type="text" class="full-input" name="to" maxlength="500" placeholder="请输入替换后的文字"></label>' +
    '<div class="replace-style" hidden><input type="color" name="ink" aria-label="文字颜色">' +
    combo("face", "字体", fontEntries) +
    control("bold", "粗体", "Bold") +
    control("italic", "斜体", "Italic") +
    "</div>"
  );
}

export function textLayer(ctx, row, w, h) {
  const box = pixelBox(row, w, h);
  const text = row.to.trim();
  ctx.font = textFont({ ...row, fontSize: 100 });
  const fontSize = clamp(
    Math.min(box.h * (row.sizeRatio ?? 1.08), ((box.w - 1) * 100) / Math.max(ctx.measureText(text).width, 1)),
    4,
    1600,
  );
  const height = Math.min(h, Math.ceil(fontSize * 1.25));
  return {
    kind: "text",
    text,
    color: row.color,
    font: row.font,
    bold: row.bold,
    italic: !!row.italic,
    fontSize,
    align: "center",
    x: box.x,
    y: clamp(Math.round(box.y + (box.h - height) / 2), 0, h - height),
    w: box.w,
    h: height,
  };
}

// Text is rendered as a new editable layer above a repaired copy. Each text
// box is stored relative to the visible (already cropped and rotated) bitmap.
export function setupTextEditor(ui, source, storeImage) {
  const { field, action, preview, panel } = ui;
  const result = $(".found-text", panel),
    status = $('[role="status"]', panel);
  const style = $(".replace-style", panel),
    from = field("from"),
    to = field("to");
  const ctx = preview.getContext("2d");
  const sourceCtx = source.getContext("2d");
  const original = document.createElement("canvas");
  original.width = preview.width;
  original.height = preview.height;
  original.getContext("2d").drawImage(preview, 0, 0);
  const base = original.getContext("2d").getImageData(0, 0, preview.width, preview.height);
  const rows = [];
  let selected,
    request,
    sketch,
    cache,
    cacheKey = "";
  ui.onClose(() => request?.abort());
  const changed = () => rows.filter((row) => row.to.trim());
  function outline(row, active) {
    const { x, y, w, h } = pixelBox(row, preview.width, preview.height);
    ctx.strokeStyle = active ? "#346cf2" : "#6798e6";
    ctx.lineWidth = active ? 2 : 1;
    ctx.fillStyle = active ? "#507cff0d" : "#507cff06";
    ctx.fillRect(x, y, w, h);
    ctx.strokeRect(x, y, w, h);
  }
  function draw() {
    const lines = changed();
    const key = lines.map((row) => row.id).join(".");
    if (key !== cacheKey) {
      cacheKey = key;
      cache = null;
      if (lines.length) {
        try {
          cache = new ImageData(cleanLines(base, lines), base.width, base.height);
        } catch {
          status.textContent = "请缩小选区，保留部分背景以便填补。";
        }
      }
    }
    ctx.putImageData(cache || base, 0, 0);
    if (cache)
      for (const row of lines) {
        const n = textLayer(ctx, row, preview.width, preview.height);
        ctx.save();
        ctx.translate(n.x, n.y);
        ctx.fillStyle = n.color;
        drawText(ctx, n);
        ctx.restore();
      }
    for (const row of rows) outline(row, row === selected);
    if (sketch?.area) outline(sketch.area, true);
    const local = action("local-text");
    local.disabled = !cache || !lines.length;
    $("span", local).textContent = lines.length > 1 ? "生成 " + lines.length + " 个文字图层" : "生成文字图层";
  }
  function add(box, manual = false) {
    const { x, y, w, h } = pixelBox(box, source.width, source.height);
    const style = matchTextStyle(sourceCtx.getImageData(x, y, w, h), box.value);
    const row = {
      ...box,
      manual,
      id: uid(),
      from: box.value || "",
      to: "",
      ...style,
    };
    rows.push(row);
    return row;
  }
  function choose(row) {
    selected = row;
    result.hidden = !rows.length;
    result.replaceChildren(
      ...rows.map((line, i) => {
        const b = document.createElement("button");
        b.type = "button";
        b.textContent = line.to || line.from || "框选文字 " + (i + 1);
        b.title = b.textContent;
        b.setAttribute("aria-pressed", String(line === row));
        b.onclick = () => choose(line);
        return b;
      }),
    );
    style.hidden = !row;
    from.value = row?.from || "";
    to.value = row?.to || "";
    field("face").value = row?.font || "sans";
    field("ink").value = row?.color || "#161619";
    for (const key of ["bold", "italic"]) action(key).setAttribute("aria-pressed", String(!!row?.[key]));
    draw();
  }
  function change() {
    if (!selected) return;
    Object.assign(selected, {
      from: from.value,
      to: to.value,
      color: field("ink").value,
      font: field("face").value,
    });
    const current = $('[aria-pressed="true"]', result);
    if (current) current.textContent = selected.to || selected.from || "框选文字";
    draw();
  }
  for (const input of [from, to, field("ink"), field("face")]) input.addEventListener("input", change);
  for (const key of ["bold", "italic"])
    ui.onClick(key, () => {
      if (!selected) return;
      selected[key] = !selected[key];
      action(key).setAttribute("aria-pressed", String(selected[key]));
      draw();
    });
  ui.onClick("scan", async () => {
    if (request) {
      request.abort();
      return;
    }
    const run = (request = new AbortController());
    const label = $("span", action("scan"));
    label.textContent = "停止识别";
    status.textContent = "正在加载本机识别模型…";
    try {
      const lines = await readTextLines(source, field("language").value, run.signal, (p) => {
        status.textContent = "正在识别文字 " + p + "%";
      });
      ui.check();
      if (run.signal.aborted) return;
      const kept = rows.filter((r) => r.to || r.manual);
      rows.splice(0, rows.length, ...kept);
      for (const line of lines) {
        if (rows.some((r) => Math.abs(line.x - r.x) < 0.01 && Math.abs(line.y - r.y) < 0.01)) continue;
        if (rows.length < 100) add(line);
      }
      status.textContent = lines.length
        ? "识别到 " + lines.length + " 行，请逐行校对。"
        : "未识别出文字，请在图片上框选。";
      choose(rows[0]);
    } catch {
      if (ui.active())
        status.textContent = run.signal.aborted ? "已停止识别。" : "无法识别，请手动框选文字。";
    } finally {
      label.textContent = "识别图片文字";
      if (request === run) request = null;
    }
  });

  const at = (e) => {
    const r = preview.getBoundingClientRect();
    const s = Math.min(r.width / preview.width, r.height / preview.height);
    return {
      x: clamp(0.5 + (e.clientX - r.x - r.width / 2) / (preview.width * s), 0, 1),
      y: clamp(0.5 + (e.clientY - r.y - r.height / 2) / (preview.height * s), 0, 1),
    };
  };
  preview.style.cursor = "crosshair";
  preview.onpointerdown = (e) => {
    if (e.button !== 0 || sketch) return;
    sketch = { id: e.pointerId, start: at(e) };
    preview.setPointerCapture(e.pointerId);
  };
  preview.onpointermove = (e) => {
    if (e.pointerId !== sketch?.id) return;
    const { x, y } = at(e),
      a = sketch.start;
    sketch.area = { x: Math.min(x, a.x), y: Math.min(y, a.y), w: Math.abs(x - a.x), h: Math.abs(y - a.y) };
    draw();
  };
  preview.onpointerup = (e) => {
    if (sketch?.id !== e.pointerId) return;
    const { area, start } = sketch;
    sketch = null;
    if (area && area.w * preview.width > 6 && area.h * preview.height > 6) {
      if (rows.length >= 100) {
        draw();
        return toast("最多选取 100 行文字。");
      }
      const row = add(area, true);
      if (!selected) {
        row.from = from.value;
        row.to = to.value;
      }
      choose(row);
      status.textContent = "已框选文字。填写新文字后可生成可编辑图层。";
      to.focus({ preventScroll: true });
    } else {
      const hit = rows.findLast(
        (r) => start.x >= r.x && start.x <= r.x + r.w && start.y >= r.y && start.y <= r.y + r.h,
      );
      if (hit) choose(hit);
      else draw();
    }
  };
  preview.onlostpointercapture = () => {
    sketch = null;
    draw();
  };
  ui.onClick("reset", () => {
    request?.abort();
    rows.length = 0;
    choose(null);
    status.textContent = "在本机识别，也可以直接拖动框选文字。";
  });
  ui.commit(async () => {
    const replacements = changed();
    if (!replacements.length) throw Error("请先选择要替换的位置，并输入新文字。");
    if (replacements.some((r) => r.w * source.width < 4 * r.to.length))
      throw Error("新文字太长，请缩短文字或扩大选区。");
    const next = document.createElement("canvas");
    const w = (next.width = source.width),
      h = (next.height = source.height);
    const before = sourceCtx.getImageData(0, 0, w, h);
    const layers = replacements.map((row) => ({ ...textLayer(ctx, row, w, h), id: uid() }));
    next.getContext("2d").putImageData(new ImageData(cleanLines(before, replacements), w, h), 0, 0);
    const asset = await storeImage(next);
    ui.check();
    ui.canvas.add([{ id: uid(), kind: "image", name: "改字底图", asset, x: 0, y: 0, w, h }, ...layers]);
    ui.canvas.select([layers[0].id]);
  }, "local-text");
  draw();
  return () => {
    const lines = changed().map((r) => ({ from: r.from.trim(), to: r.to.trim() }));
    if (!lines.length || !selected) return [{ from: from.value.trim(), to: to.value.trim() }];
    return lines;
  };
}
