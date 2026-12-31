// An original single-stroke alphabet. The design space uses a 700-unit cap height.
// Each [cx, cy, x, y] inside a stroke is a quadratic bend. The remaining pairs are lines.
export const faceAxes = {
  weight: [30, 155],
  width: [68, 140],
  slant: [-18, 18],
  round: [0, 100],
  serif: [0, 100],
  contrast: [0, 80],
};
export const defaultTypeFace = Object.freeze({
  v: 1,
  name: "Studio Sans",
  weight: 86,
  width: 100,
  slant: 0,
  round: 60,
  serif: 0,
  contrast: 0,
});

export function validTypeFace(face) {
  return (
    !!face &&
    typeof face === "object" &&
    Object.getPrototypeOf(face) === Object.prototype &&
    Object.keys(face).length === Object.keys(defaultTypeFace).length &&
    Object.keys(defaultTypeFace).every((key) => Object.hasOwn(face, key)) &&
    face.v === 1 &&
    typeof face.name === "string" &&
    face.name.length > 0 &&
    face.name.length <= 32 &&
    face.name.trim() === face.name &&
    !/[\p{Cc}\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(face.name) &&
    Object.entries(faceAxes).every(
      ([key, [lo, hi]]) => Number.isInteger(face[key]) && face[key] >= lo && face[key] <= hi,
    )
  );
}

function oval(x, y, w, h) {
  const mx = x + w / 2,
    my = y + h / 2;
  return [mx, y, [x + w, y, x + w, my], [x + w, y + h, mx, y + h], [x, y + h, x, my], [x, y, mx, y]];
}
const bowl = oval(0, 0, 378, 487);
const alphabet = {
  " ": [],
  A: [
    [0, 0, 234, 700, 468, 0],
    [81, 243, 387, 243],
  ],
  B: [
    [0, 0, 0, 700, 210, 700, [412, 700, 412, 538], [412, 365, 225, 365], 0, 365],
    [225, 365, [449, 365, 449, 184], [449, 0, 224, 0], 0, 0],
  ],
  C: [[468, 563, [407, 700, 244, 700], [0, 700, 0, 350], [0, 0, 242, 0], [410, 0, 474, 151]]],
  D: [[0, 0, 0, 700, 166, 700, [466, 700, 466, 350], [466, 0, 166, 0], 0, 0]],
  E: [
    [422, 0, 0, 0, 0, 700, 422, 700],
    [0, 371, 333, 371],
  ],
  F: [
    [0, 0, 0, 700, 417, 700],
    [0, 371, 330, 371],
  ],
  G: [
    [
      472,
      557,
      [410, 700, 253, 700],
      [0, 700, 0, 350],
      [0, 0, 246, 0],
      [477, 0, 477, 251],
      477,
      308,
      280,
      308,
    ],
  ],
  H: [
    [0, 0, 0, 700],
    [462, 0, 462, 700],
    [0, 355, 462, 355],
  ],
  I: [
    [0, 700, 267, 700],
    [134, 700, 134, 0],
    [0, 0, 267, 0],
  ],
  J: [
    [410, 700, 410, 206, [410, 0, 211, 0], [22, 0, 0, 187]],
    [119, 700, 410, 700],
  ],
  K: [
    [0, 0, 0, 700],
    [0, 267, 431, 700],
    [168, 432, 450, 0],
  ],
  L: [[0, 700, 0, 0, 396, 0]],
  M: [[0, 0, 0, 700, 284, 210, 568, 700, 568, 0]],
  N: [[0, 0, 0, 700, 463, 0, 463, 700]],
  O: [oval(0, 0, 505, 700)],
  P: [[0, 0, 0, 700, 220, 700, [447, 700, 447, 492], [447, 290, 220, 290], 0, 290]],
  Q: [oval(0, 0, 505, 700), [300, 176, 527, -66]],
  R: [
    [0, 0, 0, 700, 221, 700, [443, 700, 443, 500], [443, 303, 221, 303], 0, 303],
    [229, 303, 456, 0],
  ],
  S: [
    [
      426,
      573,
      [377, 700, 223, 700],
      [18, 700, 18, 528],
      [18, 406, 222, 356],
      [451, 301, 451, 168],
      [451, 0, 218, 0],
      [54, 0, 0, 146],
    ],
  ],
  T: [
    [0, 700, 484, 700],
    [242, 700, 242, 0],
  ],
  U: [[0, 700, 0, 246, [0, 0, 229, 0], [458, 0, 458, 246], 458, 700]],
  V: [[0, 700, 231, 0, 462, 700]],
  W: [[0, 700, 151, 0, 351, 550, 551, 0, 702, 700]],
  X: [
    [0, 700, 454, 0],
    [0, 0, 454, 700],
  ],
  Y: [
    [0, 700, 239, 333, 478, 700],
    [239, 333, 239, 0],
  ],
  Z: [[0, 700, 453, 700, 0, 0, 453, 0]],
  a: [bowl, [378, 487, 378, 0]],
  b: [bowl, [0, 700, 0, 0]],
  c: [[348, 383, [307, 487, 187, 487], [0, 487, 0, 242], [0, 0, 185, 0], [313, 0, 353, 110]]],
  d: [bowl, [378, 700, 378, 0]],
  e: [[0, 254, 369, 254, [369, 487, 188, 487], [0, 487, 0, 242], [0, 0, 202, 0], [308, 0, 355, 87]]],
  f: [
    [89, 0, 89, 547, [89, 716, 270, 700]],
    [0, 465, 242, 465],
  ],
  g: [bowl, [378, 487, 378, 17, [378, -194, 185, -194], [72, -194, 23, -127]]],
  h: [
    [0, 700, 0, 0],
    [0, 301, [40, 487, 198, 487], [355, 487, 355, 310], 355, 0],
  ],
  i: [
    [0, 487, 0, 0],
    [0, 695],
  ],
  j: [
    [130, 487, 130, -59, [130, -194, 0, -194]],
    [130, 695],
  ],
  k: [
    [0, 700, 0, 0],
    [0, 174, 320, 487],
    [116, 288, 354, 0],
  ],
  l: [[0, 700, 0, 113, [0, 0, 98, 0]]],
  m: [
    [0, 487, 0, 0],
    [0, 301, [38, 487, 173, 487], [297, 487, 297, 325], 297, 0],
    [297, 301, [335, 487, 470, 487], [594, 487, 594, 325], 594, 0],
  ],
  n: [
    [0, 487, 0, 0],
    [0, 301, [40, 487, 198, 487], [355, 487, 355, 310], 355, 0],
  ],
  o: [bowl],
  p: [bowl, [0, 487, 0, -194]],
  q: [bowl, [378, 487, 378, -194]],
  r: [
    [0, 487, 0, 0],
    [0, 267, [37, 487, 243, 487]],
  ],
  s: [
    [
      320,
      402,
      [273, 487, 162, 487],
      [10, 487, 10, 365],
      [10, 282, 166, 250],
      [337, 214, 337, 125],
      [337, 0, 171, 0],
      [50, 0, 0, 92],
    ],
  ],
  t: [
    [98, 629, 98, 135, [98, -15, 243, 0]],
    [0, 465, 243, 465],
  ],
  u: [
    [0, 487, 0, 169, [0, 0, 158, 0], [314, 0, 355, 186]],
    [355, 487, 355, 0],
  ],
  v: [[0, 487, 181, 0, 362, 487]],
  w: [[0, 487, 128, 0, 292, 389, 456, 0, 584, 487]],
  x: [
    [0, 487, 360, 0],
    [0, 0, 360, 487],
  ],
  y: [
    [0, 487, 191, 0],
    [385, 487, 159, -75, [115, -194, 8, -194]],
  ],
  z: [[0, 487, 345, 487, 0, 0, 345, 0]],
  0: [oval(0, 0, 441, 700), [36, 120, 405, 580]],
  1: [
    [0, 539, 205, 700, 205, 0],
    [31, 0, 379, 0],
  ],
  2: [[0, 535, [41, 700, 206, 700], [422, 700, 422, 512], [422, 408, 297, 287], 0, 0, 435, 0]],
  3: [
    [0, 577, [55, 700, 204, 700], [418, 700, 418, 537], [418, 370, 217, 370], 149, 370],
    [217, 370, [435, 370, 435, 190], [435, 0, 216, 0], [50, 0, 0, 130]],
  ],
  4: [[360, 0, 360, 700, 0, 197, 455, 197]],
  5: [
    [
      408,
      700,
      46,
      700,
      21,
      388,
      [94, 454, 211, 454],
      [430, 454, 430, 233],
      [430, 0, 208, 0],
      [52, 0, 0, 138],
    ],
  ],
  6: [[398, 607, [357, 700, 236, 700], [0, 700, 0, 319], 0, 221], oval(0, 0, 427, 435)],
  7: [[0, 700, 429, 700, 120, 0]],
  8: [oval(0, 0, 439, 368), oval(23, 368, 393, 332)],
  9: [oval(0, 265, 427, 435), [427, 479, 427, 381, [427, 0, 191, 0], [70, 0, 29, 93]]],
  "!": [
    [0, 700, 0, 199],
    [0, 0],
  ],
  '"': [
    [0, 700, 0, 540],
    [180, 700, 180, 540],
  ],
  "#": [
    [146, 700, 33, 0],
    [397, 700, 284, 0],
    [30, 486, 480, 486],
    [0, 214, 450, 214],
  ],
  $: [
    [
      390,
      517,
      [349, 622, 206, 622],
      [20, 622, 20, 490],
      [20, 397, 208, 353],
      [406, 307, 406, 209],
      [406, 78, 211, 78],
      [54, 78, 0, 192],
    ],
    [207, 735, 207, -35],
  ],
  "%": [oval(0, 390, 220, 310), oval(393, 0, 220, 310), [89, 0, 524, 700]],
  "&": [
    [
      500,
      326,
      [382, 0, 193, 0],
      [0, 0, 0, 170],
      [0, 265, 204, 400],
      [335, 487, 335, 568],
      [335, 700, 206, 700],
      [62, 700, 62, 565],
      [62, 488, 166, 383],
      536,
      0,
    ],
  ],
  "'": [[12, 700, 0, 545]],
  "(": [[180, 738, [0, 565, 0, 307], [0, 49, 180, -125]]],
  ")": [[0, 738, [180, 565, 180, 307], [180, 49, 0, -125]]],
  "*": [
    [0, 525, 313, 525],
    [76, 662, 237, 388],
    [76, 388, 237, 662],
  ],
  "+": [
    [0, 298, 405, 298],
    [203, 500, 203, 96],
  ],
  ",": [[70, 23, 0, -113]],
  "-": [[0, 249, 247, 249]],
  ".": [[0, 0]],
  "/": [[0, -63, 332, 726]],
  ":": [
    [0, 411],
    [0, 53],
  ],
  ";": [
    [66, 411],
    [68, 30, 0, -110],
  ],
  "<": [[385, 524, 0, 292, 385, 60]],
  "=": [
    [0, 415, 390, 415],
    [0, 173, 390, 173],
  ],
  ">": [[0, 524, 385, 292, 0, 60]],
  "?": [
    [0, 562, [34, 700, 200, 700], [388, 700, 388, 532], [388, 430, 282, 367], [174, 305, 174, 202]],
    [174, 0],
  ],
  "@": [
    oval(132, 183, 255, 307),
    [
      387,
      490,
      387,
      289,
      [387, 123, 505, 185],
      [591, 231, 591, 386],
      [591, 700, 309, 700],
      [0, 700, 0, 345],
      [0, 0, 305, 0],
      [425, 0, 513, 46],
    ],
  ],
  "[": [[162, 730, 0, 730, 0, -118, 162, -118]],
  "\\": [[0, 726, 332, -63]],
  "]": [[0, 730, 162, 730, 162, -118, 0, -118]],
  "^": [[0, 439, 186, 700, 372, 439]],
  _: [[0, -110, 442, -110]],
  [String.fromCharCode(96)]: [[0, 700, 121, 576]],
  "{": [
    [
      231,
      733,
      [99, 733, 99, 599],
      99,
      433,
      [99, 305, 0, 305],
      [99, 305, 99, 177],
      99,
      11,
      [99, -123, 231, -123],
    ],
  ],
  "|": [[0, 720, 0, -134]],
  "}": [
    [
      0,
      733,
      [132, 733, 132, 599],
      132,
      433,
      [132, 305, 231, 305],
      [132, 305, 132, 177],
      132,
      11,
      [132, -123, 0, -123],
    ],
  ],
  "~": [[0, 255, [60, 375, 203, 287], [346, 199, 406, 319]]],
};

// Stroke in nib-relative coordinates. This keeps the horizontal and vertical weights
// independent. Closed strokes have opposite contour directions for their counters.
function sampled(stroke, sx, sy) {
  const points = [[stroke[0] * sx, stroke[1] * sy]];
  for (let i = 2; i < stroke.length; ) {
    const next = stroke[i++];
    if (!Array.isArray(next)) {
      points.push([next * sx, stroke[i++] * sy]);
      continue;
    }
    const [x, y] = points.at(-1);
    const [cx, cy, endX, endY] = next;
    for (let step = 1; step <= 8; step++) {
      const t = step / 8,
        s = 1 - t;
      points.push([
        s * s * x + (2 * s * t * cx + t * t * endX) * sx,
        s * s * y + (2 * s * t * cy + t * t * endY) * sy,
      ]);
    }
  }
  return points;
}

function direction([x, y], [x2, y2]) {
  const length = Math.hypot(x2 - x, y2 - y) || 1;
  return [(x2 - x) / length, (y2 - y) / length];
}
function area(points) {
  return points.reduce((sum, [x, y], i) => {
    const [u, v] = points[(i + 1) % points.length];
    return sum + x * v - u * y;
  }, 0);
}
function clockwise(points) {
  return area(points) > 0 ? points.reverse() : points;
}
function cap([x, y], [dx, dy], q) {
  const at = (a, b, off = false) => [x + a * dx - b * dy, y + a * dy + b * dx, off];
  return [at(1 - q, 1), at(1, 1, true), at(1, 1 - q), at(1, q - 1), at(1, -1, true), at(1 - q, -1)];
}
function contours(points, round) {
  const start = points[0],
    end = points.at(-1);
  if (points.length === 1) {
    return [clockwise([...cap(start, [1, 0], round), ...cap(start, [-1, 0], round)])];
  }
  const closed = start[0] === end[0] && start[1] === end[1];
  if (closed) points.pop();
  const left = [],
    right = [];
  for (const [i, [x, y]] of points.entries()) {
    const here = points[i];
    const before = closed || i ? direction(points.at(i - 1), here) : direction(here, points[i + 1]);
    const after = closed || i < points.length - 1 ? direction(here, points[(i + 1) % points.length]) : before;
    const [vx, vy] = [before[0] + after[0], before[1] + after[1]];
    const half = Math.max(0.001, Math.hypot(vx, vy) / 2);
    const turn = before[0] * after[1] - before[1] * after[0];
    for (const [side, edge] of [
      [1, left],
      [-1, right],
    ]) {
      if (turn * side >= 0 || half > 0.96) {
        const k = (side * Math.min(1 / half, 3)) / (2 * half);
        edge.push([x - vy * k, y + vx * k]);
        continue;
      }
      // Trim the outside mitre so that acute corners don't overshoot the cap line.
      const travel = ((1 - round) * (1 - half)) / Math.sqrt(1 - half * half);
      const k = (side * (1 + 0.33 * round * (1 - half))) / (2 * half);
      edge.push(
        [x - side * before[1] + before[0] * travel, y + side * before[0] + before[1] * travel],
        [x - vy * k, y + vx * k, true],
        [x - side * after[1] - after[0] * travel, y + side * after[0] - after[1] * travel],
      );
    }
  }
  if (closed) {
    const outer = Math.abs(area(left)) > Math.abs(area(right)) ? left : right;
    const inner = outer === left ? right : left;
    return [clockwise(outer), clockwise(inner).reverse()];
  }
  return [
    clockwise([
      ...left,
      ...cap(end, direction(points.at(-2), end), round),
      ...right.reverse(),
      ...cap(start, direction(points[1], start), round),
    ]),
  ];
}

function outlines(char, face) {
  const strokes = alphabet[char] ?? [
    [0, 0, 0, 700, 430, 700, 430, 0, 0, 0],
    [0, 0, 430, 700],
  ];
  if (!strokes.length) return { rings: [], width: Math.round(3 * face.width), bounds: [0, 0, 0, 0] };
  // At display weights leave some counter space in condensed e, a, and the digits.
  const rx = face.weight / 2 - (Math.max(0, face.weight - 105) * Math.max(0, 108 - face.width)) / 120;
  const ry = (rx - 0.55 * Math.max(0, rx - 54)) * (1 - face.contrast / 110);
  const sx = face.width / 100 / rx,
    sy = (700 - 2 * ry) / 700 / ry;
  const rings = [];
  for (const stroke of strokes) {
    const points = sampled(stroke, sx, sy);
    rings.push(...contours(points, face.round / 100));
    if (!face.serif || !/^[A-Za-z1]$/.test(char) || points.length < 2) continue;
    for (const [tip, adjacent] of [
      [points[0], points[1]],
      [points.at(-1), points.at(-2)],
    ]) {
      const [x, y] = tip;
      const sign = Math.sign(adjacent[1] - y);
      if (
        Math.abs(direction(tip, adjacent)[1]) < 0.84 ||
        ![0, 487, 700, -194].some((h) => Math.abs(y - h * sy) < 0.001)
      )
        continue;
      const w = 1 + (face.serif * 0.86) / rx;
      const thickness = Math.max(0.4, face.serif / 66);
      rings.push(
        clockwise([
          [x - w, y - sign],
          [x - w, y + sign * (thickness - 1)],
          [x, y + sign * thickness],
          [x + w, y + sign * (thickness - 1)],
          [x + w, y - sign],
        ]),
      );
    }
  }
  const shear = Math.tan((face.slant * Math.PI) / 180);
  const all = rings.flat();
  const min = Math.min(...all.map((p) => p[0] * rx)),
    max = Math.max(...all.map((p) => p[0] * rx));
  const padding = 46 + Math.max(0, (85 - face.weight) / 5);
  const advance = Math.round(max - min + 2 * padding);
  const shift = padding - min - 350 * shear;
  const bounds = [Infinity, Infinity, -Infinity, -Infinity];
  for (const p of all) {
    p[1] = Math.round(p[1] * ry + ry);
    p[0] = Math.round(p[0] * rx + shift + p[1] * shear);
    bounds[0] = Math.min(bounds[0], p[0]);
    bounds[1] = Math.min(bounds[1], p[1]);
    bounds[2] = Math.max(bounds[2], p[0]);
    bounds[3] = Math.max(bounds[3], p[1]);
  }
  return { rings, width: advance, bounds };
}

// A minimal TrueType writer. All coordinates are signed 16-bit deltas, no hinting,
// instructions, bitmaps or external font data. Only printable ASCII is mapped.
class Bytes extends Array {
  u16(...words) {
    for (const x of words) this.push((x >>> 8) & 255, x & 255);
    return this;
  }
  u32(...words) {
    for (const x of words) this.u16(x >>> 16, x);
    return this;
  }
  tag(s) {
    for (const c of s) this.push(c.charCodeAt(0));
    return this;
  }
  pad() {
    while (this.length % 4) this.push(0);
    return this;
  }
}

function checksum(bytes) {
  let result = 0;
  for (let i = 0; i < bytes.length; i += 4)
    result = (result + ((bytes[i] << 24) | (bytes[i + 1] << 16) | (bytes[i + 2] << 8) | bytes[i + 3])) >>> 0;
  return result;
}
const familyName = (face) =>
  "PACType" +
  Object.keys(faceAxes)
    .map((key) => face[key])
    .join("-");
function names(face) {
  const family = familyName(face);
  const list = [family, "Regular", family + "-v1", family + " Regular", "Version 1.0", family];
  const head = new Bytes().u16(0, list.length, 6 + 12 * list.length);
  const strings = new Bytes();
  for (const [i, name] of list.entries()) {
    head.u16(3, 1, 0x409, i + 1, name.length * 2, strings.length);
    for (const c of name) strings.u16(c.charCodeAt(0));
  }
  head.push(...strings);
  return head;
}

function compile(glyphs, face) {
  const glyf = new Bytes(),
    loca = new Bytes(),
    hmtx = new Bytes();
  let maxContours = 0,
    maxPoints = 0;
  for (const { rings, width, bounds } of glyphs) {
    loca.u32(glyf.length);
    hmtx.u16(width, bounds[0]);
    if (!rings.length) continue;
    const points = rings.flat();
    maxContours = Math.max(maxContours, rings.length);
    maxPoints = Math.max(maxPoints, points.length);
    glyf.u16(rings.length, ...bounds);
    let end = -1;
    for (const ring of rings) glyf.u16((end += ring.length));
    glyf.u16(0);
    for (let i = 0; i < points.length; i++) glyf.push((points[i][2] ? 0 : 1) | (i ? 0 : 0x40));
    for (const axis of [0, 1]) {
      let prev = 0;
      for (const p of points) {
        glyf.u16(p[axis] - prev);
        prev = p[axis];
      }
    }
    glyf.pad();
  }
  loca.u32(glyf.length);
  const xMin = Math.min(...glyphs.map((g) => g.bounds[0])),
    yMin = Math.min(...glyphs.map((g) => g.bounds[1])),
    xMax = Math.max(...glyphs.map((g) => g.bounds[2])),
    yMax = Math.max(...glyphs.map((g) => g.bounds[3]));
  const widths = glyphs.map((g) => g.width);
  const minRight = Math.min(...glyphs.map((g) => g.width - g.bounds[2]));
  const avg = Math.round(widths.reduce((s, w) => s + w) / widths.length);
  return {
    glyf,
    loca,
    hmtx,
    name: names(face),
    cmap: new Bytes()
      .u16(0, 1, 3, 1)
      .u32(12)
      .u16(4, 32, 0, 4, 4, 1, 0, 126, 65535, 0, 32, 65535, -31, 1, 0, 0),
    head: new Bytes()
      .u32(65536, 65536, 0, 0x5f0f3cf5)
      .u16(3, 1000)
      .u32(0, 3818534400, 0, 3818534400)
      .u16(xMin, yMin, xMax, yMax, 0, 8, 2, 1, 0),
    hhea: new Bytes()
      .u32(65536)
      .u16(820, -225, 0, Math.max(...widths), xMin, minRight, xMax, 1, 0, 0, 0, 0, 0, 0, 0, glyphs.length),
    maxp: new Bytes().u32(65536).u16(glyphs.length, maxPoints, maxContours, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0),
    "OS/2": new Bytes()
      .u16(4, avg, 400, 5, 0, 650, 600, 0, 75, 650, 600, 0, 350, 45, 300, 0, 0, 0, 0, 0, 0)
      .u32(1, 0, 0, 0)
      .tag("PACT")
      .u16(0xc0, 32, 126, 820, -225, 0, Math.max(820, yMax), Math.max(225, -yMin))
      .u32(1, 0)
      .u16(490, 700, 0, 32, 1),
    post: new Bytes().u32(0x30000, 0).u16(-90, 45).u32(0, 0, 0, 0, 0),
  };
}
export function createTypeFont(face) {
  if (!validTypeFace(face)) throw new TypeError("字体参数无效");
  const glyphs = Array.from({ length: 96 }, (_, i) => outlines(String.fromCharCode(i + 31), face));
  const tables = compile(glyphs, face);
  const directory = new Bytes().u32(65536).u16(10, 128, 3, 32);
  let offset = 12 + 10 * 16,
    head;
  const blocks = [];
  for (const tag of Object.keys(tables).sort()) {
    const table = tables[tag];
    if (tag === "head") head = offset;
    directory.tag(tag).u32(checksum(table), offset, table.length);
    blocks.push(table.pad());
    offset += table.length;
  }
  const result = new Uint8Array(offset);
  offset = 0;
  for (const bytes of [directory, ...blocks]) {
    result.set(bytes, offset);
    offset += bytes.length;
  }
  new DataView(result.buffer).setUint32(head + 8, 0xb1b0afba - checksum(result));
  return result;
}

const registered = new Map();
function instanceName(node) {
  return familyName(node.typeFace) + (node.bold ? "B" : "") + (node.italic ? "I" : "");
}
function ensureFont(node) {
  const face = node?.typeFace;
  if (!validTypeFace(face) || typeof FontFace === "undefined" || !globalThis.document?.fonts) return null;
  const family = instanceName(node);
  if (!registered.has(family)) {
    const styled = { ...face };
    if (node.bold) styled.weight = Math.min(155, styled.weight + 38);
    if (node.italic) styled.slant = Math.min(18, styled.slant + 12);
    const font = new FontFace(family, createTypeFont(styled), {
      weight: node.bold ? "700" : "400",
      style: node.italic ? "italic" : "normal",
    });
    document.fonts.add(font);
    registered.set(family, font);
    font.load().catch(() => {
      document.fonts.delete(font);
      if (registered.get(family) === font) registered.delete(family);
    });
  }
  return registered.get(family);
}

// Preview-only registrations are discarded as sliders move. Fonts used by the
// current project stay registered for browser layout, editing and canvas export.
export function releasePreview(face, nodes) {
  if (!validTypeFace(face)) return;
  const family = familyName(face);
  const font = registered.get(family);
  if (!font || nodes.some((n) => validTypeFace(n.typeFace) && instanceName(n) === family)) return;
  document.fonts.delete(font);
  registered.delete(family);
}

export function fontFamily(node, fallback = "sans-serif") {
  const font = ensureFont(node);
  return font ? '"' + font.family + '", ' + fallback : fallback;
}

export async function prepareTypeFaces(nodes) {
  const fonts = new Set(nodes.map(ensureFont).filter(Boolean));
  await Promise.all(Array.from(fonts, (font) => font.loaded));
}
