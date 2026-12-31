/** A substituted component remains linked even if another override hides the slot. */
export function componentRefs(node) {
  if (node.kind !== 'instance') return []
  const refs = node.instanceOf ? [node.instanceOf] : []
  for (const value of Object.values(node.overrides ?? {})) if (value?.slotId != null) refs.push(value.slotId)
  return refs
}

/** Both ordinary children and component references take part in rendering. */
export function reaches(nodes, id, target) {
  const queue = [id]
  const seen = new Set()
  while (queue.length) {
    const key = queue.pop()
    if (target === key) return true
    if (seen.has(key)) continue
    seen.add(key)
    const node = nodes[key]
    if (!node) continue
    for (const ref of componentRefs(node)) queue.push(ref)
    for (const child of node.children || []) queue.push(child)
  }
  return false
}

const kinds = new Set(['frame', 'rect', 'ellipse', 'text', 'image', 'vector', 'instance'])

export function isValidDesignTree(doc) {
  if (!doc?.nodes || typeof doc.nodes !== 'object' || Array.isArray(doc.nodes) || !Array.isArray(doc.pages)) return false
  const { nodes, pages } = doc
  const pageIds = new Set()
  const parents = new Map()
  let usable = false
  for (const page of pages) {
    if (!page?.id || typeof page.id !== 'string' || pageIds.has(page.id) || !Array.isArray(page.artboards)) return false
    pageIds.add(page.id)
    if (page.divider && page.artboards.length) return false
    if (!page.divider) usable = true
    for (const id of page.artboards) {
      if (typeof id !== 'string' || parents.has(id) || !Object.hasOwn(nodes, id) || nodes[id]?.parentId != null) return false
      parents.set(id, null)
    }
  }
  if (!usable) return false

  // Older designs may retain unused top-level labels. Validate those too,
  // without requiring them to appear on a page or discarding them on import.
  const ids = Object.keys(nodes)
  for (const id of ids) {
    const node = nodes[id]
    if (!id || node?.id !== id || !kinds.has(node.kind) || !Array.isArray(node.children)) return false
    for (const child of node.children) {
      if (typeof child !== 'string' || parents.has(child) || nodes[child]?.parentId !== id) return false
      parents.set(child, id)
    }
    for (const ref of componentRefs(node)) if (typeof ref !== 'string' || !Object.hasOwn(nodes, ref)) return false
  }

  // Descending through instances can also lead back to an ancestor. Use
  // an explicit stack, including for documents deeper than the JS call stack.
  const done = new Set()
  const visiting = new Set()
  for (const id of ids) {
    if ((nodes[id].parentId ?? null) !== (parents.get(id) ?? null)) return false
    if (done.has(id)) continue
    const stack = [{ id, leaving: false }]
    while (stack.length) {
      const item = stack.pop()
      const key = item.id
      if (item.leaving) {
        visiting.delete(key)
        done.add(key)
        continue
      }
      if (done.has(key)) continue
      if (visiting.has(key)) return false
      visiting.add(key)
      stack.push({ id: key, leaving: true })
      const node = nodes[key]
      for (const ref of componentRefs(node)) stack.push({ id: ref, leaving: false })
      for (const child of node.children) stack.push({ id: child, leaving: false })
    }
  }
  return true
}

export function assertDesignTree(doc) {
  if (!isValidDesignTree(doc)) throw new Error('Invalid layer tree: check parent links, missing layers, duplicate children and component cycles.')
}

/** Retarget instances only when their main component was also copied. */
export function remapInstances(nodes, copies) {
  for (const newId of copies.values()) {
    const node = nodes[newId]
    if (!node?.instanceOf) continue
    const master = copies.get(node.instanceOf)
    if (master) node.instanceOf = master
    if (node.overrides) node.overrides = Object.fromEntries(Object.entries(node.overrides).map(([id, value]) => {
      const slotId = copies.get(value?.slotId)
      return [master ? copies.get(id) ?? id : id, slotId ? { ...value, slotId } : value]
    }))
  }
}
