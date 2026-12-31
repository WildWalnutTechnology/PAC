import { ui as uiText } from '../i18n'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type React from 'react'
import { createPortal } from 'react-dom'
import type { Camera, Doc, Guides, Rect } from '../model/types'
import type { AlignEdge, UIState } from '../model/store'
import {
  adjustFontSize,
  adjustTypography,
  applyLinkTarget,
  arrangeSelection,
  beginTransaction,
  cancelTransaction,
  activeDocumentId,
  bootLinkTarget,
  chooseImage,
  openSvgPanel,
  openVideoExport,
  toggleImagePanel,
  importImageFileAt,
  clearSelection,
  copySelection,
  copyStyles,
  alignSelection,
  createComponent,
  createDrawnNode,
  createInstance,
  createLineNode,
  detachInstance,
  flipSelection,
  deletePathPoint,
  distributeSelection,
  eyeDropPick,
  resizeBox,
  resizeSelectionBy,
  selectionTransform,
  transformSelection,
  resizeToFill,
  resizeToFit,
  setMeasure,
  setSelectionOpacity,
  swapFillAndStroke,
  collapseAllLayers,
  artboardAt,
  createFile,
  addComment,
  updateComment,
  deleteComment,
  togglePixelSnap,
  deleteSelection,
  documentRect,
  duplicateSelection,
  endTransaction,
  finishPen,
  frameSelection,
  cycleArtboard,
  cyclePage,
  getState,
  insertPathPoint,
  iterateSiblings,
  mutateDoc,
  nodeIsLocked,
  nodeRect,
  renameNode,
  setRenamingNode,
  nudgeSelection,
  pasteSelection,
  pasteStyles,
  redo,
  select,
  selectAll,
  selectAllSiblingsExceptSelf,
  selectChildren,
  selectParent,
  updateNode,
  selectionBounds,
  setCamera,
  setEditing,
  setGuides,
  setMarquee,
  setPathEdit,
  setPen,
  setTool,
  setUI,
  setViewport,
  setSelectionFlex,
  setSelectionTextAlign,
  showLayers,
  startRenamingNode,
  toggleClipSelection,
  toggleAbsolutePosition,
  toggleComments,
  toggleGuides,
  toggleHotkeys,
  toggleHtmlImportModal,
  toggleNudgeSettings,
  toggleLeftPanel,
  showPanelSearch,
  togglePixelGrid,
  toggleTheme,
  toggleSelect,
  toggleSelectionLock,
  toggleCommandPalette,
  toggleMcpPopover,
  togglePathPointSmooth,
  toggleSelectionVisibility,
  toggleShadersPopover,
  toggleFileBrowser,
  toggleTextStyle,
  toggleUI,
  unlockAll,
  undo,
  ungroupSelection,
  useEditor,
  zoomByStep,
  zoomTo,
  zoomToFit,
  zoomToSelection,
} from '../model/store'
import { stepZoom } from './camera'
import { CanvasTouches } from './touch'
import { currentDocId } from '../model/docs'
import { copySelectionLink } from '../model/navigation'
import { copySelectionAsJsx, copySelectionAsPng, copySelectionAsReactCss, copySelectionAsTailwind, downloadSelectionPng } from '../model/export'
import { openCanvasMenu, openNodeMenu } from '../ui/menuActions'
import { RichTextBar } from '../ui/RichTextBar'
import { Icon } from '../ui/Icon'
import { pageArtboards } from '../model/doc'
import {
  footprint, inParent, insideFrame, layerBox, layoutBox, layoutPoint, localDelta, measureDocument, measureMap,
  orientations, projectDelta, relativeTransform, useMeasuresVersion, vectorPoints, vectorTransform,
  type LayerBox, type Orientation,
} from './measure'
import { hitTest, selectionTarget } from './hitTest'
import { computeSnap } from './snap'
import { cameraMatrix, zoomAtPoint } from './camera'
import { DocumentTree } from './NodeView'
import { cornerRadiusPoints, Hud } from './Hud'
import { FlexHandles } from './FlexHandles'
import { reaches } from '../../server/shared/tree.mjs'
import { flowIndexAt, insideBorder, placePins, retainChildPins } from '../../server/shared/autoLayout.mjs'
import { rejoinFlow } from '../../server/shared/nodeCss.mjs'
import { closestOnPath, vectorPathD } from '../model/vector'
import { fillsOf } from '../model/fills'
import type { PenDraft } from '../model/store'
import type { DocNode } from '../model/types'

const HANDLES: Array<[number, number]> = [
  [0, 0],
  [0.5, 0],
  [1, 0],
  [1, 0.5],
  [1, 1],
  [0.5, 1],
  [0, 1],
  [0, 0.5],
]

const CURSORS = [
  'url(./cursors/cursor-resize-top-left.webp) 16 16, nwse-resize',
  'url(./cursors/cursor-resize-y.webp) 16 16, ns-resize',
  'url(./cursors/cursor-resize-top-right.webp) 16 16, nesw-resize',
  'url(./cursors/cursor-resize-x.webp) 16 16, ew-resize',
  'url(./cursors/cursor-resize-top-right.webp) 16 16, nwse-resize',
  'url(./cursors/cursor-resize-y.webp) 16 16, ns-resize',
  'url(./cursors/cursor-resize-top-left.webp) 16 16, nesw-resize',
  'url(./cursors/cursor-resize-x.webp) 16 16, ew-resize',
]

const CURSOR_ARROW = 'url(./cursors/cursor-arrow.webp) 4 3, default'
const CURSOR_GRAB = 'url(./cursors/cursor-hand-open.webp) 16 16, grab'
const CURSOR_GRABBING = 'url(./cursors/cursor-hand-closed.webp) 16 16, grabbing'
const CURSOR_MOVE = 'url(./cursors/cursor-move.webp) 16 16, move'
const CURSOR_CROSS = 'url(./cursors/cursor-crosshair.webp) 16 16, crosshair'
const CURSOR_COMMENT = 'url(./cursors/cursor-comment.webp) 16 16, default'
const CURSOR_ZOOM_IN = 'url(./cursors/cursor-zoom-in.webp) 16 16, zoom-in'

type DrawTool = 'frame' | 'rect' | 'ellipse' | 'text'

type Drag =
  | { kind: 'pan'; startClient: { x: number; y: number }; startCamera: Camera }
  | {
      kind: 'move'
      startWorld: { x: number; y: number }
      startLocal: { x: number; y: number }
      ids: string[]
      origins: Record<string, { x: number; y: number }>
      rects: Record<string, LayerBox>
      offset: { x: number; y: number }
      /** Layers taken out of a flow during this drag. */
      lifted?: Set<string>
      pointer?: { x: number; y: number }
      box: Rect
      moved: boolean
      duplicated: boolean
      deselectOnRelease?: string
      selectOnRelease?: string
    }
  | {
      kind: 'rotate'
      id: string
      cx: number
      cy: number
      startAngle: number
      startRot: number
      applied: number
      moved: boolean
    }
  | {
      kind: 'resize'
      handle: number
      id: string
      startWorld: { x: number; y: number }
      startLocal: { x: number; y: number }
      startBox: Rect
      turn?: Orientation
      startNode: { x: number; y: number; ratioLocked: boolean }
      source: Doc
      moved: boolean
    }
  | {
      kind: 'multiResize'
      handle: number
      startLocal: { x: number; y: number }
      origin: NonNullable<ReturnType<typeof selectionTransform>>
      artwork: boolean
      moved: boolean
    }
  | {
      kind: 'radius'
      id: string
      corner: number
      box: Rect
      moved: boolean
    }
  | {
      kind: 'line'
      startWorld: { x: number; y: number }
      endWorld: { x: number; y: number }
      parentId: string | null
      moved: boolean
    }
  | { kind: 'marquee'; startWorld: { x: number; y: number }; startLocal: { x: number; y: number }; additive: boolean; base: string[]; moved: boolean }
  | { kind: 'create'; tool: DrawTool; startWorld: { x: number; y: number }; startLocal: { x: number; y: number }; parentId: string | null; moved: boolean }
  | { kind: 'penCurve' }
  | { kind: 'gradient'; nodeId: string; part: 'start' | 'end' | 'center' | 'radius'; moved: boolean }
  | { kind: 'pathPoint'; nodeId: string; index: number; moved: boolean }
  | { kind: 'pathHandle'; nodeId: string; index: number; side: 'handleIn' | 'handleOut'; moved: boolean }

function drawRect(drag: Extract<Drag, { kind: 'create' }>, world: { x: number; y: number }, square: boolean): Rect {
  let dx = world.x - drag.startWorld.x
  let dy = world.y - drag.startWorld.y
  if (square && drag.tool !== 'text') {
    const size = Math.max(Math.abs(dx), Math.abs(dy))
    dx = Math.sign(dx || 1) * size
    dy = Math.sign(dy || 1) * size
  }
  return {
    x: Math.min(drag.startWorld.x, drag.startWorld.x + dx),
    y: Math.min(drag.startWorld.y, drag.startWorld.y + dy),
    width: Math.abs(dx),
    height: Math.abs(dy),
  }
}

function localPoint(root: HTMLElement, clientX: number, clientY: number) {
  const rect = root.getBoundingClientRect()
  return { x: clientX - rect.left, y: clientY - rect.top }
}

/** World-space handle positions for the node's top gradient fill, or null. */
function gradientHandles(node: DocNode, rect: Rect) {
  const fill = fillsOf(node).find((f) => f.isVisible !== false && f.type === 'gradient')
  if (!fill) return null
  const shape = fill.shape ?? 'linear'
  const center = fill.center ?? { x: 0.5, y: 0.5 }
  const cx = rect.x + center.x * rect.width
  const cy = rect.y + center.y * rect.height
  if (shape === 'linear') {
    const a = (((fill.angle ?? 180) - 90) * Math.PI) / 180
    const dx = Math.cos(a) * 0.5
    const dy = Math.sin(a) * 0.5
    return {
      shape,
      center: { x: cx, y: cy },
      start: { x: rect.x + (center.x - dx) * rect.width, y: rect.y + (center.y - dy) * rect.height },
      end: { x: rect.x + (center.x + dx) * rect.width, y: rect.y + (center.y + dy) * rect.height },
    }
  }
  if (shape === 'radial') {
    return {
      shape,
      center: { x: cx, y: cy },
      radius: { x: cx + (fill.length ?? 1) * 0.5 * rect.width, y: cy },
    }
  }
  const a = (((fill.angle ?? 0) - 90) * Math.PI) / 180
  const r = Math.min(rect.width, rect.height) * 0.35
  return {
    shape,
    center: { x: cx, y: cy },
    start: { x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r },
  }
}

export function Canvas({ phone = false }: { phone?: boolean }) {
  const rootRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<Drag | null>(null)
  const [touches] = useState(() => new CanvasTouches())
  const beforeTouchDrag = useRef<Pick<UIState, 'selection' | 'pathEdit' | 'pen'> | null>(null)
  const activeFile = useEditor(activeDocumentId)
  const dashboard = useEditor((s) => s.ui.fileBrowserVisible)
  const opacityChordRef = useRef<{ digit: number; time: number; selection: string[]; doc: Doc } | null>(null)
  const pendingMenuRef = useRef<{ x: number; y: number } | null>(null)
  const camera = useEditor((s) => s.camera)
  const doc = useEditor((s) => s.doc)
  const tool = useEditor((s) => s.ui.tool)
  const touchSpacing = useEditor(s => s.ui.touchSpacing)
  const spaceDown = useEditor((s) => s.ui.spaceDown)
  const editingId = useEditor((s) => s.ui.editingId)
  const pageId = useEditor((s) => s.ui.pageId)
  const pen = useEditor((s) => s.ui.pen)
  const pathEdit = useEditor((s) => s.ui.pathEdit)
  const selection = useEditor((s) => s.ui.selection)
  const measure = useEditor((s) => s.ui.measure)
  const commentsVisible = useEditor((s) => s.ui.commentsVisible)
  const pixelGrid = useEditor((s) => s.ui.pixelGrid)
  const guidesEnabled = useEditor((s) => s.ui.guidesEnabled)
  const hoverId = useEditor((s) => s.ui.hoverId)
  const guides = useEditor((s) => s.guides)
  const [penHover, setPenHover] = useState<{ x: number; y: number } | null>(null)
  const [commentDraft, setCommentDraft] = useState<{ x: number; y: number } | null>(null)
  const [lineDraft, setLineDraft] = useState<{ x1: number; y1: number; x2: number; y2: number } | null>(null)

  const measureOverlay =
    measure && selection.length === 1 && hoverId && hoverId !== selection[0]
      ? (() => {
          const sel = measureMap.get(selection[0]) ?? documentRect(doc, selection[0])
          const hov = measureMap.get(hoverId) ?? documentRect(doc, hoverId)
          return sel && hov ? { sel, hov } : null
        })()
      : null

  useLayoutEffect(() => {
    const root = rootRef.current
    if (!root) return
    measureDocument(root, camera)
  }, [doc, camera, pageId])

  useEffect(() => {
    const root = rootRef.current
    if (!root) return
    const initialTarget = bootLinkTarget()
    if (initialTarget.nodeId) applyLinkTarget(initialTarget)
    let initialFit: Camera | null = null
    const fitOnce = () => {
      if (initialFit) return
      if (initialTarget.pageId || initialTarget.nodeId) applyLinkTarget(initialTarget)
      else zoomToFit()
      initialFit = getState().camera
    }
    const observer = new ResizeObserver(() => {
      setViewport({
        width: root.clientWidth,
        height: root.clientHeight,
        left: 0,
        right: 0,
        top: 0,
        bottom: 0,
      })
      const state = getState()
      measureDocument(root, state.camera)
      requestAnimationFrame(fitOnce)
    })
    observer.observe(root)
    document.fonts?.ready.then(() => {
      if (!initialFit) return
      if (initialTarget.pageId || initialTarget.nodeId) {
        measureDocument(root, getState().camera)
        return
      }
      const current = getState().camera
      const untouched =
        current.x === initialFit.x && current.y === initialFit.y && current.scale === initialFit.scale
      if (!untouched) return
      initialFit = null
      measureDocument(root, current)
      fitOnce()
    })
    return () => {
      observer.disconnect()
    }
  }, [])

  useEffect(() => {
    const root = rootRef.current
    if (!root) return
    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      const state = getState()
      const prefs = state.ui.prefs
      if (event.ctrlKey || event.metaKey || prefs?.wheelZooms) {
        const dir = prefs?.invertZoom ? -1 : 1
        const factor = Math.exp(-event.deltaY * 0.01 * dir)
        let point = localPoint(root, event.clientX, event.clientY)
        // Paper "Zoom centers selection": zoom toward the selection center instead of the cursor.
        if (prefs?.zoomCentersSelection && state.ui.selection.length > 0) {
          const b = selectionBounds()
          if (b) point = { x: (b.x + b.width / 2) * state.camera.scale + state.camera.x, y: (b.y + b.height / 2) * state.camera.scale + state.camera.y }
        }
        setCamera(zoomAtPoint(state.camera, point, state.camera.scale * factor))
      } else {
        setCamera({ ...state.camera, x: state.camera.x - event.deltaX, y: state.camera.y - event.deltaY })
      }
    }
    root.addEventListener('wheel', onWheel, { passive: false })
    return () => root.removeEventListener('wheel', onWheel)
  }, [])

  useEffect(() => {
    // Hold Z temporarily. Preserve an unfinished pen path and the previous tool.
    let previous: UIState['tool'] | undefined
    const restoreZoom = () => {
      if (previous && getState().ui.tool === 'zoom') setUI({ tool: previous })
      previous = undefined
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return
      const { ui } = getState()
      if (ui.svgPanel || ui.reviewOpen || ui.videoOpen || ui.historyOpen) return
      // Modal keys must never delete, nudge or paste into the canvas underneath.
      if (document.querySelector('dialog[open], [data-menu]')) return
      if (ui.hotkeysVisible || ui.htmlImportOpen || ui.nudgeSettingsVisible || ui.mcpOpen || ui.shadersOpen) {
        if (event.key === 'Escape') {
          event.preventDefault()
          if (ui.htmlImportOpen) toggleHtmlImportModal(false)
          else if (ui.mcpOpen) toggleMcpPopover(false)
          else if (ui.shadersOpen) toggleShadersPopover(false)
          else if (ui.nudgeSettingsVisible) toggleNudgeSettings()
          else toggleHotkeys()
        }
        return
      }
      if (ui.fileBrowserVisible || document.querySelector('.hotkeys-overlay')) return
      const target = event.target
      // A keyboard activating a phone control must not also edit or pan the canvas.
      if (target instanceof Element && target.closest('.pd-sheet, .pd-canvas-head, .pd-rail') &&
        ['Tab', 'Enter', ' '].includes(event.key)) return
      if (target instanceof Element && target.closest('select') && !event.metaKey && !event.ctrlKey && !event.altKey) return
      if (target instanceof HTMLInputElement && ['range', 'checkbox', 'radio', 'color'].includes(target.type)) {
        // Native controls keep Space and arrows, but must not swallow editor history shortcuts.
        if (!event.ctrlKey && !event.metaKey && !event.altKey && (event.key === ' ' || event.key.startsWith('Arrow'))) return
      } else if (target instanceof Element && target.closest('input, textarea, [contenteditable="true"]')) {
        // Text editors own their selection and history, including rich text shortcuts.
        return
      }
      const state = getState()
      const mod = event.metaKey || event.ctrlKey
      // Option+letters produce special characters on macOS. Match the physical shortcut key.
      const key = event.altKey && /^Key[A-Z]$/.test(event.code) ? event.code.slice(3).toLowerCase()
        : event.altKey && event.code === 'Period' ? '.' : event.altKey && event.code === 'Comma' ? ',' : event.key.toLowerCase()

      if (key === 'escape' && dragRef.current) {
        event.preventDefault()
        const drag = dragRef.current
        dragRef.current = null
        if ('moved' in drag && drag.kind !== 'marquee' && drag.kind !== 'create' && drag.kind !== 'line') cancelTransaction()
        setLineDraft(null)
        setGuides({ x: [], y: [] })
        setUI({ marquee: null, dropTargetId: null })
        return
      }
      if (key === ' ') {
        event.preventDefault()
        if (!state.ui.spaceDown) setUI({ spaceDown: true })
        return
      }
      if (event.key === 'Alt') {
        setMeasure(true)
        return
      }
      if (!mod && !event.shiftKey && event.code === 'KeyZ') {
        event.preventDefault()
        if (!event.repeat && !previous) {
          previous = state.ui.tool
          setUI({ tool: 'zoom' })
        }
        return
      }
      if (mod && !event.altKey && !event.shiftKey && key === '.') {
        event.preventDefault()
        toggleUI()
        return
      }
      if (mod && !event.altKey && event.shiftKey && key === 'd') {
        event.preventDefault()
        toggleFileBrowser(true)
        return
      }
      if (mod && key === 'z') {
        event.preventDefault()
        if (event.shiftKey) redo()
        else undo()
        return
      }
      // On macOS Control is distinct from Command. Keep Ctrl+Alt+V for paste style on PC.
      if (event.ctrlKey && !event.metaKey && event.altKey && (event.code === 'KeyH' ||
        (event.code === 'KeyV' && /Mac|iPhone|iPad/.test(navigator.platform)))) {
        event.preventDefault()
        distributeSelection(event.code === 'KeyH' ? 'x' : 'y')
        return
      }
      if (mod && event.altKey && key === 'c') {
        event.preventDefault()
        copyStyles()
        return
      }
      if (mod && event.altKey && key === 'v') {
        event.preventDefault()
        pasteStyles()
        return
      }
      if (mod && event.shiftKey && (key === ',' || key === '<')) {
        event.preventDefault()
        adjustFontSize(-1)
        return
      }
      if (mod && event.shiftKey && (key === '.' || key === '>')) {
        event.preventDefault()
        adjustFontSize(1)
        return
      }
      if (mod && event.shiftKey && key === 'c') {
        event.preventDefault()
        void copySelectionAsPng()
        return
      }
      if (mod && !event.altKey && key === 'e') {
        event.preventDefault()
        void downloadSelectionPng()
        return
      }
      if (mod && event.altKey && !event.shiftKey && key === 'i') {
        event.preventDefault()
        toggleHtmlImportModal(true)
        return
      }
      if (mod && event.shiftKey && !event.altKey && (key === 'i' || key === 'k' || key === 'j')) {
        event.preventDefault()
        if (key === 'i') toggleImagePanel()
        else if (key === 'k') chooseImage()
        else openSvgPanel()
        return
      }
      if (mod && event.altKey && event.shiftKey && key === 'r') {
        event.preventDefault()
        resizeToFit()
        return
      }
      if (mod && event.altKey && event.shiftKey && key === 'f') {
        event.preventDefault()
        resizeToFill()
        return
      }
      if (mod && event.shiftKey && (key === "'" || key === '"')) {
        event.preventDefault()
        togglePixelSnap()
        return
      }
      if (mod && key === "'") {
        event.preventDefault()
        togglePixelGrid()
        return
      }
      if (!mod && !event.altKey && event.shiftKey && (key === "'" || key === '"')) {
        event.preventDefault()
        togglePixelGrid()
        return
      }
      if (mod && event.shiftKey && key === 'r') {
        event.preventDefault()
        void pasteSelection('replace')
        return
      }
      if (!mod && event.altKey && key === 'r') {
        event.preventDefault()
        void copySelectionAsReactCss()
        return
      }
      if (!mod && event.altKey && key === 't') {
        event.preventDefault()
        void copySelectionAsTailwind()
        return
      }
      if (!mod && event.altKey && key === 'j') {
        event.preventDefault()
        void copySelectionAsJsx()
        return
      }
      if (mod && event.altKey && key === 'b') {
        event.preventDefault()
        detachInstance()
        return
      }
      if (mod && !event.shiftKey && (key === 'p' || key === '/')) {
        event.preventDefault()
        toggleCommandPalette()
        return
      }
      if (mod && !event.altKey && key === 'r') {
        if (state.ui.selection.length === 1) {
          event.preventDefault()
          startRenamingNode(state.ui.selection[0])
        }
        return
      }
      if (mod && event.shiftKey && key === 'v') {
        event.preventDefault()
        void pasteSelection('over')
        return
      }
      if (mod && key === 'v') {
        // Let the native paste event supply the current clipboard, even inside a
        // host that disallows navigator.clipboard.read().
        return
      }
      if (mod && key === 'x') {
        event.preventDefault()
        void copySelection(true)
        return
      }
      if ((event.metaKey && event.ctrlKey && key === 'c') || (!mod && event.altKey && event.code === 'KeyI')) {
        event.preventDefault()
        void eyeDropPick(true)
        return
      }
      if (mod && key === 'c') {
        event.preventDefault()
        void copySelection()
        return
      }
      if (mod && event.altKey && event.shiftKey && key === 'l') {
        event.preventDefault()
        unlockAll()
        return
      }
      if (mod && event.altKey && key === 'k') {
        event.preventDefault()
        createInstance()
        return
      }
      if (mod && key === 'k') {
        event.preventDefault()
        createComponent()
        return
      }
      if (mod && key === 'd') {
        event.preventDefault()
        duplicateSelection()
        return
      }
      // Alignment & distribution (Paper: ⌥A/D/W/S edges, ⌥H/V centers, ⌥⇧H/V distribute, ⌃⌘arrows)
      if (!mod && event.altKey) {
        const code = event.code
        const shift = event.shiftKey
        const edge = code === 'KeyA' && !shift ? 'left' : code === 'KeyD' ? 'right' : code === 'KeyW' ? 'top' : code === 'KeyS' && !shift ? 'bottom' : null
        const center = code === 'KeyH' && !shift ? 'h-center' : code === 'KeyV' && !shift ? 'v-center' : code === 'KeyS' && shift ? 'h-center' : code === 'KeyW' && shift ? 'v-center' : null
        const dist = code === 'KeyH' && shift ? 'x' : code === 'KeyV' && shift ? 'y' : null
        if (edge || center) {
          event.preventDefault()
          alignSelection((edge ?? center) as AlignEdge)
          return
        }
        if (dist) {
          event.preventDefault()
          distributeSelection(dist)
          return
        }
        if (event.code === 'KeyL' && !event.shiftKey) {
          event.preventDefault()
          collapseAllLayers()
          return
        }
      }
      if (key.startsWith('arrow')) {
        event.preventDefault()
        const dx = key === 'arrowleft' ? -1 : key === 'arrowright' ? 1 : 0
        const dy = key === 'arrowup' ? -1 : key === 'arrowdown' ? 1 : 0
        const step = state.ui.nudgeAmounts[event.shiftKey ? 1 : 0]
        if (event.metaKey && event.ctrlKey) {
          const edge = dx < 0 ? 'left' : dx > 0 ? 'right' : dy < 0 ? 'top' : 'bottom'
          alignSelection(event.altKey ? (dx ? 'h-center' : 'v-center') : edge)
        } else if (!state.ui.selection.length) {
          const amount = event.shiftKey ? 200 : 40
          setCamera({ ...state.camera, x: state.camera.x - dx * amount, y: state.camera.y - dy * amount })
        } else if (mod && event.altKey && dy) {
          arrangeSelection(dy < 0 ? (event.shiftKey ? 'front' : 'forward') : (event.shiftKey ? 'back' : 'backward'))
        } else if (mod) resizeSelectionBy(dx * step, dy * step)
        else nudgeSelection(dx * step, dy * step)
        return
      }
      if (mod && event.shiftKey && key === 'g') {
        event.preventDefault()
        ungroupSelection()
        return
      }
      if (!mod && !event.altKey && event.shiftKey && key === 'x') {
        event.preventDefault()
        swapFillAndStroke()
        return
      }
      if (!mod && !event.altKey && event.shiftKey && key === 'f') {
        event.preventDefault()
        frameSelection()
        return
      }
      if (mod && event.shiftKey && key === 'l') {
        event.preventDefault()
        toggleSelectionLock()
        return
      }
      if (mod && !event.altKey && key === 'l') {
        event.preventDefault()
        copySelectionLink()
        return
      }
      if (mod && event.shiftKey && key === 'h') {
        event.preventDefault()
        toggleSelectionVisibility()
        return
      }
      if (mod && event.shiftKey && key === 'a') {
        event.preventDefault()
        selectAllSiblingsExceptSelf()
        return
      }
      if (mod && event.shiftKey && (key === '\\' || key === '|')) {
        event.preventDefault()
        toggleLeftPanel()
        return
      }
      if (mod && key === '\\') {
        event.preventDefault()
        toggleUI()
        return
      }
      if (mod && !event.shiftKey && !event.altKey && key === 'o') {
        event.preventDefault()
        toggleFileBrowser()
        return
      }
      if (mod && !event.shiftKey && !event.altKey && key === 'n') {
        event.preventDefault()
        createFile()
        return
      }
      if (!mod && !event.altKey && event.shiftKey && key === 'c') {
        event.preventDefault()
        toggleComments()
        return
      }
      // Paper ⇧G / ⇧A / ⌥⇧A / ⇧. / ⇧\
      if (!mod && event.shiftKey && !event.altKey) {
        if (key === 'g') {
          event.preventDefault()
          toggleGuides()
          return
        }
        if (key === 'h') {
          event.preventDefault()
          flipSelection('h')
          return
        }
        if (key === 'v') {
          event.preventDefault()
          flipSelection('v')
          return
        }
        if (key === 'a') {
          event.preventDefault()
          setSelectionFlex(true)
          return
        }
        if (key === '>' || key === '|') {
          event.preventDefault()
          toggleLeftPanel()
          return
        }
      }
      if (!mod && event.altKey && event.shiftKey && event.code === 'KeyA') {
        event.preventDefault()
        setSelectionFlex(false)
        return
      }
      // Paper ⌘⌥L/T/R text alignment (alignTextLeft/Center/Right; justify has no hotkey in Paper)
      if (mod && event.altKey && !event.shiftKey && (key === 'l' || key === 't' || key === 'r')) {
        event.preventDefault()
        const chosen = state.ui.selection.length === 1 && state.doc.nodes[state.ui.selection[0]]
        if (key === 'r' && (chosen ? chosen.kind !== 'text' : !state.ui.selection.some((id) => state.doc.nodes[id]?.kind === 'text'))) {
          openVideoExport()
          return
        }
        setSelectionTextAlign(key === 'l' ? 'left' : key === 't' ? 'center' : 'right')
        return
      }
      // A group is a free-positioning frame in the document model.
      if (mod && !event.shiftKey && key === 'g') {
        event.preventDefault()
        frameSelection()
        return
      }
      // Paper ⌥1 layers / ⌥C clip
      if (!mod && event.altKey && !event.shiftKey) {
        if (event.code === 'Digit1') {
          event.preventDefault()
          showLayers()
          return
        }
        if (event.code === 'KeyC') {
          event.preventDefault()
          toggleClipSelection()
          return
        }
        if (event.code === 'KeyP') {
          event.preventDefault()
          toggleAbsolutePosition()
          return
        }
      }
      if (!mod && event.altKey && !event.shiftKey && event.code === 'Digit2') {
        event.preventDefault()
        toggleTheme()
        return
      }
      if (mod && key === 'f') {
        event.preventDefault()
        showPanelSearch()
        return
      }
      if (mod && key === 'b') {
        event.preventDefault()
        toggleTextStyle('bold')
        return
      }
      if (mod && key === 'i') {
        event.preventDefault()
        toggleTextStyle('italic')
        return
      }
      if (mod && key === 'a') {
        event.preventDefault()
        selectAll()
        return
      }
      if ((key === '>' || key === '<' || key === '.' || key === ',') && (mod || event.altKey)) {
        const direction = key === '>' || key === '.' ? 1 : -1
        if (mod && event.altKey) adjustTypography('fontWeight', direction)
        else if (mod && event.shiftKey) adjustTypography('fontSize', direction)
        else if (event.altKey && event.shiftKey) adjustTypography('lineHeight', direction)
        else if (event.altKey) adjustTypography('letterSpacing', direction)
        else return
        event.preventDefault()
        return
      }
      if (key === ']' || key === '}') {
        event.preventDefault()
        arrangeSelection(mod ? 'forward' : 'front')
        return
      }
      if (key === '[' || key === '{') {
        event.preventDefault()
        arrangeSelection(mod ? 'backward' : 'back')
        return
      }
      if (!mod && event.shiftKey && event.code === 'Digit0') {
        event.preventDefault()
        zoomTo(1)
        return
      }
      if (!mod && event.shiftKey && event.code === 'Digit1') {
        event.preventDefault()
        zoomToFit()
        return
      }
      if (!mod && event.shiftKey && event.code === 'Digit2') {
        event.preventDefault()
        zoomToSelection()
        return
      }
      if (!event.altKey && (key === '=' || key === '+')) {
        event.preventDefault()
        zoomByStep(1)
        return
      }
      if (!event.altKey && key === '-') {
        event.preventDefault()
        zoomByStep(-1)
        return
      }
      if (mod && event.code === 'Digit0') {
        event.preventDefault()
        zoomTo(1)
        return
      }
      if (mod && key === 'backspace') {
        if (state.ui.selection.length > 0) {
          event.preventDefault()
          ungroupSelection()
        }
        return
      }
      if (key === 'delete' || key === 'backspace') {
        if (state.ui.pathEdit?.pointIndex != null) {
          event.preventDefault()
          deletePathPoint()
        } else if (state.ui.selection.length > 0) {
          event.preventDefault()
          deleteSelection()
        }
        return
      }
      if (event.ctrlKey && event.shiftKey && (key === '?' || key === '/')) {
        event.preventDefault()
        toggleHotkeys()
        return
      }
      if (key === 'escape') {
        if (event.ctrlKey || event.metaKey) clearSelection()
        else if (state.ui.pathEdit) setPathEdit(null)
        else if (state.ui.pen) finishPen(false)
        else if (state.ui.editingId) setEditing(null)
        else if (state.ui.tool !== 'select') setTool('select')
        else if (state.ui.selection.length > 0) selectParent()
        else clearSelection()
        return
      }
      if (key === 'enter') {
        if (state.ui.pen) {
          event.preventDefault()
          finishPen(true)
          return
        }
        if (state.ui.pathEdit) {
          event.preventDefault()
          setPathEdit(null)
          return
        }
        if (state.ui.selection.length > 0) {
          event.preventDefault()
          const selected = state.ui.selection.length === 1 ? state.doc.nodes[state.ui.selection[0]] : null
          if (event.shiftKey) selectParent()
          else if (selected && !nodeIsLocked(state.doc, selected.id) && selected.kind === 'vector') setPathEdit({ nodeId: selected.id, pointIndex: null })
          else if (selected && !nodeIsLocked(state.doc, selected.id) && selected.kind === 'text') setEditing(selected.id)
          else selectChildren()
        }
        return
      }
      if (!mod && !event.altKey && !event.shiftKey) {
        if (/^[0-9]$/.test(key) && state.ui.selection.length > 0) {
          event.preventDefault()
          // Paper two-digit opacity chords (prevOpacityDigits + timeout): quick "35" → 35%, "0" → 100%, "00" → 0%
          const now = Date.now()
          const prev = opacityChordRef.current
          if (prev && prev.selection === state.ui.selection && prev.doc === state.doc && now - prev.time < 600) {
            opacityChordRef.current = null
            setSelectionOpacity((prev.digit * 10 + Number(key)) / 100, false)
          } else {
            setSelectionOpacity(key === '0' ? 1 : Number(key) / 10)
            opacityChordRef.current = { digit: Number(key), time: now, selection: state.ui.selection, doc: getState().doc }
          }
          return
        }
        if (key === 'v') setTool('select')
        else if (key === 'k') setTool('scale')
        else if (key === 'h') setTool('hand')
        else if (key === 'f' || key === 'a') setTool('frame')
        else if (key === '.') toggleUI()
        else if (key === '0' && state.ui.selection.length === 0) zoomTo(1)
        else if (key === '1' && state.ui.selection.length === 0) zoomToFit()
        else if (key === '2' && state.ui.selection.length > 0) zoomToSelection()
        else if (key === 'r') setTool('rect')
        else if (key === 'o') setTool('ellipse')
        else if (key === 'l') setTool('line')
        else if (key === 't') setTool('text')
        else if (key === 'p') setTool('pen')
        else if (key === 'i') void eyeDropPick()
        else if (key === 'c' || key === 'y') setTool('comment')
        else if (key === 's') toggleShadersPopover()
        else if (key === 'n') cycleArtboard(1)
        else if (key === '\\') selectParent()
        else if (key === 'tab') {
          event.preventDefault()
          iterateSiblings(1)
        }
        else if (key === 'pagedown') cyclePage(1)
        else if (key === 'pageup') cyclePage(-1)
        return
      }
      if (!mod && !event.altKey && event.shiftKey) {
        if (key === 'n') cycleArtboard(-1)
        else if (key === 'tab') {
          event.preventDefault()
          iterateSiblings(-1)
        }
        return
      }
    }
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.code === 'KeyZ') restoreZoom()
      if (event.key === ' ') setUI({ spaceDown: false })
      if (event.key === 'Alt') setMeasure(false)
    }
    const onPaste = (event: ClipboardEvent) => {
      const { ui } = getState()
      if (event.defaultPrevented || ui.fileBrowserVisible || ui.editingId || ui.htmlImportOpen || ui.svgPanel || ui.reviewOpen || ui.videoOpen || ui.historyOpen) return
      if (document.querySelector('dialog[open], .hotkeys-overlay, [data-menu]')) return
      if (event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable="true"], [role="dialog"]')) return
      event.preventDefault()
      void pasteSelection('paste', event.clipboardData)
    }
    const blur = () => {
      restoreZoom()
      if (getState().ui.spaceDown || getState().ui.measure) setUI({ spaceDown: false, measure: false })
    }
    window.addEventListener('blur', blur)
    window.addEventListener('paste', onPaste)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    return () => {
      window.removeEventListener('blur', blur)
      window.removeEventListener('paste', onPaste)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
    }
  }, [])

  const handleAt = (local: { x: number; y: number }, touch = false): number | null => {
    const state = getState()
    if (state.ui.selection.length === 0) return null
    if (state.ui.selection.length === 1 && nodeIsLocked(state.doc, state.ui.selection[0])) return null
    const bounds = selectionBounds()
    if (!bounds) return null
    const scale = state.camera.scale
    const turn = state.ui.selection.length === 1 ? orientations.get(state.ui.selection[0]) : undefined
    const offset = localDelta(turn?.axes,
      local.x - (bounds.x + bounds.width / 2) * scale - state.camera.x,
      local.y - (bounds.y + bounds.height / 2) * scale - state.camera.y)
    const vw = (turn?.layout ?? bounds).width * scale
    const vh = (turn?.layout ?? bounds).height * scale
    // Enlarge the visible corners, leaving a movable center even for small layers.
    const tolerance = touch ? Math.max(6, Math.min(15, vw / 3, vh / 3)) : 6
    for (let i = 0; i < HANDLES.length; i += 1) {
      if (touch && i % 2 !== 0) continue
      const [fx, fy] = HANDLES[i]
      const px = vw * (fx - 0.5)
      const py = vh * (fy - 0.5)
      if (Math.abs(offset.x - px) <= tolerance && Math.abs(offset.y - py) <= tolerance) return i
    }
    return null
  }

  const cornerHandleAt = (local: { x: number; y: number }): number | null => {
    const state = getState()
    if (state.ui.selection.length !== 1 || state.ui.editingId) return null
    const node = state.doc.nodes[state.ui.selection[0]]
    if (!node || nodeIsLocked(state.doc, node.id) || orientations.has(node.id) || (node.kind !== 'rect' && node.kind !== 'frame')) return null
    const bounds = selectionBounds()
    if (!bounds) return null
    const view = {
      x: bounds.x * state.camera.scale + state.camera.x,
      y: bounds.y * state.camera.scale + state.camera.y,
      width: bounds.width * state.camera.scale,
      height: bounds.height * state.camera.scale,
    }
    if (view.width < 44 || view.height < 44) return null
    const pts = cornerRadiusPoints(view, node.radiusCorners ?? node.radius ?? 0, state.camera.scale)
    for (let i = 0; i < pts.length; i += 1) {
      if (Math.hypot(local.x - pts[i][0], local.y - pts[i][1]) <= 6) return i
    }
    return null
  }

  /** Paper/Figma rotate zones: hit boxes just outside the four selection corners. */
  const rotateAt = (local: { x: number; y: number }): boolean => {
    const state = getState()
    if (state.ui.selection.length !== 1 || nodeIsLocked(state.doc, state.ui.selection[0])) return false
    const bounds = selectionBounds()
    if (!bounds) return false
    const scale = state.camera.scale
    const turn = orientations.get(state.ui.selection[0])
    const offset = localDelta(turn?.axes,
      local.x - (bounds.x + bounds.width / 2) * scale - state.camera.x,
      local.y - (bounds.y + bounds.height / 2) * scale - state.camera.y)
    const box = turn?.layout ?? bounds
    return Math.abs(Math.abs(offset.x) - box.width * scale / 2 - 16) <= 10 &&
      Math.abs(Math.abs(offset.y) - box.height * scale / 2 - 16) <= 10
  }

  const beginDrag = (event: PointerEvent) => {
    const root = rootRef.current
    if (!root) return
    // Touch is captured on contact, before a single-finger gesture is recognized.
    const capture = () => {
      if (event.pointerType !== 'touch') root.setPointerCapture(event.pointerId)
    }
    const state = getState()
    const local = localPoint(root, event.clientX, event.clientY)
    const world = {
      x: (local.x - state.camera.x) / state.camera.scale,
      y: (local.y - state.camera.y) / state.camera.scale,
    }

    const wantsPan = event.button === 1 || (event.button === 2 && !!state.ui.prefs?.rightClickPan) || state.ui.tool === 'hand' || state.ui.spaceDown || state.ui.touchSpacing
    if (wantsPan) {
      capture()
      dragRef.current = {
        kind: 'pan',
        startClient: { x: event.clientX, y: event.clientY },
        startCamera: state.camera,
      }
      root.style.cursor = CURSOR_GRABBING
      return
    }

    if (state.ui.tool === 'zoom' && event.button === 0) {
      // Paper `z`: click zooms in around the point, ⌥-click zooms out.
      const step = stepZoom(state.camera.scale, event.altKey ? -1 : 1)
      zoomTo(step, local)
      return
    }
    if (state.ui.tool === 'comment' && event.button === 0) {
      // The default mousedown would immediately blur and discard the new textarea.
      event.preventDefault()
      setCommentDraft({ x: world.x, y: world.y })
      return
    }

    if (state.ui.pathEdit && event.button === 0) {
      const edit = state.ui.pathEdit
      const node = state.doc.nodes[edit.nodeId]
      const rect = node ? nodeRect(edit.nodeId) : null
      if (node?.points && rect) {
        const points = vectorPoints(node, rect)
        const tol = 7 / state.camera.scale
        for (let i = 0; i < points.length; i += 1) {
          for (const side of ['handleIn', 'handleOut'] as const) {
            const h = points[i][side]
            if (h && Math.hypot(world.x - (rect.x + h.x), world.y - (rect.y + h.y)) <= tol) {
              setPathEdit({ nodeId: edit.nodeId, pointIndex: i })
              beginTransaction()
              capture()
              dragRef.current = { kind: 'pathHandle', nodeId: edit.nodeId, index: i, side, moved: false }
              return
            }
          }
        }
        for (let i = 0; i < points.length; i += 1) {
          const p = points[i]
          if (Math.hypot(world.x - (rect.x + p.x), world.y - (rect.y + p.y)) <= tol) {
            setPathEdit({ nodeId: edit.nodeId, pointIndex: i })
            beginTransaction()
            capture()
            dragRef.current = { kind: 'pathPoint', nodeId: edit.nodeId, index: i, moved: false }
            return
          }
        }
        if (world.x >= rect.x - tol && world.x <= rect.x + rect.width + tol && world.y >= rect.y - tol && world.y <= rect.y + rect.height + tol) {
          setPathEdit({ nodeId: edit.nodeId, pointIndex: null })
          return
        }
      }
      setPathEdit(null)
    }

    if (state.ui.selection.length === 1 && event.button === 0) {
      const node = state.doc.nodes[state.ui.selection[0]]
      const rect = node ? nodeRect(node.id) : null
      const handles = node && rect ? gradientHandles(node, rect) : null
      if (handles) {
        const tol = 8 / state.camera.scale
        const entries = Object.entries(handles).filter(([k]) => k !== 'shape') as Array<['start' | 'end' | 'center' | 'radius', { x: number; y: number }]>
        let hit: (typeof entries)[number] | null = null
        let hitDist = tol
        for (const entry of entries) {
          const dist = Math.hypot(world.x - entry[1].x, world.y - entry[1].y)
          if (dist <= hitDist) { hit = entry; hitDist = dist }
        }
        if (hit) {
          beginTransaction()
          capture()
          dragRef.current = { kind: 'gradient', nodeId: node.id, part: hit[0], moved: false }
          return
        }
      }
    }

    if (state.ui.tool === 'pen' && event.button === 0) {
      const draft = state.ui.pen
      const parentId = draft ? draft.parentId : artboardAt(world)
      if (draft && draft.points.length >= 3) {
        const first = draft.points[0]
        const dist = Math.hypot(world.x - first.x, world.y - first.y)
        if (dist <= 8 / state.camera.scale) {
          setPen({ ...draft, closed: true })
          finishPen(true)
          return
        }
      }
      const point = { x: world.x, y: world.y }
      setPen(draft ? { ...draft, points: [...draft.points, point] } : { points: [point], closed: false, parentId })
      capture()
      dragRef.current = { kind: 'penCurve' }
      return
    }

    if (state.ui.tool === 'frame' || state.ui.tool === 'rect' || state.ui.tool === 'ellipse' || state.ui.tool === 'text' || state.ui.tool === 'line') {
      const parentId = state.ui.tool === 'frame' ? null : artboardAt(world)
      capture()
      if (state.ui.tool === 'line') {
        dragRef.current = { kind: 'line', startWorld: world, endWorld: world, parentId, moved: false }
        setLineDraft({ x1: world.x, y1: world.y, x2: world.x, y2: world.y })
      } else {
        dragRef.current = { kind: 'create', tool: state.ui.tool, startWorld: world, startLocal: local, parentId, moved: false }
        setMarquee({ x: world.x, y: world.y, width: 0, height: 0 })
      }
      root.style.cursor = CURSOR_CROSS
      return
    }

    if (state.ui.editingId) {
      const active = document.activeElement
      if (active instanceof HTMLElement) active.blur()
      setEditing(null)
    }

    // Radius dots and rotation cursors are hover-only. The inspector exposes
    // both on touch without placing invisible targets over the corner grips.
    const touch = event.pointerType === 'touch'
    const corner = touch || state.ui.tool === 'scale' ? null : cornerHandleAt(local)
    if (corner !== null) {
      const id = state.ui.selection[0]
      const box = nodeRect(id)
      if (box) {
        capture()
        beginTransaction()
        dragRef.current = { kind: 'radius', id, corner, box, moved: false }
        return
      }
    }
    const handle = handleAt(local, touch)
    if (!touch && handle === null && rotateAt(local)) {
      const id = state.ui.selection[0]
      const bounds = selectionBounds()
      const node = id ? state.doc.nodes[id] : null
      if (bounds && node) {
        capture()
        beginTransaction()
        dragRef.current = {
          kind: 'rotate',
          id,
          cx: (bounds.x + bounds.width / 2) * state.camera.scale + state.camera.x,
          cy: (bounds.y + bounds.height / 2) * state.camera.scale + state.camera.y,
          startAngle: (Math.atan2(local.y - ((bounds.y + bounds.height / 2) * state.camera.scale + state.camera.y), local.x - ((bounds.x + bounds.width / 2) * state.camera.scale + state.camera.x)) * 180) / Math.PI,
          startRot: node.rotation ?? 0,
          applied: node.rotation ?? 0,
          moved: false,
        }
      }
      return
    }
    if (handle !== null) {
      if (state.ui.tool === 'scale' || state.ui.selection.length > 1) {
        const origin = selectionTransform()
        if (origin) {
          capture()
          beginTransaction()
          dragRef.current = { kind: 'multiResize', handle, startLocal: local, origin, artwork: state.ui.tool === 'scale', moved: false }
        }
        return
      }
      const id = state.ui.selection[0]
      const node = state.doc.nodes[id]
      const box = nodeRect(id)
      if (node && box) {
        capture()
        beginTransaction()
        dragRef.current = {
          kind: 'resize',
          handle,
          id,
          startWorld: world,
          startLocal: local,
          startBox: layoutBox(id) ?? box,
          turn: orientations.get(id),
          startNode: { x: node.x, y: node.y, ratioLocked: !!node.ratioLocked },
          source: state.doc,
          moved: false,
        }
      }
      return
    }

    const beginMove = (picked: string, selectOnRelease?: string) => {
      const additive = event.shiftKey
      const wasSelected = state.ui.selection.includes(picked)
      if (additive && !wasSelected) toggleSelect(picked)
      else if (!additive && !wasSelected) select([picked])
      beginTransaction()
      let duplicated = false
      if (event.altKey) duplicated = duplicateSelection({ x: 0, y: 0 }, false).length > 0
      const nextState = getState()
      const ids = nextState.ui.selection.filter((id) => !nodeIsLocked(nextState.doc, id))
      const box = selectionBounds(ids)
      if (!box || ids.length === 0) {
        endTransaction(duplicated)
        return
      }
      const origins: Record<string, { x: number; y: number }> = {}
      for (const id of ids) {
        const node = nextState.doc.nodes[id]
        if (node) origins[id] = { x: node.x, y: node.y }
      }
      // Preserve the original world axes throughout a drag that can cross
      // several rotated containers before landing in an unrotated one.
      const rects: Record<string, LayerBox> = {}
      for (const id of ids) {
        const rect = nodeRect(id)
        if (!rect) continue
        const box = layerBox(id, rect)
        rects[id] = box.axes ? box : { ...box, axes: new DOMMatrixReadOnly() }
      }
      capture()
      dragRef.current = {
        kind: 'move',
        startWorld: world,
        startLocal: local,
        ids,
        origins,
        rects,
        offset: { x: 0, y: 0 },
        box,
        moved: false,
        duplicated,
        deselectOnRelease: additive && wasSelected ? picked : undefined,
        selectOnRelease,
      }
      root.style.cursor = CURSOR_MOVE
    }

    const hit = hitTest(state.doc, state.ui.pageId, world.x, world.y)
    if (hit) {
      const deep = event.metaKey || event.ctrlKey || !!state.ui.prefs?.deepSelection
      const { press, click } = selectionTarget(state.doc, hit, state.ui.selection, deep)
      beginMove(press, !event.shiftKey && press !== click ? click : undefined)
      return
    }

    for (const id of pageArtboards(state.doc, state.ui.pageId)) {
      const node = state.doc.nodes[id]
      if (node?.kind !== 'frame' || !node.visible || node.locked) continue
      const rect = measureMap.get(id)
      if (!rect) continue
      const vx = rect.x * state.camera.scale + state.camera.x
      const vy = rect.y * state.camera.scale + state.camera.y
      const vw = rect.width * state.camera.scale
      if (local.y >= vy - 20 && local.y <= vy - 2 && local.x >= vx && local.x <= vx + vw) {
        beginMove(id)
        return
      }
    }

    if (!event.shiftKey) clearSelection()
    capture()
    dragRef.current = {
      kind: 'marquee',
      startWorld: world,
      startLocal: local,
      additive: event.shiftKey,
      base: getState().ui.selection,
      moved: false,
    }
  }

  const moveDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    const root = rootRef.current
    if (!root) return
    const state = getState()
    const drag = dragRef.current
    const local = localPoint(root, event.clientX, event.clientY)
    const world = {
      x: (local.x - state.camera.x) / state.camera.scale,
      y: (local.y - state.camera.y) / state.camera.scale,
    }

    if (!drag) {
      if (state.ui.tool === 'pen') setPenHover(world)
      const drawing = state.ui.tool === 'frame' || state.ui.tool === 'rect' || state.ui.tool === 'ellipse' || state.ui.tool === 'text' || state.ui.tool === 'line'
      const hit = drawing ? null : hitTest(state.doc, state.ui.pageId, world.x, world.y)
      const deep = event.metaKey || event.ctrlKey || !!state.ui.prefs?.deepSelection
      const target = hit ? selectionTarget(state.doc, hit, state.ui.selection, deep) : null
      const hover = target ? (event.shiftKey ? target.press : target.click) : null
      if (hover !== state.ui.hoverId) setUI({ hoverId: hover })
      const handle = handleAt(local)
      root.style.cursor =
        state.ui.spaceDown || state.ui.tool === 'hand'
          ? CURSOR_GRAB
          : state.ui.tool === 'comment'
            ? CURSOR_COMMENT
            : state.ui.tool === 'zoom'
              ? CURSOR_ZOOM_IN
              : drawing
                ? CURSOR_CROSS
                : handle !== null
                  ? CURSORS[handle]
                  : rotateAt(local)
                    ? CURSOR_MOVE
                    : CURSOR_ARROW
      return
    }

    if (drag.kind === 'rotate') {
      const angle = (Math.atan2(local.y - drag.cy, local.x - drag.cx) * 180) / Math.PI
      let deg = drag.startRot + angle - drag.startAngle
      if (event.shiftKey) deg = Math.round(deg / 15) * 15
      deg = ((deg % 360) + 360) % 360
      if (deg !== drag.applied) {
        updateNode(drag.id, { rotation: deg || undefined })
        drag.applied = deg
        drag.moved = true
      }
      root.style.cursor = CURSOR_MOVE
      return
    }

    if (drag.kind === 'pan') {
      const dx = event.clientX - drag.startClient.x
      const dy = event.clientY - drag.startClient.y
      setCamera({ ...drag.startCamera, x: drag.startCamera.x + dx, y: drag.startCamera.y + dy })
      return
    }

    if (drag.kind === 'penCurve') {
      const draft = state.ui.pen
      if (draft && draft.points.length > 0) {
        const index = draft.points.length - 1
        const anchor = draft.points[index]
        const dx = world.x - anchor.x
        const dy = world.y - anchor.y
        if (Math.hypot(dx, dy) > 1 / state.camera.scale) {
          const next = draft.points.map((p, i) =>
            i === index
              ? {
                  ...p,
                  handleOut: { x: p.x + dx, y: p.y + dy },
                  handleIn: { x: p.x - dx, y: p.y - dy },
                }
              : p,
          )
          setPen({ ...draft, points: next })
        }
      }
      return
    }

    if (drag.kind === 'gradient') {
      const node = state.doc.nodes[drag.nodeId]
      const rect = node ? nodeRect(drag.nodeId) : null
      if (!node?.fills || !rect) return
      const index = node.fills.findIndex((f) => f.isVisible !== false && f.type === 'gradient')
      if (index < 0) return
      const nx = (world.x - rect.x) / Math.max(1, rect.width)
      const ny = (world.y - rect.y) / Math.max(1, rect.height)
      drag.moved = true
      mutateDoc((d) => {
        const f = d.nodes[drag.nodeId]?.fills?.[index]
        if (!f || f.type !== 'gradient') return
        delete f.raw
        const c = f.center ?? { x: 0.5, y: 0.5 }
        if (drag.part === 'center') {
          f.center = { x: Math.min(1, Math.max(0, Math.round(nx * 100) / 100)), y: Math.min(1, Math.max(0, Math.round(ny * 100) / 100)) }
          return
        }
        const shape = f.shape ?? 'linear'
        if (shape === 'radial' && drag.part === 'radius') {
          f.length = Math.min(4, Math.max(0.1, Math.round(Math.hypot(nx - c.x, ny - c.y) * 2 * 100) / 100))
          return
        }
        if (shape === 'conic' && drag.part === 'start') {
          f.angle = Math.round(((Math.atan2(ny - c.y, nx - c.x) * 180) / Math.PI + 90 + 360) % 360)
          return
        }
        if (shape === 'linear' && (drag.part === 'start' || drag.part === 'end')) {
          const dx = drag.part === 'end' ? nx - c.x : c.x - nx
          const dy = drag.part === 'end' ? ny - c.y : c.y - ny
          if (Math.hypot(dx, dy) < 0.02) return
          f.angle = Math.round(((Math.atan2(dy, dx) * 180) / Math.PI + 90 + 360) % 360)
        }
      })
      return
    }

    if (drag.kind === 'pathPoint' || drag.kind === 'pathHandle') {
      const node = state.doc.nodes[drag.nodeId]
      const rect = node ? nodeRect(drag.nodeId) : null
      const pt = node?.points?.[drag.index]
      if (!node || !rect || !pt) return
      const local = vectorTransform(node, rect).inverse().transformPoint(world)
      const lx = local.x, ly = local.y
      if (!Number.isFinite(lx) || !Number.isFinite(ly)) return
      const base = drag.kind === 'pathHandle' ? (pt[drag.side] ?? pt) : pt
      if (Math.hypot(lx - base.x, ly - base.y) <= 0.01) return
      drag.moved = true
      mutateDoc((d) => {
        const target = d.nodes[drag.nodeId]?.points?.[drag.index]
        if (!target) return
        if (drag.kind === 'pathPoint') {
          const dx = lx - target.x
          const dy = ly - target.y
          target.x = lx
          target.y = ly
          if (target.handleIn) { target.handleIn.x += dx; target.handleIn.y += dy }
          if (target.handleOut) { target.handleOut.x += dx; target.handleOut.y += dy }
        } else {
          target[drag.side] = { x: lx, y: ly }
          if (!event.altKey || !target[drag.side === 'handleIn' ? 'handleOut' : 'handleIn']) {
            target[drag.side === 'handleIn' ? 'handleOut' : 'handleIn'] = { x: 2 * target.x - lx, y: 2 * target.y - ly }
          }
        }
      })
      return
    }

    if (drag.kind === 'line') {
      let x2 = world.x
      let y2 = world.y
      if (event.shiftKey) {
        const dx = x2 - drag.startWorld.x
        const dy = y2 - drag.startWorld.y
        const ang = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4)
        const len = Math.hypot(dx, dy)
        x2 = drag.startWorld.x + Math.cos(ang) * len
        y2 = drag.startWorld.y + Math.sin(ang) * len
      }
      drag.endWorld = { x: x2, y: y2 }
      if (Math.hypot(x2 - drag.startWorld.x, y2 - drag.startWorld.y) > 2) drag.moved = true
      setLineDraft({ x1: drag.startWorld.x, y1: drag.startWorld.y, x2, y2 })
      return
    }

    if (drag.kind === 'radius') {
      const { box, corner } = drag
      const maxR = Math.floor(Math.min(box.width, box.height) / 2)
      const cx = corner === 0 || corner === 3 ? world.x - box.x : box.x + box.width - world.x
      const cy = corner === 0 || corner === 1 ? world.y - box.y : box.y + box.height - world.y
      const r = Math.min(maxR, Math.max(0, Math.round(Math.min(cx, cy))))
      drag.moved = true
      mutateDoc((d) => {
        const n = d.nodes[drag.id]
        if (!n) return
        if (event.altKey) {
          const base = n.radius ?? 0
          const corners: [number, number, number, number] = n.radiusCorners ? [...n.radiusCorners] : [base, base, base, base]
          corners[corner] = r
          n.radiusCorners = corners
        } else {
          n.radius = r
          delete n.radiusCorners
        }
      })
      return
    }

    if (drag.kind === 'multiResize') {
      const dx = (local.x - drag.startLocal.x) / state.camera.scale
      const dy = (local.y - drag.startLocal.y) / state.camera.scale
      if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) drag.moved = true
      if (!drag.moved) return
      const { x, y, width, height } = drag.origin.bounds
      const [fx, fy] = HANDLES[drag.handle]
      const centered = event.altKey
      const hx = centered ? 0.5 : 1 - fx, hy = centered ? 0.5 : 1 - fy
      const turn = drag.origin.layers.length === 1 ? drag.origin.layers[0].turn : undefined
      const w = turn?.layout.width ?? width, h = turn?.layout.height ?? height
      const pivot = projectDelta(turn?.axes, w * (hx - 0.5), h * (hy - 0.5))
      const ax = x + width / 2 + pivot.x, ay = y + height / 2 + pivot.y
      const { x: vx, y: vy } = projectDelta(turn?.axes, w * (fx - hx), h * (fy - hy))
      if (drag.artwork || event.shiftKey) {
        // Project onto the handle's axis (or diagonal) for an isotropic scale.
        const factor = Math.min(1000, Math.max(0.001, 1 + (dx * vx + dy * vy) / Math.max(1e-6, vx * vx + vy * vy)))
        transformSelection(drag.origin, factor, factor, ax, ay, drag.artwork, true)
      } else {
        transformSelection(drag.origin, vx ? Math.max(0.001, 1 + dx / vx) : 1, vy ? Math.max(0.001, 1 + dy / vy) : 1, ax, ay, false, true)
      }
      return
    }

    if (drag.kind === 'create') {
      const worldNow = {
        x: drag.startWorld.x + (local.x - drag.startLocal.x) / state.camera.scale,
        y: drag.startWorld.y + (local.y - drag.startLocal.y) / state.camera.scale,
      }
      const rect = drawRect(drag, worldNow, event.shiftKey)
      if (rect.width > 1 || rect.height > 1) drag.moved = true
      setMarquee(rect)
      return
    }

    if (drag.kind === 'move') {
      // Delta from view-space movement so a camera jump mid-drag can't fling nodes.
      let dx = (local.x - drag.startLocal.x) / state.camera.scale
      let dy = (local.y - drag.startLocal.y) / state.camera.scale
      if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) drag.moved = true
      const axis = event.shiftKey ? (Math.abs(dx) > Math.abs(dy) ? 'x' : 'y') : null
      if (axis === 'x') dy = 0
      if (axis === 'y') dx = 0
      const movingIds = new Set(drag.ids)
      drag.pointer = world
      const box: Rect = { ...drag.box, x: drag.box.x + dx, y: drag.box.y + dy }
      const snap = computeSnap(state.doc, state.ui.pageId, movingIds, box, 4 / state.camera.scale)
      dx += snap.dx
      dy += snap.dy
      if (axis === 'x') dy = 0
      if (axis === 'y') dx = 0
      drag.offset = { x: dx, y: dy }
      setGuides({ x: snap.guidesX, y: snap.guidesY })
      mutateDoc((d) => {
        const lifted = (drag.lifted ??= new Set())
        const flows = new Set<string>()
        for (const id of drag.ids) {
          const node = d.nodes[id]
          const origin = drag.origins[id]
          if (!node || !origin) continue
          const parent = node.parentId ? d.nodes[node.parentId] : null
          const inFlow = !!(parent?.layout || parent?.grid) && !node.absoluteInFlex
          // Layers in a flow follow the pointer from container to container; free layers keep dropping on release.
          if (inFlow || lifted.has(id)) {
            const left = !parent || !insideFrame(parent.id, world)
            const host = left || !inFlow ? frameAt(d, world, movingIds) : parent!.id
            if (host !== node.parentId) {
              lifted.add(id)
              const siblings = parent ? parent.children : d.pages.find((p) => p.id === state.ui.pageId)?.artboards
              if (siblings?.includes(id)) siblings.splice(siblings.indexOf(id), 1)
              const target = host ? d.nodes[host] : null
              if (target) target.children.push(id)
              else d.pages.find((p) => p.id === state.ui.pageId)?.artboards.push(id)
              node.parentId = host
              delete node.absoluteInFlex
              const rect = drag.rects[id]
              if (rect && node.sizing) {
                retainChildPins(d.nodes, node, rect)
                if (node.sizing.w === 'fill') node.width = Math.round(rect.width)
                if (node.sizing.h === 'fill') node.height = Math.round(rect.height)
                delete node.sizing
              }
              const outer = host ? layoutBox(host) : null
              const base = outer && target ? insideBorder(target, outer) : null
              if (rect) {
                const placed = inParent(rect, host)
                placePins(d.nodes, node, outer, placed)
                Object.assign(node, relativeTransform(node, placed))
                drag.origins[id] = { x: placed.x - (base?.x ?? 0), y: placed.y - (base?.y ?? 0) }
              }
            }
            const now = host ? d.nodes[host] : null
            if (now?.layout || now?.grid) {
              flows.add(now.id)
              lifted.add(id) // already placed by the pointer, so a same-sized sibling must not swallow it on release
              continue
            }
          }
          const from = drag.origins[id]
          const delta = localDelta(node.parentId ? orientations.get(node.parentId)?.axes : undefined, dx, dy)
          node.x = Math.round(from.x + delta.x)
          node.y = Math.round(from.y + delta.y)
        }
        for (const parentId of flows) {
          const parent = d.nodes[parentId]
          const moving = parent.children.filter((c) => movingIds.has(c))
          const rest = parent.children.filter((c) => !movingIds.has(c))
          const flowing = rest.filter((c) => d.nodes[c]?.visible && !d.nodes[c].absoluteInFlex)
          const index = flowIndexAt(parent, flowing.map(layoutBox), layoutPoint(parent.id, world.x, world.y))
          const at = index < flowing.length ? rest.indexOf(flowing[index]) : rest.length
          parent.children = [...rest.slice(0, at), ...moving, ...rest.slice(at)]
        }
      })
      // Paper: highlight the container that would adopt the dragged selection.
      const moving = new Set(drag.ids)
      let target: { id: string } | null = null
      for (const id of drag.ids) {
        const node = state.doc.nodes[id]
        let anc = node?.parentId ?? null
        let ancestorMoving = false
        while (anc) { if (moving.has(anc)) { ancestorMoving = true; break } anc = state.doc.nodes[anc]?.parentId ?? null }
        if (!node || (node.parentId === null && node.kind === 'frame') || ancestorMoving || drag.lifted?.has(id)) continue
        const rect = draggedBox(drag, id)
        if (rect) target = dropTargetFor(getState(), id, rect, moving)
        break
      }
      if ((target?.id ?? null) !== state.ui.dropTargetId) setUI({ dropTargetId: target?.id ?? null })
      return
    }

    if (drag.kind === 'resize') {
      const { x: dx, y: dy } = localDelta(drag.turn?.axes,
        (local.x - drag.startLocal.x) / state.camera.scale,
        (local.y - drag.startLocal.y) / state.camera.scale)
      if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) drag.moved = true
      if (!drag.moved) return
      const { width: w, height: h } = drag.startBox
      const [fx, fy] = HANDLES[drag.handle]
      const centered = event.altKey
      const sx = (fx - 0.5) * 2, sy = (fy - 0.5) * 2
      let width = w + sx * dx * (centered ? 2 : 1)
      let height = h + sy * dy * (centered ? 2 : 1)
      const locked = drag.startNode.ratioLocked || (event.shiftKey && !!sx && !!sy)
      if (locked && w > 0 && h > 0) {
        const factor = !sx ? height / h : !sy ? width / w : Math.min(width / w, height / h)
        width = w * factor
        height = h * factor
      }
      const changesWidth = locked || sx !== 0
      const changesHeight = locked || sy !== 0
      width = changesWidth ? Math.max(1, Math.round(width)) : w
      height = changesHeight ? Math.max(1, Math.round(height)) : h
      // The opposite edge stays put in layer space. Shift the centre in
      // parent space, then recover the top-left of the untransformed box.
      const dw = width - w, dh = height - h
      const delta = projectDelta(drag.turn?.own, centered ? 0 : sx * dw / 2, centered ? 0 : sy * dh / 2)
      mutateDoc((doc) => {
        const n = doc.nodes[drag.id]
        if (!n) return
        const x = drag.startNode.x + delta.x - dw / 2
        const y = drag.startNode.y + delta.y - dh / 2
        if (changesWidth || drag.turn) n.x = Math.round(x * 100) / 100
        if (changesHeight || drag.turn) n.y = Math.round(y * 100) / 100
        resizeBox(doc, n, drag.startBox, {
          width: changesWidth ? width : undefined,
          height: changesHeight ? height : undefined,
        }, drag.source)
      })
      return
    }

    if (drag.kind === 'marquee') {
      drag.moved = true
      const worldNow = {
        x: drag.startWorld.x + (local.x - drag.startLocal.x) / state.camera.scale,
        y: drag.startWorld.y + (local.y - drag.startLocal.y) / state.camera.scale,
      }
      const rect: Rect = {
        x: Math.min(drag.startWorld.x, worldNow.x),
        y: Math.min(drag.startWorld.y, worldNow.y),
        width: Math.abs(worldNow.x - drag.startWorld.x),
        height: Math.abs(worldNow.y - drag.startWorld.y),
      }
      setMarquee(rect)
      // Marquee = Figma containment: a fully-enclosed node is picked whole;
      // a partially-hit container is descended into (artboards included, so
      // dragging around an artboard picks the artboard, not its contents).
      const inside: string[] = []
      const pick = (id: string) => {
        const node = state.doc.nodes[id]
        if (!node || nodeIsLocked(state.doc, id) || !node.visible) return
        const r = measureMap.get(id)
        if (!r || r.x >= rect.x + rect.width || r.x + r.width <= rect.x || r.y >= rect.y + rect.height || r.y + r.height <= rect.y) return
        const enclosed = r.x >= rect.x && r.y >= rect.y && r.x + r.width <= rect.x + rect.width && r.y + r.height <= rect.y + rect.height
        if (!enclosed && node.children.length > 0) {
          for (const childId of node.children) pick(childId)
          return
        }
        inside.push(id)
      }
      for (const id of pageArtboards(state.doc, state.ui.pageId)) pick(id)
      const next = drag.additive ? Array.from(new Set([...drag.base, ...inside])) : inside
      select(next)
    }
  }

  /** Deepest visible, unlocked frame under the pointer, ignoring what is being dragged. */
  const frameAt = (d: Doc, point: { x: number; y: number }, moving: Set<string>): string | null => {
    const search = (ids: string[]): string | null => {
      for (const id of [...ids].reverse()) {
        const node = d.nodes[id]
        if (!node || node.kind !== 'frame' || !node.visible || node.locked || moving.has(id)) continue
        if (!insideFrame(id, point)) continue
        return search(node.children) ?? id
      }
      return null
    }
    return search(pageArtboards(d, getState().ui.pageId))
  }

  const draggedBox = (drag: Extract<Drag, { kind: 'move' }>, id: string) => {
    const rect = drag.rects[id]
    return rect && { ...rect, x: rect.x + drag.offset.x, y: rect.y + drag.offset.y }
  }

  /** Include the current parent in the depth comparison: an ordinary move
   * inside a nested frame must not lift the layer out to its artboard. */
  const dropTargetFor = (state: ReturnType<typeof getState>, id: string, rect: LayerBox, moving: Set<string>) => {
    let best: { id: string; depth: number; rect: Rect } | null = null
    const node = state.doc.nodes[id]
    for (const cand of Object.values(state.doc.nodes)) {
      if (cand.kind !== 'frame' || cand.id === id || moving.has(cand.id) || !cand.visible || cand.locked) continue
      if (!measureMap.has(cand.id)) continue
      let anc = cand.parentId
      let descendant = false
      let depth = 1
      while (anc) {
        if (anc === id) { descendant = true; break }
        depth += 1
        anc = state.doc.nodes[anc]?.parentId ?? null
      }
      if (descendant || reaches(state.doc.nodes, id, cand.id)) continue
      const cr = layoutBox(cand.id)
      if (!cr) continue
      const r = footprint(inParent(rect, cand.id))
      const inside = r.x >= cr.x - 0.001 && r.y >= cr.y - 0.001 &&
        r.x + r.width <= cr.x + cr.width + 0.001 && r.y + r.height <= cr.y + cr.height + 0.001
      if (inside && (!best || depth > best.depth || (depth === best.depth && cand.id === node?.parentId))) {
        best = { id: cand.id, depth, rect: cr }
      }
    }
    return best?.id === node?.parentId ? null : best
  }

  /** Paper/Figma drop reparenting: a moved layer fully inside another frame/artboard is reparented
   *  to the deepest such container (also handles escaping a parent frame back to its artboard). */
  const reparentOnDrop = (state: ReturnType<typeof getState>, drag: Extract<Drag, { kind: 'move' }>) => {
    const ids = drag.ids.filter(id => !drag.lifted?.has(id))
    const moving = new Set(drag.ids)
    const pointer = drag.pointer
    const skip = new Set<string>()
    for (const id of ids) {
      let cur = state.doc.nodes[id]?.parentId ?? null
      while (cur) {
        if (moving.has(cur)) { skip.add(id); break }
        cur = state.doc.nodes[cur]?.parentId ?? null
      }
    }
    for (const id of ids) {
      if (skip.has(id)) continue
      const node = state.doc.nodes[id]
      const rect = draggedBox(drag, id)
      if (!node || !rect || (node.parentId === null && node.kind === 'frame')) continue // artboards can't nest
      const target = dropTargetFor(state, id, rect, moving)
      if (!target) continue
      mutateDoc((d) => {
        const n = d.nodes[id]
        const np = d.nodes[target.id]
        if (!n || !np) return
        if (n.parentId) {
          const op = d.nodes[n.parentId]
          if (op) op.children = op.children.filter((c) => c !== id)
        } else {
          for (const p of d.pages) p.artboards = p.artboards.filter((c) => c !== id)
        }
        if ((np.layout || np.grid) && pointer) {
          const flowing = np.children.filter((c) => d.nodes[c]?.visible && !d.nodes[c].absoluteInFlex)
          const index = flowIndexAt(np, flowing.map(layoutBox), layoutPoint(np.id, pointer.x, pointer.y))
          np.children.splice(index < flowing.length ? np.children.indexOf(flowing[index]) : np.children.length, 0, id)
          rejoinFlow(n)
        } else np.children.push(id)
        n.parentId = target.id
        const inner = insideBorder(np, target.rect)
        const local = inParent(rect, target.id)
        placePins(d.nodes, n, target.rect, local)
        Object.assign(n, relativeTransform(n, local))
        n.x = Math.round((local.x - inner.x) * 100) / 100
        n.y = Math.round((local.y - inner.y) * 100) / 100
      })
    }
    if (state.ui.dropTargetId) setUI({ dropTargetId: null })
  }

  const endDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    const root = rootRef.current
    const drag = dragRef.current
    // Right-click-pan pref: a right press that didn't drag still opens the context menu on release.
    if (pendingMenuRef.current) {
      const pending = pendingMenuRef.current
      pendingMenuRef.current = null
      if (Math.abs(event.clientX - pending.x) + Math.abs(event.clientY - pending.y) < 4) openMenuAt(pending.x, pending.y)
      return
    }
    if (root?.hasPointerCapture(event.pointerId)) root.releasePointerCapture(event.pointerId)
    if (drag) {
      if (drag.kind === 'move') {
        if (drag.moved) reparentOnDrop(getState(), drag)
        if (drag.deselectOnRelease && !drag.moved && !drag.duplicated) toggleSelect(drag.deselectOnRelease)
        if (drag.selectOnRelease && !drag.moved && !drag.duplicated) select([drag.selectOnRelease])
        endTransaction(drag.moved || drag.duplicated)
      }
      if (drag.kind === 'resize' || drag.kind === 'multiResize' || drag.kind === 'radius' || drag.kind === 'rotate') endTransaction(drag.moved)
      if (drag.kind === 'pathPoint' || drag.kind === 'pathHandle') endTransaction(drag.moved)
      if (drag.kind === 'gradient') endTransaction(drag.moved)
      if (drag.kind === 'marquee') setMarquee(null)
      if (drag.kind === 'line') {
        const p1 = drag.startWorld
        const p2 = drag.moved ? drag.endWorld : { x: p1.x + 120, y: p1.y }
        createLineNode(p1, p2, drag.parentId)
        setLineDraft(null)
      }
      if (drag.kind === 'create') {
        const state = getState()
        const local = root ? localPoint(root, event.clientX, event.clientY) : { x: 0, y: 0 }
        const world = {
          x: drag.startWorld.x + (local.x - drag.startLocal.x) / state.camera.scale,
          y: drag.startWorld.y + (local.y - drag.startLocal.y) / state.camera.scale,
        }
        let rect = drawRect(drag, world, event.shiftKey)
        if (!drag.moved) {
          const width = drag.tool === 'frame' ? 390 : drag.tool === 'text' ? 220 : drag.tool === 'rect' ? 160 : 96
          const height = drag.tool === 'frame' ? 844 : drag.tool === 'text' ? 28 : 96
          const anchorLeft = drag.tool === 'frame' || (drag.tool === 'text' && event.pointerType === 'touch')
          rect = {
            x: drag.startWorld.x - (anchorLeft ? 0 : width / 2),
            y: drag.startWorld.y - (drag.tool === 'frame' ? 0 : height / 2),
            width,
            height,
          }
        }
        createDrawnNode(drag.tool, rect, drag.parentId, !drag.moved)
        setMarquee(null)
      }
    }
    dragRef.current = null
    setGuides({ x: [], y: [] })
    if (getState().ui.dropTargetId) setUI({ dropTargetId: null })
    if (root) root.style.cursor = getState().ui.spaceDown ? CURSOR_GRAB : CURSOR_ARROW
  }

  const cancelTouchDrag = (restoreSelection = true) => {
    const previous = beforeTouchDrag.current
    beforeTouchDrag.current = null
    const drag = dragRef.current
    if (!drag || !previous) return
    dragRef.current = null
    if ('moved' in drag && drag.kind !== 'marquee' && drag.kind !== 'create' && drag.kind !== 'line') {
      cancelTransaction()
    }
    setLineDraft(null)
    setGuides({ x: [], y: [] })
    setUI({ ...(restoreSelection ? previous : {}), marquee: null, dropTargetId: null })
    if (rootRef.current) rootRef.current.style.cursor = CURSOR_ARROW
  }

  useEffect(() => {
    setCommentDraft(null)
    const reset = () => {
      touches.clear()
      cancelTouchDrag()
    }
    window.addEventListener('blur', reset)
    return () => {
      window.removeEventListener('blur', reset)
      touches.clear()
      cancelTouchDrag(false)
    }
  }, [activeFile, pageId, dashboard, touches])

  const pointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 && event.button !== 1 && !(event.button === 2 && getState().ui.prefs?.rightClickPan)) return
    if ((event.target as HTMLElement).closest('[contenteditable="true"]')) return
    if (event.pointerType !== 'touch') {
      if (!touches.active) beginDrag(event.nativeEvent)
      return
    }
    if (!touches.active && dragRef.current) return
    // A synthesized mousedown after touchend would blur the new text editor.
    event.preventDefault()
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    const root = event.currentTarget
    root.setPointerCapture(event.pointerId)
    const point = localPoint(root, event.clientX, event.clientY)
    if (touches.down(event.nativeEvent, point, getState().camera)) cancelTouchDrag()
  }

  const pointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== 'touch') {
      if (!touches.active) moveDrag(event)
      return
    }
    const point = localPoint(event.currentTarget, event.clientX, event.clientY)
    const action = touches.move(event.nativeEvent, point)
    if (!action) return
    if (action.camera) return setCamera(action.camera)
    if (action.start) {
      const { ui } = getState()
      // Tapping inserts a comment or steps the zoom. Never do either mid-swipe.
      if (ui.tool === 'comment' || ui.tool === 'zoom') return
      beforeTouchDrag.current = { selection: ui.selection, pathEdit: ui.pathEdit, pen: ui.pen }
      beginDrag(action.start)
    }
    if (dragRef.current) moveDrag(event)
  }

  const pointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'touch') {
      const action = touches.up(event.pointerId, getState().camera)
      if (!action) return
      if (action.tap) beginDrag(action.tap)
      beforeTouchDrag.current = null
    } else if (touches.active) return
    const refreshHover = event.pointerType === 'mouse' && dragRef.current?.kind === 'move'
    endDrag(event)
    // The next click can target a child even if the pointer hasn't moved.
    if (refreshHover) moveDrag(event)
  }

  const pointerCancel = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== 'touch') {
      if (!touches.active && event.type === 'pointercancel') endDrag(event)
      return
    }
    if (touches.up(event.pointerId, getState().camera)) cancelTouchDrag()
  }

  const doubleClick = (event: React.MouseEvent<HTMLDivElement>) => {
    const root = rootRef.current
    if (!root) return
    const state = getState()
    const local = localPoint(root, event.clientX, event.clientY)
    const world = {
      x: (local.x - state.camera.x) / state.camera.scale,
      y: (local.y - state.camera.y) / state.camera.scale,
    }
    const hit = hitTest(state.doc, state.ui.pageId, world.x, world.y)
    // Pointer-up already advanced the selection. Don't edit through an intervening frame.
    if (hit && !state.ui.selection.includes(hit) && state.ui.pathEdit?.nodeId !== hit) return
    const hitNode = hit ? state.doc.nodes[hit] : null
    if (hitNode?.kind === 'vector') {
      if (state.ui.pathEdit?.nodeId === hitNode.id) {
        const rect = nodeRect(hitNode.id)
        if (rect && hitNode.points) {
          const localPt = { x: world.x - rect.x, y: world.y - rect.y }
          const tol = 8 / state.camera.scale
          const points = vectorPoints(hitNode, rect)
          const ptIdx = points.findIndex((pt) => Math.hypot(localPt.x - pt.x, localPt.y - pt.y) <= tol)
          if (ptIdx >= 0) {
            togglePathPointSmooth(hitNode.id, ptIdx)
          } else {
            const close = closestOnPath(points, hitNode.closed !== false, localPt)
            if (close && close.dist <= 12 / state.camera.scale) insertPathPoint(hitNode.id, close.index, close.t)
          }
        }
      } else {
        select([hitNode.id])
        setPathEdit({ nodeId: hitNode.id, pointIndex: null })
      }
      return
    }
    if (state.ui.pathEdit) setPathEdit(null)
    if (hitNode?.kind === 'text') setEditing(hitNode.id)
  }

  const openMenuAt = (clientX: number, clientY: number) => {
    const root = rootRef.current
    if (!root) return
    const state = getState()
    if (state.ui.editingId) setEditing(null)
    const local = localPoint(root, clientX, clientY)
    const world = {
      x: (local.x - state.camera.x) / state.camera.scale,
      y: (local.y - state.camera.y) / state.camera.scale,
    }
    const hit = hitTest(state.doc, state.ui.pageId, world.x, world.y)
    if (hit) {
      // Right-click acts on the current layer without drilling into it.
      const target = selectionTarget(state.doc, hit, state.ui.selection, !!state.ui.prefs?.deepSelection)
      openNodeMenu(clientX, clientY, target.press)
      return
    }
    for (const id of pageArtboards(state.doc, state.ui.pageId)) {
      const node = state.doc.nodes[id]
      if (node?.kind !== 'frame' || !node.visible || node.locked) continue
      const rect = measureMap.get(id)
      if (!rect) continue
      const vx = rect.x * state.camera.scale + state.camera.x
      const vy = rect.y * state.camera.scale + state.camera.y
      const vw = rect.width * state.camera.scale
      if (local.y >= vy - 20 && local.y <= vy - 2 && local.x >= vx && local.x <= vx + vw) {
        openNodeMenu(clientX, clientY, id)
        return
      }
    }
    openCanvasMenu(clientX, clientY)
  }

  const contextMenu = (event: React.MouseEvent<HTMLDivElement>) => {
    event.preventDefault()
    // Paper "Right click to pan": defer the menu until release-without-drag.
    if (getState().ui.prefs?.rightClickPan) {
      pendingMenuRef.current = { x: event.clientX, y: event.clientY }
      return
    }
    openMenuAt(event.clientX, event.clientY)
  }

  const activePage = doc.pages.find((pg) => pg.id === pageId)
  return (
    <div
      ref={rootRef}
      className={`canvas${tool === 'hand' || spaceDown ? ' tool-hand' : ''}${editingId ? ' is-editing' : ''}`}
      style={activePage?.background ? { background: activePage.background } : undefined}
      onPointerDown={pointerDown}
      onPointerMove={pointerMove}
      onPointerUp={pointerUp}
      onPointerCancel={pointerCancel}
      onLostPointerCapture={pointerCancel}
      onPointerLeave={() => {
        if (!dragRef.current) setUI({ hoverId: null })
      }}
      onDoubleClick={doubleClick}
      onContextMenu={contextMenu}
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes('Files')) {
          event.preventDefault()
          event.dataTransfer.dropEffect = 'copy'
        }
      }}
      onDrop={(event) => {
        const files = [...event.dataTransfer.files].filter((f) => f.type.startsWith('image/'))
        if (files.length === 0) return
        event.preventDefault()
        const state = getState()
        const local = localPoint(event.currentTarget, event.clientX, event.clientY)
        const world = {
          x: (local.x - state.camera.x) / state.camera.scale,
          y: (local.y - state.camera.y) / state.camera.scale,
        }
        for (const file of files) void importImageFileAt(file, world)
      }}
    >
      <div className="camera" style={{ transform: cameraMatrix(camera) }}>
        {pixelGrid && camera.scale >= 4 && <PixelGrid camera={camera} />}
        <ArtboardLabels phone={phone} doc={doc} pageId={pageId} scale={camera.scale} />
        <DocumentTree doc={doc} pageId={pageId} scope={currentDocId()} />
        {pen && pen.points.length > 0 && <PenOverlay draft={pen} hover={penHover} scale={camera.scale} />}
        {lineDraft && (
          <svg style={{ position: 'absolute', inset: 0, overflow: 'visible', pointerEvents: 'none' }}>
            <line x1={lineDraft.x1} y1={lineDraft.y1} x2={lineDraft.x2} y2={lineDraft.y2} stroke="#2563eb" strokeWidth={2 / camera.scale} />
          </svg>
        )}
        {pathEdit ? (
          <GeometryOverlay node={doc.nodes[pathEdit.nodeId]} scale={camera.scale} edit={pathEdit} />
        ) : selection.length === 1 && <GeometryOverlay node={doc.nodes[selection[0]]} scale={camera.scale} />}
        {(!phone || touchSpacing) && !measureOverlay && <FlexHandles />}
        {measureOverlay && <MeasureOverlay sel={measureOverlay.sel} hov={measureOverlay.hov} scale={camera.scale} />}
        {guidesEnabled && (guides.x.length > 0 || guides.y.length > 0) && <GuidesOverlay guides={guides} scale={camera.scale} />}
        {!dashboard && commentsVisible && <CommentPins key={activeFile} pageId={pageId} scale={camera.scale} />}
        {!dashboard && commentDraft && (
          <CommentDraftPin
            draft={commentDraft}
            scale={camera.scale}
            onDone={(text) => {
              if (text.trim()) addComment(commentDraft.x, commentDraft.y, text.trim())
              setCommentDraft(null)
              setTool('select')
            }}
            onCancel={() => setCommentDraft(null)}
          />
        )}
      </div>
      <Hud phone={phone} />
      <RichTextBar />
    </div>
  )
}

/** Paper/Figma artboard titles: fixed-size labels above each artboard; click selects, double-click renames. */
function ArtboardLabels({ doc, pageId, scale, phone }: { doc: Doc; pageId: string; scale: number; phone: boolean }) {
  useMeasuresVersion()
  const selection = useEditor((s) => s.ui.selection)
  const renamingId = useEditor((s) => s.ui.renamingNodeId)
  const fontSize = (phone ? 13 : 12) / scale
  return (
    <>
      {pageArtboards(doc, pageId).map((id) => {
        const node = doc.nodes[id]
        const rect = measureMap.get(id) ?? (node ? documentRect(doc, id) : null)
        if (!node || !rect || node.kind !== 'frame' || !node.visible) return null
        const size = layoutBox(id) ?? rect
        const selected = selection.includes(id)
        return (
          <div
            key={id}
            className="artboard-label"
            data-selected={selected}
            style={{
              left: rect.x,
              top: rect.y - (phone ? 27 : 20) / scale,
              fontSize,
              lineHeight: 1.5,
              maxWidth: renamingId === id ? undefined : rect.width,
              borderRadius: 3 / scale,
            }}
            onPointerDown={(event) => {
              // Let it bubble: the canvas pointerdown sees the label-strip hit and
              // begins a move drag on the artboard (Paper/Figma drag-label-to-move).
              if (event.button === 0 && event.pointerType !== 'touch') select([id])
            }}
            onDoubleClick={(event) => {
              event.stopPropagation()
              startRenamingNode(id)
            }}
          >
            {renamingId === id ? (
              <input
                className="artboard-rename"
                style={{ fontSize: 'inherit' }}
                autoFocus
                defaultValue={node.name}
                onPointerDown={(event) => event.stopPropagation()}
                onBlur={(event) => {
                  renameNode(id, event.currentTarget.value)
                  setRenamingNode(null)
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    renameNode(id, event.currentTarget.value)
                    setRenamingNode(null)
                  }
                  if (event.key === 'Escape') setRenamingNode(null)
                }}
              />
            ) : (
              phone ? `${node.name}  /  ${Math.round(size.width)} × ${Math.round(size.height)}` : node.name
            )}
          </div>
        )
      })}
    </>
  )
}

function GuidesOverlay({ guides, scale }: { guides: Guides; scale: number }) {
  const w = 1 / scale
  const span = 1e6
  return (
    <svg className="guides-overlay" style={{ position: 'absolute', inset: 0, overflow: 'visible', pointerEvents: 'none' }}>
      {guides.x.map((x, i) => (
        <line key={`x${i}`} x1={x} y1={-span / 2} x2={x} y2={span / 2} stroke="#f43f5e" strokeWidth={w} />
      ))}
      {guides.y.map((y, i) => (
        <line key={`y${i}`} x1={-span / 2} y1={y} x2={span / 2} y2={y} stroke="#f43f5e" strokeWidth={w} />
      ))}
    </svg>
  )
}

function MeasureOverlay({ sel, hov, scale }: { sel: Rect; hov: Rect; scale: number }) {
  const stroke = 1.5 / scale
  const fontSize = 11 / scale
  const color = '#f43f5e'
  const label = (x: number, y: number, text: string, key: string) => (
    <text key={key} x={x} y={y} fontSize={fontSize} fill="#fff" textAnchor="middle" dominantBaseline="central" style={{ paintOrder: 'stroke', stroke: color, strokeWidth: 3 / scale, fontWeight: 600 }}>
      {text}
    </text>
  )
  const hLine = (x1: number, x2: number, y: number, key: string) => (
    <line key={key} x1={x1} y1={y} x2={x2} y2={y} stroke={color} strokeWidth={stroke} />
  )
  const vLine = (x: number, y1: number, y2: number, key: string) => (
    <line key={key} x1={x} y1={y1} x2={x} y2={y2} stroke={color} strokeWidth={stroke} />
  )
  const out: React.ReactNode[] = []
  const midY = Math.max(sel.y, hov.y) + Math.min(sel.y + sel.height, hov.y + hov.height) > Math.max(sel.y, hov.y)
    ? (Math.max(sel.y, hov.y) + Math.min(sel.y + sel.height, hov.y + hov.height)) / 2
    : (sel.y + sel.height / 2 + hov.y + hov.height / 2) / 2
  const midX = (Math.max(sel.x, hov.x) + Math.min(sel.x + sel.width, hov.x + hov.width)) / 2

  const gapXr = hov.x - (sel.x + sel.width)
  const gapXl = sel.x - (hov.x + hov.width)
  const gapYb = hov.y - (sel.y + sel.height)
  const gapYt = sel.y - (hov.y + hov.height)

  if (gapXr > 0) {
    out.push(hLine(sel.x + sel.width, hov.x, midY, 'gxr'), label((sel.x + sel.width + hov.x) / 2, midY, `${Math.round(gapXr)}`, 'lgxr'))
  }
  if (gapXl > 0) {
    out.push(hLine(hov.x + hov.width, sel.x, midY, 'gxl'), label((sel.x + hov.x + hov.width) / 2, midY, `${Math.round(gapXl)}`, 'lgxl'))
  }
  if (gapYb > 0) {
    out.push(vLine(midX, sel.y + sel.height, hov.y, 'gyb'), label(midX, (sel.y + sel.height + hov.y) / 2, `${Math.round(gapYb)}`, 'lgyb'))
  }
  if (gapYt > 0) {
    out.push(vLine(midX, hov.y + hov.height, sel.y, 'gyt'), label(midX, (sel.y + hov.y + hov.height) / 2, `${Math.round(gapYt)}`, 'lgyt'))
  }

  const overlapX = gapXr <= 0 && gapXl <= 0
  const overlapY = gapYb <= 0 && gapYt <= 0
  if (overlapX && overlapY) {
    const dl = hov.x - sel.x
    const dr = hov.x + hov.width - (sel.x + sel.width)
    const dt = hov.y - sel.y
    const db = hov.y + hov.height - (sel.y + sel.height)
    if (Math.abs(dl) > 0.5) out.push(hLine(Math.min(sel.x, hov.x), Math.max(sel.x, hov.x), hov.y + hov.height / 2, 'dl'), label((sel.x + hov.x) / 2, hov.y + hov.height / 2, `${Math.round(Math.abs(dl))}`, 'ldl'))
    if (Math.abs(dr) > 0.5) out.push(hLine(Math.min(sel.x + sel.width, hov.x + hov.width), Math.max(sel.x + sel.width, hov.x + hov.width), sel.y + sel.height / 2, 'dr'), label((sel.x + sel.width + hov.x + hov.width) / 2, sel.y + sel.height / 2, `${Math.round(Math.abs(dr))}`, 'ldr'))
    if (Math.abs(dt) > 0.5) out.push(vLine(hov.x + hov.width / 2, Math.min(sel.y, hov.y), Math.max(sel.y, hov.y), 'dt'), label(hov.x + hov.width / 2, (sel.y + hov.y) / 2, `${Math.round(Math.abs(dt))}`, 'ldt'))
    if (Math.abs(db) > 0.5) out.push(vLine(sel.x + sel.width / 2, Math.min(sel.y + sel.height, hov.y + hov.height), Math.max(sel.y + sel.height, hov.y + hov.height), 'db'), label(sel.x + sel.width / 2, (sel.y + sel.height + hov.y + hov.height) / 2, `${Math.round(Math.abs(db))}`, 'ldb'))
  }
  return (
    <svg style={{ position: 'absolute', inset: 0, overflow: 'visible', pointerEvents: 'none', zIndex: 40 }}>
      <rect x={hov.x} y={hov.y} width={hov.width} height={hov.height} fill="none" stroke={color} strokeWidth={stroke} />
      {out}
    </svg>
  )
}

const PIN_STYLE = (x: number, y: number, scale: number): React.CSSProperties => ({
  position: 'absolute',
  left: x,
  top: y,
  transform: `translate(-50%, -100%) scale(${1 / scale})`,
  transformOrigin: 'bottom center',
  pointerEvents: 'auto',
  zIndex: 45,
})

function PixelGrid({ camera }: { camera: Camera }) {
  const viewport = useEditor((s) => s.viewport)
  const line = 1 / camera.scale
  const grid = `linear-gradient(to right, rgba(140,140,160,0.28) ${line}px, transparent ${line}px), linear-gradient(to bottom, rgba(140,140,160,0.28) ${line}px, transparent ${line}px)`
  return (
    <div
      className="pixel-grid"
      style={{
        position: 'absolute',
        left: -camera.x / camera.scale,
        top: -camera.y / camera.scale,
        width: viewport.width / camera.scale,
        height: viewport.height / camera.scale,
        backgroundImage: grid,
        backgroundSize: '1px 1px',
        pointerEvents: 'none',
        zIndex: 5,
      }}
    />
  )
}

// Place touch editors outside the transformed artboard so an edge pin or the
// soft keyboard cannot clip the field. Keep the same editor across rotations.
function CommentPopover({ children, onDone }: { children: React.ReactNode; onDone: () => void }) {
  const camera = useEditor(s => s.camera)
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const editor = ref.current
    if (!editor) return
    const place = () => {
      const anchor = editor.parentElement!.getBoundingClientRect()
      const left = document.querySelector('.tool-rail')?.getBoundingClientRect().right ?? 0
      const right = document.querySelector('.inspector')?.getBoundingClientRect().left ?? window.innerWidth
      const x = Math.max(left + 6, Math.min(anchor.left, right - editor.offsetWidth - 6))
      const y = anchor.bottom + editor.offsetHeight + 12 > window.innerHeight
        ? Math.max(46, anchor.top - editor.offsetHeight - 6) : anchor.bottom + 6
      editor.style.left = (x - anchor.left) + 'px'
      editor.style.top = (y - anchor.top - 6) + 'px'
    }
    const observer = new ResizeObserver(place)
    observer.observe(editor)
    place()
    return () => observer.disconnect()
  }, [camera])
  if (!window.matchMedia('(any-pointer: coarse)').matches) return <div ref={ref} className="comment-pop">{children}</div>
  return createPortal(
    <div className="comment-pop touch-comment">
      {children}
      <button className="icon-button" aria-label={uiText("Finish comment")} onMouseDown={(e) => e.preventDefault()} onClick={onDone}>
        <Icon name="check" size={20} />
      </button>
    </div>,
    document.body,
  )
}

function CommentPins({ pageId, scale }: { pageId: string; scale: number }) {
  const comments = useEditor((s) => s.doc.comments)?.filter((c) => c.pageId === pageId && !c.resolved) ?? []
  const [openId, setOpenId] = useState<string | null>(null)
  return (
    <>
      {comments.map((c, i) => (
        <div key={c.id} style={PIN_STYLE(c.x, c.y, scale)} onPointerDown={(e) => e.stopPropagation()}>
          <button className="comment-pin" aria-label={c.text} onClick={() => setOpenId(openId === c.id ? null : c.id)} title={c.text}>
            {i + 1}
          </button>
          {openId === c.id && (
            <CommentPopover onDone={() => {
              if (document.activeElement instanceof HTMLTextAreaElement) document.activeElement.blur()
              setOpenId(null)
            }}>
              <textarea
                autoFocus
                aria-label={uiText("Edit comment")}
                defaultValue={c.text}
                onBlur={(e) => {
                  const text = e.currentTarget.value.trim()
                  if (!text) e.currentTarget.value = c.text
                  else updateComment(c.id, { text })
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault()
                    ;(e.currentTarget as HTMLTextAreaElement).blur()
                    setOpenId(null)
                  }
                  if (e.key === 'Escape') setOpenId(null)
                }}
              />
              {!!c.replies?.length && <div className="pin-replies">{c.replies.map((r, i) => (
                <div key={i} className="comment-reply">{r.author && <strong>{r.author}</strong>}<span>{r.text}</span></div>
              ))}</div>}
              <div className="comment-actions">
                <button
                  onClick={() => {
                    updateComment(c.id, { resolved: true })
                    setOpenId(null)
                  }}
                >
                  {uiText("Resolve")}
                </button>
                <button
                  onClick={() => {
                    deleteComment(c.id)
                    setOpenId(null)
                  }}
                >
                  {uiText("Delete")}
                </button>
              </div>
            </CommentPopover>
          )}
        </div>
      ))}
    </>
  )
}

function CommentDraftPin({ draft, scale, onDone, onCancel }: { draft: { x: number; y: number }; scale: number; onDone: (text: string) => void; onCancel: () => void }) {
  const ref = useRef<HTMLTextAreaElement>(null)
  const done = () => onDone(ref.current?.value ?? '')
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        onCancel()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onCancel])
  return (
    <div style={PIN_STYLE(draft.x, draft.y, scale)} onPointerDown={(e) => e.stopPropagation()}>
      <span className="comment-pin is-draft">+</span>
      <CommentPopover onDone={() => ref.current?.blur()}>
        <textarea autoFocus ref={ref} placeholder={uiText("Add a comment…")} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); done() } }} onBlur={done} />
      </CommentPopover>
    </div>
  )
}

function GeometryOverlay({ node, scale, edit }: { node?: DocNode; scale: number; edit?: UIState['pathEdit'] }) {
  useMeasuresVersion()
  if (!node) return null
  const rect = nodeRect(node.id)
  if (!rect) return null
  if (edit && node.points) return <PathOverlay node={node} rect={rect} selected={edit.pointIndex} scale={scale} />
  const handles = gradientHandles(node, rect)
  return handles && <GradientOverlay handles={handles} scale={scale} />
}

function GradientOverlay({ handles, scale }: { handles: NonNullable<ReturnType<typeof gradientHandles>>; scale: number }) {
  const stroke = 1.5 / scale
  const dot = (p: { x: number; y: number }, key: string, filled = true) => (
    <g key={key}>
      <circle cx={p.x} cy={p.y} r={5 / scale} fill={filled ? '#fff' : '#2563eb'} stroke="#2563eb" strokeWidth={stroke} />
    </g>
  )
  const square = (p: { x: number; y: number }, key: string) => {
    const s = 5 / scale
    return <rect key={key} x={p.x - s} y={p.y - s} width={s * 2} height={s * 2} fill="#fff" stroke="#2563eb" strokeWidth={stroke} />
  }
  return (
    <svg className="gradient-overlay" style={{ position: 'absolute', inset: 0, overflow: 'visible', pointerEvents: 'none' }}>
      {handles.shape === 'linear' && (
        <>
          <line x1={handles.start!.x} y1={handles.start!.y} x2={handles.end!.x} y2={handles.end!.y} stroke="#2563eb" strokeWidth={stroke} />
          {dot(handles.start!, 'start')}
          {dot(handles.end!, 'end')}
        </>
      )}
      {handles.shape === 'radial' && (
        <>
          <circle cx={handles.center.x} cy={handles.center.y} r={Math.hypot(handles.radius!.x - handles.center.x, handles.radius!.y - handles.center.y)} fill="none" stroke="#2563eb" strokeWidth={stroke} strokeDasharray={`${3 / scale} ${3 / scale}`} />
          <line x1={handles.center.x} y1={handles.center.y} x2={handles.radius!.x} y2={handles.radius!.y} stroke="#2563eb" strokeWidth={stroke} />
          {square(handles.center, 'center')}
          {dot(handles.radius!, 'radius')}
        </>
      )}
      {handles.shape === 'conic' && (
        <>
          <line x1={handles.center.x} y1={handles.center.y} x2={handles.start!.x} y2={handles.start!.y} stroke="#2563eb" strokeWidth={stroke} />
          {square(handles.center, 'center')}
          {dot(handles.start!, 'angle')}
        </>
      )}
    </svg>
  )
}

function PathOverlay({ node, rect, selected, scale }: { node: DocNode; rect: Rect; selected: number | null; scale: number }) {
  const points = vectorPoints(node, rect)
  const stroke = 1 / scale
  const anchor = 5 / scale
  const d = vectorPathD(points, node.closed !== false)
  return (
    <svg className="pen-overlay" style={{ position: 'absolute', inset: 0, overflow: 'visible', pointerEvents: 'none' }}>
      <path d={d} fill="none" stroke="#2563eb" strokeWidth={stroke} transform={`translate(${rect.x} ${rect.y})`} />
      {points.map((p, i) => (
        <g key={i}>
          {p.handleIn && (
            <>
              <line x1={rect.x + p.x} y1={rect.y + p.y} x2={rect.x + p.handleIn.x} y2={rect.y + p.handleIn.y} stroke="#2563eb" strokeWidth={stroke} opacity={0.6} />
              <circle cx={rect.x + p.handleIn.x} cy={rect.y + p.handleIn.y} r={3 / scale} fill="#fff" stroke="#2563eb" strokeWidth={stroke} />
            </>
          )}
          {p.handleOut && (
            <>
              <line x1={rect.x + p.x} y1={rect.y + p.y} x2={rect.x + p.handleOut.x} y2={rect.y + p.handleOut.y} stroke="#2563eb" strokeWidth={stroke} opacity={0.6} />
              <circle cx={rect.x + p.handleOut.x} cy={rect.y + p.handleOut.y} r={3 / scale} fill="#fff" stroke="#2563eb" strokeWidth={stroke} />
            </>
          )}
          <rect
            x={rect.x + p.x - anchor}
            y={rect.y + p.y - anchor}
            width={anchor * 2}
            height={anchor * 2}
            fill={i === selected ? '#2563eb' : '#fff'}
            stroke="#2563eb"
            strokeWidth={stroke}
          />
        </g>
      ))}
    </svg>
  )
}

function PenOverlay({ draft, hover, scale }: { draft: PenDraft; hover: { x: number; y: number } | null; scale: number }) {
  const points = draft.points
  const d = vectorPathD(points, draft.closed)
  const last = points[points.length - 1]
  const stroke = 1 / scale
  const anchor = 5 / scale
  return (
    <svg className="pen-overlay" style={{ position: 'absolute', inset: 0, overflow: 'visible', pointerEvents: 'none' }}>
      {d && <path d={d} fill={draft.closed ? 'rgba(37,99,235,0.08)' : 'none'} stroke="#2563eb" strokeWidth={stroke} />}
      {hover && last && !draft.closed && (
        <line x1={last.x} y1={last.y} x2={hover.x} y2={hover.y} stroke="#2563eb" strokeWidth={stroke} strokeDasharray={`${3 / scale} ${3 / scale}`} />
      )}
      {points.map((p, i) => (
        <g key={i}>
          {p.handleIn && (
            <>
              <line x1={p.x} y1={p.y} x2={p.handleIn.x} y2={p.handleIn.y} stroke="#2563eb" strokeWidth={stroke} opacity={0.6} />
              <circle cx={p.handleIn.x} cy={p.handleIn.y} r={3 / scale} fill="#fff" stroke="#2563eb" strokeWidth={stroke} />
            </>
          )}
          {p.handleOut && (
            <>
              <line x1={p.x} y1={p.y} x2={p.handleOut.x} y2={p.handleOut.y} stroke="#2563eb" strokeWidth={stroke} opacity={0.6} />
              <circle cx={p.handleOut.x} cy={p.handleOut.y} r={3 / scale} fill="#fff" stroke="#2563eb" strokeWidth={stroke} />
            </>
          )}
          <rect x={p.x - anchor} y={p.y - anchor} width={anchor * 2} height={anchor * 2} fill={i === 0 ? '#2563eb' : '#fff'} stroke="#2563eb" strokeWidth={stroke} />
        </g>
      ))}
    </svg>
  )
}
