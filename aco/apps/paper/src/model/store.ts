import { ui as uiText } from '../i18n'
import { phoneLayout } from '../phone/layout'
import { useSyncExternalStore } from 'react'
import type { DesignToken, Camera, Doc, DocComment, DocNode, DocPage, Guides, Rect, SizingMode, Tool, VectorPoint } from './types'
import {
  footprint, inParent, layerBox, layoutBox, localDelta, measureMap, orientations, projectDelta, relativeTransform,
} from '../canvas/measure'
import { fitBounds, stepZoom, unionRects, zoomAtPoint, clampScale } from '../canvas/camera'
import { storeImage } from './images'
import { buildSampleDoc, uid } from './sample'
import { buildWechatDoc } from './wechat'
import { topLevelOnly } from '../canvas/hitTest'
import { copyText, parseHash } from './links'
import { blankDoc, isValidDesignTree, pageArtboards, pageOfNode } from './doc'
import { showToast } from '../ui/Toast'
import { pickFromCanvas } from './eyedropper'
import { SHADER_PRESETS } from './fills'
import { replaceImageSource, shaderForLayer } from '../../server/shared/shaderFill.mjs'
import { parseHtmlToDocNodes } from './htmlImport'
import { linkedImages } from '../../server/shared/htmlAssets.mjs'
import { renderScreenshotPngDataUrl } from './export'
import { autoMotion } from '../../server/shared/motion.mjs'
import { inspectSvg, unpackSvg } from '../../server/shared/svgDesign.mjs'
import type { SvgDesign } from '../../server/shared/svgDesign.mjs'
import { applyAutoLayout, bakeLayout, contentBox, editableLayout, insideBorder, placePins, reorderFlow, retainChildPins, setAxisSizing, wrapSiblings } from '../../server/shared/autoLayout.mjs'
import { componentRefs, reaches, remapInstances } from '../../server/shared/tree.mjs'
import { detachDependents, detachInstances, instanceNode } from '../../server/shared/instances.mjs'
import { isFlowItem, previewDocument, rebasePins, resizeBox, scaleTree } from '../../server/shared/transform.mjs'
import { tokenValue, bindToken, acceptsToken, updateBinding, removeToken, detachOverrides } from '../../server/shared/tokens.mjs'
import { dropOverridden, isMeasured, rejoinFlow } from '../../server/shared/nodeCss.mjs'
import * as remote from './remote'
import { closeTab, ensureTab } from './tabs'
import {
  clearCurrentDoc,
  createDocMeta,
  currentDocId,
  ensureBody,
  readyToOpen,
  SCRATCHPAD,
  ensureScratchpad,
  duplicateDocMeta,
  flushDoc,
  flushPendingPushes,
  isLocalStorageFull,
  latestDoc,
  listDocs,
  moveDocToFolder,
  purgeDocMeta,
  readDocRaw,
  readEditorDoc,
  refreshActiveDoc,
  renameDocMeta,
  restoreDocMeta,
  setCurrentDocId,
  startRemoteWatch,
  subscribeConnectionStatus,
  trashDocMeta,
  writeDocRaw,
} from './docs'

export { countPageNodes, pageArtboards, pageOfNode } from './doc'

export type PanelTab = 'design' | 'components' | 'theme'

export interface PenDraft {
  points: VectorPoint[]
  closed: boolean
  parentId: string | null
}

export interface PathEdit {
  nodeId: string
  pointIndex: number | null
}

export interface UIState {
  pageId: string
  selection: string[]
  hoverId: string | null
  /** Frame/artboard that would receive the dragged selection (Paper drop-target highlight). */
  dropTargetId: string | null
  editingId: string | null
  renamingNodeId: string | null
  renamingPageId: string | null
  panelTab: PanelTab
  searchOpen: boolean
  tool: Tool
  spaceDown: boolean
  marquee: Rect | null
  pen: PenDraft | null
  pathEdit: PathEdit | null
  pixelSnap: boolean
  layersEpoch: number
  measure: boolean
  uiVisible: boolean
  leftPanelVisible: boolean
  compactPanel: 'left' | 'right' | null
  touchSpacing?: 'single' | 'opposite' | 'all'
  /** Paper panelState widths — floating panels, drag-resizable. */
  leftPanelWidth: number
  rightPanelWidth: number
  commentsVisible: boolean
  hotkeysVisible: boolean
  pixelGrid: boolean
  /** Paper ⇧G: whether snapping guides render during drags. */
  guidesEnabled: boolean
  theme: 'light' | 'dark'
  nudgeAmounts: [number, number]
  nudgeSettingsVisible: boolean
  fileBrowserVisible: boolean
  shadersOpen: boolean
  /** Create-image panel. `edit` changes or fills the selected layer. */
  imagePanel: false | 'new' | 'edit'
  svgPanel: { target?: string } | null
  reviewOpen: boolean
  reviewWidth?: number
  videoOpen: boolean
  historyOpen: boolean
  commandPaletteOpen: boolean
  htmlImportOpen: boolean
  pastedHtml?: string
  mcpOpen: boolean
  /** Paper pageListIsOpen/pageListHeight — collapsible, resizable Pages section. */
  pageListOpen: boolean
  pageListHeight: number
  /** Paper user preferences (scroll-wheel zoom, invert, right-click pan, zoom-centers-selection, deep selection). */
  prefs: { wheelZooms?: boolean; invertZoom?: boolean; rightClickPan?: boolean; zoomCentersSelection?: boolean; deepSelection?: boolean }
}

export interface ViewportState {
  width: number
  height: number
  left: number
  right: number
  top: number
  bottom: number
}

export interface EditorState {
  doc: Doc
  camera: Camera
  ui: UIState
  guides: Guides
  viewport: ViewportState
}


function normalizeDoc(value: unknown): Doc | null {
  if (!value || typeof value !== 'object') return null
  const parsed = value as { pages?: DocPage[]; artboards?: string[]; nodes?: Record<string, DocNode> }
  if (Array.isArray(parsed.pages) && parsed.nodes) {
    const pages = parsed.pages.filter((page) => page && page.id && Array.isArray(page.artboards))
    if (pages.length > 0) return { ...(parsed as Doc), pages, nodes: parsed.nodes }
  }
  if (Array.isArray(parsed.artboards) && parsed.nodes) {
    return { pages: [{ id: 'page_main', name: uiText('Page {0}', 1), artboards: parsed.artboards }], nodes: parsed.nodes }
  }
  return null
}

function loadDoc(id: string): Doc | null {
  try {
    const raw = readEditorDoc(id)
    return raw ? normalizeDoc(JSON.parse(raw)) : null
  } catch {
    return null
  }
}

const bootLink = parseHash(window.location.hash)
const params = new URLSearchParams(window.location.search)
const requestedFile = bootLink.docId ?? params.get('pac_target') ?? params.get('target')
if (requestedFile === SCRATCHPAD) ensureScratchpad()
if (params.has('pac_target') || params.has('target')) {
  const url = new URL(window.location.href)
  url.searchParams.delete('pac_target')
  url.searchParams.delete('target')
  history.replaceState(null, '', url)
}
const available = requestedFile && listDocs().some((d) => d.id === requestedFile && !d.trashed)
let startOnDashboard = requestedFile ? !available : !bootLink.pageId && window.location.hash !== '#wechat'
if (available) setCurrentDocId(requestedFile)
// Demo seed: `#wechat` creates and opens the WeChat design file, then clears the
// hash so file switching/reloads don't keep bouncing back to it.
if (window.location.hash === '#wechat') {
  const existing = listDocs().find((d) => d.name === '微信' && !d.trashed)
  if (existing) setCurrentDocId(existing.id)
  else setCurrentDocId(createDocMeta('微信', buildWechatDoc()).id)
  history.replaceState(null, '', window.location.pathname + window.location.search)
}
/** Document this app instance owns — captured at boot so other tabs can't redirect saves. */
let activeDocId = currentDocId()

export function activeDocumentId() {
  return activeDocId
}

export function bootLinkTarget() {
  return bootLink
}

function initialState(): EditorState {
  // The phone library mounts the canvas behind it, without opening a file.
  let doc = activeDocId ? loadDoc(activeDocId) : blankDoc()
  if (!doc) {
    // Never overwrite an unreadable design with a demo or blank document.
    startOnDashboard = true
    ensureScratchpad()
    // After the first render, once the toast can show.
    if (available || bootLink.pageId) window.setTimeout(() => showToast(uiText("Could not open this file")), 300)
    doc = loadDoc(SCRATCHPAD)
    if (!doc && !readDocRaw(SCRATCHPAD)) {
      // Neither file could be downloaded. Wait on Dashboard, without a stray new file.
      doc = blankDoc()
      activeDocId = ''
      clearCurrentDoc()
    } else {
      if (doc) activeDocId = SCRATCHPAD
      else {
        doc = blankDoc()
        activeDocId = createDocMeta(uiText('Untitled'), doc).id
      }
      setCurrentDocId(activeDocId)
    }
  }
  const pageId = usablePage(doc, bootLink.pageId)?.id ?? ''
  return {
    doc,
    camera: { x: 0, y: 0, scale: 1 },
    ui: {
      pageId,
      selection: [],
      hoverId: null,
      dropTargetId: null,
      editingId: null,
      renamingNodeId: null,
      renamingPageId: null,
      panelTab: 'design',
      searchOpen: false,
      tool: 'select',
      spaceDown: false,
      marquee: null,
      pen: null,
      pathEdit: null,
      pixelSnap: true,
      layersEpoch: 0,
      measure: false,
      uiVisible: true,
      leftPanelVisible: true,
      compactPanel: null,
      leftPanelWidth: Number(localStorage.getItem('openpaper:panel-w')?.split(',')[0]) || 240,
      rightPanelWidth: Number(localStorage.getItem('openpaper:panel-w')?.split(',')[1]) || 280,
      commentsVisible: true,
      hotkeysVisible: false,
      fileBrowserVisible: startOnDashboard,
      shadersOpen: false,
      imagePanel: false,
      svgPanel: null,
      reviewOpen: false,
      videoOpen: false,
      historyOpen: false,
      commandPaletteOpen: false,
      htmlImportOpen: false,
      mcpOpen: false,
      pageListOpen: true,
      pageListHeight: 332,
      pixelGrid: false,
      guidesEnabled: true,
      theme: (typeof localStorage !== 'undefined' && localStorage.getItem('openpaper:theme')) === 'dark' ? 'dark' : 'light',
      nudgeAmounts: ((): [number, number] => {
        if (typeof localStorage === 'undefined') return [1, 8]
        const raw = localStorage.getItem('openpaper:nudge')
        const parsed = raw ? (JSON.parse(raw) as number[]) : null
        return Array.isArray(parsed) && parsed.length === 2 ? [parsed[0], parsed[1]] : [1, 8]
      })(),
      nudgeSettingsVisible: false,
      prefs: (() => {
        if (typeof localStorage === 'undefined') return {}
        try {
          return (JSON.parse(localStorage.getItem('openpaper:prefs') ?? '{}') ?? {}) as UIState['prefs']
        } catch {
          return {}
        }
      })(),
    },
    guides: { x: [], y: [] },
    viewport: { width: 1440, height: 900, left: 0, right: 0, top: 0, bottom: 0 },
  }
}

let state: EditorState = initialState()
const listeners = new Set<() => void>()

function emit() {
  for (const fn of listeners) fn()
}

export function getState() {
  return state
}

export function subscribe(fn: () => void) {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}

function setState(next: EditorState) {
  if (next === state) return
  if (next.ui.touchSpacing) {
    const { ui, doc } = next
    const id = ui.selection[0]
    if (ui.tool !== 'select' || ui.editingId || ui.compactPanel || ui.fileBrowserVisible ||
        ui.selection.length !== 1 || id !== state.ui.selection[0] || !(doc.nodes[id]?.layout || doc.nodes[id]?.grid) ||
        nodeIsLocked(doc, id)) {
      next = { ...next, ui: { ...ui, touchSpacing: undefined } }
    }
  }
  state = next
  emit()
}

export function useEditor<T>(selector: (s: EditorState) => T): T {
  return useSyncExternalStore(subscribe, () => selector(state))
}

// Keep the phone panels available after rotation, even in a wide phone iframe.
export const COMPACT_PANELS = phoneLayout()
  ? 'all'
  : '(max-width: 819px), (any-pointer: coarse) and (max-width: 959px)'

export function setUI(patch: Partial<UIState>) {
  if (patch.compactPanel && !window.matchMedia(COMPACT_PANELS).matches) patch = { ...patch, compactPanel: null }
  setState({ ...state, ui: { ...state.ui, ...patch } })
  if (patch.leftPanelWidth !== undefined || patch.rightPanelWidth !== undefined) {
    localStorage.setItem('openpaper:panel-w', `${state.ui.leftPanelWidth},${state.ui.rightPanelWidth}`)
  }
}

export function showPanelSearch() {
  setUI({ uiVisible: true, leftPanelVisible: true, compactPanel: 'left', searchOpen: true })
  requestAnimationFrame(() => document.querySelector<HTMLInputElement>('.left-controls input')?.focus())
}

export function setCamera(camera: Camera) {
  // Share the rendered, pixel-aligned camera with measurements, pointer math and overlays.
  setState({ ...state, camera: { ...camera, x: Math.round(camera.x), y: Math.round(camera.y) } })
}

export function setGuides(guides: Guides) {
  if (state.guides.x.join() === guides.x.join() && state.guides.y.join() === guides.y.join()) return
  setState({ ...state, guides })
}

export function setViewport(viewport: ViewportState) {
  const v = state.viewport
  if (v.width === viewport.width && v.height === viewport.height) return
  if (viewport.width <= 0 || viewport.height <= 0) return
  const dx = (viewport.width - v.width) / 2
  const dy = (viewport.height - v.height) / 2
  const shift = (c: Camera) => ({ ...c, x: c.x + dx, y: c.y + dy })
  for (const [id, saved] of pageCameras) pageCameras.set(id, shift(saved))
  const bounds = selectionBounds(pageArtboards(state.doc, state.ui.pageId))
  const previousFit = fitBounds(bounds, v, 50)
  const { x, y, scale } = state.camera
  const fitted = Math.abs(x - previousFit.x) < 1 && Math.abs(y - previousFit.y) < 1 && Math.abs(scale - previousFit.scale) < .001
  let camera = fitted ? fitBounds(bounds, viewport, 50) : shift(state.camera)
  // When shrinking the viewport, keep the selected item inside its bounds if possible.
  const selected = selectionBounds()
  if (!fitted && selected && (dx < 0 || dy < 0)) {
    const keepInView = (offset: number, start: number, size: number, available: number) => {
      const min = 32 - start * scale
      const max = available - 32 - (start + size) * scale
      return max >= min ? Math.min(max, Math.max(min, offset)) : (min + max) / 2
    }
    camera.x = keepInView(camera.x, selected.x, selected.width, viewport.width)
    camera.y = keepInView(camera.y, selected.y, selected.height, viewport.height)
  }
  setState({ ...state, viewport, camera })
}

/* ------------------------------------------------------------------ */
/* pages                                                               */
/* ------------------------------------------------------------------ */

const pageCameras = new Map<string, Camera>()

function usablePage(doc: Doc, preferred?: string | null) {
  return doc.pages.find(p => !p.divider && p.id === preferred) ?? doc.pages.find(p => !p.divider)
}

export function currentPage(editor = state): DocPage | undefined {
  return usablePage(editor.doc, editor.ui.pageId)
}

export function switchPage(pageId: string) {
  const page = state.doc.pages.find((p) => p.id === pageId)
  if (!page || page.divider || state.ui.pageId === pageId) return
  if (state.doc.pages.some(p => p.id === state.ui.pageId)) pageCameras.set(state.ui.pageId, state.camera)
  const saved = pageCameras.get(pageId)
  setState({
    ...state,
    camera: saved ?? state.camera,
    ui: {
      ...state.ui,
      pageId,
      selection: [],
      hoverId: null,
      dropTargetId: null,
      editingId: null,
      renamingNodeId: null,
      renamingPageId: null,
      marquee: null,
    },
  })
  setGuides({ x: [], y: [] })
  if (!saved) zoomToFit()
}

export function addPage() {
  const id = uid('page_')
  withHistory((doc) => {
    doc.pages.push({ id, name: uiText('Page {0}', doc.pages.length + 1), artboards: [] })
  })
  pageCameras.delete(id)
  switchPage(id)
  return id
}

export function addPageDivider(afterId?: string) {
  const id = uid('page_')
  withHistory((doc) => {
    const at = afterId ? doc.pages.findIndex((p) => p.id === afterId) + 1 : doc.pages.length
    doc.pages.splice(Math.max(0, at), 0, { id, name: '', artboards: [], divider: true })
  })
}

export function setPageIcon(id: string, icon: string) {
  withHistory((doc) => {
    const page = doc.pages.find((p) => p.id === id)
    if (page) page.icon = icon || undefined
  })
}

export function renamePage(id: string, name: string) {
  const trimmed = name.trim()
  if (!trimmed) return
  withHistory((doc) => {
    const page = doc.pages.find((p) => p.id === id)
    if (page) page.name = trimmed
  })
}

/** Clones a page with all of its artboards and comments (Paper duplicate page). */
export function duplicatePage(id: string) {
  const index = state.doc.pages.findIndex((p) => p.id === id)
  if (index < 0) return null
  const newId = uid('page_')
  withHistory((doc) => {
    const source = doc.pages[index]
    if (!source) return
    const copies = new Map<string, string>()
    const artboards = source.artboards
      .map((aid) => cloneSubtree(doc, aid, null, copies))
      .filter((aid): aid is string => !!aid)
    doc.pages.splice(index + 1, 0, {
      id: newId,
      name: uiText('{0} copy', source.name),
      artboards,
      background: source.background,
      icon: source.icon,
      thumbnailId: source.thumbnailId && copies.get(source.thumbnailId),
    })
    remapInstances(doc.nodes, copies)
    const comments = (doc.comments ?? []).filter((c) => c.pageId === id)
    if (comments.length) {
      doc.comments = [
        ...(doc.comments ?? []),
        ...comments.map((c) => ({ ...structuredClone(c), id: uid('com_'), pageId: newId })),
      ]
    }
  })
  return newId
}

/** Reorders a page up/down the page list (Paper page move). */
export function movePage(id: string, dir: -1 | 1) {
  const index = state.doc.pages.findIndex((p) => p.id === id)
  const target = index + dir
  if (index < 0 || target < 0 || target >= state.doc.pages.length) return
  withHistory((doc) => {
    const [page] = doc.pages.splice(index, 1)
    doc.pages.splice(target, 0, page)
  })
}

/** Moves a layer to a new parent/index via layers-panel drag (Paper layer reorder/nest). */
export function reparentNode(id: string, parentId: string | null, index: number) {
  const node = state.doc.nodes[id]
  if (!node || nodeIsLocked(state.doc, id)) return
  if (parentId && (state.doc.nodes[parentId]?.kind !== 'frame' || nodeIsLocked(state.doc, parentId) || reaches(state.doc.nodes, id, parentId))) return
  const painted = nodeRect(id)
  const origin = painted && inParent(layerBox(id, painted), parentId)
  const parentBox = parentId ? layoutRect(parentId) : null
  const inner = parentId && parentBox ? insideBorder(state.doc.nodes[parentId], parentBox) : { x: 0, y: 0 }
  const changed = node.parentId !== parentId
  withHistory((doc) => {
    const draft = doc.nodes[id]
    if (!draft) return
    if (draft.parentId) {
      const old = doc.nodes[draft.parentId]
      if (old) old.children = old.children.filter((c) => c !== id)
    } else {
      for (const page of doc.pages) page.artboards = page.artboards.filter((c) => c !== id)
    }
    if (parentId) {
      const parent = doc.nodes[parentId]
      if (!parent) return
      parent.children.splice(Math.max(0, Math.min(index, parent.children.length)), 0, id)
      draft.parentId = parentId
    } else {
      const page = usablePage(doc, state.ui.pageId)
      if (!page) return
      page.artboards.splice(Math.max(0, Math.min(index, page.artboards.length)), 0, id)
      draft.parentId = null
    }
    if (changed && origin) {
      delete draft.absoluteInFlex
      placePins(doc.nodes, draft, parentBox, origin)
      assignNode(draft, relativeTransform(draft, origin))
      if (isFlowItem(doc, draft)) {
        draft.css = dropOverridden(draft.css, { x: 0, y: 0 })
      } else {
        assignNode(draft, { x: origin.x - inner.x, y: origin.y - inner.y, margin: undefined })
        if (isFlowItem(state.doc, node)) {
          retainChildPins(doc.nodes, draft, origin)
          setAxisSizing(draft, 'w', 'fixed', origin.width, false)
          setAxisSizing(draft, 'h', 'fixed', origin.height, false)
        }
      }
    }
  })
}

/** Paper design tokens: named colors bound to node fills, propagating on edit. */
export function createTokenFromSelection() {
  const id = state.ui.selection[0]
  const node = id ? state.doc.nodes[id] : null
  const ink = node?.kind === 'text'
  const first = (ink ? node.textFills : node?.fills)?.[0]
  const value = first ? first.type === 'solid' && first.isVisible !== false ? first.color : undefined : ink ? node.color : node?.fill
  if (!node || !value || value === 'transparent' || nodeIsLocked(state.doc, node.id)) {
    showToast(uiText("Select a layer with a fill or text color first"))
    return null
  }
  const tokenId = uid('tok_')
  withHistory((doc) => {
    doc.tokens = doc.tokens ?? []
    const token = { id: tokenId, name: uiText('Color {0}', doc.tokens.length + 1), value, type: 'color' as const }
    doc.tokens.push(token)
    bindToken(doc.nodes[node.id], token)
  })
  showToast(uiText("Color token created"))
  return tokenId
}

/** Paper spacing token: creates a numeric token from the selected frame's gap (or 8px). */
export function createSpacingToken() {
  const id = state.ui.selection[0]
  if (!id || nodeIsLocked(state.doc, id) || !state.doc.nodes[id]?.layout) return
  const gap = state.doc.nodes[id].layout.gap
  const tokenId = uid('tok_')
  withHistory((doc) => {
    doc.tokens = doc.tokens ?? []
    doc.tokens.push({ id: tokenId, name: uiText('Spacing {0}', doc.tokens.length + 1), value: String(gap ?? 8), type: 'spacing' })
    const node = id ? doc.nodes[id] : undefined
    if (node?.layout) node.layout.gapToken = tokenId
  })
  showToast(uiText("Spacing token created"))
  return tokenId
}

export function applyTokenToSelection(tokenId: string) {
  const token = state.doc.tokens?.find(t => t.id === tokenId)
  if (!token) return
  if (token.type === 'breakpoint') {
    const width = Number.parseFloat(token.value)
    if (Number.isInteger(width) && width >= 100 && width <= 7680) previewWidth(width)
    else showToast(uiText("Use a width of 100–7680 px"))
    return
  }
  const ids = state.ui.selection.filter(id => !nodeIsLocked(state.doc, id) && acceptsToken(state.doc.nodes[id], token.type))
  if (!ids.length) {
    showToast(token.type === 'spacing' ? uiText("Select an Auto Layout container") : uiText("Select a compatible unlocked layer"))
    return
  }
  withHistory(doc => { for (const id of ids) bindToken(doc.nodes[id], token) })
  showToast(uiText("Applied \"{0}\"", token.name))
}

/** Seed an empty theme in a single undoable operation. */
export function applyStarterTheme() {
  if (state.doc.tokens?.length) return
  const tokens: Array<[NonNullable<DesignToken['type']>, string, string]> = [
    ['color', 'Background', '#FFFFFF'], ['color', 'Surface', '#F2F2F2'],
    ['color', 'Text', '#181818'], ['color', 'Accent', '#437DF5'],
    ['opacity', 'Muted', '0.6'], ['radius', 'Small', '6'], ['radius', 'Large', '16'],
    ['spacing', 'Small', '4'], ['spacing', 'Medium', '8'], ['spacing', 'Large', '16'],
    ['fontFamily', 'Body', 'Inter'], ['fontWeight', 'Medium', '500'],
    ['fontSize', 'Body', '14'], ['fontSize', 'Heading', '24'], ['lineHeight', 'Body', '1.5'],
  ]
  withHistory((doc) => {
    doc.tokens = tokens.map(([type, name, value]) => ({ id: uid('tok_'), type, name, value }))
  })
}

export const TOKEN_GROUPS: { type: NonNullable<DesignToken['type']>; label: string; def: string }[] = [
  { type: 'color', label: uiText("Color"), def: '#888888' },
  { type: 'opacity', label: uiText("Opacity"), def: '1' },
  { type: 'radius', label: uiText("Radius"), def: '8' },
  { type: 'spacing', label: uiText("Spacing"), def: '8' },
  { type: 'container', label: uiText("Container"), def: '1200' },
  { type: 'breakpoint', label: uiText("Breakpoint"), def: '768' },
  { type: 'fontFamily', label: uiText("Font family"), def: 'Inter' },
  { type: 'fontWeight', label: uiText("Font weight"), def: '400' },
  { type: 'fontSize', label: uiText("Font size"), def: '14' },
  { type: 'lineHeight', label: uiText("Line height"), def: '1.4' },
  { type: 'letterSpacing', label: uiText("Letter spacing"), def: '0' },
]

/** Creates a token of any Paper token type from the inspector/panel. */
export function createToken(type: NonNullable<DesignToken['type']>, value: string, name?: string) {
  const id = uid('tok_')
  withHistory((doc) => {
    doc.tokens = doc.tokens ?? []
    doc.tokens.push({ id, name: name?.trim() || `${type} ${doc.tokens.length + 1}`, value, type })
  })
  const label = TOKEN_GROUPS.find(group => group.type === type)?.label ?? type
  showToast(uiText("{0} token created", label))
  return id
}

export function updateToken(tokenId: string, patch: { name?: string; value?: string }) {
  const token = state.doc.tokens?.find(t => t.id === tokenId)
  if (!token) return
  try {
    if (patch.value !== undefined) patch.value = tokenValue(token.type, patch.value)
  } catch (error) {
    showToast((error as Error).message)
    return token.value
  }
  if ((patch.name?.trim() || token.name) !== token.name || (patch.value ?? token.value) !== token.value) {
    withHistory(doc => updateBinding(doc, doc.tokens!.find(t => t.id === tokenId)!, patch))
  }
  return patch.value ?? token.value
}

export function deleteToken(tokenId: string) {
  withHistory(doc => removeToken(doc, tokenId))
}

export function deletePage(id: string) {
  const index = state.doc.pages.findIndex((page) => page.id === id)
  const page = state.doc.pages[index]
  if (!page || (!page.divider && !state.doc.pages.some(p => p.id !== id && !p.divider))) return
  const wasCurrent = state.ui.pageId === id
  withHistory((doc) => {
    for (const artboardId of page.artboards) removeRecursive(doc, artboardId)
    doc.pages = doc.pages.filter((item) => item.id !== id)
    if (doc.comments) doc.comments = doc.comments.filter(c => c.pageId !== id)
  })
  pageCameras.delete(id)
  if (wasCurrent) {
    const next = state.doc.pages.slice(index).find(p => !p.divider) ?? state.doc.pages.slice(0, index).reverse().find(p => !p.divider)
    if (next) switchPage(next.id)
  }
}

export function select(ids: string[]) {
  const next = ids.filter((id) => state.doc.nodes[id])
  if (next.join() === state.ui.selection.join()) return
  const pathEdit = state.ui.pathEdit && !next.includes(state.ui.pathEdit.nodeId) ? null : state.ui.pathEdit
  setState({ ...state, ui: { ...state.ui, selection: next, editingId: null, pathEdit } })
}

export function toggleSelect(id: string) {
  const has = state.ui.selection.includes(id)
  select(has ? state.ui.selection.filter((s) => s !== id) : [...state.ui.selection, id])
}

export function clearSelection() {
  select([])
}

export function setEditing(id: string | null) {
  if (id && nodeIsLocked(state.doc, id)) return
  if (state.ui.editingId === id) return
  setState({ ...state, ui: { ...state.ui, editingId: id } })
}

export function startRenamingNode(id: string) {
  if (!state.doc.nodes[id]) return
  setUI({ renamingNodeId: id, renamingPageId: null, panelTab: 'design', leftPanelVisible: true, compactPanel: 'left' })
}

export function setRenamingNode(id: string | null) {
  if (state.ui.renamingNodeId === id) return
  setUI({ renamingNodeId: id })
}

export function startRenamingPage(id: string) {
  if (!state.doc.pages.some((page) => page.id === id)) return
  setUI({ renamingPageId: id, renamingNodeId: null, panelTab: 'design' })
}

export function setRenamingPage(id: string | null) {
  if (state.ui.renamingPageId === id) return
  setUI({ renamingPageId: id })
}

export function setTool(tool: Tool) {
  const compactPanel = (tool === 'frame' || tool === 'comment') && window.matchMedia(COMPACT_PANELS).matches ? 'right' : null
  if (state.ui.tool === tool && state.ui.compactPanel === compactPanel) return
  if (tool === 'comment' && !state.ui.commentsVisible) setUI({ commentsVisible: true })
  const pen = tool === 'pen' ? state.ui.pen : null
  setState({ ...state, ui: { ...state.ui, tool, pen, pathEdit: null, compactPanel } })
}

export function setPen(pen: PenDraft | null) {
  setState({ ...state, ui: { ...state.ui, pen } })
}

export function setPathEdit(pathEdit: PathEdit | null) {
  if (pathEdit && nodeIsLocked(state.doc, pathEdit.nodeId)) return
  setState({ ...state, ui: { ...state.ui, pathEdit } })
}

/** Commits the in-progress pen draft as a vector node (or discards it). */
export function finishPen(commit: boolean) {
  const draft = state.ui.pen
  setPen(null)
  if (!draft || draft.points.length < 2) return null
  if (!commit) return null
  const xs = draft.points.flatMap((p) => [p.x, p.handleIn?.x ?? p.x, p.handleOut?.x ?? p.x])
  const ys = draft.points.flatMap((p) => [p.y, p.handleIn?.y ?? p.y, p.handleOut?.y ?? p.y])
  const minX = Math.min(...xs)
  const minY = Math.min(...ys)
  const width = Math.max(1, Math.round(Math.max(...xs) - minX))
  const height = Math.max(1, Math.round(Math.max(...ys) - minY))
  const parentId = draft.parentId
  const parentRect = drawingArea(parentId)
  const points = draft.points.map((p) => ({
    x: Math.round((p.x - minX) * 10) / 10,
    y: Math.round((p.y - minY) * 10) / 10,
    ...(p.handleIn ? { handleIn: { x: Math.round((p.handleIn.x - minX) * 10) / 10, y: Math.round((p.handleIn.y - minY) * 10) / 10 } } : {}),
    ...(p.handleOut ? { handleOut: { x: Math.round((p.handleOut.x - minX) * 10) / 10, y: Math.round((p.handleOut.y - minY) * 10) / 10 } } : {}),
  }))
  const id = uid('vec_')
  withHistory((doc) => {
    doc.nodes[id] = {
      id,
      kind: 'vector',
      name: uiText('Vector'),
      parentId,
      children: [],
      ...drawingMode(parentId),
      x: Math.round(minX - (parentRect?.x ?? 0)),
      y: Math.round(minY - (parentRect?.y ?? 0)),
      width,
      height,
      visible: true,
      clip: false,
      fill: '#888888',
      closed: draft.closed,
      points,
    }
    if (parentId) doc.nodes[parentId]?.children.push(id)
    else doc.pages.find((page) => page.id === state.ui.pageId)?.artboards.push(id)
  })
  select([id])
  return id
}

export function setMarquee(marquee: Rect | null) {
  if (!marquee && !state.ui.marquee) return
  setState({ ...state, ui: { ...state.ui, marquee } })
}

/* ------------------------------------------------------------------ */
/* document mutation + history                                         */
/* ------------------------------------------------------------------ */

const undoStack: Doc[] = []
const redoStack: Doc[] = []
let transactionStart: Doc | null = null

function cloneDoc(doc: Doc): Doc {
  return structuredClone(doc)
}

function pushUndo(snapshot: Doc) {
  undoStack.push(snapshot)
  if (undoStack.length > 100) undoStack.shift()
  redoStack.length = 0
}

export function beginTransaction() {
  transactionStart = state.doc
}

export function cancelTransaction() {
  const initial = transactionStart
  transactionStart = null
  if (initial && initial !== state.doc) setState({ ...state, doc: initial })
}

export function endTransaction(changed: boolean) {
  const initial = transactionStart
  transactionStart = null
  if (changed && initial && initial !== state.doc) {
    pushUndo(initial)
    // History availability changes after the final pointer-move render.
    emit()
  }
}

/** Group synchronous commands without ending an outer pointer gesture. */
export function groupEdits(edit: () => void) {
  if (transactionStart) return edit()
  beginTransaction()
  try {
    edit()
  } catch (error) {
    cancelTransaction()
    throw error
  }
  endTransaction(true)
}

export function mutateDoc(fn: (doc: Doc) => void) {
  const next = cloneDoc(state.doc)
  fn(next)
  setState({ ...state, doc: next })
}

export function withHistory(fn: (doc: Doc) => void) {
  if (!transactionStart) pushUndo(state.doc)
  mutateDoc(fn)
}

export function undo() {
  const previous = undoStack.pop()
  if (!previous) return
  redoStack.push(state.doc)
  const pageId = usablePage(previous, state.ui.pageId)?.id ?? ''
  setState({
    ...state,
    doc: previous,
    ui: { ...state.ui, pageId, selection: state.ui.selection.filter((id) => previous.nodes[id]) },
  })
}

export function redo() {
  const next = redoStack.pop()
  if (!next) return
  undoStack.push(state.doc)
  const pageId = usablePage(next, state.ui.pageId)?.id ?? ''
  setState({
    ...state,
    doc: next,
    ui: { ...state.ui, pageId, selection: state.ui.selection.filter((id) => next.nodes[id]) },
  })
}

export function canUndo() {
  return undoStack.length > 0
}

export function canRedo() {
  return redoStack.length > 0
}

/** An edited field wins over the imported CSS that covered it. */
function assignNode(node: DocNode, patch: Partial<DocNode>) {
  detachOverrides(node, patch)
  if (node.css && !('css' in patch) && !isMeasured(node, patch)) node.css = dropOverridden(node.css, patch)
  if (node.kind === 'image' && patch.imageSrc) replaceImageSource(node, patch.imageSrc)
  if (patch.fills?.some((f) => f.type === 'shader')) patch = { ...patch, fills: patch.fills.map((f) => shaderForLayer(node, f)) }
  Object.assign(node, patch)
}

export function updateNode(id: string, patch: Partial<DocNode>, record = true) {
  const target = state.doc.nodes[id]
  if (!target) return
  if (nodeIsLocked(state.doc, id) && !isMeasured(target, patch) &&
    Object.keys(patch).some(key => !['locked', 'visible', 'name'].includes(key))) return
  const fn = (doc: Doc) => {
    const node = doc.nodes[id]
    if (!node) return
    if (node.parentId && ('constraintsX' in patch || 'constraintsY' in patch)) {
      rebasePins(doc, node, layoutRect(node.parentId), patch)
    }
    assignNode(node, patch)
  }
  if (record) withHistory(fn)
  else mutateDoc(fn)
}

/** Choreographs whole frames: an entrance for every layer plus a few gentle loops. */
export function animateLayers(ids: string[]) {
  const doc = cloneDoc(state.doc)
  const count = autoMotion(doc.nodes, ids, { fillMissing: true })
  if (count) {
    pushUndo(state.doc)
    setState({ ...state, doc })
  }
  return count
}

export function updateNodes(ids: string[], patcher: (node: DocNode, index: number) => Partial<DocNode>, record = false) {
  const fn = (doc: Doc) => {
    ids.forEach((id, index) => {
      const node = doc.nodes[id]
      if (node) assignNode(node, patcher(node, index))
    })
  }
  if (record) withHistory(fn)
  else mutateDoc(fn)
}

/** Removes the selected path anchor; deletes the node when fewer than 2 points remain. */
export function deletePathPoint() {
  const edit = state.ui.pathEdit
  const node = edit ? state.doc.nodes[edit.nodeId] : null
  if (!edit || !node?.points || edit.pointIndex === null || nodeIsLocked(state.doc, node.id)) return false
  if (node.points.length <= 2) {
    select([])
    withHistory((doc) => removeRecursive(doc, node.id))
    setPathEdit(null)
    return true
  }
  const index = edit.pointIndex
  updateNode(node.id, { points: node.points.filter((_, i) => i !== index) })
  setPathEdit({ nodeId: node.id, pointIndex: null })
  return true
}

const lerpPoint = (a: { x: number; y: number }, b: { x: number; y: number }, t: number) => ({
  x: a.x + (b.x - a.x) * t,
  y: a.y + (b.y - a.y) * t,
})

/** Inserts an anchor on segment `index` (between points[index] and the next) at parameter t. */
export function insertPathPoint(nodeId: string, index: number, t: number) {
  const node = state.doc.nodes[nodeId]
  const points = node?.points
  if (!node || !points || nodeIsLocked(state.doc, nodeId)) return
  const wraps = index + 1 === points.length
  const a = points[index]
  const b = points[(index + 1) % points.length]
  const round = (v: number) => Math.round(v * 100) / 100
  const rp = (p: { x: number; y: number }) => ({ x: round(p.x), y: round(p.y) })
  const curved = !!a.handleOut || !!b.handleIn
  const insert = [...points]
  let pointIndex: number
  if (!curved) {
    pointIndex = index + 1
    insert.splice(index + 1, 0, rp(lerpPoint(a, b, t)))
  } else {
    // de Casteljau split of the cubic segment at t
    const c1 = a.handleOut ?? a
    const c2 = b.handleIn ?? b
    const p1 = lerpPoint(a, c1, t)
    const p2 = lerpPoint(c1, c2, t)
    const p3 = lerpPoint(c2, b, t)
    const p12 = lerpPoint(p1, p2, t)
    const p23 = lerpPoint(p2, p3, t)
    const m = lerpPoint(p12, p23, t)
    if (wraps) {
      pointIndex = insert.length
      insert[index] = { ...a, handleOut: rp(p1) }
      insert.push({ ...rp(m), handleIn: rp(p12), handleOut: rp(p23) })
      insert[0] = { ...b, handleIn: rp(p3) }
    } else {
      pointIndex = index + 1
      insert.splice(index, 2,
        { ...a, handleOut: rp(p1) },
        { ...rp(m), handleIn: rp(p12), handleOut: rp(p23) },
        { ...b, handleIn: rp(p3) },
      )
    }
  }
  updateNode(nodeId, { points: insert })
  setPathEdit({ nodeId, pointIndex })
}

export function selectionTransform() {
  const source = state.doc
  const layers = topLevelOnly(source, state.ui.selection).flatMap((id) => {
    const rect = nodeRect(id)
    const parent = source.nodes[id]?.parentId
    return rect && !nodeIsLocked(source, id)
      ? [{ id, rect, turn: orientations.get(id), parentAxes: parent ? orientations.get(parent)?.axes : undefined }]
      : []
  })
  return layers.length ? { source, layers, bounds: unionRects(layers.map(({ rect }) => rect))! } : null
}

type SelectionTransform = NonNullable<ReturnType<typeof selectionTransform>>

/** Use original world-space bounds to compute deltas, then apply them in each layer's parent. */
export function transformSelection(start: SelectionTransform, sx: number, sy: number, ax: number, ay: number, artwork: boolean, drag = false) {
  if (!Number.isFinite(sx) || !Number.isFinite(sy) || sx <= 0 || sy <= 0 || (artwork && sx > 1000)) return
  const { source, layers } = start
  const commit = drag ? mutateDoc : withHistory
  commit((doc) => {
    for (const { id, rect: painted, turn, parentAxes } of layers) {
      const rect = turn?.layout ?? painted
      const o = source.nodes[id]
      const node = artwork ? scaleTree(doc, id, sx, source) : doc.nodes[id]
      const flow = isFlowItem(source, o)
      if (!flow) {
        const cx = painted.x + painted.width / 2, cy = painted.y + painted.height / 2
        const delta = localDelta(parentAxes, (cx - ax) * (sx - 1), (cy - ay) * (sy - 1))
        node.x = Math.round((o.x + delta.x - rect.width * (sx - 1) / 2) * 100) / 100
        node.y = Math.round((o.y + delta.y - rect.height * (sy - 1) / 2) * 100) / 100
        if (node.x !== o.x) node.css = dropOverridden(node.css, { x: node.x })
        if (node.y !== o.y) node.css = dropOverridden(node.css, { y: node.y })
      }
      if (artwork) {
        // A selected fill layer scales from its painted size. Descendants retain their layout rules.
        if (sx !== 1 && flow) {
          if (o.sizing?.w === 'fill') setAxisSizing(node, 'w', 'fixed', rect.width * sx, true)
          if (o.sizing?.h === 'fill') setAxisSizing(node, 'h', 'fixed', rect.height * sy, true)
        }
      } else {
        resizeBox(doc, node, rect, {
          width: sx !== 1 || (drag && node.width !== o.width) ? rect.width * sx : undefined,
          height: sy !== 1 || (drag && node.height !== o.height) ? rect.height * sy : undefined,
        }, source)
      }
    }
  })
}

export function scaleSelection(sx: number, sy: number, artwork = false) {
  const start = selectionTransform()
  if (start) transformSelection(start, sx, sy, start.bounds.x, start.bounds.y, artwork)
}

export function resizeSelectionBy(dx: number, dy: number) {
  const start = selectionTransform()
  if (!start) return
  withHistory((doc) => {
    for (const { id, rect: painted, turn } of start.layers) {
      const rect = turn?.layout ?? painted
      const node = doc.nodes[id]
      const next: Partial<Rect> = {}
      if (dx) next.width = Math.max(1, rect.width + dx)
      if (dy) next.height = Math.max(1, rect.height + dy)
      if (node.ratioLocked && rect.width && rect.height) {
        const factor = next.width ? next.width / rect.width : next.height! / rect.height
        next.width = rect.width * factor
        next.height = rect.height * factor
      }
      resizeBox(doc, node, rect, next)
    }
  })
}

export function moveNodes(ids: string[], dx: number, dy: number, record = false) {
  const snap = state.ui.pixelSnap
  const fn = (doc: Doc) => {
    for (const id of ids) {
      const node = doc.nodes[id]
      if (!node || nodeIsLocked(doc, id)) continue
      const axes = node.parentId ? orientations.get(node.parentId)?.axes : undefined
      const delta = localDelta(axes, dx, dy)
      const nx = node.x + delta.x
      const ny = node.y + delta.y
      node.x = snap && !axes ? Math.round(nx) : nx
      node.y = snap && !axes ? Math.round(ny) : ny
    }
  }
  if (record) withHistory(fn)
  else mutateDoc(fn)
}

/** Applies a mesh-style shader preset to the selected nodes (Paper `s` menu). */
export function applyShaderPreset(index: number) {
  const preset = SHADER_PRESETS[index]
  if (!preset) return
  const ids = state.ui.selection.filter((id) => !nodeIsLocked(state.doc, id) && state.doc.nodes[id] && state.doc.nodes[id].kind !== 'text')
  if (ids.length === 0) {
    let parentId = currentArtboardId()
    if (!parentId) parentId = addArtboard(1200, 800, 'Shaders')
    const parent = parentId ? state.doc.nodes[parentId] : null
    if (!parentId || !parent) return
    const id = uid('shd_')
    const area = drawingArea(parentId) ?? parent
    const width = Math.min(420, Math.max(1, area.width - 32))
    const height = Math.min(300, Math.max(1, area.height - 32))
    withHistory((doc) => {
      doc.nodes[id] = {
        id,
        kind: 'frame',
        name: uiText(preset.name),
        parentId,
        children: [],
        ...drawingMode(parentId),
        x: Math.round((area.width - width) / 2),
        y: Math.round((area.height - height) / 2),
        width, height,
        radius: 16,
        visible: true,
        clip: true,
        fills: [
          ...preset.fills.map((f) => structuredClone(f)),
          ...(preset.base ? [{ type: 'solid' as const, color: preset.base, isVisible: true }] : []),
        ],
      }
      doc.nodes[parentId]?.children.push(id)
    })
    select([id])
    showToast(uiText("Created \"{0}\" shader", uiText(preset.name)))
    return
  }
  withHistory((doc) => {
    for (const id of ids) {
      const node = doc.nodes[id]
      if (!node) continue
      node.fills = [
        ...preset.fills.map((f) => shaderForLayer(node, structuredClone(f))),
        ...(preset.base ? [{ type: 'solid' as const, color: preset.base, isVisible: true }] : []),
      ]
      node.fill = undefined
      node.fillToken = undefined
    }
  })
  showToast(uiText("Applied \"{0}\" shader", uiText(preset.name)))
}

/** Drops a comment pin at a world position on the current page (Paper `c`/`y` tool). */
export function addComment(x: number, y: number, text: string) {
  const id = uid('cmt_')
  withHistory((doc) => {
    doc.comments = [
      ...(doc.comments ?? []),
      { id, pageId: state.ui.pageId, x: Math.round(x), y: Math.round(y), text, createdAt: Date.now() },
    ]
  })
  return id
}

export function updateComment(id: string, patch: Partial<DocComment>) {
  const current = state.doc.comments?.find(c => c.id === id)
  if (!current || (patch.text !== undefined && (!patch.text.trim() || patch.text === current.text))) return
  withHistory((doc) => {
    const c = doc.comments?.find((item) => item.id === id)
    if (c) Object.assign(c, patch)
  })
}

export function replyToComment(id: string, text: string) {
  withHistory((doc) => {
    const c = doc.comments?.find((item) => item.id === id)
    if (c) c.replies = [...(c.replies ?? []), { text, createdAt: Date.now() }]
  })
}

export function focusComment(x: number, y: number) {
  // center the pin in the viewport at a readable zoom
  const scale = Math.max(state.camera.scale, 1)
  const center = viewportCenter()
  setCamera({ x: center.x - x * scale, y: center.y - y * scale, scale })
}

export function deleteComment(id: string) {
  withHistory((doc) => {
    doc.comments = (doc.comments ?? []).filter((item) => item.id !== id)
  })
}

/** Toggles pixel-perfect rounding for move/resize (Paper: ⌘⇧'). */
export function togglePixelSnap() {
  setUI({ pixelSnap: !state.ui.pixelSnap })
  showToast(state.ui.pixelSnap ? uiText("Pixel snapping on") : uiText("Pixel snapping off"))
}

/** Sets measure mode while ⌥ is held (Paper: Alt → measure distances). */
export function setMeasure(on: boolean) {
  if (state.ui.measure !== on) setUI({ measure: on })
}

export function collapseAllLayers() {
  setUI({ layersEpoch: state.ui.layersEpoch + 1 })
}

export async function sampleScreenColor(screen = false): Promise<string | undefined> {
  const owner = activeDocId
  const { doc, ui: { pageId } } = state
  const EyeDropperCtor = (window as unknown as { EyeDropper?: new () => { open: () => Promise<{ sRGBHex: string }> } }).EyeDropper
  let color: string | undefined
  if (screen && EyeDropperCtor) {
    try {
      color = (await new EyeDropperCtor().open()).sRGBHex
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return
      color = await pickFromCanvas(doc)
    }
  } else color = await pickFromCanvas(doc)
  if (owner === activeDocId && doc === state.doc && pageId === state.ui.pageId) return color
}

export async function eyeDropPick(screen = false) {
  const ids = state.ui.selection.filter((id) => state.doc.nodes[id] && !nodeIsLocked(state.doc, id))
  if (ids.length === 0) {
    showToast(uiText("Select an unlocked layer first"))
    return
  }
  const color = await sampleScreenColor(screen)
  if (!color) return
  let changed = false
  withHistory((doc) => {
    for (const id of ids) {
      const node = doc.nodes[id]
      if (!node || nodeIsLocked(doc, id)) continue
      const text = node.kind === 'text'
      const fill = (text ? node.textFills : node.fills)?.find(f => f.isVisible !== false)
      if (fill?.type === 'gradient' && fill.stops?.length) fill.stops[0].color = color
      else if (fill?.type === 'shader' && fill.shaderColors?.length) fill.shaderColors[0] = color
      else if (fill?.type === 'solid' || fill?.type === 'pattern') fill.color = color
      else if (fill || node.kind === 'image') continue
      else if (text) node.color = color
      else node.fill = color
      if (text) delete node.colorToken
      else delete node.fillToken
      changed = true
    }
  })
  showToast(changed ? uiText("Picked") + " " + color : uiText("Select a layer with a color fill"))
}

/** Paper ⇧X: swaps the primary fill paint with the stroke paint on each selected node. */
export function swapFillAndStroke() {
  const ids = state.ui.selection.filter((id) => !nodeIsLocked(state.doc, id) && state.doc.nodes[id])
  if (ids.length === 0) return
  withHistory((doc) => {
    for (const id of ids) {
      const node = doc.nodes[id]
      if (!node) continue
      const strokePaint = node.stroke
      if (node.fills && node.fills.length > 0) {
        const idx = node.fills.findIndex((f) => f.isVisible && f.type === 'solid')
        const top = node.fills[idx >= 0 ? idx : 0]
        const paint = top?.type === 'solid' ? top.color : undefined
        if (top && top.type === 'solid') top.color = strokePaint ?? '#000000'
        node.stroke = paint
      } else {
        const original = node.fill
        node.fill = strokePaint
        node.stroke = original
      }
      if (node.stroke !== undefined && (node.strokeWidth ?? 0) === 0) node.strokeWidth = 1
    }
  })
}

/** Digit keys set selection opacity (Paper: 0–9 → 100%–90%). */
export function setSelectionOpacity(value: number, record = true) {
  const ids = state.ui.selection.filter((id) => !nodeIsLocked(state.doc, id) && state.doc.nodes[id])
  if (ids.length === 0) return
  updateNodes(ids, () => ({ opacity: value, opacityToken: undefined }), record)
}

export { isFlowItem, resizeBox }

// Absolutely positioned children have no intrinsic CSS size. Fit their measured bounds
// without changing the other axis, and include the frame's own border.
function fitFreeAxis(doc: Doc, node: DocNode, axis: 'w' | 'h') {
  const outer = layoutRect(node.id)
  const bounds = unionRects(node.children.flatMap((id) => {
    const child = nodeRect(id)
    return child && doc.nodes[id]?.visible !== false ? [footprint(inParent(layerBox(id, child), node.id))] : []
  }))
  if (!outer || !bounds) return
  const inner = insideBorder(node, outer)
  const pos = axis === 'w' ? 'x' : 'y'
  const dim = axis === 'w' ? 'width' : 'height'
  const offset = bounds[pos] - inner[pos]
  const flow = isFlowItem(doc, node)
  setAxisSizing(node, axis, 'fixed', bounds[dim] + outer[dim] - inner[dim], flow)
  if (!flow) {
    const change = (node[dim] - outer[dim]) / 2
    const shift = offset + change
    const delta = projectDelta(orientations.get(node.id)?.own, pos === 'x' ? shift : 0, pos === 'y' ? shift : 0)
    assignNode(node, { x: node.x + delta.x - (pos === 'x' ? change : 0), y: node.y + delta.y - (pos === 'y' ? change : 0) })
  }
  for (const id of node.children) {
    const child = doc.nodes[id]
    if (child) assignNode(child, { [pos]: child[pos] - offset })
  }
}

export function changeSizing(id: string, axis: 'w' | 'h', mode: SizingMode, size?: number) {
  const box = layoutRect(id)
  if (!box || nodeIsLocked(state.doc, id)) return
  withHistory((doc) => {
    const node = doc.nodes[id]
    const dim = axis === 'w' ? 'width' : 'height'
    if (mode === 'hug' && !node.layout && !node.grid && node.kind !== 'text') {
      fitFreeAxis(doc, node, axis)
      return
    }
    if (size === undefined) {
      if (mode === 'fixed') resizeBox(doc, node, box, { [dim]: box[dim] })
      else setAxisSizing(node, axis, mode, box[dim], isFlowItem(doc, node))
      return
    }
    const next: Partial<Rect> = { [dim]: size }
    if (node.ratioLocked && box[dim] > 0) {
      const other = axis === 'w' ? 'height' : 'width'
      next[other] = Math.max(1, size * box[other] / box[dim])
    }
    resizeBox(doc, node, box, next)
  })
}

/** Paper ⌥⇧⌘R: flex container hugs content on both axes; otherwise wraps to children bounds. */
export function resizeToFit() {
  const ids = state.ui.selection.filter((id) => state.doc.nodes[id] && !nodeIsLocked(state.doc, id))
  if (ids.length === 0) return
  withHistory((doc) => {
    for (const id of ids) {
      const node = doc.nodes[id]
      if (!node) continue
      if (node.layout || node.grid || node.kind === 'text') {
        for (const axis of ['w', 'h'] as const) setAxisSizing(node, axis, 'hug', undefined, isFlowItem(doc, node))
        continue
      }
      fitFreeAxis(doc, node, 'w')
      fitFreeAxis(doc, node, 'h')
    }
  })
}

/** Paper ⌥⇧⌘F: a flex child fills its container on both axes. */
export function resizeToFill() {
  const ids = state.ui.selection.filter((id) => {
    const node = state.doc.nodes[id]
    return node && isFlowItem(state.doc, node) && !nodeIsLocked(state.doc, id)
  })
  if (ids.length === 0) return
  withHistory((doc) => {
    for (const id of ids) {
      const node = doc.nodes[id]
      for (const axis of ['w', 'h'] as const) setAxisSizing(node, axis, 'fill', undefined, true)
    }
  })
}

export function lockingLayer(doc: Doc, id: string) {
  let node: DocNode | undefined = doc.nodes[id]
  while (node) {
    if (node.locked) return node
    node = node.parentId ? doc.nodes[node.parentId] : undefined
  }
}

export function nodeIsLocked(doc: Doc, id: string) {
  return !!lockingLayer(doc, id)
}

export function nudgeSelection(dx: number, dy: number) {
  const { doc, ui } = state
  const ids = topLevelOnly(doc, ui.selection).filter((id) => !nodeIsLocked(doc, id))
  const first = doc.nodes[ids[0]]
  if (!first) return
  if (isFlowItem(doc, first) && first.parentId) {
    const parent = doc.nodes[first.parentId]
    if (!ids.every((id) => doc.nodes[id].parentId === parent.id && isFlowItem(doc, doc.nodes[id]))) return
    const children = reorderFlow(parent, doc.nodes, new Set(ids), layoutRect, dx, dy)
    if (children) updateNode(parent.id, { children })
  } else moveNodes(ids.filter((id) => !isFlowItem(doc, doc.nodes[id])), dx, dy, true)
}

export type AlignEdge = 'left' | 'right' | 'top' | 'bottom' | 'h-center' | 'v-center'

export function alignAxis(edge: AlignEdge) {
  return edge === 'left' || edge === 'right' || edge === 'h-center' ? 'x' : 'y'
}

/** Main-axis alignment belongs to the whole line. Never move unselected siblings. */
function alignmentTarget(axis: 'x' | 'y', distribute = false) {
  const { doc, ui } = state
  const ids = topLevelOnly(doc, ui.selection).filter((id) => !nodeIsLocked(doc, id))
  if (ids.length < (distribute ? 3 : 1)) return null
  const first = doc.nodes[ids[0]]
  const parent = first.parentId ? doc.nodes[first.parentId] : null
  if (!ids.some((id) => isFlowItem(doc, doc.nodes[id]))) {
    return ids.length === 1 && !parent ? null : { ids, parent, kind: 'free' as const }
  }
  if (!parent || !ids.every((id) => doc.nodes[id].parentId === parent.id && isFlowItem(doc, doc.nodes[id]))) return null
  if (parent.layout?.direction === (axis === 'x' ? 'row' : 'column')) {
    const all = parent.children.every((id) => doc.nodes[id]?.visible === false || doc.nodes[id]?.absoluteInFlex || ids.includes(id))
    return all ? { ids, parent, kind: 'main' as const } : null
  }
  if (distribute) return null
  return { ids, parent, kind: 'cross' as const }
}

export function canAlign(axis: 'x' | 'y', distribute = false) {
  return !!alignmentTarget(axis, distribute)
}

/** Free layers use rendered, world-space bounds, including when they have different parents. */
export function alignSelection(edge: AlignEdge) {
  const axis = alignAxis(edge)
  const target = alignmentTarget(axis)
  if (!target) return
  const { ids, parent, kind } = target
  const align = edge === 'left' || edge === 'top' ? 'start' : edge === 'right' || edge === 'bottom' ? 'end' : 'center'
  if (kind === 'main') {
    updateNode(parent.id, { layout: { ...editableLayout(parent)!, mainAlign: align } })
    return
  }
  const dim = axis === 'x' ? 'width' : 'height'
  if (kind === 'cross') {
    withHistory((doc) => {
      for (const id of ids) {
        const n = doc.nodes[id]
        const key = axis === 'x' ? 'w' : 'h'
        const box = layoutRect(id)
        if (box && (n.sizing?.[key] === 'fill' || n.alignSelf === 'stretch')) resizeBox(doc, n, box, { [dim]: box[dim] })
        if (parent.grid) n.css = { ...n.css, [axis === 'x' ? 'justifySelf' : 'alignSelf']: align }
        else n.alignSelf = align
      }
    })
    return
  }
  const single = ids.length === 1 && parent
  const bounds = single ? insideBorder(single, layoutRect(single.id)!) : selectionBounds(ids)
  if (!bounds) return
  const fraction = align === 'start' ? 0 : align === 'end' ? 1 : 0.5
  updateNodes(ids, (node) => {
    const painted = nodeRect(node.id)!
    const r = single ? footprint(inParent(layerBox(node.id, painted), single.id)) : painted
    const distance = bounds[axis] - r[axis] + (bounds[dim] - r[dim]) * fraction
    return single ? { [axis]: node[axis] + distance } : shiftOnCanvas(node, axis, distance)
  }, true)
}

function shiftOnCanvas(node: DocNode, axis: 'x' | 'y', distance: number) {
  const axes = node.parentId ? orientations.get(node.parentId)?.axes : undefined
  if (!axes) return { [axis]: node[axis] + distance }
  const delta = localDelta(axes, axis === 'x' ? distance : 0, axis === 'y' ? distance : 0)
  return { x: node.x + delta.x, y: node.y + delta.y }
}

export function distributeSelection(axis: 'x' | 'y') {
  const target = alignmentTarget(axis, true)
  if (!target) return
  const { ids, parent, kind } = target
  if (kind === 'main') {
    updateNode(parent.id, { layout: { ...editableLayout(parent)!, gap: 0, gapToken: undefined, mainAlign: 'space-between' } })
    return
  }
  const dim = axis === 'x' ? 'width' : 'height'
  const sorted = ids.map((id) => ({ id, r: nodeRect(id)! })).sort((a, b) => a.r[axis] - b.r[axis])
  const first = sorted[0].r, last = sorted.at(-1)!.r
  const total = sorted.reduce((sum, item) => sum + item.r[dim], 0)
  const gap = (last[axis] + last[dim] - first[axis] - total) / (sorted.length - 1)
  withHistory((doc) => {
    let cursor = first[axis]
    for (const { id, r } of sorted) {
      const n = doc.nodes[id]
      assignNode(n, shiftOnCanvas(n, axis, cursor - r[axis]))
      cursor += r[dim] + gap
    }
  })
}

function removeRecursive(doc: Doc, id: string) {
  const node = doc.nodes[id]
  if (!node) return
  if (node.component) detachDependents(doc, [id])
  for (const childId of [...node.children]) removeRecursive(doc, childId)
  if (node.parentId) {
    const parent = doc.nodes[node.parentId]
    if (parent) parent.children = parent.children.filter((childId) => childId !== id)
  } else {
    for (const page of doc.pages) page.artboards = page.artboards.filter((artboardId) => artboardId !== id)
  }
  delete doc.nodes[id]
}

export function deleteSelection() {
  const ids = topLevelOnly(state.doc, state.ui.selection).filter((id) => !nodeIsLocked(state.doc, id))
  if (ids.length === 0) return
  withHistory((doc) => {
    for (const id of ids) removeRecursive(doc, id)
  })
  select([])
}

export function duplicateSelection(offset?: { x: number; y: number }, record = true) {
  const ids = topLevelOnly(state.doc, state.ui.selection).filter((id) => !nodeIsLocked(state.doc, id))
  if (ids.length === 0) return [] as string[]
  const pageId = state.ui.pageId
  const created: string[] = []
  const fn = (doc: Doc) => {
    const copies = new Map<string, string>()
    const copy = (id: string, parentId: string | null, dx: number, dy: number): string => {
      const source = doc.nodes[id]
      if (!source) return ''
      const newId = uid(source.kind.slice(0, 3) + '_')
      const next: DocNode = {
        ...structuredClone(source),
        id: newId,
        parentId,
        children: [],
        x: source.x + dx,
        y: source.y + dy,
        name: source.name,
      }
      doc.nodes[newId] = next
      copies.set(id, newId)
      if (parentId) doc.nodes[parentId].children.push(newId)
      for (const childId of source.children) copy(childId, newId, 0, 0)
      return newId
    }
    for (const id of ids) {
      const source = doc.nodes[id]
      if (!source) continue
      const dx = offset?.x ?? (source.parentId ? 16 : 40)
      const dy = offset?.y ?? (source.parentId ? 16 : 0)
      const newId = copy(id, source.parentId, dx, dy)
      if (!source.parentId && newId) doc.pages.find((page) => page.id === pageId)?.artboards.push(newId)
      if (newId) created.push(newId)
    }
    remapInstances(doc.nodes, copies)
  }
  if (record) withHistory(fn)
  else mutateDoc(fn)
  select(created)
  return created
}

export function selectParent() {
  const id = state.ui.selection[0]
  const parentId = id ? state.doc.nodes[id]?.parentId : null
  if (id) select(parentId ? [parentId] : [])
}

/** Paper selectInverse: selects all unselected siblings of the current selection. */
export function selectInverse() {
  const doc = state.doc
  const sel = new Set(state.ui.selection)
  const result: string[] = []
  if (sel.size === 0) {
    for (const id of currentPage()?.artboards ?? []) if (!nodeIsLocked(doc, id)) result.push(id)
    select(result)
    return
  }
  const byParent = new Map<string | null, Set<string>>()
  for (const id of sel) {
    const p = doc.nodes[id]?.parentId ?? null
    if (!byParent.has(p)) byParent.set(p, new Set())
    byParent.get(p)!.add(id)
  }
  for (const [pid, ids] of byParent) {
    const siblings = pid ? doc.nodes[pid]?.children ?? [] : currentPage()?.artboards ?? []
    for (const s of siblings) if (!ids.has(s) && !nodeIsLocked(doc, s)) result.push(s)
  }
  select(result)
}

export function selectChildren() {
  const id = state.ui.selection[0]
  const node = id ? state.doc.nodes[id] : null
  const children = node?.children.filter(child => state.doc.nodes[child]?.visible && !nodeIsLocked(state.doc, child))
  if (children?.length) select(children)
}

export function toggleSelectionVisibility() {
  const ids = state.ui.selection
  const first = ids[0] ? state.doc.nodes[ids[0]] : null
  if (!first) return
  const visible = !first.visible
  updateNodes(ids, () => ({ visible }), true)
}

export function toggleSelectionLock() {
  const ids = state.ui.selection
  const first = ids[0] ? state.doc.nodes[ids[0]] : null
  if (!first) return
  const locked = !first.locked
  updateNodes(ids, () => ({ locked }), true)
}

/** Paper ⇧G `toggleGuides`: show/hide snapping guides during drags. */
export function toggleGuides() {
  setUI({ guidesEnabled: !state.ui.guidesEnabled })
  showToast(state.ui.guidesEnabled ? uiText("Layout guides on") : uiText("Layout guides off"))
}

/** Paper ⌥1 `showLayers`: reveal the left panel on the layers tab. */
export function showLayers() {
  setUI({ leftPanelVisible: true, panelTab: 'design', compactPanel: 'left' })
}

/** Paper ⇧A `addFlex` / ⌥⇧A `removeFlex`. Adding reads direction, gap, padding and alignment from
 *  where the layers already are; removing leaves every layer where it was. */
export function setSelectionFlex(enabled: boolean) {
  const ids = state.ui.selection.filter((id) => state.doc.nodes[id]?.kind === 'frame' && !nodeIsLocked(state.doc, id))
  if (enabled && (state.ui.selection.length > 1 || !ids.length)) {
    wrapInFlex()
    return
  }
  const changed = ids.filter((id) => (enabled ? !state.doc.nodes[id].layout : state.doc.nodes[id].layout || state.doc.nodes[id].grid))
  if (!changed.length) return
  const rects = new Map(changed.flatMap((id) => [id, ...state.doc.nodes[id].children]).map((id) => [id, layoutRect(id)]))
  withHistory((doc) => {
    for (const id of changed) {
      if (enabled) applyAutoLayout(doc.nodes, id, (nid) => rects.get(nid), () => uid('fra_'))
      else bakeLayout(doc.nodes, id, (nid) => rects.get(nid))
    }
  })
}

/** Keep the measured position when leaving flex or grid flow. */
export function toggleAbsolutePosition() {
  const ids = state.ui.selection.filter((id) => {
    const parentId = state.doc.nodes[id]?.parentId
    const parent = parentId ? state.doc.nodes[parentId] : null
    return (parent?.layout || parent?.grid) && !nodeIsLocked(state.doc, id)
  })
  if (!ids.length) return
  const absolute = ids.some((id) => !state.doc.nodes[id].absoluteInFlex)
  withHistory((doc) => {
    for (const id of ids) {
      const node = doc.nodes[id]
      if (!absolute) { rejoinFlow(node); continue }
      if (node.absoluteInFlex) continue
      node.absoluteInFlex = true
      const rect = layoutRect(id)
      const outer = node.parentId && layoutRect(node.parentId)
      if (!rect || !outer || !node.parentId) continue
      const parent = insideBorder(doc.nodes[node.parentId], outer)
      retainChildPins(doc.nodes, node, rect)
      assignNode(node, { x: rect.x - parent.x, y: rect.y - parent.y, width: rect.width, height: rect.height })
      placePins(doc.nodes, node, outer, rect)
    }
  })
}

/** Paper ⌥C `clipContent`: toggle content clipping on selected containers. */
export function toggleClipSelection() {
  const ids = state.ui.selection.filter((id) => state.doc.nodes[id] && state.doc.nodes[id].kind !== 'text' && !nodeIsLocked(state.doc, id))
  if (ids.length === 0) return
  const next = !ids.every((id) => state.doc.nodes[id].clip)
  updateNodes(ids, () => ({ clip: next }), true)
  showToast(next ? uiText("Crop") : uiText("Cancel crop"))
}

/** Paper ⌘⌥L/T/R/J: set text alignment on selected text nodes. */
export function setSelectionTextAlign(align: 'left' | 'center' | 'right' | 'justify') {
  const ids = state.ui.selection.filter((id) => state.doc.nodes[id]?.kind === 'text' && !nodeIsLocked(state.doc, id))
  if (ids.length === 0) return
  updateNodes(ids, () => ({ textAlign: align }), true)
}

export function selectAll() {
  const selected = state.ui.selection[0] ? state.doc.nodes[state.ui.selection[0]] : null
  if (selected?.parentId) {
    const parent = state.doc.nodes[selected.parentId]
    if (parent) {
      select(parent.children.filter((id) => !nodeIsLocked(state.doc, id)))
      return
    }
  }
  select(pageArtboards(state.doc, state.ui.pageId).filter((id) => !state.doc.nodes[id]?.locked))
}

/** Tab / ⇧Tab (Paper iterateThroughSiblings): cycle to the next/prev sibling. */
export function iterateSiblings(dir: 1 | -1) {
  const current = state.ui.selection[0] ? state.doc.nodes[state.ui.selection[0]] : null
  const siblings = current?.parentId
    ? state.doc.nodes[current.parentId]?.children
    : pageArtboards(state.doc, state.ui.pageId)
  const list = (siblings ?? []).filter((id) => !nodeIsLocked(state.doc, id) && state.doc.nodes[id]?.visible !== false)
  if (list.length === 0) return
  const index = current ? list.indexOf(current.id) : -1
  const next = list[index < 0 ? (dir > 0 ? 0 : list.length - 1) : (index + dir + list.length) % list.length]
  if (next) select([next])
}

/** Paper ⌘⇧A "Select others": all siblings except the current selection. */
export function selectAllSiblingsExceptSelf() {
  const selected = new Set(state.ui.selection)
  const first = state.ui.selection[0] ? state.doc.nodes[state.ui.selection[0]] : null
  const siblings = first?.parentId
    ? state.doc.nodes[first.parentId]?.children
    : pageArtboards(state.doc, state.ui.pageId)
  select((siblings ?? []).filter((id) => !selected.has(id) && !nodeIsLocked(state.doc, id)))
}

/** Paper ⌘⇧⌥L: unlock every locked node. */
export function unlockAll() {
  mutateDoc((doc) => {
    for (const node of Object.values(doc.nodes)) node.locked = false
  })
  showToast(uiText("All layers unlocked"))
}

/** Paper `n` / `⇧N`: cycle selection through the page's artboards. */
export function cycleArtboard(dir: 1 | -1) {
  const page = state.doc.pages.find((item) => item.id === state.ui.pageId)
  const artboards = (page?.artboards ?? []).filter((id) => state.doc.nodes[id]?.kind === 'frame' && state.doc.nodes[id].visible)
  if (artboards.length === 0) return
  let top = state.doc.nodes[state.ui.selection[0]]
  while (top?.parentId) top = state.doc.nodes[top.parentId]
  const index = artboards.indexOf(top?.id)
  const next = artboards[index < 0 ? (dir > 0 ? 0 : artboards.length - 1) : (index + dir + artboards.length) % artboards.length]
  select([next])
  zoomToSelection()
}

/** PageDown / PageUp (Paper nextPage/previousPage). */
export function cyclePage(dir: 1 | -1) {
  const pages = state.doc.pages.filter(page => !page.divider)
  if (pages.length < 2) return
  const index = pages.findIndex((item) => item.id === state.ui.pageId)
  const next = pages[(index + dir + pages.length) % pages.length]
  switchPage(next.id)
}

/** Paper ⌘B / ⌘I: toggle bold / italic on selected text nodes. */
export function toggleTextStyle(style: 'bold' | 'italic') {
  const ids = state.ui.selection.filter((id) => state.doc.nodes[id]?.kind === 'text' && !nodeIsLocked(state.doc, id))
  if (ids.length === 0) return
  updateNodes(ids, (node) => {
    if (style === 'bold') return { fontWeight: (node.fontWeight ?? 400) >= 600 ? 400 : 700 }
    return { fontStyle: node.fontStyle === 'italic' ? undefined : 'italic' }
  }, true)
}

/** Paper ⌘⇧</⌘⇧>: nudge font size of selected text nodes along a size ladder. */
export function adjustFontSize(dir: 1 | -1) {
  const ids = state.ui.selection.filter((id) => state.doc.nodes[id]?.kind === 'text' && !nodeIsLocked(state.doc, id))
  if (ids.length === 0) return
  updateNodes(ids, (node) => {
    const cur = node.fontSize ?? 16
    const step = cur >= 48 ? 8 : cur >= 24 ? 4 : cur >= 12 ? 2 : 1
    const next = Math.max(1, dir > 0 ? cur + step : cur - (cur - step < 1 ? 1 : step))
    return { fontSize: next }
  }, true)
}

export function toggleComments() {
  setUI({ commentsVisible: !state.ui.commentsVisible })
  showToast(state.ui.commentsVisible ? uiText("Show comments") : uiText("Hide comments"))
}

export function toggleUI() {
  setUI({ uiVisible: !state.ui.uiVisible })
}

export function toggleLeftPanel() {
  setUI({ leftPanelVisible: !state.ui.leftPanelVisible })
}

/** Paper ⌃⇧?: shortcuts cheat-sheet overlay. */
export function toggleHotkeys() {
  setUI({ hotkeysVisible: !state.ui.hotkeysVisible })
}

export function toggleShadersPopover(open?: boolean) {
  setUI({ shadersOpen: open ?? !state.ui.shadersOpen })
}

export function toggleImagePanel(open: false | 'new' | 'edit' = state.ui.imagePanel ? false : 'new') {
  setUI({ imagePanel: open })
}

export function openVideoExport() {
  setUI({ videoOpen: true, compactPanel: null, imagePanel: false, shadersOpen: false })
}

export function openDesignReview() {
  previewWidth()
}

function previewWidth(width?: number) {
  setUI({ reviewOpen: true, reviewWidth: width, compactPanel: null, imagePanel: false, shadersOpen: false })
}

export function copyArtboardAtWidth(id: string, width: number) {
  const frame = state.doc.nodes[id]
  const page = currentPage()
  if (!page || !frame || frame.parentId || frame.kind !== 'frame' || nodeIsLocked(state.doc, id)) return
  const right = Math.max(...page.artboards.map((key) => {
    const rect = nodeRect(key)
    return rect ? rect.x + rect.width : 0
  }))
  select([id])
  beginTransaction()
  const [copy] = duplicateSelection({ x: Math.ceil(right + 80 - frame.x), y: 0 }, false)
  if (copy) mutateDoc((doc) => {
    const node = doc.nodes[copy]
    node.name = `${frame.name} · ${width}`
    resizeBox(doc, node, frame, { width })
  })
  endTransaction(!!copy)
  if (copy) requestAnimationFrame(() => focusNode(copy))
}

export function openSvgPanel(target?: string) {
  setUI({ svgPanel: { target }, compactPanel: null, imagePanel: false })
}

export function toggleHistoryDrawer(open?: boolean) {
  setUI({ historyOpen: open ?? !state.ui.historyOpen })
}

export function toggleCommandPalette(open?: boolean) {
  setUI({ commandPaletteOpen: open ?? !state.ui.commandPaletteOpen })
}

export function toggleHtmlImportModal(open?: boolean) {
  setUI({ htmlImportOpen: open ?? !state.ui.htmlImportOpen, pastedHtml: undefined })
}

export function toggleMcpPopover(open?: boolean) {
  setUI({ mcpOpen: open ?? !state.ui.mcpOpen })
}

/** Paper ⇧': pixel grid at high zoom. */
export function togglePixelGrid() {
  setUI({ pixelGrid: !state.ui.pixelGrid })
  showToast(state.ui.pixelGrid ? uiText("Pixel grid on") : uiText("Pixel grid off"))
}

/** Paper ⌥2 (showTheme): light ↔ dark UI theme, persisted. */
export function toggleTheme() {
  const theme = state.ui.theme === 'dark' ? 'light' : 'dark'
  setUI({ theme })
  try {
    localStorage.setItem('openpaper:theme', theme)
  } catch { /* ignore */ }
  showToast(theme === 'dark' ? uiText("Dark theme") : uiText("Light theme"))
}

/** Paper "Nudge settings…": custom small/big arrow-nudge distances. */
export function setNudgeAmounts(small: number, big: number) {
  const amounts: [number, number] = [Math.max(0.01, small), Math.max(0.01, big)]
  setUI({ nudgeAmounts: amounts })
  try {
    localStorage.setItem('openpaper:nudge', JSON.stringify(amounts))
  } catch { /* ignore */ }
}

export function toggleNudgeSettings() {
  setUI({ nudgeSettingsVisible: !state.ui.nudgeSettingsVisible })
}

/** Paper preferences toggles — persisted to localStorage. */
export function setPref(key: keyof UIState['prefs'], value: boolean) {
  const prefs = { ...state.ui.prefs, [key]: value || undefined }
  setUI({ prefs })
  try {
    localStorage.setItem('openpaper:prefs', JSON.stringify(prefs))
  } catch { /* ignore */ }
}

export function frameSelection(auto = false) {
  const ids = topLevelOnly(state.doc, state.ui.selection).filter((id) => !nodeIsLocked(state.doc, id))
  const parentId = ids[0] ? state.doc.nodes[ids[0]]?.parentId : null
  if (!ids.length || ids.some((id) => state.doc.nodes[id]?.parentId !== parentId)) {
    showToast(ids.length ? uiText("Choose layers in the same frame") : uiText("Select unlocked layers first"))
    return null
  }
  let id = ''
  withHistory((doc) => {
    const siblings = parentId ? doc.nodes[parentId].children : doc.pages.find((p) => p.id === state.ui.pageId)?.artboards
    if (siblings) id = wrapSiblings(doc.nodes, siblings, ids, layoutRect, () => uid('fra_'), auto).id
  })
  if (!id) return null
  select([id])
  return id
}

/** Paper "Wrap in flex": a container whose layout follows how the layers are already arranged. */
export function wrapInFlex() {
  return frameSelection(true)
}

export function ungroupSelection() {
  const ids = topLevelOnly(state.doc, state.ui.selection).filter((id) => {
    const node = state.doc.nodes[id]
    return node?.kind === 'frame' && node.children.length && !nodeIsLocked(state.doc, id)
  })
  if (ids.length === 0) return
  const created: string[] = []
  withHistory((doc) => {
    for (const id of ids) {
      const node = doc.nodes[id]
      const siblings = node.parentId ? doc.nodes[node.parentId]?.children : doc.pages.find((p) => p.id === state.ui.pageId)?.artboards
      if (!siblings || !siblings.includes(id)) continue
      const parentRect = node.parentId ? insideBorder(doc.nodes[node.parentId], layoutRect(node.parentId)!) : { x: 0, y: 0 }
      if (node.component) detachDependents(doc, [id])
      if (node.layout || node.grid) bakeLayout(doc.nodes, id, layoutRect)
      siblings.splice(siblings.indexOf(id), 1, ...node.children)
      for (const childId of node.children) {
        const child = doc.nodes[childId]
        if (!child) continue
        const painted = nodeRect(childId)
        const box = painted && inParent(layerBox(childId, painted), node.parentId)
        child.parentId = node.parentId
        placePins(doc.nodes, child, node.parentId ? layoutRect(node.parentId) : null, box)
        assignNode(child, {
          x: box ? box.x - parentRect.x : child.x + node.x,
          y: box ? box.y - parentRect.y : child.y + node.y,
          ...(box && relativeTransform(child, box)),
        })
        created.push(childId)
      }
      delete doc.nodes[id]
    }
  })
  select(created)
}

export function setPageThumbnail(nodeId: string) {
  const pageId = pageOfNode(state.doc, nodeId)
  if (!pageId || state.doc.nodes[nodeId]?.parentId !== null) return
  withHistory((doc) => {
    const page = doc.pages.find((item) => item.id === pageId)
    if (page) page.thumbnailId = nodeId
  })
  showToast(uiText("Set as page thumbnail"))
}

interface ClipboardPayload {
  roots: string[]
  nodes: Record<string, DocNode>
  rootRects: Record<string, Rect>
  sourceFile?: string
  detached?: Record<string, DocNode>
}

const CLIPBOARD_PREFIX = 'paper-canvas:nodes:'
let clipboard: ClipboardPayload | null = null
let copiedStyles: Partial<DocNode> | null = null

function makeClipboardPayload(): ClipboardPayload | null {
  const roots = topLevelOnly(state.doc, state.ui.selection)
  if (roots.length === 0) return null
  const nodes: Record<string, DocNode> = {}
  const rootRects: Record<string, Rect> = {}
  const copy = (id: string) => {
    const node = state.doc.nodes[id]
    if (!node) return
    nodes[id] = structuredClone(node)
    for (const childId of node.children) copy(childId)
  }
  for (const id of roots) {
    copy(id)
    const rect = nodeRect(id)
    if (rect) rootRects[id] = rect
  }
  const external = Object.values(nodes).filter((node) => componentRefs(node).some(ref => !nodes[ref]))
  if (!external.length) return { roots, nodes, rootRects }
  // A paste into a different file must not depend on a master from the source file.
  const view = { ...state.doc, nodes: { ...state.doc.nodes } }
  detachInstances(view, external.map((n) => n.id))
  const detached: Record<string, DocNode> = {}
  const collect = (id: string) => {
    detached[id] = view.nodes[id]
    detached[id].children.forEach(collect)
  }
  external.forEach((node) => collect(node.id))
  return { roots, nodes, rootRects, sourceFile: activeDocId, detached }
}

export function hasClipboard() {
  return clipboard !== null || !!navigator.clipboard
}

// The in-memory copy is for denied clipboard access. A newer system clipboard wins.
let internalOnly = false

export async function copySelection(cut = false) {
  const payload = makeClipboardPayload()
  if (!payload) return false
  clipboard = payload
  internalOnly = true
  const writing = copyText(CLIPBOARD_PREFIX + JSON.stringify(payload))
  if (cut) deleteSelection()
  const copied = await writing
  if (clipboard === payload) internalOnly = !copied
  showToast(copied
    ? (cut ? uiText('Cut') : uiText('Copied'))
    : (cut ? uiText('Cut in PAC Design') : uiText('Copied in PAC Design')))
  return true
}

function decodeLayers(text: string): ClipboardPayload | null {
  try {
    const payload: ClipboardPayload = JSON.parse(text.slice(CLIPBOARD_PREFIX.length))
    if (payload.detached && (payload.sourceFile !== activeDocId ||
      Object.values(payload.nodes).some(n => componentRefs(n).some(ref => !payload.nodes[ref] && !state.doc.nodes[ref]?.component)))) {
      payload.nodes = { ...payload.nodes, ...payload.detached }
    }
    const { roots, nodes, rootRects } = payload
    if (!Array.isArray(roots) || !roots.length || new Set(roots).size !== roots.length || !nodes || !rootRects) return null
    const data = { ...nodes }
    for (const id of roots) {
      if (!nodes[id] || !rootRects[id]) return null
      data[id] = { ...nodes[id], parentId: null }
    }
    for (const [id, node] of Object.entries(data)) {
      if (!node || id !== node.id || typeof node.kind !== 'string' || !Array.isArray(node.children)) return null
      // Add external components as leaves only in the validation view.
      for (const ref of componentRefs(node)) {
        const master = state.doc.nodes[ref]
        if (!data[ref] && master?.component) data[ref] = { ...master, parentId: null, children: [] }
      }
    }
    return isValidDesignTree({ pages: [{ id: 'clip', name: '', artboards: roots }], nodes: data }) ? payload : null
  } catch {
    return null
  }
}

async function readPasteSource(transfer?: DataTransfer | null) {
  if (transfer) {
    const file = Array.from(transfer.files).find((f) => f.type.startsWith('image/'))
    const text = transfer.getData('text/plain')
    if (file || text) return { file, text }
  }
  if (!navigator.clipboard || internalOnly) return { payload: clipboard }
  try {
    const text = await navigator.clipboard.readText()
    if (text) return { text }
    if (navigator.clipboard.read) {
      for (const item of await navigator.clipboard.read()) {
        const type = item.types.find((t) => t.startsWith('image/'))
        if (type) return { file: new File([await item.getType(type)], 'pasted.png', { type }) }
      }
    }
    return {}
  } catch {
    return { payload: clipboard }
  }
}

function pastePlainText(text: string) {
  const selected = state.doc.nodes[state.ui.selection[0]]
  const candidate = selected?.kind === 'frame' ? selected.id : selected?.parentId
  const parentId = candidate && !nodeIsLocked(state.doc, candidate) ? candidate : currentArtboardId()
  const parent = parentId ? nodeRect(parentId) : null
  const center = viewportCenter()
  const id = uid('tex_')
  const width = Math.max(40, Math.min(440, (parent?.width ?? 480) - 40, Math.max(...text.split('\n').slice(0, 1000).map((line) => Array.from(line).length * 18))))
  withHistory((doc) => {
    doc.nodes[id] = {
      id, kind: 'text', name: text.trim().slice(0, 40) || 'Text', text, parentId, children: [],
      x: Math.round((parent ? parent.width / 2 : (center.x - state.camera.x) / state.camera.scale) - width / 2),
      y: Math.round((parent ? parent.height / 2 : (center.y - state.camera.y) / state.camera.scale) - 14),
      width, height: 28, heightAuto: true, visible: true, clip: false,
      fontFamily: 'Geist', fontSize: 20, fontWeight: 400, lineHeight: 1.4, color: '#111111',
    }
    if (parentId) doc.nodes[parentId].children.push(id)
    else doc.pages.find((p) => p.id === state.ui.pageId)?.artboards.push(id)
  })
  select([id])
  return [id]
}

export type PasteMode = 'paste' | 'over' | 'replace' | 'noImages'

export async function pasteSelection(mode: PasteMode = 'paste', transfer?: DataTransfer | null) {
  const docId = activeDocId
  const source = await readPasteSource(transfer)
  if (docId !== activeDocId) return []
  const text = source.text ?? ''
  const payload = text.startsWith(CLIPBOARD_PREFIX) ? decodeLayers(text) : source.payload?.detached ? decodeLayers(CLIPBOARD_PREFIX + JSON.stringify(source.payload)) : source.payload
  if (!payload) {
    if (mode === 'replace' || text.startsWith(CLIPBOARD_PREFIX)) {
      showToast(uiText("Copy valid design layers first"))
      return []
    }
    if (source.file && mode !== 'noImages') {
      const id = await importImageFile(source.file)
      return id ? [id] : []
    }
    const trimmed = text.trim()
    if (/^(?:<\?xml[^>]*>\s*)?<svg[\s>]/i.test(trimmed)) {
      const id = insertSvgFromClipboard(trimmed)
      return id ? [id] : []
    }
    if (/^<[a-z!][\s\S]*>/i.test(trimmed)) return importHtmlSnippet(trimmed)
    if (trimmed) return pastePlainText(text)
    showToast(uiText("Nothing to paste"))
    return []
  }
  const selectedIds = topLevelOnly(state.doc, state.ui.selection)
  const replacement = mode === 'replace' ? selectedIds[0] : null
  const replacementNode = replacement ? state.doc.nodes[replacement] : null
  const selected = state.ui.selection[0] ? state.doc.nodes[state.ui.selection[0]] : null
  if (mode === 'replace' && (!replacementNode || selectedIds.some((key) => nodeIsLocked(state.doc, key) || state.doc.nodes[key].parentId !== replacementNode.parentId))) {
    showToast(uiText("Select unlocked siblings to replace"))
    return []
  }
  const preferred = selected?.kind === 'frame' ? selected.id : selected?.parentId
  const fallbackParent = preferred && !nodeIsLocked(state.doc, preferred) ? preferred : currentArtboardId()
  const targetParentId = replacementNode ? replacementNode.parentId : fallbackParent
  if (targetParentId && Object.values(payload.nodes).some(n => componentRefs(n).some(ref => !payload.nodes[ref] && reaches(state.doc.nodes, ref, targetParentId)))) {
    showToast(uiText("An instance cannot be inside its main component"))
    return []
  }
  const targetParentRect = targetParentId ? insideBorder(state.doc.nodes[targetParentId], nodeRect(targetParentId)!) : null
  const replacementRect = replacement ? nodeRect(replacement) : null
  const firstSourceRect = payload.rootRects[payload.roots[0]]
  const created: string[] = []
  const idMap = new Map<string, string>()
  for (const id of Object.keys(payload.nodes)) idMap.set(id, uid(payload.nodes[id].kind.slice(0, 3) + '_'))
  withHistory((doc) => {
    const siblings = targetParentId ? doc.nodes[targetParentId].children : doc.pages.find((page) => page.id === state.ui.pageId)?.artboards
    const at = replacement && siblings ? siblings.findIndex((id) => selectedIds.includes(id)) : -1
    const clone = (sourceId: string, parentId: string | null, rect: Rect | null): string => {
      const source = payload.nodes[sourceId]
      const id = idMap.get(sourceId)
      if (!source || !id) return ''
      const sourceRect = payload.rootRects[sourceId]
      let x = source.x
      let y = source.y
      if (sourceRect) {
        if (mode === 'over') {
          x = sourceRect.x - (rect?.x ?? 0)
          y = sourceRect.y - (rect?.y ?? 0)
        } else if (mode === 'replace' && replacementRect && firstSourceRect) {
          x = replacementRect.x + sourceRect.x - firstSourceRect.x - (rect?.x ?? 0)
          y = replacementRect.y + sourceRect.y - firstSourceRect.y - (rect?.y ?? 0)
        } else {
          x += parentId ? 16 : 40
          y += parentId ? 16 : 0
        }
      }
      const next: DocNode = {
        ...structuredClone(source),
        id,
        parentId,
        children: [],
        x: Math.round(x),
        y: Math.round(y),
        locked: false,
      }
      if (sourceRect && !(parentId && (doc.nodes[parentId].layout || doc.nodes[parentId].grid))) {
        if (source.sizing?.w === 'fill') next.width = sourceRect.width
        if (source.sizing?.h === 'fill') next.height = sourceRect.height
        delete next.sizing
        delete next.absoluteInFlex
      }
      if (mode === 'noImages') {
        // Paper "Paste without images": drop image fills and image sources.
        if (next.kind === 'image') return ''
        delete next.imageSrc
        if (next.fills) next.fills = next.fills.filter((f) => f.type !== 'image')
      }
      next.children = source.children.map((childId) => clone(childId, id, null)).filter(Boolean)
      doc.nodes[id] = next
      return id
    }
    for (const sourceId of payload.roots) {
      const source = payload.nodes[sourceId]
      if (!source) continue
      const parentId = !replacement && source.parentId === null ? null : targetParentId
      const id = clone(sourceId, parentId, parentId ? targetParentRect : null)
      if (!id) continue
      created.push(id)
      if (!replacement) {
        if (parentId) doc.nodes[parentId].children.push(id)
        else doc.pages.find((page) => page.id === state.ui.pageId)?.artboards.push(id)
      }
    }
    remapInstances(doc.nodes, idMap)
    // Only remove the targets after a valid replacement has been constructed.
    if (replacement && created.length && at >= 0) {
      for (const id of selectedIds) removeRecursive(doc, id)
      const target = targetParentId ? doc.nodes[targetParentId].children : doc.pages.find((page) => page.id === state.ui.pageId)?.artboards
      target?.splice(at, 0, ...created)
    }
  })
  select(created)
  if (created.length > 0) showToast(mode === 'replace' ? uiText("Pasted (replaced)") : uiText("Pasted"))
  return created
}

const EFFECT_KEYS = [
  'opacity', 'opacityToken', 'shadow', 'shadows', 'blendMode', 'filter', 'backdropBlur', 'outline',
] as const
const SHAPE_STYLE_KEYS = [
  'fill', 'fills', 'fillToken', 'stroke', 'strokeWidth', 'strokeDash', 'strokeCap', 'strokeJoin',
  'strokeDashOffset', 'strokeSides', 'radius', 'radiusCorners', 'radiusToken',
] as const
const TEXT_STYLE_KEYS = [
  'fontFamily', 'fontFamilyToken', 'fontSize', 'fontSizeToken', 'fontWeight', 'fontWeightToken', 'fontStyle',
  'lineHeight', 'lineHeightToken', 'letterSpacing', 'letterSpacingToken', 'color', 'colorToken', 'textFills',
  'textAlign', 'textVerticalAlign', 'textStroke', 'textDecoration', 'textDecorationStyle', 'textDecorationColor',
  'textDecorationThickness', 'textDecorationSkipInk', 'fontFeatures', 'textCase', 'textTransform', 'textWrap',
] as const

export function hasCopiedStyles() {
  return copiedStyles !== null
}

export function copyStyles() {
  const node = state.doc.nodes[state.ui.selection[0]]
  if (!node) return false
  const keys = node.kind === 'text' ? TEXT_STYLE_KEYS : SHAPE_STYLE_KEYS
  copiedStyles = { kind: node.kind }
  for (const key of [...EFFECT_KEYS, ...keys]) copiedStyles[key] = structuredClone(node[key]) as never
  showToast(uiText("Style copied"))
  return true
}

export function pasteStyles() {
  const styles = copiedStyles
  const ids = state.ui.selection.filter((id) => !nodeIsLocked(state.doc, id))
  if (!styles || !ids.length) return false
  updateNodes(ids, (node) => {
    const patch: Partial<DocNode> = {}
    const keys = node.kind === 'text' ? TEXT_STYLE_KEYS : SHAPE_STYLE_KEYS
    for (const key of [...EFFECT_KEYS, ...keys]) {
      if (key in styles) patch[key] = structuredClone(styles[key]) as never
    }
    if (node.kind === 'text' && styles.kind !== 'text' && styles.fill) {
      patch.color = styles.fill
      patch.textFills = structuredClone(styles.fills)
      patch.colorToken = styles.fillToken
    } else if (node.kind !== 'text' && styles.kind === 'text' && styles.color) {
      patch.fill = styles.color
      patch.fills = structuredClone(styles.textFills)
      patch.fillToken = styles.colorToken
    }
    return patch
  }, true)
  showToast(uiText("Style pasted"))
  return true
}

export type TypographyAdjustment = 'fontSize' | 'fontWeight' | 'lineHeight' | 'letterSpacing'

export function adjustTypography(property: TypographyAdjustment, direction: 1 | -1) {
  const ids = state.ui.selection.filter((id) => state.doc.nodes[id]?.kind === 'text' && !nodeIsLocked(state.doc, id))
  if (ids.length === 0) return
  updateNodes(
    ids,
    (node) => {
      if (property === 'fontSize') return { fontSize: Math.max(1, (node.fontSize ?? 14) + direction) }
      if (property === 'fontWeight') return { fontWeight: Math.min(900, Math.max(100, (node.fontWeight ?? 400) + direction * 100)) }
      if (property === 'lineHeight') return { lineHeight: Math.max(0.5, Math.round(((node.lineHeight ?? 1.4) + direction * 0.1) * 10) / 10) }
      return { letterSpacing: Math.round(((node.letterSpacing ?? 0) + direction * 0.5) * 10) / 10 }
    },
    true,
  )
}

function siblingList(doc: Doc, id: string): string[] | null {
  const node = doc.nodes[id]
  if (!node) return null
  if (node.parentId) return doc.nodes[node.parentId]?.children ?? null
  return doc.pages.find((page) => page.artboards.includes(id))?.artboards ?? null
}

export type ArrangeMode = 'front' | 'back' | 'forward' | 'backward'

export function arrangeSelection(mode: ArrangeMode) {
  const ids = new Set(state.ui.selection.filter(id => !nodeIsLocked(state.doc, id)))
  if (ids.size === 0) return
  withHistory((doc) => {
    const moving = new Set<string>()
    for (const id of ids) {
      const list = siblingList(doc, id)
      if (list) for (const sibling of list) if (ids.has(sibling)) moving.add(sibling)
    }
    const lists = new Set<string[]>()
    for (const id of moving) {
      const list = siblingList(doc, id)
      if (list) lists.add(list)
    }
    for (const list of lists) {
      if (mode === 'front' || mode === 'back') {
        const selected = list.filter((id) => moving.has(id))
        const rest = list.filter((id) => !moving.has(id))
        list.splice(0, list.length, ...(mode === 'front' ? [...rest, ...selected] : [...selected, ...rest]))
      } else if (mode === 'forward') {
        for (let i = list.length - 2; i >= 0; i -= 1) {
          if (moving.has(list[i]) && !moving.has(list[i + 1])) {
            ;[list[i], list[i + 1]] = [list[i + 1], list[i]]
          }
        }
      } else {
        for (let i = 1; i < list.length; i += 1) {
          if (moving.has(list[i]) && !moving.has(list[i - 1])) {
            ;[list[i], list[i - 1]] = [list[i - 1], list[i]]
          }
        }
      }
    }
  })
}

/** Marks the selected node as a component root (Figma-style: works on frames/containers). */
export function createComponent() {
  const id = state.ui.selection.length === 1 ? state.ui.selection[0] : null
  const node = id ? state.doc.nodes[id] : null
  if (!node || node.kind !== 'frame' || nodeIsLocked(state.doc, node.id)) {
    showToast(uiText("Select a container or group first"))
    return null
  }
  if (node.component) {
    withHistory((doc) => {
      detachDependents(doc, [node.id])
      delete doc.nodes[node.id].component
    })
    showToast(uiText("Component removed"))
    return node.id
  }
  updateNode(node.id, { component: true, name: node.name })
  showToast(uiText("Component created"))
  return node.id
}

/** Instantiates a component at a world position (or next to its source). */
export function instantiateComponent(compId: string, at?: { x: number; y: number }) {
  const comp = state.doc.nodes[compId]
  if (!comp?.component || comp.kind !== 'frame') return null
  const samePage = pageOfNode(state.doc, comp.id) === state.ui.pageId
  const parentId = samePage && !at && comp.parentId && !nodeIsLocked(state.doc, comp.parentId) ? comp.parentId : null
  const nextToSource = samePage && parentId === comp.parentId
  const page = currentPage()
  if (!page) return null
  const x = at?.x ?? (nextToSource ? comp.x + comp.width + 24 : Math.max(0, ...page.artboards.map(key => {
    const box = nodeRect(key)
    return box ? box.x + box.width + 80 : 0
  })))
  const y = at?.y ?? (nextToSource ? comp.y : 0)
  const instanceId = uid('ins_')
  withHistory((doc) => {
    doc.nodes[instanceId] = instanceNode(comp, instanceId, parentId, x, y)
    if (parentId) doc.nodes[parentId].children.push(instanceId)
    else doc.pages.find((page) => page.id === state.ui.pageId)?.artboards.push(instanceId)
  })
  if (nextToSource || at) select([instanceId])
  else focusNode(instanceId)
  return instanceId
}

/** Instantiates the selected component next to its source. */
export function createInstance() {
  const id = state.ui.selection.length === 1 ? state.ui.selection[0] : null
  const comp = id ? state.doc.nodes[id] : null
  if (!comp?.component) {
    showToast(uiText("Select a component first"))
    return null
  }
  const instanceId = instantiateComponent(comp.id)
  if (instanceId) showToast(uiText("Instance created"))
  return instanceId
}

function cloneSubtree(doc: Doc, sourceId: string, parentId: string | null, copies: Map<string, string>): string | null {
  const source = doc.nodes[sourceId]
  if (!source) return null
  const id = uid(source.kind.slice(0, 3) + '_')
  copies.set(sourceId, id)
  const next: DocNode = { ...structuredClone(source), id, parentId, children: [] }
  doc.nodes[id] = next
  next.children = source.children.map((c) => cloneSubtree(doc, c, id, copies)).filter((c): c is string => !!c)
  return id
}

/** Replaces an instance with a detached clone of its component. */
export function detachInstance() {
  const id = state.ui.selection.length === 1 ? state.ui.selection[0] : null
  const inst = id ? state.doc.nodes[id] : null
  const comp = inst?.instanceOf ? state.doc.nodes[inst.instanceOf] : null
  if (!inst || !comp) {
    showToast(uiText("Select an instance first"))
    return null
  }
  if (nodeIsLocked(state.doc, inst.id)) return null
  withHistory((doc) => detachInstances(doc, [inst.id]))
  showToast(uiText("Instance detached"))
  return inst.id
}

export function addArtboard(width = 390, height = 844, name?: string) {
  const id = uid('art_')
  const pageId = state.ui.pageId
  withHistory((doc) => {
    const page = doc.pages.find((p) => p.id === pageId)
    if (!page) return
    const lastId = page.artboards[page.artboards.length - 1]
    const lastRect = lastId ? nodeRect(lastId) : null
    const count = page.artboards.filter((id) => doc.nodes[id]?.kind === 'frame').length + 1
    const x = lastRect ? Math.round(lastRect.x + lastRect.width + 80) : 0
    const y = lastRect ? Math.round(lastRect.y) : 0
    doc.nodes[id] = {
      id,
      kind: 'frame',
      name: name ?? uiText('Artboard {0}', count),
      parentId: null,
      children: [],
      x,
      y,
      width,
      height,
      fill: '#FFFFFF',
      clip: true,
      visible: true,
      radius: 0,
    }
    page.artboards.push(id)
  })
  select([id])
  const rect = nodeRect(id)
  if (rect) {
    const { camera, viewport } = state
    const scale = Math.min(camera.scale, fitBounds(rect, viewport, 50).scale)
    const center = viewportCenter()
    setCamera({
      scale,
      x: center.x - (rect.x + rect.width / 2) * scale,
      y: center.y - (rect.y + rect.height / 2) * scale,
    })
  }
  return id
}

export function addNode(kind: 'rect' | 'ellipse' | 'text') {
  const target = currentArtboardId()
  const id = uid(kind.slice(0, 3) + '_')
  const width = kind === 'text' ? 220 : kind === 'ellipse' ? 96 : 160
  const height = kind === 'text' ? Math.round(20 * 1.4) : 96
  const { camera, viewport } = state
  const viewCenter = {
    x: viewport.left + (viewport.width - viewport.left - viewport.right) / 2,
    y: viewport.top + (viewport.height - viewport.top - viewport.bottom) / 2,
  }
  const worldCenter = {
    x: (viewCenter.x - camera.x) / camera.scale,
    y: (viewCenter.y - camera.y) / camera.scale,
  }
  if (!target) {
    return createDrawnNode(kind, { x: worldCenter.x - width / 2, y: worldCenter.y - height / 2, width, height }, null, true)
  }
  const parentRect = nodeRect(target)
  withHistory((doc) => {
    const parent = doc.nodes[target]
    if (!parent) return
    let x = parentRect ? worldCenter.x - parentRect.x - width / 2 : 32
    let y = parentRect ? worldCenter.y - parentRect.y - height / 2 : 32
    x = Math.round(Math.min(Math.max(x, 0), Math.max(0, parent.width - width)))
    y = Math.round(Math.min(Math.max(y, 0), Math.max(0, parent.height - height)))
    const base = {
      id,
      kind,
      name: kind === 'text' ? uiText('Text') : kind === 'ellipse' ? uiText('Ellipse') : uiText('Rectangle'),
      parentId: target,
      children: [] as string[],
      x,
      y,
      width,
      height,
      visible: true,
      clip: false,
    }
    if (kind === 'text') {
      doc.nodes[id] = {
        ...base,
        heightAuto: true,
        widthAuto: true,
        text: uiText('Text'),
        fontSize: 20,
        fontWeight: 500,
        lineHeight: 1.4,
        color: '#111111',
      }
    } else {
      doc.nodes[id] = {
        ...base,
        fill: kind === 'ellipse' ? '#DDE7F0' : '#EFE6DA',
        radius: kind === 'rect' ? 16 : 0,
      }
    }
    parent.children.push(id)
  })
  select([id])
}

/** An explicit canvas gesture places the object at the pointer. Flow is opt-in via the inspector. */
function drawingArea(parentId: string | null) {
  if (!parentId) return null
  const rect = nodeRect(parentId)
  return rect && insideBorder(state.doc.nodes[parentId], rect)
}

function drawingMode(parentId: string | null) {
  const parent = parentId ? state.doc.nodes[parentId] : undefined
  return parent?.layout || parent?.grid ? { absoluteInFlex: true } : {}
}

export function createDrawnNode(
  kind: 'frame' | 'rect' | 'ellipse' | 'text',
  rect: Rect,
  parentId: string | null,
  autoWidth = false,
) {
  const id = uid(kind === 'frame' && parentId === null ? 'art_' : kind.slice(0, 3) + '_')
  const parentRect = drawingArea(parentId)
  const width = Math.max(1, Math.round(rect.width))
  const height = Math.max(1, Math.round(rect.height))
  const base: DocNode = {
    id,
    kind,
    name: kind === 'frame' ? (parentId ? uiText('Frame') : uiText('Artboard {0}', pageArtboards(state.doc, state.ui.pageId).filter((key) => state.doc.nodes[key]?.kind === 'frame').length + 1)) : kind === 'text' ? uiText('Text') : kind === 'ellipse' ? uiText('Ellipse') : uiText('Rectangle'),
    parentId,
    children: [],
    ...drawingMode(parentId),
    x: Math.round(rect.x - (parentRect?.x ?? 0)),
    y: Math.round(rect.y - (parentRect?.y ?? 0)),
    width,
    height,
    visible: true,
    clip: kind === 'frame' && parentId === null,
  }
  if (kind === 'text') {
    Object.assign(base, {
      heightAuto: true,
      widthAuto: autoWidth,
      height: Math.max(height, 28),
      text: uiText('Text'),
      fontFamily: 'Inter',
      fontSize: 20,
      fontWeight: 400,
      lineHeight: 1.4,
      color: '#111111',
    })
  } else {
    Object.assign(base, {
      fill: kind === 'frame' ? '#FFFFFF' : kind === 'ellipse' ? '#DDE7F0' : '#EFE6DA',
      radius: 0,
    })
  }
  withHistory((doc) => {
    doc.nodes[id] = base
    if (parentId) doc.nodes[parentId]?.children.push(id)
    else doc.pages.find((page) => page.id === state.ui.pageId)?.artboards.push(id)
  })
  select([id])
  setTool('select')
  if (kind === 'text') setEditing(id)
  return id
}

export function createLineNode(p1: { x: number; y: number }, p2: { x: number; y: number }, parentId: string | null) {
  const parentRect = drawingArea(parentId)
  const minX = Math.min(p1.x, p2.x)
  const minY = Math.min(p1.y, p2.y)
  const width = Math.max(1, Math.round(Math.abs(p2.x - p1.x)))
  const height = Math.max(1, Math.round(Math.abs(p2.y - p1.y)))
  const id = uid('lin_')
  withHistory((doc) => {
    doc.nodes[id] = {
      id,
      kind: 'vector',
      name: uiText('Line'),
      parentId,
      children: [],
      ...drawingMode(parentId),
      x: Math.round(minX - (parentRect?.x ?? 0)),
      y: Math.round(minY - (parentRect?.y ?? 0)),
      width,
      height,
      visible: true,
      clip: false,
      closed: false,
      stroke: '#111111',
      strokeWidth: 2,
      strokeCap: 'round',
      points: [
        { x: Math.round((p1.x - minX) * 10) / 10, y: Math.round((p1.y - minY) * 10) / 10 },
        { x: Math.round((p2.x - minX) * 10) / 10, y: Math.round((p2.y - minY) * 10) / 10 },
      ],
    }
    if (parentId) doc.nodes[parentId]?.children.push(id)
    else doc.pages.find((page) => page.id === state.ui.pageId)?.artboards.push(id)
  })
  select([id])
  setTool('select')
  return id
}

export function flipSelection(axis: 'h' | 'v') {
  const ids = state.ui.selection.filter((id) => state.doc.nodes[id] && !nodeIsLocked(state.doc, id))
  if (ids.length === 0) return
  withHistory((doc) => {
    for (const id of ids) {
      const node = doc.nodes[id]
      if (!node) continue
      if (node.kind === 'vector' && node.points?.length) {
        node.points = node.points.map((pt) => ({
          x: axis === 'h' ? node.width - pt.x : pt.x,
          y: axis === 'v' ? node.height - pt.y : pt.y,
          ...(pt.handleIn ? { handleIn: { x: axis === 'h' ? node.width - pt.handleIn.x : pt.handleIn.x, y: axis === 'v' ? node.height - pt.handleIn.y : pt.handleIn.y } } : {}),
          ...(pt.handleOut ? { handleOut: { x: axis === 'h' ? node.width - pt.handleOut.x : pt.handleOut.x, y: axis === 'v' ? node.height - pt.handleOut.y : pt.handleOut.y } } : {}),
        }))
      } else if (axis === 'h') {
        node.flipX = !node.flipX || undefined
      } else {
        node.flipY = !node.flipY || undefined
      }
    }
  })
  showToast(axis === 'h' ? uiText("Flipped horizontally") : uiText("Flipped vertically"))
}

export function convertToVector() {
  const id = state.ui.selection.length === 1 ? state.ui.selection[0] : null
  const node = id ? state.doc.nodes[id] : null
  if (!node || (node.kind !== 'rect' && node.kind !== 'ellipse') || nodeIsLocked(state.doc, node.id)) {
    showToast(uiText("Select a rectangle or ellipse first"))
    return null
  }
  const w = Math.max(1, node.width)
  const h = Math.max(1, node.height)
  const points: VectorPoint[] = node.kind === 'ellipse'
    ? (() => {
        const kx = w * 0.276
        const ky = h * 0.276
        return [
          { x: w / 2, y: 0, handleIn: { x: w / 2 - kx, y: 0 }, handleOut: { x: w / 2 + kx, y: 0 } },
          { x: w, y: h / 2, handleIn: { x: w, y: h / 2 - ky }, handleOut: { x: w, y: h / 2 + ky } },
          { x: w / 2, y: h, handleIn: { x: w / 2 + kx, y: h }, handleOut: { x: w / 2 - kx, y: h } },
          { x: 0, y: h / 2, handleIn: { x: 0, y: h / 2 + ky }, handleOut: { x: 0, y: h / 2 - ky } },
        ]
      })()
    : [
        { x: 0, y: 0 },
        { x: w, y: 0 },
        { x: w, y: h },
        { x: 0, y: h },
      ]
  withHistory((doc) => {
    const n = doc.nodes[node.id]
    if (!n) return
    n.kind = 'vector'
    n.points = points
    n.closed = true
    delete n.radius
    delete n.radiusCorners
  })
  setPathEdit({ nodeId: node.id, pointIndex: null })
  showToast(uiText("Converted to vector path"))
  return node.id
}

export function togglePathPointSmooth(nodeId: string, index: number) {
  const node = state.doc.nodes[nodeId]
  const pts = node?.points
  if (!pts || !pts[index] || nodeIsLocked(state.doc, nodeId)) return
  withHistory((doc) => {
    const target = doc.nodes[nodeId]?.points?.[index]
    const list = doc.nodes[nodeId]?.points
    if (!target || !list) return
    if (target.handleIn || target.handleOut) {
      delete target.handleIn
      delete target.handleOut
    } else {
      const prev = list[(index - 1 + list.length) % list.length]
      const next = list[(index + 1) % list.length]
      const dx = (next.x - prev.x) * 0.2
      const dy = (next.y - prev.y) * 0.2
      target.handleIn = { x: Math.round((target.x - dx) * 10) / 10, y: Math.round((target.y - dy) * 10) / 10 }
      target.handleOut = { x: Math.round((target.x + dx) * 10) / 10, y: Math.round((target.y + dy) * 10) / 10 }
    }
  })
}

export function reverseVectorPath(nodeId: string) {
  const node = state.doc.nodes[nodeId]
  if (!node?.points?.length || nodeIsLocked(state.doc, nodeId)) return
  withHistory((doc) => {
    const target = doc.nodes[nodeId]
    if (!target?.points) return
    target.points = [...target.points].reverse().map((p) => ({
      x: p.x,
      y: p.y,
      ...(p.handleOut ? { handleIn: p.handleOut } : {}),
      ...(p.handleIn ? { handleOut: p.handleIn } : {}),
    }))
  })
  showToast(uiText("Reversed path direction"))
}

export function setPageBackground(color?: string) {
  withHistory((doc) => {
    const page = doc.pages.find((p) => p.id === state.ui.pageId)
    if (page) page.background = color || undefined
  })
}

export function resetInstanceOverrides(id: string) {
  const node = state.doc.nodes[id]
  if (!node || node.kind !== 'instance' || nodeIsLocked(state.doc, id)) return
  updateNode(id, { overrides: {} })
  showToast(uiText("Reset instance overrides"))
}

export function goToMainComponent(id: string) {
  const inst = state.doc.nodes[id]
  const compId = inst?.instanceOf
  if (!compId || !state.doc.nodes[compId]) {
    showToast(uiText("Main component not found"))
    return
  }
  focusNode(compId)
}

export function importHtmlSnippet(html: string, opts?: {
  parentId?: string | null
  motion?: boolean
  assets?: ReadonlyMap<string, string>
  imageSizes?: ReadonlyMap<string, { width: number; height: number }>
}) {
  const existingIds = new Set(Object.keys(state.doc.nodes))
  const selected = state.ui.selection.length === 1 ? state.doc.nodes[state.ui.selection[0]] : null
  const parentId = opts?.parentId !== undefined ? opts.parentId : (selected?.kind === 'frame' ? selected.id : null)
  if (parentId && (!state.doc.nodes[parentId] || nodeIsLocked(state.doc, parentId))) {
    showToast(uiText("Select an unlocked frame first"))
    return [] as string[]
  }
  const parentSize = parentId ? contentBox(state.doc, parentId, nodeRect(parentId)) : undefined
  if (parentSize && !parentSize.dir) {
    parentSize.dir = 'column'
    parentSize.crossAlign = 'stretch'
  }
  const parsed = parseHtmlToDocNodes(html, { parentId, existingIds, parentSize, imageSizes: opts?.imageSizes }, opts?.assets)
  // A clipboard does not carry the local files referenced in a page. Let the
  // user resolve them before creating any layers or adding an undo entry.
  if (!opts?.assets && linkedImages(parsed.nodes).length) {
    setUI({ htmlImportOpen: true, pastedHtml: html })
    return [] as string[]
  }
  if (parsed.rootIds.length === 0) {
    showToast(uiText("No HTML elements found to import"))
    return [] as string[]
  }
  withHistory((doc) => {
    Object.assign(doc.nodes, parsed.nodes)
    if (opts?.motion !== false) autoMotion(doc.nodes, parsed.rootIds)
    if (parentId && doc.nodes[parentId]) {
      const parent = doc.nodes[parentId]
      if (!parent.layout && !parent.grid) {
        for (const id of parent.children) doc.nodes[id].absoluteInFlex = true
        parent.layout = { direction: 'column', gap: 0, padding: 0, mainAlign: 'start', crossAlign: 'stretch' }
      }
      parent.children.push(...parsed.rootIds)
    } else {
      const page = usablePage(doc, state.ui.pageId)
      const boards = (page?.artboards ?? []).map((aid) => doc.nodes[aid]).filter(Boolean)
      let nextX = boards.length ? Math.max(...boards.map((b) => b.x + b.width)) + 80 : 0
      const baseY = boards.length ? Math.min(...boards.map((b) => b.y)) : 0
      for (const rid of parsed.rootIds) {
        const rn = doc.nodes[rid]
        if (!rn) continue
        rn.parentId = null
        rn.x = nextX
        rn.y = baseY
        nextX += rn.width + 80
        page?.artboards.push(rid)
      }
    }
  })
  select(parsed.rootIds)
  requestAnimationFrame(zoomToSelection)
  showToast(uiText("Imported {0} layers", Object.keys(parsed.nodes).length))
  return parsed.rootIds
}

export function restoreRevisionDoc(doc: Doc) {
  withHistory((cur) => {
    cur.pages = structuredClone(doc.pages)
    cur.nodes = structuredClone(doc.nodes)
    cur.tokens = doc.tokens ? structuredClone(doc.tokens) : undefined
    cur.comments = doc.comments ? structuredClone(doc.comments) : undefined
  })
  const pageId = usablePage(state.doc, state.ui.pageId)?.id ?? ''
  setState({ ...state, ui: { ...state.ui, pageId, selection: [], historyOpen: false } })
  requestAnimationFrame(() => zoomToFit())
  showToast(uiText("Revision restored"))
}

/** Only visible, editable frames can own new canvas layers. */
export function artboardAt(world: { x: number; y: number }): string | null {
  const roots = pageArtboards(state.doc, state.ui.pageId)
  for (let i = roots.length - 1; i >= 0; i--) {
    const node = state.doc.nodes[roots[i]]
    if (node?.kind !== 'frame' || !node.visible || node.locked) continue
    const r = nodeRect(node.id)
    if (r && world.x >= r.x && world.x <= r.x + r.width && world.y >= r.y && world.y <= r.y + r.height) return node.id
  }
  return null
}

export function addImage(src: string, naturalWidth: number, naturalHeight: number, point?: { x: number; y: number }, name = uiText('Image')) {
  const center = viewportCenter()
  const world = point ?? {
    x: (center.x - state.camera.x) / state.camera.scale,
    y: (center.y - state.camera.y) / state.camera.scale,
  }
  const parentId = artboardAt(world)
  const parentRect = drawingArea(parentId)
  const maxWidth = Math.max(32, Math.min(480, (parentRect?.width ?? 512) - 32))
  const maxHeight = Math.max(32, Math.min(480, (parentRect?.height ?? 512) - 32))
  const ratio = Math.min(1, maxWidth / Math.max(1, naturalWidth), maxHeight / Math.max(1, naturalHeight))
  const width = Math.max(1, Math.round(naturalWidth * ratio))
  const height = Math.max(1, Math.round(naturalHeight * ratio))
  const id = uid('ima_')
  withHistory((doc) => {
    doc.nodes[id] = {
      id,
      kind: 'image',
      name,
      parentId,
      children: [],
      ...drawingMode(parentId),
      x: Math.round(world.x - (parentRect?.x ?? 0) - width / 2),
      y: Math.round(world.y - (parentRect?.y ?? 0) - height / 2),
      width,
      height,
      visible: true,
      clip: true,
      imageSrc: src,
      imageFit: 'fill',
    }
    if (parentId) doc.nodes[parentId].children.push(id)
    else doc.pages.find((page) => page.id === state.ui.pageId)?.artboards.push(id)
  })
  select([id])
  return id
}

export async function importImageFile(file: File, replaceId?: string, world?: { x: number; y: number }) {
  if (!file.type.startsWith('image/')) {
    showToast(uiText("Choose an image file"))
    return null
  }
  const dest = activeDocId
  const page = state.ui.pageId
  try {
    const { src, width, height } = await storeImage(file)
    if (activeDocId !== dest || page !== state.ui.pageId || (replaceId && (state.doc.nodes[replaceId]?.kind !== 'image' || nodeIsLocked(state.doc, replaceId)))) {
      showToast(uiText("The file or layer changed. Choose the picture again."))
      return null
    }
    if (replaceId) {
      updateNode(replaceId, { imageSrc: src, name: file.name, imageGen: undefined })
      showToast(uiText("Image replaced"))
      return replaceId
    }
    const name = world ? file.name.replace(/\.[a-z0-9]+$/i, '') || 'Image' : 'Image'
    const id = addImage(src, width, height, world, name)
    if (id) showToast(uiText("Image inserted"))
    return id
  } catch {
    showToast(uiText("Could not read this image"))
    return null
  }
}

/** Paper "Extract colors": median-cut the image into a palette frame below it. */
export async function extractImageColors(nodeId: string, count = 5) {
  const original = state.doc.nodes[nodeId]
  if (original?.kind !== 'image' || !original.imageSrc || nodeIsLocked(state.doc, nodeId)) return
  const dest = activeDocId
  const pageId = state.ui.pageId
  const img = new Image()
  img.crossOrigin = 'anonymous'
  try {
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve()
      img.onerror = () => reject(new Error('decode'))
      img.src = original.imageSrc!
    })
  } catch {
    showToast(uiText("Could not read this image"))
    return
  }
  const node = state.doc.nodes[nodeId]
  if (activeDocId !== dest || state.ui.pageId !== pageId || node?.kind !== 'image' ||
      node.imageSrc !== original.imageSrc || nodeIsLocked(state.doc, nodeId)) return
  const size = 48
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = size
  const g = canvas.getContext('2d')
  if (!g) return
  let data: Uint8ClampedArray
  try {
    g.drawImage(img, 0, 0, size, size)
    data = g.getImageData(0, 0, size, size).data
  } catch {
    showToast(uiText("Could not read this image"))
    return
  }
  const pixels: [number, number, number][] = []
  for (let i = 0; i < data.length; i += 16) {
    if (data[i + 3] > 128) pixels.push([data[i], data[i + 1], data[i + 2]])
  }
  if (pixels.length === 0) {
    showToast(uiText("No visible colors in this image"))
    return
  }

  // Median-cut quantization.
  type Box = [number, number, number][]
  const boxes: Box[] = [pixels]
  while (boxes.length < count) {
    boxes.sort((a, b) => range(b) - range(a))
    const box = boxes.shift()
    if (!box || box.length < 2 || !range(box)) {
      if (box) boxes.push(box)
      break
    }
    const ch = widestChannel(box)
    box.sort((a, b) => a[ch] - b[ch])
    boxes.push(box.slice(0, box.length >> 1), box.slice(box.length >> 1))
  }
  const colors = [...new Set(boxes.map((box) => {
    const n = box.length || 1
    const c = box.reduce((acc, p) => [acc[0] + p[0], acc[1] + p[1], acc[2] + p[2]], [0, 0, 0])
    return `#${((1 << 24) | (Math.round(c[0] / n) << 16) | (Math.round(c[1] / n) << 8) | Math.round(c[2] / n)).toString(16).slice(1)}`
  }))]
  function range(box: Box) {
    return Math.max(...[0, 1, 2].map((ch) => Math.max(...box.map((p) => p[ch])) - Math.min(...box.map((p) => p[ch]))))
  }
  function widestChannel(box: Box) {
    const ranges = [0, 1, 2].map((ch) => Math.max(...box.map((p) => p[ch])) - Math.min(...box.map((p) => p[ch])))
    return ranges.indexOf(Math.max(...ranges))
  }

  // Use the actual layout box, since flow children often have x/y = 0.
  // Keep the palette out of flow and inside the parent if it clips content.
  const parentId = node.parentId
  const bounds = drawingArea(parentId)
  const clip = parentId && state.doc.nodes[parentId].clip ? bounds : null
  const rect = nodeRect(nodeId)
  if (!rect) return
  const sw = clip ? Math.max(1, Math.min(64, Math.floor(clip.width / colors.length), Math.floor(clip.height))) : 64
  let x = rect.x - (bounds?.x ?? 0)
  let y = rect.y - (bounds?.y ?? 0) + rect.height + 16
  if (clip) {
    x = Math.max(0, Math.min(x, clip.width - sw * colors.length))
    if (y + sw > clip.height) {
      const above = rect.y - clip.y - sw - 16
      y = above >= 0 ? above : Math.max(0, clip.height - sw)
    }
  }
  const frameId = uid('frm_')
  withHistory((doc) => {
    doc.nodes[frameId] = {
      id: frameId,
      kind: 'frame',
      name: uiText('Palette'),
      parentId,
      children: [],
      ...drawingMode(parentId),
      layout: { direction: 'row', gap: 0, padding: 0, mainAlign: 'start', crossAlign: 'stretch' },
      x, y,
      width: sw * colors.length,
      height: sw,
      visible: true,
      clip: true,
      radius: 8,
      fills: [{ type: 'solid', color: '#000000', isVisible: true }],
    }
    colors.forEach((color, i) => {
      const rid = uid('rct_')
      doc.nodes[rid] = {
        id: rid,
        kind: 'rect',
        name: color,
        parentId: frameId,
        children: [],
        x: i * sw,
        y: 0,
        sizing: { w: 'fill', h: 'fill' },
        width: sw,
        height: sw,
        visible: true,
        clip: false,
        fills: [{ type: 'solid', color, isVisible: true }],
      }
      doc.nodes[frameId].children.push(rid)
    })
    const parent = parentId ? doc.nodes[parentId] : null
    if (parent) {
      const at = parent.children.indexOf(nodeId)
      parent.children.splice(at + 1, 0, frameId)
    } else {
      const page = doc.pages.find((p) => p.id === state.ui.pageId)
      const at = page?.artboards.indexOf(nodeId) ?? -1
      if (page && at >= 0) page.artboards.splice(at + 1, 0, frameId)
    }
  })
  select([frameId])
  showToast(uiText("Extracted {0} colors", colors.length))
}

/** Paper file-drop: places an image at the drop point, parenting into the artboard under it. */
export function importImageFileAt(file: File, world: { x: number; y: number }) {
  return importImageFile(file, undefined, world)
}

export function insertSvg(design: SvgDesign, options: { editable?: boolean; target?: string; motion?: boolean; name?: string; fitSource?: string } = {}) {
  const { target, editable, motion, name } = options
  const previous = target ? state.doc.nodes[target] : null
  if (target && (!previous || previous.kind !== 'image' || nodeIsLocked(state.doc, target))) {
    showToast(uiText("Select an unlocked SVG image"))
    return null
  }
  const id = target ?? uid('svg_')
  const picked = state.doc.nodes[state.ui.selection[0]]
  const parentId = picked?.kind === 'frame' && !nodeIsLocked(state.doc, picked.id) ? picked.id : currentArtboardId()
  const box = parentId ? insideBorder(state.doc.nodes[parentId], nodeRect(parentId)!) : null
  if (options.fitSource && box && !previous) {
    const scale = Math.min(Math.round(box.width) / design.width, Math.round(box.height) / design.height)
    if (scale > 0 && scale < 1) design = inspectSvg(options.fitSource, { width: design.width * scale, height: design.height * scale }, true)
  }
  const center = viewportCenter()
  const x = (box ? box.width / 2 : (center.x - state.camera.x) / state.camera.scale) - design.width / 2
  const y = (box ? box.height / 2 : (center.y - state.camera.y) / state.camera.scale) - design.height / 2
  withHistory((doc) => {
    const node: DocNode = doc.nodes[id] = previous ? doc.nodes[id] : {
      id, kind: 'image', name: name || 'SVG', parentId, children: [],
      x: Math.round(x), y: Math.round(y), width: design.width, height: design.height, visible: true, clip: true,
      flexShrink: 0, imageFit: 'contain',
    }
    node.imageSrc = design.src
    if (editable && design.layers.length) unpackSvg(doc.nodes, node, design.layers, () => uid('vec_'))
    if (motion && !previous) node.animations = [{ preset: 'scale', amount: 7, duration: 0.85 }]
    if (previous) return
    if (parentId) doc.nodes[parentId].children.push(id)
    else doc.pages.find((page) => page.id === state.ui.pageId)?.artboards.push(id)
  })
  select([id])
  setTool('select')
  showToast(previous ? uiText("SVG updated") : uiText("SVG inserted"))
  return id
}

function insertSvgFromClipboard(markup: string) {
  try {
    return insertSvg(inspectSvg(markup), { editable: true })
  } catch {
    showToast(uiText("Could not read this SVG. Check the markup in Create SVG."))
    return null
  }
}

export function chooseImage(replaceId?: string) {
  const dest = activeDocId
  const page = state.ui.pageId
  const input = document.createElement('input')
  input.type = 'file'
  input.accept = 'image/*'
  input.style.display = 'none'
  document.body.appendChild(input)
  input.oncancel = () => input.remove()
  input.onchange = () => {
    const file = input.files?.[0]
    if (file && dest === activeDocId && page === state.ui.pageId) void importImageFile(file, replaceId)
    input.remove()
  }
  input.click()
}

export function currentArtboardId(): string | null {
  const fromSelection = state.ui.selection[0]
  if (fromSelection) {
    let node = state.doc.nodes[fromSelection]
    while (node?.parentId) node = state.doc.nodes[node.parentId]
    if (node?.kind === 'frame' && !node.locked && node.visible) return node.id
  }
  const ids = pageArtboards(state.doc, state.ui.pageId)
  for (let i = ids.length - 1; i >= 0; i--) {
    const node = state.doc.nodes[ids[i]]
    if (node?.kind === 'frame' && node.visible && !node.locked) return node.id
  }
  return null
}

export function renameNode(id: string, name: string) {
  const trimmed = name.trim()
  if (!trimmed) return
  updateNode(id, { name: trimmed })
}

/* ------------------------------------------------------------------ */
/* geometry helpers                                                    */
/* ------------------------------------------------------------------ */

export function documentRect(doc: Doc, id: string): Rect | null {
  const node = doc.nodes[id]
  if (!node) return null
  let x = node.x
  let y = node.y
  let parentId = node.parentId
  while (parentId) {
    const parent = doc.nodes[parentId]
    if (!parent) break
    x += parent.x
    y += parent.y
    parentId = parent.parentId
  }
  return { x, y, width: node.width, height: node.height }
}

export function layoutRect(id: string): Rect | null {
  return layoutBox(id) ?? nodeRect(id)
}

export function nodeRect(id: string): Rect | null {
  const measured = measureMap.get(id)
  if (measured) return measured
  const node = state.doc.nodes[id]
  if (!node) return null
  let x = node.x
  let y = node.y
  let parentId = node.parentId
  while (parentId) {
    const parent = state.doc.nodes[parentId]
    if (!parent) break
    x += parent.x
    y += parent.y
    parentId = parent.parentId
  }
  return { x, y, width: node.width, height: node.height }
}

export function selectionBounds(ids = state.ui.selection): Rect | null {
  const rects = ids.map((id) => nodeRect(id)).filter((r): r is Rect => !!r)
  return unionRects(rects)
}

/* ------------------------------------------------------------------ */
/* camera actions                                                      */
/* ------------------------------------------------------------------ */

export function viewportCenter() {
  const { viewport } = state
  return {
    x: viewport.left + (viewport.width - viewport.left - viewport.right) / 2,
    y: viewport.top + (viewport.height - viewport.top - viewport.bottom) / 2,
  }
}

export function zoomTo(scale: number, anchor = viewportCenter()) {
  setCamera(zoomAtPoint(state.camera, anchor, clampScale(scale)))
}

export function zoomByStep(direction: 1 | -1) {
  zoomTo(stepZoom(state.camera.scale, direction))
}

export function zoomToFit() {
  const rects: Rect[] = []
  for (const id of pageArtboards(state.doc, state.ui.pageId)) {
    const rect = nodeRect(id)
    if (rect) rects.push(rect)
  }
  const bounds = unionRects(rects)
  if (!bounds) {
    setCamera({ ...viewportCenter(), scale: 1 })
    return
  }
  fitBoundsTo(bounds, 50)
}

export function zoomToSelection() {
  const bounds = selectionBounds()
  if (!bounds) {
    zoomToFit()
    return
  }
  fitBoundsTo(bounds, 120)
}

function fitBoundsTo(bounds: Rect, padding = 72) {
  const { viewport } = state
  setCamera(
    fitBounds(bounds, {
      width: viewport.width,
      height: viewport.height,
      left: viewport.left,
      right: viewport.right,
      top: viewport.top,
      bottom: viewport.bottom,
    }, padding),
  )
}

function rootNodeId(id: string) {
  let node = state.doc.nodes[id]
  if (!node) return null
  while (node.parentId) {
    const parent = state.doc.nodes[node.parentId]
    if (!parent) break
    node = parent
  }
  return node.id
}

/** Selects a layer and frames the artboard that contains it. */
export function focusNode(id: string) {
  const node = state.doc.nodes[id]
  if (!node) return false
  const pageId = pageOfNode(state.doc, id)
  if (pageId && pageId !== state.ui.pageId) switchPage(pageId)
  select([id])
  const rootId = node.parentId === null ? id : rootNodeId(id)
  const bounds = (rootId ? nodeRect(rootId) : null) ?? nodeRect(id)
  if (bounds) fitBoundsTo(bounds, 96)
  return true
}

/** Resolves a shared link: switches page, then selects and frames the node. */
export function applyLinkTarget(target: { pageId: string | null; nodeId: string | null }, fitPage = true) {
  const pageId =
    target.pageId && state.doc.pages.some((page) => page.id === target.pageId)
      ? target.pageId
      : target.nodeId
        ? pageOfNode(state.doc, target.nodeId)
        : null
  if (pageId && pageId !== state.ui.pageId) switchPage(pageId)
  if (target.nodeId && focusNode(target.nodeId)) return
  if (fitPage) zoomToFit()
}

/* ------------------------------------------------------------------ */
/* persistence                                                         */
/* ------------------------------------------------------------------ */

let saveTimer: number | undefined
export function startPersistence() {
  let previous = state.doc
  const unsubscribe = subscribe(() => {
    if (previous === state.doc) return
    previous = state.doc
    if (saveTimer) window.clearTimeout(saveTimer)
    saveTimer = window.setTimeout(persistNow, 400)
  })
  // Capture the latest canvas state before sending any earlier queued revision.
  const saveAll = () => {
    persistAndPush()
    flushPendingPushes()
  }
  const saveHidden = () => { if (document.visibilityState === 'hidden') saveAll() }
  window.addEventListener('pagehide', saveAll)
  document.addEventListener('visibilitychange', saveHidden)
  return () => {
    unsubscribe()
    window.removeEventListener('pagehide', saveAll)
    document.removeEventListener('visibilitychange', saveHidden)
  }
}

/** Adopt a server-side revision (MCP or another tab) without a reload. */
export function applyExternalDoc(doc: Doc) {
  if (!doc || !Array.isArray(doc.pages) || !doc.nodes) return
  transactionStart = null
  undoStack.length = 0
  redoStack.length = 0
  const pageId = usablePage(doc, state.ui.pageId)?.id ?? ''
  const previous = pageArtboards(state.doc, state.ui.pageId)
  const next = pageArtboards(doc, pageId)
  // Keep the user's zoom while the agent edits a layer. Fit a new page or the first drawing.
  const refit = pageId !== state.ui.pageId || !previous.some((id) => next.includes(id))
  for (const id of pageCameras.keys()) if (!doc.pages.some((p) => p.id === id)) pageCameras.delete(id)
  setState({
    ...state,
    doc,
    ui: {
      ...state.ui,
      pageId,
      selection: state.ui.selection.filter((id) => doc.nodes[id]),
      hoverId: null,
      dropTargetId: null,
      editingId: null,
      pathEdit: null,
      marquee: null,
    },
  })
  if (refit) requestAnimationFrame(zoomToFit)
}

let storageFullToastShown = false
subscribeConnectionStatus(() => {
  if (storageFullToastShown || !isLocalStorageFull()) return
  storageFullToastShown = true
  showToast(uiText("Browser storage is full. Showing the latest server version without a local copy."))
})

/** Start real-time SSE + screenshot bridge for external/MCP edits; call once after first render. */
export function startServerSync() {
  let reported = ''
  let timer: number | undefined
  const report = () => {
    const next = { docId: state.ui.fileBrowserVisible ? '' : currentDocId(), pageId: state.ui.pageId, nodeIds: state.ui.selection.slice(0, 200) }
    const key = JSON.stringify(next)
    if (key === reported) return
    window.clearTimeout(timer)
    timer = window.setTimeout(() => {
      reported = key
      void remote.remotePostSelection(next).catch(() => { reported = '' })
    }, 250)
  }
  subscribe(report)
  window.addEventListener('focus', () => { reported = ''; report() })
  report()
  startRemoteWatch({
    applyDoc: applyExternalDoc,
    onConflictCopy: name => showToast(document.documentElement.lang.startsWith('zh')
      ? `同一图层有其他改动。你的版本已保留为「${name}」。`
      : uiText("Concurrent changes. Your version is saved as “{0}”.", name)),
    editing: () => !!(state.ui.editingId || transactionStart || (saveTimer && JSON.stringify(state.doc) !== readDocRaw(activeDocId))),
    beforeRemoval: id => {
      if (id === activeDocId) persistNow()
    },
    onMetaChange: () => {
      if (activeDocId && !listDocs().some(d => d.id === activeDocId)) {
        closeTab(activeDocId)
        ensureScratchpad()
        leaveCanvas()
        void activateDoc(SCRATCHPAD, true)
        showToast(uiText("This file was removed on another device."))
      } else setUI({})
    },
    onScreenshotRequest: async (req) => {
      try {
        // The window showing the file goes first, background windows last.
        await new Promise((done) => window.setTimeout(done, document.hidden ? 700 : req.docId === currentDocId() ? 0 : 250))
        if (!await remote.remoteClaimScreenshot(req.requestId)) return
        const latest = await latestDoc(req.docId)
        if (!latest && req.docId !== currentDocId()) throw new Error(uiText("Requested file is unavailable."))
        const doc = previewDocument(latest ?? state.doc, req.nodeId ?? '', req.previewWidth)
        if (req.measure) {
          const from = doc
          const page = from.pages.find((p) => p.id === req.pageId) ?? from.pages.find((p) => !p.divider)
          const { measureLayers } = await import('./snapshot')
          const rects = await measureLayers(from, req.nodeId ? [req.nodeId] : page?.artboards ?? [], req.includeShaders, req.sampleContrast)
          await remote.remotePostScreenshot(req.requestId, rects ? { ok: true, rects, previewWidth: req.previewWidth, sampleContrast: req.sampleContrast } : { ok: false, error: 'nothing to measure' })
          return
        }
        const res = await renderScreenshotPngDataUrl({ doc, nodeId: req.nodeId, pageId: req.pageId, scale: req.scale ?? 2 })
        await remote.remotePostScreenshot(
          req.requestId,
          res ? { ok: true, ...res, previewWidth: req.previewWidth } : { ok: false, error: 'nothing to render' },
        )
      } catch (err) {
        await remote.remotePostScreenshot(req.requestId, { ok: false, error: String(err) }).catch(() => {})
      }
    },
  })
}

export function resetDocument() {
  const sample = buildSampleDoc()
  withHistory((doc) => {
    doc.pages = sample.pages
    doc.nodes = sample.nodes
  })
  pageCameras.clear()
  select([])
  setState({ ...state, ui: { ...state.ui, pageId: sample.pages[0].id } })
  zoomToFit()
}

/* ------------------------------------------------------------------ */
/* multi-file project layer (Paper file browser)                       */
/* ------------------------------------------------------------------ */

function persistNow() {
  if (!saveTimer) return
  window.clearTimeout(saveTimer)
  saveTimer = undefined
  if (!activeDocId) return
  try {
    const raw = JSON.stringify(state.doc)
    if (raw !== readDocRaw(activeDocId)) writeDocRaw(activeDocId, raw)
  } catch {
    showToast(uiText("Could not save changes. Check available storage."))
  }
}

function persistAndPush() {
  persistNow()
  flushDoc(activeDocId)
}

/** Nothing drawn while the next file loads may go to a removed one. */
function leaveCanvas() {
  activeDocId = ''
  clearCurrentDoc()
  setUI({ fileBrowserVisible: true })
}

type FileTarget = { pageId: string | null; nodeId: string | null }
let fileRequest = 0

async function activateDoc(id: string, stayOnDashboard = false, target?: FileTarget) {
  const request = ++fileRequest
  const ready = readyToOpen(id)
  if (ready !== true) await ready
  if (request !== fileRequest) return
  if (id === SCRATCHPAD) ensureScratchpad()
  const doc = loadDoc(id)
  if (!doc || !listDocs().some((d) => d.id === id && !d.trashed)) {
    showToast(uiText("Could not open this file"))
    return
  }
  persistAndPush()
  activeDocId = id
  transactionStart = null
  setCurrentDocId(id)
  if (!stayOnDashboard) ensureTab(id)
  pageCameras.clear()
  undoStack.length = 0
  redoStack.length = 0
  const pageId = usablePage(doc)?.id ?? ''
  setState({
    ...state,
    doc,
    camera: { ...viewportCenter(), scale: 1 },
    ui: {
      ...state.ui,
      pageId,
      tool: 'select',
      panelTab: 'design',
      searchOpen: false,
      selection: [],
      hoverId: null,
      dropTargetId: null,
      editingId: null,
      renamingNodeId: null,
      renamingPageId: null,
      pathEdit: null,
      pen: null,
      marquee: null,
      fileBrowserVisible: stayOnDashboard,
      htmlImportOpen: false,
      pastedHtml: undefined,
      compactPanel: null,
      imagePanel: false,
      svgPanel: null,
      reviewOpen: false,
      videoOpen: false,
      shadersOpen: false,
      historyOpen: false,
    },
  })
  if (ready === true && !stayOnDashboard) refreshActiveDoc()
  requestAnimationFrame(() => {
    if (request !== fileRequest) return
    if (target) applyLinkTarget(target)
    else zoomToFit()
  })
}

export function toggleFileBrowser(open?: boolean) {
  fileRequest++
  const visible = open ?? !state.ui.fileBrowserVisible
  if (!visible && !activeDocId) return
  if (visible) persistAndPush()
  else ensureTab(activeDocId)
  setUI({ fileBrowserVisible: visible, uiVisible: true, spaceDown: false, measure: false, compactPanel: null })
}

export function openFile(id: string, target?: FileTarget) {
  if (id === SCRATCHPAD) ensureScratchpad()
  if (id !== SCRATCHPAD && listDocs().some((d) => d.id === id && d.trashed)) return
  if (id === activeDocId) {
    ++fileRequest
    toggleFileBrowser(false)
    refreshActiveDoc()
    if (target) applyLinkTarget(target)
    return
  }
  return activateDoc(id, false, target)
}

export function createFile(name = uiText('Untitled'), doc = blankDoc(), folderId?: string) {
  persistNow()
  const meta = createDocMeta(name, doc, folderId)
  void activateDoc(meta.id)
}

/** A save always sends the body, so fetch the latest one before changing anything about the file. */
async function changeFile(id: string, change: () => void, failed = uiText("Could not sync file")) {
  const ready = ensureBody(id)
  if (ready !== true) await ready
  if (!readDocRaw(id)) return showToast(failed)
  change()
  setUI({})
}

export function renameFile(id: string, name: string) {
  return changeFile(id, () => renameDocMeta(id, name))
}

export function moveFile(id: string, folderId?: string) {
  return changeFile(id, () => moveDocToFolder(id, folderId))
}

export function duplicateFile(id: string) {
  persistNow()
  if (id === SCRATCHPAD) ensureScratchpad()
  return changeFile(id, () => duplicateDocMeta(id))
}

export function deleteFile(id: string) {
  if (id === SCRATCHPAD) return
  persistNow()
  return changeFile(id, () => {
    const dashboard = state.ui.fileBrowserVisible
    const remaining = closeTab(id)
    ensureScratchpad()
    const fallback = trashDocMeta(id)
    if (id !== activeDocId) return
    const others = [...remaining.reverse(), fallback, SCRATCHPAD].filter((other) => other !== null)
    const next = others.find((other) => readDocRaw(other) && listDocs().some((d) => d.id === other && !d.trashed))
    if (!next) leaveCanvas()
    void activateDoc(next ?? others[0], dashboard || !next)
  })
}

export function restoreFile(id: string) {
  // Archived documents are listed without their content on a fresh device.
  return changeFile(id, () => restoreDocMeta(id), uiText("Could not restore this file"))
}

export function purgeFile(id: string) {
  purgeDocMeta(id)
  setUI({})
}

export async function importFileJson(): Promise<boolean> {
  return new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = '.json,application/json'
    input.oncancel = () => resolve(false)
    input.onchange = async () => {
      const file = input.files?.[0]
      if (!file) return resolve(false)
      try {
        const doc = normalizeDoc(JSON.parse(await file.text()))
        if (!doc || !isValidDesignTree(doc)) {
          showToast(uiText("Choose a PAC Design JSON file with a valid layer tree"))
          return resolve(false)
        }
        createFile(file.name.replace(/\.json$/i, '') || uiText('Imported'), doc)
        resolve(true)
      } catch {
        showToast(uiText("Could not import this JSON file"))
        resolve(false)
      }
    }
    input.click()
  })
}
