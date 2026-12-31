import { ui as uiText } from '../i18n'
import { useEffect, useMemo, useRef, useState } from 'react'
import { ARTBOARD_PRESETS } from '../model/types'
import { SHADER_PRESETS } from '../model/fills'
import {
  addArtboard,
  applyShaderPreset,
  convertToVector,
  createComponent,
  createFile,
  detachInstance,
  eyeDropPick,
  flipSelection,
  focusNode,
  importFileJson,
  openSvgPanel,
  openDesignReview,
  openVideoExport,
  setTool,
  switchPage,
  setSelectionFlex,
  toggleCommandPalette,
  toggleFileBrowser,
  toggleHistoryDrawer,
  toggleHtmlImportModal,
  toggleMcpPopover,
  toggleImagePanel,
  toggleShadersPopover,
  toggleTheme,
  useEditor,
  zoomTo,
  zoomToFit,
  zoomToSelection,
} from '../model/store'
import {
  copySelectionAsCss,
  copySelectionAsHtml,
  copySelectionAsJsx,
  copySelectionAsPng,
  copySelectionAsReactCss,
  copySelectionAsSvg,
  copySelectionAsTailwind,
  downloadDocumentJson,
  downloadSelectionPdf,
  downloadSelectionPng,
  downloadSelectionSvg,
} from '../model/export'

interface CommandItem {
  id: string
  label: string
  alias?: string
  category: string
  hotkey?: string
  run: () => void
}

// Keep built-in English commands searchable without changing the displayed label.
function commandLabel(alias: string) {
  return { alias, label: uiText(alias) }
}

export function CommandPalette() {
  const open = useEditor((s) => s.ui.commandPaletteOpen)
  return open ? <CommandDialog /> : null
}

function CommandDialog() {
  const doc = useEditor((s) => s.doc)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const results = useRef<HTMLDivElement>(null)
  useEffect(() => {
    results.current?.querySelector('[data-active=true]')?.scrollIntoView({ block: 'nearest' })
  }, [active, query])

  const commands = useMemo<CommandItem[]>(() => {
    const list: CommandItem[] = [
      { id: 'tool-scale', category: uiText("Tools"), ...commandLabel("Scale artwork"), hotkey: 'K', run: () => setTool('scale') },
      { id: 'tool-select', category: uiText("Tools"), ...commandLabel("Move tool"), hotkey: 'V', run: () => setTool('select') },
      { id: 'review', category: uiText("Layout"), ...commandLabel("Responsive preview & design review"), run: openDesignReview },
      { id: 'auto-layout', category: uiText("Layout"), ...commandLabel("Auto layout · Wrap in flex"), hotkey: '⇧A', run: () => setSelectionFlex(true) },
      { id: 'remove-layout', category: uiText("Layout"), ...commandLabel("Remove auto layout"), hotkey: '⌥⇧A', run: () => setSelectionFlex(false) },
      { id: 'tool-frame', category: uiText("Tools"), ...commandLabel("Frame tool"), hotkey: 'F', run: () => setTool('frame') },
      { id: 'tool-rect', category: uiText("Tools"), ...commandLabel("Rectangle tool"), hotkey: 'R', run: () => setTool('rect') },
      { id: 'tool-ellipse', category: uiText("Tools"), ...commandLabel("Ellipse tool"), hotkey: 'O', run: () => setTool('ellipse') },
      { id: 'tool-line', category: uiText("Tools"), ...commandLabel("Line tool"), hotkey: 'L', run: () => setTool('line') },
      { id: 'tool-pen', category: uiText("Tools"), ...commandLabel("Pen tool"), hotkey: 'P', run: () => setTool('pen') },
      { id: 'tool-text', category: uiText("Tools"), ...commandLabel("Text tool"), hotkey: 'T', run: () => setTool('text') },
      { id: 'tool-comment', category: uiText("Tools"), ...commandLabel("Comment tool"), hotkey: 'C', run: () => setTool('comment') },
      { id: 'image', category: uiText("Visuals"), ...commandLabel("Create Image"), hotkey: '⇧⌘I', run: () => toggleImagePanel('new') },
      { id: 'svg', category: uiText("Visuals"), ...commandLabel("Generate SVG with AI"), hotkey: '⇧⌘J', run: () => openSvgPanel() },
      { id: 'shaders', category: uiText("Visuals"), ...commandLabel("Open Shaders Gallery"), hotkey: 'S', run: () => toggleShadersPopover(true) },
      { id: 'import-html', category: uiText("Code"), ...commandLabel("Import HTML / CSS as Layers…"), run: () => toggleHtmlImportModal(true) },
      { id: 'copy-jsx', category: uiText("Export"), ...commandLabel("Copy selection as React JSX"), hotkey: '⌥J', run: () => void copySelectionAsJsx() },
      { id: 'copy-tw', category: uiText("Export"), ...commandLabel("Copy selection as Tailwind"), hotkey: '⌥T', run: () => void copySelectionAsTailwind() },
      { id: 'copy-html', category: uiText("Export"), ...commandLabel("Copy selection as HTML"), run: () => void copySelectionAsHtml() },
      { id: 'copy-react-css', category: uiText("Export"), ...commandLabel("Copy selection as React CSS"), hotkey: '⌥R', run: () => void copySelectionAsReactCss() },
      { id: 'copy-css', category: uiText("Export"), ...commandLabel("Copy selection as CSS"), run: () => void copySelectionAsCss() },
      { id: 'copy-svg', category: uiText("Export"), ...commandLabel("Copy selection as SVG"), run: () => void copySelectionAsSvg() },
      { id: 'copy-png', category: uiText("Export"), ...commandLabel("Copy selection as PNG"), hotkey: '⇧⌘C', run: () => void copySelectionAsPng() },
      { id: 'dl-video', category: uiText("Export"), ...commandLabel("Export video"), run: openVideoExport },
      { id: 'dl-png', category: uiText("Export"), ...commandLabel("Download PNG (2×)"), run: () => void downloadSelectionPng(2) },
      { id: 'dl-svg', category: uiText("Export"), ...commandLabel("Download SVG"), run: () => downloadSelectionSvg() },
      { id: 'dl-pdf', category: uiText("Export"), ...commandLabel("Download PDF"), run: () => void downloadSelectionPdf(2) },
      { id: 'pick', category: uiText("Tools"), ...commandLabel("Pick canvas color"), hotkey: 'I', run: () => void eyeDropPick() },
      { id: 'pick-screen', category: uiText("Tools"), ...commandLabel("Pick screen color"), hotkey: '⌥I', run: () => void eyeDropPick(true) },
      { id: 'flip-h', category: uiText("Transform"), ...commandLabel("Flip Horizontal"), hotkey: '⇧H', run: () => flipSelection('h') },
      { id: 'flip-v', category: uiText("Transform"), ...commandLabel("Flip Vertical"), hotkey: '⇧V', run: () => flipSelection('v') },
      { id: 'to-vec', category: uiText("Transform"), ...commandLabel("Convert shape to vector path"), run: () => convertToVector() },
      { id: 'mk-comp', category: uiText("Components"), ...commandLabel("Create / toggle component"), hotkey: '⌘K', run: () => createComponent() },
      { id: 'detach', category: uiText("Components"), ...commandLabel("Detach instance"), hotkey: '⌥⌘B', run: () => detachInstance() },
      { id: 'history', category: uiText("File"), ...commandLabel("Open Version History"), run: () => toggleHistoryDrawer(true) },
      { id: 'files', category: uiText("File"), ...commandLabel("Browse Files"), hotkey: '⌘O', run: () => toggleFileBrowser(true) },
      { id: 'new-file', category: uiText("File"), ...commandLabel("Create New File"), hotkey: '⌘N', run: () => createFile() },
      { id: 'import-json', category: uiText("File"), ...commandLabel("Import JSON…"), run: () => void importFileJson() },
      { id: 'export-json', category: uiText("File"), ...commandLabel("Export JSON…"), run: downloadDocumentJson },
      { id: 'mcp', category: uiText("Agent"), ...commandLabel("MCP Server Connection & Setup"), run: () => toggleMcpPopover(true) },
      { id: 'theme', category: uiText("View"), ...commandLabel("Toggle Light / Dark Theme"), hotkey: '⌥2', run: () => toggleTheme() },
      { id: 'zoom-fit', category: uiText("View"), ...commandLabel("Zoom to fit"), hotkey: '⇧1', run: () => zoomToFit() },
      { id: 'zoom-100', category: uiText("View"), ...commandLabel("Zoom to 100%"), hotkey: '⇧0', run: () => zoomTo(1) },
      { id: 'zoom-sel', category: uiText("View"), ...commandLabel("Zoom to selection"), hotkey: '⇧2', run: () => zoomToSelection() },
    ]
    for (const grp of ARTBOARD_PRESETS) {
      for (const p of grp.presets) {
        list.push({
          id: `art-${p.label}`,
          category: uiText("New Artboard"),
          alias: p.label,
          label: `${uiText(p.label)} (${p.width}×${p.height})`,
          run: () => addArtboard(p.width, p.height, p.label),
        })
      }
    }
    SHADER_PRESETS.forEach((p, idx) => {
      list.push({
        id: `sh-${idx}`,
        category: uiText("Shader Preset"),
        alias: p.name,
        label: uiText("Apply \"{0}\" ({1})", uiText(p.name), uiText(p.first ? p.category : p.shader ?? '')),
        run: () => applyShaderPreset(idx),
      })
    })
    for (const pg of doc.pages) {
      if (!pg.divider) {
        list.push({
          id: `pg-${pg.id}`,
          category: uiText("Page"),
          label: uiText("Switch to page \"{0}\"", pg.name),
          run: () => switchPage(pg.id),
        })
      }
    }
    for (const n of Object.values(doc.nodes)) {
      if (n.parentId === null) {
        list.push({
          id: `go-${n.id}`,
          category: uiText("Artboard"),
          label: uiText("Focus \"{0}\"", n.name),
          run: () => focusNode(n.id),
        })
      }
    }
    return list
  }, [doc])

  const q = query.trim().toLowerCase()
  const filtered = q
    ? commands.filter((c) =>
        c.label.toLowerCase().includes(q) || c.category.toLowerCase().includes(q) || c.alias?.toLowerCase().includes(q),
      ).slice(0, 30)
    : commands.slice(0, 24)

  const runItem = (item?: CommandItem) => {
    if (!item) return
    toggleCommandPalette(false)
    item.run()
  }

  return (
    <div className="hotkeys-overlay" onClick={() => toggleCommandPalette(false)}>
      <div className="cmd-panel" role="dialog" aria-label={uiText("Command palette")} aria-modal onClick={(e) => e.stopPropagation()}>
        <input
          className="cmd-input"
          autoFocus
          placeholder={uiText("Type a command, preset, shader, or artboard…")}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value)
            setActive(0)
          }}
          onKeyDown={(e) => {
            e.stopPropagation()
            if (e.nativeEvent.isComposing) return
            if (e.key === 'Escape') toggleCommandPalette(false)
            else if (e.key === 'ArrowDown') {
              e.preventDefault()
              setActive((i) => Math.max(0, Math.min(filtered.length - 1, i + 1)))
            } else if (e.key === 'ArrowUp') {
              e.preventDefault()
              setActive((i) => Math.max(0, i - 1))
            } else if (e.key === 'Enter') {
              e.preventDefault()
              runItem(filtered[active])
            }
          }}
        />
        <div className="cmd-list" ref={results}>
          {filtered.length === 0 && <div className="layer-empty">{uiText("No matching commands")}</div>}
          {filtered.map((item, idx) => (
            <button
              key={item.id}
              className="cmd-row"
              data-active={idx === active}
              onMouseMove={() => setActive(idx)}
              onClick={() => runItem(item)}
            >
              <span className="cmd-cat">{item.category}</span>
              <span className="cmd-label">{item.label}</span>
              {item.hotkey && <kbd>{item.hotkey}</kbd>}
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}
