/** 随应用打包、任何设备都能显示的字体。 */
export const BUNDLED_FONTS = [
  { name: 'Inter', kind: 'sans' }, { name: 'Geist', kind: 'sans' }, { name: 'Instrument Sans', kind: 'sans' }, { name: 'Manrope', kind: 'sans' }, { name: 'Outfit', kind: 'sans' },
  { name: 'Space Grotesk', kind: 'sans' }, { name: 'Bricolage Grotesque', kind: 'sans' }, { name: 'Syne', kind: 'sans' }, { name: 'Matter', kind: 'sans' },
  { name: 'Instrument Serif', kind: 'serif' }, { name: 'Cormorant Garamond', kind: 'serif' }, { name: 'Fraunces', kind: 'serif' }, { name: 'Playfair Display', kind: 'serif' }, { name: 'Newsreader', kind: 'serif' },
  { name: 'Geist Mono', kind: 'mono' }, { name: 'JetBrains Mono', kind: 'mono' }, { name: 'Paper Mono', kind: 'mono' },
  { name: 'Noto Sans SC', kind: 'sans' }, { name: 'Noto Serif SC', kind: 'serif' },
]
const kinds = new Map(BUNDLED_FONTS.map((f) => [f.name.toLowerCase(), f.kind]))
const GENERIC = /^(system-ui|sans-serif|serif|monospace|ui-[a-z-]+|cursive|fantasy)$/i

/** 补上后备字体。衬线标题里的中文用宋体，不落到系统黑体。 */
export function fontStack(family = 'Inter') {
  const name = family.trim()
  const quoted = GENERIC.test(name) || name.includes(',') || /^["']/.test(name) ? name : `"${name}"`
  const kind = kinds.get(name.replace(/^["']|["']$/g, '').toLowerCase())
  if (kind === 'serif' || name === 'serif') return `${quoted}, "Noto Serif SC", serif`
  if (kind === 'mono') return `${quoted}, ui-monospace, "Noto Sans SC", monospace`
  return `${quoted}, system-ui, "Noto Sans SC", sans-serif`
}
