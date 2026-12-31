import { after, before, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'openpaper-api-'))
process.env.OPENPAPER_DATA_DIR = TMP_DIR

const { createAppServer } = await import('../server/index.mjs')
const { requestBrowserScreenshot } = await import('../server/bridge.mjs')
const store = await import('../server/db.mjs')

let server
let baseUrl

before(async () => {
  server = createAppServer()
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const addr = server.address()
  baseUrl = `http://127.0.0.1:${addr.port}`
})

after(async () => {
  server?.closeAllConnections?.()
  if (server) await new Promise((resolve) => server.close(resolve))
  try {
    store.db.close()
  } catch { /* ignore */ }
  fs.rmSync(TMP_DIR, { recursive: true, force: true })
})

async function reqJson(urlPath, opts = {}) {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    ...opts,
    headers: { 'content-type': 'application/json', ...(opts.headers ?? {}) },
  })
  return { status: res.status, data: await res.json() }
}

describe('SQLite DB, HTTP REST API, SSE & Screenshot Bridge', () => {
  it('supports health, docs CRUD, revisions history, and folders CRUD', async () => {
    const h = await reqJson('/healthz')
    assert.equal(h.status, 200)
    assert.equal(h.data.ok, true)

    const sampleDoc = { version: 1, pages: [{ id: 'pg_1', name: 'Page 1', artboards: [] }], nodes: {} }
    const created = await reqJson('/api/docs', {
      method: 'POST',
      body: JSON.stringify({ id: 'doc_test1', name: 'Test File', doc: sampleDoc }),
    })
    assert.equal(created.status, 200)
    assert.equal(created.data.rev, 1)

    const updatedDoc = {
      version: 1,
      pages: [{ id: 'pg_1', name: 'Renamed Page', artboards: [] }],
      nodes: {},
    }
    const putRes = await reqJson('/api/docs/doc_test1', {
      method: 'PUT',
      body: JSON.stringify({ name: 'Renamed File', doc: updatedDoc }),
    })
    assert.equal(putRes.status, 200)
    assert.equal(putRes.data.rev, 2)

    const hist = await reqJson('/api/docs/doc_test1/history')
    assert.equal(hist.status, 200)
    assert.equal(hist.data.history.length, 2)

    const rev1 = await reqJson('/api/docs/doc_test1/history/1')
    assert.equal(rev1.status, 200)
    assert.equal(rev1.data.doc.pages[0].name, 'Page 1')

    const fld = await reqJson('/api/folders', {
      method: 'POST',
      body: JSON.stringify({ id: 'fld_1', name: 'Brand' }),
    })
    assert.equal(fld.status, 200)
    assert.equal(fld.data.name, 'Brand')

    const patchDoc = await reqJson('/api/docs/doc_test1', {
      method: 'PATCH',
      body: JSON.stringify({ folderId: 'fld_1', trashed: false }),
    })
    assert.equal(patchDoc.data.folderId, 'fld_1')

    const listF = await reqJson('/api/folders')
    assert.equal(listF.data.folders.length, 1)

    const delDoc = await reqJson('/api/docs/doc_test1', { method: 'DELETE' })
    assert.equal(delDoc.status, 200)
  })

  it('checks a file revision before saving, including a delayed update after permanent deletion', async () => {
    const file = '/api/docs/concurrent'
    const save = (name, headers) => reqJson(file, {
      method: 'PUT', headers, body: JSON.stringify({ name, doc: { pages: [{ id: 'p', artboards: [] }], nodes: {} } }),
    })
    assert.equal((await save('First', { 'If-None-Match': '*' })).data.rev, 1)
    assert.equal((await save('New document', { 'If-None-Match': '*' })).status, 412)
    assert.equal((await save('Changed', { 'If-Match': '"1"' })).data.rev, 2)
    assert.equal((await save('Outdated', { 'If-Match': '"1"' })).status, 412)
    assert.equal((await save('Malformed', { 'If-Match': 'bad' })).status, 400)
    assert.equal((await reqJson(file)).data.name, 'Changed')
    assert.equal((await reqJson(file, { method: 'DELETE' })).status, 200)
    assert.equal((await save('Delayed', { 'If-Match': '"2"' })).status, 412)
    assert.equal((await save('Old client', { 'If-Match': '*' })).status, 412)
    assert.equal((await reqJson(file)).status, 404)
  })

  it('delivers doc:updated and screenshot:request events over SSE and resolves screenshots', async () => {
    const sampleDoc = { version: 1, pages: [{ id: 'pg_1', name: 'Page 1', artboards: [] }], nodes: {} }
    await reqJson('/api/docs', {
      method: 'POST',
      body: JSON.stringify({ id: 'doc_sse', name: 'SSE File', doc: sampleDoc }),
    })

    const sseEvents = []
    let rawBuffer = ''
    let resolveHello
    let resolveDocUpdated
    let resolveShotReq
    const helloP = new Promise((r) => { resolveHello = r })
    const docUpdatedP = new Promise((r) => { resolveDocUpdated = r })
    const shotReqP = new Promise((r) => { resolveShotReq = r })

    const sseReq = http.get(`${baseUrl}/api/events`, (res) => {
      assert.equal(res.statusCode, 200)
      res.setEncoding('utf8')
      res.on('data', (chunk) => {
        rawBuffer += chunk
        const frames = rawBuffer.split('\n\n')
        rawBuffer = frames.pop() ?? ''
        for (const frame of frames) {
          const evMatch = /^event:\s*(.+)$/m.exec(frame)
          const dataMatch = /^data:\s*(.+)$/m.exec(frame)
          if (!evMatch || !dataMatch) continue
          const ev = { event: evMatch[1], data: JSON.parse(dataMatch[1]) }
          sseEvents.push(ev)
          if (ev.event === 'hello') resolveHello(ev)
          if (ev.event === 'doc:updated' && ev.data.id === 'doc_sse') resolveDocUpdated(ev)
          if (ev.event === 'screenshot:request') resolveShotReq(ev)
        }
      })
    })

    try {
      await helloP
      await reqJson('/api/docs/doc_sse', {
        method: 'PUT',
        body: JSON.stringify({ name: 'SSE Updated', doc: sampleDoc }),
      })
      const docEv = await docUpdatedP
      assert.equal(docEv.data.id, 'doc_sse')

      const shotPromise = requestBrowserScreenshot({ docId: 'doc_sse', scale: 2, timeoutMs: 3000 })
      const shotEv = await shotReqP
      assert.ok(shotEv.data.requestId)

      const fakePayload = { ok: true, width: 400, height: 300, dataUrl: 'data:image/png;base64,iVBORw0KGgo=' }
      const postRes = await reqJson(`/api/screenshots/${shotEv.data.requestId}`, {
        method: 'POST',
        body: JSON.stringify(fakePayload),
      })
      assert.equal(postRes.status, 200)
      assert.equal(postRes.data.ok, true)

      const resolvedShot = await shotPromise
      assert.equal(resolvedShot.dataUrl, fakePayload.dataUrl)
      assert.equal(resolvedShot.width, 400)
    } finally {
      sseReq.destroy()
    }
  })
})
