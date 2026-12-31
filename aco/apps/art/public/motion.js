import { ink } from "./deliverables.js";
import { clamp } from "./common.js";

// All motion is authored locally. The renderer consumes validated timings and
// design values, never code from an agent. The studio camera is orthographic.
const ease = (t) => (1 - Math.cos(Math.PI * clamp(t, 0, 1))) / 2;
const tau = Math.PI * 2;
function gradient(c, x, y, w, h, colors) {
  const grad = c.createLinearGradient(x, y, x + w, y + h);
  colors.forEach((v, i) => grad.addColorStop(i / (colors.length - 1), v));
  return grad;
}
function round(c, x, y, w, h, r, fill) {
  c.beginPath();
  c.roundRect(x, y, w, h, r);
  c.fillStyle = fill;
  c.fill();
}
function label(c, text, size, x, y, color, width, weight = 650, align = "center") {
  c.fillStyle = color;
  c.textAlign = align;
  c.textBaseline = "middle";
  c.font = weight + " " + size + "px system-ui, sans-serif";
  c.fillText(text, x, y, width);
}
function camera(yaw, pitch) {
  const a = Math.cos(yaw),
    b = Math.sin(yaw),
    d = Math.cos(pitch),
    e = Math.sin(pitch);
  return (x, y, z) => [a * x + b * z, d * y + e * (a * z - b * x)];
}
function extrude(c, project, x, y, w, h, r, near, far, color) {
  // Draw the curved side wall as parallel depth contours. The projected face
  // basis also positions the print and the dial on the exact same plane.
  const [u, v] = project(1, 0, 0),
    [s, t] = project(0, 1, 0);
  const layers = 1 + Math.ceil(Math.abs(near - far) * 1.22);
  for (let i = 0; i <= layers; i++) {
    const z = far + ((near - far) * i) / layers;
    const [cx, cy] = project(x, y, z);
    c.save();
    c.transform(u, v, s, t, cx, cy);
    round(c, -w / 2, -h / 2, w, h, r, color);
    if (i === layers) {
      round(
        c,
        -w / 2,
        -h / 2,
        w,
        h,
        r,
        gradient(c, -w / 2, -h / 2, w, h, ["#ffffff4a", "#ffffff0a", "#00000021"]),
      );
      c.strokeStyle = "#ffffff4d";
      c.lineWidth = 1.8;
      c.stroke();
    } else {
      const edge = i / layers;
      round(c, -w / 2, -h / 2, w, h, r, gradient(c, 0, -h / 2, 0, h, ["#ffffff6b", "#0002", "#0006"]));
      if (edge < 0.06 || Math.abs(edge - 0.68) < 0.014) round(c, -w / 2, -h / 2, w, h, r, "#16161b48");
    }
    c.restore();
  }
  const [cx, cy] = project(x, y, near);
  return [u, v, s, t, cx, cy];
}
function product(c, design, angle, spin) {
  const { form, surface, accent } = design;
  const project = camera(angle, -0.12 * Math.sin(angle * 2));
  const front = ink(surface);
  if (form === "sphere") {
    const grad = c.createRadialGradient(-68, -85, 5, 0, 0, 187);
    grad.addColorStop(0, "#fff");
    grad.addColorStop(0.28, surface);
    grad.addColorStop(0.74, accent);
    grad.addColorStop(1, "#070911");
    round(c, -185, -185, 370, 370, 185, grad);
    label(c, design.detail, 44, Math.sin(angle) * 84, 0, front, 200);
    return;
  }
  if (form === "bottle" || form === "cylinder") {
    const w = form === "cylinder" ? 264 : 237;
    const top = form === "cylinder" ? -193 : -129;
    const body = gradient(c, -w / 2, 0, w, 0, [
      "#161622aa",
      "#33333322",
      "#ffffff80",
      "#ffffff11",
      "#00000025",
      "#00000088",
    ]);
    round(c, -w / 2, top, w, 193 - top, 40, surface);
    round(c, -w / 2, top, w, 193 - top, 40, body);
    if (form === "bottle") {
      round(c, -44, -188, 88, 65, 8, accent);
      round(c, -58, -223, 116, 74, 13, surface);
      round(c, -58, -223, 116, 74, 13, gradient(c, -58, 0, 116, 0, ["#14151b70", "#fff9", "#10131c99"]));
    }
    c.save();
    c.translate(Math.sin(angle) * w * 0.36, 0);
    c.scale(Math.cos(angle), 1);
    label(c, design.title, 34, 0, 18, front, w * 0.8);
    label(c, design.detail, 17, 0, 64, front, w * 0.7, 500);
    c.restore();
    return;
  }
  const panel = form === "panel";
  const w = panel ? 214 : 360,
    h = panel ? 426 : 344;
  const plane = extrude(c, project, 0, 0, w, h, 45, 0, panel ? -18 : -96, surface);
  c.save();
  c.transform(...plane);
  if (panel) {
    round(c, -82, -172, 164, 290, 14, accent + "22");
    round(c, -36, -200, 72, 12, 6, front);
    label(c, design.detail, 28, 0, -104, front, 154);
    for (let i = 0; i < 3; i++) round(c, -59, -49 + i * 42, 116 - i * 12, 10, 5, front + "6a");
    round(c, -77, 135, 154, 47, 24, accent);
    label(c, design.title, 18, 0, 158, ink(accent), 130);
  } else {
    label(c, design.detail, 86, 0, 46, front, 286);
    for (let i = 0; i < 5; i++) round(c, -138 + i * 9, 123, 4, 4, 2, front + "80");
    const g = c.createRadialGradient(83, -75, 18, 83, -75, 69);
    g.addColorStop(0, "#0005");
    g.addColorStop(1, "#0000");
    round(c, 13, -144, 139, 139, 68, g);
  }
  c.restore();
  if (panel) return;
  const dial = extrude(c, project, 90, -87, 96, 96, 48, 31, 1, accent);
  c.save();
  c.transform(...dial);
  c.rotate(spin);
  for (let n = 0; n < 60; n++) {
    c.rotate(tau / 60);
    round(c, -0.6, -46, 1.2, 3, 1, "#16161b38");
  }
  round(c, -2, -41, 4, 13, 2, "#fff");
  c.restore();
}
function studio(c, w, h, p, design) {
  const scale = Math.min(w / 850, h / 680);
  const focus = ease((p - 0.24) / 0.16) - ease((p - 0.57) / 0.16);
  const end = ease((p - 0.58) / 0.23);
  const angle = (-0.58 + 0.33 * p) * (1 - end);
  const light = c.createRadialGradient(w * 0.42, h * 0.27, 20, w * 0.5, h * 0.48, w * 0.75);
  light.addColorStop(0, "#ffffff29");
  light.addColorStop(1, "#0005");
  c.fillStyle = light;
  c.fillRect(0, 0, w, h);
  c.save();
  c.translate(w * 0.5, h * 0.49 - 42 * scale * end);
  const lens = scale * (0.95 + 0.1 * ease(p / 0.3) + 1.7 * focus);
  c.scale(lens, lens);
  c.translate(-67 * focus, 77 * focus);
  c.save();
  c.translate(-25, design.form === "box" ? 190 : 218);
  c.scale(1, 0.116);
  const shadow = c.createRadialGradient(0, 0, 4, 0, 0, 255);
  shadow.addColorStop(0, "#000b");
  shadow.addColorStop(1, "#0000");
  c.fillStyle = shadow;
  c.fillRect(-260, -260, 520, 520);
  c.restore();
  product(c, design, angle, ease((p - 0.4) / 0.16) * 0.8 - 0.4);
  c.restore();
  c.globalAlpha = end;
  label(c, design.title, 48 * scale, w / 2, h * 0.86, ink(design.background), w * 0.76, 740);
  c.globalAlpha = 1;
}

function asset(c, img, cx, cy, w, h) {
  const k = Math.min(w / img.naturalWidth, h / img.naturalHeight);
  const dw = img.naturalWidth * k,
    dh = img.naturalHeight * k;
  c.drawImage(img, cx - dw / 2, cy - dh / 2, dw, dh);
}
// Distribute a fixed sample on the sphere so scrubbing and repeated exports
// reproduce the same frame. Perspective scales the dots on the near side.
function particles(c, w, h, design, t, pointer) {
  const unit = Math.min(w, h),
    fg = ink(design.background);
  const cy = h * (h > w ? 0.36 : 0.5),
    cx = w * (h > w ? 0.5 : 0.72);
  const spread = unit * 0.34;
  const yaw = t * 0.4 + (pointer?.x ?? 0) * Math.PI;
  const pitch = (pointer?.y ?? 0) * 1.3;
  const sin = Math.sin(pitch),
    cos = Math.cos(pitch);
  for (let i = 0; i < 760; i++) {
    const v = (i + 0.5) / 380 - 1;
    const radius = Math.sqrt(1 - v * v);
    const theta = i * 2.39996323 + yaw;
    const x = Math.cos(theta) * radius,
      z = Math.sin(theta) * radius;
    const depth = z * cos - v * sin,
      y = v * cos + z * sin;
    const size = 2.9 / (3.5 - depth);
    c.globalAlpha = 0.23 + 0.77 * (1 + depth) * 0.5;
    c.fillStyle = i % 6 ? design.accent : fg;
    c.beginPath();
    c.arc(cx + x * spread * size, cy + y * spread * size, unit * 0.0026 * size, 0, tau);
    c.fill();
  }
  c.globalAlpha = 1;
  const left = w * 0.07,
    max = w * (w < h ? 0.87 : 0.43),
    base = h * (h > w ? 0.78 : 0.5);
  label(c, design.title, unit * 0.114, left, base, fg, max, 750, "left");
  label(c, design.detail, unit * 0.036, left, base + unit * 0.105, fg, max, 480, "left");
}

export function drawMotion(canvas, design, shots, assets, recipe, seconds, pointer) {
  const c = canvas.getContext("2d");
  const w = canvas.width,
    h = canvas.height;
  const duration = shots.at(-1).end;
  const idx = shots.findIndex((s) => seconds < s.end);
  const i = idx < 0 ? shots.length - 1 : idx;
  const s = shots[i],
    t = clamp((seconds - s.start) / (s.end - s.start), 0, 1);
  const fg = ink(design.background);
  c.save();
  c.fillStyle = design.background;
  c.fillRect(0, 0, w, h);
  if (recipe === "particle-hero") particles(c, w, h, design, seconds, pointer);
  else if ((recipe === "product-3d" || recipe === "ui-motion") && !assets.length)
    studio(c, w, h, seconds / duration, design);
  else if (recipe === "logo-cuts" && assets.length) {
    c.fillStyle = [design.surface, design.accent, design.background][i % 3];
    c.fillRect(0, 0, w, h);
    const r = ease(t / 0.55);
    c.beginPath();
    c.arc(w * 0.5, h * 0.5, Math.sqrt(w * w + h * h) * r * 0.5, 0, tau);
    c.fillStyle = [design.background, design.surface, design.accent][i % 3];
    c.fill();
    asset(c, assets[0], w * 0.5, h * 0.5, w * 0.52, h * 0.55);
  } else {
    const portrait = h > w;
    const unit = Math.min(w, h);
    const enter = ease(t / 0.3);
    const color = [design.surface, design.accent, design.background][i % 3];
    const lead = s.subtitle || s.description.split(/[。；，,.]/)[0].slice(0, 30);
    const accent = design.accent;
    if (recipe === "report-motion") {
      c.fillStyle = accent;
      c.fillRect(0, 0, w * ease(seconds / duration), 8);
      const values = shots.map((shot) =>
        Number((shot.subtitle || shot.description).match(/\d+(?:\.\d+)?(?=\s*%)/)?.[0]),
      );
      if (values.every((n) => Number.isFinite(n) && n <= 100)) {
        const height = (h * 0.46) / values.length;
        values.forEach((v, k) => {
          round(
            c,
            w * 0.1,
            h * 0.22 + height * k,
            ((w * 0.58 * v) / 100) * ease(t / 0.55),
            height * 0.6,
            7,
            accent,
          );
          label(
            c,
            v + "%",
            height * 0.44,
            w * 0.77,
            h * 0.22 + height * (k + 0.3),
            fg,
            w * 0.14,
            600,
            "left",
          );
        });
      } else if (!assets.length) label(c, lead, unit * 0.125, w * 0.5, h * 0.44, fg, w * 0.84);
    }
    if (assets.length) {
      const pic = assets[i % assets.length];
      c.save();
      const area =
        portrait || recipe === "report-motion"
          ? [w * 0.5, h * 0.39, w * 0.84, h * 0.54]
          : [w * 0.693, h * 0.5, w * 0.5, h * 0.77];
      c.beginPath();
      c.rect(area[0] - area[2] / 2, area[1] - area[3] / 2, area[2] * enter, area[3]);
      c.clip();
      asset(c, pic, ...area);
      c.restore();
    } else if (recipe !== "report-motion") {
      c.save();
      c.translate(portrait ? w * 0.48 : w * 0.72, h * 0.405);
      c.rotate(-0.36 + ease(t) * 0.62);
      for (let k = 0; k < 5; k++) {
        const l = unit * (0.24 - k * 0.04);
        c.rotate(0.12 + t * 0.09);
        round(c, -l, -l, l * 2, l * 2, l * 0.38, [accent, design.background, color, design.surface][k % 4]);
      }
      c.restore();
    }
    const tx = portrait ? w * 0.08 : w * 0.065;
    const ty = portrait ? h * 0.752 : recipe === "report-motion" ? h * 0.75 : h * 0.45;
    const width = portrait ? w * 0.83 : recipe === "report-motion" ? w * 0.8 : w * 0.361;
    c.globalAlpha = enter;
    label(c, design.title, unit * 0.075, tx, ty + unit * 0.026 * (1 - enter), fg, width, 750, "left");
    label(c, lead, unit * 0.039, tx, ty + unit * 0.102, fg, width, 500, "left");
    c.fillStyle = accent;
    c.fillRect(tx, ty + unit * 0.171, width * ease(t) * 0.37, 4);
  }
  c.restore();
}
