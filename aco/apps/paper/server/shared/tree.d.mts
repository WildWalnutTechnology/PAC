import type { Doc, DocNode } from '../../src/model/types'

export function componentRefs(node: DocNode): string[]
export function isValidDesignTree(doc: Doc): boolean
export function assertDesignTree(doc: Doc): void
export function reaches(nodes: Doc['nodes'], id: string, target: string): boolean
export function remapInstances(nodes: Doc['nodes'], copies: Map<string, string>): void
