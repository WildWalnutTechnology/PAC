import { ui as uiText } from '../i18n'
import { canRedo, canUndo, chooseImage, finishPen, openSvgPanel, redo, setPen, setTool, toggleImagePanel, toggleShadersPopover, undo, useEditor } from '../model/store'
import { label } from '../phone/controls'
import type { Tool } from '../model/types'
import { Icon } from './Icon'
import { openCanvasMenu, openNodeMenu, openZoomMenu } from './menuActions'
import { openMenu, type MenuEntry } from './menuStore'

const shapes = {
  rect: [uiText("Rectangle"), 'R', 'square'],
  ellipse: [uiText("Ellipse"), 'O', 'circle'],
  line: [uiText("Line"), 'L', 'line'],
} as const

function moveMenu(anchor: HTMLElement) {
  const rect = anchor.getBoundingClientRect()
  openMenu(rect.right + 4, rect.top, [
    { type: 'item', label: uiText("Move"), zh: '选择', hotkey: 'V', onSelect: () => setTool('select') },
    { type: 'item', label: uiText("Scale"), zh: '等比缩放', hotkey: 'K', onSelect: () => setTool('scale') },
  ])
}

function shapeMenu(anchor: HTMLElement, includeTools = false) {
  const rect = anchor.getBoundingClientRect()
  const items: MenuEntry[] = (Object.keys(shapes) as (keyof typeof shapes)[]).map((key) => ({
    type: 'item',
    label: shapes[key][0],
    hotkey: shapes[key][1],
    onSelect: () => setTool(key),
  }))
  if (includeTools) {
    items.push(
      { type: 'item', label: uiText("Frame"), onSelect: () => setTool('frame') },
      { type: 'item', label: uiText("Pen"), onSelect: () => setTool('pen') },
      { type: 'item', label: uiText("Comment"), onSelect: () => setTool('comment') },
      { type: 'item', label: uiText("Pan"), onSelect: () => setTool('hand') },
      { type: 'separator' },
      { type: 'item', label: uiText("Shaders"), onSelect: () => toggleShadersPopover(true) },
      { type: 'item', label: uiText("Create image"), onSelect: () => toggleImagePanel('new') },
      { type: 'item', label: uiText("Upload image"), onSelect: () => chooseImage() },
      { type: 'item', label: uiText("Generate SVG with AI"), zh: 'AI 生成 SVG', onSelect: () => openSvgPanel() },
    )
  }
  openMenu(includeTools ? rect.left : rect.right + 4, rect.top, items)
}

// A finger has no secondary click or command keys. These buttons run the same
// actions as the canvas and layer menus, including the current multi-selection.
function TouchActions() {
  const selected = useEditor((s) => s.ui.selection[0])
  const undoable = useEditor(canUndo)
  const redoable = useEditor(canRedo)
  return (
    <div className="touch-edit-actions">
      <span className="rail-sep" />
      <button className="tool-btn" disabled={!undoable} aria-label={uiText("Undo")} onClick={undo}>
        <Icon name="undo" size={20} />
      </button>
      <button className="tool-btn" disabled={!redoable} aria-label={uiText("Redo")} onClick={redo}>
        <Icon name="redo" size={20} />
      </button>
      <button className="tool-btn" aria-label={selected ? uiText("Selection actions") : uiText("Canvas actions")}
        aria-haspopup="menu" onClick={(event) => {
          const { right, top } = event.currentTarget.getBoundingClientRect()
          if (selected) openNodeMenu(right + 4, top, selected)
          else openCanvasMenu(right + 4, top)
        }}>
        <Icon name="more" size={22} />
      </button>
      <button className="tool-btn" aria-label={uiText("Zoom")} aria-haspopup="menu" onClick={(event) => {
        const { right, top } = event.currentTarget.getBoundingClientRect()
        openZoomMenu(right + 4, top)
      }}>
        <Icon name="fit" size={18} />
      </button>
    </div>
  )
}

// A pen path can be open. Finish without needing Enter, or remove its last point.
function TouchPenActions() {
  const draft = useEditor((s) => s.ui.pen)
  if (!draft) return null
  return (
    <div className="touch-pen-actions">
      <button className="tool-btn" aria-label={uiText("Cancel path")} onClick={() => setTool('select')}>
        <Icon name="close" size={18} />
      </button>
      <button className="tool-btn" aria-label={uiText("Remove last point")}
        onClick={() => setPen(draft.points.length === 1 ? null : { ...draft, points: draft.points.slice(0, -1) })}>
        <Icon name="undo" size={18} />
      </button>
      <button className="tool-btn" aria-label={uiText("Finish path")} disabled={draft.points.length < 2}
        onClick={() => { finishPen(true); setTool('select') }}>
        <Icon name="check" size={18} />
      </button>
    </div>
  )
}

export function ToolRail() {
  const tool = useEditor((s) => s.ui.tool)
  const panning = useEditor((s) => s.ui.spaceDown)
  const shadersOpen = useEditor((s) => s.ui.shadersOpen)
  const imagePanel = useEditor((s) => s.ui.imagePanel)
  const shape = tool === 'ellipse' || tool === 'line' ? tool : 'rect'
  const [shapeName, shortcut, shapeIcon] = shapes[shape]
  const active = panning ? 'hand' : tool
  const insertActive = ['frame', 'pen', 'comment', 'hand'].includes(active)
  const draw = (key: Tool, name: string, icon: string, size: number, hotkey: string) => (
    <button
      className="tool-btn"
      data-tool={key}
      aria-label={name}
      aria-pressed={active === key && !shadersOpen}
      data-tooltip={`${name} (${hotkey})`}
      data-tooltip-side="right"
      onClick={() => setTool(key)}
    >
      <Icon name={icon} size={size} />
    </button>
  )
  return (
    <nav className="tool-rail" aria-label={uiText("Tools")}>
      <div className="shape-group move-group" onContextMenu={(event) => {
        event.preventDefault()
        moveMenu(event.currentTarget)
      }}>
        {tool === 'scale' ? draw('scale', uiText("Scale"), 'fit', 19, 'K') : draw('select', uiText("Move"), 'cursor', 24, 'V')}
        <button className="shape-more" aria-label={uiText("More move tools")} aria-haspopup="menu"
          onClick={(event) => moveMenu(event.currentTarget.parentElement!)}>
          <Icon name="chevron-down" size={9} />
        </button>
      </div>
      {draw('hand', uiText("Pan"), 'hand', 24, 'Space')}
      <span className="rail-sep" />
      {draw('frame', uiText("Frame"), 'frame', 24, 'F')}
      <div className="shape-group" onContextMenu={(event) => {
        event.preventDefault()
        shapeMenu(event.currentTarget)
      }}>
        {draw(shape, shapeName, shapeIcon, 16, shortcut)}
        <button className="shape-more" aria-label={uiText("More shapes")} aria-haspopup="menu"
          onClick={(event) => shapeMenu(event.currentTarget.parentElement!)}>
          <Icon name="chevron-down" size={9} />
        </button>
      </div>
      <button className="tool-btn touch-insert" aria-label={uiText("More shapes")} aria-haspopup="menu"
        aria-pressed={insertActive}
        onClick={(event) => shapeMenu(event.currentTarget, true)}>
        <Icon name={insertActive ? active : 'plus'} size={20} />
      </button>
      {draw('pen', uiText("Pen"), 'pen', 24, 'P')}
      {draw('text', uiText("Text"), 'text', 20, 'T')}
      {draw('comment', uiText("Comment"), 'comment', 17, 'C')}
      <TouchActions />
      <TouchPenActions />
      <span className="rail-sep" />
      <button className="tool-btn" data-tool="shader" aria-label={uiText("Shaders")} aria-pressed={shadersOpen} data-tooltip={uiText("Shaders (S)")}
        data-tooltip-side="right" onClick={() => toggleShadersPopover()}>
        <Icon name="shader" size={16} />
      </button>
      <button className="tool-btn" data-tool="image" aria-label={uiText("Create image")} aria-pressed={!!imagePanel} data-tooltip={uiText("Create image (⇧⌘I)")}
        data-tooltip-side="right" onClick={() => toggleImagePanel()}>
        <Icon name="image" size={20} />
      </button>
      <button className="tool-btn" data-tool="svg" aria-label={label('Generate SVG with AI', 'AI 生成 SVG')} data-tooltip={label('Generate SVG with AI (⇧⌘J)', 'AI 生成 SVG (⇧⌘J)')}
        data-tooltip-side="right" onClick={() => openSvgPanel()}>
        <Icon name="wand" size={20} />
      </button>
    </nav>
  )
}
