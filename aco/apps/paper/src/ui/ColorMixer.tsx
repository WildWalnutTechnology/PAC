import { ui as uiText } from '../i18n'
import { useEffect, useMemo, useState } from 'react'
import {
  displayP3Channels, displayP3Color, formatColorFormats, hsvToRgb, parseColor,
  rgbaToHex, rgbToHsl, rgbToHsv, rgbToOklch, type Rgba,
} from '../model/color'
import { copyText } from '../model/links'
import { beginTransaction, endTransaction } from '../model/store'
import { Icon } from './Icon'
import { showToast } from './Toast'

type Space = 'sRGB' | 'Display P3'
type MixerProps = {
  value: string
  parsed: Rgba
  apply: (next: string) => void
  zh: boolean
  pick?: (event: React.MouseEvent) => void
  tokens: () => void
  close: () => void
}

function startDrag() {
  beginTransaction()
  const finish = () => {
    window.removeEventListener('pointerup', finish)
    window.removeEventListener('pointercancel', finish)
    window.removeEventListener('blur', finish)
    endTransaction(true)
  }
  window.addEventListener('pointerup', finish)
  window.addEventListener('pointercancel', finish)
  window.addEventListener('blur', finish)
}

function ColorInput({ label, value, commit, focus }: {
  label: string
  value: string
  commit: (draft: string) => void
  focus?: boolean
}) {
  const [draft, setDraft] = useState<string>()
  return (
    <input aria-label={label} type="text" spellCheck={false} autoFocus={focus} value={draft ?? value}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setDraft(e.currentTarget.value)}
      onBlur={() => {
        if (draft && draft !== value) commit(draft.trim())
        setDraft(undefined)
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur()
      }} />
  )
}

export function ColorMixer({ zh, value, parsed, apply, pick, tokens, close }: MixerProps) {
  const [before] = useState(value)
  const [space, setSpace] = useState<Space>(/^color\(display-p3/i.test(value) ? 'Display P3' : 'sRGB')
  const wide = space === 'Display P3'
  const rgb = useMemo(() => wide ? displayP3Channels(value, parsed) : parsed, [value, parsed, wide])
  const [hsv, setHsv] = useState(() => rgbToHsv(rgb))
  const [format, setFormat] = useState(wide ? 'Display P3' : 'HEX')
  const formats = formatColorFormats(value)
  const encoded = (color: Rgba) => wide ? displayP3Color(color) : rgbaToHex(color)
  const hue = encoded({ ...hsvToRgb(hsv.h, 1, 1), a: 1 })
  const hsl = rgbToHsl(parsed)
  const lch = rgbToOklch(parsed)
  const channels = [
    { name: 'OKLCH', labels: 'LCH', values: [(lch.l * 100).toFixed(1), lch.c.toFixed(3), lch.h.toFixed(1)] },
    { name: 'HSL', labels: 'HSL', values: [hsl.h.toFixed(1), hsl.s.toFixed(1), hsl.l.toFixed(1)] },
    { name: wide ? 'Display P3' : 'RGB', labels: 'RGB', values: [rgb.r, rgb.g, rgb.b].map((c) => String(Math.round(c * 255))) },
  ]
  const display = format === 'HEX'
    ? `${rgbaToHex(parsed).slice(1, 7).toUpperCase()} / ${Math.round(parsed.a * 100)}%`
    : formats.find((f) => f.label === format)?.text ?? value

  useEffect(() => {
    const next = rgbToHsv(rgb)
    setHsv((prev) => ({ ...next, h: next.s ? next.h : prev.h, s: next.v ? next.s : prev.s }))
  }, [rgb])

  const commit = (draft: string) => {
    const hex = /^#?([a-f0-9]{3,8})(?:\s*\/\s*([0-9.]+)%?)?$/i.exec(draft)
    const color = parseColor(hex ? '#' + hex[1] : draft)
    if (!color) return
    if (hex?.[2]) {
      const a = Number(hex[2]) / 100
      if (!Number.isFinite(a)) return
      color.a = Math.min(1, a)
    }
    if (/^color\(display-p3/i.test(draft)) apply(displayP3Color({ ...displayP3Channels(draft, color), a: color.a }))
    else apply(rgbaToHex(color))
  }

  const changeChannel = (row: typeof channels[number], index: number, draft: string) => {
    const numbers = row.values.map(Number)
    numbers[index] = Number(draft.replace(/%$/, ''))
    if (!Number.isFinite(numbers[index])) return
    const [a, b, c] = numbers
    if (row.name === 'OKLCH') commit(`oklch(${a}% ${Math.max(0, b)} ${c} / ${parsed.a})`)
    else if (row.name === 'HSL') commit(`hsl(${a} ${b}% ${c}% / ${parsed.a})`)
    else {
      const unit = (v: number) => Math.max(0, Math.min(1, v / 255))
      apply(encoded({ r: unit(a), g: unit(b), b: unit(c), a: parsed.a }))
    }
  }

  const update = (next: typeof hsv) => {
    setHsv(next)
    apply(encoded({ ...hsvToRgb(next.h, next.s, next.v), a: parsed.a }))
  }

  const drag = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return
    const r = event.currentTarget.getBoundingClientRect()
    update({
      h: hsv.h,
      s: Math.max(0, Math.min(1, (event.clientX - r.left) / r.width)),
      v: Math.max(0, Math.min(1, 1 - (event.clientY - r.top) / r.height)),
    })
  }

  return (
    <>
      <div className="color-pop-tabs">
        <div role="tablist" aria-label={zh ? '色彩空间' : uiText("Color space")}>
          {(['sRGB', 'Display P3'] as const).map((item) => (
            <button role="tab" key={item} aria-selected={space === item}
              onClick={() => { setSpace(item); setFormat(item === 'sRGB' ? 'HEX' : 'Display P3') }}>{item}</button>
          ))}
        </div>
        {pick && <button className="icon-button" aria-label={zh ? '吸取画布颜色' : uiText("Pick canvas color")} data-tooltip={zh ? '吸取画布颜色' : uiText("Pick canvas color · Shift for screen")} onClick={pick}><Icon name="picker" /></button>}
        <button className="icon-button" aria-label={zh ? '颜色变量与文档颜色' : uiText("Tokens and document colors")} onClick={tokens}><Icon name="menu" /></button>
        <button className="icon-button" aria-label={zh ? '关闭取色器' : uiText("Close color picker")} onClick={close}><Icon name="close" /></button>
      </div>
      <div className="color-mixer">
        <div className="color-sliders" onPointerDownCapture={startDrag}>
          <div className="color-sv" style={{ backgroundColor: hue }}
            onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); drag(e) }} onPointerMove={drag}>
            <div className="color-sv-thumb" style={{ left: `${hsv.s * 100}%`, top: `${(1 - hsv.v) * 100}%` }} />
          </div>
          <input className="color-alpha" type="range" min={0} max={100} aria-label={zh ? '不透明度' : uiText("Color opacity")}
            value={Math.round(parsed.a * 100)}
            style={{ '--opaque': encoded({ ...rgb, a: 1 }) } as React.CSSProperties}
            onChange={(e) => apply(encoded({ ...rgb, a: Number(e.target.value) / 100 }))} />
          <input className="color-hue" type="range" min={0} max={360} aria-label={zh ? '色相' : uiText("Hue")} value={Math.round(hsv.h)}
            onChange={(e) => update({ ...hsv, h: Number(e.target.value) })} />
        </div>
        <div className="color-values">
          <div className="color-compare">
            <button type="button" aria-label={zh ? '恢复原颜色' : uiText("Restore previous color")} style={{ backgroundColor: before }} onClick={() => apply(before)} />
            <div style={{ backgroundColor: value }} />
          </div>
          <div className="color-labels"><span>{zh ? '原颜色' : uiText("Previous")}</span><span>{zh ? '新颜色' : uiText("New")}</span></div>
          {channels.map((row) => (
            <div key={row.name} className="color-numbers">
              <div className="color-parts">
                {row.values.map((part, i) => (
                  <ColorInput key={i} label={`${row.name} ${row.labels[i]}`} value={part} commit={(v) => changeChannel(row, i, v)} />
                ))}
              </div>
              <button className="icon-button" aria-label={zh ? `复制 ${row.name}` : uiText("Copy {0}", row.name)} onClick={async () => {
                const text = formats.find((f) => f.label === row.name)?.text ?? value
                const copied = await copyText(text)
                showToast(zh ? (copied ? '已复制颜色' : '无法复制颜色') : (copied ? uiText("Color copied") : uiText("Could not copy color")))
              }}><Icon name="duplicate" /></button>
              <div className="color-labels">{[...row.labels].map((letter) => <span key={letter}>{letter}</span>)}</div>
            </div>
          ))}
          <div className="color-numbers">
            <div className="color-parts">
              <ColorInput label={zh ? '色值' : uiText("Color value")} value={display} commit={commit} focus={!window.matchMedia('(any-pointer: coarse)').matches} />
            </div>
            <label className="icon-button">
              <Icon name="sort" />
              <select aria-label={zh ? '颜色格式' : uiText("Color format")} value={format} onChange={(e) => setFormat(e.currentTarget.value)}>
                {formats.map((f) => <option key={f.label}>{f.label}</option>)}
              </select>
            </label>
          </div>
        </div>
      </div>
    </>
  )
}
