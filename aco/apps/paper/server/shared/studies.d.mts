export type Study = 'fold' | 'ridge' | 'luna' | 'brew'
export const STUDIES: ReadonlyArray<{ id: Study; name: string; zh: string }>
export function studyHtml(id: Study): string
