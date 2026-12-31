import { $, $$, button, esc, icon, storage, toast } from "./common.js";
import { referenceCount } from "./kitData.js";
import {
  configured,
  canSwitchTo,
  modelKeywords,
  mediaModels,
  mediaId,
  modelName,
  requestedModel,
  summaryOf,
  useModel,
} from "./mediaModels.js";
import { toolNames, mediaChoices } from "./creative.js";

const normalize = (value) => value.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]/g, "");
export function modelGlyph(id) {
  if (!id) return "Box";
  if (id.startsWith("gpt-")) return "Aperture";
  if (id.startsWith("seed")) return "Blend";
  if (id.startsWith("veo")) return "SquarePlay";
  if (id.startsWith("gemini")) return "Sparkles";
  if (id.includes("wan")) return "SwatchBook";
  return "Layers";
}

export function pickModel(anchor, state, showSettings, recompose) {
  const { draft: d, caps } = state;
  const popup = $("#preferences");
  popup.oninput = popup.onchange = popup.onkeydown = popup.onclick = null;
  const initial = d.kind === "video" ? "video" : "image";
  let tab = initial;
  const count = (k) => mediaModels(caps, k).length;
  const extended = Array.isArray(caps.image.models) || Array.isArray(caps.videoModels);
  let quick =
    extended &&
    anchor.dataset.act === "preferences" &&
    !!anchor.closest(".media-compact") &&
    count(initial) > 0;
  const showTabs = () =>
    '<div class="switch" role="tablist" aria-label="媒体模型">' +
    ["image", "video"]
      .map(
        (k) =>
          '<button role="tab" data-tab="' +
          k +
          '" aria-selected="' +
          (tab === k) +
          '" class="' +
          (tab === k ? "active" : "") +
          '">' +
          (k === "image" ? "图片" : "视频") +
          (extended ? "<small>" + count(k) + "</small>" : "") +
          "</button>",
      )
      .join("") +
    "</div>";
  function list(query = "") {
    const image = tab === "image";
    const draft = tab === d.kind ? d : { kind: tab, refs: [], tool: d.tool };
    const refs = tab === d.kind ? referenceCount(state.doc, d) : 0;
    const locked = image && refs > 0;
    const models = mediaModels(caps, tab);
    const selected = requestedModel(draft, caps);
    const tools = image ? caps.image.order.filter((k) => k !== "router" && caps.image.installed[k]) : [];
    const tool = locked || selected || !tools.length ? "router" : draft.tool || "auto";
    const active = selected || configured(caps, tab);
    const opt = (key, id, name, detail, checked, disabled = false, keywords = "", isDraft = false) => {
      if (query && !normalize([id, name, detail, keywords].join(" ")).includes(normalize(query))) return "";
      const glyph = key === "auto" ? "Layers" : id ? modelGlyph(id) : "Image";
      return (
        '<button class="model-option" data-tool="' +
        key +
        (isDraft ? '" data-draft-id="' : '" data-media-id="') +
        esc(id) +
        '" ' +
        'title="' +
        esc((id || name) + (quick || disabled ? " · " + detail : "")) +
        '" role="option" aria-selected="' +
        checked +
        '" ' +
        (disabled ? "disabled" : "") +
        ">" +
        icon(glyph, quick ? 18 : 17) +
        "<span><b>" +
        esc(name) +
        "</b>" +
        (quick ? "" : "<small>" + esc(detail) + "</small>") +
        "</span>" +
        (checked ? icon("Check", 15) : "") +
        "</button>"
      );
    };
    let html = "";
    if (image && (tools.length || !models.length || !extended)) {
      html += opt(
        "auto",
        "",
        "跟随 ACO 顺序",
        caps.image.order.map((k) => toolNames[k]).join(" → ") || "尚未配置",
        tool === "auto",
        locked,
      );
      for (const key of tools) html += opt(key, "", toolNames[key], "文生图", tool === key, locked);
    }
    for (const m of models) {
      const id = mediaId(m);
      const capabilities = modelKeywords(m);
      const chosen = tool === "router" && active === id;
      const label = extended ? modelName(id) : image ? "PAC Router · " + id : id;
      const summary = extended
        ? summaryOf(m)
        : image
          ? m.maxReferences
            ? "支持参考图编辑"
            : "文生图"
          : "使用 ACO 当前的视频模型";
      const blocked = image ? refs > m.maxReferences : !canSwitchTo(draft, caps, id);
      html += opt(
        image ? "router" : "video",
        id,
        label,
        blocked
          ? image
            ? "最多 " + m.maxReferences + " 张参考图"
            : "不支持当前素材组合，请先调整参考素材"
          : summary,
        chosen && !(quick && m.draft && d.draft),
        blocked,
        capabilities,
      );
      if (quick && m.draft)
        html += opt(
          "video",
          id,
          label + " Draft",
          "480p · 生成草稿后可另行确认转高清",
          chosen && !!d.draft,
          blocked,
          "",
          true,
        );
    }
    const container = $(".art-model-list", popup);
    container.innerHTML =
      html || "<p>" + (query ? "没有匹配的模型" : "尚未启用" + (image ? "图片" : "视频") + "模型。") + "</p>";
    container.scrollTop = 0;
    const current = $('[aria-selected="true"]', container);
    if (!query && current) current.scrollIntoView({ block: "nearest" });
    const fade = () => {
      container.classList.toggle("has-before", container.scrollTop > 2);
      container.classList.toggle(
        "has-after",
        container.scrollHeight - container.clientHeight - container.scrollTop > 2,
      );
    };
    container.onscroll = fade;
    fade();
  }
  function draw() {
    popup.innerHTML = quick
      ? '<div class="model-quick ' +
        tab +
        '"><div class="art-model-list" role="listbox" aria-label="' +
        (tab === "image" ? "图片" : "视频") +
        '模型"></div>' +
        button("model-catalog", "Search", "搜索模型和功能", "quick-more", true) +
        "<small>" +
        count(tab) +
        " 个模型</small></div>"
      : '<div class="art-model-picker"><header><strong>模型偏好</strong>' +
        button("close-prefs", "X", "关闭偏好") +
        "</header>" +
        showTabs() +
        (extended
          ? '<label class="art-model-search">' +
            icon("Search", 15) +
            '<input type="search" aria-label="搜索模型" placeholder="搜索模型名称或功能" autocomplete="off"></label>'
          : "") +
        '<div class="art-model-list" role="listbox" aria-label="' +
        (tab === "image" ? "图片模型" : "视频模型") +
        '"></div>' +
        "<footer>" +
        button("prefs-settings", "Settings2", "连接设置", "", true) +
        (extended ? "<small>仅此标签页</small>" : "") +
        "</footer></div>";
    if (!popup.matches(":popover-open")) popup.showPopover();
    list();
    const r = anchor.getBoundingClientRect();
    const left = quick
      ? r.left
      : r.left < 400
        ? Math.max(8, r.right - popup.offsetWidth + 20)
        : r.right - popup.offsetWidth;
    popup.style.left = Math.max(8, Math.min(innerWidth - popup.offsetWidth - 8, left)) + "px";
    popup.style.top =
      Math.max(
        8,
        r.top > popup.offsetHeight + 12
          ? r.top - popup.offsetHeight - (quick ? 4 : 8)
          : Math.min(innerHeight - popup.offsetHeight - 8, r.bottom + 8),
      ) + "px";
  }
  function search() {
    quick = false;
    draw();
    $(".art-model-search input", popup)?.focus({ preventScroll: true });
  }
  popup.oninput = (e) => {
    if (e.target.type === "search") list(e.target.value);
  };
  popup.onkeydown = (e) => {
    if (e.key === "Escape" && (e.target.type !== "search" || !e.target.value)) {
      e.preventDefault();
      e.stopPropagation();
      popup.hidePopover();
      anchor.focus({ preventScroll: true });
      return;
    }
    if (quick && e.key === "/") {
      e.preventDefault();
      e.stopPropagation();
      search();
      return;
    }
    const items = $$(".model-option:not(:disabled)", popup);
    if (e.target.dataset.tab && ["ArrowLeft", "ArrowRight"].includes(e.key)) {
      e.preventDefault();
      tab = tab === "image" ? "video" : "image";
      draw();
      $('[data-tab="' + tab + '"]', popup).focus();
      return;
    }
    if (e.key === "Enter" && e.target.type === "search" && !e.isComposing) {
      e.preventDefault();
      items[0]?.click();
      return;
    }
    if (items.length && e.target.type !== "search" && ["Home", "End"].includes(e.key)) {
      e.preventDefault();
      items[e.key === "Home" ? 0 : items.length - 1].focus();
      return;
    }
    if (!["ArrowDown", "ArrowUp", "PageDown", "PageUp"].includes(e.key) || !items.length) return;
    e.preventDefault();
    const i = items.indexOf(document.activeElement);
    const index =
      e.key === "ArrowDown"
        ? (i + 1) % items.length
        : e.key === "ArrowUp"
          ? i <= 0
            ? items.length - 1
            : i - 1
          : Math.max(0, Math.min(items.length - 1, i + (e.key === "PageDown" ? 6 : -6)));
    items[index].focus();
  };
  popup.onclick = (e) => {
    const b = e.target.closest("button");
    if (!b || b.disabled) return;
    e.stopPropagation();
    if (b.dataset.act === "model-catalog") return search();
    if (b.dataset.tab) {
      tab = b.dataset.tab;
      draw();
      return;
    }
    popup.hidePopover();
    if (b.dataset.act === "prefs-settings") return showSettings();
    if (!b.dataset.tool) return;
    if (caps !== state.caps || d !== state.draft) return toast("模型目录或草稿已变化，请重新选择。");
    const id = b.dataset.mediaId || b.dataset.draftId || "";
    const tool = b.dataset.tool === "auto" ? "" : b.dataset.tool;
    useModel(state, tab, id, tool);
    if (quick && tab === "video") {
      if (b.dataset.draftId) {
        d.draft = true;
        d.resolution = "480p";
      } else if (d.draft) {
        delete d.draft;
        d.resolution = "";
      }
    }
    if (tab === "image" && !id) storage.set("image-tool", tool);
    if (tab !== d.kind)
      toast(
        "已选择" +
          (tab === "image" ? "图片" : "视频") +
          "模型 · " +
          (id ? modelName(id) : toolNames[tool] || "跟随 ACO"),
      );
    else if (d.refs.length && !mediaChoices(tab, state.caps, d.tool, referenceCount(state.doc, d), d).allowed)
      toast("当前参考素材与模型不匹配，请调整后再生成。");
    recompose(state);
    if (quick) $("#compose .media-preference")?.focus({ preventScroll: true });
  };
  draw();
  if (quick) {
    const selected =
      $('.model-option[aria-selected="true"]:not(:disabled)', popup) ||
      $(".model-option:not(:disabled)", popup);
    selected?.focus({ preventScroll: true });
  }
}
