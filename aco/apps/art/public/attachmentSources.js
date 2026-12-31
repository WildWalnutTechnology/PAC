import { $, api, button, clamp, dialog, esc, icon, isAudio, mediaURL, menu, thumb, toast } from "./common.js";
import { kitMedia } from "./kitData.js";
import { addRef, addRefs, batchProblem, referenceProblem } from "./composer.js";
import { activeMedia, kindOfRef } from "./mediaModels.js";

const names = { image: "图片", audio: "音频", video: "视频" };
const typeOf = (kind, slot) =>
  slot?.type === "audio" || slot?.type === "video"
    ? slot.type
    : slot?.type || kind === "image"
      ? "image"
      : "media";

export function attachmentSources(state, anchor, slot, askFiles, selectionAsset) {
  const { draft, doc } = state;
  if (!doc || draft.kind === "chat" || !anchor?.closest("#compose")) return askFiles("ref", slot);
  state.exitRefMode?.();
  const page = doc.pageId,
    kind = draft.kind,
    model = activeMedia(draft, state.caps);
  const type = typeOf(kind, slot);
  const title = "上传" + (names[type] ?? "素材");
  const current = () =>
    state.doc === doc &&
    doc.pageId === page &&
    state.draft === draft &&
    draft.kind === kind &&
    activeMedia(draft, state.caps) === model &&
    !state.sending &&
    !state.refImport;
  function choose(asset) {
    if (!current()) return false;
    const problem =
      type !== "media" && kindOfRef(asset) !== type
        ? "请在画布选择" + names[type] + "。"
        : referenceProblem(state, asset, slot);
    if (problem) {
      toast(problem);
      return false;
    }
    addRef(state, asset, slot);
    return true;
  }
  const upload = () => {
    if (current()) askFiles("ref", slot);
  };
  function library() {
    const single = ["start", "end"].includes(slot?.type);
    return state.sources.select("kits", true, {
      single,
      current,
      problem(ids) {
        if (!current()) return "草稿已更新，请重新选择。";
        if (single && ids.length > 1) return "此处只能选择一帧。";
        if (type !== "media" && ids.some((id) => kindOfRef(id) !== type))
          return "请在此处选择" + names[type] + "。";
        return batchProblem(state, ids, slot);
      },
      apply(ids) {
        if (current()) addRefs(state, ids, slot);
      },
      search(done) {
        return chooseLibrary(
          doc,
          type,
          () => {
            done();
            upload();
          },
          (asset) => {
            if (!choose(asset)) return false;
            done();
            return true;
          },
        );
      },
    });
  }
  const entry = (name, glyph, id) => [name, glyph, id, false, "ref-source-option"];
  menu(
    anchor,
    [
      entry(title, "Paperclip", "upload"),
      entry("我的素材", "Shapes", "library"),
      type !== "audio" && entry("从画布选择", "SquareMousePointer", "canvas"),
    ],
    (id) => {
      if (!current()) return;
      if (id === "upload") return upload();
      if (id === "library") return library();
      pickOnCanvas(state, type, current, choose, selectionAsset);
    },
  );
  const popup = $("#menu");
  const box = anchor.getBoundingClientRect();
  if (box.top >= popup.offsetHeight + 12) popup.style.top = box.top - popup.offsetHeight - 4 + "px";
  popup.style.left = clamp(box.left, 6, innerWidth - popup.offsetWidth - 6) + "px";
}

async function chooseLibrary(doc, type, upload, choose) {
  const modal = dialog(
    "我的素材",
    '<section class="slot-library"><label>' +
      icon("Search", 15) +
      '<input type="search" aria-label="搜索素材" placeholder="搜索素材名称" autocomplete="off"></label>' +
      '<div class="slot-items"><p>正在读取素材…</p></div></section>',
    button("slot-upload", "Upload", "从设备上传", "secondary", true),
  );
  const section = $(".slot-library", modal);
  const area = $(".slot-items", section);
  const input = $("input", section);
  $('[data-act="slot-upload"]', modal).onclick = upload;
  input.focus();
  const [{ assets }, { items }] = await Promise.all([
    api(type === "audio" ? "api/attachments" : "api/assets"),
    api("api/library"),
  ]);
  if (!section.isConnected || !modal.open) return;
  const labels = new Map();
  for (const item of items)
    for (const row of kitMedia(item, true))
      labels.set(row.asset, [item.title, row.name].filter(Boolean).join(" · "));
  for (const row of doc.references ?? []) if (row.title) labels.set(row.asset, row.title);
  for (const n of doc.nodes) if (n.asset && n.name) labels.set(n.asset, n.name);
  const list = assets
    .filter(({ id }) => (type === "audio" ? isAudio(id) : type === "media" || kindOfRef(id) === type))
    .map(({ id }, i) => ({ id, label: labels.get(id) || names[kindOfRef(id)] + " " + (i + 1) }));
  function draw() {
    const q = input.value.trim().toLowerCase();
    const results = list.filter((row) => row.label.toLowerCase().includes(q));
    area.innerHTML = results.length
      ? results
          .map(({ id, label }) => {
            const image =
              kindOfRef(id) === "image"
                ? '<img alt="" loading="lazy" src="' + mediaURL(id) + '">'
                : thumb(id);
            return (
              '<button type="button" data-asset="' +
              esc(id) +
              '" title="' +
              esc(label) +
              '">' +
              image +
              "<span>" +
              esc(label) +
              "</span></button>"
            );
          })
          .join("")
      : "<p>" + (q ? "没有匹配的素材。" : "还没有可用素材，你可以从设备上传。") + "</p>";
    area.scrollTop = 0;
  }
  input.oninput = draw;
  area.onclick = (e) => {
    const item = e.target.closest("[data-asset]");
    if (item && choose(item.dataset.asset)) modal.close();
  };
  draw();
}

// Keep the canvas camera and selection intact. Normal editing remains untouched
// once the temporary capture listeners are removed.
function pickOnCanvas(state, type, current, choose, selectionAsset) {
  const canvas = state.canvas,
    view = $("#viewport");
  if (!view || !canvas || canvas.busy()) return;
  const controller = new AbortController();
  const options = { signal: controller.signal, capture: true };
  const bar = document.createElement("div");
  bar.className = "reference-mode";
  bar.setAttribute("role", "status");
  bar.innerHTML = '图片/视频选择模式<button type="button">退出</button>';
  document.body.append(bar);
  view.dataset.refPick = type;
  let busy = false;
  const valid = () => current() && !controller.signal.aborted;
  const available = () =>
    canvas
      .visible()
      .filter((n) => n.asset && ["image", "video"].includes(n.kind) && (type === "media" || type === n.kind));
  let focused;
  const focus = (node) => {
    if (focused?.isConnected && focused.dataset.node === node?.id) return;
    focused?.classList.remove("ref-target");
    focused = node && $('[data-node="' + CSS.escape(node.id) + '"]', view);
    focused?.classList.add("ref-target");
  };
  const exit = () => {
    controller.abort();
    focus();
    bar.remove();
    delete view.dataset.refPick;
    if (state.exitRefMode === exit) delete state.exitRefMode;
  };
  state.exitRefMode = exit;
  $("button", bar).onclick = () => {
    exit();
    $("#prompt")?.focus({ preventScroll: true });
  };
  async function use(node) {
    if (!valid()) return exit();
    if (busy) return;
    if (!node)
      return toast(type === "media" ? "请选择画布上的图片或视频。" : "请选择画布上的" + names[type] + "。");
    busy = true;
    try {
      const asset = node.kind === "video" ? node.asset : await selectionAsset(canvas, [node]);
      if (!valid() || choose(asset)) exit();
    } catch (error) {
      if (valid()) toast(error.message);
    } finally {
      busy = false;
    }
  }
  const target = (e) => e.target.closest("[data-node]")?.dataset.node;
  view.addEventListener(
    "pointerdown",
    (e) => {
      if (e.button === 0) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    },
    options,
  );
  view.addEventListener(
    "click",
    (e) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      void use(available().find((n) => n.id === target(e)));
    },
    options,
  );
  view.addEventListener(
    "pointermove",
    (e) => {
      const id = target(e);
      if (id !== focused?.dataset.node) focus(id && available().find((n) => n.id === id));
    },
    options,
  );
  view.addEventListener(
    "contextmenu",
    (e) => {
      e.preventDefault();
      e.stopImmediatePropagation();
    },
    options,
  );
  document.addEventListener(
    "pointerdown",
    (e) => {
      if (!view.contains(e.target) && !bar.contains(e.target)) exit();
    },
    options,
  );
  document.addEventListener(
    "keydown",
    (e) => {
      if (e.isComposing) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        exit();
        $("#prompt")?.focus({ preventScroll: true });
        return;
      }
      if (e.key === "Tab") {
        exit();
        return;
      }
      // Do not let Delete or a tool shortcut mutate the selection underneath.
      e.stopImmediatePropagation();
      if (!["ArrowLeft", "ArrowUp", "ArrowRight", "ArrowDown", "Enter"].includes(e.key)) return;
      e.preventDefault();
      const list = available();
      if (!list.length) return void use();
      const id = $(".ref-target", view)?.dataset.node;
      const index = list.findIndex((n) => n.id === id);
      if (e.key === "Enter") {
        void use(list[index]);
        return;
      }
      const delta = ["ArrowLeft", "ArrowUp"].includes(e.key) ? -1 : 1;
      focus(
        list[
          index === -1 ? (delta === 1 ? 0 : list.length - 1) : (index + delta + list.length) % list.length
        ],
      );
    },
    options,
  );
  document.activeElement?.blur();
  focus(available()[0]);
}
