// 全网可看：谁能从外面进来、对外链接的地址，以及每份设计的公开链接。
// 应用网关把没有登录的人标成 guest。除了公开链接的只读接口，其他接口一律不给他们用。
import { randomBytes } from 'node:crypto'
import { db, getDoc, getMeta, onStoreChange } from './db.mjs'

// 单独建表，不写进设计内容：副本、导出和历史版本都不会带上链接。
db.exec(`
  CREATE TABLE IF NOT EXISTS public_links (
    doc_id     TEXT PRIMARY KEY,
    token      TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL
  );
`)

const header = (req, name) => (typeof req.headers[name] === 'string' ? req.headers[name] : '')
const parse = (raw) => {
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}

function visitor(req) {
  const raw = header(req, 'x-pac-visitor')
  const value = parse(raw) ?? parse(Buffer.from(raw, 'base64').toString('utf8'))
  if (!value || typeof value !== 'object' || typeof value.id !== 'string' || !value.id.trim()) return null
  if (!['user', 'thread', 'bot'].includes(value.kind)) return null
  // 登录用户的标识不会带 Agent 字段，带了就不可信。
  return value.kind === 'user' && (value.botId != null || value.threadId != null || value.agent != null) ? null : value
}

/** 网关总会附上访问者。附了但认不出是登录用户、会话或 Bot 的，都按外部访客处理。 */
export function isGuest(req) {
  return req.headers['x-pac-visitor'] !== undefined && !visitor(req)
}

/** 公开与否由人决定，Agent 不能代为打开。设计没有创建者记录，登录用户都可以设置。 */
export const mayShare = (req) => visitor(req)?.kind === 'user'

function httpUrl(value) {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : null
  } catch {
    return null
  }
}

/** 这台电脑的对外地址。旧版 ACO 不告诉应用有没有设置域名，这时 state 是 unknown。 */
export function publicAddress(req) {
  const url = httpUrl(header(req, 'x-pac-guest-url'))
  const access = parse(header(req, 'x-pac-public-access'))
  const known = ['none', 'pending', 'error', 'ready'].includes(access?.state)
  return {
    url,
    state: known ? access.state : !req.headers['x-pac-public-access'] && url ? 'ready' : 'unknown',
    setupUrl: known ? httpUrl(access.setupUrl) : null,
  }
}

export function linkOf(docId) {
  return db.prepare('SELECT token FROM public_links WHERE doc_id = ?').get(docId)?.token ?? null
}

/** 停止后链接作废，再次打开会换一个新的。 */
export function openLink(docId) {
  db.prepare('INSERT INTO public_links (doc_id, token, created_at) VALUES (?, ?, ?) ON CONFLICT(doc_id) DO NOTHING')
    .run(docId, randomBytes(18).toString('base64url'), Date.now())
  return linkOf(docId)
}

export function closeLink(docId) {
  db.prepare('DELETE FROM public_links WHERE doc_id = ?').run(docId)
}

// 设计彻底删除后，同一个 id 可能被重新创建，旧链接不能跟着复活。
onStoreChange((event) => {
  if (event.type === 'doc:deleted') closeLink(event.id)
})

/** 链接对应的设计。已删除或在回收站里的不给看。 */
export function sharedMeta(token) {
  if (!/^[A-Za-z0-9_-]{24}$/.test(token ?? '')) return null
  const row = db.prepare('SELECT doc_id FROM public_links WHERE token = ?').get(token)
  const meta = row && getMeta(row.doc_id)
  return meta && !meta.trashed ? meta : null
}

/** 生图的提示词是创作过程，不随公开链接出去。 */
const withoutPrompts = (nodes) => Object.fromEntries(Object.entries(nodes).map(([id, { imageGen, ...node }]) => [id, node]))

let latest = { etag: '', body: '' }

/** 只给画布内容，评论和其他字段留在内部。 */
export function publicView(meta) {
  const etag = `"${Buffer.from(meta.id).toString('base64url')}-${meta.rev}-${meta.updatedAt}"`
  if (latest.etag !== etag) {
    const { name, rev, updatedAt, doc } = getDoc(meta.id)
    latest = { etag, body: JSON.stringify({ name, rev, updatedAt, doc: { pages: doc.pages, nodes: withoutPrompts(doc.nodes), tokens: doc.tokens } }) }
  }
  return latest
}

const closedLinkMessages = {
  en: ['This link is not available', 'Ask the person who shared it for a new link.'],
  de: ['Dieser Link ist nicht verfügbar', 'Bitte die Person, die ihn geteilt hat, um einen neuen Link.'],
  es: ['Este enlace no está disponible', 'Pide a la persona que lo compartió que te envíe un enlace nuevo.'],
  fr: ['Ce lien n\'est pas disponible', 'Demandez à la personne qui l\'a partagé de générer un nouveau lien.'],
  ja: ['このリンクは利用できません', '共有した人に新しいリンクを依頼してください。'],
  ko: ['이 링크는 사용할 수 없습니다', '링크를 공유한 사람에게 새 링크를 요청하세요.'],
  pl: ['Ten link nie jest dostępny', 'Poproś osobę, która go udostępniła, o nowy link.'],
  'pt-BR': ['Este link não está disponível', 'Peça um novo link a quem compartilhou este.'],
  ru: ['Эта ссылка недоступна', 'Попросите человека, который поделился ею, создать новую ссылку.'],
  sv: ['Länken är inte tillgänglig', 'Be personen som delade den om en ny länk.'],
  zh: ['链接无效或已停止分享', '请向分享给你的人要一个新链接。'],
}

// The guest page must work even when the application bundle cannot be loaded.
function closedLinkLocale(header) {
  let locale = 'en'
  let quality = 0
  for (const part of header.split(',')) {
    const [tag, ...params] = part.trim().toLowerCase().replaceAll('_', '-').split(';')
    const weight = params.find((p) => p.trim().startsWith('q='))
    const q = weight ? Number(weight.trim().slice(2)) : 1
    if (!(q > quality && q <= 1) || /^zh-(hant|tw|hk|mo)\b/.test(tag)) continue
    const language = tag.trim().split('-')[0]
    const key = language === 'pt' ? 'pt-BR' : language
    if (!Object.hasOwn(closedLinkMessages, key)) continue
    locale = key
    quality = q
  }
  return locale
}

/** 没有链接、或链接已失效的访客看到的页面。 */
export function sendClosed(req, res) {
  const locale = closedLinkLocale(header(req, 'accept-language'))
  const [title, hint] = closedLinkMessages[locale]
  res.writeHead(404, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
  res.end(`<!doctype html><html lang="${locale === 'zh' ? 'zh-Hans' : locale}"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><style>body{font-family:system-ui,-apple-system,"PingFang SC",sans-serif;display:flex;min-height:100vh;margin:0;align-items:center;justify-content:center;text-align:center;color:#18181b;background:#fafafa}h1{font-size:1.1rem;font-weight:600;margin:0 0 .5rem}p{margin:0;color:#71717a;font-size:.9rem}@media(prefers-color-scheme:dark){body{color:#fafafa;background:#18181b}}</style><main><h1>${title}</h1><p>${hint}</p></main></html>`)
}
