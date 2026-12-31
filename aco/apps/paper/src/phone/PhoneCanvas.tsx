import { useEffect, useState } from 'react'
import type { MouseEvent } from 'react'
import type { NodeKind, Tool } from '../model/types'
import {
  activeDocumentId, canRedo, canUndo, chooseImage, clearSelection, deleteSelection, duplicateSelection, finishPen, importFileJson, openSvgPanel, openDesignReview, openVideoExport, redo,
  renameFile, setPen, setTool, setUI, toggleFileBrowser, toggleGuides, toggleHistoryDrawer, toggleHtmlImportModal,
  toggleMcpPopover, togglePixelGrid, togglePixelSnap, toggleImagePanel, toggleShadersPopover, undo, useEditor,
} from '../model/store'
import { SCRATCHPAD } from '../model/docs'
import { downloadDocumentJson } from '../model/export'
import { copySelectionLink, projectName } from '../model/navigation'
import { PhoneIcon as Icon } from './PhoneIcon'
import { Inspector } from '../ui/Inspector'
import { LayersPanel } from '../ui/LayersPanel'
import { openCanvasMenu, openNodeMenu, openProjectMenu, openZoomMenu } from '../ui/menuActions'
import { openMenu } from '../ui/menuStore'
import { openPublicShare } from '../ui/PublicShare'
import { Circle, label, Overlay, SheetHeading } from './controls'

const shapes: [Tool, string, string, string][] = [
  ['frame', 'frame', 'Frame', '画板'],
  ['text', 'text', 'Text', '文本'],
  ['pen', 'pen', 'Pen', '钢笔'],
  ['rect', 'square', 'Rectangle', '矩形'],
  ['ellipse', 'circle', 'Ellipse', '椭圆'],
  ['line', 'line', 'Line', '线条'],
]
const kinds: Record<NodeKind, string[]> = {
  frame: ['frame', 'Frame', '画板'], text: ['text', 'Text', '文字'], image: ['image', 'Image', '图片'],
  vector: ['pen', 'Vector', '矢量'], rect: ['square', 'Rectangle', '矩形'], ellipse: ['circle', 'Ellipse', '椭圆'],
  instance: ['instance', 'Instance', '实例'],
}
function nodeLabel(kind: NodeKind) {
  return label(kinds[kind][1], kinds[kind][2])
}

function InsertSheet({ close, current }: { close: () => void; current: Tool }) {
  const choose = (tool: Tool) => {
    setTool(tool)
    // Let the first drag draw a frame. Presets remain available in the inspector.
    setUI({ compactPanel: null })
    close()
  }
  return <Overlay close={close}>
    <section className="pd-sheet pd-insert" role="dialog" aria-modal aria-label={label('Add', '添加')}>
      <SheetHeading title={label('Add', '添加')} close={close} />
      <div className="pd-scroll">
        <div className="pd-tools">
          {shapes.map(([tool, icon, en, zh]) =>
            <button key={tool} data-tool={tool} aria-pressed={tool === current} onClick={() => choose(tool)}>
              <Icon name={icon} size={34} />{label(en, zh)}
            </button>,
          )}
        </div>
        <div className="pd-insert-rows">
          <button onClick={() => { close(); toggleImagePanel('new') }}>
            <Icon name="wand" size={21} />{label('Create image', '生成图片')}<Icon name="chevron-right" />
          </button>
          <button onClick={() => { close(); chooseImage() }}>
            <Icon name="image" size={21} />{label('Insert image', '插入图片')}<Icon name="chevron-right" />
          </button>
          <button onClick={() => { close(); openSvgPanel() }}>
            <Icon name="code" size={21} />{label('Generate SVG with AI', 'AI 生成 SVG')}<Icon name="chevron-right" />
          </button>
        </div>
      </div>
    </section>
  </Overlay>
}

function ProjectMenu({ close }: { close: () => void }) {
  const ui = useEditor((s) => s.ui)
  const menu = [
    ['grid', label('Grid', '网格'), togglePixelGrid, ui.pixelGrid],
    ['magnet', label('Snap', '吸附'), togglePixelSnap, ui.pixelSnap],
    ['ruler', label('Guides', '辅助线'), toggleGuides, ui.guidesEnabled],
    ['palette', label('Theme and variables', '主题与变量'), () => setUI({ panelTab: 'theme', compactPanel: 'left' })],
    ['assets', label('Assets', '资源'), () => setUI({ panelTab: 'components', compactPanel: 'left' })],
    ['code', label('Import HTML', '导入 HTML'), () => toggleHtmlImportModal(true)],
    ['doc', label('Import or export JSON', '导入或导出 JSON'), (event: MouseEvent) => openMenu(event.clientX, event.clientY, [
      { type: 'item', label: label('Import JSON', '导入 JSON'), onSelect: () => void importFileJson() },
      { type: 'item', label: label('Export JSON', '导出 JSON'), onSelect: downloadDocumentJson },
    ])],
    ['history', label('Version history', '历史版本'), () => toggleHistoryDrawer(true)],
    ['mcp', label('Configure MCP', '配置 MCP'), () => toggleMcpPopover(true)],
    ['link', ui.selection.length === 1 ? label('Copy layer link', '复制图层链接') : label('Copy page link', '复制页面链接'), () => void copySelectionLink()],
    ['share', label('Share to web', '全网可看'), openPublicShare],
  ] as const
  const heading = label('Project', '项目')
  return <Overlay close={close}>
    <section className="pd-sheet pd-project" role="dialog" aria-modal aria-label={heading}>
      <SheetHeading title={heading} close={close} />
      <div className="pd-scroll">
        {[menu.slice(0, 3), menu.slice(3, 5), menu.slice(5, 9), menu.slice(9)].map((group) =>
          <div key={group[0][0]} className="pd-project-menu">
            {group.map(([icon, title, action, checked]) =>
              <button key={icon} aria-pressed={checked}
                onClick={(event) => { if (checked === undefined) close(); action(event) }}>
                <Icon name={icon} size={21} />
                <span>{title}</span>
                {checked && <Icon name="check" size={19} />}
                {checked === undefined && <Icon name="chevron-right" size={17} />}
              </button>,
            )}
          </div>,
        )}
      </div>
    </section>
  </Overlay>
}

function RailAction({ icon, name, text, ...props }: {
  icon: string
  name: string
  text?: string
} & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type="button" aria-label={name} {...props}>
    <Icon name={icon} size={22} />
    <span>{text ?? name}</span>
  </button>
}

export function PhoneCanvas() {
  const docName = useEditor(projectName)
  const page = useEditor((s) => s.doc.pages.find((p) => p.id === s.ui.pageId))
  const file = useEditor(activeDocumentId)
  const name = file === SCRATCHPAD ? label('Scratchpad', '草稿板') : docName
  const scale = useEditor((s) => s.camera.scale)
  const canGoBack = useEditor(canUndo)
  const canGoForward = useEditor(canRedo)
  const panel = useEditor((s) => s.ui.compactPanel)
  const tool = useEditor((s) => s.ui.spaceDown ? 'hand' : s.ui.tool)
  const pen = useEditor((s) => s.ui.pen)
  const spacing = useEditor(s => s.ui.touchSpacing)
  useEffect(() => () => setUI({ touchSpacing: undefined }), [])
  const editing = useEditor((s) => s.ui.editingId)
  const ids = useEditor((s) => s.ui.selection)
  const node = useEditor((s) => ids.length === 1 ? s.doc.nodes[ids[0]] : null)
  const shape = shapes.find(([key]) => key === tool && key !== 'pen')
  const [popup, setPopup] = useState<'project' | 'insert' | null>(null)
  const [renaming, setRenaming] = useState(false)
  const close = () => setPopup(null)
  const dismissPanel = () => setUI({ compactPanel: null, searchOpen: false })
  const inspect = () => setUI({ compactPanel: 'right', leftPanelVisible: true })
  const titleMenu = (event: MouseEvent) => {
    const rect = event.currentTarget.getBoundingClientRect()
    openMenu(rect.left, rect.bottom + 8, [
      {type: 'item', label: label('Zoom', '缩放'), onSelect: () => openZoomMenu(rect.left, rect.bottom)},
      {type: 'item', label: label('Rename file', '重命名文件'), disabled: file === SCRATCHPAD, onSelect: () => setRenaming(true)},
      {type: 'item', label: label('Export video', '导出视频'), onSelect: openVideoExport},
      {type: 'item', label: label('Responsive preview', '响应式预览'), onSelect: openDesignReview},
      {type: 'item', label: label('Scale artwork', '等比缩放'), onSelect: () => { setTool('scale'); if (ids.length) inspect() }},
      {type: 'item', label: label('Shaders', '着色器'), onSelect: () => toggleShadersPopover(true)},
      {type: 'item', label: label('Comment', '评论'), onSelect: () => setTool('comment')},
      {type: 'item', label: label('Canvas actions', '画布操作'), onSelect: () => openCanvasMenu(rect.left, rect.bottom)},
      {type: 'item', label: label('Project settings', '项目设置'), onSelect: () => openProjectMenu(rect.left, rect.bottom)},
    ], name)
  }
  const back = () => {
    if (spacing) { setUI({ touchSpacing: undefined }); return }
    if (panel) { dismissPanel(); return }
    if (pen) { setTool('select'); return }
    if (ids.length) { clearSelection(); return }
    toggleFileBrowser(true)
  }
  return <>
    <header className="pd-head pd-canvas-head">
      <Circle icon="chevron-left" label={label('Back', '返回')} onClick={back} />
      {renaming ? <input autoFocus defaultValue={name} className="pd-title" aria-label={label('File name', '文件名')}
        onFocus={(event) => event.currentTarget.select()}
        onBlur={(event) => {
          const value = event.currentTarget.value.trim()
          if (value && value !== name) renameFile(file, value)
          setRenaming(false)
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return
          if (event.key === 'Escape') event.currentTarget.value = name
          if (event.key === 'Enter' || event.key === 'Escape') event.currentTarget.blur()
        }} /> :
        <button className="pd-title" aria-haspopup="menu" onClick={titleMenu}>
          <strong>{name}</strong><small>{page?.name} · {Math.round(scale * 100)}%</small>
        </button>}
      <div className="pd-capsule pd-actions">
        <Circle icon="undo" disabled={!canGoBack} label={label('Undo', '撤销')} onClick={undo} />
        <Circle icon="redo" disabled={!canGoForward} label={label('Redo', '重做')} onClick={redo} />
        <Circle icon="more" label={label('More actions', '更多操作')} aria-haspopup="dialog" onClick={() => setPopup('project')} />
      </div>
    </header>
    {spacing && <nav className="pd-capsule pd-rail pd-space" aria-label={label('Adjust spacing', '调整间距')}>
      {(['single', 'opposite', 'all'] as const).map((mode, i) =>
        <button key={mode} aria-pressed={mode === spacing} onClick={() => setUI({ touchSpacing: mode })}>
          {label(['One edge', 'Opposite', 'All edges'][i], ['单边', '对边', '四边'][i])}
        </button>)}
      <button data-confirm onClick={() => setUI({ touchSpacing: undefined })}>{label('Done', '完成')}</button>
    </nav>}
    {!spacing && !editing && !panel && !popup && <>
      {!page?.artboards.length && !ids.length && !pen && tool === 'select' && (
        <p className="pd-hint">{label('Tap Add to place a frame, text or shape', '轻点“添加”放置画板、文字或图形')}</p>
      )}
      <nav className="pd-capsule pd-rail" aria-label={label('Tools', '工具')}>
        {pen ? <>
          <RailAction icon="close" name={label('Cancel path', '取消路径')} onClick={() => setTool('select')} />
          <RailAction icon="undo" name={label('Remove last point', '移除上一个点')} text={label('Undo', '退一点')}
            onClick={() => setPen(pen.points.length === 1 ? null : { ...pen, points: pen.points.slice(0, -1) })} />
          <RailAction icon="check" name={label('Finish path', '完成路径')} disabled={pen.points.length < 2}
            onClick={() => { finishPen(true); setTool('select') }} />
        </> : ids.length > 0 && tool === 'select' ? <>
          <RailAction icon={node ? kinds[node.kind][0] : 'layers'} aria-haspopup="menu"
            name={node ? `${nodeLabel(node.kind)} · ${node.name}` : label(`${ids.length} layers`, `${ids.length} 个图层`)}
            text={label('Actions', '操作')} onClick={(event) => {
              const r = event.currentTarget.getBoundingClientRect()
              openNodeMenu(r.left, r.bottom, ids[0])
            }} />
          <RailAction icon="text-settings" name={label('Inspector', '检查器')} text={label('Inspect', '属性')} onClick={inspect} />
          <RailAction icon="copy" name={label('Duplicate', '创建副本')} text={label('Clone', '副本')} onClick={() => duplicateSelection()} />
          <RailAction icon="delete" name={label('Delete', '删除')} onClick={deleteSelection} />
          <RailAction icon="check" name={label('Done', '完成')} onClick={clearSelection} />
        </> : <>
          <RailAction data-tool="select" icon="cursor" name={label('Move', '选择')} aria-pressed={tool === 'select'} onClick={() => setTool('select')} />
          <RailAction data-tool="hand" icon="hand" name={label('Pan', '平移')} aria-pressed={tool === 'hand'} onClick={() => setTool('hand')} />
          <RailAction icon={shape?.[1] ?? (tool === 'comment' ? 'comment' : 'plus')} name={label('Add', '添加')}
            text={shape ? label(shape[2], shape[3]) : tool === 'comment' ? label('Note', '评论') : undefined}
            aria-pressed={!['select', 'hand', 'pen'].includes(tool)} onClick={() => setPopup('insert')} />
          <RailAction data-tool="pen" icon="pen" name={label('Pen', '钢笔')} aria-pressed={tool === 'pen'} onClick={() => setTool('pen')} />
          <RailAction icon="layers" name={label('Layers', '图层')} onClick={() => setUI({ panelTab: 'design', compactPanel: 'left', leftPanelVisible: true })} />
          <RailAction icon="text-settings" name={label('Inspector', '检查器')} text={label('Inspect', '属性')} onClick={inspect} />
        </>}
      </nav>
    </>}
    {panel && <Overlay close={dismissPanel} dim={panel === 'left'}>
      {panel === 'left' ? <LayersPanel phone /> : <Inspector phone />}
    </Overlay>}
    {popup === 'insert' && <InsertSheet close={close} current={tool} />}
    {popup === 'project' && <ProjectMenu close={close} />}
  </>
}
