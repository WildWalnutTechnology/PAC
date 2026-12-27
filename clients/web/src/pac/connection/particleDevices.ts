import { PAC_LOGO_PATHS } from "../shell/logoMask";
import type { localPlatform } from "../onboarding/connectionDevices";

export type ParticleDevice = ReturnType<typeof localPlatform>;
export type ParticleStep = "network" | "secure" | "sync" | "interrupted" | "ready";

// The fourth texture channel selects the surface in the point shader.
type Point = [number, number, number, number];
type Vec = [number, number, number];
const random = (width: number) => width * (Math.random() - 0.5);

function logoSampler() {
  const points: DOMPoint[] = [];
  for (const d of PAC_LOGO_PATHS) {
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", d);
    const length = path.getTotalLength();
    for (let i = 0; i < length; i += 4) points.push(path.getPointAtLength(i));
  }
  return (): Point => {
    const point = points[Math.floor(Math.random() * points.length)]!;
    const angle = Math.random() * Math.PI * 2,
      r = Math.sqrt(Math.random()) * 31;
    return [
      -0.255 + (point.x - 588 + r * Math.cos(angle)) * 0.00079,
      0.19 - (point.y - 255 + r * Math.sin(angle)) * 0.00079,
      0.142,
      5,
    ];
  };
}

export function deviceGrains(device: ParticleDevice | "PAC", count: number) {
  const bank: [number, () => Point][] = [];
  function emit(weight: number, sample: () => Point) {
    bank.push([weight, sample]);
  }
  function line(weight: number, a: Vec, b: Vec, material = 1, jitter = 0.005) {
    emit(weight, () => {
      const t = Math.random();
      const axis = (i: 0 | 1 | 2) => a[i] + (b[i] - a[i]) * t + random(jitter);
      return [axis(0), axis(1), axis(2), material];
    });
  }
  function edge(
    weight: number,
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    material = 1,
    r = 0.035,
  ) {
    emit(weight, () => {
      const horizontal = Math.random() < w / (w + h);
      let dx = horizontal ? random(w) : w * (Math.random() < 0.5 ? -0.5 : 0.5);
      let dy = horizontal ? h * (Math.random() < 0.5 ? -0.5 : 0.5) : random(h);
      const u = Math.max(0, Math.abs(dx) - w / 2 + r),
        v = Math.max(0, Math.abs(dy) - h / 2 + r);
      const length = Math.hypot(u, v);
      if (length > r) {
        dx -= Math.sign(dx) * u * (1 - r / length);
        dy -= Math.sign(dy) * v * (1 - r / length);
      }
      return [x + dx + random(0.008), y + dy + random(0.008), z, material];
    });
  }
  function slab(
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    d: number,
    n: number,
    r = 0.035,
  ) {
    edge(n, x, y, z, w, h, 1, r);
    edge(n * 0.6, x, y, z - d, w, h, 2, r);
    for (const side of [-1, 1]) {
      emit(n * 0.38, () => [x + (side * w) / 2, y + random(h - 2 * r), z - Math.random() * d, 2]);
      emit(n * 0.4, () => [x + random(w - 2 * r), y + (side * h) / 2, z - Math.random() * d, 2]);
    }
  }
  const pac = device === "PAC",
    tablet = device === "iPad",
    phone = device === "iPhone" || device === "Android";
  const portable = phone || tablet;
  const cx = pac ? -0.255 : 0,
    cy = pac ? 0.19 : portable ? 0 : 0.167,
    cz = pac ? 0.12 : portable ? 0.07 : -0.36;
  const width = pac ? 2.23 : phone ? 1.04 : tablet ? 2.32 : 2.42;
  const height = pac ? 1.32 : phone ? 2.16 : tablet ? 1.76 : 1.49;
  const radius = portable ? 0.128 : 0.035;
  slab(cx, cy, cz, width, height, portable ? 0.095 : 0.052, 9, radius);
  edge(4, cx, cy, cz + 0.002, width - 0.09, height - 0.09, 2, radius);
  emit(29, () => [cx + random(width - 0.12), cy + random(height - 0.12), cz, pac ? 8 : 7]);
  if (portable) {
    const camera = device === "iPhone" ? 0.125 : 0.025;
    const y = height / 2 - (phone ? 0.109 : 0.028);
    line(1, [-camera, y, 0.084], [camera, y, 0.084], 3, 0.051);
    line(1, [-0.17, -height / 2 + 0.089, 0.08], [0.17, -height / 2 + 0.089, 0.08], 5);
    line(0.7, [width / 2 + 0.01, 0.3, 0.02], [width / 2 + 0.01, 0.51, 0.02], 1, 0.02);
  } else if (pac) {
    emit(7, logoSampler());
    slab(cx, -0.64, 0.04, 0.258, 0.38, 0.06, 2);
    emit(3, () => [cx + random(0.25), -0.64 + random(0.35), 0.04, 2]);
    slab(cx, -0.834, 0.36, 0.868, 0.043, 0.613, 2.4, 0.015);
    emit(3, () => [cx + random(0.85), -0.81, 0.35 - Math.random() * 0.59, 2]);
    slab(1.142, -0.175, 0.36, 0.39, 1.36, 0.69, 5.4);
    emit(5, () => {
      const y = random(1.32);
      return [1.142 + random(0.36), -0.175 + y, 0.361, y < 0.1 ? 3 : 2];
    });
    for (const y of [0.26, 0.32]) line(0.38, [1.02, y, 0.369], [1.178, y, 0.369]);
    emit(0.8, () => {
      const angle = Math.random() * Math.PI * 2;
      return [1.251 + 0.027 * Math.cos(angle), 0.407 + 0.027 * Math.sin(angle), 0.37, 6];
    });
    for (let j = 0; j < 8; j++)
      line(0.35, [1.018 + j * 0.035, -0.73, 0.37], [1.018 + j * 0.035, -0.14, 0.37], 2);
  } else {
    for (const side of [-1, 1]) {
      for (const y of [-0.58, -0.641]) line(2, [side * 1.21, y, -0.43], [side * 1.21, y, 1.09]);
      line(3, [-1.21, -0.61 + 0.03 * side, 1.09], [1.21, -0.61 + 0.03 * side, 1.09]);
    }
    emit(6, () => [random(2.42), -0.61 + random(0.06), 1.09, 2]);
    emit(8, () => [random(2.4), -0.58, random(1.5) + 0.33, 3]);
    emit(10, () => {
      const col = Math.floor(Math.random() * 14),
        row = Math.floor(Math.random() * 6);
      const x = (col - 6.5) * 0.146,
        z = row * 0.13 - 0.24,
        side = Math.random() > 0.5 ? 1 : -1;
      return Math.random() < 0.5
        ? [x + random(0.119), -0.57, z + side * 0.048, 4]
        : [x + side * 0.06, -0.57, z + random(0.098), 4];
    });
    for (const side of [-1, 1]) {
      line(0.86, [-0.41, -0.571, 0.753 + side * 0.24], [0.41, -0.571, 0.753 + side * 0.24], 2);
      line(0.55, [0.41 * side, -0.571, 0.513], [0.41 * side, -0.571, 0.993], 2);
    }
    line(1, [-0.18, -0.587, 1.1], [0.18, -0.587, 1.1], 5);
    if (device === "Mac") line(1, [-0.116, 0.864, -0.35], [0.116, 0.864, -0.35], 2, 0.023);
  }
  const sum = bank.reduce((total, [weight]) => total + weight, 0),
    data = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) {
    let roll = Math.random() * sum;
    for (const [weight, sample] of bank) {
      roll -= weight;
      if (roll > 0) continue;
      const point = sample();
      if (!pac && !portable && point[1] > -0.577 && point[2] < -0.325)
        point[2] -= (point[1] + 0.58) * 0.155;
      data.set(point, i * 4);
      break;
    }
  }
  return data;
}
