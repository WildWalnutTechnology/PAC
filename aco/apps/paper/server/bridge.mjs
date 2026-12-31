import * as store from './db.mjs'

const clients = new Set()
const pendingShots = new Map()
let lastDataVersion = null
let pollTimer = null

function sendSse(res, event, data) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
}

export function broadcastEvent(event, data) {
  for (const res of clients) {
    try {
      sendSse(res, event, data)
    } catch {
      clients.delete(res)
    }
  }
}

store.onStoreChange((ev) => {
  broadcastEvent(ev.type, ev)
})

function ensureCrossProcessWatch() {
  if (pollTimer) return
  pollTimer = setInterval(() => {
    if (clients.size === 0) return
    try {
      const row = store.db.prepare('PRAGMA data_version').get()
      const ver = row?.data_version ?? null
      if (lastDataVersion !== null && ver !== null && ver !== lastDataVersion) {
        broadcastEvent('store:external', { ts: Date.now(), docs: store.listDocs({ includeTrashed: true }) })
      }
      lastDataVersion = ver
    } catch {
      /* ignore transient sqlite lock */
    }
  }, 1500)
  pollTimer.unref?.()
}

export function addSseClient(res) {
  clients.add(res)
  ensureCrossProcessWatch()
  sendSse(res, 'hello', { ok: true, ts: Date.now() })
  const keepAlive = setInterval(() => {
    if (!clients.has(res)) {
      clearInterval(keepAlive)
      return
    }
    try {
      res.write(': ping\n\n')
    } catch {
      clearInterval(keepAlive)
      clients.delete(res)
    }
  }, 25000)
  keepAlive.unref?.()
  return () => {
    clearInterval(keepAlive)
    clients.delete(res)
  }
}

export function sseClientCount() {
  return clients.size
}

export function requestBrowserScreenshot({ docId, nodeId, pageId, scale = 2, measure = false, previewWidth, includeShaders, sampleContrast, timeoutMs = 2500 }) {
  if (clients.size === 0) return Promise.resolve(null)
  const requestId = `shot_${Math.random().toString(36).slice(2, 10)}`
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pendingShots.delete(requestId)
      resolve(null)
    }, timeoutMs)
    timer.unref?.()
    pendingShots.set(requestId, { resolve, timer })
    broadcastEvent('screenshot:request', { requestId, docId, nodeId, pageId, scale, ...(measure ? { measure } : {}), ...(previewWidth && { previewWidth }), ...(includeShaders && { includeShaders }), ...(sampleContrast && { sampleContrast }) })
  })
}

/** 多个窗口同时在线时只让一个渲染，先认领的先得。 */
export function claimScreenshot(requestId) {
  const entry = pendingShots.get(requestId)
  if (!entry || entry.claimed) return false
  entry.claimed = true
  return true
}

export function resolveScreenshot(requestId, payload) {
  const entry = pendingShots.get(requestId)
  if (!entry) return false
  clearTimeout(entry.timer)
  pendingShots.delete(requestId)
  entry.resolve(payload)
  return true
}

/** 图层画出来的真实位置。没有打开的窗口，或窗口是旧版本时返回 null。 */
export async function requestLayerRects({ docId, nodeId, pageId, previewWidth, includeShaders, sampleContrast, timeoutMs = 15000 }) {
  const reply = await requestBrowserScreenshot({ docId, nodeId, pageId, measure: true, previewWidth, includeShaders, sampleContrast, timeoutMs })
  if (previewWidth && reply?.previewWidth !== previewWidth) return null
  if (sampleContrast && !reply?.sampleContrast) return null
  return reply?.rects && typeof reply.rects === 'object' ? reply.rects : null
}

/** 用户最近一次操作的窗口里选中了什么。 */
let selection = null
export function setSelection({ docId, pageId, nodeIds }) {
  selection = typeof docId === 'string' && docId
    ? { docId, pageId: typeof pageId === 'string' ? pageId : undefined, nodeIds: Array.isArray(nodeIds) ? nodeIds.filter((v) => typeof v === 'string').slice(0, 200) : [], at: Date.now() }
    : null
}
export const getSelection = () => (clients.size ? selection : null)
