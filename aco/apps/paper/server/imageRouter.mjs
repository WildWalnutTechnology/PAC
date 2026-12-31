// On an older ACO only the temporary, host-attached relay can answer image
// requests. The abstract Unix socket lives in this app's network namespace.
import { connect } from 'node:http2'
import { connect as socket } from 'node:net'

let session
function channel() {
  if (!session || session.closed || session.destroyed) {
    const client = connect('http://localhost', {
      createConnection: () => socket({ path: '\0pac-paper-images-v1' }),
    })
    client.on('error', () => client.destroy())
    session = client
  }
  return session
}

export function serveImageRouter(req, res, json) {
  const post = req.method === 'POST'
  const path = req.url.slice('/~pac/images'.length)
  if (post ? path !== '' : req.method !== 'GET' || (path && !/^\/pac-media-[\w-]{1,64}(\/file)?$/.test(path)))
    return json(res, 404, { error: 'not_found' })
  if (post && !/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? ''))
    return json(res, 415, { error: 'unsupported_media_type' })
  if (post && Number(req.headers['content-length']) > 40 * 1024 * 1024)
    return json(res, 413, { error: 'too_large' })

  // The compatibility relay uses a Linux abstract socket. No request can be sent on other platforms.
  if (process.platform !== 'linux') return json(res, 503, { error: 'unsupported' })

  // Never forward the visitor, cookies or other incoming headers. Never replay a POST.
  let forwarded = false
  const fail = () => {
    if (res.destroyed || res.writableEnded) return
    if (res.headersSent) return res.destroy()
    json(res, 503, { error: post && forwarded ? 'outcome_unknown' : 'unsupported' })
  }
  try {
    const client = channel()
    const stream = client.request({ ':method': req.method, ':path': path || '/' })
    stream.on('error', fail)
    stream.on('close', fail)
    stream.setTimeout(195_000, () => stream.destroy())
    res.once('close', () => stream.close())
    stream.on('response', (headers) => {
      if (res.destroyed || res.writableEnded) return
      res.writeHead(headers[':status'], {
        'content-type': headers['content-type'],
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      })
      stream.pipe(res)
    })
    if (post) {
      const send = () => {
        if (stream.destroyed || req.aborted) return
        forwarded = true
        req.pipe(stream)
      }
      if (client.connecting) client.once('connect', send)
      else send()
    }
  } catch {
    fail()
  }
}
