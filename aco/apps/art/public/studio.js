import { canSpeak } from "./talkingData.js";
import { editableBar, fitBar, mediaBar, toolbarMenu } from "./toolOrder.js";
import { fontEntries } from "./fontFamilies.js";
import { closedShape } from "./shape.js";
import { artiPortrait } from "./personalArti.js";
import { savedTypeFaces } from "./typeStudio.js";
import { validTypeFace } from "./typeFace.js";
import { $, button, esc, icon, menu, select, storage } from "./common.js";
import { imageTools } from "./imageTools.js";
import { drawLayers } from "./layers.js";
import { refreshConversation } from "./conversation.js";
import { compose } from "./composer.js";

const divider = '<i class="divider"></i>';
export const prompts = [
  ["LayoutTemplate", "设计一张海报", "帮我设计一张活动海报，先给我版式和文案。主题是"],
  ["Palette", "打造品牌视觉", "为我的品牌策划一组视觉物料，包括配色、字体和应用示例。品牌是"],
  ["Clapperboard", "制作分镜脚本", "策划一支短片，给出每一镜的画面和镜头运动。主题是"],
  ["Blocks", "生成可编辑版式", "请用可编辑图层排版一张 800 × 1000 的海报，标题是"],
];

export function studio(doc) {
  const rail =
    '<div class="rail float">' +
    button("tool", "MousePointer2", "选择", "", true, 'data-tool="select"') +
    button("comments", "MessageCircle", "评论", "", true, 'data-tool="comment"') +
    button("tool", "PencilLine", "涂鸦", "", true, 'data-tool="path"') +
    divider +
    button("image", "ImagePlus", "图像生成", "generator-trigger", true) +
    button("generators", "ChevronDown", "生图画布", "generator-menu") +
    "</div>";
  const bar =
    '<div class="studio-logo"><button data-act="project-menu" aria-label="项目菜单"><img src="mark.webp" alt="PAC Art"></button>' +
    '<button data-act="rename" id="title">' +
    esc(doc.title) +
    "</button>" +
    '<button data-act="save" id="save" title="已保存">' +
    icon("CloudCheck", 16) +
    "</button>" +
    button("toggle-chat", "PanelLeftOpen", "展开对话区") +
    "</div>";
  const zoom =
    '<header class="studio-right">' +
    bar +
    '<div class="workspace-sources">' +
    button("toggle-refs", "PanelLeft", "参考") +
    button("library", "Shapes", "我的素材") +
    button("pinterest", "Pin", "Pinterest") +
    button("clips", "Inbox", "灵感采集") +
    "</div>" +
    divider +
    '<div id="page-tabs"></div>' +
    '<div class="workspace-exports">' +
    button("export", "Download", "导出作品") +
    button("share", "", "分享", "share", true) +
    "</div></header>";
  const bottom =
    '<div class="bottom-left">' +
    button("background", "Circle", "画布背景") +
    button("layers", "Layers", "图层") +
    button("comment-list", "MessagesSquare", "全部评论") +
    button("drawing", "SquarePlus", "绘图工具") +
    divider +
    '<button data-act="zoom" aria-label="缩放选项" id="zoom">100%</button></div>' +
    '<div class="undo-tools">' +
    button("undo", "Undo2", "撤销 (⌘Z)") +
    button("redo", "Redo2", "重做 (⇧⌘Z)") +
    "</div>";
  const chat =
    '<aside id="chat"><header><button class="thread-home" data-act="project-menu" aria-label="项目菜单"><img src="mark.webp" alt="PAC Art"></button><button id="thread-title" data-act="rename"></button>' +
    '<strong>新对话</strong><span class="spacer"></span>' +
    button("new-chat", "MessageSquarePlus", "新对话") +
    button("chat-history", "ChevronDown", "历史对话") +
    button("focus-chat", "Maximize", "最大化对话区") +
    button("toggle-chat", "PanelLeft", "收起对话区") +
    '</header><div id="messages" aria-live="polite"></div><div id="questions" hidden></div><div id="chat-input">' +
    '<button data-act="arti" title="Arti" aria-label="Arti" class="assistant-entry">' +
    artiPortrait +
    "</button>" +
    '<button class="return-chat" data-act="return-chat"><span>请描述你的设计需求，“/”使用技能，“@”引用参考</span><span>' +
    icon("Plus", 16) +
    icon("CircleUserRound", 16) +
    " Agent " +
    icon("ChevronDown", 12) +
    '<i class="spacer"></i>' +
    icon("Box", 16) +
    icon("AudioLines", 18) +
    "</span></button></div></aside>";
  $("#app").innerHTML =
    '<div id="studio"><div id="workarea">' +
    zoom +
    '<aside id="reference-panel" hidden><div role="separator" class="ref-divider" aria-label="调整素材栏宽度" aria-orientation="vertical" aria-valuemin="280" aria-valuemax="520" tabindex="0"></div></aside>' +
    '<section id="stage"><div id="viewport" data-tool="select" class="' +
    (storage.get("grid", false) ? "grid" : "") +
    '">' +
    '<div id="empty"><strong>从这里开始创作</strong><span>拖入图片或视频，或按 A 生成图片、S 生成视频</span></div>' +
    '<div id="world"></div><div id="media-slots"></div><div id="draft-frames"></div><div id="selection" hidden><i data-handle="nw"></i><i data-handle="ne"></i><i data-handle="sw"></i><i data-handle="se"></i></div>' +
    '<div id="marquee" hidden></div><div id="smart-guides" aria-hidden="true"></div></div>' +
    rail +
    bottom +
    '<div id="inline-edit" hidden></div><div id="context" class="float" hidden></div><div id="layer-panel" class="float" hidden></div>' +
    '<div id="dock" hidden><div class="dock-head"><strong></strong><span class="spacer"></span>' +
    button("close-dock", "X", "关闭生成面板") +
    '</div></div><div id="pending" hidden></div><div id="save-alert" hidden></div></section>' +
    "</div>" +
    chat +
    "</div>";
  $("#chat-input").insertAdjacentHTML("beforeend", '<div class="composer" id="compose"></div>');
}

export function setPanel(state, panel, focus = false) {
  const { draft } = state;
  const dock = $("#dock"),
    composer = $("#compose"),
    stage = $("#studio");
  if (panel === "dock") $("#prototype-view")?.remove();
  state.panel = panel;
  stage.dataset.panel = panel;
  dock.hidden = panel !== "dock";
  $("#chat").hidden = panel === "closed" || (panel === "dock" && (innerWidth <= 760 || state.dockSolo));
  stage.dataset.sidebar = String(!$("#chat").hidden);
  if (panel !== "dock") state.dockSolo = false;
  if (panel === "dock") {
    const previous = state.conversationDraft;
    $(".return-chat span").textContent = previous?.prompt || "请描述你的设计需求，“/”使用技能，“@”引用参考";
    dock.append(composer);
    $(".dock-head strong").textContent = draft.kind === "video" ? "视频生成" : "图片生成";
  } else {
    $("#chat-input").append(composer);
  }
  const trigger = $(".generator-trigger");
  const video = panel === "dock" && draft.kind === "video";
  trigger.dataset.act = video ? "video" : "image";
  const label = video ? "视频生成" : "图像生成";
  trigger.innerHTML = icon(video ? "Clapperboard" : "ImagePlus", 16) + "<span>" + label + "</span>";
  trigger.title = label;
  trigger.setAttribute("aria-label", label);
  trigger.classList.toggle("active", panel === "dock");
  compose(state, focus);
  renderMessages(state, panel === "chat");
}
export function saveStatus(state, status, error) {
  const label = {
    saved: "已自动保存",
    saving: "保存中…",
    conflict: "其他窗口已修改此项目",
    error: error || "保存失败",
  }[status];
  const target = $("#save");
  target.innerHTML = icon(
    status === "saving" ? "CloudUpload" : status === "saved" ? "CloudCheck" : "CloudOff",
    16,
  );
  target.title = label;
  target.setAttribute("aria-label", label);
  const warning = $("#save-alert");
  warning.hidden = !["error", "conflict"].includes(status);
  if (!warning.hidden)
    warning.innerHTML =
      "<span>" +
      esc(label) +
      "</span>" +
      (status === "conflict"
        ? button("reload", "", "载入最新", "", true)
        : button("save", "", "重试", "", true)) +
      button("save-copy", "", "另存副本", "", true);
  $("#title").textContent = state.doc.title;
  $("#thread-title").textContent = state.doc.title;
  document.title = state.doc.title + " · PAC Art";
}

function numeric(key, label, value, min, max) {
  return (
    '<input type="number" title="' +
    label +
    '" aria-label="' +
    label +
    '" data-prop="' +
    key +
    '" value="' +
    Math.round(value) +
    '" min="' +
    min +
    '" max="' +
    max +
    '">'
  );
}
function fontOptions(node) {
  const faces = savedTypeFaces();
  const current = validTypeFace(node.typeFace)
    ? "face:" + JSON.stringify(node.typeFace)
    : node.font || "sans";
  if (validTypeFace(node.typeFace)) faces.unshift(node.typeFace);
  const choices = new Map(faces.map((face) => ["face:" + JSON.stringify(face), face.name]));
  return select("font", [...fontEntries, ...choices, ["generate", "＋ 字体生成"]], current, "字体");
}
function swatch(key, label, color) {
  return (
    '<label class="swatch" title="' +
    label +
    '"><input aria-label="' +
    label +
    '" type="color" data-prop="' +
    key +
    '" value="' +
    esc(color) +
    '"></label>'
  );
}
function penSettings(n) {
  return (
    swatch("color", "颜色", n.color ?? "#161619") +
    "<span>线宽</span>" +
    numeric("stroke", "线宽", n.stroke ?? 3, 1, 150) +
    divider +
    "<span>不透明度</span>" +
    numeric("opacity", "不透明度 (%)", (n.opacity ?? 1) * 100, 1, 100) +
    "<span>%</span>"
  );
}
function controls(list, state) {
  const n = list[0];
  const action = (id, glyph, label, show = false, on = false) =>
    button(id, glyph, label, on ? "on" : "", show);
  if (list.some((item) => item.locked))
    return action("lock", "LockOpen", "解锁", true) + action("more", "Ellipsis", "更多");
  const common = action("more", "Ellipsis", "更多");
  if (n.reportOf && list.every((row) => row.reportOf === n.reportOf) && list.length > 1)
    return (
      action("report-preview", "Play", "预览看板", true) +
      action("report-download", "Download", "下载 HTML", true) +
      action("ungroup", "Ungroup", "取消组合") +
      action("export", "Image", "导出选区") +
      common
    );
  if (n.prototypeOf && list.every((row) => row.prototypeOf === n.prototypeOf) && list.length > 1)
    return (
      action("prototype-preview", "Play", "预览原型", true) +
      action("prototype-download", "Download", "下载 HTML", true) +
      action("ungroup", "Ungroup", "取消组合") +
      action("export", "Image", "导出选区") +
      common
    );
  if (list.length > 1)
    return (
      action("to-prompt", "AtSign", "引用", true) +
      (list.some((n) => n.group)
        ? action("ungroup", "Ungroup", "取消组合", true)
        : action("group", "Group", "组合", true)) +
      action("align-x", "AlignHorizontalJustifyCenter", "水平居中") +
      action("align-y", "AlignVerticalJustifyCenter", "垂直居中") +
      action("arrange", "AlignJustify", "对齐与分布") +
      action("flatten", "Layers", "合并为图片") +
      divider +
      (list.every((n) => n.kind === "image") ? action("gif", "ImagePlay", "GIF动图", true) : "") +
      action("export", "Download", "导出选区") +
      common
    );
  if (n.kind === "image" && n.vector)
    return (
      action("to-prompt", "AtSign", "引用") +
      action("vector-download", "Download", "下载 SVG", true) +
      action("save-asset", "Bookmark", "保存到我的资产", true) +
      action("transform", "RotateCw", "翻转与旋转", true) +
      action("export", "Image", "其他格式", true) +
      common
    );
  if (editableBar(list)) return mediaBar(state, n.kind);
  const color = swatch("color", "颜色", n.color ?? (n.kind === "frame" ? "#ffffff" : "#161619"));
  if (n.kind === "text")
    return (
      fontOptions(n) +
      numeric("fontSize", "字号", n.fontSize || 48, 4, 1600) +
      color +
      divider +
      action("bold", "Bold", "加粗", false, n.bold) +
      action("italic", "Italic", "斜体", false, n.italic) +
      ["Left", "Center", "Right"]
        .map((key, i) =>
          action(
            "text-" + key.toLowerCase(),
            "Align" + key,
            ["左对齐", "居中", "右对齐"][i],
            false,
            (n.align || "left") === key.toLowerCase(),
          ),
        )
        .join("") +
      divider +
      action("edit-text", "Pencil", "编辑文字") +
      common
    );
  return (
    (closedShape(n)
      ? color +
        action(
          "no-fill",
          n.noFill ? "PaintBucket" : "Ban",
          n.noFill ? "恢复填充" : "无填充",
          false,
          n.noFill,
        ) +
        divider +
        "<span>描边</span>" +
        swatch("strokeColor", "描边颜色", n.strokeColor ?? "#222222") +
        numeric("stroke", "描边宽度", n.stroke ?? 0, 0, 150) +
        (n.kind === "rect" || n.kind === "frame"
          ? "<span>圆角</span>" + numeric("radius", "圆角", n.radius || 0, 0, 16384)
          : "")
      : penSettings(n)) +
    divider +
    action("rotate", "RotateCw", "旋转 90°") +
    action("flip", "FlipHorizontal2", "水平翻转") +
    action("duplicate", "CopyPlus", "创建副本") +
    action("export", "Download", "导出") +
    common
  );
}

export function selection(state, list) {
  const context = $("#context");
  const pencil = !list.length && state.canvas?.brush?.();
  context.hidden = !pencil && (!list.length || list.every((n) => n.hidden));
  if (!context.hidden) {
    const content = pencil
      ? penSettings(pencil) + divider + button("finish-brush", "Check", "完成", "", true)
      : controls(list, state);
    if (context.dataset.controls !== content) {
      context.dataset.controls = content;
      context.innerHTML = content;
      if (editableBar(list)) fitBar(context);
    }
  }
  if ($("#inline-edit").dataset.id !== list[0]?.id || list.length !== 1) $("#inline-edit").hidden = true;
  drawLayers(state, list);
}
export function contextMenu(anchor, state, run) {
  const list = state.canvas.picked(),
    n = list[0];
  const selection = n
    ? [
        list.length === 1 &&
          n.asset &&
          state.doc.messages.some((row) => row.result === n.asset && row.job?.kind === n.kind) && [
            "生成详情",
            "List",
            "generation-details",
          ],
        n.prompt && ["复用提示词", "WandSparkles", "reuse"],
        n.kind === "video" &&
          list.length === 1 &&
          state.caps?.videoModels?.some((m) => m.modes.includes("video-to-video")) && [
            "视频编辑",
            "WandSparkles",
            "video-edit",
          ],
        n.kind === "video" && list.length === 1 && ["延长视频", "Film", "extend"],
        n.kind === "video" && list.length === 1 && ["视频变清晰", "ImageUpscale", "clip-enhance"],
        n.kind === "video" && list.length === 1 && ["视频去背景", "ScanFace", "clip-cutout"],
        n.vector && list.length === 1 && ["下载 SVG", "Download", "vector-download"],
        list.length === 1 &&
          ["image", "video"].includes(n.kind) && ["保存到我的资产", "Bookmark", "save-asset"],
        list.length > 1 && ["合并为图片", "Layers", "flatten"],
        n.kind === "image" && list.length === 1 && ["标记", "MapPin", "mark-image", "M"],
        n.kind === "image" &&
          list.length === 1 &&
          canSpeak(state.caps) && ["口播视频", "AudioLines", "talking", "@lip-sync"],
        n.kind === "image" && list.length === 1 && ["提取品牌配色", "Pipette", "extract-palette"],
        n.kind === "image" && ["提升清晰度", "ImageUpscale", "upscale"],
        n.kind === "image" && ["移除背景", "Eraser", "remove-bg"],
        n.kind === "image" && list.length === 1 && ["实物效果", "Shirt", "mockup"],
        n.kind === "image" && list.length === 1 && ["编辑元素", "Layers", "edit-elements"],
        ...(n.kind === "image" && list.length === 1
          ? imageTools.map(([id, title, glyph]) => [title, glyph, id])
          : []),
        n.kind === "image" && n.crop && ["恢复裁剪", "RotateCcw", "uncrop"],
        [list.length === 1 ? "图层属性" : "调整不透明度", "Settings2", "properties"],
        list.length === 1 && ["图层历史", "History", "layer-history"],
        ["复制", "Copy", "copy", "⌘C"],
        ["创建副本", "CopyPlus", "duplicate", "⌘D"],
        list.length > 1 && !list.some((item) => item.locked) && ["对齐与分布", "AlignJustify", "arrange"],
        list.length > 1 && ["组合", "Group", "group", "⌘G"],
        n.group && ["取消组合", "Ungroup", "ungroup", "⇧⌘G"],
        "-",
        ["置于顶层", "BringToFront", "front"],
        ["上移一层", "MoveUp", "raise", "]"],
        ["下移一层", "MoveDown", "lower", "["],
        ["置于底层", "SendToBack", "back"],
        ["旋转 90°", "RotateCw", "rotate"],
        ["水平翻转", "FlipHorizontal2", "flip"],
        [n.locked ? "解锁" : "锁定", n.locked ? "LockOpen" : "Lock", "lock"],
        [n.hidden ? "显示" : "隐藏", "Eye", "hide"],
        "-",
        ["导出选区", "Download", "export"],
        ["删除", "Trash2", "delete", "⌫", "danger"],
      ]
    : [
        ["粘贴图层", "ClipboardPaste", "paste", "⌘V"],
        ["导入素材", "Upload", "import"],
        ["从素材库添加", "Images", "library"],
        "-",
        ["适应画布", "Maximize", "fit", "⌘0"],
        ["画布背景", "Palette", "background"],
        ["智能参考线", "ScanLine", "guides", storage.get("guides", true)],
        ["显示网格", "Grid2x2", "grid", $("#viewport").classList.contains("grid")],
      ];
  menu(anchor, toolbarMenu(state, list, selection), run);
}
export function renderMessages(state, bottom = false) {
  const { messages } = state.doc;
  const running = messages.filter((m) => ["submitting", "pending", "paused"].includes(m.job?.state));
  const progress = $("#pending");
  progress.hidden = !running.length;
  progress.innerHTML = running
    .slice(-4)
    .map((m) => {
      const status =
        m.job.state === "submitting"
          ? "等待回执"
          : m.job.state === "paused"
            ? "查询已暂停"
            : m.job.kind === "chat"
              ? "正在构思"
              : m.job.kind === "image"
                ? "正在生成图片"
                : "正在生成视频";
      return (
        '<button data-act="show-job" data-id="' +
        m.id +
        '" class="float' +
        (m.job.state === "paused" ? "" : " working") +
        '" title="' +
        esc(m.job.prompt) +
        '">' +
        icon(m.job.state === "paused" ? "CircleAlert" : "Loader", 16) +
        "<span>" +
        status +
        "</span>" +
        icon("ChevronRight", 14) +
        "</button>"
      );
    })
    .join("");
  const list = messages.filter((m) => (m.conversation ?? "default") === state.chatId);
  const creating = state.draft.skill?.id === "skill-creator";
  const empty = creating
    ? '<div class="chat-empty create-personal"><h2>准备怎么开启你的创作？</h2>' +
      button("attach", "Paperclip", "上传本地参考", "secondary", true) +
      button("choose-skill", "ScrollText", "选择技能开始创作", "secondary", true) +
      button("mention", "Palette", "添加品牌素材", "secondary", true) +
      button("new-item", "Pencil", "手动编写技能", "secondary", true, 'data-id="skill"') +
      "</div>"
    : '<div class="chat-empty start-options"><h2>准备怎么开启你的创作？</h2>' +
      button("attach", "PanelLeft", "上传本地参考", "secondary", true) +
      button("choose-skill", "ScrollText", "选择 Skill 开始创作", "secondary", true) +
      button("kit-picker", "Shapes", "上传品牌素材", "secondary", true) +
      button("pinterest", "Pin", "从 Pinterest 导入", "secondary", true) +
      "</div>";
  refreshConversation(state, list, bottom, empty);
}
