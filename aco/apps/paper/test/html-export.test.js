import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { importHtmlToNodes } from '../server/shared/htmlImport.mjs'
import { linkedImages, matchImageFiles } from '../server/shared/htmlAssets.mjs'
import { containerCss, dropOverridden, sizingCss } from '../server/shared/nodeCss.mjs'
import {
  exportNodeAsCss,
  exportNodeAsHtml,
  exportNodeAsJsx,
  exportNodeAsReactCss,
  exportNodeAsTailwind,
  exportTokens,
  renderNodesToSvg,
} from '../server/shared/codeExport.mjs'

const PAPER_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const FIXTURE_DIR = path.resolve(PAPER_DIR, '../../../docs/design/paper')

describe('HTML/CSS Import & Code/SVG Export Parity', () => {
  it('keeps the document language and nested language changes across HTML, JSX, Tailwind and SVG', () => {
    const doc = importHtmlToNodes('<html lang="en"><body lang="zh-Hans"><section id="sheet" style="display:flex;flex-direction:column">' +
      '<div id="mixed">简体<span lang="ja">日本<b lang="zh-Hant">繁體</b></span>中文</div>' +
      '<div id="other" lang="ko">한글</div></section></body></html>')
    const { sheet, mixed, other } = doc.nodes
    assert.equal(sheet.lang, 'zh-Hans')
    assert.equal(mixed.lang, 'zh-Hans')
    assert.equal(other.lang, 'ko')
    assert.deepEqual(mixed.textRuns.map(r => [r.text, r.lang]), [
      ['简体', undefined], ['日本', 'ja'], ['繁體', 'zh-Hant'], ['中文', undefined],
    ])
    for (const render of [exportNodeAsJsx, exportNodeAsTailwind, exportNodeAsHtml]) {
      const code = render(doc, ['mixed'])
      assert.match(code, /<div [^>]*lang="zh-Hans"/)
      assert.match(code, /<span [^>]*lang="ja"/)
      assert.match(code, /<span [^>]*lang="zh-Hant"/)
    }
    const html = exportNodeAsHtml(doc, ['sheet'])
    assert.match(html, /<html lang="zh-Hans"/)
    const roundTrip = importHtmlToNodes(html).nodes
    assert.deepEqual(roundTrip.mixed.textRuns, mixed.textRuns)
    const { svg } = renderNodesToSvg(doc, ['mixed'])
    assert.match(svg, /<text [^>]*xml:lang="zh-Hans"/)
    assert.match(svg, /<tspan xml:lang="ja">日本<\/tspan>/)
    assert.equal(importHtmlToNodes('<span id="plain">Plain</span>').nodes.plain.lang, undefined)
    assert.equal(importHtmlToNodes('<html lang="fr"><div id="x" lang="not a tag">Test</div></html>').nodes.x.lang, 'fr')
  })

  it('collects picture paths without touching immutable layers, ignores external URLs and rejects ambiguous names', () => {
    const nodes = {
      art: Object.freeze({
        imageSrc: './a/%E5%B1%B1.png?v=4',
        text: './unused.png',
        fills: [Object.freeze({ raw: 'url("a/山.png"), url("./b/山.png")' })],
        css: Object.freeze({ maskImage: 'url(icon.svg#mask)' }),
      }),
      other: { imageSrc: 'https://example.invalid/preview.png', fills: [{ imageSrc: 'data:image/png;base64,abc' }] },
    }
    const keys = linkedImages(nodes)
    assert.deepEqual(keys, ['a/山.png', 'b/山.png', 'icon.svg'])
    const icon = { name: 'icon.svg' }
    assert.deepEqual([...matchImageFiles(keys, [{ name: '山.png' }, icon])], [['icon.svg', icon]])
    assert.equal(matchImageFiles(keys, [icon, icon]).size, 0)
    const draft = structuredClone(nodes)
    linkedImages(draft, new Map(keys.map((key, i) => [key, '/pictures/' + i])))
    assert.equal(draft.art.css.maskImage, 'url("/pictures/2#mask")')
    assert.equal(draft.art.fills[0].raw, 'url("/pictures/0"), url("/pictures/1")')
    assert.equal(draft.art.text, nodes.art.text)
    assert.deepEqual(draft.other, nodes.other)
  })

  it('keeps adjacent icons separate across wrapped closing tags, nested viewports and self-closing SVG', () => {
    const { nodes } = importHtmlToNodes(`<main id="icons" style="display:flex;gap:20px">
      <svg id="one" width="25" height="15.3"><svg viewBox="0 0 8 8"><path d="M0 0h5"/></svg></svg
      ><svg id="two" width="16" height="20"/><svg id="three" width="24" height="24"><circle r="3"/></svg>
    </main>`)
    assert.deepEqual(nodes.icons.children, ['one', 'two', 'three'])
    assert.equal(nodes.one.height, 15.3)
    assert.match(decodeURIComponent(nodes.one.imageSrc), /M0 0h5/)
    assert.doesNotMatch(decodeURIComponent(nodes.one.imageSrc), /two|circle/)
    assert.equal(nodes.three.kind, 'image')
  })

  it('retains natural flex minima, automatic offsets, exact type and solitary inline baselines', () => {
    const doc = importHtmlToNodes(`<main id="row" style="display:flex;align-items:baseline">
      <div id="line"><span id="name" style="display:inline-block;white-space:pre;font:13px/18px ui-monospace,monospace">A<br>B</span></div>
      <div id="fill" style="flex:1">A label</div>
      <div id="bar" style="position:absolute;left:0;width:70px;height:3px"></div>
    </main>`)
    const { nodes } = doc
    assert.equal(containerCss(nodes.line, undefined, nodes).display, 'block')
    assert.equal(nodes.name.css.display, 'inline-block')
    assert.match(nodes.name.css.fontFamily, /ui-monospace,\s*monospace/)
    assert.equal(nodes.name.css.lineHeight, '18px')
    assert.equal(nodes.fill.sizing.w, 'fill')
    assert.equal(nodes.fill.css.minWidth, 'auto')
    assert.equal(nodes.bar.css.top, 'auto')
    assert.equal(dropOverridden(nodes.bar.css, { y: 10 }), undefined)
    assert.equal(dropOverridden(nodes.name.css, { fontFamily: 'Inter' }).fontFamily, undefined)
    assert.equal(dropOverridden(nodes.name.css, { lineHeight: 1.4 }).lineHeight, undefined)
    const html = exportNodeAsHtml(doc, ['row'])
    assert.match(html, /display:\s*inline-block/)
    assert.match(html, /top:\s*auto/)
    nodes.line.children.push('fill')
    assert.equal(containerCss(nodes.line, undefined, nodes).display, 'flex')
  })

  it('preserves decoration thickness, underline positioning and skip ink through HTML round trips', () => {
    const doc = importHtmlToNodes(`<main id="copy" style="display:flex">
      <div id="strike" style="text-decoration:line-through 1px #ff6b5e99;text-underline-position:from-font">Today</div>
      <div id="under" style="font-size:20px;text-decoration-line:underline;text-decoration-thickness:12.5%;text-decoration-skip-ink:none">Ag</div>
    </main>`)
    for (const { nodes } of [doc, importHtmlToNodes(exportNodeAsHtml(doc, ['copy']))]) {
      assert.equal(nodes.strike.textDecorationThickness, 1)
      assert.equal(nodes.strike.textDecorationColor, '#ff6b5e99')
      assert.equal(nodes.strike.css.textUnderlinePosition, 'from-font')
      assert.equal(nodes.under.textDecorationThickness, 2.5)
      assert.equal(nodes.under.textDecorationSkipInk, false)
    }
  })

  it('paints positioned callouts above the inline chart without splitting an inline run', () => {
    const doc = importHtmlToNodes(`<div id="chart" style="position:relative">
      <svg id="line" width="200" height="100" style="display:inline-block"><path d="M0 0L200 100"/></svg>
      <div id="tip" style="position:absolute;left:40px;top:20px;background:#202024">Friday</div>
      <div id="marker" style="position:absolute;left:80px;top:40px;z-index:2">78%</div>
    </div>`)
    const { chart, tip, marker } = doc.nodes
    assert.deepEqual(chart.children, ['line', 'tip', 'marker'])
    assert.equal(tip.absoluteInFlex, true)
    assert.equal(Number(marker.css.zIndex), 2)
    assert.ok(chart.layout.inlineLine)
    const html = exportNodeAsHtml(doc, ['chart'])
    assert.ok(html.includes('<img') && html.indexOf('<img') < html.indexOf('Friday'))
    const text = importHtmlToNodes(`<section id="copy">One <i id="badge" style="position:absolute">!</i>two<div id="end">Next</div></section>`)
    const [run, badge, end] = text.nodes.copy.children
    assert.equal(text.nodes[run].text, 'One two')
    assert.deepEqual([badge, end], ['badge', 'end'])
    const behind = importHtmlToNodes(`<div id="cover" style="position:relative">
      <div id="shade" style="position:absolute;inset:0"></div>
      <svg id="icon" width="24" height="24"></svg>
    </div>`)
    assert.deepEqual(behind.nodes.cover.children, ['shade', 'icon'])
  })

  it('keeps preformatted inline space through code export and resolves percentages against auto height', () => {
    const doc = importHtmlToNodes(`<div id="outside" style="padding:1px">
      <div id="inside" style="height:100%;display:flex"><div style="height:120px"></div></div>
      <div id="label" style="white-space:pre-wrap;font-size:16px;line-height:24px">
        <svg id="small" width="24" height="24"></svg>
      </div>
    </div>`)
    assert.equal(doc.nodes.inside.css.flexBasis, 'auto')
    assert.equal(doc.nodes.inside.css.height, '100%')
    assert.equal(doc.nodes.label.layout.inlineLine.before, '\n        ')
    const second = importHtmlToNodes(exportNodeAsHtml(doc, ['outside']))
    assert.equal(second.nodes.label.layout.inlineLine.before, '\n        ')
    assert.equal(second.nodes.label.layout.inlineLine.after, '\n      ')
  })

  it('imports real Paper Design fixture sample.html and 01.html cleanly', () => {
    const sampleHtml = fs.readFileSync(path.join(FIXTURE_DIR, 'sample.html'), 'utf8')
    const res1 = importHtmlToNodes(sampleHtml, { parentId: null })
    assert.ok(res1.rootIds.length >= 1)
    assert.ok(Object.keys(res1.nodes).length >= 4)

    const largeHtml = fs.readFileSync(path.join(FIXTURE_DIR, '01.html'), 'utf8')
    const res2 = importHtmlToNodes(largeHtml, { parentId: null })
    assert.ok(res2.rootIds.length >= 1)
    assert.ok(Object.keys(res2.nodes).length > 100)
    assert.equal(res2.title, '01 品牌基础')
    assert.equal(res2.nodes[res2.rootIds[0]].name, res2.title)
  })

  it('distinguishes no-wrap from fit width, including nested block and empty row cells', () => {
    const { nodes } = importHtmlToNodes(`
      <div style="display:flex; flex-direction:column; width:1200px">
        <div style="padding-bottom:40px"><div id="body">One<br/>Two</div></div>
        <div id="heading" style="display:inline-block; white-space:pre">Heading</div>
        <div><div id="label" style="display:inline-block; white-space:pre">Label</div></div>
        <div style="display:flex">
          <div id="spacer" style="width:160px;flex-shrink:0"></div>
          <div id="caption">A natural width label</div>
          <div id="fixed" style="width:96px">Fixed</div>
        </div>
      </div>
    `)
    assert.equal(nodes.body.sizing.w, 'fill')
    assert.equal(nodes.body.text, 'One\nTwo')
    assert.equal(nodes.heading.sizing.w, 'fill')
    assert.equal(nodes.heading.textWrap, 'nowrap')
    assert.equal(nodes.label.sizing.w, 'hug')
    assert.equal(nodes.spacer.heightAuto, true)
    assert.equal(nodes.spacer.flexShrink, 0)
    assert.equal(nodes.caption.sizing.w, 'hug')
    assert.equal(nodes.fixed.width, 96)
    assert.equal(nodes.fixed.sizing?.w, undefined)
  })

  it('exports text paint and vertical alignment without breaking quoted HTML attributes', () => {
    const doc = importHtmlToNodes('<div id="label" style="width:180px;height:80px;font-size:20px;line-height:1.5">A &amp; B</div>')
    const label = doc.nodes.label
    label.fontFamily = 'Noto Sans SC'
    label.textVerticalAlign = 'middle'
    label.textFills = [{
      type: 'gradient', shape: 'linear', isVisible: true,
      stops: [{ color: '#112233', position: 0 }, { color: '#445566', position: 1 }],
    }]
    const html = exportNodeAsHtml(doc, ['label'])
    assert.match(html, /font-family:&quot;Noto Sans SC&quot;/)
    assert.match(html, /background-clip:text/)
    assert.match(html, /align-content:center/)
    assert.match(html, /A &amp; B/)
    const { svg } = renderNodesToSvg(doc, ['label'])
    assert.match(svg, /<text fill="url\(#grad-label-/)
    assert.match(svg, /<tspan x="0" y="45">A &amp; B<\/tspan>/)
    label.textVerticalAlign = 'bottom'
    assert.match(renderNodesToSvg(doc, ['label']).svg, /<tspan x="0" y="70">/)
  })

  it('preserves named areas and implicit grid tracks on edits and renders both placement axes', () => {
    const { nodes } = importHtmlToNodes(`<div id="group" style="display:grid;grid-auto-flow:dense column;
      grid-template-areas:'icon copy';grid-auto-rows:72px;grid-auto-columns:130px;place-items:center start">
      <div id="tile" style="grid-area:icon;place-self:end center;width:42px;height:42px;background:red"></div>
    </div>`, { parentId: null })
    const { group, tile } = nodes
    assert.deepEqual([group.grid.autoFlow, group.grid.alignItems, group.grid.justifyItems], ['column dense', 'center', 'start'])
    assert.equal(group.css.placeItems, undefined)
    const edited = dropOverridden(group.css, { grid: { ...group.grid, rowGap: 8 } })
    assert.deepEqual([edited.gridAutoRows, edited.gridAutoColumns], ['72px', '130px'])
    assert.match(edited.gridTemplateAreas, /icon copy/)
    assert.equal(dropOverridden(edited, { grid: undefined })?.gridTemplateAreas, undefined)
    assert.equal(sizingCss(tile, undefined, true).alignSelf, 'end')
    assert.equal(tile.css.justifySelf, 'center')
  })

  it('imports CSS Grid, <x-shader>, <svg>, <img>, and rich inline textRuns', () => {
    const html = `
      <style>
        .board { display: grid; grid-template-columns: repeat(3, 1fr); gap: 16px; padding: 20px; width: 600px; background: #ffffff; }
        .badge { background: #111827; border-radius: 8px; padding: 8px; }
      </style>
      <div id="grid-root" class="board">
        <div class="badge" style="grid-column: span 2">Badge</div>
        <p id="rich_p">Hello <strong>Bold</strong> <span style="color: #ff3366">Red</span></p>
        <x-shader kind="mesh-gradient" colors="#ff7a18,#af2896,#509bf5" speed="0.5" style="width: 180px; height: 120px;"></x-shader>
        <svg width="40" height="40" viewBox="0 0 40 40"><path d="M2 2 L38 2 L20 38 Z" fill="#22c55e" /></svg>
        <img src="data:image/png;base64,iVBORw0KGgo=" style="width: 48px; height: 48px; object-fit: cover;" />
      </div>
    `
    const parsed = importHtmlToNodes(html, { parentId: null })
    assert.equal(parsed.rootIds.length, 1)
    const root = parsed.nodes[parsed.rootIds[0]]
    assert.ok(root.grid, 'root should have GridLayout')
    assert.equal(root.grid.columns, 'repeat(3, 1fr)')
    assert.equal(root.grid.columnGap, 16)

    const allNodes = Object.values(parsed.nodes)
    assert.ok(allNodes.some((n) => n.gridColumn === 'span 2'))
    assert.ok(allNodes.some((n) => n.fills?.some((f) => f.type === 'shader' && f.shaderKind === 'paper/mesh-gradient' && f.shaderSpeed === 0.5)))
    assert.ok(allNodes.some((n) => n.kind === 'image' && n.imageSrc?.startsWith('data:image/svg+xml,')))
    assert.ok(allNodes.some((n) => n.kind === 'image' && n.imageFit === 'cover'))
    const richNode = parsed.nodes.rich_p
    assert.ok(richNode && Array.isArray(richNode.textRuns))
    assert.ok(richNode.textRuns.some((r) => r.fontWeight >= 700))
    assert.ok(richNode.textRuns.some((r) => r.color === '#ff3366'))
  })

  it('strips positioning CSS from standalone <svg> data URLs so icons are not clipped off-canvas', () => {
    const html = `
      <div style="position:relative;width:390px;height:844px;">
        <svg id="dock_icon" width="58" height="58" viewBox="0 0 60 60" style="position:absolute;left:36px;top:729px;width:58px;height:58px;color:#fff;">
          <rect width="60" height="60" rx="13.4" fill="#5B8CFF"/>
        </svg>
      </div>
    `
    const parsed = importHtmlToNodes(html, { parentId: null })
    const icon = parsed.nodes.dock_icon
    assert.ok(icon && icon.kind === 'image')
    assert.equal(icon.x, 36)
    assert.equal(icon.y, 729)
    assert.equal(icon.width, 58)
    assert.equal(icon.height, 58)
    assert.ok(icon.imageSrc.startsWith('data:image/svg+xml,'))
    const decoded = decodeURIComponent(icon.imageSrc.slice('data:image/svg+xml,'.length))
    assert.ok(!decoded.includes('position:'), 'should strip position from root <svg>')
    assert.ok(!decoded.includes('left:'), 'should strip left from root <svg>')
    assert.ok(!decoded.includes('top:'), 'should strip top from root <svg>')
    assert.ok(decoded.includes('color:#fff'), 'should keep visual CSS like color')
  })

  it('exports all 7 code, token, and SVG formats (including WebGL shaderSnapshots)', () => {
    const sampleHtml = fs.readFileSync(path.join(FIXTURE_DIR, 'sample.html'), 'utf8')
    const parsed = importHtmlToNodes(sampleHtml, { parentId: null })
    const doc = {
      version: 1,
      pages: [{ id: 'p1', name: 'Page 1', background: '#eeeeee', artboards: [...parsed.rootIds] }],
      nodes: { ...parsed.nodes },
      tokens: [
        { id: 't_brand', name: 'brand-primary', type: 'color', value: '#2563eb' },
        { id: 't_gap', name: 'space-md', type: 'spacing', value: '16px' },
      ],
    }

    const jsx = exportNodeAsJsx(doc, parsed.rootIds)
    const tailwind = exportNodeAsTailwind(doc, parsed.rootIds)
    const htmlOut = exportNodeAsHtml(doc, parsed.rootIds, 'Sample')
    const reactCss = exportNodeAsReactCss(doc, parsed.rootIds)
    const cssOut = exportNodeAsCss(doc, parsed.rootIds)
    const svgRes = renderNodesToSvg(doc, parsed.rootIds)

    assert.ok(jsx.includes('<div'))
    assert.ok(tailwind.includes('className='))
    assert.ok(htmlOut.includes('<!doctype html>') && htmlOut.includes('<title>Sample</title>'))
    assert.ok(reactCss.startsWith('{') && reactCss.includes(':') && reactCss.includes('width:'))
    assert.ok(cssOut.includes('{') && cssOut.includes('}'))
    assert.ok(svgRes && svgRes.svg.startsWith('<svg') && svgRes.bounds.width > 0)

    const cssTokens = exportTokens(doc.tokens, 'css')
    const twTokens = exportTokens(doc.tokens, 'tailwind')
    const jsonTokens = exportTokens(doc.tokens, 'json')
    assert.ok(cssTokens.includes('--color-brand-primary: #2563eb;'))
    assert.ok(twTokens.includes('@theme'))
    assert.equal(JSON.parse(jsonTokens).color['brand-primary'].$value, '#2563eb')

    const shaderDoc = {
      version: 1,
      pages: [{ id: 'p1', name: 'P1', artboards: ['s1'] }],
      nodes: {
        s1: {
          id: 's1',
          kind: 'frame',
          name: 'ShaderCard',
          parentId: null,
          children: [],
          x: 0,
          y: 0,
          width: 200,
          height: 150,
          clip: true,
          visible: true,
          fills: [{ type: 'shader', shaderKind: 'mesh-gradient', shaderColors: ['#ff0000', '#0000ff'], isVisible: true }],
        },
      },
    }
    const fakeShot = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg=='
    const svgWithShader = renderNodesToSvg(shaderDoc, ['s1'], { shaderSnapshots: new Map([['s1', fakeShot]]) })
    assert.ok(svgWithShader.svg.includes(fakeShot))
    const shaderJsx = exportNodeAsJsx(shaderDoc, ['s1'])
    assert.ok(shaderJsx.includes("from '@paper-design/shaders-react'") && shaderJsx.includes('<MeshGradient'))
  })
})
