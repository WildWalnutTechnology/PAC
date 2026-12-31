// Layer and page names are read by people in the sidebar. CSS class names, generated
// ids and default labels say nothing about the content, so agents must replace them.
// The editor writes its defaults in the user's language, so every src/locales entry is
// listed here in lower case without its number, except German and Swedish "Form" (shape),
// a real name in English. layer-names.test.js compares them.
const PAGE_DEFAULTS = new Set([
  'page', 'untitled', '页面', 'seite', 'unbenannt', 'página', 'sin título', 'sans titre', 'ページ', '無題', '페이지', '이름 없음', 'strona', 'bez nazwy',
  'sem título', 'страница', 'без названия', 'sida', 'okänt', '第 页', '未命名',
])
const LAYER_DEFAULTS = new Set([
  'frame', 'container', 'group', 'wrapper', 'wrap', 'box', 'block', 'inner', 'outer', 'item', 'row', 'column', 'col', 'cols', 'rows',
  'line', 'stack', 'grid', 'flex', 'layer', 'shape', 'vector', 'rectangle', 'rect', 'ellipse', 'image', 'img', 'picture', 'svg', 'icon',
  'div', 'span', 'section', 'article', 'artboard', 'bar', 'btn', 'hd', 'bd', 'ft', 'body', 'head', 'foot', 'left', 'right', 'top', 'bottom',
  '图层', '分组', '编组', 'zeichenfläche', 'rahmen', 'rechteck', 'bild', 'linie', 'vektor', 'mesa de trabajo', 'marco', 'rectángulo',
  'elipse', 'imagen', 'contenedor', 'forma', 'línea', 'plan de travail', 'cadre', 'conteneur', 'forme', 'ligne', 'vectoriel', 'アートボード',
  'フレーム', '長方形', '楕円', '画像', 'コンテナ', '形状', '線', 'ベクター', '아트보드', '프레임', '사각형', '타원', '이미지', '컨테이너', '모양', '선', '벡터', 'obszar roboczy',
  'ramka', 'prostokąt', 'elipsa', 'obraz', 'kontener', 'kształt', 'linia', 'wektor', 'prancheta', 'moldura', 'retângulo', 'imagem',
  'contêiner', 'linha', 'vetor', 'артборд', 'рамка', 'прямоугольник', 'эллипс', 'изображение', 'контейнер', 'форма', 'линия', 'вектор',
  'rityta', 'ram', 'rektangel', 'ellips', 'behållare', 'linje', '画板', '矩形', '椭圆', '图片', '容器', '线条', '矢量',
])
const GENERATED = /^(?:art|fra|txt|img|ima|vec|node|page|n)_[a-z0-9]{4,}$/

// "Page 1", "col-2", "Frame 12" and "第 1 页" are as empty as the bare words.
const bare = (name) => String(name ?? '').toLowerCase().replace(/\d+/g, ' ').replace(/[\s_-]+/g, ' ').trim()

/** A page still has the name it was born with. Short words a user may choose, such as "Article", are fine. */
export function isDefaultPageName(name) {
  const value = String(name ?? '').trim()
  return !value || GENERATED.test(value) || PAGE_DEFAULTS.has(bare(value))
}

export function isVagueName(name) {
  const value = String(name ?? '').trim()
  return isDefaultPageName(value) || LAYER_DEFAULTS.has(bare(value)) || /^[a-z]{1,2}\d*$/.test(value)
}

const short = (value) => {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim()
  const chars = [...text]
  return chars.length > 24 ? chars.slice(0, 24).join('').trim() : text
}

const TAGS = {
  header: 'Header', footer: 'Footer', nav: 'Navigation', main: 'Main', aside: 'Sidebar', form: 'Form', button: 'Button', a: 'Link',
  ul: 'List', ol: 'List', li: 'List item', table: 'Table', thead: 'Table header', tbody: 'Table body', tr: 'Table row', td: 'Cell', th: 'Cell',
  input: 'Input', textarea: 'Input', select: 'Select', figure: 'Figure', dialog: 'Dialog', section: 'Section', article: 'Article', label: 'Label',
}

const BLOCK = /^(address|article|aside|blockquote|br|dd|div|dl|dt|figure|footer|form|h[1-6]|header|li|main|nav|ol|p|section|table|td|th|tr|ul)$/

/**
 * Name for an element whose author gave it none: its own heading, its only text, then its first words,
 * so the name is in the language of the copy. Class names never qualify. The role is a last resort.
 */
export function describeElement(el, fallback) {
  const texts = []
  const skip = (node) => node.type !== 'text' && (node.tag === 'svg' || node.pseudo || node.cs?.own.display === 'none')
  const plain = (node) => {
    if (node.type === 'text') return node.text
    if (skip(node)) return ''
    const words = (node.children ?? []).map(plain).join('')
    return BLOCK.test(node.tag) ? ` ${words} ` : words
  }
  const visit = (node) => {
    if (node.type === 'text') { if (node.text.trim()) texts.push(short(node.text)) }
    else if (/^(h[1-6]|p)$/.test(node.tag)) { if (plain(node).trim()) texts.push(short(plain(node))) }
    else if (!skip(node)) for (const child of node.children ?? []) visit(child)
  }
  for (const child of el.children ?? []) visit(child)
  // Only the closest frame takes the heading. Its ancestors would all get the same name.
  const heading = (el.children ?? []).find((child) => /^h[1-6]$/.test(child.tag) && plain(child).trim())
  if (heading) return short(plain(heading))
  if (texts.length) return short(texts.slice(0, 2).join(' / '))
  return short(el.attrs.placeholder) || (isVagueName(el.attrs.id) ? '' : el.attrs.id) || TAGS[el.tag] || fallback
}

const contents = (nodes, id) => {
  const found = []
  const visit = (key) => {
    const node = nodes[key]
    if (!node || found.length >= 3) return
    if (node.kind === 'text' && node.text?.trim()) found.push(short(node.text))
    for (const child of node.children ?? []) visit(child)
  }
  visit(id)
  return found.join(' / ')
}

const LIMIT = 80

/**
 * What still needs a real name after an agent edit, or undefined. Text layers are named by their
 * own words and vector paths belong to a named icon, so neither is listed.
 */
export function namingReport(doc, { nodeIds = [], unnamed = [], page } = {}) {
  const guessed = new Set(unnamed)
  const locked = (node) => {
    for (let at = node; at; at = doc.nodes[at.parentId]) if (at.locked) return true
    return false
  }
  const layers = [...new Set(nodeIds)].map((id) => doc.nodes[id])
    .filter((node) => node && node.kind !== 'text' && node.kind !== 'vector' && (guessed.has(node.id) || isVagueName(node.name)) && !locked(node))
  const pages = page && isDefaultPageName(page.name) ? [{ pageId: page.id, name: page.name }] : []
  if (!layers.length && !pages.length) return undefined
  return {
    action: 'Give the parts you made a real name now with rename_document({id, layers:{nodeId:name}, pages:{pageId:name}}). Say what each part is, in the language the user writes to you in. Keep names the user chose. Next time set data-name in the HTML.',
    ...(pages.length && { pages }),
    ...(layers.length && {
      layers: layers.slice(0, LIMIT).map((node) => ({ nodeId: node.id, name: node.name, contains: contents(doc.nodes, node.id) || node.kind })),
    }),
    ...(layers.length > LIMIT && { more: layers.length - LIMIT }),
  }
}
