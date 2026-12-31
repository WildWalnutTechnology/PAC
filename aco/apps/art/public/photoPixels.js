// Estimate a dominant backdrop from the border without assuming it is white.
// A connected matte protects enclosed details that share the backdrop color.
export function borderSample(data, width, height) {
  const bins = new Map();
  const add = (x, y) => {
    const i = 4 * (y * width + x);
    if (data[i + 3] < 64) return;
    const key = (data[i] >> 4) * 256 + (data[i + 1] >> 4) * 16 + (data[i + 2] >> 4);
    const bin = bins.get(key) ?? { count: 0, rgb: [0, 0, 0] };
    bin.count++;
    for (let c = 0; c < 3; c++) bin.rgb[c] += data[i + c];
    bins.set(key, bin);
  };
  for (let x = 0; x < width; x++) {
    add(x, 0);
    add(x, height - 1);
  }
  for (let y = 1; y < height - 1; y++) {
    add(0, y);
    add(width - 1, y);
  }
  const top = [...bins.values()].sort((a, b) => b.count - a.count)[0];
  return top ? top.rgb.map((v) => Math.round(v / top.count)) : [255, 255, 255];
}

export function matteImage(data, width, height, color, tolerance, feather, sample) {
  const count = width * height;
  const output = new Uint8ClampedArray(data);
  const marked = new Uint8Array(count);
  const queue = new Uint32Array(count);
  const [r, g, b] = color;
  let end = 0;
  function reach(p) {
    if (marked[p]) return;
    marked[p] = 1;
    const i = 4 * p;
    const distance = Math.sqrt(
      (data[i] - r) ** 2 * 0.29 + (data[i + 1] - g) ** 2 * 0.55 + (data[i + 2] - b) ** 2 * 0.16,
    );
    if (data[i + 3] && distance >= tolerance + feather) return;
    queue[end++] = p;
    if (!data[i + 3]) return;
    const t = Math.max(0, Math.min(1, (distance - tolerance) / Math.max(1, feather)));
    const weight = t * t * (3 - 2 * t);
    output[i + 3] = weight * data[i + 3];
    if (weight > 0 && weight < 1) {
      // Remove color spill on the transition pixels.
      for (let ch = 0; ch < 3; ch++)
        output[i + ch] = data[i + ch] + (data[i + ch] - color[ch]) * (1 - weight) * 0.8;
    }
  }
  if (sample && sample[0] >= 0 && sample[0] < width && sample[1] >= 0 && sample[1] < height)
    reach(sample[1] * width + sample[0]);
  for (let x = 0; x < width; x++) {
    reach(x);
    reach((height - 1) * width + x);
  }
  for (let y = 1; y < height - 1; y++) {
    reach(y * width);
    reach((y + 1) * width - 1);
  }
  for (let i = 0; i < end; i++) {
    const p = queue[i],
      x = p % width;
    if (x > 0) reach(p - 1);
    if (x + 1 < width) reach(p + 1);
    if (p >= width) reach(p - width);
    if (p + width < count) reach(p + width);
  }
  return output;
}

// Unsharp masking on the original grid, before high-quality resampling.
export function sharpen(data, width, height, amount) {
  const output = new Uint8ClampedArray(data);
  if (!amount) return output;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = 4 * (y * width + x);
      if (!data[i + 3]) continue;
      const top = y ? i - width * 4 : i,
        bottom = y + 1 < height ? i + width * 4 : i;
      const left = x ? i - 4 : i,
        right = x + 1 < width ? i + 4 : i;
      for (let ch = 0; ch < 3; ch++) {
        const center = data[i + ch];
        const contrast =
          (center - data[left + ch]) * data[left + 3] +
          (center - data[right + ch]) * data[right + 3] +
          (center - data[top + ch]) * data[top + 3] +
          (center - data[bottom + ch]) * data[bottom + 3];
        output[i + ch] = center + Math.max(-48, Math.min(48, (amount * contrast) / (100 * 4 * 255)));
      }
    }
  }
  return output;
}
export const resolutionEdges = { "2k": 2048, "4k": 3840, "8k": 7680 };
export function scaledDimensions(width, height, factor) {
  if (Object.hasOwn(resolutionEdges, factor)) {
    const target = resolutionEdges[factor];
    const scale = target / Math.max(width, height);
    return [Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale))];
  }
  if (Number(factor) === 1 && Math.max(width, height) <= 8192) return [width, height];
  const scale = Math.min(factor, 6144 / Math.max(width, height), Math.sqrt(16_000_000 / (width * height)));
  return [Math.max(1, Math.floor(width * scale)), Math.max(1, Math.floor(height * scale))];
}
export const printScenes = [
  { name: "帆布袋", x: 0.498, y: 0.65, w: 0.405, h: 0.421 },
  { name: "T 恤", x: 0.498, y: 0.454, w: 0.395, h: 0.41 },
  { name: "马克杯", x: 0.462, y: 0.52, w: 0.427, h: 0.422 },
  { name: "装饰画", x: 0.504, y: 0.493, w: 0.516, h: 0.837 },
];
