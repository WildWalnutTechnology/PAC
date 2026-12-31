import { lazy, memo, Suspense } from 'react'
import { resolveShaderFill } from '../../server/shared/shaderFill.mjs'
import type { Fill } from '../model/types'

const PaperShader = lazy(() => import('./PaperShader'))

export const ShaderFill = memo(function ShaderFill({ fill }: { fill: Fill }) {
  return <Suspense fallback={<i hidden data-shader-loading="" />}><PaperShader fill={resolveShaderFill(fill)} /></Suspense>
})
