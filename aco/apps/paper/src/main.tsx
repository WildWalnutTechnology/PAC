import { loadLocale, ui as uiText } from './i18n'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { createDocMeta, hydrateFromServer, setCurrentDocId } from './model/docs'
import { fileHash } from './model/links'
import { isValidDesignTree } from '../server/shared/tree.mjs'
import './fonts.css'
import './styles.css'
import './touch.css'

async function seedDocFromUrl(): Promise<boolean> {
  const params = new URLSearchParams(window.location.search)
  const src = params.get('doc')
  if (!src || src.includes('..') || src.includes('://')) return false
  try {
    const res = await fetch(new URL('./' + src.replace(/^\/+/, ''), document.baseURI))
    if (!res.ok) return false
    const doc = await res.json()
    if (doc && typeof doc === 'object' && doc.nodes && (doc.pages || doc.artboards)) {
      const pages = doc.pages ?? [{ id: 'page_main', name: uiText('Page {0}', 1), artboards: doc.artboards }]
      if (!isValidDesignTree({ ...doc, pages })) return false
      const name = src.split('/').pop()?.replace(/\.json$/i, '') || uiText('Imported')
      const meta = createDocMeta(name, doc)
      setCurrentDocId(meta.id)
      params.delete('doc')
      const next = `${location.pathname}${params.size ? `?${params}` : ''}${location.hash || fileHash(meta.id)}`
      // Reload so the store boots already bound to the seeded file.
      location.replace(next)
      return true
    }
  } catch {
    /* keep existing doc */
  }
  return false
}

async function boot() {
  await loadLocale()
  const token = new URLSearchParams(window.location.search).get('share')
  if (token) {
    // Public link: a separate viewer that never touches this browser's own designs.
    const { PublicViewer } = await import('./viewer/PublicViewer')
    createRoot(document.getElementById('root')!).render(<PublicViewer token={token} />)
    return
  }
  if (await seedDocFromUrl()) return // navigation in flight
  // Sync the file index and the opening file before the store module boots.
  const online = await hydrateFromServer()
  const [{ default: App }, store] = await Promise.all([import('./App'), import('./model/store')])
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App online={online} />
    </StrictMode>,
  )
  store.startServerSync()
}

void boot()
