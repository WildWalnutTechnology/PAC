import { ui as uiText } from '../i18n'
import type { Doc, DocNode } from './types'
import { activeDocumentId, currentPage, focusNode, getState, openFile, pageOfNode, select, subscribe, toggleFileBrowser } from './store'
import { applyLinkTarget } from './store'
import { copyText, fileHash, nodeLink, pageHash, pageLink, parseHash, projectLink } from './links'
import { showToast } from '../ui/Toast'
import { currentDocName, listDocs, SCRATCHPAD } from './docs'

export const PROJECT_NAME = uiText('Untitled')
export const projectName = () => currentDocName()

let started = false

function navigate(hash: string) {
  const target = parseHash(hash)
  if (target.docId) {
    if (target.docId !== SCRATCHPAD && !listDocs().some((d) => d.id === target.docId && !d.trashed)) return false
    openFile(target.docId, target)
    return true
  }
  if (!target.pageId && !target.nodeId) return false
  if (getState().ui.fileBrowserVisible) toggleFileBrowser(false)
  applyLinkTarget(target)
  return true
}

export function startLinkSync(phone = false) {
  if (started) return () => {}
  started = true

  const sync = () => {
    const { doc, ui } = getState()
    if (ui.fileBrowserVisible) {
      if (location.hash) history.replaceState(null, '', location.pathname + location.search)
      document.title = phone ? 'PAC Design' : uiText('Dashboard') + ' · PAC Design'
      return
    }
    const page = currentPage()
    const nodeId = ui.selection.length === 1 ? ui.selection[0] : null
    if (page) {
      const hash = pageHash(page.id, nodeId)
      if (location.hash !== hash) history.replaceState(null, '', hash)
    }
    const nodeName = nodeId ? doc.nodes[nodeId]?.name : null
    const title = nodeName
      ? `${nodeName} — ${page?.name ?? ''} — ${projectName()}`
      : page
        ? `${page.name} — ${projectName()}`
        : projectName()
    document.title = `${phone ? projectName() : title} · PAC Design`
  }

  const onHash = (event: HashChangeEvent) => {
    // The editor can sync its old selection with replaceState between a
    // navigation and delivery of the hashchange event.
    const hash = event.newURL ? new URL(event.newURL).hash : location.hash
    if (!hash) return toggleFileBrowser(true)
    if (!navigate(hash)) sync()
  }

  window.addEventListener('hashchange', onHash)
  const unsubscribe = subscribe(sync)
  sync()

  return () => {
    window.removeEventListener('hashchange', onHash)
    unsubscribe()
    started = false
  }
}

async function copy(message: string, text: string) {
  const ok = await copyText(text)
  const zh = document.documentElement.lang.startsWith('zh')
  if (!ok) return showToast(zh ? '复制失败' : uiText("Copy failed"))
  if (text.startsWith('pac.paper#')) {
    return showToast(zh ? '已复制位置，在同一台云电脑的设计文件搜索框粘贴打开' : uiText("Paste in Design search on this computer to open"))
  }
  showToast(zh ? '链接已复制' : message)
}

function fileLink() {
  return projectLink() + fileHash(activeDocumentId())
}

export function copyFileLink(id: string) {
  return copy(uiText("Link copied"), projectLink() + fileHash(id))
}

export function copyProjectLink() {
  return copy(uiText("Project link copied"), fileLink())
}

export function copyPageLink(pageId: string) {
  return copy(uiText("Page link copied"), pageLink(pageId))
}

export function copyNodeLink(nodeId: string) {
  const pageId = pageOfNode(getState().doc, nodeId)
  if (!pageId) return
  return copy(uiText("Layer link copied"), nodeLink(pageId, nodeId))
}

export function copySelectionLink() {
  const { ui } = getState()
  if (ui.selection.length === 1) return copyNodeLink(ui.selection[0])
  return copyPageLink(ui.pageId)
}

export interface PaperSnapshot {
  project: { title: string; url: string }
  page: { id: string; name: string; url: string; artboards: Array<{ id: string; name: string }> } | null
  pages: Array<{ id: string; name: string; artboards: number; url: string }>
  selection: DocNode[]
  document: Doc
}

declare global {
  interface Window {
    paper?: {
      project: string
      snapshot: () => PaperSnapshot
      link: {
        project: () => string
        page: (pageId?: string) => string | null
        node: (nodeId: string) => string | null
      }
      open: (url: string) => boolean
      select: (nodeId: string | string[]) => boolean
    }
  }
}

export function installPaperApi() {
  window.paper = {
    get project() { return projectName() },
    snapshot: () => {
      const { doc, ui } = getState()
      const page = currentPage()
      return {
        project: { title: projectName(), url: fileLink() },
        page: page
          ? {
              id: page.id,
              name: page.name,
              url: pageLink(page.id),
              artboards: page.artboards
                .filter((id) => !!doc.nodes[id])
                .map((id) => ({ id, name: doc.nodes[id].name })),
            }
          : null,
        pages: doc.pages.map((p) => ({
          id: p.id,
          name: p.name,
          artboards: p.artboards.length,
          url: pageLink(p.id),
        })),
        selection: ui.selection.map((id) => doc.nodes[id]).filter(Boolean),
        document: doc,
        ui,
        camera: getState().camera,
      }
    },
    link: {
      project: fileLink,
      page: (pageId) => {
        const id = pageId ?? getState().ui.pageId
        return id ? pageLink(id) : null
      },
      node: (nodeId) => {
        const pageId = pageOfNode(getState().doc, nodeId)
        return pageId ? nodeLink(pageId, nodeId) : null
      },
    },
    open: (url) => navigate(new URL(url, location.href).hash),
    select: (nodeId) => {
      if (Array.isArray(nodeId)) {
        const { doc } = getState()
        const ids = nodeId.filter((id) => !!doc.nodes[id])
        if (ids.length === 0) return false
        select(ids)
        return true
      }
      return focusNode(nodeId)
    },
  }
}
