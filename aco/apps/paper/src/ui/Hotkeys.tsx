import { ui as uiText } from '../i18n'
import { useState } from 'react'
import { chinese, label } from '../phone/controls'
import { setNudgeAmounts, toggleHotkeys, toggleNudgeSettings, useEditor } from '../model/store'

const GROUPS: { title: string; zh: string; items: [string, string, string][] }[] = [
  {
    title: uiText("Tools"), zh: '工具',
    items: [
      ['V', 'Move', '移动'],
      ['K', 'Scale artwork', '等比缩放'],
      [uiText("Arrows"), 'Nudge, reorder layout items or pan an empty canvas', '微移、调整布局顺序或平移空白画布'],
      [uiText("⌘ + arrows"), 'Resize selection', '调整所选图层尺寸'],
      ['⌘⌥ ↑ / ⌘⌥ ↓', 'Bring forward / send backward', '上移一层 / 下移一层'],
      [uiText("H / Space"), 'Pan', '平移'],
      ['F / A', 'Frame', '画板'],
      ['R', 'Rectangle', '矩形'],
      ['O', 'Ellipse', '椭圆'],
      ['L', 'Line', '直线'],
      ['P', 'Pen', '钢笔'],
      ['T', 'Text', '文本'],
      ['C', 'Comment', '评论'],
      ['Z / ⌥Z', 'Hold and click to zoom in / out', '按住并点击放大 / 缩小'],
      ['S', 'Shaders gallery', '着色器库'],
      ['⇧⌘I', 'Create image', '生成图片'],
      ['⇧⌘K', 'Upload image', '上传图片'],
      ['⇧⌘J', 'Generate SVG with AI', 'AI 生成 SVG'],
      ['I', 'Pick canvas color', '拾取画布颜色'],
      ['⌥I', 'Pick screen color', '拾取屏幕颜色'],
      ['⌥', 'Measure', '测量间距'],
    ],
  },
  {
    title: uiText("Edit & Code"), zh: '编辑与代码',
    items: [
      ['⌘Z / ⇧⌘Z', 'Undo / redo', '撤销 / 重做'],
      ['⌘X / ⌘C / ⌘V', 'Cut / copy / paste (HTML/SVG/Image)', '剪切 / 复制 / 粘贴 HTML、SVG 或图片'],
      ['⇧⌘V', 'Paste over', '粘贴到原位置'],
      ['⇧⌘R', 'Paste to replace', '粘贴并替换'],
      ['⌥⌘C / ⌥⌘V', 'Copy / paste styles', '复制 / 粘贴样式'],
      ['⌘D', 'Duplicate', '创建副本'],
      [uiText("⌥ drag"), 'Duplicate by dragging', '拖动复制'],
      ['⌘G / ⇧⌘G', 'Group / ungroup', '编组 / 取消编组'],
      ['⇧F', 'Frame selection', '将所选内容放入画板'],
      ['⌫', 'Delete', '删除'],
      ['⌥J', 'Copy as JSX', '复制为 JSX'],
      ['⌥T', 'Copy as Tailwind', '复制为 Tailwind'],
      ['⌥R', 'Copy as React CSS', '复制为 React CSS'],
      ['⌥⌘I', 'Import HTML / CSS', '导入 HTML / CSS'],
      ['⇧⌘C', 'Copy selection as PNG', '将所选内容复制为 PNG'],
      ['⌘E / ⇧⌘E', 'Export selection as PNG', '将所选内容导出为 PNG'],
    ],
  },
  {
    title: uiText("Components & Transform"), zh: '组件与变换',
    items: [
      ['⌘K', 'Create component', '创建组件'],
      ['⌥⌘K', 'Create instance', '创建实例'],
      ['⌥⌘B', 'Detach instance', '分离实例'],
      ['⇧H / ⇧V', 'Flip horizontal / vertical', '水平 / 垂直翻转'],
    ],
  },
  {
    title: uiText("Selection"), zh: '选择',
    items: [
      ['Tab / ⇧Tab', 'Next / previous sibling', '下一个 / 上一个同级图层'],
      ['Enter', 'Enter child', '进入子级'],
      ['Esc', 'Parent / deselect', '选择父级 / 取消选择'],
      ['⌘A', 'Select all siblings', '选择所有同级图层'],
      ['⇧⌘A', 'Select other siblings', '反选同级图层'],
      ['N / ⇧N', 'Next / previous artboard', '下一块 / 上一块画板'],
      ['PageUp / PageDown', 'Previous / next page', '上一页 / 下一页'],
      [uiText("Double-click"), 'Rename / edit path / toggle smooth', '重命名、编辑路径或切换平滑节点'],
    ],
  },
  {
    title: uiText("Arrange & Alignment"), zh: '排列与对齐',
    items: [
      ['[ / ]', 'To back / front', '置底 / 置顶'],
      ['⌘[ / ⌘]', 'Backward / forward', '下移一层 / 上移一层'],
      ['⇧⌘L', 'Lock / unlock', '锁定 / 解锁'],
      ['⇧⌘H', 'Hide / show layers', '隐藏 / 显示图层'],
      ['⌘⇧⌥L', 'Unlock all', '解锁全部图层'],
      ['⇧X', 'Swap fill & stroke', '交换填充与描边'],
      ['0–9', 'Opacity', '不透明度'],
      ['⌥A / ⌥D / ⌥W / ⌥S', 'Align left / right / top / bottom', '左 / 右 / 顶部 / 底部对齐'],
      ['⌥H / ⌥V', 'Center horizontally / vertically', '水平 / 垂直居中'],
      ['⌥⇧H / ⌥⇧V', 'Distribute horizontally / vertically', '水平 / 垂直均分'],
    ],
  },
  {
    title: uiText("Layout & Panels"), zh: '布局与面板',
    items: [
      ['⇧A', 'Add auto layout', '添加自动布局'],
      ['⌥⇧A', 'Remove auto layout', '移除自动布局'],
      ['⌥P', 'Toggle absolute position', '切换绝对定位'],
      ['⌥C', 'Toggle clip content', '切换裁剪内容'],
      ['⌥⇧⌘R / ⌥⇧⌘F', 'Hug / fill', '适应内容 / 填满容器'],
      ['⌘P / ⌘/', 'Command Palette', '命令面板'],
      ['⌘. / ⌘\\', 'Hide / show UI', '隐藏 / 显示界面'],
      ['⇧⌘D', 'Show dashboard', '显示文件主页'],
      ['⌥⌘R', 'Export video (non-text layer)', '导出视频（非文字图层）'],
      ['⌘⇧\\', 'Collapse / expand left panel', '收起 / 展开左侧面板'],
      ['⌥1', 'Show layers', '显示图层'],
      ['⇧G', 'Toggle guides', '显示 / 隐藏辅助线'],
      ['⇧C', 'Toggle comments', '显示 / 隐藏评论'],
      ['⌥2', 'Light / Dark theme', '浅色 / 深色模式'],
      ['⌘O / ⌘N', 'Browse files / New file', '浏览文件 / 新建文件'],
      ['⌃⇧?', 'Keyboard shortcuts', '键盘快捷键'],
    ],
  },
  {
    title: uiText("View & Text"), zh: '视图与文字',
    items: [
      ['+ / −', 'Zoom in / out', '放大 / 缩小'],
      ['⇧0 / ⇧1 / ⇧2', '100% / fit / zoom to selection', '原始大小 / 适应画布 / 缩放到选中内容'],
      [uiText("Space + drag"), 'Pan canvas', '平移画布'],
      ['⌘B / ⌘I', 'Bold / Italic', '粗体 / 斜体'],
      ['⌘⇧. / ⌘⇧,', 'Font size +/−', '增大 / 减小字号'],
      ['⌥⇧. / ⌥⇧,', 'Line height +/−', '增大 / 减小行高'],
      ['⌥. / ⌥,', 'Letter spacing +/−', '增大 / 减小字距'],
      ['⌘⌥. / ⌥,', 'Weight +/−', '增加 / 减小字重'],
    ],
  },
]

const compact = (text: string) => text.normalize('NFKC').toLowerCase().replace(/\s/g, '')

// Accept typed modifier names, in any order, as well as the symbols on the keycaps.
function chord(text: string) {
  const keys = compact(text)
    .replace(/command|control|cmd|ctrl|meta|⌃/g, '⌘')
    .replace(/option|alt/g, '⌥')
    .replace(/shift/g, '⇧')
    .replace(/([⌘⌥⇧])\+/g, '$1')
  const modifiers = keys.match(/^[⌘⌥⇧]+/)?.[0] ?? ''
  return [...modifiers].sort().join('') + keys.slice(modifiers.length)
}

export function HotkeysDialog() {
  return useEditor((s) => s.ui.hotkeysVisible) ? <ShortcutList /> : null
}

function ShortcutList() {
  const [query, setQuery] = useState('')
  const zh = chinese()
  const q = compact(query)
  const key = chord(q)
  const title = label('Keyboard shortcuts', '键盘快捷键')
  const search = label('Search shortcuts', '搜索快捷键')
  const groups = GROUPS.map((group) => ({
    ...group,
    items: q ? group.items.filter(([keys, en, cn]) =>
      compact(en).includes(q) || compact(cn).includes(q) || compact(uiText(en)).includes(q) ||
      keys.split(' / ').some((part) => chord(part) === key || (key.length === 1 && chord(part).includes(key)))
    ) : group.items,
  })).filter((group) => group.items.length > 0)
  return (
    <div className="hotkeys-overlay" onClick={toggleHotkeys}>
      <div className="hotkeys-panel" role="dialog" aria-label={title} onClick={(event) => event.stopPropagation()}>
        <header className="hotkeys-head">
          <span>{title}</span>
          <input
            className="hotkeys-search"
            aria-label={search}
            placeholder={search}
            value={query}
            autoFocus={!window.matchMedia('(any-pointer: coarse)').matches}
            onChange={(e) => setQuery(e.target.value)}
          />
          <button className="hotkeys-close" onClick={toggleHotkeys} aria-label={label('Close', '关闭')}>×</button>
        </header>
        <div className="hotkeys-grid">
          {!groups.length && <span role="status">{label('No matching shortcuts', '没有匹配的快捷键')}</span>}
          {groups.map((group) => (
            <section key={group.title} className="hotkeys-group">
              <h4>{zh ? group.zh : group.title}</h4>
              <ul>
                {group.items.map(([keys, en, cn]) => (
                  <li key={keys}>
                    <span>{label(en, cn)}</span>
                    <kbd>{keys}</kbd>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      </div>
    </div>
  )
}

export function NudgeDialog() {
  const visible = useEditor((s) => s.ui.nudgeSettingsVisible)
  const amounts = useEditor((s) => s.ui.nudgeAmounts)
  if (!visible) return null
  const commit = (index: 0 | 1, value: number) => {
    const next: [number, number] = [amounts[0], amounts[1]]
    next[index] = value
    setNudgeAmounts(next[0], next[1])
  }
  return (
    <div className="hotkeys-overlay" onClick={toggleNudgeSettings}>
      <div className="hotkeys-panel nudge-panel" onClick={(event) => event.stopPropagation()}>
        <header className="hotkeys-head">
          <span>{label('Nudge amount', '微移距离')}</span>
          <button className="hotkeys-close" onClick={toggleNudgeSettings} aria-label={label('Close', '关闭')}>×</button>
        </header>
        <div className="nudge-fields">
          <label className="nudge-field">
            <span>{label('Arrow keys (px)', '方向键 (px)')}</span>
            <input
              type="number"
              min={0.01}
              step={0.5}
              defaultValue={amounts[0]}
              key={`s${amounts[0]}`}
              onBlur={(e) => commit(0, Number(e.target.value) || amounts[0])}
              onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
            />
          </label>
          <label className="nudge-field">
            <span>{label('⇧Arrow keys (px)', '⇧方向键 (px)')}</span>
            <input
              type="number"
              min={0.01}
              step={0.5}
              defaultValue={amounts[1]}
              key={`b${amounts[1]}`}
              onBlur={(e) => commit(1, Number(e.target.value) || amounts[1])}
              onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
            />
          </label>
        </div>
      </div>
    </div>
  )
}
