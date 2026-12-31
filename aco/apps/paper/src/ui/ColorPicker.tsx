import { ui as uiText } from '../i18n'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { displayP3Channels, displayP3Color, parseColor, rgbaToHex } from '../model/color'
import { createToken, groupEdits, sampleScreenColor, useEditor } from '../model/store'
import { Icon } from './Icon'
import { openColorFormatMenu } from './menuActions'
import { ColorMixer } from './ColorMixer'
import { chinese, usePhoneLayout } from '../phone/controls'

interface ColorFieldProps {
  label: string
  value: string
  fallback: string
  compact?: boolean
  matches?: { count: number; select: () => void }
  boundTokenId?: string
  onBindToken?: (tokenId: string | undefined) => void
  onCommit: (value: string) => void
}

const paintLabels: Record<string, string> = {
  Fill: '填充', Stroke: '描边', Outline: '轮廓', Line: '线条', Ink: '墨色', Stops: '渐变色标',
  Shadow: '阴影', 'Inner shadow': '内阴影', Back: '背景', Front: '前景',
}

export function ColorPickerField({ label: name, value, fallback, compact, matches, boundTokenId, onBindToken, onCommit }: ColorFieldProps) {
  const phone = usePhoneLayout()
  const zh = phone && chinese()
  const label = zh ? paintLabels[name] ?? name.replace(/^Color (\d+)$/, '颜色 $1') : name
  const tokensLabel = zh ? '颜色变量' : uiText("Color tokens")
  const pickerLabel = zh ? '取色器' : uiText("Color picker")
  const [open, setOpen] = useState(false)
  const dialogRef = useRef<HTMLDialogElement>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const [tab, setTab] = useState<'picker' | 'tokens'>('picker')
  const anchorRef = useRef<HTMLDivElement>(null)
  const popRef = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: 0, top: 0 })

  const nodes = useEditor((s) => open && tab === 'tokens' ? s.doc.nodes : null)
  const tokens = useEditor((s) => s.doc.tokens)
  const colorTokens = useMemo(() => (tokens ?? []).filter((t) => (t.type ?? 'color') === 'color'), [tokens])
  const boundToken = boundTokenId ? colorTokens.find((t) => t.id === boundTokenId) : null

  const docSwatches = useMemo(() => {
    if (!nodes) return []
    const set = new Set<string>()
    for (const n of Object.values(nodes)) {
      if (n.fill && n.fill !== 'transparent') set.add(n.fill)
      if (n.color) set.add(n.color)
      if (n.stroke && n.stroke !== 'transparent') set.add(n.stroke)
      for (const f of n.fills ?? []) if (f.isVisible !== false && f.color && f.color !== 'transparent') set.add(f.color)
      if (set.size >= 14) break
    }
    return [...set]
  }, [nodes])

  // On phones the palette covers the inspector. Keep focus and touches inside
  // it, even when the smaller tokens view replaces the full mixer.
  useLayoutEffect(() => {
    const dialog = dialogRef.current
    if (!phone || !open || !dialog) return
    const trigger = triggerRef.current
    dialog.showModal()
    return () => {
      dialog.close()
      if (trigger?.isConnected) trigger.focus({ preventScroll: true })
    }
  }, [phone, open])

  useLayoutEffect(() => {
    const dialog = dialogRef.current
    if (!open || !dialog) return
    dialog.scrollTop = 0
    dialog.querySelector<HTMLButtonElement>('.color-pop-tabs button')?.focus({ preventScroll: true })
  }, [tab, open])

  const parsed = useMemo(() => parseColor(value) ?? parseColor(fallback) ?? { r: 0.5, g: 0.5, b: 0.5, a: 1 }, [value, fallback])
  useLayoutEffect(() => {
    const anchor = anchorRef.current
    const pop = popRef.current
    if (!open || !anchor || !pop) return
    const place = () => {
      const panel = anchor.closest('.inspector') ?? anchor
      const bounds = panel.getBoundingClientRect()
      const top = anchor.getBoundingClientRect().top
      const x = bounds.left >= pop.offsetWidth ? bounds.left - pop.offsetWidth : (window.innerWidth - pop.offsetWidth) / 2
      const y = Math.min(top, window.innerHeight - pop.offsetHeight - 8)
      setPos({ left: Math.max(8, x), top: Math.max(8, y) })
    }
    place()
    const observer = new ResizeObserver(place)
    observer.observe(pop)
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [open, tab, phone])

  useEffect(() => {
    if (!open || phone) return
    const onDown = (e: PointerEvent) => {
      if (popRef.current?.contains(e.target as Node) || anchorRef.current?.contains(e.target as Node)) return
      setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopImmediatePropagation()
      setOpen(false)
    }
    window.addEventListener('pointerdown', onDown, true)
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('pointerdown', onDown, true)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [open, phone])

  const swatch = value && value !== 'transparent' ? value : 'transparent'

  const hex = rgbaToHex(parsed).slice(1, 7).toUpperCase()
  const displayValue = compact ? hex : value
  const apply = (next: string) => {
    if (next === value) return
    if (!boundTokenId) return onCommit(next)
    groupEdits(() => {
      onBindToken?.(undefined)
      onCommit(next)
    })
  }
  const pick = async (event: React.MouseEvent) => {
    setOpen(false)
    const color = await sampleScreenColor(event.shiftKey)
    if (color) apply(color)
  }

  const content = !open ? null : tab === 'picker' ? (
    <ColorMixer zh={zh} value={value} parsed={parsed} apply={apply} pick={pick} tokens={() => setTab('tokens')} close={() => setOpen(false)} />
  ) : (
    <div className="color-token-list">
      <div className="color-pop-tabs">
        <button className="icon-button" aria-label={zh ? '返回取色器' : uiText("Back to color picker")} onClick={() => setTab('picker')}><Icon name="chevron-left" /></button>
        <span>{tokensLabel}</span>
        <button className="icon-button" aria-label={zh ? '关闭取色器' : uiText("Close color picker")} onClick={() => setOpen(false)}><Icon name="close" /></button>
      </div>
      {docSwatches.length > 0 && (
        <div className="color-swatches" aria-label={zh ? '文档颜色' : uiText("Document colors")}>
          {docSwatches.map((sw) => (
            <button key={sw} className="color-swatch-dot" style={{ background: sw }} title={sw} aria-label={sw}
              aria-pressed={phone ? !boundTokenId && sw === value : undefined}
              onClick={() => { apply(sw); setOpen(false) }} />
          ))}
        </div>
      )}
      {colorTokens.length === 0 && <div className="layer-empty">{zh ? '暂无颜色变量' : uiText("No color tokens yet")}</div>}
      {colorTokens.map((tok) => (
        <button
          key={tok.id}
          type="button"
          className={`color-token-item${boundTokenId === tok.id ? ' is-active' : ''}`}
          aria-pressed={phone ? boundTokenId === tok.id : undefined}
          onClick={() => {
            groupEdits(() => {
              onBindToken?.(tok.id)
              if (tok.value !== value) onCommit(tok.value)
            })
            setOpen(false)
          }}
        >
          <span className="token-swatch" style={{ background: tok.value }} />
          <span className="token-item-name">{tok.name}</span>
          <span className="token-item-val">{tok.value}</span>
        </button>
      ))}
      <button
        type="button"
        className="inspector-action wide"
        onClick={() => groupEdits(() => {
          const color = /^color\(display-p3/i.test(value) ? value : rgbaToHex(parsed)
          const id = createToken('color', color)
          onBindToken?.(id)
        })}
      >
        {zh ? '+ 存为颜色变量' : uiText('+ Save color as token')}
      </button>
    </div>
  )

  return (
    <div ref={anchorRef} onClickCapture={(e) => {
      if (phone && e.currentTarget.contains(e.target as Node)) triggerRef.current = (e.target as Element).closest('button')
    }} className={compact ? 'compact-paint wide' : 'color-field wide'}>
      <div className="chip-field">
        {!compact && <span className="chip-label">{label}</span>}
        <button
          type="button"
          className="swatch swatch-btn"
          aria-label={zh ? `${label}颜色选择` : uiText("{0} color picker", label)}
          onClick={() => {
            setTab('picker')
            setOpen(!open || tab !== 'picker')
          }}
          onContextMenu={(event) => {
            event.preventDefault()
            event.stopPropagation()
            openColorFormatMenu(event.clientX, event.clientY, value)
          }}
        >
          <span className="swatch-fill" style={{ background: swatch }} />
        </button>
        {boundToken ? (
          <button type="button" className="token-pill" title={`${boundToken.name} (${boundToken.value})`}
            onClick={() => { setTab('tokens'); setOpen(true) }}>
            {boundToken.name}
          </button>
        ) : (
          <input
            className={compact ? 'chip-input' : 'chip-input mono'}
            aria-label={zh ? `${label}色值` : uiText("{0} color", label)}
            key={displayValue}
            defaultValue={displayValue}
            onFocus={(e) => e.currentTarget.select()}
            onBlur={(e) => {
              const draft = e.currentTarget.value.trim()
              e.currentTarget.value = displayValue
              if (draft === displayValue) return
              const raw = /^[0-9a-f]{3,8}$/i.test(draft) ? '#' + draft : draft
              const color = parseColor(raw)
              if (color) {
                if (compact && /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(raw)) color.a = parsed.a
                apply(/^color\(display-p3/i.test(raw) ? displayP3Color({ ...displayP3Channels(raw, color), a: color.a }) : rgbaToHex(color))
              }
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') e.currentTarget.value = displayValue
              if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur()
            }}
            spellCheck={false}
          />
        )}
        {compact && (
          <input className="chip-input paint-alpha" aria-label={zh ? `${label}不透明度` : uiText("{0} opacity", label)}
            key={parsed.a} defaultValue={`${Math.round(parsed.a * 100)}%`}
            onFocus={(e) => e.currentTarget.select()}
            onBlur={(e) => {
              const next = parseFloat(e.currentTarget.value)
              e.currentTarget.value = `${Math.round(parsed.a * 100)}%`
              if (Number.isFinite(next) && next !== Math.round(parsed.a * 100)) {
                const a = Math.max(0, Math.min(1, next / 100))
                apply(/^color\(display-p3/i.test(value) ? displayP3Color({ ...displayP3Channels(value, parsed), a }) : rgbaToHex({ ...parsed, a }))
              }
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') e.currentTarget.value = ''
              if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur()
            }} />
        )}
      </div>
      {compact && (
        <>
          <button className="icon-button" data-tooltip={tokensLabel} aria-label={tokensLabel}
            onClick={() => { setTab('tokens'); setOpen(!open || tab !== 'tokens') }}>
            <Icon name="tokens" />
          </button>
          {matches ? (
            <button className="icon-button select-paint"
              aria-label={zh ? `选择使用 ${value} 的 ${matches.count} 个图层` : uiText("Select {0} layers using {1}", matches.count, value)}
              onClick={matches.select}><Icon name="target" />{matches.count}</button>
          ) : (
            <button className="icon-button" data-tooltip={zh ? '吸管' : uiText("Eyedropper")} aria-label={zh ? '吸管' : uiText("Eyedropper")} onClick={pick}>
              <Icon name="picker" />
            </button>
          )}
        </>
      )}
      {open && createPortal(phone ? (
        <dialog className="color-pop pd-color-pop" ref={dialogRef} data-tab={tab}
          aria-label={tab === 'picker' ? pickerLabel : tokensLabel}
          onCancel={() => setOpen(false)}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            if (e.target !== e.currentTarget) return
            const r = e.currentTarget.getBoundingClientRect()
            if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) setOpen(false)
          }}>
          {content}
        </dialog>
      ) : (
        <div ref={popRef} className="color-pop" role="dialog" aria-label={pickerLabel} data-tab={tab}
          style={{ left: pos.left, top: pos.top }} onPointerDown={(e) => e.stopPropagation()}>
          {content}
        </div>
      ), document.body)}
    </div>
  )
}
