import { ui as uiText } from '../i18n'
import { fillsOf, imageFill } from './fills'
import { loadImage, storeImage } from './images'
import { activeDocumentId, artboardAt, getState, mutateDoc, nodeIsLocked, nodeRect, pageOfNode, select, viewportCenter, withHistory } from './store'
import { insideBorder } from '../../server/shared/autoLayout.mjs'
import { replaceImageSource } from '../../server/shared/shaderFill.mjs'
import { uid } from './sample'
import type { DocNode, ImageGeneration } from './types'

/**
 * 生图走 PAC Router。应用容器没有网络，由 ACO 网关在应用自己的地址下提供 ~pac/images，
 * 费用记在电脑主人的额度上。接口见 shared/pac-contracts/src/appImages.ts。
 */
export interface ImageModel {
  id: string
  ratios: string[]
  prices: Record<string, number>
  defaultResolution: string | null
  usd: number | null
  upTo: boolean
  maxReferences: number
}
export interface ImageCatalog { models: ImageModel[]; defaultModel: string }
export interface ImageRequest { model: string; prompt: string; ratio: string; resolution?: string; references?: string[] }

export class GenerationError extends Error {
  constructor(readonly code: string, readonly accepted = 0) { super(code) }
}

const MESSAGES: Record<string, [string, string]> = {
  svg_unavailable: [uiText("AI drawing is unavailable. You can still paste or open an SVG."), '暂时无法用 AI 生成，仍可粘贴或打开 SVG。'],
  invalid_svg: [uiText("No editable SVG was returned. Check usage before generating again."), '这次没有得到可编辑的 SVG。再次生成前请先查看用量。'],
  unsupported: [uiText("Image generation needs PAC Design opened in PAC, on a cloud computer with the latest ACO."), '生图需要在 PAC 里打开 PAC Design，并把云电脑升级到最新版 ACO。'],
  forbidden: [uiText("Sign in to PAC and open this file from your desktop to generate images."), '请登录 PAC 并从桌面打开这份设计，再使用图片生成。'],
  not_enrolled: [uiText("This computer is not connected to a PAC account."), '这台电脑还没有连接 PAC 账号。'],
  budget_exceeded: [uiText("Not enough PAC Router credit."), 'PAC Router 额度不足，充值后再试。'],
  access_denied: [uiText("This model is not available to your account."), '你的账号不能使用这个模型。'],
  media_disabled: [uiText("Image generation is turned off in Settings."), '设置里关闭了图片生成。'],
  media_unavailable: [uiText("This model is not available right now. Choose another one."), '这个模型暂时不可用，换一个试试。'],
  busy: [uiText("Too many requests. Try again in a moment."), '请求太多，稍等一会儿再试。'],
  too_large: [uiText("That picture is too large."), '图片太大了。'],
  outcome_unknown: [uiText("The request may have gone through. Check your usage before trying again."), '请求可能已经提交。再试之前先看一下用量，避免重复扣费。'],
  missing_job: [uiText("This result has expired."), '这次生成的结果已过期。'],
  invalid_argument: [uiText("The model did not accept this request. Change the prompt or settings."), '模型没有接受这次请求，调整提示词或参数再试。'],
  invalid_reference: [uiText("Could not read the reference picture."), '读不到参考图，请重新选择。'],
  network: [uiText("Could not connect to PAC Router. Check the connection and try again."), '无法连接 PAC Router，请检查网络后再试。'],
  target_changed: [uiText("The file or layer changed before submission."), '提交前文件或图层已更改，请重新选择。'],
  failed: [uiText("The model could not make this picture. Change the prompt and try again."), '没有生成出图片，改一下提示词再试。'],
}
export function generationMessage(code: string, zh: boolean) {
  const [en, cn] = MESSAGES[code] ?? [uiText("Something went wrong. Try again in a moment."), '出了点问题，稍后再试。']
  return zh ? cn : en
}

const endpoint = (path = '') => new URL(`~pac/images${path}`, document.baseURI)

async function call(path = '', init?: RequestInit): Promise<Response> {
  const res = await fetch(endpoint(path), { signal: AbortSignal.timeout(200_000), ...init }).catch(() => {
    throw new GenerationError(init?.method === 'POST' ? 'outcome_unknown' : 'network')
  })
  const type = res.headers.get('content-type') ?? ''
  // 旧版 ACO 会把这个地址转给应用自己，拿回来的是页面或“未知接口”。
  if (!type.includes('json') && !type.startsWith('image/')) throw new GenerationError(res.ok || res.status === 404 ? 'unsupported' : 'network')
  if (!res.ok) {
    const { error } = (await res.json().catch(() => ({}))) as { error?: string }
    throw new GenerationError(!error || error === 'not found' ? 'unsupported' : error)
  }
  return res
}

export async function svgModel() {
  const { svgModel } = await (await call()).json()
  if (typeof svgModel !== 'string' || !svgModel) throw new GenerationError('svg_unavailable')
  return svgModel
}

export async function generateSvg(model: string, prompt: string): Promise<string> {
  const response = await call('', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ kind: 'svg', model, prompt: prompt.trim() }),
  })
  const data = await response.json().catch(() => null)
  if (typeof data?.svg !== 'string' || data.svg.length > 64000) throw new GenerationError('invalid_svg')
  return data.svg
}

let catalog: { at: number; value: Promise<ImageCatalog> } | null = null
export function imageCatalog(): Promise<ImageCatalog> {
  if (!catalog || Date.now() - catalog.at > 5 * 60_000) {
    const value = call().then(async (res) => {
      const data = await res.json() as ImageCatalog
      if (!Array.isArray(data?.models)) throw new GenerationError('unsupported')
      const models = data.models.filter((m) => m.id && m.ratios?.length)
      if (!models.length) throw new GenerationError('media_unavailable')
      return { ...data, models }
    })
    catalog = { at: Date.now(), value }
    value.catch(() => { if (catalog?.value === value) catalog = null })
  }
  return catalog.value
}

export const priceOf = (model: ImageModel, resolution?: string) => (resolution ? model.prices[resolution] : undefined) ?? model.usd

/** 离目标比例最近的可选项。 */
export function closestRatio(ratios: string[], width: number, height: number) {
  const value = (r: string) => { const [w, h] = r.split(':').map(Number); return Math.log(w / h) }
  const want = Math.log(Math.max(1, width) / Math.max(1, height))
  return ratios.reduce((a, b) => (Math.abs(value(b) - want) < Math.abs(value(a) - want) ? b : a), ratios[0] ?? '1:1')
}

/** 参考图缩到够用的大小，透明部分垫白。 */
export async function referenceUrl(source: string | HTMLImageElement): Promise<string> {
  const image = typeof source === 'string' ? await loadImage(source) : source
  const width = image.naturalWidth || image.width || 1024, height = image.naturalHeight || image.height || 1024
  const scale = Math.min(1, 1536 / Math.max(width, height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(width * scale))
  canvas.height = Math.max(1, Math.round(height * scale))
  const g = canvas.getContext('2d')!
  g.fillStyle = '#fff'
  g.fillRect(0, 0, canvas.width, canvas.height)
  g.drawImage(image, 0, 0, canvas.width, canvas.height)
  return canvas.toDataURL('image/jpeg', 0.92)
}

/** 把选中的图层拍成参考图，草图、版式、文字都能当参考。 */
export async function layerReference(id: string): Promise<string | null> {
  const { doc } = getState()
  const node = doc.nodes[id]
  if (!node) return null
  if (node.kind === 'image' && node.imageSrc) return referenceUrl(node.imageSrc)
  const { renderStill } = await import('./snapshot')
  const rect = nodeRect(id) ?? node
  const still = await renderStill(doc, [id], Math.min(2, 1536 / Math.max(rect.width, rect.height, 1)))
  return still && referenceUrl(still.image)
}

const nameOf = (prompt: string) => {
  const line = prompt.trim().replace(/\s+/g, ' ')
  return line.length > 32 ? `${line.slice(0, 31).trimEnd()}…` : line
}

export function imageSource(node: DocNode) {
  return node.kind === 'image' ? node.imageSrc : fillsOf(node).find((f) => f.type === 'image')?.imageSrc
}

interface Destination {
  file: string
  pageId: string
  parentId: string | null
  world: { x: number; y: number }
  target?: { id: string; kind: string; source?: string }
}
type Batch = { destination: Destination; jobs: ImageGeneration[] }

function destination(target?: DocNode): Destination {
  const { camera, ui } = getState()
  const center = viewportCenter()
  const world = { x: (center.x - camera.x) / camera.scale, y: (center.y - camera.y) / camera.scale }
  return {
    file: activeDocumentId(), pageId: ui.pageId, parentId: artboardAt(world), world,
    target: target && { id: target.id, kind: target.kind, source: imageSource(target) },
  }
}

function canFill({ file, pageId, target }: Destination) {
  if (!target || file !== activeDocumentId()) return false
  const { doc } = getState()
  const n = doc.nodes[target.id]
  return !!n && n.kind === target.kind && !n.imageGen?.job && !nodeIsLocked(doc, n.id)
    && pageOfNode(doc, n.id) === pageId && imageSource(n) === target.source
}

// Keep a single in-flight submission per file, even if the panel closes while POST is pending.
const submitting = new Set<string>()
const subscribers = new Set<() => void>()
export const isSubmitting = () => submitting.has(activeDocumentId())
export function subscribeSubmission(fn: () => void) {
  subscribers.add(fn)
  return () => { subscribers.delete(fn) }
}
const notify = () => subscribers.forEach((fn) => fn())
const validJob = (id: unknown): id is string => typeof id === 'string' && /^[a-zA-Z0-9_:-]{1,256}$/.test(id)

/** Only accepted jobs get a layer. Never repeat a POST after a timeout or a partial batch. */
export async function generateImages(request: ImageRequest, options: { count?: number; target?: DocNode } = {}) {
  if (isSubmitting()) return
  const dest = destination(options.target)
  submitting.add(dest.file)
  notify()
  try {
    const count = dest.target ? 1 : Math.min(4, Math.max(1, options.count ?? 1))
    let references = request.references
    if (dest.target?.source) {
      const own = await referenceUrl(dest.target.source).catch(() => { throw new GenerationError('invalid_reference') })
      references = [own, ...(references ?? [])]
    }
    if (activeDocumentId() !== dest.file || (dest.target && !canFill(dest))) throw new GenerationError('target_changed')
    const body = JSON.stringify({ ...request, references })
    const sent = await Promise.allSettled(Array.from({ length: count }, async () => {
      const res = await call('', { method: 'POST', headers: { 'content-type': 'application/json' }, body })
      const data = await res.json().catch(() => null)
      if (!validJob(data?.id)) throw new GenerationError('outcome_unknown')
      return data.id as string
    }))
    const { references: _, ...saved } = request
    const jobs = sent.flatMap((r) => r.status === 'fulfilled' ? [{ ...saved, job: r.value }] : [])
    if (jobs.length) {
      const batch = { destination: dest, jobs }
      if (dest.file === activeDocumentId()) place(batch)
      else deferBatch(batch)
    }
    const errors = sent.flatMap((r) => r.status === 'rejected' ? [r.reason instanceof GenerationError ? r.reason.code : 'outcome_unknown'] : [])
    if (errors.length) throw new GenerationError(errors.includes('outcome_unknown') ? 'outcome_unknown' : errors[0], jobs.length)
  } finally {
    submitting.delete(dest.file)
    notify()
  }
}

// Opening a different file while the gateway accepts the request must not redirect its result.
// The tab can be refreshed before returning. Never store photos or reference data in the queue.
const deferred = new Map<string, Batch>()
const keyOf = (file: string) => `openpaper:deferred-images:${document.baseURI.split(/[?#]/)[0]}:${file}`
function deferBatch(batch: Batch) {
  const { file } = batch.destination
  deferred.set(file, batch)
  if (batch.destination.target?.source?.startsWith('data:')) return
  try { sessionStorage.setItem(keyOf(file), JSON.stringify(batch)) } catch { /* memory fallback */ }
}

export function resumeImages() {
  const file = activeDocumentId()
  let batch = deferred.get(file)
  deferred.delete(file)
  try {
    const key = keyOf(file)
    const raw = sessionStorage.getItem(key)
    sessionStorage.removeItem(key)
    if (!batch && raw) batch = JSON.parse(raw) as Batch
  } catch { /* storage disabled */ }
  if (batch?.destination?.file === file && batch.jobs?.length && batch.jobs.every((g) => validJob(g.job))) place(batch)
}

function place({ destination: dest, jobs: list }: Batch) {
  const state = getState()
  if (dest.target && canFill(dest)) {
    const id = dest.target.id
    withHistory((doc) => { doc.nodes[id].imageGen = list[0] })
    return
  }
  // A removed/locked target should not discard a paid result or replace a newly chosen image.
  const page = state.doc.pages.find((p) => p.id === dest.pageId) ?? state.doc.pages[0]
  const frame = dest.parentId && state.doc.nodes[dest.parentId]
  const parentId = frame && frame.kind === 'frame' && frame.visible && !frame.locked && page.artboards.includes(frame.id) ? frame.id : null
  const parent = parentId ? insideBorder(state.doc.nodes[parentId], nodeRect(parentId)!) : null
  const [rw, rh] = list[0].ratio.split(':').map(Number)
  const gap = 24
  const room = { w: ((parent?.width ?? 1100) - 32 - gap * (list.length - 1)) / list.length, h: (parent?.height ?? 640) - 32 }
  const scale = Math.max(0.5, Math.min(Math.min(512, room.w) / rw, Math.min(512, room.h) / rh))
  const width = Math.max(1, Math.round(rw * scale)), height = Math.max(1, Math.round(rh * scale))
  const total = width * list.length + gap * (list.length - 1)
  const anchor = (v: number, size: number, max?: number) => max === undefined ? v - size / 2 : Math.max(0, Math.min(max - size, v - size / 2))
  const left = anchor(dest.world.x - (parent?.x ?? 0), total, parent?.width)
  const top = anchor(dest.world.y - (parent?.y ?? 0), height, parent?.height)
  const ids = list.map(() => uid('ima_'))
  withHistory((doc) => {
    const host = parentId ? doc.nodes[parentId] : null
    const children = host?.children ?? doc.pages.find((p) => p.id === page.id)!.artboards
    list.forEach((gen, i) => {
      doc.nodes[ids[i]] = {
        id: ids[i], kind: 'image', name: nameOf(gen.prompt), parentId, children: [],
        x: Math.round(left + i * (width + gap)), y: Math.round(top),
        width, height, visible: true, clip: true, imageFit: 'cover', imageGen: gen,
        ...(host?.layout || host?.grid ? { absoluteInFlex: true } : {}),
      }
      children.push(ids[i])
    })
  })
  if (state.ui.pageId === page.id && !state.ui.fileBrowserVisible) select(ids)
}

/* ---- 跟进任务 ---- */

const running = new Map<string, Promise<string>>()
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function follow(job: string): Promise<string> {
  if (!validJob(job)) throw new GenerationError('missing_job')
  let lost = 0
  const expires = Date.now() + 2 * 60 * 60_000
  for (let n = 0; Date.now() < expires; n += 1) {
    try {
      const { id, status, error } = (await (await call(`/${job}`)).json()) as { id: string; status: string; error?: string }
      if (id !== job) throw new GenerationError('missing_job')
      if (status === 'failed') throw new GenerationError(error ?? 'failed')
      if (status === 'completed') {
        const blob = await (await call(`/${job}/file`)).blob()
        if (!blob.type.startsWith('image/')) throw new GenerationError('failed')
        return (await storeImage(blob)).src
      }
      if (status !== 'pending') throw new GenerationError('failed')
      lost = 0
    } catch (error) {
      const code = error instanceof GenerationError ? error.code : 'network'
      // 断网或服务重启时继续等，结果在服务端保留两小时。
      if (!['network', 'unavailable', 'busy', 'unsupported', 'app_starting', 'pending'].includes(code) || (lost += 1) > 60) throw new GenerationError(code)
    }
    await wait(n < 10 ? 2000 : 4000)
  }
  throw new GenerationError('missing_job')
}

function finish(job: string, patch: (node: DocNode) => void) {
  const waiting = Object.values(getState().doc.nodes).filter((n) => n.imageGen?.job === job).map((n) => n.id)
  // 结果不单独进撤销栈：撤销一次就回到生成之前。
  if (waiting.length) mutateDoc((doc) => { for (const id of waiting) patch(doc.nodes[id]) })
}

/** 当前设计里还在生成的任务。重开页面、撤销重做后都会接着跟进。 */
export function followJobs(jobs: string[]) {
  for (const job of jobs) {
    if (running.has(job)) continue
    const result = follow(job).finally(() => running.delete(job))
    running.set(job, result)
    result.then(
      (src) => finish(job, (node) => {
        const { job: _, error: __, ...gen } = node.imageGen!
        node.imageGen = gen
        if (node.kind === 'image') { replaceImageSource(node, src); node.imageFit ??= 'cover'; return }
        const fills = [...fillsOf(node)]
        const top = fills.findIndex((f) => f.type === 'image')
        const fill = imageFill(src, fills[top]?.imageFit ?? 'cover')
        if (top >= 0) fills[top] = { ...fills[top], ...fill, raw: undefined }
        else fills.unshift(fill)
        node.fills = fills
      }),
      (error: unknown) => finish(job, (node) => {
        const { job: _, ...gen } = node.imageGen!
        node.imageGen = { ...gen, error: error instanceof GenerationError ? error.code : 'failed' }
      }),
    )
  }
}
