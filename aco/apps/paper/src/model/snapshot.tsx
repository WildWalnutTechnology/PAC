import { ui as uiText } from '../i18n'
import { readOrientation, withoutMotion, worldPixel, type Orientation } from '../canvas/measure'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { NodeView } from '../canvas/NodeView'
import { NodeHostContext, viewOnlyHost } from '../canvas/nodeHost'
import { expandInstances } from '../../server/shared/instances.mjs'
import { inlineUrls, inRange, toDataUrl } from './fontCss'
import { captureShaderSnapshots } from './images'
import type { Doc } from './types'

/**
 * 用画布自己的渲染组件离屏画一遍，再转成图片。截图、PNG 和 PDF 与画布同源，不再维护第二套渲染。
 * 画面取动效播完后的样子，着色器取固定时刻。
 */

const RECORDING = { ...viewOnlyHost, replay: true, recording: true }
const STILL = { ...viewOnlyHost, still: true }
const INHERITED = ['font-family', 'font-size', 'font-weight', 'color', 'line-height', 'letter-spacing', 'word-spacing', 'text-rendering', '-webkit-font-smoothing', 'font-feature-settings', 'font-synthesis', 'white-space', 'text-align']

const wait = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms))
const within = <T,>(work: Promise<T>, ms: number) => Promise.race([work, wait(ms)])

/** 只收画面用到的样式规则和字体分片。 */
async function collectCss(root: HTMLElement) {
  const families = new Set<string>()
  const chars = new Set<number>()
  for (const el of root.querySelectorAll<HTMLElement>('.node-text, .node-text *')) for (const f of getComputedStyle(el).fontFamily.split(',')) families.add(f.trim().replace(/^["']|["']$/g, '').toLowerCase())
  for (const c of root.textContent ?? '') { chars.add(c.codePointAt(0)!); for (const v of c.toUpperCase() + c.toLowerCase()) chars.add(v.codePointAt(0)!) }
  const out: Promise<string>[] = []
  const read = (rules: CSSRuleList, base: string) => {
    for (const rule of rules) {
      if (rule instanceof CSSFontFaceRule) {
        const s = rule.style
        if (families.has(s.getPropertyValue('font-family').replace(/["']/g, '').trim().toLowerCase()) && inRange(s.getPropertyValue('unicode-range'), chars)) out.push(inlineUrls(rule.cssText, base))
      } else if (rule instanceof CSSStyleRule) {
        let used = false
        try { used = !!root.querySelector(rule.selectorText) } catch { /* 浏览器私有选择器 */ }
        if (used) out.push(inlineUrls(rule.cssText, base))
      } else if (rule instanceof CSSMediaRule && window.matchMedia(rule.conditionText).matches) read(rule.cssRules, base)
    }
  }
  for (const sheet of document.styleSheets) {
    try { read(sheet.cssRules, sheet.href ?? document.baseURI) } catch { /* 跨域样式表 */ }
  }
  // 浏览器读回带 var() 的 background 简写时会丢值，渐变文字的规则要原样补上。
  return `${(await Promise.all(out)).join('\n')}\n.text-paint{background:var(--text-paint);-webkit-background-clip:text;background-clip:text}`
}

async function settle(stage: HTMLElement) {
  const until = Date.now() + 6000
  const shaders = () => [...stage.querySelectorAll<HTMLElement>('[data-paper-shader]')]
  const ready = () => !stage.querySelector('[data-shader-loading], [data-font-loading]') && shaders().every((el) => el.querySelector('canvas'))
  while (!ready() && Date.now() < until) await wait(40)
  if (stage.querySelector('.shader-fill')) await wait(160)
  const images = stage.querySelectorAll<Element & { decode?: () => Promise<void> }>('img, .node-image > svg > image')
  await within(Promise.allSettled([...images].map((img) => img.decode?.())), 4000)
  await within(document.fonts?.ready ?? Promise.resolve(), 4000)
  await wait(0)
}

/** 图片里的内嵌字体在第一次绘制之后才加载。画到连续两次结果相同为止。 */
async function drawn(image: HTMLImageElement, warm = false) {
  const canvas = document.createElement('canvas')
  const ratio = Math.min(1, 600 / Math.max(image.naturalWidth, image.naturalHeight))
  canvas.width = Math.max(1, Math.round(image.naturalWidth * ratio))
  canvas.height = Math.max(1, Math.round(image.naturalHeight * ratio))
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context) return
  let before = ''
  for (let i = 0; i < 8; i += 1) {
    context.clearRect(0, 0, canvas.width, canvas.height)
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    const now = canvas.toDataURL()
    if (now === before && (warm || i > 1)) return
    before = now
    await wait(warm ? 12 : 80)
  }
}

export interface Still { image: HTMLImageElement; width: number; height: number }

/** 离屏画出这些图层所在的画板，画好后交给 use 处理。 */
async function onStage<T>(doc: Doc, ids: string[], use: (stage: HTMLElement) => Promise<T>, recording = false): Promise<T | null> {
  doc = expandInstances(doc)
  const tops = [...new Set(ids.map((id) => { let at = id; for (let n = 0; doc.nodes[at]?.parentId && doc.nodes[doc.nodes[at].parentId!] && n < 200; n += 1) at = doc.nodes[at].parentId!; return at }))].filter((id) => doc.nodes[id])
  if (!tops.length) return null
  const stage = document.createElement('div')
  stage.setAttribute('aria-hidden', 'true')
  stage.style.cssText = 'position:fixed;left:-30000px;top:0;width:0;height:0;pointer-events:none'
  const from = getComputedStyle(document.querySelector('.camera') ?? document.body)
  for (const prop of INHERITED) stage.style.setProperty(prop, from.getPropertyValue(prop))
  document.body.appendChild(stage)
  const root = createRoot(stage)
  try {
    flushSync(() => root.render(
      <NodeHostContext.Provider value={recording ? RECORDING : STILL}>
        {tops.map((id) => <NodeView key={id} node={doc.nodes[id]} doc={doc} isArtboard={doc.nodes[id].kind === 'frame'} readOnly />)}
      </NodeHostContext.Provider>,
    ))
    await settle(stage)
    return await use(stage)
  } finally {
    root.unmount()
    stage.remove()
  }
}

export interface Measured {
  /** CSS layout position before rotating/mirroring a layer or its ancestors. */
  layout?: { x: number; y: number; width: number; height: number }
  imageFailed?: boolean
  shader?: string
  /** RGB samples beneath actual glyphs. Never sent for routine layout reads. */
  inkBackground?: number[]
  inkColor?: string
  x: number; y: number; width: number; height: number
  /** 文字实际占的区域，和行数。 */
  text?: { x: number; y: number; width: number; height: number; lines: number }
}

/** 每个图层画出来的真实位置，坐标相对各自画板的左上角。 */
export async function measureLayers(doc: Doc, ids: string[], includeShaders = false, sampleContrast = false): Promise<Record<string, Measured> | null> {
  return onStage(doc, ids, async (stage) => {
    const rects = readLayerRects(doc, stage)
    if (sampleContrast && ids.length === 1) await sampleInk(stage, ids[0], rects)
    if (includeShaders) {
      // Keep the measurement response within the transport's 64 MiB body limit.
      let available = 48 * 1024 * 1024
      for (const [id, url] of captureShaderSnapshots(stage)) {
        if (!rects[id] || url.length > available) continue
        rects[id].shader = url
        available -= url.length
      }
    }
    return rects
  })
}

export function readLayerRects(doc: Doc, stage: HTMLElement, scale = 1) {
  doc = expandInstances(doc)
  const out: Record<string, Measured> = {}
  const turns = new Map<string, Orientation>()
  const bases = new Map<string, DOMRect>()
  const n = (v: number) => Math.round(v * 10000 / scale) / 10000
  for (const el of stage.querySelectorAll<HTMLElement>('[data-node-id]')) {
    const id = el.dataset.nodeId!
    const node = doc.nodes[id]
    if (!node || out[id]) continue
    let top = id
    for (let i = 0; doc.nodes[top]?.parentId && i < 200; i += 1) top = doc.nodes[top].parentId!
    const base = bases.get(top) ?? stage.querySelector(`[data-node-id="${CSS.escape(top)}"]`)!.getBoundingClientRect()
    bases.set(top, base)
    const box = (r: DOMRect) => ({ x: n(r.left - base.left), y: n(r.top - base.top), width: n(r.width), height: n(r.height) })
    out[id] = box(el.getBoundingClientRect())
    const turn = readOrientation(el, out[id], node.parentId ? turns.get(node.parentId) : undefined)
    if (turn) {
      turns.set(id, turn)
      const board = turns.get(top)?.layout
      const { x, y, width, height } = turn.layout
      out[id].layout = { x: worldPixel(x - (board?.x ?? 0)), y: worldPixel(y - (board?.y ?? 0)), width, height }
    }
    const img = node.kind === 'image' && el.querySelector('img')
    if ((img && img.complete && !img.naturalWidth) || (node.kind === 'image' && el.querySelector('[data-image-failed]'))) out[id].imageFailed = true
    if (node.kind === 'text' && el.textContent?.trim()) {
      const range = document.createRange()
      range.selectNodeContents(el)
      const rows: DOMRect[] = []
      for (const r of range.getClientRects()) if (r.width > 0.5 && !rows.some((o) => Math.min(o.bottom, r.bottom) - Math.max(o.top, r.top) > Math.min(o.height, r.height) * 0.6)) rows.push(r)
      out[id].text = { ...box(range.getBoundingClientRect()), lines: rows.length }
    }
  }
  return out
}

/** Static markup, computed fonts and placed assets are shared by all video frames. */
async function scene(stage: HTMLElement, ids: string[], recording = false) {
  const picked = ids.map((id) => stage.querySelector<HTMLElement>(`[data-node-id="${CSS.escape(id)}"]`)).filter((el): el is HTMLElement => !!el)
  if (!picked.length) return null
  const boxes = withoutMotion(stage, () => picked.map((el) => ({ rect: el.getBoundingClientRect(), turned: getComputedStyle(el).transform !== 'none' })))
  const left = Math.min(...boxes.map(({ rect }) => rect.left))
  const top = Math.min(...boxes.map(({ rect }) => rect.top))
  const width = Math.max(1, Math.ceil(Math.max(...boxes.map(({ rect }) => rect.right)) - left - 0.01))
  const height = Math.max(1, Math.ceil(Math.max(...boxes.map(({ rect }) => rect.bottom)) - top - 0.01))
  const css = (await collectCss(stage)).replace(/&/g, '&amp;').replace(/</g, '&lt;')
  const page = document.createElement('div')
  page.setAttribute('style', `${stage.getAttribute('style')};position:relative;left:0;top:0;width:${width}px;height:${height}px;overflow:hidden`)
  const timeline: Array<{ animation: Animation; target: HTMLElement; copy: HTMLElement; keys: string[] }> = []
  const pictures: Array<{ canvas: HTMLCanvasElement; image: HTMLImageElement; seek?: (ms: number) => void }> = []

  for (const [i, el] of picked.entries()) {
    const copy = el.cloneNode(true) as HTMLElement
    const { rect, turned } = boxes[i]
    if (recording) {
      const originals = [el, ...el.querySelectorAll<HTMLElement>('*')]
      const clones = [copy, ...copy.querySelectorAll<HTMLElement>('*')]
      const index = new Map(originals.map((node, i) => [node, clones[i]]))
      for (const animation of el.getAnimations({ subtree: true })) {
        const effect = animation.effect
        if (!(effect instanceof KeyframeEffect) || !(effect.target instanceof HTMLElement) || !animation.id.startsWith('pac-motion')) continue
        const target = effect.target, twin = index.get(target)
        if (!twin) continue
        const keys = [...new Set(effect.getKeyframes().flatMap(Object.keys))]
          .filter((key) => !['offset', 'computedOffset', 'easing', 'composite'].includes(key))
          .map((key) => key.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase()))
        timeline.push({ animation, target, copy: twin, keys })
      }
    }
    for (const img of copy.querySelectorAll('img')) {
      const src = img.getAttribute('src') ?? ''
      if (src && !src.startsWith('data:')) img.setAttribute('src', await toDataUrl(new URL(src, document.baseURI).href).catch(() => 'data:,'))
    }
    for (const node of [copy, ...copy.querySelectorAll<HTMLElement>('[style*="url("]')]) {
      const style = node.getAttribute('style') ?? ''
      if (/url\(\s*["']?(?!data:|["']?#)/.test(style)) node.setAttribute('style', await inlineUrls(style, document.baseURI))
    }
    const originals = el.querySelectorAll('canvas')
    copy.querySelectorAll('canvas').forEach((twin, n) => {
      const canvas = originals[n]
      const image = document.createElement('img')
      image.setAttribute('style', 'position:absolute;inset:0;width:100%;height:100%;display:block')
      twin.replaceWith(image)
      if (!recording) { pictures.push({ canvas, image }); return }
      const layer = canvas.closest<HTMLElement>('[data-paper-shader]')
      if (!layer) { pictures.push({ canvas, image }); return }
      const mount = (canvas.parentElement as HTMLElement & { paperShaderMount?: { setFrame: (ms: number) => void } }).paperShaderMount
      const start = Number(layer.dataset.frame ?? 0), speed = Number(layer.dataset.speed ?? 1)
      if (!mount && speed) throw new Error('shader')
      pictures.push({ canvas, image, seek: speed ? (ms) => mount!.setFrame(start + speed * ms) : undefined })
    })
    Object.assign(copy.style, {
      position: 'absolute', margin: '0', right: 'auto', bottom: 'auto',
      left: `${rect.left - left + (turned ? (rect.width - el.offsetWidth) / 2 : 0)}px`,
      top: `${rect.top - top + (turned ? (rect.height - el.offsetHeight) / 2 : 0)}px`,
      width: `${turned ? el.offsetWidth : rect.width}px`, height: `${turned ? el.offsetHeight : rect.height}px`, maxWidth: 'none', minWidth: '0',
    })
    page.appendChild(copy)
  }
  const serializer = new XMLSerializer()
  const frame = async (scale: number, ms = 0, extraCss = '') => {
    for (const { animation } of timeline) animation.currentTime = ms
    for (const { target, copy, keys } of timeline) {
      const style = getComputedStyle(target)
      for (const key of keys) copy.style.setProperty(key, style.getPropertyValue(key))
    }
    for (const { canvas, image, seek } of pictures) {
      if (!seek && image.hasAttribute('src')) continue
      seek?.(ms)
      try { image.src = canvas.toDataURL('image/png') } catch {
        if (recording) throw new Error('shader')
        image.src = 'data:,'
      }
    }
    const content = serializer.serializeToString(page).replace(/^<div[^>]*?>/, (open) => `${open}<style>${css}${extraCss}</style>`)
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width * scale}" height="${height * scale}" viewBox="0 0 ${width} ${height}"><foreignObject x="0" y="0" width="${width}" height="${height}">${content}</foreignObject></svg>`
    const image = new Image()
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
    await image.decode()
    await drawn(image, recording && ms > 0)
    return image
  }
  return { width, height, frame }
}

/** Two passes over the same frozen scene. Visibility keeps text in the flow
 * so that removing the ink cannot move the background behind it. */
async function sampleInk(stage: HTMLElement, id: string, rects: Record<string, Measured>) {
  const labels = stage.querySelectorAll<HTMLElement>('.node-text[data-node-id]')
  if (!labels.length) return
  if (stage.querySelector('[data-image-failed]') || [...stage.querySelectorAll('img')].some(img => !img.naturalWidth)) throw new Error(uiText('Missing image'))
  const page = await scene(stage, [id])
  if (!page) return
  const k = Math.min(1, 1600 / Math.max(page.width, page.height))
  const canvas = document.createElement('canvas')
  const w = canvas.width = Math.max(1, Math.round(page.width * k))
  const h = canvas.height = Math.max(1, Math.round(page.height * k))
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error(uiText('Canvas unavailable'))
  const pixels = async (css: string) => {
    const image = await page.frame(k, 0, css)
    ctx.clearRect(0, 0, w, h)
    ctx.drawImage(image, 0, 0, w, h)
    return ctx.getImageData(0, 0, w, h).data
  }
  const bg = await pixels('.node-text,.node-text *{visibility:hidden!important}')
  // Restrict the mask to HTML layers. Hiding the SVG root also hides the foreignObject.
  const mask = await pixels('.node,.node *{visibility:hidden!important}.node-text,.node-text *{visibility:visible!important;color:#fff!important;-webkit-text-fill-color:#fff!important;background:none!important;text-shadow:none!important;box-shadow:none!important;outline:none!important;border-color:transparent!important}')
  const sx = w / page.width, sy = h / page.height
  let budget = 250000
  for (const el of labels) {
    const entry = rects[el.dataset.nodeId!]
    const box = entry?.text
    const inner = el.firstElementChild
    if (!box || !inner || inner.classList.contains('text-paint')) continue
    const color = getComputedStyle(inner).color
    if ([...inner.querySelectorAll('*')].some(run => getComputedStyle(run).color !== color)) continue
    // A simple foreground-over-background calculation cannot model these effects.
    let supported = true
    for (let n: HTMLElement | null = el; n && n !== stage; n = n.parentElement) {
      const style = getComputedStyle(n)
      if (style.mixBlendMode !== 'normal' || style.filter !== 'none' || (n !== el && style.opacity !== '1')) {
        supported = false
        break
      }
    }
    if (!supported) continue
    const x0 = Math.max(0, Math.floor(box.x * sx)), x1 = Math.min(w, Math.ceil((box.x + box.width) * sx))
    const y0 = Math.max(0, Math.floor(box.y * sy)), y1 = Math.min(h, Math.ceil((box.y + box.height) * sy))
    if (x1 <= x0 || y1 <= y0) continue
    const step = Math.max(1, Math.floor(Math.sqrt((x1 - x0) * (y1 - y0) / 20000)))
    const samples: number[] = []
    for (let y = y0; y < y1; y += step) {
      for (let x = x0; x < x1; x += step) {
        const p = (y * w + x) * 4
        if (mask[p + 3] < 32 || bg[p + 3] < 250) continue
        samples.push((bg[p] << 16) | (bg[p + 1] << 8) | bg[p + 2])
      }
    }
    if (!samples.length) continue
    const count = Math.min(192, samples.length, budget)
    entry.inkColor = color
    entry.inkBackground = Array.from({ length: count }, (_, i) => samples[Math.floor((i + 0.5) * samples.length / count)])
    budget -= count
    if (!budget) break
  }
}

/** 渲染指定图层。scale 为输出倍率，矢量内容按倍率重新绘制，不会发糊。 */
export async function renderStill(doc: Doc, ids: string[], scale = 1): Promise<Still | null> {
  return onStage(doc, ids, async (stage) => {
    const page = await scene(stage, ids)
    if (!page) return null
    return { image: await page.frame(scale), width: page.width, height: page.height }
  })
}

export async function withVideoScene<T>(doc: Doc, ids: string[], draw: (page: NonNullable<Awaited<ReturnType<typeof scene>>>) => Promise<T>) {
  return onStage(doc, ids, async (stage) => {
    const page = await scene(stage, ids, true)
    if (!page) return null
    return draw(page)
  }, true)
}
