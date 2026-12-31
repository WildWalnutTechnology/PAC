import { $, clamp, icon } from "./common.js";
import { besideLayer } from "./layerPanel.js";
import { cropList } from "./cropPresets.js";

const ratios = [
  "自由",
  "原始比例",
  "1:1",
  "4:3",
  "3:4",
  "16:9",
  "9:16",
  "3:2",
  "2:3",
  "4:5",
  "5:4",
  "21:9",
  "1.91:1",
  "2.35:1",
  "3:1",
  "4:1",
];
const center = (start, span, size) => clamp(start + (span - size) / 2, 0, 1 - size);
export function cropControls() {
  return (
    '<div class="crop-controls">' +
    '<div class="crop-size"><label>W<input aria-label="裁剪宽度" type="number" min="1" step="1" name="w"></label>' +
    '<button data-crop-lock aria-label="锁定比例" title="锁定比例" aria-pressed="false">' +
    icon("Link2", 15) +
    "</button>" +
    '<label>H<input aria-label="裁剪高度" type="number" min="1" step="1" name="h"></label></div>' +
    '<div class="crop-presets"><span>预设</span><select name="ratio" aria-label="裁剪比例">' +
    ratios.map((label, i) => '<option value="' + i + '">' + label + "</option>").join("") +
    '</select></div><div class="crop-channels" aria-label="裁剪预设"></div>' +
    '<button data-crop-grid aria-label="裁剪网格" title="裁剪网格" aria-pressed="true">' +
    icon("Grid2x2", 15) +
    "</button>" +
    '<button data-crop-reset aria-label="重置裁剪" title="重置裁剪">' +
    icon("RotateCcw", 15) +
    "</button></div>"
  );
}

function cropWorkspace(modal, controls, node) {
  modal.dataset.panel = "crop";
  const head = $(".dialog-head", modal),
    footer = $("footer", modal);
  const close = $('[data-act="close"]', head);
  head.insertBefore($("[data-crop-grid]", controls), close);
  head.insertBefore($("[data-crop-reset]", controls), close);
  controls.prepend(head);
  controls.append(footer);
  $("[data-cancel-crop]", footer).onclick = () => modal.close();
  $(".crop-area", modal).title = "拖动移动选区，拖动四角缩放，按住 Shift 重新框选。";
  besideLayer(modal, $(".region", modal), node);
}

export function mountCrop(modal, image, node, edit) {
  const area = $(".crop-area", modal),
    outline = $(".crop-box", area);
  const controls = $(".crop-controls", modal);
  area.prepend(image);
  const initial = () => ({ x: 0.15, y: 0.15, w: 0.7, h: 0.7 });
  let box = initial(),
    drag,
    ratio;
  const axes = ["w", "h"];
  const fields = controls && Object.fromEntries(axes.map((k) => [k, $('[name="' + k + '"]', controls)]));
  const point = (e) => {
    const rect = image.getBoundingClientRect();
    return {
      x: clamp((e.clientX - rect.left) / rect.width, 0, 1),
      y: clamp((e.clientY - rect.top) / rect.height, 0, 1),
    };
  };
  const draw = () => {
    for (const [key, prop] of Object.entries({ x: "left", y: "top", w: "width", h: "height" })) {
      outline.style[prop] = box[key] * 100 + "%";
    }
    if (fields) for (const k of axes) fields[k].value = Math.max(1, Math.round(box[k] * node[k]));
  };
  const resize = (width, height) => {
    const limit = Math.min(1, 1 / width, 1 / height);
    const w = clamp(width * limit, 1 / node.w, 1),
      h = clamp(height * limit, 1 / node.h, 1);
    box = { x: center(box.x, box.w, w), y: center(box.y, box.h, h), w, h };
    draw();
  };
  const move = (x, y) => {
    box.x = clamp(x, 0, 1 - box.w);
    box.y = clamp(y, 0, 1 - box.h);
    draw();
  };
  if (controls) {
    outline.classList.add("resizable");
    outline.tabIndex = 0;
    outline.setAttribute("aria-label", "移动裁剪范围，方向键微调，按 Shift 加速");
    outline.innerHTML = ["nw", "ne", "sw", "se"]
      .map((corner) => '<i data-corner="' + corner + '"></i>')
      .join("");
    const select = $("select", controls);
    cropWorkspace(modal, controls, node);
    const lock = $("[data-crop-lock]", controls);
    const linked = () => {
      lock.setAttribute("aria-pressed", String(!!ratio));
      lock.title = ratio ? "解除比例锁定" : "锁定比例";
    };
    const resetSocial = cropList(controls, select, (value) => {
      select.value = String(ratios.indexOf(value));
      applyRatio();
    });
    const applyRatio = () => {
      const index = Number(select.value);
      const [a, b] = ratios[index].split(":").map(Number);
      ratio = index === 0 ? null : index === 1 ? 1 : (a * node.h) / (b * node.w);
      if (ratio) resize(ratio, 1);
      linked();
    };
    lock.onclick = () => {
      ratio = ratio ? null : box.w / box.h;
      select.value = "0";
      resetSocial();
      linked();
    };
    select.onchange = () => {
      resetSocial();
      applyRatio();
    };
    for (const k of axes) {
      const field = fields[k];
      field.max = Math.max(1, Math.floor(node[k]));
      field.onchange = () => {
        if (!field.value || !field.checkValidity()) {
          field.reportValidity();
          draw();
          return;
        }
        const value = field.valueAsNumber / node[k];
        if (k === "w") resize(value, ratio ? value / ratio : box.h);
        else resize(ratio ? value * ratio : box.w, value);
      };
      field.onkeydown = (e) => {
        if (e.key === "Enter" && !e.isComposing) {
          e.preventDefault();
          field.blur();
        }
      };
    }
    $("[data-crop-grid]", controls).onclick = (e) => {
      const off = outline.classList.toggle("no-grid");
      e.currentTarget.setAttribute("aria-pressed", String(!off));
    };
    $("[data-crop-reset]", controls).onclick = () => {
      ratio = null;
      select.value = "0";
      resetSocial();
      linked();
      box = { x: 0, y: 0, w: 1, h: 1 };
      draw();
    };
    outline.onkeydown = (e) => {
      const delta = e.shiftKey ? 10 : 1;
      if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) return;
      e.preventDefault();
      move(
        box.x + (delta * (e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0)) / node.w,
        box.y + (delta * (e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0)) / node.h,
      );
    };
  }
  area.onpointerdown = (e) => {
    if (e.button !== 0 || drag) return;
    const start = point(e),
      corner = e.target.dataset.corner;
    if (corner) {
      start.x = box.x + (corner.endsWith("w") ? box.w : 0);
      start.y = box.y + (corner.startsWith("n") ? box.h : 0);
    }
    drag = { id: e.pointerId, start, before: { ...box }, move: !edit && e.target === outline && !e.shiftKey };
    area.setPointerCapture(e.pointerId);
  };
  area.onpointermove = (e) => {
    if (drag?.id !== e.pointerId) return;
    const p = point(e),
      { start, before } = drag;
    if (drag.move) return move(before.x + p.x - start.x, before.y + p.y - start.y);
    const dx = p.x - start.x,
      dy = p.y - start.y;
    let w = Math.abs(dx),
      h = Math.abs(dy);
    if (ratio) {
      const availableW = dx < 0 ? start.x : 1 - start.x;
      const availableH = dy < 0 ? start.y : 1 - start.y;
      w = Math.min(Math.max(w, h * ratio), availableW, availableH * ratio);
      h = w / ratio;
    }
    if (w * node.w < 1 || h * node.h < 1) return;
    box = { x: dx < 0 ? start.x - w : start.x, y: dy < 0 ? start.y - h : start.y, w, h };
    draw();
  };
  area.onpointerup = area.onpointercancel = (e) => {
    if (e.pointerId !== drag?.id) return;
    if (e.type === "pointercancel") box = drag.before;
    drag = null;
    draw();
  };
  draw();
  return () => ({ ...box });
}
