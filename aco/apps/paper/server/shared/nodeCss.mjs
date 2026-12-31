/**
 * node.css：图层模型没有对应字段的 CSS（camelCase 键），渲染时叠在模型样式之上。
 * 用户在检查器或画布上改了对应属性后，相关的键必须让位，否则改动看不出效果。
 */

/** 作用在文字内容上，而不是文字图层的外框上。 */
const TEXT_KEYS = new Set([
  'lineHeight', 'fontFamily', 'textShadow', 'WebkitTextFillColor', 'fontVariantNumeric', 'fontVariantLigatures', 'fontVariationSettings', 'fontStretch', 'fontKerning',
  'wordSpacing', 'textIndent', 'writingMode', 'hyphens', 'textUnderlineOffset', 'textUnderlinePosition', 'overflowWrap',
])

export function splitNodeCss(css) {
  if (!css) return [undefined, undefined]
  const box = {}
  const text = {}
  for (const [k, v] of Object.entries(css)) (TEXT_KEYS.has(k) ? text : box)[k] = v
  return [box, text]
}

const OWNED = {
  absoluteInFlex: ['left', 'right', 'top', 'bottom'],
  x: ['left', 'right', 'marginLeft', 'marginRight'], y: ['top', 'bottom', 'marginTop', 'marginBottom'],
  width: ['width', 'flex', 'flexBasis', 'aspectRatio'], height: ['height', 'flex', 'flexBasis', 'aspectRatio'],
  sizing: ['width', 'height', 'flex', 'flexBasis'], margin: ['marginTop', 'marginRight', 'marginBottom', 'marginLeft'],
  rotation: ['transform'], flipX: ['transform'], flipY: ['transform'], filter: ['filter'], backdropBlur: ['backdropFilter'],
  fontSize: ['lineHeight'], fontSizeToken: ['lineHeight'],
  fontFamily: ['fontFamily'], fontFamilyToken: ['fontFamily'],
  layout: ['justifyContent', 'flexDirection', 'rowGap', 'columnGap', 'alignContent'],
  grid: ['gridTemplateAreas', 'placeItems', 'placeContent', 'gridAutoRows', 'gridAutoColumns', 'justifyContent', 'alignContent'],
  gridColumn: ['gridArea'], gridRow: ['gridArea'], lineHeight: ['lineHeight'], lineHeightToken: ['lineHeight'], clip: ['overflow', 'overflowX', 'overflowY'], color: ['WebkitTextFillColor'],
}

/** 返回去掉冲突键之后的 css；没有变化时返回原对象。 */
export function dropOverridden(css, patch) {
  if (!css) return css
  // Imported grid areas and implicit tracks have no editable equivalent.
  // Retire them when removing the grid, not when adjusting a gap or inset.
  const gone = new Set(Object.keys(patch).flatMap((k) => {
    if ((k === 'grid' || k === 'absoluteInFlex') && patch[k]) return []
    return OWNED[k] ?? []
  }))
  if (!Object.keys(css).some((k) => gone.has(k))) return css
  const next = Object.fromEntries(Object.entries(css).filter(([k]) => !gone.has(k)))
  return Object.keys(next).length ? next : undefined
}

// Imported right/bottom anchors would otherwise offset a relative flex or grid item.
export function rejoinFlow(node) {
  if (!node.absoluteInFlex) return
  delete node.absoluteInFlex
  node.css = dropOverridden(node.css, { absoluteInFlex: false })
}

/** 文字图层按内容回写尺寸，不算用户改尺寸。 */
export const isMeasured = (node, patch) =>
  Object.keys(patch).every((k) => (k === 'width' && node.widthAuto) || (k === 'height' && node.heightAuto))

function paddingCssValue(box) {
  if (!box) return undefined
  if (box.paddingSides) {
    const t = box.paddingSides.top ?? box.paddingY ?? box.padding ?? 0
    const r = box.paddingSides.right ?? box.paddingX ?? box.padding ?? 0
    const b = box.paddingSides.bottom ?? box.paddingY ?? box.padding ?? 0
    const l = box.paddingSides.left ?? box.paddingX ?? box.padding ?? 0
    if (t === r && t === b && t === l) return t > 0 ? `${t}px` : undefined
    return `${t}px ${r}px ${b}px ${l}px`
  }
  const py = box.paddingY ?? box.padding ?? 0
  const px = box.paddingX ?? box.padding ?? 0
  if (py === 0 && px === 0) return undefined
  if (py === px) return `${py}px`
  return `${py}px ${px}px`
}

const align = { start: 'flex-start', end: 'flex-end', 'baseline-last': 'last baseline' }
const alignCss = (v) => align[v] ?? v

/** Accept the same track counts as auto_layout when opening a raw document. */
export function editableGrid(g) {
  if (!g) return g
  if (typeof g.columns === 'string' && (g.rows == null || typeof g.rows === 'string') &&
      [g.columnGap, g.rowGap, g.padding].every(Number.isFinite)) return g
  const tracks = v => Number.isInteger(v) && v > 0 && v <= 1000 ? `repeat(${v}, minmax(0, 1fr))`
    : typeof v === 'string' && v.trim() ? v : undefined
  const px = v => Number.isFinite(v) ? v : 0
  return { ...g, columns: tracks(g.columns) ?? 'auto', rows: tracks(g.rows),
    columnGap: px(g.columnGap), rowGap: px(g.rowGap), padding: px(g.padding) }
}

/** One layout for the editor, component instances, guest view, captures and generated code. */
export function containerCss(node, gap = node.layout?.gap, nodes) {
  const l = node.layout
  const g = editableGrid(node.grid)
  if (l) {
    const items = l.inlineLine && nodes && node.children.filter((id) => !nodes[id]?.absoluteInFlex)
    const inline = items?.length === 1 && nodes[items[0]]
    if (inline && inline.css?.display === 'inline-block' && !inline.absoluteInFlex && inline.sizing?.w !== 'fill'
      && l.direction === 'column' && l.mainAlign === 'start' && l.crossAlign === 'stretch' && !l.wrap
      && (!inline.alignSelf || inline.alignSelf === ({ center: 'center', right: 'end' }[l.inlineLine.textAlign] ?? 'start'))) {
      const { fontSize, lineHeight, fontFamily, textAlign, whiteSpace } = l.inlineLine
      return { display: 'block', padding: paddingCssValue(l), fontSize, lineHeight, fontFamily, textAlign, whiteSpace }
    }
    const main = Math.max(0, gap ?? 0)
    const line = Math.max(0, l.wrapGap ?? main)
    const [y, x] = l.direction === 'column' ? [main, line] : [line, main]
    return {
      display: 'flex',
      flexDirection: l.direction === 'column' ? 'column' : undefined,
      gap: x !== y ? `${y}px ${x}px` : main ? `${main}px` : undefined,
      padding: paddingCssValue(l),
      justifyContent: l.mainAlign === 'start' ? undefined : alignCss(l.mainAlign),
      alignItems: l.crossAlign === 'stretch' ? undefined : alignCss(l.crossAlign),
      flexWrap: l.wrap ? 'wrap' : undefined,
      alignContent: l.wrap ? alignCss(l.alignContent) : undefined,
    }
  }
  if (g) return {
    display: 'grid', gridTemplateColumns: g.columns, gridTemplateRows: g.rows || undefined,
    columnGap: g.columnGap ? `${g.columnGap}px` : undefined, rowGap: g.rowGap ? `${g.rowGap}px` : undefined,
    padding: paddingCssValue(g), gridAutoFlow: g.autoFlow, justifyItems: g.justifyItems, alignItems: g.alignItems,
  }
  return {}
}

export const marginKeys = ['marginTop', 'marginRight', 'marginBottom', 'marginLeft']

// Keep authored CSS units on the canvas. Offline estimates use only known px.
export function marginPixels(node) {
  return marginKeys.map(key => {
    const value = node.css?.[key]
    return /^-?[\d.]+px$/.test(value) ? parseFloat(value) || 0 : node.margin ?? 0
  })
}

export function itemCss(node, flowDir, pull) {
  if (!pull || !flowDir || node.absoluteInFlex) return node.css
  const key = flowDir === 'row' ? 'marginLeft' : 'marginTop'
  if (node.css?.[key] == null) return node.css
  const value = node.css[key]
  const combined = /^-?[\d.]+px$/.test(value) ? (parseFloat(value) + pull) + 'px'
    : value === 'auto' ? value : `calc(${value} - ${-pull}px)`
  return { ...node.css, [key]: combined }
}

export function sizingCss(node, flowDir, inGrid, pull = 0) {
  const flow = !node.absoluteInFlex && (flowDir || inGrid)
  const w = flow && node.sizing?.w
  const h = flow && node.sizing?.h
  const style = {
    width: w === 'hug' ? 'fit-content' : node.widthAuto ? 'max-content' : node.layout?.hugW ? 'fit-content' : `${node.width}px`,
    height: h === 'hug' || node.layout?.hugH ? 'fit-content' : node.heightAuto ? 'auto' : `${node.height}px`,
  }
  if (!flow) return style
  if (node.margin) style.margin = `${node.margin}px`
  if (flowDir) {
    const row = flowDir === 'row'
    const main = row ? w : h, cross = row ? h : w
    if (node.flexShrink !== undefined || main === 'fixed') style.flexShrink = node.flexShrink ?? 0
    const key = row ? 'marginLeft' : 'marginTop'
    if (pull && node.css?.[key] == null) style[key] = `${pull + (node.margin ?? 0)}px`
    if (node.alignSelf) style.alignSelf = alignCss(node.alignSelf)
    if (main === 'fill') {
      style.flexGrow = 1
      style.flexBasis = '0px'
      style[row ? 'minWidth' : 'minHeight'] = '0px'
    }
    if (cross === 'fill' || node.alignSelf === 'stretch') {
      style.alignSelf = 'stretch'
      style[row ? 'height' : 'width'] = 'auto'
    }
  } else if (inGrid) {
    if (node.alignSelf) style.alignSelf = node.alignSelf
    if (node.gridColumn) style.gridColumn = node.gridColumn
    else if (node.gridColSpan > 1) style.gridColumn = `span ${node.gridColSpan}`
    if (node.gridRow) style.gridRow = node.gridRow
    else if (node.gridRowSpan > 1) style.gridRow = `span ${node.gridRowSpan}`
    // Percentages measure the grid area before the item's outer margins.
    const [top, right, bottom, left] = marginPixels(node)
    const full = inset => inset ? `calc(100% ${inset > 0 ? '-' : '+'} ${Math.abs(inset)}px)` : '100%'
    if (w === 'fill') style.width = full(left + right)
    if (h === 'fill') style.height = full(top + bottom)
  }
  return style
}
