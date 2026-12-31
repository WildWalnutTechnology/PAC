import { ui as uiText } from '../i18n'
import { createContext, memo, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { PointerEvent } from 'react'
import { cameraMatrix, fitBounds, stepZoom, unionRects, zoomAtPoint } from '../canvas/camera'
import { DocumentTree } from '../canvas/NodeView'
import { lodThreshold, NodeHostContext, viewOnlyHost } from '../canvas/nodeHost'
import type { NodeHost } from '../canvas/nodeHost'
import { pageArtboards } from '../model/doc'
import type { Camera, Doc } from '../model/types'
import { label } from '../phone/controls'
import { Icon } from '../ui/Icon'
import './viewer.css'

const POLL_MS = 15000
const RELOADED = 'pac-design-public-reload'

interface Shared { name: string; rev: number; updatedAt: number; doc: Doc }
type Status = 'loading' | 'live' | 'offline' | 'gone'
type Point = { x: number; y: number }

/** Reads the shared design and keeps it current. Content disappears as soon as sharing stops. */
function useShared(token: string) {
  const [shared, setShared] = useState<Shared | null>(null)
  const [status, setStatus] = useState<Status>('loading')
  useEffect(() => {
    let etag = ''
    let stopped = false
    let timer = 0
    const read = async () => {
      try {
        const res = await fetch(new URL(`api/public/${encodeURIComponent(token)}`, document.baseURI), {
          cache: 'no-store', headers: etag ? { 'if-none-match': etag } : {}, signal: AbortSignal.timeout(30000),
        })
        if (res.status === 401) {
          // The gateway issues visitor sessions and forgets them on restart. Opening the address again
          // gets a new one; once a minute at most, so a refusal cannot become a reload loop.
          if (Date.now() - Number(sessionStorage.getItem(RELOADED)) > 60000) {
            sessionStorage.setItem(RELOADED, String(Date.now()))
            window.location.reload()
          }
          throw new Error(uiText("session ended"))
        }
        if (res.status === 404 || res.status === 403) {
          if (stopped) return
          etag = ''
          setShared(null)
          setStatus('gone')
          return
        }
        if (res.status !== 304) {
          if (!res.ok) throw new Error(String(res.status))
          const next = await res.json() as Shared
          if (stopped) return
          etag = res.headers.get('etag') ?? ''
          setShared(next)
        }
        if (!stopped) setStatus('live')
      } catch {
        if (!stopped) setStatus('offline')
      }
    }
    const poll = async () => {
      window.clearTimeout(timer)
      if (!document.hidden) await read()
      window.clearTimeout(timer)
      if (!stopped) timer = window.setTimeout(poll, POLL_MS)
    }
    const visible = () => { if (!document.hidden) void poll() }
    void poll()
    document.addEventListener('visibilitychange', visible)
    return () => {
      stopped = true
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', visible)
    }
  }, [token])
  return { shared, status }
}

const dark = window.matchMedia('(prefers-color-scheme: dark)')
function useDark() {
  const [value, setValue] = useState(dark.matches)
  useEffect(() => {
    const update = () => setValue(dark.matches)
    dark.addEventListener('change', update)
    return () => dark.removeEventListener('change', update)
  }, [])
  return value
}

const HiddenBelow = createContext(0)
const host: NodeHost = { ...viewOnlyHost, useHiddenBelow: () => useContext(HiddenBelow) }
// Panning changes the camera on every frame; the design itself only re-renders when it changes.
const Design = memo(DocumentTree)

const span = (points: Point[]) => {
  const [a, b = a] = points
  return { center: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, distance: Math.max(1, Math.hypot(b.x - a.x, b.y - a.y)) }
}

export function PublicViewer({ token }: { token: string }) {
  const { shared, status } = useShared(token)
  const theme = useDark() ? 'dark' : 'light'
  const doc = shared?.doc
  const pages = doc?.pages.filter((page) => !page.divider) ?? []
  const [chosen, setChosen] = useState<string | null>(null)
  const page = pages.find((p) => p.id === chosen) ?? pages.find((p) => doc && pageArtboards(doc, p.id).length) ?? pages[0]
  const pageId = page?.id
  const [camera, setCamera] = useState<Camera>({ x: 0, y: 0, scale: 1 })
  const root = useRef<HTMLDivElement>(null)
  const world = useRef<HTMLDivElement>(null)
  const pointers = useRef(new Map<number, Point>())
  // Follows the window until the visitor moves the canvas.
  const following = useRef(true)

  useEffect(() => { if (shared) document.title = shared.name }, [shared])

  const local = (x: number, y: number) => {
    const box = root.current!.getBoundingClientRect()
    return { x: x - box.left, y: y - box.top }
  }
  const fit = useCallback(() => {
    const canvas = root.current
    const layer = world.current
    if (!canvas || !layer) return
    // The layer's own box gives the camera on screen, so this stays right mid-render.
    const origin = layer.getBoundingClientRect()
    const scale = origin.width / layer.offsetWidth || 1
    const rects = [...layer.querySelectorAll<HTMLElement>(':scope > [data-node-id]')].map((el) => {
      const r = el.getBoundingClientRect()
      return { x: (r.left - origin.left) / scale, y: (r.top - origin.top) / scale, width: r.width / scale, height: r.height / scale }
    })
    following.current = true
    setCamera(fitBounds(unionRects(rects), {
      width: canvas.clientWidth, height: canvas.clientHeight, left: 0, right: 0, top: 0, bottom: 0,
    }))
  }, [])
  const move = (next: (camera: Camera) => Camera) => {
    following.current = false
    setCamera(next)
  }
  const zoom = (direction: 1 | -1) => {
    const center = { x: root.current!.clientWidth / 2, y: root.current!.clientHeight / 2 }
    move((c) => zoomAtPoint(c, center, stepZoom(c.scale, direction)))
  }

  useLayoutEffect(() => {
    if (!pageId) return
    following.current = true
    fit()
    const observer = new ResizeObserver(() => { if (following.current) fit() })
    observer.observe(root.current!)
    void document.fonts?.ready.then(() => { if (following.current) fit() })
    return () => observer.disconnect()
  }, [pageId, fit])

  useEffect(() => {
    const canvas = root.current
    if (!canvas) return
    const wheel = (event: WheelEvent) => {
      event.preventDefault()
      const point = local(event.clientX, event.clientY)
      move((c) => event.ctrlKey || event.metaKey
        ? zoomAtPoint(c, point, c.scale * Math.exp(-event.deltaY * 0.01))
        : { ...c, x: c.x - event.deltaX, y: c.y - event.deltaY })
    }
    canvas.addEventListener('wheel', wheel, { passive: false })
    return () => canvas.removeEventListener('wheel', wheel)
  }, [!!page])

  const drag = (event: PointerEvent<HTMLDivElement>) => {
    const points = pointers.current
    if (!points.has(event.pointerId)) return
    const before = span([...points.values()])
    points.set(event.pointerId, local(event.clientX, event.clientY))
    const after = span([...points.values()])
    move((c) => {
      const next = zoomAtPoint(c, before.center, c.scale * after.distance / before.distance)
      return { ...next, x: next.x + after.center.x - before.center.x, y: next.y + after.center.y - before.center.y }
    })
  }
  const release = (event: PointerEvent<HTMLDivElement>) => {
    pointers.current.delete(event.pointerId)
    if (!pointers.current.size) root.current?.classList.remove('is-panning')
  }

  if (!shared || !doc || !page) {
    const [title, hint] = status === 'loading' ? [label('Loading…', '正在打开…'), '']
      : status === 'gone' ? [label('This link is not available', '链接无效或已停止分享'), label('Ask the person who shared it for a new link.', '请向分享给你的人要一个新链接。')]
        : status === 'offline' ? [label('Could not load the design', '暂时打不开'), label('Check your connection. Retrying…', '请检查网络，正在重试')]
          : [label('This design is empty', '这份设计还没有内容'), '']
    return <div className="app public-viewer public-message" data-theme={theme} role="status"><h1>{title}</h1>{hint && <p>{hint}</p>}</div>
  }
  return (
    <div className="app public-viewer" data-theme={theme}>
      <header className="public-bar">
        <div className="public-name">
          <h1>{shared.name}</h1>
          <small role="status">{status === 'offline' ? label('Connection lost. Retrying…', '连接中断，正在重试') : label('View only', '只读')}</small>
        </div>
        {pages.length > 1 && <select aria-label={label('Page', '页面')} value={page.id} onChange={(event) => setChosen(event.target.value)}>
          {pages.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>}
        <div className="public-zoom">
          <button className="icon-button" aria-label={label('Zoom out', '缩小')} onClick={() => zoom(-1)}><Icon name="minus" /></button>
          <button className="public-scale" aria-label={label('Fit to screen', '适应屏幕')} title={label('Fit to screen', '适应屏幕')} onClick={fit}>{Math.round(camera.scale * 100)}%</button>
          <button className="icon-button" aria-label={label('Zoom in', '放大')} onClick={() => zoom(1)}><Icon name="plus" /></button>
        </div>
      </header>
      <main ref={root} className="canvas tool-hand" style={page.background ? { background: page.background } : undefined}
        onPointerDown={(event) => {
          if (event.button > 1) return
          event.currentTarget.setPointerCapture(event.pointerId)
          event.currentTarget.classList.add('is-panning')
          if (pointers.current.size < 2) pointers.current.set(event.pointerId, local(event.clientX, event.clientY))
        }}
        onPointerMove={drag} onPointerUp={release} onPointerCancel={release} onLostPointerCapture={release}>
        <div ref={world} className="camera" style={{ transform: cameraMatrix(camera) }}>
          {pageArtboards(doc, page.id).map((id) => {
            const node = doc.nodes[id]
            return node.kind === 'frame' && node.visible && <div key={id} className="artboard-label" style={{
              left: node.x, top: node.y - 20 / camera.scale, fontSize: 12 / camera.scale, lineHeight: 1.5, maxWidth: node.width,
            }}>{node.name}</div>
          })}
          <NodeHostContext.Provider value={host}>
            <HiddenBelow.Provider value={lodThreshold(camera.scale)}>
              <Design doc={doc} pageId={page.id} />
            </HiddenBelow.Provider>
          </NodeHostContext.Provider>
        </div>
      </main>
    </div>
  )
}
