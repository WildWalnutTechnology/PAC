import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { applyAutoLayout, backdropOf, bakeLayout, editableLayout, flowIndexAt, gapPull, inferForFrame, inferTree, reorderFlow, setAxisSizing, wrapSiblings } from '../server/shared/autoLayout.mjs'
import { containerCss, editableGrid, sizingCss } from '../server/shared/nodeCss.mjs'
import { exportNodeAsTailwind, renderNodesToSvg } from '../server/shared/codeExport.mjs'

const item = (id, x, y, width, height) => ({ id, rect: { x, y, width, height } })
const tree = (...items) => { const { direction, gap, crossAlign, wrap, children } = inferTree(items); return { direction, gap, crossAlign, ...(wrap ? { wrap } : {}), children } }

describe('Auto layout inference', () => {
  it('defaults partial layouts for editing and export without altering raw input', () => {
    const layout = { gap: 9 }
    assert.deepEqual(editableLayout({ layout }), {
      direction: 'row', gap: 9, padding: 0, mainAlign: 'start', crossAlign: 'stretch',
    })
    assert.deepEqual(layout, { gap: 9 })
    const grid = { columns: 2 }
    assert.equal(editableGrid(grid).columns, 'repeat(2, minmax(0, 1fr))')
    assert.equal(containerCss({ grid }).gridTemplateColumns, editableGrid(grid).columns)
    assert.equal(editableGrid({}).rowGap, 0)
    assert.deepEqual(grid, { columns: 2 })
  })

  it('reads direction, order, gap and alignment from where the layers are', () => {
    assert.deepEqual(tree(item('b', 0, 60, 80, 20), item('a', 0, 0, 200, 40)), { direction: 'column', gap: 20, crossAlign: 'start', children: ['a', 'b'] })
    assert.deepEqual(tree(item('icon', 0, 8, 24, 24), item('label', 36, 0, 100, 40)), { direction: 'row', gap: 12, crossAlign: 'center', children: ['icon', 'label'] })
    assert.deepEqual(tree(item('a', 50, 0, 100, 20), item('b', 0, 30, 200, 20)).crossAlign, 'center')
    assert.deepEqual(tree(item('a', 100, 0, 100, 20), item('b', 0, 30, 200, 20)).crossAlign, 'end')
  })

  it('keeps overlapping avatars as a negative gap', () => {
    const t = tree(item('a', 0, 0, 40, 40), item('b', 30, 0, 40, 40), item('c', 60, 0, 40, 40))
    assert.deepEqual([t.direction, t.gap], ['row', -10])
    const nodes = { p: { layout: { direction: 'row', gap: -10 }, children: ['x', 'a', 'b'] }, x: { absoluteInFlex: true }, a: {}, b: {} }
    assert.deepEqual(['x', 'a', 'b'].map((id) => gapPull(nodes, nodes.p, id)), [0, 0, -10])
  })

  it('wraps an even card grid and nests mixed rows', () => {
    const cards = [0, 1, 2, 3, 4].map((i) => item(`c${i}`, (i % 3) * 120, Math.floor(i / 3) * 120, 100, 100))
    assert.deepEqual(tree(...cards), { direction: 'row', gap: 20, crossAlign: 'start', wrap: true, children: ['c0', 'c1', 'c2', 'c3', 'c4'] })
    const t = inferTree([item('title', 0, 0, 300, 40), item('ok', 0, 60, 80, 32), item('no', 92, 60, 80, 32)])
    assert.equal(t.direction, 'column')
    assert.equal(t.gap, 20)
    assert.equal(t.children[0], 'title')
    assert.deepEqual([t.children[1].direction, t.children[1].gap, t.children[1].children], ['row', 12, ['ok', 'no']])
  })

  it('infers independent card gaps, preserves the short last line and avoids rounding up', () => {
    const cards = Array.from({ length: 5 }, (_, i) => item('c' + i, 16 + (i % 3) * 110.25, 16 + Math.floor(i / 3) * 124, 100, 100))
    const { layout } = inferForFrame({ width: 352.5, height: 256 }, cards)
    assert.deepEqual([layout.wrap, layout.gap, layout.wrapGap, layout.hugW, layout.alignContent], [true, 10.25, 24, false, 'start'])
    assert.equal(containerCss({ layout }).gap, '24px 10.25px')
    assert.equal(containerCss({ layout: { ...layout, direction: 'column' } }).gap, '10.25px 24px')
    cards.at(-1).rect.x += 12
    assert.equal(inferTree(cards).wrap, undefined)
  })

  it('groups navigation around a single wide gap and retains unequal border insets', () => {
    const items = [item('logo', 20, 22, 70, 40), item('nav', 100, 22, 60, 40), item('sign', 460, 22, 70, 40), item('join', 540, 22, 60, 40)]
    const { layout, tree } = inferForFrame({ width: 616, height: 80 }, items)
    assert.deepEqual(tree.children.map((group) => group.children), [['logo', 'nav'], ['sign', 'join']])
    assert.deepEqual([layout.mainAlign, layout.gap, layout.hugW], ['space-between', 0, false])
    assert.deepEqual(layout.paddingSides, { left: 20, right: 16, top: 22, bottom: 18 })
  })

  it('infers wrapping for variable-width labels only when the measured line breaks are reproducible', () => {
    const tags = [[87, 116, 78], [135, 96], [92, 70, 82]].flatMap((line, r) =>
      line.map((w, i) => item(r + '-' + i, 20 + line.slice(0, i).reduce((sum, v) => sum + v + 10, 0), 20 + r * 46, w, 30)))
    const { layout, tree } = inferForFrame({ width: 350, height: 162 }, tags)
    assert.deepEqual([layout.direction, layout.wrap, layout.gap, layout.wrapGap, tree.children], ['row', true, 10, 16, tags.map(t => t.id)])
    tags[4].rect.width = 32
    assert.equal(inferTree(tags).wrap, undefined, 'the third row would flow back into row two')
    const cards = Array.from({ length: 5 }, (_, i) => item('c' + i, 16.625 + (i % 3) * 109.75, 16.25 + Math.floor(i / 3) * 124, 100, 100))
    const { layout: fractional } = inferForFrame({ width: 352.75, height: 256.5 }, cards)
    assert.deepEqual([fractional.paddingX, fractional.paddingY, fractional.gap, fractional.wrapGap], [16.625, 16.25, 9.75, 24])
  })

  it('retains mixed anchors and unequal gaps in an editable column and offline SVG', () => {
    const top = { id: 'p', kind: 'frame', visible: true, children: ['a', 'b', 'c', 'd'], x: 0, y: 0, width: 420, height: 310 }
    const layers = [item('a', 20, 20, 380, 40), item('b', 120, 68, 180, 42), item('c', 300, 122, 100, 72), item('d', 20, 226, 220, 64)]
    const nodes = { p: top }
    for (const { id, rect } of layers) nodes[id] = { ...rect, id, kind: 'rect', visible: true, children: [], parentId: 'p' }
    applyAutoLayout(nodes, 'p', id => nodes[id], () => assert.fail('No extra groups needed'))
    assert.equal(top.layout.gap, 8)
    assert.equal(nodes.b.alignSelf, 'center')
    assert.deepEqual([nodes.c.css.marginTop, nodes.d.css.marginTop], ['4px', '24px'])
    const box = id => renderNodesToSvg({ nodes }, [id]).bounds
    for (const { id, rect } of layers) assert.deepEqual(box(id), rect)
    top.width += 100
    assert.deepEqual([box('a').width, box('b').x, box('c').x, box('d').x], [480, 170, 400, 20])
  })

  it('subtracts four independent insets from filled grid cells in code and offline estimates', () => {
    const p = { id: 'p', kind: 'frame', x: 0, y: 0, width: 420, height: 160, visible: true, children: ['a'],
      grid: { columns: '1fr 1fr', rows: '1fr', padding: 10, columnGap: 20, rowGap: 20 } }
    const a = { id: 'a', parentId: 'p', kind: 'rect', visible: true, children: [], width: 200, height: 120,
      sizing: { w: 'fill', h: 'fill' }, css: { marginTop: '4px', marginRight: '12px', marginBottom: '8px', marginLeft: '16px' } }
    const style = sizingCss(a, undefined, true)
    assert.deepEqual([style.width, style.height], ['calc(100% - 28px)', 'calc(100% - 12px)'])
    assert.deepEqual(renderNodesToSvg({ nodes: { p, a } }, ['a']).bounds, { x: 26, y: 14, width: 162, height: 128 })
  })

  it('keeps the live size and unrelated constraints when leaving Fill or Fit', () => {
    const n = { width: 100, height: 40, layout: { hugH: true }, sizing: { w: 'fill', h: 'hug' }, css: { width: '80%', height: 'auto', minWidth: '62px', maxWidth: '100%' } }
    setAxisSizing(n, 'w', 'fixed', 338.5, true)
    assert.deepEqual(n.sizing, { w: 'fixed', h: 'hug' })
    assert.equal(n.layout.hugH, true)
    assert.deepEqual(n.css, { height: 'auto', minWidth: '62px', maxWidth: '100%' })
    assert.deepEqual(sizingCss(n, 'row'), { width: '338.5px', height: 'fit-content', flexShrink: 0 })
    setAxisSizing(n, 'h', 'fill', undefined, true)
    assert.equal(sizingCss(n, 'row').height, 'auto')
    assert.equal(sizingCss(n, 'column').flexGrow, 1)
    assert.equal(editableLayout({ layout: { direction: 'column' }, css: { columnGap: '14.5px' } }).wrapGap, 14.5)
  })

  it('wraps sibling frames by world coordinates, including the border of their parent', () => {
    const nodes = { p: { children: ['a', 'b'], stroke: '#111', strokeWidth: 2 }, a: { parentId: 'p', kind: 'frame' }, b: { parentId: 'p', kind: 'frame' } }
    const boxes = { p: { x: 300, y: 200, width: 500, height: 240 }, a: { x: 322, y: 222, width: 70, height: 40 }, b: { x: 406, y: 222, width: 100, height: 40 } }
    const frame = wrapSiblings(nodes, nodes.p.children, ['b', 'a'], (k) => boxes[k], () => 'wrap', true)
    assert.deepEqual(nodes.p.children, ['wrap'])
    assert.deepEqual([frame.x, frame.y, frame.width, frame.layout.gap, nodes.a.parentId], [20, 20, 184, 14, 'wrap'])
    assert.deepEqual(frame.children, ['a', 'b'])
  })

  it('bakes an auto-height layout relative to its border without losing nested sizes', () => {
    const nodes = { p: { children: ['a'], width: 350, height: 0, heightAuto: true, layout: { hugH: true }, stroke: '#000', strokeWidth: 2 }, a: { sizing: { w: 'fill' }, css: { flex: '1', marginLeft: '6px' } } }
    const rects = { p: { x: 300, y: 200, width: 350, height: 104 }, a: { x: 322, y: 222, width: 306, height: 60 } }
    bakeLayout(nodes, 'p', (id) => rects[id])
    assert.deepEqual([nodes.p.height, nodes.p.heightAuto, nodes.a.x, nodes.a.y, nodes.a.width, nodes.a.css, nodes.a.sizing], [104, undefined, 20, 20, 306, undefined, undefined])
  })

  it('reorders across lines, leaves absolute siblings alone and honors locks', () => {
    const p = { layout: { direction: 'row', wrap: true }, children: ['a', 'x', 'b', 'c', 'd'] }
    const nodes = { a: {}, x: { absoluteInFlex: true }, b: {}, c: {}, d: {} }
    const rect = (id) => ({ x: 'ac'.includes(id) ? 0 : 120, y: 'ab'.includes(id) ? 0 : 120, width: 100, height: 100 })
    const move = () => reorderFlow(p, nodes, new Set(['b']), rect, 0, 1)
    assert.deepEqual(move(), ['a', 'x', 'c', 'd', 'b'])
    nodes.c.locked = true
    assert.equal(move(), null)
  })

  it('keeps grid margins inside auto-fit cells across widths, including offline SVG and Tailwind', () => {
    const grid = { columns: 'repeat(auto-fit, minmax(min(100%, 190px), 1fr))', rows: 'repeat(2, minmax(0, 1fr))', columnGap: 12, rowGap: 12, padding: 20 }
    const p = { id: 'p', x: 0, y: 0, width: 664, height: 304, grid, kind: 'frame', visible: true, children: ['a', 'b', 'c'] }
    const doc = { nodes: { p } }
    for (const id of p.children) doc.nodes[id] = { id, parentId: 'p', visible: true, kind: 'rect', children: [], width: 87, height: 46, margin: 6, sizing: { w: 'fill', h: 'fill' } }
    assert.equal(sizingCss(doc.nodes.a, undefined, true).width, 'calc(100% - 12px)')
    assert.match(exportNodeAsTailwind(doc, ['p']), /w-\[calc\(100%_-_12px\)\] h-\[calc\(100%_-_12px\)\]/)
    const cell = (id) => renderNodesToSvg(doc, [id]).bounds
    assert.deepEqual(cell('c'), { x: 450, y: 26, width: 188, height: 114 })
    p.width = 442
    assert.deepEqual(cell('c'), { x: 26, y: 164, width: 183, height: 114 })
    p.width = 214
    assert.equal(cell('a').width, 162)
    p.width = 1200
    assert.equal(cell('a').width, (1160 - 24) / 3 - 12)
    p.grid.columns = 'repeat(auto-fill, minmax(190px, 1fr))'
    assert.equal(cell('a').width, (1160 - 48) / 5 - 12)
  })

  it('estimates row and column spans, dense holes, placement and self alignment without a live canvas', () => {
    const grid = { columns: '80px 1fr 2fr', rows: 'repeat(2, 1fr)', columnGap: 10, rowGap: 12, paddingX: 20, paddingY: 10 }
    const p = { id: 'p', x: 0, y: 0, width: 500, height: 272, grid, kind: 'frame', visible: true, children: ['a', 'b', 'c'] }
    const doc = { nodes: { p } }
    for (const id of p.children) doc.nodes[id] = { id, parentId: 'p', visible: true, kind: 'rect', children: [], width: 60, height: 42, sizing: { w: 'fill', h: 'fill' } }
    const { a, b, c } = doc.nodes
    const cell = (id) => renderNodesToSvg(doc, [id]).bounds
    a.gridRowSpan = 2
    b.gridColSpan = 2
    assert.deepEqual(cell('a'), { x: 20, y: 10, width: 80, height: 252 })
    assert.deepEqual(cell('b'), { x: 110, y: 10, width: 370, height: 120 })
    assert.deepEqual(cell('c'), { x: 110, y: 142, width: 120, height: 120 })
    delete a.gridRowSpan
    a.gridColSpan = 2
    grid.autoFlow = 'dense'
    assert.deepEqual(cell('c'), { x: 240, y: 10, width: 240, height: 120 })
    grid.autoFlow = 'column dense'
    delete a.gridColSpan
    delete b.gridColSpan
    assert.deepEqual(cell('b'), { x: 20, y: 142, width: 80, height: 120 })
    c.gridColumn = '2 / -1'
    c.gridRow = '1'
    c.sizing = {}
    c.css = { justifySelf: 'end' }
    c.alignSelf = 'center'
    assert.deepEqual(cell('c'), { x: 420, y: 49, width: 60, height: 42 })
  })

  it('exports a wrap to Tailwind and estimates the same next line for an offline SVG', () => {
    const p = { id: 'p', x: 30, y: 50, width: 260, height: 220, kind: 'frame', visible: true, children: ['a', 'b', 'c'], layout: { direction: 'row', gap: 12, wrap: true, wrapGap: 24, padding: 16, mainAlign: 'space-between', crossAlign: 'start', alignContent: 'start' } }
    const doc = { nodes: { p } }
    for (const id of p.children) doc.nodes[id] = { id, parentId: 'p', visible: true, kind: 'rect', children: [], width: 100, height: 80 }
    assert.deepEqual(renderNodesToSvg(doc, ['b']).bounds, { x: 174, y: 66, width: 100, height: 80 })
    assert.deepEqual(renderNodesToSvg(doc, ['c']).bounds, { x: 46, y: 170, width: 100, height: 80 })
    assert.match(exportNodeAsTailwind(doc, ['p']), /gap-x-3 gap-y-6 .*justify-between.*flex-wrap content-start/)
  })

  it('turns margins into padding, and a nav bar into space-between', () => {
    const card = inferForFrame({ width: 240, height: 140 }, [item('a', 20, 20, 200, 40), item('b', 20, 72, 120, 48)])
    assert.deepEqual([card.layout.padding, card.layout.gap, card.layout.hugH, card.layout.hugW, card.fill], [20, 12, true, false, ['a']])
    const nav = inferForFrame({ width: 1200, height: 64 }, [item('logo', 32, 20, 80, 24), item('cta', 1068, 12, 100, 40)])
    assert.deepEqual([nav.layout.mainAlign, nav.layout.crossAlign, nav.layout.hugW], ['space-between', 'center', false])
    const uneven = inferForFrame({ width: 400, height: 800 }, [item('a', 24, 40, 100, 20), item('b', 24, 80, 160, 20)])
    assert.deepEqual([uneven.layout.hugW, uneven.layout.hugH, uneven.layout.gap], [false, false, 20])
  })

  it('makes a rectangle under everything the container', () => {
    const nodes = { bg: { kind: 'rect', children: [] }, t: { kind: 'text', children: [] } }
    assert.equal(backdropOf([item('bg', 0, 0, 120, 40), item('t', 20, 10, 80, 20)], nodes).id, 'bg')
    assert.equal(backdropOf([item('t', 20, 10, 80, 20), item('bg', 0, 0, 120, 40)], nodes), null)
    assert.equal(backdropOf([item('bg', 0, 0, 120, 40), item('t', 100, 10, 80, 20)], nodes), null)
  })

  it('applies to a document and leaves every layer in place when removed', () => {
    const node = (id, x, y, width, height, parentId = 'f') => ({ id, kind: 'rect', name: id, parentId, children: [], x, y, width, height, visible: true })
    const nodes = { f: { ...node('f', 0, 0, 300, 132, null), kind: 'frame', children: ['title', 'ok', 'no'] }, title: node('title', 20, 20, 260, 40), ok: node('ok', 20, 80, 80, 32), no: node('no', 112, 80, 80, 32) }
    const rects = Object.fromEntries(Object.values(nodes).map((n) => [n.id, { x: n.x, y: n.y, width: n.width, height: n.height }]))
    let n = 0
    applyAutoLayout(nodes, 'f', (id) => rects[id], () => `new${++n}`)
    assert.deepEqual(nodes.f.children, ['title', 'new1'])
    assert.equal(nodes.ok.parentId, 'new1')
    assert.equal(nodes.title.sizing.w, 'fill')
    rects.new1 = { x: 20, y: 80, width: 172, height: 32 }
    bakeLayout(nodes, 'f', (id) => rects[id])
    assert.equal(nodes.f.layout, undefined)
    assert.deepEqual([nodes.title.x, nodes.title.width, nodes.new1.x, nodes.new1.y], [20, 260, 20, 80])
  })

  it('takes in absolute children of a free frame, but leaves its backdrop behind them', () => {
    const child = (x, y, width, height, extra) => ({ kind: 'rect', parentId: 'f', children: [], x, y, width, height, visible: true, absoluteInFlex: true, ...extra })
    const nodes = { f: { kind: 'frame', children: ['bg', 'a', 'b'], width: 200, height: 100 }, bg: child(0, 0, 200, 100), a: child(20, 20, 70, 60), b: child(110, 20, 70, 60) }
    applyAutoLayout(nodes, 'f', () => undefined, () => 'n')
    assert.deepEqual([nodes.f.layout.direction, nodes.f.layout.gap, nodes.f.layout.padding], ['row', 20, 20])
    assert.deepEqual([nodes.bg.absoluteInFlex, nodes.a.absoluteInFlex, nodes.f.children[0]], [true, undefined, 'bg'])
  })

  it('finds the drop position in rows, columns and wrapped lines', () => {
    const r = (x, y) => ({ x, y, width: 100, height: 100 })
    assert.equal(flowIndexAt({ layout: { direction: 'row' } }, [r(0, 0), r(120, 0)], { x: 110, y: 50 }), 1)
    assert.equal(flowIndexAt({ layout: { direction: 'column' } }, [r(0, 0), r(0, 120)], { x: 0, y: 400 }), 2)
    assert.equal(flowIndexAt({ layout: { direction: 'row', wrap: true } }, [r(0, 0), r(120, 0), r(0, 120), r(120, 120)], { x: 110, y: 170 }), 3)
    assert.equal(flowIndexAt({ grid: { autoFlow: 'column dense' } }, [r(0, 0), r(0, 120), r(120, 0), r(120, 120)], { x: 150, y: 98 }), 3)
  })
})
