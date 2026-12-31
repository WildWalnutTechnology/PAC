import { fillToCss as fillToCssLayer } from './paintCss.mjs'
/**
 * Pure-ESM Paper-fidelity code & SVG exporter.
 * Shared between browser UI export (`src/model/export.ts`) and MCP (`get_jsx`, `get_svg`, `get_node_info`).
 */

import { estimateGrid } from './estimateGrid.mjs'
import { expandInstances } from './instances.mjs'
import { editableLayout, gapPull, insideBorder } from './autoLayout.mjs'
import { pinCss, pinnedRect } from './transform.mjs'
import { containerCss, editableGrid, itemCss, marginPixels, sizingCss } from './nodeCss.mjs'
import { fontStack } from './fonts.mjs'
import { keyframesCss, motionToCss, normalizeMotion } from './motion.mjs'
import { changedShaderProps, paperShader, resolveShaderFill, shaderProps } from './shaderFill.mjs'
import { PAPER_SHADERS_VERSION } from './paperShaders.mjs'

export function escapeXml(value) {
  return String(value ?? '').replace(/[<>&"']/g, (ch) => ({
    '<': '&lt;',
    '>': '&gt;',
    '&': '&amp;',
    '"': '&quot;',
    "'": '&apos;',
  })[ch] ?? ch)
}

function camelToKebab(str) {
  return str.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)
}

function round(v) {
  return Math.round(v * 100) / 100
}

function resolveToken(doc, tokenId, fallback) {
  if (!tokenId) return fallback
  const t = doc.tokens?.find((tok) => tok.id === tokenId)
  return t ? t.value : fallback
}

function resolveNumericToken(doc, tokenId, fallback) {
  if (!tokenId) return fallback
  const t = doc.tokens?.find((tok) => tok.id === tokenId)
  if (!t) return fallback
  const n = Number.parseFloat(t.value)
  return Number.isFinite(n) ? n : fallback
}

export function fillsOfNode(doc, node) {
  if (node.fills?.length) {
    if (node.fillToken && node.fills[0].type === 'solid') {
      const color = resolveToken(doc, node.fillToken, node.fills[0].color)
      return [{ ...node.fills[0], color }, ...node.fills.slice(1)]
    }
    return node.fills
  }
  if (node.fillToken) {
    const val = resolveToken(doc, node.fillToken, node.fill)
    if (val) return [{ type: 'solid', color: val, isVisible: true }]
  }
  if (node.fill !== undefined && node.fill !== 'transparent') {
    return [{ type: 'solid', color: node.fill, isVisible: true }]
  }
  return []
}

export function filterToCssString(filter) {
  if (!filter) return undefined
  const parts = []
  if (filter.blur) parts.push(`blur(${filter.blur}px)`)
  if (filter.brightness != null && filter.brightness !== 1) parts.push(`brightness(${filter.brightness})`)
  if (filter.contrast != null && filter.contrast !== 1) parts.push(`contrast(${filter.contrast})`)
  if (filter.grayscale) parts.push(`grayscale(${filter.grayscale})`)
  if (filter.invert) parts.push(`invert(${filter.invert})`)
  if (filter.sepia) parts.push(`sepia(${filter.sepia})`)
  if (filter.saturate != null && filter.saturate !== 1) parts.push(`saturate(${filter.saturate})`)
  if (filter.hueRotate) parts.push(`hue-rotate(${filter.hueRotate}deg)`)
  return parts.length ? parts.join(' ') : undefined
}

function sideBorderStyles(node) {
  if (!node.strokeSides) return {}
  const baseW = node.strokeWidth ?? 1
  const style = !node.strokeDash?.length ? 'solid' : node.strokeDash[0] === 2 ? 'dotted' : 'dashed'
  const out = {}
  for (const side of ['Top', 'Right', 'Bottom', 'Left']) {
    const ss = node.strokeSides[side.toLowerCase()]
    const w = ss?.width ?? baseW
    const c = ss?.color ?? node.stroke
    out[`border${side}`] = w <= 0 || !c ? 'none' : `${w}px ${style} ${c}`
  }
  return out
}

/**
 * Compute authentic CSS style object (camelCase keys) for a DocNode,
 * respecting flex/grid parent flow and bound tokens.
 */
export function computeNodeCssStyles(doc, id, { root = false, keyframes } = {}) {
  const node = doc.nodes[id]
  if (!node) return {}
  if (node.kind === 'instance') return computeNodeCssStyles(expandInstances(doc), id, { root, keyframes })
  const parent = node.parentId ? doc.nodes[node.parentId] : null
  const inFlow = !root && Boolean(parent?.layout || parent?.grid) && !node.absoluteInFlex
  const flowDir = parent?.layout && (parent.layout.direction ?? 'row')

  const style = {
    boxSizing: 'border-box',
  }

  if (root) {
    style.position = 'relative'
  } else if (!inFlow) {
    style.position = 'absolute'
    style.left = `${node.x}px`
    style.top = `${node.y}px`
  }

  if (inFlow) style.position = 'relative'
  const pull = inFlow ? gapPull(doc.nodes, parent, id) : 0
  Object.assign(style, sizingCss(node, inFlow ? flowDir : undefined, inFlow && parent?.grid, pull))
  if (!root) Object.assign(style, pinCss(node, parent))

  // Opacity & Blend
  const opacity = resolveNumericToken(doc, node.opacityToken, node.opacity ?? 1)
  if (opacity !== 1) style.opacity = opacity
  if (node.blendMode && node.blendMode !== 'normal') style.mixBlendMode = node.blendMode

  // Fills
  const activeFills = fillsOfNode(doc, node).filter((f) => f.isVisible !== false && f.type !== 'shader')
  if (activeFills.length === 1 && activeFills[0].type === 'solid') {
    if (activeFills[0].color && activeFills[0].color !== 'transparent') {
      style.backgroundColor = activeFills[0].color
    }
  } else if (activeFills.length > 0) {
    const layers = activeFills.map(fillToCssLayer).filter(Boolean)
    if (layers.length) style.background = layers.join(', ')
    const blends = activeFills.map((f) => f.blendMode ?? 'normal')
    if (blends.some((b) => b !== 'normal')) style.backgroundBlendMode = blends.join(', ')
  }

  // Radius
  const radius = resolveNumericToken(doc, node.radiusToken, node.radius ?? 0)
  if (node.kind === 'ellipse') style.borderRadius = '50%'
  else if (node.radiusCorners) style.borderRadius = node.radiusCorners.map((v) => `${v}px`).join(' ')
  else if (radius > 0) style.borderRadius = `${radius}px`

  // Borders & Outline
  if (node.strokeSides) {
    Object.assign(style, sideBorderStyles(node))
  } else if (node.stroke && node.stroke !== 'transparent' && (node.strokeWidth ?? 1) > 0) {
    const dashStyle = !node.strokeDash?.length ? 'solid' : node.strokeDash[0] === 2 ? 'dotted' : 'dashed'
    style.border = `${node.strokeWidth ?? 1}px ${dashStyle} ${node.stroke}`
  }
  if (node.outline && node.outline.width > 0) {
    style.outline = `${node.outline.width}px solid ${node.outline.color}`
    if (node.outline.offset) style.outlineOffset = `${node.outline.offset}px`
  }

  // Shadows & Filters
  const shadows = node.shadows?.length ? node.shadows : node.shadow ? [node.shadow] : []
  if (shadows.length > 0) {
    style.boxShadow = shadows
      .map((s) => `${s.inset ? 'inset ' : ''}${s.x}px ${s.y}px ${s.blur}px ${s.spread ?? 0}px ${s.color}`)
      .join(', ')
  }
  const fCss = filterToCssString(node.filter)
  if (fCss) style.filter = fCss
  if (node.backdropBlur) style.backdropFilter = `blur(${node.backdropBlur}px)`

  // Transform
  const transforms = []
  if (node.rotation) transforms.push(`rotate(${node.rotation}deg)`)
  if (node.flipX) transforms.push('scaleX(-1)')
  if (node.flipY) transforms.push('scaleY(-1)')
  if (transforms.length) style.transform = transforms.join(' ')

  if (node.clip) style.overflow = 'clip'

  const container = node
  Object.assign(style, containerCss(container, resolveNumericToken(doc, container.layout?.gapToken, container.layout?.gap), doc.nodes))

  // Typography
  if (node.kind === 'text') {
    const fontFamily = resolveToken(doc, node.fontFamilyToken, node.fontFamily)
    const fontSize = resolveNumericToken(doc, node.fontSizeToken, node.fontSize ?? 14)
    const fontWeight = resolveNumericToken(doc, node.fontWeightToken, node.fontWeight ?? 400)
    const lineHeight = resolveNumericToken(doc, node.lineHeightToken, node.lineHeight ?? 1.4)
    const letterSpacing = resolveNumericToken(doc, node.letterSpacingToken, node.letterSpacing ?? 0)
    const color = resolveToken(doc, node.colorToken, node.color ?? '#111111')

    if (color) style.color = color
    if (node.textFills?.length) {
      style.background = node.textFills.map(fillToCssLayer).filter(Boolean).join(', ') || 'transparent'
      style.backgroundClip = 'text'
      style.color = 'transparent'
    }
    if (node.textVerticalAlign && node.textVerticalAlign !== 'top') {
      style.alignContent = node.textVerticalAlign === 'middle' ? 'center' : 'end'
      if (!node.heightAuto && !style.height && node.sizing?.h !== 'fill') style.height = `${node.height}px`
    }
    if (fontFamily) style.fontFamily = fontStack(fontFamily)
    if (fontSize) style.fontSize = `${fontSize}px`
    if (fontWeight && fontWeight !== 400) style.fontWeight = fontWeight
    if (node.fontStyle) style.fontStyle = node.fontStyle
    if (lineHeight) style.lineHeight = String(lineHeight)
    if (letterSpacing) style.letterSpacing = `${letterSpacing}px`
    if (node.textAlign && node.textAlign !== 'left') style.textAlign = node.textAlign
    if (node.textDecoration) {
      style.textDecoration = `${node.textDecoration}${node.textDecorationStyle && node.textDecorationStyle !== 'solid' ? ` ${node.textDecorationStyle}` : ''}${node.textDecorationThickness ? ` ${node.textDecorationThickness}px` : ''}`
    }
    if (node.textDecorationColor) style.textDecorationColor = node.textDecorationColor
    if (node.textDecorationSkipInk === false) style.textDecorationSkipInk = 'none'
    const textCase = node.textTransform ?? (node.textCase !== 'none' ? node.textCase : undefined)
    if (textCase) style.textTransform = textCase
    if (node.textStroke) style.WebkitTextStroke = `${node.textStroke.width}px ${node.textStroke.color}`
    if (node.fontFeatures?.length) style.fontFeatureSettings = node.fontFeatures.map((f) => `"${f}"`).join(', ')
    style.whiteSpace = node.widthAuto || node.textWrap === 'nowrap' ? 'pre' : 'pre-wrap'
    if (node.keepWords) style.wordBreak = 'keep-all'
    if (node.textWrap && node.textWrap !== 'wrap') style.textWrap = node.textWrap
    if (node.lineClamp) {
      style.display = '-webkit-box'
      style.WebkitBoxOrient = 'vertical'
      style.WebkitLineClamp = node.lineClamp
      style.overflow = 'hidden'
    } else if (node.textEllipsis) {
      style.whiteSpace = 'nowrap'
      style.overflow = 'hidden'
      style.textOverflow = 'ellipsis'
    }
  }

  Object.assign(style, itemCss(node, flowDir, pull))
  if (node.kind === 'vector') {
    // The path owns its paint. Painting the bounding box turns a curve into a rectangle.
    for (const key of ['background', 'backgroundColor', 'border', 'borderRadius', 'boxShadow']) delete style[key]
    style.overflow = 'visible'
  }
  const motions = keyframes ? (node.animations ?? []).map(normalizeMotion).filter(Boolean) : []
  if (motions.length) style.animation = motionToCss(motions, keyframes)
  return style
}

/** 一个着色器填充的 JSX。 */
function shaderJsx(source, imports) {
  const fill = resolveShaderFill(source)
  const official = paperShader(fill.shaderKind)
  if (!official) return ''
  imports.add(official.component)
  const place = `style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' }}`
  const props = changedShaderProps(fill).map(([k, v]) => (typeof v === 'string' ? `${k}=${JSON.stringify(v)}` : `${k}={${JSON.stringify(v)}}`))
  return `<${[official.component, ...props, place].join(' ')} />`
}

export function exportShaderJsx(fill) {
  const imports = new Set()
  const jsx = shaderJsx(fill, imports)
  return `import { ${[...imports].join(', ')} } from '@paper-design/shaders-react'\n\n${jsx}`
}

/** 有着色器或动效时补成完整组件，复制出去就能运行。 */
function wrapComponent(body, imports, keyframes, count) {
  if (!imports.size && !keyframes.size) return count > 1 ? '<>\n' + body + '\n</>' : body
  const indent = (text, by) => text.split('\n').map((l) => `${by}${l}`).join('\n')
  const style = keyframes.size ? `      <style>{\`\n${indent(keyframesCss(keyframes), '        ')}\n      \`}</style>\n` : ''
  return `${imports.size ? `import { ${[...imports].join(', ')} } from '@paper-design/shaders-react'\n\n` : ''}export default function Design() {\n  return (\n    <>\n${style}${indent(body, '      ')}\n    </>\n  )\n}`
}

function formatJsxStyle(style, separator = ', ') {
  return Object.entries(style)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => `${/^[a-zA-Z_$][\w$]*$/.test(k) ? k : JSON.stringify(k)}: ${JSON.stringify(v)}`)
    .join(separator)
}

function formatCssRule(style, indent = '') {
  return Object.entries(style)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => {
      const prop = k.startsWith('Webkit') ? `-webkit${camelToKebab(k.slice(6))}` : camelToKebab(k)
      return `${indent}${prop}: ${v};`
    })
    .join('\n')
}

function vectorPathSvgD(points, closed) {
  if (!points || points.length === 0) return ''
  const parts = [`M ${points[0].x} ${points[0].y}`]
  for (let i = 1; i < points.length; i += 1) {
    const prev = points[i - 1]
    const curr = points[i]
    if (prev.handleOut || curr.handleIn) {
      const c1 = prev.handleOut ?? prev
      const c2 = curr.handleIn ?? curr
      parts.push(`C ${c1.x} ${c1.y}, ${c2.x} ${c2.y}, ${curr.x} ${curr.y}`)
    } else {
      parts.push(`L ${curr.x} ${curr.y}`)
    }
  }
  if (closed && points.length > 2) {
    const prev = points[points.length - 1]
    const curr = points[0]
    if (prev.handleOut || curr.handleIn) {
      const c1 = prev.handleOut ?? prev
      const c2 = curr.handleIn ?? curr
      parts.push(`C ${c1.x} ${c1.y}, ${c2.x} ${c2.y}, ${curr.x} ${curr.y}`)
    }
    parts.push('Z')
  }
  return parts.join(' ')
}

function svgPaint(fill, gid) {
  const stops = (fill.stops ?? []).map((s) => `<stop offset="${s.position * 100}%" stop-color="${escapeXml(s.color)}"/>`).join('')
  const c = fill.center ?? { x: 0.5, y: 0.5 }
  if ((fill.shape ?? 'linear') === 'radial') {
    return `<radialGradient id="${gid}" cx="${c.x}" cy="${c.y}" r="${(fill.length ?? 1) * 0.5}" gradientUnits="objectBoundingBox">${stops}</radialGradient>`
  } else {
    const a = (((fill.angle ?? 180) - 90) * Math.PI) / 180
    const dx = Math.cos(a) * 0.5
    const dy = Math.sin(a) * 0.5
    return `<linearGradient id="${gid}" x1="${c.x - dx}" y1="${c.y - dy}" x2="${c.x + dx}" y2="${c.y + dy}" gradientUnits="objectBoundingBox">${stops}</linearGradient>`
  }
}

/** Preserve tiling and the backing color without painting an opaque rectangle over a path. */
function svgPattern(fill, base, pid, x, y) {
  const color = escapeXml(fill.color ?? '#000')
  const s = fill.pattern === 'noise' ? 120 : Math.max(4, fill.patternSize ?? 12)
  const bg = base?.type === 'solid' ? `<rect width="${s}" height="${s}" fill="${escapeXml(base.color)}"/>` : ''
  let tile
  if (fill.pattern === 'lines') tile = `<rect width="${s}" height="1.5" fill="${color}"/>`
  else if (fill.pattern === 'noise') {
    tile = `<filter id="${pid}-n"><feTurbulence type="fractalNoise" baseFrequency=".9" numOctaves="2" stitchTiles="stitch"/><feColorMatrix values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 .7 0" result="alpha"/><feFlood flood-color="${color}"/><feComposite in2="alpha" operator="in"/></filter><rect width="120" height="120" filter="url(#${pid}-n)"/>`
  } else {
    const radius = fill.pattern === 'halftone' ? s * 0.35 : Math.max(0.8, s * 0.14)
    tile = `<circle cx="${s / 2}" cy="${s / 2}" r="${radius}" fill="${color}"/>`
  }
  return `<pattern id="${pid}" patternUnits="userSpaceOnUse" x="${x}" y="${y}" width="${s}" height="${s}" viewBox="0 0 ${s} ${s}">${bg}${tile}</pattern>`
}

function vectorMarkup(doc, node, attributes, imports, shaderTags = '') {
  const jsx = !!imports
  const fills = fillsOfNode(doc, node).filter(f => f.isVisible !== false)
  const fill = fills[0]
  const masked = fills.some(f => ['image', 'pattern', 'shader'].includes(f.type))
  const gid = 'paint-' + node.id.replace(/[^a-zA-Z0-9_-]/g, '')
  const defs = fill?.type === 'gradient' ? '<defs>' + svgPaint(fill, gid) + '</defs>' : ''
  const paint = masked ? 'none' : defs ? 'url(#' + gid + ')' : fill?.color ?? 'none'
  const path = {
    d: vectorPathSvgD(node.points ?? [], node.closed !== false),
    fill: paint, stroke: node.stroke, strokeWidth: node.stroke ? node.strokeWidth ?? 1 : undefined,
    strokeDasharray: node.strokeDash?.join(' '), strokeDashoffset: node.strokeDashOffset,
    strokeLinecap: node.strokeCap, strokeLinejoin: node.strokeJoin, vectorEffect: 'non-scaling-stroke',
  }
  const props = Object.entries(path).filter(([, v]) => v != null)
    .map(([key, value]) => `${jsx ? key : camelToKebab(key)}="${escapeXml(value)}"`).join(' ')
  if (masked) {
    // Normalize the path for a responsive CSS clip. Keep paints and live
    // shaders inside it, with a separate non-scaling stroke above them.
    const clip = `clip-${gid}`
    const scale = `scale(${1 / Math.max(1, node.width)} ${1 / Math.max(1, node.height)})`
    const mask = `<clipPath id="${clip}" clipPathUnits="objectBoundingBox"><path d="${escapeXml(path.d)}" transform="${scale}"/></clipPath>`
    const background = fills.map(fillToCssLayer).filter(Boolean).join(', ') || 'transparent'
    const style = jsx
      ? `style={{ ${formatJsxStyle({ position: 'absolute', inset: 0, background, clipPath: `url(#${clip})` })} }}`
      : `style="position:absolute;inset:0;background:${escapeXml(background)};clip-path:url(#${clip})"`
    const shaders = jsx ? fills.filter(f => f.type === 'shader').map(f => shaderJsx(f, imports)).join('') : shaderTags
    const overlay = jsx ? "style={{ position: 'relative', display: 'block', overflow: 'visible' }}" : 'style="position:relative;display:block;overflow:visible"'
    const stroke = `<svg width="100%" height="100%" viewBox="0 0 ${node.width} ${node.height}" preserveAspectRatio="none" ${overlay}><defs>${mask}</defs><path ${props}/></svg>`
    return `<div id="${escapeXml(node.id)}" ${attributes}><div ${style}>${shaders}</div>${stroke}</div>`
  }
  return `<svg id="${escapeXml(node.id)}" width="${node.width}" height="${node.height}" viewBox="0 0 ${node.width} ${node.height}" preserveAspectRatio="none" ${attributes}>${jsx ? defs.replaceAll('stop-color=', 'stopColor=') : defs}<path ${props}/></svg>`
}

function languageAttribute(node, key = 'lang') {
  return typeof node.lang === 'string' ? ` ${key}="${escapeXml(node.lang)}"` : ''
}

function jsxText(node) {
  if (!node.textRuns?.length) return '{' + JSON.stringify(node.text ?? '') + '}'
  return node.textRuns.map((run) => {
    const rs = {}
    if (run.color) rs.color = run.color
    if (run.background) rs.backgroundColor = run.background
    if (run.fontWeight) rs.fontWeight = run.fontWeight
    if (run.fontStyle) rs.fontStyle = run.fontStyle
    if (run.fontSize) rs.fontSize = `${run.fontSize}px`
    if (run.fontFamily) rs.fontFamily = fontStack(run.fontFamily)
    if (run.textDecoration && run.textDecoration !== 'none') rs.textDecoration = run.textDecoration
    if (run.letterSpacing !== undefined) rs.letterSpacing = `${run.letterSpacing}px`
    Object.assign(rs, run.css)
    const text = '{' + JSON.stringify(run.text) + '}'
    const style = Object.keys(rs).length ? ` style={{ ${formatJsxStyle(rs)} }}` : ''
    const lang = languageAttribute(run)
    return style || lang ? `<span${lang}${style}>${text}</span>` : text
  }).join('')
}

/** Export selected node(s) as Paper-fidelity React JSX (with @paper-design/shaders-react). */
export function exportNodeAsJsx(doc, ids) {
  doc = expandInstances(doc)
  const shaderImports = new Set()
  const keyframes = new Map()

  const serialize = (id, root = false, depth = 0) => {
    const node = doc.nodes[id]
    if (!node || !node.visible) return ''
    const pad = '  '.repeat(depth)
    const style = computeNodeCssStyles(doc, id, { root, keyframes })
    const styleStr = formatJsxStyle(style)

    if (node.kind === 'text') return `${pad}<div id="${escapeXml(node.id)}"${languageAttribute(node)} style={{ ${styleStr} }}>${jsxText(node)}</div>`

    if (node.kind === 'vector') return pad + vectorMarkup(doc, node, `style={{ ${styleStr} }}`, shaderImports)

    if (node.kind === 'image' && !node.fills?.some((f) => f.type === 'shader' && f.isVisible !== false)) {
      return `${pad}<img id="${escapeXml(node.id)}" src="${escapeXml(node.imageSrc ?? '')}" alt="${escapeXml(node.name)}" style={{ ${styleStr}, objectFit: '${node.imageFit ?? 'fill'}' }} />`
    }

    const shaders = (node.fills ?? []).filter((f) => f.type === 'shader' && f.isVisible !== false)
    const layers = shaders.map((f) => `${pad}  ${shaderJsx(f, shaderImports)}`)

    const childIds = node.children
    const children = childIds.map((cid) => serialize(cid, false, depth + 1)).filter(Boolean)
    const inner = [...layers, ...children]
    if (style.display === 'block') preserveInlineSpace(inner, node.layout?.inlineLine)
    if (inner.length === 0) return `${pad}<div id="${escapeXml(node.id)}"${languageAttribute(node)} style={{ ${styleStr} }} />`
    return `${pad}<div id="${escapeXml(node.id)}"${languageAttribute(node)} style={{ ${styleStr} }}>\n${inner.join('\n')}\n${pad}</div>`
  }

  const body = ids.map((id) => serialize(id, true, 0)).filter(Boolean).join('\n')
  return wrapComponent(body, shaderImports, keyframes, ids.length)
}

function preserveInlineSpace(children, line) {
  if (line?.before) children.unshift('{' + JSON.stringify(line.before) + '}')
  if (line?.after) children.push('{' + JSON.stringify(line.after) + '}')
}

const TW_SPACE = { 0: '0', 2: '0.5', 4: '1', 6: '1.5', 8: '2', 10: '2.5', 12: '3', 14: '3.5', 16: '4', 20: '5', 24: '6', 28: '7', 32: '8', 36: '9', 40: '10', 48: '12', 56: '14', 64: '16', 80: '20', 96: '24' }
const TW_RADIUS = { 0: 'rounded-none', 2: 'rounded-xs', 4: 'rounded-sm', 6: 'rounded-md', 8: 'rounded-lg', 12: 'rounded-xl', 16: 'rounded-2xl', 24: 'rounded-3xl' }
const TW_TEXT_SIZE = { 12: 'text-xs', 14: 'text-sm', 16: 'text-base', 18: 'text-lg', 20: 'text-xl', 24: 'text-2xl', 30: 'text-3xl', 36: 'text-4xl', 48: 'text-5xl' }
const TW_WEIGHT = { 100: 'font-thin', 200: 'font-extralight', 300: 'font-light', 400: 'font-normal', 500: 'font-medium', 600: 'font-semibold', 700: 'font-bold', 800: 'font-extrabold', 900: 'font-black' }

const twSpace = (prefix, px) => (TW_SPACE[px] ? `${prefix}-${TW_SPACE[px]}` : `${prefix}-[${px}px]`)

/** Export selected node(s) as idiomatic Tailwind CSS JSX. */
export function exportNodeAsTailwind(doc, ids) {
  doc = expandInstances(doc)
  const shaderImports = new Set()
  const keyframes = new Map()
  const serialize = (id, root = false, depth = 0) => {
    const node = doc.nodes[id]
    if (!node || !node.visible) return ''
    const pad = '  '.repeat(depth)
    if (node.kind === 'vector') {
      const style = computeNodeCssStyles(doc, id, { root, keyframes })
      return pad + vectorMarkup(doc, node, `style={{ ${formatJsxStyle(style)} }}`, shaderImports)
    }
    const parent = node.parentId ? doc.nodes[node.parentId] : null
    const inFlow = !root && Boolean(parent?.layout || parent?.grid) && !node.absoluteInFlex
    const cls = ['box-border']

    if (root || inFlow) cls.push('relative')
    else cls.push('absolute', `left-[${node.x}px]`, `top-[${node.y}px]`)

    const pull = inFlow ? gapPull(doc.nodes, parent, id) : 0
    const flowDir = parent?.layout && (parent.layout.direction ?? 'row')
    const item = sizingCss(node, inFlow ? flowDir : undefined, inFlow && parent?.grid, pull)
    const sizeClass = (axis, size) => {
      const named = { '100%': 'full', 'fit-content': 'fit', 'max-content': 'max', auto: 'auto' }[size]
      return `${axis}-${named ?? '[' + size.replace(/\s+/g, '_') + ']'}`
    }
    if (item.flexShrink === 0) cls.push('shrink-0')
    if (item.flexGrow) cls.push('grow', 'basis-0', item.minWidth ? 'min-w-0' : 'min-h-0')
    if (item.alignSelf) cls.push('self-' + item.alignSelf.replace('flex-', ''))
    if (item.margin) cls.push(twSpace('m', node.margin))
    if (item.marginLeft) cls.push(`ml-[${item.marginLeft}]`)
    if (item.marginTop) cls.push(`mt-[${item.marginTop}]`)
    if (item.gridColumn) cls.push(`[grid-column:${item.gridColumn.replace(/\s+/g, '_')}]`)
    if (item.gridRow) cls.push(`[grid-row:${item.gridRow.replace(/\s+/g, '_')}]`)
    if (!item.minWidth) cls.push(sizeClass('w', item.width))
    if (!item.minHeight) cls.push(sizeClass('h', item.height))

    if (node.opacity !== undefined && node.opacity !== 1) cls.push(`opacity-[${node.opacity}]`)
    if (node.clip) cls.push('overflow-clip')

    const fills = fillsOfNode(doc, node).filter((f) => f.isVisible !== false)
    const solid = fills.find((f) => f.type === 'solid')?.color
    if (solid && solid !== 'transparent') cls.push(`bg-[${solid}]`)

    const radius = resolveNumericToken(doc, node.radiusToken, node.radius ?? 0)
    if (node.kind === 'ellipse') cls.push('rounded-full')
    else if (node.radiusCorners) cls.push(`rounded-[${node.radiusCorners.join('px_')}px]`)
    else if (radius > 0) cls.push(TW_RADIUS[radius] ?? `rounded-[${radius}px]`)

    if (node.stroke && node.stroke !== 'transparent' && !node.strokeSides) {
      cls.push(node.strokeWidth === 1 ? 'border' : `border-[${node.strokeWidth ?? 1}px]`, `border-[${node.stroke}]`)
      if (node.strokeDash?.length) cls.push(node.strokeDash[0] === 2 ? 'border-dotted' : 'border-dashed')
    }
    if (node.rotation) cls.push(`rotate-[${node.rotation}deg]`)
    if (node.backdropBlur) cls.push(`backdrop-blur-[${node.backdropBlur}px]`)

    const container = node
    const l = editableLayout(container)
    const g = editableGrid(container.grid)
    const layout = l ?? g
    if (layout) {
      const x = layout.paddingX ?? layout.padding ?? 0
      const y = layout.paddingY ?? layout.padding ?? 0
      const sides = layout.paddingSides
      if (sides) {
        for (const [side, value] of Object.entries({ pt: sides.top ?? y, pr: sides.right ?? x, pb: sides.bottom ?? y, pl: sides.left ?? x })) {
          if (value) cls.push(twSpace(side, value))
        }
      } else if (x === y && x) cls.push(twSpace('p', x))
      else {
        if (x) cls.push(twSpace('px', x))
        if (y) cls.push(twSpace('py', y))
      }
      const main = l ? Math.max(0, resolveNumericToken(doc, l.gapToken, l.gap)) : 0
      const line = l?.wrapGap ?? main
      const gx = g ? g.columnGap : l.direction === 'row' ? main : line
      const gy = g ? g.rowGap : l.direction === 'row' ? line : main
      if (gx === gy && gx) cls.push(twSpace('gap', gx))
      else {
        if (gx) cls.push(twSpace('gap-x', gx))
        if (gy) cls.push(twSpace('gap-y', gy))
      }
    }
    if (l) {
      cls.push('flex', l.direction === 'column' ? 'flex-col' : 'flex-row')
      if (l.mainAlign !== 'start') cls.push('justify-' + l.mainAlign.replace('space-', ''))
      if (l.crossAlign !== 'stretch') cls.push('items-' + l.crossAlign)
      if (l.wrap) {
        cls.push('flex-wrap')
        if (l.alignContent) cls.push('content-' + l.alignContent.replace('space-', ''))
      }
    } else if (g) {
      cls.push('grid')
      const colMatch = /^repeat\((\d+),\s*1fr\)$/.exec(g.columns.trim())
      cls.push(colMatch ? `grid-cols-${colMatch[1]}` : `grid-cols-[${g.columns.replace(/\s+/g, '_')}]`)
      if (g.rows) cls.push(`grid-rows-[${g.rows.replace(/\s+/g, '_')}]`)
      if (g.autoFlow) cls.push('grid-flow-' + g.autoFlow.replace('column', 'col').replace(' ', '-'))
      if (g.justifyItems) cls.push('justify-items-' + g.justifyItems)
      if (g.alignItems) cls.push('items-' + g.alignItems)
    }

    const motions = (node.animations ?? []).map(normalizeMotion).filter(Boolean)
    const extras = { ...(!root && pinCss(node, parent)), ...itemCss(node, flowDir, pull), ...(motions.length ? { animation: motionToCss(motions, keyframes) } : {}) }

    if (node.kind === 'text') {
      const fs = node.fontSize ?? 14
      cls.push(TW_TEXT_SIZE[fs] ?? `text-[${fs}px]`)
      if (node.fontWeight && node.fontWeight !== 400) cls.push(TW_WEIGHT[node.fontWeight] ?? `font-[${node.fontWeight}]`)
      if (node.fontStyle === 'italic') cls.push('italic')
      const textStyle = { ...extras }
      const css = computeNodeCssStyles(doc, id, { root })
      for (const key of ['fontFamily', 'lineHeight', 'letterSpacing', 'whiteSpace', 'fontFeatureSettings', 'textWrap']) {
        if (css[key] !== undefined) textStyle[key] = css[key]
      }
      if (node.textFills?.length) {
        textStyle.background = node.textFills.map(fillToCssLayer).filter(Boolean).join(', ') || 'transparent'
        textStyle.backgroundClip = 'text'
        cls.push('text-transparent')
      } else if (node.color) cls.push(`text-[${node.color}]`)
      if (node.textVerticalAlign && node.textVerticalAlign !== 'top') {
        cls.push(node.textVerticalAlign === 'middle' ? 'content-center' : 'content-end')
      }
      if (node.textAlign && node.textAlign !== 'left') cls.push(`text-${node.textAlign}`)
      if (node.textDecoration === 'underline') cls.push('underline')
      else if (node.textDecoration === 'line-through') cls.push('line-through')
      if (node.textEllipsis) cls.push('truncate')
      if (node.lineClamp) cls.push(`line-clamp-${node.lineClamp}`)
      const attr = Object.keys(textStyle).length ? ` style={{ ${formatJsxStyle(textStyle)} }}` : ''
      return `${pad}<div className="${cls.join(' ')}"${languageAttribute(node)}${attr}>${jsxText(node)}</div>`
    }

    // Inline style fallback for non-trivial gradients/shadows
    const extraStyle = { ...extras }
    const line = l?.inlineLine && containerCss(node, undefined, doc.nodes)
    if (line?.display === 'block') Object.assign(extraStyle, line)
    if (fills.some((f) => f.type === 'gradient' || f.type === 'image' || f.type === 'pattern')) extraStyle.background = fills.map(fillToCssLayer).filter(Boolean).join(', ')
    const shadows = node.shadows?.length ? node.shadows : node.shadow ? [node.shadow] : []
    if (shadows.length) extraStyle.boxShadow = shadows.map((s) => `${s.inset ? 'inset ' : ''}${s.x}px ${s.y}px ${s.blur}px ${s.spread ?? 0}px ${s.color}`).join(', ')
    const extraAttr = Object.keys(extraStyle).length ? ` style={{ ${formatJsxStyle(extraStyle)} }}` : ''

    if (node.kind === 'image' && !node.fills?.some((f) => f.type === 'shader' && f.isVisible !== false)) {
      return `${pad}<img src="${escapeXml(node.imageSrc ?? '')}" alt="${escapeXml(node.name)}" className="${cls.join(' ')} object-${node.imageFit ?? 'fill'}"${extraAttr} />`
    }

    const childIds = node.children
    const children = [
      ...(node.fills ?? []).filter((f) => f.type === 'shader' && f.isVisible !== false).map((f) => `${pad}  ${shaderJsx(f, shaderImports)}`),
      ...childIds.map((cid) => serialize(cid, false, depth + 1)).filter(Boolean),
    ]
    if (line?.display === 'block') preserveInlineSpace(children, l.inlineLine)
    if (children.length === 0) return `${pad}<div className="${cls.join(' ')}"${languageAttribute(node)}${extraAttr} />`
    return `${pad}<div className="${cls.join(' ')}"${languageAttribute(node)}${extraAttr}>\n${children.join('\n')}\n${pad}</div>`
  }

  return wrapComponent(ids.map((id) => serialize(id, true, 0)).filter(Boolean).join('\n'), shaderImports, keyframes, ids.length)
}

/** 导出的网页用官方组件渲染着色器，需要联网。 */
const SHADER_SCRIPT = `
<script type="module">
import React from 'https://esm.sh/react@18.3.1'
import { createRoot } from 'https://esm.sh/react-dom@18.3.1/client'
import * as shaders from 'https://esm.sh/@paper-design/shaders-react@${PAPER_SHADERS_VERSION}?deps=react@18.3.1'
for (const el of document.querySelectorAll('x-shader[data-props]')) {
  createRoot(el).render(React.createElement(shaders[el.getAttribute('type')], { ...JSON.parse(el.dataset.props), style: { width: '100%', height: '100%' } }))
}
</script>`

/** Export selected node(s) as standalone Paper-format HTML document. */
export function exportNodeAsHtml(doc, ids, title = 'Design') {
  doc = expandInstances(doc)
  const keyframes = new Map()
  let official = false
  const serialize = (id, root = false) => {
    const node = doc.nodes[id]
    if (!node || !node.visible) return ''
    const style = computeNodeCssStyles(doc, id, { root, keyframes })
    const cssText = escapeXml(Object.entries(style)
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => `${k.startsWith('Webkit') ? `-webkit${camelToKebab(k.slice(6))}` : camelToKebab(k)}:${v}`)
      .join(';'))

    if (node.kind === 'text') {
      const inner = node.textRuns?.length
        ? node.textRuns.map((r) => {
            const rs = []
            if (r.color) rs.push(`color:${r.color}`)
            if (r.background) rs.push(`background-color:${r.background}`)
            if (r.fontWeight) rs.push(`font-weight:${r.fontWeight}`)
            if (r.fontStyle) rs.push(`font-style:${r.fontStyle}`)
            if (r.fontSize) rs.push(`font-size:${r.fontSize}px`)
            if (r.textDecoration && r.textDecoration !== 'none') rs.push(`text-decoration:${r.textDecoration}`)
            if (r.fontFamily) rs.push(`font-family:${fontStack(r.fontFamily)}`)
            if (r.letterSpacing !== undefined) rs.push(`letter-spacing:${r.letterSpacing}px`)
            for (const [k, v] of Object.entries(r.css ?? {})) rs.push(`${k.startsWith('Webkit') ? `-webkit${camelToKebab(k.slice(6))}` : camelToKebab(k)}:${v}`)
            const txt = escapeXml(r.text).replace(/\n/g, '<br/>')
            const lang = languageAttribute(r)
            const style = rs.length ? ` style="${escapeXml(rs.join(';'))}"` : ''
            return lang || style ? `<span${lang}${style}>${txt}</span>` : txt
          }).join('')
        : escapeXml(node.text ?? '').replace(/\n/g, '<br/>')
      return `<div id="${escapeXml(node.id)}"${languageAttribute(node)} style="${cssText}">${inner}</div>`
    }

    if (node.kind === 'image' && !node.fills?.some((f) => f.type === 'shader' && f.isVisible !== false)) {
      return `<img id="${escapeXml(node.id)}" src="${escapeXml(node.imageSrc ?? '')}" alt="${escapeXml(node.name)}" style="${cssText};object-fit:${node.imageFit ?? 'fill'}"/>`
    }

    const shaders = (node.fills ?? []).filter((f) => f.type === 'shader' && f.isVisible !== false)
    const shaderTags = shaders.map((source) => {
      const f = resolveShaderFill(source)
      const known = paperShader(f.shaderKind)
      if (!known) return ''
      official = true
      const attrs = changedShaderProps(f).map(([k, v]) => {
        const key = k === 'type' ? 'shader-type' : camelToKebab(k)
        return ` ${key}="${escapeXml(Array.isArray(v) ? v.join(' ') : v)}"`
      }).join('')
      return `<x-shader type="${known.component}"${attrs} data-props="${escapeXml(JSON.stringify(shaderProps(f)))}" style="position:absolute;inset:0;width:100%;height:100%"></x-shader>`
    }).join('')

    if (node.kind === 'vector') return vectorMarkup(doc, node, `style="${cssText}"`, null, shaderTags)
    const childIds = node.children
    const children = childIds.map((cid) => serialize(cid, false)).join('')
    const line = style.display === 'block' && node.layout?.inlineLine
    return `<div id="${escapeXml(node.id)}"${languageAttribute(node)} style="${cssText}">${shaderTags}${escapeXml(line?.before ?? '')}${children}${escapeXml(line?.after ?? '')}</div>`
  }

  const body = ids.map((id) => serialize(id, true)).join('')
  const lang = ids.map(id => doc.nodes[id]?.lang).find(tag => typeof tag === 'string') ?? 'zh-CN'
  return `<!doctype html>\n<html lang="${escapeXml(lang)}"><meta charset="utf-8"><title>${escapeXml(title)}</title><style>html,body{margin:0}svg{flex-shrink:0}${keyframes.size ? `\n${keyframesCss(keyframes)}` : ''}</style>${body}${official ? SHADER_SCRIPT : ''}</html>`
}

export function exportNodeAsReactCss(doc, ids) {
  doc = expandInstances(doc)
  return ids.map((id) => {
    const style = computeNodeCssStyles(doc, id, { root: true })
    return `{\n  ${formatJsxStyle(style, ',\n  ')}\n}`
  }).join(',\n\n')
}

export function exportNodeAsCss(doc, ids) {
  doc = expandInstances(doc)
  const rules = []
  const keyframes = new Map()
  const visit = (id, root = false) => {
    const node = doc.nodes[id]
    if (!node || !node.visible) return
    const cls = (node.name || node.id).toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-|-$/g, '') || node.id
    const body = formatCssRule(computeNodeCssStyles(doc, id, { root, keyframes }), '  ')
    rules.push(`.${cls} {\n${body}\n}`)
    for (const cid of node.children) visit(cid, false)
  }
  for (const id of ids) visit(id, true)
  if (keyframes.size) rules.push(keyframesCss(keyframes))
  return rules.join('\n\n')
}

/** Export Design Tokens as CSS custom properties, Tailwind v4 `@theme`, or W3C Design Tokens JSON. */
export function exportTokens(tokens = [], format = 'css') {
  const slug = (name) => name.trim().toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, '-').replace(/^-|-$/g, '') || 'token'
  const used = new Set()
  const unique = (prefix, name) => {
    let key = name
    for (let i = 2; used.has(prefix + key); i++) key = name + '-' + i
    used.add(prefix + key)
    return key
  }
  const unit = (tok) => {
    const t = tok.type ?? 'color'
    if (['spacing', 'radius', 'fontSize', 'letterSpacing', 'breakpoint', 'container'].includes(t)) {
      return /px|rem|em|%/.test(tok.value) ? tok.value : `${tok.value}px`
    }
    return tok.value
  }
  if (format === 'json') {
    const out = Object.create(null)
    for (const tok of tokens) {
      const grp = tok.type ?? 'color'
      out[grp] ??= Object.create(null)
      const type = ['color', 'fontFamily', 'fontWeight'].includes(grp) ? grp : ['opacity', 'lineHeight'].includes(grp) ? 'number' : 'dimension'
      out[grp][unique(grp + '/', tok.name)] = { $type: type, $value: type === 'number' ? Number(tok.value) : unit(tok) }
    }
    return JSON.stringify(out, null, 2)
  }
  const tailwind = { fontFamily: 'font', fontWeight: 'font-weight', fontSize: 'text', lineHeight: 'leading', letterSpacing: 'tracking' }
  const lines = tokens.map((tok) => {
    const type = slug(tok.type ?? 'color')
    const prefix = (format === 'tailwind' && Object.hasOwn(tailwind, tok.type) ? tailwind[tok.type] : type) + '-'
    return `  --${prefix}${unique(prefix, slug(tok.name))}: ${unit(tok)};`
  }).join('\n')
  if (format === 'tailwind') return `@theme {\n${lines}\n}`
  return `:root {\n${lines}\n}`
}

function distribute(mode, room, count) {
  if (mode === 'end') return [room, 0]
  if (mode === 'center') return [room / 2, 0]
  if (mode === 'space-between' && count > 1) return [0, Math.max(0, room) / (count - 1)]
  if (mode === 'space-around') return [room / (2 * count), Math.max(0, room) / count]
  if (mode === 'space-evenly') return [room / (count + 1), Math.max(0, room) / (count + 1)]
  return [0, 0]
}

// A headless MCP client has no CSS engine. Split fixed cards into lines before
// distributing the remaining space, using the same axes and gutters as the editor.
export function estimateFlex(box, children, layout, gap, place) {
  const row = layout.direction === 'row'
  const pad = (side) => layout.paddingSides?.[side] ?? (side === 'top' || side === 'bottom' ? layout.paddingY : layout.paddingX) ?? layout.padding ?? 0
  const x = box.x + pad('left'), y = box.y + pad('top')
  const w = Math.max(0, box.width - pad('left') - pad('right'))
  const h = Math.max(0, box.height - pad('top') - pad('bottom'))
  const main = row ? w : h, cross = row ? h : w
  const lines = []
  for (const child of children) {
    const fill = child.sizing?.[row ? 'w' : 'h'] === 'fill'
    const stretch = child.sizing?.[row ? 'h' : 'w'] === 'fill' || child.alignSelf === 'stretch'
    const [top, right, bottom, left] = marginPixels(child)
    const along = row ? left + right : top + bottom
    const across = row ? top + bottom : left + right
    const size = fill ? 0 : row ? child.width : child.height
    const depth = row ? child.height : child.width
    let line = lines.at(-1)
    if (!line || (layout.wrap && line.used + gap + size + along > main + 0.01)) {
      line = { items: [], used: 0, depth: 0, fill: 0 }
      lines.push(line)
    }
    line.used += size + along + (line.items.length ? gap : 0)
    line.depth = Math.max(line.depth, depth + across)
    if (fill) line.fill++
    line.items.push({ child, fill, stretch, top, left, along, across, size, depth })
  }
  if (!lines.length) return
  const lineGap = layout.wrapGap ?? Math.max(0, gap)
  const leftover = cross - lines.reduce((sum, line) => sum + line.depth, 0) - lineGap * (lines.length - 1)
  const mode = layout.wrap ? layout.alignContent ?? 'stretch' : 'start'
  const [offset, extra] = distribute(mode, leftover, lines.length)
  let pos = (row ? y : x) + offset
  for (const line of lines) {
    const depth = layout.wrap ? line.depth + (mode === 'stretch' ? Math.max(0, leftover) / lines.length : 0) : cross
    const room = main - line.used
    const [start, add] = distribute(layout.mainAlign, line.fill ? 0 : room, line.items.length)
    let cursor = (row ? x : y) + start
    for (const item of line.items) {
      const { child, top, left, along, across } = item
      const size = item.fill ? Math.max(0, room / line.fill) : item.size
      const d = item.stretch ? Math.max(0, depth - across) : item.depth
      const [shift] = distribute(child.alignSelf ?? layout.crossAlign, depth - d - across, 1)
      const a = cursor + (row ? left : top), b = pos + (row ? top : left) + shift
      if (row) place(child.id, a, b, size, d)
      else place(child.id, b, a, d, size)
      cursor += size + along + gap + add
    }
    pos += depth + lineGap + extra
  }
}

function svgTextLines(node) {
  if (!node.textRuns?.some(run => run.lang !== undefined)) return (node.text ?? '').split('\n').map(escapeXml)
  const lines = ['']
  for (const run of node.textRuns) {
    const lang = languageAttribute(run, 'xml:lang')
    for (const [i, line] of run.text.split('\n').entries()) {
      if (i) lines.push('')
      lines[lines.length - 1] += lang && line ? `<tspan${lang}>${escapeXml(line)}</tspan>` : escapeXml(line)
    }
  }
  return lines
}

/**
 * Pure-ESM SVG renderer working in both Browser (with `measureMap` + WebGL `shaderSnapshots`)
 * and Node/MCP (with approximate flex/grid layout engine).
 */
export function renderNodesToSvg(doc, ids, { measureMap, shaderSnapshots } = {}) {
  if (!ids || ids.length === 0) return null

  doc = expandInstances(doc)
  const { nodes } = doc

  // Approximate layout rectangles when measureMap is not supplied (server-side SVG)
  const rectCache = new Map()
  const computeFallbackRects = (id, ox, oy, forcedW, forcedH) => {
    const node = nodes[id]
    if (!node || !node.visible) return
    const w = forcedW ?? node.width
    const h = forcedH ?? node.height
    rectCache.set(id, { x: ox, y: oy, width: w, height: h })
    const children = (node.children).filter((cid) => nodes[cid]?.visible)
    if (children.length === 0) return

    const box = insideBorder(node, { x: ox, y: oy, width: w, height: h })
    const flow = []
    for (const cid of children) {
      const c = nodes[cid]
      if ((node.layout || node.grid) && !c.absoluteInFlex) flow.push(cid)
      else {
        const rect = pinnedRect(c, node, { width: w, height: h })
        computeFallbackRects(cid, box.x + rect.x, box.y + rect.y, rect.width, rect.height)
      }
    }
    const container = node
    if (container.layout) {
      const l = editableLayout(container)
      estimateFlex(box, flow.map((cid) => nodes[cid]), l, resolveNumericToken(doc, l.gapToken, l.gap), computeFallbackRects)
      return
    }

    if (container.grid) {
      estimateGrid(box, flow.map(cid => nodes[cid]), container, computeFallbackRects)
      return
    }

  }

  const getRect = (id) => {
    const m = measureMap?.get(id)
    // A 220 px layer measured through zoom can be 220.000017 px. Avoid
    // adding a transparent pixel to the SVG viewport when rounding up.
    if (m) return Object.fromEntries(['x', 'y', 'width', 'height'].map(k => [k, Math.round(m[k] * 1000) / 1000]))
    if (!rectCache.has(id)) {
      let root = nodes[id]
      while (root?.parentId && nodes[root.parentId]) root = nodes[root.parentId]
      if (root) computeFallbackRects(root.id, root.x, root.y, root.width, root.height)
    }
    return rectCache.get(id) ?? null
  }

  // The SVG applies each layer transform exactly once, inside the group.
  // Only the outer viewport must include all four transformed corners.
  const rects = ids.map((id) => {
    const r = getRect(id)
    const angle = nodes[id]?.rotation
    if (!r || !angle) return r
    const rad = angle * Math.PI / 180
    const c = Math.abs(Math.cos(rad)), s = Math.abs(Math.sin(rad))
    const width = Math.round((r.width * c + r.height * s) * 1e6) / 1e6
    const height = Math.round((r.height * c + r.width * s) * 1e6) / 1e6
    return { x: r.x + (r.width - width) / 2, y: r.y + (r.height - height) / 2, width, height }
  }).filter(Boolean)
  if (rects.length === 0) return null
  const bounds = {
    x: Math.min(...rects.map((r) => r.x)),
    y: Math.min(...rects.map((r) => r.y)),
    width: Math.max(1, Math.max(...rects.map((r) => r.x + r.width)) - Math.min(...rects.map((r) => r.x))),
    height: Math.max(1, Math.max(...rects.map((r) => r.y + r.height)) - Math.min(...rects.map((r) => r.y))),
  }

  const defs = []
  let gradSeq = 0

  const roundedRectPath = (x, y, w, h, [tl, tr, br, bl]) =>
    `M ${x + tl} ${y} H ${x + w - tr} Q ${x + w} ${y} ${x + w} ${y + tr} V ${y + h - br} Q ${x + w} ${y + h} ${x + w - br} ${y + h} H ${x + bl} Q ${x} ${y + h} ${x} ${y + h - bl} V ${y + tl} Q ${x} ${y} ${x + tl} ${y} Z`

  const renderNode = (id) => {
    const node = nodes[id]
    const rect = getRect(id)
    if (!node || !rect || !node.visible) return ''
    const x = rect.x - bounds.x
    const y = rect.y - bounds.y
    const fills = (node.textFills ?? fillsOfNode(doc, node)).filter((f) => f.isVisible !== false)
    const topFill = fills[0]
    const shotUrl = shaderSnapshots?.get(id)
    const bitmap = shotUrl || (topFill?.type === 'image' ? topFill.imageSrc : undefined)
    let fillAttr = 'transparent'
    if (bitmap && ['vector', 'ellipse', 'text'].includes(node.kind)) {
      const pid = `ink-${gradSeq++}`
      const fit = shotUrl ? 'none' : topFill.imageFit === 'cover' ? 'xMidYMid slice' : topFill.imageFit === 'contain' ? 'xMidYMid meet' : 'none'
      const size = `width="${rect.width}" height="${rect.height}"`
      defs.push(`<pattern id="${pid}" width="1" height="1" viewBox="0 0 ${rect.width} ${rect.height}" preserveAspectRatio="none"><image href="${escapeXml(bitmap)}" ${size} preserveAspectRatio="${fit}"/></pattern>`)
      fillAttr = `url(#${pid})`
    } else if (topFill?.type === 'solid') fillAttr = topFill.color ?? '#dddddd'
    else if (topFill?.type === 'gradient') {
      const gid = `grad-${id.replace(/[^a-zA-Z0-9_-]/g, '')}-${gradSeq++}`
      defs.push(svgPaint(topFill, gid))
      fillAttr = `url(#${gid})`
    } else if (topFill?.type === 'pattern') {
      const pid = `tile-${gradSeq++}`
      defs.push(svgPattern(topFill, fills[1], pid, x, y))
      fillAttr = `url(#${pid})`
    }

    const strokeAttr = node.stroke && node.stroke !== 'transparent'
      ? ` stroke="${escapeXml(node.stroke)}" stroke-width="${node.strokeWidth ?? 1}"${node.strokeDash?.length ? ` stroke-dasharray="${node.strokeDash.join(' ')}"` : ''}${node.strokeCap && node.strokeCap !== 'butt' ? ` stroke-linecap="${node.strokeCap}"` : ''}${node.strokeJoin && node.strokeJoin !== 'miter' ? ` stroke-linejoin="${node.strokeJoin}"` : ''}`
      : ''

    const shadows = node.shadows?.length ? node.shadows : node.shadow ? [node.shadow] : []
    const dropShadow = shadows.find((s) => !s.inset)
    const filterParts = []
    if (dropShadow) filterParts.push(`drop-shadow(${dropShadow.x}px ${dropShadow.y}px ${dropShadow.blur}px ${escapeXml(dropShadow.color)})`)
    const fCss = filterToCssString(node.filter)
    if (fCss) filterParts.push(fCss)
    const filterAttr = filterParts.length ? ` filter="${escapeXml(filterParts.join(' '))}"` : ''

    const opacity = resolveNumericToken(doc, node.opacityToken, node.opacity ?? 1)
    const opAttr = opacity !== 1 ? ` opacity="${opacity}"` : ''
    const blendAttr = node.blendMode && node.blendMode !== 'normal' ? ` style="mix-blend-mode:${escapeXml(node.blendMode)}"` : ''

    const transforms = []
    const cx = x + rect.width / 2
    const cy = y + rect.height / 2
    if (node.rotation) transforms.push(`rotate(${node.rotation} ${cx} ${cy})`)
    if (node.flipX || node.flipY) transforms.push(`translate(${cx} ${cy}) scale(${node.flipX ? -1 : 1} ${node.flipY ? -1 : 1}) translate(${-cx} ${-cy})`)
    const tfAttr = transforms.length ? ` transform="${transforms.join(' ')}"` : ''

    let clipAttr = ''
    if (node.clip) {
      const clipId = `clip-${id.replace(/[^a-zA-Z0-9_-]/g, '')}`
      const rx = node.kind === 'ellipse' ? rect.width / 2 : (node.radius ?? 0)
      defs.push(`<clipPath id="${clipId}"><rect x="${x}" y="${y}" width="${rect.width}" height="${rect.height}" rx="${rx}"/></clipPath>`)
      clipAttr = ` clip-path="url(#${clipId})"`
    }

    let content = ''
    if (node.kind === 'ellipse') {
      content = `<ellipse cx="${cx}" cy="${cy}" rx="${rect.width / 2}" ry="${rect.height / 2}" fill="${escapeXml(fillAttr)}"${strokeAttr}${filterAttr}/>`
    } else if (node.kind === 'vector') {
      // A fill-sized path stretches with its measured box, including Bézier handles.
      const sx = rect.width / Math.max(1, node.width), sy = rect.height / Math.max(1, node.height)
      const point = p => p && ({ x: x + p.x * sx, y: y + p.y * sy })
      const points = (node.points ?? []).map(p => ({ ...point(p), handleIn: point(p.handleIn), handleOut: point(p.handleOut) }))
      const d = vectorPathSvgD(points, node.closed !== false)
      content = `<path d="${escapeXml(d)}" fill="${escapeXml(fillAttr)}"${strokeAttr}${filterAttr}/>`
    } else if (node.kind === 'text') {
      const fs = resolveNumericToken(doc, node.fontSizeToken, node.fontSize ?? 14)
      const lh = resolveNumericToken(doc, node.lineHeightToken, node.lineHeight ?? 1.4)
      const ff = resolveToken(doc, node.fontFamilyToken, node.fontFamily ?? 'Inter')
      const fw = resolveNumericToken(doc, node.fontWeightToken, node.fontWeight ?? 400)
      const col = node.textFills?.length ? fillAttr : resolveToken(doc, node.colorToken, node.color ?? '#111111')
      const align = node.textAlign ?? 'left'
      const anchor = align === 'center' ? 'middle' : align === 'right' ? 'end' : 'start'
      const textX = align === 'center' ? x + rect.width / 2 : align === 'right' ? x + rect.width : x
      const lines = svgTextLines(node)
      const unused = Math.max(0, rect.height - lines.length * fs * lh)
      const offset = node.textVerticalAlign === 'middle' ? unused / 2 : node.textVerticalAlign === 'bottom' ? unused : 0
      const spans = lines.map((line, i) => `<tspan x="${textX}" y="${y + offset + fs + i * fs * lh}">${line}</tspan>`).join('')
      content = `<text fill="${escapeXml(col)}"${languageAttribute(node, 'xml:lang')} font-family="${escapeXml(ff)}" font-size="${fs}" font-weight="${fw}"${node.fontStyle === 'italic' ? ' font-style="italic"' : ''}${node.textDecoration ? ` text-decoration="${node.textDecoration}"` : ''} letter-spacing="${node.letterSpacing ?? 0}" text-anchor="${anchor}"${filterAttr}>${spans}</text>`
    } else {
      const rCorners = node.radiusCorners
      const rad = resolveNumericToken(doc, node.radiusToken, node.radius ?? 0)
      if (rCorners) {
        content = `<path d="${roundedRectPath(x, y, rect.width, rect.height, rCorners)}" fill="${escapeXml(fillAttr)}"${strokeAttr}${filterAttr}/>`
      } else {
        content = `<rect x="${x}" y="${y}" width="${rect.width}" height="${rect.height}" rx="${rad}" fill="${escapeXml(fillAttr)}"${strokeAttr}${filterAttr}/>`
      }
      if (node.kind === 'image' && node.imageSrc) {
        const fit = node.imageFit === 'cover' ? 'xMidYMid slice' : node.imageFit === 'contain' ? 'xMidYMid meet' : 'none'
        content += `<image href="${escapeXml(node.imageSrc)}" x="${x}" y="${y}" width="${rect.width}" height="${rect.height}" preserveAspectRatio="${fit}"${clipAttr}/>`
      }
      if (shotUrl) {
        content += `<image href="${escapeXml(shotUrl)}" x="${x}" y="${y}" width="${rect.width}" height="${rect.height}" preserveAspectRatio="none"${clipAttr}/>`
      }
      if (topFill?.type === 'image' && topFill.imageSrc) {
        const fit = topFill.imageFit === 'cover' ? 'xMidYMid slice' : topFill.imageFit === 'contain' ? 'xMidYMid meet' : 'none'
        content += `<image href="${escapeXml(topFill.imageSrc)}" x="${x}" y="${y}" width="${rect.width}" height="${rect.height}" preserveAspectRatio="${fit}"${clipAttr}/>`
      }
    }

    const childIds = node.children
    const children = childIds.map(renderNode).join('')
    return `<g${opAttr}${blendAttr}${tfAttr}${node.kind === 'image' ? '' : clipAttr}>${content}${children}</g>`
  }

  const body = ids.map(renderNode).join('')
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.ceil(bounds.width)}" height="${Math.ceil(bounds.height)}" viewBox="0 0 ${bounds.width} ${bounds.height}"><defs>${defs.join('')}</defs>${body}</svg>`
  return { svg, bounds }
}
