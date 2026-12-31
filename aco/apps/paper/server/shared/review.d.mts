import type { Doc, Rect } from '../../src/model/types'

export interface ReviewIssue {
  level: 'error' | 'warn' | 'info'
  rule: string
  nodeId: string
  name: string
  message: string
}

export interface ReviewReport {
  ok: boolean
  issues: ReviewIssue[]
  contrast?: Array<{ name: string; nodeId: string; ratio: number; required: number; samples: number }>
  more?: number
  stats: { layers: number; texts: number; families: string[]; moving: number; autoLayout: number }
}

export function reviewDesign(nodes: Doc['nodes'], topId: string, rects: Record<string, Rect> | null, tokens?: Doc['tokens'], uiText?: (key: string, ...values: unknown[]) => string): ReviewReport
