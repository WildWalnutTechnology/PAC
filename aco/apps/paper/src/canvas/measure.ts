import { useSyncExternalStore } from 'react'
import type { Camera, DocNode, Rect } from '../model/types'

export const measureMap = new Map<string, Rect>()
// A painted bounding box includes rotation. Flex/grid, sizing and SVG need
// the border box *before* transforms, even inside a rotated or mirrored frame.
export type Orientation = {
  layout: Rect
  cx: number
  cy: number
  axes: DOMMatrixReadOnly
  own: DOMMatrixReadOnly
}
export const orientations = new Map<string, Orientation>()

export function layoutBox(id: string) {
  return orientations.get(id)?.layout ?? measureMap.get(id)
}

export function layoutBoxes() {
  if (!orientations.size) return measureMap
  const boxes = new Map(measureMap)
  for (const [id, { layout }] of orientations) boxes.set(id, layout)
  return boxes
}

// CSS rotates and mirrors about the centre. These axes are orthogonal, so
// transposing the linear part maps a pointer delta back to the layer axes.
export function localDelta(axes: DOMMatrixReadOnly | undefined, x: number, y: number) {
  return axes ? { x: axes.a * x + axes.b * y, y: axes.c * x + axes.d * y } : { x, y }
}

export function projectDelta(axes: DOMMatrixReadOnly | undefined, x: number, y: number) {
  return axes ? { x: axes.a * x + axes.c * y, y: axes.b * x + axes.d * y } : { x, y }
}

export function layoutPoint(id: string, x: number, y: number) {
  const turned = orientations.get(id)
  if (!turned) return { x, y }
  const d = localDelta(turned.axes, x - turned.cx, y - turned.cy)
  const b = turned.layout
  return { x: b.x + b.width / 2 + d.x, y: b.y + b.height / 2 + d.y }
}

export function readOrientation(el: HTMLElement, painted: Rect, parent?: Orientation): Orientation | undefined {
  const turned = el.hasAttribute('data-oriented')
  if (!turned && !parent) return
  const own = new DOMMatrixReadOnly(turned ? el.style.transform : undefined)
  const axes = parent ? parent.axes.multiply(own) : own
  const cx = painted.x + painted.width / 2, cy = painted.y + painted.height / 2
  const offset = parent && localDelta(parent.axes, cx - parent.cx, cy - parent.cy)
  const x = parent && offset ? parent.layout.x + parent.layout.width / 2 + offset.x : cx
  const y = parent && offset ? parent.layout.y + parent.layout.height / 2 + offset.y : cy
  const css = getComputedStyle(el)
  const width = worldPixel(parseFloat(css.width) || el.offsetWidth)
  const height = worldPixel(parseFloat(css.height) || el.offsetHeight)
  return { cx, cy, axes, own, layout: { x: worldPixel(x - width / 2), y: worldPixel(y - height / 2), width, height } }
}

export function handleBox(id: string, painted: Rect) {
  const turned = orientations.get(id)
  if (!turned) return painted
  const { width, height } = turned.layout
  return { x: turned.cx - width / 2, y: turned.cy - height / 2, width, height }
}

/** Border box centred on the visible layer, with its world-space axes. */
export type LayerBox = Rect & { axes?: DOMMatrixReadOnly }
export function layerBox(id: string, painted: Rect): LayerBox {
  const turn = orientations.get(id)
  return turn ? { ...handleBox(id, painted), axes: turn.axes } : painted
}

export function inParent(box: LayerBox, parentId: string | null): LayerBox {
  if (!parentId) return box
  const frame = orientations.get(parentId)
  if (!frame) return box
  const { width, height } = box
  const center = layoutPoint(parentId, box.x + width / 2, box.y + height / 2)
  const inverse = frame.axes.inverse()
  return {
    x: center.x - width / 2, y: center.y - height / 2, width, height,
    axes: box.axes ? inverse.multiply(box.axes) : inverse,
  }
}

/** Axis-aligned bounds in the chosen parent, including the layer's own turns. */
export function footprint(box: LayerBox) {
  const { axes, x, y, width: w, height: h } = box
  if (!axes) return box
  const width = Math.abs(axes.a) * w + Math.abs(axes.c) * h
  const height = Math.abs(axes.b) * w + Math.abs(axes.d) * h
  return { x: x + (w - width) / 2, y: y + (h - height) / 2, width, height }
}

// Decompose orthogonal axes into the editor's rotate() scaleX() scaleY()
// order. Keep both flips when the direction of the axes allows it.
export function relativeTransform(node: DocNode, box: LayerBox): Partial<DocNode> {
  const a = box.axes
  if (!a) return {}
  const sign = node.flipX ? -1 : 1
  const angle = Math.atan2(sign * a.b, sign * a.a) * 180 / Math.PI
  const rotation = Math.round((angle + 360) * 1e6) / 1e6 % 360
  const flipY = sign * (a.a * a.d - a.b * a.c) < 0
  if (!!node.flipY === flipY && (node.rotation ?? 0) === rotation) return {}
  return { rotation: rotation || undefined, flipY: flipY || undefined }
}

export function insideFrame(id: string, point: { x: number; y: number }) {
  const r = layoutBox(id)
  if (!r) return false
  const { x, y } = layoutPoint(id, point.x, point.y)
  return x >= r.x && y >= r.y && x <= r.x + r.width && y <= r.y + r.height
}
// Computed tracks include fr units, auto-fit, implicit rows and spanning items.
export const gridTracks = new Map<string, { columns: number[]; rows: number[] }>()
const tracks = (s: string) => [...s.replace(/\[[^\]]*\]/g, '').matchAll(/([\d.]+)px/g)].map(match => Number(match[1]))
// Map SVG viewBox coordinates into canvas space after parent layout, rotation and mirroring.
const vectorTransforms = new Map<string, DOMMatrix>()
export let measuredScale = 1

export function vectorTransform(node: DocNode, rect: Rect) {
  return vectorTransforms.get(node.id) ?? new DOMMatrix()
    .translate(rect.x, rect.y)
    .scale(rect.width / Math.max(1, node.width), rect.height / Math.max(1, node.height))
}

export function vectorPoints(node: DocNode, rect: Rect) {
  const matrix = vectorTransform(node, rect)
  const project = (p: { x: number; y: number }) => ({
    x: matrix.a * p.x + matrix.c * p.y + matrix.e - rect.x,
    y: matrix.b * p.x + matrix.d * p.y + matrix.f - rect.y,
  })
  return (node.points ?? []).map((p) => ({
    ...project(p),
    handleIn: p.handleIn && project(p.handleIn),
    handleOut: p.handleOut && project(p.handleOut),
  }))
}

let version = 0
const subscribers = new Set<() => void>()

export function setMeasures(next: Map<string, Rect>) {
  measureMap.clear()
  for (const [id, rect] of next) measureMap.set(id, rect)
  version += 1
  for (const fn of subscribers) fn()
}

export function subscribeMeasures(fn: () => void) {
  subscribers.add(fn)
  return () => {
    subscribers.delete(fn)
  }
}

export function useMeasuresVersion() {
  return useSyncExternalStore(subscribeMeasures, () => version)
}

/** Reads layout as if no animation were running; the paused target never reaches the screen. */
export function withoutMotion<T>(root: HTMLElement, read: () => T): T {
  const held: [KeyframeEffect, Element][] = []
  for (const animation of root.getAnimations?.({ subtree: true }) ?? []) {
    const effect = animation.effect as KeyframeEffect | null
    if (!animation.id.startsWith('pac-motion') || !effect?.target) continue
    held.push([effect, effect.target])
    effect.target = null
  }
  try { return read() } finally { for (const [effect, target] of held) effect.target = target }
}

export function measureDocument(root: HTMLElement, camera: Camera) {
  return withoutMotion(root, () => measure(root, camera))
}

// Remove floating point noise introduced by undoing the camera transform.
// Reusing 139.99999 as a CSS width would otherwise lose one layout unit each
// time a layer switches between automatic and free positioning.
export function worldPixel(value: number) {
  const nearest = Math.round(value * 64) / 64
  return Math.abs(value - nearest) < 0.001 ? nearest : value
}

function measure(root: HTMLElement, camera: Camera) {
  const rootRect = root.getBoundingClientRect()
  const next = new Map<string, Rect>()
  measuredScale = camera.scale
  vectorTransforms.clear()
  gridTracks.clear()
  orientations.clear()
  const toWorld = new DOMMatrix().scale(1 / camera.scale).translate(-rootRect.left - camera.x, -rootRect.top - camera.y)
  for (const el of root.querySelectorAll<HTMLElement>('[data-node-id]')) {
    const id = el.dataset.nodeId
    if (!id) continue
    const r = el.getBoundingClientRect()
    if (el.hasAttribute('data-grid')) {
      const css = getComputedStyle(el)
      gridTracks.set(id, { columns: tracks(css.gridTemplateColumns), rows: tracks(css.gridTemplateRows) })
    }
    if (el.classList.contains('node-vector')) {
      const screen = el.querySelector('svg')?.getScreenCTM()
      if (screen && screen.a * screen.d !== screen.b * screen.c) vectorTransforms.set(id, toWorld.multiply(screen))
    }
    const painted = {
      x: worldPixel((r.left - rootRect.left - camera.x) / camera.scale),
      y: worldPixel((r.top - rootRect.top - camera.y) / camera.scale),
      width: worldPixel(r.width / camera.scale),
      height: worldPixel(r.height / camera.scale),
    }
    next.set(id, painted)
    const parentId = el.parentElement?.dataset.nodeId
    const turned = readOrientation(el, painted, parentId ? orientations.get(parentId) : undefined)
    if (turned) orientations.set(id, turned)
  }
  setMeasures(next)
  return next
}
