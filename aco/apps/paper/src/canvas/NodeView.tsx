import { chinese, label } from '../phone/controls'
import { generationMessage } from '../model/generation'
import { useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import type { Doc, DocNode, Fill, TextRun } from '../model/types'
import { pageArtboards } from '../model/doc'
import { needsFonts, svgWithFonts } from '../model/fontCss'
import { fillsToCss, fillsBlendMode, filterToCss } from '../model/fills'
import { ShaderFill } from './ShaderFill'
import { vectorPathD } from '../model/vector'
import { NodeHostContext } from './nodeHost'
import { enterMotionScope, SplitText, useMotion } from './motion'
import { fontStack } from '../../server/shared/fonts.mjs'
import { containerCss, itemCss, sizingCss, splitNodeCss } from '../../server/shared/nodeCss.mjs'
import { expandInstances } from '../../server/shared/instances.mjs'
import { gapPull } from '../../server/shared/autoLayout.mjs'
import { pinCss } from '../../server/shared/transform.mjs'

function resolveToken(doc: Doc, tokenId: string | undefined): string | undefined {
  if (!tokenId) return undefined
  return doc.tokens?.find((t) => t.id === tokenId)?.value
}

function resolveNumericToken(doc: Doc, tokenId: string | undefined, fallback: number): number {
  if (!tokenId) return fallback
  const val = doc.tokens?.find((t) => t.id === tokenId)?.value
  const n = val !== undefined ? Number.parseFloat(val) : NaN
  return Number.isFinite(n) ? n : fallback
}

function escapeHtml(s: string) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function runsToHtml(runs: TextRun[]): string {
  return runs
    .map((r) => {
      const styles: string[] = []
      if (r.color) styles.push(`color:${r.color}`)
      if (r.background) styles.push(`background-color:${r.background}`)
      if (r.fontWeight) styles.push(`font-weight:${r.fontWeight}`)
      if (r.fontStyle) styles.push(`font-style:${r.fontStyle}`)
      if (r.fontSize) styles.push(`font-size:${r.fontSize}px`)
      if (r.fontFamily) styles.push(`font-family:${fontStack(r.fontFamily)}`)
      if (r.letterSpacing !== undefined) styles.push(`letter-spacing:${r.letterSpacing}px`)
      if (r.textDecoration && r.textDecoration !== 'none') styles.push(`text-decoration:${r.textDecoration}`)
      for (const [k, v] of Object.entries(r.css ?? {})) styles.push(`${k.replace(/^Webkit/, '-webkit').replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}:${v}`)
      const html = escapeHtml(r.text).replace(/\n/g, '<br>')
      const lang = r.lang !== undefined ? ` lang="${escapeHtml(r.lang)}"` : ''
      const css = r.css ? ` data-run-css="${escapeHtml(JSON.stringify(r.css))}"` : ''
      const style = styles.length ? ` style="${escapeHtml(styles.join(';'))}"` : ''
      return lang || css || style ? `<span${lang}${css}${style}>${html}</span>` : html
    })
    .join('')
}

function parseDomRuns(root: HTMLElement): { text: string; textRuns?: TextRun[] } {
  const runs: TextRun[] = []
  const walk = (el: Node, cur: Partial<TextRun>) => {
    if (el.nodeType === Node.TEXT_NODE) {
      const t = el.textContent ?? ''
      if (t) runs.push({ text: t, ...cur })
      return
    }
    if (el.nodeType !== Node.ELEMENT_NODE) return
    const h = el as HTMLElement
    const tag = h.tagName.toLowerCase()
    if (tag === 'br') {
      runs.push({ text: '\n', ...cur })
      return
    }
    const next: Partial<TextRun> = { ...cur }
    if (h.hasAttribute('lang')) next.lang = h.lang
    if (tag === 'b' || tag === 'strong') next.fontWeight = 700
    if (tag === 'i' || tag === 'em') next.fontStyle = 'italic'
    if (tag === 'u') next.textDecoration = 'underline'
    if (tag === 's' || tag === 'strike' || tag === 'del') next.textDecoration = 'line-through'
    if (tag === 'font' && h.getAttribute('color')) next.color = h.getAttribute('color')!
    if (h.dataset.runCss) try { next.css = JSON.parse(h.dataset.runCss) } catch { /* 粘贴进来的无效内容 */ }
    if (h.style.color && !(next.css?.color && h.style.color === 'transparent')) next.color = h.style.color
    if (h.style.backgroundColor && h.style.backgroundColor !== 'transparent') next.background = h.style.backgroundColor
    if (h.style.fontWeight) {
      const w = h.style.fontWeight === 'bold' ? 700 : h.style.fontWeight === 'normal' ? 400 : Number.parseInt(h.style.fontWeight, 10)
      if (Number.isFinite(w)) next.fontWeight = w
    }
    if (h.style.fontStyle === 'italic' || h.style.fontStyle === 'normal') next.fontStyle = h.style.fontStyle
    if (h.style.fontFamily) next.fontFamily = h.style.fontFamily.split(',')[0].trim().replace(/^['"]|['"]$/g, '')
    if (h.style.letterSpacing?.endsWith('px')) next.letterSpacing = Number.parseFloat(h.style.letterSpacing)
    if (h.style.fontSize) {
      const fs = Number.parseFloat(h.style.fontSize)
      if (Number.isFinite(fs)) next.fontSize = fs
    }
    if (h.style.textDecorationLine?.includes('underline') || h.style.textDecoration?.includes('underline')) {
      next.textDecoration = 'underline'
    } else if (h.style.textDecorationLine?.includes('line-through') || h.style.textDecoration?.includes('line-through')) {
      next.textDecoration = 'line-through'
    } else if (h.style.textDecorationLine?.includes('overline')) {
      next.textDecoration = 'overline'
    }
    if ((tag === 'div' || tag === 'p') && runs.length > 0 && !runs[runs.length - 1].text.endsWith('\n')) {
      runs.push({ text: '\n' })
    }
    for (const child of h.childNodes) walk(child, next)
  }
  for (const child of root.childNodes) walk(child, {})
  const merged: TextRun[] = []
  for (const r of runs) {
    const prev = merged[merged.length - 1]
    if (
      prev &&
      prev.lang === r.lang &&
      prev.color === r.color &&
      prev.background === r.background &&
      prev.fontWeight === r.fontWeight &&
      prev.fontStyle === r.fontStyle &&
      prev.fontSize === r.fontSize &&
      prev.fontFamily === r.fontFamily &&
      prev.letterSpacing === r.letterSpacing &&
      JSON.stringify(prev.css) === JSON.stringify(r.css) &&
      prev.textDecoration === r.textDecoration
    ) {
      prev.text += r.text
    } else {
      merged.push(r)
    }
  }
  const last = merged.at(-1)
  if (last?.text.endsWith('\n')) {
    last.text = last.text.slice(0, -1)
    if (!last.text) merged.pop()
  }
  const text = merged.map((r) => r.text).join('')
  const hasStyled = merged.some((r) => r.lang !== undefined || r.color || r.background || r.fontWeight || r.fontStyle || r.fontSize || r.fontFamily || r.letterSpacing !== undefined || r.textDecoration || r.css)
  return { text, textRuns: hasStyled ? merged : undefined }
}

function svgGradient(fill: Fill, id: string) {
  if (fill.type !== 'gradient') return null
  const stops = fill.stops ?? []
  const shape = fill.shape ?? 'linear'
  const center = fill.center ?? { x: 0.5, y: 0.5 }
  const stopsEls = stops.map((s, i) => (
    <stop key={i} offset={`${s.position * 100}%`} stopColor={s.color} />
  ))
  if (shape === 'linear') {
    const a = (((fill.angle ?? 180) - 90) * Math.PI) / 180
    const dx = Math.cos(a) * 0.5
    const dy = Math.sin(a) * 0.5
    return (
      <linearGradient id={id} x1={center.x - dx} y1={center.y - dy} x2={center.x + dx} y2={center.y + dy} gradientUnits="objectBoundingBox">
        {stopsEls}
      </linearGradient>
    )
  }
  if (shape === 'radial') {
    return (
      <radialGradient id={id} cx={center.x} cy={center.y} r={(fill.length ?? 1) * 0.5} gradientUnits="objectBoundingBox">
        {stopsEls}
      </radialGradient>
    )
  }
  const a = (((fill.angle ?? 0) - 90) * Math.PI) / 180
  return (
    <linearGradient
      id={id}
      x1={center.x}
      y1={center.y}
      x2={center.x + Math.cos(a) * 0.5}
      y2={center.y + Math.sin(a) * 0.5}
      gradientUnits="objectBoundingBox"
      gradientTransform={`rotate(${fill.angle ?? 0} ${center.x} ${center.y})`}
    >
      {stopsEls}
    </linearGradient>
  )
}

function primaryPaint(node: DocNode, id: string): { paint?: string; defs?: import('react').ReactNode } {
  const fills = node.fills?.filter((f) => f.isVisible !== false) ?? []
  const top = fills[0] ?? (node.fill !== undefined ? { type: 'solid' as const, color: node.fill, isVisible: true } : undefined)
  if (!top) return {}
  if (top.type === 'solid') return { paint: top.color ?? '#dddddd' }
  if (top.type === 'gradient') {
    const gid = `grad-${id}`
    return { paint: `url(#${gid})`, defs: svgGradient(top, gid) }
  }
  return { paint: 'none' }
}

const BORDER_SIDES = ['top', 'right', 'bottom', 'left'] as const

function sideBorders(node: DocNode): CSSProperties {
  if (!node.strokeSides || node.kind === 'ellipse' || node.kind === 'vector') return {}
  const baseW = node.strokeWidth ?? 1
  const style = !node.strokeDash?.length ? 'solid' : node.strokeDash[0] === 2 ? 'dotted' : 'dashed'
  const out: Record<string, string> = {}
  for (const side of BORDER_SIDES) {
    const prop = `border${side[0].toUpperCase()}${side.slice(1)}`
    const ss = node.strokeSides[side]
    const w = ss?.width ?? baseW
    const c = ss?.color ?? node.stroke
    out[prop] = w <= 0 || !c ? 'none' : `${w}px ${style} ${c}`
  }
  return out as CSSProperties
}

const pullOf = (doc: Doc, parent: DocNode | undefined, childId: string) => (parent && gapPull(doc.nodes, parent, childId)) || undefined

interface NodeViewProps {
  node: DocNode
  doc: Doc
  isArtboard?: boolean
  readOnly?: boolean
  flowDir?: 'row' | 'column'
  inGrid?: boolean
  /** 负间距：CSS 的 gap 不能为负，写成后一个图层的负边距。 */
  pull?: number
}

// All instances in a render share one expanded view of the immutable document.
const instanceViews = new WeakMap<Doc, Doc>()

export function NodeView({ node, doc, isArtboard, readOnly, flowDir, inGrid, pull }: NodeViewProps) {
  if (node.kind === 'instance') {
    let view = instanceViews.get(doc)
    if (!view) { view = expandInstances(doc); instanceViews.set(doc, view) }
    doc = view
    // A thumbnail or preview may reposition the instance itself.
    node = { ...doc.nodes[node.id], x: node.x, y: node.y }
  }
  const host = useContext(NodeHostContext)
  const paintId = useId().replace(/:/g, '')
  const editingId = host.useEditingId()
  const editing = !readOnly && editingId === node.id
  const lodHide = host.useHiddenBelow()
  const guidesEnabled = host.useGuides()
  const textRef = useRef<HTMLDivElement>(null)
  // A new text layer mounts in edit mode. Replace its placeholder on the first
  // keystroke, but leave existing copy intact when the user returns to edit it.
  const selectPlaceholder = useRef(editing)
  const initialHtml = useRef('')

  const boxRef = useRef<HTMLDivElement>(null)
  // Removing a small flex/grid item changes every subsequent position and
  // the size of its hugging parent. Keep it in flow at overview zoom.
  const inParentFlow = Boolean(flowDir || inGrid)
  const shown = node.visible && (isArtboard || (inParentFlow && !node.absoluteInFlex) || lodHide <= 0 || Math.max(node.width, node.height) >= lodHide)
  const split = useMotion(node, boxRef, shown && !editing)

  useLayoutEffect(() => {
    if (node.kind !== 'text' || split) return
    const el = textRef.current
    if (!el) return
    const value = node.text ?? ''
    if (editing) {
      // A size measurement can replace every node object while typing. Leave the active
      // browser selection, composition and uncommitted spans alone until blur.
      if (document.activeElement === el) return
      if (node.textRuns?.length) {
        const html = runsToHtml(node.textRuns)
        if (el.innerHTML !== html) el.innerHTML = html
      } else if (el.textContent !== value) {
        el.textContent = value
      }
      initialHtml.current = el.innerHTML
      if (document.activeElement !== el) {
        el.focus({ preventScroll: true })
        const range = document.createRange()
        range.selectNodeContents(el)
        if (!selectPlaceholder.current || value !== 'Text') range.collapse(false)
        selectPlaceholder.current = false
        const selection = window.getSelection()
        selection?.removeAllRanges()
        selection?.addRange(range)
      }
    } else if (!node.textRuns?.length && el.textContent !== value) {
      el.textContent = value
    }
  }, [editing, node.kind, node.text, node.textRuns, split, shown])

  // CSS and the measure map own intrinsic text dimensions. Merely showing a
  // file must never enqueue an autosave of an earlier revision over an MCP edit.
  // A typing gesture below still updates the intrinsic size of the edited layer.
  if (!shown) return null

  const itemStyle = sizingCss(node, flowDir, inGrid, pull)

  const resolvedFill = resolveToken(doc, node.fillToken)
  const resolvedRadius = resolveNumericToken(doc, node.radiusToken, node.radius ?? 0)
  const resolvedOpacity = resolveNumericToken(doc, node.opacityToken, node.opacity ?? 1)
  const bg = resolvedFill && node.fills?.[0]?.type === 'solid'
    ? fillsToCss({ ...node, fills: [{ ...node.fills[0], color: resolvedFill }, ...node.fills.slice(1)] })
    : resolvedFill && !node.fills?.length ? resolvedFill : fillsToCss(node)

  const transforms: string[] = []
  if (node.rotation) transforms.push(`rotate(${node.rotation}deg)`)
  if (node.flipX) transforms.push('scaleX(-1)')
  if (node.flipY) transforms.push('scaleY(-1)')

  const containerStyle = containerCss(node, node.layout && resolveNumericToken(doc, node.layout.gapToken, node.layout.gap), doc.nodes)
  const inline = containerStyle.display === 'block' ? node.layout?.inlineLine : undefined
  // Standard dashed frame borders occupy space and follow their live size.
  // A custom dash sequence still needs the path renderer.
  const nativeDash = node.kind === 'frame' && !node.strokeDashOffset && !node.strokeCap && !node.strokeJoin &&
    ({ '6,4': 'dashed', '2,4': 'dotted' } as Record<string, string>)[node.strokeDash?.join(',') ?? '']

  const [boxCss, textCss] = splitNodeCss(itemCss(node, flowDir, pull))
  const style: CSSProperties = {
    position: node.absoluteInFlex && inParentFlow ? 'absolute' : inParentFlow ? 'relative' : 'absolute',
    left: node.absoluteInFlex && inParentFlow ? node.x : inParentFlow ? undefined : node.x,
    top: node.absoluteInFlex && inParentFlow ? node.y : inParentFlow ? undefined : node.y,
    ...containerStyle,
    opacity: resolvedOpacity,
    boxSizing: 'border-box',
    borderRadius:
      node.kind === 'ellipse'
        ? '50%'
        : node.radiusCorners
          ? node.radiusCorners.map((v) => `${v}px`).join(' ')
          : resolvedRadius
            ? resolvedRadius
            : undefined,
    background: bg,
    backgroundBlendMode: fillsBlendMode(node),
    border: !node.strokeSides && node.stroke && (!node.strokeDash?.length || nativeDash)
      ? `${node.strokeWidth ?? 1}px ${nativeDash || 'solid'} ${node.stroke}` : undefined,
    ...sideBorders(node),
    overflow: node.clip ? 'hidden' : 'visible',
    boxShadow: node.shadows?.length
      ? node.shadows.map((sh) => `${sh.inset ? 'inset ' : ''}${sh.x}px ${sh.y}px ${sh.blur}px ${sh.spread ?? 0}px ${sh.color}`).join(', ')
      : node.shadow
        ? `${node.shadow.inset ? 'inset ' : ''}${node.shadow.x}px ${node.shadow.y}px ${node.shadow.blur}px ${node.shadow.spread ?? 0}px ${node.shadow.color}`
        : undefined,
    filter: filterToCss(node.filter),
    backdropFilter: node.backdropBlur ? `blur(${node.backdropBlur}px)` : undefined,
    mixBlendMode: (node.blendMode ?? 'normal') as CSSProperties['mixBlendMode'],
    outline: node.outline ? `${node.outline.width}px solid ${node.outline.color}` : undefined,
    outlineOffset: node.outline?.offset,
    transform: transforms.length ? transforms.join(' ') : undefined,
    transformOrigin: '50% 50%',
    ...itemStyle,
    ...(!isArtboard && node.parentId && pinCss(node, doc.nodes[node.parentId])),
    ...boxCss,
  }

  const common = {
    ref: boxRef,
    lang: node.lang,
    'data-node-id': node.id,
    'data-kind': node.instanceOf ? 'instance' : node.kind,
    'data-grid': node.grid ? '' : undefined,
    'data-oriented': transforms.length && !boxCss?.transform ? '' : undefined,
  } as const

  if (node.kind === 'text') {
    const resolvedColor = resolveToken(doc, node.colorToken) ?? node.color ?? '#111111'
    const ink = node.textFills?.length ? fillsToCss({ ...node, fills: node.textFills }) : undefined
    const resolvedFontFamily = resolveToken(doc, node.fontFamilyToken) ?? node.fontFamily ?? 'Inter'
    const resolvedFontSize = resolveNumericToken(doc, node.fontSizeToken, node.fontSize ?? 14)
    const resolvedFontWeight = resolveNumericToken(doc, node.fontWeightToken, node.fontWeight ?? 400)
    const resolvedLineHeight = resolveNumericToken(doc, node.lineHeightToken, node.lineHeight ?? 1.4)
    const resolvedLetterSpacing = resolveNumericToken(doc, node.letterSpacingToken, node.letterSpacing ?? 0)

    return (
      <div
        {...common}
        className={`node node-text${editing ? ' is-editing' : ''}`}
        style={{
          ...style,
          // 用字符宽度写的尺寸（38ch）按文字自己的字体计算。
          ...(/\d(ch|ex|lh)\b/.test(Object.values(boxCss ?? {}).join(' ')) ? { fontFamily: fontStack(resolvedFontFamily), fontSize: resolvedFontSize } : {}),
          alignContent: node.textVerticalAlign === 'middle' ? 'center' : node.textVerticalAlign === 'bottom' ? 'end' : undefined,
          background: undefined,
          border: undefined,
          overflow: 'visible',
          cursor: editing ? 'text' : undefined,
          pointerEvents: editing ? 'auto' : undefined,
          zIndex: editing ? 50 : style.zIndex,
        }}
        onBlur={(event) => {
          if (!editing) return
          if (event.relatedTarget instanceof Element && event.relatedTarget.closest('.rich-text-bar input[type="color"]')) return
          const inner = textRef.current
          if (inner && inner.innerHTML === initialHtml.current) {
            host.setEditing(null)
            return
          }
          const parsed = inner ? parseDomRuns(inner) : { text: event.currentTarget.innerText.replace(/\n$/, ''), textRuns: undefined }
          host.setEditing(null)
          if (parsed.text !== (node.text ?? '') || JSON.stringify(parsed.textRuns ?? null) !== JSON.stringify(node.textRuns ?? null)) {
            host.updateNode(node.id, { text: parsed.text, textRuns: parsed.textRuns })
          }
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return
          if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey) {
            const key = event.key.toLowerCase()
            const command = key === 'b' ? 'bold' : key === 'i' ? 'italic' : key === 'u' ? 'underline' : null
            if (command) {
              event.preventDefault()
              event.stopPropagation()
              document.execCommand('styleWithCSS', false, 'true')
              document.execCommand(command)
              return
            }
          }
          if (event.key === 'Escape' || (event.key === 'Enter' && (event.metaKey || event.ctrlKey))) {
            event.preventDefault()
            event.stopPropagation()
            const active = document.activeElement
            if (active instanceof HTMLElement) active.blur()
          }
        }}
      >
        <div
          key={editing ? 'editor' : split ?? 'text'}
          ref={textRef}
          className={ink ? 'text-paint' : undefined}
          contentEditable={editing}
          suppressContentEditableWarning
          spellCheck={false}
          onInput={() => {
            if (!node.widthAuto && !node.heightAuto) return
            const el = textRef.current
            if (!el) return
            const w = Math.ceil(el.scrollWidth)
            const h = Math.ceil(el.scrollHeight)
            const patch: Partial<DocNode> = {}
            if (node.widthAuto && Math.abs(w - node.width) > 1) patch.width = w
            if (node.heightAuto && Math.abs(h - node.height) > 1) patch.height = h
            if (patch.width || patch.height) host.updateNode(node.id, patch, false)
          }}
          style={{
            fontFamily: fontStack(resolvedFontFamily),
            fontSize: resolvedFontSize,
            fontWeight: resolvedFontWeight,
            fontStyle: node.fontStyle,
            fontFeatureSettings: node.fontFeatures?.length ? node.fontFeatures.map((f) => `"${f}"`).join(', ') : undefined,
            lineHeight: resolvedLineHeight,
            letterSpacing: resolvedLetterSpacing ? `${resolvedLetterSpacing}px` : undefined,
            color: ink ? 'transparent' : resolvedColor,
            ...(ink ? { '--text-paint': ink } : {}),
            caretColor: editing ? resolvedColor : undefined,
            textAlign: node.textAlign ?? 'left',
            textDecoration: node.textDecoration
              ? `${node.textDecoration} ${node.textDecorationStyle ?? 'solid'}${node.textDecorationThickness ? ` ${node.textDecorationThickness}px` : ''}`
              : undefined,
            textDecorationSkipInk: node.textDecorationSkipInk === false ? 'none' : undefined,
            textDecorationColor: node.textDecorationColor,
            textTransform: node.textTransform ?? (node.textCase !== 'none' ? node.textCase : undefined),
            WebkitTextStroke: node.textStroke ? `${node.textStroke.width}px ${node.textStroke.color}` : undefined,
            whiteSpace: node.widthAuto || node.textWrap === 'nowrap' ? 'pre' : 'pre-wrap',
            wordBreak: node.keepWords ? 'keep-all' : 'break-word',
            outline: 'none',
            minHeight: '1em',
            ...(node.lineClamp
              ? { display: '-webkit-box', WebkitBoxOrient: 'vertical' as const, WebkitLineClamp: node.lineClamp, overflow: 'hidden' }
              : {}),
            ...(node.textEllipsis && !node.lineClamp ? { whiteSpace: 'nowrap' as const, overflow: 'hidden', textOverflow: 'ellipsis' } : {}),
            ...(node.textWrap && node.textWrap !== 'wrap' ? ({ textWrap: node.textWrap } as React.CSSProperties) : {}),
            ...textCss,
          }}
        >
          {!editing && node.textRuns?.length
            ? node.textRuns.map((run, idx) => (
                <span
                  key={idx}
                  lang={run.lang}
                  style={{
                    color: run.color,
                    backgroundColor: run.background,
                    fontWeight: run.fontWeight,
                    fontStyle: run.fontStyle,
                    fontSize: run.fontSize,
                    fontFamily: run.fontFamily && fontStack(run.fontFamily),
                    textDecoration: run.textDecoration && run.textDecoration !== 'none' ? run.textDecoration : undefined,
                    letterSpacing: run.letterSpacing !== undefined ? `${run.letterSpacing}px` : undefined,
                    ...run.css,
                  }}
                >
                  {split ? <SplitText text={run.text} by={split} /> : run.text}
                </span>
              ))
            : split ? <SplitText text={node.text ?? ''} by={split} /> : undefined}
        </div>
      </div>
    )
  }

  const shaders = node.fills?.filter((f) => f.type === 'shader' && f.isVisible !== false)
    .map((f, i) => <ShaderFill key={i} fill={f} />)
  if (node.kind === 'vector') {
    const d = vectorPathD(node.points ?? [], node.closed !== false)
    const { paint, defs } = primaryPaint(node, paintId)
    const masked = !!shaders?.length || node.fills?.some((f) => f.isVisible !== false && (f.type === 'image' || f.type === 'pattern'))
    return (
      <div {...common} className="node node-vector" style={{ ...style, background: 'none', border: 'none', boxShadow: 'none', overflow: 'visible' }}>
        {masked && (
          <div style={{ position: 'absolute', inset: 0, background: bg, clipPath: `url(#clip-${paintId})` }}>{shaders}</div>
        )}
        <svg width="100%" height="100%" viewBox={`0 0 ${node.width} ${node.height}`} preserveAspectRatio="none" style={{ display: 'block', overflow: 'visible' }}>
          {masked && <defs><clipPath id={`clip-${paintId}`} clipPathUnits="objectBoundingBox">
            <path d={d} transform={`scale(${1 / Math.max(1, node.width)} ${1 / Math.max(1, node.height)})`} />
          </clipPath></defs>}
          {defs && <defs>{defs}</defs>}
          <path
            d={d}
            fill={paint ?? 'none'}
            stroke={node.stroke}
            strokeWidth={node.strokeWidth ?? 1}
            strokeDasharray={node.strokeDash?.length ? node.strokeDash.join(' ') : undefined}
            strokeDashoffset={node.strokeDashOffset || undefined}
            strokeLinecap={node.strokeCap === 'butt' || !node.strokeCap ? undefined : node.strokeCap}
            strokeLinejoin={node.strokeJoin === 'miter' || !node.strokeJoin ? undefined : node.strokeJoin}
            vectorEffect="non-scaling-stroke"
          />
        </svg>
      </div>
    )
  }

  if (node.kind === 'image') {
    return (
      <div {...common} className="node node-image" style={style}>
        {shaders?.length ? shaders : node.imageSrc && (
          <NodeImage src={node.imageSrc} fit={node.imageFit ?? 'fill'} />
        )}
        {node.imageGen && !readOnly && <GenerationOverlay gen={node.imageGen} filled={!!node.imageSrc} />}
      </div>
    )
  }

  return (
    <div
      {...common}
      className={`node node-${node.instanceOf ? 'instance' : node.kind}${isArtboard ? ' artboard' : ''}${node.component ? ' node-component' : ''}`}
      style={style}
    >
      {shaders}
      {node.stroke && !!node.strokeDash?.length && !node.strokeSides && !nativeDash && <StrokeOverlay node={node} />}
      {inline?.before}
      {node.children.map((childId) => {
        const child = doc.nodes[childId]
        return child ? <NodeView key={childId} node={child} doc={doc} readOnly={readOnly} flowDir={node.layout && (node.layout.direction ?? 'row')} inGrid={!!node.grid} pull={pullOf(doc, node, childId)} /> : null
      })}
      {inline?.after}
      {node.imageGen && !readOnly && <GenerationOverlay gen={node.imageGen} filled />}
      {guidesEnabled && node.layoutGuides?.length ? <LayoutGuidesOverlay node={node} /> : null}
    </div>
  )
}

function NodeImage({ src, fit }: { src: string; fit: NonNullable<DocNode['imageFit']> }) {
  const [ready, setReady] = useState<{ from: string; src: string } | null>(null)
  const embed = needsFonts(src)
  useEffect(() => {
    if (!embed) return
    let live = true
    void svgWithFonts(src).then((out) => { if (live) setReady({ from: src, src: out }) })
    return () => { live = false }
  }, [src, embed])
  const done = !embed || ready?.from === src
  const source = embed && done ? ready!.src : src
  // An HTML img rounds its paint rectangle to device pixels. Keep the SVG
  // viewport fractional while still loading the file as an isolated image.
  if (/^data:image\/svg\+xml[;,]/i.test(source)) {
    return (
      <svg width="100%" height="100%" aria-hidden="true" style={{ display: 'block', pointerEvents: 'none' }}>
        <image
          href={source}
          width="100%"
          height="100%"
          preserveAspectRatio={fit === 'cover' ? 'xMidYMid slice' : fit === 'contain' ? 'xMidYMid meet' : 'none'}
          data-font-loading={done ? undefined : true}
          onError={(event) => { event.currentTarget.dataset.imageFailed = '' }}
          onLoad={(event) => { delete event.currentTarget.dataset.imageFailed }}
        />
      </svg>
    )
  }
  return (
    <img
      src={source}
      alt=""
      draggable={false}
      data-font-loading={done ? undefined : true}
      style={{ display: 'block', width: '100%', height: '100%', objectFit: fit, pointerEvents: 'none' }}
    />
  )
}

/** 生成中的流光和失败提示。只在编辑器里出现，不进导出和公开页。 */
function GenerationOverlay({ gen, filled }: { gen: NonNullable<DocNode['imageGen']>; filled: boolean }) {
  if (gen.job) return <span className="gen-overlay" data-filled={filled || undefined} role="status" aria-label={label('Generating', '生成中')} />
  if (!gen.error || filled) return null
  return <span className="gen-overlay gen-failed"><b>{generationMessage(gen.error, chinese())}</b></span>
}

function trackPositions(axis: number, guide: { trackSize?: number; count?: number; gap?: number; align?: string; margin?: number }): [number, number][] {
  const size = guide.trackSize ?? 0
  const gap = guide.gap ?? 0
  let count = guide.count ?? -1
  const align = guide.align ?? 'stretch'
  const margin = guide.margin ?? 0
  let track = size
  let start = margin
  let dir = 1
  if (align === 'stretch') {
    if (count === -1) count = 1
    track = Math.max(0, (axis - margin * 2 - gap * (count - 1)) / count)
  } else if (align === 'center') {
    if (count === -1) {
      count = Math.max(2, Math.ceil(axis / (track + gap)))
      if (count % 2 === 1) count += 1
    }
    start = Math.floor((axis - (gap + count * (track + gap))) / 2) + gap
  } else if (align === 'start') {
    if (count === -1) count = Math.ceil((axis - margin) / (track + gap))
  } else if (align === 'end') {
    if (count === -1) count = Math.ceil((axis - margin) / (track + gap))
    start = axis - margin
    dir = -1
  }
  const out: [number, number][] = []
  for (let i = 0; i < count; i++) {
    let a = start + dir * i * (track + gap)
    let b = a + dir * track
    a = Math.min(Math.max(a, 0), axis)
    b = Math.min(Math.max(b, 0), axis)
    if (dir === -1) [a, b] = [b, a]
    out.push([Math.round(a), Math.round(b)])
  }
  return out
}

const GUIDE_COLOR = 'rgba(255,77,121,0.12)'

function LayoutGuidesOverlay({ node }: { node: DocNode }) {
  const w = Math.max(node.width, 1)
  const h = Math.max(node.height, 1)
  const grid = node.layoutGuides?.filter((g) => g.visible !== false && g.type === 'grid') ?? []
  const tracks = node.layoutGuides?.filter((g) => g.visible !== false && g.type !== 'grid') ?? []
  const gridBg = grid
    .map((g) => {
      const s = Math.max(2, g.trackSize ?? 8)
      return `repeating-linear-gradient(0deg, ${GUIDE_COLOR} 0 1px, transparent 1px ${s}px), repeating-linear-gradient(90deg, ${GUIDE_COLOR} 0 1px, transparent 1px ${s}px)`
    })
    .join(',')
  return (
    <div style={{ position: 'absolute', inset: 0, pointerEvents: 'none', zIndex: 40, background: gridBg || undefined }}>
      {tracks.map((g) => {
        const vertical = g.type === 'column'
        const axis = vertical ? w : h
        return trackPositions(axis, g).map(([a, b], i) => (
          <div
            key={`${g.id}-${i}`}
            style={{
              position: 'absolute',
              left: vertical ? a : 0,
              width: vertical ? Math.max(0, b - a) : '100%',
              top: vertical ? 0 : a,
              height: vertical ? '100%' : Math.max(0, b - a),
              background: GUIDE_COLOR,
            }}
          />
        ))
      })}
    </div>
  )
}

function StrokeOverlay({ node }: { node: DocNode }) {
  const w = Math.max(node.width, 1)
  const h = Math.max(node.height, 1)
  const half = (node.strokeWidth ?? 1) / 2
  const corners = node.radiusCorners
  const rx = node.radius ?? 0
  const shapeProps = {
    fill: 'none',
    stroke: node.stroke,
    strokeWidth: node.strokeWidth ?? 1,
    strokeDasharray: node.strokeDash?.join(' '),
    strokeDashoffset: node.strokeDashOffset || undefined,
    strokeLinecap: node.strokeCap === 'butt' || !node.strokeCap ? undefined : node.strokeCap,
    strokeLinejoin: node.strokeJoin === 'miter' || !node.strokeJoin ? undefined : node.strokeJoin,
    vectorEffect: 'non-scaling-stroke',
  } as const
  const pad = node.strokeWidth ?? 1
  return (
    <svg
      viewBox={`0 0 ${w + pad} ${h + pad}`}
      preserveAspectRatio="none"
      style={{ position: 'absolute', left: -half, top: -half, width: w + pad, height: h + pad, overflow: 'visible', pointerEvents: 'none' }}
    >
      {node.kind === 'ellipse' ? (
        <ellipse cx={half + w / 2} cy={half + h / 2} rx={Math.max(w / 2, 0.5)} ry={Math.max(h / 2, 0.5)} {...shapeProps} />
      ) : corners ? (
        <path
          d={`M ${half + corners[0]} ${half} H ${half + w - corners[1]} Q ${half + w} ${half} ${half + w} ${half + corners[1]} V ${half + h - corners[2]} Q ${half + w} ${half + h} ${half + w - corners[2]} ${half + h} H ${half + corners[3]} Q ${half} ${half + h} ${half} ${half + h - corners[3]} V ${half + corners[0]} Q ${half} ${half} ${half + corners[0]} ${half} Z`}
          {...shapeProps}
        />
      ) : (
        <rect x={half} y={half} width={w} height={h} rx={rx} {...shapeProps} />
      )}
    </svg>
  )
}

export function DocumentTree({ doc, pageId, scope = '' }: { doc: Doc; pageId: string; scope?: string }) {
  enterMotionScope(`${scope}:${pageId}`)
  const view = useMemo(() => expandInstances(doc), [doc])
  return (
    <>
      {pageArtboards(doc, pageId).map((id) => {
        const node = view.nodes[id]
        return node ? <NodeView key={id} node={node} doc={view} isArtboard={node.kind === 'frame'} /> : null
      })}
    </>
  )
}
