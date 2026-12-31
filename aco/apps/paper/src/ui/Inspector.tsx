import { ui as uiText, uiLocale } from '../i18n'
import { chinese, label, Segments, SheetActions, SheetHeading } from '../phone/controls'
import { generationMessage } from '../model/generation'
import { InstanceSection } from './InstanceSection'
import { TypographySection } from './TypographySection'
import { ChangeButton, LabeledTextField, NumberField, Section, SelectField } from './InspectorFields'
import { LayoutSection } from './LayoutSection'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  ARTBOARD_PRESETS,
  type DocNode,
  type ExportEntry,
  type Fill,
  type GradientShape,
  type LayoutGuide,
  type NodeFilter,
  type NodeShadow,
} from '../model/types'
import { defaultStops, fillsOf, fillToCss, gradientColorAt, gradientFill, imageFill, solidFill } from '../model/fills'
import { copyText } from '../model/links'
import { resolveShaderFill } from '../../server/shared/shaderFill.mjs'
import { exportShaderJsx } from '../../server/shared/codeExport.mjs'
import { MotionSection, PageMotionSection, PlayButton } from './MotionSection'
import { PaperShaderEditor, switchShader } from './PaperShaderEditor'
import {
  addArtboard,
  beginTransaction,
  cancelTransaction,
  endTransaction,
  updateNodes,
  alignAxis,
  alignSelection,
  openSvgPanel,
  openDesignReview,
  openVideoExport,
  canAlign,
  nodeIsLocked,
  lockingLayer,
  layoutRect,
  isFlowItem,
  chooseImage,
  toggleImagePanel,
  convertToVector,
  deleteComment,
  distributeSelection,
  focusComment,
  moveNodes,
  replyToComment,
  reverseVectorPath,
  scaleSelection,
  selectionTransform,
  select,
  selectionBounds,
  setPageBackground,
  setSelectionFlex,
  setPathEdit,
  setTool,
  setUI,
  switchPage,
  toggleMcpPopover,
  updateComment,
  updateNode,
  useEditor,
  type AlignEdge,
} from '../model/store'
import {
  copySelectionAsCss,
  copySelectionAsHtml,
  copySelectionAsJsx,
  copySelectionAsPng,
  copySelectionAsReactCss,
  copySelectionAsTailwind,
  downloadSelectionPdf,
  downloadSelectionRaster,
  downloadSelectionSvg,
  downloadShaderVideo,
  exportCombinedPdf,
  exportNodeEntries,
  getSelectionCodePreview,
  type CodeExportFormat,
} from '../model/export'
import { isSseConnected, subscribeConnectionStatus } from '../model/docs'
import { useMeasuresVersion } from '../canvas/measure'
import { openZoomMenu } from './menuActions'
import { openMenu } from './menuStore'
import { copyPageLink, copyProjectLink, copySelectionLink } from '../model/navigation'
import { ColorPickerField } from './ColorPicker'
import { Icon } from './Icon'
import { PanelResize } from './PanelResize'
import { openPublicShare } from './PublicShare'
import { storeImage } from '../model/images'
import { showToast } from './Toast'

const ALIGN_ACTIONS: { key: AlignEdge; title: string; paths: string }[] = [
  { key: 'left', title: label('Align left', '左对齐'), paths: 'M2 1v10M4 3h6v2H4zM4 7h4v2H4z' },
  { key: 'h-center', title: label('Align horizontal center', '水平居中'), paths: 'M6 1v10M2 3h8v2H2zM3.5 7h5v2h-5z' },
  { key: 'right', title: label('Align right', '右对齐'), paths: 'M10 1v10M2 3h6v2H2zM4 7h4v2H4z' },
  { key: 'top', title: label('Align top', '顶部对齐'), paths: 'M1 2h10M3 4h2v6H3zM7 4h2v4H7z' },
  { key: 'v-center', title: label('Align vertical center', '垂直居中'), paths: 'M1 6h10M3 2h2v8H3zM7 3.5h2v5H7z' },
  { key: 'bottom', title: label('Align bottom', '底部对齐'), paths: 'M1 10h10M3 2h2v6H3zM7 4h2v4H7z' },
]

/** Compact 8-button alignment & distribution bar shared by single and multi selection. */
function AlignmentBar({ count }: { count: number }) {
  useEditor((s) => s.doc)
  const axes = { x: canAlign('x'), y: canAlign('y') }
  return (
    <div className="align-bar wide" role="group" aria-label={label('Align and distribute', '对齐与分布')}>
      {ALIGN_ACTIONS.map((a) => (
        <button key={a.key} type="button" className="mini-icon" data-tooltip={a.title} aria-label={a.title} disabled={!axes[alignAxis(a.key)]} onClick={() => alignSelection(a.key)}>
          <svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor" stroke="currentColor" strokeWidth="1">
            <path d={a.paths} />
          </svg>
        </button>
      ))}
      <button
        type="button"
        className="mini-icon"
        disabled={count < 3 || !canAlign('x', true)}
        data-tooltip={label('Distribute horizontally', '水平等距分布')}
        aria-label={label('Distribute horizontally', '水平等距分布')}
        onClick={() => distributeSelection('x')}
      >
        <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.2">
          <path d="M2 2v8M10 2v8M5 4h2v4H5z" />
        </svg>
      </button>
      <button
        type="button"
        className="mini-icon"
        disabled={count < 3 || !canAlign('y', true)}
        data-tooltip={label('Distribute vertically', '垂直等距分布')}
        aria-label={label('Distribute vertically', '垂直等距分布')}
        onClick={() => distributeSelection('y')}
      >
        <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.2">
          <path d="M2 2h8M2 10h8M4 5h4v2H4z" />
        </svg>
      </button>
    </div>
  )
}

function ScalePanel() {
  useMeasuresVersion()
  const transform = selectionTransform()
  const [percent, setPercent] = useState('150')
  const apply = (value: number) => {
    if (value > 0 && value <= 100000 && value !== 100) scaleSelection(value / 100, value / 100, true)
  }
  return (
    <Section title={label('Scale artwork', '等比缩放')}>
      {transform ? <>
        <div className="scale-detail">
          {Math.round(transform.bounds.width)} × {Math.round(transform.bounds.height)} px
          <br />{label('Drag a handle or scale from the top left. Type, spacing and strokes scale together.', '拖动手柄或从左上角缩放，字号、间距和描边同步变化。')}
        </div>
        <form className="scale-form" onSubmit={(e) => { e.preventDefault(); apply(Number(percent)) }}>
          <label className="chip-field">
            <span className="chip-label">%</span>
            <input className="chip-input" aria-label={label('Scale percent', '缩放百分比')} type="number" min="0.1" max="100000" step="any"
              value={percent} onChange={(e) => setPercent(e.target.value)} required />
          </label>
          <button className="inspector-action" disabled={Number(percent) === 100}>{label('Apply', '应用')}</button>
        </form>
        {[50, 200].map((n) => <button key={n} className="inspector-action" onClick={() => apply(n)}>{n}%</button>)}
      </> : <div className="scale-detail">{label('Select an unlocked layer to scale it.', '选择未锁定的图层进行缩放。')}</div>}
      <button className="inspector-action wide" onClick={() => setTool('select')}>{label('Done', '完成')} <span className="menu-hotkey" aria-hidden="true">V</span></button>
    </Section>
  )
}

/** Paper multi-select transform: edit combined bounds — X/Y shift, W/H scale about top-left. */
function MultiTransform({ ids }: { ids: string[] }) {
  const doc = useEditor((s) => s.doc)
  ids = ids.filter(id => !nodeIsLocked(doc, id))
  if (!ids.length) return <Section title={label('Layers locked', '图层已锁定')} />
  const inFlow = ids.some((id) => isFlowItem(doc, doc.nodes[id]))
  const bounds = selectionBounds(ids)
  if (!bounds) return null
  const commitScale = (axis: 'w' | 'h', value: number) => {
    const cur = axis === 'w' ? bounds.width : bounds.height
    if (cur <= 0) return
    const f = Math.max(0.01, value / cur)
    scaleSelection(axis === 'w' ? f : 1, axis === 'h' ? f : 1)
  }
  return (
    <Section title={uiText("Position & size")}>
      <AlignmentBar count={ids.length} />
      <button className="inspector-action wide" onClick={() => setSelectionFlex(true)}>
        {label('Wrap in flex', '添加自动布局')} <span className="menu-hotkey">⇧ A</span>
      </button>
      <NumberField label="X" disabled={inFlow} value={Math.round(bounds.x)} onCommit={(v) => moveNodes(ids, v - bounds.x, 0, true)} />
      <NumberField label="Y" disabled={inFlow} value={Math.round(bounds.y)} onCommit={(v) => moveNodes(ids, 0, v - bounds.y, true)} />
      <NumberField label="W" value={Math.round(bounds.width)} onCommit={(v) => commitScale('w', v)} />
      <NumberField label="H" value={Math.round(bounds.height)} onCommit={(v) => commitScale('h', v)} />
    </Section>
  )
}

/** Paper "Selection colors": distinct paints in the selection, editable in bulk. */
function SelectionColors({ ids }: { ids: string[] }) {
  const doc = useEditor((s) => s.doc)
  const [all, setAll] = useState(false)
  const found = new Map<string, Set<string>>()
  const visit = (id: string) => {
    const node = doc.nodes[id]
    if (!node || !node.visible || node.locked) return
    const paints = [node.stroke, node.kind === 'text' && !node.textFills?.length ? node.color : undefined]
    const fills = node.kind === 'text' ? node.textFills ?? [] : fillsOf(node)
    for (const fill of fills) {
      if (fill.isVisible === false) continue
      if (fill.type === 'solid') paints.push(fill.color)
      if (fill.type === 'gradient') for (const stop of fill.stops ?? []) paints.push(stop.color)
    }
    for (const run of node.textRuns ?? []) paints.push(run.color, run.background)
    for (const color of paints) {
      if (!color || color === 'transparent') continue
      const layers = found.get(color) ?? new Set<string>()
      layers.add(id)
      found.set(color, layers)
    }
    node.children.forEach(visit)
  }
  for (const id of ids) if (!nodeIsLocked(doc, id)) visit(id)
  const colors = [...found.entries()].sort((a, b) => b[1].size - a[1].size)
  if (!colors.length) return null
  const recolor = (layers: Set<string>, from: string, to: string) => {
    const changePaint = (fill: Fill) => {
      if (fill.isVisible === false) return fill
      if (fill.type === 'solid' && fill.color === from) return { ...fill, color: to }
      if (fill.type === 'gradient' && fill.stops?.some(stop => stop.color === from)) {
        return { ...fill, stops: fill.stops.map(stop => stop.color === from ? { ...stop, color: to } : stop) }
      }
      return fill
    }
    updateNodes([...layers], (node) => {
      const patch: Partial<DocNode> = {}
      if (node.kind !== 'text' && node.fill === from) { patch.fill = to; patch.fillToken = undefined }
      if (node.stroke === from) patch.stroke = to
      if (node.kind === 'text' && node.textFills?.length) {
        patch.textFills = node.textFills.map(changePaint)
        if (node.textFills[0]?.color === from) patch.colorToken = undefined
      } else if (node.kind === 'text' && node.color === from) { patch.color = to; patch.colorToken = undefined }
      if (node.textRuns?.some(run => run.color === from || run.background === from)) {
        patch.textRuns = node.textRuns.map(run => ({
          ...run, ...(run.color === from && { color: to }), ...(run.background === from && { background: to }),
        }))
      }
      if (node.kind !== 'text' && node.fills) {
        patch.fills = node.fills.map(changePaint)
        if (node.fills[0]?.color === from) patch.fillToken = undefined
      }
      return patch
    }, true)
  }
  return (
    <Section title={uiText("Selection colors")}>
      {(all ? colors : colors.slice(0, 10)).map(([color, layers], i) => (
        <div className="selection-color wide" key={i}>
          <ColorPickerField compact label={uiText("Color {0}", i + 1)} value={color} fallback="#000000"
            matches={{ count: layers.size, select: () => select([...layers]) }} onCommit={(v) => recolor(layers, color, v)} />
        </div>
      ))}
      {colors.length > 10 && (
        <button className="inspector-action wide" onClick={() => setAll(!all)}>{all ? uiText("Show less") : uiText("Show all {0} colors", colors.length)}</button>
      )}
    </Section>
  )
}

const FILTER_SPECS: {
  key: keyof NodeFilter
  label: string
  min: number
  max: number
  step: number
  defaultVal: number
  decimals: number
}[] = [
  { key: 'blur', label: uiText("Blur"), min: 0, max: 40, step: 1, defaultVal: 0, decimals: 0 },
  { key: 'brightness', label: uiText("Brightness"), min: 0, max: 2, step: 0.05, defaultVal: 1, decimals: 2 },
  { key: 'contrast', label: uiText("Contrast"), min: 0, max: 2, step: 0.05, defaultVal: 1, decimals: 2 },
  { key: 'saturate', label: uiText("Saturate"), min: 0, max: 2.5, step: 0.05, defaultVal: 1, decimals: 2 },
  { key: 'hueRotate', label: uiText("Hue rotate"), min: -180, max: 180, step: 1, defaultVal: 0, decimals: 0 },
  { key: 'grayscale', label: uiText("Grayscale"), min: 0, max: 1, step: 0.05, defaultVal: 0, decimals: 2 },
  { key: 'sepia', label: uiText("Sepia"), min: 0, max: 1, step: 0.05, defaultVal: 0, decimals: 2 },
  { key: 'invert', label: uiText("Invert"), min: 0, max: 1, step: 0.05, defaultVal: 0, decimals: 2 },
]

/** Full multi-filter stack replacing single preset dropdown. */
function FilterEditor({ node, patch }: { node: DocNode; patch: (values: Partial<DocNode>) => void }) {
  const f = node.filter ?? {}
  const updateFilter = (key: keyof NodeFilter, value: number, defaultVal: number) => {
    const next: NodeFilter = { ...f }
    if (Math.abs(value - defaultVal) < 0.001) delete next[key]
    else next[key] = value
    patch({ filter: Object.keys(next).length > 0 ? next : undefined })
  }
  const hasAny = !!node.backdropBlur || Object.keys(f).length > 0
  const [expanded, setExpanded] = useState(hasAny)
  if (!expanded && !hasAny) {
    return <Section title={uiText("Filters")} actions={<ChangeButton label={uiText("Filters")} onClick={() => setExpanded(true)} />} />
  }
  return (
    <Section title={uiText("Filters")} actions={<ChangeButton label={uiText("Filters")} remove onClick={() => {
      if (hasAny) patch({ filter: undefined, backdropBlur: undefined })
      setExpanded(false)
    }} />}>
      <div className="filter-slider-row wide">
        <NumberField label={uiText("Backdrop blur")} value={node.backdropBlur ?? 0} onCommit={(v) => patch({ backdropBlur: Math.max(0, v) || undefined })} />
        <input
          type="range"
          className="filter-range"
          aria-label={uiText("Backdrop blur")}
          min={0}
          max={48}
          step={1}
          value={node.backdropBlur ?? 0}
          onChange={(e) => {
            const v = Number(e.target.value)
            patch({ backdropBlur: v > 0 ? v : undefined })
          }}
        />
      </div>
      {FILTER_SPECS.map((spec) => {
        const current = f[spec.key] ?? spec.defaultVal
        return (
          <div key={spec.key} className="filter-slider-row wide">
            <NumberField
              label={spec.label}
              decimals={spec.decimals}
              value={current}
              onCommit={(v) => updateFilter(spec.key, Math.min(spec.max, Math.max(spec.min, v)), spec.defaultVal)}
            />
            <input
              type="range"
              className="filter-range"
              aria-label={spec.label}
              min={spec.min}
              max={spec.max}
              step={spec.step}
              value={current}
              onChange={(e) => updateFilter(spec.key, Number(e.target.value), spec.defaultVal)}
            />
          </div>
        )
      })}
    </Section>
  )
}

/** Paper layout guides on frames/artboards: Grid/Column/Row track editors. */
function GuidesSection({ node, patch }: { node: DocNode; patch: (values: Partial<DocNode>) => void }) {
  const guides = node.layoutGuides ?? []
  const setGuides = (layoutGuides: LayoutGuide[]) => patch({ layoutGuides })
  const update = (id: string, p: Partial<LayoutGuide>) => setGuides(guides.map((g) => (g.id === id ? { ...g, ...p } : g)))
  const add = (type: LayoutGuide['type']) =>
    setGuides([
      ...guides,
      {
        id: `g_${Math.random().toString(36).slice(2, 8)}`,
        type,
        visible: true,
        trackSize: type === 'grid' ? 8 : 80,
        count: type === 'grid' ? undefined : -1,
        gap: type === 'grid' ? undefined : 20,
        align: 'stretch',
        margin: type === 'grid' ? undefined : 0,
      },
    ])
  return (
    <Section title={uiText("Guides")} actions={
      <button className="icon-button" aria-label={uiText("Add guide")} data-tooltip={uiText("Add guide")} onClick={(e) => {
        const r = e.currentTarget.getBoundingClientRect()
        openMenu(r.right, r.bottom, [
          { type: 'item', label: uiText("Grid"), onSelect: () => add('grid') },
          { type: 'item', label: uiText("Column"), onSelect: () => add('column') },
          { type: 'item', label: uiText("Row"), onSelect: () => add('row') },
        ])
      }}><Icon name="plus" /></button>
    }>
      {guides.length > 0 && guides.map((guide) => (
        <div key={guide.id} style={{ display: 'contents' }}>
          <div className="guide-row">
            <SelectField
              label={uiText("Type")}
              value={guide.type}
              options={[
                ['grid', uiText("Grid")],
                ['column', uiText("Vertical")],
                ['row', uiText("Horizontal")],
              ]}
              onChange={(v) => update(guide.id, { type: v as LayoutGuide['type'] })}
            />
            <label className="chip-field">
              <input type="checkbox" checked={guide.visible !== false} onChange={(e) => update(guide.id, { visible: e.target.checked })} />
              <span className="chip-label">{uiText("Show")}</span>
            </label>
            <button className="inspector-action" aria-label={uiText("Remove guide")} onClick={() => setGuides(guides.filter((g) => g.id !== guide.id))}>
              <Icon name="trash" size={12} />
            </button>
          </div>
          <NumberField label={uiText("Track")} value={guide.trackSize ?? 0} onCommit={(v) => update(guide.id, { trackSize: Math.max(1, v) })} />
          {guide.type !== 'grid' && (
            <>
              <NumberField label={uiText("Count")} value={guide.count ?? -1} onCommit={(v) => update(guide.id, { count: v < 0 ? -1 : Math.max(1, Math.round(v)) })} />
              <NumberField label={uiText("Gap")} value={guide.gap ?? 0} onCommit={(v) => update(guide.id, { gap: Math.max(0, v) })} />
              <NumberField label={uiText("Margin")} value={guide.margin ?? 0} onCommit={(v) => update(guide.id, { margin: Math.max(0, v) })} />
              <SelectField
                label={uiText("Alignment")}
                value={guide.align ?? 'stretch'}
                options={[
                  ['stretch', uiText("Stretch")],
                  ['start', uiText("Start")],
                  ['center', uiText("Center")],
                  ['end', uiText("End")],
                ]}
                onChange={(v) => update(guide.id, { align: v as LayoutGuide['align'] })}
              />
            </>
          )}
        </div>
      ))}
    </Section>
  )
}

const CODE_TABS: { id: CodeExportFormat; label: string; copy: () => Promise<unknown> }[] = [
  { id: 'jsx', label: 'JSX', copy: copySelectionAsJsx },
  { id: 'tailwind', label: uiText("Tailwind"), copy: copySelectionAsTailwind },
  { id: 'html', label: 'HTML', copy: copySelectionAsHtml },
  { id: 'react-css', label: uiText("React CSS"), copy: copySelectionAsReactCss },
  { id: 'css', label: 'CSS', copy: copySelectionAsCss },
]

function ExportSection({ node, preview = false }: { node?: DocNode; preview?: boolean }) {
  const [scale, setScale] = useState(2)
  const [format, setFormat] = useState<'png' | 'jpg' | 'webp' | 'pdf'>('png')
  const [quality, setQuality] = useState(0.95)
  const [codeTab, setCodeTab] = useState<CodeExportFormat>('jsx')
  const [showCode, setShowCode] = useState(preview)
  const [recordingShader, setRecordingShader] = useState(false)
  const [expanded, setExpanded] = useState(preview || !node || !!node.exportMeta?.entries.length)
  useEditor((s) => s.doc)
  useEditor((s) => s.ui.selection)
  const entries = node?.exportMeta?.entries ?? []
  const setEntries = (list: ExportEntry[]) => node && updateNode(node.id, { exportMeta: { entries: list } })
  const patchEntry = (i: number, p: Partial<ExportEntry>) => setEntries(entries.map((e, j) => (j === i ? { ...e, ...p } : e)))
  const activeTab = CODE_TABS.find((t) => t.id === codeTab) ?? CODE_TABS[0]
  const codeText = showCode ? getSelectionCodePreview(codeTab) : ''
  if (!expanded) return <Section title={uiText("Export")} actions={<ChangeButton label={uiText("Export")} onClick={() => setExpanded(true)} />} />
  return (
    <Section title={uiText("Export")} actions={<button className="icon-button" aria-label={uiText("Collapse export")} onClick={() => setExpanded(false)}>
      <Icon name="chevron-down" />
    </button>}>
      {node && (
        <>
          {entries.map((entry, i) => (
            <div key={i} style={{ display: 'contents' }}>
              <div className="guide-row">
                <SelectField
                  label={`${i + 1}`}
                  value={String(entry.scale)}
                  options={[['0.5', '0.5×'], ['1', '1×'], ['2', '2×'], ['3', '3×'], ['4', '4×']]}
                  onChange={(v) => patchEntry(i, { scale: Number(v) })}
                />
                <SelectField
                  label={uiText("Format")}
                  value={entry.format}
                  options={[['png', 'PNG'], ['jpg', 'JPG'], ['webp', 'WebP'], ['pdf', 'PDF']]}
                  onChange={(v) => patchEntry(i, { format: v as ExportEntry['format'] })}
                />
                <button className="inspector-action" aria-label={uiText("Remove export entry {0}", i + 1)} onClick={() => setEntries(entries.filter((_, j) => j !== i))}>
                  <Icon name="trash" size={12} />
                </button>
              </div>
              {entry.format === 'pdf' && (
                <>
                  <SelectField
                    label={uiText("Quality")}
                    value={String(entry.quality ?? 0.92)}
                    options={[['0.6', uiText("Low")], ['0.92', uiText("Medium")], ['1', uiText("High")]]}
                    onChange={(v) => patchEntry(i, { quality: Number(v) })}
                  />
                  <SelectField
                    label={uiText("Resampling")}
                    value={entry.resampling ?? 'smooth'}
                    options={[['smooth', uiText("Smooth")], ['pixelated', uiText("Pixelated")]]}
                    onChange={(v) => patchEntry(i, { resampling: v as ExportEntry['resampling'] })}
                  />
                </>
              )}
            </div>
          ))}
          <div className="guide-add">
            <button className="inspector-action" onClick={() => setEntries([...entries, { scale: 1, format: 'png' }])}>
              <Icon name="plus" size={12} />{uiText("Export entries")}
            </button>
            {entries.length > 0 && (
              <button className="inspector-action" onClick={() => void exportNodeEntries(node.id)}>
                <Icon name="download" size={12} />{uiText("Export")} {entries.length}
              </button>
            )}
          </div>
        </>
      )}
      <SelectField
        label={uiText("Format")}
        value={format}
        options={[['png', 'PNG'], ['jpg', 'JPG'], ['webp', 'WebP'], ['pdf', 'PDF']]}
        onChange={(value) => setFormat(value as 'png' | 'jpg' | 'webp' | 'pdf')}
      />
      <SelectField
        label={uiText("Scale")}
        value={String(scale)}
        options={[['0.5', '0.5×'], ['1', '1×'], ['2', '2×'], ['3', '3×'], ['4', '4×']]}
        onChange={(value) => setScale(Number(value))}
      />
      {format !== 'png' && format !== 'pdf' && (
        <SelectField
          label={uiText("Quality")}
          value={String(quality)}
          options={[['0.5', uiText("Low")], ['0.8', uiText("Medium")], ['0.95', uiText("High")]]}
          onChange={(value) => setQuality(Number(value))}
        />
      )}
      <button className="inspector-action" onClick={() => void (format === 'pdf' ? downloadSelectionPdf(scale) : downloadSelectionRaster(scale, format, quality))}>
        <Icon name="download" size={12} />{format.toUpperCase()}
      </button>
      <button className="inspector-action wide" onClick={downloadSelectionSvg}>
        <Icon name="download" size={12} />{uiText("Export SVG")}
      </button>
      <button className="inspector-action wide" onClick={() => void exportCombinedPdf(scale)} data-tooltip={uiText("Merge all artboards into one PDF")}>
        <Icon name="download" size={12} />{uiText("Export combined PDF")}
      </button>
      <button className="inspector-action wide" onClick={openVideoExport}>
        <Icon name="download" size={12} />{label('Export video…', '导出视频…')}
      </button>
      {node?.fills?.some((f) => f.type === 'shader' && f.isVisible !== false) && (
        <button className="inspector-action wide" disabled={recordingShader} onClick={async () => {
          setRecordingShader(true)
          try { await downloadShaderVideo(node.id, 3) } finally { setRecordingShader(false) }
        }} data-tooltip={uiText("Record animated shader fill")}>
          <Icon name="image" size={12} />{recordingShader ? uiText("Recording…") : uiText("Record shader only (3s)")}
        </button>
      )}
      <button className="inspector-action wide" onClick={() => void copySelectionAsPng()}>
        <Icon name="image" size={12} />{uiText("Copy as PNG")}
      </button>

      <button className="inspector-action wide" onClick={() => setShowCode((v) => !v)}>
        <Icon name="code" size={12} />{showCode ? uiText("Hide code preview") : uiText("Copy as code (JSX / Tailwind / CSS)")}
      </button>
      {showCode && (
        <div className="code-export-box wide">
          <div className="code-tabs" role="tablist" aria-label={uiText("Code export formats")}>
            {CODE_TABS.map((t) => (
              <button key={t.id} type="button" data-active={codeTab === t.id} onClick={() => setCodeTab(t.id)}>
                {t.label}
              </button>
            ))}
          </div>
          <pre className="code-preview">{codeText}</pre>
          <button className="inspector-action wide" onClick={() => void activeTab.copy()}>
            <Icon name="code" size={12} />{uiText("Copy")} {activeTab.label}
          </button>
        </div>
      )}
    </Section>
  )
}

function GradientBar({ fill, onPatch }: { fill: Fill; onPatch: (p: Partial<Fill>) => void }) {
  const barRef = useRef<HTMLDivElement>(null)
  const [selected, setSelected] = useState(0)
  const stops = fill.stops ?? []
  const preview = fillToCss({ ...fill, shape: 'linear', angle: 90 }) ?? undefined
  const commitStops = (next: Fill['stops']) => onPatch({ stops: next })

  const session = useRef<((cancel?: boolean) => void) | null>(null)
  useEffect(() => () => session.current?.(), [])
  const followStop = useRef(false)
  useLayoutEffect(() => {
    // Indices change when stops cross, and when undo removes the last stop.
    const index = Math.max(0, Math.min(selected, stops.length - 1))
    if (index !== selected) setSelected(index)
    if (followStop.current) {
      followStop.current = false
      barRef.current?.querySelectorAll<HTMLElement>('.gradient-stop')[index]?.focus({ preventScroll: true })
    }
  }, [selected, stops])
  const reposition = (index: number, value: number) => {
    const moved = { ...stops[index], position: Math.min(1, Math.max(0, Math.round(value * 100) / 100)) }
    const next = stops.map((s, i) => i === index ? moved : s).sort((a, b) => a.position - b.position)
    commitStops(next)
    setSelected(next.indexOf(moved))
  }
  const remove = (index: number) => {
    if (stops.length <= 2) return
    commitStops(stops.filter((_, i) => i !== index))
    setSelected(Math.min(index, stops.length - 2))
  }
  const drag = (event: React.PointerEvent, index: number) => {
    event.preventDefault()
    event.stopPropagation()
    const bar = barRef.current
    if (!bar || session.current || event.button !== 0) return
    const { pointerId, clientX } = event
    const width = bar.getBoundingClientRect().width
    const origin = stops[index].position
    let moved = false
    const move = (e: PointerEvent) => {
      if (e.pointerId !== pointerId || (!moved && Math.abs(e.clientX - clientX) < 2)) return
      if (!moved) beginTransaction()
      moved = true
      reposition(index, origin + (e.clientX - clientX) / width)
    }
    const finish = (cancel = false) => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', abort)
      window.removeEventListener('blur', abort)
      window.removeEventListener('keydown', key, true)
      session.current = null
      if (!moved) return
      if (cancel) { cancelTransaction(); setSelected(index) }
      else endTransaction(true)
    }
    const up = (e: PointerEvent) => { if (e.pointerId === pointerId) finish() }
    const abort = () => finish(true)
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); abort() }
    }
    session.current = finish
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', abort)
    window.addEventListener('blur', abort)
    window.addEventListener('keydown', key, true)
  }

  const stop = stops[selected]
  return (
    <>
      <div
        ref={barRef}
        className="gradient-bar wide"
        onPointerDown={(event) => {
          if (event.target === barRef.current || (event.target as HTMLElement).classList.contains('gradient-bar-inner')) {
            const rect = barRef.current!.getBoundingClientRect()
            const position = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width))
            const added = { color: gradientColorAt(fill, position), position: Math.round(position * 100) / 100, midpoint: 0.5 }
            const next = [...stops, added]
            next.sort((a, b) => a.position - b.position)
            commitStops(next)
            setSelected(next.indexOf(added))
          }
        }}
      >
        <div className="gradient-bar-inner" style={{ background: preview, borderRadius: 'inherit' }}>
          {stops.map((s, i) => (
            <span
              key={i}
              className="gradient-stop"
              role="slider" tabIndex={0} aria-label={uiText("Color stop {0}", i + 1)}
              aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(s.position * 100)}
              onFocus={() => setSelected(i)}
              onKeyDown={(event) => {
                const key = event.key
                if (!['ArrowLeft', 'ArrowRight', 'Home', 'End', 'Backspace', 'Delete'].includes(key)) return
                event.preventDefault()
                event.stopPropagation()
                followStop.current = !['Backspace', uiText("Delete")].includes(key) || stops.length > 2
                if (key === 'Backspace' || key === 'Delete') remove(i)
                else reposition(i, key === 'Home' ? 0 : key === 'End' ? 1 : s.position + (key === 'ArrowRight' ? 1 : -1) * (event.shiftKey ? .1 : .01))
              }}
              data-selected={i === selected}
              style={{ left: `${s.position * 100}%`, background: s.color }}
              onPointerDown={(event) => {
                setSelected(i)
                drag(event, i)
              }}
              onDoubleClick={(event) => {
                event.stopPropagation()
                remove(i)
              }}
            />
          ))}
        </div>
      </div>
      {stop && (
        <>
          <ColorPickerField
            label={uiText("Stops")}
            value={stop.color}
            fallback="#dddddd"
            onCommit={(v) => commitStops(stops.map((s, i) => (i === selected ? { ...s, color: v } : s)))}
          />
          <NumberField
            label={uiText("Position")}
            value={Math.round(stop.position * 100)}
            onCommit={(v) => reposition(selected, v / 100)}
          />
          <NumberField
            label={uiText("Transition")}
            value={Math.round((stop.midpoint ?? 0.5) * 100)}
            onCommit={(v) => commitStops(stops.map((s, i) => (i === selected ? { ...s, midpoint: Math.min(1, Math.max(0.01, v / 100)) } : s)))}
          />
        </>
      )}
      {stops.length > 2 && (
        <button
          className="inspector-action wide"
          data-tooltip={uiText("Distribute colors evenly")}
          onClick={() => {
            const sorted = [...stops].sort((a, b) => a.position - b.position)
            const step = 1 / (sorted.length - 1)
            commitStops(sorted.map((s, i) => ({ ...s, position: Math.round(i * step * 100) / 100 })))
          }}
        >
          {uiText("Distribute stops")}
        </button>
      )}
    </>
  )
}

function pickFillImage(onPick: (src: string) => void) {
  const input = document.createElement('input')
  input.type = 'file'
  input.accept = 'image/*'
  input.style.display = 'none'
  document.body.appendChild(input)
  input.onchange = () => {
    const file = input.files?.[0]
    if (file) {
      void storeImage(file).then(({ src }) => onPick(src), () => showToast(uiText("Could not read this image")))
    }
    input.remove()
  }
  input.click()
}

function FillRow({
  text,
  fill,
  index,
  boundTokenId,
  onBindToken,
  onPatch,
  onRemove,
}: {
  onRemove: () => void
  text: boolean
  fill: Fill
  index: number
  boundTokenId?: string
  onBindToken?: (tokenId: string | undefined) => void
  onPatch: (index: number, patch: Partial<Fill>) => void
}) {
  const [blendOpen, setBlendOpen] = useState(!!fill.blendMode && fill.blendMode !== 'normal')
  const patchFill = (p: Partial<Fill>) => onPatch(index, p)
  const setType = (v: string) => {
    if (v === 'solid') patchFill({ type: 'solid', color: fill.color ?? '#dddddd' })
    else if (v === 'image') patchFill({ ...imageFill(fill.imageSrc ?? '', fill.imageFit ?? 'fill') })
    else if (v === 'pattern') patchFill({ type: 'pattern', pattern: fill.pattern ?? 'dot-grid', color: fill.color ?? '#000000', patternSize: fill.patternSize ?? 12 })
    else if (v === 'shader') patchFill(fill.shaderKind ? { type: 'shader' } : switchShader(fill, 'paper/mesh-gradient'))
    else patchFill({ ...gradientFill(v as GradientShape), stops: fill.stops ?? defaultStops() })
  }
  return (
    <>
      <div className="fill-controls wide">
        <div className="toggle-group">
          {([['solid', uiText("Solid"), 'solid'], ['gradient', uiText("Gradient"), 'gradient'], ['image', uiText("Image"), 'photo']] as const)
            .map(([type, label, icon]) => (
              <button key={type} aria-label={label} data-tooltip={label} aria-pressed={fill.type === type}
                onClick={() => {
                  if (fill.type !== type) setType(type === 'gradient' ? 'linear' : type)
                }}>
                <Icon name={icon} size={16} />
              </button>
            ))}
        </div>
        <button className="icon-button" aria-label={uiText("More fill options")} data-tooltip={uiText("More fill options")}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect()
            openMenu(r.left, r.bottom + 3, [
              { type: 'item', label: uiText("Pattern"), checked: fill.type === 'pattern', onSelect: () => setType('pattern') },
              ...(!text ? [{ type: 'item' as const, label: uiText("Shader"), checked: fill.type === 'shader', onSelect: () => setType('shader') }] : []),
              { type: 'separator' },
              { type: 'item', label: uiText("Fill blending"), checked: blendOpen, onSelect: () => setBlendOpen(!blendOpen) },
            ])
          }}><Icon name="more" /></button>
        <button className="icon-button" aria-label={fill.isVisible === false ? uiText("Show fill") : uiText("Hide fill")}
          data-tooltip={fill.isVisible === false ? uiText("Show fill") : uiText("Hide fill")}
          onClick={() => patchFill({ isVisible: fill.isVisible === false })}>
          <Icon name={fill.isVisible === false ? 'eyeOff' : 'eye'} />
        </button>
        <ChangeButton label={uiText("Fill")} remove onClick={onRemove} />
      </div>
      {fill.type === 'shader' && <ShaderFillEditor fill={fill} patchFill={patchFill} />}
      {fill.type === 'pattern' && (
        <>
          <SelectField
            label={uiText("Pattern")}
            value={fill.pattern ?? 'dot-grid'}
            options={[
              ['dot-grid', uiText("Dot grid")],
              ['halftone', uiText("Halftone")],
              ['lines', uiText("Lines")],
              ['noise', uiText("Noise")],
            ]}
            onChange={(v) => patchFill({ pattern: v as Fill['pattern'] })}
          />
          <ColorPickerField label={uiText("Ink")} value={fill.color ?? '#000000'} fallback="#000000" onCommit={(v) => patchFill({ color: v })} />
          <NumberField label={uiText("Size")} value={Math.round(fill.patternSize ?? 12)} onCommit={(v) => patchFill({ patternSize: Math.max(4, v) })} />
        </>
      )}
      {fill.type === 'solid' && (
        <ColorPickerField compact
          label={uiText("Fill")}
          value={fill.color ?? '#dddddd'}
          fallback="#dddddd"
          boundTokenId={boundTokenId}
          onBindToken={onBindToken}
          onCommit={(v) => patchFill({ color: v })}
        />
      )}
      {fill.type === 'gradient' && (
        <>
          <SelectField label={uiText("Gradient")} wide value={fill.shape ?? 'linear'}
            options={[['linear', uiText("Linear")], ['radial', uiText("Radial")], ['conic', uiText("Conic")]]}
            onChange={(v) => patchFill({ shape: v as GradientShape })} />
          <div className="swatch gradient-swatch wide" style={{ height: 26, borderRadius: 'var(--radius-control)' }}>
            <span className="swatch-fill" style={{ background: fillToCss(fill) ?? undefined }} />
          </div>
          <GradientBar fill={fill} onPatch={patchFill} />
          {(fill.shape === 'linear' || fill.shape === 'conic') && (
            <NumberField label={uiText("Angle")} value={Math.round(fill.angle ?? 0)} onCommit={(v) => patchFill({ angle: v })} />
          )}
          <SelectField
            label={uiText("Interpolation")}
            value={fill.interpolation ?? 'oklab'}
            options={[
              ['oklab', 'OKLab'],
              ['oklch', 'OKLCH'],
              ['oklch-longer', uiText("Longer hue")],
              ['oklch-increasing', uiText("Increasing hue")],
              ['oklch-decreasing', uiText("Decreasing hue")],
            ]}
            onChange={(v) => patchFill({ interpolation: v === 'oklab' ? undefined : (v as Fill['interpolation']) })}
          />
          {fill.shape !== 'linear' && (
            <>
              <NumberField
                label={uiText("Center X")}
                value={Math.round((fill.center?.x ?? 0.5) * 100)}
                onCommit={(v) => patchFill({ center: { x: Math.min(1, Math.max(0, v / 100)), y: fill.center?.y ?? 0.5 } })}
              />
              <NumberField
                label={uiText("Center Y")}
                value={Math.round((fill.center?.y ?? 0.5) * 100)}
                onCommit={(v) => patchFill({ center: { x: fill.center?.x ?? 0.5, y: Math.min(1, Math.max(0, v / 100)) } })}
              />
            </>
          )}
        </>
      )}
      {fill.type === 'image' && (
        <>
          <SelectField
            label={uiText("Fit")}
            value={fill.imageFit ?? 'fill'}
            options={[['fill', uiText("Fill")], ['contain', uiText("Fit")], ['cover', uiText("Crop")]]}
            onChange={(v) => patchFill({ imageFit: v as Fill['imageFit'] })}
          />
          <button className="inspector-action" onClick={() => pickFillImage((src) => patchFill({ imageSrc: src }))}>
            <Icon name="image" size={12} />{fill.imageSrc ? uiText("Replace") : uiText("Select")}
          </button>
          <button className="inspector-action wide" onClick={() => toggleImagePanel('edit')}>
            <Icon name="wand" size={12} />{uiText("Generate")}
          </button>
        </>
      )}
      {blendOpen && <SelectField wide
        label={uiText("Blending")}
        value={fill.blendMode ?? 'normal'}
        options={[
          ['normal', uiText("Normal")], ['multiply', uiText("Multiply")], ['screen', uiText("Screen")], ['overlay', uiText("Overlay")],
          ['darken', uiText("Darken")], ['lighten', uiText("Lighten")], ['color-dodge', uiText("Color dodge")], ['color-burn', uiText("Color burn")],
          ['hard-light', uiText("Hard light")], ['soft-light', uiText("Soft light")], ['difference', uiText("Difference")], ['exclusion', uiText("Exclusion")],
          ['hue', uiText("Hue")], ['saturation', uiText("Saturation")], ['color', uiText("Color")], ['luminosity', uiText("Luminosity")],
        ]}
        onChange={(v) => patchFill({ blendMode: v === 'normal' ? undefined : v })}
      />}
    </>
  )
}

function ShaderFillEditor({ fill: source, patchFill }: { fill: Fill; patchFill: (p: Partial<Fill>) => void }) {
  const fill = resolveShaderFill(source)
  const replace = (next: Fill) => patchFill({
    ...(source === fill ? {} : { legacyShader: source.legacyShader ?? source }),
    shaderColors: undefined, shaderBack: undefined, shaderExtraColors: undefined, shaderParams: undefined, shaderOptions: undefined,
    shaderSpeed: undefined, shaderScale: undefined, shaderRotation: undefined, imageSrc: undefined, ...next,
  })
  const copy = async (code: string) => {
    showToast(await copyText(code) ? uiText("Copied shader React JSX") : uiText("Clipboard blocked"))
  }
  const edit = (patch: Partial<Fill>) => source === fill ? patchFill(patch) : replace({ ...fill, ...patch })
  return <PaperShaderEditor fill={fill} patchFill={edit} onReplace={replace}
    onCopy={() => void copy(exportShaderJsx(fill))} onPickImage={() => pickFillImage((src) => edit({ imageSrc: src }))} />
}

function FillEditor({ node, phone = false }: { node: DocNode; phone?: boolean }) {
  const text = node.kind === 'text'
  const list = text
    ? node.textFills ?? (node.color === 'transparent' ? [] : [solidFill(node.color ?? '#111111')])
    : fillsOf(node)
  const tokenKey = text ? 'colorToken' : 'fillToken'
  const commit = (next: Fill[], keepToken = false) => {
    const unbind = keepToken ? {} : { [tokenKey]: undefined }
    if (text && (next.length === 0 || (next.length === 1 && next[0].type === 'solid' && next[0].isVisible))) {
      updateNode(node.id, { color: next[0]?.color ?? 'transparent', textFills: undefined, ...unbind })
    } else if (text) updateNode(node.id, { textFills: next, ...unbind })
    else updateNode(node.id, { fills: next, fill: undefined, ...unbind })
  }
  const patchFill = (index: number, patch: Partial<Fill>) => {
    const next = list.map((f, i) => i === index ? { ...f, ...(Object.keys(patch).every((k) => k === 'isVisible' || k === 'blendMode') ? {} : { raw: undefined }), ...patch } : f)
    commit(next, index !== 0 || !patch.type)
  }
  return (
    <Section title={phone ? label('Fill', '填充') : uiText("Fill")} actions={<ChangeButton label={uiText("Fill")} onClick={() => commit([solidFill('#DDDDDD'), ...list])} />}>
      {list.length > 0 && list.map((fill, index) => (
        <div key={index} className="fill-card field-grid wide">
          <FillRow
            fill={fill}
            index={index}
            text={text}
            boundTokenId={index === 0 ? node[tokenKey] : undefined}
            onBindToken={index === 0 ? (tid) => {
              if (tid !== node[tokenKey]) updateNode(node.id, { [tokenKey]: tid })
            } : undefined}
            onRemove={() => commit(list.filter((_, i) => i !== index), index !== 0)}
            onPatch={patchFill}
          />
        </div>
      ))}
    </Section>
  )
}

function Shadows({ node, inset }: { node: DocNode; inset: boolean }) {
  const list = node.shadows ?? (node.shadow ? [node.shadow] : [])
  const entries = list.map((shadow, i) => ({ shadow, i })).filter(({ shadow }) => !!shadow.inset === inset)
  const title = inset ? uiText("Inner shadow") : uiText("Shadow")
  const commit = (next: NodeShadow[]) => updateNode(node.id, { shadows: next.length ? next : undefined, shadow: undefined })
  const add = () => commit([...list, { x: 0, y: 4, blur: 12, color: '#00000033', inset }])
  return (
    <Section title={title} actions={<ChangeButton label={title} onClick={add} />}>
      {entries.length > 0 && entries.map(({ shadow, i }) => {
        const patch = (p: Partial<NodeShadow>) => commit(list.map((sh, j) => j === i ? { ...sh, ...p } : sh))
        return (
          <div className="field-grid wide" key={i}>
            <div className="effect-color wide">
              <ColorPickerField compact label={title} value={shadow.color} fallback="#000000" onCommit={(v) => patch({ color: v })} />
              <ChangeButton label={title} remove onClick={() => commit(list.filter((_, j) => i !== j))} />
            </div>
            <NumberField label="X" value={shadow.x} onCommit={(v) => patch({ x: v })} />
            <NumberField label="Y" value={shadow.y} onCommit={(v) => patch({ y: v })} />
            <NumberField label={uiText("Blur")} value={shadow.blur} onCommit={(v) => patch({ blur: Math.max(0, v) })} />
            <NumberField label={uiText("Spread")} value={shadow.spread ?? 0} onCommit={(v) => patch({ spread: v })} />
            <label className="chip-field wide inspector-toggle">
              <span>{uiText("Inner shadow")}</span>
              <input type="checkbox" checked={inset} onChange={() => patch({ inset: !inset })} />
            </label>
          </div>
        )
      })}
    </Section>
  )
}

/** CSS retained from HTML and agent edits can override ordinary controls.
 * Keep these values discoverable without adding controls to every layer. */
function OtherStyles({ node }: { node: DocNode }) {
  const [expanded, toggle] = useState(false)
  const locked = useEditor(s => nodeIsLocked(s.doc, node.id))
  const styles = Object.entries(node.css ?? {}).filter(([, value]) => value != null && value !== '')
  if (locked || !styles.length) return null
  const name = label('Other styles', '其他样式')
  return (
    <Section title={<button className="section-menu" aria-label={name} aria-expanded={expanded} onClick={() => toggle(!expanded)}>
      {name} ({styles.length}) <Icon name="chevron-down" size={13} />
    </button>}>
      {expanded && styles.map(([key, value]) => {
        const property = key.startsWith('--') ? key : key.replace(/[A-Z]/g, letter => '-' + letter.toLowerCase())
        const apply = (input: string) => {
          const next = input.trim()
          if (next && !CSS.supports(property, next)) {
            showToast(uiText('Invalid value for {0}', property))
            return
          }
          const css = { ...node.css }
          if (next) css[key] = next
          else delete css[key]
          updateNode(node.id, { css: Object.keys(css).length ? css : undefined })
        }
        return <div key={key} className="wide extra-style" title={property}>
          <LabeledTextField label={property} value={String(value)} onCommit={apply} />
          <ChangeButton label={property} remove onClick={() => apply('')} />
        </div>
      })}
    </Section>
  )
}

type InspectorTab = 'style' | 'layout' | 'effects' | 'code'

function NodeInspector({ node, parent, tab }: { node: DocNode; parent: DocNode | null; tab?: InspectorTab }) {
  const lock = useEditor(s => lockingLayer(s.doc, node.id))
  const border = !!node.strokeSides || !!node.stroke && node.stroke !== 'transparent'
  const strokeTitle = node.kind === 'vector' ? uiText("Stroke") : uiText("Border")
  const [strokeSide, setStrokeSide] = useState<'all' | 'top' | 'right' | 'bottom' | 'left'>('all')
  const patch = (values: Partial<DocNode>) => updateNode(node.id, values)

  if (lock) return <>
    <LockedLayer node={node} lock={lock} phone={!!tab} />
    {(!tab || tab === 'code') && <ExportSection preview={tab === 'code'} />}
  </>

  if (tab === 'layout') return <>
    <LayoutSection phone node={node} parent={parent} alignment={<AlignmentBar count={1} />} />
    {node.kind === 'frame' && <GuidesSection node={node} patch={patch} />}
  </>
  if (tab === 'code') return <ExportSection node={node} preview />
  if (tab === 'effects') return <>
    <Shadows node={node} inset={false} />
    {node.kind !== 'text' && <Shadows node={node} inset />}
    <FilterEditor node={node} patch={patch} />
    <MotionSection phone node={node} />
  </>

  return (
    <>
      {!tab && <LayoutSection node={node} parent={parent} alignment={<AlignmentBar count={1} />} />}
      {tab && node.kind === 'text' && <TypographySection phoneFill={<FillEditor phone node={node} />} node={node} patch={patch} />}

      {node.kind === 'instance' && <InstanceSection key={node.id} node={node} />}

      {node.kind === 'vector' && (
        <Section title={uiText("Vector path")}>
          <label className="chip-field wide inspector-toggle">
            <span>{uiText("Closed path")}</span>
            <input type="checkbox" checked={node.closed !== false} onChange={(e) => patch({ closed: e.target.checked })} />
          </label>
          <button className="inspector-action" onClick={() => reverseVectorPath(node.id)}>
            {uiText("Reverse")}
          </button>
          <button className="inspector-action" onClick={() => setPathEdit({ nodeId: node.id, pointIndex: null })}>
            {uiText("Edit path")}
          </button>
        </Section>
      )}

      {node.kind !== 'image' && node.kind !== 'text' && (
        <Section title={tab ? label('Radius', '圆角') : uiText("Radius")} actions={
          <button className="icon-button" aria-label={uiText("Individual corners")} aria-pressed={!!node.radiusCorners}
            data-tooltip={uiText("Individual corners")} onClick={() => {
              const r = node.radius ?? 0
              patch({ radiusCorners: node.radiusCorners ? undefined : [r, r, r, r] })
            }}>
            <Icon name="corners" />
          </button>
        }>
          {!node.radiusCorners && (
            <div className="radius-row wide">
              <input type="range" className="radius-range" aria-label={uiText("Corner radius")} min={0}
                max={Math.max(1, Math.round(Math.min(node.width, node.height) / 2), node.radius ?? 0)}
                value={node.radius ?? 0} onPointerDown={() => beginTransaction()}
                onPointerUp={() => endTransaction(true)} onPointerCancel={() => endTransaction(true)}
                onChange={(e) => updateNode(node.id, { radius: Number(e.target.value), radiusToken: undefined }, !e.currentTarget.matches(':active'))} />
              <NumberField label={tab ? label('Radius', '圆角') : uiText("Radius")} icon={<Icon name="radius" size={14} />} value={node.radius ?? 0}
                onCommit={(v) => patch({ radius: Math.max(0, Math.round(v)), radiusToken: undefined })} />
            </div>
          )}
          {node.radiusCorners && (
            <div className="radius-corners wide">
              {(['Top left', 'Top right', 'Bottom right', 'Bottom left'] as const).map((label, i) => (
                <NumberField
                  key={label}
                  label={uiText(label)}
                  value={node.radiusCorners![i]}
                  onCommit={(v) => {
                    const corners = [...node.radiusCorners!] as [number, number, number, number]
                    corners[i] = Math.max(0, Math.round(v))
                    patch({ radiusCorners: corners })
                  }}
                />
              ))}
            </div>
          )}
        </Section>
      )}

      <Section title={tab ? label('Blending', '混合') : uiText("Blending")} actions={
        <button className="icon-button" aria-label={node.visible ? uiText("Hide layer") : uiText("Show layer")} onClick={() => patch({ visible: !node.visible })}>
          <Icon name={node.visible ? 'eye' : 'eyeOff'} />
        </button>
      }>
        <NumberField label={uiText("Opacity")} suffix="%" icon={<Icon name="opacity" size={14} />} value={Math.round((node.opacity ?? 1) * 100)} onCommit={(v) => patch({ opacity: Math.min(1, Math.max(0, v / 100)), opacityToken: undefined })} />
        <SelectField
          label={uiText("Blending")}
          hideLabel
          value={node.blendMode ?? 'normal'}
          options={[
            ['normal', uiText("Normal")], ['multiply', uiText("Multiply")], ['screen', uiText("Screen")], ['overlay', uiText("Overlay")],
            ['darken', uiText("Darken")], ['lighten', uiText("Lighten")], ['color-dodge', uiText("Color dodge")], ['color-burn', uiText("Color burn")],
            ['hard-light', uiText("Hard light")], ['soft-light', uiText("Soft light")], ['difference', uiText("Difference")], ['exclusion', uiText("Exclusion")],
            ['hue', uiText("Hue")], ['saturation', uiText("Saturation")], ['color', uiText("Color")], ['luminosity', uiText("Luminosity")],
          ]}
          onChange={(value) => patch({ blendMode: value })}
        />
      </Section>

      {(!tab || node.kind !== 'text') && <FillEditor phone={!!tab} node={node} />}
      {!tab && node.kind === 'text' && <TypographySection node={node} patch={patch} />}

      {node.kind !== 'text' && (
        <Section title={uiText("Outline")} actions={<ChangeButton label={uiText("Outline")} remove={!!node.outline}
          onClick={() => patch({ outline: node.outline ? undefined : { width: 1, color: '#111111', offset: 0 } })} />}>
          {node.outline && (
            <>
              <ColorPickerField compact label={uiText("Outline")} value={node.outline.color} fallback="#111111"
                onCommit={(v) => patch({ outline: { ...node.outline!, color: v } })} />
              <NumberField label={uiText("Width")} value={node.outline.width} onCommit={(v) => patch({ outline: { ...node.outline!, width: Math.max(0, v) } })} />
              <NumberField label={uiText("Offset")} value={node.outline.offset} onCommit={(v) => patch({ outline: { ...node.outline!, offset: v } })} />
            </>
          )}
        </Section>
      )}

      {node.kind !== 'text' && (
        <Section title={strokeTitle} actions={<ChangeButton label={strokeTitle} remove={border}
          onClick={() => {
            setStrokeSide('all')
            patch(border ? { stroke: undefined, strokeWidth: undefined, strokeSides: undefined } : { stroke: '#111111', strokeWidth: 1 })
          }} />}>
          {border && <>
            {node.kind !== 'ellipse' && node.kind !== 'vector' && (
              <SelectField
                label={uiText("Sides")}
                value={strokeSide}
                options={[['all', uiText("All")], ['top', uiText("Top")], ['right', uiText("Right")], ['bottom', uiText("Bottom")], ['left', uiText("Left")]]}
                onChange={(v) => setStrokeSide(v as typeof strokeSide)}
              />
            )}
            {strokeSide !== 'all' && !node.strokeSides?.[strokeSide] && (
              <button
                className="inspector-action wide"
                onClick={() => patch({ strokeSides: { ...node.strokeSides, [strokeSide]: { width: node.strokeWidth ?? 1, color: node.stroke ?? '#111111' } } })}
              >
                {uiText({ top: "Override top side", right: "Override right side", bottom: "Override bottom side", left: "Override left side" }[strokeSide])}
              </button>
            )}
            {strokeSide === 'all' || !node.strokeSides?.[strokeSide] ? (
              <>
                <ColorPickerField compact label={uiText("Stroke")} value={node.stroke ?? 'transparent'} fallback="#111111" onCommit={(v) => patch({ stroke: v })} />
                <NumberField label={uiText("Width")} value={node.strokeWidth ?? 1} onCommit={(v) => patch({ strokeWidth: Math.max(0, v) })} />
              </>
            ) : (
              <>
                <ColorPickerField
                  label={uiText("Stroke")}
                  value={node.strokeSides[strokeSide]!.color ?? node.stroke ?? 'transparent'}
                  fallback="#111111"
                  onCommit={(v) => patch({ strokeSides: { ...node.strokeSides, [strokeSide]: { ...node.strokeSides![strokeSide], color: v } } })}
                />
                <NumberField
                  label={uiText("Width")}
                  value={node.strokeSides[strokeSide]!.width ?? node.strokeWidth ?? 1}
                  onCommit={(v) => patch({ strokeSides: { ...node.strokeSides, [strokeSide]: { ...node.strokeSides![strokeSide], width: Math.max(0, v) } } })}
                />
              </>
            )}
            <SelectField
              label={uiText("Style")}
              value={!node.strokeDash?.length ? 'solid' : node.strokeDash.join(',') === '6,4' ? 'dash' : node.strokeDash.join(',') === '2,4' ? 'dot' : node.strokeDash.join(',') === '12,6' ? 'long' : 'custom'}
              options={[['solid', uiText("Solid")], ['dash', uiText("Dashed")], ['dot', uiText("Dotted")], ['long', uiText("Long dash")]]}
              onChange={(v) => patch({ strokeDash: v === 'solid' ? undefined : v === 'dash' ? [6, 4] : v === 'dot' ? [2, 4] : [12, 6] })}
            />
            {node.kind === 'vector' && (
              <>
                <SelectField
                  label={uiText("Cap")}
                  value={node.strokeCap ?? 'butt'}
                  options={[['butt', uiText("Butt")], ['round', uiText("Round")], ['square', uiText("Square")]]}
                  onChange={(v) => patch({ strokeCap: v as DocNode['strokeCap'] })}
                />
                <SelectField
                  label={uiText("Corner")}
                  value={node.strokeJoin ?? 'miter'}
                  options={[['miter', uiText("Miter")], ['round', uiText("Radius")], ['bevel', uiText("Bevel")]]}
                  onChange={(v) => patch({ strokeJoin: v as DocNode['strokeJoin'] })}
                />
              </>
            )}
            {!!node.strokeDash?.length && (
              <NumberField label={uiText("Dash offset")} decimals={1} value={node.strokeDashOffset ?? 0} onCommit={(v) => patch({ strokeDashOffset: v })} />
            )}
          </>}
        </Section>
      )}

      {!tab && <>
        <Shadows node={node} inset={false} />
        {node.kind !== 'text' && <Shadows node={node} inset />}
        <FilterEditor node={node} patch={patch} />
        <MotionSection node={node} />
      </>}
      {node.children.length > 0 && <SelectionColors ids={[node.id]} />}

      {(node.kind === 'rect' || node.kind === 'ellipse') && (
        <Section title={uiText("Vector path")}>
          <button className="inspector-action wide" onClick={() => convertToVector()}>
            <Icon name="pen" size={12} />{uiText("Convert to vector")}
          </button>
        </Section>
      )}

      {node.imageGen?.error && (
        <Section title={label('Image generation', '图片生成')}>
          <p className="generation-error" role="alert">{generationMessage(node.imageGen.error, chinese())}</p>
          <button className="inspector-action wide" onClick={() => toggleImagePanel('edit')}>
            <Icon name="wand" size={12} />{label('Review prompt', '查看提示词')}
          </button>
        </Section>
      )}
      {node.kind === 'image' && (
        <Section title={uiText("Image")}>
          <SelectField
            label={uiText("Fit")}
            wide
            value={node.imageFit ?? 'fill'}
            options={[['fill', uiText("Fill")], ['contain', uiText("Fit")], ['cover', uiText("Crop")]]}
            onChange={(value) => patch({ imageFit: value as DocNode['imageFit'] })}
          />
          <button className="inspector-action wide" onClick={() => chooseImage(node.id)}>
            <Icon name="image" size={12} />{uiText("Replace image")}
          </button>
          {node.imageSrc?.startsWith('data:image/svg+xml') && <button className="inspector-action wide" onClick={() => openSvgPanel(node.id)}>
            <Icon name="code" size={12} />{uiText("Edit SVG")}
          </button>}
          <button className="inspector-action wide" onClick={() => toggleImagePanel('edit')}>
            <Icon name="wand" size={12} />{node.imageSrc ? uiText("Edit with prompt") : uiText("Generate")}
          </button>
        </Section>
      )}

      {node.css && <OtherStyles key={node.id} node={node} />}
      {!tab && node.kind === 'frame' && <GuidesSection node={node} patch={patch} />}
      {!tab && <ExportSection node={node} />}
    </>
  )
}

function LockedLayer({ node, lock, phone }: { node: DocNode; lock: DocNode; phone: boolean }) {
  useMeasuresVersion()
  const bounds = layoutRect(node.id) ?? node
  return <Section title={label('Layer locked', '图层已锁定')}>
    <div className="scale-detail wide">{Math.round(bounds.width)} × {Math.round(bounds.height)} px</div>
    {lock.id === node.id ?
      <button className="inspector-action wide" onClick={() => updateNode(lock.id, { locked: false })}>
        <Icon name="unlock" size={14} />{label('Unlock layer', '解锁图层')}
      </button> :
      <button className="inspector-action wide" title={lock.name} onClick={() => select([lock.id])}>
        <Icon name="lock" size={14} />{label('Select locked parent', '选择锁定的父级')}
      </button>}
    <PlayButton root={node.id} phone={phone} />
  </Section>
}

/** Paper frame-tool panel: device preset list replaces the inspector. */
function FramePanel() {
  const icons: Record<string, string> = {
    Phone: 'phone', Tablet: 'tablet', Desktop: 'desktop', Presentation: 'presentation',
    Smartwatch: 'smartwatch', Paper: 'doc', 'Social media': 'social',
  }
  return (
    <section className="section frame-panel">
      <div className="section-title">{uiText("Frame")}</div>
      {ARTBOARD_PRESETS.map((group) => (
        <details key={group.category}>
          <summary>
            <Icon name="chevron" size={12} />
            <Icon name={icons[group.category] ?? 'doc'} size={15} />
            {uiText(group.category)}
          </summary>
          {group.presets.map((p) => (
            <button key={p.label} className="preset-row" onClick={() => {
              addArtboard(p.width, p.height, p.label)
              setTool('select')
            }}>
              <span>{uiText(p.label)}</span>
              <span className="preset-size">{p.width} × {p.height}</span>
            </button>
          ))}
        </details>
      ))}
    </section>
  )
}

/** Paper comment-tool panel: page comment list with inline reply, sort/filter, resolve and delete. */
function CommentPanel() {
  const doc = useEditor((s) => s.doc)
  const [query, setQuery] = useState('')
  const [pageId, setPageId] = useState('')
  const [author, setAuthor] = useState('')
  const authors = new Set((doc.comments ?? []).map((c) => c.author ?? uiText("You")))
  const term = query.toLowerCase().trim()
  const [showResolved, setShowResolved] = useState(false)
  const [sort, setSort] = useState<'new' | 'old'>('new')
  const [replyingId, setReplyingId] = useState<string | null>(null)
  const [replyDraft, setReplyDraft] = useState('')
  const comments = (doc.comments ?? [])
    .filter((c) => (!pageId || c.pageId === pageId) && (showResolved || !c.resolved))
    .filter((c) => !author || (c.author ?? uiText("You")) === author)
    .filter((c) => !term || [c.text, ...(c.replies ?? []).map((r) => r.text)].some((value) => value.toLowerCase().includes(term)))
    .sort((a, b) => (sort === 'new' ? b.createdAt - a.createdAt : a.createdAt - b.createdAt))
  const submitReply = (commentId: string) => {
    const trimmed = replyDraft.trim()
    if (trimmed) replyToComment(commentId, trimmed)
    setReplyingId(null)
    setReplyDraft('')
  }
  return (
    <>
      <Section title={uiText("Comments")}>
        <div className="comment-controls wide">
          <label className="search-chip">
            <Icon name="search" size={14} />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={uiText("Search")} aria-label={uiText("Search comments")} />
          </label>
          <SelectField label={uiText("Sort comments")} hideLabel value={sort} options={[['new', uiText("Newest first")], ['old', uiText("Oldest first")]]}
            onChange={(v) => setSort(v as 'new' | 'old')} />
          <SelectField label={uiText("Filter comments by author")} hideLabel value={author}
            options={[['', uiText("Anyone")], ...[...authors].map((name): [string, string] => [name, name])]} onChange={setAuthor} />
          <SelectField label={uiText("Filter comments by page")} hideLabel value={pageId}
            options={[['', uiText("Any page")], ...doc.pages.filter((p) => !p.divider).map((p): [string, string] => [p.id, p.name])]}
            onChange={setPageId} />
          <button className="icon-button" data-tooltip={uiText("Show resolved comments")} aria-label={uiText("Show resolved comments")}
            aria-pressed={showResolved} onClick={() => setShowResolved(!showResolved)}><Icon name="check" /></button>
        </div>
        {!comments.length && <div className="comment-hint wide">
          {term || author || pageId ? uiText("No matching comments") : uiText("Click anywhere on the canvas to place a new comment")}
        </div>}
        {comments.map((c) => (
          <div key={c.id} className={`comment-card wide${c.resolved ? ' is-resolved' : ''}`}>
            <div className="comment-text">{c.text}</div>
            {c.replies?.map((r, i) => (
              <div key={i} className="comment-reply">
                {r.author && <strong>{r.author} · </strong>}{r.text}
              </div>
            ))}
            <div className="comment-meta">
              {c.author && <span>{c.author} · </span>}{new Date(c.createdAt).toLocaleString(uiLocale, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
            </div>
            {replyingId === c.id ? (
              <form
                className="comment-reply-form"
                onSubmit={(e) => {
                  e.preventDefault()
                  submitReply(c.id)
                }}
              >
                <input
                  className="chip-input"
                  autoFocus
                  placeholder={uiText("Write a reply…")}
                  value={replyDraft}
                  onChange={(e) => setReplyDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      setReplyingId(null)
                      setReplyDraft('')
                    }
                  }}
                />
                <button type="submit" className="mini-btn">{uiText("Send")}</button>
              </form>
            ) : (
              <div className="comment-actions">
                <button className="mini-btn" onClick={() => { switchPage(c.pageId); focusComment(c.x, c.y) }}>{uiText("Show")}</button>
                <button
                  className="mini-btn"
                  onClick={() => {
                    setReplyingId(c.id)
                    setReplyDraft('')
                  }}
                >
                  {uiText("Reply")}
                </button>
                <button className="mini-btn" onClick={() => updateComment(c.id, { resolved: !c.resolved })}>
                  {c.resolved ? uiText("Reopen") : uiText("Resolve")}
                </button>
                <button className="mini-btn danger" onClick={() => deleteComment(c.id)}>{uiText("Delete")}</button>
              </div>
            )}
          </div>
        ))}
      </Section>
    </>
  )
}

/** Keep file actions in the same place across tools and selection changes. */
function PanelChrome() {
  const scale = useEditor((s) => s.camera.scale)
  const pageId = useEditor((s) => s.ui.pageId)
  const single = useEditor((s) => s.ui.selection.length === 1)
  const [sse, setSse] = useState(isSseConnected)
  useEffect(() => subscribeConnectionStatus(() => setSse(isSseConnected())), [])
  return (
    <header className="panel-head">
      <button className="paper-avatar" data-tooltip={sse ? uiText("MCP server live") : uiText("MCP server & endpoints")}
        aria-label={uiText("MCP Server")} onClick={() => toggleMcpPopover(true)}>
        <span className="doc-mark" />
      </button>
      <button className="zoom-head review-toggle" aria-label={label('Responsive preview', '响应式预览')}
        data-tooltip={label('Responsive preview & design review', '响应式预览和设计检查')} onClick={openDesignReview}>
        <Icon name="eye" size={17} />
      </button>
      <button className="zoom-head" data-tooltip={uiText("Zoom options")} aria-label={uiText("Zoom options")}
        onClick={(event) => {
          const rect = event.currentTarget.getBoundingClientRect()
          openZoomMenu(rect.right - 180, rect.bottom + 4)
        }}>
        {Math.round(scale * 100)}%
        <Icon name="chevron-down" size={14} />
      </button>
      <div className="share-group">
        <button aria-haspopup="menu" onClick={(event) => {
          const rect = event.currentTarget.getBoundingClientRect()
          openMenu(rect.right - 160, rect.bottom + 4, [
            { type: 'item', label: uiText("Copy file link"), onSelect: copyProjectLink },
            { type: 'item', label: uiText("Copy page link"), onSelect: () => copyPageLink(pageId) },
            { type: 'item', label: uiText("Copy selection link"), disabled: !single, onSelect: copySelectionLink },
            { type: 'item', label: uiText("Share to web…"), onSelect: openPublicShare },
          ])
        }}>{uiText("Share")}</button>
        <button data-tooltip={single ? uiText("Copy selection link") : uiText("Copy page link")} aria-label={uiText("Copy link")}
          onClick={copySelectionLink}><Icon name="link" size={15} /></button>
      </div>
    </header>
  )
}

function EmptyInspector({ phone = false }: { phone?: boolean }) {
  const title = phone ? label('Page', '页面') : uiText("Page")
  const reset = phone ? label('Reset page color', '还原页面颜色') : uiText("Reset page color")
  const page = useEditor((s) => s.doc.pages.find((p) => p.id === s.ui.pageId))
  const theme = useEditor((s) => s.ui.theme)
  const defaultBg = theme === 'dark' ? '#282828' : '#EEEEEE'
  return (
    <>
      <Section title={title} actions={page?.background && (
        <button className="icon-button" data-tooltip={reset} aria-label={reset}
          onClick={() => setPageBackground(undefined)}><Icon name="undo" size={14} /></button>
      )}>
        <ColorPickerField compact label={title} value={page?.background ?? defaultBg} fallback={defaultBg}
          onCommit={setPageBackground} />
      </Section>
      <PageMotionSection phone={phone} />
      <Section title="MCP">
        <button className="inspector-action wide" onClick={() => toggleMcpPopover(true)}>{phone ? label('Connect more agents', '连接更多智能体') : uiText("Connect more agents")}</button>
      </Section>
    </>
  )
}

export function Inspector({ phone = false }: { phone?: boolean }) {
  const tool = useEditor((s) => s.ui.tool)
  const selection = useEditor((s) => s.ui.selection)
  const doc = useEditor((s) => s.doc)
  const node = selection.length === 1 ? doc.nodes[selection[0]] : null
  const parent = node?.parentId ? doc.nodes[node.parentId] : null
  const scrollRef = useRef<HTMLDivElement>(null)
  const panel = tool === 'frame' || tool === 'comment' || tool === 'scale' ? tool : node?.id ?? (selection.length ? 'multi' : 'page')
  const [tab, setTab] = useState<InspectorTab>('style')
  useEffect(() => { scrollRef.current?.scrollTo(0, 0) }, [panel, tab])
  if (phone) {
    const single = node && tool !== 'frame' && tool !== 'comment' && tool !== 'scale'
    const title = tool === 'scale' ? label('Scale artwork', '等比缩放') : tool === 'frame' ? label('Frame', '画板') : tool === 'comment' ? label('Comments', '评论') :
      node?.kind === 'text' ? label('Text', '文字') : node?.name ?? label('Inspector', '检查器')
    const close = () => setUI({ compactPanel: null })
    return <aside className="pd-sheet pd-inspect" role="dialog" aria-modal aria-label={title}>
      <SheetHeading title={title} close={close} />
      {single && <Segments<InspectorTab> current={tab} change={setTab} choices={[
        ['style', label('Style', '样式')], ['layout', label('Layout', '布局')], ['effects', label('Effects', '效果')], ['code', label('Code', '代码')],
      ]} />}
      <div className="pd-scroll inspector-scroll" ref={scrollRef}>
        {tool === 'frame' ? <FramePanel /> : tool === 'comment' ? <CommentPanel /> : tool === 'scale' ? <ScalePanel /> :
          selection.length > 1 ? <><MultiTransform ids={selection} /><SelectionColors ids={selection} /><ExportSection /></> :
          node ? <NodeInspector key={node.id} node={node} parent={parent} tab={tab} /> : <EmptyInspector phone />}
      </div>
      <SheetActions done={close} />
    </aside>
  }
  return (
    <aside className="inspector" aria-label={uiText("Inspector")}>
      <PanelChrome />
      <div className="inspector-scroll" ref={scrollRef}>
        {tool === 'frame' ? (
          <FramePanel />
        ) : tool === 'comment' ? (
          <CommentPanel />
        ) : tool === 'scale' ? (
          <ScalePanel />
        ) : selection.length > 1 ? (
          <>
            <MultiTransform ids={selection} />
            <SelectionColors ids={selection} />
            <ExportSection />
          </>
        ) : node ? (
          <NodeInspector key={node.id} node={node} parent={parent} />
        ) : (
          <EmptyInspector />
        )}
      </div>
      <PanelResize side="right" />
    </aside>
  )
}
