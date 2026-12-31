import { ui as uiText } from '../i18n'
import { useEffect, useRef, useState } from 'react'
import { closeOtherTabs, closeTab, ensureTab, listTabs, moveTab, pruneTabs } from '../model/tabs'
import { listDocs, pullDocBody, SCRATCHPAD } from '../model/docs'
import { activeDocumentId, applyExternalDoc, createFile, duplicateFile, openFile, renameFile, toggleFileBrowser, useEditor } from '../model/store'
import { copyFileLink } from '../model/navigation'
import { openMenu } from './menuStore'
import { showToast } from './Toast'
import { Icon } from './Icon'

function useTabs() {
  const [tabs, setTabs] = useState(listTabs)
  useEffect(() => {
    const sync = () => setTabs(listTabs())
    const onStorage = (e: StorageEvent) => {
      if (!e.key || e.key === 'openpaper:tabs' || e.key === 'openpaper:docs') sync()
    }
    window.addEventListener('openpaper:tabs', sync)
    window.addEventListener('storage', onStorage)
    return () => {
      window.removeEventListener('openpaper:tabs', sync)
      window.removeEventListener('storage', onStorage)
    }
  }, [])
  return tabs
}

export function TabBar() {
  const dashboard = useEditor((s) => s.ui.fileBrowserVisible)
  const active = useEditor(activeDocumentId)
  useEditor((s) => s.ui.fileBrowserVisible ? s.ui : null)
  const tabs = useTabs()
  const docs = listDocs()
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const bar = useRef<HTMLDivElement>(null)
  useEffect(() => {
    pruneTabs(new Set(listDocs().filter((doc) => !doc.trashed).map((doc) => doc.id)))
    if (!dashboard) ensureTab(active)
  }, [active, dashboard])

  useEffect(() => {
    const strip = bar.current
    const selected = strip?.querySelector('[aria-selected="true"]')
    if (!strip || !selected) return
    const reveal = () => selected.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    reveal()
    if (dashboard || !window.matchMedia('(any-pointer: coarse)').matches) return
    // Renaming a file or rotating the phone can move Close behind the pinned buttons.
    const observer = new ResizeObserver(reveal)
    observer.observe(strip)
    observer.observe(selected)
    return () => observer.disconnect()
  }, [tabs, active, dashboard])

  const close = (id: string) => {
    const index = tabs.indexOf(id)
    const rest = closeTab(id)
    if (dashboard || id !== active) return
    const next = rest[index] ?? rest.at(-1)
    if (next) openFile(next)
    else toggleFileBrowser(true)
  }

  const openTabMenu = (event: React.MouseEvent, id: string) => {
    event.preventDefault()
    openMenu(event.clientX, event.clientY, [
      { type: 'item', label: uiText("Rename tab"), disabled: id === SCRATCHPAD, onSelect: () => setRenamingId(id) },
      { type: 'item', label: uiText("Duplicate file"), onSelect: () => duplicateFile(id) },
      {
        type: 'item', label: uiText("Copy link"),
        onSelect: () => void copyFileLink(id),
      },
      { type: 'item', label: uiText("Sync from server"), onSelect: () => {
        void pullDocBody({ id }).then((pulled) => {
          if (pulled && id === activeDocumentId()) applyExternalDoc(pulled.doc)
          else if (pulled) openFile(id)
          else showToast(uiText("Could not sync file"))
        })
      } },
      { type: 'separator' },
      { type: 'item', label: uiText("Close tab"), onSelect: () => close(id) },
      { type: 'item', label: uiText("Close other tabs"), disabled: tabs.length <= 1, onSelect: () => {
        closeOtherTabs(id)
        if (!dashboard && id !== active) openFile(id)
      } },
    ])
  }

  return (
    <div className="tab-bar" role="tablist" aria-label={uiText("Open files")} ref={bar}
      onWheel={(event) => {
        if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) event.currentTarget.scrollLeft += event.deltaY
      }}>
      <button className="tab home-tab" role="tab" aria-selected={dashboard} aria-label={uiText("Dashboard")}
        onClick={() => toggleFileBrowser(true)}>
        <Icon name="grid" size={16} /><span>{uiText("Dashboard")}</span>
      </button>
      <span className="tab-divider" />
      {tabs.map((id, index) => {
        const meta = docs.find((doc) => doc.id === id && !doc.trashed)
        if (!meta) return null
        return (
          <div
            key={id}
            className="tab file-tab"
            role="tab"
            tabIndex={0}
            aria-label={meta.name}
            aria-selected={id === active && !dashboard}
            draggable={renamingId !== id}
            onDragStart={(e) => e.dataTransfer.setData('application/x-paper-tab', id)}
            onDragOver={(e) => {
              if (e.dataTransfer.types.includes('application/x-paper-tab')) e.preventDefault()
            }}
            onDrop={(e) => {
              const from = e.dataTransfer.getData('application/x-paper-tab')
              if (tabs.includes(from)) moveTab(from, index)
            }}
            onClick={() => openFile(id)}
            onKeyDown={(event) => {
              if (event.target !== event.currentTarget) return
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault()
                openFile(id)
              }
            }}
            onAuxClick={(e) => { if (e.button === 1) close(id) }}
            onDoubleClick={() => { if (id !== SCRATCHPAD) setRenamingId(id) }}
            onContextMenu={(e) => openTabMenu(e, id)}
          >
            <Icon name="doc" size={16} />
            {renamingId === id ? (
              <input
                className="tab-rename-input"
                aria-label={uiText("File name")}
                autoFocus
                defaultValue={meta.name}
                onFocus={(event) => event.currentTarget.select()}
                onClick={(event) => event.stopPropagation()}
                onBlur={(event) => {
                  const next = event.currentTarget.value.trim()
                  if (next && next !== meta.name) renameFile(id, next)
                  setRenamingId(null)
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') event.currentTarget.blur()
                  if (event.key === 'Escape') {
                    event.currentTarget.value = meta.name
                    event.currentTarget.blur()
                  }
                }}
              />
            ) : (
              <span className="tab-name" title={meta.name}>{meta.name}</span>
            )}
            <button className="tab-close" aria-label={uiText("Close {0}", meta.name)} data-tooltip={uiText("Close tab")}
              onClick={(event) => { event.stopPropagation(); close(id) }}>
              <Icon name="close" size={14} />
            </button>
          </div>
        )
      })}
      <button className="tab new-tab" aria-label={uiText("New file")} data-tooltip={uiText("New file (⌘N)")} onClick={() => createFile()}>
        <Icon name="plus" size={16} />
      </button>
    </div>
  )
}
