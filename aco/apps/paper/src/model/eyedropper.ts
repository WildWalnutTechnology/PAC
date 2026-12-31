import { ui as uiText, uiLocale } from '../i18n'
import type { Doc } from './types'
import { showToast } from '../ui/Toast'

/** The editor overlays must not be part of the sample. Take the design pixels
 * under the pointer, in stacking order, using the same renderer as PNG export. */
async function designPixel(doc: Doc, canvas: HTMLElement, x: number, y: number) {
  const surface = document.createElement('canvas')
  surface.width = surface.height = 1
  const ctx = surface.getContext('2d')!
  ctx.fillStyle = getComputedStyle(canvas).backgroundColor
  ctx.fillRect(0, 0, 1, 1)
  const roots = Array.from(canvas.querySelectorAll<HTMLElement>('.camera > [data-node-id]'))
    .map(el => ({ id: el.dataset.nodeId!, rect: el.getBoundingClientRect() }))
    .filter(({ rect: r }) => x >= r.left && x < r.right && y >= r.top && y < r.bottom)
  if (roots.length) {
    const left = Math.min(...roots.map(r => r.rect.left))
    const top = Math.min(...roots.map(r => r.rect.top))
    const width = Math.max(...roots.map(r => r.rect.right)) - left
    const height = Math.max(...roots.map(r => r.rect.bottom)) - top
    const { renderStill } = await import('./snapshot')
    const scale = Math.min(1, ...roots.map(({ id }) => 4096 / Math.max(1, doc.nodes[id].width, doc.nodes[id].height)))
    const still = await renderStill(doc, roots.map(r => r.id), scale)
    if (!still) throw new Error(uiText("No image"))
    const px = Math.floor((x - left) * still.image.naturalWidth / width)
    const py = Math.floor((y - top) * still.image.naturalHeight / height)
    ctx.drawImage(still.image, px, py, 1, 1, 0, 0, 1, 1)
  }
  return '#' + [...ctx.getImageData(0, 0, 1, 1).data.slice(0, 3)].map(n => n.toString(16).padStart(2, '0')).join('')
}

/** A modal pointer surface also works in embedded browsers and on touch screens. */
export function pickFromCanvas(doc: Doc): Promise<string | undefined> {
  const canvas = document.querySelector<HTMLElement>('.canvas')
  if (!canvas || document.querySelector('.canvas-picker')) return Promise.resolve(undefined)
  const zh = uiLocale === 'zh'
  const dialog = document.createElement('dialog')
  dialog.className = 'canvas-picker'
  dialog.ariaLabel = zh ? '吸取画布颜色' : uiText('Pick canvas color')
  const cancel = document.createElement('button')
  cancel.textContent = zh ? '点按画布取色　×' : uiText('Pick a color on the canvas') + '　×'
  cancel.ariaLabel = zh ? '取消取色' : uiText('Cancel eyedropper')
  dialog.append(cancel)
  document.body.append(dialog)
  return new Promise(resolve => {
    const finish = (color?: string) => {
      dialog.close()
      dialog.remove()
      resolve(color)
    }
    cancel.onclick = () => finish()
    dialog.oncancel = dialog.onpointercancel = () => finish()
    dialog.oncontextmenu = e => { e.preventDefault(); finish() }
    dialog.onkeydown = e => e.stopPropagation()
    // Wait for the click so its release cannot activate a layer underneath.
    dialog.onclick = async e => {
      if (e.target !== dialog || dialog.ariaBusy === 'true') return
      const bounds = canvas.getBoundingClientRect()
      if (e.clientX < bounds.left || e.clientY < bounds.top || e.clientX >= bounds.right || e.clientY >= bounds.bottom) return finish()
      dialog.ariaBusy = 'true'
      try {
        const color = await designPixel(doc, canvas, e.clientX, e.clientY)
        if (dialog.open) finish(color)
      } catch {
        if (!dialog.open) return
        finish()
        showToast(zh ? '此处无法取色' : uiText("Unable to sample this color"))
      }
    }
    dialog.showModal()
  })
}
