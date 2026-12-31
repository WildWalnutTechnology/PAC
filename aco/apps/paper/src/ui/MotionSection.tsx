import { ui as uiText } from '../i18n'
import { playLayers, playMotion } from '../canvas/motion'
import { animateLayers, getState, nodeIsLocked, updateNode, useEditor } from '../model/store'
import { componentLayers, expandInstances } from '../../server/shared/instances.mjs'
import type { DocNode, Motion } from '../model/types'
import { label } from '../phone/controls'
import { isLoop, motionPreset, MOTION_PRESETS } from '../../server/shared/motion.mjs'
import { ChangeButton, LabeledTextField, NumberField, Section, SelectField } from './InspectorFields'
import { showToast } from './Toast'

const EASINGS: [string, string][] = [
  ['', uiText("Preset")], ['cubic-bezier(0.16, 1, 0.3, 1)', uiText("Smooth out")], ['cubic-bezier(0.65, 0, 0.35, 1)', uiText("Smooth in-out")],
  ['ease-out', uiText("Ease out")], ['ease-in-out', uiText("Ease in-out")], ['cubic-bezier(0.34, 1.56, 0.64, 1)', uiText("Overshoot")], ['linear', uiText("Linear")],
]
const presets = [...MOTION_PRESETS.filter((m) => m.kind === 'enter'), ...MOTION_PRESETS.filter((m) => m.kind === 'loop')]
const title = (phone: boolean) => phone ? label('Motion', '动效') : uiText("Motion")

function playback(root?: string) {
  if (!root) return playMotion()
  const view = expandInstances(getState().doc)
  playLayers(componentLayers(view, root).map(n => n.id))
}

export function PlayButton({ phone, root }: { phone: boolean; root?: string }) {
  return <button className="inspector-action" onClick={() => playback(root)}>{phone ? label('Play', '播放') : uiText("Play")}</button>
}

function AutoButton({ phone, root }: { phone: boolean; root?: string }) {
  const locked = useEditor(s => !!root && nodeIsLocked(s.doc, root))
  return <button className="inspector-action" disabled={locked} onClick={() => {
    const { doc, ui } = getState()
    const ids = root ? [root] : doc.pages.find(p => p.id === ui.pageId)?.artboards ?? []
    const count = animateLayers(ids)
    requestAnimationFrame(() => playback(root))
    showToast(count
      ? uiText("Animated {0} layers", count)
      : phone ? label('No new motion needed', '没有需要补充动效的图层') : uiText("No new motion needed"))
  }}>{phone ? label('Auto animate', '自动编排') : uiText("Auto animate")}</button>
}

/** 图层的入场和循环动效。改动后自动从头播放一遍。 */
export function MotionSection({ node, phone = false }: { node: DocNode; phone?: boolean }) {
  const list = node.animations ?? []
  const commit = (next: Motion[]) => {
    updateNode(node.id, { animations: next.length ? next : undefined })
    if (next.length) requestAnimationFrame(() => playback(node.id))
  }
  const words = node.kind === 'text'
  return (
    <Section title={title(phone)} actions={<ChangeButton label={uiText("Motion")} onClick={() => commit([...list, { preset: list.some((m) => !isLoop(m)) ? 'float' : words ? 'words' : 'rise' }])} />}>
      {list.length > 0 && <>
        {list.map((motion, i) => {
          const preset = motion.keyframes ? undefined : motionPreset(motion.preset)
          const patch = (values: Partial<Motion>) => commit(list.map((m, j) => j === i ? { ...m, ...values } : m))
          const options = presets.filter((p) => words || !p.split).map((p): [string, string] => {
            const name = uiText(p.name)
            return [p.id, p.kind === 'loop' ? uiText("Loop · {0}", name) : name]
          })
          return (
            <div className="field-grid wide" key={i}>
              <div className="effect-color wide">
                <SelectField label={uiText("Animation")} hideLabel value={preset?.id ?? ''}
                  options={preset ? options : [['', motion.name ?? uiText("Custom")], ...options]}
                  onChange={(id) => id && commit(list.map((m, j) => j === i ? { preset: id, ...(m.delay && !isLoop({ preset: id }) ? { delay: m.delay } : {}) } : m))} />
                <ChangeButton label={uiText("Motion")} remove onClick={() => commit(list.filter((_, j) => j !== i))} />
              </div>
              <NumberField label={uiText("Duration")} suffix="s" decimals={2} value={motion.duration ?? preset?.duration ?? 1} onCommit={(v) => patch({ duration: Math.max(0.05, v) })} />
              <NumberField label={uiText("Delay")} suffix="s" decimals={2} value={motion.delay ?? 0} onCommit={(v) => patch({ delay: v || undefined })} />
              {preset && preset.amount !== 0 && <NumberField label={uiText("Amount")} value={motion.amount ?? preset.amount} onCommit={(v) => patch({ amount: v })} />}
              {preset?.split && <NumberField label={uiText("Stagger")} suffix="s" decimals={3} value={motion.stagger ?? preset.stagger ?? 0} onCommit={(v) => patch({ stagger: Math.max(0, v) })} />}
              {motion.easing && !EASINGS.some(([v]) => v === motion.easing)
                ? <LabeledTextField wide label={uiText("Easing")} value={motion.easing} onCommit={(v) => patch({ easing: v || undefined })} />
                : <SelectField wide={!preset?.split} label={uiText("Easing")} value={motion.easing ?? ''} options={EASINGS} onChange={(v) => patch({ easing: v || undefined })} />}
            </div>
          )
        })}
      </>}
      {(list.length > 0 || node.children.length > 0 || node.kind === 'instance') && <PlayButton phone={phone} root={node.id} />}
      {node.kind === 'frame' && node.children.length > 0 && <AutoButton phone={phone} root={node.id} />}
    </Section>
  )
}

/** 未选中图层时：整页播放、自动编排。 */
export function PageMotionSection({ phone = false }: { phone?: boolean }) {
  const boards = useEditor((s) => s.doc.pages.find((p) => p.id === s.ui.pageId)?.artboards)
  if (!boards?.length) return null
  return (
    <Section title={title(phone)}>
      <PlayButton phone={phone} />
      <AutoButton phone={phone} />
    </Section>
  )
}
