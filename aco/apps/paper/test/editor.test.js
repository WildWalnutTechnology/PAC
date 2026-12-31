import { after, before, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'vite'
import { fileURLToPath } from 'node:url'

// Exercise the same TS modules as the browser without starting a listener or
// requiring a global TypeScript loader. Node's test runner isolates this file.
const storage = new Map()
// Optional quota (total key+value chars) that makes setItem throw, like a full browser store.
let storageQuota = Infinity
const quotaExceeded = () => Object.assign(new Error('storage quota exceeded'), { name: 'QuotaExceededError' })
const storageSize = () => {
  let size = 0
  for (const [key, value] of storage) size += key.length + value.length
  return size
}
const windowEvents = new EventTarget()
const browser = {
  localStorage: {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => {
      const previous = storage.has(key) ? storage.get(key) : null
      storage.set(key, String(value))
      if (storageSize() > storageQuota) {
        if (previous === null) storage.delete(key)
        else storage.set(key, previous)
        throw quotaExceeded()
      }
    },
    removeItem: (key) => storage.delete(key),
  },
  window: Object.assign(windowEvents, { location: new URL('http://localhost/app/'), setTimeout: () => 1, clearTimeout: () => {} }),
  document: { baseURI: 'http://localhost/app/' },
}
const original = Object.getOwnPropertyDescriptors(globalThis)
let vite, docs, tabs, links, model, color, hitTest, selectionTarget, measures

it('uses the same explicit phone boundary for editor controls and panel availability', async () => {
  const { isDesignPhone } = await vite.ssrLoadModule('/src/phone/layout.ts')
  assert.equal(isDesignPhone('Macintosh', 'phone', false, 1024), true)
  assert.equal(isDesignPhone('Macintosh PAC-iPhone/1', null, false, 932), true)
  assert.equal(isDesignPhone('Macintosh PAC-iPad/1', 'phone', true, 390), false)
  assert.equal(isDesignPhone('iPad', null, true, 390), false)
  assert.equal(isDesignPhone('Macintosh', null, true, 390), false)
  assert.equal(isDesignPhone('iPhone', null, false, 932), true)
  assert.equal(isDesignPhone('Android', null, true, 390), true)
  assert.equal(isDesignPhone('Android', null, true, 768), false)
  for (const ua of ['Windows NT 10.0', 'X11; Linux x86_64', 'CrOS x86_64']) {
    assert.equal(isDesignPhone(ua, null, true, 390), false, ua)
  }
  assert.equal(isDesignPhone('Android', null, true, 0), false)
  assert.equal(isDesignPhone('Android', null, true, 500), true)
  assert.equal(isDesignPhone('Android', null, true, 501), false)
  assert.equal(isDesignPhone('Android', null, false, 390), false)
})

before(async () => {
  vite = await createServer({
    root: fileURLToPath(new URL('../', import.meta.url)),
    configFile: false,
    server: { middlewareMode: true, ws: false, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  })
  for (const [key, value] of Object.entries(browser)) {
    Object.defineProperty(globalThis, key, { value, configurable: true })
  }
  docs = await vite.ssrLoadModule('/src/model/docs.ts')
  tabs = await vite.ssrLoadModule('/src/model/tabs.ts')
  links = await vite.ssrLoadModule('/src/model/links.ts')
  model = await vite.ssrLoadModule('/src/model/doc.ts')
  color = await vite.ssrLoadModule('/src/model/color.ts')
  const canvas = await vite.ssrLoadModule('/src/canvas/hitTest.ts')
  hitTest = canvas.hitTest
  selectionTarget = canvas.selectionTarget
  measures = await vite.ssrLoadModule('/src/canvas/measure.ts')
})

beforeEach(() => {
  storage.clear()
  storageQuota = Infinity
})

after(async () => {
  for (const key of Object.keys(browser)) {
    if (original[key]) Object.defineProperty(globalThis, key, original[key])
    else delete globalThis[key]
  }
  await vite?.close()
})

describe('Touch editing', () => {
  it('anchors a pinch to the artwork and consumes the trailing finger without drawing', async () => {
    const { CanvasTouches } = await vite.ssrLoadModule('/src/canvas/touch.ts')
    const touches = new CanvasTouches()
    const camera = { x: 20, y: 60, scale: 2 }
    const finger = (pointerId, x, y) => ({ pointerId, clientX: x, clientY: y })
    const first = finger(1, 50, 100)
    touches.down(first, { x: 50, y: 100 }, camera)
    assert.equal(touches.move(finger(1, 53, 100), { x: 53, y: 100 }), undefined)
    touches.down(finger(2, 153, 100), { x: 153, y: 100 }, camera)
    // The original center (103, 100) is (41.5, 20) in design coordinates.
    touches.move(finger(1, 10, 80), { x: 10, y: 80 })
    const next = touches.move(finger(2, 210, 80), { x: 210, y: 80 }).camera
    assert.deepEqual(next, { x: -56, y: 0, scale: 4 })
    assert.equal(touches.up(2, next), undefined)
    assert.equal(touches.move(first, { x: 50, y: 100 }), undefined)
    assert.equal(touches.up(1, next), undefined)
    touches.down(first, { x: 50, y: 100 }, next)
    assert.equal(touches.up(1, next).tap, first)
  })

  it('rolls back a drag interrupted by a second finger without spending an undo step', async () => {
    const { CanvasTouches } = await vite.ssrLoadModule('/src/canvas/touch.ts')
    const store = await vite.ssrLoadModule('/src/model/store.ts')
    const { camera, doc } = store.getState()
    const touches = new CanvasTouches()
    const start = { pointerId: 1, clientX: 5, clientY: 5 }
    touches.down(start, { x: 5, y: 5 }, camera)
    assert.equal(touches.move({ ...start, clientX: 45 }, { x: 45, y: 5 }).start, start)
    store.beginTransaction()
    store.mutateDoc((draft) => { draft.name = 'Preview' })
    assert.equal(touches.down({ pointerId: 2 }, { x: 100, y: 5 }, camera), true)
    store.cancelTransaction()
    assert.equal(store.getState().doc, doc)
    assert.equal(store.canUndo(), false)
    touches.clear()
    assert.equal(touches.active, false)
    assert.equal(touches.up(1, camera), undefined)
  })

  it('fits a selection into the remaining canvas above a landscape keyboard', async () => {
    const { fitBounds } = await vite.ssrLoadModule('/src/canvas/camera.ts')
    const viewport = { width: 768, height: 140, left: 0, right: 0, top: 0, bottom: 0 }
    const camera = fitBounds({ x: 0, y: 0, width: 100, height: 100 }, viewport, 120)
    assert.ok(camera.scale >= 1 && camera.scale < 1.4)
    assert.equal(camera.y + 50 * camera.scale, 70)
  })

  it('publishes history changes at the end of a gesture, including undo and redo', async () => {
    const store = await vite.ssrLoadModule('/src/model/store.ts')
    const original = store.getState().doc
    const changes = []
    const unsub = store.subscribe(() => changes.push([store.canUndo(), store.canRedo()]))
    try {
      store.beginTransaction()
      store.mutateDoc((doc) => { doc.name = 'New title' })
      store.endTransaction(true)
      assert.deepEqual(changes.at(-1), [true, false])
      store.undo()
      assert.equal(store.getState().doc, original)
      assert.deepEqual(changes.at(-1), [false, true])
      store.redo()
      assert.equal(store.getState().doc.name, 'New title')
      assert.deepEqual(changes.at(-1), [true, false])
      store.undo()
      store.beginTransaction()
      store.endTransaction(false)
      assert.deepEqual(changes.at(-1), [false, true])
    } finally {
      unsub()
    }
  })

  it('opens one panel for a portrait tablet and leaves wide desktop panels alone', async () => {
    const store = await vite.ssrLoadModule('/src/model/store.ts')
    const previous = window.matchMedia
    try {
      window.matchMedia = (query) => ({ matches: query.includes('any-pointer: coarse') && query.includes('959px') })
      store.setTool('frame')
      assert.equal(store.getState().ui.compactPanel, 'right')
      store.setUI({ compactPanel: 'left' })
      assert.equal(store.getState().ui.compactPanel, 'left')
      window.matchMedia = () => ({ matches: false })
      store.setTool('comment')
      assert.equal(store.getState().ui.compactPanel, null)
      store.setUI({ compactPanel: 'left' })
      assert.equal(store.getState().ui.compactPanel, null)
    } finally {
      window.matchMedia = previous
    }
  })
})

describe('Dashboard and file navigation', () => {
  it('merges independent edits and metadata, but keeps conflicting or invalid combinations separate', async () => {
    const { mergeRevisions } = await vite.ssrLoadModule('/src/model/merge.ts')
    const board = { id: 'f', parentId: null, children: ['label'], kind: 'frame', name: 'Frame', width: 440 }
    const label = { id: 'label', parentId: 'f', children: [], kind: 'text', text: 'Original' }
    const doc = (f = board, text = label) => JSON.stringify({ pages: [{ id: 'p', artboards: ['f'] }], nodes: { f, label: text } })
    const base = { rev: 3, raw: doc(), name: 'Store', trashed: false }
    const local = { ...base, raw: doc({ ...board, width: 390 }) }
    const remote = { ...base, rev: 4, name: 'Shop', raw: doc(board, { ...label, text: 'Changed' }) }
    const merged = mergeRevisions(base, local, remote)
    assert.equal(merged.name, 'Shop')
    assert.equal(merged.rev, 4)
    assert.equal(JSON.parse(merged.raw).nodes.f.width, 390)
    assert.equal(JSON.parse(merged.raw).nodes.label.text, 'Changed')
    assert.equal(mergeRevisions(base, local, { ...remote, raw: doc({ ...board, width: 720 }) }), undefined)
    assert.equal(mergeRevisions(base, local, { ...remote, trashed: true }), undefined)
    assert.equal(mergeRevisions(base, local, { ...remote, raw: doc(board, { ...label, parentId: null }) }), undefined)
    assert.equal(mergeRevisions(undefined, local, remote), undefined)
  })

  it('starts with a reusable blank Scratchpad and never seeds sample layers', () => {
    const [scratchpad] = docs.ensureIndex()
    docs.ensureScratchpad()
    assert.equal(scratchpad.id, docs.SCRATCHPAD)
    assert.equal(docs.listDocs().length, 1)
    const doc = JSON.parse(docs.readDocRaw(scratchpad.id))
    assert.deepEqual(doc, { pages: [{ id: 'page_main', name: 'Page 1', artboards: [] }], nodes: {} })
    assert.deepEqual(tabs.listTabs(), [])
  })

  it('keeps legacy designs when creating Scratchpad', () => {
    const legacy = JSON.stringify({ artboards: ['old'], nodes: { old: { id: 'old' } } })
    localStorage.setItem('paper-canvas-doc-v1', legacy)
    const [file] = docs.ensureIndex()
    docs.ensureScratchpad()
    assert.notEqual(file.id, docs.SCRATCHPAD)
    assert.equal(docs.readDocRaw(file.id), legacy)
    assert.equal(docs.listDocs().length, 2)
  })

  it('rejects missing layers and recursive instances before opening an imported file', () => {
    const doc = model.blankDoc()
    doc.pages[0].artboards.push('board')
    doc.nodes.board = { id: 'board', kind: 'frame', children: ['label'], parentId: null }
    assert.equal(model.isValidDesignTree(doc), false)
    doc.nodes.label = { id: 'label', kind: 'text', children: [], parentId: 'board' }
    assert.equal(model.isValidDesignTree(doc), true)
    doc.nodes.label.kind = 'instance'
    doc.nodes.label.instanceOf = 'board'
    assert.equal(model.isValidDesignTree(doc), false)
  })

  it('keeps older unlisted root labels, but rejects ambiguous pages or incomplete and cyclic trees', () => {
    const doc = model.blankDoc()
    const page = doc.pages[0]
    doc.nodes[1] = { id: '1', kind: 'text', children: [], parentId: null }
    assert.equal(model.isValidDesignTree(doc), true)
    for (const pages of [[], [page, page], [{ ...page, divider: true }], [{ ...page, artboards: [1] }]]) {
      assert.equal(model.isValidDesignTree({ ...doc, pages }), false)
    }
    doc.nodes.a = { id: 'a', kind: 'frame', children: [], parentId: '1' }
    assert.equal(model.isValidDesignTree(doc), false)
    doc.nodes.a.parentId = 'a'
    doc.nodes.a.children.push('a')
    assert.equal(model.isValidDesignTree(doc), false)
    doc.nodes.a = { id: 'a', kind: 'instance', children: [], parentId: null, instanceOf: 1 }
    assert.equal(model.isValidDesignTree(doc), false)
    doc.nodes.a.instanceOf = '1'
    assert.equal(model.isValidDesignTree(doc), true)
  })

  it('keeps the current window bound to its own file and accepts old page links', () => {
    docs.setCurrentDocId('file/a')
    localStorage.setItem('openpaper:current-doc', 'other-window')
    const link = links.pageHash('Page 1', '中文/a')
    assert.deepEqual(links.parseHash(link), { docId: 'file/a', pageId: 'Page 1', nodeId: '中文/a' })
    assert.deepEqual(links.parseHash('#/p/old/n/shape'), { docId: null, pageId: 'old', nodeId: 'shape' })
    assert.deepEqual(links.parseHash('#/f/%xx'), { docId: null, pageId: null, nodeId: null })
  })

  it('copies a file reference without the gateway session and resolves its page and layer', () => {
    const old = window.location
    try {
      window.location = new URL('https://workspace.example/pac/app/pac.paper/~s/temporary/?ticket=private')
      docs.setCurrentDocId('file/a')
      const link = links.nodeLink('Page 1', '中文/a')
      assert.equal(link, 'pac.paper#/f/file%2Fa/p/Page%201/n/%E4%B8%AD%E6%96%87%2Fa')
      assert.deepEqual(links.readProjectLink(link), { docId: 'file/a', pageId: 'Page 1', nodeId: '中文/a' })
      assert.equal(links.readProjectLink('pac.paper#/f/%xx'), null)
      assert.equal(links.readProjectLink('https://example.org/#/f/random'), null)
    } finally {
      window.location = old
    }
  })

  it('reorders tabs without duplicates and drops archived files', () => {
    for (const id of ['a', 'b', 'c', 'a']) tabs.ensureTab(id)
    tabs.moveTab('c', 0)
    assert.deepEqual(tabs.listTabs(), ['c', 'a', 'b'])
    assert.deepEqual(tabs.pruneTabs(new Set(['a', 'c'])), ['c', 'a'])
    assert.deepEqual(tabs.closeTab('a'), ['c'])
    assert.deepEqual(tabs.closeTab('c'), [])
  })

  it('merges a delayed catalog response without losing a file created or edited in the meantime', async (t) => {
    const meta = { id: 'remote', name: 'Remote', rev: 2, updatedAt: 1000, trashed: false }
    const requested = Promise.withResolvers()
    const response = Promise.withResolvers()
    t.mock.method(globalThis, 'fetch', async (url) => {
      if (url.pathname === '/app/api/docs') return Response.json({ docs: [meta] })
      if (url.pathname === '/app/api/folders') return Response.json({ folders: [] })
      assert.equal(url.pathname, '/app/api/docs/remote')
      requested.resolve()
      return response.promise
    })
    const pending = docs.hydrateFromServer()
    assert.equal(await pending, true)
    const body = docs.ensureBody(meta.id)
    await requested.promise
    const created = docs.createDocMeta('New design', model.blankDoc())
    const local = JSON.stringify({ ...model.blankDoc(), comments: [{ id: 'just-added' }] })
    docs.writeDocRaw(meta.id, local)
    response.resolve(Response.json({ ...meta, doc: model.blankDoc() }))
    assert.equal(await body, true)
    assert.equal(docs.readDocRaw(meta.id), local)
    assert.deepEqual(new Set(docs.listDocs().map((file) => file.id)), new Set([created.id, meta.id]))
  })
})

describe('saving when leaving the page', () => {
  it('reserves a shared keepalive budget in UTF-8 bytes and returns it even after a failed save', async (t) => {
    const { remotePutDoc } = await vite.ssrLoadModule('/src/model/remote.ts')
    const flags = []
    const delayed = Promise.withResolvers()
    t.mock.method(globalThis, 'fetch', async (url, init) => {
      flags.push(init.keepalive)
      if (url.pathname.endsWith('/first')) return delayed.promise
      return Response.json({ rev: 2 })
    })
    const put = (id, count) => remotePutDoc(id, { doc: { ...model.blankDoc(), notes: '文'.repeat(count) } }, 1)
    const first = put('first', 12000)
    await put('concurrent', 12000)
    await put('small', 100)
    delayed.reject(new Error('offline'))
    await assert.rejects(first, /offline/)
    await put('later', 12000)
    await put('large', 24000)
    assert.deepEqual(flags, [true, false, true, true, false])
  })

  it('aborts obsolete reads on pagehide, keeps writes alive and resumes reads on pageshow', async (t) => {
    const remote = await vite.ssrLoadModule('/src/model/remote.ts')
    const signals = []
    t.mock.method(globalThis, 'fetch', async (_url, init) => {
      assert.equal(init.keepalive, true)
      signals.push(init.signal)
      return Response.json({ rev: 2 })
    })
    const get = remote.remoteRev('A')
    const save = remote.remotePutDoc('A', { doc: model.blankDoc() }, 1)
    try {
      window.dispatchEvent(new Event('pagehide'))
      assert.deepEqual(signals.map(signal => signal.aborted), [true, false])
      await assert.rejects(remote.remoteRev('B'), { name: 'AbortError' })
    } finally {
      window.dispatchEvent(new Event('pageshow'))
    }
    await Promise.all([get, save, remote.remoteRev('C')])
    assert.deepEqual(signals.map(signal => signal.aborted), [true, false, false])
  })
})

describe('localStorage quota fallback', () => {
  const docA = { pages: [{ id: 'page_main', name: 'Page 1', artboards: ['a1'] }], nodes: { a1: { id: 'a1', kind: 'frame', children: [], parentId: null } } }
  const rawA = JSON.stringify(docA)
  const seedIndex = (...ids) => localStorage.setItem('openpaper:docs', JSON.stringify(ids.map((id) => ({ id, name: id, updatedAt: 1 }))))
  const seedDoc = (id, raw, rev) => {
    localStorage.setItem(`openpaper:doc:${id}`, raw)
    localStorage.setItem(`openpaper:rev:${id}`, String(rev))
  }

  it('keeps a pulled body in memory and drops the stale copy when storage is full', async (t) => {
    seedIndex('A')
    seedDoc('A', JSON.stringify({ stale: true }), 1)
    docs.setCurrentDocId('A')
    storageQuota = 200
    t.mock.method(globalThis, 'fetch', async (url) => {
      assert.equal(url.pathname, '/app/api/docs/A')
      return Response.json({ id: 'A', name: 'A', rev: 2, updatedAt: 2, trashed: false, doc: docA })
    })
    const pulled = await docs.pullDocBody({ id: 'A' })
    assert.ok(pulled)
    assert.deepEqual(pulled.doc, docA)
    assert.equal(docs.readDocRaw('A'), rawA)
    assert.equal(storage.has('openpaper:doc:A'), false)
    assert.equal(storage.has('openpaper:rev:A'), false)
    assert.equal(docs.isLocalStorageFull(), true)
  })

  it('evicts a synced non-current doc to make room for a pulled body', async (t) => {
    const bigB = JSON.stringify({ ...docA, pad: 'B'.repeat(2000) })
    t.mock.method(globalThis, 'fetch', async (url) => {
      if (url.pathname === '/app/api/docs/B') {
        return Response.json({ id: 'B', name: 'B', rev: 1, updatedAt: 1, trashed: false, doc: JSON.parse(bigB) })
      }
      assert.equal(url.pathname, '/app/api/docs/A')
      return Response.json({ id: 'A', name: 'A', rev: 2, updatedAt: 2, trashed: false, doc: docA })
    })
    await docs.pullDocBody({ id: 'B' })
    assert.equal(storage.has('openpaper:doc:B'), true)
    seedDoc('A', JSON.stringify({ stale: true }), 1)
    docs.setCurrentDocId('A')
    // Room for the index, current-doc pointer and A's body only once B is gone.
    storageQuota = 400 + rawA.length
    const pulled = await docs.pullDocBody({ id: 'A' })
    assert.ok(pulled)
    assert.deepEqual(pulled.doc, docA)
    assert.equal(storage.has('openpaper:doc:B'), false)
    assert.equal(storage.has('openpaper:rev:B'), false)
    assert.equal(storage.get('openpaper:doc:A'), rawA)
    assert.equal(storage.get('openpaper:rev:A'), '2')
  })

  it('never evicts a doc with a queued push', async (t) => {
    const bigB = JSON.stringify({ ...docA, pad: 'B'.repeat(2000) })
    t.mock.method(globalThis, 'fetch', async (url) => {
      if (url.pathname === '/app/api/docs/B') {
        return Response.json({ id: 'B', name: 'B', rev: 1, updatedAt: 1, trashed: false, doc: JSON.parse(bigB) })
      }
      assert.equal(url.pathname, '/app/api/docs/A')
      return Response.json({ id: 'A', name: 'A', rev: 2, updatedAt: 2, trashed: false, doc: docA })
    })
    await docs.pullDocBody({ id: 'B' })
    seedIndex('B', 'C', 'A')
    docs.writeDocRaw('C', JSON.stringify({ draft: 'C'.repeat(100) }))
    seedDoc('A', JSON.stringify({ stale: true }), 1)
    docs.setCurrentDocId('A')
    storageQuota = 400 + rawA.length
    await docs.pullDocBody({ id: 'A' })
    assert.equal(storage.has('openpaper:doc:C'), true)
    assert.equal(storage.get('openpaper:doc:C'), JSON.stringify({ draft: 'C'.repeat(100) }))
  })

  it('pushes the memory-only body once a queued write flushes', async (t) => {
    seedIndex('A')
    seedDoc('A', JSON.stringify({ stale: true }), 1)
    docs.setCurrentDocId('A')
    storageQuota = 200
    let putBody = null
    t.mock.method(globalThis, 'fetch', async (url, init) => {
      assert.equal(url.pathname, '/app/api/docs/A')
      if (init?.method === 'PUT') {
        putBody = JSON.parse(init.body)
        return Response.json({ id: 'A', name: 'A', rev: 3, updatedAt: 3, trashed: false })
      }
      return Response.json({ id: 'A', name: 'A', rev: 2, updatedAt: 2, trashed: false, doc: docA })
    })
    await docs.pullDocBody({ id: 'A' })
    const edited = JSON.stringify({ ...docA, edited: true })
    docs.writeDocRaw('A', edited)
    docs.flushPendingPushes()
    await new Promise((resolve) => setTimeout(resolve, 10))
    assert.equal(JSON.stringify(putBody.doc), edited)
  })
})

describe('Canvas selection and color', () => {
  it('enters one layer per click and keeps the pressed parent for drags', () => {
    const doc = model.blankDoc()
    for (const [id, parentId] of Object.entries({
      board: null, card: 'board', button: 'card', label: 'button',
      icon: 'card', glyph: 'icon', other: 'board', title: 'other',
    })) doc.nodes[id] = { id, parentId, kind: 'frame' }

    assert.deepEqual(selectionTarget(doc, 'label', [], false), { press: 'card', click: 'card' })
    assert.deepEqual(selectionTarget(doc, 'label', ['card'], false), { press: 'card', click: 'button' })
    assert.deepEqual(selectionTarget(doc, 'label', ['button'], false), { press: 'button', click: 'label' })
    assert.equal(selectionTarget(doc, 'label', ['label'], false).click, 'label')
    assert.equal(selectionTarget(doc, 'glyph', ['button'], false).click, 'icon')
    assert.equal(selectionTarget(doc, 'title', ['button'], false).click, 'other')
    assert.deepEqual(selectionTarget(doc, 'label', ['button', 'icon'], false), { press: 'button', click: 'button' })
    assert.equal(selectionTarget(doc, 'glyph', ['icon', 'title'], false).press, 'icon')
    assert.equal(selectionTarget(doc, 'title', ['icon', 'title'], false).press, 'title')
    assert.deepEqual(selectionTarget(doc, 'label', [], true), { press: 'label', click: 'label' })
  })

  it('picks loose shapes and their visible interiors while leaving empty frames available for marquee', () => {
    const doc = model.blankDoc()
    const page = doc.pages[0]
    const rect = { x: 0, y: 0, width: 100, height: 50 }
    page.artboards = ['frame', 'ellipse']
    for (const id of page.artboards) doc.nodes[id] = { id, kind: id, parentId: null, children: [], visible: true }
    measures.setMeasures(new Map(page.artboards.map((id) => [id, rect])))
    assert.equal(hitTest(doc, page.id, 50, 25), 'ellipse')
    assert.equal(hitTest(doc, page.id, 1, 1), null)
    doc.nodes.ellipse.locked = true
    assert.equal(hitTest(doc, page.id, 50, 25), null)
    doc.nodes.ellipse.locked = false
    doc.nodes.ellipse.kind = 'rect'
    assert.equal(hitTest(doc, page.id, 1, 1), 'ellipse')
  })

  it('round-trips OKLCH, preserves P3 channels and rejects invalid numbers', () => {
    const rgb = color.parseColor('#111113')
    const { l, c, h } = color.rgbToOklch(rgb)
    assert.equal(color.rgbaToHex(color.parseColor(`oklch(${l} ${c} ${h})`)), '#111113')
    const p3 = 'color(display-p3 1 0.2 0 / 68%)'
    const rgba = color.parseColor(p3)
    const channels = color.displayP3Channels(p3, rgba)
    assert.equal(color.displayP3Color({ ...channels, a: rgba.a }), p3)
    assert.equal(color.parseColor('rgb(10 bad 5)'), null)
    assert.equal(color.parseColor('oklch(bad 0 30)'), null)
  })
})

it('phone action sheets preserve each command and disabled state when grouping layers', async () => {
  const { phoneGroups } = await vite.ssrLoadModule('/src/ui/menuStore.ts')
  const commands = ['Edit', 'Bring forward', 'Send back', 'Align', 'Delete'].map((label) => ({
    type: 'item', label, onSelect() {}, disabled: label === 'Align',
  }))
  const sep = { type: 'separator' }
  const pages = []
  const main = phoneGroups([
    commands[0], { ...sep, phoneGroup: ['Arrange', '排列'] }, commands[1], commands[2],
    { ...sep, phoneGroup: ['Alignment', '对齐'] }, commands[3], sep, commands[4],
  ], (title, items) => pages.push([title, items]))
  assert.deepEqual(main.map((item) => item.label), ['Edit', 'Arrange', 'Alignment', undefined, 'Delete'])
  main[1].onSelect()
  main[2].onSelect()
  assert.deepEqual(pages, [
    [['Arrange', '排列'], commands.slice(1, 3)],
    [['Alignment', '对齐'], [commands[3]]],
  ])
  assert.equal(pages[1][1][0].disabled, true)
})
