import { requestLayerRects } from './bridge.mjs'
import { expandInstances } from './shared/instances.mjs'
import { insideBorder } from './shared/autoLayout.mjs'

export function topOf(doc, id) {
  const seen = new Set()
  while (doc.nodes[id]?.parentId) {
    if (seen.has(id)) throw new Error('circular layer tree')
    seen.add(id)
    id = doc.nodes[id].parentId
  }
  return id
}

/** The browser measures relative to each artboard. Wrapping and export need one coordinate system. */
export async function worldRects(docId, doc, ids, timeoutMs = 8000, shaderSnapshots) {
  if (!ids.length) return new Map()
  doc = expandInstances(doc)
  const tops = new Set(ids.map((id) => topOf(doc, id)))
  const result = new Map()
  for (const page of doc.pages) {
    const wanted = page.artboards?.filter((id) => tops.has(id))
    if (!wanted?.length) continue
    const rects = await requestLayerRects({ docId, pageId: page.id, nodeId: wanted.length === 1 ? wanted[0] : undefined, timeoutMs, includeShaders: !!shaderSnapshots })
    if (!rects) continue
    for (const [id, r] of Object.entries(rects)) {
      const root = topOf(doc, id)
      const board = doc.nodes[root]
      if (!board || !tops.has(root) || ![r?.x, r?.y, r?.width, r?.height].every(Number.isFinite)) continue
      const layout = r.layout
      const placed = { x: r.x + board.x, y: r.y + board.y, width: r.width, height: r.height }
      if (layout && [layout.x, layout.y, layout.width, layout.height].every(Number.isFinite)) {
        // Browser screenshot coordinates start at the painted top-left. Stored
        // artboard coordinates start at the untransformed CSS top-left.
        const top = rects[root]
        if (top?.layout) {
          placed.x += (top.layout.width - top.width) / 2
          placed.y += (top.layout.height - top.height) / 2
        }
        result.set(id, { x: layout.x + board.x, y: layout.y + board.y, width: layout.width, height: layout.height, painted: placed })
      } else result.set(id, placed)
      if (shaderSnapshots && typeof r.shader === 'string' && r.shader.startsWith('data:image/png;base64,')) shaderSnapshots.set(id, r.shader)
    }
  }
  return result
}

/** Keep editable values on the node. Report what the user actually sees
 * separately, relative to the parent's inner border and to the canvas. */
export function layerGeometry(doc, node, measured) {
  const rect = measured.get(node.id)
  const parent = doc.nodes[node.parentId]
  const outer = measured.get(node.parentId)
  if (!rect || (parent && !outer)) {
    const { x, y, width, height } = node
    return { layoutSource: 'stored', bounds: { x, y, width, height }, worldBounds: storedRect(doc, node.id) }
  }
  const origin = parent ? insideBorder(parent, outer) : { x: 0, y: 0 }
  const round = v => Math.round(v * 10000) / 10000
  const bounds = { x: round(rect.x - origin.x), y: round(rect.y - origin.y), width: rect.width, height: rect.height }
  return { layoutSource: 'browser', bounds, worldBounds: rect.painted ?? rect }
}

/** Stored positions are reliable for free placement, but cannot describe reflow. */
export function storedRect(doc, id) {
  const node = doc.nodes[id]
  let { x, y, width, height } = node
  for (let parent = doc.nodes[node.parentId]; parent; parent = doc.nodes[parent.parentId]) {
    const inner = insideBorder(parent, parent)
    x += inner.x
    y += inner.y
  }
  return { x, y, width, height }
}
