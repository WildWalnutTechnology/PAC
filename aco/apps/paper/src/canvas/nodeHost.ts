import { createContext } from 'react'
import type { DocNode } from '../model/types'

/** What the canvas nodes need from their surroundings. The read-only viewer has no editor store. */
export interface NodeHost {
  useEditingId: () => string | null
  /** Nodes smaller than this are skipped at the current zoom. */
  useHiddenBelow: () => number
  useGuides: () => boolean
  /** Loops rest while the layer (or something inside it) is selected, so handles and layer stay together. */
  useMotionHeld: (node: DocNode) => boolean
  /** Snapshots render the settled design: no motion, shaders on a fixed frame. */
  still?: boolean
  /** A requested replay in a separate preview. It never changes the canvas play history. */
  replay?: boolean
  /** An isolated export stage whose clock advances one video frame at a time. */
  recording?: boolean
  updateNode: (id: string, patch: Partial<DocNode>, record?: boolean) => void
  setEditing: (id: string | null) => void
}

export const viewOnlyHost: NodeHost = {
  useEditingId: () => null,
  useHiddenBelow: () => 0,
  useGuides: () => false,
  useMotionHeld: () => false,
  updateNode: () => {},
  setEditing: () => {},
}

export const NodeHostContext = createContext<NodeHost>(viewOnlyHost)

const LOD_STEPS: Array<[number, number]> = [
  [0.4, 7.5],
  [0.2, 15],
  [0.1, 30],
  [0.05, 60],
  [0.025, 120],
]

export function lodThreshold(scale: number): number {
  let hide = 0
  for (const [s, px] of LOD_STEPS) if (scale < s) hide = px
  return hide
}
