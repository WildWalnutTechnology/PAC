// Pixel operations are independent of the canvas, storage and the ACO gateway.
export function adjustPixels(
  data,
  {
    brightness = 0,
    contrast = 0,
    saturation = 0,
    warmth = 0,
    tint = 0,
    shadows = 0,
    highlights = 0,
    exposure = 0,
    vibrance = 0,
    vignette = 0,
  },
  width = data.length / 4,
) {
  const gain = 1 + contrast / 100,
    bias = 128 * (1 - gain) + brightness * 1.275;
  const height = data.length / 4 / width;
  // EV scales linear light, unlike the additive brightness control.
  const light = exposure
    ? Float64Array.from({ length: 256 }, (_, i) => {
        const v = i / 255;
        const linear = (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4) * 2 ** exposure;
        return 255 * Math.min(1, linear <= 0.0031308 ? linear * 12.92 : 1.055 * linear ** (1 / 2.4) - 0.055);
      })
    : null;
  for (let i = 0; i < data.length; i += 4) {
    const r = light ? light[data[i]] : data[i],
      g = light ? light[data[i + 1]] : data[i + 1],
      b = light ? light[data[i + 2]] : data[i + 2];
    const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const offset = bias + shadows * Math.max(0, 1 - y / 128) + highlights * Math.max(0, y / 128 - 1);
    const muted = 1 - (Math.max(r, g, b) - Math.min(r, g, b)) / 255;
    const intensity = (1 + saturation / 100) * (1 + (vibrance / 100) * muted * muted);
    let shade = 1;
    if (vignette) {
      const x = ((((i / 4) % width) + 0.5) * 2) / width - 1,
        v = ((Math.floor(i / (4 * width)) + 0.5) * 2) / height - 1;
      const t = Math.max(0, Math.min(1, (x * x + v * v - 0.08) / 1.92));
      shade -= (vignette / 100) * t * t * (3 - 2 * t);
    }
    data[i] = ((y + (r - y) * intensity) * gain + offset + warmth * 0.6 + tint * 0.15) * shade;
    data[i + 1] = ((y + (g - y) * intensity) * gain + offset - tint * 0.5) * shade;
    data[i + 2] = ((y + (b - y) * intensity) * gain + offset - warmth * 0.6 + tint * 0.15) * shade;
  }
}

const key = (data, i) => ((data[i] >> 3) << 10) | ((data[i + 1] >> 3) << 5) | (data[i + 2] >> 3);

// Weighted median cut. Keep the original channel means inside each 5-bit bin,
// so a flat brand color survives both vectorization and GIF encoding.
export function separateColors(data, limit, threshold = 1) {
  const histogram = Array.from({ length: 32768 });
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < threshold) continue;
    const bin = (histogram[key(data, i)] ??= [0, 0, 0, 0]);
    for (let c = 0; c < 3; c++) bin[c] += data[i + c];
    bin[3]++;
  }
  const bins = histogram.filter(Boolean);
  for (const bin of bins) for (let c = 0; c < 3; c++) bin[c] /= bin[3];
  const group = (rows) => {
    const low = [255, 255, 255],
      high = [0, 0, 0];
    let count = 0;
    for (const row of rows) {
      count += row[3];
      for (let c = 0; c < 3; c++) {
        low[c] = Math.min(low[c], row[c]);
        high[c] = Math.max(high[c], row[c]);
      }
    }
    const spread = high.map((v, i) => v - low[i]);
    const width = Math.max(...spread);
    return { rows, channel: spread.indexOf(width), count, score: width * width * count };
  };
  const groups = bins.length ? [group(bins)] : [];
  while (groups.length < Math.min(limit, bins.length, 255)) {
    groups.sort((a, b) => a.score - b.score);
    const { rows, count, channel } = groups.pop();
    rows.sort((a, b) => a[channel] - b[channel]);
    let mid = 0,
      sum = 0;
    while (sum < count / 2 && mid < rows.length - 1) sum += rows[mid++][3];
    groups.push(group(rows.slice(0, mid)), group(rows.slice(mid)));
  }
  groups.sort((a, b) => b.count - a.count);
  const palette = groups.map(({ rows, count }, index) => {
    const color = [0, 0, 0];
    for (const row of rows) {
      row[4] = index;
      for (let c = 0; c < 3; c++) color[c] += row[c] * row[3];
    }
    return color.map((n) => Math.round(n / count));
  });
  const labels = new Uint8Array(data.length / 4);
  for (let i = 0; i < data.length; i += 4)
    labels[i / 4] = data[i + 3] < threshold ? 255 : histogram[key(data, i)][4];
  return { labels, palette };
}

function roundedContour(vertices) {
  const commands = [];
  const half = (a, b) => (a + b) / 2;
  let previous = vertices.at(-1);
  commands.push("M" + half(previous.x, vertices[0].x) + " " + half(previous.y, vertices[0].y));
  for (let i = 0; i < vertices.length; i++) {
    const v = vertices[i],
      next = vertices[(i + 1) % vertices.length];
    const sharp = v.length >= 3 && previous.length >= 3;
    commands.push((sharp ? "L" : "Q") + v.x + " " + v.y + " " + half(v.x, next.x) + " " + half(v.y, next.y));
    previous = v;
  }
  return commands.join("") + "z";
}

// Walk each region clockwise with its interior on the right. At a corner
// shared by two islands turn right first so the two contours stay separate.
export function tracePaths(labels, width, height, color, smooth = false) {
  const stride = width + 1;
  const edges = new Uint8Array(stride * (height + 1));
  const steps = [1, stride, -1, -stride];
  for (let y = 0, p = 0; y < height; y++) {
    for (let x = 0; x < width; x++, p++) {
      if (labels[p] !== color) continue;
      const i = p + y;
      if (!y || labels[p - width] !== color) edges[i] |= 1;
      if (x === width - 1 || labels[p + 1] !== color) edges[i + 1] |= 2;
      if (y === height - 1 || labels[p + width] !== color) edges[i + 1 + stride] |= 4;
      if (!x || labels[p - 1] !== color) edges[i + stride] |= 8;
    }
  }
  let path = "";
  for (let start = 0; start < edges.length; start++) {
    while (edges[start]) {
      let at = start,
        direction = 0;
      const vertices = smooth ? [] : null;
      if (!smooth) path += "M" + (start % stride) + " " + Math.floor(start / stride);
      do {
        direction = (direction + 1) % 4;
        while (!(edges[at] & (1 << direction))) direction = (direction + 3) % 4;
        const corner = at;
        let length = 0;
        do {
          edges[at] &= ~(1 << direction);
          at += steps[direction];
          length++;
        } while (at !== start && edges[at] & (1 << direction));
        if (smooth) vertices.push({ x: corner % stride, y: Math.floor(corner / stride), length });
        else if (at !== start) path += (direction % 2 ? "v" : "h") + (direction > 1 ? -length : length);
      } while (at !== start);
      path += smooth ? roundedContour(vertices) : "z";
    }
  }
  return path;
}

// Store a lossless palette map in the existing image store. The vector layer
// can recreate its contours offline, without accepting arbitrary SVG markup.
export function vectorMap(data, width, height, colors) {
  const { labels, palette } = separateColors(data, colors, 128);
  const bytes = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < labels.length; i++) {
    const color = palette[labels[i]];
    if (!color) continue;
    bytes.set(color, i * 4);
    bytes[i * 4 + 3] = 255;
  }
  return bytes;
}

export function vectorSVG(
  data,
  width,
  height,
  colors,
  naturalWidth = width,
  naturalHeight = height,
  smooth = false,
) {
  const { labels, palette } = separateColors(data, colors, 128);
  const paths = palette.map(
    (rgb, i) =>
      '<path fill="rgb(' + rgb.join(",") + ')" d="' + tracePaths(labels, width, height, i, smooth) + '"/>',
  );
  return (
    '<svg xmlns="http://www.w3.org/2000/svg" width="' +
    naturalWidth +
    '" height="' +
    naturalHeight +
    '" viewBox="0 0 ' +
    width +
    " " +
    height +
    '" shape-rendering="' +
    (smooth ? "geometricPrecision" : "crispEdges") +
    '">' +
    paths.join("") +
    "</svg>"
  );
}

// Fill the unknown region from all sides, one ring at a time. Only pixels
// completed in previous rings participate, avoiding a directional smear.
export function fillMask(data, width, height, mask) {
  const size = width * height;
  const pixels = new Uint8ClampedArray(data);
  const pending = new Uint8Array(mask);
  const queue = new Uint32Array(size);
  let start = 0,
    end = 0;
  const step = [-1, 1, -width, width];
  const inside = (i, d) =>
    d === 0 ? i % width !== 0 : d === 1 ? i % width !== width - 1 : d === 2 ? i >= width : i < size - width;
  for (let i = 0; i < size; i++) {
    if (pending[i] && step.some((n, d) => inside(i, d) && !pending[i + n])) {
      queue[end++] = i;
      pending[i] = 2;
    }
  }
  if (!end) throw Error("请涂抹部分画面，留出可供修补的背景。");
  while (start < end) {
    const boundary = end;
    for (let j = start; j < boundary; j++) {
      const i = queue[j];
      let r = 0,
        g = 0,
        b = 0,
        a = 0,
        count = 0;
      for (let d = 0; d < 4; d++) {
        if (!inside(i, d)) continue;
        const n = i + step[d];
        if (!pending[n]) {
          const alpha = pixels[4 * n + 3];
          r += pixels[4 * n] * alpha;
          g += pixels[4 * n + 1] * alpha;
          b += pixels[4 * n + 2] * alpha;
          a += alpha;
          count++;
        } else if (pending[n] === 1) {
          queue[end++] = n;
          pending[n] = 2;
        }
      }
      pixels[4 * i] = r / (a || 1);
      pixels[4 * i + 1] = g / (a || 1);
      pixels[4 * i + 2] = b / (a || 1);
      pixels[4 * i + 3] = a / count;
    }
    while (start < boundary) pending[queue[start++]] = 0;
  }
  return pixels;
}

// GIF uses little-endian LZW codes and one palette per frame. Reserve 255
// for transparency and discard each full frame before showing the next one.
function compress(indices) {
  const output = [];
  const dictionary = new Map();
  let width = 9,
    next = 258,
    bits = 0,
    count = 0;
  function write(code) {
    bits |= code << count;
    count += width;
    while (count >= 8) {
      output.push(bits & 255);
      bits >>>= 8;
      count -= 8;
    }
    if (next === 1 << width && width < 12) width++;
  }
  write(256);
  let prefix = indices[0];
  for (let i = 1; i < indices.length; i++) {
    const key = prefix * 256 + indices[i];
    const found = dictionary.get(key);
    if (found !== undefined) prefix = found;
    else {
      write(prefix);
      if (next < 4096) dictionary.set(key, next++);
      else {
        write(256);
        next = 258;
        width = 9;
        dictionary.clear();
      }
      prefix = indices[i];
    }
  }
  write(prefix);
  write(257);
  if (count) output.push(bits & 255);
  return new Uint8Array(output);
}

export function gifWriter(width, height, delayMs, loop) {
  const word = (n) => [n & 255, (n >> 8) & 255];
  const size = [...word(width), ...word(height)];
  const blocks = ["GIF89a", new Uint8Array([...size, 0x70, 0, 0])];
  if (loop) blocks.push(new Uint8Array([33, 255, 11]), "NETSCAPE2.0", new Uint8Array([3, 1, 0, 0, 0]));
  return {
    frame(data) {
      if (data.length !== width * height * 4) throw Error("动图帧尺寸不一致。");
      const { palette, labels } = separateColors(data, 255, 128);
      const colors = new Uint8Array(768);
      palette.forEach((rgb, index) => colors.set(rgb, index * 3));
      blocks.push(
        new Uint8Array([
          33,
          249,
          4,
          9,
          ...word(Math.max(2, Math.round(delayMs / 10))),
          255,
          0,
          44,
          0,
          0,
          0,
          0,
          ...size,
          0x87,
        ]),
        colors,
        new Uint8Array([8]),
      );
      const stream = compress(labels);
      const chunks = new Uint8Array(stream.length + Math.ceil(stream.length / 255) + 1);
      for (let i = 0, p = 0; i < stream.length; i += 255) {
        const part = stream.subarray(i, i + 255);
        chunks[p++] = part.length;
        chunks.set(part, p);
        p += part.length;
      }
      blocks.push(chunks);
    },
    blob: () => new Blob([...blocks, new Uint8Array([59])], { type: "image/gif" }),
  };
}

// Flood-fill only connected colors. A matching region behind an edge must not
// get selected merely because it shares the sample's color.
export function selectRegion(data, width, height, seeds, tolerance) {
  const selected = new Uint8Array(width * height);
  const queue = new Uint32Array(selected.length);
  for (const seed of seeds) {
    if (selected[seed]) continue;
    let start = 0,
      end = 1;
    queue[0] = seed;
    selected[seed] = 1;
    const offset = seed * 4;
    function visit(p) {
      if (selected[p]) return;
      let distance = 0;
      for (let c = 0; c < 4; c++) distance += (data[p * 4 + c] - data[offset + c]) ** 2;
      if (distance > tolerance ** 2 * 3) return;
      selected[p] = 1;
      queue[end++] = p;
    }
    while (start < end) {
      const i = queue[start++];
      if (i % width) visit(i - 1);
      if (i % width < width - 1) visit(i + 1);
      if (i >= width) visit(i - width);
      if (i < selected.length - width) visit(i + width);
    }
  }
  return selected;
}

// A conservative first pass from the visible luminance distribution. Ignore
// transparent padding and avoid stretching an illustration with one flat fill.
export function automaticLight(data) {
  const bins = new Float64Array(256);
  let total = 0,
    color = 0;
  for (let i = 0; i < data.length; i += 4) {
    const weight = data[i + 3] / 255;
    if (!weight) continue;
    const r = data[i],
      g = data[i + 1],
      b = data[i + 2];
    bins[Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b)] += weight;
    color += weight * (Math.max(r, g, b) - Math.min(r, g, b));
    total += weight;
  }
  if (!total) return {};
  const percentile = (q) => {
    let c = 0;
    for (let i = 0; i < 256; i++) {
      c += bins[i];
      if (c >= total * q) return i;
    }
    return 255;
  };
  const low = percentile(0.03),
    mid = percentile(0.5),
    high = percentile(0.97);
  if (high - low < 8) return {};
  const limit = (v, m) => Math.min(m, Math.max(-m, v));
  return {
    exposure: Math.round(10 * limit(Math.log2(125 / Math.max(20, mid)) * 0.58, 0.8)) / 10,
    contrast: Math.round(limit((208 - (high - low)) * 0.15, 16)),
    shadows: Math.round(Math.max(0, 38 - low) * 0.52),
    highlights: -Math.round(Math.max(0, high - 218) * 0.48),
    vibrance: Math.round(Math.max(0, 68 - color / total) * 0.28),
    sharpness: 18,
  };
}
