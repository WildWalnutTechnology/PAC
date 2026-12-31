import { clamp, $$ } from "./common.js";

// The orbit is an orientation diagram, not a generated view of the subject.
// Project world points into a slightly elevated, orthographic viewport.
const rad = Math.PI / 180;
function project(yaw, pitch, radius = 268) {
  const side = Math.cos(pitch * rad) * radius;
  const z = Math.cos(yaw * rad) * side;
  return {
    x: 360 + Math.sin(yaw * rad) * side,
    y: 261 + z * 0.36 - Math.sin(pitch * rad) * radius * 0.76,
    z,
  };
}
const wrap = (x) => (Math.abs(x) <= 180 ? x : ((((x + 180) % 360) + 360) % 360) - 180);

export function angleControls(slider, combo, control) {
  return (
    '<div class="image-tool-pair angle-mode">' +
    control("subject", "主体", "Box") +
    control("camera", "相机", "Camera") +
    "</div>" +
    slider("yaw", "水平旋转", 45, -180, 180, "°") +
    slider("pitch", "俯仰角度", 0, -90, 90, "°") +
    slider("scale", "缩放", 100, 50, 200, "%") +
    combo("distance", "景别", [
      ["保持原景别", "原景别"],
      ["特写", "特写"],
      ["近景", "近景"],
      ["中景", "中景"],
      ["远景", "远景"],
    ]) +
    '<div class="pose-presets">' +
    [
      ["正面", 0, 0],
      ["侧面", 90, 0],
      ["背面", 180, 0],
      ["俯视", 0, 90],
      ["仰视", 0, -90],
      ["斜上方", 45, 45],
    ]
      .map(
        ([label, yaw, pitch]) =>
          '<button type="button" data-yaw="' + yaw + '" data-pitch="' + pitch + '">' + label + "</button>",
      )
      .join("") +
    "</div>"
  );
}

export function setupOrbit(ui, source) {
  const { preview, field, action, panel } = ui;
  const ctx = preview.getContext("2d");
  preview.width = 1440;
  preview.height = 1080;
  preview.className = "orbit-control";
  preview.tabIndex = 0;
  preview.setAttribute("role", "group");
  preview.setAttribute("aria-label", "多角度示意图。拖动或按方向键旋转，滚轮缩放。");
  const css = getComputedStyle(ui.stage);
  const theme = (key) => css.getPropertyValue("--" + key).trim();
  const ink = theme("ink"),
    accent = theme("accent"),
    bg = theme("soft"),
    card = theme("panel"),
    muted = theme("muted");
  let mode = "camera",
    drag = null;
  const values = () => ["yaw", "pitch", "scale"].map((key) => +field(key).value);
  const saved = new Map();
  function path(points, color, weight = 1, dashed = false) {
    ctx.beginPath();
    for (const { x, y } of points) ctx.lineTo(x, y);
    ctx.strokeStyle = color;
    ctx.lineWidth = weight;
    ctx.setLineDash(dashed ? [5, 6] : []);
    ctx.stroke();
    ctx.setLineDash([]);
  }
  function dot(p, r, color) {
    ctx.beginPath();
    ctx.arc(p.x, p.y, r, 0, 2 * Math.PI);
    ctx.fillStyle = color;
    ctx.fill();
  }
  const arc = (start, end, fn) => Array.from({ length: 97 }, (_, i) => fn(start + ((end - start) * i) / 96));
  function draw() {
    const [yaw, pitch, scale] = values();
    const camera = mode === "camera";
    action("camera").setAttribute("aria-pressed", String(camera));
    action("subject").setAttribute("aria-pressed", String(!camera));
    for (const button of $$("[data-yaw]", panel)) {
      button.setAttribute(
        "aria-pressed",
        String(yaw === +button.dataset.yaw && pitch === +button.dataset.pitch),
      );
    }
    ctx.setTransform(2, 0, 0, 2, 0, 0);
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, 720, 540);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = muted;
    ctx.font = "15px -apple-system,sans-serif";
    ctx.fillText((camera ? "相机位置" : "主体朝向") + "示意 · 拖动旋转，滚轮缩放", 360, 26);
    // Horizontal track, meridian and an isometric floor establish depth.
    ctx.save();
    ctx.globalAlpha = 0.24;
    for (let i = -5; i <= 5; i++) {
      path(
        [
          { x: 360 + 38 * i - 114, y: 309 - 11 * i - 56 },
          { x: 360 + 38 * i + 114, y: 309 - 11 * i + 56 },
        ],
        muted,
        0.9,
      );
      path(
        [
          { x: 360 + 23 * i - 190, y: 309 + 11 * i + 55 },
          { x: 360 + 23 * i + 190, y: 309 + 11 * i - 55 },
        ],
        muted,
        0.9,
      );
    }
    ctx.restore();
    const ring = arc(-180, 180, (a) => project(a, 0));
    path(ring, muted, 1.4, true);
    path(
      arc(-90, 90, (a) => project(yaw, a)),
      accent,
      1.4,
      true,
    );
    for (let a = -180; a < 180; a += 45) dot(project(a, 0), 3.5, muted);
    const pos = project(yaw, pitch);
    const origin = project(0, 0, 0);
    const framed = clamp((camera ? 1 : 0.92) * Math.sqrt(scale / 100), 0.72, 1.26);
    const s = framed * Math.min(238 / source.width, 168 / source.height);
    const w = source.width * s,
      h = source.height * s;
    function pointer() {
      path([origin, pos], accent, 2, true);
      dot(pos, 23, card);
      dot(pos, 20, accent);
      const x = pos.x,
        y = pos.y;
      ctx.fillStyle = card;
      ctx.strokeStyle = card;
      ctx.lineWidth = 2;
      if (camera) {
        ctx.beginPath();
        ctx.roundRect(x - 11, y - 6, 15, 12, 3);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(x + 5, y - 3);
        ctx.lineTo(x + 11, y - 7);
        ctx.lineTo(x + 11, y + 7);
        ctx.lineTo(x + 5, y + 3);
        ctx.fill();
      } else {
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(Math.atan2(origin.x - x, y - origin.y) + Math.PI);
        ctx.beginPath();
        ctx.moveTo(0, -12);
        ctx.lineTo(-9, 9);
        ctx.lineTo(0, 5);
        ctx.lineTo(9, 9);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }
    }
    if (pos.z < 0) pointer();
    ctx.save();
    ctx.shadowColor = "rgba(0,0,0,.18)";
    ctx.shadowBlur = 36;
    ctx.shadowOffsetY = 9;
    ctx.fillStyle = card;
    ctx.beginPath();
    ctx.roundRect(360 - w / 2 - 4, 261 - h / 2 - 4, w + 8, h + 8, 12);
    ctx.fill();
    ctx.shadowColor = "transparent";
    ctx.beginPath();
    ctx.roundRect(360 - w / 2, 261 - h / 2, w, h, 9);
    ctx.clip();
    ctx.drawImage(source, 360 - w / 2, 261 - h / 2, w, h);
    ctx.restore();
    path(
      arc(0, yaw, (a) => project(a, 0)),
      accent,
      2.5,
    );
    path(
      arc(0, pitch, (a) => project(yaw, a)),
      accent,
      2.5,
    );
    if (pos.z >= 0) pointer();
    ctx.fillStyle = ink;
    ctx.font = "500 17px -apple-system,sans-serif";
    ctx.fillText("旋转 " + yaw + "°     俯仰 " + pitch + "°     缩放 " + scale + "%", 360, 513);
  }
  function update(yaw, pitch, scale) {
    field("yaw").value = Math.round(wrap(yaw));
    field("pitch").value = Math.round(pitch);
    field("scale").value = Math.round(scale);
    ui.refresh();
    draw();
  }
  for (const key of ["subject", "camera"])
    ui.onClick(key, () => {
      saved.set(mode, [...values(), field("distance").selectedIndex]);
      mode = key;
      const [yaw, pitch, scale, d] = saved.get(mode) ?? [45, 0, 100, 0];
      field("distance").selectedIndex = d;
      update(yaw, pitch, scale);
    });
  for (const button of $$("[data-yaw]", panel))
    button.onclick = () => update(+button.dataset.yaw, +button.dataset.pitch, values()[2]);
  preview.onpointerdown = (e) => {
    if (e.button !== 0 || drag) return;
    preview.setPointerCapture(e.pointerId);
    drag = { x: e.clientX, y: e.clientY, id: e.pointerId, values: values() };
  };
  preview.onpointermove = (e) => {
    if (drag?.id !== e.pointerId) return;
    const [yaw, pitch, scale] = drag.values;
    const rate = 360 / preview.getBoundingClientRect().width;
    update(yaw + (e.clientX - drag.x) * rate, pitch + (drag.y - e.clientY) * rate, scale);
  };
  preview.onlostpointercapture = () => {
    drag = null;
  };
  preview.onwheel = (e) => {
    if (e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    const [yaw, pitch, scale] = values();
    update(yaw, pitch, scale - 5 * Math.sign(e.deltaY));
  };
  preview.onkeydown = (e) => {
    if (e.altKey || e.metaKey || e.ctrlKey) return;
    const [yaw, pitch, scale] = values();
    const step = e.shiftKey ? 1 : 15;
    const change = {
      ArrowRight: [step, 0, 0],
      ArrowLeft: [-step, 0, 0],
      ArrowUp: [0, step, 0],
      ArrowDown: [0, -step, 0],
      "+": [0, 0, 5],
      "-": [0, 0, -5],
    }[e.key];
    if (!change) return;
    e.preventDefault();
    update(yaw + change[0], pitch + change[1], scale + change[2]);
  };
  panel.addEventListener("input", draw);
  ui.onClick("reset", () => {
    saved.clear();
    field("distance").selectedIndex = 0;
    update(45, 0, 100);
  });
  draw();
  return () => {
    const [yaw, pitch, scale] = values();
    return (
      (mode === "camera"
        ? "从新的相机视角重新拍摄参考图中的主体。相机围绕主体水平旋转 "
        : "固定相机和场景，仅将主体水平旋转 ") +
      yaw +
      " 度，俯仰 " +
      pitch +
      " 度，主体在画面中的尺寸为原来的 " +
      scale +
      "%，" +
      field("distance").value +
      "。保持同一个主体、材质、光照和背景。"
    );
  };
}
