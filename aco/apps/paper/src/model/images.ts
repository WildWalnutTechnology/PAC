/** 图片库客户端：位图存到服务端，设计里只留 api/assets/<id>。 */
export interface StoredImage { src: string; width: number; height: number }

const readDataUrl = (blob: Blob) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader()
  reader.onerror = () => reject(new Error('read'))
  reader.onload = () => resolve(String(reader.result))
  reader.readAsDataURL(blob)
})

export async function loadImage(src: string) {
  const image = new Image()
  image.src = src
  await image.decode()
  return image
}

/** 服务端连不上或格式不收（SVG、HEIC）时，退回内嵌的 data: 地址。 */
export async function storeImage(blob: Blob): Promise<StoredImage> {
  if (/^image\/(png|jpeg|gif|webp)$/.test(blob.type)) {
    const res = await fetch(new URL('api/assets', document.baseURI), {
      method: 'POST', body: blob, headers: { 'content-type': blob.type }, signal: AbortSignal.timeout(60_000),
    }).catch(() => null)
    if (res?.ok && res.headers.get('content-type')?.includes('json')) {
      const { src, width, height } = (await res.json()) as StoredImage
      return { src, width, height }
    }
  }
  const src = await readDataUrl(blob)
  const image = await loadImage(src)
  return { src, width: image.naturalWidth || 300, height: image.naturalHeight || 300 }
}

async function shrink(src: string, maxSide: number) {
  const image = await loadImage(src)
  const scale = maxSide / Math.max(image.naturalWidth, image.naturalHeight)
  if (scale >= 1) return src
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
  canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height)
  return canvas.toDataURL('image/webp', 0.8)
}

const ASSET = /(?:https?:\/\/[^\s"'()]*\/)?api\/assets\/[a-f0-9]{40}/g

/** 导出和复制的代码要能离开这台电脑，图片换成内嵌的 data: 地址。 */
export async function inlineAssets(text: string, maxSide?: number): Promise<string> {
  const urls = [...new Set(text.match(ASSET) ?? [])]
  if (!urls.length) return text
  const data = new Map(await Promise.all(urls.map(async (url) => {
    const res = await fetch(new URL(url, document.baseURI)).catch(() => null)
    if (!res?.ok) return [url, url] as const
    const full = await readDataUrl(await res.blob())
    return [url, maxSide ? await shrink(full, maxSide).catch(() => full) : full] as const
  })))
  return text.replace(ASSET, (url) => data.get(url) ?? url)
}

/** Snapshot live WebGL shader canvases to PNG data URLs so SVG/PNG/PDF exports capture shader layers. */
export function captureShaderSnapshots(root: ParentNode): Map<string, string> {
  const snapshots = new Map<string, string>()
  for (const canvas of root.querySelectorAll<HTMLCanvasElement>('[data-paper-shader] canvas')) {
    const host = canvas.closest<HTMLElement>('[data-node-id]')
    const nodeId = host?.dataset.nodeId
    if (!nodeId || snapshots.has(nodeId)) continue
    try {
      const url = canvas.toDataURL('image/png')
      if (url && url !== 'data:,') snapshots.set(nodeId, url)
    } catch {
      /* ignore tainted/unready webgl canvas */
    }
  }
  return snapshots
}
