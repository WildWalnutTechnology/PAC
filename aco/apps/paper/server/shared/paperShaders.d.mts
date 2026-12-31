export interface PaperShader {
  id: string
  component: string
  name: string
  category: string
  maxColors?: number
  image?: 'required' | 'optional'
  colors: { key: string; label: string }[]
  options: { key: string; label: string; values: string[]; default: string }[]
  params: { key: string; label: string; min: number; max: number; step: number; default: number; bool?: boolean }[]
  presets: { name: string; params: Record<string, unknown> }[]
}
export const PAPER_SHADERS_VERSION: string
export const PAPER_SHADERS: PaperShader[]
