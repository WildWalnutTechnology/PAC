import { isValidDesignTree } from './doc'
import type { Doc } from './types'

export interface Revision {
  rev: number
  name: string
  folderId?: string
  trashed: boolean
  raw: string
}

export const sameRevisionContent = (a: Revision | undefined, b: Revision) => !!a &&
  a.name === b.name && a.folderId === b.folderId && a.trashed === b.trashed && a.raw === b.raw

// Treat a layer as one edit. Combining the text of one revision with the
// text runs of another, for instance, would produce an incoherent layer.
function mergeKeys<T extends object>(base: T, local: T, remote: T): T | undefined {
  const entries = []
  const keys = new Set([...Object.keys(base), ...Object.keys(local), ...Object.keys(remote)] as (keyof T)[])
  for (const key of keys) {
    const previous = JSON.stringify(base[key])
    const mine = JSON.stringify(local[key])
    const theirs = JSON.stringify(remote[key])
    if (mine !== previous && theirs !== previous && mine !== theirs) return
    const source = mine === previous ? remote : local
    if (Object.hasOwn(source, key)) entries.push([key, source[key]])
  }
  return Object.fromEntries(entries) as T
}

export function mergeRevisions(base: Revision | undefined, local: Revision, remote: Revision): Revision | undefined {
  if (!base || base.rev !== local.rev || base.trashed !== remote.trashed || local.trashed !== base.trashed) return
  const unpack = ({ rev: _rev, raw, ...meta }: Revision) => {
    const { nodes, ...other } = JSON.parse(raw) as Doc
    return { meta, other, nodes }
  }
  const a = unpack(base), b = unpack(local), c = unpack(remote)
  const meta = mergeKeys(a.meta, b.meta, c.meta)
  const other = mergeKeys(a.other, b.other, c.other)
  const nodes = mergeKeys(a.nodes, b.nodes, c.nodes)
  if (!meta || !other || !nodes) return
  const doc = { ...other, nodes }
  if (isValidDesignTree(doc)) return { ...meta, rev: remote.rev, raw: JSON.stringify(doc) }
}
