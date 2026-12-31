import { $, $$, api, dialog, esc, icon, isVideo, mediaURL, menu, storage, toast, uid } from "./common.js";
import { works } from "./creative.js";
import { categories } from "./kitData.js";
import { kitCard, kitKeys, kitTabs, kitsFor } from "./kits.js";
import { fetchLibrary } from "./library.js";
import { groups, recipeFor, recipes } from "./recipes.js";
import { referenceMime } from "./referenceData.js";
import { cover, favorites } from "./skills.js";
import { upload } from "./render.js";

const tabs = { explore: "探索", assets: "我的素材", clips: "灵感采集", pinterest: "Pinterest" };
const holiday = [
  "ny-hero",
  "ny-poster",
  "ny-banner",
  "ny-ads",
  "newsletter",
  "ny-social",
  "new-year-invite",
  "ny-portrait",
  "ny-film",
];
const featured = [
  ...holiday,
  "promotion",
  "identity",
  "editorial",
  "commercial",
  "portrait-sheet",
  "redbook",
  "store-kit",
  "diary",
  "live-kit",
  "cover",
  "listing",
  "meta",
  "banner",
  "web-product",
  "channel",
];
const channels = {
  设计: ["广告创意", "社交媒体"],
  插画: ["社交媒体"],
  电商: ["电商", "广告创意"],
  品牌: ["品牌"],
  视频: ["视频创作", "代码影片"],
};
const saved = () => storage.get("bookmarks", []);
const clipsPath = "api/personal/clips";
const report = (error) => toast(error.message || "操作失败，请重试。");

function option(label, key, selected, attr) {
  return `<button data-${attr}="${esc(key)}" aria-pressed="${selected}">${esc(label)}</button>`;
}

function promotionCard(id) {
  const skill = recipeFor(id);
  const label = id === "ny-banner" ? "新年 Banner" : skill.title;
  return `<button data-act="recipe" data-id="${id}" aria-label="使用技能 ${esc(label)}">
    <div class="discover-crop">${cover(skill.cover)}<span>使用技能</span></div>
    <span>${esc(label)}</span>
  </button>`;
}

function promotion() {
  return `<section class="discover-feature">
    <button class="discover-intro" data-festival>
      <strong>新年，新的创意可能</strong>
      <small>发现新鲜 Skills，开启下一场营销 ${icon("ArrowUpRight", 14)}</small>
    </button>
    ${["ny-poster", "ny-ads", "ny-banner", "ny-social"].map(promotionCard).join("")}
  </section>`;
}

export function showNewYear() {
  const modal = dialog(
    "新年 Skills",
    `<div class="discover-festival">${holiday.map(promotionCard).join("")}</div>`,
  );
  modal.dataset.panel = "festival";
}

function card(item, bookmarks) {
  const skill = !item.key;
  const id = item.key ?? item.id;
  const title = esc(item.title);
  const isSaved = !skill && bookmarks.includes(id);
  const image = skill ? cover(item.cover) : `<img loading="lazy" src="${item.src}" alt="">`;
  const label = skill ? "使用技能" : "使用提示词";
  return `<article class="discover-card">
    <button class="discover-open" data-act="${skill ? "recipe" : "example"}" data-id="${id}" aria-label="${title}">
      <div class="discover-crop">${image}
        ${(item.output ?? item.kind) === "video" ? `<i>${icon("Play", 14)}</i>` : ""}
        <span>开始制作</span>
      </div>
      <div class="discover-caption"><span>${title}</span>${skill ? "<small>Skill 案例</small>" : ""}</div>
    </button>
    ${
      skill
        ? ""
        : `<button class="discover-save" data-act="bookmark" data-id="${id}"
      aria-label="${isSaved ? "取消收藏" : "收藏灵感"}" aria-pressed="${isSaved}">
      ${icon(isSaved ? "BookmarkCheck" : "Bookmark", 16)}</button>`
    }
    <button class="discover-go" data-act="${skill ? "recipe" : "use-example"}" data-id="${id}"
      aria-label="${label} · ${title}" title="${label}">${icon("ArrowUpRight", 16)}</button>
  </article>`;
}

function recommendations(group) {
  const all = group === groups[0];
  const list = all ? featured.map(recipeFor) : recipes.filter((r) => r.channels.includes(group));
  const samples = works.filter((work) => all || channels[work.category]?.includes(group));
  const ordered = [];
  for (const [i, item] of list.entries()) {
    ordered.push(item);
    if (i >= (all ? 8 : 1) && i % 2 === 0 && samples.length) ordered.push(samples.shift());
  }
  return [...ordered, ...samples];
}

function drawExplore(root, state) {
  const group = state.exploreGroup ?? groups[0];
  const bookmarks = saved();
  root.innerHTML = `<div class="discover-filters">${groups
    .map((name) => option(name === "代码影片" ? "代码成片" : name, name, group === name, "scene"))
    .join("")}</div>
    ${group === groups[0] ? promotion() + "<h2>PAC Art 精选</h2>" : ""}
    <div class="discover-grid">${recommendations(group)
      .map((item) => card(item, bookmarks))
      .join("")}</div>`;
  root.onclick = (event) => {
    const button = event.target.closest("button");
    if (!button) return;
    if (button.hasAttribute("data-festival")) return showNewYear();
    if (!button.dataset.scene) return;
    const offset = button.parentElement.scrollLeft;
    state.exploreGroup = button.dataset.scene;
    drawExplore(root, state);
    $(".discover-filters", root).scrollLeft = offset;
    $('button[aria-pressed="true"]', root).focus({ preventScroll: true });
  };
}

function linkAddress(value, pin) {
  if (!value) return "";
  let url;
  try {
    url = new URL(value);
  } catch {
    throw Error("请输入完整的网页链接。");
  }
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.href.length > 1200)
    throw Error("请填写不含账号和密码的 HTTP 或 HTTPS 网页链接。");
  if (
    pin &&
    !/(^|\.)pinterest\.(com|co\.uk|ca|de|fr|jp|es|it|com\.au|com\.mx|com\.br|co\.kr|pt|ch|at|nz|cl|ru|se|dk|ph|ie|nl|in)$|^pin\.it$/i.test(
      url.hostname,
    )
  )
    throw Error("请输入 Pinterest 或 pin.it 链接。");
  return url.href;
}

function clipCard(row) {
  const title = esc(row.title);
  const image = !row.asset
    ? icon("Link2", 30)
    : isVideo(row.asset)
      ? `<video muted preload="metadata" src="${mediaURL(row.asset)}"></video>`
      : `<img loading="lazy" src="${mediaURL(row.asset)}" alt="">`;
  return `<article class="discover-clip" data-row="${row.id}">
    <button class="discover-thumb" data-edit aria-label="编辑 ${title}">${image}</button>
    <div class="discover-caption"><span title="${title}">${title}</span>
      <button data-edit title="编辑" aria-label="编辑采集">${icon("Pencil", 14)}</button>
    </div>
    <div class="discover-actions">
      ${row.url ? `<a href="${esc(row.url)}" target="_blank" rel="noopener noreferrer" title="${esc(row.url)}">原网页 ${icon("ExternalLink", 13)}</a>` : ""}
      ${row.asset ? assetActions(row.asset, "添加到聊天") : "<button data-edit>添加图片</button><button data-link>添加到聊天</button>"}
    </div>
  </article>`;
}

function assetActions(id, label = "添加到对话") {
  return `<button data-place="${id}">放入画布</button><button data-reference="${id}">${label}</button>`;
}

function assetCard({ id, type, size }) {
  const url = mediaURL(id);
  const video = isVideo(id);
  const art = video
    ? `<video muted playsinline preload="metadata" src="${url}"></video>${icon("Play", 18)}`
    : `<img loading="lazy" src="${url}" alt="">`;
  return `<article class="discover-clip">
    <button data-act="asset" data-id="${id}" aria-label="预览${video ? "视频" : "图片"}" class="discover-thumb">${art}</button>
    <div class="discover-actions"><small>${esc(type.split("/")[1].toUpperCase())} · ${Math.max(1, Math.round(size / 1024))} KB</small>${assetActions(id)}</div>
  </article>`;
}

function attachAssetActions(root, actions) {
  root.addEventListener("click", (event) => {
    const btn = event.target.closest("[data-reference],[data-place]");
    if (!btn) return;
    const { reference, place } = btn.dataset;
    actions
      .run(reference ? "choose-ref" : "place", btn, reference || place)
      .then(() => {
        if (reference) $("#prompt")?.scrollIntoView({ block: "center" });
      })
      .catch(report);
  });
}

async function importFiles(input, imagesOnly) {
  const files = Array.from(input);
  if (files.length > 24) throw Error("一次最多导入 24 份素材。");
  for (const file of files) {
    const video = /^video\/(mp4|webm|quicktime)$/.test(file.type);
    if (!/^image\/(png|jpeg|gif|webp)$/.test(file.type) && (imagesOnly || !video))
      throw Error(imagesOnly ? "请上传 PNG、JPG、GIF 或 WebP 图片。" : "请选择支持的图片或视频。");
    if (file.size > (video ? 96 : 30) * 1024 * 1024) throw Error("图片不能超过 30 MB，视频不能超过 96 MB。");
  }
  const rows = [];
  for (const file of files) {
    const asset = await upload(file);
    if (imagesOnly && isVideo(asset)) throw Error("请选择图片。");
    rows.push({ id: uid(), title: file.name.trim().slice(0, 100) || "参考素材", asset });
  }
  return rows;
}

function fileDrop(target, files) {
  target.ondragover = (event) => {
    if (event.dataTransfer.types.includes("Files")) event.preventDefault();
  };
  target.ondrop = (event) => {
    if (!event.dataTransfer.files.length) return;
    event.preventDefault();
    event.stopPropagation();
    files(event.dataTransfer.files);
  };
  target.onpaste = (event) => {
    if (!event.clipboardData.files.length) return;
    event.preventDefault();
    event.stopPropagation();
    files(event.clipboardData.files);
  };
}

const images = "image/png,image/jpeg,image/webp,image/gif";
function loadShelf(root, show, again) {
  root.innerHTML = '<p class="discover-status" role="status">正在读取…</p>';
  return show().catch((error) => {
    if (!root.isConnected) return;
    root.innerHTML = `<p class="discover-status">${esc(error.message)} <button class="secondary">重试</button></p>`;
    $("button", root).onclick = again;
  });
}

function kitGrid(state, category) {
  const name = category === "custom" ? "自定义素材" : categories[category].name;
  const cards = kitsFor(state, category).map(
    (item) => `<div>
    ${kitCard(item)}
    <button data-act="apply-item" data-id="${item.id}" aria-label="添加到对话 · ${esc(item.title)}">
      ${icon("Plus", 14)}添加到对话
    </button>
  </div>`,
  );
  return `<div class="discover-files discover-kits"><button data-kit="create">${icon("Plus", 18)}创建${name}</button>${cards.join("")}</div>`;
}

async function drawAssets(root, state, actions) {
  const [{ assets }] = await Promise.all([api("api/assets"), fetchLibrary(state)]);
  if (!root.isConnected) return;
  const filters = { all: "全部", image: "图片", video: "视频" };
  root.innerHTML = `<div class="discover-bar"><div class="discover-categories"></div>
    <button title="已上传" aria-label="已上传" data-filter-assets="all">${icon("Images", 16)}</button>
    <button title="我的收藏" aria-label="我的收藏" data-filter-assets="saved">${icon("Bookmark", 16)}</button>
    <button class="secondary" data-upload>${icon("Upload", 16)}上传素材</button>
    <input type="file" hidden multiple accept="${images},video/mp4,video/webm,video/quicktime,.mov"></div><div class="discover-results"></div>`;
  const field = $("input", root);
  const load = $("[data-upload]", root);
  const group = $(".discover-categories", root);
  const results = $(".discover-results", root);
  function render() {
    const key = state.assetFilter;
    const category = state.kitCategory ?? "brand";
    group.innerHTML = kitTabs(key ? null : category);
    if (key) $("button", group).tabIndex = 0;
    $('[data-filter-assets="all"]', root).setAttribute("aria-pressed", String(key in filters));
    $('[data-filter-assets="saved"]', root).setAttribute("aria-pressed", String(key === "saved"));
    if (!key) {
      results.innerHTML = kitGrid(state, category);
    } else if (key === "saved") {
      const bookmarks = saved();
      const skills = favorites();
      const rows = [
        ...recipes.filter((s) => skills.includes(s.id)),
        ...works.filter((w) => bookmarks.includes(w.key)),
      ];
      results.innerHTML = rows.length
        ? `<div class="discover-grid">${rows.map((item) => card(item, bookmarks)).join("")}</div>`
        : '<p class="discover-status">你收藏的技能和灵感会显示在这里。</p>';
    } else {
      const rows = assets.filter(({ id }) => key === "all" || isVideo(id) === (key === "video"));
      results.innerHTML =
        `<div class="discover-filters">${Object.entries(filters)
          .map(([k, label]) => option(label, k, key === k, "filter-assets"))
          .join("")}</div>` +
        (rows.length
          ? `<div class="discover-files">${rows.map(assetCard).join("")}</div>`
          : '<p class="discover-status">还没有这类素材。可以上传，也可以将文件拖到这里。</p>');
    }
  }
  group.onkeydown = kitKeys;
  root.onclick = (event) => {
    if (event.target.closest('[data-act="recipe"]')) {
      $("#modal").addEventListener(
        "close",
        () => {
          if (root.isConnected) render();
        },
        { once: true },
      );
      return;
    }
    const el = event.target.closest("[data-filter-assets],[data-category],[data-kit]");
    if (!el) return;
    const { category, filterAssets, kit } = el.dataset;
    if (kit) {
      if (kit === "create") state.createKit = true;
      else state.openKit = el.closest("article").dataset.id;
      return actions.page("assets").catch(report);
    }
    if (category) state.kitCategory = category;
    state.assetFilter = filterAssets;
    render();
    if (category) $('[aria-selected="true"]', group).focus({ preventScroll: true });
    else if (!el.isConnected) $('[aria-pressed="true"]', results).focus({ preventScroll: true });
  };
  const add = async (files) => {
    if (!files.length || load.disabled) return;
    load.disabled = true;
    try {
      await importFiles(files, false);
      const current = await api("api/assets");
      if (!root.isConnected) return;
      assets.splice(0, assets.length, ...current.assets);
      state.assetFilter = "all";
      render();
    } catch (error) {
      report(error);
    } finally {
      load.disabled = false;
    }
  };
  load.onclick = () => field.click();
  field.onchange = () => {
    void add([...field.files]);
    field.value = "";
  };
  fileDrop(root.closest(".discover"), add);
  render();
}

function boardCard(name, pins) {
  const pictures = pins.filter((pin) => pin.asset && !isVideo(pin.asset)).slice(0, 3);
  return `<button class="discover-board" data-board="${esc(name)}">
    <div>${pictures.map((pin) => `<img src="${mediaURL(pin.asset)}" loading="lazy" alt="">`).join("") || icon("Folder", 28)}</div>
    <span>${esc(name || "未分类")}</span><small>${pins.length} ${pins.length > 1 ? "Pins" : "Pin"}</small>
  </button>`;
}

function clipToolbar(pin) {
  const controls = pin
    ? `<button data-refresh title="刷新" aria-label="刷新">${icon("RefreshCw", 16)}</button>
       <button data-add title="更多" aria-label="更多" aria-haspopup="menu">${icon("Ellipsis", 18)}</button>`
    : `<button data-add title="新建" aria-label="新建" aria-haspopup="menu">${icon("Plus", 18)}</button>
       <button data-filter title="筛选" aria-label="筛选" aria-haspopup="menu">${icon("SlidersHorizontal", 16)}</button>`;
  return `<div class="clip-panel-head"><h2>${pin ? "Pinterest" : "PAC Art 采集"}</h2>${controls}</div>
    <div class="discover-filters" role="tablist" aria-label="${pin ? "Pinterest" : "灵感分类"}"></div>`;
}

function clipReference({ asset, url, title }) {
  return {
    source: "connector",
    type: asset ? "image" : "link",
    ...(asset && { asset }),
    ...(url && { url }),
    title,
  };
}

function clipTile({ id, title, asset, url }) {
  const name = esc(title);
  const preview = asset
    ? `<img draggable="false" loading="lazy" src="${mediaURL(asset)}" alt="">`
    : `<span class="clip-link">${icon("Link2", 22)}<b>${name}</b><small>${esc(new URL(url).hostname)}</small></span>`;
  return `<article class="clip-tile" data-row="${esc(id)}">
      <button data-clip-reference draggable="true" title="${name}" aria-label="添加到聊天 · ${name}">
        ${preview}<span class="clip-hint">${icon("Plus", 14)}添加到聊天</span>
      </button>
      <div class="clip-tile-tools">
        ${url ? `<a href="${esc(url)}" draggable="false" title="打开原网页" aria-label="打开原网页 · ${name}" target="_blank" rel="noopener noreferrer">${icon("ExternalLink", 14)}</a>` : ""}
        <button data-edit title="编辑" aria-label="编辑 · ${name}">${icon("Pencil", 14)}</button>
      </div>
    </article>`;
}

async function drawClips(root, mode, state, actions, addReference) {
  let doc = await api(clipsPath);
  if (!root.isConnected) return;
  const pin = mode === "pinterest";
  const panel = !!addReference;
  const label = pin ? "保存 Pin" : "添加灵感";
  const toolbar = panel
    ? clipToolbar(pin)
    : `<div class="discover-bar">
    <div class="discover-filters"></div>
    <button data-add class="secondary">${icon("Plus", 16)}${label}</button>
    <button data-upload class="secondary">${icon("Upload", 16)}导入图片</button>
  </div>`;
  const contents = '<div class="discover-editor"></div><div class="discover-results"></div>';
  root.innerHTML =
    toolbar +
    `<input type="file" multiple hidden accept="${images}">
  ${pin ? '<p class="discover-source">来自你的 Pinterest 收藏 · 版权归原作者所有</p>' : ""}
  ${panel ? `<div class="clip-panel-scroll">${contents}</div>` : contents}`;
  const editor = $(".discover-editor", root);
  const filters = $(".discover-filters", root);
  const results = $(".discover-results", root);
  const add = $("[data-add]", root);
  const picker = $("input", root);
  const load = $("[data-upload]", root);
  const scroll = $(".clip-panel-scroll", root);
  const filter = $("[data-filter]", root);
  const refresh = $("[data-refresh]", root);
  let saving = false;
  let board = null;
  let boards = false;
  let type = "all";
  const rows = () => doc.clips.filter((row) => row.source === mode && (!panel || !isVideo(row.asset)));
  const groups = () => Map.groupBy(rows(), (row) => row.board || "");
  function render() {
    const folders = groups();
    if (board && !folders.has(board)) board = null;
    const selected = board === null ? rows() : (folders.get(board) ?? []);
    const list = selected.filter((row) => type === "all" || !!row.asset === (type === "image"));
    const offset = filters.scrollLeft;
    filters.innerHTML = pin
      ? option("Pins", "pins", !boards, "view") + option("Boards", "boards", boards, "view")
      : option("全部", "all", board === null, "view") +
        option("未分类", "", board === "", "board") +
        [...folders.keys()]
          .filter(Boolean)
          .map((name) => option(name, name, board === name, "board"))
          .join("");
    if (panel) {
      for (const tab of $$("button", filters)) {
        const active = tab.getAttribute("aria-pressed") === "true";
        tab.setAttribute("role", "tab");
        tab.setAttribute("aria-selected", String(active));
        tab.removeAttribute("aria-pressed");
        tab.tabIndex = active ? 0 : -1;
      }
      filters.scrollLeft = offset;
      filter?.classList.toggle("on", type !== "all");
    }
    if (boards) {
      results.innerHTML = folders.size
        ? `<div class="discover-files">${[...folders].map(([name, pins]) => boardCard(name, pins)).join("")}</div>`
        : '<p class="discover-status">没有可选的 Board</p>';
      return;
    }
    const back =
      pin && board !== null
        ? `<button class="discover-back" data-view="boards">${icon("ArrowLeft", 16)}${esc(board || "未分类")}</button>`
        : "";
    results.innerHTML =
      back +
      (list.length
        ? panel
          ? `<div class="clip-columns">${list.map(clipTile).join("")}</div>`
          : `<div class="discover-files">${list.map(clipCard).join("")}</div>`
        : `<p class="discover-status">${pin ? "没有可选的 Pin" : type === "all" ? "还没有采集的灵感" : "没有符合筛选条件的灵感"}</p>`);
  }
  const close = () => {
    editor.replaceChildren();
    add.disabled = false;
    add.focus({ preventScroll: true });
  };
  function setBusy(busy) {
    saving = busy;
    for (const el of [add, load, filter, refresh, $("fieldset", editor)]) {
      if (el) el.disabled = busy;
    }
    root.setAttribute("aria-busy", String(busy));
  }
  async function reload() {
    if (saving) return;
    setBusy(true);
    try {
      doc = await api(clipsPath);
      if (root.isConnected) render();
    } catch (error) {
      report(error);
    } finally {
      setBusy(false);
    }
  }
  async function change(makeUpdate, destination) {
    if (saving) return;
    setBusy(true);
    try {
      const clips = await makeUpdate(doc.clips);
      if (clips.length > 300) throw Error("最多保存 300 条灵感，请先移除不再需要的内容。");
      doc = await api(clipsPath, { method: "PUT", data: { version: doc.version, clips } });
      if (!root.isConnected) return;
      if (destination !== undefined) {
        boards = false;
        type = "all";
        board = board === null ? null : destination;
      }
      if (editor.childElementCount) close();
      render();
    } catch (error) {
      if (error.status === 409) {
        try {
          doc = await api(clipsPath);
          render();
        } catch (retry) {
          return report(retry);
        }
        report(Error("其他窗口已更新灵感，请检查最新内容再保存。"));
      } else report(error);
    } finally {
      setBusy(false);
    }
  }
  function edit(row) {
    if (saving) return;
    const suggestions = "boards-" + uid();
    editor.innerHTML = `<form>
      <fieldset>
        ${pin ? "<small>手动保存链接或导入图片，无需连接 Pinterest 账号。</small>" : ""}
        <input aria-label="来源链接" name="link" class="full-input" type="url" maxlength="1200"
          value="${esc(row?.url)}" placeholder="${pin ? "粘贴 Pinterest 链接" : "粘贴网页链接"}">
        <input aria-label="灵感标题" name="title" class="full-input" maxlength="100"
          value="${esc(row?.title)}" placeholder="标题（可选）">
        <input aria-label="${pin ? "Board" : "分类"}" name="folder" class="full-input" maxlength="60"
          list="${suggestions}" value="${esc(row ? row.board : board)}" placeholder="${pin ? "Board" : "分类"}（可选）">
        <datalist id="${suggestions}">${[...groups().keys()]
          .filter(Boolean)
          .map((name) => `<option value="${esc(name)}"></option>`)
          .join("")}</datalist>
        <label class="discover-choice">${row?.asset ? `<img src="${mediaURL(row.asset)}" alt="现有参考图">` : ""}
          ${row?.asset ? "替换图片" : "添加图片（可选）"}<input type="file" name="attachment" accept="${images}">
        </label>
        <div>${row ? '<button type="button" class="danger" data-remove>移除采集</button>' : ""}
          <span class="spacer"></span><button type="button" data-cancel>取消</button>
          <button type="submit" class="primary">保存</button>
        </div>
      </fieldset>
    </form>`;
    const form = $("form", editor);
    const { link, title, attachment, folder } = form.elements;
    $("[data-cancel]", editor).onclick = close;
    if (row)
      $("[data-remove]", editor).onclick = (event) => {
        const btn = event.currentTarget;
        if (btn.dataset.confirm) return change((list) => list.filter((c) => c.id !== row.id));
        btn.textContent = "确认移除";
        btn.dataset.confirm = "true";
      };
    form.onkeydown = (event) => {
      if (event.key !== "Escape" || saving) return;
      event.preventDefault();
      event.stopPropagation();
      close();
    };
    form.onsubmit = (event) => {
      event.preventDefault();
      const destination = folder.value.trim();
      void change(async (list) => {
        const url = linkAddress(link.value.trim(), pin);
        const image = attachment.files[0];
        if (row && !list.some((c) => c.id === row.id)) throw Error("此采集已被移除，请重新添加。");
        if (!image && !row?.asset && !url) throw Error("请提供链接或一张图片。");
        const asset = image ? (await importFiles([image], true))[0].asset : row?.asset;
        const name =
          title.value.trim() ||
          image?.name.trim() ||
          (url ? new URL(url).hostname : row?.title) ||
          "参考素材";
        const entry = {
          id: row?.id || uid(),
          source: mode,
          title: name.slice(0, 100),
          board: destination,
          ...(url && { url }),
          ...(asset && { asset }),
        };
        return [entry, ...list.filter((c) => c.id !== entry.id)];
      }, destination);
    };
    if (scroll) scroll.scrollTop = 0;
    link.focus();
  }
  function importImages(files) {
    if (saving || !files.length) return;
    if (editor.childElementCount) {
      if (files.length !== 1) return toast("一次只能添加一张参考图。");
      $("input[type=file]", editor).files = files;
      return;
    }
    const pending = Array.from(files);
    const destination = board ?? "";
    void change(async (list) => {
      if (pending.length + list.length > 300) throw Error("最多保存 300 条灵感。");
      const images = await importFiles(pending, true);
      return [...images.map((row) => ({ ...row, source: mode, board: destination })), ...list];
    }, destination);
  }
  function chooseImages() {
    if (editor.childElementCount) $("input[type=file]", editor).click();
    else picker.click();
  }
  if (load) load.onclick = chooseImages;
  picker.onchange = () => {
    importImages(picker.files);
    picker.value = "";
  };
  const rowFor = (button) => doc.clips.find((row) => row.id === button.closest("[data-row]").dataset.row);
  root.onclick = async (event) => {
    const button = event.target.closest(
      "[data-edit],[data-link],[data-board],[data-view],[data-clip-reference]",
    );
    if (!button || saving) return;
    if (button.hasAttribute("data-board") || button.dataset.view) {
      boards = button.dataset.view === "boards";
      board = button.dataset.board ?? null;
      render();
      if (scroll) scroll.scrollTop = 0;
      ($(".discover-back", results) ?? $('[tabindex="0"],[aria-pressed="true"]', filters)).focus({
        preventScroll: !panel,
      });
      return;
    }
    const row = rowFor(button);
    if (button.hasAttribute("data-clip-reference")) {
      if (button.disabled) return;
      button.disabled = true;
      try {
        await addReference(clipReference(row));
      } catch (error) {
        report(error);
      } finally {
        button.disabled = false;
      }
    } else if (button.hasAttribute("data-link")) {
      const prompt = [state.draft.prompt, row.url].filter(Boolean).join("\n");
      if (prompt.length > 4000) return toast("添加链接后会超过 4000 字，请先缩短描述。");
      root.closest("dialog")?.close();
      actions.direct({ ...state.draft, prompt }, state.panel === "dock");
    } else edit(row);
  };
  if (panel) {
    filters.onkeydown = navigateTabs;
    results.setAttribute("role", "tabpanel");
    root.onkeydown = (event) => {
      if (event.key === " " && event.target.closest("button")) event.stopPropagation();
    };
    root.ondragstart = (event) => {
      const button = event.target.closest("[data-clip-reference]");
      if (!button || !event.dataTransfer) return;
      event.dataTransfer.clearData?.();
      event.dataTransfer.effectAllowed = "copy";
      event.dataTransfer.setData(referenceMime, JSON.stringify(clipReference(rowFor(button))));
    };
    if (refresh) refresh.onclick = reload;
    if (filter)
      filter.onclick = () =>
        menu(
          filter,
          [
            ["全部类型", "LayoutGrid", "all", type === "all"],
            ["图片", "Image", "image", type === "image"],
            ["链接", "Link2", "link", type === "link"],
          ],
          (key) => {
            if (!root.isConnected) return;
            type = key;
            scroll.scrollTop = 0;
            render();
            filter.focus();
          },
        );
    add.onclick = () =>
      menu(
        add,
        [
          [label, "Link2", "edit"],
          ["导入图片", "ImagePlus", "upload"],
          !pin && ["刷新", "RefreshCw", "refresh"],
        ],
        (key) => {
          if (!root.isConnected) return;
          if (key === "upload") return chooseImages();
          if (key === "refresh") return reload();
          edit();
        },
      );
  } else add.onclick = () => edit();
  fileDrop(panel ? root : root.closest(".discover"), importImages);
  render();
}

export async function renderClipPanel(root, state, mode, actions, addReference) {
  const panel = document.createElement("section");
  panel.className = "clip-panel";
  panel.setAttribute("aria-label", tabs[mode]);
  root.replaceChildren(panel);
  return loadShelf(
    panel,
    () => drawClips(panel, mode, state, actions, addReference),
    () => renderClipPanel(root, state, mode, actions, addReference),
  );
}

function navigateTabs(event) {
  const buttons = $$("button", event.currentTarget);
  const index = buttons.indexOf(event.target);
  const target = {
    ArrowLeft: index - 1,
    ArrowRight: index + 1,
    Home: 0,
    End: buttons.length - 1,
  }[event.key];
  if (index < 0 || typeof target !== "number") return;
  event.preventDefault();
  event.stopPropagation();
  const tab = buttons[(target + buttons.length) % buttons.length];
  tab.focus();
  tab.click();
}

function mount(root, state, actions, mode, modal = false) {
  root.classList.add("discover");
  root.innerHTML = `<div class="discover-tabs" role="tablist" aria-label="灵感来源">${Object.entries(tabs)
    .filter(([key]) => !modal || key === "clips" || key === "pinterest")
    .map(([key, label]) => `<button role="tab" data-discover="${key}">${label}</button>`)
    .join("")}</div>
    <div class="discover-deck"></div>`;
  const bar = $(".discover-tabs", root);
  const buttons = $$("button", bar);
  function select(name) {
    if (!modal) state.exploreTab = name;
    root.onpaste = root.ondrop = root.ondragover = null;
    for (const tab of buttons) {
      const selected = tab.dataset.discover === name;
      tab.setAttribute("aria-selected", String(selected));
      tab.tabIndex = selected ? 0 : -1;
    }
    const deck = $(".discover-deck", root);
    const pane = document.createElement("section");
    pane.setAttribute("role", "tabpanel");
    pane.setAttribute("aria-label", tabs[name]);
    deck.replaceChildren(pane);
    if (name === "explore") return drawExplore(pane, state);
    attachAssetActions(pane, actions);
    loadShelf(
      pane,
      () => (name === "assets" ? drawAssets(pane, state, actions) : drawClips(pane, name, state, actions)),
      () => select(name),
    );
  }
  bar.onclick = (event) => {
    const tab = event.target.closest("button");
    if (tab && tab.getAttribute("aria-selected") !== "true") select(tab.dataset.discover);
  };
  bar.onkeydown = navigateTabs;
  select(mode);
}

export function renderExplore(state, actions) {
  const root = $("#gallery");
  if (root) mount(root, state, actions, state.exploreTab ?? "explore");
}

export function showClips(state, mode, actions) {
  const modal = dialog(tabs[mode], '<div class="discover-shelf"></div>');
  modal.dataset.panel = "clips";
  mount($(".discover-shelf", modal), state, actions, mode, true);
}
