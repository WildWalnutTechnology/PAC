import { after, beforeEach, it } from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import { createServer } from 'vite'
import { fileURLToPath } from 'node:url'

// Each import starts a fresh app window. The origin's cache survives a reopen.
const cache = new Map()
const writes = []
const original = Object.getOwnPropertyDescriptors(globalThis)
const index = 'openpaper:docs'
const current = 'openpaper:current-doc'
const scratch = 'doc_scratchpad'
const blank = { pages: [{ id: 'page_main', name: 'Page 1', artboards: [] }], nodes: {} }
const item = (id) => ({ id, name: id === scratch ? 'Scratchpad' : 'Untitled', updatedAt: 10 })
let vite
let catalog
let getBody
let putOK

beforeEach(() => {
  cache.clear()
  writes.length = 0
  catalog = []
  getBody = () => new Response(null, { status: 503 })
  putOK = true
})

after(async () => {
  await vite?.close()
  for (const key of ['localStorage', 'window', 'navigator', 'document', 'fetch', 'requestAnimationFrame', 'EventSource']) {
    if (original[key]) Object.defineProperty(globalThis, key, original[key])
    else delete globalThis[key]
  }
})

async function boot(ua = 'Macintosh PAC-iPhone/1.0', query = '?pac_layout=phone') {
  await vite?.close()
  vite = await createServer({
    root: fileURLToPath(new URL('../', import.meta.url)),
    configFile: false,
    server: { middlewareMode: true, ws: false, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  })
  const window = Object.assign(new EventTarget(), {
    location: new URL('http://unit.invalid/' + query),
    setTimeout: () => 1, clearTimeout() {}, setInterval() {},
    matchMedia: () => ({ matches: false }),
  })
  const env = {
    window,
    navigator: { userAgent: ua },
    document: Object.assign(new EventTarget(), {
      baseURI: window.location.href, documentElement: { lang: 'zh' },
    }),
    EventSource: undefined,
    requestAnimationFrame: () => 1,
    localStorage: {
      getItem: key => cache.get(key) ?? null,
      setItem: (key, value) => cache.set(key, String(value)),
      removeItem: key => cache.delete(key),
    },
    fetch: async (url, init = {}) => {
      const path = url.pathname
      if (path === '/api/docs') return Response.json({ docs: catalog })
      if (path === '/api/folders') return Response.json({ folders: [] })
      const id = path.split('/').pop()
      if (!init.method || init.method === 'GET') return getBody(id)
      writes.push({ id, method: init.method, ...JSON.parse(init.body) })
      return putOK ? Response.json({ id, rev: 1 }) : new Response(null, { status: 409 })
    },
  }
  for (const [key, value] of Object.entries(env)) Object.defineProperty(globalThis, key, { value, configurable: true })
  const docs = await vite.ssrLoadModule('/src/model/docs')
  await docs.hydrateFromServer()
  const store = await vite.ssrLoadModule('/src/model/store.ts')
  assert.equal(docs.currentDocId(), store.activeDocumentId())
  store.startPersistence()
  store.startServerSync()
  assert.equal(store.getState().ui.fileBrowserVisible, !window.location.hash)
  docs.currentDocName()
  docs.listDocs()
  window.dispatchEvent(new Event('focus'))
  return { docs, store }
}

async function leave() {
  window.dispatchEvent(new Event('pagehide'))
  window.dispatchEvent(new Event('beforeunload'))
  await setImmediate()
}

it('opening an empty iPhone library repeatedly does not seed a file, a tab or an upload', async () => {
  for (let visit = 0; visit < 3; visit++) {
    const { docs } = await boot()
    await docs.hydrateFromServer()
    await leave()
    assert.deepEqual(docs.listDocs(), [])
    for (const key of [index, current, 'openpaper:tabs', docs.docKey(scratch)]) assert.equal(cache.has(key), false, key)
    assert.deepEqual(writes, [])
  }
})

it('missing or unreadable bodies never produce another Untitled, and a later open retries the requested file', async () => {
  catalog = [item('a'), item(scratch)]
  cache.set(index, JSON.stringify(catalog))
  cache.set(current, 'a')
  cache.set('openpaper:doc:' + scratch, 'broken')
  for (let visit = 0; visit < 2; visit++) {
    const { docs, store } = await boot('iPhone', '')
    await store.openFile('a')
    await leave()
    assert.equal(cache.get(index), JSON.stringify(catalog))
    assert.equal(cache.get(current), 'a')
    assert.equal(docs.readDocRaw(scratch), 'broken')
    assert.deepEqual(writes, [])
    if (visit === 1) {
      // The new request belongs to a restored page. pagehide cancels reads.
      window.dispatchEvent(new Event('pageshow'))
      getBody = id => Response.json({ ...item(id), doc: blank, rev: 1 })
      await store.openFile('a')
      assert.equal(store.activeDocumentId(), 'a')
      assert.equal(store.getState().ui.fileBrowserVisible, false)
    }
  }
})

it('an old unsynced empty file stays in place, while an intentional new file retries a failed write', async () => {
  cache.set(index, JSON.stringify([item('existing')]))
  cache.set('openpaper:doc:existing', JSON.stringify(blank))
  const { docs, store } = await boot()
  docs.flushPendingPushes()
  await setImmediate()
  assert.deepEqual(writes, [])
  assert.equal(docs.listDocs()[0].id, 'existing')
  putOK = false
  store.createFile()
  const id = store.activeDocumentId()
  assert.notEqual(id, 'existing')
  docs.flushPendingPushes()
  await setImmediate()
  putOK = true
  await docs.hydrateFromServer()
  await leave()
  assert.deepEqual(writes.map(w => [w.method, w.id]), [['PUT', id], ['PUT', id]])
  assert.equal(docs.readDocRaw('existing'), JSON.stringify(blank))
})

it('a library refresh preserves archived files and does not suppress real edits named Untitled', async () => {
  catalog = [{ ...item(scratch), trashed: true, rev: 2 }]
  const files = [item('drawing'), ...catalog]
  const drawing = { ...blank, pages: [{ ...blank.pages[0], name: 'Work in progress' }] }
  cache.set(index, JSON.stringify(files))
  cache.set(current, scratch)
  cache.set('openpaper:rev:' + scratch, '2')
  cache.set('openpaper:doc:drawing', JSON.stringify(drawing))
  await boot()
  await leave()
  assert.deepEqual(JSON.parse(cache.get(index)), [{ ...files[0], rev: 1 }, files[1]])
  assert.equal(cache.get(current), scratch)
  assert.deepEqual(writes.map(w => [w.id, w.doc]), [['drawing', drawing]])
})

it('a failed explicit blank save remains retryable after the app closes, without retrying unrelated drafts', async () => {
  cache.set(index, JSON.stringify([item('old')]))
  cache.set('openpaper:doc:old', JSON.stringify(blank))
  const { store } = await boot()
  putOK = false
  store.createFile()
  const id = store.activeDocumentId()
  await leave()
  assert.deepEqual(writes.map(w => w.id), [id])
  putOK = true
  await boot()
  await leave()
  assert.deepEqual(writes.map(w => w.id), [id, id])
  assert.equal(cache.has('openpaper:pending-blank:' + id), false)
  catalog = [{ ...item(id), rev: 1, updatedAt: Date.now() }]
  await boot()
  await leave()
  assert.deepEqual(writes.map(w => w.id), [id, id])
})

it('opening Scratchpad is explicit, and a deep link still enters its own document', async () => {
  const { store } = await boot()
  await store.openFile(scratch)
  assert.equal(store.activeDocumentId(), scratch)
  assert.equal(store.getState().ui.fileBrowserVisible, false)
  await leave()
  assert.deepEqual(writes, [])
  catalog = [{ ...item('remote'), rev: 1 }]
  getBody = id => Response.json({ ...item(id), doc: blank, rev: 1 })
  const linked = await boot('iPhone', '?pac_layout=phone#/f/remote')
  assert.equal(linked.store.activeDocumentId(), 'remote')
  assert.equal(linked.store.getState().ui.fileBrowserVisible, false)
})

it('restoration and JSON import still persist their own files from the iPhone library', async () => {
  catalog = [{ ...item('archived'), trashed: true }]
  const { docs, store } = await boot()
  assert.deepEqual(writes, [])
  getBody = id => Response.json({ ...item(id), trashed: true, doc: blank, rev: 1 })
  await store.restoreFile('archived')
  document.createElement = () => ({
    files: [{ name: 'Sample.json', text: async () => JSON.stringify(blank) }],
    click() { this.onchange() },
  })
  assert.equal(await store.importFileJson(), true)
  await leave()
  // The active file flushes before other pending writes at pagehide.
  assert.deepEqual(writes.map(w => [w.id, w.name, w.trashed]), [[store.activeDocumentId(), 'Sample', false], ['archived', 'Untitled', false]])
  assert.equal(docs.currentDocName(), 'Sample')
})

it('iPad and desktop keep the existing scratchpad initialization', async () => {
  for (const [ua, query] of [['Macintosh PAC-iPad/1.0', '?pac_layout=phone'], ['Macintosh', '']]) {
    cache.clear()
    const { store } = await boot(ua, query)
    assert.equal(store.activeDocumentId(), scratch)
    assert.equal(cache.get(current), scratch)
  }
})
