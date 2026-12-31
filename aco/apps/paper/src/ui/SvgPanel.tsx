import { ui as uiText } from '../i18n'
import { useEffect, useMemo, useRef, useState } from 'react'
import { inspectSvg } from '../../server/shared/svgDesign.mjs'
import { GenerationError, generateSvg, generationMessage, svgModel } from '../model/generation'
import { copyText } from '../model/links'
import { activeDocumentId, insertSvg, setUI, useEditor } from '../model/store'
import { chinese, label } from '../phone/controls'
import { Icon } from './Icon'
import { showToast } from './Toast'

type Motif = 'Bloom' | 'Orbit' | 'Wave'

function motif(kind: Motif, ink: string, count: number) {
  const parts = Array.from({ length: count }, (_, i) => {
    const t = i / count
    const angle = Math.round(t * 3600) / 10
    const opacity = (0.36 + t * 0.64).toFixed(2)
    if (kind === 'Bloom') return `  <path fill="${ink}" opacity="${opacity}" transform="rotate(${angle} 160 160)" d="M160 130 C82 52 159 0 184 54 Q208 101 160 130Z"/>`
    if (kind === 'Orbit') return `  <ellipse cx="160" cy="160" rx="140" ry="54" transform="rotate(${angle / 2} 160 160)" stroke="${ink}" stroke-width="2.5" opacity="${opacity}" fill="none"/>`
    return `  <path stroke="${ink}" stroke-width="4" stroke-linecap="round" opacity="${opacity}" fill="none" d="M20 ${Math.round(72 + 116 * t)} C116 ${Math.round(268 - 300 * t)} 184 ${Math.round(64 + 296 * t)} 300 ${Math.round(104 + 136 * t)}"/>`
  })
  return ['<svg xmlns="http://www.w3.org/2000/svg" width="320" height="320" viewBox="0 0 320 320">', ...parts, '</svg>'].join('\n')
}

function sourceOf(src?: string) {
  if (!src?.startsWith('data:image/svg+xml')) return ''
  const i = src.indexOf(',')
  try {
    const text = src.slice(i + 1)
    return src.slice(0, i).includes(';base64')
      ? new TextDecoder().decode(Uint8Array.from(atob(text), (c) => c.charCodeAt(0)))
      : decodeURIComponent(text)
  } catch { return '' }
}

const close = () => setUI({ svgPanel: null })

// Keep a pending preview attached to its file when the dialog is dismissed.
function useDrawing(open: boolean) {
  const [prompt, setPrompt] = useState('')
  const [model, setModel] = useState('')
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ code: string; design: ReturnType<typeof inspectSvg> }>()
  const sending = useRef(false)
  useEffect(() => {
    if (!open || model) return
    let ignore = false
    setError('')
    svgModel().then((id) => { if (!ignore) setModel(id) }, (e: unknown) => {
      if (!ignore) setError(e instanceof GenerationError && e.code !== 'unsupported' ? e.code : 'svg_unavailable')
    })
    return () => { ignore = true }
  }, [open, model, attempt])

  const generate = async () => {
    if (!model || sending.current || prompt.trim().length < 2) return
    sending.current = true
    setBusy(true)
    setError('')
    try {
      const code = await generateSvg(model, prompt)
      setResult({ code, design: inspectSvg(code, undefined, true) })
    } catch (e) {
      const reason = e instanceof GenerationError ? e.code : 'invalid_svg'
      if (reason === 'svg_unavailable') setModel('')
      setError(reason)
    } finally {
      sending.current = false
      setBusy(false)
    }
  }
  return { model, prompt, setPrompt, generate, busy, error, result, retry: () => setAttempt((v) => v + 1) }
}

export function SvgPanel({ phone }: { phone: boolean }) {
  const file = useEditor(activeDocumentId)
  return <FilePanel key={file} phone={phone} />
}

function FilePanel({ phone }: { phone: boolean }) {
  const panel = useEditor((s) => s.ui.svgPanel)
  const drawing = useDrawing(!!panel && !panel.target)
  return panel ? <Editor key={panel.target} target={panel.target} phone={phone} drawing={drawing} /> : null
}

function Editor({ target, phone, drawing }: { target?: string; phone: boolean; drawing: ReturnType<typeof useDrawing> }) {
  const current = useEditor((s) => target ? s.doc.nodes[target] : undefined)
  const [kind, setKind] = useState<Motif | 'AI' | null>(target ? null : 'AI')
  const [ink, setInk] = useState('#6752e8')
  const [count, setCount] = useState(12)
  const [source, setSource] = useState(() => sourceOf(current?.imageSrc))
  const [editable, setEditable] = useState(!target)
  const [motion, setMotion] = useState<boolean>()
  const [message, setMessage] = useState('')
  const input = useRef<HTMLTextAreaElement>(null)
  const ai = kind === 'AI'
  const code = kind === 'AI' ? drawing.result?.code ?? '' : kind ? motif(kind, ink, count) : source
  const { design, error } = useMemo(() => {
    if (ai) return { design: drawing.result?.design, error: drawing.error ? generationMessage(drawing.error, chinese()) : '' }
    if (!code.trim()) return {}
    try { return { design: inspectSvg(code, current) } }
    catch (e) {
      return { error: e instanceof Error && e.message === 'external_svg'
        ? label('Use a self-contained SVG without scripts or external links.', '请使用不含脚本或外部链接的独立 SVG。')
        : label('Check the SVG markup and viewBox.', '请检查 SVG 源码和 viewBox。') }
    }
  }, [ai, code, current, drawing.result, drawing.error])
  const load = (value: string) => { setKind(null); setSource(value); setMessage('') }
  const read = async () => {
    try { load(await navigator.clipboard.readText()) }
    catch {
      load(source)
      setMessage(label('Paste directly into the source field.', '请直接粘贴到源码框。'))
      requestAnimationFrame(() => input.current?.focus())
    }
  }
  const insert = () => {
    if (!design || (ai && drawing.busy)) return
    const id = insertSvg(design, { editable, motion: motion ?? !ai, target, name: ai ? 'SVG' : kind ?? 'SVG', fitSource: ai ? code : undefined })
    if (id) close()
  }
  useEffect(() => {
    const last = document.activeElement
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); close() }
    }
    window.addEventListener('keydown', key)
    if (!phone) input.current?.focus()
    return () => {
      window.removeEventListener('keydown', key)
      if (last instanceof HTMLElement) last.focus({ preventScroll: true })
    }
  }, [phone])

  const title = target ? label('Edit SVG', '编辑 SVG') : label('Generate SVG with AI', 'AI 生成 SVG')
  const layers = design?.layers.length ?? 0
  return (
    <div className="hotkeys-overlay" onClick={close}>
      <div className="html-modal svg-panel" data-phone={phone || undefined} role="dialog" aria-modal aria-label={title}
        onClick={(e) => e.stopPropagation()} onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing && (e.ctrlKey || e.metaKey)) { e.preventDefault(); insert() }
        }}>
        <header className="hotkeys-head">
          <span>{title}</span>
          <button className="hotkeys-close" aria-label={label('Close', '关闭')} onClick={close}><Icon name="close" size={14} /></button>
        </header>
        <div className="html-modal-body">
          <div className="svg-tools">
            <div className="toggle-group">
              {!target && <button aria-pressed={ai} onClick={() => { setKind('AI'); setMessage('') }}>{label('AI', 'AI 生成')}</button>}
              {(['Bloom', 'Orbit', 'Wave'] as const).map((item, i) => (
                <button key={item} aria-pressed={kind === item} onClick={() => { setKind(item); setMessage('') }}>
                  {label(item, ['花瓣', '轨道', '波纹'][i])}
                </button>
              ))}
              <button aria-pressed={!kind} onClick={() => load(ai ? code || source : source || code)}>{label('Source', '源码')}</button>
            </div>
            {kind && !ai && <div className="svg-parameters">
              <input type="color" aria-label={label('Ink color', '图形颜色')} value={ink} onChange={(e) => setInk(e.target.value)} />
              <input type="range" aria-label={label('Repetitions', '重复数量')} min={4} max={32} value={count} onChange={(e) => setCount(+e.target.value)} />
              <output>{count}</output>
            </div>}
          </div>
          <div className="svg-workspace">
            <div className="svg-preview">
              {ai && !design && <div className="svg-empty" role="status">
                <Icon name="wand" size={24} />{drawing.busy ? label('Drawing…', '正在绘制…') : label('SVG preview', 'SVG 预览')}
              </div>}
              {design && <img src={design.src} alt={label('SVG preview', 'SVG 预览')} />}
              {design && <span>{Math.round(design.width)} × {Math.round(design.height)}</span>}
            </div>
            {ai ? <div className="svg-prompt">
              <label htmlFor="svg-prompt">{label('Describe your SVG', '描述想画的图形')}</label>
              <textarea id="svg-prompt" ref={input} className="html-textarea" maxLength={1200}
                placeholder={label('A blue origami bird with a separate shape for each fold', '一只蓝色折纸小鸟，每块折面用不同深浅的蓝色')}
                value={drawing.prompt} readOnly={drawing.busy} onChange={(e) => drawing.setPrompt(e.target.value)} />
              {drawing.model && <small>{uiText("PAC Router ·")} {drawing.model} · {label('Billed by usage', '按用量计费')}</small>}
              {!drawing.model && drawing.error
                ? <button className="ghost-button" onClick={drawing.retry}>{label('Reload model', '重新加载模型')}</button>
                : <button className={design ? 'ghost-button' : 'ghost-button accent'} disabled={drawing.busy || !drawing.model || drawing.prompt.trim().length < 2}
                    onClick={() => { setMessage(''); void drawing.generate() }}>
                    <Icon name="wand" size={14} />
                    {drawing.busy ? label('Generating…', '生成中…') : !drawing.model ? label('Loading model…', '正在加载模型…')
                      : design ? label('Generate again', '重新生成') : label('Generate preview', '生成预览')}
                  </button>}
            </div> : <textarea ref={input} className="html-textarea mono" aria-label={label('SVG source', 'SVG 源码')}
              value={code} spellCheck={false} onChange={(e) => load(e.target.value)} />}
          </div>
          <div className="svg-tools">
            <button className="ghost-button" onClick={() => void read()}>{label('Paste SVG', '粘贴 SVG')}</button>
            <label className="ghost-button">{label('Open file', '打开文件')}
              <input type="file" accept="image/svg+xml,.svg" hidden onChange={async (e) => {
                const file = e.target.files?.[0]
                e.target.value = ''
                if (!file) return
                if (file.size > 2_000_000) { setMessage(label('Choose an SVG under 2 MB.', '请选择小于 2 MB 的 SVG。')); return }
                try { load(await file.text()) } catch { setMessage(label('File not readable', '文件无法读取')) }
              }} />
            </label>
            <button className="ghost-button" disabled={!design} onClick={async () => {
              if (await copyText(code)) showToast(label('SVG copied', 'SVG 已复制'))
              else {
                load(code)
                requestAnimationFrame(() => input.current?.select())
                setMessage(label('Copy the selected source manually.', '请手动复制选中的源码。'))
              }
            }}>{label('Copy source', '复制源码')}</button>
          </div>
          {(message || error) && <div role="alert" className="svg-message">{message || error}</div>}
          {design && (layers ? <label className="clip-row">
            <input type="checkbox" checked={editable} onChange={(e) => setEditable(e.target.checked)} />
            {uiText('Split into editable layers ({0})', layers)}
          </label> : <span className="html-preview-meta">
            {label('Kept as one SVG to preserve its effects. You can edit the source later.', '保留完整 SVG 效果，之后可继续编辑源码。')}
          </span>)}
        </div>
        <div className="html-modal-foot">
          {!target && <label className="clip-row"><input type="checkbox" checked={motion ?? !ai} onChange={(e) => setMotion(e.target.checked)} />{label('Animate on entry', '入场动效')}</label>}
          <button className="ghost-button" onClick={close}>{label('Cancel', '取消')}</button>
          <button className="ghost-button accent" disabled={!design || (ai && drawing.busy)} onClick={insert}>
            {target ? label('Apply', '应用') : label('Insert SVG', '插入 SVG')}
          </button>
        </div>
      </div>
    </div>
  )
}
