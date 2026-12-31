import { setEditing, updateNode, useEditor } from '../model/store'
import { lodThreshold } from './nodeHost'
import type { NodeHost } from './nodeHost'

export const editorHost: NodeHost = {
  useEditingId: () => useEditor((s) => s.ui.editingId),
  useHiddenBelow: () => useEditor((s) => lodThreshold(s.camera.scale)),
  useGuides: () => useEditor((s) => s.ui.guidesEnabled),
  useMotionHeld: (node) => useEditor((s) => {
    if (!node.animations?.length) return false
    return s.ui.selection.some((id) => {
      for (let at: string | null | undefined = id, n = 0; at && n < 200; n += 1) {
        if (at === node.id) return true
        at = s.doc.nodes[at]?.parentId
      }
      return false
    })
  }),
  updateNode,
  setEditing,
}
