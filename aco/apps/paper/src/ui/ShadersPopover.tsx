import { ui as uiText } from '../i18n'
import { useState } from 'react'
import { fillToCss, SHADER_PRESETS } from '../model/fills'
import type { ShaderPreset } from '../model/fills'
import { applyShaderPreset, toggleShadersPopover, useEditor } from '../model/store'
import { label, SheetActions, SheetHeading } from '../phone/controls'
import { Icon } from './Icon'

const CATEGORIES = ['All', 'Gradients', 'Organic', 'Geometric', 'Materials', 'Image filters', 'Patterns'] as const
const categoryLabels = { All: '全部', Gradients: '渐变', Organic: '有机', Geometric: '几何', Materials: '材质', 'Image filters': '图像滤镜', Patterns: '图案' }

function Preview({ preset }: { preset: ShaderPreset }) {
  if (preset.thumb) return <img src={preset.thumb} alt="" loading="lazy" decoding="async" draggable={false} style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block', borderRadius: 'inherit' }} />
  const background = [...preset.fills.map(fillToCss), preset.base].filter(Boolean).join(', ')
  return <i style={{ display: 'block', width: '100%', height: '100%', borderRadius: 'inherit', background }} />
}

export function ShadersPopover({ phone = false }: { phone?: boolean }) {
  const [selected, setSelected] = useState<number>()
  const open = useEditor((s) => s.ui.shadersOpen)
  const [cat, setCat] = useState<(typeof CATEGORIES)[number]>('All')
  if (!open) return null
  // “全部”先列每种着色器的默认样式，选了分类再看该类的全部预设。
  const items = SHADER_PRESETS.map((preset, index) => ({ preset, index })).filter(({ preset }) => cat === 'All' ? preset.first : preset.category === cat)

  if (phone) {
    const close = () => { setSelected(undefined); toggleShadersPopover(false) }
    const apply = () => {
      if (selected !== undefined) applyShaderPreset(selected)
      close()
    }
    const title = label('Shaders', '着色器')
    return <div className="pd-shaders hotkeys-overlay" role="dialog" aria-modal aria-label={title}>
      <SheetHeading title={title} close={close} />
      <div className="pd-shader-cats">
        {CATEGORIES.map((c) => <button key={c} aria-pressed={cat === c} onClick={() => { setCat(c); setSelected(undefined) }}>
          {label(c, categoryLabels[c])}
        </button>)}
      </div>
      <div key={cat} className="pd-shader-grid pd-scroll">
        {items.map(({ preset, index }) =>
          <button key={index} aria-pressed={selected === index} onClick={() => setSelected(index)}>
            <span><Preview preset={preset} /></span>
            {uiText(preset.name)}
          </button>,
        )}
      </div>
      <SheetActions cancel={close} done={apply} />
    </div>
  }

  return (
    <div className="hotkeys-overlay" onClick={() => toggleShadersPopover(false)}>
      <div className="shaders-pop" onClick={(e) => e.stopPropagation()}>
        <header className="hotkeys-head">
          <span>{uiText("Shaders")}</span>
          <span className="shaders-sub">{uiText("Select a preset to apply to layer or create a shader frame")}</span>
          <button className="hotkeys-close" onClick={() => toggleShadersPopover(false)} aria-label={uiText("Close")}>
            <Icon name="close" size={14} />
          </button>
        </header>
        <div className="shaders-cats">
          {CATEGORIES.map((c) => (
            <button key={c} className="shaders-cat" data-active={cat === c} onClick={() => setCat(c)}>{uiText(c)}</button>
          ))}
        </div>
        <div className="shaders-grid">
          {items.map(({ preset, index }) => (
            <button key={index} className="shader-card" onClick={() => { applyShaderPreset(index); toggleShadersPopover(false) }}>
              <span className="shader-card-preview"><Preview preset={preset} /></span>
              <span className="shader-card-name">{uiText(preset.name)}</span>
              <span className="shader-card-kind">{preset.first ? uiText(preset.category) : uiText(preset.shader ?? '')}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}
