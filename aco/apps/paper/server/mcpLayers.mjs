import { z } from 'zod'
import { saveAsset } from './assets.mjs'
import { namingReport } from './shared/layerNames.mjs'
import { replaceImageSource } from './shared/shaderFill.mjs'
import { getSelection, requestLayerRects } from './bridge.mjs'
import * as store from './db.mjs'
import { applyAutoLayout, bakeLayout, editableLayout, gridFromFrame, placePins, setAxisSizing, wrapSiblings } from './shared/autoLayout.mjs'
import { layerGeometry, storedRect, topOf, worldRects } from './layoutRects.mjs'
import { dropOverridden, marginKeys, rejoinFlow } from './shared/nodeCss.mjs'
import { assertDesignTree, reaches, remapInstances } from './shared/tree.mjs'
import { previewDocument, rebasePins, resizeBox } from './shared/transform.mjs'
import { reviewDesign } from './shared/review.mjs'
import { describeLayout } from './designLayout.mjs'
import { componentLayers, detachDependents, detachInstances, instanceNode, overrideLayer, swapComponent } from './shared/instances.mjs'

const NO_WINDOW = 'No PAC Design window answered, so real positions are unknown. Open the file with pac_desktop_open(appId="pac.paper", target=docId) and call again.'
const newId = (prefix) => `${prefix}${Math.random().toString(36).slice(2, 9)}`

const distribution = z.enum(['start', 'center', 'end', 'space-between', 'space-around', 'space-evenly'])
const dimension = z.union([z.number().positive(), z.enum(['fixed', 'hug', 'fill'])]).optional()
const limit = z.number().nonnegative().nullable().optional()
const sizing = { width: dimension, height: dimension, minWidth: limit, maxWidth: limit, minHeight: limit, maxHeight: limit }
const tracks = z.union([z.number().int().positive(), z.string().trim().min(1)])
const itemAlignment = z.enum(['start', 'center', 'end', 'stretch'])
const selfAlignment = z.union([itemAlignment, z.literal('auto')])
const gridOptions = z.object({
  columns: tracks.optional(), rows: tracks.nullable().optional(),
  columnGap: z.number().nonnegative().optional(), rowGap: z.number().nonnegative().optional(),
  autoFlow: z.enum(['row', 'column', 'dense', 'column dense']).optional(),
  justifyItems: itemAlignment.optional(), alignItems: itemAlignment.optional(),
})

function trackList(value, axis) {
  if (typeof value === 'number') return `repeat(${value}, minmax(0, 1fr))`
  // Only track lists are accepted here. Leave application-specific CSS
  // properties and declarations to write_html.
  if (!value || /[;{}<>"']/.test(value) || !/^(?:\[|[\d.]|(?:min-content|max-content|auto|none)\b|(?:repeat|minmax|fit-content|calc|clamp|min|max|var)\s*\()/i.test(value)) {
    throw new Error(`Invalid grid ${axis}. Use a track count or CSS such as repeat(auto-fit, minmax(120px, 1fr)).`)
  }
  let depth = 0
  for (const c of value) {
    if (c === '(') depth++
    if (c === ')' && --depth < 0) break
  }
  if (depth || /repeat\((?!\s*(?:auto-fill|auto-fit|[1-9]\d*)\s*,)/i.test(value)) throw new Error('Invalid grid ' + axis)
  return value
}

const hasFlexOptions = (options) =>
  ['gapToken', 'direction', 'wrap', 'wrapGap', 'alignContent', 'mainAlign', 'crossAlign'].some(key => options[key] !== undefined)

function applyGrid(frame, options) {
  const { grid: settings = {}, gap } = options
  if (hasFlexOptions(options)) {
    throw new Error('Choose grid or flex options for this frame.')
  }
  if (gap < 0) throw new Error('Grid gaps cannot be negative.')
  const converted = gridFromFrame(frame, 0)
  const grid = {
    ...converted.grid, ...(gap !== undefined && { columnGap: gap, rowGap: gap }), ...settings,
  }
  if (settings.columns !== undefined) grid.columns = trackList(settings.columns, 'columns')
  if (settings.rows === null) delete grid.rows
  else if (settings.rows !== undefined) grid.rows = trackList(settings.rows, 'rows')
  if (frame.layout) frame.css = dropOverridden(frame.css, { layout: undefined })
  Object.assign(frame, converted, { grid })
}

function placeGridItem(node, item) {
  for (const [line, span, key, count] of [['column', 'colSpan', 'gridColumn', 'gridColSpan'], ['row', 'rowSpan', 'gridRow', 'gridRowSpan']]) {
    if (item[line] === undefined && item[span] === undefined) continue
    if (item[line] && item[span]) throw new Error('Choose ' + line + ' or ' + span)
    node[key] = item[line] || undefined
    node[count] = item[span] > 1 ? item[span] : undefined
    node.css = dropOverridden(node.css, { [key]: node[key] })
  }
  for (const key of ['alignSelf', 'justifySelf']) {
    if (!item[key]) continue
    const value = item[key] === 'auto' ? undefined : item[key]
    if (key === 'alignSelf') {
      node.alignSelf = value
      if (node.css) delete node.css.alignSelf
    } else node.css = { ...node.css, justifySelf: value }
    if (node.css) delete node.css.placeSelf
  }
}

function applySizing(doc, node, rect, options) {
  const parent = doc.nodes[node.parentId]
  const flow = !!(parent?.layout || parent?.grid) && !node.absoluteInFlex
  for (const [dim, axis] of [['width', 'w'], ['height', 'h']]) {
    const value = options[dim]
    if (value === undefined) continue
    const mode = typeof value === 'number' ? 'fixed' : value
    if (mode === 'fill' && !flow) throw new Error('fill requires a child in flex or grid flow: ' + node.id)
    if (mode === 'hug' && !node.layout && !node.grid && node.kind !== 'text') throw new Error('hug requires text or a layout container: ' + node.id)
    if (mode === 'fixed') resizeBox(doc, node, rect, { [dim]: typeof value === 'number' ? value : rect[dim] })
    else setAxisSizing(node, axis, mode, rect[dim], flow)
  }
  for (const key of ['minWidth', 'minHeight', 'maxWidth', 'maxHeight']) {
    const value = options[key]
    if (value === null) { if (node.css) delete node.css[key] }
    else if (value !== undefined) node.css = { ...node.css, [key]: value + 'px' }
  }
}

function nodeOf(doc, id) {
  const node = Object.hasOwn(doc.nodes, id) && doc.nodes[id]
  if (!node) throw new Error(`node not found: ${id}`)
  return node
}

export function editableLayer(doc, id, { frame = false, unlocking = false } = {}) {
  const node = nodeOf(doc, id)
  for (let at = unlocking ? doc.nodes[node.parentId] : node; at; at = doc.nodes[at.parentId]) {
    if (at.locked) throw new Error('Layer is locked. Unlock ' + at.id + ' first.')
    if (!at.parentId) break
  }
  if (frame && node.kind !== 'frame') throw new Error('The parent must be a frame.')
  return node
}

/** 整理图层、放图片、看选中内容和自检的工具。 */
export function registerLayerTools(server, { text, load, clone, subtree, resolvePage, contentBox }) {
  const pageOf = (doc, id) => doc.pages.find((p) => p.artboards?.includes(topOf(doc, id)))
  const detach = (doc, id) => {
    const parent = doc.nodes[doc.nodes[id].parentId]
    if (parent) parent.children = parent.children.filter((c) => c !== id)
    else for (const p of doc.pages) p.artboards = (p.artboards ?? []).filter((a) => a !== id)
  }
  const attach = (doc, id, parentId, index, page) => {
    const list = parentId ? nodeOf(doc, parentId).children : page.artboards
    list.splice(index === undefined ? list.length : Math.max(0, Math.min(index, list.length)), 0, id)
    doc.nodes[id].parentId = parentId ?? null
  }

  server.registerTool(
    'get_selection',
    {
      title: 'Get what the user selected',
      description: 'The active document, page and selection. Call first for “this”, “the selected one”, “选中的” or “这里”. By default x/y/width/height use browser layout relative to the parent. Check layoutSource before relying on the sizes.',
      inputSchema: { measure: z.boolean().optional().describe('Set false for stored geometry without contacting the canvas.') },
    },
    async ({ measure = true }) => {
      const now = getSelection()
      const record = now && store.getDoc(now.docId)
      if (!record) return text({ open: false, note: 'No design is open in a PAC Design window.' })
      const nodes = now.nodeIds.map((id) => record.doc.nodes[id]).filter(Boolean)
      const measured = measure ? await worldRects(now.docId, record.doc, nodes.map(n => n.id), 3000) : new Map()
      if (measured.size && store.getMeta(now.docId)?.rev !== record.rev) throw new Error('The file changed while measuring. Read the selection again.')
      return text({
        open: true, docId: now.docId, name: record.name, pageId: now.pageId, rev: record.rev,
        selected: nodes.map((n) => {
          const { bounds, worldBounds, layoutSource } = layerGeometry(record.doc, n, measured)
          return {
            id: n.id, kind: n.kind, name: n.name, artboardId: topOf(record.doc, n.id), ...bounds, worldBounds, layoutSource,
            ...(n.text ? { text: n.text.slice(0, 200) } : {}), ...(n.layout ? { layout: n.layout.direction } : {}), children: n.children?.length ?? 0,
          }
        }),
      })
    },
  )

  server.registerTool(
    'manage_components',
    {
      title: 'Create and edit linked components',
      description: 'Mark a frame (create), instantiate it, override individual layers on a copy, swap to a new component, reset, detach, or unmark the main component. Swap carries over matching layers with unique names and kinds. Returned layer IDs refer to the main component.',
      inputSchema: {
        id: z.string(), nodeId: z.string().describe('Source frame for create, instantiate or unmark. Instance for other actions.'),
        action: z.enum(['create', 'instantiate', 'override', 'swap', 'reset', 'detach', 'unmark']),
        masterId: z.string().optional().describe('Replacement component for swap.'),
        parentId: z.string().nullable().optional().describe('Target frame for instantiate. Pass null for the top level.'),
        pageId: z.string().optional(), x: z.number().optional(), y: z.number().optional(),
        overrides: z.array(z.object({
          layerId: z.string(), text: z.string().nullable().optional(), color: z.string().min(1).nullable().optional(),
          fill: z.string().min(1).nullable().optional(), visible: z.boolean().nullable().optional(),
          slotId: z.string().min(1).nullable().optional().describe('Substitute a linked component in a child frame or nested instance. Its slot keeps its size and position. Null restores the original contents.'),
        }).strict()).optional().describe('For instantiate or override, change text, text color, shape fill, or visibility. A null property resets its value. Use only layerId to reset one layer.'),
      },
    },
    async ({ id, nodeId, action, masterId, parentId, pageId, x, y, overrides }) => {
      const record = load(id)
      const doc = clone(record.doc)
      const node = nodeOf(doc, nodeId)
      if (action !== 'instantiate') editableLayer(doc, node.id)
      if (action === 'override' && !overrides?.length) throw new Error('Pass overrides to edit this instance.')
      if (overrides && action !== 'instantiate' && action !== 'override') throw new Error('Use overrides on instantiate or override.')
      let result = node
      if (action === 'create') {
        if (node.kind !== 'frame') throw new Error('Select a frame to turn into a component.')
        node.component = true
      } else if (action === 'unmark') {
        if (!node.component) throw new Error('Select a main component.')
        detachDependents(doc, [nodeId])
        delete node.component
      } else if (action === 'instantiate') {
        if (!node.component || node.kind !== 'frame') throw new Error('Select a main component.')
        const target = parentId !== undefined ? parentId : pageId ? null : node.parentId
        const parent = target == null ? null : nodeOf(doc, target)
        const page = parent ? pageOf(doc, parent.id) : pageId ? resolvePage(doc, pageId) : pageOf(doc, nodeId)
        if (!page || (pageId && page.id !== pageId)) throw new Error('Choose a target on the requested page.')
        if (parent) {
          editableLayer(doc, parent.id)
          if (parent.kind !== 'frame' || reaches(doc.nodes, nodeId, parent.id)) throw new Error('Choose a frame outside this component.')
        }
        const same = node.parentId === target && page === pageOf(doc, nodeId)
        const left = same ? node.x + node.width + 24 : parent ? 0 : Math.max(0, ...page.artboards.map(key => doc.nodes[key].x + doc.nodes[key].width + 80))
        result = instanceNode(node, newId('ins_'), target, x ?? left, y ?? (same ? node.y : 0))
        if ((x !== undefined || y !== undefined) && (parent?.layout || parent?.grid)) result.absoluteInFlex = true
        doc.nodes[result.id] = result
        attach(doc, result.id, target, undefined, page)
      } else {
        if (node.kind !== 'instance') throw new Error('Select a linked instance.')
        if (action === 'swap') swapComponent(doc, node, masterId)
        if (action === 'reset') node.overrides = {}
        if (action === 'detach') {
          detachInstances(doc, [node.id])
          result = doc.nodes[node.id]
        }
      }
      for (const { layerId, ...patch } of overrides ?? []) overrideLayer(doc, result, layerId, Object.keys(patch).length ? patch : null)
      assertDesignTree(doc)
      const rev = store.saveDoc(id, { doc }).rev
      const sourceId = result.instanceOf ?? (result.component ? result.id : undefined)
      const layers = sourceId ? componentLayers(doc, sourceId).map(({ id, kind, name }) => ({ id, kind, name })) : undefined
      return text({ ok: true, rev, nodeId: result.id, masterId: sourceId, overrides: result.overrides, layers })
    },
  )

  server.registerTool(
    'auto_layout',
    {
      title: 'Auto layout',
      description: 'Infer a free frame or wrap related siblings into a named Auto Layout frame. Nest inside out by using the returned frameId with its siblings in the next call. Use grid:{columns:3,rowGap:12,columnGap:20} or CSS tracks for a grid. Editing gap, padding or sizes preserves the existing grid. Set child sizes and spans in items. width/height accept px, fixed (rendered size), hug or fill. For responsive rows use wrap:true, fixed width and hug height. remove:true freezes measured positions before removing flex or grid.',
      inputSchema: {
        id: z.string(),
        nodeIds: z.array(z.string()).min(1),
        remove: z.boolean().optional(),
        grid: gridOptions.optional().describe('Create or edit a grid. Columns and rows accept an equal track count or CSS. Pass rows:null for automatic rows.'),
        direction: z.enum(['row', 'column']).optional(),
        gap: z.number().optional().describe('Main gap in px. Negative overlaps.'),
        gapToken: z.string().optional().describe('Spacing token id instead of gap'),
        wrapGap: limit.describe('Space between wrapped lines in px. null links it to gap.'),
        padding: z.union([z.number().nonnegative(), z.array(z.number().nonnegative()).length(4)]).optional().describe('px, or [top, right, bottom, left]'),
        mainAlign: distribution.optional(),
        crossAlign: z.enum(['start', 'center', 'end', 'stretch', 'baseline', 'baseline-last']).optional(),
        alignContent: z.union([distribution, z.literal('stretch')]).optional(),
        wrap: z.boolean().optional(),
        name: z.string().optional(),
        ...sizing,
        items: z.array(z.object({
          nodeId: z.string(), ...sizing,
          shrink: z.boolean().optional(),
          margin: z.union([z.number(), z.array(z.number()).length(4)]).optional().describe('px, or [top, right, bottom, left]. Zero clears the item margins.'),
          alignSelf: selfAlignment.optional(), justifySelf: selfAlignment.optional(),
          colSpan: z.number().int().positive().optional(), rowSpan: z.number().int().positive().optional(),
          column: z.string().nullable().optional(), row: z.string().nullable().optional(),
        })).optional(),
      },
    },
    async ({ id, nodeIds, remove, ...options }) => {
      const record = load(id)
      const doc = clone(record.doc)
      const picked = [...new Set(nodeIds)].map((nid) => editableLayer(doc, nid))
      const page = pageOf(doc, picked[0].id)
      if (!page || picked.some((node) => pageOf(doc, node.id) !== page)) throw new Error('Pick siblings on the same page')
      if (!remove && picked.some((node) => node.parentId !== picked[0].parentId)) throw new Error('these layers have different parents. Pick siblings')
      const measured = await worldRects(id, doc, nodeIds)
      if (store.getMeta(id)?.rev !== record.rev) throw new Error('The design changed while measuring. Re-read the layers and retry.')
      const rectOf = (nid) => measured.get(nid) ?? storedRect(doc, nid)
      if (remove) {
        const frames = picked.filter((n) => n.layout || n.grid)
        if (!frames.length) throw new Error('none of these layers has auto layout')
        const required = frames.flatMap((frame) => [frame.id, ...frame.children.filter((key) => doc.nodes[key]?.visible !== false)])
        if (!required.every((key) => measured.has(key))) throw new Error(NO_WINDOW)
        for (const n of frames) bakeLayout(doc.nodes, n.id, rectOf)
        return text({ ok: true, rev: store.saveDoc(id, { doc }).rev, removed: frames.map((n) => n.id) })
      }
      const before = new Set(Object.keys(doc.nodes))
      const makeId = () => newId('fra_')
      let frame = picked.length === 1 && picked[0].kind === 'frame' ? picked[0] : null
      if (!frame) {
        const siblings = doc.nodes[picked[0].parentId]?.children ?? page.artboards
        frame = wrapSiblings(doc.nodes, siblings, nodeIds, rectOf, makeId, !options.grid)
      } else if ((frame.layout || frame.grid) && !Object.keys(options).length) {
        throw new Error('this frame already has auto layout. Pass the values to change, or remove:true')
      } else if (!frame.layout && !options.grid && (!frame.grid || hasFlexOptions(options))) {
        if (frame.grid && !measured.has(frame.id)) throw new Error(NO_WINDOW)
        applyAutoLayout(doc.nodes, frame.id, rectOf, makeId)
      }
      const { direction, gap, gapToken, wrapGap, padding, mainAlign, crossAlign, wrap, alignContent, name, items } = options
      if (options.grid || frame.grid) applyGrid(frame, options)
      const layout = editableLayout(frame)
      if (layout) {
        frame.layout = layout
        frame.css = dropOverridden(frame.css, { layout })
        if (direction) layout.direction = direction
        if (gap !== undefined) { layout.gap = gap; delete layout.gapToken }
        if (gapToken !== undefined) {
          if (gap !== undefined) throw new Error('Set gap or gapToken, not both')
          const token = doc.tokens?.find((t) => t.id === gapToken && t.type === 'spacing')
          const value = Number.parseFloat(token?.value)
          if (!Number.isFinite(value)) throw new Error('Unknown spacing token: ' + gapToken)
          layout.gap = value
          layout.gapToken = gapToken
        }
        if (wrapGap === null) delete layout.wrapGap
        else if (wrapGap !== undefined) layout.wrapGap = wrapGap
        if (mainAlign) layout.mainAlign = mainAlign
        if (crossAlign) layout.crossAlign = crossAlign
        if (wrap !== undefined) layout.wrap = wrap
        if (wrap) layout.alignContent ??= 'start'
        if (alignContent) layout.alignContent = alignContent
      }
      if (padding !== undefined) {
        const [t, r, b, l] = Array.isArray(padding) ? padding : [padding, padding, padding, padding]
        const even = t === b && l === r
        Object.assign(layout ?? frame.grid, { padding: l, paddingX: even ? l : undefined, paddingY: even ? t : undefined, paddingSides: even ? undefined : { top: t, right: r, bottom: b, left: l } })
      }
      if (name) frame.name = name
      applySizing(doc, frame, rectOf(frame.id), options)
      if (items?.length) {
        const descendants = new Set(subtree(doc, frame.id))
        for (const item of items) {
          const child = editableLayer(doc, item.nodeId)
          if (!descendants.has(child.id) || child === frame || child.absoluteInFlex) throw new Error('Choose a flow child of this layout: ' + child.id)
          const parent = doc.nodes[child.parentId]
          if (!parent.layout && !parent.grid) throw new Error('Child is outside layout flow: ' + child.id)
          applySizing(doc, child, rectOf(child.id), item)
          if (parent.grid) placeGridItem(child, item)
          else if (['row', 'column', 'colSpan', 'rowSpan', 'justifySelf'].some(key => item[key] !== undefined)) throw new Error('Choose a grid child: ' + child.id)
          else if (item.alignSelf) child.alignSelf = item.alignSelf === 'auto' ? undefined : item.alignSelf
          if (item.shrink !== undefined) child.flexShrink = item.shrink ? 1 : 0
          if (item.margin !== undefined) {
            child.css = dropOverridden(child.css, { margin: 0 })
            if (Array.isArray(item.margin)) {
              delete child.margin
              marginKeys.forEach((key, i) => { (child.css ??= {})[key] = item.margin[i] + 'px' })
            } else child.margin = item.margin
          }
        }
      }
      const { rev } = store.saveDoc(id, { doc })
      const added = Object.keys(doc.nodes).filter((nid) => nid !== frame.id && !before.has(nid))
      const seen = picked.every((n) => measured.has(n.id))
      return text({ ok: true, rev, frameId: frame.id, layout, grid: frame.grid, children: frame.children, added, naming: namingReport(doc, { nodeIds: [frame.id, ...added] }), ...(seen ? {} : { note: 'Used the stored sizes. ' + NO_WINDOW }) })
    },
  )

  server.registerTool(
    'place_image',
    {
      title: 'Place a picture',
      description: 'Put a picture into a design. Source: path (a file on this computer) or job (the id returned by pac_media_generate, once pac_llm_status says completed). With nodeId the picture fills that image, frame or shape; with parentId/pageId it becomes a new image layer. Without id it is only stored. Always returns src ("api/assets/..."), which also works in write_html: <img src="..."> or background-image:url(...). Never paste base64 into HTML.',
      inputSchema: {
        id: z.string().optional().describe('document id'),
        path: z.string().optional(),
        job: z.string().optional(),
        base64: z.string().optional().describe('Filled in by PAC from path or job'),
        mimeType: z.string().optional(),
        nodeId: z.string().optional(),
        parentId: z.string().optional(),
        pageId: z.string().optional(),
        x: z.number().optional(),
        y: z.number().optional(),
        width: z.number().positive().optional(),
        height: z.number().positive().optional(),
        radius: z.number().min(0).optional(),
        fit: z.enum(['cover', 'contain', 'fill']).optional(),
        name: z.string().optional(),
      },
    },
    async ({ id, base64, nodeId, parentId, pageId, x, y, width, height, radius, fit = 'cover', name }) => {
      if (!base64) throw new Error('give path or job. Calls must go through PAC (pac_call), which reads the file; an older ACO cannot do that yet')
      const doc = id ? clone(load(id).doc) : null
      const node = doc && nodeId ? editableLayer(doc, nodeId) : null
      if (node?.kind === 'text') throw new Error('text layers cannot hold a picture. Pick an image, frame or shape')
      const parent = doc && !node && parentId ? editableLayer(doc, parentId, { frame: true }) : null
      const page = doc && !node ? (parent ? pageOf(doc, parent.id) : resolvePage(doc, pageId)) : null
      if (parent && pageId && page?.id !== pageId) throw new Error('Choose a frame on the requested page.')
      const asset = saveAsset(Buffer.from(base64, 'base64'))
      const picture = { src: asset.src, naturalWidth: asset.width, naturalHeight: asset.height }
      if (!doc) return text({ ok: true, ...picture })
      if (node) {
        if (node.kind === 'image') {
          replaceImageSource(node, asset.src)
          node.imageFit = fit
          delete node.imageGen
        }
        else {
          const fills = node.fills?.length ? [...node.fills] : node.fill ? [{ type: 'solid', color: node.fill, isVisible: true }] : []
          const at = fills.findIndex((f) => f.type === 'image')
          const fill = { type: 'image', imageSrc: asset.src, imageFit: fit, isVisible: true }
          if (at >= 0) fills[at] = fill
          else fills.unshift(fill)
          node.fills = fills
        }
        delete node.imageGen
        if (name) node.name = name
        return text({ ok: true, rev: store.saveDoc(id, { doc }).rev, nodeId, ...picture })
      }
      const ratio = asset.width / asset.height
      const room = parent ? contentBox(doc, parentId) : { w: 1024 }
      const w = Math.round(width ?? (height ? height * ratio : Math.min(asset.width, room.w)))
      const h = Math.round(height ?? w / ratio)
      const nid = newId('ima_')
      doc.nodes[nid] = {
        id: nid, kind: 'image', name: name ?? 'Image', parentId: parentId ?? null, children: [], x: Math.round(x ?? 0), y: Math.round(y ?? 0), width: w, height: h,
        visible: true, clip: true, imageSrc: asset.src, imageFit: fit, ...(radius ? { radius } : {}),
        ...((parent?.layout || parent?.grid) && (x !== undefined || y !== undefined) ? { absoluteInFlex: true } : {}),
      }
      attach(doc, nid, parentId ?? null, undefined, page)
      return text({ ok: true, rev: store.saveDoc(id, { doc }).rev, nodeId: nid, width: w, height: h, ...picture, naming: namingReport(doc, { nodeIds: [nid] }) })
    },
  )

  server.registerTool(
    'duplicate_nodes',
    {
      title: 'Duplicate layers',
      description: 'Copy layers with everything inside them, next to the originals or into another frame. Returns the new ids in the same order, plus a map of old to new ids for the first copy, so you can edit the copies (set_text_content, update_styles).',
      inputSchema: {
        id: z.string(),
        nodeIds: z.array(z.string()).min(1),
        parentId: z.string().optional(),
        count: z.number().int().min(1).max(50).optional(),
        dx: z.number().optional().describe('Offset for free-placed copies. Default: beside the original'),
        dy: z.number().optional(),
      },
    },
    async ({ id, nodeIds, parentId, count = 1, dx, dy }) => {
      const doc = clone(load(id).doc)
      const created = []
      const copies = Array.from({ length: count }, () => new Map())
      for (const source of nodeIds) {
        const node = nodeOf(doc, source)
        const host = parentId ?? node.parentId
        if (parentId && reaches(doc.nodes, source, parentId)) throw new Error('cannot copy a layer into itself')
        const list = host ? editableLayer(doc, host, { frame: true }).children : pageOf(doc, source).artboards
        const from = subtree(doc, source).map((nid) => structuredClone(doc.nodes[nid]))
        for (let n = 1; n <= count; n++) {
          const ids = new Map(from.map((o) => [o.id, newId(`${o.id.split('_')[0].slice(0, 6)}_`)]))
          for (const old of from) {
            const copy = structuredClone(old)
            copy.id = ids.get(old.id)
            copy.children = (old.children ?? []).map((c) => ids.get(c)).filter(Boolean)
            copy.parentId = old.id === source ? host ?? null : ids.get(old.parentId)
            doc.nodes[copy.id] = copy
          }
          const copy = doc.nodes[ids.get(source)]
          copy.x = Math.round(node.x + n * (dx ?? (dy === undefined ? node.width + (host ? 24 : 80) : 0)))
          copy.y = Math.round(node.y + n * (dy ?? 0))
          const at = list.indexOf(source)
          list.splice(at < 0 ? list.length : at + n, 0, copy.id)
          created.push(copy.id)
          for (const [key, value] of ids) copies[n - 1].set(key, value)
        }
      }
      copies.forEach((map) => remapInstances(doc.nodes, map))
      assertDesignTree(doc)
      return text({ ok: true, rev: store.saveDoc(id, { doc }).rev, created, map: Object.fromEntries(copies[0]) })
    },
  )

  server.registerTool(
    'move_nodes',
    {
      title: 'Move and reorder layers',
      description: 'Move layers into another frame, change their order (index 0 is first in the layout and lowest in the stack), or set x/y. Inside auto layout, order decides the place; giving x or y lifts the layer out of the flow.',
      inputSchema: {
        id: z.string(),
        nodeIds: z.array(z.string()).min(1),
        parentId: z.string().nullable().optional().describe('null: top level of the page'),
        index: z.number().int().min(0).optional(),
        x: z.number().optional(),
        y: z.number().optional(),
      },
    },
    async ({ id, nodeIds, parentId, index, x, y }) => {
      const record = load(id)
      const doc = clone(record.doc)
      if (new Set(nodeIds).size !== nodeIds.length) throw new Error('Duplicate layer ids.')
      const moves = nodeIds.map((nid) => {
        const node = editableLayer(doc, nid)
        const page = pageOf(doc, nid) ?? resolvePage(doc)
        const to = parentId === undefined ? node.parentId ?? null : parentId
        if (to && reaches(doc.nodes, nid, to)) throw new Error('cannot move a layer into itself')
        if (to) editableLayer(doc, to, { frame: true })
        return { nid, node, page, to, moving: to !== (node.parentId ?? null) || index !== undefined }
      })
      const pinned = moves.filter(({ node, to }) => (node.constraintsX || node.constraintsY) &&
        (node.parentId !== to || x !== undefined || y !== undefined))
      const measured = pinned.length
        ? await worldRects(id, doc, pinned.flatMap(({ nid, to }) => to ? [nid, to] : [nid]), 3000)
        : new Map()
      const patch = { ...(x !== undefined && { x }), ...(y !== undefined && { y }) }
      // Remove the entire selection first so later removals cannot shift the insertion index.
      for (const { nid, moving } of moves) if (moving) detach(doc, nid)
      const counts = new Map()
      for (const { nid, node, page, to, moving } of moves) {
        const reparent = to !== node.parentId
        const host = doc.nodes[to]
        if (moving) {
          const target = to ?? page
          const offset = counts.get(target) ?? 0
          attach(doc, nid, to, index === undefined ? undefined : Math.max(0, index) + offset, page)
          counts.set(target, offset + 1)
          if (x === undefined && y === undefined) {
            if (host?.layout || host?.grid) rejoinFlow(node)
            else delete node.absoluteInFlex
          }
        }
        if (reparent) placePins(doc.nodes, node, measured.get(to), measured.get(nid))
        else if (measured.has(to)) rebasePins(doc, node, measured.get(to), patch)
        if (x !== undefined) node.x = Math.round(x)
        if (y !== undefined) node.y = Math.round(y)
        if ((x !== undefined || y !== undefined) && (host?.layout || host?.grid)) node.absoluteInFlex = true
      }
      assertDesignTree(doc)
      const meta = store.saveMatchingDoc(id, { doc }, record.rev)
      if (!meta) throw new Error('The design changed while moving layers. Re-read the layers and retry.')
      return text({ ok: true, rev: meta.rev, moved: nodeIds })
    },
  )

  server.registerTool(
    'review_design',
    {
      title: 'Check layout and design before handing it over',
      description: 'Inspect layout.suggestions on each original artboard for flat or out-of-flow content. Measures the rendered artboard and lists concrete faults with layer ids: text cut off or overlapping, off-frame, low contrast, tiny type, flat hierarchy, near-miss alignment, empty pictures, placeholder copy, fonts other devices lack, nothing moving. Run it with get_screenshot after every section and fix every error. It cannot judge taste: still look at the screenshot.',
      inputSchema: {
        id: z.string(),
        nodeId: z.string().optional().describe('An artboard or one of its layers. Default: the page'),
        pageId: z.string().optional(),
        sampleContrast: z.boolean().optional().describe('Measure the background under single-colour text in a still of the actual artboard, including photos and gradients. Requires nodeId and an open window. The contrast list contains only sampled layers, with the tenth percentile ratio for each.'),
        widths: z.array(z.number().int().min(100).max(7680)).min(1).max(5).optional().describe('Also test an artboard at these widths, e.g. [390, 768, 1440]. Requires nodeId and an open PAC Design window. Does not edit the file.'),
      },
    },
    async ({ id, nodeId, pageId, widths, sampleContrast }) => {
      const record = load(id)
      const { doc } = record
      if (nodeId) nodeOf(doc, nodeId)
      if (sampleContrast && !nodeId) throw new Error('Pass nodeId to sample contrast on one artboard.')
      if (widths && !nodeId) throw new Error('Pass nodeId to review multiple widths.')
      const boards = nodeId ? [topOf(doc, nodeId)] : resolvePage(doc, pageId).artboards.filter((a) => doc.nodes[a]?.visible !== false)
      if (!boards.length) throw new Error('nothing to review on this page')
      const results = []
      let windowAvailable = true
      for (const board of boards.slice(0, 12)) {
        for (const previewWidth of [undefined, ...new Set(widths)]) {
          const preview = previewDocument(doc, board, previewWidth)
          const rects = windowAvailable && await requestLayerRects({ docId: id, nodeId: board, previewWidth, sampleContrast, timeoutMs: sampleContrast ? 30000 : undefined })
          if (!rects) windowAvailable = false
          if (sampleContrast && !rects) throw new Error('Contrast could not be measured. Check images and open an updated PAC Design window. ' + NO_WINDOW)
          if (widths && !rects) throw new Error('Responsive review needs an updated PAC Design window. ' + NO_WINDOW)
          if (rects && load(id).rev !== record.rev) throw new Error('The file changed during review. Review again.')
          results.push({
            artboardId: board, name: doc.nodes[board].name, previewWidth,
            ...(previewWidth === undefined && { layout: describeLayout(doc.nodes, [board]) }),
            ...(sampleContrast && { contrast: [] }),
            ...reviewDesign(preview.nodes, board, rects || null, doc.tokens),
            ...(rects ? { measuredWidth: rects[board]?.width, measuredHeight: rects[board]?.height } : { note: `Positions were not checked. ${NO_WINDOW}` }),
          })
        }
      }
      const naming = namingReport(doc, { nodeIds: boards.flatMap((board) => subtree(doc, board)), page: pageOf(doc, boards[0]) })
      return text({ ok: results.every((r) => r.ok), ...(naming && { naming }), positionsChecked: windowAvailable, artboards: results, ...(boards.length > 12 && { remaining: boards.slice(12) }) })
    },
  )
}
