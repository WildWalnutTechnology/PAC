import { isAudio } from "./assetTypes.js";
export { isAudio };
export const $ = (selector, root = document) => root.querySelector(selector);
export const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
export const uid = () =>
  crypto.randomUUID?.() ??
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) => n.toString(16).padStart(2, "0")).join("");
export const clamp = (n, low, high) => Math.min(high, Math.max(low, n));
export const esc = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );
export const mediaURL = (id) => (isAudio(id) ? "api/attachments/" : "api/assets/") + encodeURIComponent(id);
export const isVideo = (id) => /\.(webm|mp4|mov)$/.test(id);
export function thumb(id, alt = "参考图") {
  if (isAudio(id))
    return '<span class="input-audio" aria-label="参考音频">' + icon("AudioLines", 23) + "</span>";
  return isVideo(id)
    ? '<video muted playsinline preload="metadata" aria-label="参考视频" src="' + mediaURL(id) + '"></video>'
    : '<img alt="' + esc(alt) + '" src="' + mediaURL(id) + '">';
}
export const storage = {
  get(key, fallback) {
    try {
      return JSON.parse(localStorage.getItem("art:" + key)) ?? fallback;
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem("art:" + key, JSON.stringify(value));
    } catch {}
  },
};
export async function api(path, { method = "GET", data, binary, raw, ...init } = {}) {
  const options = { method, ...init };
  if (data !== undefined || binary) {
    options.headers = { "Content-Type": binary ? "application/octet-stream" : "application/json" };
    options.body = binary ?? JSON.stringify(data);
  }
  const res = await fetch(path, options);
  if (res.ok && raw) return res;
  const value = await res.json().catch(() => null);
  if (!res.ok || !value)
    throw Object.assign(new Error(value?.message || "连接失败，请从 PAC 桌面重新打开。"), {
      status: res.status,
      code: value?.error,
      latest: value?.latest,
    });
  return value;
}
export const post = (path, data) => api(path, { method: "POST", data });

const names =
  "AlarmClock AlignCenter AlignHorizontalJustifyCenter AlignJustify AlignLeft AlignRight AlignVerticalJustifyCenter Aperture Archive ArchiveRestore ArrowDown ArrowDownToLine ArrowDownWideNarrow ArrowLeft ArrowLeftRight ArrowRight ArrowUp ArrowUpRight ArrowUpToLine Columns3 Rows3 AtSign AudioLines Ban Blend Blocks Bold BookOpen Bookmark BookmarkCheck Bot Box Brain BringToFront Brush Camera Check CheckCheck CheckCircle2 ChevronDown ChevronLeft ChevronRight Circle CircleAlert CircleDashed CircleHelp CirclePlus CircleUserRound CircuitBoard Clapperboard Clipboard ClipboardPaste Clock3 Cloud CloudCheck CloudOff CloudUpload Combine Command Component Contrast Copy CopyCheck CopyPlus CornerDownLeft Crop Dot Download Ellipsis EllipsisVertical Eraser Expand ExternalLink Eye EyeOff FileImage FilePlus2 FileVideo Files Film Flag FlipHorizontal2 FlipVertical2 Focus Folder FolderClosed FolderHeart FolderOpen Frame GalleryVerticalEnd Gift Grid2x2 Grid2x2Plus GripVertical Group Hand Heart History House Image ImageDown ImagePlay ImagePlus ImageUpscale Images Inbox Info Italic Keyboard Lasso Layers Layers2 LayoutGrid LayoutPanelTop LayoutTemplate Library Lightbulb Link Link2 Link2Off List ListChecks ListFilter Loader Lock LockOpen Map MapPin Maximize MessageCircle MessageCircleMore MessageSquare MessageSquarePlus MessagesSquare Mic Minimize Minus Monitor Moon MoreHorizontal Mountain MousePointer2 MousePointerClick Move MoveDiagonal2 MoveDown MoveUp Package PackageOpen PaintBucket Paintbrush Paintbrush2 Palette PanelLeft PanelLeftClose PanelLeftOpen PanelRight PanelRightOpen PanelTop PanelTopOpen PanelsLeftBottom PanelsTopLeft Paperclip Pen PenTool Pencil PencilLine Pin Pipette Play Plus Pointer Ratio RectangleHorizontal RectangleVertical Redo Redo2 RefreshCw Rocket RotateCcw RotateCw Scan ScanFace ScanLine ScanSearch ScanText Scissors ScissorsLineDashed ScreenShare ScrollText Search Send SendHorizontal SendToBack Settings Settings2 Shapes Share2 Shirt ShoppingBag Shrink SlidersHorizontal Snowflake Sparkle Sparkles Spline Square SquareMousePointer SquareTerminal SquareArrowOutUpRight SquarePlay SquarePlus SquareStop Star Sticker StopCircle Sun SunMedium SwatchBook ThumbsDown ThumbsUp Trash2 TriangleAlert Type Undo2 Ungroup Upload UserRound UsersRound Video Volume2 WandSparkles X Zap".split(
    " ",
  );
const glyphs = Object.assign(
  {},
  ...(await Promise.all(
    Array.from({ length: Math.ceil(names.length / 200) }, (_, index) =>
      api("icons.json?names=" + names.slice(index * 200, (index + 1) * 200).join(",")),
    ),
  )),
);
export function icon(name, size = 18) {
  const paths = (glyphs[name] ?? glyphs.Sparkle)
    .map(
      ([tag, attrs]) =>
        "<" +
        tag +
        " " +
        Object.entries(attrs)
          .map(([key, value]) => key + '="' + esc(value) + '"')
          .join(" ") +
        "/>",
    )
    .join("");
  return (
    '<svg aria-hidden="true" width="' +
    size +
    '" height="' +
    size +
    '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">' +
    paths +
    "</svg>"
  );
}
export function button(action, glyph, label, cls = "", show = false, extra = "") {
  return (
    '<button type="button" class="' +
    cls +
    '" data-act="' +
    esc(action) +
    '" aria-label="' +
    esc(label) +
    '" title="' +
    esc(label) +
    '" ' +
    extra +
    ">" +
    (glyph ? icon(glyph) : "") +
    (show ? "<span>" + esc(label) + "</span>" : "") +
    "</button>"
  );
}
export function select(name, entries, value, label, cls = "") {
  return (
    '<label title="' +
    esc(label) +
    '" class="pick ' +
    cls +
    '"><select aria-label="' +
    esc(label) +
    '" data-field="' +
    name +
    '">' +
    entries
      .map((e) => {
        const [id, title] = Array.isArray(e) ? e : [e, e];
        return (
          '<option value="' +
          esc(id) +
          '"' +
          (id === value ? " selected" : "") +
          ">" +
          esc(title) +
          "</option>"
        );
      })
      .join("") +
    "</select>" +
    icon("ChevronDown", 12) +
    "</label>"
  );
}
let timer;
export function toast(message, delay = 3600) {
  clearTimeout(timer);
  const el = $("#toast");
  const modal = $("#modal");
  const error = modal.open ? ($(".dialog-notice", modal) ?? document.createElement("div")) : null;
  if (error) {
    el.hidden = true;
    error.className = "dialog-notice";
    error.setAttribute("role", "status");
    error.textContent = message;
    modal.append(error);
    timer = setTimeout(() => error.remove(), delay);
    return;
  }
  el.textContent = message;
  el.hidden = false;
  timer = setTimeout(() => {
    el.hidden = true;
  }, delay);
}
export function menu(anchor, items, run) {
  const popup = $("#menu");
  popup.hidePopover();
  popup.innerHTML = items
    .filter(Boolean)
    .map((item, i) =>
      item === "-"
        ? "<hr>"
        : '<button data-index="' +
          i +
          '" class="' +
          (item[4] ?? "") +
          '">' +
          (item[1] ? icon(item[1], 16) : "") +
          "<span>" +
          esc(item[0]) +
          "</span>" +
          (item[3] === true ? icon("Check", 15) : item[3] ? "<kbd>" + esc(item[3]) + "</kbd>" : "") +
          "</button>",
    )
    .join("");
  popup.showPopover();
  const r = anchor.getBoundingClientRect?.() ?? anchor;
  const w = popup.offsetWidth,
    h = popup.offsetHeight;
  popup.style.left = clamp(r.left, 6, innerWidth - w - 6) + "px";
  popup.style.top =
    clamp(r.bottom + h + 8 < innerHeight ? r.bottom + 5 : r.top - h - 5, 6, innerHeight - h - 6) + "px";
  popup.onclick = (e) => {
    const btn = e.target.closest("button");
    if (!btn) return;
    popup.hidePopover();
    Promise.resolve()
      .then(() => run(items.filter(Boolean)[Number(btn.dataset.index)][2]))
      .catch((error) => toast(error.message));
  };
  const rows = $$("button", popup);
  rows[0]?.focus({ preventScroll: true });
  popup.onkeydown = (e) => {
    if (!["ArrowDown", "ArrowUp"].includes(e.key)) return;
    e.preventDefault();
    rows[
      (rows.indexOf(document.activeElement) + (e.key === "ArrowUp" ? -1 : 1) + rows.length) % rows.length
    ]?.focus();
  };
}
// The same dialog can be reused before the previous close event is delivered.
// Tie expensive work to the lifetime of the actual content instead.
export function onPanelClose(modal, panel, cleanup) {
  const observer = new MutationObserver(() => {
    if (modal.open && panel.isConnected) return;
    observer.disconnect();
    cleanup();
  });
  observer.observe(modal, { childList: true, attributes: true, attributeFilter: ["open"] });
}
export function dialog(title, body, footer = "") {
  const modal = $("#modal");
  for (const player of $$("audio,video", modal)) player.pause();
  delete modal.dataset.panel;
  modal.innerHTML =
    '<div class="dialog-head"><h2>' +
    esc(title) +
    "</h2>" +
    button("close", "X", "关闭") +
    '</div><div class="dialog-body">' +
    body +
    "</div>" +
    (footer ? "<footer>" + footer + "</footer>" : "");
  $('[data-act="close"]', modal).onclick = () => modal.close();
  modal.onclick = (e) => {
    const box = modal.getBoundingClientRect();
    if (
      e.target === modal &&
      (e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom)
    )
      modal.close();
  };
  if (!modal.open) modal.showModal();
  return modal;
}
export function ask(title, message, value, label = "确定", details) {
  const input = value !== undefined;
  const el = dialog(
    title,
    (message ? "<p>" + esc(message) + "</p>" : "") +
      (input
        ? '<input class="full-input" aria-label="' +
          esc(title) +
          '" maxlength="120" value="' +
          esc(value) +
          '">'
        : ""),
    button("cancel", "", "取消", "secondary", true) + button("ok", "", label, "primary", true),
  );
  el.returnValue = "";
  details?.(el);
  return new Promise((resolve) => {
    const field = $("input", el);
    const submit = () => {
      if (input && !field.value.trim()) return field.focus();
      el.close("ok");
    };
    $('[data-act="ok"]', el).onclick = submit;
    $('[data-act="cancel"]', el).onclick = () => el.close();
    if (field) {
      field.onkeydown = (e) => {
        if (e.key === "Enter" && !e.isComposing) submit();
      };
      field.select();
    }
    el.addEventListener(
      "close",
      () => resolve(el.returnValue === "ok" ? (input ? field.value.trim() : true) : null),
      { once: true },
    );
  });
}
export function download(url, name) {
  const a = document.createElement("a");
  a.download = name;
  a.href = url;
  document.body.append(a);
  a.click();
  a.remove();
}
