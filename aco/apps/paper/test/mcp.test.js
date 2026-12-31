import { after, before, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'openpaper-mcp-'))
process.env.OPENPAPER_DATA_DIR = TMP_DIR

const PAPER_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const { createAppServer } = await import('../server/index.mjs')
const store = await import('../server/db.mjs')

let server
let mcpUrl
let rpcSeq = 1

before(async () => {
  server = createAppServer()
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const addr = server.address()
  mcpUrl = `http://127.0.0.1:${addr.port}/mcp`
})

after(async () => {
  server?.closeAllConnections?.()
  if (server) await new Promise((resolve) => server.close(resolve))
  try {
    store.db.close()
  } catch { /* ignore */ }
  fs.rmSync(TMP_DIR, { recursive: true, force: true })
})

async function rpc(method, params = {}) {
  const res = await fetch(mcpUrl, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: rpcSeq++, method, params }),
  })
  assert.equal(res.status, 200, `HTTP ${res.status} on ${method}`)
  const msg = await res.json()
  assert.ok(!msg.error, `RPC error on ${method}: ${JSON.stringify(msg.error)}`)
  return msg.result
}

async function callTool(name, args = {}) {
  const res = await rpc('tools/call', { name, arguments: args })
  assert.ok(!res.isError, `Tool ${name} returned error: ${JSON.stringify(res)}`)
  const textBlock = res.content.find((c) => c.type === 'text')
  return { raw: res, data: textBlock ? JSON.parse(textBlock.text) : null }
}

describe('Streamable HTTP /mcp — Tools & Manifest Parity', () => {
  it('matches pac-app.json mcp.tools and permissions', async () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(PAPER_DIR, 'pac-app.json'), 'utf8'))
    const listRes = await rpc('tools/list')
    const serverTools = listRes.tools.map((t) => t.name).sort()
    const manifestTools = [...manifest.mcp.tools].sort()
    const permissionTools = Object.keys(manifest.permissions).sort()

    assert.equal(serverTools.length, 36)
    assert.deepEqual(serverTools, manifestTools)
    assert.deepEqual(permissionTools, manifestTools)
  })

  it('executes the first 29 MCP tools end-to-end cleanly', async () => {
    // 1. create_document
    const docId = 'mcp_e2e_doc'
    const cDoc = await callTool('create_document', { id: docId, name: 'MCP Test Doc' })
    assert.equal(cDoc.data.id, docId)

    // 2. list_documents (array response)
    const lDocs = await callTool('list_documents', {})
    assert.ok(Array.isArray(lDocs.data) && lDocs.data.some((d) => d.id === docId))

    // 3. get_document
    const gDoc = await callTool('get_document', { id: docId })
    assert.equal(gDoc.data.id, docId)
    const defaultPageId = gDoc.data.doc.pages[0].id

    // 4. create_artboard
    const art = await callTool('create_artboard', { id: docId, pageId: defaultPageId, preset: 'iPhone 16', fill: '#f8fafc' })
    assert.ok(art.data.nodeId)

    // 5. write_html
    const wh = await callTool('write_html', {
      id: docId,
      parentId: art.data.nodeId,
      html: `<div id="card_1" style="display:flex;padding:16px;background:#ffffff"><p id="title_1" style="font-size:20px">Hello OpenPaper</p></div>`,
    })
    assert.ok(wh.data.nodesAdded >= 2)
    const cardId = wh.data.rootIds[0]

    // 6. get_basic_info
    const info = await callTool('get_basic_info', { id: docId })
    assert.ok(info.data.pages.length >= 1)

    // 7. get_tree_summary
    const tree = await callTool('get_tree_summary', { id: docId, pageId: defaultPageId })
    assert.ok(JSON.stringify(tree.data).includes('card_1'))

    // 8. get_node_info
    const nodeInfo = await callTool('get_node_info', { id: docId, nodeId: cardId })
    assert.equal(nodeInfo.data.node.id, cardId)
    assert.ok(nodeInfo.data.computedStyles)

    // 9. update_styles
    const us = await callTool('update_styles', { id: docId, nodeIds: [cardId], styles: { backgroundColor: '#eef2ff', borderRadius: '16px' } })
    assert.deepEqual(us.data.updated, [cardId])

    // 10. set_text_content
    const st = await callTool('set_text_content', {
      id: docId,
      nodeId: 'title_1',
      text: 'Updated Title',
      textRuns: [{ text: 'Updated ', fontWeight: 700 }, { text: 'Title', color: '#2563eb' }],
    })
    assert.deepEqual(st.data.updated, ['title_1'])

    // 11. apply_shader
    const as = await callTool('apply_shader', { id: docId, nodeId: art.data.nodeId, shaderKind: 'neuro-noise', speed: 0.8 })
    assert.equal(as.data.shaderKind, 'paper/neuro-noise')

    // 28. set_motion (preset string, auto, clear) & 29. get_design_guide
    const mo = await callTool('set_motion', { id: docId, nodeIds: ['title_1'], motions: ['words 1s 0.2s'] })
    assert.equal(mo.data.layers, 1)
    const moved = await callTool('get_node_info', { id: docId, nodeId: 'title_1' })
    assert.deepEqual(moved.data.node.animations, [{ preset: 'words', duration: 1, delay: 0.2, iterations: 1 }])
    const auto = (await callTool('set_motion', { id: docId, mode: 'auto' })).data
    assert.ok(auto.layers >= 1)
    assert.deepEqual((await callTool('get_node_info', { id: docId, nodeId: 'title_1' })).data.node.animations, moved.data.node.animations)
    const repeated = (await callTool('set_motion', { id: docId, mode: 'auto' })).data
    assert.equal(repeated.added, 0)
    assert.equal(repeated.rev, auto.rev)
    await callTool('set_motion', { id: docId, mode: 'clear' })
    const guide = await rpc('tools/call', { name: 'get_design_guide', arguments: { topic: 'shaders' } })
    assert.match(guide.content[0].text, /MeshGradient[\s\S]*GodRays/)

    // 12. get_jsx (jsx + tailwind)
    const jsxRes = await callTool('get_jsx', { id: docId, nodeIds: [art.data.nodeId], format: 'jsx' })
    assert.ok(jsxRes.data.code.includes('NeuroNoise') && jsxRes.data.code.includes('Updated'))
    const twRes = await callTool('get_jsx', { id: docId, nodeIds: [cardId], format: 'tailwind' })
    assert.ok(twRes.data.code.includes('className='))

    // 13. get_svg
    const svgRes = await callTool('get_svg', { id: docId, nodeIds: [art.data.nodeId] })
    assert.ok(svgRes.data.svg.startsWith('<svg'))

    // 14. get_screenshot (server-svg-fallback when headless)
    const shotRes = await callTool('get_screenshot', { id: docId, nodeId: art.data.nodeId, scale: 1 })
    assert.equal(shotRes.data.source, 'server-svg-fallback')
    assert.ok(shotRes.data.svg.includes('<svg'))

    // 15. manage_pages (create + set_background + rename + delete)
    const pgAdd = await callTool('manage_pages', { id: docId, action: 'create', name: 'Second Page' })
    const secondPageId = pgAdd.data.pageId
    assert.ok(secondPageId)
    await callTool('manage_pages', { id: docId, action: 'set_background', pageId: secondPageId, background: '#111827' })
    await callTool('manage_pages', { id: docId, action: 'rename', pageId: secondPageId, name: 'Dark Page' })
    await callTool('manage_pages', { id: docId, action: 'delete', pageId: secondPageId })

    // 16. manage_tokens (create + bind + update + export + delete)
    const tokAdd = await callTool('manage_tokens', { id: docId, action: 'create', name: 'accent', type: 'color', value: '#6366f1' })
    const tokId = tokAdd.data.token.id
    await callTool('manage_tokens', { id: docId, action: 'bind', tokenId: tokId, nodeIds: ['title_1'] })
    await callTool('manage_tokens', { id: docId, action: 'update', tokenId: tokId, value: '#ec4899' })
    const tokExport = await callTool('manage_tokens', { id: docId, action: 'export', format: 'css' })
    assert.ok(tokExport.data.output.includes('--color-accent: #ec4899;'))
    await callTool('manage_tokens', { id: docId, action: 'delete', tokenId: tokId })

    // 17. manage_comments (add + reply + resolve + list + delete)
    const cAdd = await callTool('manage_comments', { id: docId, action: 'add', pageId: defaultPageId, x: 50, y: 60, text: 'Looks good' })
    const cId = cAdd.data.comment.id
    await callTool('manage_comments', { id: docId, action: 'reply', commentId: cId, text: 'Thanks!' })
    await callTool('manage_comments', { id: docId, action: 'resolve', commentId: cId })
    const cList = await callTool('manage_comments', { id: docId, action: 'list' })
    assert.equal(cList.data.comments[0].resolved, true)
    await callTool('manage_comments', { id: docId, action: 'delete', commentId: cId })

    // 18. upsert_node
    const up = await callTool('upsert_node', {
      id: docId,
      parentId: cardId,
      node: { id: 'rect_extra', kind: 'rect', name: 'Extra Rect', x: 10, y: 10, width: 40, height: 20, fill: '#f59e0b', visible: true, clip: false },
    })
    assert.equal(up.data.nodeId, 'rect_extra')

    // 19. patch_node
    const pa = await callTool('patch_node', { id: docId, nodeId: 'rect_extra', patch: { width: 88, fill: '#10b981' } })
    assert.equal(pa.data.node.width, 88)

    // 20. delete_node
    await callTool('delete_node', { id: docId, nodeId: 'rect_extra' })

    // 21. list_history & 22. restore_revision
    const hist = await callTool('list_history', { id: docId })
    assert.ok(hist.data.history.length >= 3)
    const rest = await callTool('restore_revision', { id: docId, rev: 1 })
    assert.ok(rest.data.rev > hist.data.history[0].rev)

    // 23. move_document & 24. list_folders
    const mkFld = await callTool('move_document', { action: 'create_folder', folderId: 'fld_mcp', folderName: 'MCP Folder' })
    assert.equal(mkFld.data.folder.id, 'fld_mcp')
    await callTool('move_document', { action: 'move_to_folder', id: docId, folderId: 'fld_mcp' })
    const flds = await callTool('list_folders')
    assert.ok(flds.data.folders.some((f) => f.id === 'fld_mcp'))
    await callTool('move_document', { action: 'delete_folder', folderId: 'fld_mcp' })

    // 25. rename_document
    const ren = await callTool('rename_document', { id: docId, name: 'Renamed Via MCP' })
    assert.equal(ren.data.name, 'Renamed Via MCP')

    // 26. replace_document
    const rep = await callTool('replace_document', {
      id: docId,
      doc: { version: 1, pages: [{ id: defaultPageId, name: 'Replaced Page', artboards: [] }], nodes: {} },
    })
    assert.ok(rep.data.rev >= 1)

    // 27. delete_document
    const del = await callTool('delete_document', { id: docId })
    assert.equal(del.data.deleted, docId)
  })
})
