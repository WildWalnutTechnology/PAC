import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import * as shaders from '@paper-design/shaders-react'
import { applyCssToNode, importHtmlToNodes } from '../server/shared/htmlImport.mjs'
import { exportNodeAsHtml, exportNodeAsJsx } from '../server/shared/codeExport.mjs'
import { autoMotion, isLoop, MOTION_PRESETS, motionFromCss, motionPlayback, normalizeMotion } from '../server/shared/motion.mjs'
import { dropOverridden } from '../server/shared/nodeCss.mjs'
import { PAPER_SHADERS } from '../server/shared/paperShaders.mjs'
import { resolveShaderFill, SHADER_SAMPLE, shaderFromAttributes, shaderProps } from '../server/shared/shaderFill.mjs'

const one = (html, options) => { const r = importHtmlToNodes(html, options); return { ...r, root: r.nodes[r.rootIds[0]] } }

describe('CSS cascade and layout import', () => {
  it('round-trips two independent flex gutters and does not erase them during another style edit', () => {
    const { root, nodes } = one('<div id="wrap" style="width:240px;display:flex;flex-wrap:wrap;gap:24px 12px;justify-content:space-evenly;align-content:space-around"><div style="width:100px;height:90px"></div></div>')
    assert.deepEqual([root.layout.gap, root.layout.wrapGap, root.layout.mainAlign, root.layout.alignContent], [12, 24, 'space-evenly', 'space-around'])
    applyCssToNode(root, { 'row-gap': '28px' })
    assert.match(exportNodeAsHtml({ nodes }, [root.id]), /gap:28px 12px/)
    applyCssToNode(root, { gap: '18px' })
    assert.deepEqual([root.layout.gap, root.layout.wrapGap], [18, undefined])
    const nested = one(`<div style="display:flex">
      <div id="stack" style="display:flex;flex-direction:column;flex-wrap:wrap;flex:1;gap:8px"><p>One</p><p>Two</p></div>
      <div id="actions" style="display:flex;flex-flow:wrap column;flex:none"><button>Save</button></div>
    </div>`).nodes
    assert.deepEqual([nested.stack.layout.direction, nested.stack.layout.wrap, nested.stack.sizing.w], ['column', true, 'fill'])
    assert.deepEqual([nested.actions.layout.direction, nested.actions.layout.wrap, nested.actions.flexShrink], ['column', true, 0])
    applyCssToNode(nested.actions, { 'flex-flow': 'row' })
    assert.deepEqual([nested.actions.layout.direction, nested.actions.layout.wrap], ['row', undefined])
  })
  it('inherits, resolves var() and descendant selectors, and maps ::before', () => {
    const { nodes } = one(`<style>:root{--a:#e8a33d}.p{color:#fff;font-family:Geist}.p .k em{color:var(--a)}.p .k::before{content:"";width:36px;height:1px;background:var(--a)}</style>
      <div class="p"><div class="k" style="display:flex"><span id="t">One <em>two</em></span></div></div>`)
    assert.equal(nodes.t.color, '#fff')
    assert.equal(nodes.t.fontFamily, 'Geist')
    assert.equal(nodes.t.textRuns.find((r) => r.text === 'two').color, '#e8a33d')
    assert.ok(Object.values(nodes).some((n) => n.kind === 'frame' && n.width === 36 && n.fill === '#e8a33d'))
  })

  it('gives SVG text the font of the page around it', () => {
    const svg = (attrs, text = '<text y="9">09:18</text>') => decodeURIComponent(Object.values(one(`<div style="font-family:Geist"><svg viewBox="0 0 9 9" width="9" height="9"${attrs}>${text}</svg></div>`).nodes).find((n) => n.kind === 'image').imageSrc)
    assert.match(svg(''), /svg\{font-family:\s*Geist/)
    assert.doesNotMatch(svg(' font-family="Syne"'), /font-family:\s*Geist/)
    assert.doesNotMatch(svg('', '<path d="M0 0h9"/>'), /font-family/)
  })

  it('keeps @keyframes out of the rules and turns animation into motion', () => {
    const { nodes } = one('<style>@keyframes up{from{opacity:0;transform:translateY(40px)}to{opacity:1;transform:none}}.x{animation:up 1s ease-out .2s both}.y{color:#f00}</style><div><p id="a" class="x">A</p><p id="b" class="y">B</p></div>')
    assert.equal(nodes.a.animations[0].name, 'up')
    assert.equal(nodes.a.animations[0].delay, 0.2)
    assert.notEqual(nodes.a.opacity, 0)
    assert.equal(nodes.b.color, '#f00')
  })

  it('resolves insets against the parent and honours content-box sizes', () => {
    const { nodes } = one('<div style="position:relative;width:1000px;height:600px"><div id="r" style="position:absolute;right:40px;bottom:20px;width:200px;height:100px;padding:10px"></div><div id="f" style="position:absolute;inset:0"></div></div>')
    assert.deepEqual([nodes.r.x, nodes.r.y, nodes.r.width, nodes.r.height], [740, 460, 220, 120])
    assert.deepEqual([nodes.f.x, nodes.f.y, nodes.f.width, nodes.f.height], [0, 0, 1000, 600])
  })

  it('puts gradients above the background colour', () => {
    const { root } = one('<div style="width:10px;height:10px;background:linear-gradient(90deg,#f00,#00f) #123456"></div>')
    assert.deepEqual(root.fills.map((f) => f.type), ['gradient', 'solid'])
  })

  it('collapses sibling margins and wraps a centred page in its body', () => {
    const { nodes, root } = one('<html><style>body{margin:0;background:#eee}p{margin:20px 0}</style><body><div style="max-width:800px;margin:0 auto"><p id="a">A</p><p id="b">B</p></div></body></html>')
    assert.equal(root.width, 1440)
    assert.equal(nodes.b.css.marginTop, undefined)
  })

  it('update_styles releases CSS that the new value replaces', () => {
    const node = { id: 'a', kind: 'frame', children: [], x: 0, y: 0, width: 10, height: 10, css: { width: '50%', clipPath: 'circle()' } }
    applyCssToNode(node, { width: '300px' })
    assert.equal(node.width, 300)
    assert.deepEqual(node.css, { clipPath: 'circle()' })
    assert.equal(dropOverridden({ transform: 'skewX(2deg)' }, { rotation: 4 }), undefined)
  })
})

describe('Motion', () => {
  it('every preset yields playable keyframes', () => {
    for (const { id } of MOTION_PRESETS) {
      const { keyframes, timing } = motionPlayback(normalizeMotion(id))
      assert.ok(keyframes.length && timing.duration > 0, id)
    }
    assert.equal(normalizeMotion('nope'), null)
    assert.deepEqual(motionFromCss({ animation: 'rise 1s .3s, float 8s' }).map((m) => [m.preset, isLoop(m)]), [['rise', false], ['float', true]])
  })

  it('choreographs a silent design but leaves authored motion alone', () => {
    const silent = one('<div style="position:relative;width:1200px;height:700px"><h1 style="font-size:120px">Big idea</h1><p>Small text</p><div style="position:absolute;left:800px;top:80px;width:200px;height:200px;border-radius:50%;background:#e4572e"></div></div>')
    assert.ok(autoMotion(silent.nodes, silent.rootIds) >= 3)
    const all = Object.values(silent.nodes).flatMap((n) => n.animations ?? [])
    assert.ok(all.some(isLoop) && all.some((m) => m.preset === 'words'))
    const authored = one('<div><h1 data-motion="rise 1s, float 8s">Hi</h1><p>There</p></div>')
    assert.equal(autoMotion(authored.nodes, authored.rootIds), 0)
  })
})

describe('Official Paper shaders', () => {
  it('resolves every shader and preset, and prefers a shader over a preset of the same name', () => {
    for (const s of PAPER_SHADERS) {
      assert.equal(shaderFromAttributes(s.component).fill.shaderKind, s.id)
      const presets = shaders[s.component[0].toLowerCase() + s.component.slice(1) + 'Presets']
      assert.deepEqual(s.presets.map(p => p.name), presets.map(p => p.name))
      for (const { name, params } of presets) {
        const props = shaderProps(shaderFromAttributes(s.component, { preset: name }).fill)
        const expected = s.image === 'required' ? { ...params, image: SHADER_SAMPLE } : params
        assert.deepEqual(props, expected, `${s.component} / ${name}`)
      }
    }
    assert.match(shaderFromAttributes('Nope').error, /unknown shader/)
  })

  it('shows a sample photo and says so when an image shader has no picture', () => {
    const { fill, warning } = shaderFromAttributes('ImageDithering')
    assert.equal(fill.imageSrc, './shaders/sample.webp')
    assert.match(warning, /needs a picture/)
    const own = shaderFromAttributes('ImageDithering', { image: 'data:image/png;base64,AA' })
    assert.equal(own.fill.imageSrc, 'data:image/png;base64,AA')
    assert.equal(own.warning, undefined)
  })

  it('renders and exports old uniforms through real Paper components without rewriting the document', () => {
    const doc = one('<div id="old" style="width:320px;height:240px"></div>')
    const fill = {
      type: 'shader', shaderKind: 'bloom-dots', shaderColors: ['#f00', '#ff0'], shaderSpeed: 0,
      shaderExtraColors: { u_colorBloom: '#222288' }, shaderParams: { u_density: 0.6 }, isVisible: true,
    }
    doc.nodes.old.fills = [fill]
    const before = structuredClone(doc.nodes)
    const resolved = resolveShaderFill(fill)
    assert.equal(resolved.shaderKind, 'paper/god-rays')
    assert.equal(resolveShaderFill(resolved), resolved)
    const props = shaderProps(resolved)
    assert.equal(props.offsetY, 0)
    assert.equal(props.speed, 0)
    assert.equal(props.density, 0.6)
    assert.equal(props.colorBloom, '#222288')
    assert.deepEqual(props.colors, fill.shaderColors)
    const jsx = exportNodeAsJsx(doc, doc.rootIds)
    assert.match(jsx, /import \{ GodRays \} from '@paper-design\/shaders-react'/)
    assert.doesNotMatch(jsx, /BloomDots|u_density/)
    const html = exportNodeAsHtml(doc, doc.rootIds)
    assert.match(html, /<x-shader type="GodRays".*data-props=/)
    const imported = Object.values(one(html).nodes).flatMap(n => n.fills ?? []).find(f => f.type === 'shader')
    assert.deepEqual(shaderProps(imported), props)
    assert.deepEqual(doc.nodes, before)
  })

  it('survives an HTML round trip and exports runnable code', () => {
    const doc = one('<div id="s" style="width:400px;height:300px" data-motion="fade 1s"><x-shader type="Warp" colors="#111111 #f2b65a" speed="0.4" softness="0.5" style="position:absolute;inset:0"></x-shader><x-shader type="Dithering" shader-type="2x2"></x-shader></div>')
    const html = exportNodeAsHtml(doc, doc.rootIds)
    assert.match(html, /@keyframes pac-fade/)
    assert.match(html, /<x-shader type="Dithering"[^>]* shader-type="2x2"/)
    const fills = (d) => Object.values(d.nodes).flatMap((n) => n.fills ?? []).filter((f) => f.type === 'shader').map(shaderProps)
    assert.deepEqual(fills(one(html)), fills(doc))
    assert.match(exportNodeAsJsx(doc, doc.rootIds), /import \{ Warp, Dithering \} from '@paper-design\/shaders-react'/)
  })
})
