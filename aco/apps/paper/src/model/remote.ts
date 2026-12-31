import { ui as uiText } from '../i18n'
import type { Doc } from './types'

/** HTTP + SSE client for the local OpenPaper server (server/index.mjs -> SQLite). */

export interface RemoteMeta {
  id: string
  name: string
  folderId?: string
  trashed: boolean
  updatedAt: number
  rev: number
}

export interface RemoteDoc extends RemoteMeta {
  doc: Doc
}

export interface HistoryEntry {
  rev: number
  savedAt: number
}

export class RevisionConflict extends Error {}

// A file-list refresh can still be following up on an SSE event during
// navigation. Stop its reads when the page leaves, never the pending writes.
let reads = new AbortController()
if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', () => reads.abort())
  window.addEventListener('pageshow', () => {
    if (reads.signal.aborted) reads = new AbortController()
  })
}

async function request<T>(path: string, init: RequestInit & { timeout?: number } = {}): Promise<T> {
  const { timeout, ...rest } = init
  const reading = !rest.method || rest.method === 'GET'
  if (reading) reads.signal.throwIfAborted()
  const deadline = AbortSignal.timeout(timeout ?? 2500)
  const res = await fetch(new URL(path.slice(1), document.baseURI), {
    ...(reading && { cache: 'no-store' as const }),
    ...rest,
    // WebKit rejects ordinary fetches between navigation start and pagehide.
    // Reads have no upload bytes and the pagehide signal still cancels them.
    keepalive: reading || rest.keepalive,
    signal: reading && AbortSignal.any ? AbortSignal.any([reads.signal, deadline]) : deadline,
    headers: rest.body ? { 'content-type': 'application/json', ...(rest.headers ?? {}) } : rest.headers,
  })
  if (res.status === 412) throw new RevisionConflict(path)
  if (!res.ok) throw new Error(`${res.status} ${path}`)
  return (await res.json()) as T
}

export async function remoteListDocs(): Promise<RemoteMeta[]> {
  const data = await request<{ docs: RemoteMeta[] }>('/api/docs?trashed=1')
  if (!Array.isArray(data.docs) || data.docs.some(d => !d?.id || !Number.isFinite(d.rev))) throw new Error(uiText("Incomplete file list"))
  return data.docs
}

export async function remoteGetDoc(id: string): Promise<RemoteDoc> {
  return request<RemoteDoc>(`/api/docs/${encodeURIComponent(id)}`, { timeout: 8000 })
}

export async function remoteRev(id: string): Promise<{ rev: number; updatedAt: number }> {
  return request<{ rev: number; updatedAt: number }>(`/api/docs/${encodeURIComponent(id)}/rev`, { timeout: 1800 })
}

// A navigation may start during a normal autosave. Share the browser's 64 KiB
// keepalive limit across pending saves, leaving room for the selection report.
const SAVE_BUDGET = 60 * 1024
let reservedBytes = 0

export async function remotePutDoc(
  id: string,
  body: { name?: string; folderId?: string | null; trashed?: boolean; doc: Doc },
  expectedRevision: number,
): Promise<RemoteMeta> {
  const json = JSON.stringify(body)
  const available = SAVE_BUDGET - reservedBytes
  const size = json.length <= available ? new TextEncoder().encode(json).byteLength : Infinity
  const reserve = size <= available ? size : 0
  reservedBytes += reserve
  try {
    return await request<RemoteMeta>(`/api/docs/${encodeURIComponent(id)}`, {
      method: 'PUT',
      headers: expectedRevision ? { 'If-Match': `"${expectedRevision}"` } : { 'If-None-Match': '*' },
      body: json,
      keepalive: reserve > 0,
      timeout: 15000,
    })
  } finally {
    reservedBytes -= reserve
  }
}

export async function remoteDeleteDoc(id: string): Promise<void> {
  await request<{ ok: boolean }>(`/api/docs/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export async function remoteListHistory(id: string, limit = 30): Promise<HistoryEntry[]> {
  const data = await request<{ history: HistoryEntry[] }>(`/api/docs/${encodeURIComponent(id)}/history?limit=${limit}`)
  return data.history ?? []
}

export async function remoteGetHistoryDoc(id: string, rev: number): Promise<{ rev: number; doc: Doc }> {
  return request<{ rev: number; doc: Doc }>(`/api/docs/${encodeURIComponent(id)}/history/${rev}`, { timeout: 8000 })
}

export async function remoteListFolders(): Promise<{ id: string; name: string }[]> {
  const data = await request<{ folders: { id: string; name: string }[] }>('/api/folders')
  return data.folders ?? []
}

export async function remoteUpsertFolder(folder: { id: string; name: string }): Promise<void> {
  await request('/api/folders', { method: 'POST', body: JSON.stringify(folder) })
}

export async function remoteDeleteFolder(id: string): Promise<void> {
  await request(`/api/folders/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

/** True when this window should render the screenshot; other open windows stand down. */
export async function remoteClaimScreenshot(requestId: string): Promise<boolean> {
  return (await request<{ ok: boolean }>(`/api/screenshots/${encodeURIComponent(requestId)}/claim`, { method: 'POST' })).ok
}

export async function remotePostScreenshot(
  requestId: string,
  payload: { ok: boolean; previewWidth?: number; sampleContrast?: boolean; rects?: Record<string, unknown>; dataUrl?: string; width?: number; height?: number; error?: string },
): Promise<void> {
  await request(`/api/screenshots/${encodeURIComponent(requestId)}`, {
    method: 'POST',
    body: JSON.stringify(payload),
    timeout: 5000,
  })
}

/** Tells the server what the user has selected, so an agent can act on “this”. */
export async function remotePostSelection(selection: { docId: string; pageId: string; nodeIds: string[] }): Promise<void> {
  await request('/api/selection', { method: 'POST', body: JSON.stringify(selection), keepalive: true })
}

export function connectRemoteEvents(handlers: {
  onStatus?: (connected: boolean) => void
  onEvent?: (type: string, data: Record<string, unknown>) => void
}): () => void {
  if (typeof EventSource === 'undefined') return () => {}
  const url = new URL('api/events', document.baseURI).toString()
  const es = new EventSource(url)
  const types = ['hello', 'doc:updated', 'doc:deleted', 'folder:updated', 'folder:deleted', 'store:external', 'screenshot:request']

  es.onopen = () => handlers.onStatus?.(true)
  es.onerror = () => handlers.onStatus?.(false)

  for (const type of types) {
    es.addEventListener(type, (ev) => {
      handlers.onStatus?.(true)
      try {
        const data = JSON.parse((ev as MessageEvent).data) as Record<string, unknown>
        handlers.onEvent?.(type, data)
      } catch {
        /* ignore malformed event */
      }
    })
  }

  return () => {
    handlers.onStatus?.(false)
    es.close()
  }
}

export interface PublicShareState {
  token: string | null
  address: { url: string | null; state: 'none' | 'pending' | 'error' | 'ready' | 'unknown'; setupUrl: string | null }
}

export async function remotePublicShare(id: string, open?: boolean): Promise<PublicShareState> {
  return request<PublicShareState>(`/api/docs/${encodeURIComponent(id)}/share`, {
    ...(open === undefined ? { cache: 'no-store' } : { method: 'PUT', body: JSON.stringify({ public: open }) }),
    timeout: 10000,
  })
}
