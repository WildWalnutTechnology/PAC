import { ui as uiText } from '../i18n'
import { useLayoutEffect, useRef } from 'react'
import type { MutableRefObject, ReactNode, RefObject } from 'react'
import { SCRATCHPAD, listFolders } from '../model/docs'
import { createFile, importFileJson, openFile, toggleHotkeys, toggleHtmlImportModal, toggleTheme, useEditor } from '../model/store'
import { PhoneIcon as Icon } from './PhoneIcon'
import { openMenu, type MenuEntry } from '../ui/menuStore'
import { preferenceItems } from '../ui/menuActions'
import { Circle, label, leaveLibrary } from './controls'
import icon from './design.webp'

const sections = [
  ['Recents', '最近', 'clock'],
  ['Files', '文件', 'folder'],
  ['Archive', '归档', 'archive'],
  ['Learn', '模板', 'learn'],
] as const
type Section = typeof sections[number][0]

export function editedTime(time: number) {
  const date = new Date(time)
  const start = new Date()
  start.setHours(0, 0, 0, 0)
  const language = document.documentElement.lang
  if (Date.now() - time < 60000) return label('Just now', '刚刚')
  if (time >= start.getTime()) return uiText("Today") + " " + date.toLocaleTimeString(language, { hour: '2-digit', minute: '2-digit' })
  start.setDate(start.getDate() - 1)
  if (time >= start.getTime()) return label('Yesterday', '昨天')
  start.setDate(start.getDate() - 5)
  return date.toLocaleDateString(language, time >= start.getTime() ? { weekday: 'short' } : { dateStyle: 'short' })
}

export function PhoneLibrary({ section, folder, navigate, query, onQuery, searching, setSearching, searchInput, populated, folders, children, byName, toggleSort, list, toggleList, createFolder, scroll }: {
  searchInput: RefObject<HTMLInputElement>
  scroll: MutableRefObject<number>
  section: Section
  folder?: string
  navigate: (tab: Section) => void
  query: string
  searching: boolean
  setSearching: (active: boolean) => void
  populated: boolean
  onQuery: (text: string) => void
  folders: ReactNode
  children: ReactNode
  byName: boolean
  toggleSort: () => void
  list: boolean
  toggleList: () => void
  createFolder: () => void
}) {
  const main = useRef<HTMLElement>(null)
  const resumeSearch = useRef(searching)
  useLayoutEffect(() => {
    // Opening a matching folder also exits search, without going through Back.
    if (!searching) resumeSearch.current = false
    if (main.current) main.current.scrollTop = scroll.current
  }, [scroll, section, folder, searching])
  const dark = useEditor((s) => s.ui.theme === 'dark')
  const recent = section === 'Recents'
  const enter = (tab: Section) => {
    navigate(tab)
    if (main.current) main.current.scrollTop = 0
  }
  const addFile = () => createFile(label('Untitled', '未命名'), undefined, folder)
  const name = listFolders().find((item) => item.id === folder)?.name
  const title = name ?? (recent ? 'PAC Design' :
    section === 'Files' ? label('All files', '全部文件') :
    section === 'Archive' ? label('Archive', '归档') : label('Templates', '模板'))
  const back = () => {
    if (searching) { setSearching(false); onQuery('') }
    else if (folder) enter('Files')
    else if (!recent) enter('Recents')
    else leaveLibrary()
  }
  const options = (anchor: HTMLElement) => {
    const r = anchor.getBoundingClientRect()
    const items: MenuEntry[] = [
      { type: 'item', label: label('New folder', '新建文件夹'), onSelect: () => { setSearching(false); createFolder() } },
      { type: 'item', label: label('Import HTML / CSS', '导入 HTML / CSS'), onSelect: () => toggleHtmlImportModal(true) },
      { type: 'item', label: label('Import JSON', '导入 JSON'), onSelect: () => void importFileJson() },
      { type: 'separator' },
      { type: 'item', label: label('Sort by name', '按名称排序'), checked: byName, phoneToggle: true, onSelect: toggleSort },
      { type: 'item', label: label('List view', '列表视图'), checked: list, phoneToggle: true, onSelect: toggleList },
      { type: 'item', label: label('Dark theme', '深色模式'), checked: dark, phoneToggle: true, onSelect: toggleTheme },
      { type: 'separator' },
      { type: 'item', label: label('Keyboard shortcuts', '键盘快捷键'), onSelect: toggleHotkeys },
      { type: 'separator', phoneGroup: ['Preferences', '偏好设置'] },
      ...preferenceItems().map((entry) => ({ ...entry, phoneToggle: true })),
    ]
    openMenu(r.left, r.bottom + 10, items, title)
  }
  return (
    <div className="pd-library">
      <header className="pd-head">
        <Circle icon="chevron-left" label={label('Back', '返回')} onClick={back} />
        {searching ? <div className="pd-search">
          <Icon name="search" size={20} />
          <input ref={searchInput} autoFocus={!resumeSearch.current} value={query} type="search"
            aria-label={label('Search files', '搜索文件')} placeholder={label('Search files', '搜索文件')}
            onChange={(e) => {
              if (main.current) main.current.scrollTop = 0
              onQuery(e.target.value)
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return
              if (e.key === 'Escape') back()
              if (e.key === 'Enter') e.currentTarget.blur()
            }} />
          {query && <button aria-label={label('Clear search', '清除搜索')} onClick={() => {
            if (main.current) main.current.scrollTop = 0
            onQuery('')
            searchInput.current?.focus()
          }}><Icon name="close" size={18} /></button>}
        </div> : <>
          <div className="pd-capsule pd-actions">
            <Circle icon="search" label={label('Search files', '搜索文件')} onClick={() => setSearching(true)} />
            <Circle icon="more" label={label('More actions', '更多操作')} aria-haspopup="menu" onClick={(e) => options(e.currentTarget)} />
          </div>
          <Circle icon="plus" data-confirm label={label('New file', '新建文件')} onClick={addFile} />
        </>}
      </header>
      <main key={section + (folder ?? '') + searching} ref={main} className="pd-library-list" onScroll={(e) => { scroll.current = e.currentTarget.scrollTop }}>
        {!searching && <h1>{title}</h1>}
        {recent && !searching && <>
          <button className="pd-scratch" onClick={() => openFile(SCRATCHPAD)}>
            <img src={icon} width={46} height={46} alt="" />
            <span>{label('Scratchpad', '草稿板')}</span>
            <svg className="pd-curve" viewBox="0 0 190 118" fill="none" aria-hidden="true">
              <path d="M-5 135C52 135 34 65 82 65S108 3 197-12" stroke="currentColor" strokeWidth="3" />
              <path d="M36 65h92" stroke="currentColor" strokeWidth="1.25" />
              <circle cx="36" cy="65" r="4" fill="currentColor" />
              <circle cx="128" cy="65" r="4" fill="currentColor" />
              <rect x="76" y="59" width="12" height="12" fill="var(--pd-card)" stroke="currentColor" strokeWidth="2" />
            </svg>
            <Icon name="chevron-right" size={19} />
          </button>
          <h2>{populated ? label('Recently opened', '最近打开') : label('Start from a template', '从模板开始')}</h2>
        </>}
        {section === 'Files' && folders}
        {children}
      </main>
      {!searching && <nav className="pd-capsule pd-tabs" aria-label={label('File library', '文件库')}>
        {sections.map(([key, zh, icon]) =>
          <button key={key} aria-current={section === key ? 'page' : undefined} onClick={() => enter(key)}>
            <Icon name={icon} size={24} />
            {label(key === 'Learn' ? 'Templates' : key, zh)}
          </button>,
        )}
      </nav>}
    </div>
  )
}
