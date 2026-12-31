import { insideBorder, setAxisSizing } from './autoLayout.mjs'
import { dropOverridden } from './nodeCss.mjs'

const round = (v) => Math.round(v * 10000) / 10000

export function isFlowItem(doc, node) {
  const parent = node.parentId ? doc.nodes[node.parentId] : undefined
  return !!(parent?.layout || parent?.grid) && !node.absoluteInFlex
}

const axes = [
  ['width', 'x', 'left', 'constraintsX', 'pinWidth'],
  ['height', 'y', 'top', 'constraintsY', 'pinHeight'],
]

const fraction = pin => pin === 'center' ? 0.5 : pin === 'right' || pin === 'bottom' ? 1 : 0

// The browser can resize a frame without writing the file (fill, grid, fit,
// min/max, wrapping). Resolve from the original rectangle on every layout.
export function pinnedRect(node, parent, outer) {
  const { x, y, width, height } = node
  const rect = { x, y, width, height }
  for (const [dim, pos, , key, base] of axes) {
    const delta = outer[dim] - (node[base] ?? parent[dim])
    if (node[key] === 'stretch') rect[dim] = Math.max(1, round(node[dim] + delta))
    else if (fraction(node[key])) rect[pos] = round(node[pos] + delta * fraction(node[key]))
  }
  return rect
}

// Absolutely positioned CSS percentages resolve against the padding box.
// Keep the reference in border-box units, like resizeBox and the inspector.
export function pinCss(node, parent) {
  if (!parent || (!node.constraintsX && !node.constraintsY) ||
      ((parent.layout || parent.grid) && !node.absoluteInFlex)) return
  const inner = insideBorder(parent, parent)
  const css = {}
  for (const [dim, pos, side, key, base] of axes) {
    const stretch = node[key] === 'stretch'
    const factor = stretch ? 1 : fraction(node[key])
    if (!factor) continue
    const basis = (node[base] ?? parent[dim]) - (parent[dim] - inner[dim])
    const offset = round(node[stretch ? dim : pos] - basis * factor)
    const value = `calc(${factor * 100}% ${offset < 0 ? '-' : '+'} ${Math.abs(offset)}px)`
    css[stretch ? dim : side] = stretch ? `max(1px, ${value})` : value
  }
  return css
}

/** Changing pins in a filled card must preserve the currently visible box.
 * Capture a new reference only on edited axes, never on read or preview. */
export function rebasePins(doc, node, parentRect, patch) {
  const parent = doc.nodes[node.parentId]
  if (!parent || !parentRect || isFlowItem(doc, node)) return
  const current = pinnedRect(node, parent, parentRect)
  const size = {}
  for (const [dim, pos, , key, base] of axes) {
    if (!(key in patch || (node[key] && (pos in patch || dim in patch)))) continue
    const next = key in patch ? patch[key] : node[key]
    if (current[dim] !== node[dim]) size[dim] = current[dim]
    node[pos] = current[pos]
    if ((fraction(next) || next === 'stretch') && Math.abs(parentRect[dim] - parent[dim]) > 0.01) {
      node[base] = round(parentRect[dim])
    } else delete node[base]
    if (key in patch) node.css = dropOverridden(node.css, { [pos]: 0, ...(next === 'stretch' && { [dim]: 0 }) })
  }
  if (Object.keys(size).length) resizeBox(doc, node, { ...node }, size)
}

function pointsAt(points, sx, sy) {
  const point = (p) => ({ x: round(p.x * sx), y: round(p.y * sy) })
  return points.map((p) => ({
    ...p, ...point(p),
    ...(p.handleIn && { handleIn: point(p.handleIn) }),
    ...(p.handleOut && { handleOut: point(p.handleOut) }),
  }))
}

/** Resize the box, reflow layout children, and propagate pinned edges through free frames.
 * For a pointer drag, every tick is measured against the same immutable document. */
export function resizeBox(doc, node, start, next, source = doc) {
  const flow = isFlowItem(doc, node)
  const initial = source.nodes[node.id]
  const width = initial.width, height = initial.height
  const changed = []
  for (const dim of ['width', 'height']) {
    if (!Number.isFinite(next[dim])) continue
    const axis = dim === 'width' ? 'w' : 'h'
    setAxisSizing(node, axis, 'fixed', next[dim], flow)
    const parent = doc.nodes[node.parentId]
    if (flow && node.alignSelf === 'stretch' && (parent.grid || (dim === 'width') === (parent.layout.direction === 'column'))) {
      node.alignSelf = 'start'
    }
    changed.push(dim)
    // A direct drag on a stretched item starts at its rendered size.
    const pin = dim === 'width' ? 'constraintsX' : 'constraintsY'
    const base = dim === 'width' ? 'pinWidth' : 'pinHeight'
    const previous = dim === 'width' ? width : height
    if (!flow && parent && initial[pin] === 'stretch' && Math.abs(start[dim] - previous) > 0.01) {
      node[base] = round((initial[base] ?? parent[dim]) + start[dim] - previous)
    }
  }
  if (initial.points) node.points = pointsAt(initial.points, next.width != null && width ? node.width / width : 1, next.height != null && height ? node.height / height : 1)
  for (const id of node.children ?? []) {
    const child = doc.nodes[id]
    if (!child || isFlowItem(doc, child)) continue
    const from = source.nodes[id]
    const stretch = {}
    for (const dim of changed) {
      const pos = dim === 'width' ? 'x' : 'y'
      const pin = dim === 'width' ? child.constraintsX : child.constraintsY
      const base = dim === 'width' ? 'pinWidth' : 'pinHeight'
      const delta = node[dim] - (from[base] ?? (dim === 'width' ? width : height))
      delete child[base]
      if (pin === 'right' || pin === 'bottom' || pin === 'center') {
        child[pos] = round(from[pos] + fraction(pin) * delta)
        child.css = dropOverridden(child.css, { [pos]: child[pos] })
      } else if (pin === 'stretch') stretch[dim] = from[dim] + delta
    }
    if (Object.keys(stretch).length) resizeBox(doc, child, { ...from }, stretch, source)
  }
}

/** Resize an isolated artboard for review. Its siblings and the original document are untouched. */
export function previewDocument(doc, id, width) {
  if (width === undefined) return doc
  const board = doc.nodes[id]
  if (!board || board.parentId || board.kind !== 'frame') throw new Error('Select a top-level frame for responsive preview.')
  if (!Number.isInteger(width) || width < 100 || width > 7680) throw new Error('Preview width must be 100–7680 px.')
  const nodes = { ...doc.nodes }
  const clone = (key) => {
    const n = nodes[key]
    if (!n || doc.nodes[key] !== n) return
    nodes[key] = { ...n, ...(n.layout && { layout: { ...n.layout } }) }
    for (const child of n.children ?? []) clone(child)
  }
  clone(id)
  const copy = { ...doc, nodes }
  resizeBox(copy, nodes[id], board, { width }, doc)
  return copy
}

// CSS lengths only. Keep relative units, percentages, quoted names and URL data intact.
function scaleCss(value, factor) {
  if (typeof value !== 'string' || !/px\b/i.test(value)) return value
  return value.replace(/url\((?:"[^"]*"|'[^']*'|[^)])*\)|"[^"]*"|'[^']*'|(?<![\w.-])(-?(?:\d*\.)?\d+)px\b/gi,
    (all, n) => n === undefined ? all : round(Number(n) * factor) + 'px')
}

/** Proportional artwork scale, distinct from resizing a responsive frame.
 * Never change shared tokens. Detach only the dimensional bindings actually scaled. */
export function scaleTree(doc, id, factor, source = doc) {
  if (!Number.isFinite(factor) || factor <= 0 || factor > 1000) throw new Error('Scale must be between 0 (exclusive) and 1000.')
  const scaled = (value) => round(value * factor)
  const lengths = (obj, keys) => {
    if (obj) for (const key of keys) if (Number.isFinite(obj[key])) obj[key] = scaled(obj[key])
  }
  const css = (obj) => {
    if (obj) for (const key of Object.keys(obj)) obj[key] = scaleCss(obj[key], factor)
  }
  const resolve = (obj, key) => {
    const field = key + 'Token'
    if (!obj[field]) return
    const value = Number.parseFloat(source.tokens?.find((t) => t.id === obj[field])?.value)
    if (Number.isFinite(value)) obj[key] = value
    delete obj[field]
  }
  const seen = new Set()
  const visit = (key) => {
    if (seen.has(key) || !source.nodes[key]) throw new Error('Invalid layer tree')
    seen.add(key)
    const node = structuredClone(source.nodes[key])
    doc.nodes[key] = node
    if (factor !== 1) {
      if (key !== id) lengths(node, ['x', 'y', 'pinWidth', 'pinHeight'])
      if (node.kind === 'instance') {
        // Scaling the master and instance inside the same group should affect the artwork once.
        let master = source.nodes[node.instanceOf]
        while (master?.parentId && master.id !== id) master = source.nodes[master.parentId]
        if (master?.id !== id) node.instanceScale = scaled(node.instanceScale ?? 1)
      }
      delete node.containerToken
      for (const prop of ['radius', 'fontSize', 'letterSpacing']) resolve(node, prop)
      if (node.kind === 'text') node.fontSize ??= 14
      if (node.stroke) node.strokeWidth ??= 1
      lengths(node, ['width', 'height', 'radius', 'margin', 'fontSize', 'letterSpacing', 'textDecorationThickness',
        'strokeWidth', 'strokeDashOffset', 'backdropBlur'])
      if (node.points) node.points = pointsAt(node.points, factor, factor)
      if (node.strokeDash) node.strokeDash = node.strokeDash.map(scaled)
      if (node.radiusCorners) node.radiusCorners = node.radiusCorners.map(scaled)
      for (const side of Object.values(node.strokeSides ?? {})) lengths(side, ['width'])
      lengths(node.outline, ['width', 'offset'])
      lengths(node.textStroke, ['width'])
      lengths(node.filter, ['blur'])
      for (const shadow of new Set([node.shadow, ...node.shadows ?? []])) lengths(shadow, ['x', 'y', 'blur', 'spread'])
      for (const fill of [...node.fills ?? [], ...node.textFills ?? []]) {
        lengths(fill, ['patternSize'])
        if (fill.raw) fill.raw = scaleCss(fill.raw, factor)
      }
      for (const run of node.textRuns ?? []) {
        lengths(run, ['fontSize', 'letterSpacing'])
        css(run.css)
      }
      for (const guide of node.layoutGuides ?? []) lengths(guide, ['trackSize', 'gap', 'margin'])
      for (const layout of [node.layout, node.grid]) {
        if (!layout) continue
        resolve(layout, 'gap')
        lengths(layout, ['gap', 'wrapGap', 'columnGap', 'rowGap', 'padding', 'paddingX', 'paddingY'])
        lengths(layout.paddingSides, ['top', 'right', 'bottom', 'left'])
        if (layout.inlineLine) {
          for (const key of ['fontSize', 'lineHeight']) layout.inlineLine[key] = scaleCss(layout.inlineLine[key], factor)
        }
        for (const track of ['rows', 'columns']) if (layout[track]) layout[track] = scaleCss(layout[track], factor)
      }
      css(node.css)
      for (const motion of node.animations ?? []) for (const frame of motion.keyframes ?? []) css(frame.style)
    }
    for (const child of node.children ?? []) visit(child)
    return node
  }
  return visit(id)
}
