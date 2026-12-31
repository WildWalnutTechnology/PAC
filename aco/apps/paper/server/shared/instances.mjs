import { resizeBox, scaleTree } from './transform.mjs'
import { componentRefs, reaches } from './tree.mjs'

export function instanceNode(master, id, parentId, x, y) {
  return {
    id, parentId, x, y, kind: 'instance', name: master.name + ' copy', children: [],
    width: master.width, height: master.height, visible: true, clip: master.clip,
    instanceOf: master.id, overrides: {},
  }
}

/** A nested instance exposes its own properties separately. */
export function componentLayers(doc, rootId) {
  const layers = []
  const stack = [rootId]
  while (stack.length) {
    const layer = doc.nodes[stack.pop()]
    if (!layer) continue
    layers.push(layer)
    for (let i = layer.children.length - 1; i >= 0; i--) stack.push(layer.children[i])
  }
  return layers
}

export function canSwap(doc, instanceId, masterId) {
  const master = doc.nodes[masterId]
  return !!master?.component && master.kind === 'frame' && !reaches(doc.nodes, masterId, instanceId)
}

export function canFillSlot(doc, instance, layer, targetId) {
  return layer.id !== instance.instanceOf && ['frame', 'instance'].includes(layer.kind) &&
    canSwap(doc, instance.id, targetId) && !reaches(doc.nodes, targetId, instance.instanceOf)
}

function uniqueChildren(nodes, layer) {
  const map = new Map()
  for (const id of layer.children) {
    const child = nodes[id]
    const key = child.kind + ':' + child.name
    map.set(key, map.has(key) ? null : child)
  }
  return map
}

/** Carry an override only when each step down the two trees is unambiguous. */
export function swapComponent(doc, instance, masterId) {
  const master = doc.nodes[masterId]
  const old = doc.nodes[instance.instanceOf]
  if (instance.kind !== 'instance' || !canSwap(doc, instance.id, masterId)) throw new Error('Select a component outside this instance’s ancestors.')
  if (master === old) return
  const overrides = Object.create(null)
  const match = (a, b) => {
    const value = instance.overrides?.[a.id]
    if (value) {
      const patch = { ...value }
      if (patch.slotId && !canFillSlot(doc, { ...instance, instanceOf: masterId }, b, patch.slotId)) delete patch.slotId
      if (Object.keys(patch).length) overrides[b.id] = patch
    }
    const targets = uniqueChildren(doc.nodes, b)
    for (const [key, source] of uniqueChildren(doc.nodes, a)) {
      const target = targets.get(key)
      if (source && target) match(source, target)
    }
  }
  if (old && Object.keys(instance.overrides ?? {}).length) match(old, master)
  if (old && instance.name === old.name + ' copy') instance.name = master.name + ' copy'
  instance.instanceOf = masterId
  instance.overrides = overrides
}

export function overrideLayer(doc, instance, layerId, patch) {
  if (instance.kind !== 'instance') throw new Error('Select an instance.')
  const layer = componentLayers(doc, instance.instanceOf).find(n => n.id === layerId)
  if (!layer) throw new Error('Select a layer from the main component.')
  const root = layerId === instance.instanceOf
  const text = layer.kind === 'text'
  const overrides = { ...instance.overrides }
  const next = { ...overrides[layerId] }
  for (const [key, value] of Object.entries(patch ?? {})) {
    if (key === 'slotId' && value != null && !canFillSlot(doc, instance, layer, value)) {
      throw new Error('Choose a child frame or nested instance and a separate component for the slot.')
    }
    if ((key === 'visible' && root) || (key === 'fill' && text) || (['text', 'color'].includes(key) && !text)) {
      throw new Error('Cannot override ' + key + ' on this layer.')
    }
    if (value == null) delete next[key]
    else next[key] = value
  }
  if (patch && Object.keys(next).length) overrides[layerId] = next
  else delete overrides[layerId]
  instance.overrides = overrides
}

function override(doc, source, patch) {
  const node = { ...source }
  if (source.layout) node.layout = { ...source.layout }
  if (!patch) return node
  const target = patch.slotId && doc.nodes[patch.slotId]
  if (target?.component && target.kind === 'frame' && (source.kind === 'instance' || source.kind === 'frame')) {
    // Keep the placeholder's box and its place in flow. The substitute owns its
    // own children, paint and inner layout, just as a regular instance does.
    const slot = instanceNode(target, source.id, source.parentId, source.x, source.y)
    for (const key of ['name', 'width', 'height', 'rotation', 'visible', 'absoluteInFlex', 'sizing', 'margin', 'alignSelf',
      'flexShrink', 'constraintsX', 'constraintsY', 'pinWidth', 'pinHeight', 'gridColumn', 'gridRow', 'gridColSpan', 'gridRowSpan']) {
      if (source[key] != null) slot[key] = source[key]
    }
    if (source.css) slot.css = Object.fromEntries(Object.entries(source.css).filter(([key]) =>
      /^(?:flex|grid|order|alignSelf|justifySelf|placeSelf|margin|minWidth|minHeight|maxWidth|maxHeight)/.test(key)))
    if (typeof patch.visible === 'boolean') slot.visible = patch.visible
    return slot
  }
  if (typeof patch.text === 'string' && patch.text !== node.text) {
    node.text = patch.text
    delete node.textRuns
  }
  if (typeof patch.visible === 'boolean') node.visible = patch.visible
  if (typeof patch.color === 'string') {
    node.color = patch.color
    if (node.textRuns) node.textRuns = node.textRuns.map(run => ({ ...run, color: patch.color }))
    delete node.colorToken
    delete node.textFills
  }
  if (typeof patch.fill === 'string') {
    node.fill = patch.fill
    delete node.fillToken
    delete node.fills
  }
  return node
}

/**
 * A view of the document with an independent, addressable subtree per instance.
 * The master and stored instances stay untouched. The same synthetic ids are used
 * by the DOM, measurements, the SVG renderer and code export.
 */
export function expandInstances(doc) {
  const instances = Object.values(doc.nodes).filter((node) => node.kind === 'instance')
  if (!instances.length) return doc
  const nodes = { ...doc.nodes }
  const view = { ...doc, nodes }
  const path = new Set()
  const expand = (inst, owner) => {
    const master = doc.nodes[inst.instanceOf]
    if (!master || path.has(master.id) || master.kind === 'instance') {
      nodes[inst.id] = { ...inst, kind: 'frame', children: [], instanceRoot: owner }
      return
    }
    const clone = (source, id, parentId) => {
      const node = override(doc, source, inst.overrides?.[source.id])
      node.id = id
      node.parentId = parentId
      node.instanceRoot = owner
      delete node.component
      if (node.kind === 'instance') {
        expand(node, owner)
        return
      }
      nodes[id] = node
      path.add(source.id)
      node.children = []
      for (const key of source.children ?? []) {
        const child = doc.nodes[key]
        if (!child || path.has(key)) continue
        let childId = inst.id + '__' + key
        while (Object.hasOwn(nodes, childId)) childId += '_'
        node.children.push(childId)
        clone(child, childId, id)
      }
      path.delete(source.id)
    }
    clone(master, inst.id, inst.parentId)
    if (inst.instanceScale > 0 && inst.instanceScale !== 1) scaleTree(view, inst.id, inst.instanceScale)
    const box = nodes[inst.id]
    if (inst.width !== box.width || inst.height !== box.height) {
      resizeBox(view, box, { ...box }, {
        width: inst.width !== box.width ? inst.width : undefined,
        height: inst.height !== box.height ? inst.height : undefined,
      })
    }
    // Position belongs to the instance, while paint and the container's layout are inherited.
    for (const key of ['absoluteInFlex', 'alignSelf', 'sizing', 'margin', 'gridColumn', 'gridRow', 'gridColSpan', 'gridRowSpan', 'constraintsX', 'constraintsY', 'pinWidth', 'pinHeight', 'locked']) delete box[key]
    if (box.css) {
      box.css = { ...box.css }
      for (const key of ['top', 'left', 'right', 'bottom', 'inset', 'flex', 'order', 'justifySelf', 'alignSelf', 'placeSelf', 'gridArea']) delete box.css[key]
    }
    const { kind, children, instanceOf, overrides, instanceScale, css, ...local } = inst
    if (local.fill || local.fills) {
      delete box.fills
      delete box.fillToken
      delete box.fill
    }
    if (local.radius != null || local.radiusCorners) {
      delete box.radiusToken
      delete box.radiusCorners
    }
    Object.assign(box, local, { instanceRoot: owner, instanceOf })
    if (css) box.css = { ...box.css, ...css }
  }
  for (const inst of instances) expand(inst, inst.id)
  return view
}

/** Preserve the painted result when a component is detached or its master is removed. */
export function detachInstances(doc, ids) {
  if (!ids.length) return
  const expanded = expandInstances(doc)
  const copy = (id) => {
    const node = structuredClone(expanded.nodes[id])
    delete node.instanceOf
    delete node.instanceRoot
    delete node.overrides
    delete node.instanceScale
    doc.nodes[id] = node
    node.children.forEach(copy)
  }
  for (const id of ids) if (doc.nodes[id]?.kind === 'instance') copy(id)
}

export function detachDependents(doc, removed) {
  const ids = new Set(removed)
  const affected = Object.values(doc.nodes).filter((node) =>
    node.kind === 'instance' && !ids.has(node.id) && componentRefs(node).some(ref => ids.has(ref)))
  detachInstances(doc, affected.map((node) => node.id))
}
