/** Bidirectional color conversions (HEX/RGB/HSL/HSV/OKLCH/OKLAB/Display P3) for Paper ColorPicker & format menu. */

export interface Rgba {
  r: number // 0..1
  g: number // 0..1
  b: number // 0..1
  a: number // 0..1
}

export interface Rgb {
  r: number
  g: number
  b: number
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v))
const srgbToLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4))
const linearToSrgb = (c: number) => {
  const x = clamp01(c)
  return x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - 0.055
}

export function parseHexColor(value: string): Rgb | null {
  const parsed = parseColor(value)
  return parsed ? { r: parsed.r, g: parsed.g, b: parsed.b } : null
}

export function parseColor(value: string): Rgba | null {
  const color = parseCssColor(value)
  return color && Object.values(color).every(Number.isFinite) ? color : null
}

function parseCssColor(value: string): Rgba | null {
  const s = value.trim()
  if (!s) return null
  if (s.toLowerCase() === 'transparent') return { r: 0, g: 0, b: 0, a: 0 }

  const hexM = /^#([0-9a-fA-F]{3,8})$/.exec(s)
  if (hexM) {
    const h = hexM[1]
    if (h.length === 3 || h.length === 4) {
      const r = parseInt(h[0] + h[0], 16) / 255
      const g = parseInt(h[1] + h[1], 16) / 255
      const b = parseInt(h[2] + h[2], 16) / 255
      const a = h.length === 4 ? parseInt(h[3] + h[3], 16) / 255 : 1
      return { r, g, b, a }
    }
    if (h.length === 6 || h.length === 8) {
      const r = parseInt(h.slice(0, 2), 16) / 255
      const g = parseInt(h.slice(2, 4), 16) / 255
      const b = parseInt(h.slice(4, 6), 16) / 255
      const a = h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1
      return { r, g, b, a }
    }
  }

  const rgbM = /^rgba?\(([^)]+)\)$/i.exec(s)
  if (rgbM) {
    const parts = rgbM[1].replace(/\//g, ' ').split(/[\s,]+/).filter(Boolean)
    if (parts.length >= 3) {
      const p = (v: string) => (v.endsWith('%') ? parseFloat(v) / 100 : parseFloat(v) / 255)
      const aRaw = parts[3]
      const a = aRaw == null ? 1 : aRaw.endsWith('%') ? parseFloat(aRaw) / 100 : parseFloat(aRaw)
      return { r: clamp01(p(parts[0])), g: clamp01(p(parts[1])), b: clamp01(p(parts[2])), a: clamp01(a) }
    }
  }

  const hslM = /^hsla?\(([^)]+)\)$/i.exec(s)
  if (hslM) {
    const parts = hslM[1].replace(/\//g, ' ').split(/[\s,]+/).filter(Boolean)
    if (parts.length >= 3) {
      const h = ((parseFloat(parts[0]) % 360) + 360) % 360
      const sat = clamp01(parseFloat(parts[1]) / 100)
      const lit = clamp01(parseFloat(parts[2]) / 100)
      const aRaw = parts[3]
      const a = aRaw == null ? 1 : aRaw.endsWith('%') ? parseFloat(aRaw) / 100 : parseFloat(aRaw)
      const c = (1 - Math.abs(2 * lit - 1)) * sat
      const x = c * (1 - Math.abs(((h / 60) % 2) - 1))
      const m = lit - c / 2
      let [r1, g1, b1] = [0, 0, 0]
      if (h < 60) [r1, g1, b1] = [c, x, 0]
      else if (h < 120) [r1, g1, b1] = [x, c, 0]
      else if (h < 180) [r1, g1, b1] = [0, c, x]
      else if (h < 240) [r1, g1, b1] = [0, x, c]
      else if (h < 300) [r1, g1, b1] = [x, 0, c]
      else [r1, g1, b1] = [c, 0, x]
      return { r: clamp01(r1 + m), g: clamp01(g1 + m), b: clamp01(b1 + m), a: clamp01(a) }
    }
  }

  const oklchM = /^oklch\(([^)]+)\)$/i.exec(s)
  if (oklchM) {
    const parts = oklchM[1].replace(/\//g, ' ').split(/[\s,]+/).filter(Boolean)
    if (parts.length >= 3) {
      const L = parts[0].endsWith('%') ? parseFloat(parts[0]) / 100 : parseFloat(parts[0])
      const C = parseFloat(parts[1])
      const H = (parseFloat(parts[2]) * Math.PI) / 180
      const aLab = C * Math.cos(H)
      const bLab = C * Math.sin(H)
      const aRaw = parts[3]
      const alpha = aRaw == null ? 1 : aRaw.endsWith('%') ? parseFloat(aRaw) / 100 : parseFloat(aRaw)
      return { ...oklabToSrgb(L, aLab, bLab), a: clamp01(alpha) }
    }
  }

  const oklabM = /^oklab\(([^)]+)\)$/i.exec(s)
  if (oklabM) {
    const parts = oklabM[1].replace(/\//g, ' ').split(/[\s,]+/).filter(Boolean)
    if (parts.length >= 3) {
      const L = parts[0].endsWith('%') ? parseFloat(parts[0]) / 100 : parseFloat(parts[0])
      const aLab = parseFloat(parts[1])
      const bLab = parseFloat(parts[2])
      const aRaw = parts[3]
      const alpha = aRaw == null ? 1 : aRaw.endsWith('%') ? parseFloat(aRaw) / 100 : parseFloat(aRaw)
      return { ...oklabToSrgb(L, aLab, bLab), a: clamp01(alpha) }
    }
  }

  const p3M = /^color\(display-p3\s+([^)]+)\)$/i.exec(s)
  if (p3M) {
    const parts = p3M[1].replace(/\//g, ' ').split(/[\s,]+/).filter(Boolean)
    if (parts.length >= 3) {
      const pr = srgbToLinear(parseFloat(parts[0]))
      const pg = srgbToLinear(parseFloat(parts[1]))
      const pb = srgbToLinear(parseFloat(parts[2]))
      const lr = 1.2249401 * pr - 0.2249404 * pg - 0.0000001 * pb
      const lg = -0.0420569 * pr + 1.0420571 * pg
      const lb = -0.0196376 * pr - 0.0786361 * pg + 1.0982735 * pb
      const aRaw = parts[3]
      const alpha = aRaw == null ? 1 : aRaw.endsWith('%') ? parseFloat(aRaw) / 100 : parseFloat(aRaw)
      return { r: linearToSrgb(lr), g: linearToSrgb(lg), b: linearToSrgb(lb), a: clamp01(alpha) }
    }
  }

  return null
}

function oklabToSrgb(L: number, a: number, b: number): Rgb {
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b
  const s_ = L - 0.0894841775 * a - 1.291485548 * b
  const l = l_ * l_ * l_
  const m = m_ * m_ * m_
  const s = s_ * s_ * s_
  const lr = +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s
  const lg = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s
  const lb = -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s
  return { r: linearToSrgb(lr), g: linearToSrgb(lg), b: linearToSrgb(lb) }
}

export function rgbaToHex({ r, g, b, a = 1 }: Rgba): string {
  const h = (n: number) => Math.round(clamp01(n) * 255).toString(16).padStart(2, '0')
  const base = `#${h(r)}${h(g)}${h(b)}`
  return a < 0.996 ? `${base}${h(a)}` : base
}

export function rgbToHsv({ r, g, b }: Rgb): { h: number; s: number; v: number } {
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const d = max - min
  let h = 0
  if (d !== 0) {
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6
    else if (max === g) h = ((b - r) / d + 2) / 6
    else h = ((r - g) / d + 4) / 6
  }
  const s = max === 0 ? 0 : d / max
  return { h: h * 360, s, v: max }
}

export function hsvToRgb(hDeg: number, s: number, v: number): Rgb {
  const h = ((hDeg % 360) + 360) % 360
  const c = v * s
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1))
  const m = v - c
  let [r1, g1, b1] = [0, 0, 0]
  if (h < 60) [r1, g1, b1] = [c, x, 0]
  else if (h < 120) [r1, g1, b1] = [x, c, 0]
  else if (h < 180) [r1, g1, b1] = [0, c, x]
  else if (h < 240) [r1, g1, b1] = [0, x, c]
  else if (h < 300) [r1, g1, b1] = [x, 0, c]
  else [r1, g1, b1] = [c, 0, x]
  return { r: r1 + m, g: g1 + m, b: b1 + m }
}

export function rgbToHsl({ r, g, b }: Rgb) {
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const l = (max + min) / 2
  const d = max - min
  let h = 0
  let s = 0
  if (d !== 0) {
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6
    else if (max === g) h = ((b - r) / d + 2) / 6
    else h = ((r - g) / d + 4) / 6
  }
  return { h: h * 360, s: s * 100, l: l * 100 }
}

function toHsl(color: Rgba): string {
  const { h, s, l } = rgbToHsl(color)
  const { a } = color
  if (a < 0.996) {
    return `hsla(${Math.round(h)}, ${Math.round(s)}%, ${Math.round(l)}%, ${Math.round(a * 100) / 100})`
  }
  return `hsl(${Math.round(h)}, ${Math.round(s)}%, ${Math.round(l)}%)`
}

function toOklab({ r, g, b }: Rgb): { l: number; a: number; b: number } {
  const lr = srgbToLinear(r)
  const lg = srgbToLinear(g)
  const lb = srgbToLinear(b)
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb)
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb)
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb)
  return {
    l: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    a: 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    b: 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  }
}

const round3 = (n: number) => Math.round(n * 1000) / 1000

export function rgbToOklch(rgb: Rgb) {
  const { l, a, b } = toOklab(rgb)
  const c = Math.hypot(a, b)
  const h = c < 1e-7 ? 0 : (Math.atan2(b, a) * 180 / Math.PI + 360) % 360
  return { l, c, h }
}

/** Retain wide-gamut channels when the source already uses Display P3. */
export function displayP3Channels(value: string, rgba: Rgba): Rgb {
  const match = /^color\(display-p3\s+([^)]+)\)$/i.exec(value.trim())
  if (match) {
    const [r, g, b] = match[1].split(/[\s,\/]+/).slice(0, 3).map((part) => clamp01(parseFloat(part)))
    if ([r, g, b].every(Number.isFinite)) return { r, g, b }
  }
  const lr = srgbToLinear(rgba.r)
  const lg = srgbToLinear(rgba.g)
  const lb = srgbToLinear(rgba.b)
  const pr = 0.8224621 * lr + 0.177538 * lg
  const pg = 0.0331941 * lr + 0.9668058 * lg
  const pb = 0.0170827 * lr + 0.0723974 * lg + 0.9105199 * lb
  return { r: linearToSrgb(pr), g: linearToSrgb(pg), b: linearToSrgb(pb) }
}

export function displayP3Color({ r, g, b, a }: Rgba): string {
  const alpha = a < 0.996 ? ` / ${Math.round(a * 100)}%` : ''
  return `color(display-p3 ${round3(r)} ${round3(g)} ${round3(b)}${alpha})`
}

export function formatColorFormats(value: string): { label: string; text: string }[] {
  const rgba = parseColor(value)
  if (!rgba) return [{ label: 'HEX', text: value }]
  const { a, b } = toOklab(rgba)
  const { l, c, h } = rgbToOklch(rgba)
  const alphaSuffix = rgba.a < 0.996 ? ` / ${Math.round(rgba.a * 100)}%` : ''
  return [
    { label: 'HEX', text: rgbaToHex(rgba).toUpperCase() },
    {
      label: 'RGB',
      text: rgba.a < 0.996
        ? `rgba(${Math.round(rgba.r * 255)}, ${Math.round(rgba.g * 255)}, ${Math.round(rgba.b * 255)}, ${Math.round(rgba.a * 100) / 100})`
        : `rgb(${Math.round(rgba.r * 255)}, ${Math.round(rgba.g * 255)}, ${Math.round(rgba.b * 255)})`,
    },
    { label: 'HSL', text: toHsl(rgba) },
    {
      label: 'OKLCH',
      text: `oklch(${round3(l)} ${round3(c)} ${round3(h)}${alphaSuffix})`,
    },
    {
      label: 'OKLAB',
      text: `oklab(${round3(l)} ${round3(a)} ${round3(b)}${alphaSuffix})`,
    },
    {
      label: 'Display P3',
      text: displayP3Color({ ...displayP3Channels(value, rgba), a: rgba.a }),
    },
  ]
}
