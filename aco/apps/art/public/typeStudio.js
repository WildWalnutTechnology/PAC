import { $, $$, clamp, dialog, esc, icon, mediaURL, storage, toast, uid } from "./common.js";
import { picture } from "./render.js";
import { fonts } from "./textLayout.js";
import {
  defaultTypeFace,
  faceAxes,
  fontFamily,
  prepareTypeFaces,
  releasePreview,
  validTypeFace,
} from "./typeFace.js";

const libraryKey = "typefaces";
const labels = {
  weight: "字重",
  width: "字宽",
  slant: "倾斜",
  round: "圆角",
  serif: "衬线",
  contrast: "粗细对比",
};
const names = ["Studio Sans", "Onda", "Tempo", "Grove", "Folio", "Orbit", "Alto", "Arcade"];
const sample = "Design Studio";

export function savedTypeFaces() {
  const faces = storage.get(libraryKey, []);
  return Array.isArray(faces) ? faces.filter(validTypeFace).slice(0, 30) : [];
}
function storeFaces(faces) {
  if (faces.length > 30) throw Error("最多保存 30 款字体，请先在「我的字体」移除一款。");
  if (!faces.every(validTypeFace)) throw Error("请检查字体名称，最多 32 个字符。");
  if (new Set(faces.map((f) => f.name.toLowerCase())).size !== faces.length)
    throw Error("已有同名字体，请换个名称。");
  storage.set(libraryKey, faces);
  if (JSON.stringify(savedTypeFaces()) !== JSON.stringify(faces))
    throw Error("无法写入本机字体库，请检查浏览器存储空间和权限。");
  document.dispatchEvent(new Event("pac-typefaces-change"));
}
const equal = (a, b) => !!a && !!b && Object.keys(defaultTypeFace).every((k) => a[k] === b[k]);
function freeName(name) {
  const used = new Set(savedTypeFaces().map((f) => f.name.toLowerCase()));
  let candidate = name;
  for (let i = 2; used.has(candidate.toLowerCase()); i++) candidate = name.slice(0, 28) + " " + i;
  return candidate;
}

// A local, deterministic mapping. Explicit words override measured image features.
// Unspecified proportions vary slightly with the prompt; no model or upload involved.
export function styleFromPrompt(text, reference, variation = 0) {
  const prompt = text.trim().toLowerCase();
  let seed = 37 + variation * 9271;
  for (const ch of prompt) seed = (seed * 67 + ch.codePointAt(0)) % 1000003;
  const pick = (lo, hi) => {
    seed = (seed * 1259 + 31) % 1000003;
    return lo + (seed % (hi - lo + 1));
  };
  const style = {
    ...defaultTypeFace,
    name: names[pick(0, names.length - 1)],
    weight: pick(69, 108),
    width: pick(89, 114),
    round: pick(15, 88),
    contrast: pick(0, 31),
    ...reference,
  };
  const rules = [
    [/复古|怀旧|retro|vintage/, { serif: 65, weight: 108, contrast: 42, round: 18 }],
    [/优雅|时尚|杂志|奢华|editorial|fashion|elegant/, { contrast: 71, round: 6, serif: 74, width: 94 }],
    [/运动|速度|赛车|sport|racing/, { weight: 129, slant: 12, width: 112, round: 8 }],
    [/科技|未来|tech|futur/, { width: 121, round: 6, contrast: 8, serif: 0 }],
    [/童趣|可爱|泡泡|bubble|playful|cute/, { round: 100, weight: 121, contrast: 0, serif: 0 }],
    [/极简|纤细|细体|轻盈|轻薄|thin|light|minimal/, { weight: 45 }],
    [/粗体|粗壮|厚重|醒目|粗黑|粗笔画|粗线|加粗|bold|heavy|black/, { weight: 137 }],
    [/窄|瘦长|压缩|narrow|condensed/, { width: 73 }],
    [/宽|扁|舒展|wide|expanded/, { width: 132 }],
    [/圆|柔和|柔软|round|soft/, { round: 100 }],
    [/方|锐利|硬朗|直角|square|sharp/, { round: 0 }],
    [/斜|手写|italic|oblique|slant|script/, { slant: 13 }],
    [/左倾|左斜|backslant/, { slant: -11 }],
    [/正体|直立|upright/, { slant: 0 }],
    [/衬线|宋体|serif/, { serif: 86, contrast: 65 }],
    [/无衬线|黑体|sans/, { serif: 0, contrast: 0 }],
    [/高对比|强对比|high contrast/, { contrast: 75 }],
    [/低对比|等线|monoline/, { contrast: 0 }],
  ];
  for (const [rule, values] of rules) if (rule.test(prompt)) Object.assign(style, values);
  return style;
}

// Estimate strokes from a high-contrast wordmark. Keep only measurements, never
// image pixels or outlines. The perimeter color provides a light/dark background.
export function referenceStyle({ data, width, height }) {
  const count = width * height;
  // Preserve silhouette contrast for white lettering on transparent PNGs.
  const at = (i, c) => (c === 3 ? data[4 * i + 3] : (data[4 * i + c] * data[4 * i + 3]) / 255);
  const median = (values) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
  const border = [];
  for (let x = 0; x < width; x++) border.push(x, (height - 1) * width + x);
  for (let y = 0; y < height; y++) border.push(y * width, (y + 1) * width - 1);
  const background = [0, 1, 2, 3].map((c) => median(border.map((i) => at(i, c))));
  const distances = new Uint8Array(count);
  let peak = 0;
  for (let i = 0; i < count; i++) {
    let d = 0;
    for (let c = 0; c < 4; c++) d = Math.max(d, Math.abs(at(i, c) - background[c]));
    distances[i] = d;
    peak = Math.max(peak, d);
  }
  const points = [];
  let top = height,
    bottom = 0;
  for (let i = 0; i < count; i++)
    if (distances[i] > peak * 0.45) {
      const y = Math.floor(i / width);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
      points.push([i % width, y]);
    }
  const h = bottom - top + 1;
  if (peak < 20 || points.length < 10 || h < 8) throw Error("未找到清晰笔画，请使用高对比的单行文字参考图。");
  // Remove estimated slant before measuring horizontal spans. Vertical stems
  // line up at the angle giving the strongest column-density peaks.
  let best = -1,
    slant = 0;
  const stride = width + height;
  const slope = (angle) => Math.tan((angle * Math.PI) / 180);
  const column = (x, y, shear) => x + Math.round(height * 0.5 + y * shear);
  for (let angle = -18; angle <= 18; angle += 2) {
    const profile = new Uint16Array(stride);
    const shear = slope(angle);
    for (const [x, y] of points) profile[column(x, y, shear)]++;
    const score = profile.reduce((sum, n) => sum + n * n, 0) / (1 + Math.abs(angle) * 0.004);
    if (score > best) {
      best = score;
      slant = angle;
    }
  }
  const grid = new Uint8Array(stride * height),
    occupied = new Uint8Array(stride);
  const shear = slope(slant);
  for (const [x, y] of points) {
    const x0 = column(x, y, shear);
    grid[y * stride + x0] = occupied[x0] = 1;
  }
  function runs(rows, cols, step, offset, pixels = grid) {
    const values = [];
    for (let y = 0; y < rows; y++) {
      let n = 0;
      for (let x = 0; x <= cols; x++) {
        if (x < cols && pixels[y * offset + x * step]) n++;
        else if (n) {
          values.push(n);
          n = 0;
        }
      }
    }
    return values.sort((a, b) => a - b);
  }
  const spans = runs(1, stride, 1, 0, occupied).filter((n) => n > 0.18 * h);
  const stroke = (r) => r[Math.floor(r.length * 0.36)] || 1;
  const vertical = stroke(runs(height, stride, 1, stride)),
    horizontal = stroke(runs(stride, height, stride, 1));
  return {
    weight: clamp(Math.round((700 * vertical) / h), ...faceAxes.weight),
    width: clamp(Math.round((125 * (median(spans) || 0.8 * h)) / h), ...faceAxes.width),
    slant,
    contrast: clamp(Math.round((1 - horizontal / vertical) * 110), ...faceAxes.contrast),
  };
}

function measureReference(image, crop = [0, 0, 1, 1]) {
  const w = image.naturalWidth,
    h = image.naturalHeight;
  const [x, y, width, height] = crop;
  const ratio = Math.min(1, 280 / Math.max(width * w, height * h));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width * w * ratio));
  canvas.height = Math.max(1, Math.round(height * h * ratio));
  const ctx = canvas.getContext("2d");
  ctx.drawImage(image, x * w, y * h, width * w, height * h, 0, 0, canvas.width, canvas.height);
  return {
    style: referenceStyle(ctx.getImageData(0, 0, canvas.width, canvas.height)),
    src: canvas.toDataURL(),
  };
}

function tool(action, label, glyph, cls = "") {
  return `<button type="button" class="${cls}" data-type-action="${action}" aria-label="${label}" title="${label}">${glyph ? icon(glyph, 16) : ""}${cls === "type-icon" ? "" : label}</button>`;
}
function layout(hasImage, preview) {
  const sliders = Object.entries(faceAxes)
    .map(
      ([key, [min, max]]) =>
        `<label>${labels[key]}<input type="range" aria-label="${labels[key]}" data-axis="${key}" min="${min}" max="${max}"><output></output></label>`,
    )
    .join("");
  return `<section class="type-studio">
    <div class="type-side">
      <nav aria-label="字体工作区">
        ${tool("create", "创建字体")}${tool("library", "我的字体")}
      </nav>
      <div class="type-create">
        <div class="type-compose">
          <textarea aria-label="描述字体风格" rows="3" maxlength="500" placeholder="描述字体风格，例如「宽扁、粗体、圆角的复古海报字」"></textarea>
          <div class="type-refs">
            <input type="file" hidden accept="image/jpeg,image/png,image/webp,image/gif,image/avif">
            ${tool("upload", "参考图", "ImagePlus")}
            ${hasImage ? tool("picked", "选中图片", "Scan") : ""}
            <div class="type-thumb" hidden><img alt="字体参考图">${tool("clear", "移除参考图", "X", "type-icon")}</div>
          </div>
        </div>
        <small>本机根据关键词和参考图的笔画特征生成。</small>
        ${tool("generate", "生成字体", "Sparkles", "primary")}
        <div class="type-settings"><strong>字体参数</strong>${tool("reset", "重置", "RotateCcw")}</div>
        <div class="type-axes">${sliders}</div>
      </div>
      <div class="type-library" hidden></div>
    </div>
    <div class="type-work">
      <div class="type-header"><label>字体名称<input maxlength="32" aria-label="字体名称" class="full-input"></label>
        <span class="type-grab" draggable="true" title="拖到画布或文字图层">${icon("GripVertical", 16)}拖到画布</span></div>
      <div class="type-sheet">
        <div class="type-size">
          <span>预览</span>
          <label><input type="range" aria-label="预览字号" min="20" max="138" value="66"><output>66 px</output></label>
        </div>
        <input class="type-sample" aria-label="预览文字" value="${esc(preview)}" placeholder="输入预览文字" maxlength="100" spellcheck="false">
        <div class="type-inventory" draggable="true" title="拖到画布或文字图层">
          <div>ABCDEFGHIJKLMNOPQRSTUVWXYZ</div>
          <div>abcdefghijklmnopqrstuvwxyz</div>
          <div>0123456789 &amp; @ % # ? ! $ + =</div>
        </div>
      </div>
      <small>点击预览文字即可编辑。支持拉丁字母、数字和常用标点，中文沿用系统字体。</small>
    </div>
  </section>`;
}

export function openTypeStudio(state) {
  const { canvas, doc } = state;
  const selection = canvas?.picked() ?? [];
  const editable = selection.filter((n) => !n.locked);
  const apply = editable.length > 0 && editable.every((n) => n.kind === "text");
  const source = selection.find((n) => n.kind === "image");
  const base = apply && validTypeFace(editable[0].typeFace) ? editable[0].typeFace : defaultTypeFace;
  const preview = (apply && editable[0].text.trim().replace(/\s+/g, " ").slice(0, 100)) || sample;
  const modal = dialog(
    "字体生成",
    layout(!!source, preview),
    `<small>仅保存在本机，可跨项目使用。</small>${tool("save", "保存到我的字体", "Bookmark", "secondary")}
      ${canvas ? tool("apply", apply ? "应用到选中文字" : "添加到画布", "Check", "primary") : ""}`,
  );
  modal.dataset.panel = "type-studio";
  const root = $(".type-studio", modal);
  const action = (id) => $('[data-type-action="' + id + '"]', modal);
  const prompt = $("textarea", root),
    file = $('[type="file"]', root),
    library = $(".type-library", root);
  const name = $(".type-header input", root),
    sampleInput = $(".type-sample", root),
    letters = $(".type-inventory", root);
  const size = $(".type-size input", root),
    axes = $$("[data-axis]", root);
  const working = () => modal.open && modal.contains(root);
  // The active page stores its layers on the project itself.
  const activeNodes = () => [...(doc?.nodes ?? []), ...(doc?.pages ?? []).flatMap((p) => p.nodes ?? [])];
  const ctx = document.createElement("canvas").getContext("2d");
  let face = { ...base },
    reference,
    customName = false,
    variation = 0,
    timer,
    loadId = 0;
  let libraryFaces = [];
  const shownName = () => name.value.trim();
  const draft = () => ({ ...face, name: shownName() });
  const check = () => {
    const next = draft();
    if (!validTypeFace(next)) {
      name.focus();
      throw Error("请填写有效的字体名称，最多 32 个字符。");
    }
    return next;
  };
  const onError = (error) => {
    if (working()) toast(error.message);
  };
  function updateSaved() {
    const saved = savedTypeFaces().some((f) => equal(f, draft()));
    const button = action("save");
    button.disabled = saved;
    button.innerHTML = saved ? icon("Check", 16) + "已保存" : icon("Bookmark", 16) + "保存到我的字体";
  }
  function sizePreview(fit = false) {
    if (!working()) return;
    if (fit) {
      ctx.font = "100px " + sampleInput.style.fontFamily;
      const m = ctx.measureText(sampleInput.value || sample);
      const extent = Math.max(m.width, m.actualBoundingBoxRight) + Math.max(0, m.actualBoundingBoxLeft);
      const target = Math.floor((100 * (sampleInput.clientWidth - 38)) / Math.max(1, extent));
      const limit = fit === "shrink" ? Number(size.value) : 90;
      size.value = clamp(target, 20, limit);
    }
    sampleInput.style.fontSize = size.value + "px";
    size.nextElementSibling.textContent = size.value + " px";
    ctx.font = "100px " + letters.style.fontFamily;
    const max = Math.max(...Array.from(letters.children, (el) => ctx.measureText(el.textContent).width));
    letters.style.fontSize = clamp(Math.floor(((letters.clientWidth - 28) * 100) / max), 12, 32) + "px";
  }
  function display(next, fit = "shrink") {
    clearTimeout(timer);
    timer = undefined;
    const previous = face;
    face = { ...next };
    name.value = face.name;
    for (const input of axes) {
      input.value = face[input.dataset.axis];
      input.nextElementSibling.textContent = input.value + (input.dataset.axis === "slant" ? "°" : "");
    }
    const node = { typeFace: face };
    sampleInput.style.fontFamily = letters.style.fontFamily = fontFamily(node, fonts.sans);
    if (!equal(previous, face))
      releasePreview(previous, [...activeNodes(), node, ...libraryFaces.map((typeFace) => ({ typeFace }))]);
    prepareTypeFaces([node])
      .then(() => {
        if (!working() || node.typeFace !== face) return;
        sizePreview(fit);
        requestAnimationFrame(() => {
          if (working() && node.typeFace === face) sizePreview("shrink");
        });
      })
      .catch(onError);
    updateSaved();
  }
  function generate() {
    const text = prompt.value.trim();
    const next = styleFromPrompt(text, reference, variation++);
    next.name = freeName((customName && shownName()) || next.name);
    display(next, true);
  }
  function clearImage() {
    loadId++;
    reference = null;
    $(".type-thumb", root).hidden = true;
    $(".type-thumb img", root).removeAttribute("src");
    file.value = "";
    action("generate").disabled = false;
  }
  async function loadImageItem(item, node) {
    if (item && (!/^image\/(png|jpeg|gif|webp|avif)$/.test(item.type) || item.size > 30 * 1024 * 1024))
      throw Error("请使用 30 MB 以内的 PNG、JPG、WebP、GIF 或 AVIF 图片。");
    const id = ++loadId;
    const url = item ? URL.createObjectURL(item) : mediaURL(node.asset);
    action("generate").disabled = true;
    try {
      const image = await picture(url);
      if (!working() || id !== loadId) return;
      const result = measureReference(image, node?.crop);
      reference = result.style;
      $(".type-thumb img", root).src = result.src;
      $(".type-thumb", root).hidden = false;
      generate();
    } finally {
      if (item) URL.revokeObjectURL(url);
      if (working() && id === loadId) action("generate").disabled = false;
    }
  }
  function renderLibrary() {
    const list = savedTypeFaces();
    const active = document.activeElement?.closest(".type-row")?.dataset.index;
    const scrollTop = library.scrollTop;
    library.innerHTML =
      `<small>已保存 ${list.length} / 30</small>` +
      (list
        .map(
          (f, i) =>
            `<div class="type-row" data-index="${i}">
        <button class="type-choice" type="button" draggable="true" data-type-action="load" title="${esc(f.name)}">
          <span class="type-aa">Aa</span><span>${esc(f.name)}</span>${equal(f, draft()) ? icon("Check", 14) : ""}
        </button>${tool("rename", "重命名", "Pencil", "type-icon")}${tool("delete", "删除", "Trash2", "type-icon")}
      </div>`,
        )
        .join("") ||
        `<p>保存后，字体会出现在这里。你可以把它拖到画布或文字图层上。</p>${tool("create", "创建第一款字体", "Plus", "secondary")}`);
    const used = [...activeNodes(), ...list.map((typeFace) => ({ typeFace })), { typeFace: face }];
    libraryFaces.forEach((f) => releasePreview(f, used));
    libraryFaces = list;
    $$(".type-aa", library).forEach((el, i) => {
      el.style.fontFamily = fontFamily({ typeFace: list[i] }, fonts.sans);
    });
    library.scrollTop = scrollTop;
    if (active !== undefined) {
      const choices = $$(".type-choice", library);
      (choices[Math.min(Number(active), choices.length - 1)] ?? $("button", library))?.focus({
        preventScroll: true,
      });
    }
  }
  function tab(saved) {
    action("library").setAttribute("aria-pressed", String(saved));
    action("create").setAttribute("aria-pressed", String(!saved));
    $(".type-create", root).hidden = saved;
    library.hidden = !saved;
    if (saved) renderLibrary();
  }
  function editRow(row, item, remove) {
    row.innerHTML = `<div class="type-row-edit">${
      remove
        ? "<small>从本机移除「" + esc(item.name) + "」？已有文字不受影响。</small>"
        : '<input class="full-input" aria-label="新字体名称" maxlength="32" value="' + esc(item.name) + '">'
    }
      <div>${tool("cancel-edit", "取消")}${tool(remove ? "confirm-delete" : "confirm-rename", remove ? "确认删除" : "确定", null, "secondary")}</div></div>`;
    const input = $("input", row);
    if (input) {
      input.select();
      input.onkeydown = (e) => {
        if (e.isComposing) return;
        if (e.key === "Enter") $('[data-type-action="confirm-rename"]', row).click();
        if (e.key === "Escape") {
          e.preventDefault();
          renderLibrary();
        }
      };
    } else $('[data-type-action="cancel-edit"]', row).focus();
  }
  function changeLibrary(row, item, remove) {
    const list = savedTypeFaces();
    const i = list.findIndex((f) => equal(f, item));
    if (i < 0) {
      renderLibrary();
      throw Error("本机字体库已更新，请重新选择。");
    }
    const now = equal(item, draft());
    if (remove) list.splice(i, 1);
    else list[i] = { ...item, name: $("input", row).value.trim() };
    storeFaces(list);
    if (now && !remove) display(list[i]);
    renderLibrary();
    updateSaved();
  }
  async function applyFace() {
    const typeFace = check();
    const node = { typeFace };
    action("apply").disabled = true;
    try {
      await prepareTypeFaces([node]);
      if (!working()) return;
      if (canvas !== state.canvas || state.doc !== doc) throw Error("当前项目已切换，请重新打开字体生成。");
      if (apply) {
        const now = canvas.picked().filter((n) => !n.locked);
        if (now.length !== editable.length || now.some((n) => n.kind !== "text" || !editable.includes(n)))
          throw Error("选中的文字已变化，请重新选择图层。");
        canvas.patch({ typeFace });
      } else {
        const text = sampleInput.value.trim() || sample;
        const fontSize = Number(size.value);
        ctx.font = fontSize + "px " + fontFamily(node, fonts.sans);
        const w = Math.ceil(ctx.measureText(text).width + fontSize * 0.4);
        canvas.add([
          {
            id: uid(),
            kind: "text",
            text,
            typeFace,
            font: "sans",
            fontSize,
            color: "#202022",
            x: 0,
            y: 0,
            w: Math.min(w, 32768),
            h: Math.ceil(fontSize * 1.32),
          },
        ]);
      }
      modal.close();
    } finally {
      if (working()) action("apply").disabled = false;
    }
  }
  function run(e) {
    const button = e.target.closest("[data-type-action]");
    if (!button) return;
    const row = button.closest(".type-row"),
      item = row && libraryFaces[Number(row.dataset.index)];
    try {
      if (timer) flushSliders();
      switch (button.dataset.typeAction) {
        case "apply":
          return applyFace().catch(onError);
        case "reset":
          customName = false;
          return display(base, true);
        case "create":
          return tab(false);
        case "library":
          return tab(true);
        case "upload":
          return file.click();
        case "picked":
          return loadImageItem(null, source).catch(onError);
        case "clear":
          return clearImage();
        case "generate":
          return generate();
        case "load":
          customName = false;
          display(item, true);
          return renderLibrary();
        case "rename":
          return editRow(row, item, false);
        case "delete":
          return editRow(row, item, true);
        case "cancel-edit":
          return renderLibrary();
        case "confirm-rename":
          return changeLibrary(row, item, false);
        case "confirm-delete":
          return changeLibrary(row, item, true);
        case "save": {
          const value = check();
          storeFaces([value, ...savedTypeFaces()]);
          customName = false;
          display(value);
          tab(true);
          library.scrollTop = 0;
          return;
        }
      }
    } catch (error) {
      onError(error);
    }
  }
  name.oninput = () => {
    customName = true;
    updateSaved();
  };
  prompt.oninput = () => {
    variation = 0;
  };
  prompt.onkeydown = (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      action("generate").click();
    }
  };
  file.onchange = () => {
    if (file.files[0]) loadImageItem(file.files[0]).catch(onError);
    file.value = "";
  };
  size.oninput = () => sizePreview();
  sampleInput.oninput = () => sizePreview(true);
  function flushSliders() {
    if (!working()) return;
    const next = { ...face, name: shownName() || face.name };
    for (const axis of axes) next[axis.dataset.axis] = Number(axis.value);
    if (savedTypeFaces().some((f) => f.name === next.name && !equal(f, next)))
      next.name = freeName(next.name);
    display(next, true);
  }
  for (const input of axes)
    input.oninput = () => {
      input.nextElementSibling.textContent = input.value + (input.dataset.axis === "slant" ? "°" : "");
      action("save").disabled = false;
      clearTimeout(timer);
      timer = setTimeout(flushSliders, 34);
    };
  root.ondragstart = (e) => {
    const drag = e.target.closest('[draggable="true"]');
    if (!drag || !canvas || !e.dataTransfer) return;
    if (timer) flushSliders();
    const row = drag.closest(".type-row");
    const value = row ? libraryFaces[Number(row.dataset.index)] : draft();
    if (!validTypeFace(value)) {
      e.preventDefault();
      toast("请先填写字体名称。");
      return;
    }
    e.dataTransfer.setData("application/x-pac-typeface", JSON.stringify(value));
    e.dataTransfer.effectAllowed = "copy";
    requestAnimationFrame(() => {
      if (working()) modal.close();
    });
  };
  const compose = $(".type-compose", root);
  compose.ondragover = (e) => {
    if (e.dataTransfer.types.includes("Files")) e.preventDefault();
  };
  compose.ondrop = (e) => {
    if (!e.dataTransfer.files.length) return;
    e.preventDefault();
    loadImageItem(e.dataTransfer.files[0]).catch(onError);
  };
  root.onclick = run;
  $("footer", modal).onclick = run;
  let width = root.clientWidth;
  const resize = new ResizeObserver(() => {
    if (root.clientWidth === width) return;
    width = root.clientWidth;
    sizePreview(true);
  });
  resize.observe(root);
  modal.addEventListener(
    "close",
    () => {
      resize.disconnect();
      clearTimeout(timer);
      loadId++;
      const nodes = activeNodes();
      for (const f of [face, ...libraryFaces]) releasePreview(f, nodes);
      $(".type-thumb img", root).removeAttribute("src");
    },
    { once: true },
  );
  tab(false);
  display(face, true);
  prompt.focus();
  return modal;
}
