import type { DocNode } from '../../src/model/types'

export interface SvgDesign {
  width: number
  height: number
  src: string
  layers: Omit<DocNode, 'id' | 'parentId'>[]
}
export function inspectSvg(source: string, requested?: { width: number; height: number }, generated?: boolean): SvgDesign
export function unpackSvg(nodes: Record<string, DocNode>, frame: DocNode, layers: SvgDesign['layers'], newId: () => string): void
