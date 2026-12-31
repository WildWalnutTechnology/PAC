import { cropControls, mountCrop } from "./crop.js";
import { $, button, dialog, download, esc, isVideo, mediaURL, toast } from "./common.js";
import { exportGroups, exportSummary, formats, renderDesign, singlePageFormat } from "./exportDesign.js";
import { bounds, layerName, raster, regionToCrop, toBlob, upload } from "./render.js";
import { applyLayerChanges } from "./textLayout.js";

const complete = (label, glyph = "Check") => button("confirm", glyph, label, "primary", true);
const field = (name, label, value, min, max) =>
  "<label>" +
  label +
  '<input type="number" required step="any" min="' +
  min +
  '" max="' +
  max +
  '" name="' +
  name +
  '" value="' +
  Number(value.toFixed(2)) +
  '"></label>';
const accept = (modal, callback) => {
  const btn = $('[data-act="confirm"]', modal);
  btn.onclick = async () => {
    if ($("form", modal) && !$("form", modal).reportValidity()) return;
    btn.disabled = true;
    try {
      await callback();
      if (btn.isConnected) modal.close();
    } catch (err) {
      toast(err.message);
    } finally {
      btn.disabled = false;
    }
  };
};
export function reviewEdit(state, edits, targets) {
  const { doc, canvas } = state;
  const labels = {
    x: "X",
    y: "Y",
    w: "宽度",
    h: "高度",
    angle: "角度",
    opacity: "不透明度",
    text: "文字",
    fontSize: "字号",
    color: "颜色",
    bold: "加粗",
    italic: "斜体",
    align: "对齐",
  };
  const display = (value) => (value === true ? "是" : value === false ? "否" : esc(value ?? "默认"));
  const rows = edits.map(({ layer, changes }) => {
    const node = doc.nodes.find((n) => n.id === targets[layer - 1]);
    if (!node || node.locked || node.hidden) throw Error("图层已移除、隐藏或锁定，请重新选择并发送。");
    for (const key of Object.keys(changes)) {
      if (["text", "bold", "italic", "fontSize", "align"].includes(key) && node.kind !== "text")
        throw Error("这条建议需要文字图层。");
      if (key === "color" && node.asset) throw Error("修改图片颜色请使用「快速编辑」。");
    }
    return { node, changes, before: JSON.stringify(node) };
  });
  const html = rows
    .map(
      ({ node, changes }) =>
        "<h3>" +
        esc(layerName(node)) +
        "</h3>" +
        Object.entries(changes)
          .map(
            ([key, val]) => "<p>" + labels[key] + " · " + display(node[key]) + " → " + display(val) + "</p>",
          )
          .join(""),
    )
    .join("");
  const modal = dialog("查看修改", '<div class="guide">' + html + "</div>", complete("应用到画布"));
  accept(modal, () => {
    if (
      state.doc !== doc ||
      rows.some((r) => !doc.nodes.includes(r.node) || JSON.stringify(r.node) !== r.before)
    )
      throw Error("图层在预览期间发生变化，请重新查看。");
    canvas.mutate(() => rows.forEach((r) => applyLayerChanges(r.node, r.changes)));
    canvas.select(
      rows.map((r) => r.node.id),
      true,
    );
  });
}
export function properties(canvas) {
  const list = canvas.picked(),
    n = list[0];
  const body =
    (list.length === 1
      ? '<label class="wide">图层名称<input name="name" maxlength="160" value="' +
        esc(layerName(n)) +
        '"></label>' +
        field("x", "X", n.x, -1e6, 1e6) +
        field("y", "Y", n.y, -1e6, 1e6) +
        field("w", "宽度", n.w, 1, 32768) +
        field("h", "高度", n.h, 1, 32768) +
        field("angle", "旋转角度", n.angle || 0, -360, 360)
      : "") + field("opacity", "不透明度 (%)", (n.opacity ?? 1) * 100, 0, 100);
  const modal = dialog("图层属性", '<form class="properties">' + body + "</form>", complete("应用"));
  $("form", modal).onsubmit = (e) => {
    e.preventDefault();
    $('[data-act="confirm"]', modal).click();
  };
  accept(modal, () => {
    const data = new FormData($("form", modal));
    const patch = {};
    for (const [key, value] of data) patch[key] = key === "name" ? value : Number(value);
    patch.opacity /= 100;
    canvas.patch(patch);
  });
}
export function background(state) {
  const { doc, canvas } = state;
  const modal = dialog(
    "画布背景",
    '<label class="page-color">自定义颜色<input aria-label="背景颜色" type="color" value="' +
      (doc.background === "auto" ? "#f6f6f6" : doc.background) +
      '"></label>',
    button("auto", "", "跟随外观", "secondary", true) + complete("应用"),
  );
  $('[data-act="auto"]', modal).onclick = () => {
    canvas.mutate(() => {
      doc.background = "auto";
    });
    modal.close();
  };
  accept(modal, () =>
    canvas.mutate(() => {
      doc.background = $("input", modal).value;
    }),
  );
}
export function original(asset, title) {
  download(
    mediaURL(asset),
    title.replace(/\.(png|jpg|jpeg|gif|webp|mp4|webm|mov)$/i, "") + "." + asset.split(".").pop(),
  );
}
export function preview(asset, title, place = false) {
  const modal = dialog(
    title,
    '<div class="preview">' +
      (isVideo(asset)
        ? '<video controls autoplay playsinline src="' + mediaURL(asset) + '"></video>'
        : '<img alt="' + esc(title) + '" src="' + mediaURL(asset) + '">') +
      "</div>",
    button("download-file", "Download", "下载原件", "secondary", true) +
      (place ? button("place", "Plus", "放入画布", "primary", true, 'data-id="' + asset + '"') : ""),
  );
  $('[data-act="download-file"]', modal).onclick = () => original(asset, title);
  const video = $("video", modal);
  modal.addEventListener("close", () => video?.pause(), { once: true });
}
export function exportNodes(canvas, selected) {
  const visible = canvas.visible();
  if (!selected.length) return { nodes: visible };
  const frame = selected.length === 1 && selected[0].kind === "frame" ? selected[0] : null;
  const nodes = frame
    ? visible.filter((n) => frame === n || canvas.contained(frame, n))
    : selected.filter((n) => !n.hidden);
  return { nodes, area: frame ? bounds([frame]) : undefined };
}
export function exportDialog(state) {
  const { doc, canvas } = state;
  const selected = canvas.picked().filter((n) => !n.hidden);
  const groups = exportGroups(doc, canvas, selected);
  if (!groups.length) return toast("请先在画布上添加内容。");
  const modal = dialog(
    "导出作品",
    '<form class="properties export-options">' +
      '<label class="wide">导出范围<select name="scope">' +
      groups.map((g) => '<option value="' + g.id + '">' + g.label + "</option>").join("") +
      "</select></label>" +
      '<label>格式<select name="type">' +
      formats.map(([id, label]) => '<option value="' + id + '">' + label + "</option>").join("") +
      "</select></label>" +
      '<label>倍率<select name="scale"><option>0.5</option><option selected>1</option><option>2</option><option>3</option><option>4</option></select></label>' +
      '<p class="wide" id="output-size" aria-live="polite"></p></form>',
    complete("导出", "Download"),
  );
  const form = $("form", modal);
  const { scope, type, scale } = form.elements;
  function config() {
    const { slides } = groups.find((g) => g.id === scope.value);
    const multiple = scope.value === "pages" || scope.value === "frames";
    if (multiple && singlePageFormat(type.value)) type.value = "pdf";
    for (const option of type.options) option.disabled = multiple && singlePageFormat(option.value);
    $("#output-size", form).textContent = exportSummary(slides, type.value, Number(scale.value));
    return { slides, type: type.value, scale: Number(scale.value), title: doc.title };
  }
  form.onchange = config;
  config();
  accept(modal, async () => {
    const spec = config();
    const active = () => modal.open && form.isConnected && state.doc === doc;
    for (const el of form.elements) el.disabled = true;
    $("#output-size", form).textContent = "正在导出…";
    try {
      await renderDesign(spec, active);
    } finally {
      if (active()) {
        for (const el of form.elements) el.disabled = false;
        config();
      }
    }
  });
}

// Work on the visible, unrotated image. Region edits composite only the selected pixels.
export async function regionEditor(state, node, edit, direct) {
  const source = { ...node, x: 0, y: 0, opacity: 1, angle: 0, flipX: false, flipY: false };
  const image = await raster([source], { scale: Math.min(1, 4096 / Math.max(node.w, node.h)) });
  if (!state.doc?.nodes.includes(node)) return;
  const modal = dialog(
    edit ? "局部修改" : "裁剪",
    (edit ? "<p>在图上拖出矩形，可重复框选。新图只替换选区内的像素，保留原图。</p>" : "") +
      '<div class="region"><div class="crop-area"><div class="crop-box"></div></div></div>' +
      (edit
        ? '<input class="full-input" maxlength="3200" placeholder="描述选区内要修改的内容" aria-label="局部修改描述">'
        : cropControls()),
    edit
      ? complete("准备生成", "WandSparkles")
      : '<button class="secondary" data-cancel-crop>取消</button><button class="primary" data-act="confirm" aria-label="应用裁剪">完成</button>',
  );
  const getBox = mountCrop(modal, image, node, edit);
  accept(modal, async () => {
    const box = getBox();
    if (!state.doc?.nodes.includes(node)) throw Error("图层已更新，请重新选择。");
    if (box.w * node.w < 1 || box.h * node.h < 1) throw Error("请选大一些的区域。");
    if (edit) {
      const prompt = $("input", modal).value.trim();
      if (!prompt) throw Error("请先描述要修改的内容。");
      const original = document.querySelector('[data-node="' + node.id + '"] img');
      const ref =
        !node.crop && original?.naturalWidth === image.width && original?.naturalHeight === image.height
          ? node.asset
          : await upload(await toBlob(image));
      const label = [box.x, box.y, box.w, box.h].map((v) => Math.round(v * 100) + "%").join("、");
      direct({
        kind: "image",
        refs: [ref],
        patch: box,
        prompt:
          "保持参考图完整构图和比例，只修改矩形区域（左、上、宽、高分别为 " + label + "）内的内容。" + prompt,
      });
    } else {
      const dx = (box.x + box.w / 2 - 0.5) * node.w * (node.flipX ? -1 : 1);
      const dy = (box.y + box.h / 2 - 0.5) * node.h * (node.flipY ? -1 : 1);
      const angle = ((node.angle || 0) * Math.PI) / 180;
      const w = node.w * box.w,
        h = node.h * box.h;
      state.canvas.mutate(() =>
        Object.assign(node, {
          x: node.x + (node.w - w) / 2 + dx * Math.cos(angle) - dy * Math.sin(angle),
          y: node.y + (node.h - h) / 2 + dy * Math.cos(angle) + dx * Math.sin(angle),
          w,
          h,
          crop: regionToCrop(node, box),
        }),
      );
    }
  });
}
export function uncrop(canvas, n) {
  const [x, y, w, h] = n.crop;
  const W = Math.min(n.w / w, 32768),
    H = Math.min(n.h / h, 32768);
  const dx = (x + w / 2 - 0.5) * W * (n.flipX ? -1 : 1),
    dy = (y + h / 2 - 0.5) * H * (n.flipY ? -1 : 1);
  const a = ((n.angle || 0) * Math.PI) / 180;
  canvas.patch({
    x: n.x + (n.w - W) / 2 - dx * Math.cos(a) + dy * Math.sin(a),
    y: n.y + (n.h - H) / 2 - dy * Math.cos(a) - dx * Math.sin(a),
    w: W,
    h: H,
    crop: undefined,
  });
}
