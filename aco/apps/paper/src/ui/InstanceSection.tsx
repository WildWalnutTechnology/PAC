import { useState } from 'react'
import { canFillSlot, canSwap, componentLayers, overrideLayer, swapComponent } from '../../server/shared/instances.mjs'
import { detachInstance, goToMainComponent, nodeIsLocked, resetInstanceOverrides, useEditor, withHistory } from '../model/store'
import type { DocNode, InstanceOverride } from '../model/types'
import { label } from '../phone/controls'
import { ColorPickerField } from './ColorPicker'
import { LabeledTextField, Section, SelectField } from './InspectorFields'

export function InstanceSection({ node }: { node: DocNode }) {
  const doc = useEditor(s => s.doc)
  const [selected, select] = useState('')
  const master = node.instanceOf ? doc.nodes[node.instanceOf] : null
  const layers = master ? componentLayers(doc, master.id) : []
  const choices = Object.values(doc.nodes).filter(n => n.id === master?.id || canSwap(doc, node.id, n.id))
  const layer = layers.find(n => n.id === selected) ?? layers[1] ?? master
  const slots = layer ? choices.filter(n => canFillSlot(doc, node, layer, n.id)) : []
  const change = (id: string, value: InstanceOverride | null) => {
    withHistory(d => overrideLayer(d, d.nodes[node.id], id, value))
  }
  const locked = nodeIsLocked(doc, node.id)
  const text = layer?.kind === 'text'
  const token = text ? layer?.colorToken : layer?.fillToken
  const inherited = token ? doc.tokens?.find(t => t.id === token)?.value : undefined
  const custom = layer ? node.overrides?.[layer.id] : undefined
  const color = text ? custom?.color ?? inherited ?? layer?.color : custom?.fill ?? inherited ??
    layer?.fills?.find(f => f.isVisible !== false && f.type === 'solid')?.color ?? layer?.fill
  return (
    <Section title={label('Component instance', '组件实例')}>
      {!locked && choices.length > 1 ? (
        <SelectField wide label={label('Master', '主组件')} value={master?.id ?? ''}
          options={choices.map(n => [n.id, n.name])} onChange={value => {
            if (canSwap(doc, node.id, value)) withHistory(d => swapComponent(d, d.nodes[node.id], value))
          }} />
      ) : (
        <div className="chip-field wide">
          <span className="chip-label">{label('Master', '主组件')}</span>
          <span className="chip-input">{master?.name ?? label('Missing', '已丢失')}</span>
        </div>
      )}
      <button className="inspector-action wide" onClick={() => goToMainComponent(node.id)}>
        {label('Go to main component', '前往主组件')}
      </button>
      <button className="inspector-action" disabled={locked} onClick={() => resetInstanceOverrides(node.id)}>
        {label('Reset overrides', '重置全部覆写')}
      </button>
      <button className="inspector-action" disabled={locked} onClick={detachInstance}>
        {label('Detach (⌥⌘B)', '分离实例')}
      </button>
      {!locked && layers.filter(n => n.kind === 'text').map(n => (
        <LabeledTextField key={n.id} label={n.name} wide
          value={node.overrides?.[n.id]?.text ?? n.text ?? ''} onCommit={value => change(n.id, { text: value })} />
      ))}
      {!locked && layer && master && <>
        <SelectField wide label={label('Override layer', '覆写图层')} value={layer.id}
          options={layers.map(n => [n.id, n.name + (node.overrides?.[n.id] ? ' •' : '')])}
          onChange={select} />
        {!!slots.length && (
          <SelectField wide label={label('Slot', '插槽')} value={custom?.slotId ?? ''}
            options={[['', label('Original contents', '原有内容')], ...slots.map(n => [n.id, n.name] as [string, string])]}
            onChange={value => change(layer.id, { slotId: value || null })} />
        )}
        {!custom?.slotId && (text || !['image', 'instance'].includes(layer.kind)) && (
          <ColorPickerField key={layer.id} label={text ? label('Text ink', '文字颜色') : label('Layer fill', '图层填充')}
            value={color ?? (text ? '#111111' : 'transparent')} fallback="#111111"
            onCommit={value => change(layer.id, text ? { color: value } : { fill: value })} />
        )}
        {layer.id !== master.id && (
          <label className="chip-field inspector-toggle">
            <span>{label('Visible', '可见')}</span>
            <input type="checkbox" checked={custom?.visible ?? layer.visible}
              onChange={e => change(layer.id, { visible: e.target.checked })} />
          </label>
        )}
        <button className={layer.id === master.id ? 'inspector-action wide' : 'inspector-action'} disabled={!custom}
          onClick={() => change(layer.id, null)}>{label('Reset layer', '重置该层')}</button>
      </>}
    </Section>
  )
}
