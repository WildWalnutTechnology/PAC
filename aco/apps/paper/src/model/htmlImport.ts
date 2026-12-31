import type { Doc } from './types'
import { autoMotion } from '../../server/shared/motion.mjs'
import { importHtmlToNodes } from '../../server/shared/htmlImport.mjs'
import { linkedImages } from '../../server/shared/htmlAssets.mjs'

export function parseHtmlToDocNodes(
  html: string,
  options?: Parameters<typeof importHtmlToNodes>[1],
  assets?: ReadonlyMap<string, string>,
) {
  const parsed = importHtmlToNodes(html, options)
  if (assets) linkedImages(parsed.nodes, assets)
  return parsed
}

export function htmlDocument(parsed: ReturnType<typeof parseHtmlToDocNodes>, motion: boolean): Doc {
  const nodes = structuredClone(parsed.nodes)
  if (motion) autoMotion(nodes, parsed.rootIds)
  let x = 0
  for (const id of parsed.rootIds) {
    const root = nodes[id]
    root.x = x
    root.y = 0
    x += root.width + 80
  }
  return { pages: [{ id: 'page_main', name: 'Page 1', artboards: [...parsed.rootIds] }], nodes }
}
