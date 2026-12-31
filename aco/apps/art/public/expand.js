import { clamp } from "./common.js";

// Keep the model input free of the editor's handles, stroke and transparency grid.
export function setupExpand(ui, source) {
  const { field, preview } = ui;
  const ratio = field("ratio");
  const zoom = field("zoom"),
    left = field("x"),
    top = field("y");
  let drag = null,
    box;
  function render(edge = 720) {
    const [a, b] = ratio.value.split(":").map(Number);
    const target = edge === 720 ? preview : document.createElement("canvas");
    target.width = Math.max(1, Math.round(edge * Math.min(1, a / b)));
    target.height = Math.max(1, Math.round(edge * Math.min(1, b / a)));
    const s = (Math.min(target.width / source.width, target.height / source.height) * +zoom.value) / 100;
    const w = source.width * s,
      h = source.height * s;
    const x = ((target.width - w) * +left.value) / 100,
      y = ((target.height - h) * +top.value) / 100;
    const ctx = target.getContext("2d");
    ctx.drawImage(source, x, y, w, h);
    if (target !== preview) return target;
    box = { x, y, w, h };
    ctx.strokeStyle = "#386ef5";
    ctx.lineWidth = 2;
    ctx.strokeRect(x, y, w, h);
    ctx.fillStyle = "#fff";
    for (const u of [x, x + w])
      for (const v of [y, y + h]) {
        ctx.beginPath();
        ctx.roundRect(u - 7, v - 7, 14, 14, 3);
        ctx.fill();
        ctx.stroke();
      }
  }
  const point = (e) => {
    const r = preview.getBoundingClientRect();
    const s = Math.min(r.width / preview.width, r.height / preview.height);
    return {
      x: (e.clientX - r.left - r.width / 2) / s + preview.width / 2,
      y: (e.clientY - r.top - r.height / 2) / s + preview.height / 2,
    };
  };
  function corner(p) {
    for (const i of [0, 1])
      for (const j of [0, 1]) {
        if (Math.hypot(p.x - box.x - box.w * i, p.y - box.y - box.h * j) < 18) return { i, j };
      }
    return null;
  }
  function set(x, y, w, h) {
    if (preview.width - w > 1) left.value = Math.round((x / (preview.width - w)) * 100);
    if (preview.height - h > 1) top.value = Math.round((y / (preview.height - h)) * 100);
    ui.refresh();
    render();
  }
  preview.tabIndex = 0;
  preview.style.cursor = "move";
  preview.setAttribute("aria-label", "拖动原图或四角调整扩展范围，按方向键微调位置");
  preview.onpointerdown = (e) => {
    if (e.button !== 0 || drag) return;
    const p = point(e);
    drag = { id: e.pointerId, p, box, zoom: +zoom.value, handle: corner(p) };
    preview.setPointerCapture(e.pointerId);
  };
  preview.onpointermove = (e) => {
    const p = point(e);
    if (!drag) {
      const h = corner(p);
      preview.style.cursor = h ? (h.i === h.j ? "nwse-resize" : "nesw-resize") : "move";
      return;
    }
    if (e.pointerId !== drag.id) return;
    const { x, y, w, h } = drag.box;
    const dx = p.x - drag.p.x,
      dy = p.y - drag.p.y;
    if (!drag.handle) return set(x + dx, y + dy, w, h);
    const { i, j } = drag.handle;
    const scale = 1 + ((i ? dx : -dx) * w + (j ? dy : -dy) * h) / (w * w + h * h);
    const maxW = (i ? preview.width - x : x + w) / w,
      maxH = (j ? preview.height - y : y + h) / h;
    zoom.value = clamp(Math.round(Math.min(scale, maxW, maxH) * drag.zoom), 30, 100);
    const s = +zoom.value / drag.zoom;
    set(i ? x : x + w - w * s, j ? y : y + h - h * s, w * s, h * s);
  };
  preview.onlostpointercapture = () => {
    drag = null;
  };
  preview.onkeydown = (e) => {
    const d = { ArrowLeft: [-1, 0], ArrowUp: [0, -1], ArrowRight: [1, 0], ArrowDown: [0, 1] }[e.key];
    if (!d) return;
    e.preventDefault();
    const inc = e.shiftKey ? 10 : 1;
    left.value = +left.value + d[0] * inc;
    top.value = +top.value + d[1] * inc;
    ui.refresh();
    render();
  };
  ui.panel.oninput = () => render();
  ui.onClick("reset", () => {
    ratio.selectedIndex = 0;
    for (const input of [zoom, left, top]) input.value = input.defaultValue;
    ui.refresh();
    render();
  });
  render();
  return () => render(2160);
}
