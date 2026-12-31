/**
 * Match references to explicitly supplied pictures. These keys are identifiers
 * inside one import, never paths that the server or browser should open.
 */
export function imageKey(source) {
  if (typeof source !== 'string') return
  const trimmed = source.trim()
  if (!trimmed || /^(?:[a-z][a-z0-9+.-]*:|[\\/])/i.test(trimmed)) return
  const name = trimmed.split(/[?#]/, 1)[0]
  let decoded
  try { decoded = decodeURIComponent(name) } catch { decoded = name }
  if (!/\.(?:png|jpe?g|webp|gif|svg|avif|bmp|ico)$/i.test(decoded)) return
  const parts = []
  for (const part of decoded.normalize('NFC').split(/[\\/]/)) {
    if (part === '' || part === '.') continue
    if (part === '..' && parts.length && parts.at(-1) !== '..') parts.pop()
    else parts.push(part)
  }
  return parts.join('/')
}

// Keep the layer editable when the user explicitly chooses to omit a picture.
const transparent = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'

/** Without replacements, just collect keys. With them, update only actual image
 * sources in the new nodes (never replace a filename in a label or SVG text). */
export function linkedImages(nodes, replacements) {
  const paths = new Set()
  const source = (src) => {
    const key = imageKey(src)
    if (!key) return src
    paths.add(key)
    if (!replacements) return src
    const fragment = /\.svg$/i.test(key) && src.match(/#[\w.:-]+$/)?.[0]
    return (replacements.get(key) ?? transparent) + (fragment || '')
  }
  const css = (value) => value.replace(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^'")]*?))\s*\)/gi, (raw, dq, sq, plain) => {
    const url = dq ?? sq ?? plain
    const next = source(url)
    return next === url ? raw : 'url("' + next.replace(/"/g, '%22') + '")'
  })
  const visit = (obj, key, transform) => {
    const value = obj[key]
    if (typeof value !== 'string' || !value) return
    const next = transform(value)
    if (value !== next) obj[key] = next
  }
  for (const node of Object.values(nodes)) {
    visit(node, 'imageSrc', source)
    for (const fills of [node.fills, node.textFills]) {
      for (const fill of fills ?? []) {
        visit(fill, 'imageSrc', source)
        visit(fill, 'raw', css)
      }
    }
    for (const [key, value] of Object.entries(node.css ?? {})) {
      if (typeof value === 'string' && /url\(/i.test(value)) visit(node.css, key, css)
    }
  }
  return [...paths]
}

/** Bare filenames are safe to match only if unique on both sides. */
export function matchImageFiles(paths, files) {
  const unique = (items, nameOf) => {
    const byName = new Map()
    for (const item of items) {
      const name = nameOf(item).normalize('NFC')
      byName.set(name, byName.has(name) ? null : item)
    }
    return byName
  }
  const byFile = unique(files, (file) => file.name)
  const byPath = unique(paths, (path) => path.split('/').at(-1))
  const found = new Map()
  for (const [name, path] of byPath) {
    const file = byFile.get(name)
    if (path && file) found.set(path, file)
  }
  return found
}
