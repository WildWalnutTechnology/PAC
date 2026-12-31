import { ui as uiText } from '../i18n'
import { copyText } from '../model/links'
import { showToast } from './Toast'
import {
  addArtboard,
  addPage,
  addPageDivider,
  alignSelection,
  canAlign,
  isFlowItem,
  openSvgPanel,
  openDesignReview,
  openVideoExport,
  applyShaderPreset,
  arrangeSelection,
  canRedo,
  canUndo,
  chooseImage,
  toggleImagePanel,
  collapseAllLayers,
  convertToVector,
  copySelection,
  copyStyles,
  createComponent,
  createFile,
  createInstance,
  deletePage,
  deleteSelection,
  detachInstance,
  distributeSelection,
  duplicateFile,
  duplicatePage,
  duplicateSelection,
  extractImageColors,
  flipSelection,
  frameSelection,
  getState,
  goToMainComponent,
  hasClipboard,
  hasCopiedStyles,
  importFileJson,
  movePage,
  nodeIsLocked,
  pasteSelection,
  pasteStyles,
  resizeToFill,
  resizeToFit,
  redo,
  setUI,
  showPanelSearch,
  undo,
  select,
  selectAll,
  selectChildren,
  selectInverse,
  selectParent,
  setPageIcon,
  setPageThumbnail,
  setPref,
  setRenamingPage,
  startRenamingNode,
  startRenamingPage,
  swapFillAndStroke,
  switchPage,
  toggleCommandPalette,
  toggleFileBrowser,
  toggleGuides,
  toggleHistoryDrawer,
  toggleHotkeys,
  toggleHtmlImportModal,
  toggleMcpPopover,
  toggleNudgeSettings,
  togglePixelGrid,
  togglePixelSnap,
  toggleSelectionLock,
  toggleSelectionVisibility,
  toggleTheme,
  ungroupSelection,
  setSelectionFlex,
  setTool,
  zoomByStep,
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
  downloadSelectionPng,
  downloadSelectionSvg,
} from '../model/export'
import { SHADER_PRESETS } from '../model/fills'
import { copyNodeLink, copyPageLink, copyProjectLink } from '../model/navigation'
import { currentDocId } from '../model/docs'
import { formatColorFormats } from '../model/color'
import { openMenu, type MenuEntry } from './menuStore'

const SEP: MenuEntry = { type: 'separator' }
const section = (en: string, zh: string): MenuEntry => ({ type: 'separator', phoneGroup: [en, zh] })

export function openNodeMenu(clientX: number, clientY: number, nodeId: string) {
  const state = getState()
  const target = state.doc.nodes[nodeId]
  if (!target) return
  if (!state.ui.selection.includes(nodeId)) select([nodeId])

  const { doc, ui } = getState()
  const node = doc.nodes[nodeId]
  if (!node) return
  const count = ui.selection.length
  const single = count === 1
  const locked = ui.selection.every(id => nodeIsLocked(doc, id))
  const items: MenuEntry[] = [
    { type: 'item', label: uiText("Copy"), zh: '复制', hotkey: '⌘C', onSelect: () => void copySelection() },
    { type: 'item', label: uiText("Cut"), zh: '剪切', hotkey: '⌘X', disabled: locked, onSelect: () => void copySelection(true) },
    { type: 'item', label: uiText("Paste"), zh: '粘贴', hotkey: '⌘V', disabled: !hasClipboard(), onSelect: () => void pasteSelection() },
    { type: 'item', label: uiText("Paste in place"), zh: '粘贴到原位置', hotkey: '⇧⌘V', disabled: !hasClipboard(), onSelect: () => void pasteSelection('over') },
    { type: 'item', label: uiText("Paste to replace"), zh: '粘贴并替换', hotkey: '⇧⌘R', disabled: locked || !hasClipboard(), onSelect: () => void pasteSelection('replace') },
    { type: 'item', label: uiText("Paste (without images)"), zh: '粘贴（不含图片）', disabled: !hasClipboard(), onSelect: () => void pasteSelection('noImages') },
    { type: 'item', label: count > 1 ? uiText("Duplicate {0} layers", count) : uiText("Duplicate"), zh: count > 1 ? `复制 ${count} 个图层` : '创建副本', hotkey: '⌘D', disabled: locked, onSelect: () => duplicateSelection() },
    section('Selection', '选择范围'),
    { type: 'item', label: uiText("Select parent"), zh: '选择父级', hotkey: 'Esc', disabled: !node.parentId, onSelect: selectParent },
    { type: 'item', label: uiText("Select children"), zh: '选择子级', hotkey: 'Enter', disabled: node.children.length === 0, onSelect: selectChildren },
    { type: 'item', label: uiText("Select inverse"), zh: '反向选择', onSelect: selectInverse },
    { type: 'item', label: uiText("Select all"), zh: '全选', hotkey: '⌘A', onSelect: selectAll },
    section('Grouping and layout', '编组与布局'),
    { type: 'item', label: uiText("Frame selection"), zh: '将所选内容放入画板', hotkey: '⇧F', disabled: locked, onSelect: () => frameSelection() },
    single && (node.layout || node.grid)
      ? { type: 'item', label: node.grid ? uiText("Remove grid") : uiText("Remove flex"), zh: '移除自动布局', hotkey: '⌥⇧A', disabled: locked, onSelect: () => setSelectionFlex(false) }
      : { type: 'item', label: uiText("Wrap in flex"), zh: '使用弹性布局', hotkey: '⇧A', disabled: locked, onSelect: () => setSelectionFlex(true) },
    { type: 'item', label: uiText("Ungroup"), zh: '取消编组', hotkey: '⇧⌘G', disabled: locked || node.kind !== 'frame' || !node.children.length, onSelect: ungroupSelection },
  ]
  if (single && !nodeIsLocked(doc, nodeId)) {
    if (node.kind === 'text') {
      items.unshift({ type: 'item', label: uiText("Edit text"), zh: '编辑文本', onSelect: () => {
        setUI({ editingId: node.id, compactPanel: null, tool: 'select' })
      } }, SEP)
    } else if (node.kind === 'vector') {
      items.unshift({ type: 'item', label: uiText("Edit path"), zh: '编辑路径', onSelect: () => {
        setUI({ pathEdit: { nodeId: node.id, pointIndex: null }, compactPanel: null, tool: 'select' })
      } }, SEP)
    }
  }
  if (single) {
    items.push(section('Components', '组件与矢量'))
    if (node.kind === 'frame') items.push({ type: 'item', label: node.component ? uiText("Remove component") : uiText("Create component"), zh: node.component ? '移除组件' : '创建组件', hotkey: '⌘K', disabled: locked, onSelect: () => createComponent() })
    if (node.component) items.push({ type: 'item', label: uiText("Create instance"), zh: '创建实例', hotkey: '⌥⌘K', onSelect: () => createInstance() })
    if (node.kind === 'instance') {
      items.push({ type: 'item', label: uiText("Go to main component"), zh: '前往主组件', onSelect: () => goToMainComponent(nodeId) })
      items.push({ type: 'item', label: uiText("Detach instance"), zh: '分离实例', hotkey: '⌥⌘B', disabled: locked, onSelect: () => detachInstance() })
    }
    if (node.kind === 'rect' || node.kind === 'ellipse') {
      items.push({ type: 'item', label: uiText("Convert to vector"), zh: '转为矢量图形', disabled: locked, onSelect: () => convertToVector() })
    }
    items.push(SEP)
    items.push({ type: 'item', label: uiText("Copy link"), zh: '复制链接', hotkey: '⌘L', onSelect: () => copyNodeLink(nodeId) })
    items.push({ type: 'item', label: uiText("Rename"), zh: '重命名', hotkey: '⌘R', onSelect: () => startRenamingNode(nodeId) })
    if (node.parentId === null) items.push({ type: 'item', label: uiText("Set as page thumbnail"), zh: '设为页面缩略图', onSelect: () => setPageThumbnail(nodeId) })
    if (node.kind === 'image' && node.imageSrc) {
      if (node.imageSrc.startsWith('data:image/svg+xml')) items.push({ type: 'item', label: uiText("Edit SVG"), zh: '编辑 SVG', disabled: locked, onSelect: () => openSvgPanel(nodeId) })
      items.push({ type: 'item', label: uiText("Edit with prompt"), zh: '用提示词修改', disabled: locked, onSelect: () => toggleImagePanel('edit') })
      items.push({ type: 'item', label: uiText("Extract colors"), zh: '提取颜色', onSelect: () => void extractImageColors(nodeId) })
    }
  }
  items.push(
    SEP,
    { type: 'item', label: uiText("Copy style"), zh: '复制样式', hotkey: '⌥⌘C', onSelect: copyStyles },
    { type: 'item', label: uiText("Paste style"), zh: '粘贴样式', hotkey: '⌥⌘V', disabled: locked || !hasCopiedStyles(), onSelect: pasteStyles },
    section('Arrange and flip', '图层顺序与翻转'),
    { type: 'item', label: uiText("Bring to front"), zh: '置于顶层', hotkey: ']', disabled: locked, onSelect: () => arrangeSelection('front') },
    { type: 'item', label: uiText("Send to back"), zh: '置于底层', hotkey: '[', disabled: locked, onSelect: () => arrangeSelection('back') },
    { type: 'item', label: uiText("Bring forward"), zh: '上移一层', hotkey: '⌘]', disabled: locked, onSelect: () => arrangeSelection('forward') },
    { type: 'item', label: uiText("Send backward"), zh: '下移一层', hotkey: '⌘[', disabled: locked, onSelect: () => arrangeSelection('backward') },
    { type: 'item', label: uiText("Flip horizontal"), zh: '水平翻转', hotkey: '⇧H', disabled: locked, onSelect: () => flipSelection('h') },
    { type: 'item', label: uiText("Flip vertical"), zh: '垂直翻转', hotkey: '⇧V', disabled: locked, onSelect: () => flipSelection('v') },
    section('Align and distribute', '对齐与分布'),
    { type: 'item', label: uiText("Align left"), zh: '左对齐', hotkey: '⌥A', disabled: !canAlign('x'), onSelect: () => alignSelection('left') },
    { type: 'item', label: uiText("Align right"), zh: '右对齐', hotkey: '⌥D', disabled: !canAlign('x'), onSelect: () => alignSelection('right') },
    { type: 'item', label: uiText("Align top"), zh: '顶部对齐', hotkey: '⌥W', disabled: !canAlign('y'), onSelect: () => alignSelection('top') },
    { type: 'item', label: uiText("Align bottom"), zh: '底部对齐', hotkey: '⌥S', disabled: !canAlign('y'), onSelect: () => alignSelection('bottom') },
    { type: 'item', label: uiText("Align horizontal centers"), zh: '水平居中', hotkey: '⌥H', disabled: !canAlign('x'), onSelect: () => alignSelection('h-center') },
    { type: 'item', label: uiText("Align vertical centers"), zh: '垂直居中', hotkey: '⌥V', disabled: !canAlign('y'), onSelect: () => alignSelection('v-center') },
    { type: 'item', label: uiText("Distribute horizontally"), zh: '水平均匀分布', hotkey: '⌥⇧H', disabled: !canAlign('x', true), onSelect: () => distributeSelection('x') },
    { type: 'item', label: uiText("Distribute vertically"), zh: '垂直均匀分布', hotkey: '⌥⇧V', disabled: !canAlign('y', true), onSelect: () => distributeSelection('y') },
    section('Size and style', '尺寸与样式'),
    { type: 'item', label: uiText("Swap fill and stroke"), zh: '交换填充和描边', hotkey: '⇧X', disabled: locked, onSelect: swapFillAndStroke },
    { type: 'item', label: uiText("Scale artwork"), zh: '等比缩放', hotkey: 'K', disabled: locked, onSelect: () => setTool('scale') },
    { type: 'item', label: uiText("Resize to fit"), zh: '适应内容', hotkey: '⌥⇧⌘R', disabled: locked, onSelect: resizeToFit },
    { type: 'item', label: uiText("Fill container"), zh: '填满容器', hotkey: '⌥⇧⌘F', disabled: locked || !isFlowItem(doc, node), onSelect: resizeToFill },
    { type: 'item', label: uiText("Collapse all"), zh: '全部收起', hotkey: '⌥L', onSelect: collapseAllLayers },
    section('Copy code', '复制代码'),
    { type: 'item', label: uiText("Copy as JSX"), zh: '复制为 JSX', hotkey: '⌥J', onSelect: () => void copySelectionAsJsx() },
    { type: 'item', label: uiText("Copy as Tailwind"), zh: '复制为 Tailwind', hotkey: '⌥T', onSelect: () => void copySelectionAsTailwind() },
    { type: 'item', label: uiText("Copy as HTML"), zh: '复制为 HTML', onSelect: () => void copySelectionAsHtml() },
    { type: 'item', label: uiText("Copy as React CSS"), zh: '复制为 React CSS', hotkey: '⌥R', onSelect: () => void copySelectionAsReactCss() },
    { type: 'item', label: uiText("Copy as CSS"), zh: '复制为 CSS', onSelect: () => void copySelectionAsCss() },
    SEP,
    { type: 'item', label: node.visible ? uiText("Hide") : uiText("Show"), zh: node.visible ? '隐藏' : '显示', hotkey: '⇧⌘H', onSelect: toggleSelectionVisibility },
    { type: 'item', label: node.locked ? uiText("Unlock") : uiText("Lock"), zh: node.locked ? '解锁' : '锁定', hotkey: '⇧⌘L', onSelect: toggleSelectionLock },
    section('Export', '导出与复制图片'),
    { type: 'item', label: uiText("Copy as SVG"), zh: '复制为 SVG', onSelect: () => void copySelectionAsSvg() },
    { type: 'item', label: uiText("Copy as PNG"), zh: '复制为 PNG', hotkey: '⇧⌘C', onSelect: () => void copySelectionAsPng() },
    { type: 'item', label: uiText("Export video…"), zh: '导出视频…', onSelect: openVideoExport },
    { type: 'item', label: uiText("Export PNG…"), zh: '导出 PNG…', onSelect: () => void downloadSelectionPng() },
    { type: 'item', label: uiText("Export SVG…"), zh: '导出 SVG…', onSelect: downloadSelectionSvg },
    SEP,
    { type: 'item', label: count > 1 ? uiText("Delete {0} layers", count) : uiText("Delete"), zh: count > 1 ? `删除 ${count} 个图层` : '删除', hotkey: '⌫', disabled: locked, onSelect: deleteSelection },
  )
  openMenu(clientX, clientY, items, single ? node.name : undefined)
}

export function openPageMenu(clientX: number, clientY: number, pageId: string) {
  const state = getState()
  const page = state.doc.pages.find((item) => item.id === pageId)
  if (!page) return
  if (page.divider) {
    const index = state.doc.pages.indexOf(page)
    openMenu(clientX, clientY, [
      { type: 'item', label: uiText("Move up"), zh: '向上移动', disabled: index === 0, onSelect: () => movePage(pageId, -1) },
      { type: 'item', label: uiText("Move down"), zh: '向下移动', disabled: index === state.doc.pages.length - 1, onSelect: () => movePage(pageId, 1) },
      { type: 'item', label: uiText("Delete divider"), zh: '删除分隔线', onSelect: () => deletePage(pageId) },
    ])
    return
  }
  openMenu(clientX, clientY, [
    { type: 'item', label: uiText("Copy link"), zh: '复制链接', hotkey: '⌘L', onSelect: () => copyPageLink(pageId) },
    { type: 'item', label: uiText("Rename page"), zh: '重命名页面', onSelect: () => startRenamingPage(pageId) },
    { type: 'item', label: uiText("Duplicate page"), zh: '制作页面副本', onSelect: () => duplicatePage(pageId) },
    { type: 'item', label: uiText("Icon: 🎨 Design"), zh: '图标 🎨 设计', onSelect: () => setPageIcon(pageId, '🎨') },
    { type: 'item', label: uiText("Icon: 📱 Mobile"), zh: '图标 📱 手机', onSelect: () => setPageIcon(pageId, '📱') },
    { type: 'item', label: uiText("Icon: 🖥️ Web"), zh: '图标 🖥️ 网页', onSelect: () => setPageIcon(pageId, '🖥️') },
    { type: 'item', label: uiText("Icon: 🧩 Components"), zh: '图标 🧩 组件', onSelect: () => setPageIcon(pageId, '🧩') },
    { type: 'item', label: uiText("Clear icon"), zh: '清除图标', disabled: !page.icon, onSelect: () => setPageIcon(pageId, '') },
    { type: 'item', label: uiText("Add divider below"), zh: '在下方添加分隔线', onSelect: () => addPageDivider(pageId) },
    { type: 'item', label: uiText("Move up"), zh: '向上移动', onSelect: () => movePage(pageId, -1) },
    { type: 'item', label: uiText("Move down"), zh: '向下移动', onSelect: () => movePage(pageId, 1) },
    SEP,
    {
      type: 'item',
      label: uiText("New page"), zh: '新建页面',
      onSelect: () => {
        const id = addPage()
        switchPage(id)
        startRenamingPage(id)
      },
    },
    {
      type: 'item',
      label: uiText("Delete page"), zh: '删除页面',
      disabled: !state.doc.pages.some(p => !p.divider && p.id !== pageId),
      onSelect: () => {
        deletePage(pageId)
        setRenamingPage(null)
      },
    },
  ])
}

export function openProjectMenu(clientX: number, clientY: number) {
  const { ui } = getState()
  openMenu(clientX, clientY, [
    { type: 'item', label: uiText("Show pixel grid"), zh: '显示像素网格', hotkey: "⇧ '", checked: ui.pixelGrid, onSelect: togglePixelGrid },
    { type: 'item', label: uiText("Snap to pixel"), zh: '对齐到像素', hotkey: "⇧⌘ '", checked: ui.pixelSnap, onSelect: togglePixelSnap },
    { type: 'item', label: uiText("Layout guides"), zh: '布局参考线', hotkey: '⇧ G', checked: ui.guidesEnabled, onSelect: toggleGuides },
    { type: 'item', label: uiText("Use deep selection"), zh: '使用深层选择', checked: ui.prefs.deepSelection, onSelect: () => setPref('deepSelection', !ui.prefs.deepSelection) },
    { type: 'item', label: uiText("Right click to pan"), zh: '右键平移', checked: ui.prefs.rightClickPan, onSelect: () => setPref('rightClickPan', !ui.prefs.rightClickPan) },
    { type: 'item', label: uiText("Toggle theme"), zh: '切换主题', hotkey: '⌥ 2', checked: ui.theme === 'dark', onSelect: toggleTheme },
    { type: 'item', label: uiText("Find in sidebar"), zh: '在侧栏查找', hotkey: '⌘ F', onSelect: showPanelSearch },
    { type: 'item', label: uiText("Assets"), zh: '资源', onSelect: () => setUI({ panelTab: 'components', leftPanelVisible: true, compactPanel: 'left' }) },
    SEP,
    { type: 'item', label: uiText("Nudge settings…"), zh: '微调设置…', onSelect: toggleNudgeSettings },
    { type: 'item', label: uiText("Hotkeys…"), zh: '键盘快捷键…', hotkey: '⌃⇧ ?', onSelect: toggleHotkeys },
    SEP,
    { type: 'item', label: uiText("Duplicate file"), zh: '制作文件副本', onSelect: () => duplicateFile(currentDocId()) },
    { type: 'item', label: uiText("More actions…"), zh: '更多操作…', onSelect: () => openFileActions(clientX, clientY) },
  ])
}

function openFileActions(clientX: number, clientY: number) {
  const state = getState()
  const page = state.doc.pages.find((item) => item.id === state.ui.pageId)
  openMenu(clientX, clientY, [
    { type: 'item', label: uiText("Command Palette…"), zh: '命令面板…', hotkey: '⌘P', onSelect: () => toggleCommandPalette(true) },
    { type: 'item', label: uiText("Browse files…"), zh: '浏览文件…', hotkey: '⌘O', onSelect: () => toggleFileBrowser() },
    { type: 'item', label: uiText("New file"), zh: '新建文件', hotkey: '⌘N', onSelect: () => createFile() },
    { type: 'item', label: uiText("Version history…"), zh: '版本历史…', onSelect: () => toggleHistoryDrawer(true) },
    SEP,
    { type: 'item', label: uiText("Undo"), zh: '撤销', hotkey: '⌘Z', disabled: !canUndo(), onSelect: undo },
    { type: 'item', label: uiText("Redo"), zh: '重做', hotkey: '⇧⌘Z', disabled: !canRedo(), onSelect: redo },
    SEP,
    { type: 'item', label: uiText("Responsive preview"), zh: '响应式预览', onSelect: openDesignReview },
    { type: 'item', label: uiText("Import HTML / CSS…"), zh: '导入 HTML / CSS…', onSelect: () => toggleHtmlImportModal(true) },
    { type: 'item', label: uiText("Import JSON…"), zh: '导入 JSON…', onSelect: () => void importFileJson() },
    { type: 'item', label: uiText("Export JSON…"), zh: '导出 JSON…', onSelect: downloadDocumentJson },
    { type: 'item', label: uiText("MCP Server setup…"), zh: '设置 MCP 服务器…', onSelect: () => toggleMcpPopover(true) },
    SEP,
    { type: 'item', label: uiText("Copy project link"), zh: '复制项目链接', hotkey: '⌘L', onSelect: copyProjectLink },
    {
      type: 'item',
      label: uiText("Copy page link"), zh: '复制页面链接',
      disabled: !page,
      onSelect: () => {
        if (page) copyPageLink(page.id)
      },
    },
    SEP,
    { type: 'item', label: uiText("New artboard"), zh: '新建画板', hotkey: 'F', onSelect: () => addArtboard() },
    { type: 'item', label: uiText("Create image"), zh: '生成图片', hotkey: '⇧⌘I', onSelect: () => toggleImagePanel('new') },
    { type: 'item', label: uiText("Generate SVG with AI"), zh: 'AI 生成 SVG', hotkey: '⇧⌘J', onSelect: () => openSvgPanel() },
    { type: 'item', label: uiText("Upload image"), zh: '上传图片', hotkey: '⇧⌘K', onSelect: () => chooseImage() },
    { type: 'item', label: uiText("Select all"), zh: '全选', hotkey: '⌘A', onSelect: selectAll },
    SEP,
    { type: 'item', label: uiText("Zoom to fit"), zh: '适应画布', hotkey: '⇧1', onSelect: zoomToFit },
    { type: 'item', label: uiText("Zoom to 100%"), zh: '缩放至100%', hotkey: '⇧0', onSelect: () => zoomTo(1) },
    { type: 'item', label: uiText("Zoom to selection"), zh: '缩放至所选内容', hotkey: '⇧2', onSelect: zoomToSelection },
  ])
}

export function openCanvasMenu(clientX: number, clientY: number) {
  const { ui, doc } = getState()
  const page = doc.pages.find((item) => item.id === ui.pageId)
  openMenu(clientX, clientY, [
    { type: 'item', label: uiText("Command Palette…"), zh: '命令面板…', hotkey: '⌘P', onSelect: () => toggleCommandPalette(true) },
    { type: 'item', label: uiText("Paste"), zh: '粘贴', hotkey: '⌘V', onSelect: () => void pasteSelection() },
    { type: 'item', label: uiText("Paste in place"), zh: '粘贴到原位置', hotkey: '⇧⌘V', disabled: !hasClipboard(), onSelect: () => void pasteSelection('over') },
    { type: 'item', label: uiText("Select all"), zh: '全选', hotkey: '⌘A', onSelect: selectAll },
    SEP,
    { type: 'item', label: uiText("New artboard"), zh: '新建画板', hotkey: 'F', onSelect: () => addArtboard() },
    { type: 'item', label: uiText("Responsive preview"), zh: '响应式预览', onSelect: openDesignReview },
    { type: 'item', label: uiText("Import HTML / CSS…"), zh: '导入 HTML / CSS…', onSelect: () => toggleHtmlImportModal(true) },
    { type: 'item', label: uiText("Create image"), zh: '生成图片', hotkey: '⇧⌘I', onSelect: () => toggleImagePanel('new') },
    { type: 'item', label: uiText("Generate SVG with AI"), zh: 'AI 生成 SVG', hotkey: '⇧⌘J', onSelect: () => openSvgPanel() },
    { type: 'item', label: uiText("Upload image"), zh: '上传图片', hotkey: '⇧⌘K', onSelect: () => chooseImage() },
    SEP,
    {
      type: 'item',
      label: uiText("Copy page link"), zh: '复制页面链接',
      hotkey: '⌘L',
      disabled: !page,
      onSelect: () => {
        if (page) copyPageLink(page.id)
      },
    },
    { type: 'item', label: uiText("Copy project link"), zh: '复制项目链接', onSelect: copyProjectLink },
    SEP,
    { type: 'item', label: uiText("Zoom to fit"), zh: '适应画布', hotkey: '⇧1', onSelect: zoomToFit },
    { type: 'item', label: uiText("Zoom to 100%"), zh: '缩放至100%', hotkey: '⇧0', onSelect: () => zoomTo(1) },
    { type: 'item', label: uiText("Zoom to selection"), zh: '缩放至所选内容', hotkey: '⇧2', onSelect: zoomToSelection },
    SEP,
    { type: 'item', label: uiText("Nudge amount…"), zh: '微调距离…', onSelect: () => toggleNudgeSettings() },
  ])
}

export function openZoomMenu(clientX: number, clientY: number) {
  openMenu(clientX, clientY, [
    { type: 'item', label: uiText("Zoom in"), zh: '放大', hotkey: '+', onSelect: () => zoomByStep(1) },
    { type: 'item', label: uiText("Zoom out"), zh: '缩小', hotkey: '-', onSelect: () => zoomByStep(-1) },
    SEP,
    { type: 'item', label: uiText("Zoom to 100%"), zh: '缩放至100%', hotkey: '⇧0', onSelect: () => zoomTo(1) },
    { type: 'item', label: uiText("Zoom to fit"), zh: '适应画布', hotkey: '⇧1', onSelect: zoomToFit },
    { type: 'item', label: uiText("Zoom to selection"), zh: '缩放至所选内容', hotkey: '⇧2', onSelect: zoomToSelection },
    SEP,
    ...preferenceItems(),
  ])
}

export function preferenceItems() {
  const preferences = [
    ['wheelZooms', uiText("Zoom on scroll wheel"), '滚轮缩放'],
    ['invertZoom', uiText("Invert zoom direction"), '反转缩放方向'],
    ['rightClickPan', uiText("Pan on right-click drag"), '右键拖动平移'],
    ['zoomCentersSelection', uiText("Center selection when zooming"), '缩放时居中所选内容'],
    ['deepSelection', uiText("Deep select"), '深度选择'],
  ] as const
  return preferences.map(([key, label, zh]) => ({
    type: 'item' as const,
    label,
    zh,
    checked: !!getState().ui.prefs[key],
    onSelect: () => setPref(key, !getState().ui.prefs[key]),
  }))
}

export function openShadersMenu(clientX: number, clientY: number) {
  openMenu(clientX, clientY, [
    ...SHADER_PRESETS.flatMap((preset, index) => preset.first ? [{
      type: 'item' as const,
      label: uiText(preset.name),
      onSelect: () => applyShaderPreset(index),
    }] : []),
  ])
}

export function openColorFormatMenu(clientX: number, clientY: number, value: string) {
  openMenu(
    clientX,
    clientY,
    formatColorFormats(value).map((format) => ({
      type: 'item' as const,
      label: uiText("Copy as {0}", format.label), zh: `复制为 ${format.label}`,
      onSelect: () => void copyText(format.text).then((ok) => showToast(ok ? uiText("Color copied") : uiText("Clipboard blocked"))),
    })),
  )
}
