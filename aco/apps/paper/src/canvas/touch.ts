import type { Camera } from '../model/types'
import { zoomAtPoint } from './camera'

type Point = { x: number; y: number }

function span(points: Map<number, Point>) {
  const [a, b] = points.values()
  return {
    center: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
    distance: Math.max(1, Math.hypot(b.x - a.x, b.y - a.y)),
  }
}

// Wait for a tap or intentional drag before handing the first finger to a
// drawing tool. After a pinch, consume the trailing finger until it lifts.
export class CanvasTouches {
  private points = new Map<number, Point>()
  private start: PointerEvent | null = null
  private pinch: { camera: Camera } & ReturnType<typeof span> | null = null
  private dragging = false

  get active() {
    return this.points.size > 0
  }

  down(event: PointerEvent, point: Point, camera: Camera) {
    this.points.set(event.pointerId, point)
    if (this.points.size === 1) {
      this.start = event
      return false
    }
    this.start = null
    this.pinch = { camera, ...span(this.points) }
    const interrupt = this.dragging
    this.dragging = false
    return interrupt
  }

  move(event: PointerEvent, point: Point) {
    if (!this.points.has(event.pointerId)) return
    this.points.set(event.pointerId, point)
    if (this.pinch) {
      const { camera, center, distance } = this.pinch
      const next = span(this.points)
      const zoom = zoomAtPoint(camera, center, camera.scale * next.distance / distance)
      return { camera: { scale: zoom.scale, x: zoom.x + next.center.x - center.x, y: zoom.y + next.center.y - center.y } }
    }
    if (this.start) {
      const start = this.start
      if (Math.hypot(event.clientX - start.clientX, event.clientY - start.clientY) < 6) return
      this.start = null
      this.dragging = true
      return { start }
    }
    if (this.dragging) return { drag: true }
  }

  up(id: number, camera: Camera) {
    if (!this.points.delete(id)) return
    this.pinch = this.points.size >= 2 ? { camera, ...span(this.points) } : null
    const tap = this.start
    const drag = this.dragging
    this.start = null
    this.dragging = false
    if (tap || drag) return { tap }
  }

  clear() {
    this.points.clear()
    this.start = null
    this.pinch = null
    this.dragging = false
  }
}
