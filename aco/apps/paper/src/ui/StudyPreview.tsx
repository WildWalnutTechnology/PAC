import { useLayoutEffect, useRef, useState } from 'react'
import { NodeHostContext, viewOnlyHost } from '../canvas/nodeHost'
import { NodeView } from '../canvas/NodeView'
import type { Doc } from '../model/types'

const still = { ...viewOnlyHost, still: true }

/** Render the actual layers fitted into a thumbnail, including auto height, SVG and type. */
export function StudyPreview({ doc, board }: { doc: Doc; board?: string }) {
  const parent = useRef<HTMLDivElement>(null)
  const id = board ?? doc.pages[0]?.artboards[0]
  const frame = doc.nodes[id]
  const [scale, update] = useState(0)
  useLayoutEffect(() => {
    const el = parent.current
    const layer = el?.querySelector<HTMLElement>('[data-node-id]')
    if (!el || !layer) return
    const measure = () => {
      const width = Math.max(1, layer.offsetWidth), height = Math.max(1, layer.offsetHeight)
      update(Math.min(el.clientWidth / width, el.clientHeight / height))
    }
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    observer.observe(layer)
    measure()
    return () => observer.disconnect()
  }, [doc, id])
  if (!frame) return null
  return (
    <div className="study-preview" ref={parent} aria-hidden="true">
      <div style={{ transform: `scale(${scale})`, width: frame.width }}>
        <NodeHostContext.Provider value={still}>
          <NodeView node={{ ...frame, x: 0, y: 0 }} doc={doc} readOnly isArtboard={frame.kind === 'frame'} />
        </NodeHostContext.Provider>
      </div>
    </div>
  )
}
