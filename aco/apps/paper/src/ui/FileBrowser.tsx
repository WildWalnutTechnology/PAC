import { ui as uiText, uiLocale } from '../i18n'
import { Component, useEffect, useMemo, useRef, useState } from 'react'
import {
  createFile, deleteFile, duplicateFile, importFileJson, moveFile, openFile, purgeFile, renameFile,
  restoreFile, setUI, toggleHotkeys, toggleHtmlImportModal, toggleTheme, useEditor,
} from '../model/store'
import { STUDIES, studyHtml } from '../../server/shared/studies.mjs'
import { expandInstances } from '../../server/shared/instances.mjs'
import { isValidDesignTree } from '../model/doc'
import type { Doc } from '../model/types'
import { htmlDocument, parseHtmlToDocNodes } from '../model/htmlImport'
import { StudyPreview } from './StudyPreview'
import { buildSampleDoc } from '../model/sample'
import { buildWechatDoc } from '../model/wechat'
import {
  createFolder, deleteFolder, isServerOnline, listDocs, listFolders, loadVisibleBody, readDocRaw, renameFolder,
  SCRATCHPAD, type DocMeta,
} from '../model/docs'
import { docThumbnailSvg } from '../model/export'
import { inlineAssets } from '../model/images'
import { readProjectLink } from '../model/links'
import { copyFileLink } from '../model/navigation'
import { openMenu, type MenuEntry } from './menuStore'
import { preferenceItems } from './menuActions'
import { Icon } from './Icon'
import { PhoneLibrary, editedTime } from '../phone/PhoneLibrary'
import { label } from '../phone/controls'
import { PhoneIcon } from '../phone/PhoneIcon'
import { PaperFooter } from './PaperFooter'

function editedAt(time: number) {
  const minutes = Math.floor((Date.now() - time) / 60000)
  if (minutes < 1) return uiText('Edited just now')
  if (minutes >= 525600) return uiText('Edited {0}', new Date(time).toLocaleDateString(uiLocale))
  const relative = new Intl.RelativeTimeFormat(uiLocale, { numeric: 'auto' })
  const when = minutes >= 1440 ? relative.format(-Math.floor(minutes / 1440), 'day')
    : minutes >= 60 ? relative.format(-Math.floor(minutes / 60), 'hour') : relative.format(-minutes, 'minute')
  return uiText('Edited {0}', when)
}

// A broken layer in one file must not take down the rest of the library.
class PhonePreview extends Component<{ doc: Doc; board: string }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  render() { return this.state.failed ? null : <StudyPreview {...this.props} /> }
}

function Thumb({ meta, phone }: { meta: DocMeta; phone: boolean }) {
  const box = useRef<HTMLDivElement>(null)
  const [loaded, setLoaded] = useState(0)
  const [visible, setVisible] = useState(false)
  const online = isServerOnline() // observes again, and so retries, when the connection returns
  useEffect(() => {
    if (!box.current) return
    let leave: (() => void) | undefined
    const observer = new IntersectionObserver((entries) => {
      leave?.()
      const inView = entries.at(-1)!.isIntersecting
      if (phone) setVisible(inView)
      leave = inView ? loadVisibleBody(meta.id, () => setLoaded((n) => n + 1)) : undefined
    })
    observer.observe(box.current)
    return () => {
      observer.disconnect()
      leave?.()
    }
  }, [meta.id, meta.updatedAt, online, phone])
  const preview = useMemo(() => {
    if (phone && !visible) return null
    try {
      const raw = readDocRaw(meta.id)
      if (!raw) return null
      const doc: Doc = JSON.parse(raw)
      // SVG estimates flex/grid geometry. Fit a single responsive artboard
      // using the same read-only layout as Templates, only while on screen.
      if (phone) {
        const page = doc.pages.find((p) => !p.divider && p.artboards.length)
        const board = page?.thumbnailId ?? (page?.artboards.length === 1 ? page.artboards[0] : undefined)
        const frame = board && doc.nodes[board]
        if (board && frame && frame.visible && frame.kind === 'frame' &&
          (frame.layout || frame.grid || frame.heightAuto) && isValidDesignTree(doc)) {
          return { doc: expandInstances(doc), board }
        }
      }
      return { svg: docThumbnailSvg(doc) }
    } catch {
      return null
    }
  }, [meta.id, meta.updatedAt, loaded, phone, visible])
  const svg = preview?.svg
  // 图片形式的 SVG 不能再去加载别的地址，图片库里的图先缩小内嵌。
  const [pictured, setPictured] = useState<{ svg: string; full: string }>()
  useEffect(() => {
    if (!svg?.includes('api/assets/')) return
    let live = true
    void inlineAssets(svg, 480).then((full) => { if (live) setPictured({ svg, full }) })
    return () => { live = false }
  }, [svg])
  const shown = pictured?.svg === svg ? pictured?.full : svg
  const src = shown && `data:image/svg+xml;charset=utf-8,${encodeURIComponent(shown)}`
  return <div className="fb-thumb" ref={box}>
    {preview?.board
      ? <PhonePreview key={meta.updatedAt} doc={preview.doc} board={preview.board} />
      : src && <img src={src} alt="" loading="lazy" draggable={false} />}
  </div>
}

function NameInput({ name, label, onDone }: { name: string; label: string; onDone: (value: string) => void }) {
  return (
    <input className="fb-edit" autoFocus aria-label={label} defaultValue={name}
      onFocus={(event) => event.currentTarget.select()}
      onBlur={(event) => onDone(event.currentTarget.value.trim())}
      onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(event) => {
        event.stopPropagation()
        if (event.key === 'Escape') event.currentTarget.value = ''
        if (event.key === 'Enter' || event.key === 'Escape') event.currentTarget.blur()
      }} />
  )
}

const templates = [
  ...STUDIES.map((s) => {
    const [name, description] = s.name.split(' · ')
    const title = description ? [name, uiText(description)].join(' · ') : name
    return { name: label(title, s.zh), build: () => htmlDocument(parseHtmlToDocNodes(studyHtml(s.id)), true), live: true }
  }),
  { name: uiText('Music player'), build: buildSampleDoc, live: false },
  { name: uiText('WeChat'), build: buildWechatDoc, live: false },
]

function Learn({ phone }: { phone: boolean }) {
  const examples = useMemo(() => templates.map(({ name, build, live }) => {
    const doc = build()
    const svg = live ? null : docThumbnailSvg(doc)
    return { name, doc, src: svg ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}` : undefined }
  }), [])
  return (
    <div className="fb-items grid">
      {examples.map(({ name, doc, src }) => (
        <button className="fb-item" key={name} onClick={() => createFile(name, doc)}>
          <span className="fb-name">{name}</span>
          {!phone && <span className="fb-time">{uiText("Create from template")}</span>}
          <div className="fb-thumb">{src ? <img src={src} alt="" /> : <StudyPreview doc={doc} />}</div>
        </button>
      ))}
    </div>
  )
}

type Section = 'Recents' | 'Files' | 'Archive' | 'Learn'
const scratchpad: DocMeta = { id: SCRATCHPAD, name: uiText('Scratchpad'), updatedAt: 0 }

export function FileBrowser({ phone = false }: { phone?: boolean }) {
  const visible = useEditor((s) => s.ui.fileBrowserVisible)
  const [section, setSection] = useState<Section>('Recents')
  const [folderId, setFolderId] = useState<string>()
  const [query, setQuery] = useState('')
  const viewKey = phone ? 'openpaper:phone-view-mode' : 'openpaper:view-mode'
  const [view, setView] = useState(() => localStorage.getItem(viewKey) === 'list' ? 'list' : 'grid')
  const [sortByName, setSortByName] = useState(false)
  const [selected, setSelected] = useState<string>()
  const [renaming, setRenaming] = useState<string>()
  const [folderEdit, setFolderEdit] = useState<string>()
  const [purging, setPurging] = useState<DocMeta>()
  const changeView = (next: string) => {
    setView(next)
    localStorage.setItem(viewKey, next)
  }
  const search = useRef<HTMLInputElement>(null)
  const confirm = useRef<HTMLDialogElement>(null)
  const content = useRef<HTMLElement>(null)
  // The library unmounts while a document is open. Keep both positions here.
  const phoneScroll = useRef(0)
  const searchScroll = useRef(0)
  const [searching, setSearching] = useState(false)
  const changeSearch = (active: boolean) => {
    if (active && section === 'Learn') navigate('Recents')
    searchScroll.current = 0
    setSearching(active)
  }
  const [opening, setOpening] = useState<string>()
  // WebKit synthesizes a mouse click after the original finger or pen press.
  const tappedFile = useRef<string | null>(null)
  const ui = useEditor((s) => s.ui.fileBrowserVisible ? s.ui : null)
  const folder = section === 'Files' ? folderId : undefined

  useEffect(() => {
    if (!visible) return
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector('dialog[open], [data-menu], .hotkeys-overlay')) return
      if (e.metaKey || e.ctrlKey) {
        if (e.key.toLowerCase() === 'f') {
          e.preventDefault()
          if (phone && !searching) {
            changeSearch(true)
            return
          }
          search.current?.focus()
          search.current?.select()
        } else if (e.key.toLowerCase() === 'n') {
          e.preventDefault()
          createFile(uiText("Untitled"), undefined, folder)
        }
      } else if (e.key === 'Escape') {
        setQuery('')
        setSelected(undefined)
        search.current?.blur()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [visible, folder, phone, searching, section])

  useEffect(() => {
    if (purging) confirm.current?.showModal()
  }, [purging])

  if (!ui) return null

  const text = (en: string, zh: string) => phone ? label(en, zh) : uiText(en)
  const folders = listFolders()
  const files = listDocs()
  const archive = section === 'Archive'
  const term = query.trim().toLowerCase()
  const target = readProjectLink(query)
  const open = (id: string) => {
    const pending = openFile(id, target?.docId === id ? target : undefined)
    if (phone && pending) {
      setOpening(id)
      void pending.finally(() => setOpening((current) => current === id ? undefined : current))
    }
  }
  const shown = target ? files.filter((d) => !archive && !d.trashed && d.id === target.docId) : files
    .filter((d) => !!d.trashed === archive && d.id !== SCRATCHPAD)
    .filter((d) => section !== 'Files' || folder === d.folderId)
    .filter((d) => !term || d.name.toLowerCase().includes(term))
    .sort((a, b) => sortByName ? a.name.localeCompare(b.name) : b.updatedAt - a.updatedAt)
  if (!phone && section === 'Recents' && scratchpad.name.toLowerCase().includes(term)) {
    shown.unshift(files.find((d) => d.id === SCRATCHPAD) ?? scratchpad)
  }
  if (phone && searching && term && !target && section === 'Recents') {
    const name = label('Scratchpad', '草稿板')
    if (name.toLowerCase().includes(term)) shown.unshift({ ...(files.find((d) => d.id === SCRATCHPAD) ?? scratchpad), name })
  }

  const navigate = (to: Section, id?: string) => {
    if (phone) {
      setSearching(false)
      phoneScroll.current = 0
    }
    setSection(to)
    setFolderId(id)
    setSelected(undefined)
    setQuery('')
    content.current?.scrollTo(0, 0)
  }

  const move = (id: string, target?: string) => {
    void moveFile(id, target)
    setSelected(undefined)
  }

  const fileMenu = (doc: DocMeta, x: number, y: number) => {
    setSelected(doc.id)
    const items: MenuEntry[] = archive ? [
      { type: 'item', label: text('Restore', '恢复'), onSelect: () => restoreFile(doc.id) },
      { type: 'item', label: text('Delete forever…', '永久删除…'), onSelect: () => setPurging(doc) },
    ] : [
      { type: 'item', label: text('Open', '打开'), onSelect: () => open(doc.id) },
      { type: 'item', label: text('Rename', '重命名'), disabled: doc.id === SCRATCHPAD, onSelect: () => setRenaming(doc.id) },
      { type: 'item', label: text('Duplicate', '创建副本'), onSelect: () => duplicateFile(doc.id) },
      { type: 'item', label: text('Copy link', '复制链接'), onSelect: () => {
        void copyFileLink(doc.id)
      } },
    ]
    if (!archive && doc.id !== SCRATCHPAD) {
      if (folders.length) {
        items.push({ type: 'separator' })
        if (doc.folderId) items.push({ type: 'item', label: text('Move to Files', '移至文件'), onSelect: () => move(doc.id) })
        for (const f of folders) {
          if (doc.folderId !== f.id) items.push({ type: 'item', label: uiText("Move to {0}", f.name), onSelect: () => move(doc.id, f.id) })
        }
      }
      items.push({ type: 'separator' }, { type: 'item', label: text('Move to Archive', '移至归档'), onSelect: () => deleteFile(doc.id) })
    }
    openMenu(x, y, items, doc.name)
  }

  function nav(to: Section, icon: string, id?: string, label: string = uiText(to)) {
    const active = section === to && folderId === id
    return (
      <button className="fb-nav" aria-current={active ? 'page' : undefined} onClick={() => navigate(to, id)}
        onContextMenu={(e) => {
          if (to !== 'Files') return
          openMenu(e.clientX, e.clientY, id ? [
            { type: 'item', label: uiText("Rename folder"), onSelect: () => setFolderEdit(id) },
            { type: 'item', label: uiText("Remove folder and keep files"), onSelect: () => {
              deleteFolder(id)
              if (folderId === id) navigate('Files')
              setUI({})
            } },
          ] : [{ type: 'item', label: uiText("New folder"), onSelect: () => setFolderEdit('new') }])
        }}
        onDragOver={(event) => {
          if (to === 'Files' && event.dataTransfer.types.includes('application/x-paper-file')) event.preventDefault()
        }}
        onDrop={(event) => {
          const file = event.dataTransfer.getData('application/x-paper-file')
          if (to === 'Files' && files.some((d) => d.id === file && !d.trashed && d.id !== SCRATCHPAD)) move(file, id)
        }}>
        <Icon name={icon} /><span>{label}</span>
      </button>
    )
  }

  const empty = term ? text('No matching files', '没有匹配的文件') :
    archive ? text('Archive is empty', '暂无归档') : text('No files yet', '暂无文件')
  const cards = section === 'Learn' ? <Learn phone={phone} /> : !shown.length ? (
    <div className="fb-empty">{empty}</div>
  ) : (
    <div className={`fb-items ${view}`}>
      {shown.map((doc, i) => (
        <article className="fb-item" key={doc.id} tabIndex={0} data-selected={selected === doc.id} aria-label={doc.name}
          draggable={!phone && !archive && doc.id !== SCRATCHPAD && !renaming}
          onDragStart={(e) => e.dataTransfer.setData('application/x-paper-file', doc.id)}
          onPointerDown={(event) => {
            tappedFile.current = event.pointerType === 'touch' || event.pointerType === 'pen' ? doc.id : null
          }}
          onPointerCancel={() => { tappedFile.current = null }}
          onClick={(event) => {
            const tapped = tappedFile.current === doc.id
            tappedFile.current = null
            setSelected(doc.id)
            if (phone && archive && !(event.target as Element).closest('button, input')) {
              fileMenu(doc, event.clientX, event.clientY)
              return
            }
            if (archive || renaming || (event.target as Element).closest('button, input')) return
            if (tapped || phone) open(doc.id)
          }}
          onDoubleClick={() => { if (!archive && !phone) open(doc.id) }}
          onContextMenu={(e) => fileMenu(doc, e.clientX, e.clientY)}
          onKeyDown={(e) => {
            if (e.target !== e.currentTarget) return
            if (e.key === 'Enter') {
              if (!archive) open(doc.id)
              else fileMenu(doc, e.currentTarget.offsetLeft, e.currentTarget.offsetTop)
            }
            if (e.key === 'F2' && !archive && doc.id !== SCRATCHPAD) setRenaming(doc.id)
            if (e.key.startsWith('Arrow')) {
              e.preventDefault()
              const items = e.currentTarget.parentElement!
              const cols = view === 'grid' ? getComputedStyle(items).gridTemplateColumns.split(' ').length : 1
              const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowDown' ? cols : -cols
              const next = shown[i + step]
              if (next) {
                setSelected(next.id)
                ;(items.children[i + step] as HTMLElement).focus()
              }
            }
          }}>
          {renaming === doc.id ? (
            <NameInput name={doc.name} label={text('File name', '文件名')} onDone={(value) => {
              if (value && value !== doc.name) renameFile(doc.id, value)
              setRenaming(undefined)
            }} />
          ) : (
            <span className="fb-name"><span>{doc.name}</span>{doc.id === SCRATCHPAD && <Icon name="scratchpad" size={14} />}</span>
          )}
          <span className="fb-time">{doc.id === SCRATCHPAD ? uiText("Your permanent draft") : phone ? editedTime(doc.updatedAt) : editedAt(doc.updatedAt)}</span>
          <Thumb meta={doc} phone={phone} />
          <button className="icon-button fb-more" aria-haspopup={phone ? 'menu' : undefined} aria-label={uiText("Options for {0}", doc.name)} onClick={(e) => {
            if (phone) e.stopPropagation()
            const r = e.currentTarget.getBoundingClientRect()
            fileMenu(doc, r.left, r.bottom + 2)
          }} onDoubleClick={(e) => e.stopPropagation()}>
            {phone ? <PhoneIcon name="more" size={21} /> : <Icon name="more" />}
          </button>
        </article>
      ))}
    </div>
  )
  const purgeDialog = (
    <dialog className={phone ? 'pd-purge' : 'news-card'} ref={confirm} onClose={() => setPurging(undefined)}>
      <section>
        <strong>{uiText("Delete “{0}” forever?", purging?.name)}</strong>
        <p>{text('This file cannot be recovered.', '这个文件将无法恢复。')}</p>
        <form method="dialog">
          <button className="ghost-button">{text('Cancel', '取消')}</button>
          <button className="ghost-button" onClick={() => { if (purging) purgeFile(purging.id) }}>{text('Delete forever', '永久删除')}</button>
        </form>
      </section>
    </dialog>
  )

  if (phone) {
    const matchingFolders = !folder && section === 'Files'
      ? folders.filter((f) => f.name.toLowerCase().includes(term)) : []
    const folderName = (id: string, name: string) =>
      <NameInput name={name} label={label('Folder name', '文件夹名称')} onDone={(value) => {
        if (value && id === 'new') navigate('Files', createFolder(value).id)
        else if (value) renameFolder(id, value)
        setFolderEdit(undefined)
      }} />
    return <>
      <PhoneLibrary section={section} folder={folder} navigate={navigate} query={query}
        searchInput={search} scroll={searching ? searchScroll : phoneScroll}
        searching={searching} setSearching={changeSearch} populated={shown.length > 0}
        onQuery={(value) => { searchScroll.current = 0; setQuery(value); setSelected(undefined) }}
        byName={sortByName} toggleSort={() => setSortByName(!sortByName)}
        list={view === 'list'} toggleList={() => changeView(view === 'list' ? 'grid' : 'list')}
        createFolder={() => { navigate('Files'); setFolderEdit('new') }}
        folders={!folder && <div className="pd-folders">
          {folderEdit === 'new' && folderName('new', '')}
          {matchingFolders.map((f) =>
            <div key={f.id} data-selected={selected === f.id}>
              {folderEdit === f.id ? folderName(f.id, f.name) : <>
                <button onClick={() => navigate('Files', f.id)}><PhoneIcon name="folder" size={21} /><span>{f.name}</span></button>
                <button aria-haspopup="menu" aria-label={uiText("Options for {0}", f.name)} onClick={(event) => {
                  setSelected(f.id)
                  const r = event.currentTarget.getBoundingClientRect()
                  openMenu(r.left, r.bottom, [
                    { type: 'item', label: label('Rename folder', '重命名文件夹'), onSelect: () => setFolderEdit(f.id) },
                    { type: 'item', label: label('Remove folder and keep files', '移除文件夹并保留文件'), onSelect: () => { deleteFolder(f.id); setUI({}) } },
                  ], f.name)
                }}><PhoneIcon name="more" size={20} /></button>
              </>}
            </div>,
          )}
        </div>}>
        {opening && <p role="status" className="pd-opening">{label('Opening file…', '正在打开文件…')}</p>}
        {section === 'Recents' && !shown.length && !searching
          ? <Learn phone />
          : (matchingFolders.length || folderEdit) && !shown.length ? null : cards}
      </PhoneLibrary>
      {purgeDialog}
    </>
  }
  return (
    <div className="file-browser">
      <aside className="fb-side">
        <button className="fb-brand" aria-haspopup="menu" onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect()
          openMenu(r.left, r.bottom, [
            { type: 'item', label: uiText("New file"), hotkey: '⌘N', onSelect: () => createFile(uiText("Untitled"), undefined, folder) },
            { type: 'item', label: uiText("New folder"), onSelect: () => setFolderEdit('new') },
            { type: 'separator' },
            { type: 'item', label: uiText("Import HTML / CSS…"), onSelect: () => toggleHtmlImportModal(true) },
            { type: 'item', label: uiText("Import JSON…"), onSelect: () => void importFileJson() },
            { type: 'item', label: uiText("Browse templates"), onSelect: () => navigate('Learn') },
            { type: 'separator' },
            { type: 'item', label: uiText("Keyboard shortcuts"), hotkey: '?', onSelect: toggleHotkeys },
          ])
        }}>
          <span className="paper-avatar"><span className="doc-mark" /></span>
          PAC Design <Icon name="chevron-down" size={13} />
        </button>
        <label className="fb-search">
          <Icon name="search" size={15} />
          <input ref={search} placeholder={uiText("Search")} aria-label={uiText("Search files")} type="search" value={query}
            onChange={(e) => {
              if (section === 'Learn') navigate('Recents')
              setQuery(e.target.value)
              setSelected(undefined)
            }} />
          {!query && <span>⌘F</span>}
        </label>
        <nav className="fb-nav-list">
          {nav('Recents', 'clock')}
          {nav('Learn', 'learn')}
          <div className="fb-workspace"><Icon name="team" /> {uiText("Workspace")}</div>
          <div className="fb-files">
            {nav('Files', 'grid')}
            <button className="icon-button" aria-label={uiText("New folder")} data-tooltip={uiText("New folder")} onClick={() => setFolderEdit('new')}>
              <Icon name="plus" />
            </button>
          </div>
          {folders.map((f) => (
            <div key={f.id} className="fb-folder">
              {folderEdit === f.id ? <NameInput name={f.name} label={uiText("Folder name")} onDone={(value) => {
                if (value) renameFolder(f.id, value)
                setFolderEdit(undefined)
              }} /> : nav('Files', 'folder', f.id, f.name)}
            </div>
          ))}
          {folderEdit === 'new' && (
            <div className="fb-folder"><NameInput name="" label={uiText("New folder name")} onDone={(value) => {
              if (value) navigate('Files', createFolder(value).id)
              setFolderEdit(undefined)
            }} /></div>
          )}
          {nav('Archive', 'archive')}
          <button className="fb-nav" onClick={(event) => {
            const rect = event.currentTarget.getBoundingClientRect()
            openMenu(rect.left, rect.bottom, [
              { type: 'item', label: uiText("Dark theme"), checked: ui.theme === 'dark', onSelect: toggleTheme },
              { type: 'separator' }, ...preferenceItems(),
            ])
          }}><Icon name="settings" />{uiText("Settings")}</button>
        </nav>
        <PaperFooter />
      </aside>
      <main ref={content} className="fb-body" onClick={(e) => {
        if (!(e.target as HTMLElement).closest('.fb-item')) setSelected(undefined)
      }}>
        <header className="fb-head">
          {section === 'Learn' ? <><h1>{uiText("Learn")}</h1><button className="fb-primary" onClick={toggleHotkeys}>{uiText("Keyboard shortcuts")}</button></> : (
            <>
              <h1><button className="fb-sort" data-tooltip={uiText("Sort files")} onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect()
                openMenu(r.left, r.bottom + 4, [
                  { type: 'item', label: uiText("Last edited"), checked: !sortByName, onSelect: () => setSortByName(false) },
                  { type: 'item', label: uiText("File name"), checked: sortByName, onSelect: () => setSortByName(true) },
                ])
              }}><span>{folders.find((f) => f.id === folder)?.name ?? uiText(section)}</span><Icon name="chevron-down" /></button></h1>
              <div className="toggle-group fb-view">
                {['grid', 'list'].map((v) => (
                  <button key={v} aria-pressed={view === v} aria-label={v === 'grid' ? uiText("Grid view") : uiText("List view")} onClick={() => {
                    changeView(v)
                  }}><Icon name={v} /></button>
                ))}
              </div>
              {!archive && <button className="fb-primary" onClick={() => createFile(uiText("Untitled"), undefined, folder)}>
                <Icon name="plus" />{uiText("New file")}
              </button>}
            </>
          )}
        </header>
        {cards}
      </main>
      {purgeDialog}
    </div>
  )
}
