/**
 * 交稿前的检查：把截图里容易看漏的问题逐条列出来，附上图层 id，方便直接改。
 * rects 是浏览器量出来的真实位置（坐标相对画板）；没有时只做不需要位置的检查。
 */
import { expandInstances } from './instances.mjs'
import { BUNDLED_FONTS } from './fonts.mjs'

const known = new Set(BUNDLED_FONTS.map((f) => f.name.toLowerCase()))
const GENERIC = /^(system-ui|-apple-system|blinkmacsystemfont|sans-serif|serif|monospace|ui-[a-z-]+|cursive|fantasy|inherit)$/i
const right = (r) => r.x + r.width, bottom = (r) => r.y + r.height
const cross = (a, b) => Math.max(0, Math.min(right(a), right(b)) - Math.max(a.x, b.x)) * Math.max(0, Math.min(bottom(a), bottom(b)) - Math.max(a.y, b.y))

function rgb(value) {
  const v = String(value ?? '').trim().toLowerCase()
  const hex = /^#([0-9a-f]{3,8})$/.exec(v)?.[1]
  if (hex && [3, 4, 6, 8].includes(hex.length)) {
    const full = hex.length <= 4 ? [...hex].map((c) => c + c).join('') : hex
    const n = [0, 2, 4, 6].map((i) => (i < full.length ? parseInt(full.slice(i, i + 2), 16) : 255))
    return { r: n[0], g: n[1], b: n[2], a: n[3] / 255 }
  }
  const fn = /^rgba?\(([^)]+)\)$/.exec(v)?.[1]?.split(/[\s,/]+/).filter(Boolean)
  if (fn?.length >= 3) {
    const part = (s, max) => (s.endsWith('%') ? (parseFloat(s) / 100) * max : parseFloat(s))
    return { r: part(fn[0], 255), g: part(fn[1], 255), b: part(fn[2], 255), a: fn[3] === undefined ? 1 : part(fn[3], 1) }
  }
  return v === 'white' ? { r: 255, g: 255, b: 255, a: 1 } : v === 'black' ? { r: 0, g: 0, b: 0, a: 1 } : null
}
const over = (top, under) => ({ r: top.r * top.a + under.r * (1 - top.a), g: top.g * top.a + under.g * (1 - top.a), b: top.b * top.a + under.b * (1 - top.a), a: 1 })
const luminance = (c) => {
  const f = (v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4 }
  return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b)
}
const contrast = (a, b) => { const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05) }

/** 图层自己的底色：'none' 没有，'mixed' 不是纯色，否则是颜色。 */
function paintOf(node) {
  if (node.kind === 'image') return 'mixed'
  const fills = (node.fills?.length ? node.fills : node.fill ? [{ type: 'solid', color: node.fill, isVisible: true }] : []).filter((f) => f.isVisible !== false)
  if (!fills.length) return 'none'
  if (fills.some((f) => f.type !== 'solid')) return 'mixed'
  const color = fills[0].color
  if (!color || color === 'transparent') return 'none'
  return rgb(color) ?? 'mixed'
}

// Keep the original English in reports consumed by tools. The editor passes its UI translator.
function defaultMessage(pattern, ...values) {
  return pattern.replace(/\{(\d+)\}/g, (_, index) => String(values[index]))
}

export function reviewDesign(source, topId, rects, tokens = [], uiText = defaultMessage) {
  const nodes = { ...expandInstances({ nodes: source, tokens }).nodes }
  const values = new Map(tokens.map((token) => [token.id, token.value]))
  const resolved = (node) => {
    if (!values.size) return node
    const copy = { ...node }
    for (const key of ['color', 'fontFamily', 'fill', 'opacity', 'fontWeight', 'fontSize']) {
      const value = values.get(node[key + 'Token'])
      if (value === undefined) continue
      if (key === 'color' || key === 'fontFamily' || key === 'fill') copy[key] = value
      else if (Number.isFinite(Number.parseFloat(value))) copy[key] = Number.parseFloat(value)
      if (key === 'fill' && node.fills?.[0]?.type === 'solid') copy.fills = [{ ...node.fills[0], color: value }, ...node.fills.slice(1)]
    }
    return copy
  }
  const issues = []
  const add = (level, rule, node, message) => issues.push({ level, rule, nodeId: node.instanceRoot ?? node.id, name: node.name, message })
  const top = nodes[topId]
  const order = []
  const parents = new Map()
  const walk = (id, chain) => {
    if (parents.has(id) || !nodes[id]) return
    const node = nodes[id] = resolved(nodes[id])
    if (node.visible === false || node.opacity === 0) return
    parents.set(id, chain)
    order.push(node)
    for (const child of node.children ?? []) walk(child, [...chain, id])
  }
  walk(topId, [])
  const texts = order.filter((n) => n.kind === 'text' && n.text?.trim())
  const width = rects?.[topId]?.width ?? top.width
  const frame = rects?.[topId] ?? { x: 0, y: 0, width: top.width, height: top.height }
  const fixed = !top.heightAuto && !top.layout?.hugH

  // 文案和素材
  for (const t of texts) if (/lorem ipsum|dolor sit amet|your (headline|text|title) here|placeholder|占位|此处(填写|输入)|这里是(标题|文案)/i.test(t.text)) add('error', 'placeholder-copy', t, uiText('Placeholder copy: “{0}”. Write the real line.', t.text.slice(0, 40)))
  for (const n of order) {
    if (n.kind === 'image' && !n.imageSrc) add(n.imageGen?.job ? 'info' : 'error', 'empty-image', n, n.imageGen?.job ? uiText('Still being generated.') : uiText('This picture frame is empty. Use place_image or remove it.'))
    if (rects?.[n.id]?.imageFailed) add('error', 'broken-image', n, uiText('The image failed to load. Replace it with an available asset.'))
    if (/^https?:/i.test(n.imageSrc ?? '')) add('warn', 'remote-image', n, uiText('Remote picture: it can break or be blocked. Save the file and place it with place_image.'))
  }

  // 字体和字号
  const families = new Map()
  for (const t of texts) {
    const name = (t.fontFamily ?? 'Inter').split(',')[0].replace(/["']/g, '').trim()
    if (!GENERIC.test(name) && !families.has(name)) families.set(name, t)
  }
  for (const [name, t] of families) if (!known.has(name.toLowerCase())) add('warn', 'font-not-bundled', t, uiText('“{0}” is not bundled, so other devices show a fallback. Pick one from get_design_guide(topic="type").', name))
  // 中文字体和等宽数字字体是配角，不占名额
  const latin = [...families.keys()].filter((f) => !/^noto (sans|serif) sc$|\bmono\b/i.test(f))
  if (latin.length > 2) add('warn', 'too-many-fonts', top, uiText('{0} type families ({1}). Keep two.', latin.length, latin.join(', ')))
  // 海报、幻灯片会缩小了看，字号跟着画面走；界面稿按原尺寸看，11px 起
  const poster = fixed && width >= 600 && (frame.height > width || width >= 1800)
  const small = poster ? Math.max(11, width * 0.0105) : 11
  const tiny = texts.filter((t) => (t.fontSize ?? 16) < small - 0.25)
  if (tiny.length) add('warn', 'tiny-text', tiny[0], uiText('{0}px is too small on a {1}px frame. Use at least {2}px.', Math.min(...tiny.map((t) => t.fontSize ?? 16)), Math.round(width), Math.ceil(small)) + (tiny.length > 1 ? ' ' + uiText('{0} layers: {1}{2}', tiny.length, tiny.slice(0, 12).map((t) => t.id).join(', '), tiny.length > 12 ? '...' : '') : ''))
  const sizes = texts.map((t) => t.fontSize ?? 16)
  if (fixed && width >= 600 && texts.length >= 4 && Math.max(...sizes) / Math.min(...sizes) < 3) add('warn', 'flat-hierarchy', top, uiText('Largest type is only {0}x the smallest. Make the headline much bigger or the rest quieter.', (Math.max(...sizes) / Math.min(...sizes)).toFixed(1)))

  // The browser can sample under the glyphs, including on photos and gradients.
  // Report the tenth percentile so a single glint does not flag an entire label.
  const sampled = []
  const index = new Map(order.map((n, i) => [n.id, i]))
  for (const t of texts) {
    const ink = rgb(rects?.[t.id]?.inkColor ?? t.color ?? '#111111')
    if (!ink || t.textFills?.length) continue
    const need = (t.fontSize ?? 14) >= 24 || (t.fontSize >= 18.67 && t.fontWeight >= 700) ? 3 : 4.5
    const check = ratio => {
      if (ratio < need - 0.05) add(ratio < need * 0.7 ? 'error' : 'warn', 'low-contrast', t, uiText('Contrast {0}:1, needs {1}:1.', ratio.toFixed(1), need))
    }
    const samples = rects?.[t.id]?.inkBackground
    if (Array.isArray(samples) && samples.length && !t.textRuns?.some(r => r.color || r.css?.color)) {
      const ratios = samples.map(c => {
        const base = { r: c >> 16 & 255, g: c >> 8 & 255, b: c & 255 }
        return contrast(over({ ...ink, a: ink.a * (t.opacity ?? 1) }, base), base)
      }).sort((a, b) => a - b)
      const ratio = ratios[Math.floor((ratios.length - 1) * 0.1)]
      sampled.push({ name: t.name, nodeId: t.instanceRoot ?? t.id, ratio: Math.round(ratio * 100) / 100, required: need, samples: ratios.length })
      check(ratio)
      continue
    }
    let ground = null
    let paintedAt = -1
    const layers = []
    for (const id of [...parents.get(t.id)].reverse()) {
      const p = paintOf(nodes[id])
      if (p === 'none') continue
      if (p === 'mixed') { ground = 'mixed'; break }
      layers.push(p)
      if (p.a >= 0.99) { ground = p; paintedAt = index.get(id); break }
    }
    if (ground === 'mixed' || (!ground && !layers.length)) continue
    const box = rects?.[t.id]?.text ?? rects?.[t.id]
    const covered = order.some((n, i) => {
      if (i <= paintedAt || i >= index.get(t.id) || parents.get(t.id).includes(n.id) || n.kind === 'text') return false
      // Without coordinates an intervening image is an unknown background.
      if (!box) return paintOf(n) === 'mixed'
      return paintOf(n) !== 'none' && rects[n.id] && cross(rects[n.id], box) > 0
    })
    if (covered) continue
    const base = layers.reduceRight((under, layer) => over(layer, under), { r: 255, g: 255, b: 255, a: 1 })
    check(contrast(over({ ...ink, a: ink.a * (t.opacity ?? 1) }, base), base))
  }

  if (rects) {
    for (const node of order) {
      if (!(node.layout || node.grid) || !rects[node.id]) continue
      const box = rects[node.id]
      // Intentional decorations (absolute children), rounded edges and ink overhang do not
      // count as a broken line. Flow children outside a frame are likely missing a wrap.
      const flow = node.children.filter((id) => parents.has(id) && !nodes[id].absoluteInFlex && !nodes[id].rotation && rects[id])
      for (const axis of ['x', 'y']) {
        if (node.css?.overflow === 'auto' || ['scroll', 'auto'].includes(node.css?.[axis === 'x' ? 'overflowX' : 'overflowY'])) continue
        const end = axis === 'x' ? right : bottom
        const bad = flow.filter((id) => rects[id][axis] < box[axis] - 1 || end(rects[id]) > end(box) + 1)
        if (!bad.length) continue
        const overflow = Math.ceil(Math.max(...bad.map((id) => Math.max(box[axis] - rects[id][axis], end(rects[id]) - end(box)))))
        const fix = axis === 'x' ? uiText('Try wrapping or a flexible width.') : uiText('Check line spacing and try Hug height.')
        add(node.clip ? 'error' : 'warn', 'layout-overflow', nodes[bad[0]], uiText('{0} layer(s) exceed “{1}” by {2}px on {3}. {4}', bad.length, node.name, overflow, axis, fix))
      }
    }
    for (const t of texts) {
      const box = rects[t.id]?.text
      if (!box || t.textEllipsis || t.lineClamp) continue
      const slack = Math.max(3, (t.fontSize ?? 16) * 0.12)
      const clip = parents.get(t.id).filter((id) => nodes[id].clip && rects[id]).map((id) => rects[id])
      const cut = clip.find((c) => box.x < c.x - slack || box.y < c.y - slack || right(box) > right(c) + slack || bottom(box) > bottom(c) + slack)
      if (cut) add('error', 'text-cut-off', t, uiText('“{0}” is cut off: it needs {1}x{2}px and runs past its frame.', t.text.slice(0, 30), Math.ceil(box.width), Math.ceil(box.height)))
      else if (box.x < frame.x - slack || right(box) > right(frame) + slack || box.y < frame.y - slack || (fixed && bottom(box) > bottom(frame) + slack)) add('error', 'text-off-frame', t, uiText('“{0}” runs outside the artboard.', t.text.slice(0, 30)))
      const parent = nodes[t.parentId]
      const host = rects[t.parentId]
      if (!cut && parent && t.parentId !== topId && host && paintOf(parent) !== 'none' && !t.absoluteInFlex && (right(box) > right(host) + 2 || bottom(box) > bottom(host) + slack)) add('warn', 'text-overflow', t, uiText('“{0}” sticks out of “{1}”.', t.text.slice(0, 30), parent.name))
      const words = t.text.trim().split(/\s+/)
      if (box.lines > 1 && box.lines >= words.length && words.length > 2 && !/[\u3040-\u9fff]/.test(t.text)) add('warn', 'squeezed-text', t, uiText('“{0}” breaks after every word. Give it more width.', t.text.slice(0, 30)))
    }
    for (let i = 0; i < texts.length; i++) {
      for (let j = i + 1; j < texts.length; j++) {
        const a = rects[texts[i].id]?.text, b = rects[texts[j].id]?.text
        if (!a?.lines || !b?.lines || texts[i].textEllipsis || texts[j].textEllipsis || texts[i].lineClamp || texts[j].lineClamp) continue
        // 行框比字形高，收掉上下的空白再比
        const ink = (r) => ({ ...r, y: r.y + (r.height / r.lines) * 0.18, height: Math.max(1, r.height - (r.height / r.lines) * 0.36) })
        if (cross(ink(a), ink(b)) > Math.min(a.width * a.height, b.width * b.height) * 0.12) add('error', 'text-overlap', texts[j], uiText('“{0}” overlaps “{1}”.', texts[j].text.slice(0, 24), texts[i].text.slice(0, 24)))
      }
    }
    // 差一两像素没对齐
    for (const n of order) {
      if (n.layout || n.grid || (n.children?.length ?? 0) < 2) continue
      const kids = n.children.map((id) => nodes[id]).filter((c) => c && c.visible !== false && !c.rotation && rects[c.id])
      // An icon can be built out of deliberately offset strokes.
      if (kids.every((child) => child.kind === 'vector')) continue
      for (const axis of ['x', 'y']) {
        const at = (c) => rects[c.id][axis]
        const same = new Map(kids.map((c) => [c, kids.filter((k) => Math.abs(at(k) - at(c)) < 0.9).length]))
        const peers = (c) => same.get(c)
        // 只报偏离多数的那一个，不连带报整列
        for (const [i, b] of kids.entries()) {
          const a = kids.find((k, j) => {
            const d = Math.abs(at(k) - at(b))
            return d >= 0.9 && d <= 3 && (peers(k) > peers(b) || (peers(k) === peers(b) && j < i))
          })
          if (a) add('warn', 'almost-aligned', b, uiText('{0}px off “{1}” on {2}. Align them or make the offset clear.', Math.abs(at(a) - at(b)).toFixed(0), a.name, axis))
        }
      }
    }
    if (fixed) {
      const used = Math.max(0, ...order.filter((n) => n.id !== topId && rects[n.id] && (paintOf(n) !== 'none' || n.kind === 'text')).map((n) => bottom(rects[n.id]) - frame.y))
      if (order.length > 3 && used < frame.height * 0.55) add('warn', 'unused-space', top, uiText('Everything sits in the top {0}% of the frame. Rebalance, or crop the frame.', Math.round((used / frame.height) * 100)))
    }
  }

  const moving = order.filter((n) => n.animations?.length || n.fills?.some((f) => f.type === 'shader')).length
  if (!moving) add('warn', 'no-motion', top, uiText('Nothing moves. Add an entrance and one ambient loop (set_motion or data-motion).'))
  const rank = { error: 0, warn: 1, info: 2 }
  issues.sort((a, b) => rank[a.level] - rank[b.level])
  return {
    ok: !issues.some((i) => i.level === 'error'),
    issues: issues.slice(0, 40),
    ...(sampled.length ? { contrast: sampled.sort((a, b) => a.ratio - b.ratio) } : {}),
    ...(issues.length > 40 ? { more: issues.length - 40 } : {}),
    stats: { layers: order.length, texts: texts.length, families: [...families.keys()], moving, autoLayout: order.filter((n) => (n.layout || n.grid) && n.children?.some(id => parents.has(id) && !nodes[id].absoluteInFlex)).length },
  }
}
