import { generatorKits } from "./generatorKits.js";
import { audioAccept, isAudio } from "./assetTypes.js";
import {
  $,
  $$,
  api,
  ask,
  dialog,
  download,
  esc,
  icon,
  isVideo,
  mediaURL,
  menu,
  thumb,
  toast,
} from "./common.js";
import {
  accepts,
  availableFiles,
  categories,
  categoryOf,
  isAttachment,
  isKitLink,
  kitMedia,
  kitReference,
  maxFiles,
  maxSections,
  needsKitPicker,
  newKit,
  referenceCapacity,
  kitReferences,
  canUseKitFiles,
  section,
  sectionNames,
} from "./kitData.js";
import { fetchLibrary, prepareItem } from "./library.js";
import { referenceMime } from "./referenceData.js";
import { assetNode, sampleImage, upload, tracedSvg } from "./render.js";
import { newDraft } from "./composer.js";

const attachmentURL = (id) => "api/attachments/" + encodeURIComponent(id);
const images = "image/png,image/jpeg,image/gif,image/webp";
const audio = audioAccept;
const video = "video/mp4,video/webm,video/quicktime,.mov";
const accept = {
  image: images,
  logo: images,
  audio,
  video,
  reference: [images, video, audio, "application/pdf"].join(","),
};
const nameOf = (key) => (key === "custom" ? "自定义素材" : categories[key].name);
const groupTypes = {
  image: "图片",
  audio: "音频",
  video: "视频",
  reference: "参考素材",
  font: "字体",
  color: "配色",
  logo: "标志",
};
const kitsFor = (state, key) =>
  state.library.filter((item) => item.type === "brand" && categoryOf(item) === key);
export { tabs as kitTabs, card as kitCard, kitsFor, navKeys as kitKeys };
export { needsKitPicker };
const fail = (error) => toast(error.message || "无法完成操作。");
const action = (key, glyph, label, visible = false, attrs = "") =>
  `<button type="button" data-kit="${key}" title="${esc(label)}" aria-label="${esc(label)}" ${attrs}>${glyph ? icon(glyph, 16) : ""}${visible ? esc(label) : ""}</button>`;

function tabs(active) {
  return `<div class="kit-tabs" role="tablist" aria-label="素材分类">${Object.entries(categories)
    .map(
      ([key, info]) =>
        `<button role="tab" data-category="${key}" aria-selected="${key === active}" tabindex="${key === active ? 0 : -1}">${info.name}</button>`,
    )
    .join("")}</div>`;
}

function navKeys(e) {
  const tab = e.target.closest("[data-category]");
  if (!tab || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
  const list = $$("[data-category]", tab.parentElement);
  const target =
    e.key === "Home"
      ? 0
      : e.key === "End"
        ? list.length - 1
        : (list.indexOf(tab) + (e.key === "ArrowLeft" ? -1 : 1) + list.length) % list.length;
  e.preventDefault();
  list[target].click();
}

function card(item, current, options) {
  const media = kitMedia(item);
  const preview = media.slice(0, 4).map((m) => thumb(m.asset, m.name));
  if (item.palette.length && preview.length < 4)
    preview.push(
      `<span class="kit-palette">${item.palette.map((color) => `<i style="background:${color}"></i>`).join("")}</span>`,
    );
  if (preview.length < 4) {
    for (const entry of item.kit?.sections.flatMap((group) => group.items) ?? []) {
      if (entry.asset && !isAttachment(entry.asset)) continue;
      const glyph = entry.url
        ? "Link2"
        : !entry.asset
          ? "Type"
          : entry.asset.endsWith(".pdf")
            ? "FileImage"
            : "Play";
      preview.push(`<i title="${esc(entry.name)}">${icon(glyph, 18)}</i>`);
      if (preview.length === 4) break;
    }
  }
  return `<article class="kit-card" data-id="${item.id}" aria-current="${item.id === current}">
    <button class="kit-choose" aria-label="${esc(item.title)}" data-kit="select">
      <span>${esc(item.title)}</span><span class="kit-thumbs">${preview.join("") || `<i>${icon("Shapes", 16)}</i>`}</span>
    </button>
    ${options ? action("options", "Ellipsis", "更多操作") : ""}
  </article>`;
}

export async function pickKit(state, { direct, page }, selection = "brand") {
  const modal = dialog("我的素材", '<div class="kit-picker">正在加载…</div>');
  const root = $(".kit-picker", modal);
  try {
    await fetchLibrary(state);
  } catch (error) {
    root.textContent = error.message;
    return;
  }
  if (!root.isConnected || !modal.open) return;
  if (typeof selection !== "string" && !state.library.some((item) => item.id === selection.id)) {
    root.textContent = "找不到这项素材，请刷新后再试。";
    return;
  }
  let active = typeof selection === "string" ? selection : categoryOf(selection);
  let current = typeof selection === "string" ? undefined : selection;
  const draft = state.draft;
  let remaining;
  const context = () => (active === "brand" ? null : state.doc);
  const checked = () => $$("input:checked", root).map((el) => el.value);
  const allows = (files) => canUseKitFiles(draft, context(), state.caps, files);
  function referenceCount() {
    const meter = $(".kit-picker footer small", root);
    if (!meter) return;
    if ($("input", root) && remaining) {
      const selected = checked();
      meter.textContent = `已选择 ${selected.length} 项，最多可选 ${remaining} 项`;
      for (const input of $$("input", root))
        input.disabled = !input.checked && !allows([...selected, input.value]);
    } else {
      meter.textContent = "仅引用名称、描述、配色和字体";
    }
  }
  function draw() {
    const list = kitsFor(state, active);
    current = list.find((item) => item.id === current?.id) ?? list[0];
    remaining = referenceCapacity(draft, context(), state.caps);
    const files = current
      ? kitReferences(current, draft, context(), state.caps).filter(
          (entry) =>
            draft.kind === "chat" ||
            !isVideo(entry.asset) ||
            (draft.kind === "video" && state.caps?.videoModels?.length),
        )
      : [];
    const selected = [];
    for (const { asset } of files) if (!isAudio(asset) && allows([...selected, asset])) selected.push(asset);
    root.innerHTML =
      tabs(active) +
      `<div class="kit-picker-cards">${list.map((item) => card(item, current.id, false)).join("")}</div>` +
      (current
        ? `<h3>${esc(current.title)}</h3><p>${esc(current.prompt)}</p>
        <div class="kit-checks">${files
          .map(
            ({ name, asset }) =>
              `<label title="${esc(name)}">${thumb(asset, name)}${isAudio(asset) ? "<small>" + esc(name) + "</small>" : ""}<input type="checkbox" aria-label="${esc(name)}" value="${asset}" ${!remaining ? "disabled" : selected.includes(asset) ? "checked" : ""}></label>`,
          )
          .join("")}</div>
        <footer><small aria-live="polite"></small>
          ${state.doc && active === "brand" ? action("bind", "Link2", "用于整个项目", true) : ""}
          ${action("use", "Plus", "引用素材", true, 'class="primary"')}</footer>`
        : `<div class="kit-empty"><p>还没有${nameOf(active)}</p>
          ${action("manage", "Plus", "前往我的资产", true, 'class="secondary"')}</div>`);
    referenceCount();
  }
  root.onkeydown = navKeys;
  root.onchange = (e) => {
    if (e.target.checked && !allows(checked())) {
      e.target.checked = false;
      toast("请检查当前模型支持的参考类型和数量。");
    }
    referenceCount();
  };
  root.onclick = async (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    try {
      if (b.dataset.category) {
        active = b.dataset.category;
        draw();
        $('[aria-selected="true"]', root).focus();
      } else if (b.dataset.kit === "select") {
        current = state.library.find((item) => item.id === b.closest("article").dataset.id);
        draw();
        $('[aria-current="true"] .kit-choose', root)?.focus();
      } else if (b.dataset.kit === "manage") {
        if (state.doc && (state.draft.prompt || state.draft.refs.length || state.draft.skill)) {
          if (!(await ask("前往我的资产", "离开画布将清空尚未发送的对话草稿。", undefined, "继续"))) return;
        }
        state.kitCategory = active;
        modal.close();
        await page("assets");
      } else if (b.dataset.kit === "bind" && current) {
        await state.actions.run("project-brand", null, current.id);
      } else if (b.dataset.kit === "use") {
        if (state.draft !== draft) throw Error("草稿已更新，请重新选择素材。");
        const input = prepareItem(current, draft, checked(), state.caps, state.doc);
        modal.close();
        if (!state.doc && state.page !== "home") await page("home");
        direct(input, state.panel === "dock");
      }
    } catch (error) {
      fail(error);
    }
  };
  draw();
}

function entries(item, type, group, compact) {
  if (type === "color")
    return item.palette
      .map(
        (color, i) =>
          `<div class="kit-swatch" data-entry="${i}"><input type="color" aria-label="颜色 ${i + 1}" value="${color}">
      <input aria-label="色值 ${i + 1}" class="kit-hex" value="${color}" maxlength="7">${compact ? action("reference", "Plus", "添加到项目 · " + color, false, 'draggable="true" data-kind="color"') : ""}${action("remove", "X", "移除颜色")}</div>`,
      )
      .join("");
  const rows =
    type === "logo"
      ? item.logo
        ? [{ asset: item.logo, name: "Logo", vector: item.logoVector }]
        : []
      : group.items;
  return rows
    .map(({ name, asset, url, vector }, i) => {
      const preview = url
        ? icon("Link2", 22)
        : !asset
          ? icon("Type", 22)
          : isAttachment(asset)
            ? asset.endsWith(".pdf")
              ? icon("FileImage", 23)
              : icon("Play", 22)
            : thumb(asset, name);
      const ref = compact && kitReference(item, group, i);
      const label = vector ? '<small class="kit-vector">SVG</small>' : "";
      return `<div class="kit-entry" data-entry="${i}">
      ${
        ref
          ? `<button data-kit="reference" draggable="true" data-kind="${ref.type}" title="点击或拖动到项目 · ${esc(ref.title)}" aria-label="添加到项目 · ${esc(ref.title)}">${preview}</button>${action("preview", "Eye", "查看" + name)}`
          : `<button data-kit="preview" title="${esc(url ?? name)}" aria-label="查看${esc(name)}">${preview}</button>`
      }
      ${label}${type === "logo" ? "" : `<input aria-label="素材名称" value="${esc(name)}" maxlength="120">`}
      ${action("remove", "X", "移除素材")}
    </div>`;
    })
    .join("");
}

function sectionHtml(item, group, i, compact) {
  const { type, title } = group;
  const canExtract = type === "color" && kitMedia(item).some((m) => !isVideo(m.asset));
  const body = entries(item, type, group, compact);
  return `<section class="kit-group" data-group="${i}"><header>
    <input class="kit-group-title" aria-label="分组名称" maxlength="48" value="${esc(title)}">
    ${action("section", "Ellipsis", "分组操作")}<span class="spacer"></span>
    ${canExtract ? action("sample", "Pipette", "从图片提取配色") : ""}
    ${action("add", "Plus", type === "logo" && item.logo ? "替换" : "添加", true)}
  </header>${body ? `<div class="kit-entries">${body}</div>` : ""}</section>`;
}

function editor(item, category, compact) {
  const create = "创建" + nameOf(category);
  if (!item)
    return `<div class="kit-empty">${icon("Shapes", 40)}<h2>构建你的素材库</h2>
    <p>${create}，保存可复用的风格与参考</p>${action("create", "Plus", create, true, 'class="primary"')}</div>`;
  const { guide, hint } = categories[category];
  return `<div class="kit-scroll"><div class="kit-sheet">
    <header>${compact ? action("back", "ChevronLeft", "返回我的素材") : ""}<input class="kit-name" aria-label="素材套件名称" maxlength="70" placeholder="${categories[category].title}" value="${esc(item.title)}">
      <div role="status" class="kit-status"></div>${action("options", "Ellipsis", "素材套件选项")}</header>
    <div class="kit-drop">
      ${icon("Upload", 18)}
      <div><button data-kit="upload">拖拽或上传文件</button>，或 <button data-kit="link">导入 URL</button>
        <small>PNG、JPG、PDF · 最大 20 MB${category === "brand" ? " · 可解析品牌手册" : ""}</small></div>
    </div>
    <label class="kit-guide">${guide}<textarea rows="1" maxlength="3500" aria-label="${guide}" placeholder="${hint}">${esc(item.prompt)}</textarea></label>
    ${item.kit.sections.map((group, i) => sectionHtml(item, group, i, compact)).join("")}
    ${action("add-group", "Plus", "添加素材", true)}
    </div></div>
    <footer><div>${
      compact
        ? action("use", "Plus", "添加到对话", true, 'class="primary"')
        : `<button class="primary" data-kit="project">使用此素材创建项目${icon("ArrowRight", 16)}</button>`
    }</div></footer>`;
}

function showFile(entry) {
  if (entry.url) {
    const el = dialog(
      "参考链接",
      `<p>${esc(entry.name)}</p><a class="kit-link" href="${esc(entry.url)}" target="_blank" rel="noopener noreferrer">${esc(entry.url)}</a>`,
    );
    $(".kit-link", el).focus();
    return;
  }
  if (!entry.asset) return dialog("字体", `<p>${esc(entry.name)}</p>`);
  const file = entry.asset;
  const url = isAttachment(file) ? attachmentURL(file) : mediaURL(file);
  const media = isAttachment(file)
    ? file.endsWith(".pdf")
      ? `<p>PDF · ${esc(entry.name)}</p>`
      : `<audio controls src="${url}"></audio>`
    : isVideo(file)
      ? `<video controls playsinline src="${url}"></video>`
      : thumb(file, entry.name);
  const modal = dialog(
    entry.name,
    `<div class="preview">${media}</div>`,
    (entry.vector ? action("svg", "Download", "下载 SVG", true, 'class="secondary"') : "") +
      action("download", "Download", entry.vector ? "下载 PNG" : "下载", true, 'class="primary"'),
  );
  if (entry.vector)
    $('[data-kit="svg"]', modal).onclick = async () => {
      try {
        const svg = await tracedSvg(entry);
        if (!modal.open) return;
        const file = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
        download(file, entry.name + ".svg");
        setTimeout(() => URL.revokeObjectURL(file), 30000);
      } catch (error) {
        toast(error.message);
      }
    };
  $('[data-kit="download"]', modal).onclick = () => download(url, entry.name + "." + file.split(".").at(-1));
  modal.addEventListener("close", () => $$("audio,video", modal).forEach((node) => node.pause()), {
    once: true,
  });
}

async function chooseAsset(type, library) {
  const modal = dialog("选择已有素材", '<div class="picker">正在读取素材…</div>');
  const root = $(".picker", modal);
  const paths =
    type === "reference" ? ["assets", "attachments"] : [type === "audio" ? "attachments" : "assets"];
  const results = await Promise.all(paths.map((path) => api("api/" + path))).catch((error) => {
    root.textContent = error.message;
    return null;
  });
  if (!results || !root.isConnected || !modal.open) return;
  const list = availableFiles(
    type,
    results.flatMap((response) => response.assets),
    library,
  );
  root.innerHTML = !list.length
    ? "<p>还没有可用的素材，请先上传。</p>"
    : `<div class="asset-grid">${list
        .map(
          ({ asset, name }, i) =>
            `<button data-index="${i}" aria-label="选择素材 ${esc(name)}" title="${esc(name)}">${
              isAttachment(asset)
                ? `<span class="kit-doc">${icon(asset.endsWith(".pdf") ? "FileImage" : "Play", 26)}${esc(name)}</span>`
                : thumb(asset, name)
            }</button>`,
        )
        .join("")}</div>`;
  return new Promise((resolve) => {
    root.onclick = (e) => {
      const button = e.target.closest("[data-index]");
      if (!button) return;
      resolve(list[Number(button.dataset.index)]);
      modal.close();
    };
    modal.addEventListener("close", () => resolve(), { once: true });
  });
}

async function readFile(file, group) {
  if (group && group.type !== "reference" && file.type && file.type !== "application/octet-stream") {
    const expected = group.type === "logo" ? "image" : group.type;
    if (!file.type.startsWith(expected + "/")) throw Error("请向此分组添加" + groupTypes[expected] + "。");
  }
  const isMedia = file.type.startsWith("video/") || /\.(mp4|webm|mov)$/i.test(file.name);
  if (file.size > (isMedia ? 96 : 20) * 1024 * 1024)
    throw Error(isMedia ? "视频不能超过 96 MB。" : "图片、音频和文档不能超过 20 MB。");
  const attachment =
    file.type.startsWith("audio/") ||
    file.type === "application/pdf" ||
    /\.pdf$/i.test(file.name) ||
    isAudio(file.name);
  const asset = attachment
    ? (await api("api/attachments", { method: "POST", binary: file })).id
    : await upload(file);
  return { asset, name: (file.name.replace(/\.[^.]*$/, "").trim() || "未命名").slice(0, 120) };
}

function refGroup(item, asset) {
  const list = item.kit.sections;
  const found = asset && list.find((g) => !["reference", "logo"].includes(g.type) && accepts(g.type, asset));
  if (found) return found;
  const ref = list.find((g) => g.type === "reference");
  if (ref) return ref;
  if (list.length >= maxSections) throw Error("请先添加或腾出一个参考素材分组。");
  const group = section("reference", categoryOf(item));
  list.push(group);
  return group;
}

function requireSpace(item, group) {
  if (group?.type !== "logo" && item.kit.sections.reduce((n, g) => n + g.items.length, 0) >= maxFiles)
    throw Error("每套素材最多 40 项。");
}

function append(item, group, entry) {
  requireSpace(item, group);
  if (entry.asset && !accepts(group.type, entry.asset)) throw Error("文件与分组不匹配。");
  if (group.type === "logo") {
    item.logo = entry.asset;
    delete item.logoVector;
    return;
  }
  if (
    group.items.some((e) =>
      entry.url ? e.url === entry.url : entry.asset ? e.asset === entry.asset : e.name === entry.name,
    )
  )
    throw Error("当前分组已有这项素材。");
  group.items.push(entry);
}

async function projectFrom(item) {
  const media = kitMedia(item);
  const input = prepareItem(
    item,
    newDraft(),
    media.slice(0, 10).map((m) => m.asset),
  );
  const nodes = [];
  let x = 0,
    y = 0,
    height = 0;
  for (const { asset, name, vector } of media) {
    const node = await assetNode(asset, name);
    if (vector) node.vector = structuredClone(vector);
    if (x && nodes.length % 4 === 0) {
      y += height + 48;
      height = x = 0;
    }
    node.x = x;
    node.y = y;
    x += node.w + 48;
    height = Math.max(height, node.h);
    nodes.push(node);
  }
  return { input, nodes };
}

export async function flushKits(state) {
  const session = state.kitSession;
  if (!session) return;
  if (session.busy()) throw Error("正在处理素材，请稍候。");
  await session.flush();
}

export async function renderKits(state, actions) {
  const root = $("#kits-page");
  if (root) return mountKits(root, state, actions);
}

export async function renderKitPanel(root, state, actions, addReference, request) {
  const shelf = root.ownerDocument.createElement("div");
  shelf.className = "kit-shelf";
  root.replaceChildren(shelf);
  return mountKits(shelf, state, actions, addReference, request);
}

async function mountKits(root, state, actions, addReference, request) {
  const compact = typeof addReference === "function";
  const categoryKey = compact ? "kitPanelCategory" : "kitCategory";
  let active = request ? "character" : state[categoryKey] || "brand",
    current,
    pending,
    timer,
    dirty = false,
    busy = false,
    navigating = false,
    syncId = 0;
  root.innerHTML = '<div class="kit-empty" role="status">正在加载…</div>';
  try {
    if (compact) await flushKits(state);
    const { items } = await api("api/library");
    if (!root.isConnected) return;
    state.library = items;
  } catch (error) {
    root.innerHTML = `<div class="kit-empty"><p>${esc(error.message)}</p>${action("retry", "RefreshCw", "重试", true)}</div>`;
    $("button", root).onclick = () => mountKits(root, state, actions, addReference, request);
    return;
  }
  if (!root.isConnected) return;
  root.innerHTML = `<aside class="kit-browser"><h1>我的素材</h1><div class="kit-controls"></div>
    <div class="kit-list"></div></aside><div class="kit-panel"></div><input hidden type="file" multiple>`;
  const browser = $(".kit-browser", root),
    panel = $(".kit-panel", root),
    cards = $(".kit-list", root),
    fileInput = $("input[type=file]", root);
  let picking = request?.current() ? generatorKits(root, state, request, endPicking) : null;
  function endPicking() {
    if (!picking) return;
    picking.remove();
    picking = null;
    list();
    draw();
  }
  function list() {
    $(".kit-controls", root).innerHTML =
      tabs(active) + action("create", "Plus", "创建" + nameOf(active), true);
    cards.innerHTML = kitsFor(state, active)
      .map((item) => card(item, current?.id, !compact))
      .join("");
    if (compact) for (const file of $$("img, video", cards)) file.draggable = true;
  }
  function resize(el) {
    if (!el) return;
    el.style.height = "auto";
    el.style.height = Math.min(260, el.scrollHeight) + "px";
  }
  function draw(reset = false) {
    const top = reset ? 0 : $(".kit-scroll", panel)?.scrollTop;
    browser.hidden = compact && !!current && !picking;
    panel.hidden = compact && !current;
    panel.innerHTML = panel.hidden ? "" : editor(current, active, compact);
    picking?.bind(current);
    resize($("textarea", panel));
    if (top && !panel.hidden) $(".kit-scroll", panel).scrollTop = top;
  }
  function open(item) {
    current = item;
    if (current && !current.kit) current.kit = newKit("brand").kit;
    list();
    draw(true);
  }
  function firstItem() {
    return compact ? undefined : kitsFor(state, active)[0];
  }
  function note(text, error = false) {
    const bar = $(".kit-status", root);
    if (bar)
      bar.innerHTML = error
        ? `<span class="danger">未保存</span>${action("retry", "RefreshCw", "重试")}${action("save-copy", "Copy", "另存副本")}${action("reload", "History", "重新载入")}`
        : esc(text);
  }
  async function flush() {
    clearTimeout(timer);
    if (pending) return pending;
    if (!dirty) return;
    const item = current;
    pending = (async () => {
      while (dirty) {
        dirty = false;
        note("正在保存…");
        const data = { ...item, title: item.title.trim() || categories[active].title };
        try {
          const result = await api("api/library/" + item.id, { method: "PUT", data });
          item.version = result.version;
          item.updatedAt = result.updatedAt;
          if (!dirty) {
            item.title = result.title;
            note("已保存");
            if (compact) {
              // A mention or attachment picker can refresh the shared list while editing.
              state.library = state.library.map((row) => (row.id === item.id ? item : row));
            }
            const old = $('[aria-current="true"]', cards);
            if (old && !old.contains(document.activeElement)) old.outerHTML = card(item, item.id, !compact);
          }
        } catch (error) {
          dirty = true;
          note("", true);
          throw error.status === 409 ? Error("素材在其他窗口有更新。请另存副本或重新载入。") : error;
        }
      }
    })().finally(() => {
      pending = null;
    });
    return pending;
  }
  function mark() {
    dirty = true;
    clearTimeout(timer);
    note("待保存");
    timer = setTimeout(() => flush().catch(fail), 350);
  }
  const session = {
    flush,
    endPicking,
    refreshPicking: () => picking?.refresh(),
    busy: () => busy && !navigating,
    dirty: () => dirty || !!pending || busy,
    sync,
  };
  state.kitSession = session;
  const requested =
    !compact && state.library.find((item) => item.id === state.openKit && item.type === "brand");
  if (!compact) delete state.openKit;
  if (requested) state.kitCategory = active = categoryOf(requested);
  open(requested || firstItem());
  if (requested) $('[aria-current="true"]', cards)?.scrollIntoView({ block: "nearest" });

  async function sync() {
    if (!root.isConnected || session.dirty()) return;
    const doc = current,
      version = doc?.version,
      request = ++syncId;
    const { items } = await api("api/library");
    if (
      !root.isConnected ||
      session.dirty() ||
      doc !== current ||
      doc?.version !== version ||
      request !== syncId
    )
      return;
    const latest = items.find((item) => item.id === doc?.id);
    if (doc && latest?.version === doc.version) {
      state.library = items.map((item) => (item.id === doc.id ? doc : item));
      list();
      return;
    }
    state.library = items;
    open(latest ?? firstItem());
  }

  async function change(fn) {
    if (busy) return;
    busy = true;
    const fields = $$("input, textarea", panel);
    for (const field of fields) field.readOnly = true;
    try {
      await fn();
    } catch (error) {
      fail(error);
    } finally {
      for (const field of fields) field.readOnly = false;
      busy = false;
    }
  }
  async function create(source) {
    const data = source ? { ...source, title: source.title.slice(0, 62) + " · 副本" } : newKit(active);
    const fresh = dirty && source ? (await api("api/library")).items : null;
    const result = await api("api/library", { method: "POST", data });
    clearTimeout(timer);
    dirty = false;
    if (fresh) state.library = fresh;
    state.library.unshift(result);
    open(result);
    cards.scrollTop = 0;
    $(".kit-name", panel).select();
  }
  if (!compact && state.createKit) {
    delete state.createKit;
    await change(() => create());
  }
  function changed() {
    draw();
    mark();
  }
  function uploadTo(group) {
    const owner = current;
    fileInput.multiple = group?.type !== "logo";
    fileInput.accept = accept[group?.type ?? "reference"];
    fileInput.value = "";
    fileInput.onchange = () => {
      if (current !== owner) return toast("素材已在其他窗口更新，请重新选择文件。");
      return insertFiles([...fileInput.files], group);
    };
    fileInput.click();
  }
  async function brandBook(source) {
    await flush();
    const item = current;
    const { reviewBrandBook } = await import("./brandBook.js");
    if (!root.isConnected || item !== current) return;
    await reviewBrandBook(source, item, async (changes, signal) => {
      const next = structuredClone(item);
      const ensureGroup = (type) => {
        const groups = next.kit.sections;
        const found = groups.find((g) => g.type === type);
        if (found) return found;
        if (groups.length >= maxSections) throw Error("分组已满，请先腾出一个分组。");
        const group = section(type, "brand");
        groups.push(group);
        return group;
      };
      next.title = changes.title;
      if (changes.guide) next.prompt = [next.prompt, changes.guide].filter(Boolean).join("\n");
      if (next.prompt.length > 3500) throw Error("设计指南超过 3500 字，请缩短追加内容。");
      if (changes.colors.length) {
        ensureGroup("color");
        next.palette.push(...changes.colors);
        if (next.palette.length > 6) throw Error("最多可保存 6 种配色。");
      }
      for (const name of changes.fonts) append(next, ensureGroup("font"), { name });
      if (changes.keep) {
        const group = refGroup(next);
        requireSpace(next, group);
        const entry = await readFile(source, group);
        if (!group.items.some((e) => e.asset === entry.asset)) append(next, group, entry);
      }
      signal.throwIfAborted();
      if (changes.logo) {
        if (next.logo) throw Error("套件已包含标志，请先从套件中更换。");
        const group = ensureGroup("logo");
        append(next, group, { asset: await upload(changes.logo), name: "Logo" });
      }
      signal.throwIfAborted();
      if (!root.isConnected || current !== item) throw Error("素材在其他窗口更新，请重新选择。");
      Object.assign(item, next);
      changed();
    });
  }
  function insertFiles(files, group) {
    return change(async () => {
      if (!files.length) return;
      if (group?.type === "logo" && files.length > 1) throw Error("Logo 每次只能上传一张图片。");
      if (!current) await create();
      if (
        !group &&
        files.length === 1 &&
        active === "brand" &&
        (files[0].type === "application/pdf" || /\.pdf$/i.test(files[0].name))
      )
        return brandBook(files[0]);
      note("上传中…");
      const errors = [];
      let added = 0;
      try {
        for (const file of files.slice(0, maxFiles)) {
          try {
            requireSpace(current, group);
            const entry = await readFile(file, group);
            append(current, group ?? refGroup(current, entry.asset), entry);
            added++;
          } catch (error) {
            errors.push(error.message);
          }
        }
      } finally {
        if (added) changed();
        else note("");
      }
      if (files.length > maxFiles) errors.push("每批最多上传 40 项。");
      if (errors.length) toast([...new Set(errors)].join(" "));
    });
  }
  async function addLink(group) {
    requireSpace(current, group);
    const answer = ask(
      "导入 URL",
      "保存为参考链接。不会自动下载网页内容，也不会发送给 Agent。",
      "https://",
      "添加",
    );
    $("#modal input").maxLength = 1024;
    const url = await answer;
    if (!url) return;
    if (!isKitLink(url)) throw Error("请输入完整的 HTTP 或 HTTPS 链接。");
    append(current, group ?? refGroup(current), { url, name: new URL(url).hostname.slice(0, 120) });
    changed();
  }
  function addTo(group, button) {
    if (group.type === "color") {
      if (current.palette.length >= 6) throw Error("一套配色最多 6 种颜色。");
      current.palette.push("#161619");
      changed();
      $(".kit-swatch:last-child .kit-hex", root)?.select();
      return;
    }
    if (group.type === "font") {
      return ask("添加字体", "填写设计需要使用的字体名称。", "", "添加").then((name) => {
        if (name) {
          append(current, group, { name });
          changed();
        }
      });
    }
    menu(
      button,
      [
        ["从设备上传", "Upload", "upload"],
        ["选择已有素材", "Images", "existing"],
        group.type === "reference" && ["导入 URL", "Link2", "link"],
      ],
      (key) =>
        change(async () => {
          if (key === "upload") return uploadTo(group);
          if (key === "link") return addLink(group);
          const entry = await chooseAsset(group.type, state.library);
          if (entry) {
            append(current, group, entry);
            changed();
          }
        }),
    );
  }

  async function selectCategory(key) {
    await flush();
    state[categoryKey] = active = key;
    open(firstItem());
    cards.scrollTop = 0;
    $('[aria-selected="true"]', root).focus();
  }
  function options(button, item) {
    menu(
      button,
      [
        ["重命名", "Pencil", "rename"],
        ["创建副本", "Copy", "clone"],
        "-",
        ["删除", "Trash2", "delete", "", "danger"],
      ],
      (key) =>
        change(async () => {
          await flush();
          if (key === "clone") return create(item);
          if (key === "rename") {
            open(item);
            $(".kit-name", panel).select();
            return;
          }
          if (
            !(await ask(
              "删除素材套件",
              `删除「${item.title}」不会改变项目中已使用的素材。`,
              undefined,
              "删除",
            ))
          )
            return;
          await api("api/library/" + item.id, {
            method: "DELETE",
            data: { version: item.version },
          });
          state.library = state.library.filter((row) => row.id !== item.id);
          open(item === current ? firstItem() : current);
        }),
    );
  }
  function addGroup(button) {
    const groups = current.kit.sections;
    if (groups.length >= maxSections) throw Error("每套素材最多 12 个分组。");
    const names = Object.keys(sectionNames).filter(
      (type) => !["logo", "color"].includes(type) || !groups.some((g) => g.type === type),
    );
    menu(
      button,
      names.map((key) => [groupTypes[key], "", key]),
      (type) => {
        groups.push(section(type, active));
        changed();
        $(".kit-group:last-of-type .kit-group-title", panel)?.select();
      },
    );
  }
  function editGroup(button, group, index) {
    const groups = current.kit.sections;
    menu(
      button,
      [
        ["重命名", "Pencil", "rename"],
        index > 0 && ["上移", "ArrowUp", "up"],
        index < groups.length - 1 && ["下移", "ArrowDown", "down"],
        ["删除分组", "Trash2", "remove", "", "danger"],
      ],
      (key) =>
        change(async () => {
          if (key === "rename") return $(".kit-group-title", button.parentElement).select();
          if (key === "remove") {
            if (!(await ask("删除分组", `移除「${group.title}」及组内的所有引用？`, undefined, "删除")))
              return;
            if (group.type === "logo") {
              delete current.logo;
              delete current.logoVector;
            }
            if (group.type === "color") current.palette = [];
            groups.splice(index, 1);
          } else {
            groups.splice(index, 1);
            groups.splice(index + (key === "up" ? -1 : 1), 0, group);
          }
          changed();
        }),
    );
  }
  async function onAction(button) {
    const key = button.dataset.kit;
    const id = button.closest("article")?.dataset.id;
    const item = id ? state.library.find((row) => row.id === id) : current;
    const index = Number(button.closest("[data-group]")?.dataset.group);
    const entry = Number(button.closest("[data-entry]")?.dataset.entry);
    const group = current?.kit.sections[index];
    if (button.dataset.category) return selectCategory(button.dataset.category);
    if (picking?.handles(key)) return picking.run(button, flush);
    if (key === "retry") return flush();
    if (key === "save-copy") return create(current);
    if (key === "reload") {
      if (!(await ask("重新载入", "本地未保存的修改将丢失。", undefined, "载入"))) return;
      await fetchLibrary(state);
      clearTimeout(timer);
      dirty = false;
      const items = kitsFor(state, active);
      return open(items.find((row) => row.id === item.id) ?? firstItem());
    }
    if (key === "select" || key === "create") {
      await flush();
      if (key === "create") return create();
      open(item);
      if (compact) $('[data-kit="back"]', panel)?.focus();
      return;
    }
    if (key === "back") {
      await flush();
      open();
      const target = $(`[data-id="${item.id}"] .kit-choose`, cards) ?? $('[data-kit="create"]', browser);
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: "nearest" });
      return;
    }
    if (key === "reference" || key === "use") {
      await flush();
      if (!root.isConnected) return;
      navigating = true;
      try {
        if (key === "reference") {
          const ref = kitReference(item, group, entry);
          if (!ref) throw Error("素材已更改，请重新选择。");
          await addReference(ref);
        } else if (needsKitPicker(item, state.draft, state.doc, state.caps)) {
          await pickKit(state, actions, item);
        } else {
          actions.direct(
            prepareItem(item, state.draft, undefined, state.caps, state.doc),
            state.panel === "dock",
          );
        }
      } finally {
        navigating = false;
      }
      return;
    }
    if (key === "options") return options(button, item);
    if (key === "upload") return uploadTo();
    if (key === "link") return addLink();
    if (key === "add") return addTo(group, button);
    if (key === "section") return editGroup(button, group, index);
    if (key === "add-group") return addGroup(button);
    if (key === "preview" && active === "brand" && group?.items[entry]?.asset?.endsWith(".pdf"))
      return brandBook(group.items[entry]);
    if (key === "preview")
      return showFile(
        group.type === "logo"
          ? { name: "Logo", asset: item.logo, vector: item.logoVector }
          : group.items[entry],
      );
    if (key === "remove") {
      if (group.type === "color") item.palette.splice(entry, 1);
      else if (group.type === "logo") {
        delete item.logo;
        delete item.logoVector;
      } else group.items.splice(entry, 1);
      return changed();
    }
    if (key === "sample") {
      const image = kitMedia(item).find((m) => !isVideo(m.asset));
      if (!image) return;
      const { palette } = await sampleImage(mediaURL(image.asset));
      if (!palette.length) throw Error("没有可提取的颜色。");
      if (item.palette.length && !(await ask("替换配色", "用图片中的主色替换当前配色？", undefined, "替换")))
        return;
      item.palette = palette;
      return changed();
    }
    if (key === "project") {
      await flush();
      const { input, nodes } = await projectFrom(item);
      navigating = true;
      try {
        await actions.newProject({ title: item.title, nodes });
        actions.direct(input);
        if (nodes.length > 10) toast("已将全部素材放入画布，并将前 10 项加入对话。");
      } finally {
        navigating = false;
      }
    }
  }
  root.onclick = (e) => {
    const button = e.target.closest("button");
    if (button) change(() => onAction(button));
  };
  root.onkeydown = (e) => {
    if (compact) {
      if (e.key === "Escape" && !current && picking) {
        e.preventDefault();
        e.stopPropagation();
        return endPicking();
      }
      if (e.key === "Escape" && !current) return;
      e.stopPropagation();
      if (e.isComposing) return;
      if (e.key === "Escape" && current) {
        e.preventDefault();
        $('[data-kit="back"]', panel)?.click();
        return;
      }
      const list = e.target.matches(".kit-choose")
        ? $$(".kit-choose", cards)
        : e.target.matches('[data-kit="reference"]')
          ? $$('[data-kit="reference"]:enabled', panel)
          : null;
      if (list && ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) {
        e.preventDefault();
        const step = ["ArrowUp", "ArrowLeft"].includes(e.key) ? -1 : 1;
        const i =
          e.key === "Home"
            ? 0
            : e.key === "End"
              ? list.length - 1
              : (list.indexOf(e.target) + list.length + step) % list.length;
        list[i].focus();
        return;
      }
    }
    navKeys(e);
    if (!e.isComposing && e.key === "Enter" && e.target.matches("input")) e.target.blur();
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      flush().catch(fail);
    }
  };
  root.oninput = (e) => {
    const el = e.target;
    const group = current?.kit.sections[Number(el.closest("[data-group]")?.dataset.group)];
    const index = Number(el.closest("[data-entry]")?.dataset.entry);
    if (el.matches(".kit-name")) current.title = el.value.trim() || categories[active].title;
    else if (el.matches("textarea")) {
      current.prompt = el.value;
      resize(el);
    } else if (el.matches(".kit-group-title")) group.title = el.value.trim() || sectionNames[group.type];
    else if (el.matches(".kit-entry input")) group.items[index].name = el.value.trim() || "未命名";
    else if (el.matches(".kit-swatch input")) {
      if (!/^#[a-f0-9]{6}$/i.test(el.value)) return;
      current.palette[index] = el.value;
      for (const input of $$("input", el.parentNode)) if (el !== input) input.value = el.value;
    } else return;
    if (compact) {
      const refButton = el.closest("[data-entry]")?.querySelector('[data-kit="reference"]');
      const ref = refButton && kitReference(current, group, index);
      if (ref) {
        refButton.title = "点击或拖动到项目 · " + ref.title;
        refButton.setAttribute("aria-label", "添加到项目 · " + ref.title);
      }
    }
    if (!e.isComposing) mark();
  };
  root.addEventListener("compositionend", (e) => {
    if (current && e.target.matches("input, textarea")) mark();
  });
  root.addEventListener("focusout", (e) => {
    const el = e.target;
    if (!current || !el.isConnected) return;
    if (el.matches(".kit-hex")) el.value = current.palette[Number(el.closest("[data-entry]").dataset.entry)];
    if (el.matches(".kit-name")) el.value = current.title;
    if (el.matches(".kit-group-title"))
      el.value = current.kit.sections[Number(el.closest("[data-group]").dataset.group)].title;
    if (el.matches(".kit-entry input")) {
      const group = current.kit.sections[Number(el.closest("[data-group]").dataset.group)];
      el.value = group.items[Number(el.closest("[data-entry]").dataset.entry)].name;
    }
  });
  function destination(target) {
    const row = target.closest("[data-group]");
    const group = current?.kit.sections[Number(row?.dataset.group)];
    return group && accept[group.type] ? { row, group } : {};
  }
  function highlight(row) {
    const previous = $(".kit-drop-target", root);
    if (previous !== row) {
      previous?.classList.remove("kit-drop-target");
      row?.classList.add("kit-drop-target");
    }
  }
  if (compact)
    root.ondragstart = (e) => {
      const button = e.target.closest('[data-kit="reference"]');
      const media = e.target.closest(".kit-thumbs img, .kit-thumbs video");
      let ref;
      if (button && current) {
        const group = current.kit.sections[Number(button.closest("[data-group]").dataset.group)];
        ref = kitReference(current, group, Number(button.closest("[data-entry]").dataset.entry));
      } else if (media) {
        const item = state.library.find((row) => row.id === media.closest("article").dataset.id);
        const index = [...media.parentElement.children].indexOf(media);
        if (item) ref = kitReference(item, { type: "reference", items: kitMedia(item) }, index);
      } else return;
      if (!ref || !e.dataTransfer) return e.preventDefault();
      e.dataTransfer.clearData?.();
      e.dataTransfer.setData(referenceMime, JSON.stringify(ref));
      e.dataTransfer.effectAllowed = "copy";
    };
  root.ondragover = (e) => {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    const card = e.target.closest(".kit-card");
    highlight(
      compact && !current
        ? (card ?? $('[data-kit="create"]', browser))
        : (destination(e.target).row ?? $(".kit-drop", panel) ?? $(".kit-empty", panel)),
    );
  };
  root.ondragleave = (e) => {
    if (!root.contains(e.relatedTarget)) highlight(null);
  };
  root.ondrop = (e) => {
    highlight(null);
    if (!e.dataTransfer.files.length) return;
    e.preventDefault();
    e.stopPropagation();
    if (compact && !current && !busy) {
      const id = e.target.closest(".kit-card")?.dataset.id;
      if (id) open(state.library.find((row) => row.id === id));
    }
    insertFiles([...e.dataTransfer.files], destination(e.target).group);
  };
  root.onpaste = (e) => {
    if (compact) e.stopPropagation();
    if (!e.clipboardData.files.length) return;
    e.preventDefault();
    e.stopPropagation();
    insertFiles([...e.clipboardData.files], destination(e.target).group);
  };
}
