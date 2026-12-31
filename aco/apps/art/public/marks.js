import { modelLimit } from "./mediaModels.js";
import { referenceCount } from "./kitData.js";
import { $, clamp, esc, icon, isVideo, toast } from "./common.js";
import { sourcePoint, worldPoint, MAX_MARKS } from "./markData.js";
import { compose, resizeInput } from "./composer.js";

function sampleColor(node, point) {
  const image = $('[data-node="' + node.id + '"] img');
  if (!image?.naturalWidth) return;
  const mini = document.createElement("canvas");
  mini.width = mini.height = 1;
  const ctx = mini.getContext("2d");
  const x = clamp(Math.floor(point.x * image.naturalWidth), 0, image.naturalWidth - 1);
  const y = clamp(Math.floor(point.y * image.naturalHeight), 0, image.naturalHeight - 1);
  ctx.drawImage(image, x, y, 1, 1, 0, 0, 1, 1);
  const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
  if (a > 0) return "#" + [r, g, b].map((n) => n.toString(16).padStart(2, "0")).join("");
}

// The editor belongs to the current unsent draft. Nothing is persisted or
// submitted by pointing at the canvas or adjusting a label.
export function mountMarks(state) {
  const { doc, canvas } = state;
  const stage = $("#stage"),
    view = $("#viewport");
  const layer = document.createElement("div");
  layer.className = "mark-layer";
  stage.append(layer);
  const popup = document.createElement("div");
  popup.className = "mark-note float";
  popup.hidden = true;
  stage.append(popup);
  const controller = new AbortController(),
    options = { signal: controller.signal };
  let editing, drag;
  const list = () => state.draft.marks ?? [];
  const object = (mark) => doc.nodes.find((n) => n.id === mark.node && n.asset === mark.asset && !n.hidden);
  function spot(mark) {
    if (mark.page !== doc.pageId) return;
    const node = object(mark);
    const p = node && worldPoint(node, mark);
    const c = canvas.camera();
    if (p) return { x: c.x + p.x * c.z, y: c.y + p.y * c.z };
  }
  function position() {
    const { clientWidth: w, clientHeight: h } = stage;
    list().forEach((mark, index) => {
      const pin = layer.children[index];
      if (!pin) return;
      const p = spot(mark);
      pin.hidden = !p;
      if (p) {
        pin.style.left = p.x + "px";
        pin.style.top = p.y + "px";
      }
    });
    if (!editing || popup.hidden) return;
    const p = spot(editing) ?? { x: w / 2, y: h / 2 };
    popup.style.left = clamp(p.x + 16, 8, Math.max(8, w - popup.offsetWidth - 8)) + "px";
    popup.style.top = clamp(p.y + 12, 8, Math.max(8, h - popup.offsetHeight - 70)) + "px";
  }
  function close() {
    popup.hidden = true;
    editing = undefined;
    position();
  }
  function chips() {
    const box = $(".mark-chips");
    if (!box) return;
    box.innerHTML = list()
      .map(
        (m, i) =>
          '<span><button type="button" data-revisit="' +
          i +
          '" title="' +
          esc(m.note || "添加描述") +
          '"><b>' +
          (i + 1) +
          "</b><span>" +
          esc(m.note || "添加描述") +
          '</span></button><button type="button" data-discard="' +
          i +
          '" aria-label="移除标记 ' +
          (i + 1) +
          '">' +
          icon("X", 12) +
          "</button></span>",
      )
      .join("");
    box.onclick = (e) => {
      const button = e.target.closest("button");
      if (!button) return;
      if (button.dataset.discard !== undefined) return remove(list()[Number(button.dataset.discard)]);
      const mark = list()[Number(button.dataset.revisit)];
      if (!mark) return;
      const node = object(mark);
      if (node && mark.page === doc.pageId) canvas.fit([node]);
      edit(mark);
    };
    const field = $("#prompt");
    if (field) {
      field.dataset.marked = String(list().some((m) => m.note.trim()));
      resizeInput(field);
    }
  }
  function remove(mark) {
    if (!mark || state.sending) return;
    close();
    state.draft.marks = list().filter((m) => m !== mark);
    compose(state, true);
  }
  function edit(mark, focus = true) {
    if (!mark || state.sending) return;
    editing = mark;
    const index = list().indexOf(mark);
    popup.innerHTML =
      "<header><b>" +
      (index + 1) +
      "</b><strong>标记 " +
      (index + 1) +
      "</strong><small>" +
      Math.round(mark.x * 100) +
      "%, " +
      Math.round(mark.y * 100) +
      "%</small>" +
      (mark.color ? '<i style="background:' + mark.color + '" title="' + mark.color + '"></i>' : "") +
      '<button data-cancel aria-label="移除当前标记">' +
      icon("Trash2", 15) +
      "</button></header>" +
      '<input type="text" aria-label="标记描述" maxlength="260" placeholder="添加描述" value="' +
      esc(mark.note) +
      '">' +
      '<button data-ok aria-label="完成标记">' +
      icon("Check", 15) +
      "</button>";
    popup.hidden = false;
    position();
    const input = $("input", popup);
    input.oninput = () => {
      mark.note = input.value;
      chips();
    };
    input.onkeydown = (e) => {
      if (e.isComposing) return;
      if (["Escape", "Enter", "Tab"].includes(e.key) && !e.shiftKey) {
        e.preventDefault();
        e.stopPropagation();
        close();
        if (e.key === "Tab") $("#prompt").focus();
      }
    };
    $("[data-cancel]", popup).onclick = () => remove(mark);
    $("[data-ok]", popup).onclick = close;
    if (focus) input.focus({ preventScroll: true });
  }
  function update() {
    const d = state.draft;
    if (d.marks) d.marks = d.marks.filter((m) => d.refs.includes(m.asset));
    if (!list().includes(editing)) close();
    layer.innerHTML = list()
      .map(
        (_, i) =>
          '<button type="button" class="mark-pin" data-mark="' +
          i +
          '" aria-label="编辑标记 ' +
          (i + 1) +
          '">' +
          (i + 1) +
          "</button>",
      )
      .join("");
    $(".mark-chips")?.remove();
    if (list().length) {
      $(".write-brief", $("#compose")).insertAdjacentHTML("beforebegin", '<div class="mark-chips"></div>');
      chips();
    }
    position();
  }
  function point(node, world) {
    if (state.sending) return;
    if (!node || node.kind !== "image") return toast("请在画布的图片上标记要修改的位置。");
    const d = state.draft;
    if (state.panel === "dock" || d.kind === "video" || d.patch || d.skill)
      return toast("请先退出当前生成面板或技能，再标记图片。");
    if (list().length >= MAX_MARKS) return toast("一次最多添加 10 个标记。");
    const refs = d.refs.includes(node.asset) ? d.refs : [...d.refs, node.asset];
    const draft = { ...d, kind: "image", refs };
    const limit = modelLimit(draft, state.caps);
    if (d.refs.some(isVideo) || referenceCount(doc, draft) > limit)
      return toast(
        limit
          ? "请先移除多余参考素材。当前模型最多使用 " + limit + " 张图片，含已启用的项目 Logo。"
          : "请选择支持参考图的模型。",
      );
    const point = sourcePoint(node, world);
    const mark = {
      ...point,
      node: node.id,
      page: doc.pageId,
      asset: node.asset,
      color: sampleColor(node, point),
      note: "",
    };
    if (!d.refs.includes(node.asset)) d.refs.push(node.asset);
    delete d.autoRef;
    d.kind = "image";
    (d.marks ??= []).push(mark);
    if (state.panel !== "chat") state.openChat();
    else compose(state);
    edit(mark);
  }
  layer.addEventListener(
    "pointerdown",
    (e) => {
      const pin = e.target.closest("[data-mark]");
      if (!pin || e.button !== 0 || state.sending) return;
      const mark = list()[Number(pin.dataset.mark)],
        node = object(mark);
      if (!node) return;
      e.preventDefault();
      close();
      drag = { pin, mark, node, id: e.pointerId, x: e.clientX, y: e.clientY };
      pin.setPointerCapture(e.pointerId);
    },
    options,
  );
  layer.addEventListener(
    "pointermove",
    (e) => {
      if (drag?.id !== e.pointerId || Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 2) return;
      const next = sourcePoint(drag.node, canvas.point(e));
      if (!worldPoint(drag.node, next)) return;
      Object.assign(drag.mark, next, { color: sampleColor(drag.node, next) });
      position();
    },
    options,
  );
  layer.addEventListener(
    "pointerup",
    () => {
      drag = undefined;
    },
    options,
  );
  layer.addEventListener(
    "pointercancel",
    () => {
      drag = undefined;
    },
    options,
  );
  layer.addEventListener(
    "click",
    (e) => {
      const pin = e.target.closest("[data-mark]");
      if (pin) edit(list()[Number(pin.dataset.mark)]);
    },
    options,
  );
  document.addEventListener(
    "pointerdown",
    (e) => {
      if (editing && !popup.contains(e.target) && !layer.contains(e.target)) close();
    },
    { ...options, capture: true },
  );
  view.addEventListener("camera-change", position, options);
  const resize = new ResizeObserver(position);
  resize.observe(view);
  return {
    point,
    update,
    position,
    close,
    dispose() {
      controller.abort();
      resize.disconnect();
      layer.remove();
      popup.remove();
    },
  };
}
