import type { Doc, DocNode, Rect } from '../../src/model/types'

export function isFlowItem(doc: Doc, node: DocNode): boolean
export function pinnedRect(node: DocNode, parent: DocNode, outer: Rect): Rect
export function pinCss(node: DocNode, parent?: DocNode | null): import('react').CSSProperties | undefined
export function rebasePins(doc: Doc, node: DocNode, parentRect: Rect | null, patch: Partial<DocNode>): void
export function resizeBox(doc: Doc, node: DocNode, start: Rect, next: Partial<Pick<Rect, 'width' | 'height'>>, source?: Doc): void
export function previewDocument(doc: Doc, id: string, width?: number): Doc
export function scaleTree(doc: Doc, id: string, factor: number, source?: Doc): DocNode
