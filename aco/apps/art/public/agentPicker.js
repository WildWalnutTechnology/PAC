import { $, $$, button, clamp, esc, icon, toast } from "./common.js";
import { modelGlyph } from "./modelPicker.js";
import { configured, mediaId, mediaModels, modelName, modelKeywords, summaryOf } from "./mediaModels.js";
import { kinds, restoreAgentMedia, saveAgentMedia } from "./agentMedia.js";

const norm = (text) => text.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]/g, "");
const title = (kind) => (kind === "image" ? "Image" : "Video");

export function agentPicker(anchor, state, settings) {
  let caps = state.caps;
  let tab = "image";
  const draft = state.draft;
  const popup = $("#preferences");
  const choices = structuredClone(caps.agentMedia ?? restoreAgentMedia(caps));
  const catalog = (kind) => mediaModels(caps, kind);
  const defaultId = (kind) => {
    const available = catalog(kind).map(mediaId);
    return [caps.selection?.[kind], configured(caps, kind), available[0]].find((id) =>
      available.includes(id),
    );
  };
  popup.oninput = popup.onchange = popup.onkeydown = popup.onclick = null;
  popup.innerHTML =
    '<section class="agent-picker"><header><strong>模型偏好</strong><button role="switch" aria-label="自动选择模型" title="自动匹配可用模型。关闭后可多选，按选择顺序优先使用。" data-auto>自动<i></i></button></header>' +
    '<div class="agent-tabs" role="tablist" aria-label="媒体模型">' +
    kinds
      .map(
        (kind) =>
          '<button role="tab" data-tab="' +
          kind +
          '">' +
          title(kind) +
          "<small>" +
          catalog(kind).length +
          "</small></button>",
      )
      .join("") +
    "</div>" +
    '<div class="agent-filter"><label>' +
    icon("Search", 14) +
    '<input type="search" aria-label="搜索模型" placeholder="搜索模型名称或功能" autocomplete="off"></label>' +
    button("prefs-settings", "Settings2", "连接设置") +
    "</div>" +
    '<div class="art-model-list" role="listbox" aria-multiselectable="true"></div></section>';
  const search = $("input", popup);
  const list = $(".art-model-list", popup);
  const rows = () => $$(".model-option", list);
  const fade = () => {
    list.classList.toggle("has-before", list.scrollTop > 2);
    list.classList.toggle("has-after", list.scrollHeight - list.clientHeight - list.scrollTop > 2);
  };
  function paint() {
    const auto = choices.auto;
    const order = choices[tab];
    const active = auto ? defaultId(tab) : order[0] || defaultId(tab);
    $("[data-auto]", popup).setAttribute("aria-checked", String(auto));
    for (const b of $$("[data-tab]", popup)) {
      b.setAttribute("aria-selected", String(b.dataset.tab === tab));
      b.tabIndex = b.dataset.tab === tab ? 0 : -1;
    }
    list.setAttribute("aria-label", tab === "image" ? "首选图片模型" : "首选视频模型");
    const query = norm(search.value);
    list.innerHTML =
      catalog(tab)
        .map((m) => {
          const id = mediaId(m);
          const name = modelName(id);
          const details = summaryOf(m);
          if (query && !norm([id, name, details, modelKeywords(m)].join(" ")).includes(query)) return "";
          const checked = auto || order.includes(id);
          const priority = !auto && checked ? "首选顺序 " + (order.indexOf(id) + 1) + " · " : "";
          return (
            '<button role="option" class="model-option" aria-selected="' +
            checked +
            '" aria-current="' +
            (id === active) +
            '" data-media-id="' +
            esc(id) +
            '" title="' +
            esc(priority + id + " · " + details) +
            '">' +
            icon(modelGlyph(id), 18) +
            "<span><b>" +
            esc(name) +
            "</b><small>" +
            esc(details) +
            "</small></span>" +
            '<i class="agent-model-check">' +
            (checked ? icon("Check", 12) : "") +
            "</i></button>"
          );
        })
        .join("") || "<p>" + (query ? "没有匹配的模型" : "尚未启用这类模型。") + "</p>";
    list.scrollTop = 0;
    if (!query && !auto) $('[aria-current="true"]', list)?.scrollIntoView({ block: "nearest" });
    fade();
  }
  function commit() {
    if (state.draft !== draft || state.caps !== caps) {
      popup.hidePopover();
      toast("模型目录或草稿已更改，请重新选择。");
      return false;
    }
    state.caps = caps = saveAgentMedia(caps, structuredClone(choices));
    state.updateProposalModels?.();
    return true;
  }
  function switchTab(kind) {
    tab = kind;
    search.value = "";
    paint();
    $('[data-tab="' + kind + '"]', popup).focus({ preventScroll: true });
  }
  function select(id) {
    if (!catalog(tab).some((m) => mediaId(m) === id)) return;
    if (choices.auto) {
      choices.auto = false;
      choices[tab] = [id];
    } else if (choices[tab].includes(id)) choices[tab] = choices[tab].filter((x) => x !== id);
    else choices[tab].push(id);
    if (!commit()) return;
    const top = list.scrollTop;
    paint();
    list.scrollTop = top;
    rows()
      .find((el) => el.dataset.mediaId === id)
      ?.focus({ preventScroll: true });
  }
  popup.onclick = (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    e.stopPropagation();
    if (b.hasAttribute("data-auto")) {
      choices.auto = !choices.auto;
      if (!choices.auto) {
        for (const k of kinds) if (!choices[k].length && defaultId(k)) choices[k] = [defaultId(k)];
      }
      if (commit()) paint();
    } else if (b.dataset.tab) switchTab(b.dataset.tab);
    else if (b.dataset.act === "prefs-settings") {
      popup.hidePopover();
      settings();
    } else if (b.dataset.mediaId) select(b.dataset.mediaId);
  };
  popup.oninput = () => paint();
  popup.onkeydown = (e) => {
    if (e.isComposing) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (search.value) {
        search.value = "";
        paint();
        search.focus();
      } else {
        popup.hidePopover();
        anchor.focus({ preventScroll: true });
      }
      return;
    }
    if (e.target.dataset.tab && ["ArrowLeft", "ArrowRight"].includes(e.key)) {
      e.preventDefault();
      switchTab(tab === "image" ? "video" : "image");
      return;
    }
    const all = rows();
    if (!all.length) return;
    if (e.target === search && e.key === "Enter") {
      e.preventDefault();
      select(all[0].dataset.mediaId);
      popup.hidePopover();
      anchor.focus({ preventScroll: true });
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End", "PageUp", "PageDown"].includes(e.key)) return;
    if (e.target === search && (e.key === "Home" || e.key === "End")) return;
    e.preventDefault();
    e.stopPropagation();
    const index = all.indexOf(document.activeElement);
    const n = all.length;
    const next = {
      ArrowDown: (index + 1) % n,
      ArrowUp: index < 1 ? n - 1 : index - 1,
      Home: 0,
      End: n - 1,
      PageUp: Math.max(0, index - 4),
      PageDown: Math.min(n - 1, index + 4),
    };
    all[next[e.key]].focus();
  };
  list.onscroll = fade;
  popup.showPopover();
  paint();
  const r = anchor.getBoundingClientRect();
  popup.style.left = clamp(r.right - popup.offsetWidth, 8, innerWidth - popup.offsetWidth - 8) + "px";
  popup.style.top =
    clamp(
      r.top >= popup.offsetHeight + 12 ? r.top - popup.offsetHeight - 8 : r.bottom + 8,
      8,
      innerHeight - popup.offsetHeight - 8,
    ) + "px";
  $("[data-auto]", popup).focus({ preventScroll: true });
}
