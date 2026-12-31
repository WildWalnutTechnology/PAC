import type { DocNode, Fill } from '../../src/model/types'
import type { PaperShader } from './paperShaders.mjs'

export const SHADER_SAMPLE: string
export function shaderForLayer(node: DocNode, fill: Fill): Fill
export function replaceImageSource(node: DocNode, src: string): void
export function paperShader(id?: string): PaperShader | undefined
export function resolveShaderFill(source: Fill): Fill
export function findShader(name?: string): PaperShader | undefined
export function findPreset(name?: string, shader?: PaperShader): { shader: PaperShader; preset: PaperShader['presets'][number] } | undefined
export function shaderFill(shader: PaperShader, props?: Record<string, unknown>, preset?: PaperShader['presets'][number]): Fill
export function shaderProps(fill: Fill): Record<string, unknown> | null
export function changedShaderProps(fill: Fill): [string, unknown][]
export function shaderFromAttributes(name: string, attrs?: Record<string, unknown>): { fill?: Fill; error?: string; warning?: string }
