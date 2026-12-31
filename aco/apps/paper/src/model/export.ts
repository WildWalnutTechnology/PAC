import { ui as uiText } from '../i18n'
import type { Doc } from './types'
import {
  exportNodeAsCss,
  exportNodeAsHtml,
  exportNodeAsJsx,
  exportNodeAsReactCss,
  exportNodeAsTailwind,
  exportTokens,
  renderNodesToSvg,
} from '../../server/shared/codeExport.mjs'
import { currentPage, getState } from './store'
import { pageArtboards } from './doc'
import { currentDocName } from './docs'
import { inlineAssets, captureShaderSnapshots } from './images'
import { copyText } from './links'
import { topLevelOnly } from '../canvas/hitTest'
import { layoutBoxes } from '../canvas/measure'
import { showToast } from '../ui/Toast'

export type CodeExportFormat = 'jsx' | 'tailwind' | 'html' | 'react-css' | 'css'

function exportIds(explicitIds?: string[]) {
  const { doc, ui } = getState()
  const src = explicitIds?.length ? explicitIds : ui.selection
  return topLevelOnly(doc, src).filter((id) => doc.nodes[id]?.visible)
}

function makeSvg(ids: string[], docOverride?: Doc) {
  const doc = docOverride ?? getState().doc
  if (ids.length === 0) return null
  return renderNodesToSvg(doc, ids, {
    measureMap: layoutBoxes(),
    shaderSnapshots: docOverride ? undefined : captureShaderSnapshots(document.querySelector('.camera') ?? document),
  })
}

export function docThumbnailSvg(doc: Doc): string | null {
  for (const page of doc.pages) {
    if (page.divider) continue
    const ids = page.thumbnailId && doc.nodes[page.thumbnailId]?.visible
      ? [page.thumbnailId]
      : page.artboards.filter((id) => doc.nodes[id]?.visible)
    if (ids.length) return renderNodesToSvg(doc, ids)?.svg ?? null
  }
  return null
}

function filename(extension: string) {
  const { doc, ui } = getState()
  const name = ui.selection.length === 1 ? doc.nodes[ui.selection[0]]?.name : 'selection'
  return `${(name || 'selection').replace(/[\\/:*?"<>|]/g, '-')}.${extension}`
}

function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = name
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function getSelectionCodePreview(format: CodeExportFormat): string {
  const { doc, ui } = getState()
  const ids = topLevelOnly(doc, ui.selection)
  if (ids.length === 0) return ''
  switch (format) {
    case 'tailwind':
      return exportNodeAsTailwind(doc, ids)
    case 'html':
      return exportNodeAsHtml(doc, ids)
    case 'react-css':
      return exportNodeAsReactCss(doc, ids)
    case 'css':
      return exportNodeAsCss(doc, ids)
    default:
      return exportNodeAsJsx(doc, ids)
  }
}

async function copyOrDownload(content: string, label: string, extension: string) {
  const ok = await copyText(content)
  if (!ok) download(new Blob([content], { type: 'text/plain;charset=utf-8' }), filename(extension))
  showToast(ok ? uiText("{0} copied", label) : uiText("Clipboard blocked — downloaded {0} instead", label))
  return ok
}

async function copyCode(format: CodeExportFormat, label: string, extension: string = format) {
  const code = getSelectionCodePreview(format)
  if (!code) {
    showToast(uiText("Select a layer to export"))
    return false
  }
  return copyOrDownload(await inlineAssets(code), label, extension)
}

export const copySelectionAsJsx = () => copyCode('jsx', 'JSX')
export const copySelectionAsTailwind = () => copyCode('tailwind', 'Tailwind', 'jsx')
export const copySelectionAsReactCss = () => copyCode('react-css', 'React CSS', 'js')
export const copySelectionAsHtml = () => copyCode('html', 'HTML')
export const copySelectionAsCss = () => copyCode('css', 'CSS')

export async function exportDocumentTokens(format: 'css' | 'tailwind' | 'json') {
  const tokens = getState().doc.tokens ?? []
  const output = exportTokens(tokens, format)
  await copyOrDownload(output, uiText("{0} tokens", format === 'tailwind' ? 'Tailwind' : format.toUpperCase()), format === 'json' ? 'json' : 'css')
  return output
}

/** A portable copy of this design only, excluding the catalog and server history. */
export async function downloadDocumentJson() {
  const name = currentDocName().replace(/[\\/:*?"<>|\x00-\x1f]/g, '-').slice(0, 120).trim() || 'Untitled'
  download(new Blob([await inlineAssets(JSON.stringify(getState().doc))], { type: 'application/json' }), name + '.json')
}

export async function downloadSelectionSvg() {
  const result = makeSvg(exportIds())
  if (!result) {
    showToast(uiText("Select a layer to export"))
    return false
  }
  download(new Blob([await inlineAssets(result.svg)], { type: 'image/svg+xml;charset=utf-8' }), filename('svg'))
  showToast(uiText("SVG exported"))
  return true
}

export async function copySelectionAsSvg() {
  const result = makeSvg(exportIds())
  if (!result) {
    showToast(uiText("Select a layer to export"))
    return false
  }
  return copyOrDownload(await inlineAssets(result.svg), 'SVG', 'svg')
}

type RasterFormat = 'png' | 'jpg' | 'webp'

function rasterizeSvg(
  svg: string,
  w: number,
  h: number,
  format: RasterFormat,
  quality: number,
  resampling?: 'smooth' | 'pixelated',
): Promise<Blob | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }))
    const image = new Image()
    image.onload = () => {
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.ceil(w))
      canvas.height = Math.max(1, Math.ceil(h))
      const context = canvas.getContext('2d')
      if (!context) {
        URL.revokeObjectURL(url)
        resolve(null)
        return
      }
      if (format === 'jpg') {
        context.fillStyle = '#ffffff'
        context.fillRect(0, 0, canvas.width, canvas.height)
      }
      context.imageSmoothingEnabled = resampling !== 'pixelated'
      context.imageSmoothingQuality = 'high'
      context.drawImage(image, 0, 0, canvas.width, canvas.height)
      canvas.toBlob(
        (blob) => {
          URL.revokeObjectURL(url)
          resolve(blob)
        },
        `image/${format === 'jpg' ? 'jpeg' : format}`,
        format === 'png' ? undefined : quality,
      )
    }
    image.onerror = () => {
      URL.revokeObjectURL(url)
      resolve(null)
    }
    image.src = url
  })
}

interface Raster { blob: Blob; width: number; height: number }

/** 位图统一走画布同源的渲染；浏览器不支持时退回 SVG 渲染。 */
async function rasterizeNodes(ids: string[], scale: number, format: RasterFormat, quality = 1, doc: Doc = getState().doc, resampling?: 'smooth' | 'pixelated'): Promise<Raster | null> {
  if (!ids.length) return null
  try {
    const { renderStill } = await import('./snapshot')
    const still = await renderStill(doc, ids, scale)
    if (!still) return null
    // 画布单边最大 16384 像素，超出时降低倍率。
    const fit = Math.min(scale, 16000 / still.width, 16000 / still.height)
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.ceil(still.width * fit))
    canvas.height = Math.max(1, Math.ceil(still.height * fit))
    const context = canvas.getContext('2d')
    if (!context) throw new Error(uiText("no 2d context"))
    if (format === 'jpg') { context.fillStyle = '#ffffff'; context.fillRect(0, 0, canvas.width, canvas.height) }
    context.imageSmoothingEnabled = resampling !== 'pixelated'
    context.imageSmoothingQuality = 'high'
    context.drawImage(still.image, 0, 0, canvas.width, canvas.height)
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, `image/${format === 'jpg' ? 'jpeg' : format}`, format === 'png' ? undefined : quality))
    if (blob) return { blob, width: canvas.width, height: canvas.height }
  } catch (error) {
    console.warn('[export] falling back to SVG rendering', error)
  }
  const svg = makeSvg(ids, doc === getState().doc ? undefined : doc)
  if (!svg) return null
  const width = Math.max(1, Math.ceil(svg.bounds.width * scale))
  const height = Math.max(1, Math.ceil(svg.bounds.height * scale))
  const blob = await rasterizeSvg(await inlineAssets(svg.svg), width, height, format, quality, resampling)
  return blob && { blob, width, height }
}

async function renderRaster(scale: number, format: RasterFormat, quality = 1, explicitIds?: string[]): Promise<Blob | null> {
  return (await rasterizeNodes(exportIds(explicitIds), scale, format, quality))?.blob ?? null
}

export async function renderScreenshotPngDataUrl(opts: {
  doc?: Doc
  nodeId?: string
  pageId?: string
  scale?: number
}): Promise<{ dataUrl: string; width: number; height: number } | null> {
  const { doc: open, ui } = getState()
  const doc = opts.doc ?? open
  const pageId = opts.pageId ?? (doc.pages.some((p) => p.id === ui.pageId) ? ui.pageId : doc.pages.find((p) => !p.divider)?.id ?? '')
  const ids = opts.nodeId ? [opts.nodeId] : pageArtboards(doc, pageId).filter((id) => doc.nodes[id]?.visible)
  const raster = await rasterizeNodes(ids, opts.scale ?? 2, 'png', 1, doc)
  if (!raster) return null
  const dataUrl = await new Promise<string>((resolve) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.readAsDataURL(raster.blob)
  })
  return { dataUrl, width: raster.width, height: raster.height }
}

export async function downloadSelectionPng(scale = 2) {
  const blob = await renderRaster(scale, 'png')
  if (!blob) {
    showToast(uiText("Select a layer to export"))
    return false
  }
  download(blob, filename('png'))
  showToast(uiText("PNG exported"))
  return true
}

export async function downloadSelectionRaster(scale: number, format: RasterFormat, quality = 0.9) {
  const blob = await renderRaster(scale, format, quality)
  if (!blob) {
    showToast(uiText("Select a layer to export"))
    return false
  }
  download(blob, filename(format === 'jpg' ? 'jpg' : format))
  showToast(uiText("{0} exported", format.toUpperCase()))
  return true
}

function buildPdfFromJpeg(jpeg: Uint8Array, w: number, h: number): Blob {
  const enc = (s: string) => new TextEncoder().encode(s)
  const parts: Uint8Array[] = []
  const offsets: number[] = []
  let len = 0
  const push = (u: Uint8Array) => {
    parts.push(u)
    len += u.length
  }
  push(enc('%PDF-1.4\n'))
  const offsetsOf = (id: number) => {
    offsets[id] = len
    push(enc(`${id} 0 obj\n`))
  }
  const endObj = () => push(enc('\nendobj\n'))
  offsetsOf(1)
  push(enc('<< /Type /Catalog /Pages 2 0 R >>'))
  endObj()
  offsetsOf(2)
  push(enc('<< /Type /Pages /Kids [3 0 R] /Count 1 >>'))
  endObj()
  offsetsOf(3)
  push(enc(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>`))
  endObj()
  offsetsOf(4)
  push(enc(`<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`))
  push(jpeg)
  push(enc('\nendstream\nendobj\n'))
  const contents = enc(`q ${w} 0 0 ${h} 0 0 cm /Im0 Do Q`)
  offsetsOf(5)
  push(enc(`<< /Length ${contents.length} >>\nstream\n`))
  push(contents)
  push(enc('\nendstream\nendobj\n'))
  const xrefPos = len
  push(enc('xref\n0 6\n0000000000 65535 f \n'))
  for (let i = 1; i <= 5; i++) push(enc(`${offsets[i].toString().padStart(10, '0')} 00000 n \n`))
  push(enc(`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF`))
  return new Blob(parts.map((p) => p.buffer as ArrayBuffer), { type: 'application/pdf' })
}

export async function exportNodeEntries(nodeId: string) {
  const node = getState().doc.nodes[nodeId]
  const entries = node?.exportMeta?.entries ?? []
  if (!node || entries.length === 0) {
    showToast(uiText("No export entries"))
    return false
  }
  const base = (node.name || 'export').replace(/[\\/:*?"<>|]/g, '-')
  for (const entry of entries) {
    const suffix = entry.suffix ?? (entry.scale === 1 ? '' : `@${entry.scale}x`)
    const raster = await rasterizeNodes([nodeId], entry.scale, entry.format === 'pdf' ? 'jpg' : entry.format, entry.quality ?? 0.92, undefined, entry.resampling)
    if (!raster) { showToast(uiText("Cannot export this layer")); return false }
    if (entry.format === 'pdf') download(buildPdfFromJpeg(new Uint8Array(await raster.blob.arrayBuffer()), raster.width, raster.height), `${base}${suffix}.pdf`)
    else download(raster.blob, `${base}${suffix}.${entry.format}`)
  }
  showToast(uiText("Exported {0} entries", entries.length))
  return true
}

export async function downloadSelectionPdf(scale = 2) {
  const ids = exportIds()
  if (!ids.length) {
    showToast(uiText("Select a layer to export"))
    return false
  }
  const raster = await rasterizeNodes(ids, scale, 'jpg', 0.92)
  if (!raster) {
    showToast(uiText("PDF export failed"))
    return false
  }
  download(buildPdfFromJpeg(new Uint8Array(await raster.blob.arrayBuffer()), raster.width, raster.height), filename('pdf'))
  showToast(uiText("PDF exported"))
  return true
}

export async function exportCombinedPdf(scale = 2) {
  const { doc } = getState()
  const page = currentPage()
  const boards = page ? pageArtboards(doc, page.id).filter((id) => doc.nodes[id]?.visible) : []
  if (boards.length === 0) {
    showToast(uiText("No artboards on this page"))
    return false
  }
  const pages: { jpeg: Uint8Array; w: number; h: number }[] = []
  for (const id of boards) {
    const raster = await rasterizeNodes([id], scale, 'jpg', 0.92)
    if (raster) pages.push({ jpeg: new Uint8Array(await raster.blob.arrayBuffer()), w: raster.width, h: raster.height })
  }
  if (pages.length === 0) {
    showToast(uiText("PDF export failed"))
    return false
  }
  download(buildMultiPagePdf(pages), filename('pdf'))
  showToast(uiText("Exported {0}-page PDF", pages.length))
  return true
}

function buildMultiPagePdf(pages: { jpeg: Uint8Array; w: number; h: number }[]): Blob {
  const enc = (s: string) => new TextEncoder().encode(s)
  const parts: Uint8Array[] = []
  const offsets: number[] = []
  let len = 0
  const push = (u: Uint8Array) => {
    parts.push(u)
    len += u.length
  }
  push(enc('%PDF-1.4\n'))
  const obj = (id: number) => {
    offsets[id] = len
    push(enc(`${id} 0 obj\n`))
  }
  const endObj = () => push(enc('\nendobj\n'))
  obj(1)
  push(enc('<< /Type /Catalog /Pages 2 0 R >>'))
  endObj()
  obj(2)
  push(enc(`<< /Type /Pages /Kids [${pages.map((_, i) => `${3 + i * 3} 0 R`).join(' ')}] /Count ${pages.length} >>`))
  endObj()
  pages.forEach(({ jpeg, w, h }, i) => {
    const pageId = 3 + i * 3
    const imgId = pageId + 1
    const contentsId = pageId + 2
    obj(pageId)
    push(enc(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << /XObject << /Im${i} ${imgId} 0 R >> >> /Contents ${contentsId} 0 R >>`))
    endObj()
    obj(imgId)
    push(enc(`<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`))
    push(jpeg)
    push(enc('\nendstream\nendobj\n'))
    const contents = enc(`q ${w} 0 0 ${h} 0 0 cm /Im${i} Do Q`)
    obj(contentsId)
    push(enc(`<< /Length ${contents.length} >>\nstream\n`))
    push(contents)
    push(enc('\nendstream\nendobj\n'))
  })
  const count = 3 + pages.length * 3
  const xrefPos = len
  push(enc(`xref\n0 ${count}\n0000000000 65535 f \n`))
  for (let i = 1; i < count; i++) push(enc(`${offsets[i].toString().padStart(10, '0')} 00000 n \n`))
  push(enc(`trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF`))
  return new Blob(parts.map((p) => p.buffer as ArrayBuffer), { type: 'application/pdf' })
}

export async function copySelectionAsPng() {
  const blob = await renderRaster(2, 'png')
  if (!blob) {
    showToast(uiText("Select a layer to copy"))
    return false
  }
  try {
    if (!navigator.clipboard || typeof ClipboardItem === 'undefined') throw new Error('unsupported')
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
    showToast(uiText("PNG copied"))
    return true
  } catch {
    download(blob, filename('png'))
    showToast(uiText("Clipboard blocked — downloaded PNG instead"))
    return false
  }
}

export async function downloadShaderVideo(nodeId: string, seconds = 3) {
  const host = document.querySelector(`.camera [data-node-id="${CSS.escape(nodeId)}"]`)
  const canvas = host?.querySelector<HTMLCanvasElement>('[data-paper-shader] canvas')
  if (!canvas?.captureStream || typeof MediaRecorder === 'undefined') {
    showToast(uiText("Video export needs an animated shader fill"))
    return
  }
  let stream: MediaStream | undefined
  let timeout: number | undefined
  try {
    stream = canvas.captureStream(30)
    const mime = MediaRecorder.isTypeSupported('video/mp4') ? 'video/mp4' : 'video/webm'
    const name = filename(mime === 'video/mp4' ? 'mp4' : 'webm')
    const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 8_000_000 })
    const chunks: Blob[] = []
    rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data) }
    await new Promise<void>((resolve, reject) => {
      rec.onerror = () => reject(new Error(uiText("Recording failed")))
      rec.onstop = () => resolve()
      rec.start(250)
      showToast(uiText("Recording {0}s video…", seconds))
      timeout = window.setTimeout(() => { if (rec.state !== 'inactive') rec.stop() }, seconds * 1000)
    })
    if (!chunks.length) throw new Error(uiText("No frames recorded"))
    download(new Blob(chunks, { type: mime }), name)
    showToast(uiText("Video exported"))
  } catch {
    showToast(uiText("Shader recording failed. Try Export video."))
  } finally {
    window.clearTimeout(timeout)
    stream?.getTracks().forEach(track => track.stop())
  }
}
