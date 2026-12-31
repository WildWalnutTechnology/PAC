import { dropOverridden } from './nodeCss.mjs'

/**
 * 自动布局的推断：看图层现在怎么摆，得出方向、间距、对齐和内边距，套上布局后画面基本不动。
 * 编辑器（⇧A、右栏 Flex）和 MCP 的 auto_layout 共用。
 */

const median = (list) => {
  const s = [...list].sort((a, b) => a - b)
  return s.length ? (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2 : 0
}
const spread = (list) => Math.max(...list) - Math.min(...list)
const end = (r, a) => (a === 'x' ? r.x + r.width : r.y + r.height)
const size = (r, a) => (a === 'x' ? r.width : r.height)
const round = (value) => Math.round(value * 1e6) / 1e6
// Browser measurements are in subpixels. Rounding a pair of insets to integers
// can consume the space needed by the last card in a row.
const snap = (value) => Math.round(value * 64) / 64
const near = (a, b, t = 2) => Math.abs(a - b) <= t

/** 沿某个方向把互相重叠的图层归成一组，返回按位置排序的组。 */
function bands(items, axis) {
  const out = []
  for (const item of [...items].sort((a, b) => a.rect[axis] - b.rect[axis])) {
    const band = out.at(-1)
    const slack = band ? Math.min(size(item.rect, axis), band.end - band.start) * 0.3 : 0
    if (band && item.rect[axis] < band.end - Math.max(1, slack)) {
      band.items.push(item)
      band.end = Math.max(band.end, end(item.rect, axis))
    } else out.push({ start: item.rect[axis], end: end(item.rect, axis), items: [item] })
  }
  return out
}

const boundsOf = (items) => {
  const x = Math.min(...items.map((i) => i.rect.x)), y = Math.min(...items.map((i) => i.rect.y))
  return { x, y, width: Math.max(...items.map((i) => end(i.rect, 'x'))) - x, height: Math.max(...items.map((i) => end(i.rect, 'y'))) - y }
}

function crossAlignOf(items, axis) {
  const starts = spread(items.map((i) => i.rect[axis]))
  const ends = spread(items.map((i) => end(i.rect, axis)))
  const centers = spread(items.map((i) => i.rect[axis] + size(i.rect, axis) / 2))
  const best = Math.min(starts, centers, ends)
  // 一样整齐时，横排偏居中，竖排偏靠左。
  if (axis === 'y' && centers <= best + 1) return 'center'
  if (starts <= best + 1) return 'start'
  return centers <= best + 1 ? 'center' : 'end'
}

const lineOf = (items, direction) => {
  const main = direction === 'row' ? 'x' : 'y'
  const sorted = [...items].sort((a, b) => a.rect[main] - b.rect[main])
  const gaps = sorted.slice(1).map((it, i) => it.rect[main] - end(sorted[i].rect, main))
  // Use a common gutter and keep deliberate extra spacing on individual items.
  const gap = gaps.length > 1 && spread(gaps) > 0.05 ? Math.max(0, Math.min(...gaps)) : median(gaps)
  return { direction, order: sorted, gaps, gap: snap(gap), crossAlign: crossAlignOf(items, main === 'x' ? 'y' : 'x') }
}

// A line of tags may hold a different number of items on each row. Infer wrap
// only if replaying the line breaks with the observed widths gives those rows.
function wrappedRows(items, rows) {
  if (rows.length < 2 || !rows.some(r => r.items.length > 1) || spread(items.map(i => i.rect.height)) > 2) return
  const lines = rows.map(r => lineOf(r.items, 'row'))
  const across = lines.flatMap(line => line.gaps)
  const down = rows.slice(1).map((r, i) => r.start - rows[i].end)
  if (spread(across) > 4 || spread(down) > 4 || Math.min(...across, ...down) < 0) return
  const first = lines[0].order[0].rect.x
  if (lines.some(line => !near(line.order[0].rect.x, first, 0.5))) return
  const width = boundsOf(items).width
  const widths = lines.map(line => line.order.reduce((sum, i) => sum + i.rect.width, 0))
  const limits = lines.flatMap((line, i) => line.gaps.length ? [(width - widths[i]) / line.gaps.length] : [])
  const gap = Math.floor(Math.min(median(across), ...limits) * 64 + 1e-5) / 64
  for (const [i, line] of lines.entries()) {
    let x = first
    for (const item of line.order) {
      if (!near(item.rect.x, x) || !near(item.rect.y, rows[i].start)) return
      x += item.rect.width + gap
    }
    const next = lines[i + 1]?.order[0]
    if (next && x - first + next.rect.width <= width + 0.01) return
  }
  return { direction: 'row', gap, wrapGap: snap(median(down)), gaps: across, crossAlign: 'start', wrap: true, children: lines.flatMap(l => l.order.map(i => i.id)) }
}

/**
 * items: [{ id, rect }]。返回一棵布局树：
 * { direction, gap, crossAlign, wrap?, children: [id | 子树] }，子树另带 rect。
 */
export function inferTree(items) {
  if (items.length <= 1) return { direction: 'row', gap: 8, crossAlign: 'start', gaps: [], children: items.map((i) => i.id) }
  const cols = bands(items, 'x'), rows = bands(items, 'y')
  const plain = (line) => ({ direction: line.direction, gap: line.gap, gaps: line.gaps, crossAlign: line.crossAlign, children: line.order.map((i) => i.id) })
  if (rows.length === 1 && cols.length === items.length) return plain(lineOf(items, 'row'))
  if (cols.length === 1 && rows.length === items.length) return plain(lineOf(items, 'column'))
  // 斜着错开的一串：哪个方向拉得更开就按哪个方向排。
  if (rows.length === items.length && cols.length === items.length) {
    const b = boundsOf(items)
    return plain(lineOf(items, b.width >= b.height ? 'row' : 'column'))
  }
  const wrap = wrappedRows(items, rows)
  if (wrap) return wrap
  // 先切成能分开的行（或列），每一份再各自推断。
  const split = rows.length > 1 ? rows : cols.length > 1 ? cols : null
  if (!split) {
    const b = boundsOf(items)
    return plain(lineOf(items, b.width >= b.height ? 'row' : 'column'))
  }
  const groups = split.map((band) => ({ rect: boundsOf(band.items), id: band.items.length === 1 ? band.items[0].id : { ...inferTree(band.items), rect: boundsOf(band.items) } }))
  return plain(lineOf(groups, split === rows ? 'column' : 'row'))
}

/** 给已有的容器套布局：再加上内边距、撑满和两端对齐的判断。rect 都相对容器左上角。 */
export function inferForFrame(frame, items) {
  const tree = inferTree(items)
  if (!items.length) return { tree, layout: { direction: 'column', gap: 8, padding: 0, mainAlign: 'start', crossAlign: 'start' }, fill: [] }
  const b = boundsOf(items)
  const side = {
    left: Math.max(0, snap(b.x)), top: Math.max(0, snap(b.y)),
    right: Math.max(0, snap(frame.width - b.x - b.width)), bottom: Math.max(0, snap(frame.height - b.y - b.height)),
  }
  const row = tree.direction === 'row'
  const [mainA, mainB, crossA, crossB] = row ? ['left', 'right', 'top', 'bottom'] : ['top', 'bottom', 'left', 'right']
  let mainAlign = 'start', crossAlign = tree.crossAlign
  const pads = { ...side }
  let hugMain = !tree.wrap && near(side[mainA], side[mainB]), hugCross = near(side[crossA], side[crossB])
  // 两头贴边、中间空出一大段，是导航栏那样的两端对齐。
  const widest = Math.max(0, ...tree.gaps)
  const balanced = near(side[mainA], side[mainB], 4)
  // 标志、导航和右侧操作常分为两组。保留组内间距，把唯一的大空隙留给两端对齐。
  if (row && balanced && !tree.wrap && tree.gaps.length > 1 && widest > Math.max(48, side[mainA] * 1.5)
    && tree.gaps.filter((gap) => gap > widest / 2).length === 1 && tree.children.every((id) => typeof id === 'string')) {
    const byId = new Map(items.map((i) => [i.id, i]))
    const cut = tree.gaps.indexOf(widest) + 1
    tree.children = [tree.children.slice(0, cut), tree.children.slice(cut)].map((ids) => {
      if (ids.length === 1) return ids[0]
      const group = ids.map((id) => byId.get(id))
      return { ...inferTree(group), rect: boundsOf(group) }
    })
    tree.gaps = [widest]
  }
  if (balanced && !tree.wrap && tree.gaps.length && widest > Math.max(40, side[mainA] * 1.5) && (tree.gaps.length === 1 || spread(tree.gaps) <= 4)) { mainAlign = 'space-between'; hugMain = false }
  else if (!hugMain && !tree.wrap) {
    if (side[mainA] > side[mainB] * 2 && side[mainA] > side[mainB] + 8) { mainAlign = 'end'; pads[mainA] = Math.min(side[mainA], side[mainB]) }
    else pads[mainB] = Math.min(side[mainA], side[mainB])
  }
  if (!hugCross) {
    if ((items.length === 1 || crossAlign === 'end') && side[crossA] > side[crossB] * 2 && side[crossA] > side[crossB] + 8) { crossAlign = 'end'; pads[crossA] = side[crossB] }
    else if (crossAlign === 'start') pads[crossB] = Math.min(side[crossA], side[crossB])
  } else if (items.length === 1 || crossAlign === 'center') {
    // 两边留白相等且内容居中，容器尺寸以后怎么变都应该居中。
    crossAlign = items.length === 1 && side[crossA] <= 1 ? 'start' : crossAlign === 'start' && !row ? 'start' : 'center'
  }
  const { left, right, top, bottom } = pads
  const even = left === right && top === bottom
  const layout = {
    direction: tree.direction, gap: mainAlign === 'space-between' ? 0 : Math.max(-999, tree.gap), padding: even && left === top ? left : 0, mainAlign, crossAlign,
    ...(even ? (left === top ? {} : { paddingX: left, paddingY: top }) : { paddingSides: { top, right, bottom, left } }),
    ...(tree.wrap ? { wrap: true, wrapGap: tree.wrapGap, alignContent: 'start' } : {}),
    ...(row ? { hugW: hugMain, hugH: hugCross } : { hugW: hugCross, hugH: hugMain }),
  }
  // 横向占满内容区的图层跟着容器变宽。
  const inner = frame.width - left - right
  const full = !row ? items.filter((i) => tree.children.includes(i.id) && near(i.rect.width, inner, 0.05)).map((i) => i.id) : []
  if (full.length && items.length > 1) layout.hugW = false
  return { tree, layout, fill: items.length > 1 ? full : [] }
}

const BOX_STYLE = ['fill', 'fillToken', 'fills', 'radius', 'radiusToken', 'radiusCorners', 'stroke', 'strokeWidth', 'strokeDash', 'strokeSides', 'outline', 'shadow', 'shadows', 'opacity', 'opacityToken', 'blendMode', 'filter', 'backdropBlur', 'css', 'animations', 'exportMeta']

/** 选中的图层里有一块垫在所有内容下面的矩形，就把它变成容器（按钮、卡片的常见画法）。 */
export function backdropOf(items, nodes) {
  if (items.length < 2) return null
  const area = (i) => i.rect.width * i.rect.height
  const big = items.reduce((a, b) => (area(b) > area(a) ? b : a))
  const node = nodes[big.id]
  if (!node || node.component || node.locked || node.children?.length || !(node.kind === 'rect' || node.kind === 'frame')) return null
  const holds = items.every((i) => i === big || (i.rect.x >= big.rect.x - 1 && i.rect.y >= big.rect.y - 1 && end(i.rect, 'x') <= end(big.rect, 'x') + 1 && end(i.rect, 'y') <= end(big.rect, 'y') + 1))
  return holds && items[0] === big ? big : null
}
export const boxStyleOf = (node) => Object.fromEntries(BOX_STYLE.filter((k) => node[k] !== undefined).map((k) => [k, node[k]]))

/** CSS 的绝对坐标从边框内侧开始，画布和截图量到的是外沿。 */
export function insideBorder(node, box) {
  const side = (key) => {
    const stroke = node.strokeSides?.[key]
    if (!(stroke?.color ?? node.stroke) || (!node.strokeSides && node.strokeDash?.length)) return 0
    return Math.max(0, Math.floor(stroke?.width ?? node.strokeWidth ?? 1))
  }
  const left = side('left'), top = side('top')
  return { x: box.x + left, y: box.y + top, width: box.width - left - side('right'), height: box.height - top - side('bottom') }
}

// Baking a measured size is not a resize gesture. A pinned descendant
// already follows this difference in CSS and must keep its reference.
export function retainChildPins(nodes, frame, measured) {
  if (!measured) return
  for (const id of frame.children ?? []) {
    const child = nodes[id]
    if (!child || ((frame.layout || frame.grid) && !child.absoluteInFlex)) continue
    if (child.constraintsX && frame.width !== measured.width) child.pinWidth ??= frame.width
    if (child.constraintsY && frame.height !== measured.height) child.pinHeight ??= frame.height
  }
}

/** A different containing block needs its own reference box. The caller
 * supplies the new local position, already converted from the canvas. */
export function placePins(nodes, node, outer, measured) {
  if (!node.constraintsX && !node.constraintsY && !node.pinWidth && !node.pinHeight) return
  const parent = nodes[node.parentId]
  for (const [key, base, dim] of [['constraintsX', 'pinWidth', 'width'], ['constraintsY', 'pinHeight', 'height']]) {
    delete node[base]
    if (!node[key]) continue
    if (parent && outer && Math.abs(outer[dim] - parent[dim]) > 0.01) node[base] = round(outer[dim])
    if (node[key] === 'stretch' && measured && Math.abs(measured[dim] - node[dim]) > 0.01) {
      retainChildPins(nodes, node, measured)
      node[dim] = round(measured[dim])
    }
  }
}

/** 父图层的内容区大小和流向，供百分比换算。 */
export function contentBox(doc, id, measured) {
  const node = doc.nodes[id]
  if (!node) return {}
  const inner = insideBorder(node, measured ?? node)
  const box = node.layout ?? node.grid
  const pad = (side, axis) => box?.paddingSides?.[side] ?? box?.[axis] ?? box?.padding ?? 0
  return {
    w: Math.max(1, inner.width - pad('left', 'paddingX') - pad('right', 'paddingX')),
    h: node.heightAuto || node.layout?.hugH ? undefined : Math.max(1, inner.height - pad('top', 'paddingY') - pad('bottom', 'paddingY')),
    dir: node.layout ? node.layout.direction ?? 'row' : node.grid ? 'grid' : undefined,
    crossAlign: node.layout?.crossAlign,
  }
}

/** Use the rendered size for a newly fixed axis. Never reset the other axis or its imported CSS. */
export function setAxisSizing(node, axis, mode, measured, inFlow) {
  const dim = axis === 'w' ? 'width' : 'height'
  const hug = axis === 'w' ? 'hugW' : 'hugH'
  const auto = dim + 'Auto'
  const fit = mode === 'hug'
  if (mode === 'fixed' && measured != null) node[dim] = Math.max(1, round(measured))
  if (node.layout) node.layout[hug] = fit
  if (fit && (node.kind === 'text' || (!inFlow && !node.layout))) node[auto] = true
  else delete node[auto]
  if (inFlow) node.sizing = { ...node.sizing, [axis]: mode }
  else if (node.sizing) delete node.sizing[axis]
  node.css = dropOverridden(node.css, { [dim]: node[dim] })
}

/** Older designs kept CSS's second gap on the box. Read it until the next layout edit. */
export function editableLayout(node) {
  let l = node.layout
  if (!l) return l
  // A minimal MCP or imported frame can omit any default. Match the CSS
  // used for painting without writing back a new revision merely on open.
  if (!l.direction || !Number.isFinite(l.gap) || !Number.isFinite(l.padding) ||
      typeof l.mainAlign !== 'string' || typeof l.crossAlign !== 'string') {
    l = {
      ...l,
      direction: l.direction === 'column' ? 'column' : 'row',
      gap: Number.isFinite(l.gap) ? l.gap : 0,
      padding: Number.isFinite(l.padding) ? l.padding : 0,
      mainAlign: typeof l.mainAlign === 'string' ? l.mainAlign : 'start',
      crossAlign: typeof l.crossAlign === 'string' ? l.crossAlign : 'stretch',
    }
  }
  if (!node.css) return l
  const raw = l.direction === 'row' ? node.css.rowGap : node.css.columnGap
  const wrapGap = l.wrapGap === undefined && typeof raw === 'string' && /^[\d.]+px$/.test(raw) ? Number.parseFloat(raw) : l.wrapGap
  const mainAlign = /^space-(around|evenly)$/.test(node.css.justifyContent) ? node.css.justifyContent : l.mainAlign
  return wrapGap === l.wrapGap && mainAlign === l.mainAlign ? l : { ...l, wrapGap, mainAlign }
}

/** Keep physical gutters and the two independent sizing modes when changing layout engines. */
export function gridFromFrame(frame, initialPadding = 12) {
  const l = editableLayout(frame)
  const main = Math.max(0, l?.gap ?? 12)
  const line = Math.max(0, l?.wrapGap ?? main)
  const column = l?.direction === 'column'
  return {
    layout: undefined,
    widthAuto: frame.widthAuto || l?.hugW || undefined,
    heightAuto: frame.heightAuto || l?.hugH || undefined,
    grid: {
      columns: 'repeat(3, minmax(0, 1fr))',
      columnGap: column ? line : main, rowGap: column ? main : line,
      padding: l?.padding ?? initialPadding, paddingX: l?.paddingX, paddingY: l?.paddingY, paddingSides: l?.paddingSides,
      ...frame.grid,
    },
  }
}

/** Wrap a run of siblings in stacking order. Both the canvas and MCP pass world-space rectangles. */
export function wrapSiblings(nodes, siblings, selected, rectOf, newId, auto) {
  const ids = new Set(selected)
  const items = siblings.filter((id) => ids.has(id)).map((id) => ({ id, rect: rectOf(id) }))
  if (!items.length || items.length !== ids.size || items.some((item) => !item.rect)) throw new Error('Pick siblings on the same page')
  const parentId = nodes[items[0].id].parentId
  const parent = nodes[parentId]
  const back = auto && backdropOf(items, nodes)
  const box = back ? back.rect : boundsOf(items)
  const origin = parent ? insideBorder(parent, rectOf(parentId)) : { x: 0, y: 0 }
  const id = newId()
  const frame = nodes[id] = {
    id, kind: 'frame', name: back ? nodes[back.id].name : 'Frame', parentId,
    children: items.filter((item) => item !== back).map((item) => item.id),
    x: round(box.x - origin.x), y: round(box.y - origin.y),
    width: Math.max(1, round(box.width)), height: Math.max(1, round(box.height)),
    fill: 'transparent', visible: true, clip: false,
    ...(back ? boxStyleOf(nodes[back.id]) : {}),
  }
  const inFlow = parent?.layout || parent?.grid
  if (inFlow && items.every((item) => nodes[item.id].absoluteInFlex)) frame.absoluteInFlex = true
  if (inFlow) frame.flexShrink = 0
  const index = siblings.indexOf(items[0].id)
  const rest = siblings.filter((key) => !ids.has(key))
  rest.splice(index, 0, id)
  siblings.splice(0, siblings.length, ...rest)
  const inner = insideBorder(frame, box)
  for (const item of items) {
    if (item === back) { delete nodes[item.id]; continue }
    const child = nodes[item.id]
    child.parentId = id
    delete child.pinWidth
    delete child.pinHeight
    child.x = round(item.rect.x - inner.x)
    child.y = round(item.rect.y - inner.y)
    delete child.absoluteInFlex
    child.css = dropOverridden(child.css, { x: 0, y: 0 })
    if (inFlow || child.constraintsX === 'stretch' || child.constraintsY === 'stretch') {
      retainChildPins(nodes, child, item.rect)
      child.width = round(item.rect.width)
      child.height = round(item.rect.height)
      delete child.sizing
      delete child.margin
      child.css = dropOverridden(child.css, { sizing: {}, margin: 0 })
    }
  }
  if (auto) {
    const source = new Map(items.map((item) => [item.id, item.rect]))
    source.set(id, box)
    applyAutoLayout(nodes, id, (key) => source.get(key), newId)
  }
  return frame
}

// Cross-axis anchors are inferred per child. Mixed left, centered and right
// text on one page should retain those anchors as the page changes width.
function preserveOffsets(nodes, ids, tree, layout, box, rects) {
  if (tree.wrap || !ids.length) return
  const row = tree.direction === 'row'
  const cross = row ? 'y' : 'x'
  const pad = side => layout.paddingSides?.[side] ?? (row ? layout.paddingY : layout.paddingX) ?? layout.padding
  const before = pad(row ? 'top' : 'left')
  const start = box[cross] + before
  const space = size(box, cross) - before - pad(row ? 'bottom' : 'right')
  ids.forEach((id, index) => {
    const node = nodes[id]
    const entry = tree.children[index]
    const rect = typeof entry === 'string' ? rects.get(entry) : entry.rect
    if (!rect) return
    if (index && layout.mainAlign !== 'space-between') {
      const extra = snap(tree.gaps[index - 1] - layout.gap)
      if (Math.abs(extra) > 0.05) (node.css ??= {})[row ? 'marginLeft' : 'marginTop'] = extra + 'px'
    }
    const room = space - size(rect, cross)
    const offset = snap(rect[cross] - start)
    const anchors = { start: 0, center: room / 2, end: room }
    if (near(anchors[layout.crossAlign], offset, 0.25)) return
    const aligned = Object.keys(anchors).find(key => near(anchors[key], offset, 0.25))
    if (aligned) node.alignSelf = aligned
    else {
      if (layout.crossAlign !== 'start') node.alignSelf = 'start'
      if (offset) (node.css ??= {})[row ? 'marginTop' : 'marginLeft'] = offset + 'px'
    }
  })
}

/**
 * 把推断结果写进文档。容器里原本自由摆放的子图层进入布局，嵌套的行会新建容器。
 * rectOf(id) 返回世界坐标的实测矩形。newId() 生成图层 id。
 */
export function applyAutoLayout(nodes, frameId, rectOf, newId) {
  const frame = nodes[frameId]
  const outer = rectOf(frameId) ?? { x: 0, y: 0, width: frame.width, height: frame.height }
  const box = insideBorder(frame, outer)
  // 容器还没有布局时，子图层的 absolute 标记不代表用户想让它脱离布局。
  const had = Boolean(frame.layout || frame.grid)
  const shown = frame.children.filter((id) => nodes[id] && nodes[id].visible !== false && !(had && nodes[id].absoluteInFlex)).map((id) => {
    const r = rectOf(id) ?? { x: box.x + nodes[id].x, y: box.y + nodes[id].y, width: nodes[id].width, height: nodes[id].height }
    return { id, rect: { x: snap(r.x - box.x), y: snap(r.y - box.y), width: snap(r.width), height: snap(r.height) } }
  })
  // 垫在所有内容下面的底图留在原处，不参与排列。
  const under = backdropOf(shown, nodes)
  const items = shown.filter((i) => i !== under)
  const active = new Set(items.map((i) => i.id))
  const rest = frame.children.filter((id) => nodes[id] && !active.has(id))
  for (const i of items) {
    const node = nodes[i.id]
    delete node.absoluteInFlex
    delete node.alignSelf
    if (had || node.sizing || node.constraintsX === 'stretch' || node.constraintsY === 'stretch') {
      retainChildPins(nodes, node, i.rect)
      node.width = i.rect.width
      node.height = i.rect.height
      delete node.sizing
    }
    // A fixed card must wrap as a unit, not compress when its parent shrinks.
    node.flexShrink ??= 0
    node.css = dropOverridden(node.css, { x: 0, y: 0, margin: 0 })
    if (node.css) {
      delete node.css.alignSelf
      delete node.css.placeSelf
    }
    delete node.margin
  }
  const { tree, layout, fill } = inferForFrame({ width: box.width, height: box.height }, items)
  const rects = new Map(items.map(i => [i.id, i.rect]))
  const place = (entry, parentId) => {
    if (typeof entry === 'string') {
      nodes[entry].parentId = parentId
      return entry
    }
    const id = newId()
    nodes[id] = {
      id, kind: 'frame', name: entry.direction === 'row' ? 'Row' : 'Column', parentId, children: [], ...entry.rect,
      fill: 'transparent', visible: true, clip: false,
      flexShrink: 0,
      layout: { direction: entry.direction, gap: entry.gap, padding: 0, mainAlign: 'start', crossAlign: entry.crossAlign, ...(entry.wrap ? { wrap: true, wrapGap: entry.wrapGap, alignContent: 'start' } : {}), hugW: !entry.wrap, hugH: true },
    }
    nodes[id].children = entry.children.map((c) => place(c, id))
    preserveOffsets(nodes, nodes[id].children, entry, nodes[id].layout, entry.rect, rects)
    return id
  }
  const placed = tree.children.map((c) => place(c, frameId))
  preserveOffsets(nodes, placed, tree, layout, { ...box, x: 0, y: 0 }, rects)
  frame.children = under ? [under.id, ...placed, ...rest.filter((id) => id !== under.id)] : [...placed, ...rest]
  // 隐藏的图层和本来就脱离布局的保持原位。
  for (const id of rest) nodes[id].absoluteInFlex = true
  for (const id of fill) nodes[id].sizing = { ...nodes[id].sizing, w: 'fill' }
  if (frame.grid) {
    // A grid already has explicit sizing. Alignment of today's cells must
    // not turn a fixed outer dimension into a fit when toggling back.
    layout.hugW = !!frame.widthAuto || frame.sizing?.w === 'hug'
    layout.hugH = !!frame.heightAuto || frame.sizing?.h === 'hug'
    delete frame.widthAuto
    delete frame.heightAuto
  }
  delete frame.grid
  frame.css = dropOverridden(frame.css, { layout, grid: undefined })
  frame.layout = layout
  if (frame.sizing?.w === 'fill') layout.hugW = false
  if (frame.sizing?.h === 'fill') layout.hugH = false
  retainChildPins(nodes, frame, outer)
  frame.width = snap(outer.width)
  frame.height = snap(outer.height)
  return layout
}

/** 去掉布局时，把每个子图层留在现在的位置和大小。 */
export function bakeLayout(nodes, frameId, rectOf) {
  const frame = nodes[frameId]
  const outer = rectOf(frameId)
  retainChildPins(nodes, frame, outer)
  const box = outer && insideBorder(frame, outer)
  for (const id of frame.children) {
    const node = nodes[id], r = rectOf(id)
    if (!node || !r || !box) continue
    if (node.absoluteInFlex) {
      delete node.absoluteInFlex
      delete node.sizing
      if (node.css?.left === 'auto' || node.css?.top === 'auto') {
        node.x = round(r.x - box.x)
        node.y = round(r.y - box.y)
        node.css = dropOverridden(node.css, { x: 0, y: 0 })
      }
      continue
    }
    retainChildPins(nodes, node, r)
    delete node.pinWidth
    delete node.pinHeight
    node.x = round(r.x - box.x)
    node.y = round(r.y - box.y)
    node.width = round(r.width)
    node.height = round(r.height)
    node.css = dropOverridden(node.css, { x: 0, y: 0, margin: 0, sizing: {} })
    delete node.margin
    if (node.sizing?.w === 'fill') setAxisSizing(node, 'w', 'fixed', r.width, false)
    if (node.sizing?.h === 'fill') setAxisSizing(node, 'h', 'fixed', r.height, false)
    delete node.sizing
  }
  if (outer) {
    frame.width = round(outer.width)
    frame.height = round(outer.height)
  }
  delete frame.widthAuto
  delete frame.heightAuto
  if (frame.sizing?.w === 'hug') delete frame.sizing.w
  if (frame.sizing?.h === 'hug') delete frame.sizing.h
  frame.css = dropOverridden(frame.css, { layout: undefined, grid: undefined })
  delete frame.layout
  delete frame.grid
}

/** 负间距时后一个图层要往回拉多少；没有负间距返回 0。 */
export function gapPull(nodes, parent, childId) {
  const gap = parent.layout?.gap
  if (!(gap < 0) || parent.layout.gapToken || nodes[childId]?.absoluteInFlex) return 0
  return parent.children.find((id) => nodes[id]?.visible !== false && !nodes[id]?.absoluteInFlex) === childId ? 0 : gap
}

// CSS lays out each line independently. Unequal heights, centered items and empty gaps
// between lines all need the same line boundaries for dragging and spacing handles.
export function flowLines(rects, row) {
  const main = row ? 'x' : 'y', cross = row ? 'y' : 'x'
  const lines = []
  for (const [index, rect] of rects.entries()) {
    if (!rect) continue
    const last = lines.at(-1)
    const prev = last && rects[last.indices.at(-1)]
    if (!last || rect[main] < prev[main] + size(prev, main) / 2 || rect[cross] >= last.end || end(rect, cross) <= last.start) {
      lines.push({ start: rect[cross], end: end(rect, cross), indices: [index] })
    } else {
      last.start = Math.min(last.start, rect[cross])
      last.end = Math.max(last.end, end(rect, cross))
      last.indices.push(index)
    }
  }
  return lines
}

export function flowIndexAt(parent, rects, point) {
  const row = parent.grid ? !parent.grid.autoFlow?.startsWith('column') : parent.layout?.direction !== 'column'
  const main = row ? 'x' : 'y', cross = row ? 'y' : 'x'
  const before = (r) => r && point[main] < r[main] + size(r, main) / 2
  if (!parent.grid && !parent.layout?.wrap) {
    const index = rects.findIndex(before)
    return index < 0 ? rects.length : index
  }
  const lines = flowLines(rects, row)
  const line = lines.find((l, i) => i === lines.length - 1 || point[cross] < (l.end + lines[i + 1].start) / 2)
  if (!line) return 0
  return line.indices.find((i) => before(rects[i])) ?? line.indices.at(-1) + 1
}

/** Arrow keys move a selection in reading order, or to the nearest slot on the next line. */
export function reorderFlow(parent, nodes, selected, rectOf, dx, dy) {
  const row = parent.grid ? !parent.grid.autoFlow?.startsWith('column') : parent.layout?.direction !== 'column'
  const ids = parent.children.filter((id) => nodes[id]?.visible !== false && !nodes[id]?.absoluteInFlex)
  const moving = ids.filter((id) => selected.has(id))
  if (!moving.length || moving.length === ids.length) return null
  const forward = (dx || dy) > 0
  const step = forward ? 1 : -1
  const from = ids.indexOf(forward ? moving.at(-1) : moving[0])
  let to = from + step
  if (row ? dy : dx) {
    if (!parent.grid && !parent.layout?.wrap) return null
    const rects = ids.map(rectOf)
    const lines = flowLines(rects, row)
    const index = lines.findIndex((line) => line.indices.includes(from))
    const neighbor = lines[index + step]
    if (index < 0 || !neighbor) return null
    const center = (i) => row ? rects[i].x + rects[i].width / 2 : rects[i].y + rects[i].height / 2
    const delta = (i) => Math.abs(center(i) - center(from))
    to = neighbor.indices.reduce((best, i) => delta(i) < delta(best) ? i : best)
  }
  if (!ids[to] || ids.slice(Math.min(from, to), Math.max(from, to) + 1).some((id) => nodes[id].locked)) return null
  const rest = ids.filter((id) => !selected.has(id))
  rest.splice(rest.indexOf(ids[to]) + (forward ? 1 : 0), 0, ...moving)
  const flow = new Set(ids)
  let i = 0
  return parent.children.map((id) => flow.has(id) ? rest[i++] : id)
}
