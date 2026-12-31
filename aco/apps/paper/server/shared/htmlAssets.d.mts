import type { DocNode } from '../../src/model/types'

export function imageKey(source: string): string | undefined
export function linkedImages(nodes: Record<string, DocNode>, replacements?: ReadonlyMap<string, string>): string[]
export function matchImageFiles(paths: string[], files: File[]): Map<string, File>
