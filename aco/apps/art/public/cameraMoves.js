import { $, button, clamp, esc, icon } from "./common.js";
import { cameraMoves } from "./generationData.js";

export function cameraTrigger(d, token = false) {
  if (d.kind !== "video" || d.draftJob) return "";
  const attrs = 'aria-controls="camera-moves" aria-haspopup="dialog" aria-expanded="false"';
  if (!token) return button("camera-moves", "Video", "基础镜头", "camera-trigger", false, attrs);
  if (!cameraMoves.includes(d.cameraMove)) return "";
  return (
    '<button type="button" data-act="camera-moves" class="camera-chip" title="切换镜头，再次选择当前镜头可移除" ' +
    attrs +
    ">" +
    esc(d.cameraMove) +
    icon("ChevronDown", 10) +
    "</button>"
  );
}

export function cameraMenu(anchor, state, onPick) {
  const el = $("#camera-moves");
  if (el.matches(":popover-open")) return el.hidePopover();
  const d = state.draft;
  if (d.kind !== "video" || d.draftJob) return;
  el.innerHTML =
    '<h3>基础镜头</h3><div role="group" aria-label="运镜方式">' +
    cameraMoves
      .map(
        (label, i) =>
          '<button type="button" data-move="' +
          i +
          '" aria-pressed="' +
          (d.cameraMove === label) +
          '" tabindex="-1">' +
          esc(label) +
          "</button>",
      )
      .join("") +
    "</div>";
  el.onbeforetoggle = (e) => anchor.setAttribute("aria-expanded", String(e.newState === "open"));
  el.showPopover();
  const rect = anchor.getBoundingClientRect();
  const above = rect.top - el.offsetHeight - 4;
  el.style.left = clamp(rect.left, 8, innerWidth - el.offsetWidth - 8) + "px";
  el.style.top = clamp(above >= 6 ? above : rect.bottom + 4, 8, innerHeight - el.offsetHeight - 8) + "px";
  const choices = [...el.querySelectorAll("button")];
  function focus(i) {
    for (const choice of choices) choice.tabIndex = -1;
    choices[i].tabIndex = 0;
    choices[i].focus({ preventScroll: true });
    choices[i].scrollIntoView({ block: "nearest" });
  }
  el.onclick = (e) => {
    const choice = e.target.closest("[data-move]");
    if (!choice) return;
    e.stopPropagation();
    el.hidePopover();
    if (state.draft !== d) return;
    const selected = cameraMoves[Number(choice.dataset.move)];
    if (d.cameraMove === selected) delete d.cameraMove;
    else d.cameraMove = selected;
    onPick();
  };
  el.onkeydown = (e) => {
    if (e.key === "Escape" || e.key === "Tab") {
      if (e.key === "Escape") e.preventDefault();
      e.stopPropagation();
      el.hidePopover();
      anchor.focus({ preventScroll: true });
      return;
    }
    const delta = { ArrowRight: 1, ArrowLeft: -1, ArrowUp: -1, ArrowDown: 1 }[e.key];
    if (!delta && !["Home", "End"].includes(e.key)) return;
    e.preventDefault();
    e.stopPropagation();
    focus(
      e.key === "Home"
        ? 0
        : e.key === "End"
          ? choices.length - 1
          : (choices.indexOf(document.activeElement) + delta + choices.length) % choices.length,
    );
  };
  focus(Math.max(0, cameraMoves.indexOf(d.cameraMove)));
}
