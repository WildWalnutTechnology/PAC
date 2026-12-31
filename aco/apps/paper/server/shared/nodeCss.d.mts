import type { DocNode } from '../../src/model/types'

type Css = Record<string, string>
export const marginKeys: readonly ['marginTop', 'marginRight', 'marginBottom', 'marginLeft']
export function editableGrid(grid: NonNullable<DocNode['grid']>): NonNullable<DocNode['grid']>
export function marginPixels(node: DocNode): [number, number, number, number]
export function itemCss(node: DocNode, flowDir?: 'row' | 'column', pull?: number): Css | undefined
export function splitNodeCss(css?: Css): [Css | undefined, Css | undefined]
export function dropOverridden(css: Css | undefined, patch: Partial<DocNode>): Css | undefined
export function rejoinFlow(node: DocNode): void
export function isMeasured(node: DocNode, patch: Partial<DocNode>): boolean
export function containerCss(node: DocNode, gap?: number, nodes?: Record<string, DocNode>): import('react').CSSProperties
export function sizingCss(node: DocNode, flowDir?: 'row' | 'column', inGrid?: boolean, pull?: number): import('react').CSSProperties
