/** 图层动效：预设、CSS animation 互转、自动编排。画布、公开页、导出和 MCP 共用。 */
import { splitTop } from './css.mjs'

const OUT = 'cubic-bezier(0.16, 1, 0.3, 1)'
const SPRING = 'linear(0, 0.009, 0.035 2.1%, 0.141, 0.281 6.7%, 0.723 12.9%, 0.938 16.7%, 1.017, 1.077, 1.121, 1.149 24.3%, 1.159, 1.163, 1.161, 1.154 29.9%, 1.129 32.8%, 1.051 39.6%, 1.017 43.1%, 0.991, 0.977 51%, 0.974 53.8%, 0.975 57.1%, 0.997 69.8%, 1.003 76.9%, 1.004 83.8%, 1)'
const WAVE = 'ease-in-out'
const px = (n) => `${Math.round(n * 100) / 100}px`

/**
 * 入场只写起点，终点由图层本身的样式决定，所以图层自带的透明度、滤镜不会被动效改掉。
 * 位移、缩放、旋转用独立的 CSS 属性，和图层自己的 transform 叠加。
 */
export const MOTION_PRESETS = [
  { id: 'fade', name: 'Fade', kind: 'enter', duration: 1, easing: 'ease-out', amount: 0, frames: () => [{ opacity: 0 }] },
  { id: 'rise', name: 'Rise', kind: 'enter', duration: 1, easing: OUT, amount: 32, frames: (d) => [{ opacity: 0, translate: `0 ${px(d)}` }] },
  { id: 'drop', name: 'Drop', kind: 'enter', duration: 1, easing: OUT, amount: 32, frames: (d) => [{ opacity: 0, translate: `0 ${px(-d)}` }] },
  { id: 'slide-left', name: 'Slide from right', kind: 'enter', duration: 1.1, easing: OUT, amount: 64, frames: (d) => [{ opacity: 0, translate: `${px(d)} 0` }] },
  { id: 'slide-right', name: 'Slide from left', kind: 'enter', duration: 1.1, easing: OUT, amount: 64, frames: (d) => [{ opacity: 0, translate: `${px(-d)} 0` }] },
  { id: 'scale', name: 'Scale in', kind: 'enter', duration: 1.1, easing: OUT, amount: 8, frames: (d) => [{ opacity: 0, scale: String(1 - d / 100) }] },
  { id: 'pop', name: 'Pop', kind: 'enter', duration: 1.1, easing: SPRING, amount: 40, frames: (d) => [{ opacity: 0, scale: String(1 - d / 100) }, { opacity: 1, offset: 0.2 }] },
  { id: 'blur', name: 'Focus', kind: 'enter', duration: 1.2, easing: OUT, amount: 18, frames: (d) => [{ opacity: 0, filter: `blur(${px(d)})`, translate: `0 ${px(d)}` }] },
  { id: 'wipe-up', name: 'Wipe up', kind: 'enter', duration: 1.3, easing: 'cubic-bezier(0.77, 0, 0.18, 1)', amount: 40, frames: (d) => [{ clipPath: 'inset(100% 0 0 0)', translate: `0 ${px(d)}` }, { clipPath: 'inset(0 0 0 0)', offset: 1 }] },
  { id: 'wipe-right', name: 'Wipe right', kind: 'enter', duration: 1.3, easing: 'cubic-bezier(0.77, 0, 0.18, 1)', amount: 0, frames: () => [{ clipPath: 'inset(0 100% 0 0)' }, { clipPath: 'inset(0 0 0 0)', offset: 1 }] },
  { id: 'tilt', name: 'Tilt up', kind: 'enter', duration: 1.4, easing: OUT, amount: 28, frames: (d) => [{ opacity: 0, rotate: `x ${d}deg`, translate: `0 ${px(d * 2)}`, scale: '0.96' }] },
  { id: 'words', name: 'Words', kind: 'enter', split: 'word', duration: 1.1, easing: OUT, amount: 28, stagger: 0.07, frames: (d) => [{ opacity: 0, translate: `0 ${px(d)}`, filter: 'blur(10px)' }] },
  { id: 'letters', name: 'Letters', kind: 'enter', split: 'char', duration: 0.9, easing: OUT, amount: 36, stagger: 0.028, frames: (d) => [{ opacity: 0, translate: `0 ${px(d)}`, rotate: '6deg' }] },
  { id: 'float', name: 'Float', kind: 'loop', duration: 6, easing: WAVE, amount: 12, frames: (d) => [{ translate: '0 0' }, { translate: `0 ${px(-d)}` }, { translate: '0 0' }] },
  { id: 'drift', name: 'Drift', kind: 'loop', duration: 14, easing: WAVE, amount: 24, frames: (d) => [{ translate: '0 0' }, { translate: `${px(d)} ${px(-d * 0.6)}` }, { translate: `${px(-d * 0.7)} ${px(d * 0.4)}` }, { translate: '0 0' }] },
  { id: 'breathe', name: 'Breathe', kind: 'loop', duration: 5, easing: WAVE, amount: 4, frames: (d) => [{ scale: '1' }, { scale: String(1 + d / 100) }, { scale: '1' }] },
  { id: 'pulse', name: 'Pulse', kind: 'loop', duration: 2.4, easing: WAVE, amount: 55, frames: (d) => [{}, { opacity: 1 - d / 100 }, {}] },
  { id: 'sway', name: 'Sway', kind: 'loop', duration: 7, easing: WAVE, amount: 3, frames: (d) => [{ rotate: `${-d}deg` }, { rotate: `${d}deg` }, { rotate: `${-d}deg` }] },
  { id: 'spin', name: 'Spin', kind: 'loop', duration: 24, easing: 'linear', amount: 360, frames: (d) => [{ rotate: '0deg' }, { rotate: `${d}deg` }] },
  { id: 'glow', name: 'Glow', kind: 'loop', duration: 4, easing: WAVE, amount: 25, frames: (d) => [{}, { filter: `brightness(${1 + d / 100}) saturate(${1 + d / 200})` }, {}] },
]
const presets = new Map(MOTION_PRESETS.map((p) => [p.id, p]))
const ALIAS = { 'fade-in': 'fade', 'fade-up': 'rise', 'rise-up': 'rise', 'slide-up': 'rise', 'fade-down': 'drop', 'slide-down': 'drop', 'zoom-in': 'scale', 'scale-in': 'scale', 'blur-in': 'blur', focus: 'blur', reveal: 'wipe-up', wipe: 'wipe-right', 'split-words': 'words', chars: 'letters', 'split-letters': 'letters', rotate: 'spin', bob: 'float', heartbeat: 'pulse' }
export const motionPreset = (id) => presets.get(id) ?? presets.get(ALIAS[id])

const num = (v, lo, hi) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Math.min(hi, Math.max(lo, Number(v))) : undefined)
const clean = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined))
const EASING = /^(linear|ease|ease-in|ease-out|ease-in-out|step-start|step-end|(cubic-bezier|steps|linear)\([\d\s.,%a-z-]+\))$/i

/** 校验并补齐一条动效。未知预设返回 null。 */
export function normalizeMotion(input) {
  const spec = typeof input === 'string' ? { preset: input } : input
  if (!spec || typeof spec !== 'object') return null
  const preset = motionPreset(spec.preset)
  const frames = Array.isArray(spec.keyframes) && spec.keyframes.length
    ? spec.keyframes.slice(0, 60).map((f) => ({ offset: num(f.offset, 0, 1) ?? 0, style: Object.fromEntries(Object.entries(f.style ?? {}).filter(([, v]) => typeof v === 'string' || typeof v === 'number').map(([k, v]) => [k, String(v)])) })).sort((a, b) => a.offset - b.offset)
    : undefined
  if (!preset && !frames) return null
  return clean({
    preset: preset?.id,
    name: frames ? String(spec.name ?? 'custom').replace(/[^\w-]/g, '-').slice(0, 60) : undefined,
    keyframes: frames,
    duration: num(spec.duration, 0.05, 600),
    delay: num(spec.delay, -600, 600),
    easing: typeof spec.easing === 'string' && EASING.test(spec.easing.trim()) ? spec.easing.trim() : undefined,
    amount: num(spec.amount, -2000, 2000),
    stagger: num(spec.stagger, 0, 5),
    iterations: spec.iterations === 'infinite' || spec.iterations === Infinity ? 0 : num(spec.iterations, 0, 10000),
    direction: ['reverse', 'alternate', 'alternate-reverse'].includes(spec.direction) ? spec.direction : undefined,
    fill: ['none', 'forwards', 'backwards', 'both'].includes(spec.fill) ? spec.fill : undefined,
  })
}

/** iterations 为 0 表示无限循环。 */
export function motionIterations(m) {
  return m.iterations ?? (motionPreset(m.preset)?.kind === 'loop' && !m.keyframes ? 0 : 1)
}
export const isLoop = (m) => motionIterations(m) === 0

const camel = (k) => (k.startsWith('--') ? k : k.replace(/^-(webkit|moz)-/, (_, v) => `${v}-`).replace(/-([a-z])/g, (_, c) => c.toUpperCase()))

/** → Element.animate() 的参数。 */
export function motionPlayback(m) {
  const p = motionPreset(m.preset)
  const loop = isLoop(m)
  const keyframes = m.keyframes
    ? m.keyframes.map((f) => { const { 'animation-timing-function': easing, ...style } = f.style; return { offset: f.offset, ...(easing ? { easing } : {}), ...Object.fromEntries(Object.entries(style).map(([k, v]) => [camel(k), v])) } })
    : p.frames(m.amount ?? p.amount)
  // CSS 的缓动作用在每段关键帧之间，WAAPI 的 easing 参数作用于整段，因此写到每一帧上。
  const easing = m.easing ?? p?.easing ?? 'ease'
  return {
    split: m.keyframes ? undefined : p.split,
    stagger: (m.stagger ?? p?.stagger ?? 0) * 1000,
    // WAAPI 要求首尾之间至少能推断；单帧视为起点。
    keyframes: keyframes.map((f, i) => ({ ...(keyframes.length === 1 ? { offset: f.offset ?? 0 } : i === 0 && f.offset === undefined ? { offset: 0 } : {}), easing, ...f })),
    timing: {
      duration: (m.duration ?? p?.duration ?? 1) * 1000, delay: (m.delay ?? 0) * 1000, easing: 'linear',
      iterations: loop ? Infinity : motionIterations(m), direction: m.direction ?? 'normal', fill: m.fill ?? (loop ? 'none' : 'backwards'),
    },
  }
}

/* ---------- CSS 互转 ---------- */

const seconds = (t) => { const m = /^(-?[\d.]+)(m?s)$/i.exec(t); return m ? Number(m[1]) / (m[2].toLowerCase() === 'ms' ? 1000 : 1) : undefined }

/** `animation` 及其长写 → 图层动效。名字先找 @keyframes，再找预设。 */
export function motionFromCss(style, keyframes = {}) {
  const list = style.animation && style.animation !== 'none' ? splitTop(style.animation, ',').map((item) => {
    const m = { iterations: 1, fill: 'none', easing: 'ease', duration: 0 }
    let timed = false
    for (const tok of splitTop(item, ' ')) {
      const t = seconds(tok)
      if (t !== undefined) { if (timed) m.delay = t; else { m.duration = t; timed = true } }
      else if (tok === 'infinite') m.iterations = 0
      else if (/^[\d.]+$/.test(tok)) m.iterations = Number(tok)
      else if (EASING.test(tok)) m.easing = tok
      else if (/^(normal|reverse|alternate|alternate-reverse)$/.test(tok)) m.direction = tok
      else if (/^(none|forwards|backwards|both)$/.test(tok)) m.fill = tok
      else if (!/^(running|paused)$/.test(tok)) m.name = tok.replace(/^["']|["']$/g, '')
    }
    return m
  }) : splitTop(style['animation-name'] ?? '', ',').filter((n) => n !== 'none').map((name) => ({ name, iterations: 1, fill: 'none', easing: 'ease', duration: 0 }))
  const long = (prop, apply) => { const v = splitTop(style[prop] ?? '', ','); if (v.length) list.forEach((m, i) => apply(m, v[i % v.length])) }
  long('animation-duration', (m, v) => { m.duration = seconds(v) ?? m.duration })
  long('animation-delay', (m, v) => { m.delay = seconds(v) })
  long('animation-timing-function', (m, v) => { m.easing = v })
  long('animation-iteration-count', (m, v) => { m.iterations = v === 'infinite' ? 0 : Number(v) })
  long('animation-direction', (m, v) => { m.direction = v })
  long('animation-fill-mode', (m, v) => { m.fill = v })
  return list.map((m) => {
    const frames = keyframes[m.name]
    if (frames) return m.duration > 0 ? normalizeMotion({ ...m, keyframes: frames }) : null
    const p = motionPreset(m.name)
    return p ? normalizeMotion({ ...m, preset: p.id, duration: m.duration || undefined, easing: m.easing === 'ease' ? undefined : m.easing, fill: undefined, iterations: p.kind === 'loop' ? undefined : m.iterations }) : null
  }).filter(Boolean)
}

const kebab = (k) => k.replace(/^webkit/, '-webkit').replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)

/** 导出用：返回 `animation` 值，并把需要的 @keyframes 收进 sheet。逐字动效导出为整段播放。 */
export function motionToCss(list, sheet) {
  return list.map((m) => {
    const { keyframes, timing } = motionPlayback(m)
    const body = keyframes.map(({ offset, easing, ...style }, i) => {
      const at = offset ?? i / Math.max(1, keyframes.length - 1)
      const decls = Object.entries(style).map(([k, v]) => `${kebab(k)}: ${v}`)
      if (easing !== keyframes[0].easing) decls.push(`animation-timing-function: ${easing}`)
      return `${Math.round(at * 10000) / 100}% { ${decls.join('; ')} }`
    }).join(' ')
    let name = m.keyframes ? m.name : `pac-${m.preset}`
    for (let n = 2; sheet.has(name) && sheet.get(name) !== body; n += 1) name = `${m.keyframes ? m.name : `pac-${m.preset}`}-${n}`
    sheet.set(name, body)
    return [name, `${timing.duration / 1000}s`, keyframes[0].easing, timing.delay ? `${timing.delay / 1000}s` : '', timing.iterations === Infinity ? 'infinite' : timing.iterations === 1 ? '' : timing.iterations, timing.direction === 'normal' ? '' : timing.direction, timing.fill === 'none' ? '' : timing.fill].filter(Boolean).join(' ')
  }).join(', ')
}

export const keyframesCss = (sheet) => [...sheet].map(([name, body]) => `@keyframes ${name} { ${body} }`).join('\n')

/* ---------- 自动编排 ---------- */

/**
 * 给没有写动效的设计排一套入场和轻微的循环。作者写过的入场或循环各自保留，不再叠加同类。
 * 直接改 nodes，返回加了动效的图层数。
 */
export function autoMotion(nodes, rootIds, { startDelay = 0, fillMissing = false } = {}) {
  const inside = new Set()
  const protectedGroups = new Set()
  const walk = (id) => {
    const n = nodes[id]
    if (!n || inside.has(n)) return
    inside.add(n)
    n.children.forEach(walk)
    if (n.animations?.length || n.locked || n.children.some((child) => protectedGroups.has(child))) protectedGroups.add(id)
  }
  rootIds.forEach(walk)
  const authored = fillMissing ? [] : [...inside].flatMap((n) => n.animations ?? [])
  const wantEnter = !authored.some((m) => !isLoop(m))
  const wantLoop = !authored.some(isLoop)
  if (!wantEnter && !wantLoop) return 0

  const painted = (n) => n.fills?.some((f) => f.isVisible !== false) || (n.fill && n.fill !== 'transparent') || n.stroke || n.shadows?.length || n.css?.background || n.backdropBlur
  const hasText = (n) => n.kind === 'text' || n.children.some((c) => nodes[c] && hasText(nodes[c]))
  let touched = 0
  const add = (n, m) => { if (!n.animations?.length) touched += 1; n.animations = [...(n.animations ?? []), m] }
  const visited = new Set()

  for (const rootId of rootIds) {
    const root = nodes[rootId]
    if (!root || root.visible === false || root.locked || (fillMissing && root.animations?.length)) continue
    const W = root.width || 1
    const H = root.height || 1
    let beat = 0
    let floats = 0
    const next = () => { const d = startDelay + Math.min(1.4, beat * 0.07); beat += 1; return Math.round(d * 100) / 100 }
    const visit = (id, depth) => {
      const n = nodes[id]
      if (!n || n.visible === false || n.locked || visited.has(id)) return
      visited.add(id)
      // On an explicit auto-animate pass, keep authored timing intact (including animated
      // groups). A second pass only visits new layers, without moving their siblings again.
      if (fillMissing && protectedGroups.has(id)) {
        if (!n.animations?.length) n.children.forEach((c) => visit(c, depth + 1))
        return
      }
      const share = (n.width * n.height) / (W * H)
      const cover = n.absoluteInFlex !== false && n.width >= W * 0.85 && n.height >= H * 0.85
      const shader = n.fills?.some((f) => f.type === 'shader')
      if (cover && !hasText(n)) { if (wantEnter) add(n, { preset: 'fade', duration: 1.6, delay: startDelay }); return }
      const decorative = n.absoluteInFlex && !hasText(n) && !shader && share < 0.4
      if (decorative && wantLoop && floats < 6) {
        add(n, { preset: ['float', 'drift', 'float'][floats % 3], duration: 7 + ((floats * 17) % 5), amount: Math.max(6, Math.min(18, Math.round(Math.max(n.width, n.height) * 0.05))) })
        floats += 1
      }
      if (!wantEnter) { if (!decorative) n.children.forEach((c) => visit(c, depth + 1)); return }
      if (n.kind === 'text') {
        const size = n.fontSize ?? 14
        const words = (n.text ?? '').length
        if (size >= Math.max(36, W * 0.03) && words <= 90) add(n, { preset: 'words', delay: next(), amount: Math.min(48, Math.round(size * 0.4)) })
        else add(n, { preset: 'rise', delay: next(), amount: size >= 24 ? 24 : 16 })
        return
      }
      if (n.kind === 'image') { add(n, share > 0.12 ? { preset: 'scale', duration: 1.4, delay: next(), amount: 6 } : { preset: 'rise', delay: next(), amount: 20 }); return }
      const group = !painted(n) || share > 0.35 || (depth === 0 && share > 0.25)
      if (group && n.children.length) { n.children.forEach((c) => visit(c, depth + 1)); return }
      if (!painted(n) && !n.children.length) return
      add(n, decorative ? { preset: 'scale', duration: 1.6, delay: next(), amount: 12 } : { preset: 'rise', duration: 1.1, delay: next(), amount: 28 })
    }
    if (root.parentId || root.kind === 'text' || !root.children.length) visit(rootId, 0)
    else root.children.forEach((c) => visit(c, 0))
  }
  return touched
}
