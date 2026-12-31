import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { pinCss, pinnedRect, previewDocument, rebasePins, resizeBox, scaleTree } from '../server/shared/transform.mjs'
import { bakeLayout } from '../server/shared/autoLayout.mjs'

describe('Resize and scale', () => {
  it('projects pins against the live padding box and re-pins without a jump', () => {
    const parent = { id: 'card', x: 0, y: 0, width: 240, height: 80, children: ['icon'],
      strokeSides: { left: { width: 4, color: '#222' }, right: { width: 2, color: '#333' } } }
    const icon = { id: 'icon', parentId: 'card', x: 182, y: 12, width: 40, height: 40, constraintsX: 'right', constraintsY: 'center' }
    const doc = { nodes: { card: parent, icon } }
    const measured = { width: 380, height: 112 }
    assert.deepEqual(pinCss(icon, parent), { left: 'calc(100% - 52px)', top: 'calc(50% - 28px)' })
    assert.deepEqual(pinnedRect(icon, parent, measured), { x: 322, y: 28, width: 40, height: 40 })
    const patch = { constraintsX: 'center' }
    rebasePins(doc, icon, measured, patch)
    Object.assign(icon, patch)
    assert.equal(icon.pinWidth, 380)
    assert.equal(icon.pinHeight, undefined)
    assert.equal(pinnedRect(icon, parent, measured).x, 322)
    resizeBox(doc, parent, measured, { width: 420, height: 140 })
    assert.equal(icon.x, 342)
    assert.equal(icon.y, 42)
    assert.equal(icon.pinWidth, undefined)
  })

  it('keeps a stretched overlay at both edges when a flexible card is baked into a free frame', () => {
    const board = { id: 'board', x: 0, y: 0, width: 600, height: 200, layout: { direction: 'row' }, children: ['card'] }
    const card = { id: 'card', parentId: 'board', x: 16, y: 16, width: 428, height: 160, sizing: { w: 'fill' }, children: ['band'] }
    const band = { id: 'band', parentId: 'card', x: 10, y: 8, width: 408, height: 40, constraintsX: 'stretch' }
    const nodes = { board, card, band }
    const rect = { ...card, width: 568 }
    const before = pinnedRect(band, card, rect)
    bakeLayout(nodes, 'board', id => id === 'card' ? rect : board)
    assert.equal(card.width, 568)
    assert.deepEqual(pinnedRect(band, card, card), before)
    resizeBox({ nodes }, card, rect, { width: 610 })
    assert.equal(band.width, 590)
    assert.equal(band.pinWidth, undefined)
  })

  it('propagates constraints to stretched grandchildren without changing flow siblings or accumulating drag ticks', () => {
    const doc = { nodes: {
      frame: { id: 'frame', width: 200, height: 120, children: ['panel', 'flow'], layout: { direction: 'column' } },
      panel: { id: 'panel', parentId: 'frame', x: 10, y: 10, absoluteInFlex: true, width: 180, height: 100, children: ['label'], constraintsX: 'stretch', constraintsY: 'center' },
      flow: { id: 'flow', parentId: 'frame', x: 10, y: 10, width: 80, height: 20, constraintsX: 'right' },
      label: { id: 'label', parentId: 'panel', x: 128, y: 10, width: 40, height: 30, constraintsX: 'right' },
    } }
    const source = structuredClone(doc)
    for (let i = 1; i <= 12; i++) resizeBox(doc, doc.nodes.frame, source.nodes.frame, { width: 200 + i * 10, height: 120 + i * 2 }, source)
    assert.equal(doc.nodes.label.x, 248)
    assert.equal(doc.nodes.panel.width, 300)
    assert.equal(doc.nodes.panel.y, 22)
    assert.equal(doc.nodes.flow.x, 10)
    resizeBox(doc, doc.nodes.frame, { ...doc.nodes.frame }, { width: 200, height: 120 })
    assert.deepEqual(doc.nodes.label.x, 128)
    assert.equal(doc.nodes.panel.width, 180)
  })

  it('resizes paths as well as their viewBox and makes a stretched cross axis directly editable', () => {
    const doc = { nodes: {
      p: { layout: { direction: 'column' } },
      a: { id: 'a', parentId: 'p', alignSelf: 'stretch', sizing: { w: 'fill', h: 'hug' },
        width: 100, height: 50, points: [{ x: 100, y: 10, handleIn: { x: 50, y: 25 }, handleOut: { x: 80, y: 40 } }] },
    } }
    const a = doc.nodes.a
    resizeBox(doc, a, { ...a }, { width: 175 })
    assert.deepEqual(a.points, [{ x: 175, y: 10, handleIn: { x: 87.5, y: 25 }, handleOut: { x: 140, y: 40 } }])
    assert.deepEqual(a.sizing, { w: 'fixed', h: 'hug' })
    assert.equal(a.alignSelf, 'start')
  })

  it('previews pinned and flexible layers with a new width without mutating the original file', () => {
    const doc = { nodes: {
      f: { id: 'f', kind: 'frame', width: 1200, height: 800, layout: { direction: 'row', hugW: true }, children: ['badge', 'flow'] },
      badge: { id: 'badge', parentId: 'f', x: 1100, width: 64, absoluteInFlex: true, constraintsX: 'right' },
      flow: { id: 'flow', parentId: 'f', x: 10, width: 80, sizing: { w: 'fill' } },
    } }
    const before = structuredClone(doc)
    const preview = previewDocument(doc, 'f', 390)
    assert.equal(preview.nodes.f.width, 390)
    assert.equal(preview.nodes.f.layout.hugW, false)
    assert.equal(preview.nodes.badge.x, 290)
    assert.equal(preview.nodes.flow.sizing.w, 'fill')
    assert.deepEqual(doc, before)
    assert.throws(() => previewDocument(doc, 'flow', 320), /top-level/)
    assert.throws(() => previewDocument(doc, 'f', -20), /width/)
  })

  it('scales nested grids, constraints, rich text, visuals and absolute lengths, keeping links to non-dimensional tokens', () => {
    const doc = { tokens: [{ id: 'space', value: '8px' }, { id: 'type', value: '16' }], nodes: {
      p: { id: 'p', x: 30, y: 40, width: 240, height: 300, children: ['title', 'box'],
        layout: { gapToken: 'space', gap: 3, wrapGap: 20, paddingSides: { top: 12, bottom: 4 }, hugH: true }, radiusToken: 'space',
        stroke: '#333', strokeDash: [8, 2], strokeSides: { left: { width: 3 } }, layoutGuides: [{ trackSize: 24, count: 4 }] },
      title: { id: 'title', kind: 'text', x: 20, y: 30, fontSizeToken: 'type', fontWeightToken: 'weight', lineHeight: 1.3,
        colorToken: 'accent', textRuns: [{ text: 'tiny', fontSize: 10, fontWeight: 600, css: { lineHeight: '12px' } }] },
      box: { id: 'box', css: { background: 'url("1px.png") 0px 4px', minWidth: 'calc(50% - 1.5px)', lineHeight: '1.15' },
        grid: { columns: 'repeat(2, minmax(90px, 1fr))', rowGap: 8 }, sizing: { w: 'fill' }, filter: { blur: 4, brightness: 0.7 },
        fills: [{ type: 'pattern', patternSize: 12 }], shadow: { blur: 4, x: -5, y: 2 } },
    } }
    const copy = structuredClone(doc)
    scaleTree(doc, 'p', 1.5)
    const { p, title, box } = doc.nodes
    assert.deepEqual([p.x, p.y, p.width, p.height, p.layout.gap, p.layout.wrapGap, p.layout.paddingSides.top, p.radius], [30, 40, 360, 450, 12, 30, 18, 12])
    assert.equal(p.layout.hugH, true)
    assert.equal(p.layout.gapToken, undefined)
    assert.equal(p.radiusToken, undefined)
    assert.deepEqual(doc.tokens, copy.tokens)
    assert.equal(p.strokeWidth, 1.5)
    assert.equal(p.strokeSides.left.width, 4.5)
    assert.deepEqual(p.strokeDash, [12, 3])
    assert.deepEqual(p.layoutGuides[0], { trackSize: 36, count: 4 })
    assert.deepEqual([title.x, title.y, title.fontSize, title.fontSizeToken, title.lineHeight, title.colorToken, title.fontWeightToken], [30, 45, 24, undefined, 1.3, 'accent', 'weight'])
    assert.deepEqual(title.textRuns[0], { text: 'tiny', fontSize: 15, fontWeight: 600, css: { lineHeight: '18px' } })
    assert.deepEqual(box.css, { background: 'url("1px.png") 0px 6px', minWidth: 'calc(50% - 2.25px)', lineHeight: '1.15' })
    assert.deepEqual(box.shadow, { blur: 6, x: -7.5, y: 3 })
    assert.equal(box.fills[0].patternSize, 18)
    assert.deepEqual(box.grid, { columns: 'repeat(2, minmax(135px, 1fr))', rowGap: 12 })
    assert.deepEqual(box.filter, { blur: 6, brightness: 0.7 })
    assert.equal(box.sizing.w, 'fill')
    scaleTree(doc, 'p', 1, copy)
    assert.deepEqual(doc, copy)
    for (const scale of [Infinity, NaN, 0, -1, 1001]) assert.throws(() => scaleTree(doc, 'p', scale))
  })
})
