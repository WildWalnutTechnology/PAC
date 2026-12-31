import { ui as uiText } from '../i18n'
import { useEffect, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import type { DocNode, FlexLayout, GridLayout } from '../model/types'
import { beginTransaction, cancelTransaction, endTransaction, nodeIsLocked, updateNode, useEditor } from '../model/store'
import { label } from '../phone/controls'
import { editableLayout, flowLines, insideBorder } from '../../server/shared/autoLayout.mjs'
import { editableGrid } from '../../server/shared/nodeCss.mjs'
import { gridTracks, layoutBox, localDelta, orientations, useMeasuresVersion } from './measure'

type Side = 'top' | 'right' | 'bottom' | 'left'
type Layout = FlexLayout | GridLayout
interface Zone { key: string; kind: 'gap' | 'wrapGap' | 'rowGap' | 'columnGap' | Side; x: number; y: number; w: number; h: number; axis: 'x' | 'y'; value: number }

const OPPOSITE: Record<Side, Side> = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' }
const padOf = (l: Layout, side: Side) => l.paddingSides?.[side] ?? (side === 'top' || side === 'bottom' ? l.paddingY : l.paddingX) ?? l.padding

/** 间距和内边距的可拖区域，坐标是画布坐标。 */
function zonesOf(node: DocNode, nodes: Record<string, DocNode>, scale: number): Zone[] {
  const layout = editableLayout(node) ?? editableGrid(node.grid!)
  const outer = layoutBox(node.id)
  if (!outer) return []
  const box = insideBorder(node, outer)
  const zones: Zone[] = []
  const min = 8 / scale
  const pad = (side: Side) => padOf(layout, side)
  const inset = (side: Side): Zone => {
    const v = pad(side), t = Math.max(v, min), flat = side === 'top' || side === 'bottom'
    return {
      key: side, kind: side, value: v, axis: flat ? 'y' : 'x',
      x: side === 'right' ? box.x + box.width - t : box.x, y: side === 'bottom' ? box.y + box.height - t : box.y,
      w: flat ? box.width : t, h: flat ? t : box.height,
    }
  }
  for (const side of ['top', 'right', 'bottom', 'left'] as const) zones.push(inset(side))
  if ('columns' in layout) {
    const tracks = gridTracks.get(node.id)
    if (!tracks) return zones
    for (const axis of ['x', 'y'] as const) {
      const across = axis === 'x'
      const kind = across ? 'columnGap' : 'rowGap'
      const value = layout[kind]
      const size = Math.max(min, value)
      const sizes = (across ? tracks.columns : tracks.rows).filter(n => n > 0)
      let cursor = across ? box.x + pad('left') : box.y + pad('top')
      for (let i = 1; i < sizes.length; i++) {
        cursor += sizes[i - 1]
        const pos = cursor + (value - size) / 2
        const zone = { key: kind + i, kind, axis, value } as const
        // Center row grips inside a column so they cannot cover a column
        // grip, including on even and mixed-width grids.
        const cross = across ? box.height - pad('top') - pad('bottom') : box.width - pad('left') - pad('right')
        const first = tracks.columns.find(n => n > 0)
        zones.push(across
          ? { ...zone, x: pos, y: box.y + pad('top'), w: size, h: Math.max(min, cross) }
          : { ...zone, x: box.x + pad('left'), y: pos, w: Math.max(min, first ?? cross / 2), h: size })
        cursor += value
      }
    }
    return zones
  }
  const row = layout.direction === 'row'
  const flow = node.children.filter((id) => nodes[id]?.visible && !nodes[id].absoluteInFlex).map(layoutBox).filter((r) => !!r)
  const start = row ? box.y + pad('top') : box.x + pad('left')
  const end = row ? box.y + box.height - pad('bottom') : box.x + box.width - pad('right')
  const lines = layout.wrap ? flowLines(flow, row) : [{ start, end, indices: flow.map((_, i) => i) }]
  lines.forEach((line, n) => {
    if (n && !layout.alignContent?.startsWith('space-')) {
      const from = lines[n - 1].end
      const t = Math.max(line.start - from, min)
      const mid = (line.start + from - t) / 2
      const zone = { key: 'line' + n, kind: 'wrapGap', value: layout.wrapGap ?? Math.max(0, layout.gap) } as const
      zones.push(row
        ? { ...zone, axis: 'y', x: box.x + pad('left'), y: mid, w: Math.max(min, box.width - pad('left') - pad('right')), h: t }
        : { ...zone, axis: 'x', x: mid, y: box.y + pad('top'), h: Math.max(min, box.height - pad('top') - pad('bottom')), w: t })
    }
    if (layout.mainAlign.startsWith('space-')) return
    line.indices.slice(1).forEach((index, i) => {
      const a = flow[line.indices[i]], b = flow[index]
      const from = row ? a.x + a.width : a.y + a.height
      const to = row ? b.x : b.y
      const t = Math.max(Math.abs(to - from), min)
      const mid = (from + to - t) / 2
      const length = Math.max(min, line.end - line.start)
      const zone = { key: 'gap' + index, kind: 'gap', value: layout.gap } as const
      zones.push(row
        ? { ...zone, axis: 'x', x: mid, y: line.start, w: t, h: length }
        : { ...zone, axis: 'y', x: line.start, y: mid, w: length, h: t })
    })
  })
  // Overflow can put the last line's gap directly over a padding grip.
  // Leave both reachable and keep the corner/edge resize targets clear.
  for (const zone of zones) {
    if (zone.kind !== 'gap' && zone.kind !== 'wrapGap') continue
    const x = zone.x + zone.w / 2, y = zone.y + zone.h / 2
    if (zone.axis === 'x' && (x < box.x + pad('left') + min || x > box.x + box.width - pad('right') - min)) {
      zone.h *= 0.5
    } else if (zone.axis === 'y' && (y < box.y + pad('top') + min || y > box.y + box.height - pad('bottom') - min)) {
      zone.w *= 0.5
    }
  }
  return zones
}

function adjust(layout: Layout, kind: Zone['kind'], value: number, keys: { shiftKey: boolean; altKey: boolean }): Partial<DocNode> {
  if (kind === 'gap' || kind === 'wrapGap') {
    if (!('direction' in layout)) return {}
    return { layout: kind === 'gap' ? { ...layout, gap: value, gapToken: undefined } : { ...layout, wrapGap: Math.max(0, value) } }
  }
  const v = Math.max(0, value)
  if (kind === 'columnGap' || kind === 'rowGap') {
    if (!('columns' in layout)) return {}
    return { grid: keys.shiftKey ? { ...layout, columnGap: v, rowGap: v } : { ...layout, [kind]: v } }
  }
  const all = { top: padOf(layout, 'top'), right: padOf(layout, 'right'), bottom: padOf(layout, 'bottom'), left: padOf(layout, 'left') }
  if (keys.shiftKey) all.top = all.right = all.bottom = all.left = v
  else {
    all[kind] = v
    if (keys.altKey) all[OPPOSITE[kind]] = v
  }
  const even = all.top === all.bottom && all.left === all.right
  const padding = { padding: all.left, paddingX: even ? all.left : undefined, paddingY: even ? all.top : undefined, paddingSides: even ? undefined : all }
  return 'columns' in layout ? { grid: { ...layout, ...padding } } : { layout: { ...layout, ...padding } }
}

/** 选中弹性布局容器时，直接在画布上拖动间距和内边距。⌥ 同时改对边，⇧ 四边一起改。 */
export function FlexHandles() {
  const id = useEditor((s) => (s.ui.selection.length === 1 && !s.ui.editingId && s.ui.tool === 'select' && !s.ui.spaceDown ? s.ui.selection[0] : null))
  const node = useEditor((s) => (id ? s.doc.nodes[id] : undefined))
  const locked = useEditor(s => !!id && nodeIsLocked(s.doc, id))
  const touch = useEditor(s => s.ui.touchSpacing)
  const nodes = useEditor((s) => s.doc.nodes)
  const scale = useEditor((s) => s.camera.scale)
  useMeasuresVersion()
  const [hover, setHover] = useState<string | null>(null)
  const root = useRef<HTMLDivElement>(null)
  const drag = useRef<{ zone: Zone; layout: Layout; x: number; y: number; axes?: DOMMatrixReadOnly; moved: boolean; pointer: number } | null>(null)
  const box = id ? layoutBox(id) : null
  useEffect(() => () => {
    if (drag.current) endTransaction(drag.current.moved)
    drag.current = null
  }, [id])
  if (!(node?.layout || node?.grid) || locked || !box || (!drag.current && !touch && Math.min(box.width, box.height) * scale < 32)) return null
  const layout = editableLayout(node) ?? editableGrid(node.grid!)
  const turn = orientations.get(node.id)
  const axes = turn?.axes
  // Zones use untransformed document coordinates. Project the entire group
  // around the container centre and counter-rotate only the numeric tooltip.
  const projection = turn && new DOMMatrix().translate(turn.cx, turn.cy).multiply(turn.axes)
    .translate(-box.x - box.width / 2, -box.y - box.height / 2)
  const counter = axes ? axes.inverse().toString() + ' ' : ''

  const down = (e: ReactPointerEvent<HTMLElement>, zone: Zone) => {
    if (e.button !== 0) return
    e.stopPropagation()
    e.preventDefault()
    if (drag.current) return
    // A row can disappear during reflow. Keep capture on the stable parent.
    root.current!.setPointerCapture(e.pointerId)
    beginTransaction()
    drag.current = { zone, layout, axes, x: e.clientX, y: e.clientY, moved: false, pointer: e.pointerId }
    setHover(zone.key)
  }
  const move = (e: ReactPointerEvent<HTMLElement>) => {
    const d = drag.current
    if (!d || d.pointer !== e.pointerId) return
    e.stopPropagation()
    let delta = localDelta(d.axes, e.clientX - d.x, e.clientY - d.y)[d.zone.axis] / scale
    if (Math.abs(delta * scale) > (touch ? 3 : 0.5 * scale)) d.moved = true
    if (!d.moved) return
    if (d.zone.kind === 'right' || d.zone.kind === 'bottom') delta = -delta
    const modifiers = touch ? { shiftKey: touch === 'all', altKey: touch === 'opposite' } : e
    updateNode(node.id, adjust(d.layout, d.zone.kind, Math.round(d.zone.value + delta), modifiers), false)
  }
  const up = (e: ReactPointerEvent<HTMLElement>) => {
    if (drag.current?.pointer !== e.pointerId) return
    e.stopPropagation()
    if (e.type === 'pointercancel') cancelTransaction()
    else endTransaction(drag.current.moved)
    drag.current = null
    setHover(null)
  }

  const focusable = new Set<Zone['kind']>()
  return (
    <div className="flex-handles" data-touch={touch} ref={root}
      style={projection ? { transformOrigin: '0 0', transform: projection.toString() } : undefined}
      onPointerMove={move} onPointerUp={up} onPointerCancel={up} onLostPointerCapture={up}>
      {zonesOf(node, nodes, scale).map((z) => {
        const across = z.axis === 'x'
        const along = axes ? Math.atan2(across ? axes.b : axes.d, across ? axes.a : axes.c) : across ? 0 : Math.PI / 2
        const cursor = ['ew-resize', 'nwse-resize', 'ns-resize', 'nesw-resize'][(Math.round(4 * along / Math.PI) + 4) % 4]
        const gap = z.kind === 'gap' || z.kind === 'wrapGap' || z.kind === 'columnGap' || z.kind === 'rowGap'
        const title = z.kind === 'gap' ? 'Gap' : gap ? (across ? 'Column gap' : 'Row gap') : `Padding ${z.kind}`
        const tabIndex = focusable.has(z.kind) ? -1 : 0
        focusable.add(z.kind)
        const long = Math.min((touch ? 22 : 16) / scale, (across ? z.h : z.w) * 0.6), thin = (touch ? 4 : 2) / scale
        const grip = touch ? {
          width: 38 / scale, height: 38 / scale, borderRadius: 19 / scale,
        } : {
          ...(gap || z.value * scale >= 16 ? {} : { transform: across ? `translateY(-${z.h / 4}px)` : `translateX(-${z.w / 4}px)` }),
          width: across ? 8 / scale : long + 8 / scale, height: across ? long + 8 / scale : 8 / scale, cursor,
        }
        const zh = { top: '上内边距', left: '左内边距', right: '右内边距', bottom: '下内边距', gap: '间距', columnGap: '列间距', rowGap: '行间距', wrapGap: across ? '列间距' : '行间距' }
        return (
          <div key={z.key} className="flex-zone" data-hover={hover === z.key || undefined} style={{ left: z.x, top: z.y, width: z.w, height: z.h }}>
            <span className="flex-grip" role="slider" aria-label={touch ? label(title, zh[z.kind]) : uiText(title)} aria-valuenow={z.value} tabIndex={tabIndex}
              aria-orientation={across ? 'horizontal' : 'vertical'} aria-valuemin={z.kind === 'gap' ? -999 : 0}
              aria-valuemax={Math.max(9999, z.value)}
              onKeyDown={(e) => {
                const sign = e.key === 'ArrowUp' || e.key === 'ArrowRight' ? 1 : e.key === 'ArrowDown' || e.key === 'ArrowLeft' ? -1 : 0
                if (!sign) return
                e.preventDefault()
                e.stopPropagation()
                updateNode(node.id, adjust(layout, z.kind, z.value + sign * (gap && e.shiftKey ? 10 : 1), e))
              }}
              style={grip}
              onPointerEnter={() => setHover(z.key)} onPointerLeave={() => !drag.current && setHover(null)}
              onPointerDown={(e) => down(e, z)}>
              <i style={{ width: across ? thin : long, height: across ? long : thin }} />
            </span>
            {hover === z.key && <b style={{ fontSize: (touch ? 15 : 11) / scale, padding: `${2 / scale}px ${5 / scale}px`, borderRadius: 4 / scale, transformOrigin: '0 0', transform: counter + (touch ? `translate(-50%, -${54 / scale}px)` : across ? `translate(${10 / scale}px, -50%)` : `translate(-50%, ${8 / scale}px)`) }}>{z.value}</b>}
          </div>
        )
      })}
    </div>
  )
}
