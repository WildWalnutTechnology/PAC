import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { createMcpServer } from './mcp.mjs'
import { addSseClient, claimScreenshot, resolveScreenshot, setSelection, sseClientCount } from './bridge.mjs'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { assetIsPublic, getAsset, MAX_ASSET, saveAsset } from './assets.mjs'
import * as store from './db.mjs'
import { serveImageRouter } from './imageRouter.mjs'
import { closeLink, isGuest, linkOf, mayShare, openLink, publicAddress, publicView, sendClosed, sharedMeta } from './public.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const PORT = Number(process.env.PORT ?? process.env.OPENPAPER_PORT ?? 8787)
const DIST = path.join(ROOT, 'dist')
const MAX_BODY = 64 * 1024 * 1024

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
}

function json(res, status, body) {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  res.end(payload)
}

function readRaw(req, limit = MAX_BODY) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) {
        reject(new Error('body too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

async function readBody(req) {
  const raw = (await readRaw(req)).toString('utf8')
  if (!raw) return {}
  try {
    return JSON.parse(raw)
  } catch {
    throw new Error('invalid json body')
  }
}

/** 地址由内容决定，同一个地址的图片不会变。 */
function serveAsset(req, res, id, shared) {
  const asset = getAsset(id)
  if (!asset) return json(res, 404, { error: 'not found' })
  res.writeHead(200, {
    'content-type': asset.mime,
    'content-length': asset.bytes.length,
    'cache-control': shared ? 'private, max-age=300' : 'private, max-age=31536000, immutable',
    'x-content-type-options': 'nosniff',
  })
  res.end(asset.bytes)
}

function serveStatic(req, res, urlPath) {
  if (!fs.existsSync(DIST)) return false
  const decoded = decodeURIComponent(urlPath)
  const rel = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '')
  const file = path.resolve(DIST, rel)
  if (file !== DIST && !file.startsWith(DIST + path.sep)) return false
  const target = fs.existsSync(file) && fs.statSync(file).isFile() ? file : path.join(DIST, 'index.html')
  if (!fs.existsSync(target)) return false
  // 只有带哈希的打包文件可以长期缓存。文件缺失时返回的是 index.html，不能沿用打包文件的缓存时间。
  const bundle = target === file && /^\/assets\/[\w.-]+-[\w-]{8,16}\.(js|css)$/.test(decoded)
  res.writeHead(200, {
    'content-type': MIME[path.extname(target)] ?? 'application/octet-stream',
    'cache-control': bundle ? 'public, max-age=31536000, immutable' : target.endsWith('.html') ? 'no-store' : 'public, max-age=3600',
  })
  fs.createReadStream(target).pipe(res)
  return true
}

/** 「全网可看」的只读接口。 */
function servePublic(req, res, token) {
  const meta = req.method === 'GET' ? sharedMeta(token) : null
  if (!meta) return json(res, 404, { error: 'not found' })
  const view = publicView(meta)
  const headers = { 'cache-control': 'private, no-store', etag: view.etag }
  if (req.headers['if-none-match'] === view.etag) {
    res.writeHead(304, headers)
    return res.end()
  }
  res.writeHead(200, { ...headers, 'content-type': 'application/json; charset=utf-8' })
  res.end(view.body)
}

/** 外部访客只能走到这里。新加的接口默认不对外。 */
function serveGuest(req, res) {
  const url = new URL(req.url ?? '/', 'http://localhost')
  const token = /^\/api\/public\/([^/]+)$/.exec(url.pathname)?.[1]
  if (token) return servePublic(req, res, token)
  const asset = req.method === 'GET' && /^\/api\/assets\/([a-f0-9]{40})$/.exec(url.pathname)?.[1]
  if (asset && assetIsPublic(asset)) return serveAsset(req, res, asset, true)
  if (req.method !== 'GET' || /^\/(api|mcp)(\/|$)/.test(url.pathname)) return json(res, 403, { error: 'view only' })
  // public/ 里还有示例设计，访客只需要脚本、字体、光标和图片类着色器的默认图。
  if (/^\/((assets|fonts|cursors)\/[\w.-]+|shaders\/sample\.webp)$/.test(url.pathname) ? serveStatic(req, res, url.pathname)
    : sharedMeta(url.searchParams.get('share')) && serveStatic(req, res, '/')) return
  return sendClosed(req, res)
}

export function createAppServer() {
  return http.createServer(async (req, res) => {
    // ACO 0.5.55+ handles this before forwarding requests to the app.
    if (/^\/~pac\/images(?:[/?]|$)/.test(req.url)) {
      if (!mayShare(req)) return json(res, 403, { error: 'forbidden' })
      return serveImageRouter(req, res, json)
    }
    if (isGuest(req)) {
      try {
        return serveGuest(req, res)
      } catch {
        return json(res, 400, { error: 'bad request' })
      }
    }
    if (req.url?.split('?')[0] === '/mcp') {
      if (req.method !== 'POST') {
        res.writeHead(405, { allow: 'POST' })
        return res.end()
      }
      const mcp = createMcpServer()
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
      res.on('close', () => { void mcp.close() })
      try {
        await mcp.connect(transport)
        await transport.handleRequest(req, res, await readBody(req))
      } catch {
        if (!res.headersSent) json(res, 400, { error: 'invalid MCP request' })
      }
      return
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(204)
      return res.end()
    }

    const url = new URL(req.url ?? '/', 'http://localhost')
    if (req.method === 'GET' && url.pathname === '/healthz') return json(res, 200, { ok: true, clients: sseClientCount(), ...store.stats() })
    const parts = url.pathname.split('/').filter(Boolean)
    const api = parts[0] === 'api'

    try {
      if (api) {
        if (parts[1] === 'health' && req.method === 'GET') {
          return json(res, 200, { ok: true, db: store.DB_FILE, clients: sseClientCount(), ...store.stats() })
        }

        if (parts[1] === 'events' && req.method === 'GET') {
          res.writeHead(200, {
            'content-type': 'text/event-stream; charset=utf-8',
            'cache-control': 'no-cache, no-transform',
            connection: 'keep-alive',
            'x-accel-buffering': 'no',
          })
          const detach = addSseClient(res)
          req.on('close', detach)
          return
        }

        if (parts[1] === 'screenshots' && parts[2] && parts[3] === 'claim' && req.method === 'POST') return json(res, 200, { ok: claimScreenshot(decodeURIComponent(parts[2])) })
        if (parts[1] === 'screenshots' && parts[2] && req.method === 'POST') {
          const body = await readBody(req)
          const ok = resolveScreenshot(decodeURIComponent(parts[2]), body)
          return json(res, ok ? 200 : 404, { ok })
        }

        if (parts[1] === 'public' && parts[2] && !parts[3]) return servePublic(req, res, parts[2])

        if (parts[1] === 'selection' && !parts[2] && req.method === 'POST') {
          setSelection(await readBody(req))
          return json(res, 200, { ok: true })
        }

        if (parts[1] === 'assets' && !parts[2] && req.method === 'POST') return json(res, 200, saveAsset(await readRaw(req, MAX_ASSET)))
        if (parts[1] === 'assets' && parts[2] && !parts[3] && req.method === 'GET') return serveAsset(req, res, parts[2], false)

        if (parts[1] === 'docs') {
          const id = parts[2] ? decodeURIComponent(parts[2]) : null

          if (!id && req.method === 'GET') {
            return json(res, 200, { docs: store.listDocs({ includeTrashed: url.searchParams.get('trashed') === '1' }) })
          }
          if (!id && req.method === 'POST') {
            const body = await readBody(req)
            const docId = body.id || `doc_${Math.random().toString(36).slice(2, 9)}`
            return json(res, 200, store.saveDoc(docId, body))
          }

          if (id && parts[3] === 'rev' && req.method === 'GET') {
            const meta = store.getMeta(id)
            return meta ? json(res, 200, { rev: meta.rev, updatedAt: meta.updatedAt }) : json(res, 404, { error: 'not found' })
          }
          if (id && parts[3] === 'history' && !parts[4] && req.method === 'GET') {
            return json(res, 200, { history: store.listHistory(id, Number(url.searchParams.get('limit') ?? 20)) })
          }
          if (id && parts[3] === 'history' && parts[4] && req.method === 'GET') {
            const doc = store.getHistoryDoc(id, Number(parts[4]))
            return doc ? json(res, 200, { rev: Number(parts[4]), doc }) : json(res, 404, { error: 'not found' })
          }
          if (id && parts[3] === 'share' && !parts[4] && (req.method === 'GET' || req.method === 'PUT')) {
            const meta = store.getMeta(id)
            if (!meta || meta.trashed) return json(res, 404, { error: 'not found' })
            if (!mayShare(req)) return json(res, 403, { error: 'only people can change public access' })
            const address = publicAddress(req)
            if (req.method === 'PUT') {
              const open = (await readBody(req)).public
              if (typeof open !== 'boolean') return json(res, 400, { error: 'public must be a boolean' })
              if (open && (address.state !== 'ready' || !address.url)) return json(res, 409, { error: 'no_public_address' })
              if (open) openLink(id)
              else closeLink(id)
            }
            return json(res, 200, { token: linkOf(id), address })
          }
          if (id && !parts[3] && req.method === 'GET') {
            const doc = store.getDoc(id)
            return doc ? json(res, 200, doc) : json(res, 404, { error: 'not found' })
          }
          if (id && !parts[3] && req.method === 'PUT') {
            const body = await readBody(req)
            const match = req.headers['if-match']
            if (match || req.headers['if-none-match'] === '*') {
              if (match && match !== '*' && !/^"[1-9]\d*"$/.test(match)) return json(res, 400, { error: 'invalid file revision' })
              const expected = match === '*' ? '*' : match ? Number(match.slice(1, -1)) : 0
              const saved = store.saveMatchingDoc(id, body, expected)
              return saved ? json(res, 200, saved) : json(res, 412, { error: 'file changed or removed' })
            }
            return json(res, 200, store.saveDoc(id, body))
          }
          if (id && !parts[3] && req.method === 'PATCH') {
            const body = await readBody(req)
            const meta = store.getMeta(id)
            if (!meta) return json(res, 404, { error: 'not found' })
            const doc = store.getDoc(id)
            return json(res, 200, store.saveDoc(id, { ...body, doc: body.doc ?? doc.doc }))
          }
          if (id && !parts[3] && req.method === 'DELETE') {
            store.deleteDoc(id)
            return json(res, 200, { ok: true })
          }
        }

        if (parts[1] === 'folders') {
          const id = parts[2] ? decodeURIComponent(parts[2]) : null
          if (!id && req.method === 'GET') return json(res, 200, { folders: store.listFolders() })
          if (!id && req.method === 'POST') {
            const body = await readBody(req)
            return json(res, 200, store.upsertFolder(body.id || `fld_${Math.random().toString(36).slice(2, 9)}`, body.name))
          }
          if (id && req.method === 'PATCH') {
            const body = await readBody(req)
            return json(res, 200, store.upsertFolder(id, body.name))
          }
          if (id && req.method === 'DELETE') {
            store.deleteFolder(id)
            return json(res, 200, { ok: true })
          }
        }

        return json(res, 404, { error: 'unknown endpoint' })
      }

      if (req.method === 'GET' && serveStatic(req, res, url.pathname)) return
      return json(res, 404, { error: 'not found' })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      return json(res, 400, { error: message })
    }
  })
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  const server = createAppServer()
  server.listen(PORT, process.env.OPENPAPER_HOST ?? '127.0.0.1', () => {
    const hasDist = fs.existsSync(DIST)
    console.log(`openpaper api  http://127.0.0.1:${PORT}/api/health`)
    console.log(`sqlite         ${store.DB_FILE}`)
    console.log(hasDist ? `static         ${DIST} (http://127.0.0.1:${PORT}/)` : 'static         dist/ not built yet')
  })
}
