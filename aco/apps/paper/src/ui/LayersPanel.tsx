import { ui as uiText, uiParts, uiLocale } from '../i18n'
import { PhoneIcon } from '../phone/PhoneIcon'
import { label, Segments, SheetActions, SheetHeading } from '../phone/controls'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Doc, DocNode } from '../model/types'
import {
  addPage,
  applyTokenToSelection,
  TOKEN_GROUPS,
  createToken,
  createTokenFromSelection,
  deleteToken,
  focusNode,
  instantiateComponent,
  renameNode,
  renamePage,
  reparentNode,
  select,
  setRenamingNode,
  setRenamingPage,
  setUI,
  startRenamingPage,
  switchPage,
  activeDocumentId,
  renameFile,
  toggleSelect,
  updateNode,
  updateToken,
  showPanelSearch,
  applyStarterTheme,
  useEditor,
} from '../model/store'
import { exportDocumentTokens } from '../model/export'
import { pageArtboards } from '../model/doc'
import { NodeView } from '../canvas/NodeView'
import { Icon } from './Icon'
import { openNodeMenu, openPageMenu, openProjectMenu } from './menuActions'
import { openMenu } from './menuStore'
import { PanelResize } from './PanelResize'
import { SCRATCHPAD } from '../model/docs'
import { PaperFooter } from './PaperFooter'
import { projectName } from '../model/navigation'

function iconFor(node: DocNode) {
  if (node.kind === 'instance') return 'instance'
  if (node.component) return 'component'
  if (node.kind === 'vector') return 'pen'
  if (node.layout) return node.layout.direction === 'row' ? 'layout-row' : 'layout-column'
  if (node.parentId === null && node.kind === 'frame') return 'artboard'
  if (node.kind === 'frame') return 'frame'
  if (node.kind === 'rect') return 'square'
  if (node.kind === 'ellipse') return 'circle'
  if (node.kind === 'image') return 'image'
  return 'text'
}

interface RowProps {
  phone?: boolean
  node: DocNode
  depth: number
  selection: string[]
  query: string
  multiple: boolean
}

function subtreeMatches(doc: { nodes: Record<string, DocNode> }, node: DocNode, query: string): boolean {
  if (!query) return true
  if (node.name.toLowerCase().includes(query)) return true
  return node.children.some((id) => {
    const child = doc.nodes[id]
    return child ? subtreeMatches(doc, child, query) : false
  })
}

function subtreeSelected(doc: { nodes: Record<string, DocNode> }, node: DocNode | undefined, sel: Set<string>): boolean {
  if (!node) return false
  if (sel.has(node.id)) return true
  return node.children.some((id) => subtreeSelected(doc, doc.nodes[id], sel))
}

function LayerRow({ node, depth, selection, query, multiple, phone = false }: RowProps) {
  const RowIcon = phone ? PhoneIcon : Icon
  const doc = useEditor((s) => s.doc)
  const renaming = useEditor((s) => s.ui.renamingNodeId === node.id)
  const epoch = useEditor((s) => s.ui.layersEpoch)
  const [open, setOpen] = useState(false)
  useLayoutEffect(() => {
    if (epoch > 0) setOpen(false)
  }, [epoch])
  const selected = selection.includes(node.id)
  const selSet = useMemo(() => new Set(selection), [selection])
  const hasSelectedDescendant = useMemo(
    () => node.children.some((id) => subtreeSelected(doc, doc.nodes[id], selSet)),
    [doc, node, selSet],
  )
  const rowRef = useRef<HTMLDivElement>(null)
  // Tab may select a sibling in the same closed branch. Reveal that new
  // selection, while leaving an explicitly collapsed branch closed on edits.
  useLayoutEffect(() => {
    if (hasSelectedDescendant) setOpen(true)
  }, [hasSelectedDescendant, selection])
  useEffect(() => {
    if (selected) rowRef.current?.scrollIntoView({ block: 'nearest' })
  }, [selected])
  const hasChildren = node.children.length > 0
  const expanded = query ? true : open
  const [dropZone, setDropZone] = useState<'' | 'before' | 'after' | 'into'>('')
  const selectLayer = (shiftKey: boolean) => {
    if (shiftKey || multiple) toggleSelect(node.id)
    else select([node.id])
  }

  return (
    <div className="layer-group">
      <div
        ref={rowRef}
        className={`layer-row${depth === 0 ? ' depth-0' : ''}${node.visible ? '' : ' is-hidden'}${node.locked ? ' is-locked' : ''}`}
        style={{ paddingLeft: `min(${2 + depth * 16}px, 24%)` }}
        draggable={!renaming}
        data-drop={dropZone || undefined}
        onDragStart={(event) => {
          event.dataTransfer.setData('text/plain', node.id)
          event.dataTransfer.effectAllowed = 'move'
          event.stopPropagation()
        }}
        onDragOver={(event) => {
          if (!event.dataTransfer.types.includes('text/plain')) return
          event.preventDefault()
          event.stopPropagation()
          const rect = event.currentTarget.getBoundingClientRect()
          const rel = (event.clientY - rect.top) / rect.height
          const zone = rel < 0.3 ? 'before' : rel > 0.7 ? 'after' : node.kind === 'frame' ? 'into' : rel < 0.5 ? 'before' : 'after'
          setDropZone(zone)
          event.dataTransfer.dropEffect = 'move'
        }}
        onDragLeave={() => setDropZone('')}
        onDrop={(event) => {
          event.preventDefault()
          event.stopPropagation()
          const dragId = event.dataTransfer.getData('text/plain')
          setDropZone('')
          if (!dragId || dragId === node.id) return
          const rect = event.currentTarget.getBoundingClientRect()
          const rel = (event.clientY - rect.top) / rect.height
          const zone = rel < 0.3 ? 'before' : rel > 0.7 ? 'after' : node.kind === 'frame' ? 'into' : rel < 0.5 ? 'before' : 'after'
          if (zone === 'into') reparentNode(dragId, node.id, node.children.length)
          else {
            const parentId = node.parentId
            const list = parentId ? doc.nodes[parentId]?.children ?? [] : (doc.pages.find((p) => p.artboards.includes(node.id))?.artboards ?? [])
            const siblings = list.filter((c) => c !== dragId)
            const at = siblings.indexOf(node.id)
            reparentNode(dragId, parentId, at < 0 ? siblings.length : zone === 'before' ? at : at + 1)
          }
        }}
        onClick={(event) => selectLayer(event.shiftKey)}
        onDoubleClick={(event) => {
          event.stopPropagation()
          if (phone && (event.target as Element).closest('button, input')) return
          setRenamingNode(node.id)
        }}
        onContextMenu={(event) => {
          event.preventDefault()
          event.stopPropagation()
          openNodeMenu(event.clientX, event.clientY, node.id)
        }}
        role="treeitem"
        aria-selected={selected}
        aria-expanded={hasChildren ? expanded : undefined}
        tabIndex={phone ? 0 : -1}
        onKeyDown={phone ? (event) => {
          if (event.target !== event.currentTarget || (event.key !== 'Enter' && event.key !== ' ')) return
          event.preventDefault()
          selectLayer(event.shiftKey)
        } : undefined}
      >
        {hasChildren ? (
          <button
            className="layer-caret"
            aria-label={expanded ? uiText("Collapse layer") : uiText("Expand layer")}
            data-open={expanded}
            onClick={(event) => {
              event.stopPropagation()
              setOpen(!open)
            }}
          >
            <Icon name="chevron" size={10} />
          </button>
        ) : (
          <span className="layer-caret" aria-hidden />
        )}
        <span className="layer-icon">
          <RowIcon name={phone && iconFor(node) === 'artboard' ? 'frame' : iconFor(node)} size={14} />
        </span>
        {renaming ? (
          <input
            className="layer-rename"
            autoFocus
            defaultValue={node.name}
            onBlur={(event) => {
              renameNode(node.id, event.target.value)
              setRenamingNode(null)
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') event.currentTarget.blur()
              if (event.key === 'Escape') setRenamingNode(null)
            }}
            onClick={(event) => event.stopPropagation()}
          />
        ) : (
          <span className="layer-name">{node.name}</span>
        )}
        <button
          className="layer-eye layer-lock"
          data-locked={!!node.locked}
          aria-label={node.locked ? uiText("Unlock") : uiText("Lock")}
          data-tooltip={node.locked ? uiText("Unlock") : uiText("Lock")}
          onClick={(event) => {
            event.stopPropagation()
            updateNode(node.id, { locked: !node.locked })
          }}
        >
          <RowIcon name={node.locked ? 'lock' : 'unlock'} size={12} />
        </button>
        <button
          className="layer-eye"
          aria-label={node.visible ? uiText("Hide") : uiText("Show")}
          data-tooltip={node.visible ? uiText("Hide") : uiText("Show")}
          onClick={(event) => {
            event.stopPropagation()
            updateNode(node.id, { visible: !node.visible })
          }}
        >
          <RowIcon name={node.visible ? 'eye' : 'eyeOff'} size={12} />
        </button>
      </div>
      {expanded &&
        node.children.map((childId) => {
          const child = doc.nodes[childId]
          if (!child || !subtreeMatches(doc, child, query)) return null
          return <LayerRow phone={phone} key={childId} node={child} depth={depth + 1} selection={selection} query={query} multiple={multiple} />
        })}
    </div>
  )
}

function TokenMenuButton({ icon }: { icon?: boolean }) {
  const selection = useEditor((s) => s.ui.selection)
  return (
    <button className={icon ? 'icon-button' : 'inspector-action primary'} aria-label={icon ? uiText("New token") : uiText("Create token")}
      aria-haspopup="menu" onClick={(e) => {
        const r = e.currentTarget.getBoundingClientRect()
        openMenu(r.left, r.bottom + 4, [
          ...TOKEN_GROUPS.map((group) => ({
            type: 'item' as const, label: group.label, onSelect: () => createToken(group.type, group.def),
          })),
          { type: 'separator' },
          { type: 'item', label: uiText("From selection"), disabled: selection.length === 0, onSelect: createTokenFromSelection },
        ])
      }}>
      {icon ? <Icon name="plus" /> : uiText("Create token")}
    </button>
  )
}

function ThemeHeader() {
  const count = useEditor((s) => s.doc.tokens?.length ?? 0)
  return (
    <div className="theme-head">
      <span>{count === 0 ? uiText("No tokens") : uiLocale !== "en" ? uiText("Tokens ({0})", count) : `${count} token${count === 1 ? '' : 's'}`}</span>
      <button className="icon-button" aria-label={uiText("Search tokens")} onClick={showPanelSearch}><Icon name="search" /></button>
      <TokenMenuButton icon />
    </div>
  )
}

function TokenList({ query }: { query: string }) {
  const tokens = useEditor((s) => s.doc.tokens) ?? []
  const [editingId, setEditingId] = useState<string | null>(null)
  const visible = tokens.filter((t) => !query || t.name.toLowerCase().includes(query))
  const byType = (type: string) => visible.filter((t) => (t.type ?? 'color') === type)
  const selection = useEditor(s => s.ui.selection)
  const pending = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(pending.current), [selection, tokens, query])
  const numeric = (type = 'color') => type !== 'color' && type !== 'fontFamily'
  if (!tokens.length) return (
    <div className="theme-start">
      <svg width="34" height="34" viewBox="0 0 34 34" fill="none" aria-hidden="true">
        <rect x="2" y="2" width="30" height="30" rx="3" stroke="currentColor" strokeWidth="2" />
        <path d="M2 17H32 M17 2V32" stroke="currentColor" strokeWidth="2" />
        <path d="M6 13L10 6L14 13Z M21 6H28V13H21Z M24.5 20L29 24.5L24.5 29L20 24.5Z" fill="currentColor" />
        <circle cx="10" cy="24.5" r="4" fill="currentColor" />
      </svg>
      <h2>{uiText("Theme tokens")}</h2>
      <p>{uiParts("Create tokens to get started,{0}or explore the starter theme.", <br key="line" />)}</p>
      <TokenMenuButton />
      <button className="inspector-action" onClick={applyStarterTheme}>{uiText("Use starter theme")}</button>
    </div>
  )
  if (!visible.length) return <div className="layer-empty">{uiText("No matching tokens")}</div>
  return (
    <div>
      {TOKEN_GROUPS.map((group) => {
        const items = byType(group.type)
        if (items.length === 0) return null
        return (
          <div key={group.type} className="token-group">
            <div className="token-group-head">
              <span>{group.label}</span>
              <button
                className="mini-icon"
                data-tooltip={uiText("New {0} token", uiLocale === 'en' ? group.label.toLowerCase() : group.label)}
                onClick={() => createToken(group.type, group.def)}
              >
                <Icon name="plus" size={11} />
              </button>
            </div>
            {items.map((token) => (
              <div
                key={token.id}
                className="page-row component-row"
                onClick={(event) => {
                  // A double click renames a variable without first applying it.
                  window.clearTimeout(pending.current)
                  if (event.detail > 1) return
                  pending.current = window.setTimeout(() => applyTokenToSelection(token.id), 240)
                }}
                onContextMenu={(event) => {
                  event.preventDefault()
                  event.stopPropagation()
                  window.clearTimeout(pending.current)
                  openMenu(event.clientX, event.clientY, [
                    { type: 'item', label: uiText("Rename token"), onSelect: () => setEditingId(token.id) },
                    { type: 'item', label: uiText("Duplicate token"), onSelect: () => createToken(token.type ?? 'color', token.value, token.name + ' copy') },
                    { type: 'item', label: uiText("Delete token"), onSelect: () => deleteToken(token.id) },
                  ])
                }}
                onDoubleClick={(event) => {
                  event.stopPropagation()
                  setEditingId(token.id)
                }}
                data-tooltip={token.type === 'breakpoint' ? uiText("Preview at this width") : token.type === 'container' ? uiText("Bind maximum width") : uiText("Click to apply, double-click to rename")}
              >
                <span className="layer-icon">
                  {(token.type ?? 'color') === 'color' ? (
                    <span className="token-swatch" style={{ background: token.value }}>
                      <input
                        aria-label={uiText("{0} value", token.name)}
                        type="color"
                        value={/^#[0-9a-fA-F]{6}$/.test(token.value) ? token.value : '#000000'}
                        onClick={(event) => event.stopPropagation()}
                        onChange={(event) => updateToken(token.id, { value: event.target.value })}
                      />
                    </span>
                  ) : (
                    <span className="token-swatch token-swatch-num">{(token.type ?? 'color').slice(0, 2)}</span>
                  )}
                </span>
                {editingId === token.id ? (
                  <input
                    className="layer-rename"
                    autoFocus
                    defaultValue={token.name}
                    onClick={(event) => event.stopPropagation()}
                    onBlur={(event) => {
                      updateToken(token.id, { name: event.currentTarget.value })
                      setEditingId(null)
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        updateToken(token.id, { name: event.currentTarget.value })
                        setEditingId(null)
                      }
                      if (event.key === 'Escape') setEditingId(null)
                    }}
                  />
                ) : (
                  <button className="page-name" aria-label={uiText("Apply {0}", token.name)}
                    onKeyDown={event => {
                      if (event.key === 'F2') { event.preventDefault(); event.stopPropagation(); setEditingId(token.id) }
                    }}>{token.name}</button>
                )}
                {token.type && token.type !== 'color' ? (
                  <input
                    key={token.value}
                    aria-label={uiText("{0} value", token.name)}
                    className="token-value-input"
                    type={numeric(token.type) ? 'number' : 'text'}
                    step={numeric(token.type) ? 'any' : undefined}
                    defaultValue={numeric(token.type) ? Number.parseFloat(token.value) || 0 : token.value}
                    onClick={(event) => event.stopPropagation()}
                    onDoubleClick={(event) => event.stopPropagation()}
                    onBlur={(event) => {
                      const input = event.currentTarget
                      input.value = updateToken(token.id, { value: input.value }) ?? token.value
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Escape') event.currentTarget.value = event.currentTarget.defaultValue
                      if (event.key === 'Enter' || event.key === 'Escape') event.currentTarget.blur()
                    }}
                  />
                ) : (
                  <span className="page-count">{token.value}</span>
                )}
                <button
                  className="mini-icon"
                  aria-label={uiText("Delete {0}", token.name)}
                  data-tooltip={uiText("Delete token")}
                  onClick={(event) => {
                    event.stopPropagation()
                    deleteToken(token.id)
                  }}
                >
                  <Icon name="trash" size={11} />
                </button>
              </div>
            ))}
          </div>
        )
      })}
      {tokens.length > 0 && (
        <div className="token-export-bar">
          <button className="mini-btn" onClick={() => void exportDocumentTokens('css')}>{uiText("Copy CSS")}</button>
          <button className="mini-btn" onClick={() => void exportDocumentTokens('tailwind')}>@theme</button>
          <button className="mini-btn" onClick={() => void exportDocumentTokens('json')}>JSON</button>
        </div>
      )}
    </div>
  )
}

function ComponentsList({ query }: { query: string }) {
  const doc = useEditor((s) => s.doc)
  const components = useMemo(
    () => Object.values(doc.nodes).filter((n) => n.component && (!query || n.name.toLowerCase().includes(query))),
    [doc.nodes, query],
  )
  const instanceCounts = useMemo(() => {
    const map = new Map<string, number>()
    for (const n of Object.values(doc.nodes)) {
      if (n.kind === 'instance' && n.instanceOf) map.set(n.instanceOf, (map.get(n.instanceOf) ?? 0) + 1)
    }
    return map
  }, [doc.nodes])

  if (components.length === 0) {
    return (
      <div className="layer-empty">
        {uiParts("No components yet. Select a container or group and press {0} to make it a reusable component.", <b key="shortcut">⌘K</b>)}
      </div>
    )
  }

  return (
    <div className="comp-list">
      {components.map((comp) => {
        const scale = Math.min(44 / Math.max(1, comp.width), 34 / Math.max(1, comp.height), 1)
        const count = instanceCounts.get(comp.id) ?? 0
        return (
          <div key={comp.id} className="comp-card">
            <div className="comp-thumb" style={{ background: comp.fill ?? 'transparent' }}>
              <div style={{ width: comp.width, height: comp.height, transform: `scale(${scale})`, transformOrigin: 'top left' }}>
                <NodeView node={{ ...comp, x: 0, y: 0 }} doc={doc} readOnly />
              </div>
            </div>
            <div className="comp-info">
              <div className="comp-name">{comp.name}</div>
              <div className="comp-meta">
                {Math.round(comp.width)}×{Math.round(comp.height)} · {uiText('Instances: {0}', count)}
              </div>
            </div>
            <div className="comp-btns">
              <button className="mini-btn" onClick={() => focusNode(comp.id)} title={uiText("Go to main")}>
                {uiText("Locate")}
              </button>
              <button className="mini-btn" onClick={() => instantiateComponent(comp.id)} title={uiText("Insert instance")}>
                {uiText("+ Use")}
              </button>
            </div>
          </div>
        )
      })}
    </div>
  )
}

function PagesSection({ pageId, renamingPageId, doc, phone = false }: { pageId: string; renamingPageId: string | null; doc: Doc; phone?: boolean }) {
  const open = useEditor((s) => s.ui.pageListOpen)
  const height = useEditor((s) => s.ui.pageListHeight)
  return (
    <div className="pages-section" style={{ maxHeight: open ? `min(${height}px, 40vh)` : undefined }} data-open={open}>
      <div className="pages-head" onClick={() => setUI({ pageListOpen: !open })}>
        <Icon name="chevron" size={12} />
        <span>{uiText("Pages")}</span>
        <button
          className="icon-button pages-add"
          aria-label={uiText("New page")}
          data-tooltip={uiText("New page")}
          onClick={(event) => {
            event.stopPropagation()
            setUI({ pageListOpen: true })
            const id = addPage()
            startRenamingPage(id)
          }}
        >
          <Icon name="plus" size={16} />
        </button>
      </div>
      {open && (
        <div className="pages-list">
          {doc.pages.map((item) =>
            item.divider ? (
              <div
                key={item.id}
                className="page-divider"
                onContextMenu={(event) => {
                  event.preventDefault()
                  event.stopPropagation()
                  openPageMenu(event.clientX, event.clientY, item.id)
                }}
              />
            ) : (
              <div
                key={item.id}
                className="page-row"
                data-current={item.id === pageId}
                aria-selected={phone ? undefined : item.id === pageId}
                onClick={() => switchPage(item.id)}
                onDoubleClick={(event) => {
                  event.stopPropagation()
                  if (phone && (event.target as Element).closest('.touch-page-actions, input')) return
                  startRenamingPage(item.id)
                }}
                onContextMenu={(event) => {
                  event.preventDefault()
                  event.stopPropagation()
                  openPageMenu(event.clientX, event.clientY, item.id)
                }}
              >
                {item.icon ? <span className="page-icon">{item.icon}</span> : <Icon name="doc" size={14} />}
                {renamingPageId === item.id ? (
                  <input
                    className="page-rename"
                    autoFocus
                    defaultValue={item.name}
                    onBlur={(event) => {
                      renamePage(item.id, event.target.value)
                      setRenamingPage(null)
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') event.currentTarget.blur()
                      if (event.key === 'Escape') setRenamingPage(null)
                    }}
                    onClick={(event) => event.stopPropagation()}
                  />
                ) : phone ? (
                  <button className="page-name" aria-current={item.id === pageId ? 'page' : undefined}>{item.name}</button>
                ) : (
                  <span className="page-name">{item.name}</span>
                )}
                {!phone && item.id === pageId && <Icon name="check" size={15} />}
                <button className="icon-button touch-page-actions" aria-label={uiText("Options for {0}", item.name)} aria-haspopup="menu"
                  onClick={(event) => {
                    event.stopPropagation()
                    const rect = event.currentTarget.getBoundingClientRect()
                    openPageMenu(rect.left, rect.bottom, item.id)
                  }}>
                  <Icon name="more" />
                </button>
              </div>
            ),
          )}
        </div>
      )}
      {open && <PanelResize side="pages" />}
    </div>
  )
}

export function LayersPanel({ phone = false }: { phone?: boolean }) {
  const doc = useEditor((s) => s.doc)
  const selection = useEditor((s) => s.ui.selection)
  const pageId = useEditor((s) => s.ui.pageId)
  const tab = useEditor((s) => s.ui.panelTab)
  const searchOpen = useEditor((s) => s.ui.searchOpen)
  const renamingPageId = useEditor((s) => s.ui.renamingPageId)
  const name = useEditor(projectName)
  const file = useEditor(activeDocumentId)
  const [renaming, setRenaming] = useState(false)
  const [multiple, setMultiple] = useState(false)
  const [onPages, setOnPages] = useState(false)
  const compact = useEditor((s) => s.ui.compactPanel === 'left')
  const [query, setQuery] = useState('')
  const normalized = searchOpen ? query.trim().toLowerCase() : ''
  const roots = useMemo(
    () => pageArtboards(doc, pageId)
      .map((id) => doc.nodes[id])
      .filter((node) => node && subtreeMatches(doc, node, normalized)),
    [doc, pageId, normalized],
  )
  const closeSearch = () => {
    setQuery('')
    setUI({ searchOpen: false })
  }

  if (phone) {
    const close = () => setUI({ compactPanel: null, searchOpen: false })
    const pages = tab === 'design' && (onPages || !!renamingPageId)
    const title = tab === 'components' ? label('Assets', '资源') : label('Layers', '图层')
    return <aside className="pd-sheet pd-layers" role="dialog" aria-modal aria-label={title}>
      <SheetHeading title={title} close={close} />
      <Segments<'pages' | 'design' | 'theme' | 'components'>
        choices={tab === 'components' ? [['components', title], ['design', label('Layers', '图层')], ['theme', label('Variables', '变量')]] :
          [['pages', label('Pages', '页面')], ['design', label('Layers', '图层')], ['theme', label('Variables', '变量')]]}
        current={pages ? 'pages' : tab} change={(value) => {
          setOnPages(value === 'pages')
          setUI(value === 'pages' ? { panelTab: 'design', pageListOpen: true } : { panelTab: value })
        }} />
      {!pages && <div className="pd-tree-actions">
        {searchOpen ? <label className="pd-search">
          <PhoneIcon name="search" size={19} />
          <input type="search" autoFocus aria-label={label('Search', '搜索')} value={query} onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Escape') closeSearch() }} />
          <button onClick={closeSearch} aria-label={label('Close search', '关闭搜索')}><Icon name="close" /></button>
        </label> : <>
          <button onClick={showPanelSearch} aria-label={label('Search', '搜索')}><PhoneIcon name="search" size={19} /></button>
          {tab === 'design' && <button aria-pressed={multiple} onClick={() => setMultiple(!multiple)}>
            {multiple ? label('Done selecting', '完成多选') : label('Select multiple', '多选')}
          </button>}
        </>}
      </div>}
      {tab === 'theme' && <ThemeHeader />}
      <div className="pd-scroll" key={pages ? 'pages' : tab}>
        {pages ? <PagesSection phone doc={doc} pageId={pageId} renamingPageId={renamingPageId} /> :
          tab === 'theme' ? <TokenList query={normalized} /> :
          tab === 'components' ? <ComponentsList query={normalized} /> :
          <div role="tree" aria-label={title} data-multiple={multiple}>
            {roots.map((node) => <LayerRow phone key={node.id} node={node} depth={0} selection={selection} query={normalized} multiple={multiple} />)}
            {!roots.length && <p className="pd-empty">{normalized ? label('No matching layers', '没有匹配的图层') : label('No layers yet', '暂无图层')}</p>}
          </div>}
      </div>
      <SheetActions done={close} />
    </aside>
  }

  return (
    <aside className="left-panel" aria-label={uiText("Layers and theme")}>
      <header className="doc-header">
        <button className="icon-button doc-menu-btn" aria-label={uiText("Project menu")} data-tooltip={uiText("Menu")}
          onClick={(event) => {
            const rect = event.currentTarget.getBoundingClientRect()
            openProjectMenu(rect.left, rect.bottom + 4)
          }}>
          <span className="doc-mark" />
        </button>
        {renaming ? (
          <input className="page-rename" aria-label={uiText("File name")} defaultValue={name} autoFocus
            onFocus={(e) => e.currentTarget.select()}
            onBlur={(e) => {
              const next = e.currentTarget.value.trim()
              if (next && next !== name) renameFile(file, next)
              setRenaming(false)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') e.currentTarget.value = name
              if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur()
            }} />
        ) : (
          <button className="doc-title" title={name} disabled={file === SCRATCHPAD} onClick={() => setRenaming(true)}>{name}</button>
        )}
        <button className="icon-button" aria-label={uiText("Collapse panels")} data-tooltip={uiText("Collapse panels")}
          onClick={() => setUI(compact ? { compactPanel: null } : { leftPanelVisible: false })}>
          <Icon name="panel" />
        </button>
      </header>
      <div className="left-body">
        <div className="left-controls">
          <div className="left-choices">
            <div className="toggle-group" role="tablist" aria-label={uiText("Sidebar")}>
              <button role="tab" aria-selected={tab === 'design'} onClick={() => setUI({ panelTab: 'design' })}>{uiText("Design")}</button>
              {tab === 'components' && <button role="tab" aria-selected="true">{uiText("Assets")}</button>}
              <button role="tab" aria-selected={tab === 'theme'} onClick={() => setUI({ panelTab: 'theme' })}>{uiText("Theme")}</button>
            </div>
            {tab === 'design' && <button className="icon-button touch-multiple" aria-label={uiText("Select multiple layers")}
              aria-pressed={multiple} onClick={() => setMultiple(!multiple)}>
              <Icon name="check" size={18} />
            </button>}
          </div>
          {searchOpen && (
            <div className="search-chip">
              <Icon name="search" size={14} />
              <input value={query} autoFocus onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Escape') closeSearch() }}
                placeholder={tab === 'design' ? uiText("Search layers") : tab === 'components' ? uiText("Search components") : uiText("Search tokens")}
                spellCheck={false} />
              <button className="icon-button" onClick={closeSearch} aria-label={uiText("Close search")}><Icon name="close" size={13} /></button>
            </div>
          )}
        </div>
        {tab === 'design' && <PagesSection pageId={pageId} renamingPageId={renamingPageId} doc={doc} />}
        {tab === 'theme' && <ThemeHeader />}
        <div className="layer-scroll" key={tab}>
          {tab === 'theme' ? (
            <TokenList query={normalized} />
          ) : tab === 'components' ? (
            <ComponentsList query={normalized} />
          ) : (
            <div role="tree" aria-label={uiText("Layers")}>
              {roots.map((node) => (
                <LayerRow key={node.id} node={node} depth={0} selection={selection} query={normalized} multiple={multiple && compact} />
              ))}
              {normalized && !roots.length && <div className="layer-empty">{uiText("No layers match “{0}”", query.trim())}</div>}
            </div>
          )}
        </div>
        <PaperFooter />
      </div>
      <PanelResize side="left" />
    </aside>
  )
}
