import type { DocNode, FlexLayout, Rect, SizingMode } from '../../src/model/types'

export interface LayoutItem { id: string; rect: Rect }
export function retainChildPins(nodes: Record<string, DocNode>, frame: DocNode, measured: Rect): void
export function placePins(nodes: Record<string, DocNode>, node: DocNode, outer?: Rect | null, measured?: Rect | null): void
export interface LayoutTree { direction: 'row' | 'column'; gap: number; gaps: number[]; crossAlign: 'start' | 'center' | 'end'; wrap?: boolean; wrapGap?: number; rect?: Rect; children: (string | LayoutTree)[] }
export function inferTree(items: LayoutItem[]): LayoutTree
export function inferForFrame(frame: { width: number; height: number }, items: LayoutItem[]): { tree: LayoutTree; layout: FlexLayout; fill: string[] }
export function backdropOf(items: LayoutItem[], nodes: Record<string, DocNode>): LayoutItem | null
export function boxStyleOf(node: DocNode): Partial<DocNode>
export function wrapSiblings(nodes: Record<string, DocNode>, siblings: string[], selected: string[], rectOf: (id: string) => Rect | null, newId: () => string, auto: boolean): DocNode
export function contentBox(doc: { nodes: Record<string, DocNode> }, id: string, measured?: Rect | null): { w: number; h?: number; dir?: 'row' | 'column' | 'grid'; crossAlign?: string }
export function insideBorder(node: DocNode, box: Rect): Rect
export function editableLayout(node: DocNode): FlexLayout | undefined
export function gridFromFrame(frame: DocNode, initialPadding?: number): Partial<DocNode>
export function setAxisSizing(node: DocNode, axis: 'w' | 'h', mode: SizingMode, measured: number | undefined, inFlow: boolean): void
export function applyAutoLayout(nodes: Record<string, DocNode>, frameId: string, rectOf: (id: string) => Rect | null | undefined, newId: () => string): FlexLayout
export function bakeLayout(nodes: Record<string, DocNode>, frameId: string, rectOf: (id: string) => Rect | null | undefined): void
export function gapPull(nodes: Record<string, DocNode>, parent: DocNode, childId: string): number
export function flowLines(rects: (Rect | undefined)[], row: boolean): { start: number; end: number; indices: number[] }[]
export function flowIndexAt(parent: DocNode, rects: (Rect | undefined)[], point: { x: number; y: number }): number
export function reorderFlow(parent: DocNode, nodes: Record<string, DocNode>, selected: Set<string>, rectOf: (id: string) => Rect | null, dx: number, dy: number): string[] | null
