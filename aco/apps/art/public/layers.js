import { $, $$, ask, button, esc, icon, mediaURL, menu, toast } from "./common.js";
import { layerName } from "./render.js";

const glyphs = {
  image: "Image",
  video: "Video",
  path: "Pencil",
  line: "Minus",
  rect: "Square",
  text: "Type",
  frame: "Frame",
  ellipse: "Circle",
};
export function drawLayers(state, picked) {
  const panel = $("#layer-panel");
  if (!panel || panel.hidden) return;
  if (!$(".layer-list", panel)) createList(panel, state);
  panel.refreshLayers(picked);
}
function matchesLayer(node, filter) {
  return (
    !filter || layerName(node).toLowerCase().includes(filter) || node.text?.toLowerCase().includes(filter)
  );
}
function otherLayerRows(doc, filter) {
  if (!filter) return [];
  return doc.pages.flatMap((page) => {
    if (page.id === doc.pageId) return [];
    return (page.nodes ?? [])
      .filter((node) => matchesLayer(node, filter))
      .reverse()
      .map((node) => ({
        page: page.id,
        title: page.title,
        id: node.id,
        name: layerName(node),
        kind: node.kind,
        hidden: !!node.hidden,
      }));
  });
}
function jumps(rows, limit) {
  let last;
  const html = rows
    .slice(0, limit)
    .map((row) => {
      const heading = row.page === last ? "" : '<div class="layer-group-title">' + esc(row.title) + "</div>";
      last = row.page;
      return (
        heading +
        '<button type="button" class="layer-jump" data-other-page="' +
        esc(row.page) +
        '" data-layer-target="' +
        esc(row.id) +
        '" title="' +
        esc(row.title + " · " + row.name) +
        '">' +
        icon(glyphs[row.kind], 15) +
        "<span>" +
        esc(row.name) +
        "</span>" +
        icon(row.hidden ? "EyeOff" : "ArrowUpRight", 14) +
        "</button>"
      );
    })
    .join("");
  return (
    html +
    (rows.length > limit
      ? '<button type="button" data-more-layers>显示更多图层（剩余 ' + (rows.length - limit) + "）</button>"
      : "")
  );
}
function createList(panel, state) {
  const { doc } = state;
  panel.innerHTML =
    '<header><strong>图层</strong><span class="spacer"></span>' +
    button("canvas-history", "History", "版本记录") +
    button("minimap", "Map", "小地图") +
    button("generated-files", "Files", "生成文件") +
    button("layers", "X", "关闭") +
    '</header><label class="layer-search">' +
    icon("Search", 14) +
    '<input type="search" placeholder="搜索图层" aria-label="搜索图层"></label><div class="layer-list"></div>';
  const list = $(".layer-list", panel),
    search = $("input", panel);
  let drag,
    signature,
    limit = 80;
  panel.refreshLayers = (picked) => {
    search.placeholder = doc.pages.length > 1 ? "搜索所有页面的图层" : "搜索图层";
    const filter = search.value.toLowerCase().trim();
    const other = otherLayerRows(doc, filter);
    const next = JSON.stringify([
      other,
      limit,
      doc.pageId,
      search.value,
      doc.nodes.map((n) => [
        n.id,
        n.kind,
        n.asset,
        layerName(n),
        !!n.hidden,
        !!n.locked,
        !!matchesLayer(n, filter),
      ]),
    ]);
    if (next !== signature) {
      const same = list.dataset.page === doc.pageId;
      const y = same ? list.scrollTop : 0;
      const focus = list.contains(document.activeElement) ? document.activeElement : null;
      list.dataset.page = doc.pageId;
      const activeRows = doc.nodes
        .slice()
        .reverse()
        .filter((n) => matchesLayer(n, filter))
        .map((n) => {
          const label = esc(layerName(n)),
            key = 'data-id="' + esc(n.id) + '"';
          return (
            '<div class="layer' +
            (n.hidden ? " muted" : "") +
            '" data-layer="' +
            esc(n.id) +
            '" draggable="' +
            !n.locked +
            '">' +
            '<button data-act="select-layer" ' +
            key +
            ' title="' +
            label +
            '">' +
            (n.kind === "image"
              ? '<img draggable="false" alt="" src="' + mediaURL(n.asset) + '">'
              : icon(glyphs[n.kind], 16)) +
            "<span>" +
            label +
            "</span></button>" +
            button("lock-layer", n.locked ? "Lock" : "LockOpen", n.locked ? "解锁" : "锁定", "", false, key) +
            button("hide-layer", n.hidden ? "EyeOff" : "Eye", n.hidden ? "显示" : "隐藏", "", false, key) +
            button("layer-menu", "Ellipsis", "更多图层操作", "", false, key) +
            "</div>"
          );
        })
        .join("");
      list.innerHTML =
        (activeRows && other.length ? '<div class="layer-group-title">当前页面</div>' : "") +
          activeRows +
          jumps(other, limit) || "<p>" + (filter ? "未找到图层" : "画布为空") + "</p>";
      if (focus?.dataset.otherPage && same) {
        $(
          '[data-other-page="' +
            focus.dataset.otherPage +
            '"][data-layer-target="' +
            focus.dataset.layerTarget +
            '"]',
          list,
        )?.focus({ preventScroll: true });
      } else if (focus?.dataset.id && same)
        $('[data-id="' + focus.dataset.id + '"][data-act="' + focus.dataset.act + '"]', list)?.focus({
          preventScroll: true,
        });
      list.scrollTop = y;
      signature = next;
    }
    const active = new Set(picked.map((n) => n.id));
    for (const row of $$(".layer", list)) {
      const on = active.has(row.dataset.layer);
      row.classList.toggle("on", on);
      row.firstElementChild.setAttribute("aria-pressed", String(on));
    }
  };
  search.oninput = () => {
    limit = 80;
    panel.refreshLayers(state.canvas.picked());
  };
  function rename(id) {
    const target = doc.nodes.find((n) => n.id === id);
    if (!target || target.locked) return;
    ask("重命名图层", "", layerName(target).slice(0, 120), "保存")
      .then((value) => {
        if (value && state.doc === doc && doc.nodes.includes(target) && !target.locked) {
          state.canvas.mutate(() => {
            target.name = value;
          });
        }
      })
      .catch((e) => toast(e.message));
  }
  panel.onkeydown = (e) => {
    // Keyboard shortcuts on the canvas must not also move layers while the
    // list is navigating through its own rows.
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      panel.hidden = true;
      $("#stage [data-act=layers]")?.focus({ preventScroll: true });
      return;
    }
    if (e.target === search && e.key === "Enter" && !e.isComposing) {
      e.preventDefault();
      e.stopPropagation();
      const first = $("[data-act=select-layer],[data-other-page]", list);
      first?.focus();
      first?.click();
      return;
    }
    if (e.target === search && e.key !== "ArrowDown") return;
    if (e.key === "F2" && e.target.dataset.id) {
      e.preventDefault();
      e.stopPropagation();
      rename(e.target.dataset.id);
      return;
    }
    if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(e.key) || e.altKey || e.ctrlKey || e.metaKey)
      return;
    const rows = $$("[data-act=select-layer],[data-other-page],[data-more-layers]", list);
    if (!rows.length) return;
    e.preventDefault();
    e.stopPropagation();
    const i = rows.indexOf(e.target.closest(".layer")?.firstElementChild ?? e.target);
    const index =
      e.key === "Home"
        ? 0
        : e.key === "End"
          ? rows.length - 1
          : (i + rows.length + (e.key === "ArrowUp" ? -1 : 1)) % rows.length;
    rows[index].focus();
    if (rows[index].dataset.act === "select-layer") rows[index].click();
  };
  list.oncontextmenu = (e) => {
    const row = e.target.closest(".layer");
    if (!row) return;
    e.preventDefault();
    row.querySelector("[data-act=layer-menu]").click();
  };
  list.onclick = (e) => {
    const jump = e.target.closest("[data-other-page]");
    if (jump) {
      e.stopPropagation();
      const { otherPage, layerTarget } = jump.dataset;
      if (state.doc !== doc || !state.pages.activate(otherPage)) return;
      const target = doc.nodes.find((n) => n.id === layerTarget);
      if (!target) return;
      state.canvas.select([target.id], !target.hidden);
      $('[data-act=select-layer][data-id="' + target.id + '"]', list)?.focus();
      if (target.hidden) toast("此图层已隐藏，可点击眼睛图标显示。");
      return;
    }
    if (e.target.closest("[data-more-layers]")) {
      e.stopPropagation();
      const index = limit;
      limit += 80;
      panel.refreshLayers(state.canvas.picked());
      $$("[data-other-page]", list)[index]?.focus();
      return;
    }
    const anchor = e.target.closest("[data-act=layer-menu]");
    if (!anchor) return;
    e.stopPropagation();
    const id = anchor.dataset.id;
    const n = doc.nodes.find((node) => node.id === id);
    if (!n) return;
    menu(
      anchor,
      [
        ["定位图层", "Scan", "locate"],
        ["图层历史", "History", "layer-history"],
        !n.locked && ["重命名", "Pencil", "rename", "F2"],
        !n.locked && ["置于顶层", "BringToFront", "front"],
        !n.locked && ["上移一层", "MoveUp", "raise"],
        !n.locked && ["下移一层", "MoveDown", "lower"],
        !n.locked && ["置于底层", "SendToBack", "back"],
        [n.locked ? "解锁" : "锁定", "Lock", "lock"],
        !n.locked && ["删除图层", "Trash2", "delete", "⌫", "danger"],
      ],
      (key) => {
        if (!doc.nodes.includes(n) || state.doc !== doc) return;
        if (key === "layer-history")
          return import("./layerHistory.js")
            .then(({ showHistory }) => showHistory(state, n))
            .catch((e) => toast(e.message));
        if (key === "rename") return rename(id);
        state.canvas.select([n.id], key === "locate");
        if (key !== "locate") state.canvas.command(key);
      },
    );
  };
  const clear = () => {
    for (const row of $$("[data-position]", list)) delete row.dataset.position;
  };
  list.ondragstart = (e) => {
    const row = e.target.closest("[data-layer]");
    const n = doc.nodes.find((n) => n.id === row?.dataset.layer);
    if (!n || n.locked) {
      e.preventDefault();
      return;
    }
    drag = n;
    row.classList.add("dragged");
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("application/x-pac-art-layer", n.id);
  };
  list.ondragover = (e) => {
    if (!drag) return;
    e.preventDefault();
    e.stopPropagation();
    const row = e.target.closest("[data-layer]");
    clear();
    if (!row || row.dataset.layer === drag.id) return;
    const b = row.getBoundingClientRect();
    row.dataset.position = e.clientY < b.y + b.height / 2 ? "before" : "after";
    e.dataTransfer.dropEffect = "move";
  };
  list.ondragleave = (e) => {
    if (!list.contains(e.relatedTarget)) clear();
  };
  list.ondragend = () => {
    clear();
    $(".dragged", list)?.classList.remove("dragged");
    drag = null;
  };
  list.ondrop = (e) => {
    if (!drag) return;
    e.preventDefault();
    e.stopPropagation();
    const row = e.target.closest("[data-position]");
    const target = doc.nodes.find((n) => n.id === row?.dataset.layer);
    const above = row?.dataset.position === "before";
    const source = drag;
    list.ondragend();
    if (!target || !doc.nodes.includes(source) || source.locked || state.canvas.busy()) return;
    state.canvas.mutate(() => {
      doc.nodes.splice(doc.nodes.indexOf(source), 1);
      doc.nodes.splice(doc.nodes.indexOf(target) + (above ? 1 : 0), 0, source);
    });
    state.canvas.select([source.id]);
  };
}
