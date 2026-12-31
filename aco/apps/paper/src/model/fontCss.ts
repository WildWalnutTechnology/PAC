const files = new Map<string, Promise<string>>()

export function toDataUrl(url: string): Promise<string> {
  let hit = files.get(url)
  if (!hit) {
    hit = fetch(url).then((res) => { if (!res.ok) throw new Error(String(res.status)); return res.blob() }).then((blob) => new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result))
      reader.onerror = () => reject(reader.error)
      reader.readAsDataURL(blob)
    }))
    files.set(url, hit)
    hit.catch(() => files.delete(url))
  }
  return hit
}

/** CSS 里的外部地址换成内嵌数据；取不到的留空，不让整张图失败。 */
export async function inlineUrls(css: string, base: string): Promise<string> {
  const urls = new Set([...css.matchAll(/url\(\s*(["']?)((?!data:|#)[^"')]+)\1\s*\)/g)].map((m) => m[2]))
  for (const url of urls) {
    const data = await toDataUrl(new URL(url, base).href).catch(() => 'data:,')
    css = css.split(url).join(data)
  }
  return css
}

export const inRange = (range: string, chars: Set<number>) => !range || range.split(',').some((part) => {
  const m = /U\+([0-9a-f?]+)(?:-([0-9a-f]+))?/i.exec(part.trim())
  if (!m) return true
  const from = parseInt(m[1].replace(/\?/g, '0'), 16)
  const to = parseInt(m[2] ?? m[1].replace(/\?/g, 'F'), 16)
  for (const c of chars) if (c >= from && c <= to) return true
  return false
})

/** 图层里的 SVG 是独立图片，拿不到页面字体。带文字的 SVG 把用到的字体一起放进去。 */
const withFonts = new Map<string, Promise<string>>()
const SVG = /^data:image\/svg\+xml[^,]*,/i
export const needsFonts = (src: string) => SVG.test(src) && !/^[^,]*;base64/i.test(src) && /(?:<|%3C)text/i.test(src)

export function svgWithFonts(src: string): Promise<string> {
  let hit = withFonts.get(src)
  if (!hit) {
    hit = embed(src).catch(() => src)
    if (withFonts.size > 60) withFonts.delete(withFonts.keys().next().value!)
    withFonts.set(src, hit)
  }
  return hit
}

async function embed(src: string): Promise<string> {
  const markup = decodeURIComponent(src.replace(SVG, ''))
  const svg = new DOMParser().parseFromString(markup, 'image/svg+xml').documentElement
  if (svg.nodeName !== 'svg') return src
  const named = markup.replace(/&quot;|&#39;/g, '"').toLowerCase()
  const chars = new Set([...[...svg.querySelectorAll('text')].map((el) => el.textContent ?? '').join('')].map((c) => c.codePointAt(0)!))
  const faces: Promise<string>[] = []
  for (const sheet of document.styleSheets) {
    try {
      for (const rule of sheet.cssRules) {
        if (!(rule instanceof CSSFontFaceRule)) continue
        const family = rule.style.getPropertyValue('font-family').replace(/["']/g, '').trim().toLowerCase()
        const used = [...named.matchAll(/font(?:-family)?\s*[:=]\s*("[^"]*"[^;}<>]*|'[^']*'[^;}<>]*|[^;}<>"']+)/g)].some((m) => m[1].split(/[,"']/).some((f) => f.trim() === family || f.trim().endsWith(` ${family}`)))
        if (used && inRange(rule.style.getPropertyValue('unicode-range'), chars)) faces.push(inlineUrls(rule.cssText, sheet.href ?? document.baseURI))
      }
    } catch { /* 跨域样式表 */ }
  }
  if (!faces.length) return src
  const style = document.createElementNS('http://www.w3.org/2000/svg', 'style')
  style.textContent = (await Promise.all(faces)).join('\n')
  svg.prepend(style)
  return `data:image/svg+xml,${encodeURIComponent(new XMLSerializer().serializeToString(svg))}`
}
