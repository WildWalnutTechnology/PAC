import { ui as uiText } from '../i18n'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { reviewDesign, type ReviewReport } from '../../server/shared/review.mjs'
import { previewDocument } from '../../server/shared/transform.mjs'
import { withoutMotion } from '../canvas/measure'
import { NodeHostContext, viewOnlyHost } from '../canvas/nodeHost'
import { NodeView } from '../canvas/NodeView'
import { copyArtboardAtWidth, focusNode, setUI, useEditor } from '../model/store'
import { measureLayers, readLayerRects } from '../model/snapshot'
import type { Doc } from '../model/types'
import { label } from '../phone/controls'
import { Icon } from './Icon'
import './review.css'

const replay = { ...viewOnlyHost, replay: true }
const still = { ...viewOnlyHost, still: true }
const close = () => setUI({ reviewOpen: false })

const advice: Record<string, string> = {
  'layout-overflow': '内容超出自动布局容器。检查换行、填充宽度或适应内容高度。',
  'text-cut-off': '文字被裁切。加宽文字框或让父容器适应内容高度。',
  'text-off-frame': '文字超出画板。检查边距、换行和画板高度。',
  'text-overflow': '文字超出父容器。检查尺寸和对齐方式。',
  'squeezed-text': '文字列过窄，尝试增加可用宽度。',
  'text-overlap': '这段文字和其他文字重叠。请检查行高和间距。',
  'low-contrast': '文字和背景对比度偏低，请调整颜色。',
  'tiny-text': '文字偏小，请按实际阅读尺寸检查。',
  'flat-hierarchy': '字号差异较小，尝试突出标题。',
  'font-not-bundled': '该字体未随应用打包，其他设备可能使用替代字体。',
  'too-many-fonts': '字体种类较多，尝试统一主副字体。',
  'almost-aligned': '图层间有轻微偏差，请检查对齐。',
  'unused-space': '内容集中在顶部，请检查下方留白。',
  'no-motion': '当前没有动效，可以在动效面板添加入场效果。',
  'empty-image': '图片还没有内容，请检查生成进度或更换素材。',
  'broken-image': '图片加载失败，请更换素材。',
  'remote-image': '外链图片可能失效，建议上传本地素材。',
  'placeholder-copy': '存在占位文字，请换成正式文案。',
}

export function DesignReview() {
  const open = useEditor((s) => s.ui.reviewOpen && !s.ui.fileBrowserVisible)
  return open ? <ReviewDialog /> : null
}

function ReviewDialog() {
  const doc = useEditor((s) => s.doc)
  const page = useEditor((s) => s.doc.pages.find((p) => p.id === s.ui.pageId))
  const selected = useEditor((s) => s.ui.selection[0])
  const boards = page?.artboards.filter((id) => doc.nodes[id]?.kind === 'frame' && doc.nodes[id].visible) ?? []
  const [id, choose] = useState(() => {
    let node = doc.nodes[selected]
    while (node?.parentId) node = doc.nodes[node.parentId]
    return node?.id
  })
  const board = boards.includes(id) ? id : boards[0]
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return (
    <dialog ref={ref} className="review-dialog" aria-label={label('Responsive preview', '响应式预览')}
      onCancel={close} onKeyDown={(e) => e.stopPropagation()} onPointerDown={(e) => { if (e.target === e.currentTarget) close() }}>
      <div className="review-shell">
        <header className="review-head">
          <strong>{label('Responsive preview', '响应式预览')}</strong>
          {board && <select aria-label={label('Preview artboard', '预览画板')} value={board} onChange={(e) => choose(e.target.value)}>
            {boards.map((key) => <option key={key} value={key}>{doc.nodes[key].name}</option>)}
          </select>}
          <button className="icon-button" aria-label={label('Close preview', '关闭预览')} onClick={close}><Icon name="close" size={18} /></button>
        </header>
        {board ? <ReviewArtboard key={board} doc={doc} id={board} /> :
          <div className="review-empty">{label('Create a frame on this page to preview it.', '先在当前页面新建一个画板。')}</div>}
      </div>
    </dialog>
  )
}

function WidthSlider({ width, original, onWidth }: {
  width?: number
  original: number
  onWidth: (width?: number) => void
}) {
  const start = useRef<{ pointer: number; width?: number; max: number } | null>(null)
  const min = 100
  const value = Math.max(min, Math.min(7680, Math.round(width ?? original)))
  const max = start.current?.max ?? Math.max(1920, value)
  const position = (px: number) => `${(px - min) * 100 / (max - min)}%`
  const apply = (px: number) => onWidth(Math.max(min, Math.min(max, Math.round(px))))
  const slide = (event: React.PointerEvent<HTMLDivElement>) => {
    if (start.current?.pointer !== event.pointerId) return
    const track = event.currentTarget.getBoundingClientRect()
    apply(min + (event.clientX - track.left) / track.width * (max - min))
  }
  const cancel = () => {
    if (start.current) onWidth(start.current.width)
    start.current = null
  }
  return (
    <div className="review-slider" role="slider" tabIndex={0}
      aria-label={label('Adjust preview width', '拖动调整预览宽度')}
      aria-valuemin={min} aria-valuemax={max} aria-valuenow={value} aria-valuetext={value + ' px'}
      title={label('Drag to resize · Double-click to reset', '拖动调整宽度 · 双击还原')}
      onPointerDown={e => {
        if (e.button !== 0 || start.current) return
        e.preventDefault()
        e.currentTarget.focus({ preventScroll: true })
        e.currentTarget.setPointerCapture(e.pointerId)
        start.current = { pointer: e.pointerId, width, max }
        slide(e)
      }}
      onPointerMove={slide}
      onPointerCancel={e => {
        if (start.current?.pointer === e.pointerId) cancel()
      }}
      onPointerUp={e => {
        if (start.current?.pointer === e.pointerId) start.current = null
      }}
      onLostPointerCapture={e => {
        if (start.current?.pointer === e.pointerId) cancel()
      }}
      onDoubleClick={() => onWidth()}
      onKeyDown={e => {
        const step = e.shiftKey ? 10 : 1
        const shortcuts: Record<string, number> = {
          ArrowLeft: value - step, ArrowRight: value + step, ArrowDown: value - step, ArrowUp: value + step,
          PageDown: value - 100, PageUp: value + 100, Home: min, End: max,
        }
        if (e.key === 'Escape' && start.current) {
          e.preventDefault()
          cancel()
        } else if (Object.hasOwn(shortcuts, e.key)) {
          e.preventDefault()
          apply(shortcuts[e.key])
        }
      }}>
      <span className="review-track">
        <span className="review-progress" style={{ width: position(value) }} />
        {[390, 768, 1440].map(px => <i key={px} style={{ left: position(px) }} />)}
        <span className="review-thumb" style={{ left: position(value) }} />
      </span>
    </div>
  )
}

function ReviewArtboard({ doc, id }: { doc: Doc; id: string }) {
  const firstWidth = useEditor(s => s.ui.reviewWidth)
  const breakpoints = doc.tokens?.filter(t => t.type === 'breakpoint' && Number.isInteger(Number(t.value)) && Number(t.value) >= 100 && Number(t.value) <= 7680) ?? []
  const [width, change] = useState(firstWidth)
  const [draft, edit] = useState(firstWidth ? String(firstWidth) : '')
  const [playing, play] = useState(false)
  const [zoom, full] = useState(false)
  const [view, resize] = useState(0)
  const [bounds, measure] = useState({ width: doc.nodes[id].width, height: doc.nodes[id].height })
  const [geometry, report] = useState<ReviewReport>()
  const [sample, sampled] = useState<{ source: Doc; pending?: boolean; result?: ReviewReport; error?: boolean }>()
  const request = useRef(0)
  const viewport = useRef<HTMLDivElement>(null)
  const stage = useRef<HTMLDivElement>(null)
  const preview = useMemo(() => previewDocument(doc, id, width), [doc, id, width])
  const current = sample?.source === preview ? sample : undefined
  const review = current?.result ?? geometry
  useEffect(() => {
    sampled(undefined)
    return () => { request.current++ }
  }, [preview])
  const checkContrast = async () => {
    const ticket = ++request.current
    sampled({ source: preview, pending: true })
    try {
      const rects = await measureLayers(preview, [id], false, true)
      if (!rects) throw new Error(uiText("Nothing to measure"))
      if (request.current === ticket) sampled({ source: preview, result: reviewDesign(preview.nodes, id, rects, preview.tokens, uiText) })
    } catch {
      if (request.current === ticket) sampled({ source: preview, error: true })
    }
  }
  const top = useMemo(() => ({ ...preview.nodes[id], x: 0, y: 0 }), [preview, id])
  const ratio = zoom || !view ? 1 : Math.min(1, Math.max(1, view - 40) / Math.max(1, bounds.width))
  const setWidth = (w?: number, keepScroll = false) => {
    change(w)
    edit(w ? String(w) : '')
    if (!keepScroll) viewport.current?.scrollTo(0, 0)
  }

  useLayoutEffect(() => {
    const box = viewport.current!
    const observer = new ResizeObserver(() => resize(box.clientWidth))
    observer.observe(box)
    return () => observer.disconnect()
  }, [])

  // Measure the actual preview. No changes are sent to the document or the undo stack.
  useEffect(() => {
    const el = stage.current!
    let pending = 0
    const update = () => {
      cancelAnimationFrame(pending)
      pending = requestAnimationFrame(() => {
        const rects = withoutMotion(el, () => readLayerRects(preview, el, ratio))
        const frame = rects[id]
        if (!frame) return
        measure({ width: frame.width, height: frame.height })
        report(reviewDesign(preview.nodes, id, rects, preview.tokens, uiText))
      })
    }
    const observer = new ResizeObserver(update)
    if (el.firstElementChild) observer.observe(el.firstElementChild)
    document.fonts.addEventListener('loadingdone', update)
    el.addEventListener('load', update, true)
    el.addEventListener('error', update, true)
    update()
    return () => {
      cancelAnimationFrame(pending)
      observer.disconnect()
      document.fonts.removeEventListener('loadingdone', update)
      el.removeEventListener('load', update, true)
      el.removeEventListener('error', update, true)
    }
  }, [id, preview, ratio, playing])

  const suggestions = review?.issues.filter((i) => i.level !== 'error').length ?? 0
  const errors = review?.issues.filter((i) => i.level === 'error').length ?? 0
  return (
    <>
      <div className="review-controls">
        <div className="toggle-group">
          {[undefined, 390, 768, 1440].map((value) => (
            <button key={value ?? 'original'} aria-pressed={width === value} onClick={() => setWidth(value)}
              onPointerUp={e => {
                // A tap immediately after a drag can arrive without a synthetic click.
                if (e.pointerType === 'touch' && e.isPrimary && document.elementFromPoint(e.clientX, e.clientY) === e.currentTarget) setWidth(value)
              }}>
              {value ?? label('Original', '原始')}
            </button>
          ))}
        </div>
        {!!breakpoints.length && (
          <select aria-label={label('Breakpoint', '断点')} value={breakpoints.find(t => Number(t.value) === width)?.id ?? ''}
            onChange={e => setWidth(Number(breakpoints.find(t => t.id === e.target.value)?.value) || undefined)}>
            <option value="">{label('Breakpoint', '断点')}</option>
            {breakpoints.map(t => <option value={t.id} key={t.id}>{t.name} · {t.value}</option>)}
          </select>
        )}
        <form onSubmit={(e) => { e.preventDefault(); if (e.currentTarget.checkValidity()) setWidth(Number(draft)) }}>
          <label className="chip-field">
            <input className="chip-input" type="number" min={100} max={7680} step={1} required
              aria-label={label('Preview width', '预览宽度')} placeholder={String(Math.round(bounds.width))}
              value={draft} onChange={(e) => edit(e.target.value)} />
            <span className="chip-label">px</span>
          </label>
          <button className="ghost-button" disabled={!draft}>{label('Set width', '设置宽度')}</button>
        </form>
        <WidthSlider width={width} original={bounds.width} onWidth={w => setWidth(w, true)} />
        <button className="ghost-button" aria-pressed={playing} onClick={() => play(!playing)}>
          {playing ? label('Stop motion', '停止动效') : label('Play motion', '播放动效')}
        </button>
        <button className="ghost-button" aria-pressed={zoom} onClick={() => full(!zoom)}>{zoom ? label('Fit', '适应') : '100%'}</button>
      </div>
      <div className="review-body">
        <div className="review-viewport" ref={viewport}>
          <div className="review-paper" style={{ width: bounds.width * ratio, height: bounds.height * ratio }}>
            <div ref={stage} className="review-stage" style={{ transform: `scale(${ratio})`, width: top.width }}>
              <NodeHostContext.Provider value={playing ? replay : still}>
                <NodeView key={playing ? 'replay' : 'still'} node={top} doc={preview} readOnly isArtboard />
              </NodeHostContext.Provider>
            </div>
          </div>
        </div>
        <aside className="review-list" aria-label={label('Design review', '设计检查')}>
          <div className="review-summary">
            <strong>{Math.round(bounds.width)} × {Math.round(bounds.height)} px</strong>
            <span>{Math.round(ratio * 100)}%</span>
          </div>
          {review && <>
            <div className="review-meta">{uiText('Layers: {0} · Auto layouts: {1} · Animated: {2}', review.stats.layers, review.stats.autoLayout, review.stats.moving)}</div>
            <strong role="status">{uiText('Errors: {0} · Suggestions: {1}', errors, suggestions)}</strong>
            {!!review.stats.texts && <div className="review-contrast" aria-live="polite">
              <button className="ghost-button" disabled={current?.pending} onClick={checkContrast}>
                {current?.pending ? label('Measuring…', '测量中…') : label('Measure text contrast', '测量文字对比度')}
              </button>
              {current?.error && <p>{label('Could not render the frame. Check images and try again.', '画板渲染失败。请检查图片后重试。')}</p>}
              {current?.result && (review.contrast?.length ? <details>
                <summary>{uiText('Measured {0} of {1} text layers', review.contrast.length, review.stats.texts)}</summary>
                <p>{label('Estimated from the still frame using the 10th percentile under solid-colour text. Select a layer to locate it.', '对静止画面中的纯色文字采样，取对比度的第 10 百分位。点击可定位图层。')}</p>
                {review.contrast.map((entry, i) => (
                  <button key={i} className="contrast-row" onClick={() => { close(); focusNode(entry.nodeId) }}>
                    <span title={entry.name}>{entry.name}</span>
                    <span>{entry.ratio.toFixed(2)}:1 · {label('goal', '目标')} {entry.required}:1</span>
                  </button>
                ))}
              </details> : <p>{label('No solid text over an opaque background could be measured.', '没有可测量的纯色文字。请检查背景是否透明。')}</p>)}
            </div>}
            {review.issues.map((issue, i) => (
              <button className="review-issue" data-rule={issue.rule} data-level={issue.level} key={i}
                onClick={() => { close(); focusNode(issue.nodeId) }}>
                <strong>{issue.name}</strong>
                <span>{label(issue.message, advice[issue.rule] ?? issue.message)}</span>
              </button>
            ))}
            {!!review.more && <div className="review-meta">{uiText('More issues: {0}', review.more)}</div>}
          </>}
        </aside>
      </div>
      <footer className="review-foot">
        <span>{label('Preview only. Select an issue to locate its layer.', '预览不修改原稿。点击问题可定位图层。')}</span>
        <button className="ghost-button accent" disabled={!width || top.locked} onClick={() => {
          if (width) { copyArtboardAtWidth(id, width); close() }
        }}>{label('Create resized copy', '创建尺寸副本')}</button>
      </footer>
    </>
  )
}
