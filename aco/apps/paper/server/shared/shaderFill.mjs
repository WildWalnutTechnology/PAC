/** 着色器填充：官方 Paper 着色器的查找、别名、预设，以及 Fill <-> 组件属性的换算。 */
import { PAPER_SHADERS } from './paperShaders.mjs'

const squash = (s) => String(s ?? '').toLowerCase().replace(/^paper\//, '').replace(/[^a-z0-9]/g, '')
const byId = new Map(PAPER_SHADERS.map((s) => [s.id, s]))
const byName = new Map(PAPER_SHADERS.map((s) => [squash(s.component), s]))
// 旧版 PAC Design 的叫法，写入新内容时换成对应的官方着色器。
for (const [alias, name] of Object.entries({
  bloomdots: 'godrays', sunrays: 'colorpanels', grainyradial: 'staticradialgradient', spiralbands: 'swirl', noise: 'simplexnoise',
  mesh: 'meshgradient', halftone: 'halftonedots', dots: 'dotgrid', chrome: 'liquidmetal', smoke: 'smokering', border: 'pulsingborder',
})) byName.set(alias, byName.get(name))

/** 必须有图片的着色器没给图时，先用这张示例图，画面不会是空的。 */
export const SHADER_SAMPLE = './shaders/sample.webp'

export const paperShader = (id) => byId.get(id)

/** Use the selected photograph for filter presets. Keep explicitly supplied pictures intact. */
export function shaderForLayer(node, fill) {
  if (fill.type !== 'shader' || !paperShader(fill.shaderKind)?.image || (fill.imageSrc && fill.imageSrc !== SHADER_SAMPLE)) return fill
  const picture = node.imageSrc || node.fills?.find((f) => f.type === 'image' && f.isVisible !== false)?.imageSrc
    || node.fills?.find((f) => f.type === 'shader' && f.imageSrc && f.imageSrc !== SHADER_SAMPLE)?.imageSrc
  return picture ? { ...fill, imageSrc: picture } : fill
}

export function replaceImageSource(node, src) {
  for (const fill of node.fills ?? []) {
    if (fill.type === 'shader' && fill.imageSrc === node.imageSrc && paperShader(fill.shaderKind)?.image) fill.imageSrc = src
  }
  node.imageSrc = src
}

/** 任意写法（MeshGradient、mesh-gradient、paper/mesh-gradient）→ 官方着色器。 */
export function findShader(name) {
  return byId.get(name) ?? byName.get(squash(name))
}

// 旧文件只保存改过的 uniform。这里保留原来的默认值，读取和导出都不修改文档。
const legacyDefaults = new Map([
  ['mesh-gradient', { distortion: 0.15, swirl: 0.15, grainOverlay: 0.15 }],
  ['dot-orbit', { count: 7, size: 0.4 }],
  ['bloom-dots', { offsetY: 0, colorBloom: '#ffffff', density: 0.5, spotty: 0.5, midSize: 0.5, midIntensity: 0.5, intensity: 0.5, bloom: 0.5 }],
  ['grainy-radial', { radius: 0.5, focalDistance: 0.5, falloff: 0.5, grainOverlay: 0.15 }],
  ['spiral-bands', { bandCount: 5, twist: 0.5, softness: 0.5, noise: 0, noiseFrequency: 2 }],
  ['sun-rays', { density: 0.5, angle1: 0, angle2: 180, length: 0.8, blur: 0.1, fadeIn: 0, fadeOut: 0 }],
  ['paper-texture', { roughness: 0.45, fiber: 0.35, crumple: 0.25 }],
  ['simplex-noise', { softness: 0.6, steps: 1 }],
  ['neuro-noise', { brightness: 0.85, contrast: 1.1 }],
  ['metaballs', { count: 6, size: 0.85 }],
  ['voronoi', { glow: 0.6, edgeWidth: 0.2 }],
  ['waves', { frequency: 2.5, amplitude: 0.45, softness: 0.25 }],
  ['warp', { distortion: 0.45, swirl: 0.55, softness: 0.4 }],
  ['fluted-glass', { ribs: 22, distortion: 0.45, highlight: 0.6 }],
  ['dithering', { pixelSize: 4, shape: 'wave' }],
  ['liquid-metal', { distortion: 0.4, dispersion: 0.5, softness: 0.35, shape: 'none' }],
])

// 旧版条纹玻璃折射的是调色板，官方 FlutedGlass 需要一张图片。
function glassImage(colors) {
  const palette = colors.filter(c => /^(?:#[\da-f]{3,8}|rgba?\([\d.,% /]+\)|[a-z]+)$/i.test(c))
  if (!palette.length) palette.push('#64748b', '#e2e8f0')
  const stops = palette.map((c, i) => `<stop offset="${i / Math.max(1, palette.length - 1)}" stop-color="${c}"/>`).join('')
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512"><linearGradient id="g" x2=".5" y2="1">${stops}</linearGradient><rect width="512" height="512" fill="url(#g)"/></svg>`
  return 'data:image/svg+xml,' + encodeURIComponent(svg)
}

export function resolveShaderFill(source) {
  const kind = source.shaderKind ?? 'mesh-gradient'
  if (kind.startsWith('paper/')) return source
  // The old Dot Orbit used the ball count and radius model of Paper Metaballs.
  const shader = findShader(kind === 'dot-orbit' ? 'Metaballs' : kind)
  if (!shader) return source
  const colors = Array.isArray(source.shaderColors) ? source.shaderColors : []
  const attrs = { ...legacyDefaults.get(kind), ...source.shaderOptions }
  for (const [key, value] of Object.entries({ ...source.shaderParams, ...source.shaderExtraColors })) {
    attrs[key.replace(/^u_/, '')] = value
  }
  if (kind === 'fluted-glass') {
    attrs.size = (200 - attrs.ribs) / 195
    attrs.highlights = attrs.highlight
    attrs.image = source.imageSrc || glassImage(colors)
  } else if (kind === 'paper-texture') {
    attrs.crumples = attrs.crumple
    attrs.colorPaper = colors[0]
    attrs.colorShadow = colors.at(-1)
  } else if (kind === 'liquid-metal') {
    attrs.colorTint = colors[0]
    attrs.shiftRed = attrs.dispersion
    attrs.shiftBlue = -attrs.dispersion
  } else if (kind === 'voronoi') {
    attrs.gap = attrs.edgeWidth / 10
    attrs.colorGap = source.shaderBack
  } else if (kind === 'sun-rays') {
    attrs.angle1 /= 360
    attrs.angle2 /= 360
  } else if (kind === 'simplex-noise') attrs.stepsPerColor = attrs.steps
  else if (kind === 'dithering') attrs.size = attrs.pixelSize
  else if (kind === 'waves') attrs.frequency /= 4
  else if (kind === 'neuro-noise') {
    attrs.brightness /= 1.5
    attrs.contrast /= 2
  }
  if (shader.maxColors) attrs.colors = colors.length ? colors : undefined
  else if (colors.length) {
    attrs.colorFront = colors[0]
    attrs.colorMid = colors[1]
  }
  for (const { key, min, max } of shader.params) {
    if (typeof attrs[key] === 'number') attrs[key] = Math.min(max, Math.max(min, attrs[key]))
  }
  const { fill } = shaderFromAttributes(shader.component, {
    ...attrs, back: source.shaderBack ?? '#00000000', image: source.imageSrc || attrs.image,
    speed: source.shaderSpeed ?? (shader.presets[0].params.speed ? 1 : 0),
    scale: source.shaderScale ?? attrs.scale ?? 1, rotation: source.shaderRotation ?? 0,
  })
  return { ...fill, isVisible: source.isVisible !== false, blendMode: source.blendMode }
}

/** 名字可以是「Warp / Live Ink」「Live Ink」或着色器名本身。 */
export function findPreset(name, shader) {
  const q = squash(name)
  if (!q) return null
  for (const s of shader ? [shader] : PAPER_SHADERS) {
    for (const p of s.presets) {
      if (q === squash(s.component + p.name) || (squash(p.name) === q && (shader || p.name !== 'Default'))) return { shader: s, preset: p }
    }
  }
  const s = shader ?? findShader(name)
  return s && !shader ? { shader: s, preset: s.presets[0] } : null
}

const SIZING = ['offsetX', 'offsetY', 'originX', 'originY', 'worldWidth', 'worldHeight', 'frame']

/** 把官方属性（colors、colorBack、distortion…）写成 Fill 字段。未知属性忽略。 */
export function shaderFill(shader, props = {}, preset = shader.presets[0]) {
  const defaults = shader.presets[0].params
  const all = { ...defaults, ...preset.params, ...props }
  const fill = { type: 'shader', shaderKind: shader.id, isVisible: true, shaderSpeed: all.speed ?? 0, shaderScale: all.scale, shaderRotation: all.rotation }
  if (shader.maxColors) fill.shaderColors = (all.colors ?? []).slice(0, shader.maxColors)
  const colors = Object.fromEntries(shader.colors.map((c) => [c.key, all[c.key]]))
  if ('colorBack' in colors) { fill.shaderBack = colors.colorBack; delete colors.colorBack }
  if (Object.keys(colors).length) fill.shaderExtraColors = colors
  fill.shaderParams = Object.fromEntries([
    ...shader.params.map((p) => [p.key, Number(all[p.key])]),
    ...SIZING.filter((k) => typeof all[k] === 'number' && all[k] !== defaults[k]).map((k) => [k, all[k]]),
  ])
  const options = Object.fromEntries(shader.options.map((o) => [o.key, all[o.key]]))
  if (all.fit) options.fit = all.fit
  fill.shaderOptions = options
  if (shader.image && all.image) fill.imageSrc = all.image
  else if (shader.image === 'required') fill.imageSrc = SHADER_SAMPLE
  return fill
}

/** Fill → 官方 React 组件属性。 */
export function shaderProps(fill) {
  const shader = byId.get(fill.shaderKind)
  if (!shader) return null
  const props = { ...shader.presets[0].params, ...fill.shaderOptions, ...fill.shaderExtraColors }
  for (const [k, v] of Object.entries(fill.shaderParams ?? {})) props[k] = shader.params.find((p) => p.key === k)?.bool ? !!v : v
  if (shader.maxColors && fill.shaderColors?.length) props.colors = fill.shaderColors.slice(0, shader.maxColors)
  if (shader.colors.some((c) => c.key === 'colorBack') && fill.shaderBack) props.colorBack = fill.shaderBack
  // Static components such as DotGrid and Waves do not declare motion props.
  if (shader.presets[0].params.speed === undefined) {
    delete props.speed
    delete props.frame
  } else if (fill.shaderSpeed !== undefined) props.speed = fill.shaderSpeed
  if (fill.shaderScale !== undefined) props.scale = fill.shaderScale
  if (fill.shaderRotation !== undefined) props.rotation = fill.shaderRotation
  if (shader.image && fill.imageSrc) props.image = fill.imageSrc
  return props
}

/** 导出代码只写和组件默认值不同的属性。 */
export function changedShaderProps(fill) {
  const shader = byId.get(fill.shaderKind)
  const base = shader?.presets[0].params ?? {}
  return Object.entries(shaderProps(fill) ?? {}).filter(([k, v]) => v !== undefined && JSON.stringify(v) !== JSON.stringify(base[k]))
}

/**
 * HTML 属性或工具参数 → Fill。属性名不分大小写和连字符（color-back、colorback、colorBack 都可以）。
 * @returns {{ fill?: object, error?: string }}
 */
export function shaderFromAttributes(name, attrs = {}) {
  const lookup = new Map(Object.entries(attrs).map(([k, v]) => [squash(k.replace(/^u_/, '')), v]))
  const wanted = findShader(name)
  // 有的预设和别的着色器同名（God rays 有一个叫 Warp 的预设），着色器名优先。
  const asked = lookup.get('preset')
  const found = (asked ? findPreset(asked, wanted) : wanted ? null : findPreset(name)) ?? (wanted ? { shader: wanted, preset: wanted.presets[0] } : null)
  if (!found) return { error: `unknown shader: ${name}. Available: ${PAPER_SHADERS.map((s) => s.component).join(', ')}` }
  const { shader, preset } = found
  const props = {}
  const number = (v) => (Number.isFinite(Number.parseFloat(v)) ? Number.parseFloat(v) : undefined)
  const colors = lookup.get('colors')
  if (colors?.length) props.colors = Array.isArray(colors) ? colors : String(colors).match(/(?:[a-z]+\([^)]*\)|[^\s,]+)/gi)
  const back = lookup.get('back') ?? lookup.get('colorback')
  if (back) props.colorBack = back
  for (const c of shader.colors) if (lookup.get(squash(c.key))) props[c.key] = lookup.get(squash(c.key))
  for (const o of shader.options) {
    // <x-shader type="Dithering"> reserves type for the component name.
    const v = o.key === 'type' ? lookup.get('shadertype') ?? lookup.get('type') : lookup.get(squash(o.key))
    const hit = o.values.find((x) => squash(x) === squash(v))
    if (v && hit) props[o.key] = hit
  }
  for (const p of shader.params) {
    const v = lookup.get(squash(p.key))
    if (v === undefined) continue
    if (p.bool) props[p.key] = v !== false && v !== 'false' && v !== 0 && v !== '0'
    else if (number(v) !== undefined) props[p.key] = number(v)
  }
  for (const k of ['speed', 'scale', 'rotation', ...SIZING]) {
    const v = number(lookup.get(squash(k)))
    if (v !== undefined) props[k] = v
  }
  if (['none', 'contain', 'cover'].includes(lookup.get('fit'))) props.fit = lookup.get('fit')
  if (lookup.get('image') || lookup.get('src')) props.image = lookup.get('image') || lookup.get('src')
  // 只给了一组颜色时，两色着色器把它们依次当作前景和背景。
  if (props.colors && !shader.maxColors) {
    const slots = shader.colors.filter((c) => c.key !== 'colorBack' && !props[c.key])
    props.colors.forEach((c, i) => { if (slots[i]) props[slots[i].key] = c; else if (i === slots.length && !back) props.colorBack = c })
    delete props.colors
  }
  const fill = shaderFill(shader, props, preset)
  return { fill, ...(fill.imageSrc === SHADER_SAMPLE ? { warning: `${shader.component} needs a picture: pass image="data:...". A sample photo is shown for now and does not travel with exported code.` } : {}) }
}
