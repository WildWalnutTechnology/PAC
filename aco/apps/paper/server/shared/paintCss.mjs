/** CSS `<color-hint>` interpolation hint between two stops, matching Paper's midpoint. */
function stopSequence(stops) {
  const parts = []
  for (let i = 0; i < stops.length; i++) {
    const stop = stops[i]
    parts.push(`${stop.color} ${round(stop.position * 100)}%`)
    const next = stops[i + 1]
    if (next && stop.midpoint != null && stop.midpoint !== 0.5) {
      const hint = stop.position + (next.position - stop.position) * stop.midpoint
      parts.push(`${round(hint * 100)}%`)
    }
  }
  return parts.join(', ')
}

function round(value) {
  return Math.round(value * 100) / 100
}

/** Paper gradient interpolation → CSS `in <space>` / `in oklch <dir> hue`. */
function interpolationCss(fill) {
  const i = fill.interpolation
  if (!i || i === 'oklab') return ' in oklab'
  if (i === 'oklch') return ' in oklch'
  return ` in oklch ${i.slice(6)} hue`
}

export function fillToCss(fill) {
  if (!fill || fill.isVisible === false) return null
  if (fill.type === 'solid') return `linear-gradient(${fill.color ?? '#dddddd'} 0 0)`
  if (fill.raw) return fill.raw
  if (fill.type === 'gradient') {
    const stops = stopSequence(fill.stops ?? [])
    const shape = fill.shape ?? 'linear'
    const interp = interpolationCss(fill)
    if (shape === 'linear') return `linear-gradient(${fill.angle ?? 180}deg${interp}, ${stops})`
    const center = fill.center ?? { x: 0.5, y: 0.5 }
    const at = `at ${round(center.x * 100)}% ${round(center.y * 100)}%`
    if (shape === 'radial') return `radial-gradient(ellipse ${round((fill.length ?? 1) * 50)}% ${round((fill.length ?? 1) * 50)}% ${at}${interp}, ${stops})`
    return `conic-gradient(from ${fill.angle ?? 0}deg ${at}${interp}, ${stops})`
  }
  if (fill.type === 'image' && fill.imageSrc) {
    const fit = fill.imageFit ?? 'fill'
    const size = fit === 'cover' ? 'cover' : fit === 'contain' ? 'contain' : '100% 100%'
    return `url("${fill.imageSrc.replace(/"/g, '%22')}") center / ${size} no-repeat`
  }
  if (fill.type === 'pattern') return patternCss(fill)
  return null
}

const noiseSvg = (color) =>
  `url("data:image/svg+xml;utf8,` +
  encodeURIComponent(
    `<svg xmlns='http://www.w3.org/2000/svg' width='120' height='120'><filter id='n'><feTurbulence type='fractalNoise' baseFrequency='0.9' numOctaves='2' stitchTiles='stitch'/><feColorMatrix values='0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0.7 0' result='alpha'/><feFlood flood-color='${color.replace(/[&<>']/g, '')}'/><feComposite in2='alpha' operator='in'/></filter><rect width='120' height='120' filter='url(#n)'/></svg>`,
  ).replace(/'/g, '%27') +
  `")`

/** Paper shader approximations: tiling pattern fills rendered via CSS backgrounds. */
function patternCss(fill) {
  const c = fill.color ?? '#000000'
  const s = Math.max(4, fill.patternSize ?? 12)
  switch (fill.pattern ?? 'dot-grid') {
    case 'lines':
      return `repeating-linear-gradient(0deg, transparent 0 ${s - 1.5}px, ${c} ${s - 1.5}px ${s}px)`
    case 'halftone': {
      const r = round(s * 0.35)
      return `radial-gradient(circle at center, ${c} ${r}px, transparent ${r + 0.6}px) 0 0/${s}px ${s}px repeat`
    }
    case 'noise':
      return `${noiseSvg(c)} 0 0/120px repeat`
    default: {
      const r = Math.max(0.8, round(s * 0.14))
      return `radial-gradient(circle at center, ${c} ${r}px, transparent ${r + 0.6}px) 0 0/${s}px ${s}px repeat`
    }
  }
}
