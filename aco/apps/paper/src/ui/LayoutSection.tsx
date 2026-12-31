import { ui as uiText } from '../i18n'
import { useState } from 'react'
import { changeSizing, flipSelection, nodeIsLocked, layoutRect, resizeToFit, setSelectionFlex, setUI, toggleAbsolutePosition, updateNode, wrapInFlex, createSpacingToken, useEditor } from '../model/store'
import { label } from '../phone/controls'
import type { DocNode, FlexLayout, GridLayout, SizingMode } from '../model/types'
import { editableLayout, gridFromFrame } from '../../server/shared/autoLayout.mjs'
import { pinnedRect } from '../../server/shared/transform.mjs'
import { dropOverridden, editableGrid, marginKeys, marginPixels } from '../../server/shared/nodeCss.mjs'
import { useMeasuresVersion } from '../canvas/measure'
import { Icon } from './Icon'
import { showToast } from './Toast'
import { LabeledTextField, NumberField, Section, SelectField } from './InspectorFields'
import { openMenu } from './menuStore'

/** Paper pin grid: 3×3 constraint control — edge click pins that side; opposite edge → stretch; center → both centered. */
function PinGrid({
  x,
  y,
  onChange,
}: {
  x: NonNullable<DocNode['constraintsX']>
  y: NonNullable<DocNode['constraintsY']>
  onChange: (x: DocNode['constraintsX'], y: DocNode['constraintsY']) => void
}) {
  const active = (col: number, row: number) => {
    const xOn = (col === 0 && (x === 'left' || x === 'stretch')) || (col === 1 && x === 'center') || (col === 2 && (x === 'right' || x === 'stretch'))
    const yOn = (row === 0 && (y === 'top' || y === 'stretch')) || (row === 1 && y === 'center') || (row === 2 && (y === 'bottom' || y === 'stretch'))
    return xOn && yOn
  }
  const edgeX = (v: 'left' | 'right') => onChange(x === v ? 'left' : x === (v === 'left' ? 'right' : 'left') ? 'stretch' : v, y)
  const edgeY = (v: 'top' | 'bottom') => onChange(x, y === v ? 'top' : y === (v === 'top' ? 'bottom' : 'top') ? 'stretch' : v)
  const cells: { col: number; row: number; title: string; onClick: () => void }[] = [
    { col: 0, row: 0, title: label('Top left', '固定左上'), onClick: () => onChange('left', 'top') },
    { col: 1, row: 0, title: label('Pin top', '固定顶部'), onClick: () => edgeY('top') },
    { col: 2, row: 0, title: label('Top right', '固定右上'), onClick: () => onChange('right', 'top') },
    { col: 0, row: 1, title: label('Pin left', '固定左侧'), onClick: () => edgeX('left') },
    { col: 1, row: 1, title: label('Pin center', '固定居中'), onClick: () => onChange('center', 'center') },
    { col: 2, row: 1, title: label('Pin right', '固定右侧'), onClick: () => edgeX('right') },
    { col: 0, row: 2, title: label('Bottom left', '固定左下'), onClick: () => onChange('left', 'bottom') },
    { col: 1, row: 2, title: label('Pin bottom', '固定底部'), onClick: () => edgeY('bottom') },
    { col: 2, row: 2, title: label('Bottom right', '固定右下'), onClick: () => onChange('right', 'bottom') },
  ]
  return (
    <div className="pin-grid" role="group" aria-label={label('Constraints', '约束')}>
      {cells.map((cell) => (
        <button
          key={`${cell.col}-${cell.row}`}
          type="button"
          className={`pin-cell${active(cell.col, cell.row) ? ' is-active' : ''}`}
          title={cell.title}
          onClick={cell.onClick}
        >
          <span className="pin-mark" />
        </button>
      ))}
    </div>
  )
}

function PaddingFields({ layout, patch }: {
  layout: GridLayout | FlexLayout
  patch: (change: Partial<Pick<GridLayout, 'padding' | 'paddingSides' | 'paddingX' | 'paddingY'>>) => void
}) {
  const px = layout.paddingX ?? layout.padding
  const py = layout.paddingY ?? layout.padding
  const sides = layout.paddingSides
  return (
    <div className="padding-row wide">
      {sides ? (
        <div className="field-grid">
          {(['top', 'right', 'bottom', 'left'] as const).map((side) => (
            <NumberField key={side} label={label(side[0].toUpperCase() + side.slice(1), { top: '上', right: '右', bottom: '下', left: '左' }[side])}
              value={sides[side] ?? (side === 'top' || side === 'bottom' ? py : px)}
              onCommit={(v) => patch({ paddingSides: { ...sides, [side]: Math.max(0, v) } })} />
          ))}
        </div>
      ) : (
        <div className="field-grid">
          <NumberField label={label('Horizontal padding', '水平内边距')} icon={<Icon name="pad-x" size={14} />} value={px}
            onCommit={(v) => patch({ paddingX: Math.max(0, v) })} />
          <NumberField label={label('Vertical padding', '垂直内边距')} icon={<Icon name="pad-y" size={14} />} value={py}
            onCommit={(v) => patch({ paddingY: Math.max(0, v) })} />
        </div>
      )}
      <button className="icon-button" data-tooltip={label('Individual padding', '独立内边距')} aria-label={label('Individual padding', '独立内边距')}
        aria-pressed={!!sides} onClick={() => patch(sides
          ? { paddingX: sides.left ?? px, paddingY: sides.top ?? py, paddingSides: undefined }
          : { paddingSides: { top: py, right: px, bottom: py, left: px } })}>
        <Icon name="sides" />
      </button>
    </div>
  )
}

function GridSection({ grid, patchGrid }: { grid: GridLayout; patchGrid: (next: GridLayout | undefined) => void }) {
  const tracks = (axis: 'columns' | 'rows', input: string) => {
    const value = input.trim()
    if (value && !CSS.supports('grid-template-' + axis, value)) {
      showToast(axis === 'columns'
        ? uiText('Invalid grid columns. Try 1fr 1fr or repeat(3, 1fr)')
        : uiText('Invalid grid rows. Try 1fr 1fr or repeat(3, 1fr)'))
      return
    }
    patchGrid({ ...grid, [axis]: value || (axis === 'columns' ? '1fr' : undefined) })
  }
  const setPreset = (columns: string) => patchGrid({ ...grid, columns })
  return (
    <>
      <div className="grid-presets wide">
        <button type="button" className="mini-btn" onClick={() => setPreset('repeat(2, minmax(0, 1fr))')}>{label('2 cols', '2 列')}</button>
        <button type="button" className="mini-btn" onClick={() => setPreset('repeat(3, minmax(0, 1fr))')}>{label('3 cols', '3 列')}</button>
        <button type="button" className="mini-btn" onClick={() => setPreset('repeat(4, minmax(0, 1fr))')}>{label('4 cols', '4 列')}</button>
        <button type="button" className="mini-btn" onClick={() => setPreset('repeat(auto-fit, minmax(120px, 1fr))')}>{label('Auto', '自动')}</button>
      </div>
      <LabeledTextField label={label('Columns', '列模板')} wide value={grid.columns} onCommit={(v) => tracks('columns', v)} />
      <LabeledTextField label={label('Rows', '行模板')} wide value={grid.rows ?? ''} placeholder="auto" onCommit={(v) => tracks('rows', v)} />
      <NumberField label={label('Col gap', '列间距')} value={grid.columnGap} onCommit={(v) => patchGrid({ ...grid, columnGap: Math.max(0, v) })} />
      <NumberField label={label('Row gap', '行间距')} value={grid.rowGap} onCommit={(v) => patchGrid({ ...grid, rowGap: Math.max(0, v) })} />
      <NumberField label={label('Padding', '内边距')} value={grid.padding} onCommit={(v) => patchGrid({ ...grid, padding: Math.max(0, v), paddingX: undefined, paddingY: undefined, paddingSides: undefined })} />
      <PaddingFields layout={grid} patch={(fields) => patchGrid({ ...grid, ...fields })} />
      <SelectField
        label={label('Auto flow', '排列顺序')}
        value={grid.autoFlow ?? 'row'}
        options={[['row', label('Row', '按行')], ['column', label('Column', '按列')], ['dense', label('Dense', '按行紧凑')], ['column dense', label('Column dense', '按列紧凑')]]}
        onChange={(v) => patchGrid({ ...grid, autoFlow: v === 'row' ? undefined : (v as GridLayout['autoFlow']) })}
      />
      <SelectField
        label={label('Justify', '水平对齐')}
        value={grid.justifyItems ?? 'stretch'}
        options={[['stretch', label('Stretch', '拉伸')], ['start', label('Start', '起点')], ['center', label('Center', '居中')], ['end', label('End', '终点')]]}
        onChange={(v) => patchGrid({ ...grid, justifyItems: v === 'stretch' ? undefined : (v as GridLayout['justifyItems']) })}
      />
      <SelectField
        label={label('Align', '垂直对齐')}
        value={grid.alignItems ?? 'stretch'}
        options={[['stretch', label('Stretch', '拉伸')], ['start', label('Start', '起点')], ['center', label('Center', '居中')], ['end', label('End', '终点')]]}
        onChange={(v) => patchGrid({ ...grid, alignItems: v === 'stretch' ? undefined : (v as GridLayout['alignItems']) })}
      />
    </>
  )
}

interface LayoutProps {
  node: DocNode
  parent: DocNode | null
}

function MarginFields({ node }: { node: DocNode }) {
  const individual = marginKeys.some(key => node.css?.[key] != null)
  const values = marginPixels(node)
  const toggle = label('Individual margins', '独立外边距')
  const captions = [label('Top margin', '上外边距'), label('Right margin', '右外边距'), label('Bottom margin', '下外边距'), label('Left margin', '左外边距')]
  const uniform = (v: number) => updateNode(node.id, { margin: v || undefined, css: dropOverridden(node.css, { margin: 0 }) })
  return (
    <div className="padding-row wide">
      {individual ? <div className="field-grid">
        {marginKeys.map((key, i) => {
          const raw = node.css?.[key]
          const set = (value: string) => updateNode(node.id, { css: { ...node.css, [key]: value } })
          if (raw && !/^-?[\d.]+px$/.test(raw)) {
            return <LabeledTextField key={key} label={captions[i]} value={raw} onCommit={value => {
              const v = value.trim().toLowerCase()
              if (/^(?:auto|-?(?:\d+\.?\d*|\.\d+)(?:px|%|em|rem|vw|vh|ch)?)$/.test(v)) set(Number.isFinite(Number(v)) ? v + 'px' : v)
              else if (!v) set('0px')
              else showToast(label('Use a length, percentage or auto', '请输入长度、百分比或 auto'))
            }} />
          }
          return <NumberField key={key} label={captions[i]} value={values[i]} onCommit={v => set(v + 'px')} />
        })}
      </div> : <NumberField label={label('Margin', '外边距')} value={node.margin ?? 0} onCommit={uniform} />}
      <button className="icon-button" data-tooltip={toggle} aria-label={toggle} aria-pressed={individual}
        onClick={() => {
          if (individual) return uniform(values[0])
          const css = { ...node.css }
          marginKeys.forEach((key, i) => { css[key] = values[i] + 'px' })
          updateNode(node.id, { margin: undefined, css })
        }}><Icon name="sides" /></button>
    </div>
  )
}

function ChildLayout({ node, parent }: LayoutProps) {
  const patch = (values: Partial<DocNode>) => updateNode(node.id, values)
  const placement = (key: 'gridColumn' | 'gridRow', input: string) => {
    const value = input.trim() || undefined
    if (value && !CSS.supports(key === 'gridColumn' ? 'grid-column' : 'grid-row', value)) {
      showToast(label('Invalid grid position. Try 1, 2 / 4 or span 2', '网格位置无效，试试 1、2 / 4 或 span 2'))
      return
    }
    patch(key === 'gridColumn' ? { gridColSpan: undefined, gridColumn: value } : { gridRowSpan: undefined, gridRow: value })
  }
  const alignOptions: Array<[string, string]> = [['auto', label('Inherit', '继承')], ['start', label('Start', '起点')], ['center', label('Center', '居中')], ['end', label('End', '终点')], ['stretch', label('Stretch', '拉伸')]]
  return (
    <>
      {(['minWidth', 'maxWidth', 'minHeight', 'maxHeight'] as const).map((key, i) => (
        <LabeledTextField key={key} label={label(['Min W', 'Max W', 'Min H', 'Max H'][i], ['最小宽度', '最大宽度', '最小高度', '最大高度'][i])}
          value={node.css?.[key] ?? ''} placeholder={i % 2 ? label('None', '不限') : label('Auto', '自动')}
          onCommit={(value) => {
            const raw = value.trim().toLowerCase()
            const css = { ...node.css }
            if (!raw || raw === 'none' || raw === 'auto') delete css[key]
            else if (/^(?:\d+\.?\d*|\.\d+)(?:px|%|em|rem|vw|vh|ch)?$/.test(raw)) css[key] = Number.isFinite(Number(raw)) ? raw + 'px' : raw
            else { showToast(label('Use a positive length, a percentage or leave it empty', '请输入正数长度、百分比或留空')); return }
            patch({ css: Object.keys(css).length ? css : undefined })
          }} />
      ))}
      {parent?.grid && !node.absoluteInFlex && (
        <>
          <NumberField label={label('Col span', '跨列数')} value={node.gridColSpan ?? 1} onCommit={(v) => patch({ gridColumn: undefined, gridColSpan: v > 1 ? Math.round(v) : undefined })} />
          <NumberField label={label('Row span', '跨行数')} value={node.gridRowSpan ?? 1} onCommit={(v) => patch({ gridRow: undefined, gridRowSpan: v > 1 ? Math.round(v) : undefined })} />
          <LabeledTextField label={label('Col', '列位置')} value={node.gridColumn ?? ''} placeholder="auto" onCommit={(v) => placement('gridColumn', v)} />
          <LabeledTextField label={label('Row', '行位置')} value={node.gridRow ?? ''} placeholder="auto" onCommit={(v) => placement('gridRow', v)} />
          <SelectField label={label('Justify self', '水平对齐')} value={node.css?.justifySelf ?? 'auto'} options={alignOptions}
            onChange={v => {
              const css = { ...node.css }
              delete css.placeSelf
              if (v === 'auto') delete css.justifySelf
              else css.justifySelf = v
              patch({ css })
            }} />
          <SelectField label={label('Align self', '垂直对齐')} value={node.css?.alignSelf ?? node.alignSelf ?? 'auto'} options={alignOptions}
            onChange={v => {
              const css = { ...node.css }
              delete css.alignSelf
              delete css.placeSelf
              patch({ css, alignSelf: v === 'auto' ? undefined : v as DocNode['alignSelf'] })
            }} />
        </>
      )}

      {parent?.layout && !node.absoluteInFlex && (
        <>
          <label className="clip-row wide">
            <input type="checkbox" checked={(node.flexShrink ?? (node.sizing?.[parent.layout.direction === 'row' ? 'w' : 'h'] === 'fixed' ? 0 : 1)) > 0}
              onChange={(e) => patch({ flexShrink: e.target.checked ? 1 : 0 })} />
            {label('Shrink to fit', '允许收缩')}
          </label>
          <SelectField
            label={label('Align', '单项对齐')}
            value={node.alignSelf ?? 'auto'}
            options={alignOptions}
            onChange={(v) => patch({ alignSelf: v === 'auto' ? undefined : (v as DocNode['alignSelf']) })}
          />
        </>
      )}

      {(parent?.layout || parent?.grid) && !node.absoluteInFlex && <MarginFields node={node} />}
      {parent && (node.absoluteInFlex || (!parent.layout && !parent.grid)) && (
        <>
          <PinGrid
            x={node.constraintsX ?? 'left'}
            y={node.constraintsY ?? 'top'}
            onChange={(cx, cy) =>
              patch({
                constraintsX: cx === 'left' ? undefined : cx,
                constraintsY: cy === 'top' ? undefined : cy,
              })
            }
          />
          <SelectField
            label={label('Horizontal', '水平')}
            value={node.constraintsX ?? 'left'}
            options={[['left', label('Left', '左侧')], ['center', label('Center', '居中')], ['right', label('Right', '右侧')], ['stretch', label('Stretch', '拉伸')]]}
            onChange={(v) => patch({ constraintsX: v === 'left' ? undefined : (v as DocNode['constraintsX']) })}
          />
          <SelectField
            label={label('Vertical', '垂直')}
            value={node.constraintsY ?? 'top'}
            options={[['top', label('Top', '顶部')], ['center', label('Center', '居中')], ['bottom', label('Bottom', '底部')], ['stretch', label('Stretch', '拉伸')]]}
            onChange={(v) => patch({ constraintsY: v === 'top' ? undefined : (v as DocNode['constraintsY']) })}
          />
        </>
      )}
    </>
  )
}

function Dimension({ node, parent, axis }: LayoutProps & { axis: 'w' | 'h' }) {
  const width = axis === 'w'
  const sizing = width ? label('Width sizing', '宽度模式') : label('Height sizing', '高度模式')
  const stretched = (width ? node.constraintsX : node.constraintsY) === 'stretch'
  const rect = stretched ? (layoutRect(node.id) ?? node) : node
  const value = width ? rect.width : rect.height
  const hug = width ? 'hugW' : 'hugH'
  const auto = width ? 'widthAuto' : 'heightAuto'
  const inFlow = !!(parent?.layout || parent?.grid) && !node.absoluteInFlex
  const mode = (inFlow ? node.sizing?.[axis] : undefined) ?? (node[auto] || node.layout?.[hug] ? 'hug' : 'fixed')
  const canFit = !!(node.layout || node.grid) || node.kind === 'text' || node.children.length > 0
  const resize = (next: SizingMode) => changeSizing(node.id, axis, next)
  return (
    <div className="dimension">
      <NumberField label={width ? 'W' : 'H'} value={value} disabled={mode !== 'fixed'}
        placeholder={mode === 'hug' ? label('Fit', '适应') : label('Fill', '填满')}
        onCommit={(v) => changeSizing(node.id, axis, 'fixed', Math.max(1, v))} />
      <button className="dimension-menu" aria-label={sizing} data-tooltip={sizing}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect()
          openMenu(r.left, r.bottom + 3, [
            { type: 'item', label: label('Fixed', '固定尺寸'), checked: mode === 'fixed', onSelect: () => resize('fixed') },
            { type: 'item', label: label('Fit', '适应内容'), checked: mode === 'hug', disabled: !canFit, onSelect: () => resize('hug') },
            { type: 'item', label: label('Fill', '填满容器'), checked: mode === 'fill', disabled: !inFlow, onSelect: () => resize('fill') },
            { type: 'separator' },
            { type: 'item', label: label('Lock aspect ratio', '锁定宽高比'), checked: node.ratioLocked,
              onSelect: () => updateNode(node.id, { ratioLocked: !node.ratioLocked }) },
          ])
        }}>
        <Icon name={node.ratioLocked ? 'lock' : 'chevron-down'} size={12} />
      </button>
    </div>
  )
}

const alignments = ['start', 'center', 'end'] as const

function FlexEditor({ layout, onChange }: { layout: FlexLayout; onChange: (layout: FlexLayout) => void }) {
  const tokens = useEditor(s => s.doc.tokens)?.filter(t => t.type === 'spacing') ?? []
  const patch = (values: Partial<FlexLayout>) => onChange({ ...layout, ...values })
  const column = layout.direction === 'column'
  const [advanced, setAdvanced] = useState(false)
  return (
    <>
      <div className="flex-settings wide">
        <div className="flex-matrix" data-column={column} role="group" aria-label={label('Flex alignment', '自动布局对齐')}>
          {alignments.map((y, row) => alignments.map((x, col) => {
            const mainAlign = column ? y : x
            const crossAlign = column ? x : y
            const name = label(`${['Top', 'Center', 'Bottom'][row]} ${['left', 'center', 'right'][col]}`,
              [['左上', '中上', '右上'], ['靠左', '居中', '靠右'], ['左下', '中下', '右下']][row][col])
            return (
              <button key={name} aria-label={name} data-tooltip={name}
                aria-pressed={layout.mainAlign === mainAlign && layout.crossAlign === crossAlign}
                onClick={() => patch({ mainAlign, crossAlign })}>
                <span />
              </button>
            )
          }))}
        </div>
        <div className="flex-options">
          <div className="flex-direction">
            <div className="toggle-group">
              {(['column', 'row'] as const).map((direction) => (
                <button key={direction} aria-label={direction === 'column' ? label('Vertical', '垂直排列') : label('Horizontal', '水平排列')}
                  aria-pressed={layout.direction === direction} onClick={() => patch({ direction })}>
                  <Icon name={direction === 'column' ? 'down' : 'right'} />
                </button>
              ))}
            </div>
            <button className="icon-button" aria-label={label('Wrap', '自动换行')} data-tooltip={label('Wrap', '自动换行')} aria-pressed={!!layout.wrap}
              onClick={() => patch({ wrap: !layout.wrap, alignContent: layout.alignContent ?? 'start' })}><Icon name="wrap" /></button>
          </div>
          <div className="flex-direction">
            <NumberField label={label('Gap', '间距')} icon={<Icon name="gap" size={14} />} value={layout.gap}
              disabled={layout.mainAlign.startsWith('space-')} placeholder={uiText("Auto")}
              onCommit={(v) => patch({ gap: v, gapToken: undefined })} />
            <button className="icon-button" aria-label={label('Space between', '两端对齐')} data-tooltip={label('Space between', '两端对齐')}
              aria-pressed={layout.mainAlign === 'space-between'}
              onClick={() => patch({ mainAlign: layout.mainAlign === 'space-between' ? 'start' : 'space-between' })}>
              <Icon name="gap" />
            </button>
          </div>
          <div className="flex-direction">
            {layout.wrap ? <NumberField label={column ? label('Col gap', '列间距') : label('Row gap', '行间距')} value={layout.wrapGap ?? Math.max(0, layout.gap)}
              onCommit={(v) => patch({ wrapGap: Math.max(0, v) })} /> : <span />}
            <button className="icon-button" aria-label={label('More flex options', '更多自动布局选项')} data-tooltip={label('More flex options', '更多自动布局选项')}
            aria-pressed={advanced} onClick={() => setAdvanced(!advanced)}><Icon name="more" /></button>
          </div>
        </div>
      </div>
      <PaddingFields layout={layout} patch={patch} />
      {advanced && (
        <>
          <SelectField wide label={label('Gap token', '间距变量')} value={layout.gapToken ?? ''}
            options={[['', label('Custom', '自定义')], ...tokens.map(t => [t.id, `${t.name} · ${t.value}px`] as [string, string]), ['new', label('+ Save current gap', '+ 保存当前间距')]]}
            onChange={(id) => {
              if (id === 'new') { createSpacingToken(); return }
              const token = tokens.find(t => t.id === id)
              patch({ gap: token ? Number.parseFloat(token.value) : layout.gap, gapToken: token?.id })
            }} />
          <SelectField label={label('Main', '主轴')} value={layout.mainAlign}
            options={[['start', label('Start', '起点')], ['center', label('Center', '居中')], ['end', label('End', '终点')], ['space-between', label('Space between', '两端对齐')], ['space-around', label('Space around', '环绕分布')], ['space-evenly', label('Space evenly', '均匀分布')]]}
            onChange={(v) => patch({ mainAlign: v as FlexLayout['mainAlign'] })} />
          <SelectField label={label('Cross', '交叉轴')} value={layout.crossAlign}
            options={[['start', label('Start', '起点')], ['center', label('Center', '居中')], ['end', label('End', '终点')], ['stretch', label('Stretch', '拉伸')], ['baseline', label('Baseline', '基线')], ['baseline-last', label('Last baseline', '末行基线')]]}
            onChange={(v) => patch({ crossAlign: v as FlexLayout['crossAlign'] })} />
          <NumberField label={label('Padding', '内边距')} value={layout.padding}
            onCommit={(v) => patch({ padding: Math.max(0, v), paddingX: undefined, paddingY: undefined, paddingSides: undefined })} />
          {layout.wrap && (
            <>
            <label className="clip-row wide">
              <input type="checkbox" checked={layout.wrapGap === undefined}
                onChange={(e) => patch({ wrapGap: e.target.checked ? undefined : Math.max(0, layout.gap) })} />
              {label('Match row and column gaps', '行列间距相同')}
            </label>
            <SelectField label={label('Lines', '多行对齐')} value={layout.alignContent ?? 'stretch'}
              options={[['start', label('Start', '起点')], ['center', label('Center', '居中')], ['end', label('End', '终点')], ['space-between', label('Space between', '两端对齐')], ['space-around', label('Space around', '环绕分布')], ['space-evenly', label('Space evenly', '均匀分布')], ['stretch', label('Stretch', '拉伸')]]}
              onChange={(v) => patch({ alignContent: v as FlexLayout['alignContent'] })} />
            </>
          )}
        </>
      )}
    </>
  )
}

export function LayoutSection({ node, parent, alignment, phone }: LayoutProps & { alignment: React.ReactNode; phone?: boolean }) {
  useMeasuresVersion()
  const locked = useEditor(s => nodeIsLocked(s.doc, node.id))
  const [more, setMore] = useState(false)
  const frame = node.kind === 'frame'
  const positioned = !!(parent?.layout || parent?.grid)
  const inFlow = positioned && !node.absoluteInFlex
  const box = inFlow ? layoutRect(node.id) : null
  const parentBox = parent && (inFlow || node.constraintsX || node.constraintsY) ? layoutRect(parent.id) : null
  const local = !inFlow && parent && parentBox ? pinnedRect(node, parent, parentBox) : node
  const patch = (values: Partial<DocNode>) => updateNode(node.id, values)
  const layout = editableLayout(node)
  const toggleFlex = () => setSelectionFlex(!node.layout)
  const toggleGrid = () => node.grid ? setSelectionFlex(false) : patch(gridFromFrame(node))
  const title = (
    <button className="section-menu" aria-haspopup="menu" onClick={(e) => {
      const r = e.currentTarget.getBoundingClientRect()
      openMenu(r.left, r.bottom + 3, [
        { type: 'item', label: label('Alignment and constraints', '对齐与约束'), checked: more, onSelect: () => setMore(!more) },
        { type: 'item', label: label('Lock aspect ratio', '锁定宽高比'), checked: node.ratioLocked, onSelect: () => patch({ ratioLocked: !node.ratioLocked }) },
        { type: 'item', label: label('Lock layer', '锁定图层'), hotkey: '⇧⌘L', checked: node.locked, onSelect: () => patch({ locked: !node.locked }) },
        ...(frame ? [
          { type: 'separator' as const },
          { type: 'item' as const, label: label('Flex', '弹性布局'), checked: !!node.layout, onSelect: toggleFlex },
          { type: 'item' as const, label: label('Grid', '网格布局'), checked: !!node.grid, onSelect: toggleGrid },
          { type: 'item' as const, label: label('Auto height', '自动高度'), disabled: !layout && !node.grid && !node.children.length, checked: !!(node.heightAuto || layout?.hugH), onSelect: () => changeSizing(node.id, 'h', node.heightAuto || layout?.hugH ? 'fixed' : 'hug') },
        ] : []),
      ])
    }}>{label('Layout', '布局')}<Icon name="chevron-down" size={13} /></button>
  )
  return (
    <Section title={title} actions={frame && (
      <button className="icon-button" data-tooltip={label('Resize to fit', '适应内容大小')} aria-label={label('Resize to fit', '适应内容大小')}
        disabled={!node.children.length && !node.layout} onClick={resizeToFit}><Icon name="fit" /></button>
    )}>
      <div className="layout-grid wide">
        <NumberField label="X" disabled={inFlow} value={box && parentBox ? box.x - parentBox.x : local.x} onCommit={(v) => patch({ x: node.x + v - local.x })} />
        <NumberField label="Y" disabled={inFlow} value={box && parentBox ? box.y - parentBox.y : local.y} onCommit={(v) => patch({ y: node.y + v - local.y })} />
        <NumberField label={label('Rotation', '旋转')} icon={<Icon name="angle" size={14} />} suffix="°" value={node.rotation ?? 0}
          onCommit={(v) => patch({ rotation: ((v % 360) + 360) % 360 || undefined })} />
        <Dimension node={node} parent={parent} axis="w" />
        <Dimension node={node} parent={parent} axis="h" />
        <div className="toggle-group transforms">
          <button data-tooltip={label('Rotate 90°', '旋转 90°')} aria-label={label('Rotate 90°', '旋转 90°')}
            onClick={() => patch({ rotation: ((node.rotation ?? 0) + 90) % 360 })}><Icon name="rotate" size={15} /></button>
          <button data-tooltip={label('Flip horizontal (⇧H)', '水平翻转 (⇧H)')} aria-label={label('Flip horizontal', '水平翻转')} aria-pressed={!!node.flipX}
            onClick={() => flipSelection('h')}><Icon name="flip-h" size={16} /></button>
          <button data-tooltip={label('Flip vertical (⇧V)', '垂直翻转 (⇧V)')} aria-label={label('Flip vertical', '垂直翻转')} aria-pressed={!!node.flipY}
            onClick={() => flipSelection('v')}><Icon name="flip-v" size={16} /></button>
        </div>
      </div>
      {more && <>{alignment}<ChildLayout node={node} parent={parent} /></>}
      {!frame && <button className="inspector-action wide" onClick={wrapInFlex}>
        {label('Wrap in flex', '添加自动布局')} <span className="menu-hotkey">⇧ A</span>
      </button>}
      {positioned && (
        <label className="clip-row wide">
          <input type="checkbox" checked={!!node.absoluteInFlex} onChange={toggleAbsolutePosition} />
          {label('Absolute position', '绝对定位')} <span>⌥ P</span>
        </label>
      )}
      {frame && (
        <>
          <div className="layout-subhead wide">
            {node.grid ? label('Grid', '网格') : label('Auto layout', '自动布局')}
            <button className="icon-button" aria-label={node.grid ? label('Remove grid', '移除网格') : node.layout ? label('Remove flex', '移除自动布局') : label('Add flex', '添加自动布局')}
              onClick={node.grid ? toggleGrid : toggleFlex}>
              <Icon name={node.grid || node.layout ? 'minus' : 'plus'} />
            </button>
          </div>
          {phone && (layout || node.grid) && !locked && (
            <button className="inspector-action wide pd-space-action"
              onClick={() => setUI({ tool: 'select', compactPanel: null, touchSpacing: 'single' })}>
              <Icon name="gap" size={18} /> {label('Adjust spacing on canvas', '在画布上调整间距')}
            </button>
          )}
          {node.grid && <GridSection grid={editableGrid(node.grid)} patchGrid={(grid) => patch({ grid })} />}
          {layout && <FlexEditor layout={layout} onChange={(layout) => patch({ layout })} />}
          <label className="clip-row wide">
            <input type="checkbox" checked={!!node.clip} onChange={(e) => patch({ clip: e.target.checked })} />
            {label('Clip content', '裁切内容')} <span>⌥ C</span>
          </label>
        </>
      )}
    </Section>
  )
}
