import {
  IDLE_TRICKS,
  COMPACT_IDLE_TRICKS,
  NEAR_TRICKS,
  SHAKE_TRICKS,
  pickTrick,
  isShake,
  idlePause,
} from "./activities.ts";
import { head } from "./engine.js";
import spiritArt from "./spiritArt.json" with { type: "json" };
const BR = 88; // 动作坐标系里的「身体」半径
const BS = 0.7; // 动作坐标 → 头像坐标的缩放
const BCX = 100,
  BCY = 102; // 头像里的中心
const TOP_LIFT = -16; // 头顶上方的道具再往上挪，避开头发
const SW = 5 / BS; // 道具线宽 = 头像的 5px
const VW = 3.6 / BS; // 藤和叶子的线宽
const PAPER = "#fff";
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const easeOut = (t) => 1 - (1 - clamp(t)) ** 3;
const easeOutBack = (x) => {
  const t = clamp(x) - 1;
  return 1 + 2.70158 * t ** 3 + 1.70158 * t ** 2;
};
const f1 = (n) => n.toFixed(1);
const f2 = (n) => n.toFixed(2);

/* 一笔线稿：p = 画出来的进度（描边生长），fill 时内部填白 */
const Ln = (d, p, { fill = false, w = SW } = {}) =>
  `<path d="${d}" pathLength="1" stroke-dasharray="1 1" stroke-dashoffset="${f1(1 - p)}" fill="${fill ? PAPER : "none"}"${fill ? ` fill-opacity="${f1(clamp(p * 1.6))}"` : ""} stroke="#141414" stroke-width="${f1(w)}" stroke-linecap="round" stroke-linejoin="round"/>`;

const COIL = (() => {
  const n = 80,
    turns = 2.6,
    pts = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n,
      th = t * turns * Math.PI * 2;
    pts.push(
      `${f1((20 - 10 * t) * Math.cos(th) + 4 * t)} ${f1(-22 + 40 * t + (7 - 2 * t) * Math.sin(th))}`,
    );
  }
  return "M " + pts.join(" L ");
})();
const dotPath = (x, y, r = 18) => `M ${x} ${y - r} A ${r} ${r} 0 1 1 ${x - 0.01} ${y - r} Z`;
function setAttr(element, name, value) {
  if (element.getAttribute(name) !== value) element.setAttribute(name, value);
}
function sparkle(x, y, s, p, star) {
  const transform = `translate(${x} ${y}) scale(${f1(s)})`;
  const w = (SW * 0.75) / s;
  if (star) {
    setAttr(star, "transform", transform);
    setAttr(star.firstElementChild, "stroke-width", f1(w));
    setAttr(star.firstElementChild, "stroke-dashoffset", f1(1 - p));
    return;
  }
  return `<g class="portrait-effect" transform="${transform}">${Ln("M 0 -10 Q 1.5 -1.5 10 0 Q 1.5 1.5 0 10 Q -1.5 1.5 -10 0 Q -1.5 -1.5 0 -10 Z", p, { w })}</g>`;
}

const rays = [
  [-48, -32],
  [-62, 9],
  [-29, -56],
  [43, -44],
  [59, 14],
  [21, -56],
];
let nextFilterId = 0;

// Apply the texture to the silhouette only, keeping eyes and task props sharp.
function plushFilter(id) {
  return `<filter id="${id}" color-interpolation-filters="sRGB" x="-15%" y="-15%" width="130%" height="130%">
    <feTurbulence type="fractalNoise" baseFrequency=".48 .7" numOctaves="3" seed="8" result="fibers"/>
    <feDisplacementMap in="SourceGraphic" in2="fibers" scale="9" xChannelSelector="R" yChannelSelector="G" result="fuzz"/>
    <feColorMatrix in="fibers" type="saturate" values="0" result="gray"/>
    <feBlend in="fuzz" in2="gray" mode="soft-light" result="texture"/>
    <feComposite in="texture" in2="fuzz" operator="in" result="coat"/>
    <feGaussianBlur in="SourceAlpha" stdDeviation="9"/>
    <feOffset dx="3" dy="6"/>
    <feComposite in="coat" operator="out" result="rim"/>
    <feFlood flood-color="white" flood-opacity=".55"/>
    <feComposite in2="rim" operator="in"/>
    <feComposite in2="coat" operator="over"/>
  </filter>`;
}

// WebKit ignores CSS drop-shadow() on elements inside an SVG, so the shadow is an SVG filter.
function stickerFilter(id) {
  return `<filter id="${id}" color-interpolation-filters="sRGB" x="-20%" y="-20%" width="140%" height="140%">
    <feDropShadow dx="0" dy="2" stdDeviation="2" flood-color="#1b1b37" flood-opacity=".24"/>
  </filter>`;
}

const BURST_SECONDS = 1.03;
function spiritBurst(seconds, color) {
  if (seconds < 0 || seconds > BURST_SECONDS) return "";
  const colors = [color, "#ffb547", "#4fd6e8"];
  return rays
    .map(([x, y], i) => {
      const p = clamp((seconds - i * 0.038) / 0.83);
      const radius = 1.1 + easeOut(p) * 0.48;
      return `<path transform="translate(${f1(x * radius)} ${f1(y * radius)}) rotate(${f1(p * 90)})" opacity="${f2(Math.sin(p * Math.PI))}" fill="${colors[i % 3]}" d="M0 -8Q1 -1 7 0Q1 1 0 8Q-1 1 -7 0Q-1 -1 0 -8Z"/>`;
    })
    .join("");
}

const GROW = 24,
  VINE_START = 2,
  LEAF_GROWTH = 12,
  NODE_GAP = 32,
  TIP = [0, -BR - 24],
  STEM = 26;
const rnd = (n) => {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
};
const VDEFS = [
  {
    ctrl: [TIP, [-34, -118], [-68, -98], [-86, -60], [-84, -18], [-68, 14], [-46, 26], [-34, 12]],
    delay: 0.6,
  },
  { ctrl: [TIP, [24, -116], [52, -100], [66, -74], [62, -50], [46, -42]], delay: 1.3 },
  {
    ctrl: [
      [-68, -98],
      [-50, -78],
      [-24, -68],
      [2, -66],
      [22, -58],
      [28, -44],
    ],
    from: [0, 2],
  },
  {
    ctrl: [
      [56, -66],
      [74, -86],
      [96, -74],
      [106, -48],
      [100, -22],
      [86, -16],
    ],
    delay: 3,
    root: true,
  },
  {
    ctrl: [
      [12, -58],
      [16, -76],
      [32, -84],
      [48, -72],
      [52, -52],
      [42, -40],
    ],
    delay: 4.5,
    root: true,
  },
  {
    ctrl: [
      [-84, -26],
      [-102, -32],
      [-112, -12],
      [-104, 10],
      [-90, 12],
    ],
    delay: 6,
    root: true,
  },
  {
    ctrl: [
      [-84, -18],
      [-66, -34],
      [-52, -24],
      [-54, -4],
      [-66, 2],
    ],
    from: [0, 4],
  },
  {
    ctrl: [
      [-44, -76],
      [-58, -94],
      [-78, -90],
      [-76, -66],
      [-60, -60],
    ],
    delay: 7.5,
    root: true,
  },
  {
    ctrl: [
      [30, -83],
      [40, -106],
      [66, -112],
      [86, -96],
      [92, -74],
    ],
    delay: 8.5,
    root: true,
  },
  {
    ctrl: [
      [2, -66],
      [-8, -58],
      [-6, -46],
      [6, -46],
    ],
    from: [2, 3],
  },
  {
    ctrl: [
      [86, -10],
      [102, -2],
      [106, 18],
      [94, 28],
      [84, 20],
    ],
    delay: 10.5,
    root: true,
  },
  {
    ctrl: [
      [106, -48],
      [122, -52],
      [128, -32],
      [118, -24],
    ],
    from: [3, 3],
    root: true,
  },
];
function spline(c) {
  const out = [];
  for (let i = 0; i < c.length - 1; i++) {
    const p0 = c[Math.max(0, i - 1)],
      p1 = c[i],
      p2 = c[i + 1],
      p3 = c[Math.min(c.length - 1, i + 2)];
    for (let k = 0; k < 10; k++) {
      const u = k / 10,
        u2 = u * u,
        u3 = u2 * u;
      const f = (a, b, cc, d) =>
        0.5 *
        (2 * b +
          (-a + cc) * u +
          (2 * a - 5 * b + 4 * cc - d) * u2 +
          (-a + 3 * b - 3 * cc + d) * u3);
      out.push([f(p0[0], p1[0], p2[0], p3[0]), f(p0[1], p1[1], p2[1], p3[1])]);
    }
  }
  out.push(c[c.length - 1]);
  return out;
}
const arcTo = (pts, n) => {
  let l = 0;
  for (let i = 1; i <= n && i < pts.length; i++)
    l += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  return l;
};
const VINES = [];
VDEFS.forEach((d, i) => {
  const pts = spline(d.ctrl);
  const delay = d.from
    ? VINES[d.from[0]].delay + arcTo(VINES[d.from[0]].pts, d.from[1] * 10) / GROW
    : (d.delay ?? 0);
  VINES.push({ pts, delay, seed: i * 31, root: !!d.root });
});
// The last leaf can keep opening after the tip reaches the end of its path.
const fullyGrown = Math.max(
  ...VINES.map((v) => v.delay + (arcTo(v.pts, v.pts.length) + LEAF_GROWTH) / GROW),
);
const branches = VINES.filter((v) => !v.root);
const roots = VINES.filter((v) => v.root);
const leaf = (w = 8.5, h = 24) =>
  `<path d="M 0 0 C ${w} ${-h * 0.25} ${w * 0.8} ${-h * 0.75} 0 ${-h} C ${-w * 0.8} ${-h * 0.75} ${-w} ${-h * 0.25} 0 0 Z" fill="${PAPER}" stroke="#141414" stroke-width="${f1(VW)}" stroke-linejoin="round"/>`;
function vine(v, t) {
  const len = Math.max(0, t - v.delay) * GROW;
  if (len < VINE_START) return null;
  const shown = [v.pts[0]],
    nodes = [];
  let acc = 0,
    next = 14 + rnd(v.seed) * 10,
    n = 0,
    dir = 0;
  for (let i = 1; i < v.pts.length && acc < len; i++) {
    const [ax, ay] = v.pts[i - 1],
      [bx, by] = v.pts[i];
    const seg = Math.hypot(bx - ax, by - ay) || 1e-6;
    const k = Math.min(1, (len - acc) / seg);
    shown.push([ax + (bx - ax) * k, ay + (by - ay) * k]);
    dir = (Math.atan2(bx - ax, -(by - ay)) * 180) / Math.PI;
    while (next <= acc + seg * k) {
      const f = (next - acc) / seg;
      nodes.push({ p: [ax + (bx - ax) * f, ay + (by - ay) * f], dir, age: len - next, n });
      n++;
      next += NODE_GAP * (0.55 + rnd(v.seed + n * 3.1) * 0.6);
    }
    acc += seg;
  }
  const at = (p, a, s) =>
    `translate(${f1(p[0])} ${f1(p[1])}) rotate(${f1(a)}) scale(${s.toFixed(3)})`;
  const leaves = nodes.map(({ p, dir: d, age, n: k }) => {
    const r1 = rnd(v.seed + k * 7.7),
      r2 = rnd(v.seed + k * 5.3 + 1),
      side = (k + (v.seed % 2)) % 2 ? 1 : -1;
    return at(p, d + side * (38 + r2 * 34), easeOutBack(age / LEAF_GROWTH) * (0.75 + r1 * 0.45));
  });
  leaves.push(at(shown[shown.length - 1], dir, 0.6));
  return { path: "M " + shown.map((q) => f1(q[0]) + " " + f1(q[1])).join(" L "), leaves };
}

const drawLeaf = (transform) => `<g transform="${transform}">${leaf()}</g>`;
function drawVine(shape) {
  if (!shape) return "";
  return `<path class="portrait-effect" d="${shape.path}" fill="none" stroke="#141414" stroke-width="${f1(VW)}" stroke-linecap="round" stroke-linejoin="round"/>${shape.leaves.map(drawLeaf).join("")}`;
}

// Each vine is a path followed by its leaves. Growth only adds nodes, even
// when a paused portrait resumes several seconds later. Preserve paint order
// when a delayed branch appears before one that's already on screen.
function growVines(vines, t, previous, group, next, end) {
  const insert = (markup) => {
    if (next) next.insertAdjacentHTML("beforebegin", markup);
    else group.insertAdjacentHTML("beforeend", markup);
  };
  for (const v of vines) {
    const shape = vine(v, t);
    if (!shape) continue;
    if ((previous - v.delay) * GROW < VINE_START) {
      insert(drawVine(shape));
      continue;
    }
    setAttr(next, "d", shape.path);
    next = next.nextElementSibling;
    for (const transform of shape.leaves) {
      if (next === end || next.localName === "path") {
        insert(drawLeaf(transform));
      } else {
        setAttr(next, "transform", transform);
        next = next.nextElementSibling;
      }
    }
  }
}
function grass(t, p, front, previous) {
  const drift = Math.sin(t * 1.3) * 1.5,
    age = t,
    pop = easeOutBack(age / 0.4),
    sway = Math.sin(t * 2) * 5;
  const swing = `rotate(${f1(drift)} ${TIP[0]} ${TIP[1]})`;
  const tip = `translate(0 ${-BR + 2}) rotate(${f1(sway)}) scale(${pop.toFixed(3)})`;
  if (front) {
    const plant = front.firstElementChild;
    const canopy = plant.firstElementChild;
    const sprout = plant.lastElementChild;
    if (previous < fullyGrown) {
      growVines(branches, t, previous, canopy, canopy.firstElementChild, null);
      growVines(roots, t, previous, plant, canopy.nextElementSibling, sprout);
    }
    setAttr(canopy, "transform", swing);
    setAttr(sprout, "transform", tip);
    return;
  }
  const sprout =
    age > 0
      ? `<g transform="${tip}"><path class="portrait-effect" d="M 0 0 Q 3 -13 0 ${-STEM}" fill="none" stroke="#141414" stroke-width="${f1(VW)}" stroke-linecap="round"/><g transform="translate(0 ${1 - STEM}) rotate(-62)">${leaf(9, 20)}</g><g transform="translate(0 ${1 - STEM}) rotate(58)">${leaf(9, 20)}</g></g>`
      : "";
  return `<g opacity="${f1(clamp(p * 2))}"><g transform="${swing}">${branches.map((v) => drawVine(vine(v, t))).join("")}</g>${roots.map((v) => drawVine(vine(v, t))).join("")}${sprout}</g>`;
}

/* 每个状态的线稿：back 画在头后面，front 画在头前面；t = 进入状态后的秒数 */
// Build the artwork on entry and during transitions. Once the pose settles,
// front is the mounted group. Keep the artwork and move its parts in place.
const PROPS = {
  idle: () => ({}),
  thinking: (t, p, front, previous) => ({ front: grass(t, p, front, previous) }),
  running: (t, p, front) => {
    const k1 = Math.max(0, Math.sin(t * 13)) * 5,
      k2 = Math.max(0, Math.sin(t * 13 + Math.PI)) * 5;
    const left = dotPath(-68, 48 - k1),
      right = dotPath(68, 48 - k2);
    if (front) {
      const keys = front.firstElementChild.children;
      setAttr(keys[2], "d", left);
      setAttr(keys[3], "d", right);
      return;
    }
    return {
      front:
        `<g transform="translate(0 12)">` +
        Ln(
          "M -70 60 H 70 Q 76 60 77.5 66 L 86.5 105 Q 88 111 82 111 H -82 Q -88 111 -86.5 105 L -77.5 66 Q -76 60 -70 60 Z",
          p,
          { fill: true },
        ) +
        Ln("M -56 84 H 54 M -28 98 H 26", p, { w: SW * 0.85 }) +
        Ln(left, p, { fill: true }) +
        Ln(right, p, { fill: true }) +
        `</g>`,
    };
  },
  searching: (t, p, front) => {
    const sweep = Math.sin(t * 2.3) * 34;
    const lift = Math.cos(t * 4.6) * 5;
    const tilt = Math.sin(t * 2.3) * 14;
    const transform = `translate(${f1(sweep)} ${f1(42 + lift)}) rotate(${f1(tilt)})`;
    if (front) return setAttr(front.firstElementChild, "transform", transform);
    return {
      front:
        `<g transform="${transform}">` +
        Ln("M -22 0 A 22 22 0 1 0 22 0 A 22 22 0 1 0 -22 0 Z", p, { fill: true, w: SW * 0.95 }) +
        Ln("M -11 -7 Q -6 -13 3 -12", p, { w: SW * 0.65 }) +
        Ln("M 16 16 L 34 34", p, { w: SW * 1.15 }) +
        `</g>`,
    };
  },
  computerRunning: (t, p, front) => {
    const blink = Math.sin(t * 9) > 0 ? 1 : 0.2;
    const w1 = 36 + (Math.sin(t * 3.1) + 1) * 0.5 * 34;
    const w2 = 24 + (Math.cos(t * 2.7) + 1) * 0.5 * 42;
    const first = `M -64 74 H ${f1(-64 + w1)}`,
      second = `M -64 88 H ${f1(-64 + w2)}`,
      cursor = `M ${f1(-58 + w2)} 84 V 93`;
    if (front) {
      const screen = front.firstElementChild.children;
      setAttr(screen[3], "d", first);
      setAttr(screen[4], "d", second);
      setAttr(screen[5], "opacity", f1(blink));
      setAttr(screen[5].firstElementChild, "d", cursor);
      return;
    }
    return {
      front:
        `<g transform="translate(0 16)">` +
        Ln(
          "M -74 36 H 74 Q 82 36 82 44 V 102 Q 82 110 74 110 H -74 Q -82 110 -82 102 V 44 Q -82 36 -74 36 Z",
          p,
          { fill: true },
        ) +
        Ln("M -62 50 H -58 M -48 50 H -44 M -34 50 H -30", p, { w: SW * 0.9 }) +
        Ln("M -80 60 H 80", p, { w: SW * 0.7 }) +
        Ln(first, p, { w: SW * 0.85 }) +
        Ln(second, p, { w: SW * 0.85 }) +
        `<g opacity="${f1(blink)}">` +
        Ln(cursor, p, { w: SW * 1.05 }) +
        `</g></g>`,
    };
  },
  controllingComputer: (t, p, front) => {
    const o1 = 0.3 + 0.7 * Math.max(0, Math.sin(t * 4.5));
    const o2 = 0.3 + 0.7 * Math.max(0, Math.sin(t * 4.5 - 1.1));
    const cx = Math.sin(t * 2.2) * 32;
    const cy = 78 + Math.cos(t * 3.1) * 12;
    const transform = `translate(${f1(cx)} ${f1(cy)})`;
    if (front) {
      const screen = front.firstElementChild.children;
      setAttr(screen[1], "transform", transform);
      setAttr(screen[2], "opacity", f1(o1));
      setAttr(screen[3], "opacity", f1(o2));
      return;
    }
    return {
      front:
        `<g transform="translate(0 16)">` +
        Ln(
          "M -72 40 H 72 Q 80 40 80 48 V 102 Q 80 110 72 110 H -72 Q -80 110 -80 102 V 48 Q -80 40 -72 40 Z",
          p,
          { fill: true },
        ) +
        `<g transform="${transform}">` +
        Ln("M 0 0 L 0 18 L 6 13 L 13 15 Z", p, { fill: true, w: SW * 0.75 }) +
        `</g>` +
        `<g opacity="${f1(o1)}">` +
        Ln("M 66 26 Q 82 26 88 42", p, { w: SW * 0.85 }) +
        `</g><g opacity="${f1(o2)}">` +
        Ln("M 74 14 Q 96 16 102 40", p, { w: SW * 0.85 }) +
        `</g></g>`,
    };
  },
  needYou: (t, p, front) => {
    // 简化：只在右耳旁边两道小弧，轮流亮；左上贴着头发一个橙点
    const o1 = 0.35 + 0.65 * Math.max(0, Math.sin(t * 5)),
      o2 = 0.35 + 0.65 * Math.max(0, Math.sin(t * 5 - 1.2));
    const radius = f1(10 * (1 + 0.15 * Math.sin(t * 6)) * clamp(p * 2));
    if (front) {
      setAttr(front.children[0], "opacity", f1(o1));
      setAttr(front.children[1], "opacity", f1(o2));
      setAttr(front.children[2], "r", radius);
      return;
    }
    return {
      front:
        `<g opacity="${f1(o1)}">` +
        Ln("M 112 -24 Q 122 -8 112 8", p, { w: SW * 0.9 }) +
        `</g><g opacity="${f1(o2)}">` +
        Ln("M 126 -34 Q 142 -8 126 18", p, { w: SW * 0.9 }) +
        `</g>` +
        `<circle cx="-68" cy="-96" r="${radius}" fill="#FFB547"/>`,
    };
  },
  done: (t, p, front) => {
    // 简化：贴着头顶两颗闪光，一大一小轮流闪
    const tw = (k) => 1 + 0.3 * Math.max(0, Math.sin(t * 4 + k * 2.4));
    const right = sparkle(84, -104, tw(0) * 1.1, p, front?.firstElementChild);
    const left = sparkle(-80, -96, tw(1) * 0.75, p, front?.lastElementChild);
    if (!front) return { front: right + left };
  },
  error: (t, p, front) => {
    const transform = `translate(78 ${-118 + TOP_LIFT}) rotate(${f1(Math.sin(t * 5) * 8)})`;
    if (front) return setAttr(front.firstElementChild, "transform", transform);
    return {
      front: `<g class="portrait-effect" transform="${transform}">${Ln(COIL, p, { w: SW * 0.85 })}</g>`,
    };
  },
  offline: (t, p, front) => {
    const z = (o, x, s, node) => {
      const k = ((t + o) % 2.4) / 2.4;
      const opacity = f1(Math.sin(k * Math.PI) * clamp(p * 2));
      const transform = `translate(${f1(x + k * 10)} ${f1(-100 - k * 34 + TOP_LIFT)}) scale(${s})`;
      if (node) {
        setAttr(node, "opacity", opacity);
        setAttr(node, "transform", transform);
        return;
      }
      return `<g opacity="${opacity}" transform="${transform}">${Ln("M 0 0 H 14 L 0 16 H 14", 1, { w: (SW * 0.8) / s })}</g>`;
    };
    const small = z(0, 96, 0.8, front?.children[0]);
    const medium = z(0.8, 114, 1, front?.children[1]);
    const large = z(1.6, 132, 1.2, front?.children[2]);
    if (front) return;
    return {
      back:
        Ln("M -128 -70 Q 0 -60 128 -70 Q 120 0 128 72 Q 0 64 -128 72 Q -120 0 -128 -70 Z", p, {
          fill: true,
        }) +
        Ln(
          "M -128 -70 L -137 -75 M -128 -70 L -131 -79 M 128 -70 L 137 -75 M 128 -70 L 131 -79 M -128 72 L -137 77 M 128 72 L 137 77",
          p,
          { w: SW * 0.8 },
        ),
      front: small + medium + large,
    };
  },
};

const FACE = {
  thinking: "s_think",
  running: "s_run",
  searching: "s_think",
  computerRunning: "s_run",
  controllingComputer: "s_run",
  needYou: "s_need",
  done: "s_done",
  error: "s_err",
  offline: "s_off",
};
const GAZE = {
  idle: { gx: 0, gy: 0, top: 0, wander: 0.55 },
  thinking: { gx: 0.2, gy: -0.9, top: 0.28, wander: 0.12 },
  running: { gx: 0, gy: 0.85, top: 0.3, wander: 0.3 },
  searching: { gx: 0, gy: 0.35, top: 0.12, wander: 0.9 },
  computerRunning: { gx: 0.1, gy: 0.72, top: 0.24, wander: 0.45 },
  controllingComputer: { gx: 0.15, gy: 0.65, top: 0.2, wander: 0.65 },
  needYou: { gx: 0, gy: -0.1, top: 0, wander: 0.08 },
  done: { gx: 0, gy: -0.35, top: 0, wander: 0.1 },
  error: { gx: 0, gy: 0, top: 0, wander: 0 },
  offline: { gx: 0, gy: 0, top: 0, wander: 0 },
};
function notePath(x, y, s, double, note) {
  const transform = `translate(${f1(x)} ${f1(y)}) scale(${f2(s)})`;
  if (note) return setAttr(note, "transform", transform);
  return (
    `<g transform="${transform}">` +
    (double
      ? Ln("M -8 10 V -10 L 10 -14 V 6", 1, { w: SW * 0.72 }) +
        Ln(dotPath(-12, 11, 5), 1, { fill: true, w: SW * 0.65 }) +
        Ln(dotPath(6, 7, 5), 1, { fill: true, w: SW * 0.65 })
      : Ln("M 0 10 V -12 Q 10 -10 12 -2", 1, { w: SW * 0.72 }) +
        Ln(dotPath(-4, 11, 5.2), 1, { fill: true, w: SW * 0.65 })) +
    `</g>`
  );
}

/** Return markup for a new activity, or update the mounted artwork in place. */
function idleProp(kind, tp, dir, blend, front) {
  const env = Math.sin(tp * Math.PI) * blend;
  if (kind === "music") {
    const notes = [];
    const note = (offset, x0, y0, double) => {
      const k = (tp * 2.2 + offset) % 1;
      const op = Math.sin(k * Math.PI) * env;
      if (op <= 0.04) return;
      const x = x0 + Math.sin(k * Math.PI * 2) * 10;
      const y = y0 - k * 42;
      const sc = 0.72 + Math.sin(k * Math.PI) * 0.28;
      notes.push({ x, y, sc, double, op: f2(op) });
    };
    note(0, -86, -54, false);
    note(0.35, 88, -62, true);
    note(0.7, 72, -98, false);
    const beatPulse = Math.pow(Math.abs(Math.sin(tp * Math.PI * 8)), 3);
    const waveOp = f2((0.3 + 0.7 * beatPulse) * env);
    // Notes enter and leave independently. A double note has an extra path.
    if (
      front &&
      front.childElementCount === notes.length + 1 &&
      notes.every(
        ({ double }, i) =>
          front.children[i].firstElementChild.childElementCount === (double ? 3 : 2),
      )
    ) {
      for (const [i, { x, y, sc, double, op }] of notes.entries()) {
        const group = front.children[i];
        setAttr(group, "opacity", op);
        notePath(x, y, sc, double, group.firstElementChild);
      }
      setAttr(front.lastElementChild, "opacity", waveOp);
      return;
    }
    return (
      notes
        .map(({ x, y, sc, double, op }) => `<g opacity="${op}">${notePath(x, y, sc, double)}</g>`)
        .join("") +
      `<g opacity="${waveOp}">` +
      Ln("M -112 -18 Q -124 -2 -112 14", 1, { w: SW * 0.75 }) +
      Ln("M 112 -18 Q 124 -2 112 14", 1, { w: SW * 0.75 }) +
      `</g>`
    );
  }
  if (kind === "coffee") {
    // Cozy steaming mug rising up below the chin
    const p = clamp(env * 1.5);
    const lift = 18 * (1 - easeOut(clamp(tp * 4)));
    const steam = (ox, phase, group) => {
      const k = (tp * 2.5 + phase) % 1;
      const op = f2(Math.sin(k * Math.PI) * env * 0.85);
      const sy = 36 - k * 28;
      const sx = ox + Math.sin(k * Math.PI * 2) * 5;
      const d = `M ${f1(sx)} ${f1(sy + 14)} Q ${f1(sx - 6)} ${f1(sy + 7)} ${f1(sx)} ${f1(sy)}`;
      if (group) {
        setAttr(group, "opacity", op);
        setAttr(group.firstElementChild, "d", d);
        return;
      }
      return `<g opacity="${op}">${Ln(d, 1, { w: SW * 0.6 })}</g>`;
    };
    const transform = `translate(${f1(dir * 12)} ${f1(lift)})`;
    const opacity = f2(clamp(env * 1.6));
    if (front) {
      const mug = front.firstElementChild;
      setAttr(mug, "transform", transform);
      setAttr(mug, "opacity", opacity);
      setAttr(mug.children[0], "stroke-dashoffset", f1(1 - p));
      setAttr(mug.children[0], "fill-opacity", f1(clamp(p * 1.6)));
      setAttr(mug.children[1], "stroke-dashoffset", f1(1 - p));
      steam(-10, 0, mug.children[2]);
      steam(6, 0.45, mug.children[3]);
      return;
    }
    return (
      `<g transform="${transform}" opacity="${opacity}">` +
      Ln("M -28 54 H 28 V 96 Q 28 108 16 108 H -16 Q -28 108 -28 96 Z", p, { fill: true }) +
      Ln("M 28 64 H 40 Q 48 64 48 76 Q 48 88 40 88 H 28", p, { w: SW * 0.85 }) +
      steam(-10, 0) +
      steam(6, 0.45) +
      `</g>`
    );
  }
  if (kind === "daydream") {
    const b1 = clamp((tp - 0.08) / 0.18) * clamp((0.94 - tp) / 0.16) * blend;
    const b2 = clamp((tp - 0.18) / 0.18) * clamp((0.9 - tp) / 0.16) * blend;
    const b3 = clamp((tp - 0.28) / 0.18) * clamp((0.86 - tp) / 0.16) * blend;
    const drift = Math.sin(tp * Math.PI * 3) * 4;
    const bubble = (i, opacity, d, w) => {
      if (front) {
        const group = front.children[i];
        setAttr(group, "opacity", f2(opacity));
        setAttr(group.firstElementChild, "d", d);
        return;
      }
      return `<g opacity="${f2(opacity)}">${Ln(d, 1, { fill: true, w: SW * w })}</g>`;
    };
    const small = bubble(0, b1, dotPath(dir * 76, -54 - tp * 10, 6.5), 0.65);
    const medium = bubble(1, b2, dotPath(dir * 94 + drift * 0.4, -84 - tp * 14, 10.5), 0.7);
    const large = bubble(2, b3, dotPath(dir * 110 + drift, -118 - tp * 16, 15.5), 0.75);
    if (!front) return small + medium + large;
    return;
  }
  if (kind === "bounce") {
    const pop = tp > 0.24 && tp < 0.76 ? Math.sin(((tp - 0.24) / 0.52) * Math.PI) * blend : 0;
    if (pop <= 0.04) return "";
    const stars = front?.firstElementChild;
    const right = sparkle(dir * 86, -104, 0.75 + pop * 0.3, pop, stars?.firstElementChild);
    const left = sparkle(-dir * 78, -90, 0.55 + pop * 0.25, pop, stars?.lastElementChild);
    if (stars) return setAttr(stars, "opacity", f2(pop));
    return `<g opacity="${f2(pop)}">${right}${left}</g>`;
  }
  if (kind === "patrol") {
    const pulse = Math.abs(Math.sin(tp * Math.PI * 4)) * env * 0.7;
    if (pulse <= 0.05) return "";
    const side = tp < 0.46 ? 1 : -1;
    const upper = `M ${side * 58} 76 Q ${side * 76} 82 ${side * 88} 72`;
    const lower = `M ${side * 66} 90 Q ${side * 82} 94 ${side * 94} 86`;
    const marks = front?.firstElementChild;
    if (marks) {
      setAttr(marks, "opacity", f2(pulse));
      setAttr(marks.firstElementChild, "d", upper);
      setAttr(marks.lastElementChild, "d", lower);
      return;
    }
    return (
      `<g opacity="${f2(pulse)}">` +
      Ln(upper, 1, { w: SW * 0.65 }) +
      Ln(lower, 1, { w: SW * 0.55 }) +
      `</g>`
    );
  }
  return "";
}

/** Hand-drawn props for hover-dwell & cursor-shake interactions. */
function reactProp(kind, tp, dir) {
  if (tp <= 0 || tp >= 1) return "";
  const env = Math.sin(tp * Math.PI);
  if (kind === "greet") {
    return (
      `<g opacity="${f2(env)}">` +
      sparkle(dir * 86, -98, 0.85 + env * 0.25, clamp(env * 1.4)) +
      Ln(`M ${dir * 102} -44 Q ${dir * 118} -24 ${dir * 104} -4`, clamp(env * 1.5), {
        w: SW * 0.8,
      }) +
      `</g>`
    );
  }
  if (kind === "scan") {
    // Cute hand-drawn '?' popping beside the head
    const pop = easeOutBack(clamp(tp * 3.5)) * clamp((1 - tp) * 4);
    return (
      `<g transform="translate(${f1(dir * 88)} ${f1(-102 - env * 8)}) scale(${f2(pop)})" opacity="${f2(env)}">` +
      Ln("M -8 -10 Q -8 -22 2 -22 Q 12 -22 12 -12 Q 12 -4 2 0 V 6", 1, { w: SW * 0.85 }) +
      `<circle cx="2" cy="15" r="4" fill="#141414"/>` +
      `</g>`
    );
  }
  if (kind === "dizzy") {
    // Spinning dizzy spiral above the head when shaken
    const spin = tp * 360 * dir;
    return (
      `<g class="portrait-effect" transform="translate(0 ${f1(-124 + TOP_LIFT)}) rotate(${f1(spin)})" opacity="${f2(env)}">` +
      Ln(COIL, clamp(env * 1.6), { w: SW * 0.8 }) +
      `</g>`
    );
  }
  if (kind === "headbang") {
    const k1 = (tp * 2) % 1;
    const k2 = (tp * 2 + 0.5) % 1;
    return (
      `<g opacity="${f2(Math.sin(k1 * Math.PI) * env)}">${notePath(-84, -68 - k1 * 34, 0.85, false)}</g>` +
      `<g opacity="${f2(Math.sin(k2 * Math.PI) * env)}">${notePath(86, -72 - k2 * 34, 0.9, true)}</g>` +
      `<g opacity="${f2(env)}">${sparkle(dir * 78, -108, 0.85, env)}</g>`
    );
  }
  return "";
}

/** Shared per-botId idle/blink/saccade state so pinned & list copies of the same Bot stay in lockstep. */
const SHARED_BOTS = new Map();
function wallNow() {
  return typeof performance !== "undefined" ? performance.now() / 1000 : Date.now() / 1000;
}
function getSharedBot(botId) {
  if (!botId) return null;
  let shared = SHARED_BOTS.get(botId);
  if (!shared) {
    const t = wallNow();
    shared = {
      sacc: { x: 0, y: 0, next: t + 0.4 + Math.random() * 1.6 },
      blink: { at: -10, next: t + 1 + Math.random() * 3.5 },
      idleTrick: { kind: "", at: -10, dur: 0, dir: 1, next: t + 2.0 + Math.random() * 3.2 },
    };
    SHARED_BOTS.set(botId, shared);
  }
  return shared;
}

export class Buddy {
  constructor(
    svg,
    persona,
    {
      botId = "",
      spirit,
      compact,
      size = 80,
      state,
      syncKey,
      interactive,
      still,
      follow = false,
      idleTricks = true,
    },
  ) {
    this.c = persona;
    this.botId = botId;
    this.syncKey = syncKey;
    this.shared = getSharedBot(syncKey ?? (still ? "" : botId));
    if (this.shared) this.shared.refs = (this.shared.refs ?? 0) + 1;
    this.compact = compact;
    this.detailedSpirit = !compact && size >= 80;
    this.showProps = !compact || Boolean(syncKey) || size >= 28;
    this.roamScale = compact ? 0 : size >= 120 ? 1 : size >= 72 ? 0.68 : 0.42;
    this.still = still;
    this.resting = false;
    this.follow = interactive && follow;
    this.idleTricks = idleTricks;
    this.events = new AbortController();
    this.clock = wallNow();
    this.ch = { at: this.poseStart(state, syncKey ? this.clock : -10), prev: state, cur: state };
    this.live = { gx: 0, gy: 0, top: 0, hx: 0, hy: 0, hrot: 0, hscale: 0, idleBlend: 1 };
    this.sacc = this.shared
      ? this.shared.sacc
      : { x: 0, y: 0, next: this.clock + 0.4 + Math.random() * 1.6 };
    this.blink = this.shared
      ? this.shared.blink
      : { at: -10, next: this.clock + 1 + Math.random() * 3.5 };
    const firstDelay = compact
      ? 4.0 + Math.random() * 5.0
      : size >= 120
        ? 1.8 + Math.random() * 1.8
        : 2.6 + Math.random() * 4.8;
    this.idleTrick = this.shared
      ? this.shared.idleTrick
      : { kind: "", at: -10, dur: 0, dir: 1, next: this.clock + firstDelay };
    this.near = {
      inside: false,
      enteredAt: -10,
      leftAt: -10,
      kind: "",
      at: -10,
      dur: 0,
      dir: 1,
      cooldownUntil: 0,
    };
    this.shake = {
      samples: [],
      kind: "",
      at: -10,
      dur: 0,
      dir: 1,
      cooldownUntil: 0,
    };
    this.I = {
      hover: null,
      down: null,
      drag: { x: 0, y: 0 },
      spr: { x: 0, y: 0, vx: 0, vy: 0 },
      press: 0,
      tapAt: -10,
      taps: [],
      annoyedUntil: -10,
      peekUntil: -10,
    };
    // One simulation per live Bot. Each visible portrait draws it at its own size.
    if (syncKey) {
      const group = this.shared;
      group.followers ??= new Set();
      this.I = group.input ??= this.I;
      this.live = group.live ??= this.live;
      this.shake = group.shake ??= this.shake;
      this.near = group.near ??= this.near;
    }
    this.svg = svg;
    svg.innerHTML =
      '<g class="off"><g class="pBack"></g><g class="bod"><g class="face"></g></g><g class="pFront"></g></g>';
    this.gOff = svg.querySelector(".off");
    this.gBod = svg.querySelector(".bod");
    this.gFace = svg.querySelector(".face");
    this.gBack = svg.querySelector(".pBack");
    this.gFront = svg.querySelector(".pFront");
    this.faceKey = "";
    if (spirit) this.setSpirit(spirit);
    if (interactive) this.bind();
    this.render();
  }
  dispose() {
    this.events.abort();
    this.setPlayback("hidden");
    if (this.shared && --this.shared.refs === 0) SHARED_BOTS.delete(this.syncKey ?? this.botId);
  }
  poseStart(state, fallback) {
    if (!this.syncKey) return fallback;
    if (this.shared.pose?.state !== state) {
      this.shared.pose = { state, at: fallback };
    }
    return this.shared.pose.at;
  }
  bindEyes() {
    this.gEyes = this.gFace.querySelector(".eyesG");
    this.eyeTransform = null;
    if (!this.gEyes) return;
    this.gEyes.style.transformBox = "fill-box";
    this.gEyes.style.transformOrigin = "center";
  }
  setSpirit(spirit) {
    if (this.spirit === spirit) return;
    if (!this.spirit) {
      this.gFace.innerHTML =
        '<metadata></metadata><g transform="translate(100 100)"><path class="spirit-body portrait-layer-head"/><g class="eyesG" fill="#ffffff"><rect y="-14" width="12" height="25" rx="6"/><rect y="-14" width="12" height="25" rx="6"/></g></g>';
      this.gFace.querySelector("metadata").textContent = spiritArt.license;
      this.bindEyes();
    }
    this.spirit = spirit;
    const art = spiritArt[spirit.id];
    const body = this.gFace.querySelector(".spirit-body");
    body.setAttribute("d", art.path);
    body.setAttribute("fill", spirit.profile.mascotBodyColor);
    if (this.detailedSpirit) {
      const plush = ["circle", "squircle", "pebble", "flower"].includes(spirit.id);
      const sticker = ["diamond", "capsule", "hexagon", "spark", "pentagon"].includes(spirit.id);
      body.classList.toggle("spirit-sticker", sticker);
      this.gFace.querySelector("filter")?.remove();
      if (plush || sticker) {
        const id = `pac-${plush ? "plush" : "sticker"}-${++nextFilterId}`;
        this.gFace.insertAdjacentHTML("afterbegin", (plush ? plushFilter : stickerFilter)(id));
        body.setAttribute("filter", `url(#${id})`);
      } else {
        body.removeAttribute("filter");
      }
    }
    for (const [i, x] of art.eyes.entries()) this.gEyes.children[i].setAttribute("x", x - 6);
  }
  poke() {
    this.blink.at = this.I.tapAt = this.clock;
  }
  setPlayback(playback) {
    // Only visible, playing portraits need global pointer coordinates. In a
    // synced group let another visible portrait take over when the owner leaves.
    if (playback === "active") {
      if (this.follow && !this.tracking) this.trackPointer();
    } else {
      this.tracking?.abort();
      this.tracking = null;
      if (this.syncKey) this.shared.followers.delete(this);
      if (!this.syncKey || this.shared.pointerOwner === this) {
        if (this.syncKey) this.shared.pointerOwner = null;
        this.I.hover = null;
        this.I.down = null;
        this.I.drag = { x: 0, y: 0 };
      }
    }
    const resting = playback === "resting";
    if (resting === this.resting) return;
    this.resting = resting;
    // Keep a settled frame. Finish an interrupted transition so the visible
    // artwork already matches the task, even before the window regains focus.
    if (resting && !this.loopPose) this.render();
  }
  setState(s) {
    if (s === this.ch.cur) return;
    this.ch = { at: this.poseStart(s, wallNow()), prev: this.ch.cur, cur: s };
    this.blink.at = this.clock;
    this.render();
  }
  setIdleTricks(enabled) {
    this.idleTricks = enabled;
    if (!enabled && this.idleTrick.dur > 0) {
      this.idleTrick.kind = "";
      this.idleTrick.at = -10;
      this.idleTrick.dur = 0;
      this.idleTrick.next = this.clock + 3.5;
    }
  }
  moodNow() {
    const now = this.clock,
      I = this.I,
      cur = this.ch.cur;
    if (now < I.annoyedUntil) return "s_annoyed";
    if (cur === "offline" && now < I.peekUntil) return "s_peek";
    if (I.press > 0.5 && cur !== "offline" && cur !== "error") return "s_pet";
    if (cur === "idle" && !this.still && !this.resting) {
      const sp = this.shake.dur > 0 ? (now - this.shake.at) / this.shake.dur : 2;
      if (sp >= 0 && sp < 1) {
        if (this.shake.kind === "dizzy") return "s_err";
        if (this.shake.kind === "headbang") return "s_done";
        if (this.shake.kind === "chase" && sp > 0.66) return "s_annoyed";
      }
      const np = this.near.dur > 0 ? (now - this.near.at) / this.near.dur : 2;
      if (np >= 0 && np < 1 && this.near.kind === "greet") return "s_pet";
      if (this.live.idleBlend > 0.45 && this.idleTrick.dur > 0) {
        const tp = (now - this.idleTrick.at) / this.idleTrick.dur;
        if (this.idleTrick.kind === "music" && tp > 0.12 && tp < 0.88) return "s_pet";
        if (this.idleTrick.kind === "coffee" && tp > 0.35 && tp < 0.78) return "s_pet";
        if (this.idleTrick.kind === "bounce" && tp > 0.24 && tp < 0.72) return "s_pet";
      }
    }
    return FACE[cur] || this.c.mood || "smile";
  }
  toSvg(e) {
    const b = this.svg.getBoundingClientRect(),
      vb = this.svg.viewBox.baseVal,
      k = vb.width / Math.max(1, b.width);
    return { x: vb.x + (e.clientX - b.left) * k - BCX, y: vb.y + (e.clientY - b.top) * k - BCY };
  }
  trackPointer() {
    const view = this.svg.ownerDocument.defaultView;
    if (!view) return;
    const I = this.I;
    if (this.syncKey) this.shared.followers.add(this);
    this.tracking = new AbortController();
    const { signal } = this.tracking;
    view.addEventListener(
      "pointermove",
      (e) => {
        if (I.down || e.target?.closest?.(".pac-portrait") === this.svg) return;
        if (this.syncKey) {
          if (e.target?.closest?.("[data-sync-portrait]")) return;
          const owner = this.shared.pointerOwner ?? this.shared.followers.values().next().value;
          if (owner !== this) return;
        }
        I.hover = this.toSvg(e);
      },
      { signal, passive: true },
    );
    view.addEventListener(
      "pointerleave",
      () => {
        if (!I.down) I.hover = null;
      },
      { signal },
    );
  }
  bind() {
    const I = this.I,
      s = this.svg;
    const on = (name, handler) => s.addEventListener(name, handler, { signal: this.events.signal });
    on("pointermove", (e) => {
      if (this.syncKey) this.shared.pointerOwner = this;
      const p = this.toSvg(e);
      I.hover = p;
      const d = I.down;
      if (!d || d.noDrag) return;
      I.drag = { x: p.x - d.x, y: p.y - d.y };
      if (!d.dragging && Math.hypot(I.drag.x, I.drag.y) > 8) d.dragging = true;
    });
    on("pointerleave", () => {
      if (!I.down && (!this.follow || this.syncKey)) I.hover = null;
    });
    on("pointerdown", (e) => {
      if (this.syncKey) this.shared.pointerOwner = this;
      const inDraggable = !!(
        e.target &&
        typeof e.target.closest === "function" &&
        e.target.closest("[data-bot-draggable]")
      );
      if (!inDraggable && e.isTrusted && !s.hasPointerCapture(e.pointerId)) {
        s.setPointerCapture(e.pointerId);
      }
      const p = this.toSvg(e);
      I.hover = p;
      I.down = { ...p, at: this.clock, dragging: false, noDrag: inDraggable };
      I.drag = { x: 0, y: 0 };
    });
    const end = (e) => {
      const d = I.down;
      I.down = null;
      I.drag = { x: 0, y: 0 };
      if (e && e.pointerType !== "mouse") I.hover = null;
      if (!e || !d || d.dragging || this.clock - d.at > 0.35) return;
      const t = this.clock;
      I.tapAt = t;
      I.taps = [...I.taps.filter((x) => t - x < 1.6), t];
      if (I.taps.length >= 5) {
        I.annoyedUntil = t + 1.4;
        I.taps = [];
      }
      if (this.ch.cur === "offline") I.peekUntil = t + 1.2;
      this.blink.next = Math.max(this.blink.next, t + 1);
    };
    on("pointerup", end);
    on("pointercancel", () => end(null));
    on("lostpointercapture", () => {
      I.down = null;
      I.drag = { x: 0, y: 0 };
    });
  }
  step(dt, frame) {
    this.clock = frame / 1000;
    if (this.syncKey) {
      if (this.shared.frame === frame) {
        this.render();
        return;
      }
      this.shared.frame = frame;
    }
    const now = this.clock,
      cur = this.ch.cur,
      tg = { ...GAZE[cur] },
      I = this.I;
    if (now >= this.sacc.next) {
      this.sacc.x = (Math.random() * 2 - 1) * tg.wander;
      this.sacc.y = (Math.random() * 2 - 1) * tg.wander * 0.6;
      this.sacc.next = now + 1.2 + Math.random() * 1.8;
    }
    if (now >= this.blink.next) {
      this.blink.at = now;
      this.blink.next = now + 2 + Math.random() * 3;
    }

    const hoverDist = I.hover ? Math.hypot(I.hover.x, I.hover.y) : Infinity;
    const isNear = cur === "idle" && !this.still && !I.down && hoverDist < 155;

    // Detect vigorous cursor shaking (left-right or up-down wiggling) over the bot
    const sh = this.shake;
    const shakeProgress = sh.dur > 0 ? (now - sh.at) / sh.dur : 2;
    if (isNear && I.hover) {
      sh.samples.push({ x: I.hover.x, y: I.hover.y, t: now });
      while (sh.samples.length > 0 && now - sh.samples[0].t > 0.65) sh.samples.shift();
      if (shakeProgress >= 1 && now >= sh.cooldownUntil && sh.samples.length >= 6) {
        if (isShake(sh.samples)) {
          const picked = pickTrick(SHAKE_TRICKS, sh.kind);
          sh.kind = picked.kind;
          sh.at = now;
          sh.dur = picked.dur;
          sh.dir = Math.random() < 0.5 ? -1 : 1;
          sh.cooldownUntil = now + picked.dur + 2.2;
          sh.samples = [];
        }
      }
    } else if (sh.samples.length > 0) {
      sh.samples = [];
    }

    const nr = this.near;
    if (isNear && !nr.inside) {
      nr.inside = true;
      nr.enteredAt = now;
      if (now - nr.leftAt > 0.9) nr.cooldownUntil = Math.min(nr.cooldownUntil, now + 0.35);
    } else if (!isNear && nr.inside) {
      nr.inside = false;
      nr.leftAt = now;
    }
    const nearProgress = nr.dur > 0 ? (now - nr.at) / nr.dur : 2;
    if (
      isNear &&
      shakeProgress >= 1 &&
      nearProgress >= 1 &&
      now - nr.enteredAt >= 0.35 &&
      now >= nr.cooldownUntil
    ) {
      const picked = pickTrick(NEAR_TRICKS, nr.kind);
      nr.kind = picked.kind;
      nr.at = now;
      nr.dur = picked.dur;
      nr.dir = I.hover && I.hover.x < 0 ? -1 : 1;
      nr.cooldownUntil = now + picked.dur + 2.4 + Math.random() * 1.8;
    }

    if (
      this.idleTricks &&
      cur === "idle" &&
      !this.still &&
      !I.down &&
      hoverDist > 180 &&
      now >= this.idleTrick.next
    ) {
      const list = this.compact ? COMPACT_IDLE_TRICKS : IDLE_TRICKS;
      const picked = pickTrick(list, this.idleTrick.kind);
      this.idleTrick.kind = picked.kind;
      this.idleTrick.at = now;
      this.idleTrick.dur = picked.dur;
      this.idleTrick.dir = Math.random() < 0.5 ? -1 : 1;
      this.idleTrick.next = now + picked.dur + idlePause(this.compact);
    }

    // Smoothly yield idle roaming when disabled (selected bot) or when the pointer approaches
    const idleTargetBlend =
      this.idleTricks && cur === "idle" && !I.down
        ? I.hover
          ? clamp((hoverDist - 125) / 145, 0, 1)
          : 1
        : 0;
    this.live.idleBlend += (idleTargetBlend - this.live.idleBlend) * (1 - Math.exp(-dt * 8));
    const idleBlend = this.live.idleBlend;

    let gx = tg.gx + this.sacc.x,
      gy = tg.gy + this.sacc.y;
    let targetHx = 0,
      targetHy = 0,
      targetHrot = 0,
      targetHscale = 0;

    if (cur === "idle" && !this.still && !I.down && idleBlend > 0.01) {
      const tr = this.idleTrick,
        tp = tr.dur > 0 ? (now - tr.at) / tr.dur : 2;
      if (tp >= 0 && tp < 1) {
        const env = Math.sin(tp * Math.PI) * idleBlend;
        const rs = this.roamScale;
        if (tr.kind === "music") {
          // 120 BPM rhythmic head-bobbing ("噔、噔、噔、噔") + groovy side sway
          const beats = tp * 8;
          const downbeat = Math.pow(Math.abs(Math.sin(beats * Math.PI)), 3);
          const groove = Math.sin(beats * Math.PI * 0.5);
          targetHx += tr.dir * 14 * groove * env * rs;
          targetHy += (-6 * downbeat + 3.5 * Math.sin(beats * Math.PI * 2)) * env * rs;
          targetHrot +=
            tr.dir * (10.5 * groove + 3.5 * downbeat * Math.sign(groove || 1)) * env * rs;
          targetHscale += 0.032 * downbeat * env * rs;
          if (!I.hover || hoverDist > 260) {
            gx = tr.dir * groove * 0.65 * env;
            gy = -0.25 * downbeat * env;
          }
        } else if (tr.kind === "coffee") {
          // Lean down gently toward the mug -> cozy sip -> satisfied lean back
          const sip = tp > 0.25 && tp < 0.72 ? Math.sin(((tp - 0.25) / 0.47) * Math.PI) : 0;
          targetHx += tr.dir * 6 * sip * env * rs;
          targetHy += (8.5 * sip - 2.5 * (1 - sip)) * env * rs;
          targetHrot += tr.dir * (7.5 * sip - 3 * Math.sin(tp * Math.PI * 2)) * env * rs;
          targetHscale += -0.025 * sip * env * rs;
          if (!I.hover || hoverDist > 260) {
            gx = tr.dir * 0.25 * env;
            gy = 0.65 * sip * env;
          }
        } else if (tr.kind === "patrol") {
          // Hop-stroll left -> pause & look -> hop-stroll right -> return center
          let px = 0,
            hop = 0,
            lean = 0,
            lookX = 0;
          if (tp < 0.34) {
            const u = tp / 0.34;
            px = -24 * Math.sin((u * Math.PI) / 2);
            hop = -Math.abs(Math.sin(u * Math.PI * 2)) * 7.5;
            lean = -7.5 * Math.sin(u * Math.PI);
            lookX = -0.85;
          } else if (tp < 0.48) {
            const u = (tp - 0.34) / 0.14;
            px = -24;
            lean = -3.5 + Math.sin(u * Math.PI) * 5;
            lookX = -0.7 + u * 1.4;
          } else if (tp < 0.82) {
            const u = (tp - 0.48) / 0.34;
            px = -24 + 44 * (0.5 - 0.5 * Math.cos(u * Math.PI));
            hop = -Math.abs(Math.sin(u * Math.PI * 3)) * 8.0;
            lean = 8.0 * Math.sin(u * Math.PI);
            lookX = 0.9;
          } else {
            const u = (tp - 0.82) / 0.18;
            px = 20 * (1 - easeOut(u));
            hop = -Math.sin(u * Math.PI) * 6.0;
            lean = -4.5 * Math.sin(u * Math.PI);
            lookX = 0.4 * (1 - u);
          }
          targetHx += tr.dir * px * rs * idleBlend;
          targetHy += hop * rs * idleBlend;
          targetHrot += tr.dir * lean * rs * idleBlend;
          if (!I.hover || hoverDist > 260) {
            gx = tr.dir * lookX * idleBlend;
            gy = -0.15 * env;
          }
        } else if (tr.kind === "bounce") {
          // Anticipation crouch -> high joyful jump with tilt -> soft landing rebound
          let py = 0,
            px = 0,
            rot = 0,
            sc = 0;
          if (tp < 0.22) {
            const u = tp / 0.22;
            const s = Math.sin(u * Math.PI);
            py = 10 * s;
            sc = -0.075 * s;
          } else if (tp < 0.72) {
            const u = (tp - 0.22) / 0.5;
            const arc = Math.sin(u * Math.PI);
            py = -22 * arc;
            px = tr.dir * 8 * arc;
            rot = tr.dir * 12 * Math.sin(u * Math.PI * 2);
            sc = 0.065 * arc;
          } else {
            const u = (tp - 0.72) / 0.28;
            const bounce = Math.sin(u * Math.PI * 2) * (1 - u);
            py = 6 * bounce;
            sc = -0.04 * bounce;
          }
          targetHx += px * rs * idleBlend;
          targetHy += py * rs * idleBlend;
          targetHrot += rot * rs * idleBlend;
          targetHscale += sc * rs * idleBlend;
          if (!I.hover || hoverDist > 260) {
            gy = -0.65 * env;
          }
        } else if (tr.kind === "peekaboo") {
          // Duck down to the side -> peek up curiously -> pop back out
          let px = 0,
            py = 0,
            rot = 0,
            lookY = 0;
          if (tp < 0.32) {
            const u = easeOut(tp / 0.32);
            px = tr.dir * 16 * u;
            py = 17 * u;
            rot = tr.dir * 11 * u;
            lookY = -0.65 * u;
          } else if (tp < 0.62) {
            const u = (tp - 0.32) / 0.3;
            px = tr.dir * (16 + Math.sin(u * Math.PI) * 3);
            py = 17 - Math.sin(u * Math.PI) * 5;
            rot = tr.dir * (11 - Math.sin(u * Math.PI) * 3);
            lookY = -0.85;
          } else {
            const u = (tp - 0.62) / 0.38;
            const pop = easeOutBack(u);
            px = tr.dir * 16 * (1 - clamp(pop));
            py = 17 * (1 - pop) - Math.sin(u * Math.PI) * 5;
            rot = tr.dir * 11 * (1 - pop);
            lookY = -0.3 * (1 - u);
          }
          targetHx += px * rs * idleBlend;
          targetHy += py * rs * idleBlend;
          targetHrot += rot * rs * idleBlend;
          if (!I.hover || hoverDist > 260) {
            gx = -tr.dir * 0.45 * env;
            gy = lookY * idleBlend;
          }
        } else if (tr.kind === "stretch") {
          // Tall relaxed stretch backward + gentle sigh settle
          const arch = tp < 0.68 ? Math.sin((tp / 0.68) * Math.PI) : 0;
          const settle =
            tp >= 0.68
              ? Math.sin(((tp - 0.68) / 0.32) * Math.PI * 2) * (1 - (tp - 0.68) / 0.32)
              : 0;
          targetHy += (-12 * arch + 3 * settle) * rs * idleBlend;
          targetHrot += (tr.dir * -9 * arch + tr.dir * 3.5 * settle) * rs * idleBlend;
          targetHscale += (0.075 * arch - 0.02 * settle) * rs * idleBlend;
          if (!I.hover || hoverDist > 260) {
            gy = -0.5 * arch * idleBlend;
          }
        } else if (tr.kind === "daydream") {
          // Weightless figure-8 Lissajous float while gazing dreamily upward
          const phase = tp * Math.PI * 2;
          targetHx += tr.dir * 19 * Math.sin(phase) * env * rs;
          targetHy += (-11 + 6.5 * Math.sin(phase * 2)) * env * rs;
          targetHrot += tr.dir * 8.5 * Math.cos(phase) * env * rs;
          if (!I.hover || hoverDist > 260) {
            gx = tr.dir * (0.45 + 0.35 * Math.sin(phase)) * env;
            gy = -0.78 * env;
          }
        } else if (tr.kind === "orbit") {
          // Wide curious arc sweeping around the viewport
          const phase = tp * Math.PI * 2;
          targetHx += tr.dir * 21 * Math.sin(phase) * env * rs;
          targetHy += -11 * (1 - Math.cos(phase)) * 0.5 * env * rs;
          targetHrot += tr.dir * 11 * Math.sin(phase) * env * rs;
          if (!I.hover || hoverDist > 260) {
            gx = tr.dir * Math.sin(phase) * 0.95 * env;
            gy = -0.45 * Math.sin(tp * Math.PI) * idleBlend;
          }
        } else if (tr.kind === "tilt") {
          targetHrot += tr.dir * 3.6 * env;
          targetHx += tr.dir * 1.1 * env;
          if (!I.hover) {
            gx = tr.dir * 0.65 * env;
            gy = -0.3 * env;
          }
        } else if (tr.kind === "nod") {
          targetHy += Math.abs(Math.sin(tp * Math.PI * 2)) * 2.6 * idleBlend;
          targetHrot += Math.sin(tp * Math.PI * 2) * 1.4 * idleBlend;
        } else if (tr.kind === "look") {
          const wave = Math.sin(tp * Math.PI * 2) * idleBlend;
          targetHx += tr.dir * wave * 1.5;
          targetHrot += tr.dir * wave * 1.6;
          if (!I.hover) {
            gx = tr.dir * wave * 0.85;
            gy = -0.12 * env;
          }
        }
      }
    }

    const holding = !!I.down && !I.down.dragging && now - I.down.at > 0.35;
    I.press += ((holding ? 1 : 0) - I.press) * (1 - Math.exp(-dt * 5));
    const pull = (v) => 26 * Math.tanh(v / 90),
      dragging = !!I.down?.dragging,
      sp = I.spr;
    sp.vx += ((dragging ? pull(I.drag.x) : 0) - sp.x) * 220 * dt - sp.vx * 18 * dt;
    sp.vy += ((dragging ? pull(I.drag.y) : 0) - sp.y) * 220 * dt - sp.vy * 18 * dt;
    sp.x += sp.vx * dt;
    sp.y += sp.vy * dt;

    if (cur !== "offline" || now < I.peekUntil) {
      if (dragging) {
        gx = clamp(I.drag.x / 70, -1, 1);
        gy = clamp(I.drag.y / 70, -1, 1);
        tg.top = 0;
      } else if (I.hover) {
        // Distance-attenuated eye tracking: attentive when close, softer when far across the screen.
        const eyeFalloff = 1 / (1 + (hoverDist / 620) ** 2);
        gx = Math.tanh(I.hover.x / 85) * eyeFalloff;
        gy = Math.tanh(I.hover.y / 85) * eyeFalloff;

        if (this.follow && cur === "idle") {
          // Distance-attenuated head lean: gentle max amplitude, fades softly when cursor moves away.
          const headFalloff = 1 / (1 + (hoverDist / 360) ** 2);
          const nx = Math.tanh(I.hover.x / 135);
          const ny = Math.tanh(I.hover.y / 135);
          targetHrot += nx * 2.1 * headFalloff;
          targetHx += nx * 1.4 * headFalloff;
          targetHy += ny * 0.95 * headFalloff;
        }
      }
    }

    // Proximity hover-dwell & cursor-shake micro-reactions
    const spNow = sh.dur > 0 ? (now - sh.at) / sh.dur : 2;
    const np = nr.dur > 0 ? (now - nr.at) / nr.dur : 2;
    if (cur === "idle" && !this.still && !I.down && spNow >= 0 && spNow < 1) {
      const env = Math.sin(spNow * Math.PI);
      if (sh.kind === "dizzy") {
        // Wobbly dizzy orbit after being shaken
        const spin = spNow * Math.PI * 6 * sh.dir;
        targetHx += Math.cos(spin) * 11 * env;
        targetHy += Math.sin(spin) * 5.5 * env;
        targetHrot += Math.sin(spin) * 11.5 * env;
      } else if (sh.kind === "headbang") {
        // Enthusiastic beat headbang + joyful bounce
        const beat = Math.abs(Math.sin(spNow * Math.PI * 6));
        const side = Math.sin(spNow * Math.PI * 3);
        targetHx += sh.dir * side * 9 * env;
        targetHy += -10 * beat * env;
        targetHrot += sh.dir * side * 12 * env;
        targetHscale += 0.045 * beat * env;
      } else if (sh.kind === "chase") {
        // Rapidly spins eyes twice, then glares cheekily
        if (spNow < 0.66) {
          const u = spNow / 0.66;
          const a = u * Math.PI * 4 * sh.dir;
          gx = Math.cos(a) * 1.05;
          gy = Math.sin(a) * 0.95;
          targetHrot += Math.cos(a) * 5.5 * env;
          targetHx += Math.cos(a) * 4 * env;
        } else {
          gx = 0;
          gy = 0;
          targetHrot += sh.dir * -4 * env;
          targetHscale += 0.03 * env;
        }
      }
    } else if (cur === "idle" && !this.still && !I.down && np >= 0 && np < 1) {
      const env = Math.sin(np * Math.PI);
      if (nr.kind === "greet") {
        // Joyful double-hop greeting
        const hop = Math.abs(Math.sin(np * Math.PI * 2));
        targetHy += -9.5 * hop * env;
        targetHrot += nr.dir * Math.sin(np * Math.PI * 2) * 7 * env;
        targetHscale += 0.04 * hop * env;
      } else if (nr.kind === "scan") {
        // Curious wide scan up-left -> up-right -> down with '?' prop
        const sweepX = Math.sin(np * Math.PI * 2) * 0.98 * nr.dir;
        const sweepY =
          np < 0.6
            ? -0.72 * Math.sin((np / 0.6) * Math.PI)
            : 0.58 * Math.sin(((np - 0.6) / 0.4) * Math.PI);
        gx = gx * (1 - env) + sweepX * env;
        gy = gy * (1 - env) + sweepY * env;
        targetHrot += nr.dir * 6.5 * Math.sin(np * Math.PI * 1.5) * env;
        targetHx += nr.dir * 4 * env;
        targetHy += -2.5 * env;
      } else if (nr.kind === "eyeroll") {
        // Big playful circular eye-roll + head arc
        const angle = np * Math.PI * 2 * nr.dir - Math.PI / 2;
        gx = gx * (1 - env) + Math.cos(angle) * 1.0 * env;
        gy = gy * (1 - env) + Math.sin(angle) * 0.92 * env;
        targetHrot += Math.cos(angle) * 5.5 * env;
        targetHy += Math.sin(angle) * 3.0 * env;
      } else if (nr.kind === "doubleBlink") {
        // Crisp double-blink + curious lean-in closer
        const b1 = np < 0.38 ? Math.sin((np / 0.38) * Math.PI) : 0;
        const b2 = np >= 0.44 && np < 0.82 ? Math.sin(((np - 0.44) / 0.38) * Math.PI) : 0;
        tg.top = Math.max(tg.top, b1 * 0.95, b2 * 0.95);
        targetHy += -3.5 * env;
        targetHscale += 0.055 * env;
      }
    }

    const kEye = 1 - Math.exp(-dt * 11),
      kHead = 1 - Math.exp(-dt * 6.5),
      kl = 1 - Math.exp(-dt * 14),
      l = this.live;
    l.gx += (gx - l.gx) * kEye;
    l.gy += (gy - l.gy) * kEye;
    l.top += (tg.top - l.top) * kl;
    l.hx += (targetHx - l.hx) * kHead;
    l.hy += (targetHy - l.hy) * kHead;
    l.hrot += (targetHrot - l.hrot) * kHead;
    l.hscale += (targetHscale - l.hscale) * kHead;
    this.render();
  }
  renderProps(now, since, prev, cur, still) {
    const pIn = still ? 1 : easeOut((since - 0.08) / 0.5),
      pOut = still ? 0 : 1 - clamp(since / 0.22);
    const showProps = this.showProps;
    const idle = showProps && !still && cur === "idle";
    const shakeFront =
      idle && this.shake.dur > 0
        ? reactProp(this.shake.kind, (now - this.shake.at) / this.shake.dur, this.shake.dir)
        : "";
    const nearFront =
      idle && !shakeFront && this.near.dur > 0
        ? reactProp(this.near.kind, (now - this.near.at) / this.near.dur, this.near.dir)
        : "";
    const trick = this.idleTrick;
    const tp = idle && trick.dur > 0 ? (now - trick.at) / trick.dur : 0;
    const playing = tp > 0 && tp < 1 && this.live.idleBlend > 0.04;
    // Reuse a layer only while a single pose owns it. Transitions, reactions
    // and the completion burst can temporarily share the foreground.
    const settled =
      showProps &&
      !still &&
      !shakeFront &&
      !nearFront &&
      pIn === 1 &&
      (cur !== "done" || !this.spirit || this.compact || since > BURST_SECONDS);
    const loop = playing ? trick.kind : cur;
    const previous = this.propsTime;
    const reuse = settled && this.loopPose === loop && since >= previous;
    this.propsTime = since;
    this.loopPose = settled ? loop : null;
    if (reuse && !playing) {
      if (!idle) PROPS[cur](since, 1, this.gFront.firstElementChild, previous);
      return;
    }
    const idleFront = playing
      ? idleProp(
          trick.kind,
          tp,
          trick.dir,
          this.live.idleBlend,
          reuse ? this.gFront.firstElementChild : null,
        )
      : "";
    if (idleFront === undefined) return;
    const curP = showProps ? PROPS[cur](still ? 1 : Math.max(0, since), pIn) : {},
      prevP = showProps && prev !== cur && pOut > 0 ? PROPS[prev](since + 5, pOut) : {};
    const T = `translate(${BCX} ${BCY}) scale(${BS})`;
    const back = `<g transform="${T}">${prevP.back || ""}${curP.back || ""}</g>`;
    if (back !== this.back) {
      this.gBack.innerHTML = back;
      this.back = back;
    }
    const burst =
      this.spirit && !still && !this.compact && cur === "done"
        ? spiritBurst(since, this.spirit.profile.mascotBodyColor)
        : "";
    const front = `<g transform="${T}">${prevP.front || ""}${curP.front || ""}${burst}${idleFront}${shakeFront}${nearFront}</g>`;
    if (front !== this.front) {
      this.gFront.innerHTML = front;
    }
    // An in-place update invalidates the saved markup.
    this.front = settled && (!idle || idleFront) ? null : front;
  }
  render() {
    const now = this.clock,
      { at, prev, cur } = this.ch,
      since = now - at,
      still = this.still || this.resting;
    const mood = this.moodNow();
    if (!this.spirit && mood !== this.faceKey) {
      this.faceKey = mood;
      this.gFace.innerHTML = head({ ...this.c, mood }, { raw: 1 });
      this.bindEyes();
    }
    this.renderProps(now, since, prev, cur, still);
    const I = this.I,
      tk = still ? 10 : now - I.tapAt,
      tapY = tk < 0.3 ? -Math.sin((tk / 0.3) * Math.PI) * 5 : 0,
      squint = tk < 0.35 ? 0.3 * Math.sin((tk / 0.35) * Math.PI) : 0;
    setAttr(
      this.gOff,
      "transform",
      `translate(${f2(I.spr.x)} ${f2(I.spr.y + tapY + I.press * 3)})`,
    );
    let bx = 0,
      by = 0,
      rot = 0,
      s = 1;
    const bt = since;
    if (!still) {
      const l = this.live;
      s = 1 + Math.sin(now * 1.8) * 0.012 + l.hscale;
      bx = l.hx;
      by = l.hy;
      rot = l.hrot;
      if (cur === "thinking") {
        rot += Math.sin(bt * 1.4) * 2.4;
        by += -Math.sin(bt * 1.4) * 1.4;
      }
      if (cur === "done") {
        by += -Math.abs(Math.sin(bt * 3.2)) * 5;
        rot += Math.sin(bt * 3.2) * 2.4;
      }
      if (cur === "running") {
        by += Math.sin(bt * 6.5) * 1.5;
      }
      if (cur === "searching") {
        bx += Math.sin(bt * 2.3) * 3.4;
        rot += Math.sin(bt * 2.3) * 4.2;
      }
      if (cur === "computerRunning") {
        by += Math.sin(bt * 8.5) * 1.2;
        rot += Math.sin(bt * 2.8) * 1.4;
      }
      if (cur === "controllingComputer") {
        bx += Math.sin(bt * 2.2) * 2.0;
        by += Math.cos(bt * 3.1) * 1.2;
        rot += Math.sin(bt * 2.2) * 2.4;
      }
      if (cur === "needYou") {
        by += -Math.abs(Math.sin(bt * 4)) * 3.4;
        rot += Math.sin(bt * 4) * 2.0;
      }
      if (cur === "error") {
        bx += Math.sin(bt * 42) * 2.2 * clamp(1 - bt / 0.7);
        by += 2.2 + Math.sin(bt * 2.2) * 0.8;
        rot += -2.4 + Math.sin(bt * 3.4) * 1.1;
      }
      if (cur === "offline") {
        by += Math.sin(bt * 1.1) * 1.4;
        rot += -3.2 + Math.sin(bt * 1.1) * 1.0;
      }
    }
    setAttr(
      this.gBod,
      "transform",
      `translate(${f2(bx)} ${f2(by)}) rotate(${f2(rot)} 100 148) translate(100 172) scale(${(2 - s).toFixed(4)} ${s.toFixed(4)}) translate(-100 -172)`,
    );
    if (this.gEyes) {
      const bk = still ? 10 : now - this.blink.at,
        blinkLid = bk >= 0 && bk < 0.16 ? Math.sin((bk / 0.16) * Math.PI) : 0;
      const l = this.live,
        top = Math.max(l.top, blinkLid, squint * 0.8);
      const fixedFace = ["s_done", "s_err", "s_off", "s_pet", "s_annoyed", "s_peek"].includes(mood);
      const ex = fixedFace ? 0 : clamp(l.gx, -1.2, 1.2) * 4,
        ey = fixedFace ? 0 : clamp(l.gy, -1.2, 1.2) * 3.2;
      const transform = `translate(${f2(ex)}px,${f2(ey)}px) scaleY(${(fixedFace && mood !== "s_off" ? Math.max(0.15, 1 - blinkLid) : Math.max(0.1, 1 - top * 0.9)).toFixed(3)})`;
      if (transform !== this.eyeTransform) {
        this.gEyes.style.transform = transform;
        this.eyeTransform = transform;
      }
    }
  }
}
