// All sources are filtered noise and short mechanical transients. No recordings,
// network requests or audio devices are needed to render or export an effect.
export const sampleRate = 44100;
export const effects = [
  { id: "rain", title: "雨声", duration: 6, match: /雨|rain|drizzle/i },
  { id: "surf", title: "海浪", duration: 8, match: /海浪|海边|海岸|浪花|潮汐|ocean|sea\b|surf|waves?/i },
  { id: "wind", title: "风声", duration: 6, match: /风(?!格)|wind|breeze|gust/i },
  { id: "forest", title: "林间", duration: 8, match: /森林|林间|树林|树叶|环境|forest|leaves|ambient/i },
  { id: "fire", title: "篝火", duration: 6, match: /篝火|壁炉|柴火|火焰|campfire|fireplace|crackle/i },
  { id: "white", title: "白噪声", duration: 10, match: /白噪|white noise|static/i },
  { id: "shutter", title: "快门", duration: 1, match: /快门|拍照|相机|shutter|camera/i },
  { id: "click", title: "点击", duration: 0.5, match: /点击|鼠标|按键|按钮|click|button/i },
  { id: "whoosh", title: "转场", duration: 1.5, match: /转场|掠过|划过|呼啸|whoosh|swoosh|transition/i },
];

export function describeEffect(text) {
  const options = {};
  const effect = effects.find(({ match }) => match.test(text));
  if (effect) options.id = effect.id;
  const time = text.match(/(\d+(?:\.\d+)?)\s*(?:秒|s(?:ec(?:ond)?s?)?\b)/i);
  if (time) options.duration = Math.min(30, Math.max(0.25, Math.round(Number(time[1]) * 4) / 4));
  if (/轻|微|小雨|细雨|柔|安静|远处|soft|gentle|quiet|distant|breeze|drizzle/i.test(text))
    options.intensity = 32;
  if (/强|大雨|[大狂]风|暴|猛烈|heavy|strong|loud/i.test(text)) options.intensity = 88;
  if (/远处|低沉|沉闷|温暖|浑厚|deep|warm|muffled|distant/i.test(text)) options.brightness = 20;
  if (/清脆|明亮|清晰|清亮|锐利|bright|sharp|crisp/i.test(text)) options.brightness = 90;
  return options;
}

function randomSource(seed) {
  let value = seed >>> 0 || 0x2f6e2b1d;
  return () => {
    value ^= value << 13;
    value ^= value >>> 17;
    value ^= value << 5;
    return (value >>> 0) / 4294967296;
  };
}

// Smooth random swells keep the background moving without periodic repetition.
function swells(random, seconds) {
  let from = random(),
    to = random(),
    t = 0;
  const step = 1 / (sampleRate * seconds);
  return () => {
    if ((t += step) >= 1) {
      from = to;
      to = random();
      t = 0;
    }
    return from + (to - from) * t * t * (3 - 2 * t);
  };
}

function ambience(samples, id, strength, random) {
  const breeze = swells(random, 0.48);
  const drift = swells(random, 0.09);
  const crest = 0.38 + random() * 0.2;
  const cycles = Math.max(1, samples.length / sampleRate / (3.8 - strength));
  let bass = 0,
    body = 0,
    treble = 0;
  for (let i = 0; i < samples.length; i++) {
    const noise = random() * 2 - 1;
    const air = breeze();
    bass += 0.018 * (noise - bass);
    body += 0.09 * (noise - body);
    treble += 0.38 * (noise - treble);
    switch (id) {
      case "rain":
        samples[i] = (treble - body + 0.13 * noise) * (0.28 + 0.22 * air);
        break;
      case "wind":
        samples[i] = (bass + 0.32 * body * air) * (0.24 + air * air + 0.15 * drift());
        break;
      case "surf": {
        const phase = ((i / samples.length) * cycles) % 1;
        const wave = phase < crest ? phase / crest : (1 - phase) / (1 - crest);
        const foam = wave * wave * (3 - 2 * wave);
        samples[i] = (0.8 * bass + 0.35 * body + 0.16 * treble * foam) * (0.25 + foam + 0.12 * drift());
        break;
      }
      case "forest":
        samples[i] = 0.7 * bass + (treble - body) * (0.06 + drift() * air * air * 0.7);
        break;
      case "fire":
        samples[i] = (bass + 0.15 * body) * (0.5 + 0.7 * drift());
        break;
      case "whoosh": {
        const t = i / samples.length;
        const peak = t < crest ? t / crest : (1 - t) / (1 - crest);
        samples[i] = peak * peak * (bass * (1 - t) + 0.26 * body + 0.44 * treble * t * t);
        break;
      }
      case "white":
        samples[i] = noise;
        break;
    }
  }
}

// Scatter short, filtered bursts over a bed, or arrange several close together
// to model a switch, the travel of a shutter curtain and its return.
function transients(samples, id, strength, random) {
  function burst(at, seconds, gain, cutoff) {
    const start = Math.round(at * sampleRate);
    const length = Math.round(seconds * sampleRate);
    let low = 0;
    for (let i = 0; i < length && start + i < samples.length; i++) {
      low += cutoff * (random() * 2 - 1 - low);
      const envelope = 1 - i / length;
      samples[start + i] += low * gain * envelope * envelope;
    }
  }
  const duration = samples.length / sampleRate;
  if (id === "rain" || id === "fire" || id === "forest") {
    const density = { rain: 130, fire: 19, forest: 9 }[id] * (0.3 + strength);
    for (let i = 0; i < duration * density; i++) {
      const at = random() * duration;
      const gain = 0.12 + 0.7 * random() ** 3;
      if (id === "rain") {
        burst(at, 0.012 + 0.038 * random(), gain, 0.11 + 0.38 * random());
      } else if (id === "forest") {
        burst(at, 0.08 + 0.14 * random(), gain * 0.35, 0.28);
      } else {
        burst(at, 0.004 + 0.024 * random(), gain, 0.76);
        burst(at + 0.005, 0.05, gain, 0.1);
      }
    }
  } else if (id === "click" || id === "shutter") {
    for (let at = 0.025; at < duration - 0.15; at += 1.05 + random() * 0.35) {
      burst(at, 0.012, 0.7, 0.9);
      burst(at + 0.001, 0.036, 1, 0.17);
      if (id === "click") {
        burst(at + 0.046 + random() * 0.019, 0.014, 0.57, 0.63);
      } else {
        burst(at + 0.018, 0.074, 1.6, 0.12);
        burst(at + 0.043, 0.035, 0.63, 0.58);
        const release = at + 0.089 + random() * 0.042;
        burst(release, 0.022, 0.86, 0.68);
        burst(release + 0.004, 0.09, 1.15, 0.16);
      }
    }
  }
}

export function synthesizeEffect({
  id,
  duration,
  intensity = 60,
  brightness = id === "white" ? 100 : 60,
  seed = 1,
}) {
  if (!effects.some((effect) => effect.id === id)) throw new RangeError("请选择一种音效。");
  if (!Number.isFinite(duration) || duration < 0.25 || duration > 30)
    throw new RangeError("音效时长为 0.25 至 30 秒。");
  if (![intensity, brightness].every((n) => Number.isFinite(n) && n >= 0 && n <= 100))
    throw new RangeError("强度和明亮度需在 0 至 100 之间。");
  const samples = new Float32Array(Math.round(duration * sampleRate));
  const random = randomSource(seed);
  const strength = intensity / 100;
  if (id !== "click" && id !== "shutter") ambience(samples, id, strength, random);
  transients(samples, id, strength, random);
  const cutoff = 0.06 + 0.94 * (brightness / 100) ** 2;
  const fade = Math.round(0.008 * sampleRate);
  let low = 0,
    peak = 0;
  for (let i = 0; i < samples.length; i++) {
    low += cutoff * (samples[i] - low);
    samples[i] = low * Math.min(1, i / fade, (samples.length - i - 1) / fade);
    peak = Math.max(peak, Math.abs(samples[i]));
  }
  const level = (id === "white" ? 0.34 : 0.79) * (0.15 + strength * 0.85);
  const scale = level / Math.max(peak, 1e-6);
  for (let i = 0; i < samples.length; i++) samples[i] *= scale;
  return samples;
}

export function wavePeaks(samples, count) {
  const peaks = new Float32Array(count);
  for (let i = 0; i < samples.length; i++) {
    const bucket = Math.floor((i * count) / samples.length);
    peaks[bucket] = Math.max(peaks[bucket], Math.abs(samples[i]));
  }
  return peaks;
}

export function encodeWav(samples) {
  const size = samples.length * 2;
  const view = new DataView(new ArrayBuffer(44 + size));
  function tag(offset, text) {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
  }
  tag(0, "RIFF");
  view.setUint32(4, 36 + size, true);
  tag(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  tag(36, "data");
  view.setUint32(40, size, true);
  for (let i = 0; i < samples.length; i++)
    view.setInt16(44 + i * 2, Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767), true);
  return view.buffer;
}
