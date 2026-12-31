// 图片库、整理图层的工具和自检。
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { reviewDesign } from '../server/shared/review.mjs'

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'openpaper-layers-'))
process.env.OPENPAPER_DATA_DIR = TMP_DIR
const { createAppServer } = await import('../server/index.mjs')
const store = await import('../server/db.mjs')
const { imageInfo, sweepAssets } = await import('../server/assets.mjs')
const { exportNodeAsHtml } = await import('../server/shared/codeExport.mjs')

const GUEST = JSON.stringify({ kind: 'guest', id: 'g', label: 'g' })
const USER = JSON.stringify({ kind: 'user', id: 'u', label: 'u' })
// 40x20 的 PNG 头，内容不同就是不同的图
const png = (seed = 0) => { const b = Buffer.alloc(64, seed); Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').copy(b); b.writeUInt32BE(40, 16); b.writeUInt32BE(20, 20); return b }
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

async function tool(name, args = {}) {
  const res = await fetch(`${base}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) })
  const { result } = await res.json()
  if (result.isError) throw new Error(result.content[0].text)
  return JSON.parse(result.content[0].text)
}
const rect = (id, parentId, x, y, width, height, extra) => ({ id, kind: 'rect', name: id, parentId, children: [], x, y, width, height, visible: true, clip: false, ...extra })
const save = (id, nodes, artboards = ['f']) => store.saveDoc(id, { name: id, doc: { pages: [{ id: 'p', name: 'Page 1', artboards }], nodes: Object.fromEntries(nodes.map((n) => [n.id, n])) } })
const nodesOf = (id) => store.getDoc(id).doc.nodes

test('reads the size of png, gif, webp and rotated jpeg files and refuses the rest', () => {
  assert.deepEqual(imageInfo(png()), { mime: 'image/png', width: 40, height: 20 })
  const gif = Buffer.alloc(16); gif.write('GIF89a'); gif.writeUInt16LE(7, 6); gif.writeUInt16LE(9, 8)
  assert.deepEqual(imageInfo(gif), { mime: 'image/gif', width: 7, height: 9 })
  const webp = Buffer.alloc(40); webp.write('RIFF'); webp.write('WEBPVP8X', 8); webp.writeUIntLE(99, 24, 3); webp.writeUIntLE(49, 27, 3)
  assert.deepEqual(imageInfo(webp), { mime: 'image/webp', width: 100, height: 50 })
  const frame = Buffer.from('ffc0000b08001400280100000000000000', 'hex')
  assert.deepEqual(imageInfo(Buffer.concat([Buffer.from('ffd8', 'hex'), frame])), { mime: 'image/jpeg', width: 40, height: 20 })
  const exif = Buffer.from('ffe1001e457869660000' + '4949' + '2a00' + '08000000' + '0100' + '1201' + '0300' + '01000000' + '06000000', 'hex')
  assert.deepEqual(imageInfo(Buffer.concat([Buffer.from('ffd8', 'hex'), exif, frame])), { mime: 'image/jpeg', width: 20, height: 40 })
  for (const bad of ['', '<svg onload="x"/>', 'MZ', '\xff\xd8']) assert.equal(imageInfo(Buffer.from(bad, 'latin1')), null)
})

test('stores a picture once, serves it, and shows guests only what a public design uses', async () => {
  const post = (body) => fetch(`${base}/api/assets`, { method: 'POST', body, headers: { 'content-type': 'image/png' } })
  const first = await (await post(png(1))).json()
  assert.deepEqual([first.src.length, first.width, first.height], [51, 40, 20])
  assert.equal((await (await post(png(1))).json()).src, first.src)
  assert.equal((await post('<svg/>')).status, 400)
  const got = await fetch(`${base}/${first.src}`)
  assert.deepEqual([got.status, got.headers.get('content-type'), got.headers.get('x-content-type-options')], [200, 'image/png', 'nosniff'])
  assert.deepEqual(Buffer.from(await got.arrayBuffer()), png(1))
  assert.equal((await fetch(`${base}/api/assets/${'0'.repeat(40)}`)).status, 404)

  save('pub', [rect('f', null, 0, 0, 100, 100, { kind: 'image', imageSrc: first.src, imageGen: { prompt: 'secret idea' } })])
  const asGuest = (url, init) => fetch(base + url, { ...init, headers: { 'x-pac-visitor': GUEST } })
  assert.equal((await asGuest(`/${first.src}`)).status, 403)
  const { token } = await (await fetch(`${base}/api/docs/pub/share`, { method: 'PUT', body: '{"public":true}', headers: { 'content-type': 'application/json', 'x-pac-visitor': USER, 'x-pac-guest-url': 'https://a.example/', 'x-pac-public-access': '{"state":"ready"}' } })).json()
  assert.equal((await asGuest(`/${first.src}`)).status, 200)
  assert.equal((await asGuest('/api/assets', { method: 'POST', body: png(2) })).status, 403)
  assert.equal((await asGuest('/api/selection', { method: 'POST', body: '{}' })).status, 403)
  assert.doesNotMatch(await (await asGuest(`/api/public/${token}`)).text(), /secret idea|imageGen/)
  const other = await (await post(png(3))).json()
  assert.equal((await asGuest(`/${other.src}`)).status, 403)

  // 清理只动没人用、也不是刚存的
  const later = Date.now() + 2 * 86400_000
  assert.equal(sweepAssets(), 0)
  assert.equal(sweepAssets(later), 1)
  assert.equal((await fetch(`${base}/${first.src}`)).status, 200)
  store.deleteDoc('pub')
  assert.equal(sweepAssets(later), 1)
  assert.equal((await fetch(`${base}/${first.src}`)).status, 404)
})

test('write_html binds explicit linked pictures to stored assets and rejects missing links before replacing layers', async () => {
  const id = 'linked'
  save(id, [rect('f', null, 0, 0, 410, 320, { kind: 'frame' })])
  const { src } = await tool('place_image', { base64: png(16).toString('base64') })
  const html = `<main id="photo" style="background:url('./assets/cover%20image.png?1') left top / 33% 44% no-repeat">
    <img id="thumb" src="assets/cover%20image.png"><div id="label">assets/cover%20image.png</div>
  </main>`
  const draft = { id, mode: 'replace', html }
  const rev = store.getDoc(id).rev
  await assert.rejects(tool('write_html', draft), /Missing linked images.*cover image.png/)
  for (const bad of ['file:///image.png', 'https://example.invalid/cover.png', 'api/assets/' + 'a'.repeat(40)]) {
    await assert.rejects(tool('write_html', { ...draft, assets: { 'assets/cover image.png': bad } }), /stored src/)
  }
  assert.equal(store.getDoc(id).rev, rev)
  assert.ok(nodesOf(id).f)
  await tool('write_html', { ...draft, assets: { './assets/cover image.png': src } })
  const nodes = nodesOf(id)
  assert.equal(nodes.thumb.imageSrc, src)
  assert.deepEqual([nodes.thumb.width, nodes.thumb.height], [40, 20])
  assert.equal(nodes.photo.fills[0].imageSrc, src)
  assert.ok(nodes.photo.fills[0].raw.includes(src))
  assert.equal(nodes.label.text, 'assets/cover%20image.png')
})

test('place_image stores, fills a layer, or adds one that write_html can reuse', async () => {
  const base64 = png(5).toString('base64')
  save('pic', [rect('f', null, 0, 0, 400, 300, { kind: 'frame', children: ['box', 't'] }), rect('box', 'f', 0, 0, 100, 100, { fill: '#eee' }), rect('t', 'f', 0, 0, 10, 10, { kind: 'text', text: 'a' })])
  const stored = await tool('place_image', { base64 })
  assert.match(stored.src, /^api\/assets\/[a-f0-9]{40}$/)
  await tool('place_image', { id: 'pic', base64, nodeId: 'box' })
  assert.deepEqual(nodesOf('pic').box.fills.map((f) => f.type), ['image', 'solid'])
  await tool('place_image', { id: 'pic', base64, nodeId: 'box', fit: 'contain' })
  assert.deepEqual(nodesOf('pic').box.fills.map((f) => f.imageFit), ['contain', undefined])
  const added = await tool('place_image', { id: 'pic', base64, parentId: 'f', width: 200, name: 'Hero' })
  assert.deepEqual([added.width, added.height, nodesOf('pic')[added.nodeId].parentId], [200, 100, 'f'])
  await assert.rejects(tool('place_image', { id: 'pic', base64, nodeId: 't' }), /text layers/)
  await assert.rejects(tool('place_image', { id: 'pic' }), /path or job/)
  await assert.rejects(tool('place_image', { base64: 'AAAA' }), /not a png/)
  const { rootIds } = await tool('write_html', { id: 'pic', html: `<div style="width:300px;height:200px"><img src="${stored.src}" style="width:100px;height:50px"><p style="background:url(${stored.src}) center/cover;height:20px;width:20px"></p></div>`, motion: 'none' })
  const kids = nodesOf('pic')[rootIds[0]].children.map((c) => nodesOf('pic')[c])
  assert.deepEqual([kids[0].imageSrc, kids[1].fills[0].imageSrc], [stored.src, stored.src])
})

test('write_html turns fixed content into nested layout while preserving coordinates and intentional overlays', async () => {
  const html = `<style>
    main { position:relative; width:480px; height:240px }
    .box { position:absolute; left:24px; top:24px; width:324px; height:32px }
  </style>
  <main id="settings" data-name="Settings">
    <div class="box" id="title">Storage</div>
    <div class="box" id="action" style="left:372px;width:84px">Edit</div>
    <section class="box" id="details" style="top:80px;width:432px;height:136px">
      <div class="box" id="used" style="width:384px">In use</div>
      <div class="box" id="available" style="top:80px;width:384px">Available</div>
    </section>
  </main>`
  const write = async (id, source, options) => {
    await tool('create_document', { id, name: id })
    return tool('write_html', { id, html: source, motion: 'none', ...options })
  }
  const result = await write('flow', html)
  const nodes = nodesOf('flow')
  const row = nodes[nodes.title.parentId]
  assert.deepEqual([nodes.settings.layout?.direction, row.layout?.direction, nodes.details.layout?.direction], ['column', 'row', 'column'])
  assert.deepEqual(row.children, ['title', 'action'])
  assert.deepEqual(nodes.settings.children, [row.id, 'details'])
  assert.deepEqual([row.layout.gap, nodes.settings.layout.gap, nodes.details.layout.gap], [24, 24, 24])
  assert.deepEqual([result.layout.autoLayout, result.layout.maxFrameDepth, result.layout.outOfFlow], [3, 2, 0])
  // Agents also create an empty artboard first and then append its children.
  const id = 'empty-board'
  await tool('create_document', { id, name: id })
  const { nodeId } = await tool('create_artboard', { id, width: 480, height: 240 })
  const fragment = html.replace(/<main [^>]+>|<\/main>/g, '')
  const added = await tool('write_html', { id, parentId: nodeId, html: fragment, motion: 'none' })
  const inserted = nodesOf(id)
  assert.equal(added.layout.autoLayout, 3)
  assert.equal(added.nodesAdded, Object.keys(inserted).length - 1)
  assert.deepEqual(added.rootIds, inserted[nodeId].children)
  assert.deepEqual(inserted[added.rootIds[0]].children, ['title', 'action'])

  const untouched = await write('preserved', html, { layout: 'preserve' })
  assert.equal(untouched.layout.autoLayout, 0)
  const { renderNodesToSvg } = await import('../server/shared/codeExport.mjs')
  for (const key of ['title', 'action', 'details', 'used', 'available']) {
    const bounds = id => renderNodesToSvg(store.getDoc(id).doc, [key]).bounds
    assert.deepEqual(bounds('flow'), bounds('preserved'))
  }
  const pinned = await write('overlay', html.replace('left:372px', 'left:300px'))
  assert.equal(nodesOf('overlay').settings.layout, undefined)
  assert.equal(nodesOf('overlay').details.layout.direction, 'column')
  assert.equal(pinned.layout.suggestions[0].nodeId, 'settings')
  const tree = await tool('get_tree_summary', { id: 'overlay', nodeId: 'settings' })
  assert.equal(tree.children[0].absolute, true)
  const review = await tool('review_design', { id: 'overlay' })
  assert.deepEqual(review.artboards[0].layout, pinned.layout)
})

test('write_html preserves named inline layers, rich copy and authored grid, and flags pinned content', async () => {
  const id = 'named'
  await tool('create_document', { id, name: id })
  const result = await tool('write_html', { id, motion: 'none', html: `<main id="page" style="display:grid;grid-template-columns:1fr 1fr">
    <section id="summary"><span id="amount" data-name="Count">12</span> <span id="units" data-name="Unit">tasks</span></section>
    <article id="news"><p id="intro">An <em>important</em> note</p></article>
    <div id="badge" style="position:absolute;right:0;top:0">New</div>
  </main>` })
  const n = nodesOf(id)
  assert.equal(n.page.grid.columns, '1fr 1fr')
  assert.equal(n.summary.layout?.direction, 'column')
  assert.deepEqual(n[n.amount.parentId].children, ['amount', 'units'])
  assert.equal(n[n.amount.parentId].layout.direction, 'row')
  assert.equal(n.intro.text, 'An important note')
  assert.equal(n.badge.absoluteInFlex, true)
  assert.deepEqual(result.layout.suggestions, [])
  const loose = await tool('write_html', { id, motion: 'none', html: `<div id="loose" style="display:flex;width:320px;height:180px">
    <div id="first" style="position:absolute;right:20px;top:10px;margin-left:6px">First</div><div id="second" style="position:absolute;right:20px;top:80px">Second</div>
  </div>` })
  assert.equal(loose.layout.autoLayout, 0)
  assert.equal(loose.layout.suggestions[0].nodeId, 'loose')
  await tool('move_nodes', { id, parentId: 'loose', nodeIds: ['first', 'second'], index: 0 })
  const { first, second } = nodesOf(id)
  assert.deepEqual([first.absoluteInFlex, first.css.right, first.css.left, second.css.right], [undefined, undefined, undefined, undefined])
  assert.equal(first.css.marginLeft, '6px')
  const review = await tool('review_design', { id, nodeId: 'loose' })
  assert.equal(review.artboards[0].layout.outOfFlow, 0)
  assert.deepEqual(review.artboards[0].layout.suggestions, [])
})

test('automatic layout leaves ambiguous geometry and existing layers alone', async () => {
  const id = 'safe-layout'
  await tool('create_document', { id, name: id })
  const boxes = (css, a = 10, b = 60) => `<div style="width:240px;height:120px">
    <div style="position:absolute;left:10px;top:${a}px;width:120px;height:30px;${css}">One</div>
    <div style="position:absolute;left:10px;top:${b}px;width:120px;height:30px">Two</div>
  </div>`
  const html = [boxes('translate:30px'), boxes('rotate:10deg'), boxes('height:auto'),
    boxes('max-width:50%'), boxes('opacity:0'), boxes('', 60, 10)].join('')
  const draft = await tool('write_html', { id, html, motion: 'none' })
  assert.equal(draft.rootIds.length, 6)
  assert.equal(draft.layout.autoLayout, 0)
  assert.equal(draft.layout.outOfFlow, 11)
  const original = nodesOf(id)
  // A percentage with a definite containing width is resolved on import.
  const next = await tool('write_html', { id, html: boxes('width:50%'), motion: 'none' })
  assert.equal(next.inferredFrames, 1)
  assert.equal(next.layout.autoLayout, 1)
  const current = nodesOf(id)
  assert.equal(current[current[next.rootIds[0]].children[0]].width, 120)
  for (const [key, value] of Object.entries(original)) assert.deepEqual(current[key], value)
})

test('review flags flat stacks, respects locks and counts only visible flow', async () => {
  const id = 'flat-stack'
  const labels = Array.from({ length: 6 }, (_, i) => `<div id="label${i}">Line ${i}</div>`).join('')
  await tool('create_document', { id, name: id })
  const draft = await tool('write_html', { id, html: `<section id="stack">${labels}</section>`, motion: 'none' })
  assert.equal(draft.layout.autoLayout, 1)
  assert.equal(draft.layout.suggestions[0].nodeId, 'stack')
  await tool('patch_node', { id, nodeId: 'label0', patch: { locked: true } })
  const [locked] = (await tool('review_design', { id })).artboards
  assert.deepEqual(locked.layout.suggestions, [])
  await tool('update_styles', { id, nodeIds: ['label1', 'label2', 'label3', 'label4', 'label5'], styles: { position: 'absolute' } })
  await tool('patch_node', { id, nodeId: 'label0', patch: { locked: false } })
  await tool('patch_node', { id, nodeId: 'label0', patch: { visible: false } })
  const [pinned] = (await tool('review_design', { id })).artboards
  assert.deepEqual([pinned.stats.autoLayout, pinned.layout.autoLayout, pinned.layout.outOfFlow], [0, 0, 5])
  assert.match(pinned.layout.suggestions[0].action, /move_nodes/)
  await tool('update_styles', { id, nodeIds: ['label1'], styles: { position: 'absolute', right: '12px', bottom: '20px' } })
  await tool('update_styles', { id, nodeIds: ['label1'], styles: { position: 'static' } })
  const { label1 } = nodesOf(id)
  assert.deepEqual([label1.absoluteInFlex, label1.css?.right, label1.css?.bottom], [undefined, undefined, undefined])
})

test('auto_layout sizes responsive children, validates inputs and configures empty frames directly', async () => {
  save('resp', [rect('f', null, 340, 208, 520, 290, { kind: 'frame', children: ['a', 'b', 'empty'] }),
    rect('a', 'f', 20, 20, 100, 60), rect('b', 'f', 132, 20, 100, 60),
    rect('empty', 'f', 244, 20, 100, 60, { kind: 'frame' })])
  const apply = (args) => tool('auto_layout', { id: 'resp', nodeIds: ['f'], ...args })
  const result = await apply({ direction: 'row', width: 412, height: 'hug', wrap: true, wrapGap: 18, alignContent: 'space-evenly',
    items: [{ nodeId: 'a', width: 'fill', minWidth: 74, maxWidth: 206, height: 72, alignSelf: 'center', shrink: false }] })
  const nodes = nodesOf('resp')
  assert.deepEqual([result.layout.hugW, result.layout.hugH, result.layout.wrapGap, nodes.f.width], [false, true, 18, 412])
  assert.deepEqual([nodes.a.height, nodes.a.sizing.w, nodes.a.css, nodes.a.flexShrink], [72, 'fill', { minWidth: '74px', maxWidth: '206px' }, 0])
  await assert.rejects(apply({ width: 'fill' }), /fill requires/)
  await assert.rejects(apply({ items: [{ nodeId: 'f', width: 8 }] }), /flow child/)
  await assert.rejects(apply({ remove: true }), /No PAC Design window/)
  assert.deepEqual(nodesOf('resp'), nodes)
  const empty = await apply({ nodeIds: ['empty'], gap: 12 })
  assert.equal(empty.frameId, 'empty')
  await apply({ wrapGap: null, items: [{ nodeId: 'a', maxWidth: null }] })
  assert.equal(nodesOf('resp').f.layout.wrapGap, undefined)
  assert.deepEqual(nodesOf('resp').a.css, { minWidth: '74px' })
})

test('auto_layout keeps the grid on a partial edit, including spans and self alignment', async () => {
  save('grid', [rect('f', null, 0, 0, 460, 320, { kind: 'frame', children: ['a', 'b'] }),
    rect('a', 'f', 20, 20, 60, 60), rect('b', 'f', 100, 20, 60, 60)])
  const apply = (args) => tool('auto_layout', { id: 'grid', nodeIds: ['f'], ...args })
  const columns = 'repeat( 3, minmax(0, 1fr))'
  await apply({ grid: { columns, rows: 2, columnGap: 8, rowGap: 18, autoFlow: 'column dense' },
    items: [{ nodeId: 'a', colSpan: 2, alignSelf: 'end', justifySelf: 'center' }] })
  const changed = await apply({ padding: [10, 12, 10, 12], gap: 20, height: 'hug', items: [{ nodeId: 'b', row: '1 / 3' }] })
  assert.deepEqual(changed.grid, { columns, rows: 'repeat(2, minmax(0, 1fr))', columnGap: 20, rowGap: 20,
    padding: 12, paddingX: 12, paddingY: 10, autoFlow: 'column dense' })
  const { a, b, f } = nodesOf('grid')
  assert.equal(f.heightAuto, true)
  assert.deepEqual([a.gridColSpan, a.alignSelf, a.css.justifySelf, b.gridRow], [2, 'end', 'center', '1 / 3'])
  await assert.rejects(apply({ grid: { columns: 'repeat( unsure, 1fr)' } }), /grid columns/)
  await assert.rejects(apply({ grid: {}, direction: 'column' }), /grid or flex/)
  await assert.rejects(apply({ gap: -12 }), /negative/)
  await apply({ grid: { rows: null }, items: [{ nodeId: 'a', column: '1', alignSelf: 'auto' }] })
  const updated = nodesOf('grid')
  assert.equal(updated.f.grid.rows, undefined)
  assert.deepEqual([updated.a.gridColumn, updated.a.gridColSpan, updated.a.alignSelf], ['1', undefined, undefined])
})

test('duplicate ids and invalid structural patches cannot overwrite a design', async () => {
  const id = 'keep'
  save(id, [rect('f', null, 0, 0, 240, 180, { kind: 'frame', children: ['a'] }), rect('a', 'f', 12, 12, 96, 80)])
  const before = store.getDoc(id)
  await assert.rejects(tool('create_document', { id, name: 'Duplicate' }), /already exists/)
  for (const patch of [{ children: null }, { children: ['a', 'a'] }, { children: [] }, { kind: 'instance', instanceOf: 'f' }]) {
    await assert.rejects(tool('patch_node', { id, nodeId: 'f', patch }), /layer tree/)
  }
  assert.deepEqual(store.getDoc(id), before)
})

test('component swaps preserve only unambiguous overrides and rejected changes never commit', async () => {
  const id = 'variants'
  const master = (key, x, children) => [
    rect(key, 'f', x, 12, 160, 72, { kind: 'frame', children: children.map((_, i) => key + i) }),
    ...children.map((name, i) => rect(key + i, key, 8 + i * 32, 8, 30, 24, { name, kind: 'text', text: name })),
  ]
  save(id, [rect('f', null, 30, 40, 620, 300, { kind: 'frame', children: ['a', 'b'], component: true }),
    ...master('a', 12, ['Label', 'Note']), ...master('b', 190, ['Label', 'Note', 'Note'])])
  const act = (nodeId, action, options) => tool('manage_components', { id, action, nodeId, ...options })
  for (const key of ['a', 'b']) await act(key, 'create')
  const { nodeId, layers } = await act('a', 'instantiate', { x: 12, y: 104, overrides: [
    { layerId: 'a0', text: 'Buy now', color: '#194a33' }, { layerId: 'a1', visible: false },
  ] })
  assert.deepEqual(layers.map(n => n.id), ['a', 'a0', 'a1'])
  const changed = await act(nodeId, 'swap', { masterId: 'b' })
  assert.deepEqual(changed.overrides, { b0: { text: 'Buy now', color: '#194a33' } })
  assert.equal(nodesOf(id).b0.text, 'Label')
  const before = store.getDoc(id)
  await assert.rejects(act(nodeId, 'swap', { masterId: 'f' }), /ancestors/)
  await assert.rejects(act('a', 'instantiate', { parentId: 'a' }), /outside/)
  await assert.rejects(act(nodeId, 'override', { overrides: [{ layerId: 'b0', text: 'Unsaved' }, { layerId: 'a0', text: 'Wrong' }] }), /main component/)
  assert.deepEqual(store.getDoc(id), before)
  const partial = await act(nodeId, 'override', { overrides: [{ layerId: 'b0', color: null }] })
  assert.deepEqual(partial.overrides, { b0: { text: 'Buy now' } })
  await act('b', 'unmark')
  const nodes = nodesOf(id)
  assert.equal(nodes[nodeId].kind, 'frame')
  assert.equal(nodes[nodes[nodeId].children[0]].text, 'Buy now')
  assert.equal(nodes.b.component, undefined)
})

test('MCP respects locked parents and rejects inserts into leaves without partial edits', async () => {
  const id = 'protected'
  save(id, [
    rect('f', null, 0, 0, 260, 140, { kind: 'frame', children: ['card', 'side'] }),
    rect('card', 'f', 0, 0, 130, 80, { kind: 'frame', locked: true, children: ['title'] }),
    rect('title', 'card', 0, 0, 120, 24, { kind: 'text', text: 'Title' }),
    rect('side', 'f', 135, 0, 100, 100),
  ])
  const before = store.getDoc(id)
  for (const [name, args] of [
    ['auto_layout', { nodeIds: ['card'], gap: 12 }],
    ['auto_layout', { nodeIds: ['f'], items: [{ nodeId: 'card', width: 100 }] }],
    ['set_text_content', { nodeId: 'title', text: 'Unsafe' }],
    ['update_styles', { nodeIds: ['side', 'title'], styles: { opacity: '0.8' } }],
    ['move_nodes', { nodeIds: ['side'], parentId: 'card' }],
    ['move_nodes', { nodeIds: ['title'], parentId: 'f' }],
    ['patch_node', { nodeId: 'card', patch: { locked: false, x: 20 } }],
    ['write_html', { parentId: 'card', html: '<div>New</div>' }],
    ['place_image', { nodeId: 'card', base64: png(10).toString('base64') }],
    ['delete_node', { nodeId: 'title' }],
    ['delete_node', { nodeId: 'f' }],
    ['write_html', { parentId: 'f', mode: 'replace', html: '<div>Updated</div>' }],
    ['set_motion', { nodeIds: ['title'], motions: ['fade'] }],
  ]) await assert.rejects(tool(name, { id, ...args }), /lock/i, name)
  for (const [name, args] of [
    ['write_html', { html: '<div>New</div>' }],
    ['place_image', { base64: png(11).toString('base64') }],
    ['duplicate_nodes', { nodeIds: ['card'] }],
  ]) await assert.rejects(tool(name, { id, parentId: 'side', ...args }), /frame/i)
  assert.deepEqual(store.getDoc(id), before)
  await tool('patch_node', { id, nodeId: 'card', patch: { locked: false } })
  await tool('set_text_content', { id, nodeId: 'title', text: 'Changed' })
  assert.equal(nodesOf(id).title.text, 'Changed')
})

test('component slots substitute a linked component, keep their size, and detach on removal', async () => {
  const id = 'slots'
  const card = { kind: 'frame', component: true }
  save(id, [
    rect('f', null, 0, 0, 600, 400, { ...card, children: ['card', 'icon'] }),
    rect('card', 'f', 0, 0, 140, 48, { ...card, children: ['slot', 'caption'] }),
    rect('slot', 'card', 8, 8, 32, 32, { kind: 'frame', fill: '#111111' }),
    rect('caption', 'card', 48, 8, 84, 32, { kind: 'text', text: 'Caption' }),
    rect('icon', 'f', 300, 0, 60, 60, { ...card, fill: '#224488', children: ['glyph'] }),
    rect('glyph', 'icon', 4, 4, 24, 24, { kind: 'text', text: 'New' }),
  ])
  const act = (nodeId, action, options) => tool('manage_components', { id, action, nodeId, ...options })
  const choose = (slotId, layerId = 'slot') => ({ overrides: [{ layerId, slotId }] })
  const { nodeId } = await act('card', 'instantiate', choose('icon'))
  const html = () => exportNodeAsHtml(store.getDoc(id).doc, [nodeId])
  assert.match(html(), /New/)
  assert.match(html(), /#224488/)
  assert.doesNotMatch(html(), /background-color:#111111/)
  assert.equal(nodesOf(id).slot.fill, '#111111')
  const before = store.getDoc(id)
  for (const patch of [choose('f'), choose('card'), choose('missing'), choose('icon', 'caption')]) {
    await assert.rejects(act(nodeId, 'override', patch), /slot/i)
  }
  assert.deepEqual(store.getDoc(id), before)
  await act(nodeId, 'override', choose(null))
  assert.doesNotMatch(html(), /New/)
  await act(nodeId, 'override', choose('icon'))
  const { map } = await tool('duplicate_nodes', { id, nodeIds: ['f'] })
  assert.equal(nodesOf(id)[map[nodeId]].overrides[map.slot].slotId, map.icon)
  await act('icon', 'unmark')
  const nodes = nodesOf(id)
  const body = nodes[nodes[nodeId].children[0]]
  assert.equal(nodes[nodeId].kind, 'frame')
  assert.deepEqual([body.x, body.y, body.width, body.height], [8, 8, 32, 32])
  assert.equal(nodes[body.children[0]].text, 'New')
  assert.equal(nodes[map[nodeId]].kind, 'instance')
})

test('auto_layout converts a frame, wraps siblings around their backdrop, and exports overlaps', async () => {
  save('al', [
    rect('f', null, 0, 0, 400, 300, { kind: 'frame', children: ['card', 'bg', 'label'] }),
    rect('card', 'f', 20, 20, 240, 124, { kind: 'frame', children: ['a', 'b'] }), rect('a', 'card', 20, 20, 200, 40), rect('b', 'card', 20, 72, 200, 32),
    rect('bg', 'f', 20, 200, 120, 40, { fill: '#111111', radius: 20 }), rect('label', 'f', 44, 210, 72, 20, { kind: 'text', text: 'Go' }),
  ])
  const card = await tool('auto_layout', { id: 'al', nodeIds: ['card'] })
  assert.deepEqual([card.layout.direction, card.layout.gap, card.layout.padding], ['column', 12, 20])
  assert.match(card.note, /No PAC Design window/)
  const button = await tool('auto_layout', { id: 'al', nodeIds: ['bg', 'label'], name: 'Button' })
  const nodes = nodesOf('al')
  assert.deepEqual([nodes[button.frameId].fill, nodes[button.frameId].radius, nodes[button.frameId].children, nodes.bg, nodes.f.children], ['#111111', 20, ['label'], undefined, ['card', button.frameId]])
  assert.deepEqual([button.layout.paddingX, button.layout.paddingY], [24, 10])
  const changed = await tool('auto_layout', { id: 'al', nodeIds: ['card'], gap: -16, direction: 'row', padding: [1, 2, 3, 4] })
  assert.deepEqual([changed.layout.direction, changed.layout.gap, changed.layout.paddingSides], ['row', -16, { top: 1, right: 2, bottom: 3, left: 4 }])
  assert.match(exportNodeAsHtml(store.getDoc('al').doc, ['card']), /margin-left:\s*-16px/)
  await assert.rejects(tool('auto_layout', { id: 'al', nodeIds: ['card'] }), /already has/)
  await assert.rejects(tool('auto_layout', { id: 'al', nodeIds: ['a', 'label'] }), /different parents/)
})

test('duplicate_nodes and move_nodes keep the tree sound', async () => {
  save('dup', [rect('f', null, 0, 0, 400, 300, { kind: 'frame', children: ['c', 'z'] }), rect('c', 'f', 10, 10, 100, 50, { kind: 'frame', children: ['in'] }), rect('in', 'c', 0, 0, 10, 10), rect('z', 'f', 0, 0, 5, 5, { kind: 'frame', layout: { direction: 'row', gap: 0, padding: 0, mainAlign: 'start', crossAlign: 'start' } })])
  const { created, map } = await tool('duplicate_nodes', { id: 'dup', nodeIds: ['c'], count: 2 })
  let nodes = nodesOf('dup')
  assert.deepEqual(nodes.f.children, ['c', ...created, 'z'])
  assert.deepEqual(created.map((id) => nodes[id].x), [134, 258])
  assert.equal(nodes[map.in].parentId, created[0])
  const board = await tool('duplicate_nodes', { id: 'dup', nodeIds: ['f'] })
  assert.deepEqual(store.getDoc('dup').doc.pages[0].artboards, ['f', ...board.created])
  await tool('move_nodes', { id: 'dup', nodeIds: [created[0], 'c'], parentId: 'z', index: 0 })
  nodes = nodesOf('dup')
  assert.deepEqual([nodes.z.children, nodes.f.children, nodes.c.parentId], [[created[0], 'c'], [created[1], 'z'], 'z'])
  await tool('move_nodes', { id: 'dup', nodeIds: ['c'], x: 5 })
  assert.equal(nodesOf('dup').c.absoluteInFlex, true)
  await assert.rejects(tool('move_nodes', { id: 'dup', nodeIds: ['z'], parentId: 'c' }), /into itself/)
})

test('get_selection reports nothing without a window', async () => {
  assert.deepEqual((await tool('get_selection')).open, false)
})

test('review finds the faults a screenshot hides and stays quiet on a sound design', () => {
  const t = (id, text, extra) => rect(id, 'f', 0, 0, 100, 20, { kind: 'text', text, fontSize: 16, color: '#111111', fontFamily: 'Inter', ...extra })
  const at = (x, y, width, height, lines = 1) => ({ x, y, width, height, text: { x, y, width, height, lines } })
  const frame = (children, extra) => rect('f', null, 0, 0, 800, 600, { kind: 'frame', fill: '#ffffff', clip: true, children, ...extra })
  const run = (kids, rects, extra) => reviewDesign({ f: frame(kids.map((k) => k.id), extra), ...Object.fromEntries(kids.map((k) => [k.id, k])) }, 'f', rects && { f: { x: 0, y: 0, width: 800, height: 600 }, ...rects })
  const good = run([t('h', 'Slow light', { fontSize: 96, animations: [{ name: 'rise' }] }), t('b', 'An evening of listening')], { h: at(40, 40, 500, 100), b: at(40, 500, 300, 22) })
  assert.deepEqual(good.issues, [])
  const rules = (r) => r.issues.map((i) => `${i.rule}:${i.nodeId}`).sort()
  const bad = run([
    t('cut', 'Runs past the edge'), t('one', 'First line'), t('two', 'Second line'), t('pale', 'Hard to read', { color: '#dddddd' }),
    t('tiny', 'Fine print', { fontSize: 7 }), t('copy', 'Lorem ipsum dolor'), t('font', 'Fancy', { fontFamily: 'Papyrus' }), rect('pic', 'f', 0, 0, 50, 50, { kind: 'image' }),
  ], { cut: at(700, 40, 200, 20), one: at(40, 100, 200, 20), two: at(42, 106, 200, 20), pale: at(40, 200, 200, 20), tiny: at(40, 240, 60, 9), copy: at(40, 280, 60, 20), font: at(40, 560, 60, 20), pic: at(300, 300, 50, 50) })
  assert.equal(bad.ok, false)
  assert.deepEqual(rules(bad), ['almost-aligned:two', 'empty-image:pic', 'flat-hierarchy:f', 'font-not-bundled:font', 'low-contrast:pale', 'no-motion:f', 'placeholder-copy:copy', 'text-cut-off:cut', 'text-overlap:two', 'tiny-text:tiny'])
  // 字压在图片上时不拿画板底色误判
  const onPhoto = [rect('photo', 'f', 0, 0, 800, 600, { kind: 'image', imageSrc: 'api/assets/x', animations: [{ name: 'fade' }] }), t('w', 'White on photo', { color: '#ffffff', fontSize: 64 })]
  assert.deepEqual(run(onPhoto, { photo: at(0, 0, 800, 600), w: at(40, 500, 500, 70) }).issues, [])
  assert.deepEqual(run(onPhoto, null).issues, [])
  const sampled = colors => run(onPhoto, { photo: at(0, 0, 800, 600), w: { ...at(40, 500, 500, 70), inkBackground: colors } })
  const dark = Array(40).fill(0x111111)
  const goodInk = sampled([...dark, 0xffffff])
  assert.equal(goodInk.contrast[0].name, 'w')
  assert(goodInk.contrast[0].ratio > 15)
  assert.equal(goodInk.issues.length, 0)
  assert.deepEqual(rules(sampled([...dark, ...Array(18).fill(0xfefefe)])), ['low-contrast:w'])
})

test('review follows numeric and colour tokens, checks real flow bounds and ignores intentional overlays', () => {
  const nodes = {
    f: rect('f', null, 0, 0, 390, 48, { kind: 'frame', fill: '#fff', clip: true, layout: { direction: 'row' }, children: ['a', 'b', 'c'] }),
    a: rect('a', 'f', 0, 0, 100, 32, { kind: 'text', text: 'Caption', color: '#141414', colorToken: 'ink', fontSize: 10, fontSizeToken: 'body' }),
    b: rect('b', 'f', 90, 0, 320, 24),
    c: rect('c', 'f', 300, 0, 200, 24, { absoluteInFlex: true }),
  }
  const rects = Object.fromEntries(Object.entries(nodes).map(([id, { x, y, width, height }]) => [id, { x, y, width, height }]))
  const result = reviewDesign(nodes, 'f', rects, [{ id: 'ink', value: '#dbdbdb' }, { id: 'body', value: '18px' }])
  const issues = result.issues.map((i) => [i.rule, i.nodeId])
  assert.deepEqual(issues, [['low-contrast', 'a'], ['layout-overflow', 'b'], ['no-motion', 'f']])
  assert.equal(nodes.a.fontSize, 10)
  assert.equal(nodes.a.color, '#141414')
})

test('the guide example keeps the text column inside a row when flex:1 sets its width', async () => {
  const { designGuide } = await import('../server/designGuide.mjs')
  const example = designGuide('example')
  const id = 'guide'
  await tool('create_document', { id, name: id })
  const { layout } = await tool('write_html', { id, html: example.slice(example.indexOf('<style>')) })
  const nodes = nodesOf(id)
  const copy = nodes[nodes.details.parentId]
  const row = nodes[copy.parentId]
  assert.deepEqual([row.layout.direction, copy.layout.direction, copy.sizing.w], ['row', 'column', 'fill'])
  assert.deepEqual([nodes[row.children[1]].layout.direction, nodes[row.children[1]].flexShrink], ['row', 0])
  assert.ok(layout.maxFrameDepth >= 4)
  assert.equal(layout.outOfFlow, 0)
  assert.equal(layout.frames, layout.autoLayout)
})

test('the guide and the skill only name tools that exist', async () => {
  const { designGuide, INSTRUCTIONS } = await import('../server/designGuide.mjs')
  const { mcp } = JSON.parse(fs.readFileSync(new URL('../pac-app.json', import.meta.url), 'utf8'))
  const known = new Set([...mcp.tools.map((t) => t.name ?? t), 'pac_media_generate', 'pac_llm_status', 'pac_desktop_open', 'pac_call', 'aspect_ratio', 'reference_paths'])
  const skill = new URL('../../../skills/pac-design/SKILL.md', import.meta.url)
  const docs = [designGuide(), INSTRUCTIONS, ...(fs.existsSync(skill) ? [fs.readFileSync(skill, 'utf8')] : [])]
  for (const doc of docs) for (const [name] of doc.matchAll(/\b[a-z]+(?:_[a-z]+)+\b/g)) assert.ok(known.has(name), `unknown tool ${name}`)
})
