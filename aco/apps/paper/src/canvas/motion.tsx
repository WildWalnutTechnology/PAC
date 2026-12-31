import { useContext, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { ReactNode, RefObject } from 'react'
import type { DocNode, Motion } from '../model/types'
import { isLoop, motionPlayback, normalizeMotion } from '../../server/shared/motion.mjs'
import { NodeHostContext } from './nodeHost'

/** 已播放过入场的图层。缩放时图层会卸载再挂载，不该重播。 */
const played = new Map<string, string>()
const layerReplay = new Map<string, number>()
let scope = ''
let sequence = 0
let epoch = 0
let forced = false
const listeners = new Set<() => void>()
const reduced = typeof window !== 'undefined' ? window.matchMedia('(prefers-reduced-motion: reduce)') : null
reduced?.addEventListener('change', () => {
  forced = false
  epoch = ++sequence
  layerReplay.clear()
  for (const fn of listeners) fn()
})

/** 打开另一份设计或另一页时重新播放。 */
export function enterMotionScope(next: string) {
  if (scope === next) return
  scope = next
  played.clear()
  layerReplay.clear()
  forced = false
}

/** 从头播放当前页面的全部动效。用户主动点播放时，忽略系统的“减少动态效果”。 */
export function playMotion() {
  played.clear()
  layerReplay.clear()
  epoch = ++sequence
  forced = true
  for (const fn of listeners) fn()
}

/** A selected artboard plays independently of other artboards on the page. */
export function playLayers(ids: string[]) {
  const next = ++sequence
  for (const id of ids) {
    played.delete(id)
    layerReplay.set(id, next)
  }
  for (const fn of listeners) fn()
}

const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn) } }
const useEpoch = (id: string) => useSyncExternalStore(subscribe, () => layerReplay.get(id) ?? epoch)

/** 导入的关键帧可能带浏览器不认识的缓动，退回默认缓动而不是让整张画布报错。 */
function safeAnimate(el: HTMLElement, keyframes: Record<string, string | number>[], timing: KeyframeAnimationOptions) {
  try { return el.animate(keyframes as Keyframe[], timing) } catch { return el.animate(keyframes.map(({ easing: _, ...frame }) => frame) as Keyframe[], timing) }
}

const splitOf = (list?: Motion[]) => list?.map((m) => motionPlayback(m).split).find(Boolean) as 'word' | 'char' | undefined

/**
 * 播放图层动效。返回需要把文字拆成词或字时的拆分方式；入场播完即恢复成完整文字，不影响字距和换行。
 */
export function useMotion(node: DocNode, ref: RefObject<HTMLElement | null>, active: boolean) {
  const host = useContext(NodeHostContext)
  const held = host.useMotionHeld(node)
  const epoch = useEpoch(node.id)
  const now = host.recording ? 0 : epoch
  const motions = (node.animations ?? []).map(normalizeMotion).filter((m): m is Motion => !!m)
  const key = motions.length ? JSON.stringify(motions) : ''
  const enabled = !host.still && !!key && active && (host.replay || forced || layerReplay.has(node.id) || !reduced?.matches)
  const id = `${node.id}:${key}`
  const seen = !host.replay && played.get(node.id) === key
  const canSplit = node.kind === 'text' && !node.textFills?.length && !node.textRuns?.some((r) => r.css)
  const [done, setDone] = useState('')
  const run = `${now}:${id}`
  const split = enabled && canSplit && done !== run && !seen ? splitOf(motions) : undefined
  // 点播放时可能正选中图层：只在之后重新选中时才停下循环。
  const heldAt = useRef(-1)
  if (!held) heldAt.current = -1
  else if (heldAt.current < 0) heldAt.current = now
  const resting = held && heldAt.current === now

  useLayoutEffect(() => {
    const el = ref.current
    if (!enabled || !el || seen) return
    const list: Animation[] = []
    for (const m of motions) {
      if (isLoop(m)) continue
      const { keyframes, timing, stagger } = motionPlayback(m)
      const parts = split ? [...el.querySelectorAll<HTMLElement>('[data-part]')] : []
      const targets = parts.length ? parts : [el]
      // 字数很多时压缩间隔，整段不超过 1.6 秒。
      const gap = Math.min(stagger, 1600 / targets.length)
      targets.forEach((target, i) => {
        const animation = safeAnimate(target, keyframes, { ...timing, delay: timing.delay + i * gap } as KeyframeAnimationOptions)
        animation.id = 'pac-motion-enter'
        list.push(animation)
      })
    }
    if (host.recording) {
      list.forEach((a) => { a.pause(); a.currentTime = 0 })
      return () => list.forEach((a) => a.cancel())
    }
    let live = true
    void Promise.allSettled(list.map((a) => a.finished)).then(() => {
      if (!live) return
      if (!host.replay) played.set(node.id, key)
      setDone(run)
    })
    return () => { live = false; for (const a of list) a.cancel() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, run])

  useLayoutEffect(() => {
    const el = ref.current
    if (!enabled || resting || !el) return
    const list = motions.filter(isLoop).map((m) => {
      const { keyframes, timing } = motionPlayback(m)
      const animation = safeAnimate(el, keyframes, timing as KeyframeAnimationOptions)
      animation.id = 'pac-motion-loop'
      if (host.recording) { animation.pause(); animation.currentTime = 0 }
      return animation
    })
    return () => { for (const a of list) a.cancel() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, run, resting])

  return split
}

/** 词或字各自成块。标点跟着前一个词，避免换行时落到行首。 */
export function splitText(text: string, by: 'word' | 'char'): string[] {
  const Segmenter = (Intl as unknown as { Segmenter?: new (l?: string, o?: object) => { segment: (s: string) => Iterable<{ segment: string }> } }).Segmenter
  const parts = Segmenter ? [...new Segmenter(undefined, { granularity: by === 'word' ? 'word' : 'grapheme' }).segment(text)].map((s) => s.segment) : by === 'word' ? text.split(/(\s+)/) : [...text]
  const out: string[] = []
  for (const part of parts) {
    const prev = out[out.length - 1]
    if (!part) continue
    if (prev && !/\s$/.test(prev) && !/^\s/.test(part) && (/^[\p{P}\p{S}]+$/u.test(part) || /^[\p{Ps}\p{Pi}]+$/u.test(prev) || (by === 'word' && /[-–—/’'&]$/.test(prev)))) out[out.length - 1] = prev + part
    else out.push(part)
  }
  return out
}

export function SplitText({ text, by }: { text: string; by: 'word' | 'char' }): ReactNode {
  const parts = splitText(text, by)
  const piece = (part: string, i: number) => /^\s+$/.test(part) ? part : <span key={i} data-part="" style={{ display: 'inline-block', whiteSpace: 'pre' }}>{part}</span>
  if (by === 'word') return parts.map(piece)
  // 逐字拆开的西文单词仍要整体换行。
  const words: string[][] = []
  for (const part of parts) {
    const last = words[words.length - 1]
    if (last && /^[\p{Script=Latin}\p{N}\p{P}]+$/u.test(part) && /[\p{Script=Latin}\p{N}]$/u.test(last[last.length - 1])) last.push(part)
    else words.push([part])
  }
  return words.map((word, i) => word.length === 1 ? piece(word[0], i) : <span key={i} style={{ display: 'inline-block', whiteSpace: 'nowrap' }}>{word.map(piece)}</span>)
}
