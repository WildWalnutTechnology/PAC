import { editableLayout } from './autoLayout.mjs'
import { dropOverridden } from './nodeCss.mjs'

const text = ['fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing']
const fields = ['radius', 'opacity', ...text]
export const TOKEN_TYPES = ['color', 'spacing', 'container', 'breakpoint', ...fields]

/** Numeric editor values have one canonical unit. Don't silently turn garbage
 * into a zero-width layout or propagate invalid CSS to generated code. */
export function tokenValue(type = 'color', input) {
  const value = String(input ?? '').trim()
  if (!TOKEN_TYPES.includes(type)) throw new Error('Unknown token type')
  if (!value || /[;{}<>\r\n]/.test(value)) throw new Error('Enter a valid token value')
  if (type === 'fontFamily') return value
  if (type === 'color') {
    if (!/^(?:#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})|[a-z]+|(?:rgba?|hsla?|hwb|color|lab|lch|oklab|oklch|color-mix|var)\(.+\))$/i.test(value)) {
      throw new Error('Enter a color, for example #356af4')
    }
    return value
  }
  const length = ['container', 'breakpoint', 'spacing', 'radius', 'letterSpacing', 'fontSize'].includes(type)
  const raw = length ? value.replace(/px$/i, '') : value
  const n = Number(raw)
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(raw) || !Number.isFinite(n)) throw new Error('Enter a number')
  if (type === 'breakpoint' && (!Number.isInteger(n) || n < 100 || n > 7680)) throw new Error('Use a width of 100–7680 px')
  if (type === 'opacity' && (n < 0 || n > 1)) throw new Error('Use opacity from 0 to 1')
  if (type === 'fontWeight' && (n < 1 || n > 1000)) throw new Error('Use font weight from 1 to 1000')
  if (['container', 'fontSize', 'lineHeight'].includes(type) && n <= 0) throw new Error('Use a positive number')
  if (type === 'radius' && n < 0) throw new Error('Radius cannot be negative')
  return String(n)
}

export function acceptsToken(node, type = 'color') {
  if (!node || !TOKEN_TYPES.includes(type) || type === 'breakpoint') return false
  if (type === 'spacing') return !!node.layout
  if (text.includes(type)) return node.kind === 'text'
  return true
}

// Only the top paint is bound. Other solid fills, gradients and image data survive.
function colorPatch(node, token, binding) {
  const ink = node.kind === 'text'
  const color = ink ? 'color' : 'fill'
  const stack = ink ? 'textFills' : 'fills'
  const patch = { [color]: token.value, [color + 'Token']: token.id }
  const paints = node[stack]
  if (paints?.[0]?.type === 'solid') {
    const top = { ...paints[0], color: token.value }
    delete top.raw
    if (binding) top.isVisible = true
    patch[stack] = [top, ...paints.slice(1)]
  } else if (binding && paints?.length) {
    patch[stack] = [{ type: 'solid', color: token.value, isVisible: true }, ...paints]
  }
  return patch
}

export function bindToken(node, token, binding = true) {
  const type = token.type ?? 'color'
  if (!acceptsToken(node, type)) throw new Error(`Cannot apply ${type} to ${node?.name ?? 'this layer'}`)
  const n = Number.parseFloat(token.value)
  let patch
  if (type === 'color') patch = colorPatch(node, token, binding)
  else if (type === 'spacing') patch = { layout: { ...editableLayout(node), gap: n, gapToken: token.id } }
  else if (type === 'container') patch = { css: { ...node.css, maxWidth: n + 'px' }, containerToken: token.id }
  else {
    patch = { [type]: type === 'fontFamily' ? token.value : n, [type + 'Token']: token.id }
    if (type === 'radius') delete node.radiusCorners
  }
  if (node.css && !patch.css) node.css = dropOverridden(node.css, patch)
  Object.assign(node, patch)
}

const links = ['fillToken', 'colorToken', 'containerToken', ...fields.map(f => f + 'Token')]

export function updateBinding(doc, token, changes) {
  const value = changes.value === undefined ? token.value : tokenValue(token.type, changes.value)
  if (changes.name?.trim()) token.name = changes.name.trim()
  if (token.value === value) return
  token.value = value
  for (const node of Object.values(doc.nodes)) {
    if (node.layout?.gapToken !== token.id && !links.some(key => node[key] === token.id)) continue
    if (acceptsToken(node, token.type)) bindToken(node, token, false)
  }
}

export function removeToken(doc, id) {
  doc.tokens = (doc.tokens ?? []).filter(t => t.id !== id)
  for (const node of Object.values(doc.nodes)) {
    if (node.layout?.gapToken === id) delete node.layout.gapToken
    for (const key of links) if (node[key] === id) delete node[key]
  }
}

/** A direct edit detaches just the variable it overrides. */
export function detachOverrides(node, patch) {
  for (const key of fields) {
    if (key in patch && !(key + 'Token' in patch) && node[key] !== patch[key]) delete node[key + 'Token']
  }
  if ('css' in patch && !('containerToken' in patch) && node.css?.maxWidth !== patch.css?.maxWidth) delete node.containerToken
  if ('radiusCorners' in patch && patch.radiusCorners) delete node.radiusToken
}
