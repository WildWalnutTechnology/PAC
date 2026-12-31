import { ui as uiText } from '../i18n'
import { useEffect, useLayoutEffect, useState } from 'react'
import { zoomAtPoint } from '../canvas/camera'
import { getState, setCamera, useEditor } from '../model/store'
import { Icon } from './Icon'

function execFormat(command: string, value?: string) {
  const editor = document.querySelector<HTMLElement>('.canvas .node-text.is-editing [contenteditable="true"]')
  if (!editor) return
  const selection = window.getSelection()
  if (editor !== document.activeElement && selection?.rangeCount && editor.contains(selection.anchorNode)) {
    const range = selection.getRangeAt(0).cloneRange()
    editor.focus({ preventScroll: true })
    selection.removeAllRanges()
    selection.addRange(range)
  }
  document.execCommand('styleWithCSS', false, 'true')
  document.execCommand(command, false, value)
}

export function RichTextBar() {
  const editingId = useEditor((s) => s.ui.editingId)
  const camera = useEditor((s) => s.camera)
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)

  // The canvas is transformed and cannot scroll the caret into view natively.
  // Pan the camera instead of changing font sizes or the dimensions of the design.
  useLayoutEffect(() => {
    if (!editingId || !window.matchMedia('(any-pointer: coarse)').matches) return
    const editor = document.querySelector<HTMLElement>('.canvas .node-text.is-editing [contenteditable="true"]')
    const canvas = editor?.closest<HTMLElement>('.canvas')
    if (!canvas || !editor) return
    const font = parseFloat(getComputedStyle(editor).fontSize)
    const initial = getState().camera
    if (font > 0 && font * initial.scale < 18) {
      const bounds = canvas.getBoundingClientRect()
      const text = editor.getBoundingClientRect()
      setCamera(zoomAtPoint(initial, { x: text.left - bounds.left, y: text.top - bounds.top }, 18 / font))
    }
    let frame = 0
    const reveal = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        const selection = window.getSelection()
        if (!selection?.rangeCount || !editor.contains(selection.focusNode)) return
        const range = selection.getRangeAt(0)
        const rect = range.getBoundingClientRect()
        const caret = rect.height ? rect : editor.getBoundingClientRect()
        const bounds = canvas.getBoundingClientRect()
        if (!selection.isCollapsed && (caret.width > bounds.width - 32 || caret.height > bounds.height - 16)) return
        const dx = Math.max(0, bounds.left + 16 - caret.right) - Math.max(0, caret.right + 16 - bounds.right)
        const dy = Math.max(0, bounds.top + 8 - caret.top) - Math.max(0, caret.bottom + 8 - bounds.bottom)
        if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return
        const current = getState().camera
        setCamera({ ...current, x: current.x + dx, y: current.y + dy })
      })
    }
    const observer = new ResizeObserver(reveal)
    observer.observe(canvas)
    document.addEventListener('selectionchange', reveal)
    editor.addEventListener('input', reveal)
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
      document.removeEventListener('selectionchange', reveal)
      editor.removeEventListener('input', reveal)
    }
  }, [editingId])

  useLayoutEffect(() => {
    if (!editingId) {
      setPos(null)
      return
    }
    const el = document.querySelector<HTMLElement>(`[data-node-id="${CSS.escape(editingId)}"]`)
    if (!el) return
    const r = el.getBoundingClientRect()
    setPos({
      left: Math.max(12, Math.min(window.innerWidth - 310, r.left)),
      top: Math.max(44, r.top - 40),
    })
  }, [editingId, camera])

  useEffect(() => {
    if (!editingId) return
    const sync = () => {
      const el = document.querySelector<HTMLElement>(`[data-node-id="${CSS.escape(editingId)}"]`)
      if (!el) return
      const r = el.getBoundingClientRect()
      setPos({
        left: Math.max(12, Math.min(window.innerWidth - 310, r.left)),
        top: Math.max(44, r.top - 40),
      })
    }
    window.addEventListener('resize', sync)
    return () => window.removeEventListener('resize', sync)
  }, [editingId])

  if (!editingId || !pos) return null

  return (
    <div
      className="rich-text-bar"
      style={{ '--rich-left': `${pos.left}px`, '--rich-top': `${pos.top}px` } as React.CSSProperties}
      onMouseDown={(e) => e.preventDefault()}
      onPointerDown={(e) => e.stopPropagation()}
      onBlur={(e) => {
        // A dismissed native color picker can leave focus in the toolbar without a change.
        if (e.relatedTarget instanceof Element && e.relatedTarget.closest('.rich-text-bar, .canvas .node-text.is-editing')) return
        const editor = document.querySelector<HTMLElement>('.canvas .node-text.is-editing [contenteditable="true"]')
        if (editor && !e.relatedTarget) editor.focus({ preventScroll: true })
      }}
    >
      <button type="button" title={uiText("Bold (⌘B)")} onClick={() => execFormat('bold')}>
        <b>B</b>
      </button>
      <button type="button" title={uiText("Italic (⌘I)")} onClick={() => execFormat('italic')}>
        <i>I</i>
      </button>
      <button type="button" title={uiText("Underline")} onClick={() => execFormat('underline')}>
        <u>U</u>
      </button>
      <button type="button" title={uiText("Strikethrough")} onClick={() => execFormat('strikeThrough')}>
        <s>S</s>
      </button>
      <span className="rich-sep" />
      <label className="rich-color" title={uiText("Text color")}>
        <span>A</span>
        <input
          type="color"
          defaultValue="#2563eb"
          onChange={(e) => execFormat('foreColor', e.target.value)}
        />
      </label>
      <label className="rich-color" title={uiText("Highlight color")}>
        <span style={{ background: '#fde047', color: '#111', padding: '0 3px', borderRadius: 2 }}>H</span>
        <input
          type="color"
          defaultValue="#fde047"
          onChange={(e) => execFormat('backColor', e.target.value)}
        />
      </label>
      <button type="button" title={uiText("Clear formatting")} onClick={() => execFormat('removeFormat')}>
        {uiText("Tx")}
      </button>
      <button type="button" className="touch-done" aria-label={uiText("Finish editing text")}
        onClick={() => document.querySelector<HTMLElement>('.canvas [contenteditable="true"]')?.blur()}>
        <Icon name="check" size={20} />
      </button>
    </div>
  )
}
