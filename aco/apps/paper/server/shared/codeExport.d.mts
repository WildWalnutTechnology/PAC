import type { DesignToken, Doc, DocNode, Fill, FlexLayout, Rect } from '../../src/model/types'

export function escapeXml(value: string): string
export function computeNodeCssStyles(doc: Doc, id: string, options?: { root?: boolean }): Record<string, string | number>
export function exportShaderJsx(fill: Fill): string
export function exportNodeAsJsx(doc: Doc, ids: string[]): string
export function exportNodeAsTailwind(doc: Doc, ids: string[]): string
export function exportNodeAsHtml(doc: Doc, ids: string[], title?: string): string
export function exportNodeAsReactCss(doc: Doc, ids: string[]): string
export function exportNodeAsCss(doc: Doc, ids: string[]): string
export function exportTokens(tokens: DesignToken[], format?: 'css' | 'tailwind' | 'json'): string
export function estimateFlex(
  box: Rect, children: DocNode[], layout: FlexLayout, gap: number,
  place: (id: string, x: number, y: number, width: number, height: number) => void,
): void
export function renderNodesToSvg(
  doc: Doc,
  ids: string[],
  options?: { measureMap?: Map<string, Rect>; shaderSnapshots?: Map<string, string> },
): { svg: string; bounds: Rect } | null
