import { useEffect, useRef } from 'react'
import { useEditor, setUI } from '../model/store'

const fields = { left: 'leftPanelWidth', right: 'rightPanelWidth', pages: 'pageListHeight' } as const
const labels = { left: 'Layers width', right: 'Inspector width', pages: 'Pages height' }
const defaults = { left: 240, right: 280, pages: 332 }
const minimums = { left: 180, right: 248, pages: 68 }

/** Resize against the visible panel, including when a viewport cap is active. */
export function PanelResize({ side }: { side: keyof typeof fields }) {
  const field = fields[side]
  const length = useEditor(s => s.ui[field])
  const vertical = side === 'pages'
  const session = useRef<(() => void) | null>(null)
  useEffect(() => () => session.current?.(), [])
  const min = minimums[side]
  const max = () => Math.min(480, Math.max(min, Math.floor(vertical ? innerHeight * .4 : innerWidth * (side === 'left' ? .34 : .36))))
  const resize = (value: number) => setUI({ [field]: Math.round(Math.min(max(), Math.max(min, value))) })
  return (
    <div
      className={vertical ? 'pages-resize' : 'panel-resize'}
      role="separator" tabIndex={0} aria-label={labels[side]} aria-orientation={vertical ? 'horizontal' : 'vertical'}
      aria-valuemin={min} aria-valuemax={max()} aria-valuenow={Math.min(length, max())}
      onDoubleClick={() => resize(defaults[side])}
      onKeyDown={e => {
        if (e.key === 'Home') resize(min)
        else if (e.key === 'End') resize(max())
        else if (e.key === 'Enter') resize(defaults[side])
        else {
          const delta = e.key === (vertical ? 'ArrowUp' : 'ArrowLeft') ? -1 : e.key === (vertical ? 'ArrowDown' : 'ArrowRight') ? 1 : 0
          if (!delta) return
          resize(Math.min(length, max()) + delta * (side === 'right' ? -1 : 1) * (e.shiftKey ? 32 : 8))
        }
        e.preventDefault()
        e.stopPropagation()
      }}
      onPointerDown={e => {
        if (e.button !== 0 || session.current) return
        e.preventDefault()
        const { pointerId, currentTarget: handle } = e
        handle.setPointerCapture(pointerId)
        const origin = vertical ? e.clientY : e.clientX
        const panel = handle.parentElement!
        const initial = vertical ? panel.offsetHeight : panel.clientWidth
        const move = (ev: PointerEvent) => {
          if (ev.pointerId !== pointerId) return
          const distance = (vertical ? ev.clientY : ev.clientX) - origin
          resize(initial + (side === 'right' ? -distance : distance))
        }
        const finish = () => {
          session.current = null
          handle.removeEventListener('pointermove', move)
          handle.removeEventListener('lostpointercapture', finish)
          handle.removeEventListener('pointercancel', cancel)
          window.removeEventListener('blur', cancel)
          window.removeEventListener('keydown', key, true)
          if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId)
        }
        const cancel = () => { finish(); setUI({ [field]: length }) }
        const key = (ev: KeyboardEvent) => {
          if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); cancel() }
        }
        session.current = finish
        handle.addEventListener('pointermove', move)
        handle.addEventListener('lostpointercapture', finish)
        handle.addEventListener('pointercancel', cancel)
        window.addEventListener('blur', cancel)
        window.addEventListener('keydown', key, true)
      }}
    />
  )
}
