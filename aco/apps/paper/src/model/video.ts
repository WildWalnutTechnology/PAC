import { BufferTarget, CanvasSource, getFirstEncodableVideoCodec, Mp4OutputFormat, Output, QUALITY_HIGH, WebMOutputFormat } from 'mediabunny'
import { withVideoScene } from './snapshot'
import type { Doc } from './types'

export type VideoFormat = 'auto' | 'mp4' | 'webm'
export interface VideoSettings {
  format: VideoFormat
  duration: number
  fps: number
  maxSide: number
}

/** Encode the design timeline, independently of display refresh rate and GPU render speed. */
export async function renderVideo(
  doc: Doc, ids: string[], settings: VideoSettings, signal: AbortSignal,
  progress: (frame: number, total: number) => void,
) {
  const { format, fps, duration, maxSide } = settings
  if (typeof VideoEncoder === 'undefined') throw new Error('unsupported')
  signal.throwIfAborted()
  const movie = await withVideoScene(doc, ids, async (page) => {
    signal.throwIfAborted()
    const scale = Math.min(1, maxSide / Math.max(page.width, page.height))
    const canvas = document.createElement('canvas')
    const even = (value: number) => Math.max(2, Math.round(value * scale / 2) * 2)
    const width = canvas.width = even(page.width)
    const height = canvas.height = even(page.height)
    const g = canvas.getContext('2d', { alpha: false })
    if (!g) throw new Error('unsupported')
    const codec = await getFirstEncodableVideoCodec(
      format === 'mp4' ? ['avc'] : format === 'webm' ? ['vp9', 'vp8'] : ['avc', 'vp9', 'vp8'],
      { width, height, quality: QUALITY_HIGH, frameRate: fps },
    )
    if (!codec) throw new Error('codec')
    const mp4 = codec === 'avc'
    const target = new BufferTarget()
    const output = new Output({ format: mp4 ? new Mp4OutputFormat() : new WebMOutputFormat(), target })
    const video = new CanvasSource(canvas, { codec, quality: QUALITY_HIGH, keyFrameInterval: 1 })
    output.addVideoTrack(video, { frameRate: fps })
    await output.start()
    try {
      const total = Math.round(duration * fps)
      for (let i = 0; i < total; i++) {
        signal.throwIfAborted()
        const image = await page.frame(scale, i * 1000 / fps)
        signal.throwIfAborted()
        g.fillStyle = '#fff'
        g.fillRect(0, 0, width, height)
        g.drawImage(image, 0, 0, width, height)
        await video.add(i / fps, 1 / fps)
        progress(i + 1, total)
      }
      video.close()
      await output.finalize()
      if (!target.buffer?.byteLength) throw new Error('empty')
      const extension = mp4 ? 'mp4' : 'webm'
      return { blob: new Blob([target.buffer], { type: 'video/' + extension }), extension, width, height }
    } catch (error) {
      await output.cancel().catch(() => {})
      throw error
    }
  })
  if (!movie) throw new Error('empty')
  return movie
}
