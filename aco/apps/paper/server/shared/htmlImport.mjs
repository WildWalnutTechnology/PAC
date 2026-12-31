/**
 * Shared HTML + CSS -> PAC Design layer importer.
 * Shared between MCP (`write_html`), browser clipboard paste, and HTML import dialog.
 */

import { computeStyle, parseStylesheet, splitTop, toPx } from './css.mjs'
import { describeElement, isVagueName } from './layerNames.mjs'
import { motionFromCss } from './motion.mjs'
import { shaderFromAttributes } from './shaderFill.mjs'
import { inspectSvg, unpackSvg } from './svgDesign.mjs'
import { imageKey } from './htmlAssets.mjs'
import { rejoinFlow } from './nodeCss.mjs'

const VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr',
])

const INLINE_TAGS = new Set([
  'b', 'strong', 'i', 'em', 'u', 's', 'del', 'ins', 'strike', 'mark', 'code', 'kbd', 'small', 'sup', 'sub', 'a', 'span', 'br', 'label', 'cite', 'q', 'abbr', 'time', 'var', 'samp', 'bdi', 'wbr', 'font',
])
const INLINE_BLOCK_TAGS = new Set(['button', 'input', 'select', 'textarea', 'img', 'svg', 'x-shader', 'video', 'canvas', 'iframe', 'progress', 'meter'])
const REPLACED_TAGS = new Set([...INLINE_BLOCK_TAGS].filter((t) => t !== 'button'))

const NAMED_COLORS = {
  transparent: 'transparent',
  black: '#000000',
  white: '#ffffff',
  red: '#ff0000',
  green: '#008000',
  blue: '#0000ff',
  gray: '#808080',
  grey: '#808080',
  silver: '#c0c0c0',
  yellow: '#ffff00',
  orange: '#ffa500',
  purple: '#800080',
  pink: '#ffc0cb',
  cyan: '#00ffff',
  magenta: '#ff00ff',
}

function makeUid(prefix = 'n_') {
  return `${prefix}${Math.random().toString(36).slice(2, 9)}`
}

export function decodeEntities(str) {
  return str
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
}

const splitTopLevel = splitTop
const splitWhitespaceTopLevel = (input) => splitTop(input, ' ')

function parseAttributes(raw) {
  const attrs = {}
  const re = /([a-zA-Z0-9_:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g
  let m
  while ((m = re.exec(raw))) {
    const name = m[1].toLowerCase()
    const value = m[2] ?? m[3] ?? m[4] ?? ''
    attrs[name] = decodeEntities(value)
  }
  return attrs
}

function parseHtmlTree(html) {
  const styles = []
  let title
  const cleaned = html
    .replace(/<!doctype[^>]*>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<title\b[^>]*>([\s\S]*?)<\/title>/gi, (_, text, offset, source) => {
      // An inline SVG's title does not name the enclosing design file.
      if (!title && !/<(?:svg|body)\b/i.test(source.slice(0, offset))) {
        title = decodeEntities(text).replace(/\s+/g, ' ').trim().slice(0, 120)
      }
      return ''
    })
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, '')
    .replace(/<style\b[^>]*>([\s\S]*?)<\/style>/gi, (_, css) => {
      styles.push(css)
      return ''
    })

  const root = { type: 'root', children: [] }
  const page = {}
  const stack = [root]
  const push = (child) => { const parent = stack[stack.length - 1]; child.parent = parent; parent.children.push(child) }
  const tagRe = /<(\/?)([a-zA-Z][a-zA-Z0-9:-]*)((?:"[^"]*"|'[^']*'|[^'">])*?)(\/?)>/g
  let lastIndex = 0
  let match

  while ((match = tagRe.exec(cleaned))) {
    const [full, closing, rawTag, rawAttrs, selfClose] = match
    const tag = rawTag.toLowerCase()
    if (match.index > lastIndex) {
      const text = decodeEntities(cleaned.slice(lastIndex, match.index))
      if (text) push({ type: 'text', text })
    }

    if (!closing && tag === 'svg') {
      // Paper HTML can break the closing tag before ">" and put another
      // icon immediately after it. Count nested viewports with the tokenizer.
      let depth = selfClose ? 0 : 1
      const start = tagRe.lastIndex
      while (depth) {
        const t = tagRe.exec(cleaned)
        if (!t) break
        if (t[2].toLowerCase() === 'svg') depth += t[1] ? -1 : t[4] ? 0 : 1
      }
      if (!depth) {
        const svgMarkup = cleaned.slice(match.index, tagRe.lastIndex)
        const attrs = parseAttributes(rawAttrs)
        push({
          type: 'element',
          tag: 'svg',
          attrs,
          svgMarkup,
          children: [],
        })
        lastIndex = tagRe.lastIndex
        continue
      }
      tagRe.lastIndex = start
      lastIndex = start
      continue
    }

    lastIndex = tagRe.lastIndex

    if (closing) {
      for (let i = stack.length - 1; i > 0; i -= 1) {
        if (stack[i].tag === tag) {
          stack.length = i
          break
        }
      }
      continue
    }

    if (tag === 'html' || tag === 'body') page[tag] = parseAttributes(rawAttrs)
    if (tag === 'html' || tag === 'head' || tag === 'body' || tag === 'meta' || tag === 'title' || tag === 'link' || tag === 'script') {
      if (tag === 'script') {
        const end = cleaned.toLowerCase().indexOf('</script>', tagRe.lastIndex)
        if (end !== -1) {
          tagRe.lastIndex = end + 9
          lastIndex = tagRe.lastIndex
        }
      }
      continue
    }

    const attrs = parseAttributes(rawAttrs)
    const el = { type: 'element', tag, attrs, children: [] }
    // <p> 和 <li> 可以省略结束标签。
    const open = stack[stack.length - 1].tag
    if ((open === 'p' && !INLINE_TAGS.has(tag) && !INLINE_BLOCK_TAGS.has(tag)) || (open === 'li' && tag === 'li')) stack.pop()
    push(el)
    if (!selfClose && !VOID_TAGS.has(tag)) stack.push(el)
  }

  if (lastIndex < cleaned.length) {
    const tail = decodeEntities(cleaned.slice(lastIndex))
    if (tail) push({ type: 'text', text: tail })
  }

  return { root, page, css: styles.join('\n'), title }
}

const HEX_NAMES = 'aliceblue f0f8ff antiquewhite faebd7 aqua 00ffff aquamarine 7fffd4 azure f0ffff beige f5f5dc bisque ffe4c4 blueviolet 8a2be2 brown a52a2a chocolate d2691e coral ff7f50 cornflowerblue 6495ed crimson dc143c darkblue 00008b darkgray a9a9a9 darkgreen 006400 darkorange ff8c00 darkred 8b0000 darkslategray 2f4f4f deeppink ff1493 deepskyblue 00bfff dimgray 696969 dodgerblue 1e90ff firebrick b22222 floralwhite fffaf0 forestgreen 228b22 fuchsia ff00ff gainsboro dcdcdc ghostwhite f8f8ff gold ffd700 goldenrod daa520 honeydew f0fff0 hotpink ff69b4 indigo 4b0082 ivory fffff0 khaki f0e68c lavender e6e6fa lightblue add8e6 lightgray d3d3d3 lightgreen 90ee90 lightpink ffb6c1 lightyellow ffffe0 lime 00ff00 limegreen 32cd32 linen faf0e6 maroon 800000 midnightblue 191970 mintcream f5fffa mistyrose ffe4e1 navy 000080 olive 808000 orangered ff4500 orchid da70d6 plum dda0dd rebeccapurple 663399 royalblue 4169e1 salmon fa8072 seagreen 2e8b57 sienna a0522d skyblue 87ceeb slateblue 6a5acd slategray 708090 snow fffafa springgreen 00ff7f steelblue 4682b4 tan d2b48c teal 008080 thistle d8bfd8 tomato ff6347 turquoise 40e0d0 violet ee82ee wheat f5deb3 whitesmoke f5f5f5 yellowgreen 9acd32'.split(' ')
for (let i = 0; i < HEX_NAMES.length; i += 2) NAMED_COLORS[HEX_NAMES[i]] = `#${HEX_NAMES[i + 1]}`

const pxNum = (val, base = 16) => toPx(val, { em: base })

function normColor(val) {
  if (!val) return undefined
  const s = val.trim()
  const named = Object.hasOwn(NAMED_COLORS, s.toLowerCase()) && NAMED_COLORS[s.toLowerCase()]
  if (named) return named
  if (/^(#[0-9a-f]{3,8}$|(rgba?|hsla?|hwb|oklch|oklab|lch|lab|color|color-mix|light-dark)\()/i.test(s)) return s
  return undefined
}

/** 四边简写（padding / margin / inset）→ [上, 右, 下, 左] 的原始值。 */
function boxSides(style, prop) {
  const parts = style[prop] ? splitTop(style[prop], ' ') : []
  const [t, r = t, b = t, l = r] = parts
  const block = splitTop(style[`${prop}-block`] ?? '', ' ')
  const inline = splitTop(style[`${prop}-inline`] ?? '', ' ')
  const name = (side) => (prop === 'inset' ? side : `${prop}-${side}`)
  return [
    style[name('top')] ?? style[`${prop}-block-start`] ?? block[0] ?? t, style[name('right')] ?? style[`${prop}-inline-end`] ?? inline[1] ?? inline[0] ?? r,
    style[name('bottom')] ?? style[`${prop}-block-end`] ?? block[1] ?? block[0] ?? b, style[name('left')] ?? style[`${prop}-inline-start`] ?? inline[0] ?? l,
  ]
}

const DIRECTIONS = { 'to top': 0, 'to top right': 45, 'to right top': 45, 'to right': 90, 'to bottom right': 135, 'to right bottom': 135, 'to bottom': 180, 'to bottom left': 225, 'to left bottom': 225, 'to left': 270, 'to top left': 315, 'to left top': 315 }

/** 渐变 → 可编辑的 Fill。画布模型表达不了的细节（像素色标、椭圆尺寸、重复渐变…）用 raw 原样渲染。 */
function parseGradient(expr) {
  const m = /^(repeating-)?(linear|radial|conic)-gradient\(([\s\S]*)\)$/i.exec(expr.trim())
  if (!m) return null
  const shape = m[2].toLowerCase()
  const parts = splitTop(m[3], ',')
  let exact = !m[1]
  let angle = shape === 'linear' ? 180 : 0
  let center = { x: 0.5, y: 0.5 }
  let interpolation = 'oklab'
  let length
  let start = 0
  const first = (parts[0] ?? '').toLowerCase()
  if (!normColor(splitTop(first, ' ')[0] ?? '')) {
    start = 1
    let rest = first
    const space = /\s*\bin (oklch|oklab|srgb|hsl|lab|lch)(?:\s+(shorter|longer|increasing|decreasing) hue)?/.exec(rest)
    if (space) {
      rest = rest.replace(space[0], '').trim()
      if (space[1] === 'oklch') interpolation = space[2] && space[2] !== 'shorter' ? `oklch-${space[2]}` : 'oklch'
      else if (space[1] !== 'srgb') exact = false
    }
    const deg = /(-?[\d.]+)(deg|turn|rad)/.exec(rest)
    if (deg) angle = Math.round(Number(deg[1]) * { deg: 1, turn: 360, rad: 57.29578 }[deg[2]] * 100) / 100
    if (shape === 'linear') {
      // 对角方向随宽高比变化，不等于 45°。
      if (rest in DIRECTIONS) { angle = DIRECTIONS[rest]; if (angle % 90) exact = false } else if (!deg && rest) exact = false
    } else {
      const at = /at\s+(\S+)(?:\s+(\S+))?/.exec(rest)
      const where = (v, d) => (v === undefined || v === 'center' ? d : /^[\d.-]+%$/.test(v) ? Number.parseFloat(v) / 100 : { left: 0, top: 0, right: 1, bottom: 1 }[v] ?? ((exact = false), d))
      if (at) center = /^(top|bottom)$/.test(at[1]) ? { x: where(at[2], 0.5), y: where(at[1], 0.5) } : { x: where(at[1], 0.5), y: where(at[2], 0.5) }
      if (shape === 'radial') {
        const size = rest.replace(/at\s.*$/, '').trim()
        if (size === 'circle') length = 1
        else if (size && size !== 'ellipse') exact = false
      }
    }
  }
  const stops = []
  const hints = parts.slice(start)
  for (const part of hints) {
    const [color, ...at] = splitTop(part, ' ')
    const c = normColor(color)
    if (!c) { exact = false; continue }
    const spots = at.map((v) => { const n = v.endsWith('%') ? Number.parseFloat(v) / 100 : /deg$/.test(v) ? Number.parseFloat(v) / 360 : v === '0' ? 0 : ((exact = false), undefined); if (n < 0 || n > 1) exact = false; return n })
    for (const position of spots.length ? spots : [undefined]) stops.push({ color: c, position, midpoint: 0.5 })
  }
  if (stops.length < 2) return null
  stops[0].position ??= 0
  stops[stops.length - 1].position ??= 1
  for (let i = 1; i < stops.length; i += 1) {
    if (stops[i].position !== undefined) { stops[i].position = Math.min(1, Math.max(stops[i - 1].position, stops[i].position)); continue }
    let j = i
    while (stops[j].position === undefined) j += 1
    stops[i].position = stops[i - 1].position + (Math.max(stops[j].position, stops[i - 1].position) - stops[i - 1].position) / (j - i + 1)
  }
  return { type: 'gradient', shape, angle, center, ...(length ? { length } : {}), interpolation, stops, ...(exact ? {} : { raw: expr.trim() }), isVisible: true }
}

/** background 全家 → fills（最上层在前）。 */
function parseBackground(style) {
  const long = (k) => splitTop(style[`background-${k}`] ?? '', ',')
  const layers = style.background ? splitTop(style.background, ',') : []
  const images = long('image')
  const list = (images.length ? images : layers).map((layer) => {
    const out = { image: null, color: undefined, rest: [] }
    for (const tok of splitTop(splitTop(layer, '/').join(' / '), ' ')) {
      if (/^(url|(repeating-)?(linear|radial|conic)-gradient|image-set)\(/i.test(tok)) out.image = tok
      else if (normColor(tok) && !images.length) out.color = normColor(tok)
      else if (!/^(none|scroll|local|fixed|text|(border|padding|content)-box|initial)$/i.test(tok)) out.rest.push(tok)
    }
    return out
  })
  const fills = []
  const blends = long('blend-mode')
  list.forEach((layer, i) => {
    if (!layer.image) return
    const pick = (k) => { const v = long(k); return v.length ? v[i % v.length] : undefined }
    const slash = layer.rest.indexOf('/')
    const repeats = layer.rest.filter((t) => /repeat|^space$|^round$/.test(t))
    const before = (slash < 0 ? layer.rest : layer.rest.slice(0, slash)).filter((t) => !repeats.includes(t))
    const after = slash < 0 ? [] : layer.rest.slice(slash + 1).filter((t) => !repeats.includes(t))
    const position = pick('position') ?? before.join(' ')
    const size = (pick('size') ?? after.join(' ')).toLowerCase()
    const repeat = pick('repeat') ?? repeats.join(' ')
    const url = /^url\(\s*(['"]?)([\s\S]*?)\1\s*\)$/i.exec(layer.image)?.[2]
    const placed = `${position || '0% 0%'}${size ? ` / ${size}` : ''} ${repeat || 'repeat'}`
    let fill
    if (url) {
      const imageFit = size === 'cover' ? 'cover' : size === 'contain' ? 'contain' : 'fill'
      const plain = (size === 'cover' || size === 'contain' || size === '100% 100%') && (size !== 'contain' || repeat === 'no-repeat') && /^(|center|50%|center center|50% 50%)$/.test(position)
      fill = { type: 'image', imageSrc: url, imageFit, ...(plain ? {} : { raw: `${layer.image} ${placed}` }), isVisible: true }
    } else {
      fill = parseGradient(layer.image)
      if (!fill) fill = { type: 'gradient', stops: [{ color: '#dddddd', position: 0, midpoint: 0.5 }, { color: '#a4a4a4', position: 1, midpoint: 0.5 }], raw: layer.image, isVisible: true }
      if (size && !/^(auto|cover|100%|100% 100%)$/.test(size)) fill.raw = `${layer.image} ${placed}`
    }
    if (blends[i % (blends.length || 1)] && blends[i % blends.length] !== 'normal') fill.blendMode = blends[i % blends.length]
    fills.push(fill)
  })
  const color = normColor(style['background-color']) ?? list.at(-1)?.color
  if (color && color !== 'transparent') fills.push({ type: 'solid', color, isVisible: true })
  return { fills, cleared: !fills.length && (color === 'transparent' || /^none$/i.test(style.background ?? '')) }
}

function parseBoxShadows(raw) {
  if (!raw || raw.trim() === 'none') return undefined
  const items = splitTopLevel(raw, ',')
  const out = []
  for (const item of items) {
    const tokens = splitWhitespaceTopLevel(item)
    let inset = false
    const nums = []
    let color = 'rgba(0,0,0,0.25)'
    for (const tok of tokens) {
      if (tok.toLowerCase() === 'inset') {
        inset = true
        continue
      }
      const n = pxNum(tok)
      if (n !== undefined) nums.push(n)
      else {
        const c = normColor(tok)
        if (c) color = c
      }
    }
    if (nums.length >= 2) {
      out.push({
        x: nums[0] ?? 0,
        y: nums[1] ?? 0,
        blur: Math.max(0, nums[2] ?? 0),
        spread: nums[3] ?? 0,
        color,
        ...(inset ? { inset: true } : {}),
      })
    }
  }
  return out.length ? out : undefined
}

function parseBorderSpec(raw) {
  if (!raw || raw.trim() === 'none') return { width: 0 }
  const tokens = splitWhitespaceTopLevel(raw)
  let width = 1
  let style = 'solid'
  let color
  for (const tok of tokens) {
    const low = tok.toLowerCase()
    if (low === 'solid' || low === 'dashed' || low === 'dotted') style = low
    else {
      const n = pxNum(tok)
      if (n !== undefined) width = n
      else {
        const c = normColor(tok)
        if (c) color = c
      }
    }
  }
  return { width, style, color }
}

function parseWeight(val) {
  if (!val) return undefined
  const s = val.trim().toLowerCase()
  if (s === 'bold') return 700
  if (s === 'semibold' || s === 'semi-bold') return 600
  if (s === 'medium') return 500
  if (s === 'normal') return 400
  if (s === 'light') return 300
  const n = Number.parseInt(s, 10)
  return Number.isFinite(n) ? n : undefined
}

function parseFontFamily(val) {
  if (!val) return undefined
  const first = splitTopLevel(val, ',')[0]
  return first ? first.replace(/^["']|["']$/g, '').trim() : undefined
}

function parseFilterString(raw) {
  if (!raw || raw.trim() === 'none') return undefined
  const out = {}
  const re = /([a-z-]+)\(([^)]+)\)/gi
  let m
  while ((m = re.exec(raw))) {
    const fn = m[1].toLowerCase()
    const arg = m[2].trim()
    const num = Number.parseFloat(arg)
    if (!Number.isFinite(num)) continue
    const ratio = arg.endsWith('%') ? num / 100 : num
    if (fn === 'blur') out.blur = num
    else if (fn === 'brightness') out.brightness = ratio
    else if (fn === 'contrast') out.contrast = ratio
    else if (fn === 'grayscale') out.grayscale = ratio
    else if (fn === 'invert') out.invert = ratio
    else if (fn === 'sepia') out.sepia = ratio
    else if (fn === 'saturate') out.saturate = ratio
    else if (fn === 'hue-rotate') out.hueRotate = num
  }
  return Object.keys(out).length ? out : undefined
}

function simplePlacement(value) {
  if (!value) return
  const parts = value.trim().toLowerCase().split(/\s+/)
  if (parts.length <= 2 && parts.every(v => /^(?:start|center|end|stretch)$/.test(v))) {
    return [parts[0], parts[1] ?? parts[0]]
  }
}

const PASS = [
  'min-width', 'max-width', 'min-height', 'max-height', 'aspect-ratio', 'z-index', 'order', 'clip-path', 'mask', 'mask-image', 'mask-size', 'mask-position', 'mask-repeat',
  'mask-composite', 'perspective', 'perspective-origin', 'transform-origin', 'transform-style', 'backface-visibility', 'isolation', 'object-position', 'border-image',
  'grid-area', 'grid-template-areas', 'grid-auto-rows', 'grid-auto-columns', 'justify-self', 'place-self', 'place-items', 'place-content', 'translate', 'rotate', 'scale',
  'text-shadow', '-webkit-text-fill-color', 'font-variant-numeric', 'font-variant-ligatures', 'font-variation-settings', 'font-stretch', 'font-kerning', 'word-spacing',
  'text-indent', 'writing-mode', 'hyphens', 'text-underline-offset', 'text-underline-position', 'overflow-wrap',
]
const camelKey = (k) => k.replace(/^-webkit-/, 'Webkit-').replace(/-([a-z])/g, (_, c) => c.toUpperCase())
const EM_LENGTH = /(-?[\d.]+)(em|rem|vw|vh)\b/g

/**
 * Apply CSS style declarations onto an OpenPaper DocNode (mutates `node` in place).
 * Reused by both `write_html` / HTML importer and `update_styles` MCP tool.
 *
 * ctx: { em, vw, vh, parentW, parentH, dir } — 父容器的已知尺寸和流向（'row' | 'column' | 'grid'，自由定位时为空）。
 * 换算不出像素值的（父宽未知时的百分比等）写进 node.css，由浏览器计算。
 */
export function applyCssToNode(node, style, ctx = {}) {
  if (!style || typeof style !== 'object') return node
  const em = pxNum(style['font-size'], ctx.em) ?? ctx.em ?? node.fontSize ?? 16
  const u = { em, vw: ctx.vw ?? 14.4, vh: ctx.vh ?? 9 }
  const len = (v, percent) => toPx(v, { ...u, percent })
  const position = style.position?.trim().toLowerCase()
  if (position === 'absolute' || position === 'fixed') node.absoluteInFlex = true
  else if (position) rejoinFlow(node)
  const css = { ...node.css }
  const set = (key, value) => { if (value === undefined || value === null || value === '') delete css[key]; else css[key] = String(value) }
  // node.css 里的 em / rem / vw 不能依赖画布的字号和视口，先换成 px。
  const fixed = (v) => (node.kind === 'text' ? String(v) : String(v).replace(/([\d.]+)ch\b/g, (_, n) => `${Math.round(Number(n) * em * 0.55)}px`)).replace(EM_LENGTH, (_, n, unit) => `${Math.round(Number(n) * { em, rem: 16, vw: u.vw, vh: u.vh }[unit] * 100) / 100}px`)
  const absolute = node.absoluteInFlex || !ctx.dir

  const FIT = /^(fit-content|max-content|min-content)$/
  for (const [axis, prop, basis, short] of [['width', 'width', ctx.parentW, 'w'], ['height', 'height', ctx.parentH, 'h']]) {
    const raw = style[prop]?.trim().toLowerCase()
    if (!raw) continue
    set(prop, undefined)
    if (node.sizing?.[short]) { node.sizing = { ...node.sizing }; delete node.sizing[short]; if (!Object.keys(node.sizing).length) delete node.sizing }
    if (axis === 'width') delete node.widthAuto
    if (raw === 'auto' || FIT.test(raw)) {
      if (axis === 'height') { if (node.layout && FIT.test(raw)) node.layout.hugH = true; else node.heightAuto = true }
      else if (FIT.test(raw)) {
        if (!absolute) node.sizing = { ...node.sizing, w: 'hug' }
        else if (node.kind === 'text') node.widthAuto = true
        else if (node.layout) node.layout.hugW = true
        else set('width', 'fit-content')
      }
      continue
    }
    const n = len(raw, absolute ? basis : undefined)
    if (n !== undefined) {
      node[axis] = Math.max(1, Math.round(n))
      if (axis === 'height') node.heightAuto = false
      if (node.layout) { node.layout = { ...node.layout }; delete node.layout[axis === 'width' ? 'hugW' : 'hugH'] }
    } else if (raw === '100%' && !absolute) {
      node.sizing = { ...node.sizing, [short]: 'fill' }
      // A percentage block size inside an auto-height column resolves to
      // content until the container acquires a definite height.
      if (ctx.importing && axis === 'height' && ctx.dir === 'column' && basis === undefined) {
        set('height', raw)
        set('flexBasis', 'auto')
      }
    }
    else if (/%|calc|min\(|max\(|clamp/.test(raw)) {
      set(prop, fixed(raw))
      node[axis] = Math.max(1, Math.round(len(raw, basis ?? (axis === 'width' ? 400 : 300)) ?? node[axis]))
      if (axis === 'height') node.heightAuto = false
    }
  }

  const [top, right, bottom, left] = boxSides(style, 'inset')
  const margins = boxSides(style, 'margin')
  if (absolute || node.absoluteInFlex) {
    for (const [pos, size, near, far, nearKey, farKey, basis, sizeProp, m0, m1] of [
      ['x', 'width', left, right, 'left', 'right', ctx.parentW, 'width', margins[3], margins[1]], ['y', 'height', top, bottom, 'top', 'bottom', ctx.parentH, 'height', margins[0], margins[2]],
    ]) {
      const a = near === 'auto' ? undefined : near
      const b = far === 'auto' ? undefined : far
      if (a === undefined && b === undefined) {
        // An unspecified axis follows the parent's alignment (static position).
        // Only do this on initial import, never on a partial style update.
        if (ctx.importing && node.absoluteInFlex && ctx.dir) set(nearKey, 'auto')
        continue
      }
      set(nearKey, undefined); set(farKey, undefined)
      const na = len(a, basis)
      const nb = len(b, basis)
      const sized = style[sizeProp] && !/^(auto|fit-content|max-content|min-content)$/.test(style[sizeProp])
      const known = basis !== undefined && !css[sizeProp]
      if (a !== undefined && b !== undefined && !sized) {
        if (na !== undefined && nb !== undefined && basis !== undefined) { node[pos] = Math.round(na); node[size] = Math.max(1, Math.round(basis - na - nb)); if (size === 'height') node.heightAuto = false; delete node[size === 'width' ? 'widthAuto' : '_'] }
        else { set(nearKey, fixed(a)); set(farKey, fixed(b)); set(sizeProp, 'auto'); if (na !== undefined) node[pos] = Math.round(na) }
      } else if (a !== undefined && b !== undefined && m0 === 'auto' && m1 === 'auto' && known && na !== undefined && nb !== undefined) {
        node[pos] = Math.round(na + (basis - na - nb - node[size]) / 2)
        margins[nearKey === 'left' ? 3 : 0] = margins[nearKey === 'left' ? 1 : 2] = undefined
      } else if (a !== undefined) {
        if (na !== undefined) node[pos] = Math.round(na)
        else set(nearKey, fixed(a))
      } else if (nb !== undefined && known && sized) node[pos] = Math.round(basis - nb - node[size])
      else {
        // 宽高由内容决定时，贴右、贴底只能交给浏览器。
        set(nearKey, 'auto'); set(farKey, fixed(b))
        if (nb !== undefined && basis !== undefined) node[pos] = Math.round(basis - nb - node[size])
      }
    }
  } else for (const [k, v] of [['top', top], ['right', right], ['bottom', bottom], ['left', left]]) if (v && v !== 'auto' && position === 'relative') set(k, fixed(v))

  if (margins.some((m) => m !== undefined)) {
    for (const k of ['marginTop', 'marginRight', 'marginBottom', 'marginLeft']) if (style.margin) set(k, undefined)
    const px = margins.map((m) => len(m))
    if (px.every((n) => n !== undefined && n === px[0]) && px[0] >= 0) node.margin = px[0] || undefined
    else {
      delete node.margin
      ;['marginTop', 'marginRight', 'marginBottom', 'marginLeft'].forEach((k, i) => { if (margins[i] !== undefined) set(k, margins[i] === '0' || px[i] === 0 ? undefined : fixed(margins[i])) })
    }
  }

  if (style.opacity != null) {
    const op = Number.parseFloat(style.opacity) / (style.opacity.trim().endsWith('%') ? 100 : 1)
    if (Number.isFinite(op)) node.opacity = Math.min(1, Math.max(0, op))
  }
  if (style['mix-blend-mode']) node.blendMode = style['mix-blend-mode'].trim()

  if (style.overflow || style['overflow-x'] || style['overflow-y']) {
    node.clip = [style.overflow, style['overflow-x'], style['overflow-y']].some((v) => /hidden|clip|auto|scroll/i.test(v ?? ''))
  }

  if (style.transform) {
    delete node.rotation; delete node.flipX; delete node.flipY
    set('transform', undefined)
    let rest = style.transform.trim()
    const take = (re, apply) => { const m = re.exec(rest); if (m) { apply(m); rest = rest.replace(m[0], '').trim() } }
    const only = /^(rotate\(-?[\d.]+deg\)|scale[XY]\(-1\)|\s)+$/i.test(rest)
    if (only) {
      take(/rotate\((-?[\d.]+)deg\)/i, (m) => { node.rotation = Number(m[1]) })
      take(/scaleX\(-1\)/i, () => { node.flipX = true })
      take(/scaleY\(-1\)/i, () => { node.flipY = true })
    } else if (rest !== 'none') set('transform', fixed(rest))
  }

  // Fills & backgrounds
  const background = parseBackground(style)
  if (node.kind === 'text' && /\btext\b/.test(style['background-clip'] ?? style['-webkit-background-clip'] ?? '') && background.fills.length) {
    node.textFills = background.fills
  } else if (background.fills.length) {
    node.fills = background.fills
    node.fill = background.fills.length === 1 && background.fills[0].type === 'solid' ? background.fills[0].color : undefined
  } else if (background.cleared) {
    node.fill = 'transparent'
    delete node.fills
  }

  // Border radius
  if (style['border-radius']) {
    const vals = splitWhitespaceTopLevel(style['border-radius'].split('/')[0]).map((v) => len(v, v.endsWith('%') ? undefined : 0))
    set('borderRadius', undefined)
    if (style['border-radius'].includes('/') || vals.some((v) => v === undefined)) {
      delete node.radius; delete node.radiusCorners
      set('borderRadius', fixed(style['border-radius']))
    } else {
      const [a, b = a, c = a, d = b] = vals.map((v) => Math.max(0, Math.round(v)))
      if (a === b && a === c && a === d) { node.radius = a; delete node.radiusCorners }
      else node.radiusCorners = [a, b, c, d]
    }
  }
  const corners = ['top-left', 'top-right', 'bottom-right', 'bottom-left'].map((c) => len(style[`border-${c}-radius`]))
  if (corners.some((v) => v !== undefined)) node.radiusCorners = corners.map((v, i) => Math.round(v ?? node.radiusCorners?.[i] ?? node.radius ?? 0))

  // Borders
  if (style.border) {
    const b = parseBorderSpec(style.border)
    if (b.width <= 0 || /\bnone\b/.test(style.border)) {
      delete node.stroke
      delete node.strokeWidth
    } else {
      node.stroke = b.color ?? style.color ?? '#111111'
      node.strokeWidth = b.width
      if (b.style === 'dashed') node.strokeDash = [6, 4]
      else if (b.style === 'dotted') node.strokeDash = [2, 4]
      else delete node.strokeDash
    }
  }
  if (style['border-color']) {
    const c = normColor(style['border-color'])
    if (c) node.stroke = c
  }
  if (style['border-width'] != null) {
    const w = len(style['border-width'])
    if (w !== undefined) node.strokeWidth = w
  }
  if (style['border-style']) {
    const st = style['border-style'].toLowerCase()
    if (ctx.importing && /^(solid|dotted|dashed)$/.test(st)) {
      // A missing custom color still leaves a real border in the box model.
      node.stroke ??= normColor(style.color ?? ctx.currentColor) ?? '#000000'
      node.strokeWidth ??= 3
    }
    if (st === 'dashed') node.strokeDash = [6, 4]
    else if (st === 'dotted') node.strokeDash = [2, 4]
    else if (st === 'solid') delete node.strokeDash
  }
  const sideOverrides = {}
  for (const side of ['top', 'right', 'bottom', 'left']) {
    if (style[`border-${side}`]) {
      const b = parseBorderSpec(style[`border-${side}`])
      sideOverrides[side] = { width: b.width, ...(b.color ?? style.color ? { color: b.color ?? style.color } : {}) }
    } else if (style[`border-${side}-width`] || style[`border-${side}-color`]) {
      const w = len(style[`border-${side}-width`])
      const c = normColor(style[`border-${side}-color`])
      sideOverrides[side] = {
        ...(w !== undefined ? { width: w } : { width: node.strokeWidth ?? 1 }),
        ...(c ? { color: c } : {}),
      }
    }
  }
  if (Object.keys(sideOverrides).length > 0) {
    // 没有整体边框时，未写的边就是没有边。
    const none = node.stroke ? {} : Object.fromEntries(['top', 'right', 'bottom', 'left'].map((s) => [s, { width: 0 }]))
    node.strokeSides = { ...none, ...(node.strokeSides ?? {}), ...sideOverrides }
  }

  // Outline
  if (style.outline) {
    if (/^(none|0)\b/.test(style.outline.trim())) delete node.outline
    else {
      const o = parseBorderSpec(style.outline)
      if (o.width > 0) node.outline = { width: o.width, color: o.color ?? '#111111', offset: len(style['outline-offset']) ?? 0 }
    }
  }

  // Shadows, Filters, Backdrop
  if (style['box-shadow'] != null) {
    const shadows = parseBoxShadows(style['box-shadow'])
    if (shadows) node.shadows = shadows
    else delete node.shadows
    delete node.shadow
  }
  if (style.filter != null) {
    set('filter', undefined)
    const f = parseFilterString(style.filter)
    if (/drop-shadow|url\(/.test(style.filter) || (style.filter.match(/[a-z-]+\(/g)?.length ?? 0) > Object.keys(f ?? {}).length) { set('filter', fixed(style.filter)); delete node.filter }
    else if (f) node.filter = f
    else delete node.filter
  }
  const backdrop = style['backdrop-filter'] ?? style['-webkit-backdrop-filter']
  if (backdrop != null) {
    const bf = parseFilterString(backdrop)
    if (bf?.blur) node.backdropBlur = bf.blur
    else delete node.backdropBlur
    set('backdropFilter', bf && Object.keys(bf).some((k) => k !== 'blur') ? backdrop : undefined)
  }

  // Flex / Grid layout
  const display = (style.display ?? '').toLowerCase()
  const pads = boxSides(style, 'padding')
  const hasAnyPad = pads.some((v) => v !== undefined)
  const [pt, pr, pb, pl] = pads.map((v) => Math.max(0, Math.round((len(v, ctx.parentW) ?? 0) * 10) / 10))
  const same = pt === pr && pt === pb && pt === pl
  const padBox = same ? { padding: pt } : pt === pb && pl === pr ? { padding: 0, paddingX: pl, paddingY: pt } : { padding: 0, paddingSides: { top: pt, right: pr, bottom: pb, left: pl } }
  const gaps = splitTop(style.gap ?? '', ' ').map((v) => len(v, ctx.parentW))
  const rowGap = len(style['row-gap']) ?? gaps[0]
  const columnGap = len(style['column-gap']) ?? gaps[1] ?? gaps[0]
  const justify = (style['justify-content'] ?? '').toLowerCase()

  if (display === 'grid' || display === 'inline-grid' || (node.grid && !display)) {
    const was = node.grid
    delete node.layout
    const grid = {
      columns: style['grid-template-columns'] ? fixed(style['grid-template-columns']) : was?.columns ?? (style['grid-auto-flow']?.includes('column') ? 'none' : '1fr'),
      ...(style['grid-template-rows'] ?? was?.rows ? { rows: style['grid-template-rows'] ? fixed(style['grid-template-rows']) : was.rows } : {}),
      columnGap: columnGap ?? was?.columnGap ?? 0,
      rowGap: rowGap ?? was?.rowGap ?? 0,
      ...(hasAnyPad || !was ? padBox : { padding: was.padding, paddingX: was.paddingX, paddingY: was.paddingY, paddingSides: was.paddingSides }),
      ...(was?.autoFlow ? { autoFlow: was.autoFlow } : {}), ...(was?.justifyItems ? { justifyItems: was.justifyItems } : {}), ...(was?.alignItems ? { alignItems: was.alignItems } : {}),
    }
    if (style['grid-auto-flow']) {
      const af = style['grid-auto-flow'].toLowerCase()
      grid.autoFlow = af.includes('column') ? (af.includes('dense') ? 'column dense' : 'column') : af.includes('dense') ? 'dense' : 'row'
    }
    const bare = (v) => v.replace(/^flex-/, '')
    const place = simplePlacement(style['place-items'])
    if (place || style['justify-items']) grid.justifyItems = bare(style['justify-items'] ?? place[1])
    if (place || style['align-items']) grid.alignItems = bare(style['align-items'] ?? place[0])
    node.grid = grid
    if (justify && justify !== 'start' && justify !== 'normal') set('justifyContent', justify)
    if (style['align-content'] && style['align-content'] !== 'normal') set('alignContent', style['align-content'])
  } else if (display === 'flex' || display === 'inline-flex' || node.layout) {
    delete node.grid
    const cur = node.layout ?? { direction: 'row', gap: 0, padding: 0, mainAlign: 'start', crossAlign: display ? 'stretch' : 'start' }
    const flow = style['flex-flow']?.toLowerCase().split(/\s+/)
    const dirRaw = style['flex-direction']?.toLowerCase() ?? (flow && (flow.find(v => /^(row|column)(-reverse)?$/.test(v)) ?? 'row'))
    const wrap = style['flex-wrap']?.toLowerCase() ?? (flow && (flow.find(v => /^(nowrap|wrap|wrap-reverse)$/.test(v)) ?? 'nowrap'))
    const direction = dirRaw ? (dirRaw.startsWith('column') ? 'column' : 'row') : display.includes('flex') ? 'row' : cur.direction
    if (dirRaw) set('flexDirection', dirRaw.endsWith('-reverse') ? dirRaw : undefined)
    const ai = (style['align-items'] ?? '').toLowerCase()
    const ALIGN = { center: 'center', 'flex-end': 'end', end: 'end', stretch: 'stretch', baseline: 'baseline', 'last baseline': 'baseline-last', 'flex-start': 'start', start: 'start' }
    const main = direction === 'row' ? columnGap : rowGap
    const cross = direction === 'row' ? rowGap : columnGap
    const next = {
      ...cur, direction,
      gap: Math.max(0, main ?? cur.gap),
      mainAlign: { center: 'center', 'flex-end': 'end', end: 'end', right: 'end', 'space-between': 'space-between', 'space-around': 'space-around', 'space-evenly': 'space-evenly', 'flex-start': 'start', start: 'start' }[justify] ?? cur.mainAlign,
      crossAlign: ALIGN[ai] ?? cur.crossAlign,
    }
    if (justify) set('justifyContent', undefined)
    const oldCross = direction === 'row' ? 'rowGap' : 'columnGap'
    const legacy = node.css?.[oldCross]
    if (cross !== undefined) next.wrapGap = Math.max(0, cross)
    else if (typeof legacy === 'string' && /^[\d.]+px$/.test(legacy)) next.wrapGap = Number.parseFloat(legacy)
    else if (main !== undefined && next.wrapGap === undefined && style.gap === undefined) next.wrapGap = cur.gap
    if (main !== undefined) delete next.gapToken
    if (style.gap !== undefined && main === cross) delete next.wrapGap
    set('rowGap', undefined)
    set('columnGap', undefined)
    if (hasAnyPad) {
      delete next.paddingX; delete next.paddingY; delete next.paddingSides
      Object.assign(next, padBox)
    }
    if (wrap?.startsWith('wrap')) next.wrap = true
    else if (wrap === 'nowrap') delete next.wrap
    if (style['align-content']) {
      const ac = style['align-content'].toLowerCase()
      next.alignContent = { center: 'center', 'flex-end': 'end', end: 'end', 'space-between': 'space-between', 'space-around': 'space-around', 'space-evenly': 'space-evenly', stretch: 'stretch' }[ac] ?? 'start'
    }
    if (style.height && FIT.test(style.height)) next.hugH = true
    node.layout = next
  } else if (hasAnyPad && node.kind === 'frame') {
    node.layout = { direction: 'column', gap: 0, ...padBox, mainAlign: 'start', crossAlign: 'stretch' }
  }

  // Child sizing in flex/grid
  const short = splitTop(style.flex ?? '', ' ')
  const plain = short.filter((t) => /^[\d.]+$/.test(t)).map(Number)
  const grow = style.flex === 'none' ? 0 : style.flex === 'auto' ? 1 : plain[0] ?? (style['flex-grow'] ? Number(style['flex-grow']) : undefined)
  const shrink = style.flex === 'none' ? 0 : plain[1] ?? (style['flex-shrink'] ? Number(style['flex-shrink']) : undefined)
  const basis = style['flex-basis'] ?? short.find((t) => !/^[\d.]+$/.test(t) && t !== 'none' && t !== 'auto') ?? (plain.length && style.flex ? '0%' : undefined)
  if (shrink !== undefined && Number.isFinite(shrink)) node.flexShrink = shrink
  if (style.flex) set('flex', undefined)
  if (grow > 0 || (basis && basis !== 'auto' && !/^0(px|%)?$/.test(basis))) {
    const mainAxis = ctx.dir === 'column' ? 'h' : 'w'
    if (grow === 1 && /^0(px|%)?$/.test(basis ?? 'auto')) {
      node.sizing = { ...node.sizing, [mainAxis]: 'fill' }
      // CSS flex:1 has an automatic minimum. A PAC Fill item ordinarily
      // has a zero minimum, which can collapse a no-wrap label to nothing.
      if (ctx.importing && ctx.dir && ctx.dir !== 'grid') {
        const dim = mainAxis === 'w' ? 'width' : 'height'
        if (!style[dim] || style[dim] === 'auto') set(dim, 'auto')
        if (!style['min-' + dim]) set(mainAxis === 'w' ? 'minWidth' : 'minHeight', 'auto')
        if (basis === '0%') set('flexBasis', basis)
      }
    } else {
      set('flex', `${grow ?? 0} ${shrink ?? 1} ${basis ? fixed(basis) : 'auto'}`)
      if (!style[mainAxis === 'w' ? 'width' : 'height']) set(mainAxis === 'w' ? 'width' : 'height', 'auto')
    }
  }
  const self = simplePlacement(style['place-self'])
  if (self) set('justifySelf', self[1])
  if (style['align-self'] || self) {
    const as = (style['align-self'] ?? self[0]).toLowerCase()
    node.alignSelf = as === 'auto' ? undefined : as === 'center' ? 'center' : as === 'flex-end' || as === 'end' ? 'end' : as === 'stretch' ? 'stretch' : 'start'
  }
  if (style['grid-column']) node.gridColumn = style['grid-column']
  if (style['grid-row']) node.gridRow = style['grid-row']

  // Typography
  if (style.color) {
    const c = normColor(style.color)
    if (c) node.color = c
  }
  if (style['font-family']) {
    const ff = parseFontFamily(style['font-family'])
    if (ff) node.fontFamily = ff
    if (node.kind === 'text') set('fontFamily', style['font-family'].includes(',') ? style['font-family'] : undefined)
  }
  if (style['font-size']) {
    const fs = pxNum(style['font-size'], ctx.em)
    if (fs !== undefined) node.fontSize = Math.max(1, fs)
  }
  if (style['font-weight']) {
    const fw = parseWeight(style['font-weight'])
    if (fw !== undefined) node.fontWeight = fw
  }
  if (style['font-style'] === 'italic') node.fontStyle = 'italic'
  else if (style['font-style'] === 'normal') delete node.fontStyle
  if (style['line-height']) {
    const lhRaw = style['line-height'].trim()
    set('lineHeight', undefined)
    const n = Number.parseFloat(lhRaw)
    if (lhRaw.endsWith('%') && Number.isFinite(n)) {
      node.lineHeight = n / 100
      if (ctx.importing && node.kind === 'text') set('lineHeight', lhRaw)
    }
    else if (/(px|em)$/.test(lhRaw)) {
      const px = len(lhRaw)
      if (px !== undefined) {
        node.lineHeight = px / Math.max(1, node.fontSize ?? em)
        // A rounded ratio can move a baseline by a whole pixel in Chrome.
        if (ctx.importing && node.kind === 'text' && lhRaw.endsWith('px')) set('lineHeight', lhRaw)
      }
    } else if (Number.isFinite(n)) node.lineHeight = n
  }
  if (style['letter-spacing']) {
    const ls = pxNum(style['letter-spacing'], node.fontSize ?? em)
    if (ls !== undefined) node.letterSpacing = ls
  }
  if (style['text-align']) {
    const ta = { start: 'left', end: 'right' }[style['text-align'].toLowerCase()] ?? style['text-align'].toLowerCase()
    if (ta === 'left' || ta === 'center' || ta === 'right' || ta === 'justify') node.textAlign = ta
  }
  const deco = style['text-decoration'] ?? style['text-decoration-line']
  if (deco) {
    const td = deco.toLowerCase()
    node.textDecoration = td.includes('underline') ? 'underline' : td.includes('line-through') ? 'line-through' : td.includes('overline') ? 'overline' : undefined
  }
  const shorthand = style['text-decoration']
  const parts = shorthand ? splitTop(shorthand, ' ') : []
  if (shorthand || style['text-decoration-style']) {
    const kind = style['text-decoration-style'] ?? parts.find((part) => /^(dotted|dashed|wavy)$/i.test(part))
    if (kind && /^(dotted|dashed|wavy)$/i.test(kind)) node.textDecorationStyle = kind.toLowerCase()
    else delete node.textDecorationStyle
  }
  if (shorthand || style['text-decoration-color']) {
    const c = style['text-decoration-color'] ? normColor(style['text-decoration-color']) : parts.map(normColor).find(Boolean)
    if (c) node.textDecorationColor = c
    else delete node.textDecorationColor
  }
  if (shorthand || style['text-decoration-thickness']) {
    const thickness = (part) => len(part, node.fontSize ?? em)
    const px = style['text-decoration-thickness'] ? thickness(style['text-decoration-thickness']) : parts.map(thickness).find(Number.isFinite)
    if (px > 0) node.textDecorationThickness = px
    else delete node.textDecorationThickness
  }
  if (style['text-decoration-skip-ink']) node.textDecorationSkipInk = style['text-decoration-skip-ink'] !== 'none'
  if (style['text-transform']) {
    const tt = style['text-transform'].toLowerCase()
    if (tt === 'uppercase' || tt === 'lowercase' || tt === 'capitalize') node.textTransform = tt
    else if (tt === 'none') delete node.textTransform
  }
  if (style['white-space'] === 'pre' || style['white-space'] === 'nowrap') node.textWrap = 'nowrap'
  else if (style['white-space']) delete node.textWrap
  if (style['word-break'] === 'keep-all') node.keepWords = true
  if (style['text-overflow'] === 'ellipsis') node.textEllipsis = true
  if (style['-webkit-line-clamp']) {
    const lc = Number.parseInt(style['-webkit-line-clamp'], 10)
    if (lc > 0) node.lineClamp = lc
  }
  if (style['text-wrap']) {
    const tw = style['text-wrap'].toLowerCase()
    if (tw === 'balance' || tw === 'pretty' || tw === 'nowrap') node.textWrap = tw
  }
  if (style['-webkit-text-stroke']) {
    const b = parseBorderSpec(style['-webkit-text-stroke'])
    if (b.width > 0) node.textStroke = { width: b.width, color: b.color ?? node.color ?? '#111111' }
  }
  if (style['font-feature-settings']) {
    const tags = [...style['font-feature-settings'].matchAll(/["']([a-z0-9]{4})["']/gi)].map((m) => m[1])
    if (tags.length) node.fontFeatures = tags
  }

  for (const prop of PASS) {
    if (style[prop] === undefined) continue
    const v = style[prop].trim()
    if (((prop === 'place-items' && node.grid) || prop === 'place-self') && simplePlacement(v)) {
      set(camelKey(prop), undefined)
      continue
    }
    if (prop === '-webkit-text-fill-color' && node.textFills) continue
    set(camelKey(prop), /^(none|normal|auto|initial|unset)$/.test(v) && !css[camelKey(prop)] ? undefined : fixed(v))
  }
  const mask = style['-webkit-mask'] ?? style['-webkit-mask-image']
  if (mask && !style.mask && !style['mask-image']) set(style['-webkit-mask'] ? 'mask' : 'maskImage', fixed(mask))

  if (Object.keys(css).length) node.css = css
  else delete node.css
  return node
}

/* ---------- HTML → 图层 ---------- */

const SVG_ROOT_STRIP_CSS_PROPS = new Set([
  'position', 'left', 'top', 'right', 'bottom', 'inset',
  'margin', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
  'z-index', 'transform', 'opacity', 'pointer-events',
  'display', 'flex', 'flex-grow', 'flex-shrink', 'flex-basis',
  'align-self', 'justify-self', 'grid-column', 'grid-row', 'grid-area',
])

function sanitizeStandaloneSvgMarkup(rawSvg) {
  return rawSvg.replace(/^<svg\b([^>]*)>/i, (_full, attrs) => {
    let nextAttrs = attrs
    if (!/\bxmlns\s*=/i.test(nextAttrs)) {
      nextAttrs = ` xmlns="http://www.w3.org/2000/svg"${nextAttrs}`
    }
    nextAttrs = nextAttrs.replace(/\sstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/i, (_m, dq, sq) => {
      const styleText = dq ?? sq ?? ''
      const kept = []
      for (const decl of styleText.split(';')) {
        const trimmed = decl.trim()
        if (!trimmed) continue
        const colon = trimmed.indexOf(':')
        if (colon === -1) continue
        const prop = trimmed.slice(0, colon).trim().toLowerCase()
        if (SVG_ROOT_STRIP_CSS_PROPS.has(prop)) continue
        kept.push(trimmed)
      }
      if (kept.length === 0) return ''
      return ` style="${kept.join(';')}"`
    })
    return `<svg${nextAttrs}>`
  })
}

const displayOf = (el, own) => {
  const d = own.display?.toLowerCase()
  if (d) return d
  return INLINE_TAGS.has(el.tag) ? 'inline' : INLINE_BLOCK_TAGS.has(el.tag) ? 'inline-block' : { table: 'table', tr: 'table-row', td: 'table-cell', th: 'table-cell' }[el.tag] ?? 'block'
}
const TEXT_RUN_FIELDS = ['lang', 'color', 'background', 'fontWeight', 'fontStyle', 'fontSize', 'fontFamily', 'textDecoration', 'letterSpacing']
const RUN_CSS = /^(opacity|padding|padding-.*|margin|margin-.*|border|border-.*|box-shadow|text-shadow|filter|vertical-align|text-transform|text-decoration-(color|style|thickness)|text-underline-offset|-webkit-text-stroke|-webkit-text-fill-color|transform|display|white-space|font-variation-settings|font-feature-settings|position|top|line-height)$/

/**
 * Convert an HTML string (with optional `<style>` blocks, `<svg>`, `<x-shader>`, flex/grid CSS)
 * into a flat `nodes` dictionary + `rootIds` array ready to attach to a Doc page or parent frame.
 *
 * parentSize: 目标父图层的内容尺寸和流向（{ w, h, dir }），用来换算百分比。
 */
export function importHtmlToNodes(html, { parentId = null, existingIds = new Set(), offsetX = 0, offsetY = 0, parentSize, imageSizes, designLayout = false } = {}) {
  const source = String(html ?? '')
  const { root, page, css: cssText, title } = parseHtmlTree(source)
  const viewport = parentSize?.w ? { width: parentSize.w, height: parentSize.h ?? 900 } : { width: 1440, height: 900 }
  const units = { rem: 16, vw: viewport.width / 100, vh: viewport.height / 100 }
  const sheet = parseStylesheet(cssText, viewport)
  const nodes = {}
  const rootIds = []
  const warnings = new Set()
  // Layers whose name was guessed because the markup does not give one.
  const unnamed = new Set()
  const notText = (c) => c.type !== 'text' || c.text.trim()

  const uniqueId = (hint, prefix) => {
    const clean = hint ? hint.replace(/[^a-zA-Z0-9_-]/g, '_') : ''
    if (clean && !existingIds.has(clean) && !nodes[clean]) return clean
    let cand = makeUid(prefix)
    while (existingIds.has(cand) || nodes[cand]) cand = makeUid(prefix)
    return cand
  }

  // html / body 只提供继承值、变量和画板背景，不单独成为图层。
  const isPage = !!page.html || !!page.body
  let base = { style: { 'font-size': '16px', ...(isPage && { color: '#000000' }) }, vars: {}, units: { ...units, em: 16 } }
  let bodyOwn = {}
  for (const tag of ['html', 'body']) {
    const el = { type: 'element', tag, attrs: page[tag] ?? {}, children: root.children, parent: tag === 'body' ? { type: 'element', tag: 'html', attrs: page.html ?? {}, children: [], parent: null } : null }
    base = computeStyle(el, sheet, base, base.units)
    if (tag === 'body') bodyOwn = base.own
    else if (base.own.background || base.own['background-color']) bodyOwn = { background: base.own.background ?? base.own['background-color'] }
  }
  /** 算好每个元素的样式，并把 ::before / ::after 变成普通子元素。 */
  const prepare = (el, parent, depth = 0) => {
    if (el.type !== 'element') return
    el.cs = el.cs ?? computeStyle(el, sheet, parent, parent.units)
    if (el.tag === 'svg' || depth > 200) return
    const pseudo = (which) => {
      const cs = computeStyle(el, sheet, el.cs, el.cs.units, which)
      if (!cs || !cs.own.content || /^(none|normal)$/.test(cs.own.content)) return null
      const text = [...cs.own.content.matchAll(/"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'/g)].map((m) => (m[1] ?? m[2]).replace(/\\([0-9a-f]{1,6})\s?/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/\\(.)/g, '$1')).join('')
      const child = { type: 'element', tag: 'span', attrs: {}, children: [], parent: el, cs, pseudo: which }
      if (text) child.children.push({ type: 'text', text, parent: child })
      return child
    }
    const before = pseudo('before')
    const after = pseudo('after')
    for (const c of el.children) prepare(c, el.cs, depth + 1)
    el.children = [...(before ? [before] : []), ...el.children, ...(after ? [after] : [])]
  }

  const hidden = (el) => el.type === 'element' && el.cs.own.display === 'none'
  const outOfFlow = (el) => el.type === 'element' && /^(absolute|fixed)$/.test(el.cs.own.position ?? '')
  const animated = (el) => el.cs.own.animation || el.cs.own['animation-name'] || el.attrs['data-motion']

  /** 可以并进一段富文本的行内元素。 */
  const isRun = (el) => {
    if (el.type === 'text') return true
    if (hidden(el)) return true
    if (REPLACED_TAGS.has(el.tag) || el.tag === 'button' || outOfFlow(el) || animated(el)) return false
    // In authored designs data-name identifies an editable layer, even inside a line.
    if (designLayout && el.attrs['data-name'] && !/^(br|wbr)$/.test(el.tag)) return false
    const d = displayOf(el, el.cs.own)
    const o = el.cs.own
    if (d === 'inline-block' ? o.width || o.height || o.overflow || o.border || o['border-radius'] || o['box-shadow'] || boxSides(o, 'padding').some((v) => v && pxNum(v) !== 0) : d !== 'inline' && d !== 'contents') return false
    if (el.pseudo && !el.children.length) return false
    return el.children.every(isRun)
  }
  const inlineLevel = (el) => el.type === 'text' || isRun(el) || (/^inline/.test(displayOf(el, el.cs.own)) && !outOfFlow(el))

  const mapRunCss = (own, em) => {
    const out = {}
    for (const [k, v] of Object.entries(own)) if (RUN_CSS.test(k) && !(k === 'display' && v === 'inline')) out[camelKey(k)] = String(v).replace(/(-?[\d.]+)(em|rem)\b/g, (_, n, unit) => `${Math.round(Number(n) * (unit === 'em' ? em : 16) * 100) / 100}px`)
    return out
  }

  /** 收集一段连续行内内容，按 CSS 规则折叠空白。 */
  const collectRuns = (list, baseCs) => {
    const runs = []
    const from = (cs) => {
      const s = cs.style
      const b = baseCs.style
      const r = {}
      if (s.color !== b.color && normColor(s.color)) r.color = normColor(s.color)
      if (s['font-weight'] !== b['font-weight'] && parseWeight(s['font-weight'])) r.fontWeight = parseWeight(s['font-weight'])
      if (s['font-style'] !== b['font-style']) r.fontStyle = s['font-style'] === 'italic' ? 'italic' : 'normal'
      if (s['font-size'] !== b['font-size']) r.fontSize = Number.parseFloat(s['font-size'])
      if (s['font-family'] !== b['font-family']) r.fontFamily = parseFontFamily(s['font-family'])
      if (s['letter-spacing'] !== b['letter-spacing']) r.letterSpacing = pxNum(s['letter-spacing']) ?? 0
      return r
    }
    const visit = (el, cur, cs) => {
      if (el.type === 'text') { if (el.text) runs.push({ text: el.text, pre: /^pre/.test(cs.style['white-space'] ?? ''), ...cur }); return }
      if (hidden(el)) return
      if (el.tag === 'br') { runs.push({ text: '\n', pre: true, br: true, ...cur }); return }
      const own = el.cs.own
      const next = { ...cur, ...from(el.cs) }
      if (el.cs.lang === baseCs.lang) delete next.lang
      else next.lang = el.cs.lang
      const td = own['text-decoration'] ?? own['text-decoration-line']
      if (td) next.textDecoration = /underline/.test(td) ? 'underline' : /line-through/.test(td) ? 'line-through' : /overline/.test(td) ? 'overline' : 'none'
      const css = { ...cur.css, ...mapRunCss(own, el.cs.units.em) }
      const bg = own.background ?? own['background-color'] ?? own['background-image']
      if (bg && !/^(none|transparent)$/.test(bg)) {
        const clip = /\btext\b/.test(own['background-clip'] ?? own['-webkit-background-clip'] ?? '')
        const solid = normColor(own['background-color'] ?? own.background)
        if (solid && !clip) next.background = solid
        else {
          css.background = own.background ?? own['background-image']
          if (clip) Object.assign(css, { WebkitBackgroundClip: 'text', backgroundClip: 'text', color: 'transparent' })
        }
      }
      if (Object.keys(css).length) next.css = css
      for (const c of el.children) visit(c, next, el.cs)
    }
    for (const el of list) visit(el, {}, baseCs)
    let space = true
    const out = []
    for (const { pre, br, ...r } of runs) {
      let text = r.text
      if (!pre) { text = text.replace(/[ \t\n\r\f]+/g, ' '); if (space && text.startsWith(' ')) text = text.slice(1) }
      if (br && out.length) out[out.length - 1].text = out[out.length - 1].text.replace(/ $/, '')
      if (!text) continue
      space = br || text.endsWith('\n') || (!pre && text.endsWith(' '))
      const prev = out[out.length - 1]
      if (prev && TEXT_RUN_FIELDS.every((k) => prev[k] === r[k]) && prev.css === r.css) prev.text += text
      else out.push({ ...r, text })
    }
    if (out.length && !runs.at(-1).pre) out[out.length - 1].text = out[out.length - 1].text.replace(/ $/, '')
    return out.filter((r) => r.text)
  }

  const typography = (style) => {
    const out = {}
    for (const k of ['color', 'font-family', 'font-size', 'font-weight', 'font-style', 'line-height', 'letter-spacing', 'text-align', 'text-transform', 'white-space', 'word-break', 'text-wrap', 'font-feature-settings', '-webkit-text-stroke', ...PASS.slice(PASS.indexOf('text-shadow'))]) if (style[k] !== undefined) out[k] = style[k]
    return out
  }

  const makeText = (runs, cs, own, pid, ctx, { id: hint, name, el } = {}) => {
    const text = runs.map((r) => r.text).join('')
    if (!text.trim()) return null
    const id = uniqueId(hint, 'txt_')
    const fontSize = Number.parseFloat(cs.style['font-size'])
    const node = {
      id, kind: 'text', name: name || text.trim().slice(0, 24) || 'Text', parentId: pid, children: [],
      ...(cs.lang !== undefined && { lang: cs.lang }),
      x: 0, y: 0, width: 300, height: Math.round(fontSize * 1.4), heightAuto: true,
      text,
      ...(runs.some((r) => TEXT_RUN_FIELDS.some((k) => r[k] !== undefined) || r.css) ? { textRuns: runs } : {}),
      fontFamily: 'Inter', fontSize: 16, fontWeight: 400, lineHeight: 1.2, ...(/^(normal)?$/.test(cs.style['line-height'] ?? '') ? { css: { lineHeight: 'normal' } } : {}), color: '#111111', visible: true, clip: false,
    }
    applyCssToNode(node, { ...typography(cs.style), ...own }, { ...ctx, importing: true, em: fontSize, vw: units.vw, vh: units.vh })
    node.width = own.width ? node.width : Math.max(20, Math.round(Math.min(ctx.parentW || 1200, Math.max(...text.split('\n').map((l) => [...l].reduce((n, c) => n + (c > '\u2e80' ? 1 : 0.55), 0))) * fontSize)))
    node.height = own.height ? node.height : Math.round(fontSize * node.lineHeight)
    if (el) applyMotion(node, el)
    nodes[id] = node
    return id
  }

  const applyMotion = (node, el) => {
    const own = el.cs.own
    const list = motionFromCss(own, sheet.keyframes)
    if (el.attrs['data-motion']) list.push(...motionFromCss({ animation: el.attrs['data-motion'] }, sheet.keyframes))
    if (!list.length) return
    // 播完停在最后一帧的动效，把最后一帧写成静态样式：截图、选中和导出都以它为准。
    node.animations = list.map((m) => {
      const last = m.keyframes?.at(-1)
      if (!last || last.offset !== 1 || !/^(forwards|both)$/.test(m.fill ?? '') || m.iterations === 0 || m.direction) return m
      const { 'animation-timing-function': _t, ...settled } = last.style
      applyCssToNode(node, Object.fromEntries(Object.entries(settled).filter(([k]) => /^(opacity|transform|filter|clip-path|translate|rotate|scale|color|letter-spacing|background-color)$/.test(k))), { em: el.cs.units.em, vw: units.vw, vh: units.vh })
      return { ...m, fill: 'backwards' }
    })
  }

  /** 盒子的内容区和内边距区尺寸，未知为 undefined。 */
  const sizeOf = new Map()

  const flowItem = (node, el, own, ctx, blockChild) => {
    if (node.absoluteInFlex || !ctx.dir) return
    const auto = !own.width || own.width === 'auto'
    if (ctx.dir === 'grid') { if (auto && !node.sizing?.w) node.sizing = { ...node.sizing, w: ctx.justifyItems && ctx.justifyItems !== 'stretch' ? 'hug' : 'fill' }; return }
    if (blockChild) node.flexShrink = 0
    if (ctx.dir === 'column') {
      const inline = blockChild && el && /^inline/.test(displayOf(el, own))
      const centered = node.css?.marginLeft === 'auto' || node.css?.marginRight === 'auto'
      const stretch = !inline && (node.alignSelf ?? ctx.crossAlign) === 'stretch' && !(centered && !blockChild)
      if (auto && !node.css?.width && !node.sizing?.w) {
        node.sizing = { ...node.sizing, w: stretch ? 'fill' : 'hug' }
        // 左右外边距为 auto 时，flex 项目不再拉伸，要写明宽度才能和普通文档流一致。
        if (stretch && centered) { delete node.sizing.w; node.css = { ...node.css, width: '100%' } }
      }
      if (inline) { const ta = ctx.textAlign; node.alignSelf ??= ta === 'center' ? 'center' : ta === 'right' ? 'end' : 'start' }
    } else if (auto && !node.css?.width && !node.sizing?.w && !node.css?.flex) node.sizing = { ...node.sizing, w: 'hug' }
  }

  const build = (el, pid, ctx, blockChild = false) => {
    if (hidden(el) || ['template', 'source', 'track', 'datalist', 'option', 'map', 'param', 'col', 'colgroup'].includes(el.tag)) return null
    const { style, own, units: eu } = el.cs
    // own 里的 currentColor 等已在 style 中替换。
    const mine = Object.fromEntries(Object.keys(own).map((k) => [k, style[k] ?? own[k]]))
    delete mine['font-size']; if (own['font-size']) mine['font-size'] = style['font-size']
    const isRoot = pid === null
    const given = [el.attrs['data-name'], el.attrs['aria-label'], el.attrs.alt].find((v) => v?.trim())?.trim()
    const nameOf = (fallback) => given || describeElement(el, fallback)
    const actx = { ...ctx, importing: true, currentColor: style.color, em: eu.em, vw: units.vw, vh: units.vh }
    const place = (node) => { if (ctx.top && !node.absoluteInFlex) { node.x = offsetX; node.y = offsetY } }
    const finish = (node) => { place(node); applyMotion(node, el); flowItem(node, el, own, ctx, blockChild); nodes[node.id] = node; if (!given) unnamed.add(node.id); return node.id }

    if (el.tag === 'svg') {
      const box = (el.attrs.viewbox ?? '').trim().split(/[\s,]+/).map(Number)
      const w = pxNum(el.attrs.width) ?? pxNum(mine.width, eu.em)
      const h = pxNum(el.attrs.height) ?? pxNum(mine.height, eu.em)
      const ratio = box.length === 4 && box[2] > 0 && box[3] > 0 ? box[2] / box[3] : 1
      let markup = sanitizeStandaloneSvgMarkup(el.svgMarkup)
      // 图层里的 SVG 是独立图片，拿不到页面的颜色和样式表，需要随图带上。
      const extra = []
      if (/currentcolor/i.test(markup + cssText) && !/^<svg[^>]*style="[^"]*\bcolor:/i.test(markup)) extra.push(`svg{color:${style.color ?? '#111111'}}`)
      if (/<text\b/i.test(markup) && style['font-family'] && !/^<svg[^>]*font-family/i.test(markup)) extra.push(`svg{font-family:${style['font-family']}}`)
      if (cssText && cssText.length < 60000 && /class=|var\(|animation/.test(markup)) extra.push(`${Object.entries(el.cs.vars).map(([k, v]) => `${k}:${v}`).join(';') ? `svg{${Object.entries(el.cs.vars).map(([k, v]) => `${k}:${v}`).join(';')}}` : ''}${sheet.text}\nsvg:root{position:static!important;inset:auto!important;width:100%!important;height:100%!important;margin:0!important;transform:none!important;animation:none!important;opacity:1!important;filter:none!important}`)
      if (extra.length) markup = markup.replace(/^<svg\b[^>]*>/i, (open) => (open.endsWith('/>') ? open : `${open}<style>${extra.join('\n').replace(/</g, '&lt;')}</style>`))
      const node = {
        id: uniqueId(el.attrs.id, 'img_'), kind: 'image', name: nameOf('SVG'), parentId: pid, children: [], x: 0, y: 0,
        width: Math.max(1, w ?? (h !== undefined ? h * ratio : ratio === 1 && !box[2] ? 48 : box[2])),
        height: Math.max(1, h ?? (w !== undefined ? w / ratio : box[3] || 48)),
        visible: true, clip: false, imageSrc: `data:image/svg+xml,${encodeURIComponent(markup)}`,
        imageFit: /preserveAspectRatio\s*=\s*["']none/i.test(el.svgMarkup) ? 'fill' : 'contain',
      }
      const sized = { ...mine }
      if (!sized.width && /%$/.test(el.attrs.width ?? '')) sized.width = el.attrs.width
      if (!sized.height && /%$/.test(el.attrs.height ?? '')) sized.height = el.attrs.height
      applyCssToNode(node, sized, actx)
      if (el.attrs['data-editable'] === 'true') {
        try {
          const { layers } = inspectSvg(markup, node)
          if (layers.length) unpackSvg(nodes, node, layers, () => uniqueId('', 'vec_'))
          else warnings.add('Complex SVG kept as an image. Edit its source in the image inspector.')
        } catch {
          warnings.add('SVG could not be converted to paths. Check its XML and embedded resources.')
        }
      }
      if (!own.width) own.width = 'px'
      return finish(node)
    }

    if (el.tag === 'img' || el.tag === 'video' || el.tag === 'canvas' || el.tag === 'iframe') {
      const fit = (own['object-fit'] ?? 'fill').toLowerCase()
      const src = el.tag === 'img' ? el.attrs.src ?? '' : el.attrs.poster ?? ''
      const natural = imageSizes?.get(imageKey(src) ?? src)
      if (/^https?:/i.test(src)) warnings.add('Remote images load from their original URL and may be blocked or disappear; prefer data: URLs, inline <svg>, gradients or shaders.')
      const node = {
        id: uniqueId(el.attrs.id, 'ima_'), kind: 'image', name: nameOf('Image'), parentId: pid, children: [], x: 0, y: 0,
        width: pxNum(el.attrs.width) ?? 240, height: pxNum(el.attrs.height) ?? 160, visible: true, clip: true, imageSrc: src,
        imageFit: fit === 'contain' ? 'contain' : fit === 'cover' || !own['object-fit'] ? 'cover' : 'fill',
      }
      applyCssToNode(node, mine, actx)
      if (natural?.width && natural.height) {
        const ratio = natural.width / natural.height
        const hasW = own.width ? own.width !== 'auto' : el.attrs.width != null
        const hasH = own.height ? own.height !== 'auto' : el.attrs.height != null
        if (!hasW) node.width = hasH ? node.height * ratio : natural.width
        if (!hasH) {
          node.height = node.width / ratio
          // A percentage or flex width can change again after import.
          if (hasW || node.sizing?.w === 'fill') {
            node.heightAuto = true
            node.css = { aspectRatio: natural.width + ' / ' + natural.height, ...node.css }
          }
        }
      }
      if (!own.width) own.width = 'px'
      return finish(node)
    }

    const kids = el.children.filter((c) => notText(c) && !hidden(c))
    const display = displayOf(el, own)
    const flex = /flex$/.test(display)
    const grid = /grid$/.test(display)
    const field = /^(input|textarea|select)$/.test(el.tag)
    const chrome = field || el.tag === 'button' || el.tag === 'x-shader' || own['border-radius'] || own['box-shadow'] || own['backdrop-filter'] || own['clip-path'] ||
      (own.border && !/^(none|0)/.test(own.border)) || Object.keys(own).some((k) => /^border-(top|right|bottom|left)$/.test(k)) ||
      boxSides(own, 'padding').some((v) => v && pxNum(v, eu.em) !== 0) || display === 'table-cell' ||
      (parseBackground(mine).fills.length > 0 && !/\btext\b/.test(own['background-clip'] ?? own['-webkit-background-clip'] ?? ''))

    // 只有文字 → 文字图层
    const wrapsBox = kids.length === 1 && kids[0].type === 'element' && displayOf(kids[0], kids[0].cs.own) === 'inline-block'
    const section = designLayout && /^(main|section|header|footer|nav|aside|article|form|fieldset)$/.test(el.tag)
    if (!section && !chrome && !grid && !flex && !wrapsBox && kids.length && kids.every(isRun)) {
      const runs = collectRuns(el.children, el.cs)
      const id = makeText(runs, el.cs, mine, pid, ctx, { id: el.attrs.id, name: el.attrs['data-name'], el })
      if (!id) return null
      const node = nodes[id]
      place(node)
      flowItem(node, el, own, ctx, blockChild)
      if ((!own.width || own.width === 'auto') && (node.absoluteInFlex || !ctx.dir) && !node.css?.width) {
        // 绝对定位的文字按内容定宽；受父宽限制时保留换行。
        const [, r, , l] = boxSides(own, 'inset')
        if (l !== undefined && r !== undefined && ctx.parentW !== undefined) { /* 已由左右边距定宽 */ }
        else if (own['max-width'] || (ctx.parentW !== undefined && node.width > ctx.parentW * 0.9)) { node.css = { ...node.css, width: ctx.top && !node.absoluteInFlex && ctx.parentW ? '100%' : 'max-content', maxWidth: own['max-width'] ? node.css?.maxWidth ?? own['max-width'] : `${ctx.parentW}px` } }
        else node.widthAuto = true
      }
      return id
    }

    // 容器
    const titled = ctx.single && title && !el.attrs['data-name'] && !el.attrs['aria-label']
    const node = {
      id: uniqueId(el.attrs.id, isRoot ? 'art_' : 'fra_'), kind: 'frame',
      ...(el.cs.lang !== undefined && (ctx.top || el.cs.lang !== el.parent?.cs?.lang) && { lang: el.cs.lang }),
      name: titled ? title : nameOf(isRoot ? 'Frame' : 'Container'),
      parentId: pid, children: [], x: 0, y: 0, width: ctx.parentW ?? 200, height: 120, fill: 'transparent', visible: true, clip: false,
    }
    if (isRoot) {
      const wide = isPage || /^(section|main|header|footer|article|nav)$/.test(el.tag) || own['max-width'] || /\d(vw|vh)\b/.test(source)
      node.width = wide ? viewport.width : 390
      node.height = wide ? viewport.height : 844
    }
    if (el.tag === 'x-shader') {
      const kind = el.attrs.type || el.attrs.shader || el.attrs.kind || el.attrs.name || el.attrs.preset || 'mesh-gradient'
      const { fill, error, warning } = shaderFromAttributes(kind, el.attrs)
      if (error || warning) warnings.add(error || warning)
      node.fills = [fill ?? shaderFromAttributes('mesh-gradient', el.attrs).fill]
      delete node.fill
      node.name = given || (!isVagueName(el.attrs.id) && el.attrs.id) || `Shader (${node.fills[0].shaderKind.replace('paper/', '')})`
      node.clip = true
      node.width = 480; node.height = 360
      for (const k of ['background', 'background-color', 'background-image']) delete mine[k]
      if (!mine.width && el.attrs.width) mine.width = /^\d+$/.test(el.attrs.width) ? `${el.attrs.width}px` : el.attrs.width
      if (!mine.height && el.attrs.height) mine.height = /^\d+$/.test(el.attrs.height) ? `${el.attrs.height}px` : el.attrs.height
    }
    if (el.tag === 'table') mine.display = 'flex', mine['flex-direction'] = 'column'
    if (/^(thead|tbody|tfoot)$/.test(el.tag)) mine.display = 'flex', mine['flex-direction'] = 'column'
    if (display === 'table-row') mine.display = 'flex'
    if (display === 'table-cell' && !own.width) mine.flex = '1 1 0%'
    contentBoxSize(el, own, mine, eu, ctx)
    if (!given && !titled) unnamed.add(node.id)
    applyCssToNode(node, mine, actx)
    if (isRoot) { delete node.absoluteInFlex; if (ctx.background) applyCssToNode(node, ctx.background, actx) }

    // 尺寸：先定自身，再给子元素换算百分比
    const minH = toPx(own['min-height'], { ...eu, percent: ctx.parentH })
    const minW = toPx(own['min-width'], { ...eu, percent: ctx.parentW })
    const maxW = toPx(own['max-width'], { ...eu, percent: ctx.parentW })
    const absolute = node.absoluteInFlex || !ctx.dir
    const [it, ir, ib, il] = boxSides(own, 'inset')
    const explicitW = (own.width && own.width !== 'auto' && toPx(own.width, { ...eu, percent: ctx.parentW }) !== undefined) || (absolute && il !== undefined && ir !== undefined && ctx.parentW !== undefined)
    const explicitH = (own.height && own.height !== 'auto' && toPx(own.height, { ...eu, percent: ctx.parentH }) !== undefined) || (absolute && it !== undefined && ib !== undefined && ctx.parentH !== undefined)
    const stretched = !absolute && ctx.dir === 'column' && (!own.width || own.width === 'auto' || own.width === '100%') && !/^inline/.test(display) && (node.alignSelf ?? ctx.crossAlign) === 'stretch'
    const freeBlock = ctx.top && !explicitW && !isRoot && ctx.parentW !== undefined && !node.absoluteInFlex && !/^inline/.test(display)
    const [, mr, , ml] = boxSides(own, 'margin').map((v) => pxNum(v, eu.em) ?? 0)
    let w = explicitW ? toPx(own.width, { ...eu, percent: ctx.parentW }) ?? node.width : (stretched || freeBlock) && ctx.parentW !== undefined ? ctx.parentW - ml - mr : isRoot ? node.width : undefined
    if (explicitW && absolute) w = node.width
    if (w !== undefined && maxW !== undefined && !(absolute && explicitW && !own.width)) w = Math.min(w, maxW)
    if (w !== undefined && minW !== undefined) w = Math.max(w, minW)
    const rootAuto = isRoot && !explicitH
    let h = explicitH ? (absolute ? node.height : toPx(own.height, { ...eu, percent: ctx.parentH })) : rootAuto && !own['min-height'] && !kids.some((c) => c.type === 'text' || !outOfFlow(c)) ? node.height : undefined
    if (w !== undefined) node.width = Math.max(1, Math.round(w))
    if (isRoot && maxW !== undefined && !explicitW) node.width = Math.round(w)
    if (h === undefined && minH !== undefined) node.height = Math.round(minH)

    const inner = node.layout ?? node.grid
    const sides = inner?.paddingSides ?? { top: inner?.paddingY ?? inner?.padding ?? 0, bottom: inner?.paddingY ?? inner?.padding ?? 0, left: inner?.paddingX ?? inner?.padding ?? 0, right: inner?.paddingX ?? inner?.padding ?? 0 }
    const edge = node.strokeSides ? 0 : node.stroke ? (node.strokeWidth ?? 1) * 2 : 0
    const content = { w: w === undefined ? undefined : Math.max(0, w - sides.left - sides.right - edge), h: h === undefined ? undefined : Math.max(0, h - sides.top - sides.bottom - edge) }
    const padding = { w: w === undefined ? undefined : w - edge, h: h === undefined ? undefined : h - edge }
    sizeOf.set(node.id, { content, padding })

    const flowKids = kids.filter((c) => !outOfFlow(c))
    const asBlock = !flex && !grid && !['table', 'thead', 'tbody', 'tfoot'].includes(el.tag) && display !== 'table-row'
    if (asBlock && !node.layout && flowKids.length) node.layout = { direction: 'column', gap: 0, padding: 0, mainAlign: 'start', crossAlign: 'stretch' }
    if (el.tag === 'button' && asBlock && node.layout) node.layout.mainAlign = 'center'
    nodes[node.id] = node

    const childCtx = (abs) => ({
      parentW: abs ? padding.w : content.w, parentH: abs ? padding.h : content.h,
      dir: node.layout?.direction ?? (node.grid ? 'grid' : undefined), crossAlign: node.layout?.crossAlign, justifyItems: node.grid?.justifyItems ?? own['place-items']?.split(' ').at(-1), textAlign: style['text-align'],
    })
    const add = (id) => { if (id) node.children.push(id); return id }
    const loose = { ...el.cs, own: {} }
    const textItem = (list, parent, ctx2, extra = {}) => {
      const id = makeText(collectRuns(list, el.cs), loose, extra, parent, ctx2)
      if (id && ctx2.dir === 'row') nodes[id].sizing = { w: 'hug' }
      else if (id && ctx2.dir) nodes[id].sizing = { w: ctx2.dir === 'column' && ctx2.crossAlign !== 'stretch' ? 'hug' : 'fill' }
      else if (id) nodes[id].widthAuto = true
      return id
    }

    if (field) {
      const text = el.attrs.value || el.attrs.placeholder || (el.tag === 'select' ? el.children.find((c) => c.tag === 'option')?.children[0]?.text : '')
      if (text) { const id = add(textItem([{ type: 'text', text }], node.id, childCtx(false))); if (id && !el.attrs.value && el.tag !== 'select') nodes[id].opacity = 0.55 }
    } else if (asBlock) {
      // 块级流：连续的行内内容合成一段文字；夹有按钮、图标、逐词动效等行内盒子时，这一行变成可换行的横排。
      let line = []
      let lastBottom = 0
      const bullets = el.tag === 'li' && (style['list-style'] ?? style['list-style-type'] ?? '') !== 'none' && !own.display
      const flushLine = () => {
        const items = line.filter((c) => c.type === 'element' || c.text.trim())
        const run = line
        line = []
        if (!items.length) return
        lastBottom = 0
        const c = childCtx(false)
        if (run.every(isRun) && !(items.length === 1 && items[0].type === 'element' && displayOf(items[0], items[0].cs.own) === 'inline-block')) { const id = add(textItem(run, node.id, c)); if (id) nodes[id].flexShrink = 0; return }
        if (items.length === 1) {
          const child = nodes[add(build(items[0], node.id, c, true))]
          // A solitary inline-block participates in a line box. Its last
          // line supplies the baseline to an outer flex row, not its first.
          if (node.layout && flowKids.length === 1 && (child?.kind === 'text' || child?.kind === 'image') && items[0].type === 'element' && displayOf(items[0], items[0].cs.own) === 'inline-block') {
            node.layout.inlineLine = { fontSize: style['font-size'], lineHeight: style['line-height'] ?? 'normal', fontFamily: style['font-family'] ?? 'serif', textAlign: style['text-align'] }
            if (/^(pre|pre-wrap|break-spaces)$/.test(style['white-space'])) {
              const at = run.indexOf(items[0])
              const spaces = (list) => list.map((v) => v.text).join('')
              Object.assign(node.layout.inlineLine, { whiteSpace: style['white-space'], before: spaces(run.slice(0, at)), after: spaces(run.slice(at + 1)) })
            }
            child.css = { ...child.css, display: 'inline-block' }
          }
          return
        }
        const align = { center: 'center', right: 'end', end: 'end' }[style['text-align']] ?? 'start'
        const rowId = uniqueId('', 'fra_')
        const graphic = items.some((i) => i.type === 'element' && REPLACED_TAGS.has(i.tag))
        nodes[rowId] = { id: rowId, kind: 'frame', name: 'Line', parentId: node.id, children: [], x: 0, y: 0, width: node.width, height: Math.round(eu.em * 1.4), heightAuto: true, fill: 'transparent', visible: true, clip: false, flexShrink: 0, sizing: { w: 'fill' },
          layout: { direction: 'row', gap: 0, padding: 0, mainAlign: align, crossAlign: graphic ? 'center' : 'baseline', wrap: true } }
        node.children.push(rowId)
        const rowCtx = { ...c, dir: 'row', crossAlign: nodes[rowId].layout.crossAlign }
        // 行内盒子之间的空白在横排里会消失，留在前一项的右侧。
        const gap = Math.round(eu.em * 0.26 * 10) / 10
        let group = []
        const put = (id, spaced) => { if (!id) return; nodes[rowId].children.push(id); if (spaced) nodes[id].css = { ...nodes[id].css, marginRight: `${gap + (Number.parseFloat(nodes[id].css?.marginRight) || 0)}px` } }
        const flushText = (spaced) => { if (group.length) put(textItem(group, rowId, rowCtx), spaced || /\s$/.test(group.at(-1).text ?? '')); group = [] }
        run.forEach((item, i) => {
          if (isRun(item) && !(item.type === 'text' && !item.text.trim())) { group.push(item); return }
          if (item.type === 'text') { if (group.length) group.push(item); return }
          flushText(false)
          const after = run[i + 1]
          put(build(item, rowId, rowCtx), after?.type === 'text' && /^\s/.test(after.text))
        })
        flushText(false)
        const words = nodes[rowId].children.map((id) => nodes[id].text?.trim()).filter(Boolean).join(' ')
        if (words) nodes[rowId].name = [...words].slice(0, 24).join('').trim()
      }
      // Defer overlays that follow a pending inline run, preserving its
      // paint order without splitting the line around a positioned badge.
      const positioned = []
      const flush = () => {
        flushLine()
        for (const child of positioned) add(build(child, node.id, childCtx(true)))
        positioned.length = 0
      }
      if (bullets) line.push({ type: 'text', text: el.parent?.tag === 'ol' ? `${siblingIndex(el)}. ` : '•  ', parent: el })
      for (const child of el.children) {
        if (hidden(child)) continue
        if (outOfFlow(child)) {
          if (line.some(notText)) positioned.push(child)
          else add(build(child, node.id, childCtx(true)))
          continue
        }
        if (inlineLevel(child)) { line.push(child); continue }
        flush()
        const id = add(build(child, node.id, childCtx(false), true))
        if (!id) continue
        // 相邻块的上下外边距合并，取较大的一个。
        const cn = nodes[id]
        const px = (v) => pxNum(v, 16) ?? 0
        const topM = cn.margin ?? px(cn.css?.marginTop)
        const bottomM = cn.margin ?? px(cn.css?.marginBottom)
        const eat = Math.min(topM, lastBottom)
        if (eat > 0) {
          const css = { ...cn.css }
          if (cn.margin) { for (const k of ['Right', 'Bottom', 'Left']) css[`margin${k}`] = `${cn.margin}px`; delete cn.margin }
          if (topM - eat > 0) css.marginTop = `${topM - eat}px`; else delete css.marginTop
          if (Object.keys(css).length) cn.css = css; else delete cn.css
        }
        lastBottom = bottomM
      }
      flush()
    } else {
      let group = []
      const flush = () => { if (group.some((c) => c.type === 'element' || c.text.trim())) add(textItem(group, node.id, childCtx(false))); group = [] }
      for (const child of el.children) {
        if (child.type === 'text') { group.push(child); continue }
        if (hidden(child)) continue
        flush()
        add(build(child, node.id, childCtx(outOfFlow(child))))
      }
      flush()
    }

    // 内容撑开的高度和宽度
    const autoH = !own.height || own.height === 'auto'
    if (isRoot) { if (autoH && h === undefined) node.heightAuto = true }
    else if (autoH && !explicitH && !node.css?.height && !node.layout?.hugH) node.heightAuto = true
    if (!isRoot && (!own.width || own.width === 'auto') && !node.css?.width) {
      if (absolute && !explicitW) {
        if (freeBlock) node.width = Math.max(1, Math.round(w))
        else if (node.layout) node.layout.hugW = true
        else if (node.grid || !node.children.length) node.css = { ...node.css, width: node.grid ? 'max-content' : 'auto' }
        if (!freeBlock && own['max-width']) { node.css = { ...node.css, width: 'max-content' }; if (node.layout) delete node.layout.hugW }
      }
    }
    flowItem(node, el, own, ctx, blockChild)
    place(node)
    applyMotion(node, el)
    return node.id
  }

  /** 网页默认 width 不含内边距和边框，图层尺寸含。 */
  const contentBoxSize = (el, own, mine, eu, ctx) => {
    if (own['box-sizing'] === 'border-box' || (/^(button|input|select|textarea|table)$/.test(el.tag) && !own['box-sizing'])) return
    const pad = boxSides(mine, 'padding').map((v) => toPx(v, { ...eu, percent: ctx.parentW }) ?? 0)
    const line = ['top', 'right', 'bottom', 'left'].map((side) => {
      const spec = mine[`border-${side}`] ?? mine.border
      return spec && !/\bnone\b/.test(spec) ? parseBorderSpec(spec).width : 0
    })
    const add = { width: pad[1] + pad[3] + line[1] + line[3], height: pad[0] + pad[2] + line[0] + line[2] }
    for (const k of ['width', 'height']) for (const p of [k, `min-${k}`, `max-${k}`]) {
      if (!add[k] || !own[p] || /%|auto|none|content/.test(own[p])) continue
      const n = toPx(own[p], eu)
      if (n !== undefined) own[p] = mine[p] = `${n + add[k]}px`
    }
  }

  const siblingIndex = (el) => el.parent.children.filter((c) => c.tag === 'li').indexOf(el) + 1

  let tops = root.children.filter(notText)
  // 整页 HTML 有多个顶层元素，或 body 自己负责排版时，合成一块画板。
  const bodyLayout = /flex|grid/.test(bodyOwn.display ?? '') || boxSides(bodyOwn, 'padding').some((v) => v && pxNum(v) !== 0)
  const only = tops.length === 1 && tops[0].type === 'element' ? computeStyle(tops[0], sheet, base, base.units).own : null
  const inset = isPage && only && (only['max-width'] || boxSides(only, 'margin').some((v) => v && pxNum(v) !== 0))
  if (parentId === null && (isPage || bodyOwn.background) && (inset || tops.filter((t) => t.type === 'text' || t.tag !== 'br').length > 1 || (bodyLayout && tops.length))) {
    const body = { type: 'element', tag: 'body', attrs: page.body ?? {}, children: root.children, parent: null, cs: base }
    for (const c of root.children) c.parent = body
    if (!body.cs.own['min-height'] && !body.cs.own.height) body.cs.own['min-height'] = `${viewport.height}px`
    if (!body.attrs['data-name'] && !body.attrs.id) body.attrs = { ...body.attrs, 'data-name': title || 'Page' }
    tops = [body]
  }
  const pageBackground = parentId === null && tops.length === 1 && tops[0].tag !== 'body' && !parseBackground(tops[0].type === 'element' ? computeStyle(tops[0], sheet, base, base.units).own : {}).fills.length
    ? Object.fromEntries(Object.entries(bodyOwn).filter(([k]) => k.startsWith('background'))) : undefined
  for (const el of tops) prepare(el, base)
  const ctx = { parentW: parentId === null ? undefined : parentSize?.w, parentH: parentId === null ? undefined : parentSize?.h, dir: parentSize?.dir, crossAlign: parentSize?.crossAlign, top: true, single: tops.length === 1, background: pageBackground }
  if (parentId === null) { ctx.parentW = viewport.width; ctx.parentH = viewport.height }
  for (let i = 0; i < tops.length; i += 1) {
    const el = tops[i]
    if (el.type === 'text' || (el.tag !== 'body' && isRun(el) && !INLINE_BLOCK_TAGS.has(el.tag) && el.type === 'element' && displayOf(el, el.cs.own) === 'inline' && !el.children.length)) {
      const id = makeText(collectRuns([el], base), { ...base, own: {} }, {}, parentId, ctx)
      if (id) { nodes[id].widthAuto = true; nodes[id].x = offsetX; nodes[id].y = offsetY; rootIds.push(id) }
      continue
    }
    const id = build(el, parentId, ctx)
    if (id) rootIds.push(id)
  }

  return { rootIds, nodes, unnamed: [...unnamed], ...(title ? { title } : {}), ...(warnings.size ? { warnings: [...warnings] } : {}) }
}
