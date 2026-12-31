// 从 @paper-design/shaders-react 生成 server/shared/paperShaders.mjs。升级该依赖后重跑：node scripts/gen-shaders.mjs
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as Engine from '@paper-design/shaders'
import * as Shaders from '@paper-design/shaders-react'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const pkg = path.join(ROOT, 'node_modules/@paper-design/shaders')
const { version } = JSON.parse(fs.readFileSync(path.join(pkg, 'package.json'), 'utf8'))

const CATEGORY = {
  Gradients: ['MeshGradient', 'StaticMeshGradient', 'StaticRadialGradient', 'GrainGradient', 'Warp', 'ColorPanels'],
  Organic: ['NeuroNoise', 'SimplexNoise', 'PerlinNoise', 'Metaballs', 'SmokeRing', 'Voronoi', 'GodRays'],
  Geometric: ['DotOrbit', 'DotGrid', 'Spiral', 'Swirl', 'Waves', 'Dithering', 'PulsingBorder'],
  Materials: ['LiquidMetal', 'GemSmoke', 'PaperTexture'],
  'Image filters': ['FlutedGlass', 'Water', 'ImageDithering', 'HalftoneDots', 'HalftoneCmyk', 'Heatmap', 'LensDistortion'],
}
const ENUMS = {
  'Warp.shape': Engine.WarpPatterns, 'DotGrid.shape': Engine.DotGridShapes, 'Dithering.shape': Engine.DitheringShapes,
  'Dithering.type': Engine.DitheringTypes, 'ImageDithering.type': Engine.DitheringTypes, 'GrainGradient.shape': Engine.GrainGradientShapes,
  'PulsingBorder.aspectRatio': Engine.PulsingBorderAspectRatios, 'FlutedGlass.shape': Engine.GlassGridShapes,
  'FlutedGlass.distortionShape': Engine.GlassDistortionShapes, 'LiquidMetal.shape': Engine.LiquidMetalShapes,
  'GemSmoke.shape': Engine.GemSmokeShapes, 'HalftoneDots.type': Engine.HalftoneDotsTypes, 'HalftoneDots.grid': Engine.HalftoneDotsGrids,
  'HalftoneCmyk.type': Engine.HalftoneCmykTypes,
}
// Shared by every shader; edited through the generic Speed / Scale / Rotation controls.
const SIZING = new Set(['fit', 'scale', 'rotation', 'offsetX', 'offsetY', 'originX', 'originY', 'worldWidth', 'worldHeight', 'speed', 'frame'])

const words = (s) => s.replace(/(?<=[a-z])(?=[A-Z0-9])|(?<=[A-Z])(?=[A-Z][a-z])/g, ' ').replace(/^./, (c) => c.toUpperCase()).replace(/ [A-Z](?=[a-z])/g, (c) => c.toLowerCase())
const kebab = (s) => s.replace(/([a-z]|[A-Z](?=[A-Z][a-z]))([A-Z])/g, '$1-$2').toLowerCase()

const list = []
for (const [category, names] of Object.entries(CATEGORY)) for (const component of names) {
  const presets = Shaders[component[0].toLowerCase() + component.slice(1) + 'Presets']
  if (!presets) throw new Error(`no presets: ${component}`)
  const base = presets[0].params
  const docs = fs.readFileSync(path.join(pkg, `dist/shaders/${kebab(component)}.d.ts`), 'utf8')
  const params = []
  const colors = []
  const options = []
  for (const [key, value] of Object.entries(base)) {
    if (SIZING.has(key) || key === 'colors') continue
    if (/^#/.test(value)) colors.push({ key, label: words(key.replace(/^color/, '') || key) })
    else if (typeof value === 'string') {
      const values = ENUMS[`${component}.${key}`]
      if (!values) throw new Error(`no enum: ${component}.${key}`)
      options.push({ key, label: words(key), values: Object.keys(values), default: value })
    } else if (typeof value === 'boolean') params.push({ key, label: words(key), min: 0, max: 1, step: 1, default: Number(value), bool: true })
    else {
      const line = docs.split('\n').find((l) => l.includes(`u_${key} (`)) ?? ''
      const range = /recommended (-?[\d.]+) to (-?[\d.]+)/.exec(line) ?? /\((-?[\d.]+) to (-?[\d.]+)[),]/.exec(line)
      const seen = presets.map((p) => p.params[key]).filter((n) => typeof n === 'number')
      const degrees = /degrees|\(0 to 360/.test(line)
      const min = Math.min(range ? Number(range[1]) : 0, ...seen)
      const max = Math.max(range ? Number(range[2]) : degrees ? 360 : 1, ...seen)
      const whole = seen.every(Number.isInteger) && max - min > 2
      params.push({ key, label: words(key), min, max, step: whole ? 1 : 0.01, default: value })
    }
  }
  const maxColors = Engine[component[0].toLowerCase() + component.slice(1) + 'Meta']?.maxColorCount
  list.push({
    id: `paper/${kebab(component)}`, component, name: words(component), category,
    ...(base.colors ? { maxColors: maxColors ?? 10 } : {}),
    ...(category === 'Image filters' ? { image: 'required' } : ['LiquidMetal', 'GemSmoke', 'PaperTexture'].includes(component) ? { image: 'optional' } : {}),
    colors, options, params,
    presets: presets.map((p) => ({ name: p.name, params: Object.fromEntries(Object.entries(p.params).filter(([k, v]) => p === presets[0] || JSON.stringify(v) !== JSON.stringify(base[k]))) })),
  })
}
fs.writeFileSync(path.join(ROOT, 'server/shared/paperShaders.mjs'), `// 由 scripts/gen-shaders.mjs 生成，请勿手改。来源：@paper-design/shaders ${version}（Apache-2.0）。
export const PAPER_SHADERS_VERSION = ${JSON.stringify(version)}

/** 每个着色器的第一组预设是完整默认值，其余预设只列出差异。 */
export const PAPER_SHADERS = [
${list.map((s) => `  ${JSON.stringify(s)},`).join('\n')}
]
`)
console.log(list.length, 'shaders', list.reduce((n, s) => n + s.presets.length, 0), 'presets')
