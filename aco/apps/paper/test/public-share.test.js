// 全网可看：按网关附上的请求头分别扮演登录用户、Agent 和外部访客。
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'openpaper-public-'))
process.env.OPENPAPER_DATA_DIR = TMP_DIR
const { createAppServer } = await import('../server/index.mjs')
const store = await import('../server/db.mjs')

const visitor = (kind, extra) => JSON.stringify({ kind, id: 'someone', label: 'Someone', ...extra })
const USER = visitor('user'), GUEST = visitor('guest')
const URL_ = 'https://pc-1.pac.computer/pac/app/pac.paper/~guest/'
const setupUrl = 'https://www.example.test/computers/s1'
const domain = (state, url = URL_) => ({ 'x-pac-public-access': JSON.stringify({ state, setupUrl }), ...(url && { 'x-pac-guest-url': url }) })
const READY = domain('ready')
let server, base

before(async () => {
  server = createAppServer()
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${server.address().port}`
})
after(async () => {
  server.closeAllConnections()
  await new Promise((resolve) => server.close(resolve))
  store.db.close()
  fs.rmSync(TMP_DIR, { recursive: true, force: true })
})

async function call(url, { as = USER, method = 'GET', body, headers } = {}) {
  const res = await fetch(base + url, {
    method, body: body && JSON.stringify(body),
    headers: { ...(as && { 'x-pac-visitor': as }), ...(body && { 'content-type': 'application/json' }), ...headers },
  })
  const text = await res.text()
  let data = text
  try { data = JSON.parse(text) } catch { /* html */ }
  return { status: res.status, data, etag: res.headers.get('etag'), type: res.headers.get('content-type') }
}
const design = (id, trashed) => store.saveDoc(id, { name: `Design ${id}`, trashed, doc: {
  pages: [{ id: 'p1', name: 'Page 1', artboards: [] }], nodes: {},
  comments: [{ id: 'c1', pageId: 'p1', x: 0, y: 0, text: 'internal note', createdAt: 1 }],
} })
const setPublic = (id, open, options) => call(`/api/docs/${id}/share`, { method: 'PUT', body: { public: open }, headers: READY, ...options })

test('outside visitors reach nothing but a public link', async () => {
  design('inside')
  const requests = [
    ['GET', '/api/docs'], ['POST', '/api/docs'], ['GET', '/api/docs/inside'], ['PUT', '/api/docs/inside'], ['PATCH', '/api/docs/inside'], ['DELETE', '/api/docs/inside'],
    ['GET', '/api/docs/inside/history'], ['GET', '/api/docs/inside/share'], ['PUT', '/api/docs/inside/share'], ['GET', '/api/events'], ['GET', '/api/health'],
    ['GET', '/api/folders'], ['POST', '/api/screenshots/x'], ['POST', '/mcp'], ['GET', '/mcp'], ['OPTIONS', '/'], ['POST', '/'],
  ]
  for (const as of [GUEST, 'nonsense', '{}', JSON.stringify({ kind: 'user' }), visitor('admin'), visitor('user', { botId: 'b' })])
    for (const [method, url] of requests)
      assert.equal((await call(url, { as, method, body: method === 'GET' || method === 'OPTIONS' ? undefined : {} })).status, 403, `${as} ${method} ${url}`)
  for (const url of ['/', '/?share=', `/?share=${'a'.repeat(24)}`, '/healthz', '/demo-desktop.json', '/index.html', '/assets/missing.js?x', '/assets/..%2findex.html'])
    assert.notEqual((await call(url, { as: GUEST })).type, 'application/json; charset=utf-8', url)
  assert.equal((await call('/demo-desktop.json', { as: GUEST })).status, 404)
  assert.equal((await call('/', { as: GUEST })).status, 404)
  if (fs.existsSync(new URL('../dist/shaders/sample.webp', import.meta.url))) assert.equal((await call('/shaders/sample.webp', { as: GUEST })).status, 200)
  assert.equal(store.getMeta('inside').rev, 1)
})

test('only signed-in people can access image generation, even without a bridge', async () => {
  const url = '/~pac/images'
  const post = { method: 'POST', body: { model: 'test-image', prompt: 'a circle', ratio: '1:1' } }
  for (const as of [null, GUEST, visitor('bot'), visitor('thread'), visitor('user', { threadId: 't' })]) {
    assert.equal((await call(url, { as })).status, 403, `GET as ${as}`)
    assert.equal((await call(url, { as, ...post })).status, 403, `POST as ${as}`)
  }
  assert.equal((await call(url, { ...post, headers: { 'content-type': 'text/plain' } })).status, 415)
  for (const request of [{}, post]) {
    const { status, type, data } = await call(url, request)
    assert.equal(status, 503)
    assert.match(type, /^application\/json\b/)
    assert.equal(data.error, 'unsupported')
  }
})

test('a public link shows the design without comments, and only while sharing is on', async () => {
  design('shown')
  assert.equal((await call('/api/docs/shown/share', { headers: READY })).data.token, null)
  const { token, address } = (await setPublic('shown', true)).data
  assert.match(token, /^[\w-]{24}$/)
  assert.deepEqual(address, { url: URL_, state: 'ready', setupUrl })
  assert.equal((await setPublic('shown', true)).data.token, token)

  const link = `/api/public/${token}`
  const first = await call(link, { as: GUEST })
  assert.equal(first.status, 200)
  assert.deepEqual(Object.keys(first.data).sort(), ['doc', 'name', 'rev', 'updatedAt'])
  assert.ok(!JSON.stringify(first.data).includes('internal note'))
  assert.equal((await call(link, { as: GUEST, headers: { 'if-none-match': first.etag } })).status, 304)
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) assert.notEqual((await call(link, { as: GUEST, method, body: {} })).status, 200)

  store.saveDoc('shown', { name: 'Renamed', doc: store.getDoc('shown').doc })
  const next = await call(link, { as: GUEST, headers: { 'if-none-match': first.etag } })
  assert.equal(next.data.name, 'Renamed')

  const saved = store.getDoc('shown').doc
  store.saveDoc('shown', { trashed: true, doc: saved })
  assert.equal((await call(link, { as: GUEST })).status, 404)
  assert.equal((await setPublic('shown', true)).status, 404)
  store.saveDoc('shown', { trashed: false, doc: saved })

  assert.equal((await setPublic('shown', false)).data.token, null)
  assert.equal((await call(link, { as: GUEST })).status, 404)
  assert.notEqual((await setPublic('shown', true)).data.token, token)
})

test('deleting a design ends its link for good', async () => {
  design('gone')
  const { token } = (await setPublic('gone', true)).data
  store.deleteDoc('gone')
  design('gone')
  assert.equal((await call(`/api/public/${token}`, { as: GUEST })).status, 404)
  assert.equal((await call('/api/docs/gone/share', { headers: READY })).data.token, null)
})

test('sharing needs a person and a domain', async () => {
  design('mine')
  for (const as of [visitor('bot'), visitor('thread'), null]) assert.equal((await setPublic('mine', true, { as })).status, 403)
  for (const headers of [domain('none', null), domain('error', null), domain('pending'), domain('unknown'), domain('ready', null), {}]) assert.equal((await setPublic('mine', true, { headers })).status, 409)
  assert.equal((await call('/api/docs/mine/share', { headers: domain('none', null) })).data.address.setupUrl, setupUrl)
  assert.equal((await call('/api/docs/mine/share', { headers: { 'x-pac-public-access': JSON.stringify({ state: 'none', setupUrl: 'javascript:alert(1)' }) } })).data.address.setupUrl, null)
  assert.equal((await call('/api/docs/mine/share')).data.address.state, 'unknown')
  assert.equal((await setPublic('mine', 'yes')).status, 400)
  const { token } = (await setPublic('mine', true, { headers: READY })).data
  assert.ok(token)
  // 域名出问题时仍然可以停止分享。
  assert.equal((await setPublic('mine', false, { headers: domain('none', null) })).data.token, null)
})

test('expired guest links use the highest supported visitor language', async () => {
  for (const [language, locale, message] of [
    ['en;q=0.3,fr-CA;q=0.8', 'fr', 'Ce lien'],
    ['zh-TW, pt-PT;q=0.8', 'pt-BR', 'Este link'],
    ['pl;q=0, sv-SE', 'sv', 'Länken'],
    ['zh-CN', 'zh-Hans', '链接无效'],
    ['unsupported', 'en', 'This link'],
  ]) {
    const page = await call('/', { as: GUEST, headers: { 'accept-language': language } })
    assert.equal(page.status, 404)
    assert.ok(page.data.includes(`<html lang="${locale}">`))
    assert.ok(page.data.includes(message))
  }
})
