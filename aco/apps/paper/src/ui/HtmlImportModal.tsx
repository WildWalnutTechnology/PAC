import { ui as uiText } from '../i18n'
import { chinese, SheetHeading } from '../phone/controls'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { activeDocumentId, createFile, getState, importHtmlSnippet, nodeIsLocked, toggleHtmlImportModal, useEditor } from '../model/store'
import { htmlDocument, parseHtmlToDocNodes } from '../model/htmlImport'
import { loadImage, storeImage } from '../model/images'
import { linkedImages, matchImageFiles } from '../../server/shared/htmlAssets.mjs'
import { Icon } from './Icon'

import { STUDIES, studyHtml } from '../../server/shared/studies.mjs'
import { StudyPreview } from './StudyPreview'

const SAMPLE_SNIPPET = `<main data-name="Afterimage" style="width:392px;height:500px;display:flex;flex-direction:column;gap:14px;background:#1a1c1d;color:#f5f0e5;padding:24px;box-sizing:border-box">
  <div style="display:flex;justify-content:space-between;font:12px Geist Mono">
    <div>LIGHT STUDIES</div><div>NO. 04</div>
  </div>
  <x-shader type="Warp" colors="#10152e #b5d9fb #e6c99a #ff7035" speed="0.45" style="height:308px;width:100%"></x-shader>
  <div style="font-size:60px;line-height:1;font-family:Instrument Serif;letter-spacing:-1.5px">Afterimage</div>
  <div style="font-size:14px">An exhibition of moving light</div>
</main>`

export function HtmlImportModal({ phone = false }: { phone?: boolean }) {
  const open = useEditor((s) => s.ui.htmlImportOpen)
  const pastedHtml = useEditor((s) => s.ui.pastedHtml)
  const [html, setHtml] = useState(SAMPLE_SNIPPET)
  return open ? <HtmlImportSession phone={phone} draft={pastedHtml ?? html} remember={pastedHtml ? undefined : setHtml} /> : null
}

const pictureTypes = '.png,.jpg,.jpeg,.gif,.webp,.svg,.avif,.bmp,.ico'

function usePictures(files: ReadonlyMap<string, File>) {
  const [ready, setReady] = useState<{
    files: ReadonlyMap<string, File>
    urls: Map<string, string>
    imageSizes: Map<string, { width: number; height: number }>
  }>()
  useLayoutEffect(() => {
    let current = true
    const urls = new Map<string, string>()
    const imageSizes = new Map<string, { width: number; height: number }>()
    // Inspect only matched, explicitly picked files. Decode sequentially so a
    // large folder never creates a full set of bitmaps at once.
    void (async () => {
      for (const [key, file] of files) {
        if (file.size > 30 * 1024 * 1024) continue
        const url = URL.createObjectURL(file)
        urls.set(key, url)
        const image = await loadImage(url).catch(() => null)
        if (!current) return
        if (image?.naturalWidth && image.naturalHeight) {
          imageSizes.set(key, { width: image.naturalWidth, height: image.naturalHeight })
        } else {
          URL.revokeObjectURL(url)
          urls.delete(key)
        }
      }
      if (current) setReady({ files, urls, imageSizes })
    })()
    return () => {
      current = false
      urls.forEach((url) => URL.revokeObjectURL(url))
    }
  }, [files])
  return ready?.files === files ? ready : undefined
}

function HtmlImportSession({ phone, draft, remember }: { phone: boolean; draft: string; remember?: (html: string) => void }) {
  const dashboard = useEditor((s) => s.ui.fileBrowserVisible)
  const [html, setDraft] = useState(draft)
  function setHtml(value: string) {
    setDraft(value)
    remember?.(value)
  }
  const zh = chinese()
  const [motion, animate] = useState(true)
  const [insertIntoSelection, setTarget] = useState(() => !!getState().ui.pastedHtml)
  const [pictures, setPictures] = useState(() => new Map<string, File>())
  const ready = usePictures(pictures)
  const imageSizes = ready?.imageSizes
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const images = useRef<HTMLInputElement>(null)
  const individual = useRef<string | null>(null)
  const mounted = useRef(false)
  useLayoutEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  const selected = useEditor((s) => {
    const node = s.ui.selection.length === 1 ? s.doc.nodes[s.ui.selection[0]] : null
    return node?.kind === 'frame' && !nodeIsLocked(s.doc, node.id) ? node : null
  })
  const preview = useMemo(() => {
    try {
      const parsed = parseHtmlToDocNodes(html, { imageSizes })
      const paths = linkedImages(parsed.nodes, ready?.urls ?? new Map())
      return parsed.rootIds.length ? { ...parsed, paths, doc: htmlDocument(parsed, false) } : null
    } catch {
      return null
    }
  }, [html, ready, imageSizes])
  const title = zh ? '导入 HTML' : uiText("Import HTML")
  const previewCount = preview ? Object.keys(preview.nodes).length : 0
  const paths = preview?.paths ?? []
  const missing = paths.filter((key) => !pictures.has(key))
  const invalid = ready && paths.find((key) => pictures.has(key) && !imageSizes?.has(key))
  const warning = invalid ? uiText("Choose a valid image up to 30 MB for {0}.", invalid) : error

  function replaceHtml(value: string, links = new Map<string, File>()) {
    setError('')
    setPictures(links)
    setTarget(false)
    setHtml(value)
  }

  async function read(files: File[]) {
    if (!files.length || busy) return
    const source = files.filter((f) => /\.(?:html?|txt)$/i.test(f.name))
    if (source.length !== 1) {
      setError(zh ? '选择一个 HTML 文件，可同时选择配套图片。' : uiText("Select one HTML file, optionally with its images."))
      return
    }
    setBusy(true)
    try {
      const text = await source[0].text()
      const refs = linkedImages(parseHtmlToDocNodes(text).nodes)
      if (mounted.current) replaceHtml(text, matchImageFiles(refs, files))
    } catch {
      if (mounted.current) setError(zh ? '无法读取 HTML 文件。' : uiText("Could not read the HTML file."))
    } finally {
      if (mounted.current) setBusy(false)
    }
  }

  function choose(key: string | null) {
    individual.current = key
    if (!images.current) return
    images.current.multiple = !key
    images.current.click()
  }

  function attach(files: File[]) {
    if (!files.length || busy) return
    const key = individual.current
    const links = key ? new Map([[key, files[0]]]) : matchImageFiles(paths, files)
    setError(links.size ? '' : zh ? '文件未匹配或有重名。展开列表为每个路径选择图片。' : uiText("No unique match. Expand the list to choose an image for each path."))
    if (links.size) setPictures(new Map([...pictures, ...links]))
  }

  async function insert() {
    if (!preview || busy || !ready || invalid) return
    const owner = activeDocumentId()
    const page = getState().ui.pageId
    const parentId = !dashboard && insertIntoSelection && selected ? selected.id : null
    const current = () => mounted.current && getState().ui.htmlImportOpen && activeDocumentId() === owner &&
      getState().ui.fileBrowserVisible === dashboard && (dashboard || getState().ui.pageId === page)
    setBusy(true)
    setError('')
    let loading = ''
    try {
      const assets = new Map<string, string>()
      for (const key of paths) {
        const file = pictures.get(key)
        if (!file) continue
        loading = file.name
        if (!current()) return
        assets.set(key, (await storeImage(file)).src)
        if (!current()) return
      }
      loading = ''
      if (dashboard) {
        const parsed = parseHtmlToDocNodes(html, { imageSizes }, assets)
        createFile(parsed.title || parsed.nodes[parsed.rootIds[0]].name || uiText("Imported HTML"), htmlDocument(parsed, motion))
      } else if (!importHtmlSnippet(html, { parentId, motion, assets, imageSizes }).length) return
      toggleHtmlImportModal(false)
    } catch {
      if (current()) setError(loading
        ? uiText("Choose a valid image up to 30 MB for {0}.", loading)
        : zh ? '导入失败，请检查源文件。' : uiText("Import failed. Check the source file."))
    } finally {
      if (mounted.current) setBusy(false)
    }
  }

  return (
    <div className="hotkeys-overlay" onClick={() => toggleHtmlImportModal(false)}>
      <div className={phone ? 'pd-sheet pd-operation html-import' : 'html-modal html-import'} onClick={(e) => e.stopPropagation()}
        role="dialog" aria-modal aria-label={title}>
        {phone ? <SheetHeading title={title} close={() => toggleHtmlImportModal(false)} /> : <header className="hotkeys-head">
          <span>{uiText("Import HTML / CSS as Layers")}</span>
          <button className="hotkeys-close" onClick={() => toggleHtmlImportModal(false)} aria-label={uiText("Close")}>
            <Icon name="close" size={14} />
          </button>
        </header>}
        <div className="html-modal-body" aria-busy={busy} ref={(el) => { if (el) el.inert = busy }}>
          <div className="study-options">
            <button className="ghost-button" onClick={() => replaceHtml(SAMPLE_SNIPPET)}>{uiText("Light and shadow")}</button>
            {STUDIES.map((s) => <button key={s.id} className="ghost-button" onClick={() => {
              replaceHtml(studyHtml(s.id))
            }}>{(zh ? s.zh : s.name).split(' · ')[0]}</button>)}
          </div>
          <div className="study-workspace">
          <textarea
            className="html-textarea mono"
            value={html}
            onChange={(e) => { setError(''); setHtml(e.target.value) }}
            aria-label={zh ? 'HTML 源码' : uiText("HTML source")}
            placeholder={zh ? '粘贴 HTML、CSS、SVG 或 x-shader…' : uiText("Paste HTML, CSS <style>, <svg>, or <x-shader> markup…")}
            spellCheck={false}
          />
            <div className="study-pane">{preview ? <StudyPreview doc={preview.doc} /> : <span>{zh ? '输入有效的 HTML' : uiText("Enter valid HTML")}</span>}</div>
          </div>
          {!!paths.length && <div className="linked-images">
            <details>
              <summary>{zh ? '配套图片' : uiText("Linked images")} {paths.length - missing.length} / {paths.length}</summary>
              <div className="linked-paths">
                {paths.map((key) => <div className="linked-path" key={key}>
                  <button onClick={() => choose(key)} title={key}>
                    {ready?.urls.has(key) && <img src={ready.urls.get(key)} alt="" />}
                    <span>{key}</span>
                    <span>{pictures.get(key)?.name ?? (zh ? '选择图片' : uiText("Choose image"))}</span>
                  </button>
                  {pictures.has(key) && <button aria-label={uiText("Remove {0}", key)} onClick={() => {
                    const next = new Map(pictures)
                    next.delete(key)
                    setPictures(next)
                    setError('')
                  }}><Icon name="close" size={13} /></button>}
                </div>)}
              </div>
            </details>
            <button className="ghost-button" onClick={() => choose(null)}>{zh ? '添加配套图片' : uiText("Add linked images")}</button>
            <input ref={images} type="file" hidden accept={pictureTypes} onChange={(e) => {
              attach(Array.from(e.target.files ?? []))
              e.target.value = ''
            }} />
          </div>}
          {warning && <div className="html-preview-meta" role="alert">{warning}</div>}
          <div className="study-options">
            <label className="clip-row"><input type="checkbox" checked={motion} onChange={(e) => animate(e.target.checked)} />
              {zh ? '自动补充动效' : uiText("Add automatic motion")}
            </label>
            {!dashboard && selected && <label className="clip-row">
              <input type="checkbox" checked={insertIntoSelection} onChange={(e) => setTarget(e.target.checked)} />
              {zh ? '插入所选画板' : uiText("Insert in selected frame")}
            </label>}
          </div>
          {preview?.warnings?.map((message) => <div key={message} className="html-preview-meta">{message}</div>)}
          <div className="html-modal-foot">
            <span className="html-preview-meta">{zh ? `识别出 ${previewCount} 个可编辑图层` : uiText("Detected {0} editable layer(s)", previewCount)}</span>
            <button className="ghost-button" onClick={() => input.current?.click()}
              title={zh ? '可同时选择一个 HTML 文件与配套图片' : uiText("Select one HTML file together with its images")}>
              <Icon name="import" size={12} /> {zh ? '载入 HTML 文件' : uiText("Load .html file")}
            </button>
            <input ref={input} type="file" multiple hidden accept={'.html,.htm,.txt,' + pictureTypes} onChange={(e) => {
              void read(Array.from(e.target.files ?? []))
              e.target.value = ''
            }} />
            <button
              className="ghost-button accent"
              disabled={previewCount === 0 || busy || !ready || !!invalid}
              onClick={insert}
            >
              {busy || !ready ? (zh ? '正在处理…' : uiText("Working…")) : missing.length
                ? (zh ? '忽略缺图并插入' : uiText("Insert without missing images"))
                : (zh ? '插入画布' : uiText("Insert onto canvas"))}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
