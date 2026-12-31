import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pac-names-'))
process.env.OPENPAPER_DATA_DIR = dir
const { createAppServer } = await import('../server/index.mjs')
const store = await import('../server/db.mjs')
const { importHtmlToNodes } = await import('../server/shared/htmlImport.mjs')
const { isDefaultPageName, isVagueName } = await import('../server/shared/layerNames.mjs')

let server
before(async () => {
  server = createAppServer()
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
})
after(async () => {
  server.closeAllConnections()
  await new Promise((resolve) => server.close(resolve))
  store.db.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

async function call(name, args) {
  const res = await fetch(`http://127.0.0.1:${server.address().port}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  })
  const { result, error } = await res.json()
  assert.ok(!error, JSON.stringify(error))
  if (result.isError) throw new Error(result.content[0].text)
  return JSON.parse(result.content[0].text)
}
const doc = (id) => store.getDoc(id).doc

// The class names an agent wrote for a task sidebar.
const SIDEBAR = `<style>.cols,.bar,.g{display:flex;gap:8px}.col,.bd,.f,.c{display:flex;flex-direction:column}</style>
<main class="cols" data-name="侧栏四个状态">
  <section class="col"><h2>新建任务</h2>
    <div class="bar"><span>返回</span><span>保存</span></div>
    <div class="bd">
      <div class="g"><div class="t" style="padding:4px">每周五下午汇总</div><svg width="16" height="16" viewBox="0 0 16 16"><path d="M2 8h12"/></svg></div>
      <div class="f"><div style="display:flex"><i>周五</i><b>17:00</b></div></div>
    </div>
  </section>
</main>`

test('recognises names that say nothing', () => {
  for (const name of ['', ' ', 'cols', 'col', 'bd', 'g', 't', 'f', 'c', 'bar', 'Container', 'Frame 12', 'Page 1', 'page-2', 'Artboard 3', '页面 1', 'SVG', 'fra_8xk2m1q']) assert.ok(isVagueName(name), name)
  for (const name of ['标题栏', '侧栏四个状态', 'Header', 'Masthead', 'hero-title', 'OK', '4', 'Row actions', '页面设置']) assert.ok(!isVagueName(name), name)
})

test('knows the default names the editor writes in every language', () => {
  const locales = path.join(path.dirname(fileURLToPath(import.meta.url)), '../src/locales')
  const files = fs.readdirSync(locales).filter((file) => file.endsWith('.json'))
  assert.ok(files.length >= 10)
  for (const file of files) {
    const words = JSON.parse(fs.readFileSync(path.join(locales, file), 'utf8'))
    for (const key of ['Page {0}', 'Untitled']) assert.ok(isDefaultPageName(words[key].replace('{0}', '3')), `${file}: ${words[key]}`)
    for (const key of ['Artboard {0}', 'Frame', 'Rectangle', 'Ellipse', 'Image', 'Container', 'Shape', 'Line', 'Vector']) {
      if (words[key] !== 'Form') assert.ok(isVagueName(words[key].replace('{0}', '3')), `${file}: ${words[key]}`)
    }
  }
  for (const name of ['Article', 'v2', 'QA', '图片', 'Page settings', '第一版']) assert.ok(!isDefaultPageName(name), name)
})

test('never turns a class or a text id into a name, also for pasted HTML', () => {
  for (const options of [{ designLayout: true }, {}]) {
    for (const cls of ['hdr', 'col-l', 'flex items-center px-4', 'toolbar']) {
      const { nodes, rootIds } = importHtmlToNodes(`<div class="${cls}" style="display:flex"><p id="ttl">返回</p><p>保存</p></div>`, options)
      assert.equal(nodes[rootIds[0]].name, '返回 / 保存')
      assert.equal(nodes.ttl.name, '返回')
    }
  }
  const { nodes, rootIds } = importHtmlToNodes(`<style>.x::before{content:"•"}</style><main class="x" style="display:flex">
    <h2 style="display:none">Secret</h2><section style="display:flex"><h2>New<br>task</h2><p>Name</p></section><p>Later</p></main>`, { designLayout: true })
  assert.equal(nodes[rootIds[0]].name, 'New task / Name')
  assert.equal(nodes[nodes[rootIds[0]].children.find((id) => nodes[id].kind === 'frame' && nodes[id].name === 'New task')].kind, 'frame')
})

test('never turns an abbreviated class into a layer name', () => {
  const { nodes, unnamed } = importHtmlToNodes(SIDEBAR, { designLayout: true })
  const names = Object.values(nodes).map((node) => node.name)
  for (const bad of ['cols', 'col', 'bar', 'bd', 'g', 't', 'f', 'c']) assert.ok(!names.includes(bad), `${bad} in ${names}`)
  assert.ok(names.includes('侧栏四个状态'))
  // A heading or the only words inside name the group.
  assert.equal(nodes[Object.values(nodes).find((node) => node.text === '新建任务').parentId].name, '新建任务')
  assert.ok(Object.values(nodes).some((node) => node.kind === 'frame' && node.name === '每周五下午汇总'))
  assert.ok(names.includes('返回 / 保存'))
  assert.ok(!names.includes('Container'))
  assert.ok(!unnamed.some((id) => nodes[id].name === '侧栏四个状态'))
})

test('asks for the missing names, renames them in one call and then stays quiet', async () => {
  await call('create_document', { id: 'side', name: '定时任务', pageName: '侧栏改版' })
  assert.equal(doc('side').pages[0].name, '侧栏改版')
  const written = await call('write_html', { id: 'side', html: SIDEBAR, motion: 'none' })
  assert.equal(written.naming.pages, undefined)
  const listed = written.naming.layers
  const nodes = doc('side').nodes
  const frames = Object.values(nodes).filter((node) => node.kind === 'frame' && node.name !== '侧栏四个状态')
  for (const frame of frames) assert.ok(listed.some((item) => item.nodeId === frame.id), frame.name)
  assert.ok(!listed.some((item) => nodes[item.nodeId].kind === 'text' || item.nodeId === written.rootIds[0]))
  assert.ok(listed.some((item) => item.contains.includes('返回 / 保存')))

  const layers = Object.fromEntries(listed.map((item, i) => [item.nodeId, `分组说明 ${i + 1}`]))
  await call('rename_document', { id: 'side', layers, pages: { [doc('side').pages[0].id]: '新建任务' } })
  assert.equal(doc('side').nodes[listed[0].nodeId].name, '分组说明 1')
  assert.equal(doc('side').pages[0].name, '新建任务')
  assert.equal(store.getDoc('side').name, '定时任务')
  assert.equal((await call('review_design', { id: 'side' })).naming, undefined)

  const named = await call('write_html', { id: 'side', html: '<section data-name="完整窗口" style="display:flex"><p>你好</p></section>', motion: 'none' })
  assert.equal(named.naming, undefined)
})

test('pages get a real name', async () => {
  await call('create_document', { id: 'pages', name: '结算' })
  const first = doc('pages').pages[0]
  assert.equal(first.name, '结算')
  await assert.rejects(call('manage_pages', { id: 'pages', action: 'create' }), /page name/)
  await assert.rejects(call('manage_pages', { id: 'pages', action: 'create', name: 'Page 2' }), /page name/)
  await assert.rejects(call('manage_pages', { id: 'pages', action: 'rename', pageId: first.id, name: ' ' }), /page name/)
  await call('manage_pages', { id: 'pages', action: 'create', name: '空状态' })
  await call('manage_pages', { id: 'pages', action: 'duplicate', pageId: first.id, name: '结算 · 深色' })
  assert.deepEqual(doc('pages').pages.map((page) => page.name), ['结算', '结算 · 深色', '空状态'])
  await call('manage_pages', { id: 'pages', action: 'create', name: 'Article' })
  await assert.rejects(call('create_document', { id: 'both', name: 'Both', pageName: 'A', doc: doc('pages') }), /inside doc/)
  await assert.rejects(call('rename_document', { id: 'pages' }), /Pass name/)

  // A page the user left as "Page 1" is reported with the first content.
  await call('create_document', { id: 'old', name: 'Old', doc: { pages: [{ id: 'p', name: 'Page 1', artboards: [] }], nodes: {} } })
  const board = await call('create_artboard', { id: 'old', preset: 'iPhone 16' })
  assert.deepEqual(board.naming.pages, [{ pageId: 'p', name: 'Page 1' }])
  assert.equal(board.naming.layers[0].nodeId, board.nodeId)
  const review = await call('review_design', { id: 'old' })
  assert.equal(review.naming.pages[0].pageId, 'p')
})

test('layers inside a locked parent are left out, so the suggested rename goes through', async () => {
  const frame = (id, parentId, children, extra) => ({ id, kind: 'frame', name: 'Container', parentId, children, x: 0, y: 0, width: 9, height: 9, visible: true, ...extra })
  const nodes = { top: frame('top', null, ['card', 'free'], { name: 'Settings' }), card: frame('card', 'top', ['in'], { locked: true }), in: frame('in', 'card', []), free: frame('free', 'top', []) }
  await call('create_document', { id: 'held', name: 'Held', doc: { pages: [{ id: 'p', name: 'Settings', artboards: ['top'] }], nodes } })
  const { naming } = await call('review_design', { id: 'held' })
  assert.deepEqual(naming.layers.map((item) => item.nodeId), ['free'])
  await call('rename_document', { id: 'held', layers: { free: 'Footer' } })
  assert.equal((await call('review_design', { id: 'held' })).naming, undefined)
})

test('locked layers keep their name', async () => {
  const lock = { id: 'k', kind: 'frame', name: 'Frame', parentId: null, children: [], x: 0, y: 0, width: 9, height: 9, visible: true, locked: true }
  await call('create_document', { id: 'lock', name: 'Lock', doc: { pages: [{ id: 'p', name: '封面', artboards: ['k'] }], nodes: { k: lock } } })
  await assert.rejects(call('rename_document', { id: 'lock', name: 'New', layers: { k: '标题' } }), /locked/i)
  assert.equal(store.getDoc('lock').name, 'Lock')
  assert.equal((await call('review_design', { id: 'lock' })).naming, undefined)
})

test('guessed names and guidance do not push another language', async () => {
  const { nodes } = importHtmlToNodes('<header style="display:flex"><span>Back</span><span>Save</span></header>', { designLayout: true })
  assert.ok(Object.values(nodes).some((node) => node.kind === 'frame' && node.name === 'Back / Save'))
  const zh = importHtmlToNodes('<header style="display:flex"><span>返回</span><span>保存</span></header>', { designLayout: true })
  assert.ok(Object.values(zh.nodes).some((node) => node.kind === 'frame' && node.name === '返回 / 保存'))

  await call('create_document', { id: 'en', name: 'Billing' })
  const { naming } = await call('write_html', { id: 'en', html: '<div style="display:flex"><p>Plan</p><p>Price</p></div>', motion: 'none' })
  assert.match(naming.action, /language the user writes/)
  assert.doesNotMatch(JSON.stringify([naming, doc('en')]), /[\u4e00-\u9fff]/)
  // Agents copy examples, so instructions sent on every connection stay in English.
  const { INSTRUCTIONS, designGuide } = await import('../server/designGuide.mjs')
  for (const guide of [INSTRUCTIONS, designGuide('example'), designGuide('components')]) assert.doesNotMatch(guide, /[\u4e00-\u9fff]/)
})
