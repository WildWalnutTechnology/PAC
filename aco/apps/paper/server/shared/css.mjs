/** HTML 导入用的 CSS 解析：选择器、层叠、继承、自定义属性和长度换算。纯函数，无依赖，浏览器和服务端共用。 */

export function splitTop(input, delimiter) {
  const out = []
  let buf = ''
  let depth = 0
  let quote = ''
  const flush = () => { if (buf.trim()) out.push(buf.trim()); buf = '' }
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i]
    if (quote) {
      if (ch === quote && input[i - 1] !== '\\') quote = ''
    } else if (ch === '"' || ch === "'") quote = ch
    else if (ch === '(' || ch === '[') depth += 1
    else if ((ch === ')' || ch === ']') && depth > 0) depth -= 1
    else if (depth === 0 && (delimiter === ' ' ? /\s/.test(ch) : ch === delimiter)) { flush(); continue }
    buf += ch
  }
  flush()
  return out
}

/** 声明列表，保留 !important。 */
function declarations(text) {
  const out = []
  for (const decl of splitTop(text, ';')) {
    const at = decl.indexOf(':')
    if (at <= 0) continue
    const raw = decl.slice(0, at).trim()
    const value = decl.slice(at + 1).trim()
    const important = /!\s*important\s*$/i.test(value)
    out.push({ prop: raw.startsWith('--') ? raw : raw.toLowerCase(), value: value.replace(/\s*!\s*important\s*$/i, ''), important })
  }
  return out
}

/* ---------- 选择器 ---------- */

const NAME = '(?:[\\w-]|[^\\x00-\\x7f]|\\\\.)+'
const PART = new RegExp(`^(?:(\\*|${NAME})|#(${NAME})|\\.(${NAME})|\\[([^\\]]*)\\]|(::?)(${NAME})(?:\\(((?:[^()]|\\([^()]*\\))*)\\))?)`)

function parseSelector(text) {
  const steps = []
  let rest = text.trim()
  let combinator = null
  const spec = [0, 0, 0]
  let pseudo
  while (rest) {
    const gap = /^\s*([>+~])\s*|^\s+/.exec(rest)
    if (gap && steps.length) { combinator = gap[1] ?? ' '; rest = rest.slice(gap[0].length) }
    const tests = []
    for (let m; rest && (m = PART.exec(rest)); rest = rest.slice(m[0].length)) {
      const [, tag, id, cls, attr, colons, name, arg] = m
      if (tag) { if (tests.length) return null; if (tag !== '*') { tests.push({ tag: tag.toLowerCase() }); spec[2] += 1 } else tests.push({}) }
      else if (id) { tests.push({ id: id.replace(/\\/g, '') }); spec[0] += 1 }
      else if (cls) { tests.push({ cls: cls.replace(/\\/g, '') }); spec[1] += 1 }
      else if (attr !== undefined) {
        const a = /^\s*([\w-]+)\s*(?:([~|^$*]?=)\s*["']?(.*?)["']?\s*i?\s*)?$/.exec(attr)
        if (!a) return null
        tests.push({ attr: a[1].toLowerCase(), op: a[2], val: a[3] }); spec[1] += 1
      } else if (colons === '::' || name === 'before' || name === 'after') {
        if (name !== 'before' && name !== 'after') return null
        pseudo = name; spec[2] += 1
      } else if (name === 'is' || name === 'where' || name === 'not') {
        const inner = splitTop(arg ?? '', ',').map(parseSelector)
        if (inner.some((s) => !s)) return null
        tests.push({ [name === 'not' ? 'not' : 'any']: inner })
        if (name !== 'where') inner.reduce((best, s) => (s.weight > best.weight ? s : best)).spec.forEach((n, i) => { spec[i] += n })
      } else { tests.push({ pseudo: name, arg }); spec[1] += 1 }
    }
    if (!tests.length) return null
    steps.push({ tests, combinator })
    combinator = null
  }
  return steps.length ? { steps, pseudo, spec, weight: spec[0] * 1e6 + spec[1] * 1e3 + spec[2] } : null
}

const siblings = (el) => (el.parent?.children ?? [el]).filter((c) => c.type === 'element')

function nth(arg, index) {
  const s = (arg ?? '').trim().toLowerCase().replace(/^even$/, '2n').replace(/^odd$/, '2n+1').replace(/\s+/g, '')
  const m = /^([+-]?\d*)n([+-]\d+)?$/.exec(s)
  if (!m) return Number(s) === index
  const a = m[1] === '' || m[1] === '+' ? 1 : m[1] === '-' ? -1 : Number(m[1])
  const d = index - Number(m[2] ?? 0)
  return a === 0 ? d === 0 : d / a >= 0 && Number.isInteger(d / a)
}

function testOne(el, t) {
  if (t.tag) return el.tag === t.tag
  if (t.id) return el.attrs.id === t.id
  if (t.cls) return (el.attrs.class ?? '').split(/\s+/).includes(t.cls)
  if (t.any) return t.any.some((s) => matches(el, s))
  if (t.not) return !t.not.some((s) => matches(el, s))
  if (t.attr) {
    const v = el.attrs[t.attr]
    if (v === undefined || !t.op) return v !== undefined
    return t.op === '=' ? v === t.val : t.op === '^=' ? v.startsWith(t.val) : t.op === '$=' ? v.endsWith(t.val)
      : t.op === '*=' ? v.includes(t.val) : t.op === '~=' ? v.split(/\s+/).includes(t.val) : v === t.val || v.startsWith(`${t.val}-`)
  }
  if (t.pseudo) {
    if (t.pseudo === 'root') return !el.parent || el.parent.type === 'root'
    const all = siblings(el)
    const same = all.filter((c) => c.tag === el.tag)
    switch (t.pseudo) {
      case 'first-child': return all[0] === el
      case 'last-child': return all.at(-1) === el
      case 'only-child': return all.length === 1
      case 'first-of-type': return same[0] === el
      case 'last-of-type': return same.at(-1) === el
      case 'nth-child': return nth(t.arg, all.indexOf(el) + 1)
      case 'nth-last-child': return nth(t.arg, all.length - all.indexOf(el))
      case 'nth-of-type': return nth(t.arg, same.indexOf(el) + 1)
      case 'empty': return !el.children.some((c) => c.type === 'element' || c.text)
      default: return false // :hover、:focus 等交互态不进画布
    }
  }
  return true
}

function matches(el, sel, at = sel.steps.length - 1) {
  const step = sel.steps[at]
  if (!step.tests.every((t) => testOne(el, t))) return false
  if (at === 0) return true
  const parent = el.parent?.type === 'element' ? el.parent : null
  if (step.combinator === '>') return !!parent && matches(parent, sel, at - 1)
  if (step.combinator === ' ') {
    for (let p = parent; p; p = p.parent?.type === 'element' ? p.parent : null) if (matches(p, sel, at - 1)) return true
    return false
  }
  const before = siblings(el)
  const i = before.indexOf(el)
  if (step.combinator === '+') return i > 0 && matches(before[i - 1], sel, at - 1)
  return before.slice(0, i).some((s) => matches(s, sel, at - 1))
}

/* ---------- 样式表 ---------- */

function mediaMatches(query, vp) {
  return splitTop(query, ',').some((part) => {
    const q = part.toLowerCase()
    if (/\bprint\b/.test(q) || /prefers-reduced-motion\s*:\s*reduce/.test(q) || /prefers-color-scheme\s*:\s*dark/.test(q) || /^not\b/.test(q)) return false
    for (const [, edge, axis, n, unit] of q.matchAll(/(min|max)-(width|height)\s*:\s*([\d.]+)(px|r?em)/g)) {
      const limit = Number(n) * (unit === 'px' ? 1 : 16)
      if (edge === 'min' ? vp[axis] < limit : vp[axis] > limit) return false
    }
    for (const [, axis, op, n] of q.matchAll(/(width|height)\s*([<>]=?)\s*([\d.]+)px/g)) {
      const v = vp[axis]
      if (!(op === '<' ? v < n : op === '<=' ? v <= n : op === '>' ? v > n : v >= n)) return false
    }
    return true
  })
}

const FRAME_AT = { from: 0, to: 1 }

/** @returns {{ rules: object[], keyframes: Record<string, object[]>, text: string }} */
export function parseStylesheet(cssText, viewport = { width: 1440, height: 900 }) {
  const rules = []
  const keyframes = {}
  const walk = (css) => {
    let i = 0
    while (i < css.length) {
      let quote = ''
      let j = i
      for (; j < css.length; j += 1) {
        const ch = css[j]
        if (quote) { if (ch === quote && css[j - 1] !== '\\') quote = '' }
        else if (ch === '"' || ch === "'") quote = ch
        else if (ch === '{' || ch === ';') break
      }
      if (j >= css.length) return
      const head = css.slice(i, j).trim()
      if (css[j] === ';') { i = j + 1; continue }
      let depth = 1
      let k = j + 1
      for (quote = ''; k < css.length && depth; k += 1) {
        const ch = css[k]
        if (quote) { if (ch === quote && css[k - 1] !== '\\') quote = '' }
        else if (ch === '"' || ch === "'") quote = ch
        else if (ch === '{') depth += 1
        else if (ch === '}') depth -= 1
      }
      const body = css.slice(j + 1, depth ? k : k - 1)
      i = k
      if (head.startsWith('@')) {
        const [, at, arg] = /^@([\w-]+)\s*([\s\S]*)$/.exec(head) ?? []
        if (/keyframes$/i.test(at ?? '')) {
          const frames = []
          for (const [, stops, decls] of body.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
            const style = {}
            for (const d of declarations(decls)) style[d.prop] = d.value
            for (const s of stops.split(',')) {
              const key = s.trim().toLowerCase()
              const offset = FRAME_AT[key] ?? Number.parseFloat(key) / 100
              if (offset >= 0 && offset <= 1) frames.push({ offset, style })
            }
          }
          if (frames.length) keyframes[arg.trim().replace(/^["']|["']$/g, '')] = frames.sort((a, b) => a.offset - b.offset)
        } else if (/^(supports|layer|container|scope)$/i.test(at ?? '') || (/^media$/i.test(at ?? '') && mediaMatches(arg, viewport))) walk(body)
        continue
      }
      // 嵌套规则（CSS Nesting）：先取本层声明，再展开内层。
      const nested = []
      const flat = body.replace(/(?:^|(?<=[;}]))\s*([^;{}]+)\{([^{}]*)\}/g, (_m, sel, inner) => { nested.push([sel.trim(), inner]); return '' })
      const add = (selectors, decls) => {
        for (const text of splitTop(selectors, ',')) {
          const sel = parseSelector(text)
          if (sel && decls.length) rules.push({ sel, decls, order: rules.length })
        }
      }
      add(head, declarations(flat))
      for (const [sel, inner] of nested) {
        if (sel.startsWith('@')) continue
        for (const outer of splitTop(head, ',')) add(sel.includes('&') ? sel.replaceAll('&', outer) : `${outer} ${sel}`, declarations(inner))
      }
    }
  }
  const text = String(cssText ?? '').replace(/\/\*[\s\S]*?\*\//g, '')
  walk(text)
  return { rules, keyframes, text }
}

/* ---------- 层叠与继承 ---------- */

const INHERITED = new Set([
  'color', 'font-family', 'font-size', 'font-weight', 'font-style', 'line-height', 'letter-spacing', 'word-spacing', 'text-align',
  'text-transform', 'white-space', 'word-break', 'overflow-wrap', 'text-wrap', 'text-indent', 'text-shadow', 'font-feature-settings',
  'font-variation-settings', 'font-variant-numeric', 'font-variant-ligatures', 'font-stretch', 'font-kerning', 'visibility', 'writing-mode',
  '-webkit-text-fill-color', '-webkit-text-stroke', 'list-style', 'list-style-type', 'cursor', 'hyphens',
])

const UA = {
  h1: { 'font-size': '2em', 'font-weight': '700', margin: '.67em 0' }, h2: { 'font-size': '1.5em', 'font-weight': '700', margin: '.83em 0' },
  h3: { 'font-size': '1.17em', 'font-weight': '700', margin: '1em 0' }, h4: { 'font-weight': '700', margin: '1.33em 0' },
  h5: { 'font-size': '.83em', 'font-weight': '700', margin: '1.67em 0' }, h6: { 'font-size': '.67em', 'font-weight': '700', margin: '2.33em 0' },
  p: { margin: '1em 0' }, blockquote: { margin: '1em 40px' }, figure: { margin: '1em 40px' }, pre: { margin: '1em 0', 'white-space': 'pre', 'font-family': 'Paper Mono' },
  ul: { margin: '1em 0', 'padding-left': '40px' }, ol: { margin: '1em 0', 'padding-left': '40px' },
  b: { 'font-weight': '700' }, strong: { 'font-weight': '700' }, i: { 'font-style': 'italic' }, em: { 'font-style': 'italic' }, cite: { 'font-style': 'italic' },
  u: { 'text-decoration': 'underline' }, ins: { 'text-decoration': 'underline' }, s: { 'text-decoration': 'line-through' }, del: { 'text-decoration': 'line-through' }, strike: { 'text-decoration': 'line-through' },
  small: { 'font-size': '.83em' }, sup: { 'font-size': '.75em', 'vertical-align': 'super' }, sub: { 'font-size': '.75em', 'vertical-align': 'sub' },
  mark: { 'background-color': '#ffff00', color: '#000000' }, code: { 'font-family': 'Paper Mono' }, kbd: { 'font-family': 'Paper Mono' },
  button: { 'text-align': 'center', 'font-size': '13.333px', 'font-weight': '400', 'line-height': 'normal', 'letter-spacing': '0' },
  input: { 'font-size': '13.333px', 'font-weight': '400', 'line-height': 'normal', 'letter-spacing': '0' }, select: { 'font-size': '13.333px', 'line-height': 'normal' }, textarea: { 'font-size': '13.333px', 'line-height': 'normal' }, th: { 'font-weight': '700', 'text-align': 'center' }, center: { 'text-align': 'center' },
  hr: { height: '1px', 'background-color': '#00000033', margin: '.5em 0' },
}

function substitute(value, vars, depth = 0) {
  if (depth > 12) return value
  let out = value
  for (let at = out.indexOf('var('); at >= 0; at = out.indexOf('var(', at)) {
    let end = at + 4
    for (let d = 1; end < out.length && d; end += 1) d += out[end] === '(' ? 1 : out[end] === ')' ? -1 : 0
    const inner = out.slice(at + 4, end - 1)
    const comma = inner.indexOf(',')
    const name = (comma < 0 ? inner : inner.slice(0, comma)).trim()
    const got = vars[name] ?? (comma < 0 ? null : inner.slice(comma + 1).trim())
    if (got === null) return null
    const next = substitute(got, vars, depth + 1)
    if (next === null) return null
    out = out.slice(0, at) + next + out.slice(end)
    at += next.length
    if (out.length > 20000) return null
  }
  return out
}

/**
 * 计算一个元素的样式：默认样式 < 样式表（按优先级）< 行内 < !important，再补继承值。
 * 返回值里 font-size、line-height、letter-spacing 已换成 px 或倍数。
 */
export function computeStyle(el, sheet, parent, units, pseudo) {
  const own = {}
  const vars = { ...parent.vars }
  const matched = []
  for (const rule of sheet.rules) {
    if (rule.sel.pseudo !== pseudo || !matches(el, rule.sel)) continue
    matched.push(rule)
  }
  if (pseudo && !matched.length) return null
  matched.sort((a, b) => a.sel.weight - b.sel.weight || a.order - b.order)
  const inline = pseudo ? [] : declarations(el.attrs.style ?? '')
  const decls = [
    ...(pseudo ? [] : Object.entries(UA[el.tag] ?? {}).map(([prop, value]) => ({ prop, value }))),
    ...matched.flatMap((r) => r.decls), ...inline,
  ]
  const ordered = [...decls.filter((d) => !d.important), ...decls.filter((d) => d.important)]
  for (const d of ordered) if (d.prop.startsWith('--')) vars[d.prop] = d.value
  for (const d of ordered) {
    if (d.prop.startsWith('--')) continue
    const value = d.value.includes('var(') ? substitute(d.value, vars) : d.value
    if (value === null || value === '') continue
    // 简写后写时压过先写的长写。
    // A nested frame is both a flex item and a flex container. Its outer
    // flex sizing must not reset the direction or wrapping of its children.
    if (d.prop === 'flex') {
      delete own['flex-grow']
      delete own['flex-shrink']
      delete own['flex-basis']
    } else if (d.prop === 'flex-flow') {
      delete own['flex-direction']
      delete own['flex-wrap']
    } else if (/^(margin|padding|border|background|inset|gap|overflow|animation|transition|font)$/.test(d.prop)) {
      for (const k of Object.keys(own)) if (k.startsWith(`${d.prop}-`) && !(d.prop === 'border' && /radius|image/.test(k)) && !(d.prop === 'background' && k === 'background-clip' && /text/.test(value))) delete own[k]
      if (d.prop === 'inset') for (const k of ['top', 'right', 'bottom', 'left']) delete own[k]
      if (d.prop === 'gap') { delete own['row-gap']; delete own['column-gap'] }
    }
    if (d.prop === 'font') Object.assign(own, parseFontShorthand(value))
    else own[d.prop] = value
  }
  for (const [k, v] of Object.entries(own)) {
    if (v === 'inherit') { if (parent.style[k] !== undefined) own[k] = parent.style[k]; else delete own[k] }
    else if (v === 'unset' || v === 'initial' || v === 'revert') delete own[k]
    else if (v.toLowerCase() === 'currentcolor' && k === 'color') delete own[k]
  }
  const style = { ...own }
  for (const k of INHERITED) if (style[k] === undefined && parent.style[k] !== undefined) style[k] = parent.style[k]

  const base = Number.parseFloat(parent.style['font-size'] ?? '16')
  const size = own['font-size'] ? toPx(own['font-size'], { ...units, em: base, percent: base }) ?? FONT_WORDS[own['font-size']] ?? base : base
  style['font-size'] = `${size}px`
  if (own['line-height']) {
    const raw = own['line-height'].trim()
    if (raw === 'normal') delete style['line-height']
    else if (!/^[\d.]+$/.test(raw)) { const px = toPx(raw, { ...units, em: size, percent: size }); if (px !== undefined) style['line-height'] = `${px}px` }
  }
  for (const k of ['letter-spacing', 'word-spacing']) {
    if (own[k]) { const px = toPx(own[k], { ...units, em: size, percent: size }); if (px !== undefined) style[k] = `${Math.round(px * 1000) / 1000}px`; else delete style[k] }
  }
  if (style.color) for (const k of Object.keys(own)) if (/currentcolor/i.test(style[k])) style[k] = style[k].replace(/currentcolor/gi, style.color)
  // Language affects fallback glyphs and line metrics, particularly when
  // the editor and the imported document use different CJK locales.
  const raw = (el.attrs.lang ?? el.attrs['xml:lang'])?.trim()
  const lang = raw === '' || (raw && raw.length <= 128 && /^[a-z]{1,8}(?:-[a-z0-9]{1,8})*$/i.test(raw)) ? raw : parent.lang
  return { style, own, vars, lang, units: { ...units, em: size } }
}

const FONT_WORDS = { 'xx-small': 9, 'x-small': 10, small: 13, medium: 16, large: 18, 'x-large': 24, 'xx-large': 32 }

function parseFontShorthand(value) {
  const m = /^(.*?)([\d.]+(?:px|r?em|vw|%)|(?:clamp|calc|min|max)\(.*?\))\s*(?:\/\s*([\w.%]+))?\s+(.+)$/i.exec(value)
  if (!m) return {}
  const out = { 'font-size': m[2], 'font-family': m[4], ...(m[3] ? { 'line-height': m[3] } : {}) }
  if (/italic|oblique/.test(m[1])) out['font-style'] = 'italic'
  const w = /\b(\d{3}|bold)\b/.exec(m[1])
  if (w) out['font-weight'] = w[1]
  return out
}

/** 长度 → px。支持 calc/min/max/clamp 和四则运算；缺少换算依据（如未知父宽的百分比）时返回 undefined。 */
export function toPx(value, u = {}) {
  if (value == null) return undefined
  const src = String(value).trim().toLowerCase()
  if (!src) return undefined
  const tokens = src.match(/[\d.]+(?:e[+-]?\d+)?[a-z%]*|[a-z-]+(?=\()|[()+\-*/,]|[a-z]+/g)
  if (!tokens || tokens.join('') !== src.replace(/\s+/g, '')) return undefined
  if (!/[(]/.test(src) && tokens.length > (/^[+-]/.test(src) ? 2 : 1)) return undefined
  const unit = { px: 1, rem: u.rem ?? 16, em: u.em ?? 16, ch: (u.em ?? 16) * 0.55, vw: u.vw, vh: u.vh, svh: u.vh, dvh: u.vh, lvh: u.vh, dvw: u.vw, svw: u.vw,
    vmin: Math.min(u.vw, u.vh), vmax: Math.max(u.vw, u.vh), '%': u.percent == null ? undefined : u.percent / 100, pt: 4 / 3, cm: 37.8, mm: 3.78, in: 96, '': 1 }
  let i = 0
  let failed = false
  let dimension = false
  const primary = () => {
    const t = tokens[i++]
    if (t === '-') return -primary()
    if (t === '+') return primary()
    if (t === '(') { const v = sum(); if (tokens[i++] !== ')') failed = true; return v }
    if (/^[a-z-]+$/.test(t ?? '') && tokens[i] === '(') {
      i += 1
      const args = [sum()]
      while (tokens[i] === ',') { i += 1; args.push(sum()) }
      if (tokens[i++] !== ')') failed = true
      if (t === 'calc') return args[0]
      if (t === 'min') return Math.min(...args)
      if (t === 'max') return Math.max(...args)
      if (t === 'clamp' && args.length === 3) return Math.max(args[0], Math.min(args[1], args[2]))
      failed = true
      return 0
    }
    const m = /^([\d.]+)([a-z%]*)$/.exec(t ?? '')
    const k = m && unit[m[2]]
    if (!m || k === undefined || Number.isNaN(k)) { failed = true; return 0 }
    if (m[2]) dimension = true
    return Number(m[1]) * k
  }
  const product = () => { let v = primary(); while (tokens[i] === '*' || tokens[i] === '/') v = tokens[i++] === '*' ? v * primary() : v / primary(); return v }
  const sum = () => { let v = product(); while (tokens[i] === '+' || tokens[i] === '-') v = tokens[i++] === '+' ? v + product() : v - product(); return v }
  const out = sum()
  if (failed || i < tokens.length || !Number.isFinite(out)) return undefined
  return dimension || out === 0 || /^-?[\d.]+$/.test(src) ? Math.round(out * 100) / 100 : undefined
}
