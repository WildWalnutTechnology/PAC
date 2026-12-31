import type { DocNode } from '../../src/model/types'

export function decodeEntities(str: string): string
export function applyCssToNode(node: DocNode, style: Record<string, string>, ctx?: { em?: number; vw?: number; vh?: number; parentW?: number; parentH?: number; dir?: 'row' | 'column' | 'grid' }): DocNode
export function importHtmlToNodes(
  html: string,
  options?: {
    parentId?: string | null
    existingIds?: Set<string>
    designLayout?: boolean
    offsetX?: number
    offsetY?: number
    imageSizes?: ReadonlyMap<string, { width: number; height: number }>
    parentSize?: { w: number; h?: number; dir?: 'row' | 'column' | 'grid'; crossAlign?: string }
  },
): { rootIds: string[]; nodes: Record<string, DocNode>; unnamed: string[]; title?: string; warnings?: string[] }
