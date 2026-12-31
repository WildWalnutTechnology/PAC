import type { Doc, DocNode, Rect } from '../model/types'
import { pageArtboards } from '../model/doc'
import { layoutPoint, measureMap, measuredScale, orientations, vectorPoints } from './measure'
import { vectorPathD } from '../model/vector'

let paths: CanvasRenderingContext2D | null = null

function containsPoint(rect: Rect, x: number, y: number) {
  return x >= rect.x && x <= rect.x + rect.width && y >= rect.y && y <= rect.y + rect.height
}

function hitsShape(node: DocNode, rect: Rect, x: number, y: number) {
  if (node.kind === 'vector' && node.points?.length) {
    // Keep narrow strokes pickable without covering all other layers inside their bounding box.
    const width = Math.max(8 / measuredScale, node.strokeWidth ?? 0)
    const px = x - rect.x, py = y - rect.y
    if (px < -width || py < -width || px > rect.width + width || py > rect.height + width) return false
    paths ??= document.createElement('canvas').getContext('2d')
    if (!paths) return true
    const path = new Path2D(vectorPathD(vectorPoints(node, rect), node.closed !== false))
    paths.lineWidth = width
    const fill = node.fills?.length ? node.fills.some((f) => f.isVisible !== false) : node.fill && node.fill !== 'none'
    return (!!fill && paths.isPointInPath(path, px, py)) || paths.isPointInStroke(path, px, py)
  }
  const turned = orientations.get(node.id)
  if (turned) {
    const point = layoutPoint(node.id, x, y)
    x = point.x
    y = point.y
    rect = turned.layout
  }
  if (node.kind === 'ellipse') {
    const rx = rect.width / 2
    const ry = rect.height / 2
    if (rx <= 0 || ry <= 0) return false
    const nx = (x - (rect.x + rx)) / rx
    const ny = (y - (rect.y + ry)) / ry
    return nx * nx + ny * ny <= 1
  }
  return containsPoint(rect, x, y)
}

export function hitTest(doc: Doc, pageId: string, x: number, y: number, root?: string): string | null {
  const visit = (id: string): string | null => {
    const node = doc.nodes[id]
    if (!node || !node.visible || node.locked) return null
    const rect = measureMap.get(id)
    if (!rect) return null
    if (node.clip && !hitsShape(node, rect, x, y)) return null

    for (let i = node.children.length - 1; i >= 0; i -= 1) {
      const hit = visit(node.children[i])
      if (hit) return hit
    }
    // Artboards are picked by their label, not their background, so pressing
    // empty artboard space starts a marquee like Paper does.
    if (node.parentId === null && node.kind === 'frame') return null
    return hitsShape(node, rect, x, y) ? id : null
  }

  if (root) return visit(root)
  const artboards = pageArtboards(doc, pageId)
  for (let i = artboards.length - 1; i >= 0; i -= 1) {
    const hit = visit(artboards[i])
    if (hit) return hit
  }
  return null
}

/** Press/drag the current layer. Only a stationary click enters its direct child. */
export function selectionTarget(doc: Doc, hit: string, selection: readonly string[], deep: boolean) {
  if (deep) return { press: hit, click: hit }
  const sole = selection.length === 1 ? selection[0] : null
  const firstParent = doc.nodes[selection[0]]?.parentId
  const scope = firstParent && selection.every(id => doc.nodes[id]?.parentId === firstParent)
    ? firstParent : null
  let press = hit
  let child = hit
  while (true) {
    // A mixed-parent selection has no shared scope, but dragging any member keeps the set.
    if (selection.length > 1 && selection.includes(press)) break
    const parentId = doc.nodes[press]?.parentId
    if (!parentId || parentId === scope) break
    const parent = doc.nodes[parentId]
    if (!parent || (parent.parentId === null && parent.kind === 'frame')) break
    child = press
    press = parentId
  }
  return { press, click: press === sole ? child : press }
}

export function descendantsOf(doc: Doc, id: string, out = new Set<string>()) {
  const node = doc.nodes[id]
  if (!node) return out
  for (const childId of node.children) {
    out.add(childId)
    descendantsOf(doc, childId, out)
  }
  return out
}

export function ancestorsOf(doc: Doc, id: string) {
  const out: string[] = []
  let node = doc.nodes[id]
  while (node?.parentId) {
    out.push(node.parentId)
    node = doc.nodes[node.parentId]
  }
  return out
}

export function expandSelection(doc: Doc, ids: string[]) {
  const set = new Set(ids)
  for (const id of ids) descendantsOf(doc, id, set)
  return set
}

export function topLevelOnly(doc: Doc, ids: string[]) {
  const set = new Set(ids)
  return ids.filter((id) => !ancestorsOf(doc, id).some((parentId) => set.has(parentId)))
}
