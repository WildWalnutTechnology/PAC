import { ui as uiText, uiLocale } from '../i18n'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { beginTransaction, cancelTransaction, endTransaction } from '../model/store'
import { Icon } from './Icon'

export function NumberField({
  label,
  value,
  disabled,
  placeholder,
  icon,
  suffix = '',
  decimals = 0,
  onCommit,
}: {
  label: string
  value: number
  disabled?: boolean
  placeholder?: string
  icon?: React.ReactNode
  suffix?: string
  decimals?: number
  onCommit: (value: number) => void
}) {
  // A whole-pixel arrow step must not hide fractional geometry or make Alt
  // scrubbing round back to an integer.
  const format = (next: number) => (!Number.isFinite(next) ? '' : decimals > 0 ? next.toFixed(decimals) : String(Number(next.toFixed(4))))
  const [draft, setDraft] = useState(format(value))
  const scrub = useRef<{ startX: number; startValue: number; pointerId: number; field: HTMLElement } | null>(null)
  useLayoutEffect(() => {
    setDraft(format(value))
  }, [value, decimals])
  const endScrub = (cancel = false) => {
    if (!scrub.current) return
    scrub.current?.field.removeAttribute('data-scrubbing')
    scrub.current = null
    if (cancel) cancelTransaction()
    else endTransaction(true)
  }
  useEffect(() => () => endScrub(), [])
  return (
    <label className="chip-field">
      <span
        className="chip-label"
        data-scrubbable
        data-tooltip={icon ? label : undefined}
        onPointerDown={(event) => {
          if (disabled || event.button !== 0) return
          setDraft(format(value))
          beginTransaction()
          const field = event.currentTarget.closest('.chip-field') as HTMLElement | null
          scrub.current = { startX: event.clientX, startValue: Number.isFinite(value) ? value : 0, pointerId: event.pointerId, field: field! }
          field?.setAttribute('data-scrubbing', '')
          event.currentTarget.setPointerCapture(event.pointerId)
          event.preventDefault()
        }}
        onPointerMove={(event) => {
          const s = scrub.current
          if (!s || event.pointerId !== s.pointerId) return
          const base = decimals > 0 ? 10 ** -decimals : 1
          const step = event.shiftKey ? base * 10 : event.altKey ? base * 0.1 : base
          const next = s.startValue + (event.clientX - s.startX) * step
          // Let the committed prop drive the display. Layout may clamp or wrap
          // this input without changing the value, even over many moves.
          onCommit(Number(format(next)))
        }}
        onPointerUp={() => endScrub()}
        onPointerCancel={() => endScrub(true)}
        onLostPointerCapture={() => endScrub()}
        onClick={(event) => event.preventDefault()}
      >
        {icon ?? label}
      </span>
      <input
        className="chip-input"
        aria-label={label}
        onFocus={(event) => event.currentTarget.select()}
        value={disabled && placeholder ? '' : draft + suffix}
        placeholder={placeholder}
        disabled={disabled}
        onChange={(event) => setDraft(suffix ? event.target.value.replace(suffix, '') : event.target.value)}
        onBlur={() => {
          if (disabled) return
          const parsed = Number.parseFloat(draft)
          setDraft(format(value))
          if (Number.isFinite(parsed) && parsed !== Number(format(value))) onCommit(parsed)
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur()
          if (event.key === 'Escape') {
            setDraft(format(value))
            const input = event.currentTarget
            requestAnimationFrame(() => input.blur())
          }
          if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
            event.preventDefault()
            const step = (event.shiftKey ? 10 : event.altKey && !decimals ? 0.1 : 1) * 10 ** -decimals
            const next = value + (event.key === 'ArrowUp' ? step : -step)
            onCommit(Number(format(next)))
          }
        }}
      />
    </label>
  )
}

export function LabeledTextField({
  label,
  value,
  placeholder,
  wide = false,
  onCommit,
}: {
  label: string
  value: string
  placeholder?: string
  wide?: boolean
  onCommit: (value: string) => void
}) {
  const [draft, setDraft] = useState(value)
  useLayoutEffect(() => setDraft(value), [value])
  return (
    <label className={`chip-field${wide ? ' wide' : ''}`}>
      <span className="chip-label">{label}</span>
      <input
        className="chip-input mono"
        aria-label={label}
        value={draft}
        placeholder={placeholder}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => {
          if (draft !== value) { setDraft(value); onCommit(draft) }
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur()
          if (event.key === 'Escape') {
            setDraft(value)
            const input = event.currentTarget
            requestAnimationFrame(() => input.blur())
          }
        }}
        spellCheck={false}
      />
    </label>
  )
}

export function ChangeButton({ label, remove, onClick }: { label: string; remove?: boolean; onClick: () => void }) {
  const field = uiLocale === 'en' ? label.toLowerCase() : label
  const title = remove ? uiText("Remove {0}", field) : uiText("Add {0}", field)
  return (
    <button className="icon-button" aria-label={title} data-tooltip={title} onClick={onClick}>
      <Icon name={remove ? 'minus' : 'plus'} />
    </button>
  )
}

export function Section({ title, actions, children }: {
  title: React.ReactNode
  actions?: React.ReactNode
  children?: React.ReactNode
}) {
  return (
    <section className="section">
      <div className="section-title">{title}{actions}</div>
      {children && <div className="field-grid">{children}</div>}
    </section>
  )
}

export function SelectField({
  label,
  value,
  options,
  hideLabel,
  wide = false,
  onChange,
}: {
  label: string
  value: string
  hideLabel?: boolean
  options: Array<[string, string]>
  wide?: boolean
  onChange: (value: string) => void
}) {
  return (
    <label className={`chip-field${wide ? ' wide' : ''}`}>
      {!hideLabel && <span className="chip-label">{label}</span>}
      <select className="chip-select" aria-label={label} value={value} onChange={(event) => onChange(event.target.value)}>
        {options.map(([option, text]) => (
          <option key={option} value={option}>{text}</option>
        ))}
      </select>
      <span className="field-caret" aria-hidden />
    </label>
  )
}
