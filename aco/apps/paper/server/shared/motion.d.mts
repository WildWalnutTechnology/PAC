import type { DocNode, Motion } from '../../src/model/types'

export interface MotionPreset {
  id: string
  name: string
  kind: 'enter' | 'loop'
  duration: number
  easing: string
  amount: number
  split?: 'word' | 'char'
  stagger?: number
}
export const MOTION_PRESETS: MotionPreset[]
export function motionPreset(id?: string): MotionPreset | undefined
export function normalizeMotion(input: unknown): Motion | null
export function motionIterations(m: Motion): number
export function isLoop(m: Motion): boolean
export function motionPlayback(m: Motion): {
  split?: 'word' | 'char'
  stagger: number
  keyframes: Record<string, string | number>[]
  timing: { duration: number; delay: number; easing: string; iterations: number; direction: string; fill: string }
}
export function motionFromCss(style: Record<string, string>, keyframes?: Record<string, Motion['keyframes']>): Motion[]
export function motionToCss(list: Motion[], sheet: Map<string, string>): string
export function keyframesCss(sheet: Map<string, string>): string
export function autoMotion(nodes: Record<string, DocNode>, rootIds: string[], options?: { startDelay?: number; fillMissing?: boolean }): number
