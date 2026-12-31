import { after, afterEach, beforeEach, it } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'vite'
import { fileURLToPath } from 'node:url'

// Real sync and store modules against a server with the same revision rules as
// server/index.mjs. Each boot is a separate window. They share one browser store.
const original = Object.getOwnPropertyDescriptors(globalThis)
const cache = new Map()
const files = new Map()
const requests = []
const toasts = []
const windows = []
const timers = new Set()
let quota, online, hold, indexWrites, sources

const body = (id, label = id, size = 0) => ({
  pages: [{ id: 'p', name: 'Page 1', artboards: ['board'] }],
  nodes: {
    board: { id: 'board', kind: 'frame', name: label, parentId: null, children: ['a', 'b'], x: 0, y: 0, width: 100, height: 100, visible: true },
    a: { id: 'a', kind: 'rect', name: 'a', parentId: 'board', children: [], x: 0, y: 0, width: 10, height: 10, visible: true },
    b: { id: 'b', kind: 'rect', name: 'b', parentId: 'board', children: [], x: 0, y: 0, width: 10, height: 10, visible: true },
  },
  ...(size && { notes: 'z'.repeat(size) }),
})
const put = (id, doc = body(id), patch = {}) => {
  const old = files.get(id)
  files.set(id, { id, name: id, trashed: false, ...old, ...patch, doc, rev: (old?.rev ?? 0) + 1, updatedAt: Date.now() + files.size })
  return files.get(id)
}
const meta = ({ doc: _, ...file }) => file
const saved = (id) => files.get(id).doc
const gets = () => requests.filter((r) => r.method === 'GET' && r.id).map((r) => r.id)
const stored = () => JSON.parse(cache.get('openpaper:docs') ?? '[]')
const used = () => [...cache].reduce((n, [k, v]) => n + k.length + v.length, 0)

async function answer(url, init = {}) {
  const method = init.method ?? 'GET'
  const [, , kind, id, part] = url.pathname.split('/')
  const target = id && decodeURIComponent(id)
  if (kind === 'selection') return Response.json({ ok: true })
  requests.push({ method, kind, id: target, part })
  if (!online) throw new TypeError('offline')
  const reply = () => {
    if (kind === 'folders') {
      // Like server/db.mjs, this leaves the revision of the files alone.
      if (method === 'DELETE') for (const file of files.values()) if (file.folderId === target) delete file.folderId
      return Response.json({ folders: [], ok: true })
    }
    if (!id) return Response.json({ docs: [...files.values()].map(meta) })
    const file = files.get(target)
    if (method === 'DELETE') { files.delete(target); return Response.json({ ok: true }) }
    if (method === 'PUT') {
      const expected = Number(init.headers['If-Match']?.slice(1, -1) ?? 0)
      if ((file?.rev ?? 0) !== expected) return new Response('{}', { status: 412 })
      const { doc, ...rest } = JSON.parse(init.body)
      return Response.json(meta(put(target, doc, { ...rest, folderId: rest.folderId ?? undefined })))
    }
    if (!file) return new Response('{}', { status: 404 })
    return Response.json(part === 'rev' ? { rev: file.rev, updatedAt: file.updatedAt } : file)
  }
  const response = reply()
  await hold?.(method, target)
  if (!online) throw new TypeError('connection lost')
  return response
}

class Source extends EventTarget {
  constructor() { super(); sources.push(this) }
  close() {}
}
/** What the server broadcasts after an agent or another client changes a file. */
const broadcast = (type, data) => {
  for (const source of sources) source.dispatchEvent(new MessageEvent(type, { data: JSON.stringify(data) }))
}

beforeEach(() => {
  cache.clear(); files.clear()
  requests.length = toasts.length = 0
  sources = []; quota = Infinity; online = true; hold = undefined; indexWrites = 0
  const timer = (start, stop) => (fn, ms) => { const t = start(fn, ms / 20); t.unref(); timers.add([t, stop]); return t }
  const window = Object.assign(new EventTarget(), {
    location: new URL('http://unit.invalid/'),
    setTimeout: timer(setTimeout, clearTimeout), clearTimeout, setInterval: timer(setInterval, clearInterval),
    matchMedia: () => ({ matches: false }),
  })
  window.addEventListener('paper-toast', (event) => toasts.push(event.detail))
  const env = {
    window,
    navigator: { userAgent: 'Macintosh' },
    document: Object.assign(new EventTarget(), { baseURI: 'http://unit.invalid/', documentElement: { lang: 'en' }, visibilityState: 'visible' }),
    history: { replaceState() {} },
    EventSource: Source,
    requestAnimationFrame: () => 1,
    fetch: answer,
    localStorage: {
      getItem: (key) => cache.get(key) ?? null,
      setItem: (key, value) => {
        if (used() - (cache.has(key) ? key.length + cache.get(key).length : 0) + key.length + String(value).length > quota) {
          throw new DOMException('full', 'QuotaExceededError')
        }
        if (key === 'openpaper:docs') indexWrites++
        cache.set(key, String(value))
      },
      removeItem: (key) => cache.delete(key),
    },
  }
  for (const [key, value] of Object.entries(env)) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true })
})

afterEach(async () => {
  for (const [t, stop] of timers) stop(t)
  timers.clear()
  for (const vite of windows.splice(0)) await vite.close()
})

after(() => {
  for (const key of ['localStorage', 'window', 'navigator', 'document', 'history', 'fetch', 'requestAnimationFrame', 'EventSource']) {
    if (original[key]) Object.defineProperty(globalThis, key, original[key])
    else delete globalThis[key]
  }
})

async function boot(hash = '') {
  window.location.hash = hash
  const vite = await createServer({
    root: fileURLToPath(new URL('../', import.meta.url)), configFile: false, logLevel: 'error',
    server: { middlewareMode: true, ws: false, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true },
  })
  windows.push(vite)
  const docs = await vite.ssrLoadModule('/src/model/docs.ts')
  const isOnline = await docs.hydrateFromServer()
  const store = await vite.ssrLoadModule('/src/model/store.ts')
  store.startPersistence()
  store.startServerSync()
  const edit = (patch, node = 'a') => store.mutateDoc((doc) => { Object.assign(doc.nodes[node], patch) })
  const flush = () => window.dispatchEvent(new Event('pagehide')) && window.dispatchEvent(new Event('pageshow'))
  return { docs, store, edit, flush, isOnline }
}

async function until(check, message) {
  for (let i = 0; i < 1000; i++) {
    if (check()) return
    await new Promise((done) => setTimeout(done, 5))
  }
  assert.fail(message ?? check.toString())
}
const settle = () => new Promise((done) => setTimeout(done, 80))
/** Pause matching responses until release() is called. */
function pause(match) {
  const reached = Promise.withResolvers(), gate = Promise.withResolvers()
  hold = async (method, id) => { if (match(method, id)) { reached.resolve(); await gate.promise } }
  return { reached: reached.promise, release: () => { hold = undefined; gate.resolve() } }
}

it('opens a library of 1,000 files with three requests, and every file reads the same as on the server', async () => {
  for (let i = 0; i < 1000; i++) put('d' + i, body('d' + i), { trashed: i % 50 === 7, folderId: i % 3 ? 'f' : undefined })
  const { docs, store } = await boot('#/f/d500')
  assert.equal(requests.length, 3)
  assert.deepEqual(gets(), ['d500'])
  assert.ok(indexWrites <= 3, `${indexWrites} index writes`)
  assert.equal(store.activeDocumentId(), 'd500')
  assert.deepEqual(store.getState().doc, body('d500'))
  for (const id of ['d0', 'd7', 'd999']) assert.equal(await docs.ensureBody(id), true)
  const listed = new Map(docs.listDocs().map((file) => [file.id, file]))
  assert.equal(listed.size, 1000)
  for (const { doc, ...file } of files.values()) {
    assert.deepEqual({ ...listed.get(file.id), trashed: !!listed.get(file.id).trashed }, JSON.parse(JSON.stringify(file)))
    const raw = docs.readDocRaw(file.id)
    if (raw) assert.deepEqual(JSON.parse(raw), doc)
  }
  // Nothing is downloaded behind the user's back, and nothing was written.
  await settle()
  assert.equal(gets().length, 4)
  assert.equal(requests.some((r) => r.method === 'PUT'), false)
})

it('loads thumbnails on screen three at a time and drops the ones that scrolled away', async () => {
  for (let i = 0; i < 12; i++) put('d' + i)
  const { docs } = await boot('#/f/d0')
  let active = 0, most = 0
  hold = async () => { most = Math.max(most, ++active); await new Promise((done) => setTimeout(done, 5)); active-- }
  let drawn = 0
  const leave = Array.from({ length: 11 }, (_, i) => docs.loadVisibleBody('d' + (i + 1), () => drawn++))
  for (const stop of leave.slice(6)) stop()
  await until(() => drawn === 6)
  await settle()
  assert.equal(most, 3)
  assert.deepEqual(gets().sort(), ['d0', 'd1', 'd2', 'd3', 'd4', 'd5', 'd6'])
  assert.equal(docs.loadVisibleBody('d1', () => {}), undefined)
})

/** Browser store as the previous version leaves it after loading everything. */
function cacheAll() {
  for (const { doc, ...file } of files.values()) {
    cache.set('openpaper:doc:' + file.id, JSON.stringify(doc))
    cache.set('openpaper:rev:' + file.id, String(file.rev))
  }
  cache.set('openpaper:docs', JSON.stringify([...files.values()].map((f) => ({ ...meta(f), trashed: undefined }))))
  cache.set('openpaper:current-doc', 'a')
}

it('uses the store of an existing user without downloading again, online and offline', async () => {
  for (const id of ['a', 'b', 'c']) put(id)
  cacheAll()
  await boot()
  assert.deepEqual(requests.map((r) => r.kind).sort(), ['docs', 'folders'])
  online = false
  const { store, isOnline } = await boot()
  assert.equal(isOnline, false)
  for (const id of ['b', 'c', 'a']) {
    await store.openFile(id)
    assert.equal(store.activeDocumentId(), id)
    assert.deepEqual(store.getState().doc, body(id))
  }
  assert.deepEqual(toasts, [])
})

it('says so when a file without a local copy is opened offline, and never shows or saves it as blank', async () => {
  for (const id of ['a', 'b']) put(id)
  const { docs, store, flush } = await boot('#/f/a')
  online = false
  await store.openFile('b')
  assert.equal(store.activeDocumentId(), 'a')
  assert.deepEqual(toasts, ['Could not open this file'])
  const index = stored()
  await store.renameFile('b', 'New name')
  await store.moveFile('b', 'folder')
  await store.duplicateFile('b')
  await store.deleteFile('b')
  assert.deepEqual(toasts.slice(1), Array(4).fill('Could not sync file'))
  assert.deepEqual(stored(), index)
  flush()
  online = true
  await docs.hydrateFromServer()
  await settle()
  assert.equal(requests.some((r) => r.method === 'PUT'), false)
  await store.openFile('b')
  assert.deepEqual(store.getState().doc, body('b'))
})

it('leaves a trashed file at once when the next one cannot be downloaded', async () => {
  for (const id of ['a', 'b', 'doc_scratchpad']) put(id)
  const { docs, store, edit, flush } = await boot('#/f/a')
  online = false
  await store.deleteFile('a')
  assert.equal(store.activeDocumentId(), '')
  assert.equal(store.getState().ui.fileBrowserVisible, true)
  await until(() => toasts.length)
  edit({ width: 42 })
  flush()
  assert.equal(JSON.parse(docs.readDocRaw('a')).nodes.a.width, 10)
  online = true
  await store.openFile('b')
  assert.deepEqual(store.getState().doc, body('b'))
  // With another file on this device, that one opens.
  await docs.ensureBody('doc_scratchpad')
  online = false
  await store.deleteFile('b')
  await until(() => store.activeDocumentId() === 'doc_scratchpad')
})

it('opens an old copy when the newer version stalls, and merges it with what was drawn meanwhile', async () => {
  for (const id of ['a', 'b']) put(id)
  const { docs, store, edit, flush } = await boot('#/f/a')
  await docs.ensureBody('b')
  put('b', { ...body('b'), nodes: { ...body('b').nodes, b: { ...body('b').nodes.b, width: 99 } } })
  await docs.hydrateFromServer()
  const wait = pause((method, id) => method === 'GET' && id === 'b')
  void store.openFile('b')
  await until(() => store.activeDocumentId() === 'b', 'still waiting for the newer version')
  assert.equal(store.getState().doc.nodes.b.width, 10)
  edit({ width: 42 })
  wait.release()
  await settle()
  assert.equal(store.getState().doc.nodes.a.width, 42)
  flush()
  await until(() => saved('b').nodes.a.width === 42)
  await until(() => store.getState().doc.nodes.b.width === 99)
  assert.equal(saved('b').nodes.b.width, 99)
  // Without an edit, the late version simply appears, also when no poll helps out.
  sources[0].onopen()
  await store.openFile('a')
  put('b', body('b', 'by agent'))
  await docs.hydrateFromServer()
  const again = pause((method, id) => method === 'GET' && id === 'b')
  void store.openFile('b')
  await until(() => store.activeDocumentId() === 'b')
  assert.equal(store.getState().doc.nodes.board.name, 'b')
  again.release()
  await until(() => store.getState().doc.nodes.board.name === 'by agent')
  assert.equal(files.size, 2)
})

it('keeps a file listed when its folder is deleted while its body loads', async () => {
  put('a')
  put('b', body('b'), { folderId: 'f' })
  const { docs } = await boot('#/f/a')
  const wait = pause((method, id) => method === 'GET' && id === 'b')
  const load = docs.ensureBody('b')
  await wait.reached
  docs.deleteFolder('f')
  await until(() => !files.get('b').folderId)
  wait.release()
  assert.equal(await load, true)
  assert.equal(stored().find((f) => f.id === 'b').folderId, undefined)
})

it('takes a file out of a folder that another device deleted, and does not put it back', async () => {
  put('a')
  for (const id of ['b', 'c']) put(id, body(id), { folderId: 'f' })
  const { docs, store, edit, flush } = await boot('#/f/b')
  await docs.ensureBody('c')
  for (const id of ['b', 'c']) delete files.get(id).folderId // revision unchanged
  broadcast('folder:deleted', { id: 'f' })
  await until(() => stored().every((f) => !f.folderId))
  for (const id of ['b', 'c']) {
    await store.openFile(id)
    edit({ width: 42 })
    flush()
    await until(() => saved(id).nodes.a.width === 42)
    assert.equal(files.get(id).folderId, undefined)
  }
})

it('shows what was saved elsewhere while the file was downloading', async () => {
  for (const id of ['a', 'b']) put(id)
  const { store } = await boot('#/f/a')
  sources[0].onopen()
  const wait = pause((method, id) => method === 'GET' && id === 'b')
  const opening = store.openFile('b')
  await wait.reached
  broadcast('doc:updated', meta(put('b', body('b', 'by agent'))))
  await until(() => stored().find((f) => f.id === 'b').rev === 2) // the refresh is over
  wait.release()
  await opening
  assert.equal(store.activeDocumentId(), 'b')
  await until(() => store.getState().doc.nodes.board.name === 'by agent')
})

it('follows a deleted folder that another device makes again', async () => {
  put('a', body('a'), { folderId: 'f' })
  const { docs, edit, flush } = await boot('#/f/a')
  docs.deleteFolder('f')
  docs.flushPendingPushes()
  await until(() => files.get('a').rev === 2 && !stored()[0].pending)
  broadcast('folder:deleted', { id: 'f' })
  broadcast('folder:updated', { id: 'f' })
  broadcast('doc:updated', meta(put('a', body('a', 'moved'), { folderId: 'f' })))
  await until(() => stored()[0].folderId === 'f')
  edit({ width: 42 })
  flush()
  await until(() => saved('a').nodes.a.width === 42)
  assert.equal(files.get('a').folderId, 'f')
})

it('ignores a file list that is older than the deletion of a folder in another window', async () => {
  put('a')
  put('b', body('b'), { folderId: 'f' })
  const one = await boot('#/f/a')
  const two = await boot('#/f/b')
  let lists = 0
  const wait = pause((method, id) => method === 'GET' && !id && ++lists <= 2) // files and folders
  const late = two.docs.hydrateFromServer()
  await wait.reached
  one.docs.deleteFolder('f')
  await until(() => !files.get('b').folderId)
  broadcast('folder:deleted', { id: 'f' })
  await until(() => lists >= 6) // both windows have asked again
  await settle()
  wait.release()
  await late
  assert.equal(stored().find((f) => f.id === 'b').folderId, undefined)
  two.edit({ width: 42 })
  two.flush()
  await until(() => saved('b').nodes.a.width === 42)
  assert.equal(files.get('b').folderId, undefined)
})

it('waits on Dashboard, without a new file, when no document could be downloaded', async () => {
  put('a'); put('doc_scratchpad')
  hold = async (_, id) => { if (id) throw new TypeError('connection lost') }
  const { store, flush } = await boot('#/f/a')
  assert.equal(store.activeDocumentId(), '')
  assert.equal(store.getState().ui.fileBrowserVisible, true)
  store.toggleFileBrowser(false)
  assert.equal(store.getState().ui.fileBrowserVisible, true)
  flush()
  await until(() => toasts.length)
  assert.deepEqual(toasts, ['Could not open this file'])
  hold = undefined
  await store.openFile('a')
  assert.deepEqual(store.getState().doc, body('a'))
  assert.equal(files.size, 2)
  assert.equal(requests.some((r) => r.method === 'PUT'), false)
})

it('recovers when the connection drops while a body is loading', async () => {
  for (const id of ['a', 'b']) put(id)
  const { store } = await boot('#/f/a')
  const wait = pause((_, id) => id === 'b')
  const opening = store.openFile('b')
  await wait.reached
  online = false
  wait.release()
  await opening
  assert.equal(store.activeDocumentId(), 'a')
  assert.equal(cache.has('openpaper:doc:b'), false)
  online = true
  await store.openFile('b')
  assert.equal(store.activeDocumentId(), 'b')
})

it('keeps the file opened last when an earlier one arrives later, and edits made while waiting', async () => {
  for (const id of ['a', 'b', 'c']) put(id)
  const { store, edit, flush } = await boot('#/f/a')
  const wait = pause((_, id) => id === 'b')
  const opening = store.openFile('b')
  await wait.reached
  edit({ width: 55 })
  await store.openFile('c')
  wait.release()
  await opening
  assert.equal(store.activeDocumentId(), 'c')
  assert.deepEqual(store.getState().doc, body('c'))
  edit({ width: 77 })
  flush()
  await until(() => saved('c').nodes.a.width === 77 && saved('a').nodes.a.width === 55)
  assert.deepEqual(saved('b'), body('b'))
})

it('changes to a file that is only in the index keep its drawing', async () => {
  for (const id of ['a', 'b', 'c', 'd', 'e']) put(id)
  put('gone', body('gone'), { trashed: true })
  const { docs, store } = await boot('#/f/a')
  await store.renameFile('b', 'Renamed')
  await store.moveFile('c', 'folder')
  await store.deleteFile('d')
  await store.duplicateFile('e')
  await store.restoreFile('gone')
  docs.flushPendingPushes()
  await until(() => files.size === 7 && !files.get('gone').trashed && files.get('d').trashed)
  assert.equal(files.get('b').name, 'Renamed')
  assert.equal(files.get('c').folderId, 'folder')
  for (const id of ['b', 'c', 'd', 'e', 'gone']) assert.deepEqual(saved(id), body(id))
  assert.deepEqual([...files.values()].find((f) => f.name === 'e copy').doc, body('e'))
})

it('rechecks only the revision when reopening an unchanged canvas', async () => {
  put('a')
  const { store } = await boot('#/f/a')
  requests.length = 0
  const originalDoc = store.getState().doc
  await store.openFile('a')
  await settle()
  assert.deepEqual(requests.map(r => [r.method, r.id, r.part]), [['GET', 'a', 'rev']])
  assert.equal(store.getState().doc, originalDoc)
})

for (const action of ['reopen', 'switch tabs', 'show window', 'connect']) {
  it(`catches a missed agent update on ${action} without overwriting the server`, async () => {
    put('a')
    put('b')
    const { store } = await boot('#/f/a')
    if (action === 'switch tabs') await store.openFile('b')
    const updated = body('a')
    for (const id of ['second', 'third']) {
      updated.pages[0].artboards.push(id)
      updated.nodes[id] = { ...updated.nodes.board, id, children: [] }
    }
    put('a', updated) // No doc:updated event reached this window.
    if (action === 'show window') document.dispatchEvent(new Event('visibilitychange'))
    else if (action === 'connect') sources[0].onopen()
    else await store.openFile('a')
    await settle()
    assert.deepEqual(store.getState().doc.pages[0].artboards, updated.pages[0].artboards)
    assert.equal(requests.some(r => r.method === 'PUT'), false)
  })
}

it('opens what an agent wrote while the file was only in the index, or cached at an old revision', async () => {
  for (const id of ['a', 'b', 'c']) put(id)
  const { docs, store, edit, flush } = await boot('#/f/a')
  await docs.ensureBody('c')
  for (const id of ['b', 'c']) broadcast('doc:updated', meta(put(id, body(id, 'by agent'), { name: 'New ' + id })))
  await until(() => stored().find((f) => f.id === 'c').name === 'New c')
  // The cached body is still the old one, so its revision may not move.
  assert.equal(stored().find((f) => f.id === 'c').rev, 1)
  assert.equal(cache.get('openpaper:rev:c'), '1')
  for (const id of ['b', 'c']) {
    await store.openFile(id)
    assert.equal(store.getState().doc.nodes.board.name, 'by agent')
    edit({ width: 42 })
    flush()
    await until(() => saved(id).nodes.a.width === 42)
    assert.equal(saved(id).nodes.board.name, 'by agent')
  }
  assert.equal(files.size, 3)
})

it('merges an edit made on an old cached copy instead of saving it over the newer version', async () => {
  for (const id of ['a', 'b']) put(id)
  const { docs, store, edit, flush } = await boot('#/f/a')
  await docs.ensureBody('b')
  put('b', { ...body('b'), nodes: { ...body('b').nodes, b: { ...body('b').nodes.b, width: 99 } } })
  await docs.hydrateFromServer()
  online = false
  await store.openFile('b')
  assert.equal(store.activeDocumentId(), 'b')
  assert.equal(store.getState().doc.nodes.b.width, 10)
  edit({ width: 42 })
  flush()
  await settle()
  online = true
  window.dispatchEvent(new Event('online'))
  await until(() => saved('b').nodes.a.width === 42)
  assert.equal(saved('b').nodes.b.width, 99)
  await until(() => store.getState().doc.nodes.b.width === 99)
  assert.equal(files.size, 2)
})

it('never moves the revision under the open editor, whichever load or refresh finishes late', async () => {
  for (const id of ['a', 'b']) put(id)
  const { docs, store, edit, flush } = await boot('#/f/a')
  sources.length = 0 // No events: only the calls below may notice the change.
  await docs.ensureBody('b')
  put('b', { ...body('b'), nodes: { ...body('b').nodes, b: { ...body('b').nodes.b, width: 99 } } })
  await docs.hydrateFromServer()
  // A thumbnail load fails its first try, the file opens from its cached copy, then loads arrive.
  hold = async (_, id) => { if (id === 'b') throw new TypeError('lost') }
  await store.openFile('b')
  hold = undefined
  docs.loadVisibleBody('b', () => {})
  assert.equal(docs.ensureBody('b'), true)
  await docs.hydrateFromServer() // The Retry button of the offline notice.
  edit({ width: 42 })
  flush()
  await until(() => saved('b').nodes.a.width === 42)
  assert.equal(saved('b').nodes.b.width, 99)
  assert.equal(files.size, 2)
})

it('keeps offline work as a copy when the same layer changed on the server', async () => {
  for (const id of ['a', 'b']) put(id)
  cacheAll()
  online = false
  const offline = await boot('#/f/b')
  offline.edit({ width: 42 })
  offline.flush()
  await settle()
  put('b', body('b', 'server version'))
  online = true
  const { docs } = await boot('#/f/b')
  docs.flushPendingPushes()
  await until(() => files.size === 3)
  assert.equal(saved('b').nodes.board.name, 'server version')
  assert.equal([...files.values()].find((f) => f.name === 'b copy').doc.nodes.a.width, 42)
})

it('handles files deleted on the server: in the index, while loading, and open with unsaved work', async () => {
  for (const id of ['a', 'b', 'c', 'doc_scratchpad']) put(id)
  const { store, edit } = await boot('#/f/a')
  files.delete('b')
  broadcast('doc:deleted', { id: 'b' })
  await until(() => !stored().some((f) => f.id === 'b'))
  files.delete('c')
  await store.openFile('c')
  assert.equal(store.activeDocumentId(), 'a')
  assert.equal(toasts.at(-1), 'Could not open this file')
  edit({ width: 42 })
  files.delete('a')
  const wait = pause((_, id) => id === 'doc_scratchpad')
  broadcast('doc:deleted', { id: 'a' })
  await wait.reached
  // Scratchpad is still loading. No canvas is left to draw on.
  assert.equal(store.activeDocumentId(), '')
  assert.equal(store.getState().ui.fileBrowserVisible, true)
  wait.release()
  await until(() => store.activeDocumentId() === 'doc_scratchpad')
  await until(() => [...files.values()].some((f) => f.name === 'a copy'))
  assert.equal([...files.values()].find((f) => f.name === 'a copy').doc.nodes.a.width, 42)
  assert.equal(files.has('a') || files.has('b') || files.has('c'), false)
})

it('never replaces a Scratchpad that is only on the server with a blank page', async () => {
  put('a')
  put('doc_scratchpad', body('doc_scratchpad'), { trashed: true })
  const { docs, store, edit, flush } = await boot('#/f/a')
  docs.ensureScratchpad()
  assert.equal(docs.readDocRaw('doc_scratchpad'), null)
  await store.openFile('doc_scratchpad')
  assert.equal(store.activeDocumentId(), 'doc_scratchpad')
  edit({ width: 42 })
  flush()
  await until(() => saved('doc_scratchpad').nodes.a.width === 42)
  assert.equal(saved('doc_scratchpad').nodes.board.name, 'doc_scratchpad')
})

for (const order of ['before', 'after']) it(`two windows on one file keep both edits when the second is drawn ${order} the first save is confirmed`, async () => {
  for (const id of ['a', 'b']) put(id)
  const one = await boot('#/f/a')
  const two = await boot('#/f/a')
  one.edit({ width: 42 }, 'a')
  one.store.toggleFileBrowser(true) // saves
  await until(() => saved('a').nodes.a.width === 42)
  if (order === 'after') await until(() => cache.get('openpaper:rev:a') === '2')
  // Window two has not heard of it. Its draft starts from revision 1.
  two.edit({ width: 55 }, 'b')
  online = false
  two.store.toggleFileBrowser(true)
  assert.equal(cache.get('openpaper:rev:a'), '1')
  await settle()
  assert.equal(cache.get('openpaper:rev:a'), '1')
  online = true
  // Window two is gone. A new one finds the draft.
  const three = await boot('#/f/b')
  three.docs.flushPendingPushes()
  await settle()
  const all = [...files.values()].filter((f) => f.id !== 'b').map((f) => f.doc.nodes)
  assert.equal(saved('a').nodes.a.width, 42)
  assert.ok(all.some((nodes) => nodes.b.width === 55))
})

it('a window that took over a draft saves its own edit after the first window saved', async () => {
  for (const id of ['a', 'b']) put(id)
  const one = await boot('#/f/a')
  online = false
  one.edit({ width: 42 }, 'a')
  one.store.toggleFileBrowser(true)
  const two = await boot('#/f/a')
  two.edit({ width: 55 }, 'b')
  const width = () => two.docs.readDocRaw('a') && JSON.parse(two.docs.readDocRaw('a')).nodes.b.width
  await until(() => width() === 55) // autosaved
  // Window one draws on. Its save then raises the revision of the shared draft.
  one.edit({ width: 43 }, 'a')
  one.store.toggleFileBrowser(false)
  one.store.toggleFileBrowser(true)
  await settle()
  online = true
  one.docs.flushPendingPushes()
  one.store.renameFile('a', 'From one')
  one.docs.flushPendingPushes()
  await until(() => cache.get('openpaper:rev:a') === '2')
  window.dispatchEvent(new Event('online'))
  await until(() => [...files.values()].some((f) => f.doc.nodes.b.width === 55), 'the second window never saved')
  assert.ok([...files.values()].some((f) => f.doc.nodes.a.width === 43))
})

for (const state of ['online', 'offline']) it(`a draft of a new file made before its first upload never overwrites that upload, ${state}`, async () => {
  cache.set('paper-canvas-doc-v2', JSON.stringify(body('legacy')))
  online = false
  const one = await boot()
  const two = await boot()
  sources.length = 1 // Window two hears nothing from the server.
  const id = one.store.activeDocumentId()
  assert.equal(two.store.activeDocumentId(), id)
  online = true
  one.edit({ width: 42 }, 'a')
  one.store.toggleFileBrowser(true)
  await until(() => stored().find((f) => f.id === id).rev === 1)
  online = state === 'online'
  two.edit({ width: 55 }, 'a')
  two.store.toggleFileBrowser(true)
  await settle()
  if (!online) {
    online = true
    // Both windows are gone. A new one finds the draft.
    const three = await boot()
    three.docs.flushPendingPushes()
  }
  await until(() => files.size === 2)
  assert.deepEqual([...files.values()].map((f) => f.doc.nodes.a.width).sort(), [42, 55])
})

it('an open file survives eviction by another window', async () => {
  for (const id of ['a', 'b']) put(id)
  const one = await boot('#/f/a')
  cache.delete('openpaper:doc:a'); cache.delete('openpaper:rev:a')
  put('a', { ...body('a'), nodes: { ...body('a').nodes, b: { ...body('a').nodes.b, width: 99 } } })
  await boot('#/f/b')
  assert.equal(stored().find((f) => f.id === 'a').rev, 2)
  await one.store.renameFile('a', 'Renamed')
  one.edit({ width: 42 })
  one.flush()
  await until(() => saved('a').nodes.a.width === 42)
  assert.equal(saved('a').nodes.b.width, 99)
  assert.equal(files.get('a').name, 'Renamed')
  assert.equal(files.size, 2)
})

it('makes only the room it needs, least recently opened first, and never drops unsaved work', async () => {
  const size = 100000
  for (const id of ['a', 'b', 'c', 'd', 'e', 'f', 'g']) put(id, body(id, id, size))
  const { docs, store, edit, flush } = await boot('#/f/a')
  edit({ width: 42 })
  hold = async (method) => { if (method === 'PUT') throw new TypeError('lost') }
  flush() // stays unsaved
  await settle()
  for (const id of ['b', 'c', 'd']) await store.openFile(id)
  await docs.ensureBody('e') // seen, never opened
  await store.openFile('b')
  await store.openFile('d')
  quota = used() + 1000
  const held = () => ['a', 'b', 'c', 'd', 'e', 'f', 'g'].filter((id) => cache.has('openpaper:doc:' + id)).join('')
  assert.equal(held(), 'abcde')
  await docs.ensureBody('f')
  assert.equal(held(), 'abdf') // e, then c for the spare room
  assert.deepEqual(JSON.parse(docs.readDocRaw('e')), saved('e'))
  await docs.ensureBody('g')
  assert.equal(held(), 'abdfg')
  assert.equal(JSON.parse(cache.get('openpaper:doc:a')).nodes.a.width, 42)
  assert.equal(docs.isLocalStorageFull(), false)
  // One that can never fit stays in memory and costs no other offline copy.
  put('huge', body('huge', 'huge', quota))
  await docs.hydrateFromServer()
  await docs.ensureBody('huge')
  assert.equal(held(), 'abdfg')
  assert.equal(cache.has('openpaper:spare'), false)
  assert.equal(docs.isLocalStorageFull(), true)
  assert.deepEqual(JSON.parse(docs.readDocRaw('huge')), saved('huge'))
  hold = undefined
  quota = Infinity
  await docs.hydrateFromServer()
  docs.flushPendingPushes()
  await until(() => saved('a').nodes.a.width === 42)
  assert.equal(files.size, 8)
})
