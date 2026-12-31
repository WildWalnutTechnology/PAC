import { SaxesParser } from 'saxes'
import svgPath from 'svgpath'

// Keep unsupported artwork intact as an SVG image. Never insert user markup into the page.
const primitives = new Set(['path', 'line', 'polygon', 'polyline', 'rect', 'ellipse', 'circle'])
const round = (n) => Math.round(n * 1000) / 1000
const size = (s) => typeof s === 'string' && /^(?:\d+\.?\d*|\.\d+)(?:px)?$/.test(s) ? parseFloat(s) : undefined
const numbers = (s) => s?.trim().split(/[\s,]+/).map(Number) ?? []
const number = (v, fallback = 0) => v == null ? fallback : Number(String(v).replace(/px$/, ''))
const invalid = () => { throw new Error('invalid_svg') }
const unsupported = () => { throw new Error('external_svg') }

function geometry(tag, a) {
  const x = number(a.x), y = number(a.y)
  if (tag === 'path') return a.d
  if (tag === 'line') return 'M' + [number(a.x1), number(a.y1)] + 'L' + [number(a.x2), number(a.y2)]
  if (tag === 'polygon' || tag === 'polyline') return 'M' + a.points + (tag === 'polygon' ? 'z' : '')
  if (tag === 'rect') {
    const w = number(a.width), h = number(a.height)
    const rx = Math.min(w / 2, number(a.rx ?? a.ry)), ry = Math.min(h / 2, number(a.ry ?? a.rx))
    if (!(w > 0 && h > 0)) return null
    if (!rx || !ry) return 'M' + [x, y] + 'h' + w + 'v' + h + 'h' + -w + 'z'
    const arc = 'a' + [rx, ry, 0, 0, 1] + ' '
    return 'M' + [x + rx, y] + 'h' + (w - rx * 2) + arc + [rx, ry] +
      'v' + (h - 2 * ry) + arc + [-rx, ry] + 'h' + (2 * rx - w) + arc + [-rx, -ry] +
      'v' + (2 * ry - h) + arc + [rx, -ry] + 'z'
  }
  const cx = number(a.cx), cy = number(a.cy), rx = number(a.r ?? a.rx), ry = number(a.r ?? a.ry)
  if (!(rx > 0 && ry > 0)) return null
  const arc = 'A' + [rx, ry, 0, 1, 0] + ' '
  return 'M' + [cx - rx, cy] + arc + [cx + rx, cy] + arc + [cx - rx, cy] + 'z'
}

// True Bézier extrema give a useful selection box even when handles are far outside the curve.
function extrema(a, b, c, d) {
  const A = -a + 3 * b - 3 * c + d
  const B = 2 * (a - 2 * b + c)
  const C = b - a
  const det = B * B - 4 * A * C
  if (det < 0) return []
  const roots = Math.abs(A) < 1e-8 ? [-C / B] : [(-B + Math.sqrt(det)) / (2 * A), (-B - Math.sqrt(det)) / (2 * A)]
  return roots.filter((t) => t > 0 && t < 1).map((t) => {
    const u = 1 - t
    return u ** 3 * a + 3 * u * u * t * b + 3 * u * t * t * c + t ** 3 * d
  })
}

function curve(d, transform) {
  const path = svgPath(d)
  if (path.err) return null
  const points = []
  let closed = false, valid = true
  path.abs().unshort().unarc().transform(transform).round(4).iterate(([op, ...v], i, x, y) => {
    if (closed || (i && op === 'M') || v.some((n) => !Number.isFinite(n))) valid = false
    if (op === 'M' || op === 'L') points.push({ x: v[0], y: v[1] })
    else if (op === 'H') points.push({ x: v[0], y })
    else if (op === 'V') points.push({ x, y: v[0] })
    else if (op === 'C') {
      points.at(-1).handleOut = { x: v[0], y: v[1] }
      points.push({ x: v[4], y: v[5], handleIn: { x: v[2], y: v[3] } })
    } else if (op === 'Q') {
      points.at(-1).handleOut = { x: (x + v[0] * 2) / 3, y: (y + v[1] * 2) / 3 }
      points.push({ x: v[2], y: v[3], handleIn: { x: (v[2] + v[0] * 2) / 3, y: (v[3] + v[1] * 2) / 3 } })
    } else if (op === 'Z' || op === 'z') closed = true
    else valid = false
  })
  if (!valid || points.length < 2 || points.length > 4096) return null
  if (closed && points.length > 3 && points[0].x === points.at(-1).x && points[0].y === points.at(-1).y) {
    const last = points.pop()
    if (last.handleIn) points[0].handleIn = last.handleIn
  }
  const range = (key) => {
    const values = points.map((p) => p[key])
    for (let i = 0; i < points.length - (closed ? 0 : 1); i++) {
      const a = points[i], b = points[(i + 1) % points.length]
      if (a.handleOut || b.handleIn) values.push(...extrema(a[key], (a.handleOut ?? a)[key], (b.handleIn ?? b)[key], b[key]))
    }
    const min = Math.min(...values)
    return [round(min), Math.max(1, round(Math.max(...values) - min))]
  }
  const [x, width] = range('x'), [y, height] = range('y')
  for (const p of points) {
    for (const q of [p, p.handleIn, p.handleOut]) {
      if (!q) continue
      q.x = round(q.x - x)
      q.y = round(q.y - y)
    }
  }
  return { x, y, width, height, points, closed }
}

function viewport(attrs, requested) {
  let [left, top, w, h] = numbers(attrs.viewBox ?? attrs.viewbox)
  const nativeW = size(attrs.width), nativeH = size(attrs.height)
  const ratio = w > 0 && h > 0 ? w / h : (nativeW ?? 1) / (nativeH ?? 1)
  if (attrs.viewBox && (![left, top, w, h].every(Number.isFinite) || w <= 0 || h <= 0)) invalid()
  const width = requested?.width ?? nativeW ?? (nativeH ? nativeH * ratio : w ?? 240)
  const height = requested?.height ?? nativeH ?? (nativeW ? nativeW / ratio : h ?? 240)
  if (![width, height].every((n) => n > 0 && n <= 32768)) invalid()
  if (!w || !h) { left = top = 0; w = width; h = height }
  const free = attrs.preserveAspectRatio === 'none'
  const fit = Math.min(width / w, height / h)
  const sx = free ? width / w : fit, sy = free ? height / h : fit
  const matrix = [sx, 0, 0, sy, (width - w * sx) / 2 - left * sx, (height - h * sy) / 2 - top * sy]
  return { width, height, transform: 'matrix(' + matrix + ')', fit }
}

function checkResource(value) {
  if (/javascript:|@import|url\(\s*["']?(?!#|["']#)/i.test(value)) unsupported()
}

// A native path has one scalar pen width. If the transform stretches or
// shears the pen, keep the original SVG so the browser can render it exactly.
function strokeScale(transform) {
  const basis = []
  svgPath('M0 0L1 0L0 1').transform(transform).iterate(([, x, y]) => { basis.push([x, y]) })
  const [[x, y], [a, b], [c, d]] = basis
  const sx = Math.hypot(a - x, b - y), sy = Math.hypot(c - x, d - y)
  const dot = (a - x) * (c - x) + (b - y) * (d - y)
  return Math.abs(sx - sy) < 1e-6 && Math.abs(dot) < 1e-6 ? sx : NaN
}

function splitStrokes(d, paint, opacity) {
  // Filled contours may form holes and transparent strokes can overlap.
  if (paint.fill !== 'none' || !paint.stroke || Number(opacity ?? 1) !== 1 || !/[mM].*[mM]/s.test(d)) return [d]
  const path = svgPath(d)
  return path.err ? [] : path.abs().toString().split(/(?=M)/)
}

// Generated drawings must be safe as native paint values as well as <img> sources.
// Rich user imports still have the option to keep a whole SVG.
const drawingAttributes = new Set([
  'xmlns', 'version', 'role', 'aria-label', 'aria-labelledby', 'viewBox', 'width', 'height', 'id', 'data-name', 'd', 'points',
  'x', 'y', 'x1', 'x2', 'y1', 'y2', 'r', 'rx', 'ry', 'cx', 'cy', 'transform',
  'fill', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin', 'opacity',
])
function checkDrawing(tag, attrs) {
  if (!primitives.has(tag) && !['svg', 'g', 'title', 'desc'].includes(tag)) unsupported()
  for (const [key, value] of Object.entries(attrs)) {
    if (!drawingAttributes.has(key)) unsupported()
    if (key === 'xmlns' && value !== 'http://www.w3.org/2000/svg') unsupported()
    if ((key === 'fill' || key === 'stroke') && !/^(?:#[\da-f]{3,4}|#[\da-f]{6}(?:[\da-f]{2})?|[a-z]+)$/i.test(value)) unsupported()
    if (key === 'stroke-linecap' && !/^(butt|round|square)$/.test(value)) unsupported()
    if (key === 'stroke-linejoin' && !/^(miter|round|bevel)$/.test(value)) unsupported()
    if (key === 'opacity' && !Number.isFinite(Number(value))) invalid()
    if (key === 'transform' && !/^(?:(?:translate|rotate|matrix|scale|skew[XY])\([\dEe.,+\s-]+\)[\s,]*)+$/.test(value)) invalid()
  }
}

/** Parse once for the canvas dialog, paste, HTML import and MCP. The image fallback never loads as HTML. */
export function inspectSvg(source, requested, generated = false) {
  const markup = source.trim().replace(/^<\?xml[^>]*>\s*/i, '')
  if (!/^<svg[\s>]/.test(markup) || markup.length > 2_000_000) invalid()
  const parser = new SaxesParser()
  let view, count = 0, editable = true
  const layers = [], stack = []
  parser.on('doctype', unsupported)
  parser.on('processinginstruction', unsupported)
  parser.on('error', invalid)
  parser.on('text', (text) => { if (stack.at(-1)?.tag === 'style') checkResource(text) })
  parser.on('opentag', ({ name, attributes }) => {
    if (++count > 8192 || stack.length > 128) invalid()
    if (generated) {
      if (count > 256 || stack.length > 16) invalid()
      checkDrawing(name, attributes)
    }
    const tag = name.toLowerCase().split(':').at(-1)
    if (['script', 'foreignobject', 'iframe', 'object', 'embed', 'audio', 'video'].includes(tag)) unsupported()
    for (const [key, value] of Object.entries(attributes)) {
      if (/^on/i.test(key)) unsupported()
      if (/(?:^|:)href$/i.test(key) && !/^(?:#|data:image\/(?:png|gif|webp|jpeg);base64,)/i.test(value)) unsupported()
      checkResource(value)
    }
    const parent = stack.at(-1)
    if (!parent) view = viewport(attributes, requested)
    const a = { ...attributes }
    for (const rule of (a.style ?? '').split(';')) {
      const i = rule.indexOf(':')
      if (i > 0) a[rule.slice(0, i).trim()] = rule.slice(i + 1).trim()
    }
    const paint = { ...parent?.paint }
    for (const key of ['color', 'fill', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin', 'stroke-dasharray', 'stroke-dashoffset']) {
      if (a[key] !== undefined) paint[key] = a[key]
    }
    const transform = (parent?.transform ?? view.transform) + ' ' + (a.transform ?? '')
    stack.push({ tag, paint, transform })
    if (tag === 'title' || tag === 'desc') return
    if ((parent && tag === 'svg') || a.class || a.mask || a.filter || a['clip-path'] || a['fill-opacity'] || a['stroke-opacity'] ||
      /url\(|var\(/i.test((paint.fill ?? '') + (paint.stroke ?? '')) || a.display === 'none' || a.visibility === 'hidden' ||
      (a.preserveAspectRatio && !/^(none|xMidYMid(?: meet)?)$/.test(a.preserveAspectRatio))) editable = false
    if (tag === 'svg' || tag === 'g') {
      if (a.opacity != null && a.opacity !== '1') editable = false
      return
    }
    if (!editable || !primitives.has(tag) || layers.length >= 512) { editable = false; return }
    const d = geometry(tag, a)
    const parts = d ? splitStrokes(d, paint, a.opacity) : []
    if (!parts.length || layers.length + parts.length > 512) { editable = false; return }
    const color = (value) => /^currentcolor$/i.test(value) ? paint.color ?? '#000000' : value
    const stroke = paint.stroke && paint.stroke !== 'none' ? color(paint.stroke) : undefined
    const layer = {
      name: a['data-name'] || a.id || tag[0].toUpperCase() + tag.slice(1),
      kind: 'vector', visible: true, clip: false,
      fill: paint.fill === 'none' ? 'transparent' : color(paint.fill ?? '#000000'),
    }
    if (stroke) {
      const scale = a['vector-effect'] === 'non-scaling-stroke' ? 1 : strokeScale(transform)
      layer.stroke = stroke
      layer.strokeWidth = round(number(paint['stroke-width'], 1) * scale)
      if (!Number.isFinite(layer.strokeWidth)) { editable = false; return }
      if (paint['stroke-linecap']) layer.strokeCap = paint['stroke-linecap']
      if (paint['stroke-linejoin']) layer.strokeJoin = paint['stroke-linejoin']
      if (paint['stroke-dasharray'] && paint['stroke-dasharray'] !== 'none') layer.strokeDash = numbers(paint['stroke-dasharray']).map((n) => round(n * scale))
      if (paint['stroke-dashoffset']) layer.strokeDashOffset = round(number(paint['stroke-dashoffset']) * scale)
    }
    if (a.opacity !== undefined) layer.opacity = Math.max(0, Math.min(1, Number(a.opacity)))
    for (const [index, part] of parts.entries()) {
      const path = curve(part, transform)
      if (!path) { editable = false; return }
      const name = parts.length > 1 ? layer.name + ' ' + (index + 1) : layer.name
      layers.push({ ...layer, ...path, children: [], name })
    }
  })
  parser.on('closetag', () => { stack.pop() })
  parser.write(markup).close()
  if (!view) invalid()
  if (generated && (!editable || !layers.length || view.width > 4096 || view.height > 4096 ||
    layers.some((l) => [l.x, l.y, l.width, l.height, l.strokeWidth ?? 0].some((n) => !(Math.abs(n) <= 32768))))) invalid()
  const svg = markup.replace(/^<svg\b[^>]*>/, (tag) => {
    const attributes = []
    if (!/\sxmlns\s*=/.test(tag)) attributes.push('xmlns="http://www.w3.org/2000/svg"')
    if (!/\swidth\s*=/.test(tag)) attributes.push('width="' + view.width + '"')
    if (!/\sheight\s*=/.test(tag)) attributes.push('height="' + view.height + '"')
    return attributes.length ? tag.replace(/^<svg/, '<svg ' + attributes.join(' ')) : tag
  })
  return { width: view.width, height: view.height, src: 'data:image/svg+xml,' + encodeURIComponent(svg), layers: editable ? layers : [] }
}

export function unpackSvg(nodes, frame, layers, newId) {
  if (!layers.length) return
  frame.kind = 'frame'
  frame.clip = true
  frame.fill ??= 'transparent'
  delete frame.imageSrc
  delete frame.imageFit
  frame.children = layers.map((shape) => {
    const id = newId()
    nodes[id] = { ...shape, id, parentId: frame.id }
    return id
  })
}
