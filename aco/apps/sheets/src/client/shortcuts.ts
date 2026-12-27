import { ui } from "./i18n";
// 快捷键：与飞书帮助中心《在表格中使用快捷键》逐条对应（Windows / Mac 两套）。
// 用 KeyboardEvent.code 识别物理按键，Mac 上按住 Option 时字符会变，但 code 不变。

export const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

type K = { code: string; mod?: boolean; ctrl?: boolean; alt?: boolean; shift?: boolean };

/** mod = Windows 的 Ctrl / Mac 的 ⌘；ctrl = 两个系统上都是 Control 键 */
export type Action =
  | "find"
  | "replace"
  | "sortPanel"
  | "filter"
  | "commentsPanel"
  | "sheetList"
  | "openLink"
  | "contextMenu"
  | "filterDropdown"
  | "history"
  | "zoomIn"
  | "zoomOut"
  | "zoomReset"
  | "guide"
  | "shortcuts"
  | "undo"
  | "redo"
  | "pasteValues"
  | "pasteFormats"
  | "addComment"
  | "edit"
  | "merge"
  | "fillDown"
  | "fillRight"
  | "toText"
  | "link"
  | "today"
  | "now"
  | "insertAbove"
  | "insertBelow"
  | "deleteRowsCols"
  | "hideRows"
  | "hideCols"
  | "unhideRows"
  | "unhideCols"
  | "newSheet"
  | "bold"
  | "underline"
  | "italic"
  | "strike"
  | "fontBigger"
  | "fontSmaller"
  | "alignCenter"
  | "alignLeft"
  | "alignRight"
  | "painter"
  | "clearFormat"
  | "nf1"
  | "nf2"
  | "nf3"
  | "nf4"
  | "nf5"
  | "nf6"
  | "borderTop"
  | "borderBottom"
  | "borderLeft"
  | "borderRight"
  | "borderNone"
  | "selectAll"
  | "selectRow"
  | "selectCol"
  | "scrollToSel"
  | "sheetStart"
  | "sheetEnd"
  | "nextSheet"
  | "prevSheet"
  | "autoSum"
  | "showFormulas"
  | "allFunctions"
  | "group"
  | "ungroup"
  | "dropdown";

const WIN: [Action, K][] = [
  ["find", { code: "KeyF", mod: true }],
  ["replace", { code: "KeyH", mod: true, shift: true }],
  ["replace", { code: "KeyH", mod: true }],
  ["sortPanel", { code: "KeyF", alt: true, shift: true }],
  ["filter", { code: "KeyL", alt: true, shift: true }],
  ["commentsPanel", { code: "KeyM", mod: true, shift: true }],
  ["sheetList", { code: "KeyK", alt: true, shift: true }],
  ["openLink", { code: "Enter", alt: true }],
  ["contextMenu", { code: "KeyI", alt: true, shift: true }],
  ["filterDropdown", { code: "KeyR", mod: true, alt: true }],
  ["history", { code: "KeyH", mod: true, alt: true, shift: true }],
  ["zoomIn", { code: "Equal", mod: true }],
  ["zoomIn", { code: "NumpadAdd", mod: true }],
  ["zoomOut", { code: "Minus", mod: true }],
  ["zoomOut", { code: "NumpadSubtract", mod: true }],
  ["zoomReset", { code: "Digit0", mod: true }],
  ["guide", { code: "KeyH", alt: true, shift: true }],
  ["shortcuts", { code: "Slash", mod: true }],
  ["undo", { code: "KeyZ", mod: true }],
  ["redo", { code: "KeyY", mod: true }],
  ["redo", { code: "KeyZ", mod: true, shift: true }],
  ["pasteValues", { code: "KeyV", mod: true, shift: true }],
  ["pasteFormats", { code: "KeyV", mod: true, alt: true }],
  ["addComment", { code: "KeyM", mod: true, alt: true }],
  ["edit", { code: "F2" }],
  ["merge", { code: "KeyD", alt: true, shift: true }],
  ["fillDown", { code: "KeyD", mod: true }],
  ["fillRight", { code: "KeyR", mod: true }],
  ["toText", { code: "KeyS", mod: true, shift: true }],
  ["link", { code: "KeyK", mod: true }],
  ["today", { code: "Semicolon", mod: true }],
  ["now", { code: "Semicolon", mod: true, shift: true }],
  ["insertAbove", { code: "Equal", ctrl: true, alt: true }],
  ["insertBelow", { code: "BracketRight", ctrl: true, alt: true }],
  ["deleteRowsCols", { code: "Minus", mod: true, alt: true }],
  ["hideRows", { code: "Digit9", mod: true, alt: true }],
  ["hideCols", { code: "Digit0", mod: true, alt: true }],
  ["unhideRows", { code: "Digit9", mod: true, shift: true }],
  ["unhideCols", { code: "Digit0", mod: true, shift: true }],
  ["newSheet", { code: "F11", shift: true }],
  ["bold", { code: "KeyB", mod: true }],
  ["underline", { code: "KeyU", mod: true }],
  ["italic", { code: "KeyI", mod: true }],
  ["strike", { code: "KeyX", mod: true, shift: true }],
  ["fontSmaller", { code: "Comma", alt: true, shift: true }],
  ["fontBigger", { code: "Period", alt: true, shift: true }],
  ["alignCenter", { code: "KeyE", mod: true, shift: true }],
  ["alignLeft", { code: "KeyL", mod: true, shift: true }],
  ["alignRight", { code: "KeyR", mod: true, shift: true }],
  ["painter", { code: "KeyC", alt: true, shift: true }],
  ["clearFormat", { code: "Backslash", mod: true }],
  ["nf1", { code: "Digit1", mod: true, shift: true }],
  ["nf2", { code: "Digit2", mod: true, shift: true }],
  ["nf3", { code: "Digit3", mod: true, shift: true }],
  ["nf4", { code: "Digit4", mod: true, shift: true }],
  ["nf5", { code: "Digit5", mod: true, shift: true }],
  ["nf6", { code: "Digit6", mod: true, shift: true }],
  ["borderTop", { code: "Digit1", alt: true, shift: true }],
  ["borderRight", { code: "Digit2", alt: true, shift: true }],
  ["borderBottom", { code: "Digit3", alt: true, shift: true }],
  ["borderLeft", { code: "Digit4", alt: true, shift: true }],
  ["borderNone", { code: "Digit5", alt: true, shift: true }],
  ["selectAll", { code: "KeyA", mod: true }],
  ["selectRow", { code: "Space", shift: true }],
  ["selectCol", { code: "Space", mod: true, alt: true }],
  ["selectCol", { code: "Space", mod: true }],
  ["scrollToSel", { code: "Backspace", mod: true }],
  ["sheetStart", { code: "Home", mod: true }],
  ["sheetEnd", { code: "End", mod: true }],
  ["nextSheet", { code: "PageDown", mod: true, shift: true }],
  ["prevSheet", { code: "PageUp", mod: true, shift: true }],
  ["nextSheet", { code: "PageDown", alt: true }],
  ["prevSheet", { code: "PageUp", alt: true }],
  ["autoSum", { code: "Equal", alt: true }],
  ["showFormulas", { code: "Backquote", mod: true }],
  ["allFunctions", { code: "F3", shift: true }],
  ["group", { code: "ArrowRight", alt: true, shift: true }],
  ["ungroup", { code: "ArrowLeft", alt: true, shift: true }],
  ["dropdown", { code: "ArrowDown", alt: true }],
];

const MAC: [Action, K][] = [
  ["find", { code: "KeyF", mod: true }],
  ["replace", { code: "KeyH", mod: true, shift: true }],
  ["replace", { code: "KeyH", mod: true }],
  ["sortPanel", { code: "KeyF", alt: true, shift: true }],
  ["filter", { code: "KeyL", ctrl: true, shift: true }],
  ["commentsPanel", { code: "KeyM", mod: true, shift: true }],
  ["sheetList", { code: "KeyK", alt: true, shift: true }],
  ["openLink", { code: "Enter", alt: true }],
  ["contextMenu", { code: "KeyI", ctrl: true, alt: true }],
  ["filterDropdown", { code: "KeyR", mod: true, ctrl: true }],
  ["history", { code: "KeyH", mod: true, alt: true, shift: true }],
  ["zoomIn", { code: "Equal", mod: true }],
  ["zoomOut", { code: "Minus", mod: true }],
  ["zoomReset", { code: "Digit0", mod: true }],
  ["guide", { code: "KeyH", ctrl: true, alt: true }],
  ["shortcuts", { code: "Slash", mod: true }],
  ["undo", { code: "KeyZ", mod: true }],
  ["redo", { code: "KeyY", mod: true }],
  ["redo", { code: "KeyZ", mod: true, shift: true }],
  ["pasteValues", { code: "KeyV", mod: true, shift: true }],
  ["pasteFormats", { code: "KeyV", mod: true, alt: true }],
  ["addComment", { code: "KeyM", mod: true, alt: true }],
  ["edit", { code: "F2" }],
  ["merge", { code: "KeyD", alt: true, shift: true }],
  ["fillDown", { code: "KeyD", mod: true }],
  ["fillRight", { code: "KeyR", mod: true }],
  ["toText", { code: "KeyS", mod: true, shift: true }],
  ["link", { code: "KeyK", mod: true }],
  ["today", { code: "Semicolon", mod: true }],
  ["now", { code: "Semicolon", mod: true, shift: true }],
  ["insertAbove", { code: "Equal", ctrl: true, alt: true }],
  ["insertAbove", { code: "Equal", ctrl: true, shift: true }],
  ["insertBelow", { code: "BracketRight", ctrl: true, alt: true }],
  ["insertBelow", { code: "BracketRight", ctrl: true, shift: true }],
  ["deleteRowsCols", { code: "Minus", mod: true, alt: true }],
  ["hideRows", { code: "Digit9", mod: true, alt: true }],
  ["hideCols", { code: "Digit0", mod: true, alt: true }],
  ["unhideRows", { code: "Digit9", mod: true, shift: true }],
  ["unhideCols", { code: "Digit0", mod: true, shift: true }],
  ["newSheet", { code: "F11", shift: true }],
  ["bold", { code: "KeyB", mod: true }],
  ["underline", { code: "KeyU", mod: true }],
  ["italic", { code: "KeyI", mod: true }],
  ["strike", { code: "KeyX", mod: true, shift: true }],
  ["fontSmaller", { code: "Comma", mod: true, shift: true }],
  ["fontBigger", { code: "Period", mod: true, shift: true }],
  ["alignCenter", { code: "KeyE", mod: true, shift: true }],
  ["alignLeft", { code: "KeyL", mod: true, shift: true }],
  ["alignRight", { code: "KeyR", mod: true, shift: true }],
  ["painter", { code: "KeyC", mod: true, ctrl: true }],
  ["clearFormat", { code: "Backslash", mod: true }],
  ["nf1", { code: "Digit1", ctrl: true, shift: true }],
  ["nf2", { code: "Digit2", ctrl: true, shift: true }],
  ["nf3", { code: "Digit3", ctrl: true, shift: true }],
  ["nf4", { code: "Digit4", ctrl: true, shift: true }],
  ["nf5", { code: "Digit5", ctrl: true, shift: true }],
  ["nf6", { code: "Digit6", ctrl: true, shift: true }],
  ["borderTop", { code: "Digit1", alt: true, shift: true }],
  ["borderRight", { code: "Digit2", alt: true, shift: true }],
  ["borderBottom", { code: "Digit3", alt: true, shift: true }],
  ["borderLeft", { code: "Digit4", alt: true, shift: true }],
  ["borderNone", { code: "Digit5", alt: true, shift: true }],
  ["selectAll", { code: "KeyA", mod: true }],
  ["selectRow", { code: "Space", shift: true }],
  ["selectCol", { code: "Space", alt: true }],
  ["selectCol", { code: "Space", ctrl: true }],
  ["scrollToSel", { code: "Backspace", mod: true }],
  ["sheetStart", { code: "Home", mod: true }],
  ["sheetEnd", { code: "End", mod: true }],
  ["sheetStart", { code: "ArrowLeft", mod: true, alt: true }],
  ["nextSheet", { code: "PageDown", mod: true }],
  ["prevSheet", { code: "PageUp", mod: true }],
  ["nextSheet", { code: "ArrowDown", mod: true, alt: true }],
  ["prevSheet", { code: "ArrowUp", mod: true, alt: true }],
  ["autoSum", { code: "Equal", mod: true, alt: true }],
  ["showFormulas", { code: "Backquote", ctrl: true }],
  ["allFunctions", { code: "F3", shift: true }],
  ["group", { code: "ArrowRight", alt: true, shift: true }],
  ["ungroup", { code: "ArrowLeft", alt: true, shift: true }],
  ["dropdown", { code: "ArrowDown", alt: true }],
];

export function matchShortcut(e: KeyboardEvent | React.KeyboardEvent): Action | null {
  const table = isMac ? MAC : WIN;
  const mod = isMac ? e.metaKey : e.ctrlKey;
  const ctrl = e.ctrlKey && isMac; // Mac 上单独的 Control 键
  for (const [action, k] of table) {
    if (k.code !== e.code) continue;
    if (!!k.mod !== mod) continue;
    if (isMac && !!k.ctrl !== ctrl) continue;
    if (!isMac && k.ctrl && !e.ctrlKey) continue;
    if (!!k.alt !== e.altKey) continue;
    if (!!k.shift !== e.shiftKey) continue;
    return action;
  }
  return null;
}

/** 在界面上显示的快捷键文字 */
export function shortcutLabel(action: Action): string {
  const table = isMac ? MAC : WIN;
  const hit = table.find(([a]) => a === action);
  if (!hit) return "";
  const k = hit[1];
  const key = k.code.replace(/^Key|^Digit/, "").replace("Equal", "=").replace("Minus", "-").replace("Semicolon", ";").replace("BracketRight", "]").replace("Backslash", "\\").replace("Slash", "/").replace("Comma", "<").replace("Period", ">").replace("Backquote", "~").replace("Space", isMac ? ui("空格") : "Space").replace("ArrowRight", "→").replace("ArrowLeft", "←").replace("ArrowDown", "↓").replace("ArrowUp", "↑");
  if (isMac) return `${k.ctrl ? "⌃" : ""}${k.alt ? "⌥" : ""}${k.shift ? "⇧" : ""}${k.mod ? "⌘" : ""}${key}`;
  return [k.mod || k.ctrl ? "Ctrl" : "", k.alt ? "Alt" : "", k.shift ? "Shift" : "", key].filter(Boolean).join("+");
}

/** 快捷键面板分组（与飞书帮助中心一致） */
export const SHORTCUT_GROUPS: [string, [Action, string][]][] = [
  [
    ui("查看"),
    [
      ["find", ui("查找")],
      ["replace", ui("查找和替换")],
      ["sortPanel", ui("排序")],
      ["filter", ui("筛选")],
      ["commentsPanel", ui("打开评论面板")],
      ["sheetList", ui("显示工作表列表")],
      ["openLink", ui("打开链接")],
      ["contextMenu", ui("打开右键菜单")],
      ["filterDropdown", ui("在筛选单元格上打开下拉菜单")],
      ["history", ui("历史记录")],
      ["zoomIn", ui("放大页面比例")],
      ["zoomOut", ui("缩小页面比例")],
      ["zoomReset", ui("恢复原始页面比例")],
      ["shortcuts", ui("查看快捷键")],
    ],
  ],
  [
    ui("编辑"),
    [
      ["undo", ui("撤销")],
      ["redo", ui("重做")],
      ["pasteValues", ui("仅粘贴值")],
      ["pasteFormats", ui("仅粘贴格式")],
      ["addComment", ui("添加评论")],
      ["dropdown", ui("打开下拉列表或日期选择器")],
      ["edit", ui("编辑选中的单元格")],
      ["merge", ui("合并/拆分单元格")],
      ["fillDown", ui("向下填充")],
      ["fillRight", ui("向右填充")],
      ["toText", ui("转换为文本")],
      ["link", ui("插入链接")],
      ["today", ui("插入当天日期")],
      ["now", ui("插入当前时刻")],
      ["insertAbove", ui("向上插入 1 行 / 向左插入 1 列")],
      ["insertBelow", ui("向下插入 1 行 / 向右插入 1 列")],
      ["deleteRowsCols", ui("删除行 / 删除列")],
      ["hideRows", ui("隐藏行")],
      ["hideCols", ui("隐藏列")],
      ["unhideRows", ui("取消隐藏行")],
      ["unhideCols", ui("取消隐藏列")],
      ["newSheet", ui("新增工作表")],
    ],
  ],
  [
    ui("格式"),
    [
      ["bold", ui("加粗")],
      ["underline", ui("下划线")],
      ["italic", ui("斜体")],
      ["strike", ui("删除线")],
      ["fontSmaller", ui("减小字号")],
      ["fontBigger", ui("增大字号")],
      ["alignCenter", ui("中心对齐")],
      ["alignLeft", ui("向左对齐")],
      ["alignRight", ui("向右对齐")],
      ["painter", ui("格式刷")],
      ["clearFormat", ui("清除格式")],
      ["nf1", ui("数字格式")],
      ["nf2", ui("时间格式")],
      ["nf3", ui("日期格式")],
      ["nf4", ui("货币格式")],
      ["nf5", ui("百分比格式")],
      ["nf6", ui("科学计数格式")],
      ["borderTop", ui("添加上边框")],
      ["borderBottom", ui("添加下边框")],
      ["borderLeft", ui("添加左边框")],
      ["borderRight", ui("添加右边框")],
      ["borderNone", ui("取消边框")],
    ],
  ],
  [
    ui("选择"),
    [
      ["selectAll", ui("全选")],
      ["selectRow", ui("选中行")],
      ["selectCol", ui("选中列")],
    ],
  ],
  [
    ui("导航"),
    [
      ["scrollToSel", ui("滚动至选中单元格")],
      ["sheetStart", ui("移至工作表开头")],
      ["sheetEnd", ui("移至工作表末尾")],
      ["nextSheet", ui("移至下一个工作表")],
      ["prevSheet", ui("移至上一个工作表")],
    ],
  ],
  [
    ui("公式"),
    [
      ["autoSum", ui("行或列快速求和")],
      ["showFormulas", ui("显示所有公式")],
      ["allFunctions", ui("查看全部函数")],
    ],
  ],
];
