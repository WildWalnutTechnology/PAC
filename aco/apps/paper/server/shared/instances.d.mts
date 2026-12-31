import type { Doc, DocNode, InstanceOverride } from '../../src/model/types'

export function componentLayers(doc: Doc, rootId: string): DocNode[]
export function instanceNode(master: DocNode, id: string, parentId: string | null, x: number, y: number): DocNode
export function canSwap(doc: Doc, instanceId: string, masterId: string): boolean
export function canFillSlot(doc: Doc, instance: DocNode, layer: DocNode, targetId: string): boolean
export function swapComponent(doc: Doc, instance: DocNode, masterId: string): void
export function overrideLayer(doc: Doc, instance: DocNode, layerId: string, patch: InstanceOverride | null): void

export function expandInstances(doc: Doc): Doc
export function detachInstances(doc: Doc, ids: string[]): void
export function detachDependents(doc: Doc, removed: string[]): void
