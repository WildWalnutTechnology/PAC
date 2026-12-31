import assert from 'node:assert/strict'
import { test } from 'node:test'
import { transformWithEsbuild } from 'vite'
import { inspectSvg } from '../server/shared/svgDesign.mjs'
import { importHtmlToNodes } from '../server/shared/htmlImport.mjs'
import { exportNodeAsHtml, exportNodeAsJsx, exportNodeAsReactCss, exportNodeAsTailwind } from '../server/shared/codeExport.mjs'

const wrap = (s) => '<svg viewBox="0 0 240 160">' + s + '</svg>'

test('a viewBox-only drawing has consistent intrinsic dimensions and native coordinates', () => {
  const art = inspectSvg(wrap('<g transform="translate(16 8)" fill="#ce6040"><circle cx="44" cy="46" r="24"/><rect x="92" y="32" rx="8" width="88" height="40"/></g>'))
  assert.match(decodeURIComponent(art.src), /width="240" height="160"/)
  assert.deepEqual(art.layers.map((l) => [l.x, l.y, l.width, l.height, l.fill, l.closed]), [
    [36, 30, 48, 48, '#ce6040', true], [108, 40, 88, 40, '#ce6040', true],
  ])
  assert.equal(art.layers[0].points.length, 4)
  assert.equal(art.layers[1].points.length, 8)
})

test('arcs and quadratic curves become cubic handles with real extrema', () => {
  const [quad, arc, line] = inspectSvg(wrap('<path d="M10 90 Q80 10 180 90 T220 90"/><path d="M0 50 A50 50 0 0 1 100 50"/><polyline points="10,20 40,20 40,40"/>')).layers
  assert.deepEqual([quad.x, quad.y, quad.width, quad.height, quad.closed], [10, 50, 232.5, 80, false])
  assert.equal(quad.points[0].handleOut.x, 46.667)
  assert.equal(arc.points.length, 3)
  assert.deepEqual([line.width, line.height, line.points.length], [30, 20, 3])
})

test('multi-stroke icons keep relative subpaths, line widths and dashes under a group transform', () => {
  const strokes = '<path id="Notes" d="M2 4h12m-12 5h8m-8 5h12" fill="none" stroke="#234678" stroke-width="1.5" stroke-dasharray="2,1"/>'
  const { layers } = inspectSvg(wrap('<g transform="translate(10 5) scale(4)">' + strokes + '</g>'))
  assert.deepEqual(layers.map(l => [l.x, l.y, l.width, l.strokeWidth, l.strokeDash]), [
    [18, 21, 48, 6, [8, 4]], [18, 41, 32, 6, [8, 4]], [18, 61, 48, 6, [8, 4]],
  ])
  assert.equal(new Set(layers.map(l => l.name)).size, 3)
  assert.equal(inspectSvg(wrap('<g transform="scale(2 4)">' + strokes + '</g>')).layers.length, 0)
  const fixed = strokes.replace('<path ', '<path vector-effect="non-scaling-stroke" ')
  assert.equal(inspectSvg(wrap('<g transform="scale(2 4)">' + fixed + '</g>')).layers[1].strokeWidth, 1.5)
})

test('keeps compound shapes, gradients and text intact rather than dropping part of a drawing', () => {
  for (const s of ['<path d="M0 0L1 1Z M10 10L12 12Z"/>', '<text x="5" y="80">Snow</text>', '<defs><linearGradient id="g"/></defs><path d="M1 2L3 4" fill="url(#g)"/>']) {
    const art = inspectSvg(wrap('<circle r="12"/>' + s))
    assert.equal(art.layers.length, 0)
    assert.ok(decodeURIComponent(art.src).includes(s))
  }
})

test('the SVG source dialog rejects malformed XML, scripts and outside references', () => {
  for (const input of ['<div/>', '<svg><g></svg>', wrap('<script>noop()</script>'), wrap('<image href="https://example.invalid/i.png"/>'), wrap('<path onclick="noop()"/>'), wrap('<foreignObject/>')]) {
    assert.throws(() => inspectSvg(input), /invalid_svg|external_svg/)
  }
})

test('editable SVG imports use the same path paint for HTML, JSX and Tailwind', () => {
  const doc = importHtmlToNodes('<svg id="seal" data-editable="true" viewBox="0 0 60 60"><path d="M4 12 Q30 42 54 12" stroke="#303339" stroke-linecap="round" stroke-width="3" fill="none"/></svg>')
  const id = doc.nodes.seal.children[0]
  assert.equal(doc.nodes[id].kind, 'vector')
  assert.equal(doc.nodes[id].parentId, 'seal')
  const html = exportNodeAsHtml(doc, ['seal'])
  assert.match(html, /<path d="M .* C /)
  assert.match(html, /stroke-linecap="round"/)
  assert.doesNotMatch(html, /border:3px/)
  for (const exportCode of [exportNodeAsJsx, exportNodeAsTailwind]) {
    const code = exportCode(doc, ['seal'])
    assert.match(code, /<path d="M /)
    assert.match(code, /strokeLinecap="round"/)
  }
})

test('exported JSX handles multiline text, quotes, JSX delimiters and multiple roots', async () => {
  const text = { kind: 'text', name: 'Note', text: "O'Neil\n{layer} < &", x: 0, y: 0, width: 180, height: 48, visible: true, parentId: null, children: [], css: { fontFamily: "'My Font', sans-serif", '--weight': '500' } }
  const doc = { nodes: { a: { ...text, id: 'a' }, b: { ...text, id: 'b', textRuns: [{ text: text.text, fontSize: 20 }] } } }
  // Compile the exported expression as TSX with the same transformer as the editor.
  const compile = (code) => transformWithEsbuild('const result = (' + code + ')', 'copied.tsx')
  await assert.rejects(compile('<p></div>'), /closing|tag/i)
  for (const exportCode of [exportNodeAsJsx, exportNodeAsTailwind]) await compile(exportCode(doc, ['a', 'b']))
  await compile(exportNodeAsReactCss(doc, ['a']))
})

test('AI drawings must be editable and cannot introduce external resources or unsafe paints', () => {
  const drawing = s => inspectSvg(wrap(s), undefined, true)
  assert.equal(drawing('<g fill="#a01"><polygon points="0,0 0,10 10,10"/><circle cx="20" cy="20" r="8"/></g>').layers.length, 2)
  for (const item of [
    '<script>alert(1)</script>', '<path onload="bad()" d="M0 0H10"/>',
    '<rect width="10" height="20" fill="url(https://outside.invalid)"/>',
    '<rect width="10" height="10" style="display:none"/>', '<image href="data:image/png;base64,AA"/>',
    '<path d="M0 0H8" stroke="red;display:none"/>', '<path d="M0 0H8" opacity="nan"/>',
    '<foreignObject/>', '<path d="M0 0H5VM"/>', '<text>no text</text>', '',
  ]) assert.throws(() => drawing(item), /invalid_svg|external_svg/)
})
