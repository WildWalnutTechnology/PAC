import { $, $$, button, dialog, mediaURL, onPanelClose, thumb } from "./common.js";
import { activeMedia, kindOfRef, videoMode, refDescription } from "./mediaModels.js";

const mime = "application/x-pac-art-ref-order";
const refLabels = { audio: "音频", image: "图片", video: "视频" };
function labels(d, caps, logo) {
  const counts = { audio: 0, image: 0, video: 0 };
  const frames =
    d.kind === "video" && ["image-to-video", "first-last-frame"].includes(videoMode(d, activeMedia(d, caps)));
  return d.refs.map((id) => {
    const type = kindOfRef(id);
    const n = ++counts[type];
    if (id === logo) return "项目 Logo";
    if (type === "image" && frames) return n === 1 && !d.tailOnly ? "首帧" : "尾帧";
    return refLabels[type] + " " + n;
  });
}

// The drag payload stays empty of file names, asset IDs and URLs. Only accept
// moves originating in this exact set of chips, never from another window.
export function referenceOrder(el, state, refresh) {
  const { draft: d } = state;
  if (state.sending || d.kind === "chat" || d.refs.length < 2 || d.patch || d.draftJob) return;
  const names = labels(d, state.caps);
  const entries = $$(".attachments .attachment", el);
  if (entries.length !== d.refs.length) return;
  const index = (item) => Number($('[data-act="remove-ref"]', item).dataset.index);
  const startList = d.refs.slice();
  let dragged;
  function move(from, to) {
    if (
      from === to ||
      to < 0 ||
      to >= entries.length ||
      state.draft !== d ||
      state.sending ||
      d.refs.length !== startList.length ||
      startList.some((id, i) => d.refs[i] !== id)
    )
      return;
    // Skill roles and user-defined reference names belong to their assets.
    for (const list of [d.refs, d.skill?.roles, d.skill?.names]) {
      if (!Array.isArray(list)) continue;
      while (list.length < entries.length) list.push("");
      const [value] = list.splice(from, 1);
      list.splice(to, 0, value);
    }
    const top = $(".attachments", el).scrollTop;
    refresh();
    const next = $('[data-ref-order="' + (to + 1) + '"]', el);
    if (!next) return;
    next.parentElement.scrollTop = top;
    next.focus({ preventScroll: true });
    next.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
  for (const item of entries) {
    const i = index(item);
    item.draggable = true;
    item.tabIndex = 0;
    item.dataset.refOrder = i + 1;
    item.setAttribute("role", "group");
    item.setAttribute("aria-label", names[i] + "，第 " + (i + 1) + " 项，共 " + entries.length + " 项");
    item.setAttribute("aria-keyshortcuts", "Alt+ArrowLeft Alt+ArrowRight Alt+Home Alt+End");
    item.title += " · 拖动或用 Alt + ← / → 调整顺序";
    for (const media of $$("img,video", item)) media.draggable = false;
    item.onkeydown = (e) => {
      if (!e.altKey || e.target !== item || e.isComposing) return;
      const to = new Map([
        ["ArrowLeft", i - 1],
        ["ArrowRight", i + 1],
        ["Home", 0],
        ["End", entries.length - 1],
      ]).get(e.key);
      if (to === undefined) return;
      e.preventDefault();
      move(i, to);
    };
    item.ondragstart = (e) => {
      dragged = i;
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData(mime, "move");
      item.classList.add("ref-moving");
    };
    item.ondragover = (e) => {
      if (dragged === undefined || !e.dataTransfer.types.includes(mime)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      if (i !== dragged) item.classList.add("ref-place");
    };
    item.ondragleave = () => item.classList.remove("ref-place");
    item.ondrop = (e) => {
      if (dragged === undefined || !e.dataTransfer.types.includes(mime)) return;
      e.preventDefault();
      item.classList.remove("ref-place");
      move(dragged, i);
    };
    item.ondragend = () => {
      dragged = undefined;
      for (const entry of entries) entry.classList.remove("ref-moving", "ref-place");
    };
  }
}

export function showSentReferences(refs) {
  if (!refs?.length) return;
  const modal = dialog("参考素材 · " + refs.length, "<p>" + refDescription(refs) + "</p>");
  referenceReview({ refs }, undefined, undefined, true)(modal);
}

// The confirmation view is read-only. Never change the draft while reviewing it.
export function referenceReview(d, caps, logo, history = false) {
  if (d.kind === "chat" || !d.refs.length) return;
  return (modal) => {
    const names = labels(d, caps, logo);
    const section = document.createElement("section");
    section.className = "review-refs";
    section.innerHTML =
      '<div class="review-order" role="group" aria-label="上传顺序">' +
      d.refs
        .map(
          (asset, i) =>
            '<button type="button" aria-pressed="false" data-review="' +
            i +
            '" title="预览' +
            names[i] +
            '">' +
            thumb(asset, "") +
            "<span>" +
            names[i] +
            "</span></button>",
        )
        .join("") +
      '</div><div class="review-player" hidden></div>';
    $(".dialog-body", modal).append(section);
    const player = $(".review-player", section);
    const buttons = $$("button", section);
    const reset = () => {
      $("video,audio", player)?.pause();
      player.replaceChildren();
      player.hidden = true;
      for (const b of buttons) b.setAttribute("aria-pressed", "false");
    };
    onPanelClose(modal, section, reset);
    for (const [i, b] of buttons.entries())
      b.onclick = () => {
        const open = b.getAttribute("aria-pressed") !== "true";
        reset();
        if (!open) return;
        b.setAttribute("aria-pressed", "true");
        const asset = d.refs[i];
        const type = kindOfRef(asset);
        const media = document.createElement(type === "image" ? "img" : type);
        media.setAttribute("aria-label", names[i]);
        media.src = mediaURL(asset);
        if (type !== "image") {
          media.controls = true;
          media.preload = "metadata";
          if (type === "video") media.playsInline = true;
        }
        player.append(media);
        if (history && type !== "audio")
          player.insertAdjacentHTML(
            "beforeend",
            button("asset", "Maximize", "查看原文件", "secondary", true, 'data-id="' + asset + '"'),
          );
        player.hidden = false;
      };
  };
}
