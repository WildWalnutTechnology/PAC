import { ui as uiText } from './i18n'
import { useEffect, useLayoutEffect, useState } from 'react'
import { Canvas } from './canvas/Canvas'
import { editorHost } from './canvas/editorHost'
import { NodeHostContext } from './canvas/nodeHost'
import { activeDocumentId, COMPACT_PANELS, openFile, setUI, startPersistence, toggleFileBrowser, useEditor } from './model/store'
import { installPaperApi, projectName, startLinkSync } from './model/navigation'
import { CommandPalette } from './ui/CommandPalette'
import { ContextMenu } from './ui/ContextMenu'
import { FileBrowser } from './ui/FileBrowser'
import { HistoryDrawer } from './ui/HistoryDrawer'
import { HtmlImportModal } from './ui/HtmlImportModal'
import { DesignReview } from './ui/DesignReview'
import { SvgPanel } from './ui/SvgPanel'
import { Inspector } from './ui/Inspector'
import { HotkeysDialog, NudgeDialog } from './ui/Hotkeys'
import { LayersPanel } from './ui/LayersPanel'
import { McpPopover } from './ui/McpPopover'
import { PublicShare } from './ui/PublicShare'
import { VideoExport } from './ui/VideoExport'
import { ImageJobs, ImagePanel } from './ui/ImagePanel'
import { ShadersPopover } from './ui/ShadersPopover'
import { TabBar } from './ui/TabBar'
import { Icon } from './ui/Icon'
import { openProjectMenu, openZoomMenu } from './ui/menuActions'
import { ToolRail } from './ui/Toolbar'
import { Toast } from './ui/Toast'
import { Tooltip } from './ui/Tooltip'
import { label, useHostNavigation, usePhoneLayout } from './phone/controls'
import { hydrateFromServer } from './model/docs'
import { PhoneCanvas } from './phone/PhoneCanvas'
import './phone/phone.css'

/** Paper panelsCollapsed: floating mini bars at the top corners. */
function CollapsedBars() {
  const scale = useEditor((s) => s.camera.scale)
  return (
    <>
      <div className="collapsed-bar left">
        <button
          className="icon-button"
          data-tooltip={uiText("Menu")}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect()
            openProjectMenu(r.left, r.bottom + 4)
          }}
        >
          <Icon name="menu" size={14} />
        </button>
        <span className="doc-title">{projectName()}</span>
        <button
          className="icon-button"
          data-tooltip={uiText("Expand panels (⌘⇧\\)")}
          aria-label={uiText("Expand layers")}
          onClick={() => setUI({ leftPanelVisible: true, compactPanel: 'left' })}
        >
          <Icon name="chevron-right" size={12} />
        </button>
      </div>
      <div className="collapsed-bar right">
        <button
          className="icon-button"
          data-tooltip={uiText("Zoom options")}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect()
            openZoomMenu(r.left, r.bottom + 4)
          }}
        >
          <span style={{ fontSize: 12, fontWeight: 500, minWidth: 36, textAlign: 'center' }}>{Math.round(scale * 100)}%</span>
        </button>
        <button
          className="icon-button"
          data-tooltip={uiText("Expand panels (⌘⇧\\)")}
          aria-label={uiText("Expand inspector")}
          onClick={() => setUI({ leftPanelVisible: true, compactPanel: 'right' })}
        >
          <Icon name="chevron-left" size={12} />
        </button>
      </div>
    </>
  )
}

export default function App({ online }: { online: boolean }) {
  const phone = usePhoneLayout()
  const [offline, setOffline] = useState(!online)
  const [retrying, setRetrying] = useState(false)
  const retry = async () => {
    if (retrying) return
    setRetrying(true)
    try {
      if (await hydrateFromServer()) {
        setOffline(false)
        setUI({})
      }
    } catch {
      setOffline(true)
    } finally {
      setRetrying(false)
    }
  }
  const uiVisible = useEditor((s) => s.ui.uiVisible)
  const dashboard = useEditor((s) => s.ui.fileBrowserVisible)
  useHostNavigation(phone && (dashboard || uiVisible))
  const leftPanelVisible = useEditor((s) => s.ui.leftPanelVisible)
  const compactPanel = useEditor((s) => s.ui.compactPanel)
  const leftPanelWidth = useEditor((s) => s.ui.leftPanelWidth)
  const rightPanelWidth = useEditor((s) => s.ui.rightPanelWidth)
  const theme = useEditor((s) => s.ui.theme)
  const docName = useEditor(projectName)
  const pageId = useEditor((s) => s.ui.pageId)
  const pageName = useEditor((s) => s.doc.pages.find((p) => p.id === s.ui.pageId)?.name)
  const selection = useEditor((s) => s.ui.selection)
  const selectionSummary = useEditor((s) =>
    s.ui.selection
      .slice(0, 5)
      .map((id) => s.doc.nodes[id]?.name || id)
      .join(', '),
  )
  useEffect(() => {
    const compact = window.matchMedia(COMPACT_PANELS)
    const resetPanel = () => setUI({ compactPanel: null })
    compact.addEventListener('change', resetPanel)
    return () => compact.removeEventListener('change', resetPanel)
  }, [])
  useLayoutEffect(() => {
    if (!phone && !window.matchMedia('(any-pointer: coarse)').matches) return
    const dark = window.matchMedia('(prefers-color-scheme: dark)')
    const followSystem = () => {
      if (!localStorage.getItem('openpaper:theme')) setUI({ theme: dark.matches ? 'dark' : 'light' })
    }
    followSystem()
    dark.addEventListener('change', followSystem)
    return () => dark.removeEventListener('change', followSystem)
  }, [phone])
  // The PAC host resizes its iframe when the keyboard opens. Reveal the
  // focused control inside its panel after the new bounds have settled.
  useEffect(() => {
    const touch = window.matchMedia('(any-pointer: coarse)')
    let frame = 0
    const revealInput = () => {
      const field = document.activeElement
      if ((!phone && !touch.matches) || !field?.matches('input, textarea, select')) return
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        if (field === document.activeElement) field.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      })
    }
    window.addEventListener('resize', revealInput)
    window.visualViewport?.addEventListener('resize', revealInput)
    return () => {
      window.removeEventListener('resize', revealInput)
      window.visualViewport?.removeEventListener('resize', revealInput)
      cancelAnimationFrame(frame)
    }
  }, [phone])
  useEffect(() => {
    const stopPersistence = startPersistence()
    installPaperApi()
    const stopSync = startLinkSync(phone)
    return () => {
      stopSync()
      stopPersistence()
    }
  }, [phone])

  // Announce in-place navigation support to PAC host so switching designs avoids iframe reloads.
  useEffect(() => {
    if (window.parent === window) return
    const onMessage = (event: MessageEvent) => {
      if (event.source !== window.parent) return
      const data = event.data as { type?: unknown; target?: unknown } | null
      if (data?.type !== 'pac.app.navigate') return
      if (typeof data.target === 'string' && data.target) {
        openFile(data.target)
      } else if (data.target == null) toggleFileBrowser(true)
    }
    window.addEventListener('message', onMessage)
    const ready = () => window.parent.postMessage({ type: 'pac.app.ready', appId: 'pac.paper', navigate: true }, '*')
    const restore = (event: PageTransitionEvent) => { if (event.persisted) ready() }
    ready()
    if (phone) window.addEventListener('pageshow', restore)
    return () => {
      window.removeEventListener('message', onMessage)
      window.removeEventListener('pageshow', restore)
    }
  }, [phone])

  // Report live canvas context (active doc, page, selection) to PAC host window when embedded.
  useEffect(() => {
    if (window.parent === window) return
    const docId = activeDocumentId()
    const timer = window.setTimeout(() => {
      window.parent.postMessage(
        {
          type: 'pac.app.context',
          appId: 'pac.paper',
          target: dashboard ? undefined : docId,
          title: dashboard ? (phone ? 'PAC Design' : uiText('Dashboard')) : docName || undefined,
          page: dashboard ? undefined : pageName || pageId || undefined,
          ...(!dashboard && selection.length > 0
            ? {
                selection: {
                  kind: 'node',
                  ids: selection.slice(0, 20),
                  summary: selectionSummary || uiText('{0} selected', selection.length),
                },
              }
            : {}),
        },
        '*',
      )
    }, phone && dashboard ? 0 : 350)
    return () => window.clearTimeout(timer)
  }, [dashboard, docName, pageId, pageName, selection, selectionSummary, phone])

  return (
    <NodeHostContext.Provider value={editorHost}>
    <div
      className="app"
      data-theme={theme}
      data-design-phone={phone ? '' : undefined}
      data-ui={uiVisible ? undefined : 'hidden'}
      onKeyDownCapture={(event) => {
        if (event.nativeEvent.isComposing) event.stopPropagation()
      }}
      data-left={uiVisible && !leftPanelVisible ? 'collapsed' : undefined}
      data-panel={compactPanel ?? undefined}
      style={{ '--layers-width': `${leftPanelWidth}px`, '--inspector-width': `${rightPanelWidth}px` } as React.CSSProperties}
      onContextMenu={(event) => {
        const target = event.target as HTMLElement
        if (target.closest('input, textarea, [contenteditable="true"]')) return
        event.preventDefault()
      }}
    >
      <div className="workspace" aria-hidden={dashboard}>
        <Canvas phone={phone} />
      </div>
      {uiVisible && !phone && <TabBar />}
      {uiVisible && !dashboard && phone && <PhoneCanvas />}
      {uiVisible && !dashboard && !phone && (
        <>
          {leftPanelVisible && (
            <>
              <div className="compact-toggles">
                <button className="icon-button" aria-label={uiText("Layers panel")} aria-pressed={compactPanel === 'left'}
                  onClick={() => setUI({ compactPanel: compactPanel === 'left' ? null : 'left' })}>
                  <Icon name="layers" />
                </button>
                <button className="icon-button" aria-label={uiText("Properties panel")} aria-pressed={compactPanel === 'right'}
                  onClick={() => setUI({ compactPanel: compactPanel === 'right' ? null : 'right' })}>
                  <Icon name="panel" />
                </button>
              </div>
              {compactPanel && <button className="compact-dismiss" aria-label={uiText("Dismiss panel")} onClick={() => setUI({ compactPanel: null })} />}
              <LayersPanel />
            </>
          )}
          <ToolRail />
          {leftPanelVisible ? <Inspector /> : <CollapsedBars />}
        </>
      )}
      <HotkeysDialog />
      <NudgeDialog />
      <FileBrowser phone={phone} />
      {phone && offline && <div className="pd-offline" role="alert">
        {label('Cloud files unavailable', '云端文件暂不可用')}
        <button disabled={retrying} onClick={retry}>
          {retrying ? label('Retrying…', '重试中…') : label('Retry', '重试')}
        </button>
      </div>}
      <ShadersPopover phone={phone} />
      <ImagePanel phone={phone} />
      <ImageJobs />
      <HistoryDrawer phone={phone} />
      <CommandPalette />
      <HtmlImportModal phone={phone} />
      <SvgPanel phone={phone} />
      <DesignReview />
      <VideoExport />
      <McpPopover phone={phone} />
      <PublicShare phone={phone} />
      <ContextMenu />
      {!phone && <Tooltip />}
      <Toast />
    </div>
    </NodeHostContext.Provider>
  )
}
