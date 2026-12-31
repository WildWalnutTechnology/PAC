import type { Doc, DocNode, DesignToken } from '../../src/model/types'

export const TOKEN_TYPES: NonNullable<DesignToken['type']>[]
export function tokenValue(type: DesignToken['type'], input: string): string
export function acceptsToken(node: DocNode | undefined, type: DesignToken['type']): boolean
export function bindToken(node: DocNode, token: DesignToken, binding?: boolean): void
export function updateBinding(doc: Doc, token: DesignToken, changes: { name?: string; value?: string }): void
export function removeToken(doc: Doc, id: string): void
export function detachOverrides(node: DocNode, patch: Partial<DocNode>): void
