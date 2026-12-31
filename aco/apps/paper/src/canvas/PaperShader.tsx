import * as shaders from '@paper-design/shaders-react'
import { useContext, useEffect, useMemo, useRef, useState } from 'react'
import type { ComponentType } from 'react'
import { paperShader, shaderProps } from '../../server/shared/shaderFill.mjs'
import type { Fill } from '../model/types'
import { NodeHostContext } from './nodeHost'

const components = shaders as unknown as Record<string, ComponentType<Record<string, unknown>>>
// 截图和导出要读回画布内容。
const CONTEXT = { preserveDrawingBuffer: true }
/** 截图用固定时刻，前后两次截图可以对比。 */
export const STILL_FRAME = 6000

/** 官方 @paper-design/shaders-react 组件。滚出视口时暂停。 */
export default function PaperShader({ fill }: { fill: Fill }) {
  const { still, recording } = useContext(NodeHostContext)
  const ref = useRef<HTMLDivElement>(null)
  const [visible, setVisible] = useState(true)
  useEffect(() => {
    if (still || recording || !ref.current) return
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting), { rootMargin: '120px' })
    observer.observe(ref.current)
    return () => observer.disconnect()
  }, [still, recording])
  const props = useMemo(() => {
    const next = shaderProps(fill)
    // 官方组件不加载相对地址的图片。
    return next?.image && URL.canParse(String(next.image), document.baseURI) ? { ...next, image: new URL(String(next.image), document.baseURI).href } : next
  }, [fill])
  const Shader = components[paperShader(fill.shaderKind)?.component ?? '']
  if (!Shader || !props) return null
  const speed = Number(props.speed ?? 0)
  const paused = still || recording || !visible
  const playback = speed && paused ? { speed: 0, ...(still && { frame: Number(props.frame ?? 0) + STILL_FRAME * speed }) } : {}
  return (
    <div ref={ref} className="shader-fill" data-paper-shader=""
      data-frame={recording ? Number(props.frame ?? 0) : undefined}
      data-speed={recording ? speed : undefined}>
      <Shader {...props} {...playback}
        minPixelRatio={1} webGlContextAttributes={CONTEXT} style={{ width: '100%', height: '100%' }} />
    </div>
  )
}
