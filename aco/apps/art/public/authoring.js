import { compatibleReferences } from "./mediaModels.js";
import { $, clamp, icon, toast } from "./common.js";

const list = {
  chat: ["Agent", "CircleUserRound"],
  plus: ["Agent Plus", "SquareTerminal", "可生成演示文稿、可点击的网页，或描述其他设计需求…"],
  film: ["代码成片", "Clapperboard", "描述要展示的物品、镜头、时长和字幕，生成可预演的分镜…"],
  image: ["图像", "ImagePlus"],
  video: ["视频", "Video"],
};
const keyOf = (draft) => (draft.kind === "chat" ? draft.authoring || "chat" : draft.kind);

export function authoringLabel(draft) {
  return list[keyOf(draft)] ?? list.chat;
}

// Keep editing the same brief when switching modes. Do not quietly drop
// references that the destination can't accept or carry a mask into video.
export function switchAuthoring(d, key, select, caps) {
  const kind = key === "plus" || key === "film" ? "chat" : key;
  if (kind !== d.kind && !compatibleReferences({ kind, refs: d.refs }, caps))
    return toast("目标模式无法保留全部参考素材，请先调整素材或选择支持它们的模型。");
  if (kind !== d.kind && d.patch) return toast("请先完成或退出局部编辑。");
  const change = { kind, prompt: d.prompt, refs: d.refs, ...(kind === d.kind && d) };
  if (kind === "chat") {
    if (d.authoring !== key && d.authoring === "film" && d.skill?.id === "product-3d") delete change.skill;
    if (key === "film") {
      delete change.stage;
      delete change.answerTo;
      delete change.personal;
      change.skill = { id: "product-3d" };
    }
    if (key !== "chat") change.authoring = key;
    else delete change.authoring;
  }
  select(change, kind);
}

export function authoringMenu(anchor, d, select) {
  const el = $("#art-modes");
  if (el.matches(":popover-open")) return el.hidePopover();
  const current = keyOf(d);
  el.innerHTML = Object.entries(list)
    .map(
      ([key, [label, glyph]]) =>
        (key === "image" ? "<hr>" : "") +
        '<button role="menuitemradio" aria-checked="' +
        (key === current) +
        '" data-option="' +
        key +
        '" tabindex="-1">' +
        icon(glyph, 16) +
        "<span>" +
        label +
        (key === "plus" ? "<small>包含 Agent 全部能力，并支持 PPT、网页等</small>" : "") +
        "</span>" +
        (key === current ? icon("Check", 14) : key === "film" ? "<i>" + icon("Sparkle", 10) + "</i>" : "") +
        "</button>",
    )
    .join("");
  el.onbeforetoggle = (event) => anchor.setAttribute("aria-expanded", String(event.newState === "open"));
  el.showPopover();
  const r = anchor.getBoundingClientRect();
  const top = r.top - el.offsetHeight - 8;
  el.style.left = clamp(r.left, 8, innerWidth - el.offsetWidth - 8) + "px";
  el.style.top = clamp(top > 6 ? top : r.bottom + 8, 8, innerHeight - el.offsetHeight - 8) + "px";
  el.onclick = (event) => {
    const key = event.target.closest("button")?.dataset.option;
    if (!key) return;
    el.hidePopover();
    anchor.focus({ preventScroll: true });
    if (key !== current) select(key);
  };
  const options = [...el.querySelectorAll("button")];
  const chosen = options.find((row) => row.ariaChecked === "true") || options[0];
  chosen.tabIndex = 0;
  chosen.focus({ preventScroll: true });
  el.onkeydown = (event) => {
    if (event.key === "Escape" || event.key === "Tab") {
      if (event.key === "Escape") event.preventDefault();
      event.stopPropagation();
      el.hidePopover();
      anchor.focus({ preventScroll: true });
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    const offset = event.key === "ArrowDown" ? 1 : -1;
    const i = (options.indexOf(document.activeElement) + offset + options.length) % options.length;
    options[event.key === "Home" ? 0 : event.key === "End" ? options.length - 1 : i].focus();
  };
}
