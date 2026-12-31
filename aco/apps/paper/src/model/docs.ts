import { ui as uiText } from '../i18n'
import * as remote from './remote'
import { blankDoc } from './doc'
import { parseHash } from './links'
import { mergeRevisions, sameRevisionContent, type Revision } from './merge'
import type { Doc } from './types'
import { phoneLayout } from '../phone/layout'

/** Multi-file project layer: doc index + per-doc storage + SSE live sync. */

export interface DocMeta {
  id: string
  name: string
  updatedAt: number
  trashed?: boolean
  folderId?: string
  /** Persist across shutdown so offline edits can be distinguished from stale cached copies. */
  pending?: boolean
  rev?: number
}

const INDEX_KEY = 'openpaper:docs'
const CURRENT_KEY = 'openpaper:current-doc'
/** Files the user opened, latest first. Their offline copies are the last to leave a full store. */
const OPENED_KEY = 'openpaper:opened'
const SPARE_KEY = 'openpaper:spare'
/** Room left for the small settings that are saved without a retry. */
const SPARE = ' '.repeat(64 * 1024)
const LEGACY_KEY = 'paper-canvas-doc-v2'
const LEGACY_V1_KEY = 'paper-canvas-doc-v1'
const FOLDERS_KEY = 'openpaper:folders'
export const SCRATCHPAD = 'doc_scratchpad'

function opensPhoneLibrary() {
  if (!phoneLayout() || window.location.hash) return false
  const params = new URLSearchParams(window.location.search)
  if (params.get('doc') || params.get('share') || params.get('target') || params.get('pac_target')) return false
  return params.get('pac_layout') === 'phone' || /iPhone|iPod/i.test(navigator.userAgent)
}

// An iPhone library has no active canvas until the user opens one. Never
// persist this empty ID or use another window's current file as its backing.
const phoneLibrary = opensPhoneLibrary()
const blankBody = JSON.stringify(blankDoc())
let windowDocId: string | undefined = phoneLibrary ? '' : undefined

export const docKey = (id: string) => `openpaper:doc:${id}`
const revKey = (id: string) => `openpaper:rev:${id}`
const pendingBlankKey = (id: string) => `openpaper:pending-blank:${id}`
const uid = () => `doc_${Math.random().toString(36).slice(2, 9)}`

/** Keep displaced documents readable for this window, including its boot link. */
const memoryBodies = new Map<string, string>()
const memoryRevs = new Map<string, number>()
/** Docs whose local body came from the server and has no unsaved edits — safe to evict under quota pressure. */
const syncedIds = new Set<string>()
let storageFull = false

export function isLocalStorageFull() {
  return storageFull
}

/** 0 means that the server had no such file yet. Undefined means that nobody noted a revision. */
function storedRev(id: string): number | undefined {
  const rev = localStorage.getItem(revKey(id))
  return rev === null ? memoryRevs.get(id) : Number(rev) || 0
}

const localRev = (id: string) => storedRev(id) ?? 0

function setLocalRev(id: string, rev: number) {
  if (memoryBodies.has(id) && localStorage.getItem(docKey(id)) === null) memoryRevs.set(id, rev)
  else store(() => localStorage.setItem(revKey(id), String(rev)), id)
}

function readOpened(): string[] {
  try {
    const list = JSON.parse(localStorage.getItem(OPENED_KEY) ?? '[]')
    return Array.isArray(list) ? list : []
  } catch {
    return []
  }
}

/** Synced copies that may leave the browser store, least recently used first. Never unsynced work. */
function evictable(except?: string) {
  const current = windowDocId || localStorage.getItem(CURRENT_KEY)
  const opened = readOpened()
  const lastOpened = (id: string) => (opened.indexOf(id) + opened.length + 1) % (opened.length + 1)
  return readIndex()
    .filter(({ id, pending }) => syncedIds.has(id) && !pending && id !== except && id !== current &&
      !pendingWrites.has(id) && !pushTimers.has(id) && !pushing.has(id) && !memoryBodies.has(id))
    .sort((a, b) => lastOpened(b.id) - lastOpened(a.id) || a.updatedAt - b.updatedAt)
    .map((file) => file.id)
}

function evict(id: string) {
  const raw = localStorage.getItem(docKey(id))
  const rev = localRev(id)
  if (!raw || !rev) return
  // Hydration can displace the requested document before the editor binds
  // to it. Never discard the body while keeping its revision in this tab.
  memoryBodies.set(id, raw)
  memoryRevs.set(id, rev)
  localStorage.removeItem(docKey(id))
  localStorage.removeItem(revKey(id))
  syncedIds.delete(id)
}

/** Run a write to the browser store, making just enough room for it when the store is full. */
function store(write: () => void, except?: string): boolean {
  try {
    write()
    return true
  } catch {
    /* likely over quota */
  }
  const evicted = evictable(except)
  for (const [i, id] of evicted.entries()) {
    evict(id)
    try {
      write()
      if (i < evicted.length - 1) {
        localStorage.setItem(SPARE_KEY, SPARE)
        localStorage.removeItem(SPARE_KEY)
      }
      return true
    } catch {
      /* needs one more */
    }
  }
  // It doesn't fit at all. Keep the offline copies that did.
  for (const id of evicted) {
    const raw = memoryBodies.get(id)
    if (!raw) continue
    try {
      localStorage.setItem(docKey(id), raw)
      localStorage.setItem(revKey(id), String(memoryRevs.get(id)))
      memoryBodies.delete(id)
      memoryRevs.delete(id)
      syncedIds.add(id)
    } catch {
      localStorage.removeItem(docKey(id))
    }
  }
  return false
}

function storeDocBody(id: string, raw: string, rev = storedRev(id)) {
  const stored = store(() => {
    localStorage.setItem(docKey(id), raw)
    if (rev !== undefined) localStorage.setItem(revKey(id), String(rev))
  }, id)
  if (stored) {
    memoryBodies.delete(id)
    memoryRevs.delete(id)
    return
  }
  // Still full. Keep the fresh copy in memory only.
  memoryBodies.set(id, raw)
  if (rev !== undefined) memoryRevs.set(id, rev)
  // Drop the stale cached copy so a reload re-pulls instead of pairing it with a new rev.
  localStorage.removeItem(docKey(id))
  localStorage.removeItem(revKey(id))
  storageFull = true
  emitStatus()
}

function forgetLocalRev(id: string) {
  localStorage.removeItem(revKey(id))
}

function readIndex(): DocMeta[] {
  try {
    const raw = localStorage.getItem(INDEX_KEY)
    const list = raw ? (JSON.parse(raw) as DocMeta[]) : []
    return Array.isArray(list) ? list.filter((d) => d && d.id && d.name) : []
  } catch {
    return []
  }
}

function writeIndex(list: DocMeta[]) {
  const raw = JSON.stringify(list)
  if (!store(() => localStorage.setItem(INDEX_KEY, raw))) localStorage.setItem(INDEX_KEY, raw)
}

export function ensureIndex(): DocMeta[] {
  let list = readIndex()
  if (list.length > 0) return list
  const legacy = localStorage.getItem(LEGACY_KEY) ?? localStorage.getItem(LEGACY_V1_KEY)
  if (phoneLibrary && (!legacy || legacy === blankBody)) return []
  const meta: DocMeta = legacy
    ? { id: uid(), name: uiText('Untitled'), updatedAt: Date.now() }
    : { id: SCRATCHPAD, name: uiText('Scratchpad'), updatedAt: Date.now() }
  if (!readDocRaw(meta.id)) storeDocBody(meta.id, legacy ?? JSON.stringify(blankDoc()))
  list = [meta]
  writeIndex(list)
  localStorage.setItem(CURRENT_KEY, meta.id)
  return list
}

export function listDocs(): DocMeta[] {
  return ensureIndex().slice().sort((a, b) => b.updatedAt - a.updatedAt)
}

export function currentDocId(): string {
  if (windowDocId !== undefined) return windowDocId
  const list = ensureIndex()
  const cur = localStorage.getItem(CURRENT_KEY)
  const active = list.find((d) => d.id === cur && !d.trashed) ?? list.find((d) => !d.trashed)
  if (!active) ensureScratchpad()
  windowDocId = active?.id ?? SCRATCHPAD
  return windowDocId
}

export function currentDocName(): string {
  const id = currentDocId()
  if (!id) return ''
  return ensureIndex().find((d) => d.id === id)?.name ?? uiText('Untitled')
}

/** A copy in both places was stored by another window after this one moved its own to memory. */
const storedRaw = (id: string) => localStorage.getItem(docKey(id)) ?? memoryBodies.get(id) ?? null

export function readDocRaw(id: string): string | null {
  // Another window may evict or replace the stored copy of the file this one is editing.
  return pendingWrites.get(id)?.raw ?? (id === windowDocId ? lastPushed.get(id)?.raw : undefined) ?? storedRaw(id)
}

// localStorage is shared across windows. Neither a second tab's revision nor
// its draft is the baseline of an edit in this window.
const pendingWrites = new Map<string, Revision>()
const lastPushed = new Map<string, Revision>()
// A draft taken over from another window has no baseline here. The stored
// revision moves on when that window saves, so it can't stand in for this one.
const versionOf = (id: string) => lastPushed.get(id)?.rev ?? pendingWrites.get(id)?.rev ?? localRev(id)
/** The server revision that the body from readDocRaw is based on. */
const baseOf = (id: string) => pendingWrites.get(id)?.rev ??
  (id === windowDocId ? lastPushed.get(id)?.rev ?? storedRev(id) : storedRev(id) ?? lastPushed.get(id)?.rev)
const snapshot = (file: DocMeta, raw: string, rev: number): Revision => ({
  rev, raw, name: file.name, folderId: file.folderId ?? undefined, trashed: !!file.trashed,
})

export function readEditorDoc(id: string) {
  const file = readIndex().find(d => d.id === id)
  if (file?.pending && !pendingWrites.has(id) && storedRaw(id)) {
    // An unsaved draft of another window or an earlier visit. Continue it from its own revision.
    lastPushed.delete(id)
    queuePush(id)
  }
  const raw = readDocRaw(id)
  if (file && raw && !pendingWrites.has(id)) lastPushed.set(id, snapshot(file, raw, baseOf(id) ?? file.rev ?? 0))
  return raw
}

export function writeDocRaw(id: string, json: string) {
  storeDocBody(id, json, baseOf(id))
  touchDoc(id)
  queuePush(id, json)
}

export function touchDoc(id: string) {
  const list = ensureIndex()
  const meta = list.find((d) => d.id === id)
  if (meta) {
    meta.updatedAt = Date.now()
    writeIndex(list)
  }
}

export function createDocMeta(name: string, doc?: Doc, folderId?: string): DocMeta {
  const list = ensureIndex()
  const meta: DocMeta = { id: uid(), name, updatedAt: Date.now(), folderId }
  list.push(meta)
  writeIndex(list)
  if (doc) {
    storeDocBody(meta.id, JSON.stringify(doc))
    queuePush(meta.id)
  }
  return meta
}

export function renameDocMeta(id: string, name: string) {
  const list = ensureIndex()
  const meta = list.find((d) => d.id === id)
  if (meta) {
    meta.name = name.trim() || meta.name
    meta.updatedAt = Date.now()
    writeIndex(list)
    queuePush(id)
  }
}

export function duplicateDocMeta(id: string): DocMeta | null {
  const list = ensureIndex()
  const src = list.find((d) => d.id === id)
  const raw = readDocRaw(id)
  if (!src || !raw) return null
  const meta: DocMeta = { id: uid(), name: `${src.name} copy`, updatedAt: Date.now(), folderId: src.folderId }
  list.push(meta)
  writeIndex(list)
  storeDocBody(meta.id, raw)
  queuePush(meta.id)
  return meta
}

export function trashDocMeta(id: string): string | null {
  const list = ensureIndex()
  const meta = list.find((d) => d.id === id)
  if (!meta) return null
  meta.trashed = true
  writeIndex(list)
  queuePush(id)
  return list.find((d) => !d.trashed)?.id ?? null
}

export function restoreDocMeta(id: string) {
  const list = ensureIndex()
  const meta = list.find((d) => d.id === id)
  if (meta) {
    delete meta.trashed
    meta.updatedAt = Date.now()
    writeIndex(list)
    queuePush(id)
  }
}

function forgetCachedDoc(id: string) {
  window.clearTimeout(pushTimers.get(id))
  pushTimers.delete(id)
  lastPushed.delete(id)
  serverRevs.delete(id)
  pendingWrites.delete(id)
  lastLocalWrite.delete(id)
  const list = readIndex().filter((d) => d.id !== id)
  memoryBodies.delete(id)
  memoryRevs.delete(id)
  syncedIds.delete(id)
  localStorage.removeItem(docKey(id))
  if (phoneLibrary) localStorage.removeItem(pendingBlankKey(id))
  forgetLocalRev(id)
  writeIndex(list)
}

export function purgeDocMeta(id: string) {
  forgetCachedDoc(id)
  void remote.remoteDeleteDoc(id).catch(() => {})
}

export function ensureScratchpad() {
  const list = ensureIndex()
  const scratchpad = list.find((d) => d.id === SCRATCHPAD)
  if (scratchpad && !scratchpad.trashed) return
  // Its drawing is still on the server. A blank page here would be saved over it.
  if (scratchpad?.rev && !readDocRaw(SCRATCHPAD)) return
  if (scratchpad) delete scratchpad.trashed
  else list.push({ id: SCRATCHPAD, name: uiText('Scratchpad'), updatedAt: Date.now() })
  if (!readDocRaw(SCRATCHPAD)) storeDocBody(SCRATCHPAD, JSON.stringify(blankDoc()))
  writeIndex(list)
}

export function setCurrentDocId(id: string) {
  windowDocId = id
  store(() => localStorage.setItem(CURRENT_KEY, id))
  store(() => localStorage.setItem(OPENED_KEY, JSON.stringify([id, ...readOpened().filter((other) => other !== id)].slice(0, 200))))
  // It may have been saved elsewhere during the download, before this window followed it.
  if (!loading.has(id) && (serverRevs.get(id) ?? 0) > versionOf(id)) reconcile?.(id)
}

/** Leave the editor without a file, like the phone library, until one can be opened. */
export function clearCurrentDoc() {
  windowDocId = ''
}

/* ---------- server sync (SQLite + SSE via server/index.mjs) ---------- */

const PUSH_DELAY = 600
const pushTimers = new Map<string, number>()
const pushing = new Set<string>()
const flushOnFinish = new Set<string>()
const lastLocalWrite = new Map<string, number>()
let serverOnline: boolean | null = null
let sseConnected = false
const statusListeners = new Set<() => void>()

function emitStatus() {
  for (const fn of statusListeners) fn()
}

export function isServerOnline() {
  return serverOnline === true
}

export function isSseConnected() {
  return sseConnected
}

export function subscribeConnectionStatus(fn: () => void) {
  statusListeners.add(fn)
  return () => {
    statusListeners.delete(fn)
  }
}

function queuePush(id: string, raw = readDocRaw(id)) {
  const files = readIndex()
  const meta = files.find(d => d.id === id)
  if (!meta || !raw) return
  const rev = baseOf(id) ?? meta.rev ?? 0
  pendingWrites.set(id, snapshot(meta, raw, rev))
  if (!meta.pending) {
    meta.pending = true
    writeIndex(files)
  }
  syncedIds.delete(id)
  lastLocalWrite.set(id, Date.now())
  schedulePush(id)
}

function schedulePush(id: string) {
  const timer = pushTimers.get(id)
  if (timer) window.clearTimeout(timer)
  pushTimers.set(id, window.setTimeout(() => {
    pushTimers.delete(id)
    void pushDoc(id)
  }, PUSH_DELAY))
}

let reconcile: ((id: string) => void) | undefined
let onConflictCopy: ((name: string) => void) | undefined

async function pushDoc(id: string): Promise<void> {
  if (pushing.has(id)) return schedulePush(id)
  const edit = pendingWrites.get(id)
  if (!edit) return
  const markSaved = (rev: number) => {
    const current = pendingWrites.get(id)
    if (!current) return // purged during this request
    lastPushed.set(id, { ...edit, rev })
    if (current === edit) pendingWrites.delete(id)
    else current.rev = rev
    const files = readIndex()
    const file = files.find(d => d.id === id)
    if (!file || rev < localRev(id)) return
    // Another window's draft in the shared store keeps the revision it started from.
    const stored = storedRaw(id)
    if (stored === edit.raw || stored === current.raw) setLocalRev(id, rev)
    file.rev = rev
    if (current === edit && sameRevisionContent(edit, snapshot(file, stored ?? '', rev))) {
      delete file.pending
      if (phoneLibrary) localStorage.removeItem(pendingBlankKey(id))
      syncedIds.add(id)
    }
    writeIndex(files)
  }
  if (sameRevisionContent(lastPushed.get(id), edit) && edit.rev) return markSaved(edit.rev)
  pushing.add(id)
  let conflicted = false
  try {
    const saved = await remote.remotePutDoc(id, {
      name: edit.name,
      folderId: edit.folderId ?? null,
      trashed: edit.trashed,
      doc: JSON.parse(edit.raw) as Doc,
    }, edit.rev)
    markSaved(saved.rev)
    serverOnline = true
  } catch (error) {
    conflicted = error instanceof remote.RevisionConflict
    serverOnline = conflicted
  } finally {
    pushing.delete(id)
  }
  if (flushOnFinish.delete(id) && !conflicted) flushDoc(id)
  if (conflicted) reconcile?.(id)
  emitStatus()
}

/** A file switch is an explicit save boundary, even during a previous PUT. */
export function flushDoc(id: string) {
  const timer = pushTimers.get(id)
  if (timer === undefined) return
  if (pushing.has(id)) {
    flushOnFinish.add(id)
    return
  }
  window.clearTimeout(timer)
  pushTimers.delete(id)
  void pushDoc(id)
}

export function flushPendingPushes() {
  for (const id of [...pushTimers.keys()]) flushDoc(id)
}

/** Deleted folders. A response that is still on its way may name one, and its files would not be listed. */
const deletedFolders = new Set<string>()
const withoutDeletedFolder = <T extends { folderId?: string | null }>(file: T): T =>
  file.folderId && deletedFolders.has(file.folderId) ? { ...file, folderId: undefined } : file

export async function pullDocBody(meta: { id: string }, editing?: () => boolean): Promise<{ meta: DocMeta; doc: Doc } | null> {
  const localWrite = lastLocalWrite.get(meta.id)
  const hadFile = readIndex().some((file) => file.id === meta.id)
  try {
    const record = withoutDeletedFolder(await remote.remoteGetDoc(meta.id))
    // A slow response must not undo an edit, archive or purge made while it was in flight.
    if (editing?.() || record.id !== meta.id || pushTimers.has(meta.id) || pushing.has(meta.id) || lastLocalWrite.get(meta.id) !== localWrite ||
        localRev(meta.id) > record.rev || (hadFile && !readIndex().some((file) => file.id === meta.id))) return null
    const incoming = snapshot(record, JSON.stringify(record.doc), record.rev)
    const cached = readIndex().find(d => d.id === record.id)
    const raw = cached?.pending ? storedRaw(record.id) : null
    const local = pendingWrites.get(record.id) ?? (cached && raw ? snapshot(cached, raw, storedRev(record.id) ?? versionOf(record.id)) : undefined)
    let next = incoming
    if (local && !sameRevisionContent(local, incoming)) {
      if (record.rev === local.rev) return null
      const merged = mergeRevisions(lastPushed.get(record.id), local, incoming)
      if (merged) next = merged
      else {
        // No baseline after an offline restart, or the same layer changed
        // twice. Preserve both versions under distinct file IDs.
        const copy = createDocMeta(local.name + ' copy', JSON.parse(local.raw), local.folderId)
        onConflictCopy?.(copy.name)
      }
    }
    pendingWrites.delete(record.id)
    storeDocBody(record.id, next.raw, record.rev)
    syncedIds.add(record.id)
    const nextMeta: DocMeta = {
      id: record.id,
      rev: record.rev,
      name: next.name,
      updatedAt: record.updatedAt,
      folderId: next.folderId,
      trashed: next.trashed || undefined,
    }
    const list = readIndex()
    const idx = list.findIndex((d) => d.id === record.id)
    if (idx >= 0) list[idx] = nextMeta
    else list.push(nextMeta)
    writeIndex(list)
    lastPushed.set(record.id, incoming)
    if (!sameRevisionContent(next, incoming)) queuePush(record.id, next.raw)
    serverOnline = true
    return { meta: nextMeta, doc: next === incoming ? record.doc : JSON.parse(next.raw) }
  } catch {
    serverOnline = false
    return null
  }
}

/* Bodies are loaded when a file is opened, changed or shown. The index says which cached ones are old. */
const serverRevs = new Map<string, number>()
const loading = new Map<string, Promise<boolean>>()

function needsBody(id: string) {
  // The live editor applies its own revisions. See syncActiveDoc.
  if (!id || id === windowDocId || pendingWrites.has(id)) return false
  return !readDocRaw(id) || (serverRevs.get(id) ?? 0) > (baseOf(id) ?? 0)
}

/**
 * Fetch the body when it is missing or older than the index. When the server
 * can't be reached a cached copy still counts, false means there is none.
 */
export function ensureBody(id: string): true | Promise<boolean> {
  if (!needsBody(id)) return true
  let load = loading.get(id)
  if (!load) {
    load = pullDocBody({ id }, () => id === windowDocId)
      .then(() => !!readDocRaw(id))
      .finally(() => loading.delete(id))
    loading.set(id, load)
  }
  return load
}

/** A copy on this device opens after a short wait. The editor then takes over a newer version that arrives late. */
export function readyToOpen(id: string): true | Promise<unknown> {
  const load = ensureBody(id)
  if (load === true || !readDocRaw(id)) return load
  void load.then(() => {
    if (id === windowDocId && (serverRevs.get(id) ?? 0) > versionOf(id)) reconcile?.(id)
  })
  return Promise.race([load, new Promise((done) => window.setTimeout(done, 1500))])
}

const THUMBNAIL_LOADS = 3
const waiting: { id: string; done: () => void }[] = []
let thumbnailLoads = 0

function loadNext() {
  while (thumbnailLoads < THUMBNAIL_LOADS && waiting.length) {
    const { id, done } = waiting.shift()!
    thumbnailLoads++
    void Promise.resolve(ensureBody(id)).finally(() => {
      thumbnailLoads--
      done()
      loadNext()
    })
  }
}

/** Load the body of a file on screen. Returns undefined when it is ready, or a way to leave the queue. */
export function loadVisibleBody(id: string, done: () => void) {
  if (!needsBody(id)) return
  const job = { id, done }
  waiting.push(job)
  loadNext()
  return () => {
    const at = waiting.indexOf(job)
    if (at >= 0) waiting.splice(at, 1)
  }
}

/** The file that the editor is about to open, by the same rules as the store module. */
function bootDocId() {
  if (windowDocId !== undefined) return ''
  const files = readIndex().filter((file) => !file.trashed)
  const { hash, search } = window.location
  const params = new URLSearchParams(search)
  const asked = parseHash(hash).docId ?? params.get('pac_target') ?? params.get('target')
  const named = hash === '#wechat' ? listDocs().find((file) => file.name === '微信' && !file.trashed)?.id : undefined
  const current = localStorage.getItem(CURRENT_KEY)
  return [asked, named, current].find((id) => files.some((file) => file.id === id)) ?? files[0]?.id ?? ''
}

/** Sync the index, then wait only for the file that opens with the page. */
export async function hydrateFromServer(beforeRemoval?: (id: string) => void): Promise<boolean> {
  const original = readIndex()
  const originalRevs = new Map(original.map(file => [file.id, localRev(file.id) || file.rev]))
  let remoteDocs: remote.RemoteMeta[]
  let remoteFolders: { id: string; name: string }[]
  try {
    ;[remoteDocs, remoteFolders] = await Promise.all([remote.remoteListDocs(), remote.remoteListFolders()])
    remoteDocs = remoteDocs.map(withoutDeletedFolder)
    remoteFolders = remoteFolders.filter((folder) => !deletedFolders.has(folder.id))
    serverOnline = true
  } catch {
    serverOnline = false
    return false
  }

  const localList = readIndex()
  const localById = new Map(localList.map((file) => [file.id, file]))
  const remoteIds = new Set(remoteDocs.map((meta) => meta.id))
  const retryLocal = ({ id, updatedAt, pending }: DocMeta) => {
    // A previous installation may have seeded an untouched blank draft.
    // Keep it available locally. Explicit edits and failed saves still retry.
    if (phoneLibrary && !pending && !lastLocalWrite.has(id) && readDocRaw(id) === blankBody &&
        localStorage.getItem(pendingBlankKey(id)) !== String(updatedAt)) return
    queuePush(id)
  }
  // One index write for the whole catalog, with no await since reading it. A
  // file created on Dashboard in the meantime would be discarded otherwise.
  const before = JSON.stringify(localList)
  const drafts: remote.RemoteMeta[] = []
  const retries: string[] = []
  for (const meta of remoteDocs) {
    serverRevs.set(meta.id, meta.rev)
    const local = localById.get(meta.id)
    if (!local) {
      localList.push({ ...meta, trashed: meta.trashed || undefined })
      continue
    }
    if (pushTimers.has(local.id) || pushing.has(local.id)) continue
    const raw = readDocRaw(local.id)
    const rev = baseOf(local.id) ?? 0
    if ((local.pending || pendingWrites.has(local.id)) && raw) {
      if (local.id === windowDocId && (rev !== meta.rev || !pendingWrites.has(local.id))) continue
      if (rev === meta.rev) retries.push(local.id)
      else drafts.push(meta)
      continue
    }
    // The live editor applies its own revisions with editing and drag guards.
    if (local.id === windowDocId && meta.rev > rev) continue
    if (raw) syncedIds.add(local.id)
    if (raw && meta.rev === rev) {
      // Deleting a folder moves its files without a new revision.
      local.folderId = meta.folderId
      const base = lastPushed.get(local.id)
      if (base?.rev === rev) base.folderId = meta.folderId
    }
    if (!raw || meta.rev > rev) {
      const { name, updatedAt, folderId } = meta
      // The revision belongs to the cached body. Raising it here would let an
      // edit of that old body pass as an edit of the latest one.
      Object.assign(local, { name, updatedAt, folderId, trashed: meta.trashed || undefined, rev: raw ? rev || local.rev : meta.rev })
      if (raw) continue
      delete local.pending
      if (localRev(local.id)) forgetLocalRev(local.id)
    }
  }
  if (JSON.stringify(localList) !== before) writeIndex(localList)
  store(() => localStorage.setItem(FOLDERS_KEY, JSON.stringify(remoteFolders)))
  for (const id of retries) queuePush(id)
  // Offline work on a file that has moved on is merged or copied right away.
  for (const meta of drafts) await pullDocBody(meta, () => meta.id === windowDocId)

  // Only examine IDs known before the list request. A file created while
  // hydrating naturally won't appear in this response yet.
  for (const { id } of original) {
    if (remoteIds.has(id)) continue
    const prevRev = originalRevs.get(id)
    if (!prevRev) {
      if (!localRev(id) && !pushTimers.has(id) && !pushing.has(id) && readDocRaw(id)) {
        const file = readIndex().find(d => d.id === id)
        if (file) retryLocal(file)
      }
      continue
    }
    beforeRemoval?.(id)
    const file = readIndex().find(d => d.id === id)
    if (!file || prevRev !== (localRev(id) || file.rev)) continue
    // An offline user may have continued drawing after the other client
    // deleted this file. Keep their work, but never reuse the deleted ID.
    if (file.pending || pendingWrites.has(id)) duplicateDocMeta(id)
    forgetCachedDoc(id)
  }

  const current = localStorage.getItem(CURRENT_KEY)
  const files = readIndex()
  if (windowDocId !== '' && (!current || !files.some((d) => d.id === current && !d.trashed))) {
    const first = files.find((d) => !d.trashed)
    if (first) store(() => localStorage.setItem(CURRENT_KEY, first.id))
  }
  await ensureBody(bootDocId())
  emitStatus()
  return true
}

/** The server copy of any file, so a screenshot shows what an agent just wrote. Unsaved local edits win. */
export async function latestDoc(id: string): Promise<Doc | undefined> {
  if (!id || (id === currentDocId() && pushTimers.has(id))) return undefined
  return (await remote.remoteGetDoc(id))?.doc ?? undefined
}

// Kept-alive windows can miss events without the stream reporting a disconnect.
let checkActiveRevision: (() => Promise<void>) | undefined
export function refreshActiveDoc() {
  void checkActiveRevision?.()
}

export function startRemoteWatch(handlers: {
  applyDoc: (doc: Doc) => void
  onConflictCopy?: (name: string) => void
  editing?: () => boolean
  beforeRemoval?: (id: string) => void
  onMetaChange?: () => void
  onScreenshotRequest?: (req: { requestId: string; docId: string; nodeId?: string; pageId?: string; scale?: number; measure?: boolean; previewWidth?: number; includeShaders?: boolean; sampleContrast?: boolean }) => void
}) {
  let busy = false
  let pending: number | undefined

  // An SSE burst during a drag, local save or fetch still needs its last revision.
  const retry = () => {
    if (pending) return
    pending = window.setTimeout(() => {
      pending = undefined
      void syncActiveDoc()
    }, 400)
  }

  const syncActiveDoc = async () => {
    const id = currentDocId()
    if (!id || !(versionOf(id) || serverRevs.has(id))) return
    if (busy || pushTimers.has(id) || pushing.has(id) || handlers.editing?.() || (lastLocalWrite.get(id) ?? 0) > Date.now() - 1200) return retry()
    busy = true
    try {
      const st = await remote.remoteRev(id)
      serverOnline = true
      if (id !== currentDocId() || st.rev === versionOf(id)) return
      if (pushTimers.has(id) || handlers.editing?.()) return retry()
      const pulled = await pullDocBody({ id }, handlers.editing)
      if (!pulled && handlers.editing?.()) retry()
      if (pulled && id === currentDocId()) {
        handlers.applyDoc(pulled.doc)
        handlers.onMetaChange?.()
      }
    } catch {
      serverOnline = false
    } finally {
      busy = false
    }
  }

  const refreshCatalog = async () => {
    try {
      await hydrateFromServer(handlers.beforeRemoval)
      handlers.onMetaChange?.()
      const id = currentDocId()
      if (id && (serverRevs.get(id) ?? 0) > versionOf(id)) void syncActiveDoc()
    } catch {
      /* ignore */
    }
  }

  // Creating or importing several files can send a burst of other-file
  // events. One catalog read covers the burst, with no delay for active edits.
  let catalogTimer: number | undefined
  const queueCatalogRefresh = () => {
    if (catalogTimer !== undefined) return
    catalogTimer = window.setTimeout(() => {
      catalogTimer = undefined
      void refreshCatalog()
    }, 120)
  }

  checkActiveRevision = syncActiveDoc
  onConflictCopy = handlers.onConflictCopy
  reconcile = () => { void refreshCatalog().then(syncActiveDoc) }
  let reconnect = false
  remote.connectRemoteEvents({
    onStatus: (connected) => {
      const firstConnection = connected && !sseConnected && !reconnect
      sseConnected = connected
      if (connected) {
        serverOnline = true
        // Close the gap between reading the opening file and subscribing.
        if (firstConnection) refreshActiveDoc()
        // A folder may have been made again while no event could say so.
        if (reconnect) deletedFolders.clear()
        if (reconnect) void refreshCatalog().then(syncActiveDoc)
      }
      reconnect = !connected
      emitStatus()
    },
    onEvent: (type, data) => {
      if (type === 'screenshot:request') {
        const docId = String(data.docId ?? '')
        const active = currentDocId()
        if (active && (document.visibilityState === 'visible' || !docId || docId === active)) {
          handlers.onScreenshotRequest?.({
            requestId: String(data.requestId ?? ''),
            docId,
            nodeId: typeof data.nodeId === 'string' ? data.nodeId : undefined,
            pageId: typeof data.pageId === 'string' ? data.pageId : undefined,
            scale: typeof data.scale === 'number' ? data.scale : 2,
            measure: data.measure === true,
            includeShaders: data.includeShaders === true,
            sampleContrast: data.sampleContrast === true,
            previewWidth: typeof data.previewWidth === 'number' ? data.previewWidth : undefined,
          })
        }
        return
      }
      if (type === 'doc:updated') {
        const id = String(data.id ?? '')
        const rev = Number(data.rev ?? 0)
        if (id) serverRevs.set(id, rev)
        if (id !== currentDocId()) queueCatalogRefresh()
        else if (rev !== versionOf(id)) void syncActiveDoc()
        return
      }
      // Another device can make a deleted folder again, with the same id.
      if (type === 'folder:deleted') deletedFolders.add(String(data.id))
      if (type === 'folder:updated') deletedFolders.delete(String(data.id))
      if (type === 'doc:deleted' || type === 'folder:updated' || type === 'folder:deleted' || type === 'store:external') {
        void refreshCatalog().then(() => syncActiveDoc())
      }
    },
  })

  // Fallback polling only when SSE is disconnected
  window.setInterval(() => {
    if (!sseConnected && document.visibilityState === 'visible') void syncActiveDoc()
  }, 15000)
  window.addEventListener('focus', refreshActiveDoc)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') refreshActiveDoc()
  })
  window.addEventListener('online', () => void refreshCatalog().then(syncActiveDoc))
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) void refreshCatalog().then(syncActiveDoc)
  })
}

/* ---------- folders (Paper file tree) ---------- */

export interface FolderMeta {
  id: string
  name: string
}

export function listFolders(): FolderMeta[] {
  try {
    const raw = localStorage.getItem(FOLDERS_KEY)
    const list = raw ? (JSON.parse(raw) as FolderMeta[]) : []
    return Array.isArray(list) ? list.filter((f) => f && f.id && f.name) : []
  } catch {
    return []
  }
}

export function createFolder(name: string): FolderMeta {
  const folder = { id: `fld_${Math.random().toString(36).slice(2, 9)}`, name: name.trim() || uiText('New folder') }
  localStorage.setItem(FOLDERS_KEY, JSON.stringify([...listFolders(), folder]))
  void remote.remoteUpsertFolder(folder).catch(() => {})
  return folder
}

export function renameFolder(id: string, name: string) {
  localStorage.setItem(FOLDERS_KEY, JSON.stringify(listFolders().map((f) => (f.id === id ? { ...f, name } : f))))
  const folder = listFolders().find((f) => f.id === id)
  if (folder) void remote.remoteUpsertFolder(folder).catch(() => {})
}

export function deleteFolder(id: string) {
  localStorage.setItem(FOLDERS_KEY, JSON.stringify(listFolders().filter((f) => f.id !== id)))
  const moved = listDocs().filter((d) => d.folderId === id)
  writeIndex(listDocs().map((d) => (d.folderId === id ? { ...d, folderId: undefined } : d)))
  deletedFolders.add(id)
  // The server clears the folder of every file. Only a body in hand can be saved with it.
  for (const doc of moved) if (!needsBody(doc.id)) queuePush(doc.id)
  void remote.remoteDeleteFolder(id).catch(() => deletedFolders.delete(id))
}

export function moveDocToFolder(docId: string, folderId: string | undefined) {
  writeIndex(listDocs().map((d) => (d.id === docId ? { ...d, folderId } : d)))
  queuePush(docId)
}
