// 图片库：生成、上传和 Agent 放进来的图片单独存一份，设计里只记 api/assets/<id>。
// 内容相同的图片只存一份，历史版本和副本共用。
import { createHash } from 'node:crypto'
import { db, onStoreChange } from './db.mjs'

export const MAX_ASSET = 30 * 1024 * 1024
export const ASSET_ID = /^[a-f0-9]{40}$/

db.exec(`
  CREATE TABLE IF NOT EXISTS assets (
    id         TEXT PRIMARY KEY,
    mime       TEXT NOT NULL,
    width      INTEGER NOT NULL,
    height     INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    bytes      BLOB NOT NULL
  );
`)

/** 从文件头认出格式和尺寸，认不出就不收。SVG 能带脚本，不走图片库。 */
export function imageInfo(b) {
  if (b.length > 24 && b.readUInt32BE(0) === 0x89504e47) return { mime: 'image/png', width: b.readUInt32BE(16), height: b.readUInt32BE(20) }
  if (b.length > 10 && b.toString('latin1', 0, 4) === 'GIF8') return { mime: 'image/gif', width: b.readUInt16LE(6), height: b.readUInt16LE(8) }
  if (b.length > 30 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') {
    const kind = b.toString('latin1', 12, 16)
    if (kind === 'VP8X') return { mime: 'image/webp', width: b.readUIntLE(24, 3) + 1, height: b.readUIntLE(27, 3) + 1 }
    if (kind === 'VP8 ') return { mime: 'image/webp', width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff }
    if (kind === 'VP8L') {
      const bits = b.readUInt32LE(21)
      return { mime: 'image/webp', width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 }
    }
    return null
  }
  if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8) {
    let at = 2, turned = false
    while (at + 9 < b.length) {
      if (b[at] !== 0xff) { at += 1; continue }
      const marker = b[at + 1], size = b.readUInt16BE(at + 2)
      if (marker === 0xe1 && b.toString('latin1', at + 4, at + 8) === 'Exif') turned = exifTurned(b.subarray(at + 10, at + 2 + size))
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        const height = b.readUInt16BE(at + 5), width = b.readUInt16BE(at + 7)
        return { mime: 'image/jpeg', width: turned ? height : width, height: turned ? width : height }
      }
      at += 2 + size
    }
  }
  return null
}

/** 手机照片常把方向记在 EXIF 里，浏览器会转过来显示，宽高也要跟着换。 */
function exifTurned(t) {
  if (t.length < 14) return false
  const le = t.toString('latin1', 0, 2) === 'II'
  const u16 = (o) => (o + 2 > t.length ? 0 : le ? t.readUInt16LE(o) : t.readUInt16BE(o))
  const start = le ? t.readUInt32LE(4) : t.readUInt32BE(4)
  for (let i = 0; i < u16(start); i++) if (u16(start + 2 + i * 12) === 0x0112) return u16(start + 10 + i * 12) >= 5
  return false
}

export function saveAsset(bytes) {
  if (bytes.length > MAX_ASSET) throw new Error('image is larger than 30 MB')
  const info = imageInfo(bytes)
  if (!info?.width || !info.height) throw new Error('not a png, jpeg, gif or webp image')
  const id = createHash('sha256').update(bytes).digest('hex').slice(0, 40)
  db.prepare('INSERT INTO assets (id, mime, width, height, created_at, bytes) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET created_at = excluded.created_at')
    .run(id, info.mime, info.width, info.height, Date.now(), bytes)
  return { id, src: `api/assets/${id}`, ...info }
}

export const getAsset = (id) => (ASSET_ID.test(id) ? db.prepare('SELECT mime, bytes FROM assets WHERE id = ?').get(id) ?? null : null)
export const getAssetSize = (id) => (ASSET_ID.test(id) ? db.prepare('SELECT width, height FROM assets WHERE id = ?').get(id) : undefined)

const inDoc = 'instr(d.doc_json, ?) > 0'

/** 访客只能看公开设计里正在用的图片。 */
export const assetIsPublic = (id) => ASSET_ID.test(id) &&
  !!db.prepare(`SELECT 1 FROM public_links p JOIN docs d ON d.id = p.doc_id WHERE d.trashed = 0 AND ${inDoc} LIMIT 1`).get(`api/assets/${id}`)

const DAY = 24 * 60 * 60 * 1000
/** 设计彻底删除后，清掉没有任何设计或历史版本在用的图片。刚存的先留着，可能还没写进设计。 */
export function sweepAssets(now = Date.now()) {
  let removed = 0
  for (const { id } of db.prepare('SELECT id FROM assets WHERE created_at < ?').all(now - DAY)) {
    const src = `api/assets/${id}`
    if (db.prepare(`SELECT 1 FROM docs d WHERE ${inDoc} LIMIT 1`).get(src) || db.prepare(`SELECT 1 FROM doc_history d WHERE ${inDoc} LIMIT 1`).get(src)) continue
    db.prepare('DELETE FROM assets WHERE id = ?').run(id)
    removed += 1
  }
  return removed
}
onStoreChange((event) => { if (event.type === 'doc:deleted') sweepAssets() })

/** 把文本里的 api/assets/<id> 换成 data: 地址，导出的代码离开这台电脑也能看。 */
export function inlineAssets(text) {
  return text.replace(/(?:https?:\/\/[^\s"'()]*\/)?api\/assets\/([a-f0-9]{40})/g, (all, id) => {
    const asset = getAsset(id)
    return asset ? `data:${asset.mime};base64,${Buffer.from(asset.bytes).toString('base64')}` : all
  })
}
