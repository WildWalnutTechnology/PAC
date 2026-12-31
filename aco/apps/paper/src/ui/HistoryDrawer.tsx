import { ui as uiText, uiLocale } from '../i18n'
import { chinese, SheetHeading } from '../phone/controls'
import { useEffect, useMemo, useRef, useState } from 'react'
import { remoteGetHistoryDoc, remoteListHistory, type HistoryEntry } from '../model/remote'
import { activeDocumentId, createFile, restoreRevisionDoc, toggleHistoryDrawer, useEditor } from '../model/store'
import { currentDocName } from '../model/docs'
import { isValidDesignTree } from '../model/doc'
import { expandInstances } from '../../server/shared/instances.mjs'
import type { Doc } from '../model/types'
import { Icon } from './Icon'
import { StudyPreview } from './StudyPreview'

const close = () => toggleHistoryDrawer(false)

export function HistoryDrawer({ phone = false }: { phone?: boolean }) {
  const file = useEditor(s => s.ui.historyOpen && !s.ui.fileBrowserVisible ? activeDocumentId() : null)
  return file ? <Versions key={file} file={file} phone={phone} /> : null
}

function Versions({ file, phone }: { file: string; phone: boolean }) {
  const [entries, list] = useState<HistoryEntry[]>()
  const [selected, select] = useState<number>()
  const [loaded, show] = useState<{ rev: number; doc: Doc }>()
  const [failed, fail] = useState(false)
  const [attempt, retry] = useState(0)
  const modal = useRef<HTMLDivElement>(null)
  const zh = phone && chinese()
  const title = zh ? '历史版本' : uiText("Version history")

  useEffect(() => { modal.current?.focus() }, [])
  useEffect(() => {
    let current = true
    fail(false)
    if (selected === undefined) {
      void remoteListHistory(file, 40)
        .then(items => { if (current) list(items) })
        .catch(() => { if (current) fail(true) })
    } else {
      void remoteGetHistoryDoc(file, selected)
        .then(result => {
          if (!current) return
          if (result.rev !== selected || !isValidDesignTree(result.doc)) throw new Error(uiText("Invalid revision"))
          show(result)
        })
        .catch(() => { if (current) fail(true) })
    }
    return () => { current = false }
  }, [selected, file, attempt])

  // The restore action and the preview always refer to the same response.
  const version = loaded?.rev === selected ? loaded : undefined
  const error = <div className="layer-empty" role="alert">
    {zh ? '读取版本失败' : uiText("Could not load history")}
    <button className="ghost-button" onClick={() => retry(n => n + 1)}>{zh ? '重试' : uiText("Retry")}</button>
  </div>

  return (
    <div className="hotkeys-overlay" onClick={close}>
      <div ref={modal} tabIndex={-1} className={phone ? 'pd-sheet pd-operation' : 'history-modal'}
        role="dialog" aria-modal aria-label={title} onClick={e => e.stopPropagation()}
        onKeyDown={e => { e.stopPropagation(); if (e.key === 'Escape') close() }}>
        {phone ? <SheetHeading title={title} close={close} /> : <header className="hotkeys-head">
          <span>{uiText("Version History")}</span>
          <button className="hotkeys-close" onClick={close} aria-label={uiText("Close")}><Icon name="close" size={14} /></button>
        </header>}
        <div className="history-body">
          <div className="history-list">
            {!entries && (failed ? error : <div className="layer-empty">{zh ? '正在载入历史版本…' : uiText("Loading revisions…")}</div>)}
            {entries?.length === 0 && (
              <div className="layer-empty">{zh ? '暂无历史版本。连接 PAC Design 服务后，系统会自动保存版本。' : uiText("No saved server revisions yet. Versions are saved automatically when connected.")}</div>
            )}
            {entries?.map((item, idx) => (
              <button key={item.rev} className={`history-item${selected === item.rev ? ' is-active' : ''}`}
                aria-pressed={selected === item.rev}
                onClick={() => { if (item.rev !== selected) { show(undefined); select(item.rev) } }}>
                <span className="history-rev">
                  {uiText("Revision #{0}", item.rev)}
                  {idx === 0 && <span className="file-badge inline">{zh ? '最新' : uiText("Latest")}</span>}
                </span>
                <span className="history-time">
                  {new Date(item.savedAt).toLocaleString(uiLocale, {
                    month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit',
                  })}
                </span>
              </button>
            ))}
          </div>
          <div className="history-preview">
            {selected === undefined ? <div className="layer-empty">{zh ? '选择一个版本进行预览或恢复' : uiText("Select a revision to inspect or restore it.")}</div>
              : failed ? error : version ? <Revision key={version.rev} {...version} file={file} zh={zh} />
              : <div className="layer-empty" role="status">{zh ? '正在读取…' : uiText("Loading revision…")}</div>}
          </div>
        </div>
      </div>
    </div>
  )
}

function Revision({ file, rev, doc, zh }: { file: string; rev: number; doc: Doc; zh: boolean }) {
  const boards = doc.pages.flatMap(page => page.artboards.map(id => ({ page: page.name, id })))
    .filter(b => doc.nodes[b.id]?.visible !== false)
  const [board, choose] = useState(boards[0]?.id)
  const expanded = useMemo(() => expandInstances(doc), [doc])
  return (
    <>
      <h4>{uiText("Revision #{0}", rev)}</h4>
      <p className="multi-note">
        {uiText('Pages: {0} · Artboards: {1} · Layers: {2}', doc.pages.length, boards.length, Object.keys(doc.nodes).length)}
      </p>
      {boards.length > 1 && <select aria-label={zh ? '预览画板' : uiText("Revision artboard")} value={board} onChange={e => choose(e.target.value)}>
        {boards.map(b => <option key={b.id} value={b.id}>{b.page} · {doc.nodes[b.id].name}</option>)}
      </select>}
      {board && <div className="history-art"><StudyPreview doc={expanded} board={board} /></div>}
      <div className="history-pages">
        {doc.pages.map(pg => (
          <div key={pg.id} className="history-page-row">
            <span>{pg.name}</span>
            <span>{uiText('Artboards: {0}', pg.artboards.length)}</span>
          </div>
        ))}
      </div>
      <button className="ghost-button" onClick={() => {
        if (file !== activeDocumentId()) return
        close()
        createFile(`${currentDocName()} · ${uiText("Revision #{0}", rev)}`, structuredClone(doc))
      }}>{zh ? '打开为副本' : uiText("Open as copy")}</button>
      <button className="ghost-button accent" onClick={() => { if (file === activeDocumentId()) restoreRevisionDoc(doc) }}>
        {uiText("Restore Revision #{0}", rev)}
      </button>
    </>
  )
}
