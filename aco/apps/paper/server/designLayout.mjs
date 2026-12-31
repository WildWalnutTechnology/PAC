import { applyAutoLayout, insideBorder } from './shared/autoLayout.mjs'
import { estimateFlex } from './shared/codeExport.mjs'
import { splitNodeCss } from './shared/nodeCss.mjs'

// CSS offsets, intrinsic sizes and transforms need browser geometry. A guessed
// text width must never decide how an absolute composition gets rearranged.
function fixedBox(node) {
  if (node.widthAuto || node.heightAuto || node.layout?.hugW || node.layout?.hugH ||
    node.sizing || node.rotation || node.flipX || node.flipY || node.margin || node.alignSelf || node.flexShrink) return false
  // Allow typography, but leave any CSS box overrides to the browser.
  const [box] = splitNodeCss(node.css)
  return !node.css?.writingMode && (!box || !Object.keys(box).length)
}

// Try the editor's Shift+A on a private copy. Keep the result only if the
// original layers replay in source order at exactly the same boxes, without
// overlapping. Authored frames keep their size, new row/column frames can hug.
function inferFixedContent(nodes, frame, children, existingIds) {
  if (frame.layout || frame.grid || !fixedBox(frame) || children.length > 128) return false
  const inner = insideBorder(frame, frame)
  if (!children.every(n => n.absoluteInFlex && fixedBox(n) && n.x >= 0 && n.y >= 0 &&
    n.x + n.width <= inner.width && n.y + n.height <= inner.height)) return false

  const trial = Object.fromEntries([frame, ...children].map(n => [n.id, { ...n, css: n.css && { ...n.css } }]))
  const newId = () => {
    let id
    do { id = 'fra_' + Math.random().toString(36).slice(2, 9) } while (existingIds.has(id) || nodes[id] || trial[id])
    return id
  }
  const rectOf = id => id === frame.id ? frame : { ...nodes[id], x: inner.x + nodes[id].x, y: inner.y + nodes[id].y }
  const layout = applyAutoLayout(trial, frame.id, rectOf, newId)
  layout.hugW = layout.hugH = false
  let matched = 0
  let valid = true
  const replay = (parent, box) => {
    const { layout } = parent
    const items = parent.children.map(id => trial[id])
    if (layout.gap < 0 || items.some(n => n.absoluteInFlex || parseFloat(n.css?.marginLeft) < 0 || parseFloat(n.css?.marginTop) < 0)) {
      valid = false
      return
    }
    estimateFlex(box, items, layout, layout.gap, (id, x, y, width, height) => {
      if (!nodes[id]) return replay(trial[id], { x, y, width, height })
      const original = children[matched++]
      if (original?.id !== id || original.x !== x || original.y !== y || original.width !== width || original.height !== height) valid = false
    })
  }
  replay(trial[frame.id], { ...inner, x: 0, y: 0 })
  if (!valid || matched !== children.length) return false
  Object.assign(nodes, trial)
  return true
}

// Work inside the new fragment. Existing layers are never candidates for inference.
export function organizeContent(fragment, existingIds, emptyHost) {
  const { nodes, rootIds } = fragment
  let converted = 0
  const visit = node => {
    if (node.locked || node.visible === false || node.opacity === 0) return false
    if (node.kind !== 'frame') return node.kind === 'text'
    const content = node.children.filter(id => visit(nodes[id]))
    if (content.length >= 2 && content.length === node.children.length &&
      inferFixedContent(nodes, node, content.map(id => nodes[id]), existingIds)) converted++
    return content.length > 0
  }
  if (emptyHost && rootIds.length > 1) {
    // Treat a newly populated free artboard like an outer HTML frame. Keep
    // its identity and report only the inserted children as fragment roots.
    nodes[emptyHost.id] = { ...emptyHost, layout: undefined, children: rootIds }
    visit(nodes[emptyHost.id])
    const host = nodes[emptyHost.id]
    if (host.layout) {
      emptyHost.layout = host.layout
      fragment.rootIds = host.children
    }
    delete nodes[emptyHost.id]
  } else {
    for (const id of rootIds) visit(nodes[id])
  }
  return converted
}

export function describeLayout(nodes, roots) {
  const summary = { frames: 0, autoLayout: 0, maxFrameDepth: 0, outOfFlow: 0, suggestions: [] }
  const visit = (node, depth, locked) => {
    if (node.kind !== 'frame') return node.kind === 'text' || node.kind === 'instance'
    const children = node.children.map(id => nodes[id]).filter(n => n && n.visible !== false && n.opacity !== 0)
    if (!children.length) return false
    const flow = n => (node.layout || node.grid) && !n.absoluteInFlex
    summary.frames++
    if (children.some(flow)) summary.autoLayout++
    summary.maxFrameDepth = Math.max(summary.maxFrameDepth, depth)
    const content = children.filter(child => visit(child, depth + 1, locked || node.locked))
    const loose = content.filter(n => !flow(n))
    summary.outOfFlow += loose.length
    if (!locked && !node.locked && !children.some(n => n.locked) && summary.suggestions.length < 6) {
      if (loose.length >= 2) {
        const action = node.layout || node.grid
          ? 'Use move_nodes with index and no coordinates for ordinary content. Keep overlays pinned.'
          : 'Group related content with auto_layout inside out. Keep intentional overlaps free.'
        summary.suggestions.push({ nodeId: node.id, outOfFlow: loose.length, action })
      } else if (node.layout?.direction === 'column' && !node.layout.wrap && content.length >= 6 && content.every(n => n.kind === 'text')) {
        summary.suggestions.push({ nodeId: node.id, action: 'Check this flat text stack. Wrap related labels, values and actions in named frames with auto_layout.' })
      }
    }
    return content.length > 0
  }
  for (const id of roots) {
    const root = nodes[id]
    if (root && root.visible !== false && root.opacity !== 0) visit(root, 1, false)
  }
  return summary
}
