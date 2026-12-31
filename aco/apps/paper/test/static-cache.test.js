import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'openpaper-static-'))
process.env.OPENPAPER_DATA_DIR = TMP_DIR
const { createAppServer } = await import('../server/index.mjs')
const store = await import('../server/db.mjs')

// The server only reads dist/. Add uniquely named files there, so this also runs before a build.
const DIST = fileURLToPath(new URL('../dist/', import.meta.url))
const hadDist = fs.existsSync(DIST)
const name = `cachetest${process.pid}`
const files = [`assets/${name}-aB3_-x9Z.js`, `assets/${name}-aB3_-x9Z.css`, `assets/${name}-aB3_-x9Z.txt`, `assets/${name}.js`, `${name}-aB3_-x9Z.js`]
let server, base

before(async () => {
  fs.mkdirSync(path.join(DIST, 'assets'), { recursive: true })
  for (const file of files) fs.writeFileSync(path.join(DIST, file), '/* test */')
  if (!hadDist) fs.writeFileSync(path.join(DIST, 'index.html'), '<!doctype html>')
  server = createAppServer()
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${server.address().port}`
})
after(async () => {
  server.closeAllConnections()
  await new Promise((resolve) => server.close(resolve))
  store.db.close()
  if (hadDist) for (const file of files) fs.rmSync(path.join(DIST, file), { force: true })
  else fs.rmSync(DIST, { recursive: true, force: true })
  fs.rmSync(TMP_DIR, { recursive: true, force: true })
})

async function headers(url) {
  const res = await fetch(base + url)
  await res.arrayBuffer()
  assert.equal(res.status, 200, url)
  return { cache: res.headers.get('cache-control'), type: res.headers.get('content-type') }
}

test('only fingerprinted scripts and styles that exist are cached for good', async () => {
  const [js, css, ...others] = files
  for (const file of [js, css]) assert.equal((await headers(`/${file}`)).cache, 'public, max-age=31536000, immutable', file)
  for (const file of others) assert.equal((await headers(`/${file}`)).cache, 'public, max-age=3600', file)
  assert.equal((await headers('/')).cache, 'no-store')
  // A missing bundle falls back to the page, which must not be stored under the bundle's address.
  assert.deepEqual(await headers(`/assets/${name}-missing1.js`), { cache: 'no-store', type: 'text/html; charset=utf-8' })
})
