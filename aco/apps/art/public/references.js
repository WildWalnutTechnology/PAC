import { audioAccept } from "./assetTypes.js";
import {
  isAudio,
  $,
  $$,
  api,
  ask,
  button,
  clamp,
  dialog,
  download,
  esc,
  icon,
  isVideo,
  menu,
  storage,
  thumb,
  toast,
  uid,
} from "./common.js";
import { openPdf } from "./pdfReference.js";
import { addRef, compose } from "./composer.js";
import { layerName, upload } from "./render.js";
import { flushKits } from "./kits.js";
import {
  cleanReference,
  isMediaReference,
  MAX_REFERENCES,
  referenceKey,
  referenceMime,
  referenceTypes,
  sourceLabels,
} from "./referenceData.js";

const attachment = (id) => "api/attachments/" + encodeURIComponent(id);
const failure = (e) => toast(e.message || "未能添加参考。");
const accepted =
  "image/png,image/jpeg,image/webp,image/gif,video/mp4,video/webm,video/quicktime,.mov,application/pdf," +
  audioAccept;
const options = (labels) =>
  Object.entries(labels)
    .map(([key, label]) => '<label><input type="checkbox" value="' + key + '">' + esc(label) + "</label>")
    .join("");
const empty = () =>
  '<section class="ref-empty"><div class="ref-tiles" aria-hidden="true"><i></i><i></i><i></i></div>' +
  "<h3>从参考素材开始</h3><p>在对话或画布中上传的文件会出现在这里。</p>" +
  [
    ["upload", "Upload", "上传文件"],
    ["link", "Link2", "链接"],
    ["asset", "Shapes", "选择素材"],
    ["connector", "Blocks", "连接器"],
  ]
    .map(
      ([key, glyph, title]) =>
        '<button data-reference="' + key + '">' + icon(glyph, 15) + title + "</button>",
    )
    .join("") +
  "</section>";

const tabs = { "toggle-refs": "references", library: "kits", pinterest: "pinterest", clips: "clips" };
const sources = { references: "参考", kits: "我的素材", pinterest: "Pinterest", clips: "灵感采集" };
function preview(row) {
  if (isMediaReference(row)) return thumb(row.asset, row.title);
  if (row.type === "color") return '<i style="background:' + row.value + '"></i>';
  return icon({ link: "Link2", font: "Type", document: "BookOpen", audio: "AudioLines" }[row.type], 30);
}

export function mountSources(state, { place }) {
  const pane = $("#reference-panel"),
    shell = $("#workarea"),
    edge = $(".ref-divider", pane);
  const doc = state.doc,
    actions = state.actions;
  const valid = () => state.doc === doc && pane.isConnected;
  const chosen = { source: new Set(), type: new Set() };
  let root,
    mode,
    requestedMedia,
    signature,
    entries = [],
    active = "references";
  const controls = $$(".workspace-sources button", shell);
  const width = (value) => {
    const n = clamp(Math.round(value), 280, 520);
    shell.style.setProperty("--ref-width", n + "px");
    edge.setAttribute("aria-valuenow", String(n));
  };
  width(storage.get("reference-size", 320));
  const saveWidth = () => storage.set("reference-size", Number(edge.getAttribute("aria-valuenow")));
  edge.onpointerdown = (e) => {
    e.preventDefault();
    edge.setPointerCapture(e.pointerId);
    edge.onpointermove = (event) => width(event.clientX - pane.getBoundingClientRect().left);
    edge.onlostpointercapture = () => {
      edge.onpointermove = null;
      saveWidth();
    };
  };
  edge.onkeydown = (e) => {
    const keys = { ArrowLeft: -12, ArrowRight: 12, Home: -520, End: 520 };
    if (!Object.hasOwn(keys, e.key)) return;
    e.preventDefault();
    e.stopPropagation();
    width(Number(edge.getAttribute("aria-valuenow")) + keys[e.key]);
    saveWidth();
  };

  function remember(input) {
    if (!valid()) return;
    const row = cleanReference(input);
    const previous = doc.references ?? [];
    const key = referenceKey(row);
    const known = previous.find((r) => referenceKey(r) === key);
    if (known) {
      if (row.vector && !known.vector) {
        known.vector = row.vector;
        state.session.mark();
        refresh();
      }
      return row;
    }
    if (previous.length >= MAX_REFERENCES) throw Error("参考素材已满，请先移除不再需要的项目参考。");
    doc.references = [row, ...previous];
    state.session.mark();
    refresh();
    return row;
  }
  function use(row) {
    if (!valid()) return;
    if (state.panel === "closed") state.openChat();
    if (isMediaReference(row) || (row.type === "audio" && state.draft.kind === "video"))
      return addRef(state, row.asset);
    if (row.type === "audio" || row.type === "document") return details(row);
    const suffix = row.url ?? row.value;
    if (!state.draft.prompt.includes(suffix)) {
      const text = [state.draft.prompt, suffix].filter(Boolean).join("\n");
      if (text.length > 4000) return toast("创作描述已满。");
      state.draft.prompt = text;
    }
    compose(state, true);
  }
  async function addReference(input) {
    const row = remember(input);
    if (row) {
      if (row.type === "audio" || row.type === "document")
        toast("已加入项目参考。文件不会自动发送给 Agent。");
      else use(row);
    }
  }
  function catalog() {
    const rows = new Map((doc.references ?? []).map((ref) => [referenceKey(ref), ref]));
    const additional = (asset, title, source = "file") => {
      if (asset && !rows.has(asset))
        rows.set(asset, {
          asset,
          title: title || (isAudio(asset) ? "参考音频" : isVideo(asset) ? "参考视频" : "参考图"),
          source,
          type: isAudio(asset) ? "audio" : isVideo(asset) ? "video" : "image",
        });
    };
    for (const id of state.draft.refs) additional(id);
    for (const m of doc.messages.toReversed()) for (const id of m.refs ?? []) additional(id);
    for (const n of [doc, ...doc.pages].flatMap((p) => p.nodes ?? []))
      if (n.asset && !n.hidden) additional(n.asset, layerName(n));
    return [...rows.values()];
  }
  async function drop(input, point) {
    if (!valid()) return;
    const row = cleanReference(input);
    if (point && isMediaReference(row)) {
      await place(row.asset, row.title, undefined, point, row.vector);
      remember(row);
    } else if (point && row.type === "color") {
      if (!valid()) return;
      state.canvas.add(
        [{ kind: "rect", id: uid(), x: 0, y: 0, w: 160, h: 160, color: row.value }],
        point,
        false,
      );
      remember(row);
    } else await addReference(row);
  }
  function showFilters(b) {
    const filter = $(".ref-options", root);
    if (filter.matches(":popover-open")) return filter.hidePopover();
    for (const box of $$("input", filter)) box.checked = chosen[box.name].has(box.value);
    filter.showPopover();
    const rect = b.getBoundingClientRect();
    filter.style.left = Math.max(5, rect.right - filter.offsetWidth) + "px";
    filter.style.top = Math.min(rect.bottom + 4, innerHeight - filter.offsetHeight - 6) + "px";
  }
  function draw() {
    if (!valid() || mode !== "references") return;
    const all = catalog();
    const hashes = JSON.stringify([all, ...Object.values(chosen).map((s) => Array.from(s))]);
    if (hashes === signature) return;
    signature = hashes;
    entries = all.filter(
      (row) =>
        (!chosen.type.size || chosen.type.has(row.type)) &&
        (!chosen.source.size || chosen.source.has(row.source)),
    );
    const list = $(".ref-content", root);
    const hasFilter = !!(chosen.type.size + chosen.source.size);
    $("[data-reference=filter]", root).classList.toggle("active", hasFilter);
    $("[data-reference=add]", root).hidden = !all.length;
    if (!all.length && !hasFilter) {
      list.innerHTML = empty();
      return;
    }
    if (!entries.length) {
      list.innerHTML =
        '<section class="ref-empty"><p>没有匹配的参考素材</p><button data-reference="clear">清除筛选</button></section>';
      return;
    }
    list.innerHTML =
      '<div class="ref-grid">' +
      entries
        .map(
          (r, i) =>
            '<article data-row="' +
            i +
            '"><button class="ref-hit" data-reference="use" draggable="true" title="' +
            esc(r.title) +
            '">' +
            '<div class="ref-art">' +
            preview(r) +
            "</div><span>" +
            esc(r.title) +
            "</span></button>" +
            '<button data-reference="more" aria-label="参考操作">' +
            icon("Ellipsis", 15) +
            "</button></article>",
        )
        .join("") +
      "</div>";
  }
  async function importFiles(files) {
    let count = 0;
    for (const file of Array.from(files).slice(0, 24)) {
      if (!valid()) return;
      try {
        const attachment =
          /^(audio\/|application\/pdf)/.test(file.type) || /\.pdf$/i.test(file.name) || isAudio(file.name);
        const id = attachment
          ? (await api("api/attachments", { method: "POST", binary: file })).id
          : await upload(file);
        if (!valid()) return;
        const type = attachment
          ? id.endsWith(".pdf")
            ? "document"
            : "audio"
          : isVideo(id)
            ? "video"
            : "image";
        remember({ source: "file", type, asset: id, title: file.name.slice(0, 240) || referenceTypes[type] });
        count++;
      } catch (e) {
        failure(e);
        return;
      }
    }
    if (count) toast("已加入项目参考，点击缩略图即可使用。");
  }
  async function link() {
    const text = await ask("添加链接", "链接仅保存在项目中。点击使用后，链接会加入创作描述。", "", "添加");
    if (!text || !valid()) return;
    remember({ source: "link", type: "link", url: text, title: text.slice(0, 240) });
  }
  function details(row) {
    if (isMediaReference(row)) return actions.run("asset", null, row.asset);
    if (row.type === "document") return openPdf(state, row, place);
    const audio = row.type === "audio",
      file = audio;
    const box = dialog(
      row.title,
      '<section class="ref-detail">' +
        (audio ? '<audio controls src="' + attachment(row.asset) + '"></audio>' : file ? "" : preview(row)) +
        (row.url
          ? '<a href="' +
            esc(row.url) +
            '" target="_blank" rel="noopener noreferrer">' +
            esc(row.url) +
            "</a>"
          : "") +
        (row.value ? "<p>" + esc(row.value) + "</p>" : "") +
        (file ? "<p>附件仅作项目参考，不会自动发送给 Agent。</p>" : "") +
        "</section>",
      file
        ? button("save-attachment", "Download", "下载", "primary", true)
        : button("done", "", "完成", "primary", true),
    );
    if (audio) {
      const player = $("audio", box);
      box.addEventListener(
        "close",
        () => {
          player.pause();
          player.removeAttribute("src");
          player.load();
        },
        { once: true },
      );
    }
    if (file) $("[data-act=save-attachment]", box).onclick = () => download(attachment(row.asset), row.title);
  }
  async function command(key, button, row) {
    if (!valid()) return;
    const permitted = (doc.references ?? []).includes(row);
    switch (key) {
      case "filter":
        return showFilters(button);
      case "clear":
        chosen.type.clear();
        chosen.source.clear();
        return draw();
      case "add":
        return menu(
          button,
          [
            ["上传文件", "Upload", "upload"],
            ["链接", "Link2", "link"],
            ["选择素材", "Shapes", "asset"],
            ["连接器", "Blocks", "connector"],
          ],
          (item) => command(item, button),
        );
      case "connector":
        return menu(
          button,
          [
            ["Pinterest", "Pin", "pinterest"],
            ["灵感采集", "Bookmark", "clips"],
          ],
          select,
        );
      case "upload":
        return $("input[type=file]", root).click();
      case "asset":
        return select("kits");
      case "link":
        return link();
      case "use":
        return use(row);
      case "more":
        return menu(
          button,
          [
            ["查看", "Eye", "details"],
            isMediaReference(row) && ["放到画布", "ImagePlus", "place"],
            row.url && ["复制链接", "Link2", "copy"],
            permitted && ["从参考移除", "Trash2", "remove"],
          ],
          (item) => command(item, button, row),
        );
      case "details":
        return details(row);
      case "copy":
        await navigator.clipboard.writeText(row.url);
        return toast("链接已复制");
      case "place":
        return place(row.asset, row.title, undefined, undefined, row.vector);
      case "remove":
        if (!permitted) return;
        doc.references = doc.references.filter((ref) => ref !== row);
        state.session.mark();
        draw();
        if (entries.some((r) => referenceKey(r) === referenceKey(row))) toast("此文件仍在画布或对话中使用。");
        return;
    }
  }
  function mountReferences() {
    root.innerHTML =
      '<header class="ref-head"><h2>参考</h2><span class="spacer"></span><button data-reference="add" aria-label="添加参考">' +
      icon("Plus", 16) +
      "</button>" +
      '<button data-reference="filter" aria-label="筛选和排序参考素材">' +
      icon("SlidersHorizontal", 14) +
      "</button></header>" +
      '<div popover="auto" class="ref-options"><fieldset data-filter="source"><legend>按来源</legend>' +
      options(sourceLabels) +
      "</fieldset>" +
      '<fieldset data-filter="type"><legend>按类型</legend>' +
      options(referenceTypes) +
      "</fieldset></div>" +
      '<input type="file" hidden multiple accept="' +
      accepted +
      '"><div class="ref-content"></div>';
    for (const input of $$(".ref-options input", root)) input.name = input.closest("fieldset").dataset.filter;
    root.onclick = (e) => {
      const button = e.target.closest("[data-reference]");
      if (!button) return;
      command(button.dataset.reference, button, entries[button.closest("article")?.dataset.row]).catch(
        failure,
      );
    };
    root.onchange = (e) => {
      const { type, name, value, checked, files } = e.target;
      if (type === "file") {
        const list = Array.from(files);
        e.target.value = "";
        importFiles(list).catch(failure);
      }
      if (type === "checkbox" && chosen[name]) {
        if (checked) chosen[name].add(value);
        else chosen[name].delete(value);
        draw();
      }
    };
    root.ondragstart = (e) => {
      const card = e.target.closest("[data-row]");
      if (!card) return;
      e.dataTransfer.clearData();
      e.dataTransfer.setData(referenceMime, JSON.stringify(entries[card.dataset.row]));
      e.dataTransfer.effectAllowed = "copy";
    };
    root.ondragover = (e) => {
      if (e.dataTransfer.types.includes("Files")) {
        e.preventDefault();
        root.classList.add("receiving");
      }
    };
    root.ondragleave = (e) => {
      if (!root.contains(e.relatedTarget)) root.classList.remove("receiving");
    };
    root.ondrop = (e) => {
      root.classList.remove("receiving");
      if (!e.dataTransfer.files.length) return;
      e.preventDefault();
      e.stopPropagation();
      importFiles(e.dataTransfer.files).catch(failure);
    };
    draw();
  }
  async function mountOther(target, tab) {
    try {
      if (tab === "kits") {
        const { renderKitPanel } = await import("./kits.js");
        if (target.isConnected) await renderKitPanel(target, state, actions, addReference, requestedMedia);
      } else {
        const { renderClipPanel } = await import("./explore.js");
        if (target.isConnected) await renderClipPanel(target, state, tab, actions, addReference);
      }
    } catch (e) {
      if (!target.isConnected) return;
      target.innerHTML = '<div class="ref-empty"><p>素材加载失败</p><button>重试</button></div>';
      $("button", target).onclick = () => {
        mode = null;
        refresh();
      };
      failure(e);
    }
  }
  function refresh() {
    if (!valid()) return;
    const visible = state.tray && !(state.focus && state.panel === "chat");
    pane.hidden = !visible;
    for (const b of controls)
      b.setAttribute("aria-pressed", String(visible && active === tabs[b.dataset.act]));
    if (!visible) return;
    if (mode === active) {
      if (active === "references") draw();
      return;
    }
    mode = active;
    signature = null;
    root = document.createElement("div");
    root.className = "source-content";
    root.dataset.source = mode;
    pane.replaceChildren(root, edge);
    if (mode === "references") mountReferences();
    else void mountOther(root, mode);
  }
  async function select(tab, force = false, media) {
    if (!Object.hasOwn(sources, tab)) return;
    if (mode === "kits" && state.kitSession) await flushKits(state);
    if (!valid()) return;
    if (media && !media.current()) return;
    requestedMedia = media;
    if (mode === "kits") {
      state.kitSession?.endPicking?.();
      if (tab !== mode || media) state.kitSession = null;
      if (media) mode = null;
    }
    const open = force || !state.tray || active !== tab;
    state.tray = open;
    state.trayClosed = !open;
    storage.set("hide-refs-" + doc.id, !open);
    active = tab;
    if (open) {
      state.focus = false;
      state.maximized = false;
      $("#prototype-view")?.remove();
    }
    refresh();
    if (!state.canvas.busy() && state.canvas.visible().length) state.canvas.fit();
  }
  refresh();
  return {
    select,
    refresh,
    remember,
    drop,
    addReference,
    toggle: (action) => select(tabs[action]),
    importFiles,
  };
}
