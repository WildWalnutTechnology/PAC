import { ui as uiText } from '../i18n'
import type { Fill } from '../model/types'
import { PAPER_SHADERS } from '../../server/shared/paperShaders.mjs'
import { paperShader, shaderFill, shaderProps } from '../../server/shared/shaderFill.mjs'
import { ColorPickerField } from './ColorPicker'
import { Icon } from './Icon'
import { NumberField, SelectField } from './InspectorFields'

const PLACEMENT = new Set(['scale', 'rotation', 'speed', 'frame', 'offsetX', 'offsetY', 'originX', 'originY', 'worldWidth', 'worldHeight'])
const words = (value: string) => value.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/-/g, ' ').replace(/^./, (c) => c.toUpperCase())

const SHADER_OPTIONS: [string, string][] = PAPER_SHADERS.map((s) => [s.id, uiText(s.name)])

/** 换着色器时沿用现有配色和图片。 */
export function switchShader(fill: Fill, id: string): Fill {
  const next = paperShader(id)
  if (!next) return fill
  const colors = fill.shaderColors
  return { ...shaderFill(next, next.maxColors && colors?.length ? { colors: colors.slice(0, next.maxColors) } : {}), ...(next.image && fill.imageSrc ? { imageSrc: fill.imageSrc } : {}), blendMode: fill.blendMode, isVisible: fill.isVisible }
}

/** 官方着色器的全部颜色、选项和参数，范围取自官方定义。 */
export function PaperShaderEditor({ fill, patchFill, onReplace, onCopy, onPickImage }: {
  fill: Fill
  patchFill: (patch: Partial<Fill>) => void
  onReplace: (fill: Fill) => void
  onCopy: () => void
  onPickImage: () => void
}) {
  const shader = paperShader(fill.shaderKind)
  const props = shaderProps(fill)
  if (!shader || !props) return null
  const colors = (props.colors as string[] | undefined) ?? []
  const speed = Number(props.speed ?? 0)
  const moves = Number(shader.presets[0].params.speed ?? 0) > 0 || shader.presets.some((p) => Number(p.params.speed ?? 0) > 0)
  const setParam = (key: string, value: number) => patchFill({ shaderParams: { ...fill.shaderParams, [key]: value } })
  const presetName = shader.presets.find((p) => JSON.stringify({ ...shaderProps(shaderFill(shader, {}, p)), image: undefined }) === JSON.stringify({ ...props, image: undefined }))?.name ?? ''
  const slider = (key: string, text: string, value: number, min: number, max: number, step: number, change: (v: number) => void) => (
    <div key={key} className="filter-slider-row wide">
      <NumberField label={uiText(text)} decimals={step < 0.05 ? 2 : step < 1 ? 1 : 0} value={value} onCommit={(v) => change(Math.min(max, Math.max(min, v)))} />
      <input type="range" className="filter-range" aria-label={uiText(text)} min={min} max={max} step={step} value={value} onChange={(e) => change(Number(e.target.value))} />
    </div>
  )
  return (
    <>
      <SelectField wide label={uiText("Shader")} value={shader.id} options={SHADER_OPTIONS} onChange={(id) => onReplace(switchShader(fill, id))} />
      <SelectField wide label={uiText("Preset")} value={presetName}
        options={[...(presetName ? [] : [['', uiText('Custom')] as [string, string]]), ...shader.presets.map((p): [string, string] => [p.name, uiText(p.name)])]}
        onChange={(name) => {
          const preset = shader.presets.find((p) => p.name === name)
          if (preset) onReplace({ ...shaderFill(shader, {}, preset), ...(fill.imageSrc ? { imageSrc: fill.imageSrc } : {}), blendMode: fill.blendMode })
        }} />
      <div className="guide-add wide">
        {moves && <button className="inspector-action" onClick={() => patchFill({ shaderSpeed: speed === 0 ? 1 : 0 })}>{speed === 0 ? uiText("Play") : uiText("Pause")}</button>}
        <button className="inspector-action" onClick={onCopy}><Icon name="code" size={11} />JSX</button>
      </div>
      {shader.image && (
        <button className="inspector-action wide" onClick={onPickImage}>
          <Icon name="image" size={12} />{fill.imageSrc ? uiText("Replace image") : uiText("Select image")}
        </button>
      )}
      {!!shader.maxColors && colors.map((c, i) => (
        <div key={i} className="row-align wide">
          <ColorPickerField label={uiText("Color {0}", i + 1)} value={c} fallback="#888888" onCommit={(v) => patchFill({ shaderColors: colors.map((x, j) => (j === i ? v : x)) })} />
          <button className="inspector-action" disabled={colors.length <= 1} data-tooltip={uiText("Remove color")} aria-label={uiText("Remove color {0}", i + 1)}
            onClick={() => patchFill({ shaderColors: colors.filter((_, j) => j !== i) })}><Icon name="minus" size={10} /></button>
        </div>
      ))}
      {!!shader.maxColors && colors.length < shader.maxColors && (
        <button className="inspector-action wide" onClick={() => patchFill({ shaderColors: [...colors, colors[0] ?? '#888888'] })}><Icon name="plus" size={10} />{uiText("Add color")}</button>
      )}
      {shader.colors.map((c) => (
        <ColorPickerField key={c.key} label={uiText(c.label)} value={String(props[c.key] ?? '#000000')} fallback="#000000"
          onCommit={(v) => patchFill(c.key === 'colorBack' ? { shaderBack: v } : { shaderExtraColors: { ...fill.shaderExtraColors, [c.key]: v } })} />
      ))}
      {shader.options.map((o) => (
        <SelectField key={o.key} wide label={uiText(o.label)} value={String(props[o.key] ?? o.default)} options={o.values.map((v): [string, string] => [v, uiText(words(v))])}
          onChange={(v) => patchFill({ shaderOptions: { ...fill.shaderOptions, [o.key]: v } })} />
      ))}
      {moves && slider('speed', 'Speed', speed, 0, 4, 0.01, (v) => patchFill({ shaderSpeed: v }))}
      {slider('scale', 'Scale', Number(props.scale ?? 1), 0.1, 4, 0.01, (v) => patchFill({ shaderScale: v }))}
      {slider('rotation', 'Rotation', Number(props.rotation ?? 0), 0, 360, 1, (v) => patchFill({ shaderRotation: v }))}
      {shader.params.filter((p) => !PLACEMENT.has(p.key) || /^offset[XY]$/.test(p.key)).map((p) => {
        const raw = props[p.key] ?? p.default
        if (p.bool) return (
          <label key={p.key} className="chip-field wide inspector-toggle">
            <span>{uiText(p.label)}</span>
            <input type="checkbox" checked={!!raw} onChange={(e) => setParam(p.key, e.target.checked ? 1 : 0)} />
          </label>
        )
        return slider(p.key, p.label, Number(raw), p.min, p.max, p.step, (v) => setParam(p.key, v))
      })}
    </>
  )
}
