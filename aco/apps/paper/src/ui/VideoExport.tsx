import { ui as uiText, uiLocale } from '../i18n'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { autoMotion } from '../../server/shared/motion.mjs'
import { topLevelOnly } from '../canvas/hitTest'
import { currentPage, getState, setUI, useEditor } from '../model/store'
import { renderStill } from '../model/snapshot'
import type { VideoFormat, VideoSettings } from '../model/video'
import { label } from '../phone/controls'
import { Icon } from './Icon'
import { SelectField } from './InspectorFields'
import './video.css'

export function VideoExport() {
  const open = useEditor((s) => s.ui.videoOpen && !s.ui.fileBrowserVisible)
  return open ? <VideoDialog /> : null
}

function source() {
  const { doc, ui } = getState()
  const roots = ui.selection.length ? topLevelOnly(doc, ui.selection) : currentPage()?.artboards ?? []
  const ids = roots.filter((id) => doc.nodes[id]?.visible)
  const animated = (id: string): boolean => {
    const n = doc.nodes[id]
    if (!n?.visible) return false
    return !!n.animations?.length || !!n.fills?.some((f) => f.isVisible !== false && f.type === 'shader' && f.shaderSpeed !== 0)
      || n.children.some(animated) || (!!n.instanceOf && animated(n.instanceOf))
  }
  const name = ids.length === 1 ? doc.nodes[ids[0]].name : currentPage()?.name ?? uiText("Design")
  return { doc, ids, name, animated: ids.some(animated) }
}

const initial: VideoSettings = { format: 'auto', duration: 3, fps: 24, maxSide: 1920 }
const close = () => setUI({ videoOpen: false })

function VideoDialog() {
  const [input] = useState(source)
  const [settings, setSettings] = useState(initial)
  const [auto, setAuto] = useState(!input.animated)
  const [thumb, setThumb] = useState<string>()
  const [result, setResult] = useState<{ url: string; extension: string; width: number; height: number; bytes: number }>()
  const [progress, setProgress] = useState<number>()
  const [error, setError] = useState('')
  const active = useRef<AbortController>()
  const dialog = useRef<HTMLDialogElement>(null)
  const busy = progress !== undefined

  useLayoutEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => { active.current?.abort(); el.close() }
  }, [])
  useEffect(() => {
    let live = true
    if (input.ids.length) void renderStill(input.doc, input.ids, 0.5)
      .then((still) => { if (live) setThumb(still?.image.src) }).catch(() => {})
    return () => { live = false }
  }, [input])
  useEffect(() => () => { if (result) URL.revokeObjectURL(result.url) }, [result])

  const change = (patch: Partial<VideoSettings>) => {
    setResult(undefined)
    setError('')
    setSettings((s) => ({ ...s, ...patch }))
  }
  const cancel = () => {
    active.current?.abort()
    active.current = undefined
    setProgress(undefined)
  }
  const render = async () => {
    if (active.current || !input.ids.length) return
    const controller = active.current = new AbortController()
    const { signal } = controller
    setProgress(0)
    setError('')
    setResult(undefined)
    try {
      const doc = auto ? structuredClone(input.doc) : input.doc
      if (auto) autoMotion(doc.nodes, input.ids, { fillMissing: true })
      const { renderVideo } = await import('../model/video')
      const { blob, width, height, extension } = await renderVideo(doc, input.ids, settings, signal, (i, total) => {
        if (!signal.aborted) setProgress(Math.round(i * 100 / total))
      })
      if (!signal.aborted) setResult({ url: URL.createObjectURL(blob), width, height, extension, bytes: blob.size })
    } catch (reason) {
      if (signal.aborted) return
      const code = reason instanceof Error ? reason.message : ''
      setError(code === 'unsupported' ? label('Video encoding needs a browser with WebCodecs in a secure context.', '请使用支持 WebCodecs 的浏览器，在安全连接中打开。')
        : code === 'codec' ? label('This format is unavailable at this size. Try Auto or 1280 px.', '当前尺寸不支持该格式，试试自动选择或 1280 像素。')
        : code === 'shader' ? label('The shader could not be captured. Check WebGL and the source image.', '无法录制着色器，请检查 WebGL 和原图。')
        : label('Unable to render this selection. Try a smaller size or a single artboard.', '导出失败，请选择更小尺寸或单个画板。'))
    } finally {
      if (active.current === controller) { active.current = undefined; setProgress(undefined) }
    }
  }
  const title = label('Export video', '导出视频')
  const display = result ? `${result.width} × ${result.height} · ${result.extension.toUpperCase()} · ${(result.bytes / 1048576).toFixed(2)} MB` : input.name

  return (
    <dialog ref={dialog} className="video-export" aria-label={title} onKeyDown={(e) => e.stopPropagation()}
      onCancel={(e) => { e.preventDefault(); if (busy) cancel(); else close() }}>
      <header><strong>{title}</strong><button className="icon-button" onClick={close} aria-label={label('Close', '关闭')}><Icon name="close" size={14} /></button></header>
      <div className="video-monitor">
        {result ? <video src={result.url} controls autoPlay muted loop playsInline /> : thumb && <img src={thumb} alt="" />}
        {busy && <div role="status">{label('Rendering', '正在渲染')} {progress}%<progress max="100" value={progress} /></div>}
      </div>
      <p className="video-meta">{display}</p>
      <fieldset className="field-grid" disabled={busy}>
        <SelectField label={label('Format', '格式')} value={settings.format} onChange={(v) => change({ format: v as VideoFormat })}
          options={[[ 'auto', label('Auto', '自动') ], ['mp4', 'MP4'], ['webm', 'WebM']]} />
        <SelectField label={label('Duration', '时长')} value={String(settings.duration)} onChange={(v) => change({ duration: Number(v) })}
          options={[3, 5, 8, 12].map((n) => [String(n), n.toLocaleString(uiLocale, { style: 'unit', unit: 'second', unitDisplay: 'long' })])} />
        <SelectField label={label('Frame rate', '帧率')} value={String(settings.fps)} onChange={(v) => change({ fps: Number(v) })}
          options={[24, 30].map((n) => [String(n), n + ' fps'])} />
        <SelectField label={label('Max side', '最长边')} value={String(settings.maxSide)} onChange={(v) => change({ maxSide: Number(v) })}
          options={[720, 1280, 1920].map((n) => [String(n), n + ' px'])} />
        <label className="clip-row wide"><input type="checkbox" checked={auto} onChange={(e) => { change({}); setAuto(e.target.checked) }} />
          {label('Auto animate untouched layers for this video only', '仅为本视频补充未设置的动效')}</label>
      </fieldset>
      <footer>
        {!input.ids.length ? <p role="alert">{label('Select a visible layer first.', '请先选择可见图层。')}</p> : error && <p role="alert">{error}</p>}
        {busy ? <button className="ghost-button" onClick={cancel}>{label('Cancel rendering', '取消渲染')}</button>
          : result ? <a className="ghost-button accent" download={`${input.name.replace(/[\\/:*?"<>|]/g, '-')}.${result.extension}`} href={result.url}>{label('Download', '下载')} {result.extension.toUpperCase()}</a>
          : <button className="ghost-button accent" disabled={!input.ids.length} onClick={() => void render()}>{label('Render video', '生成视频')}</button>}
      </footer>
    </dialog>
  )
}
