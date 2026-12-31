import { ui as uiText } from '../i18n'
import { label } from '../phone/controls'
import { useState } from 'react'
import { BUNDLED_FONTS } from '../../server/shared/fonts.mjs'
import type { DocNode } from '../model/types'
import { ColorPickerField } from './ColorPicker'
import { Icon } from './Icon'
import { ChangeButton, NumberField, Section, SelectField } from './InspectorFields'
import { openMenu } from './menuStore'

const FONT_OPTIONS: [string, string][] = [
  ...BUNDLED_FONTS.map(({ name }) => [name, name] as [string, string]),
  ['PingFang SC', 'PingFang SC'],
  ['Montserrat', 'Montserrat'],
  ['Plus Jakarta Sans', 'Plus Jakarta Sans'],
  ['SF Pro Text', 'SF Pro Text'],
  ['Georgia', 'Georgia'],
  ['monospace', 'Monospace'],
  ['system-ui', 'System UI'],
]

const OT_FEATURES: [string, string][] = [
  ['liga', uiText("Ligatures")],
  ['calt', uiText("Contextual alternates")],
  ['case', uiText("Caps spacing")],
  ['frac', uiText("Fractions")],
  ['numr', uiText("Numerator")],
  ['dnom', uiText("Denominator")],
  ['ordn', uiText("Ordinals")],
  ['sups', uiText("Superscript")],
  ['subs', uiText("Subscript")],
  ['sinf', uiText("Scientific inferiors")],
  ['zero', uiText("Slashed zero")],
]

const weights = ['Thin', 'Extra Light', 'Light', 'Regular', 'Medium', 'Semi Bold', 'Bold', 'Extra Bold', 'Black']
const styles = weights.flatMap((name, index): [string, string][] => {
  const weight = String((index + 1) * 100)
  return [[weight, uiText(name)], [weight + 'i', name === 'Regular' ? uiText('Italic') : uiText('{0} Italic', uiText(name))]]
})

export function TypographySection({ node, patch, phoneFill }: {
  node: DocNode; phoneFill?: React.ReactNode; patch: (change: Partial<DocNode>) => void
}) {
  const phone = !!phoneFill
  const [settings, setSettings] = useState(false)
  const family = node.fontFamily ?? 'Inter'
  const fonts: [string, string][] = FONT_OPTIONS.some(([key]) => key === family) ? FONT_OPTIONS : [...FONT_OPTIONS, [family, family]]
  const fontSize = node.fontSize ?? 14
  const weight = node.fontWeight ?? 400
  const style = String(weight) + (node.fontStyle === 'italic' ? 'i' : '')
  const active = new Set(node.fontFeatures ?? [])

  const features = (e: React.MouseEvent) => {
    const rect = e.currentTarget.getBoundingClientRect()
    openMenu(rect.right - 196, rect.bottom + 4, OT_FEATURES.map(([tag, label]) => ({
      type: 'item',
      label,
      checked: active.has(tag),
      onSelect: () => {
        if (active.has(tag)) active.delete(tag)
        else active.add(tag)
        patch({ fontFeatures: active.size ? [...active] : undefined })
      },
    })))
  }

  return (
    <>
      <Section title={phone ? null : uiText("Text")} actions={
        <div className="text-actions">
          <button className="icon-button" aria-label={uiText("Font features")} data-tooltip={uiText("Font features")} onClick={features}>ff</button>
          <button className="icon-button" aria-label={uiText("Text settings")} data-tooltip={uiText("Text settings")} aria-pressed={settings}
            onClick={() => setSettings(!settings)}><Icon name="text-settings" /></button>
        </div>
      }>
        <SelectField wide hideLabel label={uiText("Font family")} value={family} options={fonts}
          onChange={(fontFamily) => patch({ fontFamily, fontFamilyToken: undefined })} />
        <SelectField hideLabel label={uiText("Font style")} value={style}
          options={styles.some(([key]) => key === style) ? styles : [[style, String(weight)], ...styles]}
          onChange={(key) => patch({
            fontWeight: parseInt(key, 10), fontStyle: key.endsWith('i') ? 'italic' : undefined, fontWeightToken: undefined,
          })} />
        <NumberField label={uiText("Font size")} icon={<Icon name="font-size" size={14} />} suffix={phone ? ' pt' : ''} value={fontSize}
          onCommit={(v) => patch({ fontSize: Math.max(1, v), fontSizeToken: undefined })} />
        {(!phone || settings) && <>
        <NumberField label={uiText("Line height")} icon={<Icon name="line-height" size={14} />} suffix="%" value={(node.lineHeight ?? 1.4) * 100}
          onCommit={(v) => patch({ lineHeight: Math.max(0.5, v / 100), lineHeightToken: undefined })} />
        <NumberField label={uiText("Letter spacing")} icon={<Icon name="letter-spacing" size={14} />} suffix="%" value={100 * (node.letterSpacing ?? 0) / fontSize}
          onCommit={(v) => patch({ letterSpacing: v * fontSize / 100, letterSpacingToken: undefined })} />
        </>}
        <div className="toggle-group text-align">
          {(['left', 'center', 'right'] as const).map((align) => (
            <button key={align} aria-label={uiText('Align text ' + align)} data-tooltip={uiText('Align text ' + align)}
              aria-pressed={(node.textAlign ?? 'left') === align} onClick={() => patch({ textAlign: align })}>
              <Icon name={`text-${align}`} size={15} />
            </button>
          ))}
          {phone && <button aria-label={uiText("Justify")} aria-pressed={node.textAlign === 'justify'} onClick={() => patch({ textAlign: 'justify' })}>
            <Icon name="list" size={15} />
          </button>}
        </div>
        {(!phone || settings) && <div className="toggle-group text-align">
          {(['top', 'middle', 'bottom'] as const).map((align) => (
            <button key={align} aria-label={uiText('Align text ' + align)} data-tooltip={uiText('Align text ' + align)}
              aria-pressed={(node.textVerticalAlign ?? 'top') === align} onClick={() => patch({ textVerticalAlign: align })}>
              <Icon name={`text-${align}`} size={15} />
            </button>
          ))}
        </div>}
        {settings && (
          <>
            <textarea key={node.text} aria-label={uiText("Text content")} className="type-content wide" defaultValue={node.text}
              onBlur={(e) => {
                if (e.target.value !== node.text) patch({ text: e.target.value, textRuns: undefined })
              }} />
            <SelectField label={uiText("Case")} value={node.textTransform ?? node.textCase ?? 'none'}
              options={[['none', uiText("Default")], ['uppercase', uiText("Uppercase")], ['lowercase', uiText("Lowercase")], ['capitalize', uiText("Capitalize")]]}
              onChange={(v) => patch({ textTransform: v === 'none' ? undefined : v as DocNode['textTransform'], textCase: undefined })} />
            <SelectField label={uiText("Wrap")} value={node.textWrap ?? 'wrap'} options={[['wrap', uiText("Wrap")], ['nowrap', uiText("No wrap")], ['balance', uiText("Balanced")], ['pretty', uiText("Pretty")]]}
              onChange={(v) => patch({ textWrap: v === 'wrap' ? undefined : v as DocNode['textWrap'] })} />
            <NumberField label={uiText("Max lines")} value={node.lineClamp ?? 0}
              onCommit={(v) => patch({ lineClamp: v > 0 ? Math.round(v) : undefined })} />
            <label className="clip-row"><input type="checkbox" checked={!!node.textEllipsis}
              onChange={(e) => patch({ textEllipsis: e.target.checked || undefined })} />{uiText("Ellipsis")}</label>
            <label className="clip-row"><input type="checkbox" checked={!!node.keepWords}
              onChange={(e) => patch({ keepWords: e.target.checked || undefined })} />{uiText("Keep words")}</label>
            <label className="clip-row"><input type="checkbox" checked={node.textAlign === 'justify'}
              onChange={(e) => patch({ textAlign: e.target.checked ? 'justify' : 'left' })} />{uiText("Justify")}</label>
          </>
        )}
      </Section>
      {phoneFill}
      <Section title={phone ? label('Underline', '下划线') : uiText("Underline")} actions={<ChangeButton label={uiText("Underline")} remove={!!node.textDecoration}
        onClick={() => patch({ textDecoration: node.textDecoration ? undefined : 'underline' })} />}>
        {node.textDecoration && (
          <>
            <SelectField label={uiText("Decoration")} hideLabel value={node.textDecoration}
              options={[['underline', uiText("Underline")], ['line-through', uiText("Strikethrough")], ['overline', uiText("Overline")]]}
              onChange={(v) => patch({ textDecoration: v as DocNode['textDecoration'] })} />
            <SelectField label={uiText("Line style")} hideLabel value={node.textDecorationStyle ?? 'solid'}
              options={[['solid', uiText("Solid")], ['dotted', uiText("Dotted")], ['dashed', uiText("Dashed")], ['wavy', uiText("Wavy")]]}
              onChange={(v) => patch({ textDecorationStyle: v as DocNode['textDecorationStyle'] })} />
            <NumberField label={uiText("Thickness")} decimals={1} value={node.textDecorationThickness ?? 1}
              onCommit={(v) => patch({ textDecorationThickness: v > 0 ? v : undefined })} />
            <label className="clip-row"><input type="checkbox" checked={node.textDecorationSkipInk !== false}
              onChange={(e) => patch({ textDecorationSkipInk: e.target.checked })} />{uiText("Skip ink")}</label>
            <ColorPickerField compact label={uiText("Line")} value={node.textDecorationColor ?? node.color ?? '#111111'} fallback="#111111"
              onCommit={(v) => patch({ textDecorationColor: v })} />
          </>
        )}
      </Section>
      <Section title={phone ? label('Stroke', '描边') : uiText("Stroke")} actions={<ChangeButton label={uiText("Stroke")} remove={!!node.textStroke}
        onClick={() => patch({ textStroke: node.textStroke ? undefined : { width: 1, color: '#111111' } })} />}>
        {node.textStroke && (
          <>
            <ColorPickerField compact label={uiText("Stroke")} value={node.textStroke.color} fallback="#111111"
              onCommit={(color) => patch({ textStroke: { ...node.textStroke!, color } })} />
            <NumberField label={uiText("Stroke width")} decimals={1} value={node.textStroke.width}
              onCommit={(v) => patch({ textStroke: { ...node.textStroke!, width: Math.max(0, v) } })} />
          </>
        )}
      </Section>
    </>
  )
}
