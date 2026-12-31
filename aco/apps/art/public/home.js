import { activeMedia } from "./mediaModels.js";
import { $, api, button, dialog, esc, icon, isVideo, mediaURL, menu, storage } from "./common.js";
import { tools } from "./creative.js";
import { renderExplore } from "./explore.js";
import { watchDates } from "./personalSchedules.js";
import { renderPersonal } from "./personal.js";
import { renderKits } from "./kits.js";
import { recipeFor } from "./recipes.js";
import { catalog } from "./skills.js";
import { compose } from "./composer.js";
import { fetchLibrary, drawLibrary, savedChoices } from "./library.js";

export const nav = {
  home: ["首页", "House"],
  projects: ["项目", "FolderClosed"],
  skills: ["技能", "ScrollText"],
  assets: ["我的资产", "Shapes"],
  profile: ["个人主页", "UserRound"],
  schedules: ["设计委托", "AlarmClock"],
  arti: ["Arti", "Bot"],
  brand: ["品牌资料", "Palette"],
};
const ideas = [
  ["新年 Skills", "Gift"],
  [
    "电商",
    "ShoppingBag",
    [
      ["taobao-detail", "出完整详情页套图与模块文案"],
      ["listing", "为我的产品出九宫格多角度图"],
      ["aplus", "为我的产品做一套品牌详情页"],
    ],
  ],
  [
    "社交媒体",
    "MessagesSquare",
    [
      ["channel", "出一组 Instagram 与小红书系列图"],
      ["redbook", "为这篇笔记设计高辨识度的封面"],
      ["social", "围绕同一主题制作一套社媒图文"],
    ],
  ],
  [
    "品牌",
    "Grid2x2",
    [
      ["brand-direction", "梳理我的品牌 DNA，出品牌视觉情绪板"],
      ["logo-material", "为我的 Logo 出三种材质的 3D 材质探索图"],
      ["mockup", "按我的 Logo 生成品牌周边 Mockup"],
    ],
  ],
  [
    "创意",
    "Blend",
    [
      ["anime", "把我的角色做成动漫角色设定板"],
      ["palette", "从我的照片中提取一组主色和辅助色"],
      ["story", "让我的角色走进一本绘本"],
    ],
  ],
  [
    "网站",
    "PanelsTopLeft",
    [
      ["web-product", "按业务需求做一组 Web 产品核心页面"],
      ["product-site", "按我的产品需求做一组网页核心页面"],
      ["app-store", "出合规的应用图标与商店推广图"],
    ],
  ],
  [
    "视频创作",
    "Clapperboard",
    [
      ["variants", "将 [视频素材] 裂变成多条视频"],
      ["remake", "复刻 [参考视频]"],
      ["review", "复盘上传的 [原视频] 和 [投放数据] 并提出迭代建议"],
    ],
  ],
];
export function renderIdeas(index = 0) {
  const root = $(".ideas");
  const selected = ideas[index]?.[2];
  root.classList.toggle("open", !!selected);
  root.innerHTML = !selected
    ? ideas
        .map(([label, glyph], i) => button("idea", glyph, label, "", true, 'data-index="' + i + '"'))
        .join("")
    : '<div class="idea-tabs">' +
      ideas
        .slice(1)
        .map(([label, glyph], i) =>
          button(
            "idea",
            glyph,
            label,
            "",
            false,
            'data-index="' + (i + 1) + '" aria-pressed="' + (i + 1 === index) + '"',
          ),
        )
        .join("") +
      '<span class="spacer"></span>' +
      button("close-ideas", "X", "关闭") +
      "</div>" +
      selected
        .map(
          ([id, hint]) =>
            '<button class="idea-sample" data-act="fill-idea" data-id="' +
            id +
            '" data-hint="' +
            esc(hint) +
            '">用 <b>' +
            icon("ScrollText", 14) +
            esc(recipeFor(id).title) +
            "</b><span>" +
            esc(hint) +
            "</span></button>",
        )
        .join("");
  if (!selected) $("button", root).insertAdjacentHTML("beforeend", icon("ChevronRight", 12));
}
function sidebar(state) {
  const recent = state.projects.filter((p) => !p.archived).slice(0, 32);
  return (
    '<aside class="sidebar"><header><button data-act="home" class="logo" title="PAC Art 首页"><img src="mark.webp" alt="">' +
    "</button>" +
    button("collapse", "PanelLeft", "收起侧边栏") +
    "</header>" +
    button("new", "Plus", "新建项目", "new-project", true) +
    "<nav>" +
    Object.entries(nav)
      .filter(([id]) => id !== "brand")
      .map(([id, [title, glyph]]) =>
        button("page", glyph, title, state.page === id ? "current" : "", true, 'data-id="' + id + '"'),
      )
      .join("") +
    '</nav><div class="recent"><div class="subtle-heading">最近项目</div>' +
    recent
      .map(
        (p) =>
          '<div class="recent-item">' +
          button(
            "open",
            p.starred ? "Star" : "",
            p.title,
            p.starred ? "starred" : "",
            true,
            'data-id="' + p.id + '"',
          ) +
          button("project-more", "Ellipsis", "项目菜单", "", false, 'data-id="' + p.id + '"') +
          "</div>",
      )
      .join("") +
    '</div><footer><div class="sidebar-foot"><button data-act="page" data-id="profile" class="art-account">' +
    '<img src="' +
    (state.profile?.avatar ? mediaURL(state.profile.avatar) : "mark.webp") +
    '" alt=""><span>' +
    esc(state.profile?.name || "PAC Art") +
    "</span></button>" +
    button("settings", "SlidersHorizontal", "连接设置") +
    button("theme", "Sun", "外观") +
    '</div><div class="sidebar-foot">' +
    button("page", "Palette", "品牌资料", "", true, 'data-id="brand"') +
    button("help", "CircleHelp", "使用指南") +
    "</div></footer></aside>"
  );
}
function shortcuts() {
  return (
    '<div class="shortcuts">' +
    tools
      .slice(0, 5)
      .map(
        ([key, name, , description], i) =>
          '<button data-act="quick" data-id="' +
          key +
          '" title="' +
          description +
          '"><div class="tool-picture" style="--x:' +
          (i % 2) * 100 +
          "%;--y:" +
          Math.floor(i / 2) * 50 +
          '%">' +
          (i === 0
            ? '<i class="checker"></i><i class="hair-crop"><b></b><b></b><b></b><b></b></i>'
            : i === 1
              ? '<i class="video-preview"><b></b><b></b><b></b></i>'
              : i === 2
                ? '<canvas class="low-res" aria-hidden="true" width="16" height="18"></canvas><i class="upscale">' +
                  icon("ImageUpscale", 15) +
                  " Upscale</i>"
                : i === 3
                  ? '<i class="subject-mark"></i><i class="mark-edit">1</i>'
                  : "") +
          "</div><span>" +
          name +
          "</span></button>",
      )
      .join("") +
    "</div>"
  );
}
// Use a small sample of the same scene to demonstrate the before/after slider.
function previewUpscale() {
  const canvas = $(".low-res");
  if (!canvas) return;
  const image = new Image();
  image.onload = () => {
    if (!canvas.isConnected) return;
    const w = image.naturalWidth / 4,
      h = image.naturalHeight / 3;
    canvas.getContext("2d").drawImage(image, w, h, w, h, 0, 0, canvas.width, canvas.height);
  };
  image.src = "templates/tool-scenes.webp";
}
const saved = () => storage.get("bookmarks", []);
export function toggleBookmark(key) {
  const list = saved();
  storage.set("bookmarks", list.includes(key) ? list.filter((k) => k !== key) : [...list, key]);
}
export function gallery(state) {
  return renderExplore(state, state.actions);
}
function projectList(state) {
  const { projectFilter: filter, search } = state;
  const archived = filter === "archived";
  const list = state.projects.filter(
    (p) =>
      !!p.archived === archived &&
      (filter !== "starred" || p.starred) &&
      p.title.toLowerCase().includes(search.trim().toLowerCase()),
  );
  const create = !archived && !search && filter === "all";
  const date = new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "long", day: "numeric" });
  return list.length || create
    ? '<div class="project-grid' +
        (storage.get("project-list", false) ? " rows" : "") +
        '">' +
        (create
          ? '<article class="create-project">' +
            button("new", "Plus", "新建项目", "cover") +
            '<div class="caption">' +
            button("new", "", "新建项目", "", true) +
            "</div></article>"
          : "") +
        list
          .map((p) => {
            const key = 'data-id="' + esc(p.id) + '"';
            return (
              "<article " +
              key +
              '><button class="cover" data-act="open" ' +
              key +
              ' title="' +
              esc(p.title) +
              '">' +
              (p.cover ? '<img alt="" src="' + mediaURL(p.cover) + '" loading="lazy">' : "") +
              (p.starred ? icon("Star", 16) : "") +
              '</button><div class="caption">' +
              button("open", "", p.title, "", true, key) +
              button("project-more", "Ellipsis", "项目菜单", "", false, key) +
              "</div><small>更新于 " +
              date.format(new Date(p.updatedAt)) +
              "</small></article>"
            );
          })
          .join("") +
        "</div>"
    : empty(
        "FolderOpen",
        search ? "没有匹配的项目" : archived ? "回收站为空" : "还没有星标项目",
        search
          ? "请尝试其他关键词。"
          : archived
            ? "移到回收站的项目会出现在这里。"
            : "从项目菜单中添加星标。",
      );
}
export function refreshProjects(state) {
  const target = $("#project-list");
  if (!target) return;
  target.innerHTML = projectList(state);
  target.oncontextmenu = (e) => {
    const row = e.target.closest("article[data-id]");
    if (!row) return;
    e.preventDefault();
    state.actions.run("project-more", { left: e.clientX, top: e.clientY, bottom: e.clientY }, row.dataset.id);
  };
}
export function projectMenu(anchor, project, run) {
  menu(
    anchor,
    [
      ["重命名", "Pencil", "rename"],
      [project.starred ? "取消星标" : "添加星标", "Star", "star"],
      ["创建副本", "Copy", "clone"],
      "-",
      [
        project.archived ? "恢复项目" : "移到回收站",
        project.archived ? "ArchiveRestore" : "Archive",
        "archive",
      ],
      project.archived && ["永久删除", "Trash2", "remove", "", "danger"],
    ],
    (action) => run(action, project.id),
  );
}
function empty(glyph, title, description, action, label) {
  return (
    '<div class="empty">' +
    icon(glyph, 34) +
    "<h3>" +
    title +
    "</h3><p>" +
    description +
    "</p>" +
    (action ? button(action, "Plus", label, "secondary", true) : "") +
    "</div>"
  );
}
export function assetGrid(items, action) {
  return (
    '<div class="asset-grid">' +
    items
      .map(
        ({ id }, i) =>
          '<button data-act="' +
          action +
          '" data-id="' +
          id +
          '" aria-label="选择素材 ' +
          (i + 1) +
          '">' +
          (isVideo(id)
            ? '<video preload="metadata" muted playsinline src="' + mediaURL(id) + '"></video>' + icon("Play")
            : '<img loading="lazy" alt="" src="' + mediaURL(id) + '">') +
          "</button>",
      )
      .join("") +
    "</div>"
  );
}
export async function populateAssets() {
  const el = $("#asset-list");
  if (!el) return;
  const { assets } = await api("api/assets");
  el.innerHTML = assets.length
    ? assetGrid(assets, "asset")
    : empty(
        "Images",
        "收藏你的创作素材",
        "上传或生成的图片与视频会自动保存在这里。",
        "library-upload",
        "上传素材",
      );
}
export async function pickAsset(state, ref) {
  const modal = dialog(
    ref ? "选择参考素材" : "从素材库添加",
    '<div id="picker" class="picker">正在读取素材…</div>',
    button(ref ? "attach" : "import", "Upload", "从设备上传", "secondary", true),
  );
  const el = $("#picker", modal);
  const [{ assets }] = await Promise.all([api("api/assets"), ref ? fetchLibrary(state) : null]);
  const videos =
    state.draft.kind === "chat" ||
    (state.draft.kind === "video" && activeMedia(state.draft, state.caps)?.maxReferenceVideos);
  const onCanvas =
    state.doc?.nodes.filter((n) => (n.kind === "image" || (videos && n.kind === "video")) && !n.hidden) ?? [];
  const action = ref ? "choose-ref" : "place";
  const list = assets.filter((a) => !ref || videos || !isVideo(a.id));
  el.innerHTML =
    (ref ? savedChoices(state) : "") +
    (onCanvas.length && ref
      ? "<h3>当前画布</h3>" +
        assetGrid(
          onCanvas.map((n) => ({ id: n.asset })),
          action,
        )
      : "") +
    "<h3>我的素材</h3>" +
    (list.length ? assetGrid(list, action) : "<p>先上传一张图片开始创作。</p>");
}
export function showWork(w) {
  const footer =
    button("place-example", "Plus", "放入画布", "secondary", true, 'data-id="' + w.key + '"') +
    button("use-example", "WandSparkles", "使用提示词", "primary", true, 'data-id="' + w.key + '"');
  dialog(
    w.title,
    '<div class="example"><img src="' +
      w.src +
      '" alt="' +
      w.title +
      '">' +
      "<h3>提示词</h3><p>" +
      esc(w.prompt) +
      "</p></div>",
    footer,
  );
}

export function renderHome(state) {
  const archive = state.projectFilter === "archived";
  const personal = ["profile", "schedules", "arti"].includes(state.page);
  const page = state.page;
  const headers =
    '<header class="page-heading"><h1>' +
    (page === "projects" && archive ? "回收站" : nav[page][0]) +
    "</h1>" +
    (page === "projects"
      ? '<div class="project-options"><label class="project-search">' +
        icon("Search", 16) +
        '<input type="search" aria-label="搜索项目" placeholder="搜索项目" value="' +
        esc(state.search) +
        '"></label>' +
        (!archive
          ? button(
              "filter",
              "Star",
              "星标项目",
              state.projectFilter === "starred" ? "on" : "",
              false,
              'data-id="' + (state.projectFilter === "starred" ? "all" : "starred") + '"',
            )
          : "") +
        button(
          "project-view",
          storage.get("project-list", false) ? "LayoutGrid" : "List",
          storage.get("project-list", false) ? "网格视图" : "列表视图",
        ) +
        button(
          "filter",
          archive ? "ArrowLeft" : "Trash2",
          archive ? "返回项目" : "回收站",
          "",
          true,
          'data-id="' + (archive ? "all" : "archived") + '"',
        ) +
        "</div>"
      : page === "brand"
        ? button("new-item", "Plus", "新建品牌", "primary", true, 'data-id="brand"')
        : page === "skills"
          ? '<div class="skill-create">' +
            button("create-skill", "", "创建", "", true) +
            button("skill-more", "ChevronDown", "更多创建方式") +
            "</div>"
          : "") +
    "</header>";
  const welcome =
    '<section class="welcome"><h1>欢迎来到 PAC Art</h1><div class="composer" id="compose"></div>' +
    '<div class="ideas"></div></section><section class="utilities"><div class="tool-head"><h2>实用工具</h2>' +
    button("more-tools", "ChevronDown", "更多工具", "", true, 'aria-expanded="false"') +
    "</div>" +
    shortcuts() +
    '</section><section id="gallery"></section>';
  const main =
    page === "home"
      ? welcome
      : personal
        ? '<div id="personal-page"></div>'
        : page === "assets"
          ? '<div id="kits-page"></div>'
          : headers +
            (page === "projects"
              ? '<div id="project-list"></div>'
              : page === "brand"
                ? '<div id="saved-list"></div>'
                : '<div id="skill-browser"></div>');
  const banner =
    page === "home" && !storage.get("hide-tips", false)
      ? '<div class="art-tips"><div><kbd>A</kbd><kbd>S</kbd><kbd>/</kbd><kbd>@</kbd></div>' +
        "<span>在画布按 A 生成图片、S 生成视频，在对话中输入 / 使用技能、@ 引用参考。</span>" +
        button("help", "", "使用指南", "", true) +
        button("dismiss-tips", "X", "关闭提示") +
        "</div>"
      : "";
  $("#app").innerHTML =
    banner +
    '<div id="home" class="' +
    (storage.get("collapsed", false) ? "collapsed" : "") +
    '">' +
    sidebar(state) +
    '<button data-act="collapse" class="shade" aria-label="关闭导航"></button><div class="page" id="page">' +
    button("collapse", "PanelLeft", "展开侧边栏", "expand") +
    '<div class="page-content ' +
    page +
    '">' +
    main +
    "</div></div></div>";
  watchDates(state);
  if (page === "home") {
    previewUpscale();
    compose(state);
    renderIdeas();
    gallery(state);
  }
  if (personal) return renderPersonal(state, state.actions);
  if (page === "assets") return renderKits(state, state.actions);
  if (page === "projects") refreshProjects(state);
  if (page === "skills") return catalog(state);
  if (page === "brand") return fetchLibrary(state).then(() => drawLibrary(state));
}
