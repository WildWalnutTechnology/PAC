import { ui as uiText } from '../i18n'
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { closestRatio, followJobs, generateImages, GenerationError, generationMessage, imageCatalog, imageSource, isSubmitting, layerReference, priceOf, referenceUrl, resumeImages, subscribeSubmission } from '../model/generation'
import type { ImageCatalog } from '../model/generation'
import { activeDocumentId, getState, nodeIsLocked, nodeRect, toggleImagePanel, useEditor } from '../model/store'
import type { Doc, DocNode } from '../model/types'
import { chinese, label } from '../phone/controls'
import { Icon } from './Icon'
import { SelectField } from './InspectorFields'

const FILLABLE = ['image', 'frame', 'rect', 'ellipse']
const NAMES: Record<string, string> = { gemini: 'Gemini', nano: 'Nano', banana: 'Banana', seedream: 'Seedream', qwen: 'Qwen', wan: 'Wan', gpt: 'GPT', muse: 'Muse' }
/** gemini-nano-banana-3 → Gemini Nano Banana 3 */
const modelName = (id: string) => id.split('-').map((word) => NAMES[word] ?? word.replace(/^(?=[a-z])./, (c) => c.toUpperCase())).join(' ')
const money = (usd: number) => `$${usd >= 0.1 ? usd.toFixed(2) : usd.toFixed(3).replace(/0$/, '')}`
const SAVED = 'openpaper:image-panel'
const saved = (): { model?: string; ratio?: string; count?: number } => {
  try { return JSON.parse(localStorage.getItem(SAVED) ?? '{}') } catch { return {} }
}

interface Reference { src: string; name: string }

export function ImagePanel({ phone = false }: { phone?: boolean }) {
  const file = useEditor(activeDocumentId)
  return <FilePanel key={file} phone={phone} />
}

function FilePanel({ phone }: { phone: boolean }) {
  const mode = useEditor((s) => s.ui.imagePanel)
  // 关掉再打开，提示词和参考图都还在。
  const [prompt, setPrompt] = useState('')
  const [references, setReferences] = useState<Reference[]>([])
  return mode ? <Panel {...{ mode, phone, prompt, setPrompt, references, setReferences }} /> : null
}

function Panel({ mode, phone, prompt, setPrompt, references, setReferences }: {
  mode: 'new' | 'edit'
  phone: boolean
  prompt: string
  setPrompt: (value: string) => void
  references: Reference[]
  setReferences: React.Dispatch<React.SetStateAction<Reference[]>>
}) {
  const zh = chinese()
  const node = useEditor((s) => (s.ui.selection.length === 1 ? s.doc.nodes[s.ui.selection[0]] : undefined))
  const picked = useEditor((s) => s.ui.selection)
  const [catalog, setCatalog] = useState<ImageCatalog>()
  const [error, setError] = useState('')
  const [partial, setPartial] = useState('')
  const [attempt, setAttempt] = useState(0)
  const busy = useSyncExternalStore(subscribeSubmission, isSubmitting)
  const [form, setForm] = useState(saved)
  const [resolution, setResolution] = useState('')
  const input = useRef<HTMLTextAreaElement>(null)
  const locked = useEditor((s) => !!node && nodeIsLocked(s.doc, node.id))
  const canAim = !!node && !locked && FILLABLE.includes(node.kind)
  const target = mode === 'edit' && canAim ? node : undefined
  // 改图时原图自动当参考；空的图片框和形状只是要填满。
  const original = target && imageSource(target)
  const previous = node?.imageGen

  useEffect(() => {
    let canceled = false
    setError('')
    imageCatalog().then((data) => { if (!canceled) setCatalog(data) }, (e: unknown) => {
      if (!canceled) setError(e instanceof GenerationError ? e.code : 'network')
    })
    if (!phone) input.current?.focus()
    return () => { canceled = true }
  }, [phone, attempt])

  const model = catalog?.models.find((m) => m.id === form.model) ?? catalog?.models.find((m) => m.id === catalog.defaultModel) ?? catalog?.models[0]
  const bounds = target && (nodeRect(target.id) ?? target)
  const ratio = !model ? '1:1' : bounds ? closestRatio(model.ratios, bounds.width, bounds.height) : model.ratios.includes(form.ratio ?? '') ? form.ratio! : model.ratios[0]
  const sizes = Object.keys(model?.prices ?? {})
  const size = sizes.includes(resolution) ? resolution : model?.defaultResolution ?? undefined
  const count = target ? 1 : Math.min(4, Math.max(1, form.count ?? 1))
  const price = model ? priceOf(model, size) : undefined
  const room = (model?.maxReferences ?? 0) - (original ? 1 : 0)
  const used = references.slice(0, Math.max(0, room))
  const running = useEditor((s) => (target ? !!s.doc.nodes[target.id]?.imageGen?.job : false))
  const blocked = !model || prompt.trim().length < 2 || busy || running || (!!original && !model.maxReferences)
    || (mode === 'edit' && !target)

  const set = (next: typeof form) => {
    const value = { ...form, ...next }
    setForm(value)
    try { localStorage.setItem(SAVED, JSON.stringify(value)) } catch { /* 只是记住上次的选择 */ }
  }
  const add = async (items: Promise<Reference | null>[]) => {
    const ready = (await Promise.allSettled(items)).flatMap((r) => (r.status === 'fulfilled' && r.value ? [r.value] : []))
    if (ready.length < items.length) setError('invalid_reference')
    setReferences((list) => [...new Map([...list, ...ready].map((r) => [r.src, r])).values()].slice(0, Math.max(room, list.length)))
  }
  const addFiles = (files: Iterable<File>) => void add([...files].filter((f) => f.type.startsWith('image/')).map(async (file) => {
    const url = URL.createObjectURL(file)
    try { return { src: await referenceUrl(url), name: file.name } } finally { URL.revokeObjectURL(url) }
  }))
  const addSelection = () => void add(picked.map(async (id) => {
    const src = await layerReference(id)
    return src ? { src, name: getState().doc.nodes[id]?.name ?? '' } : null
  }))
  const upload = () => {
    const file = document.createElement('input')
    file.type = 'file'
    file.accept = 'image/*'
    file.multiple = true
    file.onchange = () => file.files && addFiles(file.files)
    file.click()
  }

  const submit = async () => {
    if (blocked || !model) return
    const file = activeDocumentId()
    setError('')
    setPartial('')
    try {
      await generateImages({
        model: model.id, prompt: prompt.trim(), ratio,
        ...(size && size !== model.defaultResolution ? { resolution: size } : {}),
        ...(used.length ? { references: used.map((r) => r.src) } : {}),
      }, { count, target })
      if (phone && activeDocumentId() === file) toggleImagePanel(false)
    } catch (e) {
      if (e instanceof GenerationError && e.accepted) {
        setPartial(uiText('{0} of {1} submitted.', e.accepted, count) + ' ')
        set({ count: count - e.accepted })
      }
      setError(e instanceof GenerationError ? e.code : 'network')
    }
  }

  const title = original ? label('Edit image', '修改图片') : target ? label('Fill layer', '填充图层') : label('Create image', '生成图片')
  return (
    <section className="image-panel" data-phone={phone || undefined} role="dialog" aria-label={title}
      onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Escape') toggleImagePanel(false) }}
      onPaste={(e) => { if (e.clipboardData.files.length) { e.preventDefault(); addFiles(e.clipboardData.files) } e.stopPropagation() }}
      onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); e.stopPropagation() } }}
      onDrop={(e) => { if (e.dataTransfer.files.length) { e.preventDefault(); e.stopPropagation(); addFiles(e.dataTransfer.files) } }}>
      <header>
        <span>{title}</span>
        <button className="icon-button" aria-label={label('Close', '关闭')} onClick={() => toggleImagePanel(false)}><Icon name="close" size={14} /></button>
      </header>
      {(canAim || mode === 'edit') && (
        <div className="toggle-group">
          <button data-active={!target} onClick={() => toggleImagePanel('new')}>{label('New image', '新图片')}</button>
          <button data-active={!!target} disabled={!canAim} onClick={() => toggleImagePanel('edit')}>
            {node && imageSource(node) ? label('Edit selected', '修改选中') : label('Fill selected', '填充选中')}
          </button>
        </div>
      )}
      {mode === 'edit' && !target && <p>{label('Select an unlocked image, shape or frame.', '请选中一个未锁定的图片、形状或容器。')}</p>}
      {target && model && <div className="image-target">
        {original && <img src={original} alt={label('Original image', '原图')} />}
        <span>{target.name}</span><b>{ratio}</b>
      </div>}
      {target && previous?.error && !error && <p role="alert">{generationMessage(previous.error, zh)}</p>}
      {previous?.prompt && previous.prompt !== prompt && (
        <button className="inspector-action" onClick={() => {
          setPrompt(previous.prompt)
          set({ model: previous.model, ratio: previous.ratio })
          setResolution(previous.resolution ?? '')
          input.current?.focus()
        }}>{label('Use previous prompt', '使用上次提示词')}</button>
      )}
      <textarea ref={input} value={prompt} maxLength={4000} rows={4} aria-label={label('Prompt', '提示词')}
        placeholder={original ? label('What should change?', '想改成什么样？') : label('Describe the image', '描述你想要的画面')}
        onChange={(e) => setPrompt(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) void submit() }} />
      {room > 0 && (
        <div className="image-refs">
          {used.map((r) => (
            <button key={r.src} className="image-ref" aria-label={`${label('Remove reference', '移除参考图')} ${r.name}`} data-tooltip={label('Remove', '移除')}
              onClick={() => setReferences((list) => list.filter((o) => o !== r))}>
              <img src={r.src} alt="" /><Icon name="close" size={10} />
            </button>
          ))}
          {used.length < room && <>
            <button className="inspector-action" onClick={upload}><Icon name="plus" size={12} />{label('Reference', '参考图')}</button>
            {picked.length > 0 && !target && (
              <button className="inspector-action" onClick={addSelection}><Icon name="cursor" size={12} />{label('Use selection', '用选中图层')}</button>
            )}
          </>}
        </div>
      )}
      {model && (
        <div className="field-grid">
          <SelectField wide label={label('Model', '模型')} value={model.id} onChange={(id) => set({ model: id })}
            options={catalog!.models.map((m) => [m.id, `${modelName(m.id)}${m.usd ? ` · ${m.upTo ? '≤ ' : ''}${money(m.usd)}` : ''}`])} />
          {!target && <SelectField label={label('Ratio', '比例')} value={ratio} onChange={(r) => set({ ratio: r })} options={model.ratios.map((r) => [r, r])} />}
          {sizes.length > 1 && size && <SelectField label={label('Size', '尺寸')} value={size} onChange={setResolution} options={sizes.map((s) => [s, s])} />}
          {!target && <SelectField label={label('Count', '数量')} value={String(count)} onChange={(n) => set({ count: Number(n) })} options={['1', '2', '3', '4'].map((n) => [n, n])} />}
        </div>
      )}
      {error && <p role="alert">{partial}{generationMessage(error, zh)}</p>}
      {error && !catalog && <button className="inspector-action" onClick={() => setAttempt((n) => n + 1)}>{label('Reload models', '重新加载模型')}</button>}
      {!!original && model && !model.maxReferences && <p>{label('This model cannot edit pictures. Choose another one.', '这个模型不能改图，换一个试试。')}</p>}
      <button className="image-submit" disabled={blocked} onClick={() => void submit()}>
        {busy ? label('Starting…', '正在提交…') : running ? label('Generating…', '生成中…') : original ? label('Apply', '修改') : label('Generate', '生成')}
        {!busy && !running && price ? <span>{model!.upTo ? '≤ ' : ''}{money(price * count)}</span> : null}
      </button>
    </section>
  )
}

const jobsIn = new WeakMap<Doc['nodes'], string>()
const jobsOf = (nodes: Record<string, DocNode>) => {
  let jobs = jobsIn.get(nodes)
  if (jobs === undefined) jobsIn.set(nodes, jobs = [...new Set(Object.values(nodes).flatMap((n) => n.imageGen?.job ?? []))].join())
  return jobs
}

/** 跟进画布上还在生成的图片，刷新页面后也会接着等。 */
export function ImageJobs() {
  const file = useEditor(activeDocumentId)
  const key = useEditor((s) => jobsOf(s.doc.nodes))
  const jobs = useMemo(() => (key ? key.split(',') : []), [key])
  useEffect(() => resumeImages(), [file])
  useEffect(() => followJobs(jobs), [file, jobs])
  return null
}
