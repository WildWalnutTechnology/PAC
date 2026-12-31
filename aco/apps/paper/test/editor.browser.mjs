import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium } from 'playwright-core'

// Run the bundled editor and real MCP/SSE endpoints with a disposable data
// directory. Browser contexts share neither tabs nor local storage.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pac-design-ui-'))
process.env.OPENPAPER_DATA_DIR = dir
const { createAppServer } = await import('../server/index.mjs')
const { db } = await import('../server/db.mjs')
const server = createAppServer()
let origin, browser

before(async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  origin = `http://127.0.0.1:${server.address().port}`
  const chrome = process.env.CHROME
  browser = await chromium.launch({
    ...(chrome ? { executablePath: chrome } : { channel: 'chrome' }),
    args: ['--disable-background-networking', '--disable-dev-shm-usage', '--enable-unsafe-swiftshader'],
  })
})

after(async () => {
  await browser?.close()
  server.closeAllConnections()
  await new Promise(resolve => server.close(resolve))
  db.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

async function mcp(name, args, raw = false) {
  const response = await fetch(origin + '/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  })
  const { result, error } = await response.json()
  assert.ifError(error)
  assert(!result.isError, result.content[0].text)
  return raw ? result.content : JSON.parse(result.content[0].text)
}

function cards(grid) {
  const names = ['A', 'B', 'C', 'D', 'E']
  const top = { id: 'board', name: 'Board', kind: 'frame', parentId: null, x: 0, y: 0, width: 480, height: 290,
    children: names, visible: true, fill: '#fff', grid }
  const nodes = { board: top }
  for (const [i, id] of names.entries()) {
    nodes[id] = { id, name: id, kind: 'rect', parentId: top.id, children: [], fill: '#445566', visible: true,
      x: 20 + (i % 3) * 150, y: 20 + Math.floor(i / 3) * 124, width: 140, height: 100,
      ...(grid && { sizing: { w: 'fill', h: 'fill' } }) }
  }
  return { pages: [{ id: 'p', name: 'Page 1', artboards: [top.id] }], nodes }
}

async function editor(t, { doc = cards(), phone = false, pacLang } = {}) {
  const id = randomUUID()
  await mcp('create_document', { name: t.name, id, doc })
  const context = await browser.newContext(phone
    ? { viewport: { width: 390, height: 844 }, screen: { width: 390, height: 844 }, hasTouch: true, isMobile: true, locale: 'zh-CN' }
    : { viewport: { width: 1440, height: 960 }, locale: 'en-US' })
  const errors = []
  t.after(async () => {
    await context.close()
    assert.deepEqual(errors, [])
  })
  await context.route(/^https?:/, route => {
    if (new URL(route.request().url()).origin === origin) return route.continue()
    errors.push('Unexpected external request')
    return route.abort()
  })
  const page = await context.newPage()
  page.setDefaultTimeout(10000)
  page.on('pageerror', err => errors.push(err.message))
  const layer = key => page.locator(`.camera [data-node-id="${key}"]`)
  const byRole = (role, name) => page.getByRole(role, { name, exact: true })
  const button = name => byRole('button', name)
  const slider = name => byRole('slider', name).first()
  const position = (key, x, y) => page.waitForFunction(([key, x, y]) => {
    const el = document.querySelector(`.camera [data-node-id="${key}"]`)
    return el?.offsetLeft === x && el.offsetTop === y
  }, [key, x, y])
  const save = async (act, check) => {
    const saved = page.waitForResponse(r => r.request().method() === 'PUT' && r.ok() && check(r.request().postDataJSON().doc))
    await act()
    return (await saved).request().postDataJSON().doc
  }
  const url = new URL('/#/f/' + id + '/p/p/n/board', origin)
  // A touch viewport in desktop Chrome still has a desktop user agent.
  if (phone) url.searchParams.set('pac_layout', 'phone')
  if (pacLang) url.searchParams.set('pac_lang', pacLang)
  await page.goto(url.href)
  await layer('board').waitFor()
  await page.evaluate(() => document.fonts.ready)
  return { id, page, layer, byRole, button, slider, position, save }
}

async function dragGap(page, slider, dx, dy, touch = false) {
  if (touch) await slider.tap({ trial: true })
  const scale = await page.locator('.camera').first().evaluate(el => new DOMMatrix(getComputedStyle(el).transform).a)
  const box = await slider.boundingBox()
  const x = box.x + box.width / 2, y = box.y + box.height / 2
  if (touch) {
    const session = await page.context().newCDPSession(page)
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
    for (let i = 1; i <= 8; i++) await session.send('Input.dispatchTouchEvent', {
      type: 'touchMove', touchPoints: [{ x: x + dx * scale * i / 8, y: y + dy * scale * i / 8 }],
    })
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await session.detach()
  } else {
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + dx * scale, y + dy * scale, { steps: 8 })
    await page.mouse.up()
  }
}

test('Japanese launch language keeps the selected document, command and JSON intact', async t => {
  const { page, layer } = await editor(t, { pacLang: 'ja-JP' })
  assert.equal(await page.locator('html').getAttribute('lang'), 'ja')
  await page.locator('.panel-head .paper-avatar').click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: 'CLI コマンドをコピー', exact: true }).waitFor()
  assert.match(await dialog.locator('.mcp-code').textContent(), /^claude mcp add --transport http openpaper /)
  await dialog.locator('.toggle-group button').last().click()
  await dialog.getByRole('button', { name: 'MCP の JSON をコピー', exact: true }).waitFor()
  const config = JSON.parse(await dialog.locator('.mcp-code').textContent())
  assert.equal(config.mcpServers.openpaper.url, origin + '/mcp')
  await dialog.locator('.hotkeys-close').click()
  await layer('board').waitFor()
})

test('localized commands also accept their English names and label the light study separately from font weight', async t => {
  const { page } = await editor(t, { pacLang: 'fr-CA' })
  await page.keyboard.press('Control+p')
  const input = page.locator('.cmd-input')
  for (const query of ['Importer HTML', 'Import HTML']) {
    await input.fill(query)
    assert.equal(await page.locator('.cmd-label').first().textContent(), 'Importer HTML / CSS en calques…')
  }
  await input.press('Enter')
  const study = page.locator('.study-options button').first()
  assert.equal(await study.textContent(), 'Ombre et lumière')
  await study.click()
  assert.match(await page.locator('.html-import textarea').first().inputValue(), /LIGHT STUDIES/)
})

test('motion presets follow the display language and save their original IDs', async t => {
  const doc = cards()
  doc.nodes.board.animations = [{ preset: 'rise' }]
  const { page, save } = await editor(t, { pacLang: 'ja-JP', doc })
  const preset = page.locator('select:has(option[value="rise"])')
  assert.equal(await preset.locator('option[value="rise"]').textContent(), '上昇')
  assert.equal(await preset.locator('option[value="spin"]').textContent(), 'ループ · 回転')
  await save(() => preset.selectOption('spin'), d => d.nodes.board.animations?.[0]?.preset === 'spin')
})

test('keyboard help finds auto layout by name and key chord, and clears searches when closed', async t => {
  const { page } = await editor(t, { phone: true })
  const search = page.getByRole('textbox', { name: '搜索快捷键' })
  const results = page.locator('.hotkeys-group li')
  await page.keyboard.press('Control+Shift+/')
  for (const query of ['自动布局', 'Auto Layout']) {
    await search.fill(query)
    assert.equal(await results.count(), 2)
  }
  for (const query of ['Shift+A', '⇧A', 'shift + a']) {
    await search.fill(query)
    assert.match(await results.innerText(), /添加自动布局/)
  }
  await search.fill('Shift+Alt+A')
  assert.match(await results.innerText(), /移除自动布局/)
  await search.fill('不存在的功能')
  await page.getByText('没有匹配的快捷键').waitFor()
  await page.keyboard.press('Escape')
  await search.waitFor({ state: 'hidden' })
  await page.keyboard.press('Control+Shift+/')
  assert.equal(await search.inputValue(), '')
  await page.getByRole('dialog', { name: '键盘快捷键' }).getByRole('button', { name: '关闭' }).tap()
  await search.waitFor({ state: 'hidden' })
})

test('infer a wrap, drag both gaps, undo the reflow once and remove layout without moving children', async t => {
  const { page, slider, button, position } = await editor(t)
  await page.keyboard.press('Shift+a')
  await button('Remove flex').waitFor()
  await position('C', 320, 20)
  assert.equal(await slider('Row gap').getAttribute('aria-valuenow'), '24')
  await dragGap(page, slider('Row gap'), 0, 12)
  await position('D', 20, 156)
  await dragGap(page, slider('Gap'), 12, 0)
  await position('C', 20, 156)
  await page.keyboard.press('Control+z')
  await position('C', 320, 20)
  await button('Remove flex').click()
  await button('Remove flex').waitFor({ state: 'hidden' })
  await position('D', 20, 156)
  await position('C', 320, 20)
})

test('fractional insets never push an extra card onto a new line or drift after repeated Shift A', async t => {
  const doc = cards()
  Object.assign(doc.nodes.board, { width: 352.75, height: 256.5 })
  doc.nodes.board.children.forEach((key, i) => Object.assign(doc.nodes[key], {
    x: 16.625 + i % 3 * 109.75, y: 16.25 + Math.floor(i / 3) * 124, width: 100, height: 100,
  }))
  const { page, button } = await editor(t, { doc })
  const geometry = () => page.locator('.camera [data-node-id]').evaluateAll(elements => {
    const root = elements[0].getBoundingClientRect()
    const scale = new DOMMatrix(getComputedStyle(document.querySelector('.camera')).transform).a
    return elements.map(el => {
      const rect = el.getBoundingClientRect()
      return [rect.left - root.left, rect.top - root.top, rect.width, rect.height].map(value => Math.round(value / scale * 64) / 64)
    })
  })
  const before = await geometry()
  for (let i = 0; i < 3; i++) {
    await page.keyboard.press('Shift+a')
    await button('Remove flex').waitFor()
    assert.deepEqual(await geometry(), before)
    assert.equal(await page.locator('input[aria-label="Horizontal padding"]').inputValue(), '16.625')
    await page.keyboard.press('Alt+Shift+a')
    await button('Add flex').waitFor()
    assert.deepEqual(await geometry(), before)
  }
})

test('independent grid margins can be set by MCP, edited in the inspector and undone', async t => {
  const grid = { columns: '1fr 1fr 1fr', rows: '1fr 1fr', columnGap: 20, rowGap: 10, padding: 10 }
  const { page, id, byRole, layer, position, save } = await editor(t, { doc: cards(grid) })
  const apply = margin => mcp('auto_layout', { id, nodeIds: ['board'], items: [{ nodeId: 'A', margin }] })
  await apply([4, 12, 8, 16])
  await position('A', 26, 14)
  const row = page.locator('.layer-name').filter({ hasText: /^A$/ })
  if (!await row.count()) await byRole('button', 'Expand layer').first().click()
  await row.click()
  await page.locator('.section-menu:text-is("Layout")').click()
  await byRole('menuitem', 'Alignment and constraints').click()
  const value = page.locator('input[aria-label="Left margin"]')
  assert.equal(await value.inputValue(), '16')
  const width = await layer('A').evaluate(el => el.offsetWidth)
  await save(async () => { await value.fill('22'); await value.press('Enter') }, d => d.nodes.A.css?.marginLeft === '22px')
  await position('A', 32, 14)
  assert.equal(await layer('A').evaluate(el => el.offsetWidth), width - 6)
  await save(() => page.keyboard.press('Control+z'), d => d.nodes.A.css?.marginLeft === '16px')
  await position('A', 26, 14)
  await apply(0)
  await position('A', 10, 10)
})

test('switching from flex to grid and back keeps Fit, insets and separate gutters', async t => {
  const doc = cards()
  doc.nodes.board.layout = { direction: 'row', wrap: true, gap: 10, wrapGap: 24, padding: 20,
    hugH: true, mainAlign: 'start', crossAlign: 'start', alignContent: 'start' }
  const { page, layer, byRole, button, position } = await editor(t, { doc })
  const change = async name => {
    await page.locator('.section-menu:text-is("Layout")').click()
    await byRole('menuitem', name).click()
    await position('B', 170, 20)
    await position('D', 20, 144)
    assert.equal(await layer('board').evaluate(el => el.offsetHeight), 264)
  }
  await change('Grid')
  await button('Remove grid').waitFor()
  await change('Flex')
  await button('Remove flex').waitFor()
  const width = page.locator('input[aria-label="W"]')
  await width.fill('340')
  await width.press('Enter')
  await position('E', 20, 268)
  assert.equal(await layer('board').evaluate(el => el.offsetHeight), 388)
})

test('rotated frames keep CSS boxes when inferring and removing layout via the canvas and MCP', async t => {
  const doc = cards()
  doc.nodes.board.rotation = 17
  doc.nodes.A.rotation = 28
  doc.nodes.B.flipX = true
  const { id, page, button, position, layer, save } = await editor(t, { doc })
  await save(() => page.keyboard.press('Shift+a'), d => !!d.nodes.board.layout)
  await position('A', 20, 20)
  await position('D', 20, 144)
  const { bounds, worldBounds } = await mcp('get_node_info', { id, nodeId: 'A' })
  assert.deepEqual(bounds, { x: 20, y: 20, width: 140, height: 100 })
  const side = (140 + 100) / Math.sqrt(2)
  assert(Math.abs(worldBounds.width - side) < 0.02)
  assert(Math.abs(worldBounds.height - side) < 0.02)
  await mcp('auto_layout', { id, nodeIds: ['board'], remove: true })
  await button('Add flex').waitFor()
  await position('A', 20, 20)
  assert.deepEqual(await layer('A').evaluate(el => [el.offsetWidth, el.offsetHeight]), [140, 100])
  const { svg } = await mcp('get_svg', { id, nodeIds: ['board'] })
  assert.match(svg, /width="140" height="100"/)
  assert.equal(svg.match(/rotate\(28 /g)?.length, 1)
})

function nestedCards() {
  const doc = cards()
  const { board, A, B, C, D, E } = doc.nodes
  Object.assign(board, { width: 800, height: 500, children: ['B'] })
  Object.assign(B, { kind: 'frame', x: 60, y: 60, width: 660, height: 350, children: ['A', 'C', 'E'] })
  Object.assign(A, { kind: 'frame', x: 40, y: 60, children: ['D'] })
  Object.assign(C, { x: 240, y: 60 })
  Object.assign(E, { x: 440, y: 60 })
  for (const node of [A, C, E]) node.parentId = 'B'
  Object.assign(D, { parentId: 'A', kind: 'text', text: 'Label', x: 30, y: 30, width: 80, height: 32 })
  return doc
}

test('double-click stops at the intermediate frame before editing nested text', async t => {
  const { page, layer } = await editor(t, { doc: nestedCards() })
  await layer('D').scrollIntoViewIfNeeded()
  const b = await layer('D').boundingBox()
  const point = [b.x + b.width / 2, b.y + b.height / 2]
  const selected = page.locator('.layer-row[aria-selected=true]')
  await page.mouse.dblclick(...point)
  assert.deepEqual(await selected.allTextContents(), ['A'])
  assert.equal(await layer('D').locator('[contenteditable=true]').count(), 0)
  await page.mouse.dblclick(...point)
  await layer('D').locator('[contenteditable=true]').waitFor()
  assert.deepEqual(await selected.allTextContents(), ['D'])
})

test('canvas picks one level, previews children and keeps nested selections for menus and drags', async t => {
  const doc = nestedCards()
  const { A, B, D } = doc.nodes
  const { page, layer, save } = await editor(t, { doc })
  const selected = async (...names) => {
    const rows = page.locator('.layer-row[aria-selected=true]')
    assert.deepEqual((await rows.allTextContents()).map(name => name.trim()).sort(), names)
  }
  const center = async key => {
    await layer(key).scrollIntoViewIfNeeded()
    const b = await layer(key).boundingBox()
    return [b.x + b.width / 2, b.y + b.height / 2]
  }
  const point = await center('D')
  await page.mouse.click(...point, { button: 'right' })
  await selected('B')
  await page.keyboard.press('Escape')
  await page.mouse.move(...point)
  // Sample the HUD at the top edge of A, far from the outlines of B and D.
  const box = await layer('A').boundingBox()
  await page.waitForFunction(({ x, y, width }) => {
    const hud = document.querySelector('canvas.hud')
    const rect = hud.getBoundingClientRect()
    const scale = hud.width / rect.width
    const pixels = hud.getContext('2d').getImageData((x + width / 3 - rect.x) * scale,
      (y - rect.y) * scale - 3, 1, 7).data
    return pixels.some((value, index) => index % 4 === 3 && value > 0)
  }, box)
  await page.mouse.click(...point)
  await selected('A')
  await page.keyboard.down('Shift')
  await page.mouse.click(...await center('C'))
  await page.mouse.click(...await center('E'))
  await page.keyboard.up('Shift')
  await selected('A', 'C', 'E')
  await page.mouse.click(...point, { button: 'right' })
  await selected('A', 'C', 'E')
  await page.keyboard.press('Escape')
  const moved = await save(async () => {
    await page.mouse.move(...point)
    await page.mouse.down()
    await page.mouse.move(point[0] + 25, point[1] + 40, { steps: 6 })
    await page.mouse.up()
  }, d => d.nodes.A.y !== A.y)
  assert.equal(moved.nodes.B.y, B.y)
  assert.equal(moved.nodes.D.y, D.y)
  for (const id of ['A', 'C', 'E']) {
    assert.equal(moved.nodes[id].parentId, 'B')
    assert.equal(moved.nodes[id].y, moved.nodes.A.y)
  }
  await page.keyboard.down('Control')
  await page.mouse.click(...await center('D'))
  await page.keyboard.up('Control')
  await selected('D')
})

test('a nested move stays in its frame and a drop into a turned sibling keeps the artwork in place', async t => {
  const doc = cards()
  const { board, A, B, C } = doc.nodes
  Object.assign(board, { width: 920, height: 560, children: ['B', 'C'] })
  Object.assign(A, { x: 62, y: 75, width: 88, height: 66, parentId: 'B', rotation: 12 })
  Object.assign(B, { kind: 'frame', x: 100, y: 112, width: 340, height: 270, children: ['A'] })
  Object.assign(C, { kind: 'frame', x: 530, y: 150, width: 300, height: 272, rotation: -24 })
  delete doc.nodes.D
  delete doc.nodes.E
  const { id, layer, page, save } = await editor(t, { doc })
  await page.goto(`${origin}/?layer=A#/f/${id}/p/p/n/A`)
  await layer('A').waitFor()
  const move = async (dx, dy) => {
    // The camera fits the document after navigation. Measure once the layer is stable.
    await layer('A').scrollIntoViewIfNeeded()
    const b = await layer('A').boundingBox()
    const scale = (await layer('board').boundingBox()).width / board.width
    const x = b.x + b.width / 2, y = b.y + b.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + dx * scale, y + dy * scale, { steps: 9 })
    await page.mouse.up()
  }
  const moved = await save(() => move(34, 21), d => d.nodes.A.x !== 62)
  assert.equal(moved.nodes.A.parentId, 'B')
  await save(() => page.keyboard.press('Control+z'), d => d.nodes.A.x === 62)
  const before = await layer('A').boundingBox()
  const next = await save(() => move(471, 110), d => d.nodes.A.parentId === 'C')
  assert.equal(next.nodes.A.rotation, 36)
  const after = await layer('A').boundingBox()
  const scale = (await layer('board').boundingBox()).width / board.width
  assert(Math.abs(after.x - before.x - 471 * scale) < 1)
  assert(Math.abs(after.y - before.y - 110 * scale) < 1)
  await save(() => page.keyboard.press('Control+z'), d => d.nodes.A.parentId === 'B')
  await layer('B').locator('[data-node-id="A"]').waitFor()
})

test('touch spacing follows the axes of a rotated and mirrored grid', async t => {
  const doc = cards({ columns: 'repeat(3,1fr)', rows: '1fr 1fr', columnGap: 12, rowGap: 18, padding: 20 })
  doc.nodes.board.rotation = 24
  doc.nodes.board.flipX = true
  const { page, button, byRole, slider, layer } = await editor(t, { doc, phone: true })
  await button('检查器').tap()
  await byRole('tab', '布局').tap()
  await button('在画布上调整间距').tap()
  const col = slider('列间距')
  await col.waitFor()
  const header = await page.locator('.artboard-label').boundingBox()
  assert(header.y + header.height <= (await layer('board').boundingBox()).y + 1)
  const angle = 24 * Math.PI / 180
  await dragGap(page, col, -20 * Math.cos(angle), -20 * Math.sin(angle), true)
  await page.locator('[aria-label="列间距"][aria-valuenow="32"]').first().waitFor()
  assert.equal(await slider('行间距').getAttribute('aria-valuenow'), '18')
  await button('撤销').tap()
  assert.equal(await col.getAttribute('aria-valuenow'), '12')
})

test('scrubbing a clamped grid gap shows the committed value and continues in one undo step', async t => {
  const grid = { columns: '1fr 1fr 1fr', columnGap: 0, rowGap: 12, padding: 10 }
  const { page, layer, byRole } = await editor(t, { doc: cards(grid) })
  const gap = byRole('textbox', 'Col gap')
  const handle = page.locator('.chip-field').filter({ has: gap }).locator('[data-scrubbable]')
  const rect = await handle.boundingBox()
  const x = rect.x + rect.width / 2
  const y = rect.y + rect.height / 2
  const trackGap = () => layer('board').evaluate(el => {
    const a = el.querySelector('[data-node-id="A"]')
    const b = el.querySelector('[data-node-id="B"]')
    return b.offsetLeft - a.offsetLeft - a.offsetWidth
  })
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x - 20, y, { steps: 4 })
  assert.equal(await trackGap(), 0)
  assert.equal(await gap.inputValue(), '0')
  await page.mouse.move(x + 17, y, { steps: 4 })
  await page.mouse.up()
  assert.equal(await trackGap(), 17)
  assert.equal(await gap.inputValue(), '17')
  await page.keyboard.press('Control+z')
  assert.equal(await trackGap(), 0)
  assert.equal(await gap.inputValue(), '0')
})

test('grid gaps can be adjusted on a touch screen and undone', async t => {
  const grid = { columns: 'repeat(3,minmax(0,1fr))', rows: 'repeat(2,1fr)', columnGap: 12, rowGap: 18, padding: 20 }
  const { page, button, byRole, slider } = await editor(t, { doc: cards(grid), phone: true })
  await button('检查器').tap()
  await byRole('tab', '布局').tap()
  await button('在画布上调整间距').tap()
  const row = slider('行间距')
  await row.waitFor()
  await dragGap(page, row, 0, 20, true)
  await page.locator('[aria-label="行间距"][aria-valuenow="38"]').first().waitFor()
  assert.equal(await slider('列间距').getAttribute('aria-valuenow'), '12')
  await button('撤销').tap()
  await page.locator('[aria-label="行间距"][aria-valuenow="18"]').first().waitFor()
})

test('MCP and the canvas agree about responsive tracks after a partial edit and a reload', async t => {
  const { id, page, layer, position, button, slider } = await editor(t)
  const update = args => mcp('auto_layout', { id, nodeIds: ['board'], ...args })
  await update({ grid: { columns: 3, rows: 2 }, gap: 10, padding: 20,
    items: ['A', 'B', 'C', 'D', 'E'].map(nodeId => ({ nodeId, width: 'fill', height: 'fill' })) })
  await button('Remove grid').waitFor()
  await position('D', 20, 150)
  const next = await update({ gap: 16, items: [{ nodeId: 'D', colSpan: 2 }] })
  await position('D', 20, 153)
  assert.equal(await slider('Row gap').getAttribute('aria-valuenow'), '16')
  const info = await mcp('get_node_info', { id, nodeId: 'D' })
  assert.equal(info.layoutSource, 'browser')
  assert.equal(info.bounds.y, 153)
  assert.equal(Math.round(info.bounds.width), 288)
  await page.reload()
  await layer('board').waitFor()
  await position('D', 20, 153)
  const stored = await (await page.request.get(`${origin}/api/docs/${id}`)).json()
  assert.equal(stored.rev, next.rev)
  assert.equal(stored.doc.nodes.board.grid.rowGap, 16)
})

test('pins follow a filled card through reflow, fixed sizing, code export and MCP edits', async t => {
  const doc = cards()
  const { board, A, B } = doc.nodes
  Object.assign(board, { width: 460, children: ['A'], layout: { direction: 'row', padding: 16, gap: 0 } })
  Object.assign(A, { kind: 'frame', width: 428, height: 160, sizing: { w: 'fill' }, children: ['B'] })
  Object.assign(B, { parentId: 'A', x: 376, y: 18, width: 40, height: 40, constraintsX: 'right' })
  doc.nodes = { board, A, B }
  const { page, id, layer, button, position, save, byRole } = await editor(t, { doc })
  const width = page.locator('input[aria-label=W]')
  await position('B', 376, 18)
  await save(async () => {
    await width.fill('600')
    await width.press('Enter')
  }, body => body.nodes.board.width === 600)
  await position('B', 516, 18)
  const html = await mcp('get_jsx', { id, nodeIds: ['board'], format: 'html' })
  assert.match(html.code, /left:calc\(100% - 52px\)/)
  await mcp('patch_node', { id, nodeId: 'B', patch: { x: 504 } })
  await position('B', 504, 18)
  const row = page.locator('.layer-name').filter({ hasText: /^A$/ }).first()
  if (!await row.count()) await button('Expand layer').first().click()
  await row.click()
  await button('Width sizing').click()
  await save(() => byRole('menuitem', 'Fixed').click(), body => body.nodes.A.width === 568)
  await position('B', 504, 18)
  await page.reload()
  await layer('board').waitFor()
  await position('B', 504, 18)
})

test('leaving with two quick edits sends the latest width in a single keepalive save', async t => {
  const { id, page } = await editor(t)
  await page.evaluate(() => {
    const send = window.fetch
    window.saves = []
    window.fetch = (url, options) => {
      if (options?.method === 'PUT') {
        window.saves.push([JSON.parse(options.body).doc.nodes.board.width, options.keepalive])
      }
      return send(url, options)
    }
  })
  const width = page.locator('input[aria-label="W"]')
  await width.fill('510')
  await width.press('Enter')
  await page.waitForFunction(id => JSON.parse(localStorage.getItem('openpaper:doc:' + id))?.nodes.board.width === 510, id)
  await width.fill('540')
  await width.press('Enter')
  const saved = page.waitForResponse(r => r.url().endsWith('/api/docs/' + id) && r.request().method() === 'PUT' && r.ok())
  await page.evaluate(() => {
    window.dispatchEvent(new Event('beforeunload'))
    window.dispatchEvent(new PageTransitionEvent('pagehide'))
  })
  await saved
  assert.deepEqual(await page.evaluate(() => window.saves), [[540, true]])
  const { doc } = await (await page.request.get(origin + '/api/docs/' + id)).json()
  assert.equal(doc.nodes.board.width, 540)
})

test('a delayed canvas save preserves an agent edit on a different layer', { timeout: 30000 }, async t => {
  const grid = { columns: 'repeat(3,minmax(0,1fr))', rows: 'repeat(2,1fr)', columnGap: 16, rowGap: 24, padding: 20 }
  const { id, page, position, save } = await editor(t, { doc: cards(grid) })
  const file = origin + '/api/docs/' + id
  const first = Promise.withResolvers()
  const release = Promise.withResolvers()
  await page.route(file, async route => {
    if (route.request().method() !== 'PUT') return route.continue()
    first.resolve()
    await release.promise
    await route.continue()
  })
  const body = await save(async () => {
    try {
      const gap = page.locator('input[aria-label="Col gap"]')
      await gap.fill('10')
      await gap.press('Enter')
      await first.promise
      await mcp('patch_node', { id, nodeId: 'B', patch: { fill: '#e0603a' } })
    } finally {
      release.resolve()
    }
  }, doc => doc.nodes.board.grid?.columnGap === 10 && doc.nodes.B.fill === '#e0603a')
  assert.equal(body.nodes.board.grid.columnGap, 10)
  await page.reload()
  await position('B', 170, 20)
  const { doc } = await (await page.request.get(file)).json()
  assert.equal(doc.nodes.board.grid.rowGap, 24)
  assert.equal(doc.nodes.B.fill, '#e0603a')
})

test('imported CJK text keeps its own language through inline editing, undo, redo and reload', async t => {
  const { id, layer, page, save } = await editor(t)
  await mcp('write_html', { id, mode: 'replace', html: '<html lang="zh-CN"><section id="poster" style="width:520px;padding:24px">' +
    '<div id="line" style="font:28px/40px system-ui">山水<span lang="ja">日本語</span>月色</div></section></html>' })
  const line = layer('line')
  const japanese = line.locator('span[lang="ja"]')
  await line.waitFor()
  assert.equal(await page.locator('html').getAttribute('lang'), 'en')
  assert.equal(await line.getAttribute('lang'), 'zh-CN')
  assert.equal(await japanese.textContent(), '日本語')
  const bounds = await line.boundingBox()
  await page.mouse.dblclick(bounds.x + 14, bounds.y + 15)
  await line.locator('[contenteditable=true]').waitFor()
  assert.equal(await japanese.textContent(), '日本語')
  await page.keyboard.press('Control+End')
  await page.keyboard.insertText('。')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Control+z')
  assert.equal(await line.textContent(), '山水日本語月色')
  const saved = await save(() => page.keyboard.press('Control+Shift+z'), doc => doc.nodes.line?.text.endsWith('。'))
  assert.equal(saved.nodes.line.lang, 'zh-CN')
  assert.equal(saved.nodes.line.textRuns.find(run => run.lang === 'ja')?.text, '日本語')
  await page.reload()
  await line.waitFor()
  assert.equal(await japanese.textContent(), '日本語')
  assert.equal(await line.textContent(), '山水日本語月色。')
})

test('nested Auto Layout lets longer text grow without moving the action out of its row', async t => {
  const { id, page, layer } = await editor(t)
  const [example] = await mcp('get_design_guide', { topic: 'example' }, true)
  const { rootIds: [nodeId] } = await mcp('write_html', { id, html: example.text.slice(example.text.indexOf('<style>')), mode: 'replace' })
  await layer('details').waitFor()
  const getRow = async () => {
    const tree = await mcp('get_tree_summary', { id, nodeId, measure: true })
    assert.equal(tree.layoutSource, 'browser')
    return tree.children[1].children[0]
  }
  const before = await getRow()
  const text = '周六 19:30 · 二号厅 · 98 分钟 · 映后导演与摄影指导将来到现场，与观众一起分享影片拍摄过程中的故事。'
  await mcp('set_text_content', { id, nodeId: 'details', text })
  await layer('details').getByText(text).first().waitFor()
  await mcp('auto_layout', { id, nodeIds: [nodeId], width: 390 })
  await page.waitForFunction(id => document.querySelector(`.camera [data-node-id="${id}"]`)?.offsetWidth === 390, nodeId)
  const row = await getRow()
  const [copy, action] = row.children
  assert(row.height > before.height)
  assert(copy.x + copy.width < action.x)
  assert(Math.abs(action.width - before.children[1].width) < 0.01)
  assert(Math.abs(action.x + action.width - row.width) < 0.1)
  await page.reload()
  await layer('details').waitFor()
  assert.equal((await getRow()).children[0].children[1].text, text)
})

test('returning a pinned label to its layout clears old offsets and supports undo', async t => {
  const { id, page, layer, position, save } = await editor(t)
  const html = `<div style="display:flex;flex-direction:column;width:320px;height:180px;padding:12px">
    <div id="label" style="position:absolute;right:20px;top:10px">First</div></div>`
  await mcp('write_html', { id, html, motion: 'none', mode: 'replace' })
  await layer('label').waitFor()
  await page.goto(new URL('/#/f/' + id + '/p/p/n/label', origin).href)
  const pinned = page.getByRole('checkbox', { name: /Absolute position/ })
  assert.equal(await pinned.isChecked(), true)
  await save(() => page.keyboard.press('Alt+p'), doc => !doc.nodes.label.absoluteInFlex)
  await position('label', 12, 12)
  const undone = await save(() => page.keyboard.press('Control+z'), doc => doc.nodes.label.absoluteInFlex === true)
  assert.equal(undone.nodes.label.css.right, '20px')
  await save(() => pinned.click(), doc => !doc.nodes.label.absoluteInFlex)
  await page.reload()
  await position('label', 12, 12)
})

test('responsive preview resizes a real study without writing it, with the same dimensions as the PNG', async t => {
  const { id, page, layer, button, slider } = await editor(t)
  const art = await mcp('write_html', { id, template: 'brew', mode: 'replace' })
  const [nodeId] = art.rootIds
  await layer(nodeId).waitFor()
  const review = await mcp('review_design', { id, nodeId, widths: [390, 768, 1440] })
  assert.equal(review.positionsChecked, true)
  assert.deepEqual(review.artboards.flatMap(board => board.issues), [])
  const narrow = review.artboards.find(board => board.measuredWidth === 390)
  assert(narrow.stats.moving > 0 && narrow.stats.autoLayout > 0)
  await button('Responsive preview').click()
  await button('390').click()
  const dimensions = page.locator('.review-summary strong')
  await dimensions.filter({ hasText: '390 × ' + Math.round(narrow.measuredHeight) }).waitFor()
  await slider('Adjust preview width').press('Shift+ArrowRight')
  await dimensions.filter({ hasText: '400 × ' }).waitFor()
  await button('Play motion').click()
  await page.waitForFunction(() => document.querySelector('.review-stage').getAnimations({ subtree: true })
    .some(a => a.id.startsWith('pac-motion')))
  await button('Close preview').click()
  const [image] = await mcp('get_screenshot', { id, nodeId, previewWidth: 390, scale: 1 }, true)
  assert.equal(image.mimeType, 'image/png')
  const png = Buffer.from(image.data, 'base64')
  assert.equal(png.readUInt32BE(16), 390)
  assert.equal(png.readUInt32BE(20), Math.ceil(narrow.measuredHeight))
  const stored = await (await page.request.get(`${origin}/api/docs/${id}`)).json()
  assert.equal(stored.rev, art.rev)
  assert.equal(stored.doc.nodes[nodeId].width, 1200)
})

test('measure text over actual light and dark pixels without moving a single layer', async t => {
  const doc = cards()
  const { nodes } = doc
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 290"><path fill="white" d="M0 0H480V145H0Z"/><path d="M0 145H480V290H0Z"/></svg>'
  nodes.board.children = ['A', 'B', 'C']
  nodes.A = { ...nodes.A, kind: 'image', x: 0, y: 0, width: 480, height: 290,
    imageSrc: 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64') }
  for (const [key, y] of [['B', 50], ['C', 200]]) {
    nodes[key] = { ...nodes[key], kind: 'text', x: 24, y, width: 200, height: 40, fill: undefined,
      color: '#fff', text: 'Same foreground', fontSize: 16 }
  }
  delete nodes.D
  delete nodes.E
  const { id, page, button } = await editor(t, { doc })
  const args = { id, nodeId: 'board' }
  const before = (await mcp('review_design', args)).artboards[0]
  assert(!before.contrast)
  assert(!before.issues.some(i => i.rule === 'low-contrast'))
  const measured = (await mcp('review_design', { ...args, sampleContrast: true })).artboards[0]
  assert.deepEqual(measured.contrast.map(c => [c.name, c.ratio]), [['B', 1], ['C', 21]])
  assert.deepEqual(measured.issues.filter(i => i.rule === 'low-contrast').map(i => i.nodeId), ['B'])
  await button('Responsive preview').click()
  await button('Measure text contrast').click()
  await page.locator('.review-contrast summary').click()
  await page.locator('.contrast-row').filter({ hasText: '21.00:1' }).waitFor()
  await button('390').click()
  await page.locator('.review-contrast summary').waitFor({ state: 'detached' })
  await button('Original').click()
  await button('Measure text contrast').click()
  await page.locator('.review-issue[data-rule="low-contrast"]').click()
  await page.locator('.review-dialog').waitFor({ state: 'detached' })
  const stored = await (await page.request.get(`${origin}/api/docs/${id}`)).json()
  assert.equal(stored.rev, 1)
})

test('saving, linking and overriding a color each undo the paint and binding together', async t => {
  const doc = cards()
  doc.nodes.B.fill = '#326755'
  const { page, button, save } = await editor(t, { doc })
  const select = name => page.locator('.layer-name').getByText(name, { exact: true }).click()
  const tokens = () => page.locator('.fill-card').first().getByRole('button', { name: 'Color tokens' }).click()
  const undo = () => page.keyboard.press('Control+z')
  const redo = () => page.keyboard.press('Control+Shift+z')
  await button('Expand layer').first().click()
  await select('A')
  await tokens()
  const result = await save(() => button('+ Save color as token').click(), d => d.nodes.A.fillToken)
  const token = result.nodes.A.fillToken
  assert.equal(result.tokens[0].id, token)
  await button('Close color picker').click()
  const before = await save(undo, d => !d.nodes.A.fillToken)
  assert.equal(before.tokens?.length ?? 0, 0)
  await save(redo, d => d.nodes.A.fillToken === token)
  await select('B')
  await tokens()
  await save(() => page.locator('.color-token-item').click(), d => d.nodes.B.fillToken === token)
  const color = d => d.nodes.B.fills?.[0]?.color ?? d.nodes.B.fill
  const prior = await save(undo, d => color(d) === '#326755')
  assert.equal(prior.nodes.B.fillToken, undefined)
  await save(redo, d => d.nodes.B.fillToken === token)
  await tokens()
  await save(() => page.locator('.color-swatch-dot[aria-label="#fff" i]').click(), d => !d.nodes.B.fillToken)
  const linked = await save(undo, d => color(d) === '#445566')
  assert.equal(linked.nodes.B.fillToken, token)
})

test('two opacity digits undo together and do not leak through Tab to a sibling', async t => {
  const { page, layer, button } = await editor(t)
  const opacity = key => layer(key).evaluate(el => Number(getComputedStyle(el).opacity))
  await button('Expand layer').first().click()
  await page.locator('.layer-name').filter({ hasText: /^A$/ }).click()
  await page.keyboard.press('3')
  await page.keyboard.press('5')
  assert.equal(await opacity('A'), 0.35)
  await page.keyboard.press('Control+z')
  assert.equal(await opacity('A'), 1)
  await page.keyboard.press('5')
  await page.keyboard.press('Tab')
  await page.keyboard.press('3')
  assert.equal(await opacity('A'), 0.5)
  assert.equal(await opacity('B'), 0.3)
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  assert.equal(await page.locator('.layer-row[aria-selected=true]').count(), 0)
})

test('after collapsing layers, Tab reveals the next selection but movement does not reopen the branch', async t => {
  const { page, button, position } = await editor(t)
  await button('Expand layer').first().click()
  const selected = page.locator('.layer-row[aria-selected=true] .layer-name')
  const b = page.locator('.layer-name').filter({ hasText: /^B$/ })
  await page.locator('.layer-name').filter({ hasText: /^A$/ }).click()
  await page.keyboard.press('Alt+l')
  await b.waitFor({ state: 'detached' })
  await page.keyboard.press('Tab')
  await b.waitFor()
  assert.deepEqual(await selected.allTextContents(), ['B'])
  await button('Collapse layer').first().click()
  await page.keyboard.press('ArrowRight')
  await position('B', 171, 20)
  assert.equal(await b.count(), 0)
  await page.keyboard.press('Shift+Tab')
  await b.waitFor()
  assert.deepEqual(await selected.allTextContents(), ['A'])
})

test('a locked parent protects nested layout and shape edits until explicitly unlocked', async t => {
  const doc = cards({ columns: 'repeat(3,1fr)', padding: 20, columnGap: 10, rowGap: 24 })
  doc.nodes.board.locked = true
  const { page, layer, button, save } = await editor(t, { doc })
  await button('Unlock layer').waitFor()
  assert.equal(await button('Rotate 90°').count(), 0)
  await button('Expand layer').first().click()
  await page.locator('.layer-name').filter({ hasText: /^A$/ }).click()
  for (const key of [']', 'Alt+c', 'ArrowLeft', 'Delete']) await page.keyboard.press(key)
  await button('Select locked parent').click()
  await button('Unlock layer').click()
  const edited = await save(() => button('Rotate 90°').click(), d => d.nodes.board.rotation === 90)
  assert.deepEqual(edited.nodes.board.children, doc.nodes.board.children)
  assert(!edited.nodes.A.clip)
  assert.equal(edited.nodes.A.x, 20)
  await page.keyboard.press('Control+z')
  await page.keyboard.press('Control+z')
  await button('Unlock layer').waitFor()
  assert.equal(await layer('board').evaluate(el => el.style.transform.includes('90deg')), false)
})

test('create a component and a linked copy, override its text and reopen without modifying the main component', async t => {
  const doc = cards()
  const { nodes } = doc
  nodes.A.kind = 'frame'
  nodes.A.children = ['label']
  nodes.label = { ...nodes.B, id: 'label', name: 'Label', x: 8, y: 8, width: 110, height: 30,
    kind: 'text', text: 'Original', parentId: 'A', fill: undefined, color: '#fff', fontSize: 16 }
  const { page, layer, byRole, save, button } = await editor(t, { doc })
  const row = page.locator('.layer-name').filter({ hasText: /^A$/ }).first()
  if (!await row.count()) await button('Expand layer').first().click()
  for (const name of ['Create component', 'Create instance']) {
    await row.click({ button: 'right' })
    await byRole('menuitem', name).click()
  }
  const copy = page.locator('.camera .node-instance')
  await copy.waitFor()
  const instanceId = await copy.getAttribute('data-node-id')
  const label = page.locator('input[aria-label="Label"]')
  await save(async () => {
    await label.fill('Variant')
    await label.press('Enter')
  }, body => body.nodes[instanceId]?.overrides?.label?.text === 'Variant')
  await page.reload()
  await copy.waitFor()
  assert.equal(await copy.textContent(), 'Variant')
  assert.equal(await layer('label').textContent(), 'Original')
})

test('the command palette reopens with empty input and defers Enter while composing text', async t => {
  const { page, button } = await editor(t)
  const input = page.locator('.cmd-input')
  for (let n = 0; n < 3; n++) {
    await page.keyboard.press('Control+p')
    await input.waitFor()
    assert.equal(await input.inputValue(), '')
    await page.keyboard.type('Import HTML')
    await input.dispatchEvent('keydown', { key: 'Enter', code: 'Enter', isComposing: true, bubbles: true })
    assert.ok(await input.isVisible())
    await page.keyboard.press('Enter')
    await button('Load .html file').waitFor()
    await page.keyboard.press('Escape')
    await page.locator('.html-import').waitFor({ state: 'hidden' })
  }
})

test('zooming out keeps small flex items in the layout and restores text when zooming in', async t => {
  const doc = cards()
  Object.assign(doc.nodes.board, { width: 30000, height: 2400,
    layout: { direction: 'row', mainAlign: 'start', crossAlign: 'start', gap: 8, padding: 0 } })
  Object.assign(doc.nodes.A, { kind: 'text', width: 16, height: 14, text: 'Aa', fontSize: 9, lineHeight: 1 })
  Object.assign(doc.nodes.D, { kind: 'text', absoluteInFlex: true, width: 16, height: 14, text: 'Bb', fontSize: 9, lineHeight: 1 })
  const { page, layer } = await editor(t, { doc })
  for (let n = 0; n < 2; n++) {
    await page.keyboard.press('Shift+1')
    await page.waitForFunction(() => new DOMMatrix(getComputedStyle(document.querySelector('.camera')).transform).a < 0.1)
    assert.equal(await layer('A').textContent(), 'Aa')
    assert.equal(await layer('B').evaluate(el => el.offsetLeft), 24)
    await page.keyboard.press('Control+0')
    await layer('D').waitFor()
    assert.equal(await layer('D').textContent(), 'Bb')
    assert.equal(await layer('B').evaluate(el => el.offsetLeft), 24)
  }
})

test('imported SVGs keep fractional viewports and labels retain stacking and decoration after reload', async t => {
  const { page, layer, button, save } = await editor(t)
  const source = { name: 'chart.html', mimeType: 'text/html', buffer: Buffer.from(`
    <div id="chart" style="position:relative;width:220px">
      <svg id="curve" style="display:inline-block" width="214.5" height="81.4" viewBox="0 0 200 76">
        <path d="M0 0L200 76" stroke="red" stroke-width="3" />
      </svg>
      <div id="label" style="position:absolute;left:88px;top:30px;z-index:3;text-decoration:line-through 1px #ff0000">42%</div>
    </div>`) }
  await page.keyboard.press('Control+Alt+i')
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), button('Load .html file').click()])
  await picker.setFiles([source])
  await page.getByLabel('Add automatic motion').uncheck()
  const doc = await save(() => button('Insert onto canvas').click(), d => !!d.nodes.chart)
  assert.deepEqual(doc.nodes.chart.children, ['curve', 'label'])
  for (const reload of [false, true]) {
    if (reload) await page.reload()
    const result = await layer('curve').evaluate(async el => {
      const svg = el.querySelector('svg')
      const image = svg?.querySelector('image')
      if (!image) return null
      await image.decode()
      return [svg.width.baseVal.value, svg.height.baseVal.value]
    })
    assert.ok(result && Math.abs(result[0] - 214.5) < 0.02 && Math.abs(result[1] - 81.4) < 0.02)
    assert.equal(await layer('label').evaluate(el => getComputedStyle(el).zIndex), '3')
    assert.equal(await layer('label').evaluate(el => getComputedStyle(el.firstElementChild).textDecorationThickness), '1px')
  }
})

test('HTML import previews linked images locally, uploads each once and retains relative sizes after reload', async t => {
  const { page, layer, button, save } = await editor(t)
  const photo = { name: 'sample photo.png', mimeType: 'image/png', buffer: await layer('A').screenshot() }
  const source = { name: 'demo.html', mimeType: 'text/html', buffer: Buffer.from(`
    <main id="demo" style="display:flex;flex-direction:column;width:280px">
      <div id="hero" style="height:80px;background:url(./assets/sample%20photo.png?v=2) 30% 40% / 140% auto no-repeat"></div>
      <img id="picture" style="width:50%" src="assets/sample%20photo.png">
    </main>`) }
  let uploads = 0
  page.on('request', request => {
    if (request.url().endsWith('/api/assets') && request.method() === 'POST') uploads++
    assert.ok(!request.url().includes('sample%20photo.png'))
  })
  const open = async () => {
    await page.keyboard.press('Control+Alt+i')
    const [picker] = await Promise.all([page.waitForEvent('filechooser'), button('Load .html file').click()])
    await picker.setFiles([photo, source, { ...photo, name: 'unused.png' }])
    await page.locator('.linked-images summary').click()
    await page.locator('.linked-path img').evaluate(img => img.decode())
    assert.equal(uploads, 0)
  }
  await open()
  await page.keyboard.press('Escape')
  await open()
  await page.getByLabel('Add automatic motion').uncheck()
  const doc = await save(() => button('Insert onto canvas').click(), d => !!d.nodes.demo)
  assert.equal(uploads, 1)
  assert.ok(doc.nodes.hero.fills[0].raw.includes(doc.nodes.picture.imageSrc))
  assert.match(doc.nodes.picture.imageSrc, /^api\/assets\/[a-f0-9]{40}$/)
  assert.ok(!JSON.stringify(doc).includes('blob:'))
  await page.reload()
  const image = layer('picture').locator('img')
  const [w, h, naturalW, naturalH] = await image.evaluate(async img => {
    await img.decode()
    return [img.offsetWidth, img.offsetHeight, img.naturalWidth, img.naturalHeight]
  })
  assert.equal(w, 140)
  assert.ok(Math.abs(h - w * naturalH / naturalW) <= 1)
  assert.equal(uploads, 1)
})

test('pasting HTML with a local picture waits for the file and retains the selected container', async t => {
  const { page, layer, button, save } = await editor(t)
  const markup = '<div id="poster" style="width:150px"><img id="photo" src="./files/art.png"></div>'
  const picture = { name: 'art.png', mimeType: 'image/png', buffer: await layer('A').screenshot() }
  await page.context().grantPermissions(['clipboard-write'], { origin })
  const paste = async () => {
    await page.evaluate(t => navigator.clipboard.writeText(t), markup)
    await page.keyboard.press('ControlOrMeta+v')
    await page.locator('.linked-images summary').waitFor()
    assert.equal(await page.getByRole('textbox', { name: 'HTML source' }).inputValue(), markup)
    assert.ok(await page.getByLabel('Insert in selected frame').isChecked())
    assert.equal(await layer('poster').count(), 0)
  }
  await paste()
  await page.keyboard.press('Escape')
  await page.locator('.html-import').waitFor({ state: 'hidden' })
  await paste()
  const [files] = await Promise.all([page.waitForEvent('filechooser'), button('Add linked images').click()])
  await files.setFiles(picture)
  const doc = await save(() => button('Insert onto canvas').click(), d => !!d.nodes.poster)
  assert.equal(doc.nodes.poster.parentId, 'board')
  assert.match(doc.nodes.photo.imageSrc, /^api\/assets\/[a-f0-9]{40}$/)
  await save(() => page.keyboard.press('Control+z'), d => !d.nodes.poster)
  assert.equal(await layer('photo').count(), 0)
})

test('a shared layer link survives opening the phone inspector before hashchange', async t => {
  const { page, button, id } = await editor(t, { phone: true })
  const target = `#/f/${id}/p/p/n/A`
  const observed = await button('检查器').evaluate(async (inspector, hash) => {
    const done = new Promise(resolve => window.addEventListener('hashchange', () => resolve(location.hash), { once: true }))
    location.hash = hash
    inspector.click()
    return done
  }, target)
  assert.equal(observed, target)
  assert.equal(await page.evaluate(() => window.paper.snapshot().selection[0]?.id), 'A')
  for (const [move, name] of [['back', 'board'], ['forward', 'A']]) {
    await page.evaluate(direction => history[direction](), move)
    await page.waitForFunction(id => window.paper.snapshot().selection[0]?.id === id, name)
    assert.equal(new URL(page.url()).hash, `#/f/${id}/p/p/n/${name}`)
  }
})

test('a direct link stays open when other synchronized document bodies exceed browser storage', async t => {
  const ids = []
  for (let i = 0; i < 4; i++) {
    const id = randomUUID()
    ids.push(id)
    await mcp('create_document', { id, name: 'Large ' + i, doc: { ...cards(), metadata: { notes: 'z'.repeat(2000000) } } })
  }
  const context = await browser.newContext()
  t.after(async () => {
    await context.close()
    for (const id of ids) await fetch(origin + '/api/docs/' + id, { method: 'DELETE' })
  })
  const page = await context.newPage()
  const url = origin + '/#/f/' + ids.at(-1) + '/p/p/n/B'
  await page.goto(url)
  await page.locator('.camera [data-node-id=B]').waitFor()
  assert.equal(await page.locator('.file-browser').count(), 0)
  assert.ok(page.url().includes(ids.at(-1)))
  await page.reload()
  await page.locator('.camera [data-node-id=B]').waitFor()
  assert.ok(page.url().includes(ids.at(-1)))
})

test('Dashboard draws thumbnails as they scroll into view, and says when a file cannot be opened offline', async t => {
  const ids = []
  for (let i = 0; i < 60; i++) {
    const id = randomUUID()
    ids.push(id)
    await mcp('create_document', { id, name: 'Lazy ' + i, doc: cards() })
  }
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 }, locale: 'en-US' })
  t.after(async () => {
    await context.close()
    for (const id of ids) await fetch(origin + '/api/docs/' + id, { method: 'DELETE' })
  })
  const page = await context.newPage()
  const bodies = new Set()
  page.on('request', r => { const id = r.url().match(/\/api\/docs\/([^/?]+)$/)?.[1]; if (id) bodies.add(id) })
  const drawn = name => page.locator(`.fb-item[aria-label="${name}"] .fb-thumb img`).waitFor()
  await page.goto(origin)
  await drawn('Lazy 59')
  await page.waitForTimeout(500)
  assert.ok(bodies.size < 40, `${bodies.size} bodies for the first screen`)
  assert.equal(bodies.has(ids[0]), false)
  await context.setOffline(true)
  await page.locator('.fb-item[aria-label="Lazy 0"]').dispatchEvent('dblclick')
  await page.locator('.toast[data-visible=true]', { hasText: 'Could not open this file' }).waitFor()
  await page.locator('.fb-item[aria-label="Lazy 59"]').dispatchEvent('dblclick')
  await page.locator('.camera [data-node-id=board]').waitFor()
  await context.setOffline(false)
  await page.locator('.home-tab').click()
  await page.locator('.fb-item[aria-label="Lazy 0"]').scrollIntoViewIfNeeded()
  await drawn('Lazy 0')
})

// Sequences that lost work, in a real browser. Every window of a library
// shares one browser store, and api.down cuts the connection of one window.
async function library(t, ...docs) {
  const ids = []
  for (const doc of docs) {
    ids.push(randomUUID())
    await mcp('create_document', { id: ids.at(-1), name: t.name + ' ' + ids.length, doc })
  }
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 }, locale: 'en-US' })
  const known = new Set((await list()).map(file => file.id))
  t.after(async () => {
    await context.close()
    for (const file of await list()) if (ids.includes(file.id) || !known.has(file.id)) await fetch(origin + '/api/docs/' + file.id, { method: 'DELETE' })
  })
  async function list() {
    return (await (await fetch(origin + '/api/docs?trashed=1')).json()).docs
  }
  const read = async id => (await (await fetch(origin + '/api/docs/' + id)).json()).doc.nodes
  const open = async (hash, api = { down: false }) => {
    const page = await context.newPage()
    page.setDefaultTimeout(15000)
    await page.route('**/api/**', route => api.down ? route.abort() : route.fallback())
    await page.goto(origin + '/' + hash)
    const select = async (id, layer) => {
      await page.evaluate(hash => { location.hash = hash }, `#/f/${id}/p/p/n/${layer}`)
      await page.waitForFunction(id => localStorage.getItem('openpaper:current-doc') === id, id)
      await page.locator(`.camera [data-node-id="${layer}"]`).waitFor()
    }
    /** Set the width of the selected layer and wait for the autosave in the browser. */
    const width = async (id, layer, value) => {
      const field = page.locator('input[aria-label="W"]')
      await field.fill(String(value))
      await field.press('Enter')
      await page.waitForFunction(([id, layer, value]) => JSON.parse(localStorage.getItem('openpaper:doc:' + id))?.nodes[layer].width === value, [id, layer, value])
    }
    const online = async () => {
      api.down = false
      await page.evaluate(() => window.dispatchEvent(new Event('online')))
    }
    return { page, api, select, width, online }
  }
  /** Wait until files on the server, copies included, hold all these widths. */
  const saved = async (...edits) => {
    for (let i = 0; i < 100; i++) {
      const all = await Promise.all((await list()).filter(file => ids.includes(file.id) || !known.has(file.id)).map(file => read(file.id)))
      if (edits.every(([layer, value]) => all.some(nodes => nodes[layer]?.width === value))) return
      await new Promise(done => setTimeout(done, 100))
    }
    assert.fail('not saved: ' + JSON.stringify(edits))
  }
  return { ids, open, read, saved, list }
}

test('archiving the open file offline leaves nothing to draw on by mistake', async t => {
  const { ids: [a, b], open, read, saved } = await library(t, cards(), cards())
  const { page, api, select, width, online } = await open(`#/f/${a}/p/p/n/A`)
  await page.locator('.camera [data-node-id=A]').waitFor()
  api.down = true
  await page.locator('.home-tab').click()
  await page.locator(`.fb-item[aria-label="${t.name} 1"]`).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Move to Archive' }).click()
  await page.locator(`.fb-item[aria-label="${t.name} 1"]`).waitFor({ state: 'detached' })
  await page.keyboard.press('ControlOrMeta+o') // back to the canvas
  await page.waitForTimeout(300)
  assert.equal(await page.locator('.camera [data-node-id=A]').count(), 0)
  await online()
  await select(b, 'A')
  await width(b, 'A', 155)
  await saved(['A', 155])
  assert.equal((await read(a)).A.width, 140)
  assert.equal((await read(b)).A.width, 155)
})

test('an old copy opens while the newer version stalls, and neither side loses a change', async t => {
  const { ids: [a, b], open, read, saved } = await library(t, cards(), cards())
  const { page, select, width } = await open(`#/f/${b}/p/p/n/A`)
  await page.locator('.camera [data-node-id=A]').waitFor()
  await select(a, 'A')
  const release = Promise.withResolvers()
  t.after(release.resolve)
  await page.route('**/api/docs/' + b, async route => {
    if (route.request().method() === 'GET') await release.promise
    await route.fallback().catch(() => {})
  })
  const listed = page.waitForResponse(r => r.url().endsWith('/api/docs?trashed=1'))
  await mcp('patch_node', { id: b, nodeId: 'B', patch: { width: 99 } })
  await listed
  await select(b, 'A')
  await width(b, 'A', 155)
  release.resolve()
  await saved(['A', 155], ['B', 99])
  assert.equal((await read(b)).A.width, 155)
  assert.equal((await read(b)).B.width, 99)
  await page.waitForFunction(() => document.querySelector('.camera [data-node-id="B"]').offsetWidth === 99)
})

test('work drawn offline survives a crash of the tab and a change on the server', async t => {
  const { ids: [a], open, saved } = await library(t, cards())
  const { page, api, width } = await open(`#/f/${a}/p/p/n/A`)
  await page.locator('.camera [data-node-id=A]').waitFor()
  api.down = true
  await width(a, 'A', 155)
  await page.goto('chrome://crash').catch(() => {})
  await mcp('patch_node', { id: a, nodeId: 'B', patch: { width: 99 } })
  await open(`#/f/${a}`)
  await saved(['A', 155], ['B', 99])
})

test('a second window that continues an offline draft saves its own work too', async t => {
  const { ids: [a], open, saved } = await library(t, cards())
  const one = await open(`#/f/${a}/p/p/n/A`)
  await one.page.locator('.camera [data-node-id=A]').waitFor()
  one.api.down = true
  await one.width(a, 'A', 155)
  const two = await open(`#/f/${a}/p/p/n/B`, { down: true })
  await two.page.waitForFunction(() => document.querySelector('.camera [data-node-id="A"]')?.offsetWidth === 155)
  await two.width(a, 'B', 99)
  // The first window draws on. Its save raises the revision of the shared draft.
  await one.width(a, 'A', 160)
  await one.online()
  await saved(['A', 160])
  await two.online()
  await saved(['A', 160], ['B', 99])
})

test('a draft of a new file never overwrites its first upload from another window', async t => {
  const { open, saved, list } = await library(t)
  const one = await open('', { down: true })
  await one.page.evaluate(doc => { localStorage.clear(); localStorage.setItem('paper-canvas-doc-v2', doc) }, JSON.stringify(cards()))
  await one.page.reload()
  await one.page.locator('.camera [data-node-id=A]').waitFor()
  const [{ id }] = await one.page.evaluate(() => JSON.parse(localStorage.getItem('openpaper:docs')))
  const two = await open(`#/f/${id}/p/p/n/A`, { down: true })
  await two.page.locator('.camera [data-node-id=A]').waitFor()
  await one.select(id, 'A')
  await one.width(id, 'A', 155)
  await one.online()
  await saved(['A', 155])
  await one.page.waitForFunction(id => JSON.parse(localStorage.getItem('openpaper:docs')).find(file => file.id === id).rev === 1, id)
  await two.width(id, 'A', 99)
  await two.page.close()
  await one.page.close()
  await open(`#/f/${id}`)
  await saved(['A', 155], ['A', 99])
  assert.ok((await list()).some(file => file.id === id))
})

test('Create image submits one prompt and saves the result without opening the upload picker', async t => {
  const { page, layer, button, byRole, save } = await editor(t)
  const png = await layer('A').screenshot()
  const requests = []
  let pickers = 0
  page.on('filechooser', () => { pickers++ })
  await page.route('**/~pac/images', route => {
    if (route.request().method() === 'POST') {
      requests.push(route.request().postDataJSON())
      return route.fulfill({ json: { id: 'image-1' } })
    }
    const model = { id: 'fixture', ratios: ['1:1'], prices: {}, defaultResolution: null, usd: null, upTo: false, maxReferences: 0 }
    return route.fulfill({ json: { defaultModel: model.id, models: [model] } })
  })
  await page.route('**/~pac/images/image-1', route => route.fulfill({ json: { id: 'image-1', status: 'completed' } }))
  await page.route('**/~pac/images/image-1/file', route => route.fulfill({ contentType: 'image/png', body: png }))

  await button('Create image').click()
  const panel = byRole('dialog', 'Create image')
  await panel.getByRole('textbox', { name: 'Prompt' }).fill('A kite')
  assert.equal(requests.length, 0)
  const images = doc => Object.values(doc.nodes).filter(node => node.kind === 'image')
  const saved = await save(() => panel.getByRole('button', { name: 'Generate' }).click(),
    doc => images(doc).some(node => node.imageSrc))
  assert.deepEqual(requests, [{ model: 'fixture', prompt: 'A kite', ratio: '1:1' }])
  assert.equal(images(saved).length, 1)
  assert.match(images(saved)[0].imageSrc, /^api\/assets\//)
  assert.equal(pickers, 0)

  await panel.getByRole('button', { name: 'Close' }).click()
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), page.keyboard.press('Control+Shift+k')])
  assert.equal(await picker.element().getAttribute('accept'), 'image/*')
  assert.equal(requests.length, 1)
})

test('AI SVG previews before inserting editable layers and never retries while pending', async t => {
  const { page, layer, button, byRole, save, id } = await editor(t)
  const model = 'gpt-6-luna'
  const calls = []
  let finish
  const pending = new Promise(resolve => { finish = resolve })
  await page.route('**/~pac/images', async route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { models: [], svgModel: model } })
    calls.push(route.request().postDataJSON())
    await pending
    return route.fulfill({ json: { svg: '<svg viewBox="0 0 512 512"><circle data-name="Sun" cx="300" cy="130" r="70" fill="#ff9900"/><path data-name="Peak" d="M20 450L200 170L480 450Z" fill="#123456"/></svg>' } })
  })
  await button('Generate SVG with AI').click()
  const dialog = byRole('dialog', 'Generate SVG with AI')
  const submit = button('Generate preview')
  const insert = button('Insert SVG')
  assert.ok(await submit.isDisabled())
  assert.ok(await insert.isDisabled())
  await dialog.getByRole('textbox').fill('A sunny mountain')
  await submit.click()
  await button('Generating…').waitFor()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Control+Shift+j')
  assert.ok(await button('Generating…').isDisabled())
  finish()
  const split = byRole('checkbox', 'Split into editable layers (2)')
  await split.waitFor()
  assert.ok(await split.isChecked())
  assert.equal((await (await page.request.get(origin + '/api/docs/' + id)).json()).rev, 1)
  assert.deepEqual(calls, [{ kind: 'svg', model, prompt: 'A sunny mountain' }])
  const doc = await save(() => insert.click(), d => d.nodes.board.children.length === 6)
  const frame = doc.nodes[doc.nodes.board.children.at(-1)]
  assert.equal(frame.kind, 'frame')
  assert.ok(frame.height <= doc.nodes.board.height)
  const [sun, peak] = frame.children.map(k => doc.nodes[k])
  assert.deepEqual([sun.name, peak.name], ['Sun', 'Peak'])
  assert.equal(sun.kind, 'vector')
  assert.ok(sun.points[0].handleIn)
  assert.equal(peak.kind, 'vector')
  assert.equal(peak.points.length, 3)
  await layer(peak.id).waitFor()
  await page.keyboard.press('Control+z')
  await layer(frame.id).waitFor({ state: 'detached' })
  assert.equal(calls.length, 1)
})
