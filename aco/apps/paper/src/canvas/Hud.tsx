import { useLayoutEffect, useRef } from 'react'
import type { Rect } from '../model/types'
import { useEditor } from '../model/store'
import { handleBox, measureMap, orientations, useMeasuresVersion } from './measure'

const ACCENT = '#4C94FB'
const ACCENT_SOFT = 'rgba(134, 185, 255, 0.5)'
const GUIDE = '#FF2D6F'
const HUD_FONT = '_Inter, -apple-system, BlinkMacSystemFont, system-ui, sans-serif'

function crisp(value: number) {
  return Math.round(value) + 0.5
}

export function cornerRadiusPoints(view: Rect, radius: number | [number, number, number, number], scale: number) {
  const maxD = Math.min(view.width, view.height) / 2 - 4
  const getR = (i: number) => {
    const r = Array.isArray(radius) ? radius[i] : radius
    return Math.min(maxD, Math.max(12, r * scale + 10))
  }
  const d0 = getR(0)
  const d1 = getR(1)
  const d2 = getR(2)
  const d3 = getR(3)
  return [
    [view.x + d0, view.y + d0],
    [view.x + view.width - d1, view.y + d1],
    [view.x + view.width - d2, view.y + view.height - d2],
    [view.x + d3, view.y + view.height - d3],
  ] as [number, number][]
}

export function Hud({ phone = false }: { phone?: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const doc = useEditor((s) => s.doc)
  const ui = useEditor((s) => s.ui)
  const camera = useEditor((s) => s.camera)
  const guides = useEditor((s) => s.guides)
  useMeasuresVersion()

  useLayoutEffect(() => {
    const canvas = canvasRef.current
    const parent = canvas?.parentElement
    if (!canvas || !parent) return
    const dpr = Math.max(window.devicePixelRatio || 1, 2)
    const width = parent.clientWidth
    const height = parent.clientHeight
    if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
      canvas.width = Math.round(width * dpr)
      canvas.height = Math.round(height * dpr)
    }
    canvas.style.width = `${width}px`
    canvas.style.height = `${height}px`
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, width, height)

    const toViewport = (rect: Rect): Rect => ({
      x: rect.x * camera.scale + camera.x,
      y: rect.y * camera.scale + camera.y,
      width: rect.width * camera.scale,
      height: rect.height * camera.scale,
    })

    const layerView = (id: string, bounds: Rect) => {
      const view = toViewport(handleBox(id, bounds))
      const axes = orientations.get(id)?.axes
      if (axes) {
        const cx = view.x + view.width / 2, cy = view.y + view.height / 2
        ctx.translate(cx, cy)
        ctx.transform(axes.a, axes.b, axes.c, axes.d, 0, 0)
        ctx.translate(-cx, -cy)
      }
      return view
    }
    const selection = new Set(ui.selection)

    if (ui.hoverId && !selection.has(ui.hoverId) && ui.hoverId !== ui.editingId) {
      const rect = measureMap.get(ui.hoverId)
      if (rect) {
        ctx.save()
        const view = layerView(ui.hoverId, rect)
        ctx.strokeStyle = ACCENT_SOFT
        ctx.lineWidth = 1
        ctx.strokeRect(crisp(view.x), crisp(view.y), Math.round(view.width), Math.round(view.height))
        ctx.restore()
      }
    }

    if (ui.dropTargetId) {
      const rect = measureMap.get(ui.dropTargetId)
      if (rect) {
        ctx.save()
        const view = layerView(ui.dropTargetId, rect)
        ctx.strokeStyle = ACCENT
        ctx.lineWidth = 2
        ctx.strokeRect(crisp(view.x) - 1, crisp(view.y) - 1, Math.round(view.width) + 2, Math.round(view.height) + 2)
        ctx.restore()
      }
    }

    let bounds: Rect | null = null
    const selectedRects: Rect[] = []
    const selected = ui.editingId ? [] : ui.selection
    for (const id of selected) {
      const rect = measureMap.get(id)
      if (!rect) continue
      selectedRects.push(rect)
      ctx.save()
      const view = layerView(id, rect)
      ctx.strokeStyle = ACCENT
      ctx.lineWidth = 1.5
      ctx.strokeRect(Math.round(view.x), Math.round(view.y), Math.round(view.width), Math.round(view.height))
      ctx.restore()
    }
    if (selectedRects.length > 1) {
      const x1 = Math.min(...selectedRects.map((r) => r.x))
      const y1 = Math.min(...selectedRects.map((r) => r.y))
      const x2 = Math.max(...selectedRects.map((r) => r.x + r.width))
      const y2 = Math.max(...selectedRects.map((r) => r.y + r.height))
      bounds = { x: x1, y: y1, width: x2 - x1, height: y2 - y1 }
      const view = toViewport(bounds)
      ctx.strokeStyle = ACCENT
      ctx.lineWidth = 1
      ctx.setLineDash([3, 3])
      ctx.strokeRect(crisp(view.x), crisp(view.y), Math.round(view.width), Math.round(view.height))
      ctx.setLineDash([])
    } else if (selectedRects.length === 1) {
      bounds = selectedRects[0]
    }

    const soleNode = ui.selection.length === 1 ? doc.nodes[ui.selection[0]] : null
    const canResize =
      ui.editingId === null &&
      bounds !== null &&
      ((ui.selection.length === 1 && !soleNode?.locked) || ui.selection.length > 1)

    if (canResize && bounds) {
      ctx.save()
      const view = soleNode ? layerView(soleNode.id, bounds) : toViewport(bounds)
      const points: Array<[number, number]> = [
        [view.x, view.y],
        [view.x + view.width, view.y],
        [view.x + view.width, view.y + view.height],
        [view.x, view.y + view.height],
      ]
      const grip = window.matchMedia('(any-pointer: coarse)').matches ? 10 : 7
      for (const [px, py] of points) {
        const cx = Math.round(px)
        const cy = Math.round(py)
        ctx.fillStyle = '#FFFFFF'
        ctx.strokeStyle = ACCENT
        ctx.lineWidth = 1
        ctx.beginPath()
        ctx.rect(cx - grip / 2, cy - grip / 2, grip, grip)
        ctx.fill()
        ctx.stroke()
      }
      ctx.restore()

      // On-canvas corner radius handles for single unrotated rect/frame >= 40px
      if (
        soleNode &&
        ui.hoverId === soleNode.id &&
        !soleNode.locked &&
        !orientations.has(soleNode.id) &&
        (soleNode.kind === 'rect' || soleNode.kind === 'frame') &&
        view.width >= 44 &&
        view.height >= 44
      ) {
        const cPts = cornerRadiusPoints(view, soleNode.radiusCorners ?? soleNode.radius ?? 0, camera.scale)
        for (const [cx, cy] of cPts) {
          ctx.fillStyle = '#FFFFFF'
          ctx.strokeStyle = ACCENT
          ctx.lineWidth = 1.25
          ctx.beginPath()
          ctx.arc(Math.round(cx), Math.round(cy), 3.5, 0, Math.PI * 2)
          ctx.fill()
          ctx.stroke()
        }
      }
    }

    if (bounds && (!phone || !ui.compactPanel)) {
      const dimension = (axis: 'w' | 'h', size: number) => {
        const mode = soleNode?.sizing?.[axis]
        const fit = axis === 'w' ? soleNode?.layout?.hugW || soleNode?.widthAuto : soleNode?.layout?.hugH || soleNode?.heightAuto
        return (mode === 'fill' ? 'Fill ' : mode === 'hug' || fit ? 'Fit ' : '') + Math.round(size)
      }
      const size = soleNode ? handleBox(soleNode.id, bounds) : bounds
      const label = `${dimension('w', size.width)} × ${dimension('h', size.height)}`
      ctx.font = phone ? `500 15px ${HUD_FONT}` : `400 11px ${HUD_FONT}`
      const textWidth = ctx.measureText(label).width
      const chipWidth = Math.round(textWidth) + (phone ? 52 : 14)
      const chipHeight = phone ? 35 : 20
      const view = toViewport(bounds)
      let cx = view.x + view.width / 2 - chipWidth / 2
      let cy = view.y + view.height + 6
      if (phone) {
        cx = view.x + view.width + 72 - chipWidth
        const gap = soleNode?.kind === 'frame' && !soleNode.parentId ? 34 : 22
        if (view.y >= chipHeight + gap + 6) cy = view.y - chipHeight - gap
      }
      if (cy + chipHeight > height - 8) cy = view.y - chipHeight - 8
      cx = Math.max(6, Math.min(width - chipWidth - 6, cx))
      ctx.fillStyle = phone ? '#007AFF' : ACCENT
      ctx.beginPath()
      ctx.roundRect(Math.round(cx), Math.round(cy), chipWidth, chipHeight, phone ? 18 : 4)
      ctx.fill()
      ctx.fillStyle = '#FFFFFF'
      ctx.textBaseline = 'middle'
      ctx.fillText(label, Math.round(cx) + (phone ? 26 : 7), Math.round(cy) + chipHeight / 2 + 0.5)
      ctx.textBaseline = 'alphabetic'
    }

    if (guides.x.length || guides.y.length) {
      ctx.strokeStyle = GUIDE
      ctx.lineWidth = 1
      for (const gx of guides.x) {
        const x = crisp(gx * camera.scale + camera.x)
        ctx.beginPath()
        ctx.moveTo(x, 0)
        ctx.lineTo(x, height)
        ctx.stroke()
      }
      for (const gy of guides.y) {
        const y = crisp(gy * camera.scale + camera.y)
        ctx.beginPath()
        ctx.moveTo(0, y)
        ctx.lineTo(width, y)
        ctx.stroke()
      }
    }

    if (ui.marquee) {
      const view = toViewport(ui.marquee)
      ctx.fillStyle = 'rgba(77,138,228,0.08)'
      ctx.fillRect(view.x, view.y, view.width, view.height)
      ctx.strokeStyle = ACCENT
      ctx.lineWidth = 1
      ctx.strokeRect(crisp(view.x), crisp(view.y), Math.round(view.width), Math.round(view.height))
    }
  })

  return <canvas ref={canvasRef} className="hud" />
}
