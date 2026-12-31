import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import * as store from './db.mjs'
import { getAssetSize, inlineAssets } from './assets.mjs'
import { requestBrowserScreenshot } from './bridge.mjs'
import { editableLayer, registerLayerTools } from './mcpLayers.mjs'
import { layerGeometry, topOf, worldRects } from './layoutRects.mjs'
import { contentBox } from './shared/autoLayout.mjs'
import { TOKEN_TYPES, tokenValue, bindToken, updateBinding, removeToken, detachOverrides } from './shared/tokens.mjs'
import { dropOverridden } from './shared/nodeCss.mjs'
import { assertDesignTree, remapInstances, reaches } from './shared/tree.mjs'
import { detachDependents } from './shared/instances.mjs'
import { STUDIES, studyHtml } from './shared/studies.mjs'
import { previewDocument, rebasePins, resizeBox, scaleTree } from './shared/transform.mjs'
import { isDefaultPageName, namingReport } from './shared/layerNames.mjs'
import { designGuide, GUIDE_TOPICS, INSTRUCTIONS } from './designGuide.mjs'
import { describeLayout, organizeContent } from './designLayout.mjs'
import { applyCssToNode, importHtmlToNodes } from './shared/htmlImport.mjs'
import { imageKey, linkedImages } from './shared/htmlAssets.mjs'
import { autoMotion, MOTION_PRESETS, motionFromCss, normalizeMotion } from './shared/motion.mjs'
import { shaderForLayer, shaderFromAttributes, SHADER_SAMPLE } from './shared/shaderFill.mjs'
import {
  computeNodeCssStyles,
  exportNodeAsCss,
  exportNodeAsHtml,
  exportNodeAsJsx,
  exportNodeAsReactCss,
  exportNodeAsTailwind,
  exportTokens,
  renderNodesToSvg,
} from './shared/codeExport.mjs'

const docShape = z.record(z.string(), z.any())

const ARTBOARD_SIZE_PRESETS = {
  'iphone 18 pro': [402, 874],
  'iphone 18 pro max': [440, 956],
  'iphone 17': [402, 874],
  'iphone air': [420, 912],
  'iphone 16': [393, 852],
  'iphone 16 plus': [430, 932],
  'iphone se': [375, 667],
  'google pixel 11': [412, 924],
  'ipad mini': [744, 1133],
  'ipad air 11': [820, 1180],
  'ipad pro 11': [834, 1210],
  'ipad pro 13': [1032, 1376],
  'macbook air': [1280, 832],
  'macbook pro 14': [1512, 982],
  'macbook pro 16': [1728, 1117],
  'desktop': [1440, 1024],
  'wireframe': [1440, 1024],
  'full hd': [1920, 1080],
  'slide 16:9': [1920, 1080],
  'slide 4:3': [1024, 768],
  'a4': [595, 842],
  'instagram post': [1080, 1350],
  'instagram story': [1080, 1920],
  'x post': [1200, 675],
  'youtube thumbnail': [1280, 720],
}

const text = (value) => ({
  content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }],
})

const summaryOf = (doc) => {
  const nodes = Object.values(doc.nodes ?? {})
  return {
    pages: (doc.pages ?? []).map((page) => ({
      id: page.id,
      name: page.name,
      artboards: page.artboards?.length ?? 0,
    })),
    nodes: nodes.length,
    topLevel: nodes.filter((n) => !n.parentId).length,
    comments: doc.comments?.length ?? 0,
    tokens: doc.tokens?.length ?? 0,
  }
}

function loadDocOrThrow(id) {
  const record = store.getDoc(id)
  if (!record) throw new Error(`document not found: ${id}`)
  return record
}

function cloneDocBody(doc) {
  return structuredClone(doc)
}

function collectSubtree(doc, id) {
  const ids = []
  const seen = new Set()
  const walk = (nodeId) => {
    if (seen.has(nodeId)) return
    seen.add(nodeId)
    ids.push(nodeId)
    for (const child of doc.nodes[nodeId]?.children ?? []) walk(child)
  }
  walk(id)
  return ids
}

function removeBranches(doc, roots) {
  const removed = roots.flatMap(id => collectSubtree(doc, id))
  for (const id of removed) if (doc.nodes[id]?.locked) throw new Error('Layer is locked. Unlock ' + id + ' first.')
  detachDependents(doc, removed)
  for (const id of removed) delete doc.nodes[id]
  if (removed.includes(doc.thumbnailId)) delete doc.thumbnailId
}

function resolvePage(doc, pageId) {
  if (pageId) {
    const p = doc.pages.find((item) => item.id === pageId)
    if (!p || p.divider) throw new Error(`page not found: ${pageId}`)
    return p
  }
  const p = doc.pages.find((item) => !item.divider)
  if (!p) throw new Error('document has no pages')
  return p
}

function nextArtboardPosition(doc, page) {
  const boards = (page.artboards ?? []).map((aid) => doc.nodes[aid]).filter(Boolean)
  if (boards.length === 0) return { x: 0, y: 0 }
  const maxRight = Math.max(...boards.map((b) => b.x + b.width))
  const minY = Math.min(...boards.map((b) => b.y))
  return { x: maxRight + 80, y: minY }
}

function sanitizeNode(node) {
  if (!node) return node
  const copy = { ...node }
  if (typeof copy.imageSrc === 'string' && copy.imageSrc.length > 200) {
    copy.imageSrc = `${copy.imageSrc.slice(0, 64)}...<${copy.imageSrc.length} chars>`
  }
  if (Array.isArray(copy.fills)) {
    copy.fills = copy.fills.map((f) =>
      typeof f?.imageSrc === 'string' && f.imageSrc.length > 200
        ? { ...f, imageSrc: `${f.imageSrc.slice(0, 64)}...<${f.imageSrc.length} chars>` }
        : f,
    )
  }
  return copy
}

function resolveExportIds(doc, { nodeIds, pageId }) {
  if (nodeIds?.length) return nodeIds.filter((nid) => doc.nodes[nid])
  const page = resolvePage(doc, pageId)
  return (page.artboards ?? []).filter((aid) => doc.nodes[aid]?.visible)
}

/** 预设名、CSS animation 写法或完整对象 → 图层动效。 */
function parseMotions(list) {
  return list.flatMap((item) => {
    const found = typeof item === 'string' ? motionFromCss({ animation: item }) : [normalizeMotion(item)].filter(Boolean)
    if (!found.length) throw new Error(`unknown motion: ${JSON.stringify(item)}. Presets: ${MOTION_PRESETS.map((m) => m.id).join(', ')}`)
    return found
  })
}

export function createMcpServer() {
  const server = new McpServer(
    {
      name: 'openpaper',
      version: '1.3.0',
    },
    {
      instructions: INSTRUCTIONS,
    },
  )

  server.registerTool(
    'get_design_guide',
    {
      title: 'Read the design guide',
      description: 'Read layout and example before the first write_html. They show how to nest Auto Layout frames. Other topics cover art direction, type and bundled fonts, colour, shader parameters, images, motion and review.',
      inputSchema: { topic: z.enum(GUIDE_TOPICS).optional().describe('One section only') },
    },
    async ({ topic }) => text(designGuide(topic)),
  )

  server.registerTool(
    'list_documents',
    {
      title: 'List documents',
      description: 'List design files stored in the PAC Design SQLite database (id, name, page count, updatedAt, rev).',
      inputSchema: {
        includeTrashed: z.boolean().optional().describe('Include soft-deleted files'),
      },
    },
    async ({ includeTrashed }) => {
      const docs = store.listDocs({ includeTrashed: !!includeTrashed }).map((meta) => {
        const record = store.getDoc(meta.id)
        return { ...meta, ...summaryOf(record.doc) }
      })
      return text(docs)
    },
  )

  server.registerTool(
    'get_document',
    {
      title: 'Get document',
      description:
        'Read a design file. Returns the full doc JSON, or a structural summary when `summary` is true. Use nodeIds/pageId to narrow the payload.',
      inputSchema: {
        id: z.string(),
        summary: z.boolean().optional(),
        pageId: z.string().optional(),
        nodeIds: z.array(z.string()).optional(),
      },
    },
    async ({ id, summary, pageId, nodeIds }) => {
      const record = loadDocOrThrow(id)
      if (summary) return text({ meta: { ...record, doc: undefined }, ...summaryOf(record.doc) })
      if (pageId || nodeIds) {
        const page = pageId ? record.doc.pages.find((p) => p.id === pageId) : undefined
        const ids = new Set(nodeIds ?? [])
        if (page) for (const root of page.artboards) for (const n of collectSubtree(record.doc, root)) ids.add(n)
        const nodes = {}
        for (const nid of ids) if (record.doc.nodes[nid]) nodes[nid] = record.doc.nodes[nid]
        return text({ meta: { id: record.id, name: record.name, rev: record.rev }, pages: page ? [page] : record.doc.pages, nodes })
      }
      return text(record)
    },
  )

  server.registerTool(
    'create_document',
    {
      title: 'Create document',
      description: 'Create a design file with an empty page. Name the page after what it will hold with pageName. Use write_html to build nested Auto Layout frames or pass doc ({pages, nodes}) to seed an existing design.',
      inputSchema: {
        name: z.string(),
        pageName: z.string().optional().describe('Name of the first page, e.g. "Checkout flow", in the language the user writes in. Defaults to the file name.'),
        id: z.string().optional().describe('Explicit document id (defaults to generated)'),
        doc: docShape.optional(),
      },
    },
    async ({ name, pageName, id, doc }) => {
      const docId = id || `doc_${Math.random().toString(36).slice(2, 9)}`
      if (store.getMeta(docId)) throw new Error('A file with this id already exists. Choose a new id or edit the existing file.')
      if (doc && pageName) throw new Error('Name the pages inside doc, or omit doc to use pageName.')
      const body = doc ?? {
        pages: [{ id: `page_${Math.random().toString(36).slice(2, 7)}`, name: pageName?.trim() || name.trim() || 'Page 1', artboards: [] }],
        nodes: {},
      }
      assertDesignTree(body)
      return text(store.saveDoc(docId, { name, doc: body }))
    },
  )

  server.registerTool(
    'replace_document',
    {
      title: 'Replace document',
      description: 'Overwrite the whole doc JSON of a design file (last write wins, previous revision kept in history).',
      inputSchema: { id: z.string(), doc: docShape },
    },
    async ({ id, doc }) => {
      assertDesignTree(doc)
      return text(store.saveDoc(id, { doc }))
    },
  )

  server.registerTool(
    'patch_node',
    {
      title: 'Patch node',
      description:
        'Edit one layer. Changing width/height resizes its box with constraints and vector points. Optional scale applies a uniform factor to the entire artwork including text and spacing before patch ({} allowed), anchored at the top left. Arrays are replaced wholesale.',
      inputSchema: {
        id: z.string(),
        nodeId: z.string(),
        patch: z.record(z.string(), z.any()),
        scale: z.number().positive().max(1000).optional(),
      },
    },
    async ({ id, nodeId, patch, scale }) => {
      const record = loadDocOrThrow(id)
      const doc = cloneDocBody(record.doc)
      const unlocking = scale === undefined && patch.locked === false && Object.keys(patch).length === 1
      const target = editableLayer(doc, nodeId, { unlocking })
      if (target.parentId && ('constraintsX' in patch || 'constraintsY' in patch ||
        (target.constraintsX && ('x' in patch || 'width' in patch)) ||
        (target.constraintsY && ('y' in patch || 'height' in patch)))) {
        const measured = await worldRects(id, doc, [nodeId], 3000)
        rebasePins(doc, target, measured.get(target.parentId), patch)
      }
      const node = scale === undefined ? target : scaleTree(doc, nodeId, scale)
      if (Number.isFinite(patch.width) || Number.isFinite(patch.height)) {
        resizeBox(doc, node, { ...node }, patch)
        if (Number.isFinite(patch.width)) patch.width = node.width
        if (Number.isFinite(patch.height)) patch.height = node.height
      }
      detachOverrides(node, patch)
      const next = { ...node, css: dropOverridden(node.css, patch), ...patch, id: nodeId }
      doc.nodes[nodeId] = next
      if (patch.parentId !== undefined && patch.parentId !== node.parentId) throw new Error('Use move_nodes to change the parent.')
      if ('children' in patch || 'kind' in patch || 'instanceOf' in patch || 'overrides' in patch) assertDesignTree(doc)
      const meta = store.saveMatchingDoc(id, { doc }, record.rev)
      if (!meta) throw new Error('The design changed while editing. Re-read the layer and retry.')
      return text({ ok: true, rev: meta.rev, node: next })
    },
  )

  server.registerTool(
    'upsert_node',
    {
      title: 'Insert or replace node',
      description:
        'Insert or replace one node by id. Use parentId to join its frame or pageId for a top-level artboard. For new sections use write_html with nested flex/grid frames.',
      inputSchema: {
        id: z.string(),
        node: z.record(z.string(), z.any()),
        parentId: z.string().nullable().optional(),
        pageId: z.string().optional(),
      },
    },
    async ({ id, node, parentId, pageId }) => {
      const record = loadDocOrThrow(id)
      const doc = { ...record.doc, pages: record.doc.pages.map((p) => ({ ...p, artboards: [...p.artboards] })), nodes: { ...record.doc.nodes } }
      const nodeId = node.id || `n_${Math.random().toString(36).slice(2, 9)}`
      const previous = doc.nodes[nodeId]
      const parent = parentId === undefined ? (node.parentId === undefined ? previous?.parentId ?? null : node.parentId) : parentId
      if (previous) editableLayer(doc, nodeId)
      if (parent) editableLayer(doc, parent, { frame: true })
      if (parent && (parent === nodeId || reaches(doc.nodes, nodeId, parent))) throw new Error('Cannot insert a layer inside itself.')
      const next = {
        kind: 'frame',
        name: node.kind === 'text' && node.text?.trim() ? [...node.text.trim()].slice(0, 24).join('') : nodeId,
        children: [],
        x: 0,
        y: 0,
        width: 100,
        height: 100,
        visible: true,
        clip: false,
        ...node,
        id: nodeId,
        parentId: parent,
      }
      doc.nodes[nodeId] = next
      if (previous && previous.parentId !== parent && previous.parentId) {
        const old = doc.nodes[previous.parentId]
        if (old) doc.nodes[old.id] = { ...old, children: old.children.filter((key) => key !== nodeId) }
      }
      if (parent || pageId) {
        for (const page of doc.pages) if (parent || page.id !== pageId) page.artboards = page.artboards.filter((key) => key !== nodeId)
      }
      if (parent) {
        const p = doc.nodes[parent]
        doc.nodes[parent] = { ...p, children: p.children.includes(nodeId) ? p.children : [...p.children, nodeId] }
      } else {
        const page = !pageId && doc.pages.find((p) => p.artboards.includes(nodeId)) || resolvePage(doc, pageId)
        if (!page.artboards.includes(nodeId)) page.artboards = [...page.artboards, nodeId]
      }

      assertDesignTree(doc)
      const meta = store.saveDoc(id, { doc })
      return text({ ok: true, rev: meta.rev, nodeId, naming: previous ? undefined : namingReport(doc, { nodeIds: [nodeId], unnamed: node.name?.trim() ? [] : [nodeId] }) })
    },
  )

  server.registerTool(
    'delete_node',
    {
      title: 'Delete node',
      description: 'Remove a node and its descendants from the document.',
      inputSchema: { id: z.string(), nodeId: z.string() },
    },
    async ({ id, nodeId }) => {
      const record = loadDocOrThrow(id)
      const doc = { ...record.doc, pages: record.doc.pages.map((p) => ({ ...p, artboards: p.artboards.filter((a) => a !== nodeId) })), nodes: { ...record.doc.nodes } }
      const target = editableLayer(doc, nodeId)
      if (target.parentId && doc.nodes[target.parentId]) {
        const parent = doc.nodes[target.parentId]
        doc.nodes[target.parentId] = { ...parent, children: parent.children.filter((c) => c !== nodeId) }
      }
      removeBranches(doc, [nodeId])
      const meta = store.saveDoc(id, { doc })
      return text({ ok: true, rev: meta.rev })
    },
  )

  server.registerTool(
    'rename_document',
    {
      title: 'Rename document, pages and layers',
      description: 'Rename a design file, its pages or many layers in one call without touching the content. Pass any of name, pages and layers.',
      inputSchema: {
        id: z.string(),
        name: z.string().trim().min(1).optional().describe('New file name'),
        pages: z.record(z.string(), z.string().trim().min(1)).optional().describe('{pageId: name}'),
        layers: z.record(z.string(), z.string().trim().min(1)).optional().describe('{nodeId: name}. Describe what the layer is, e.g. "Recipient list", in the language the user writes in. Not its CSS class.'),
      },
    },
    async ({ id, name, pages = {}, layers = {} }) => {
      if (!name && !Object.keys(pages).length && !Object.keys(layers).length) throw new Error('Pass name, pages or layers to rename.')
      const record = loadDocOrThrow(id)
      const doc = cloneDocBody(record.doc)
      for (const [pageId, value] of Object.entries(pages)) resolvePage(doc, pageId).name = value
      for (const [nodeId, value] of Object.entries(layers)) editableLayer(doc, nodeId).name = value
      const meta = store.saveMatchingDoc(id, { name, doc }, record.rev)
      if (!meta) throw new Error('The design changed while renaming. Retry.')
      return text(meta)
    },
  )

  server.registerTool(
    'delete_document',
    {
      title: 'Delete document',
      description: 'Permanently delete a design file and its revision history.',
      inputSchema: { id: z.string() },
    },
    async ({ id }) => {
      store.deleteDoc(id)
      return text({ ok: true, deleted: id })
    },
  )

  server.registerTool(
    'list_history',
    {
      title: 'List revisions',
      description: 'List saved revisions for a file (newest first). Use restore_revision to roll back.',
      inputSchema: { id: z.string(), limit: z.number().int().min(1).max(50).optional() },
    },
    async ({ id, limit }) => text({ history: store.listHistory(id, limit ?? 20) }),
  )

  server.registerTool(
    'restore_revision',
    {
      title: 'Restore revision',
      description: 'Restore a revision as the new current content (history is preserved).',
      inputSchema: { id: z.string(), rev: z.number().int().min(1) },
    },
    async ({ id, rev }) => {
      const doc = store.getHistoryDoc(id, rev)
      if (!doc) throw new Error(`revision not found: ${id}@${rev}`)
      const meta = store.saveDoc(id, { doc })
      return text({ ok: true, restoredFrom: rev, rev: meta.rev })
    },
  )

  server.registerTool(
    'list_folders',
    {
      title: 'List folders',
      description: 'List folders used by the file browser.',
      inputSchema: {},
    },
    async () => text({ folders: store.listFolders() }),
  )

  /* ---------- Paper Design parity MCP tools ---------- */

  server.registerTool(
    'get_basic_info',
    {
      title: 'Get basic info',
      description: 'Get file metadata, pages, artboard bounds, component list, tokens count and comments count.',
      inputSchema: { id: z.string() },
    },
    async ({ id }) => {
      const record = loadDocOrThrow(id)
      const doc = record.doc
      return text({
        id: record.id,
        name: record.name,
        rev: record.rev,
        updatedAt: record.updatedAt,
        folderId: record.folderId,
        trashed: record.trashed,
        pages: doc.pages.map((p) => ({
          id: p.id,
          name: p.name,
          icon: p.icon,
          background: p.background,
          divider: p.divider,
          artboards: (p.artboards ?? [])
            .map((aid) => {
              const n = doc.nodes[aid]
              return n ? { id: aid, name: n.name, x: n.x, y: n.y, width: n.width, height: n.height, visible: n.visible } : null
            })
            .filter(Boolean),
        })),
        components: Object.values(doc.nodes).filter((n) => n.component).map((n) => ({ id: n.id, name: n.name, width: n.width, height: n.height })),
        tokensCount: doc.tokens?.length ?? 0,
        commentsCount: doc.comments?.length ?? 0,
      })
    },
  )

  server.registerTool(
    'get_tree_summary',
    {
      title: 'Get layer tree summary',
      description: 'Check the nested frame hierarchy on a page or subtree. layout or grid indicates Auto Layout. An absolute child sits outside that flow.',
      inputSchema: {
        id: z.string(),
        pageId: z.string().optional(),
        nodeId: z.string().optional(),
        maxDepth: z.number().int().min(1).max(20).optional(),
        measure: z.boolean().optional().describe('Return browser layout relative to each parent, including fill, hug and wrap. Stored values are labeled when no window answers.'),
      },
    },
    async ({ id, pageId, nodeId, maxDepth = 10, measure = false }) => {
      const record = loadDocOrThrow(id)
      const doc = record.doc
      const measured = measure ? await worldRects(id, doc, nodeId ? [nodeId] : resolvePage(doc, pageId).artboards) : null
      if (measured?.size && store.getMeta(id)?.rev !== record.rev) throw new Error('The file changed while measuring. Read the tree again.')
      const summarize = (nid, depth) => {
        const n = doc.nodes[nid]
        if (!n) return null
        const geometry = measured && layerGeometry(doc, n, measured)
        const entry = {
          id: n.id,
          kind: n.kind,
          name: n.name,
          ...(geometry ? { ...geometry.bounds, layoutSource: geometry.layoutSource } : { x: n.x, y: n.y, width: n.width, height: n.height }),
          visible: n.visible,
          ...(n.layout ? { layout: `${n.layout.direction ?? 'row'} gap:${n.layout.gap ?? 0}` } : {}),
          ...(n.grid ? { grid: n.grid.columns } : {}),
          ...(n.absoluteInFlex ? { absolute: true } : {}),
          ...(n.text ? { text: n.text.slice(0, 80) } : {}),
          ...(n.component ? { component: true } : {}),
          ...(n.instanceOf ? { instanceOf: n.instanceOf } : {}),
          ...(n.animations?.length ? { motion: n.animations.map((m) => m.preset ?? m.name).join(', ') } : {}),
          ...(n.fills?.some((f) => f.type === 'shader') ? { shader: n.fills.find((f) => f.type === 'shader')?.shaderKind } : {}),
        }
        if (n.children.length > 0 && depth < maxDepth) {
          entry.children = n.children.map((cid) => summarize(cid, depth + 1)).filter(Boolean)
        } else if (n.children.length > 0) {
          entry.childrenCount = n.children.length
        }
        return entry
      }
      if (nodeId) {
        const tree = summarize(nodeId, 0)
        if (!tree) throw new Error(`node not found: ${nodeId}`)
        return text(tree)
      }
      const page = resolvePage(doc, pageId)
      return text({
        page: { id: page.id, name: page.name },
        artboards: page.artboards.map((aid) => summarize(aid, 0)).filter(Boolean),
      })
    },
  )

  server.registerTool(
    'get_node_info',
    {
      title: 'Get node info & computed styles',
      description: 'Inspect editable properties and CSS. bounds is the layout box relative to the parent before rotation. worldBounds encloses the painted layer on the canvas when measured. layoutSource is browser for live auto layout or stored for unmeasured values.',
      inputSchema: { id: z.string(), nodeId: z.string(), measure: z.boolean().optional() },
    },
    async ({ id, nodeId, measure = true }) => {
      const record = loadDocOrThrow(id)
      const node = record.doc.nodes[nodeId]
      if (!node) throw new Error(`node not found: ${nodeId}`)
      const measured = measure ? await worldRects(id, record.doc, [nodeId], 3000) : new Map()
      if (measured.size && store.getMeta(id)?.rev !== record.rev) throw new Error('The file changed while measuring. Read the layer again.')
      return text({
        rev: record.rev, ...layerGeometry(record.doc, node, measured),
        node: sanitizeNode(node),
        computedStyles: computeNodeCssStyles(record.doc, nodeId, { root: !node.parentId }),
      })
    },
  )

  server.registerTool(
    'get_jsx',
    {
      title: 'Export JSX / Tailwind / HTML / CSS',
      description: 'Export nodes or a whole page into production React JSX, Tailwind CSS, standalone HTML, React CSS, or CSS.',
      inputSchema: {
        id: z.string(),
        nodeIds: z.array(z.string()).optional(),
        pageId: z.string().optional(),
        format: z.enum(['jsx', 'tailwind', 'html', 'react-css', 'css']).optional(),
        embedAssets: z.boolean().optional().describe('Inline the design’s local images for use outside PAC. Can produce a large response.'),
      },
    },
    async ({ id, nodeIds, pageId, format = 'jsx', embedAssets = false }) => {
      const record = loadDocOrThrow(id)
      const ids = resolveExportIds(record.doc, { nodeIds, pageId })
      if (ids.length === 0) throw new Error('no visible nodes to export')
      const code =
        format === 'tailwind'
          ? exportNodeAsTailwind(record.doc, ids)
          : format === 'html'
            ? exportNodeAsHtml(record.doc, ids, record.name)
            : format === 'react-css'
              ? exportNodeAsReactCss(record.doc, ids)
              : format === 'css'
                ? exportNodeAsCss(record.doc, ids)
                : exportNodeAsJsx(record.doc, ids)
      return text({ format, nodeIds: ids, code: embedAssets ? inlineAssets(code) : code })
    },
  )

  server.registerTool(
    'get_svg',
    {
      title: 'Export SVG',
      description: 'Render selected nodes or page artboards as clean SVG markup.',
      inputSchema: {
        id: z.string(),
        nodeIds: z.array(z.string()).optional(),
        pageId: z.string().optional(),
        embedAssets: z.boolean().optional().describe('Inline local images and freeze visible shaders using the PAC Design window. Can produce a large response.'),
      },
    },
    async ({ id, nodeIds, pageId, embedAssets = false }) => {
      const record = loadDocOrThrow(id)
      const ids = resolveExportIds(record.doc, { nodeIds, pageId })
      const shaderSnapshots = embedAssets ? new Map() : undefined
      const measureMap = await worldRects(id, record.doc, ids, embedAssets ? 15000 : 8000, shaderSnapshots)
      if (store.getMeta(id)?.rev !== record.rev) throw new Error('The file changed during export. Export again.')
      const res = renderNodesToSvg(record.doc, ids, { measureMap, shaderSnapshots })
      if (!res) throw new Error('nothing to render as SVG')
      if (embedAssets) res.svg = inlineAssets(res.svg)
      return text({ ...res, layoutSource: ids.every((key) => measureMap.has(key)) ? 'browser' : 'estimated' })
    },
  )

  server.registerTool(
    'get_screenshot',
    {
      title: 'Capture screenshot',
      description:
        'PNG of a page, artboard or layer, rendered by the same engine as the canvas (shaders, fonts, effects) with entrances settled. Works for any file while a PAC Design window is open; otherwise returns an approximate SVG.',
      inputSchema: {
        id: z.string(),
        nodeId: z.string().optional(),
        pageId: z.string().optional(),
        scale: z.number().min(0.5).max(4).optional(),
        previewWidth: z.number().int().min(100).max(7680).optional().describe('Resize a top-level frame for this preview only. Requires nodeId. The document is unchanged.'),
      },
    },
    async ({ id, nodeId, pageId, scale = 2, previewWidth }) => {
      const record = loadDocOrThrow(id)
      const preview = previewDocument(record.doc, nodeId, previewWidth)
      const shot = await requestBrowserScreenshot({ docId: id, nodeId, pageId, scale, previewWidth, timeoutMs: 20000 })
      if (previewWidth && shot && shot.previewWidth !== previewWidth) throw new Error('Update the PAC Design window to preview different widths.')
      if (shot?.dataUrl && typeof shot.dataUrl === 'string') {
        const base64 = shot.dataUrl.replace(/^data:image\/\w+;base64,/, '')
        return {
          content: [
            { type: 'image', data: base64, mimeType: 'image/png' },
            { type: 'text', text: JSON.stringify({ ok: true, source: 'browser', width: shot.width, height: shot.height, nodeId, pageId, previewWidth }) },
          ],
        }
      }
      const ids = resolveExportIds(record.doc, { nodeIds: nodeId ? [nodeId] : undefined, pageId })
      const svgRes = renderNodesToSvg(preview, ids)
      return text({
        ok: true,
        source: 'server-svg-fallback', previewWidth,
        note: 'No PAC Design window answered, so this is an approximate SVG without shaders, effects or exact layout. Do not judge the design by it: open the file with pac_desktop_open(appId="pac.paper", target=docId) and capture again.',
        bounds: svgRes?.bounds ?? null,
        svg: svgRes?.svg ?? null,
      })
    },
  )

  server.registerTool(
    'create_artboard',
    {
      title: 'Create artboard',
      description: 'Create a top-level frame with an optional device preset. Pass a name that says which screen or piece it is. Prefer layout:{direction:"column",gap:16,padding:24} or grid for content. Pass its nodeId as parentId to write_html for nested sections. Omit height with explicit width for a growing page.',
      inputSchema: {
        id: z.string(),
        pageId: z.string().optional(),
        name: z.string().optional(),
        preset: z.string().optional(),
        width: z.number().positive().optional(),
        height: z.number().positive().optional(),
        x: z.number().optional(),
        y: z.number().optional(),
        fill: z.string().optional(),
        layout: z.record(z.string(), z.any()).optional(),
        grid: z.record(z.string(), z.any()).optional(),
      },
    },
    async ({ id, pageId, name, preset, width, height, x, y, fill, layout, grid }) => {
      const record = loadDocOrThrow(id)
      const doc = cloneDocBody(record.doc)
      const page = resolvePage(doc, pageId)
      const dims = preset ? ARTBOARD_SIZE_PRESETS[preset.trim().toLowerCase()] : null
      const w = Math.round(width ?? dims?.[0] ?? 390)
      const h = Math.round(height ?? dims?.[1] ?? 844)
      const pos = x !== undefined && y !== undefined ? { x: Math.round(x), y: Math.round(y) } : nextArtboardPosition(doc, page)
      const nodeId = `art_${Math.random().toString(36).slice(2, 9)}`
      doc.nodes[nodeId] = {
        id: nodeId,
        kind: 'frame',
        name: name || preset || `Artboard ${page.artboards.length + 1}`,
        parentId: null,
        children: [],
        x: pos.x,
        y: pos.y,
        width: w,
        height: h,
        fill: fill ?? '#FFFFFF',
        ...(width && !height && !dims ? { heightAuto: true, css: { minHeight: `${h}px` } } : {}),
        clip: true,
        visible: true,
        radius: 0,
        ...(layout ? { layout } : {}),
        ...(grid ? { grid } : {}),
      }
      page.artboards.push(nodeId)
      const meta = store.saveDoc(id, { doc })
      return text({ ok: true, rev: meta.rev, nodeId, pageId: page.id, bounds: { ...pos, width: w, height: h }, naming: namingReport(doc, { nodeIds: [nodeId], unnamed: name?.trim() ? [] : [nodeId], page }) })
    },
  )

  server.registerTool(
    'write_html',
    {
      title: 'Write HTML/CSS to canvas',
      description:
        'Write editable HTML + CSS or a template. Build named Auto Layout frames at every grouping level (page → section → row → label stack + action) with nested flex/grid, gap and padding. Only pin artwork and overlays. Give every frame, icon and picture a data-name that says what it is, in the language the user writes in. CSS class names are not layer names. Rename whatever comes back in naming. Inspect layout.suggestions, get_tree_summary and get_screenshot. Supports <style> with classes, descendant selectors, var(), @media, ::before/::after, flex, grid, absolute positioning, gradients, masks, clip-path, filters, blend modes, @keyframes/animation, data-motion="rise 1s .2s", inline <svg> (use data-editable="true" for native editable vector paths), pictures from place_image (<img src="api/assets/...">) and <x-shader type="Warp" colors="..."> (official Paper shaders). Motion is added automatically when the HTML has none.',
      inputSchema: {
        id: z.string(),
        html: z.string().optional(),
        layout: z.enum(['auto', 'preserve']).optional().describe('auto (default) keeps named layers separate and infers nested rows and columns for unambiguous fixed content. Use preserve for exact HTML imports or intentional free placement.'),
        template: z.enum(STUDIES.map((s) => s.id)).optional().describe('Editable examples: fold (responsive studio), ridge (Chinese landscape print), luna (lunar tracker), brew (responsive product grid). Insert on the page as its own frame.'),
        assets: z.record(z.string(), z.string()).optional().describe('Map local image references in HTML or CSS to stored src values from place_image, e.g. {"assets/cover.png":"api/assets/..."}; no filesystem or network access.'),
        parentId: z.string().nullable().optional(),
        pageId: z.string().optional(),
        mode: z.enum(['append', 'replace']).optional(),
        name: z.string().optional(),
        motion: z.enum(['auto', 'none']).optional().describe('auto (default): add an entrance choreography and gentle loops where you authored none. none: only what the HTML contains'),
      },
    },
    async ({ id, html, template, assets, parentId = null, pageId, mode = 'append', name, motion = 'auto', layout = 'auto' }) => {
      if (!!html?.trim() === !!template) throw new Error('Provide either html or a template.')
      if (template && parentId) throw new Error('Templates create separate artboards. Omit parentId.')
      if (template) html = studyHtml(template)
      const record = loadDocOrThrow(id)
      const doc = cloneDocBody(record.doc)
      const existingIds = new Set(Object.keys(doc.nodes))
      const target = parentId ? editableLayer(doc, parentId, { frame: true }) : null
      if (target && pageId && !resolvePage(doc, pageId).artboards.includes(topOf(doc, parentId))) {
        throw new Error('Choose a frame on the requested page.')
      }
      // 空画板按普通网页排布：内容从上到下流动，原有的自由摆放图层留在原位。
      const flows = target && !target.layout && !target.grid
      if (flows) for (const cid of target.children) if (doc.nodes[cid]) doc.nodes[cid].absoluteInFlex = true
      if (flows) target.layout = { direction: 'column', gap: 0, padding: 0, mainAlign: 'start', crossAlign: 'stretch' }
      const inFlow = target && mode !== 'replace' ? target.children.filter((cid) => doc.nodes[cid] && !doc.nodes[cid].absoluteInFlex).length : 0
      const pictures = new Map()
      const imageSizes = new Map()
      for (const [path, src] of Object.entries(assets ?? {})) {
        const key = imageKey(path)
        const hash = /^api\/assets\/([a-f0-9]{40})$/.exec(src)?.[1]
        const size = hash && getAssetSize(hash)
        if (!key || !size) throw new Error('Use relative image names and stored src values returned by place_image.')
        if (pictures.has(key) && pictures.get(key) !== src) throw new Error('Conflicting pictures for the same relative path.')
        pictures.set(key, src)
        imageSizes.set(key, size)
      }
      const designLayout = !template && layout === 'auto'
      const parsed = importHtmlToNodes(html, { parentId, existingIds, imageSizes, designLayout, parentSize: parentId ? contentBox(doc, parentId) : undefined })
      if (parsed.rootIds.length === 0) throw new Error('no elements parsed from HTML')
      const missing = linkedImages(parsed.nodes, pictures).filter((key) => !pictures.has(key))
      if (missing.length) throw new Error('Missing linked images. Call place_image without id, then pass the returned src for each path in assets: ' + missing.slice(0, 12).join(', '))

      const emptyHost = flows && !target.children.length ? target : undefined
      const converted = designLayout ? organizeContent(parsed, existingIds, emptyHost) : 0
      if (parentId) {
        const parent = target
        if (mode === 'replace') {
          removeBranches(doc, parent.children)
          parent.children = []
        }
        Object.assign(doc.nodes, parsed.nodes)
        parent.children = [...parent.children, ...parsed.rootIds]
      } else {
        const page = resolvePage(doc, pageId)
        if (mode === 'replace') {
          removeBranches(doc, page.artboards)
          page.artboards = []
        }
        let nextX = nextArtboardPosition(doc, page).x
        const baseY = page.artboards.length > 0 ? nextArtboardPosition(doc, page).y : 0
        Object.assign(doc.nodes, parsed.nodes)
        for (const rid of parsed.rootIds) {
          const rnode = doc.nodes[rid]
          if (!rnode) continue
          rnode.parentId = null
          rnode.x = nextX
          rnode.y = baseY
          if (name?.trim() && parsed.rootIds.length === 1) { rnode.name = name.trim(); parsed.unnamed = parsed.unnamed.filter((nid) => nid !== rid) }
          nextX += rnode.width + 80
          page.artboards.push(rid)
        }
      }

      const animated = motion === 'auto' ? autoMotion(doc.nodes, parsed.rootIds, { startDelay: Math.min(1.2, inFlow * 0.2) }) : 0
      const authored = Object.keys(parsed.nodes).filter((nid) => doc.nodes[nid].animations?.length).length - animated
      const summary = describeLayout(doc.nodes, target ? [target.id] : parsed.rootIds)
      const page = doc.pages.find((p) => p.artboards.includes(target ? topOf(doc, target.id) : parsed.rootIds[0]))
      const naming = namingReport(doc, { nodeIds: template ? [] : Object.keys(parsed.nodes), unnamed: parsed.unnamed, page })
      const meta = store.saveDoc(id, { doc })
      return text({
        ok: true, rev: meta.rev, rootIds: parsed.rootIds, nodesAdded: Object.keys(parsed.nodes).length,
        ...(naming && { naming }),
        layout: summary,
        ...(converted > 0 && { inferredFrames: converted }),
        motion: { authored: Math.max(0, authored), added: animated },
        ...(parsed.warnings ? { warnings: parsed.warnings } : {}),
      })
    },
  )

  server.registerTool(
    'update_styles',
    {
      title: 'Update CSS styles on nodes',
      description: 'Apply CSS properties (camelCase or kebab-case) to one or more nodes, including flex/grid, fills, borders, shadows, typography, filters, masks, clip-path, transforms and animation (motion presets or "none"). Text properties apply to the given layers only and do not cascade to children.',
      inputSchema: {
        id: z.string(),
        nodeIds: z.array(z.string()).min(1),
        styles: z.record(z.string(), z.any()),
      },
    },
    async ({ id, nodeIds, styles }) => {
      const record = loadDocOrThrow(id)
      const doc = cloneDocBody(record.doc)
      const cssMap = {}
      for (const [k, v] of Object.entries(styles)) {
        const kebab = k.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)
        cssMap[kebab] = String(v)
      }
      const updated = []
      for (const nid of nodeIds) {
        const node = editableLayer(doc, nid)
        const box = node.parentId ? contentBox(doc, node.parentId) : {}
        applyCssToNode(node, cssMap, { em: node.fontSize, parentW: box.w, parentH: box.h, dir: box.dir })
        if (cssMap.animation === 'none') delete node.animations
        else if (cssMap.animation) node.animations = parseMotions([cssMap.animation])
        updated.push(nid)
      }
      const meta = store.saveDoc(id, { doc })
      return text({ ok: true, rev: meta.rev, updated })
    },
  )

  server.registerTool(
    'set_text_content',
    {
      title: 'Set text content',
      description: 'Update text (and optional rich textRuns) on one or multiple text nodes.',
      inputSchema: {
        id: z.string(),
        nodeId: z.string().optional(),
        text: z.string().optional(),
        textRuns: z.array(z.record(z.string(), z.any())).optional(),
        updates: z.array(z.object({ nodeId: z.string(), text: z.string(), textRuns: z.array(z.record(z.string(), z.any())).optional() })).optional(),
      },
    },
    async ({ id, nodeId, text: content, textRuns, updates }) => {
      const record = loadDocOrThrow(id)
      const doc = cloneDocBody(record.doc)
      const list = updates ?? (nodeId ? [{ nodeId, text: content ?? '', textRuns }] : [])
      if (list.length === 0) throw new Error('provide nodeId+text or updates[]')
      for (const item of list) {
        const node = editableLayer(doc, item.nodeId)
        if (node.kind !== 'text') throw new Error('Choose a text layer: ' + item.nodeId)
        node.text = item.text
        if (item.textRuns) node.textRuns = item.textRuns
        else delete node.textRuns
      }
      const meta = store.saveDoc(id, { doc })
      return text({ ok: true, rev: meta.rev, updated: list.map((u) => u.nodeId) })
    },
  )

  server.registerTool(
    'apply_shader',
    {
      title: 'Apply WebGL shader fill',
      description: 'Fill a frame or shape with one of the official animated Paper shaders. Start from a preset or a shader name, then override colours and parameters. get_design_guide(topic="shaders") lists all of them.',
      inputSchema: {
        id: z.string(),
        nodeId: z.string(),
        shaderKind: z.string().optional().describe('Component name, e.g. MeshGradient, Warp, GodRays, Dithering'),
        preset: z.string().optional(),
        colors: z.array(z.string()).optional(),
        back: z.string().optional(),
        speed: z.number().optional(),
        params: z.record(z.string(), z.union([z.number(), z.string(), z.boolean()])).optional().describe('Shader props such as distortion, softness, shape, scale'),
        image: z.string().optional().describe('Image URL or data URL for image shaders'),
        replaceFills: z.boolean().optional(),
      },
    },
    async ({ id, nodeId, shaderKind, preset, colors, back, speed, params, image, replaceFills = true }) => {
      const record = loadDocOrThrow(id)
      const doc = cloneDocBody(record.doc)
      const node = editableLayer(doc, nodeId)
      if (node.kind === 'text') throw new Error('Apply the shader to a frame, shape or image layer.')
      const { fill: presetFill, error, warning } = shaderFromAttributes(shaderKind ?? preset ?? 'MeshGradient', {
        ...params, ...(preset ? { preset } : {}), ...(colors ? { colors } : {}), ...(back ? { back } : {}), ...(speed !== undefined ? { speed } : {}), ...(image ? { image } : {}),
      })
      if (error) throw new Error(error)
      const fill = shaderForLayer(node, presetFill)
      node.fills = replaceFills ? [fill] : [...(node.fills ?? (node.fill ? [{ type: 'solid', color: node.fill, isVisible: true }] : [])), fill]
      node.fill = undefined
      if (replaceFills) delete node.fillToken
      const meta = store.saveDoc(id, { doc })
      return text({ ok: true, rev: meta.rev, nodeId, shaderKind: fill.shaderKind, ...(warning && fill.imageSrc === SHADER_SAMPLE ? { warnings: [warning] } : {}) })
    },
  )

  server.registerTool(
    'set_motion',
    {
      title: 'Animate layers',
      description: `Animate layers. mode "auto" adds motion to untouched layers, preserving existing animations and locked groups; "set" / "add" apply motions to nodeIds; "clear" removes motion. A motion is a CSS-like string ("words 1s 0.2s", "float 8s") or an object {preset|name+keyframes:[{offset,style}], duration, delay, easing, amount, stagger, iterations (0 = forever), direction}. Presets: ${MOTION_PRESETS.map((m) => m.id).join(', ')}.`,
      inputSchema: {
        id: z.string(),
        nodeIds: z.array(z.string()).optional().describe('Defaults to every artboard of the page for auto and clear'),
        pageId: z.string().optional(),
        mode: z.enum(['auto', 'set', 'add', 'clear']).optional(),
        motions: z.array(z.union([z.string(), z.record(z.string(), z.any())])).optional(),
        stagger: z.number().min(0).max(5).optional().describe('Extra delay in seconds between consecutive nodeIds'),
      },
    },
    async ({ id, nodeIds, pageId, mode, motions, stagger = 0 }) => {
      const record = loadDocOrThrow(id)
      const doc = cloneDocBody(record.doc)
      const how = mode ?? (motions?.length ? 'set' : 'auto')
      const ids = nodeIds ?? (how === 'auto' || how === 'clear' ? resolvePage(doc, pageId).artboards : [])
      if (!ids.length) throw new Error('nodeIds required')
      if (nodeIds) for (const nid of ids) editableLayer(doc, nid)
      let changed = 0
      if (how === 'auto') {
        changed = autoMotion(doc.nodes, ids, { fillMissing: true })
      } else if (how === 'clear') {
        const clear = (node) => {
          if (!node || node.locked) return
          if (node.animations) { delete node.animations; changed += 1 }
          node.children.forEach(id => clear(doc.nodes[id]))
        }
        ids.forEach(id => clear(doc.nodes[id]))
      } else {
        const list = parseMotions(motions ?? [])
        if (!list.length) throw new Error('motions required')
        ids.forEach((nid, i) => {
          const node = doc.nodes[nid]
          const own = list.map((m) => (stagger && i ? { ...m, delay: Math.round(((m.delay ?? 0) + i * stagger) * 1000) / 1000 } : m))
          node.animations = how === 'add' ? [...(node.animations ?? []), ...own] : own
          changed += 1
        })
      }
      const meta = changed ? store.saveDoc(id, { doc }) : record
      if (how === 'auto') {
        const animated = new Set()
        for (const root of ids) for (const nid of collectSubtree(doc, root)) if (doc.nodes[nid]?.animations?.length) animated.add(nid)
        return text({ ok: true, rev: meta.rev, mode: how, layers: animated.size, added: changed })
      }
      return text({ ok: true, rev: meta.rev, mode: how, layers: changed })
    },
  )

  server.registerTool(
    'manage_pages',
    {
      title: 'Manage document pages',
      description: 'Create, rename, duplicate, reorder, delete, set background color, or set icon on pages. create and rename need a name that says what the page holds, not "Page 2".',
      inputSchema: {
        id: z.string(),
        action: z.enum(['create', 'rename', 'duplicate', 'reorder', 'delete', 'set_background', 'set_icon']),
        pageId: z.string().optional(),
        name: z.string().optional(),
        index: z.number().int().optional(),
        background: z.string().optional(),
        icon: z.string().optional(),
      },
    },
    async ({ id, action, pageId, name, index, background, icon }) => {
      const record = loadDocOrThrow(id)
      const doc = cloneDocBody(record.doc)
      name = name?.trim()
      if ((action === 'create' || action === 'rename') && isDefaultPageName(name)) throw new Error('Pass a page name that says what it holds, e.g. "Checkout flow", in the language the user writes in.')
      if (action === 'create') {
        const pid = `page_${Math.random().toString(36).slice(2, 9)}`
        doc.pages.push({ id: pid, name, artboards: [], ...(background ? { background } : {}), ...(icon ? { icon } : {}) })
        const meta = store.saveDoc(id, { doc })
        return text({ ok: true, rev: meta.rev, pageId: pid })
      }
      const idx = doc.pages.findIndex((p) => p.id === pageId)
      if (idx < 0) throw new Error(`page not found: ${pageId}`)
      const page = doc.pages[idx]
      if (page.divider && action !== 'delete' && action !== 'reorder') throw new Error('Choose a page, not a divider')
      if (action === 'rename') page.name = name
      else if (action === 'set_background') page.background = background || undefined
      else if (action === 'set_icon') page.icon = icon || undefined
      else if (action === 'reorder' && index !== undefined) {
        doc.pages.splice(idx, 1)
        doc.pages.splice(Math.max(0, Math.min(doc.pages.length, index)), 0, page)
      } else if (action === 'delete') {
        if (!page.divider && !doc.pages.some(p => !p.divider && p.id !== pageId)) throw new Error('cannot delete last page')
        if (doc.comments) doc.comments = doc.comments.filter(c => c.pageId !== pageId)
        removeBranches(doc, page.artboards)
        doc.pages.splice(idx, 1)
      } else if (action === 'duplicate') {
        const pid = `page_${Math.random().toString(36).slice(2, 9)}`
        const copies = new Map()
        const cloneSub = (sid, parentId) => {
          const src = doc.nodes[sid]
          if (!src) return null
          const nid = `${src.kind.slice(0, 3)}_${Math.random().toString(36).slice(2, 9)}`
          copies.set(sid, nid)
          doc.nodes[nid] = { ...structuredClone(src), id: nid, parentId, children: [] }
          doc.nodes[nid].children = src.children.map((c) => cloneSub(c, nid)).filter(Boolean)
          return nid
        }
        const artboards = page.artboards.map((aid) => cloneSub(aid, null)).filter(Boolean)
        remapInstances(doc.nodes, copies)
        const threads = (doc.comments ?? []).filter(c => c.pageId === pageId)
        for (const c of threads) doc.comments.push({ ...structuredClone(c), id: `cmt_${Math.random().toString(36).slice(2, 11)}`, pageId: pid })
        doc.pages.splice(idx + 1, 0, { id: pid, name: name || `${page.name} copy`, artboards, background: page.background, icon: page.icon, thumbnailId: copies.get(page.thumbnailId) })
        const meta = store.saveDoc(id, { doc })
        return text({ ok: true, rev: meta.rev, pageId: pid })
      }
      const meta = store.saveDoc(id, { doc })
      return text({ ok: true, rev: meta.rev, pages: doc.pages })
    },
  )

  server.registerTool(
    'manage_tokens',
    {
      title: 'Manage design tokens',
      description: 'List, create, update (with live propagation), delete, bind to nodes (spacing → Auto Layout gap, container → max width, breakpoint → responsive preview presets only), or export (css/tailwind/json) design tokens.',
      inputSchema: {
        id: z.string(),
        action: z.enum(['list', 'create', 'update', 'delete', 'bind', 'export']),
        tokenId: z.string().optional(),
        name: z.string().optional(),
        type: z.enum(TOKEN_TYPES).optional(),
        value: z.string().optional(),
        nodeIds: z.array(z.string()).optional(),
        format: z.enum(['css', 'tailwind', 'json']).optional(),
      },
    },
    async ({ id, action, tokenId, name, type = 'color', value, nodeIds, format = 'css' }) => {
      const record = loadDocOrThrow(id)
      const doc = cloneDocBody(record.doc)
      doc.tokens = doc.tokens ?? []
      if (action === 'list') return text({ tokens: doc.tokens })
      if (action === 'export') return text({ format, output: exportTokens(doc.tokens, format) })
      if (action === 'create') {
        if (!value) throw new Error('token value required')
        const tid = `tok_${Math.random().toString(36).slice(2, 9)}`
        const tok = { id: tid, name: name?.trim() || `${type} ${doc.tokens.length + 1}`, type, value: tokenValue(type, value) }
        doc.tokens.push(tok)
        const meta = store.saveDoc(id, { doc })
        return text({ ok: true, rev: meta.rev, token: tok })
      }
      const tok = doc.tokens.find((t) => t.id === tokenId)
      if (!tok) throw new Error(`token not found: ${tokenId}`)
      if (action === 'update') updateBinding(doc, tok, { name, value })
      if (action === 'delete') removeToken(doc, tok.id)
      if (action === 'bind') {
        if (!nodeIds?.length) throw new Error('Select at least one layer')
        for (const nid of new Set(nodeIds)) {
          bindToken(editableLayer(doc, nid), tok)
        }
      }
      const meta = store.saveDoc(id, { doc })
      return text({ ok: true, rev: meta.rev, tokens: doc.tokens })
    },
  )

  server.registerTool(
    'manage_comments',
    {
      title: 'Manage canvas comments',
      description: 'List, add, reply, resolve, reopen, or delete canvas review comments.',
      inputSchema: {
        id: z.string(),
        action: z.enum(['list', 'add', 'reply', 'resolve', 'reopen', 'delete']),
        pageId: z.string().optional(),
        commentId: z.string().optional(),
        x: z.number().optional(),
        y: z.number().optional(),
        text: z.string().optional(),
        author: z.string().optional(),
      },
    },
    async ({ id, action, pageId, commentId, x = 100, y = 100, text: body, author }) => {
      const record = loadDocOrThrow(id)
      const doc = cloneDocBody(record.doc)
      doc.comments = doc.comments ?? []
      if (action === 'list') {
        const list = pageId ? doc.comments.filter((c) => c.pageId === pageId) : doc.comments
        return text({ comments: list })
      }
      if (action === 'add') {
        const page = resolvePage(doc, pageId)
        const cid = `cmt_${Math.random().toString(36).slice(2, 9)}`
        const item = { id: cid, pageId: page.id, x, y, text: body ?? '', ...(author ? { author } : {}), createdAt: Date.now() }
        doc.comments.push(item)
        const meta = store.saveDoc(id, { doc })
        return text({ ok: true, rev: meta.rev, comment: item })
      }
      const c = doc.comments.find((item) => item.id === commentId)
      if (!c) throw new Error(`comment not found: ${commentId}`)
      if (action === 'reply') {
        c.replies = [...(c.replies ?? []), { text: body ?? '', ...(author ? { author } : {}), createdAt: Date.now() }]
      } else if (action === 'resolve') c.resolved = true
      else if (action === 'reopen') c.resolved = false
      else if (action === 'delete') doc.comments = doc.comments.filter((item) => item.id !== commentId)
      const meta = store.saveDoc(id, { doc })
      return text({ ok: true, rev: meta.rev, comments: doc.comments })
    },
  )

  server.registerTool(
    'move_document',
    {
      title: 'Organize files & folders',
      description: 'Move a document into a folder/root, archive or restore it, or create/rename/delete folders.',
      inputSchema: {
        action: z.enum(['move_to_folder', 'archive', 'restore', 'create_folder', 'rename_folder', 'delete_folder']),
        id: z.string().optional(),
        folderId: z.string().nullable().optional(),
        folderName: z.string().optional(),
      },
    },
    async ({ action, id, folderId, folderName }) => {
      if (action === 'create_folder') {
        const fid = folderId || `fld_${Math.random().toString(36).slice(2, 9)}`
        return text({ ok: true, folder: store.upsertFolder(fid, folderName || 'New folder') })
      }
      if (action === 'rename_folder') {
        if (!folderId) throw new Error('folderId required')
        return text({ ok: true, folder: store.upsertFolder(folderId, folderName || 'Untitled folder') })
      }
      if (action === 'delete_folder') {
        if (!folderId) throw new Error('folderId required')
        store.deleteFolder(folderId)
        return text({ ok: true, deletedFolder: folderId })
      }
      if (!id) throw new Error('document id required')
      const record = loadDocOrThrow(id)
      if (action === 'move_to_folder') return text(store.saveDoc(id, { folderId: folderId ?? null, doc: record.doc }))
      if (action === 'archive') return text(store.saveDoc(id, { trashed: true, doc: record.doc }))
      if (action === 'restore') return text(store.saveDoc(id, { trashed: false, doc: record.doc }))
      throw new Error(`unsupported action: ${action}`)
    },
  )

  registerLayerTools(server, { text, load: loadDocOrThrow, clone: cloneDocBody, subtree: collectSubtree, resolvePage, contentBox })

  return server
}
