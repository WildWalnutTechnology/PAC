import { splitTop } from './css.mjs'
import { editableGrid, marginPixels } from './nodeCss.mjs'

// This path only runs if there is no browser to measure the artboard.
// Bound explicit tracks and placements before allocating for imported CSS.
const limit = 256
const count = n => Math.max(1, Math.min(limit, Math.floor(n) || 1))

function track(value, length) {
  const parts = /^minmax\((.*)\)$/.exec(value)
  const [min, max] = parts ? splitTop(parts[1], ',') : [value, value]
  const pixels = s => {
    if (/^[\d.]+px$/.test(s)) return parseFloat(s) || 0
    if (/^[\d.]+%$/.test(s)) return length * parseFloat(s) / 100 || 0
    const capped = /^min\(100%,\s*([\d.]+)px\)$/.exec(s)
    return capped ? Math.min(length, +capped[1] || 0) : 0
  }
  const weight = max?.endsWith('fr') ? parseFloat(max) || 0 : 0
  return { size: pixels(min), weight, auto: !weight && !pixels(min) && !['0px', '0%'].includes(min) }
}

function tracks(source, length, gap, requested) {
  const result = []
  for (const token of splitTop(source || '', ' ')) {
    if (token.startsWith('[') || token === 'none') continue
    const repeat = /^repeat\((\d+|auto-fit|auto-fill),\s*(.*)\)$/.exec(token)
    const pattern = splitTop(repeat?.[2] ?? token, ' ').filter(t => !t.startsWith('[')).map(t => track(t, length))
    if (!pattern.length) continue
    let n = count(repeat?.[1])
    if (repeat?.[1].startsWith('auto-')) {
      n = count((length + gap) / pattern.reduce((sum, t) => sum + Math.max(1, t.size) + gap, 0))
      if (repeat[1] === 'auto-fit') n = Math.min(n, Math.max(1, Math.ceil(requested / pattern.length)))
    }
    for (let i = 0; i < n && result.length < limit; i++) {
      for (const t of pattern) if (result.length < limit) result.push({ ...t })
    }
    if (result.length === limit) break
  }
  return result
}

function placement(value, span, total) {
  const [a, b] = (value ?? '').split('/').map(t => t.trim())
  const line = s => /^-?[1-9]\d*$/.test(s) ? Math.max(0, Math.min(limit - 1, +s < 0 ? total + 1 + +s : +s - 1)) : undefined
  let start = line(a)
  const end = line(b)
  const size = count(start != null && end > start ? end - start : /span\s+(\d+)/.exec(value)?.[1] ?? span)
  if (start == null && end != null) start = Math.max(0, end - size)
  return { start, size }
}

// Transpose the scan for column flow. Definite placements reserve cells first.
// Dense packing starts each search at the first possible hole for that shape.
function pack(items, grid, columns, rows) {
  const vertical = grid.autoFlow?.startsWith('column')
  const dense = grid.autoFlow?.includes('dense')
  const cells = items.map(node => {
    const x = placement(node.gridColumn, node.gridColSpan, columns.length)
    const y = placement(node.gridRow, node.gridRowSpan, rows.length)
    return { node, x, y, a: vertical ? y : x, b: vertical ? x : y }
  })
  let width = Math.max(1, vertical ? rows.length : columns.length)
  for (const { a } of cells) width = Math.max(width, (a.start ?? 0) + a.size)
  const taken = new Map()
  const holes = new Map()
  let cursor = 0
  const rank = c => c.b.start != null ? c.a.start != null ? 0 : 1 : 2
  for (const cell of cells.sort((x, y) => rank(x) - rank(y))) {
    const { a, b } = cell
    const shape = [a.start, b.start, a.size, b.size].join('/')
    const start = dense ? holes.get(shape) ?? 0 : cursor
    let u = a.start ?? (b.start != null ? 0 : start % width)
    let v = b.start ?? Math.floor(start / width)
    if (u + a.size > width) { u = 0; v++ }
    if (a.start != null && b.start == null && u < start % width) v++
    const free = () => {
      for (let i = v; i < v + b.size; i++) {
        const ranges = taken.get(i)
        if (ranges?.some(([left, right]) => u < right && u + a.size > left)) return false
      }
      return true
    }
    if (rank(cell) > 0) {
      while (!free()) {
        if (a.start == null && (u + a.size < width || b.start != null)) u++
        else { u = a.start ?? 0; v++ }
      }
      if (b.start == null) {
        if (dense) holes.set(shape, v * width + u + a.size)
        else cursor = v * width + u + a.size
      }
    }
    a.start = u
    b.start = v
    for (let i = v; i < v + b.size; i++) {
      if (!taken.has(i)) taken.set(i, [])
      taken.get(i).push([u, u + a.size])
    }
  }
  return cells
}

function sizeTracks(list, cells, axis, length, gap, implicit) {
  const key = axis === 'x' ? 'width' : 'height'
  for (const { node, [axis]: item } of cells) {
    while (list.length < item.start + item.size) list.push(track(implicit ?? 'auto', length))
    const t = list[item.start]
    if (item.size === 1 && t.auto && node.sizing?.[key[0]] !== 'fill') {
      const [top, right, bottom, left] = marginPixels(node)
      t.size = Math.max(t.size, node[key] + (axis === 'x' ? left + right : top + bottom))
    }
  }
  const available = length - gap * Math.max(0, list.length - 1)
  let rest = available - list.reduce((sum, t) => sum + (t.weight ? 0 : t.size), 0)
  let flex = list.filter(t => t.weight)
  if (flex.length) {
    while (flex.length) {
      const unit = rest / Math.max(1, flex.reduce((sum, t) => sum + t.weight, 0))
      const next = flex.filter(t => {
        if (t.size <= unit * t.weight) return true
        rest -= t.size
        return false
      })
      if (next.length === flex.length) {
        for (const t of next) t.size = unit * t.weight
        break
      }
      flex = next
    }
  } else {
    const auto = list.filter(t => t.auto)
    for (const t of auto) t.size += Math.max(0, rest) / auto.length
  }
  let offset = 0
  for (const t of list) { t.offset = offset; offset += t.size + gap }
}

function fit(list, item, size, fill, before, after, align) {
  const first = list[item.start]
  const last = list[item.start + item.size - 1]
  const space = Math.max(0, last.offset + last.size - first.offset - before - after)
  const dim = fill ? space : size
  const shift = align === 'center' ? (space - dim) / 2 : align === 'end' ? space - dim : 0
  return [first.offset + before + shift, dim]
}

export function estimateGrid(box, children, parent, place) {
  const g = editableGrid(parent.grid)
  const pad = side => g.paddingSides?.[side] ?? (side === 'top' || side === 'bottom' ? g.paddingY : g.paddingX) ?? g.padding ?? 0
  const w = Math.max(0, box.width - pad('left') - pad('right'))
  const h = Math.max(0, box.height - pad('top') - pad('bottom'))
  const dx = g.columnGap ?? 0, dy = g.rowGap ?? 0
  const columns = tracks(g.columns, w, dx, children.reduce((sum, c) => sum + count(c.gridColSpan), 0))
  const rows = tracks(g.rows, h, dy, children.reduce((sum, c) => sum + count(c.gridRowSpan), 0))
  const cells = pack(children, g, columns, rows)
  sizeTracks(columns, cells, 'x', w, dx, parent.css?.gridAutoColumns)
  sizeTracks(rows, cells, 'y', h, dy, parent.css?.gridAutoRows)
  for (const { node, x, y } of cells) {
    const [t, r, b, l] = marginPixels(node)
    const [left, width] = fit(columns, x, node.width, node.sizing?.w === 'fill', l, r, node.css?.justifySelf ?? g.justifyItems)
    const [top, height] = fit(rows, y, node.height, node.sizing?.h === 'fill', t, b, node.css?.alignSelf ?? node.alignSelf ?? g.alignItems)
    place(node.id, box.x + pad('left') + left, box.y + pad('top') + top, width, height)
  }
}
