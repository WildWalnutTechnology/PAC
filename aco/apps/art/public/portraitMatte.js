// Two running sums keep the cost independent of the neighbourhood radius.
function boxMean(values, width, height, radius) {
  const rows = new Float32Array(values.length);
  const out = new Float32Array(values.length);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    let sum = 0;
    for (let x = -radius; x < width; x++) {
      if (x + radius < width) sum += values[row + x + radius];
      if (x - radius > 0) sum -= values[row + x - radius - 1];
      if (x >= 0) rows[row + x] = sum / (1 + Math.min(width - 1, x + radius) - Math.max(0, x - radius));
    }
  }
  for (let x = 0; x < width; x++) {
    let sum = 0;
    for (let y = -radius; y < height; y++) {
      if (y + radius < height) sum += rows[(y + radius) * width + x];
      if (y - radius > 0) sum -= rows[(y - radius - 1) * width + x];
      if (y >= 0) out[y * width + x] = sum / (1 + Math.min(height - 1, y + radius) - Math.max(0, y - radius));
    }
  }
  return out;
}

// Reject small, detached regions of uncertain confidence (for example bokeh
// and headlamps). Keep a soft fringe around each supported foreground region.
function supportedRegions(mask, width, height) {
  const size = width * height;
  const labels = new Uint8Array(size);
  const queue = new Uint32Array(size);
  const minimum = Math.max(1, Math.round(size * 0.002));
  for (let start = 0; start < size; start++) {
    if (mask[start] < 145 || labels[start]) continue;
    let end = 0,
      strong = 0;
    const visit = (p) => {
      if (mask[p] >= 145 && !labels[p]) {
        labels[p] = 1;
        queue[end++] = p;
        if (mask[p] > 211) strong++;
      }
    };
    visit(start);
    for (let i = 0; i < end; i++) {
      const p = queue[i],
        x = p % width;
      if (x) visit(p - 1);
      if (x < width - 1) visit(p + 1);
      if (p >= width) visit(p - width);
      if (p < size - width) visit(p + width);
    }
    if (end >= minimum && strong >= minimum / 3) for (let i = 0; i < end; i++) labels[queue[i]] = 2;
  }
  const core = labels.map((x) => (x === 2 ? 1 : 0));
  const nearby = boxMean(core, width, height, Math.max(2, Math.round(Math.max(width, height) / 38)));
  const refined = new Uint8Array(size);
  for (let i = 0; i < size; i++) refined[i] = Math.round(mask[i] * Math.min(1, nearby[i] * 6));
  return refined;
}

// In uncertain areas prefer colours shared with confident foreground or
// background. Skin, hair and scenery may overlap, so leave ambiguous bins alone.
function trimap({ data, width, height }, input) {
  const mask = supportedRegions(input, width, height);
  const foreground = new Uint32Array(4096);
  const background = new Uint32Array(4096);
  const bin = (p) => (data[4 * p] >> 4) * 256 + (data[4 * p + 1] >> 4) * 16 + (data[4 * p + 2] >> 4);
  for (let p = 0; p < mask.length; p++) {
    if (mask[p] > 223) foreground[bin(p)]++;
    if (mask[p] < 28) background[bin(p)]++;
  }
  for (let p = 0; p < mask.length; p++) {
    if (mask[p] < 15 || mask[p] > 241) continue;
    const key = bin(p);
    const fg = foreground[key],
      bg = background[key];
    const bias = (fg - bg) / (fg + bg + 16);
    const uncertainty = 1 - Math.abs(mask[p] / 127.5 - 1);
    mask[p] = Math.round(mask[p] + bias * uncertainty * 99);
  }
  return mask;
}

// Fit a local linear relation between image colour and model confidence.
// Choose the most informative colour channel for each neighbourhood, then
// smooth the coefficients. Apply them to the full-resolution image so edges
// finer than the model grid can follow individual strands of hair.
export function portraitGuide({ data, width, height }, input) {
  const size = width * height;
  if (input.length !== size) throw Error("人像蒙版尺寸与原图不一致。");
  const mask = trimap({ data, width, height }, input);
  const radius = Math.max(2, Math.round(Math.max(width, height) / 62));
  const mean = (values) => boxMean(values, width, height, radius);
  const alpha = mean(mask);
  const best = new Float32Array(size);
  const plane = new Float32Array(size);
  const squared = new Float32Array(size);
  const product = new Float32Array(size);
  const coefficients = [
    new Float32Array(size),
    new Float32Array(size),
    new Float32Array(size),
    new Float32Array(alpha),
  ];
  for (let ch = 0; ch < 3; ch++) {
    for (let i = 0; i < size; i++) {
      const v = data[4 * i + ch];
      plane[i] = v;
      squared[i] = v * v;
      product[i] = v * mask[i];
    }
    const x = mean(plane),
      xx = mean(squared),
      xy = mean(product);
    for (let i = 0; i < size; i++) {
      if (alpha[i] < 0.5 || alpha[i] > 254.5) continue;
      const covariance = xy[i] - x[i] * alpha[i];
      const slope = covariance / (Math.max(0, xx[i] - x[i] * x[i]) + 144);
      const score = covariance * slope;
      if (score <= best[i]) continue;
      best[i] = score;
      for (let k = 0; k < ch; k++) coefficients[k][i] = 0;
      coefficients[ch][i] = slope;
      coefficients[3][i] = alpha[i] - slope * x[i];
    }
  }
  return { width, height, coefficients: coefficients.map(mean) };
}

export function portraitPixels({ data, width, height }, guide, strength, feather) {
  const result = new Uint8ClampedArray(data);
  const { width: w, height: h, coefficients } = guide;
  const span = Math.max(8, feather * 2.1);
  const low = 127.5 + strength * 1.5 - span / 2;
  for (let y = 0; y < height; y++) {
    const fy = Math.min(h - 1, Math.max(0, ((y + 0.5) * h) / height - 0.5));
    const y0 = Math.floor(fy),
      y1 = Math.min(y0 + 1, h - 1);
    const b = fy - y0;
    for (let x = 0; x < width; x++) {
      const offset = 4 * (y * width + x);
      if (!data[offset + 3]) continue;
      const fx = Math.min(w - 1, Math.max(0, ((x + 0.5) * w) / width - 0.5));
      const x0 = Math.floor(fx),
        x1 = Math.min(x0 + 1, w - 1);
      const a = fx - x0;
      const i = y0 * w + x0,
        j = y0 * w + x1,
        k = y1 * w + x0,
        l = y1 * w + x1;
      let alpha = 0;
      for (let n = 0; n < 4; n++) {
        const plane = coefficients[n];
        const value = (plane[i] * (1 - a) + plane[j] * a) * (1 - b) + (plane[k] * (1 - a) + plane[l] * a) * b;
        alpha += value * (n === 3 ? 1 : data[offset + n]);
      }
      const t = Math.min(1, Math.max(0, (alpha - low) / span));
      result[offset + 3] = data[offset + 3] * t * t * (3 - 2 * t);
    }
  }
  return result;
}
