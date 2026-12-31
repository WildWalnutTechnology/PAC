import { modelName } from "./mediaModels.js";
import { hasBorder, paintBorderedShape } from "./shape.js";
import { $, clamp, esc, icon, isVideo, mediaURL, toast } from "./common.js";
import { original, preview } from "./editors.js";
import { assetNode, bounds } from "./render.js";

const labels = { minimap: "小地图", "generated-files": "生成文件" };
const fileKinds = { image: "图片", video: "视频" };
const sources = { generated: "生成结果", imported: "上传与引用", canvas: "其他画布文件" };
const validAsset = (value) =>
  typeof value === "string" && /^[a-f0-9]{64}\.(png|webp|jpg|gif|mp4|webm|mov)$/.test(value);

// Only a result receipt establishes model provenance. A prompt, layer name or
// file extension alone cannot distinguish an upload from a locally edited file.
export function projectFiles(doc) {
  const files = new Map();
  const pages = doc.pages ?? [{ id: doc.pageId ?? "main", title: "页面 1" }];
  const pageTitles = new Map(pages.map(({ id, title }) => [id, title]));
  function add(asset, source, pageId, title) {
    if (!validAsset(asset)) return;
    if (!files.has(asset)) {
      const kind = isVideo(asset) ? "video" : "image";
      files.set(asset, { asset, kind, source, title: "", prompt: "", pages: new Set(), time: 0 });
    }
    const row = files.get(asset);
    if (pageId && pageTitles.has(pageId)) row.pages.add(pageId);
    if (title?.trim()) row.title ||= title.trim();
    return row;
  }
  const messages = doc.messages ?? [];
  for (let i = messages.length - 1; i >= 0; i--) {
    const { role, result, job, pageId, original, lastFrame, id, agent } = messages[i];
    if (
      role !== "assistant" ||
      !result ||
      (job && (job.state !== "completed" || !Object.hasOwn(fileKinds, job.kind)))
    )
      continue;
    const row = add(result, "generated", pageId);
    if (!row) continue;
    row.prompt ||= job?.prompt || "";
    const time = job?.endedAt || job?.startedAt || 0;
    const model = job?.mediaModel || agent;
    if (job && id && (!row.messageId || time > row.time)) {
      row.messageId = id;
      row.model = model;
      row.original =
        validAsset(original) && !isVideo(original) && row.kind === "image" ? original : undefined;
    }
    row.time = Math.max(row.time, time);
    if (job?.kind === "video" && validAsset(lastFrame) && !isVideo(lastFrame)) {
      const frame = add(lastFrame, "generated", pageId);
      if (!frame.messageId || time > frame.time) {
        frame.model = model;
        frame.messageId = id;
        frame.prompt = job.prompt;
        frame.time = time;
        frame.frame = true;
      }
    }
  }
  for (const ref of doc.references ?? []) {
    if (Object.hasOwn(fileKinds, ref.type) && !files.has(ref.asset))
      add(ref.asset, "imported", null, ref.title);
  }
  for (const m of messages) for (const asset of m.refs ?? []) add(asset, "imported", m.pageId);
  for (const page of pages) {
    const nodes = page.id === (doc.pageId ?? "main") ? doc.nodes : page.nodes;
    for (const node of nodes ?? [])
      if (Object.hasOwn(fileKinds, node.kind)) add(node.asset, "canvas", page.id, node.name);
  }
  return [...files.values()]
    .sort((a, b) => b.time - a.time)
    .map((row) => {
      const ids = [...row.pages];
      const title =
        row.title ||
        row.prompt.replace(/\s+/g, " ").trim().slice(0, 64) ||
        fileKinds[row.kind] + " · " + row.asset.slice(0, 6);
      return {
        ...row,
        title: row.frame ? "尾帧 · " + title : title,
        pages: ids,
        location: ids.map((id) => pageTitles.get(id)).join("、"),
      };
    });
}

export function filterFiles(files, { source = "generated", kind, page, search = "" } = {}) {
  const query = search.trim().toLowerCase();
  return files.filter(
    (row) =>
      row.source === source &&
      (!kind || row.kind === kind) &&
      (!page || row.pages.includes(page)) &&
      (!query ||
        [row.title, row.prompt, row.location, row.model, modelName(row.model)]
          .join(" ")
          .toLowerCase()
          .includes(query)),
  );
}

export function cameraWindow(camera, width, height) {
  return { x: -camera.x / camera.z, y: -camera.y / camera.z, w: width / camera.z, h: height / camera.z };
}

// Keep both the art and the current viewport visible, even when panned far
// outside the artwork. Lock this projection for the duration of a gesture.
export function mapLayout(art, view, width, height) {
  const left = Math.min(art.x, view.x),
    top = Math.min(art.y, view.y);
  const right = Math.max(art.x + art.w, view.x + view.w);
  const bottom = Math.max(art.y + art.h, view.y + view.h);
  const scale = Math.min(Math.max(1, width - 22) / (right - left), Math.max(1, height - 22) / (bottom - top));
  return { x: (width - (left + right) * scale) / 2, y: (height - (top + bottom) * scale) / 2, scale };
}

export function worldPoint(layout, x, y) {
  return { x: (x - layout.x) / layout.scale, y: (y - layout.y) / layout.scale };
}

function action(name, glyph, label) {
  return `<button type="button" data-overview-action="${name}" aria-label="${esc(label)}" title="${esc(label)}">${icon(glyph, 15)}</button>`;
}

function setText(node, value) {
  if (node.textContent !== value) node.textContent = value;
}

function drawMap(target, nodes, layout, selected, background) {
  const ratio = Math.min(2, window.devicePixelRatio || 1);
  target.width = Math.round(target.clientWidth * ratio);
  target.height = Math.round(target.clientHeight * ratio);
  target.style.backgroundColor = background === "auto" ? "" : background;
  const ctx = target.getContext("2d");
  if (!ctx) return;
  ctx.scale(ratio, ratio);
  const styles = getComputedStyle(target);
  const accent = styles.getPropertyValue("--accent").trim();
  const outline = styles.getPropertyValue("--sub").trim();
  const media = new Map();
  for (const el of $("#world").children)
    if (el.firstElementChild) media.set(el.dataset.node, el.firstElementChild);
  const { x, y, scale } = layout;
  for (const n of nodes) {
    const w = Math.max(1, n.w * scale),
      h = Math.max(1, n.h * scale);
    ctx.save();
    ctx.globalAlpha = n.opacity ?? 1;
    ctx.translate(x + (n.x + n.w / 2) * scale, y + (n.y + n.h / 2) * scale);
    ctx.rotate(((n.angle || 0) * Math.PI) / 180);
    ctx.scale(n.flipX ? -1 : 1, n.flipY ? -1 : 1);
    ctx.translate(-w / 2, -h / 2);
    ctx.fillStyle = n.color || (n.kind === "frame" ? "#ffffff" : "#161619");
    ctx.strokeStyle = outline;
    ctx.lineWidth = 0.75;
    if (hasBorder(n)) {
      ctx.save();
      ctx.scale(w / n.w, h / n.h);
      paintBorderedShape(ctx, n);
      ctx.restore();
    } else if (n.kind === "ellipse") {
      ctx.beginPath();
      ctx.ellipse(w / 2, h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    } else if (n.kind === "path" || n.kind === "line") {
      ctx.strokeStyle = ctx.fillStyle;
      ctx.lineWidth = Math.max(1, (n.stroke ?? 3) * scale);
      ctx.beginPath();
      const points =
        n.kind === "path"
          ? n.points
          : [
              [0, 0],
              [1, 1],
            ];
      for (const [px, py] of points) ctx.lineTo(px * w, py * h);
      ctx.stroke();
    } else if (n.kind === "text") {
      const size = Math.max(1, (n.fontSize || 48) * scale);
      if (size >= 5) {
        ctx.font = size + "px sans-serif";
        const lines = n.text.split("\n");
        let baseline = Math.min(size, h);
        for (const line of lines) {
          if (baseline > h) break;
          ctx.fillText(line, 0, baseline, w);
          baseline += size * 1.2;
        }
      } else ctx.fillRect(0, 0, w, Math.min(h, size));
    } else if (n.asset) {
      // Reuse decoded canvas media. Opening the map never fetches another copy.
      const image = media.get(n.id);
      const iw = image?.naturalWidth || image?.videoWidth;
      const ih = image?.naturalHeight || image?.videoHeight;
      if (iw && ih && (n.kind !== "video" || image.readyState >= 2)) {
        const [sx, sy, sw, sh] = n.crop ?? [0, 0, 1, 1];
        ctx.drawImage(image, sx * iw, sy * ih, sw * iw, sh * ih, 0, 0, w, h);
      } else {
        ctx.fillStyle = n.kind === "video" ? "#947aba" : "#769cbd";
        ctx.fillRect(0, 0, w, h);
      }
    } else {
      ctx.fillRect(0, 0, w, h);
      ctx.strokeRect(0, 0, w, h);
    }
    if (selected.has(n.id)) {
      ctx.strokeStyle = accent;
      ctx.lineWidth = 1.5;
      ctx.strokeRect(0, 0, w, h);
    }
    ctx.restore();
  }
}

function mountMap(panel, state, signal, schedule) {
  const { doc, canvas } = state;
  const view = $("#viewport");
  const map = $(".overview-map", panel);
  const surface = $("canvas", map);
  const frame = $(".map-window", map);
  const empty = $(".overview-empty", map);
  const fit = $('[data-overview-action="fit"]', panel);
  let layout,
    drag,
    pageId,
    area,
    nodes = [];
  const windowRect = () => cameraWindow(canvas.camera(), view.clientWidth, view.clientHeight);
  function render(dirty) {
    if (pageId !== doc.pageId) {
      drag = null;
      pageId = doc.pageId;
      dirty = true;
    }
    if (dirty) {
      nodes = canvas.visible().filter((n) => n.opacity !== 0);
      area = bounds(nodes);
      empty.hidden = !!nodes.length;
      setText(empty, doc.nodes.length ? "当前页没有可见图层" : "当前页为空");
      fit.disabled = !nodes.length;
      map.tabIndex = nodes.length ? 0 : -1;
      frame.hidden = surface.hidden = !nodes.length;
    }
    setText($("header small", panel), Math.round(canvas.camera().z * 100) + "%");
    if (!nodes.length || !map.clientWidth || !map.clientHeight) return;
    const rect = windowRect();
    const next = drag?.basis ?? mapLayout(area, rect, map.clientWidth, map.clientHeight);
    if (dirty || next.x !== layout?.x || next.y !== layout?.y || next.scale !== layout?.scale)
      drawMap(surface, nodes, next, new Set(canvas.picked().map((n) => n.id)), doc.background);
    layout = next;
    const { x, y, scale } = layout;
    Object.assign(frame.style, {
      left: x + (rect.x + rect.w / 2) * scale + "px",
      top: y + (rect.y + rect.h / 2) * scale + "px",
      width: Math.max(5, rect.w * scale) + "px",
      height: Math.max(5, rect.h * scale) + "px",
    });
  }
  const pointer = (event, basis) => {
    const rect = map.getBoundingClientRect();
    return worldPoint(
      basis,
      clamp(event.clientX - rect.left, 0, rect.width),
      clamp(event.clientY - rect.top, 0, rect.height),
    );
  };
  map.onpointerdown = (event) => {
    if (event.button || !nodes.length || !layout || drag || canvas.busy()) return;
    const point = pointer(event, layout);
    const rect = windowRect();
    const dx = point.x - rect.x - rect.w / 2,
      dy = point.y - rect.y - rect.h / 2;
    const inside = Math.abs(dx) <= rect.w / 2 && Math.abs(dy) <= rect.h / 2;
    drag = {
      id: event.pointerId,
      basis: layout,
      dx: inside ? dx : 0,
      dy: inside ? dy : 0,
      x: event.clientX,
      y: event.clientY,
      moved: !inside,
    };
    map.setPointerCapture(event.pointerId);
    if (!inside) canvas.centerPoint(point);
  };
  map.onpointermove = (event) => {
    if (event.pointerId !== drag?.id || pageId !== doc.pageId) return;
    if (!drag.moved && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 2) return;
    drag.moved = true;
    const point = pointer(event, drag.basis);
    canvas.centerPoint({ x: point.x - drag.dx, y: point.y - drag.dy });
  };
  map.onpointerup = (event) => {
    if (event.pointerId !== drag?.id) return;
    if (!drag.moved && pageId === doc.pageId) canvas.centerPoint(pointer(event, drag.basis));
    drag = null;
    schedule(false);
  };
  map.onlostpointercapture = map.onpointercancel = () => {
    drag = null;
    schedule(false);
  };
  map.onkeydown = (event) => {
    if (event.metaKey || event.ctrlKey || event.altKey || !nodes.length || canvas.busy()) return;
    const moves = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    if (event.key === "Home") canvas.fit(nodes);
    else if (Object.hasOwn(moves, event.key)) {
      const [dx, dy] = moves[event.key],
        rect = windowRect();
      const step = event.shiftKey ? 0.5 : 0.15;
      canvas.centerPoint({ x: rect.x + rect.w * (0.5 + dx * step), y: rect.y + rect.h * (0.5 + dy * step) });
    } else return;
    event.preventDefault();
    event.stopPropagation();
  };
  fit.onclick = () => canvas.fit(nodes);
  view.addEventListener("camera-change", () => schedule(false), { signal });
  for (const event of ["load", "loadeddata"])
    $("#world").addEventListener(event, () => schedule(true), { signal, capture: true });
  const theme = new MutationObserver(() => schedule(true));
  theme.observe(document.documentElement, { attributeFilter: ["data-theme"] });
  signal.addEventListener("abort", () => theme.disconnect());
  return render;
}

function fileControls() {
  const options = (items) =>
    Object.entries(items)
      .map(([key, title]) => `<option value="${key}">${title}</option>`)
      .join("");
  return `<div class="overview-filters">
    <select aria-label="文件来源" name="source">${options(sources)}</select>
    <select aria-label="文件类型" name="kind"><option value="">全部类型</option>${options(fileKinds)}</select>
    <select aria-label="所属页面" name="page"></select>
  </div>
  <label class="overview-search">${icon("Search", 14)}
    <input type="search" placeholder="搜索文件名、提示词、模型" aria-label="搜索文件名、提示词或模型">
  </label>
  <div class="overview-files">
    <div role="list" aria-label="项目文件"></div>
    <button type="button" data-overview-action="more" hidden>显示更多</button>
    <div class="overview-empty" role="status" hidden></div>
  </div>`;
}

function fileItem(row, thumbnails) {
  const card = document.createElement("div");
  card.setAttribute("role", "listitem");
  card.dataset.file = row.asset;
  card.innerHTML = `<button type="button" data-overview-action="preview">
    <span class="overview-thumb">${
      row.kind === "image"
        ? `<img alt="" loading="lazy" decoding="async" src="${mediaURL(row.asset)}">`
        : `<video muted playsinline preload="metadata" aria-hidden="true"></video>${icon("Play", 12)}`
    }</span>
    <span><b></b><small></small></span>
  </button>
  ${action("details", "Info", "生成详情")}
  ${action("place", "Plus", "插入当前画布")}
  ${action("download", "Download", "下载原件")}`;
  const image = $("img", card);
  if (image)
    image.onerror = () => {
      image.parentElement.innerHTML = icon("Image", 20);
    };
  const clip = $("video", card);
  if (clip) {
    clip.onerror = () => {
      if (!clip.hasAttribute("src")) return;
      thumbnails.unobserve(clip);
      clip.parentElement.innerHTML = icon("FileVideo", 20);
    };
    thumbnails.observe(clip);
  }
  return card;
}

function mountFiles(panel, { doc, canvas, actions }, signal, active) {
  const source = $('[name="source"]', panel),
    kind = $('[name="kind"]', panel),
    page = $('[name="page"]', panel);
  const search = $('input[type="search"]', panel);
  const scroller = $(".overview-files", panel);
  const list = $('[role="list"]', panel);
  const empty = $(".overview-empty", panel);
  const more = $('[data-overview-action="more"]', panel);
  const pending = new Set();
  // Only request a poster for a clip in view. Do not keep decoders open for
  // every earlier page in a long project.
  const thumbnails = new IntersectionObserver(
    (entries) => {
      for (const { target, isIntersecting } of entries) {
        if (!target.isConnected || signal.aborted) continue;
        if (isIntersecting) target.src = mediaURL(target.closest("[data-file]").dataset.file) + "#t=0.01";
        else if (target.hasAttribute("src")) {
          target.removeAttribute("src");
          target.load();
        }
      }
    },
    { root: scroller },
  );
  signal.addEventListener("abort", () => thumbnails.disconnect(), { once: true });
  const batchSize = 40;
  let files = [],
    shown = new Map(),
    limit = batchSize,
    previousPages;

  function render() {
    const rows = filterFiles(files, {
      source: source.value,
      kind: kind.value,
      page: page.value,
      search: search.value,
    });
    const existing = new Map([...list.children].map((card) => [card.dataset.file, card]));
    shown = new Map();
    for (const [i, row] of rows.slice(0, limit).entries()) {
      const card = existing.get(row.asset) ?? fileItem(row, thumbnails);
      existing.delete(row.asset);
      shown.set(row.asset, row);
      if (card !== list.children[i]) list.insertBefore(card, list.children[i] ?? null);
      const subtitle = [
        (row.original || row.asset).split(".").at(-1).toUpperCase(),
        modelName(row.model),
        row.location || (row.source === "generated" ? "项目记录" : "项目参考"),
      ]
        .filter(Boolean)
        .join(" · ");
      const details = $('[data-overview-action="details"]', card);
      details.hidden = !row.messageId;
      const label = $("b", card),
        meta = $("small", card);
      if (label.textContent !== row.title) {
        label.textContent = row.title;
        $("button", card).title = "预览 " + row.title;
        for (const button of card.querySelectorAll("button"))
          button.setAttribute("aria-description", row.title);
      }
      setText(meta, subtitle);
      meta.title = subtitle;
      const place = $('[data-overview-action="place"]', card);
      if (place.disabled !== pending.has(row.asset)) place.disabled = pending.has(row.asset);
    }
    for (const card of existing.values()) {
      const clip = $("video", card);
      if (clip) thumbnails.unobserve(clip);
      card.remove();
    }
    setText($("header small", panel), String(rows.length));
    empty.hidden = !!rows.length;
    if (!rows.length) {
      setText(
        empty,
        search.value || kind.value || page.value
          ? "没有匹配的文件"
          : {
              generated: "此项目还没有生成的图片或视频",
              imported: "此项目还没有上传或引用的图片和视频",
              canvas: "此项目没有其他画布文件",
            }[source.value],
      );
    }
    more.hidden = rows.length <= limit;
  }
  function refresh() {
    files = projectFiles(doc);
    const choices = (doc.pages ?? [])
      .map(({ id, title }) => `<option value="${esc(id)}">${esc(title)}</option>`)
      .join("");
    if (choices !== previousPages) {
      const selected = page.value;
      page.innerHTML = '<option value="">所有页面</option>' + choices;
      page.value = doc.pages?.some((item) => item.id === selected) ? selected : "";
      previousPages = choices;
    }
    render();
  }
  function filter() {
    limit = batchSize;
    scroller.scrollTop = 0;
    render();
  }
  source.onchange = kind.onchange = page.onchange = search.oninput = filter;
  more.onclick = () => {
    const first = limit;
    limit += batchSize;
    render();
    $("button", list.children[first])?.focus();
  };
  list.onclick = async (event) => {
    const button = event.target.closest("button");
    const row = shown.get(button?.closest("[data-file]")?.dataset.file);
    if (!row || !active()) return;
    const { asset, title, prompt } = row;
    const action = button.dataset.overviewAction;
    if (action === "preview") return preview(row.original || asset, title, true);
    if (action === "download") return original(row.original || asset, title);
    if (action === "details" && row.messageId)
      return actions.run("generation-details", button, row.messageId).catch((error) => toast(error.message));
    if (action !== "place" || pending.has(asset)) return;
    const pageId = doc.pageId;
    pending.add(asset);
    button.disabled = true;
    try {
      const node = await assetNode(asset, title, prompt);
      if (!active()) return;
      if (canvas.busy()) return toast("请先完成当前画布操作，再插入文件。");
      canvas.addToPage([node], pageId);
      toast(pageId === doc.pageId ? "已插入当前画布。" : "已插入原页面。");
    } catch (err) {
      if (active()) toast(err.message || "文件读取失败，请重试。");
    } finally {
      pending.delete(asset);
      if (!signal.aborted) render();
    }
  };
  return refresh;
}

export function mountOverview(state) {
  const { doc } = state;
  const stage = $("#stage"),
    layers = $("#layer-panel"),
    comments = $("#page-comments"),
    dock = $("#dock");
  let current,
    disposed = false;
  const isOpen = (kind) => !!current && (!kind || current.panel.id === kind);
  function close(restoreFocus = false) {
    if (!current) return;
    const { controller, panel, opener } = current;
    current = null;
    controller.abort();
    panel.remove();
    if (restoreFocus) {
      const target =
        opener?.isConnected && opener.getClientRects().length && opener !== document.body
          ? opener
          : $("#zoom");
      target?.focus({ preventScroll: true });
    }
  }
  function toggle(kind) {
    if (disposed || state.doc !== doc || !Object.hasOwn(labels, kind)) return;
    if (isOpen(kind)) return close(true);
    const opener = document.activeElement;
    const keyboard = opener?.matches(":focus-visible");
    close();
    if (layers) layers.hidden = true;
    if (comments && !comments.hidden && stage.clientWidth < 620)
      $('[data-page-action="close-list"]', comments)?.click();
    const map = kind === "minimap";
    const panel = document.createElement("aside");
    panel.id = kind;
    panel.className = "art-overview";
    panel.setAttribute("aria-label", labels[kind]);
    panel.innerHTML =
      `<header><strong>${labels[kind]}</strong><small></small><span class="spacer"></span>
      ${map ? action("fit", "Maximize", "适应画布") : ""}
      ${action("close", "X", "关闭" + labels[kind])}
    </header>` +
      (map
        ? `<div class="overview-map" role="group" tabindex="0"
      aria-label="小地图，点击或拖动定位，方向键平移，Home 键适应画布" title="点击或拖动定位，方向键平移">
      <canvas aria-hidden="true"></canvas><div class="map-window" aria-hidden="true"></div>
      <div class="overview-empty" role="status" hidden></div></div>`
        : fileControls());
    stage.append(panel);
    const controller = new AbortController();
    const { signal } = controller;
    const active = () => !signal.aborted && panel.isConnected && state.doc === doc;
    let dirty = true,
      frame;
    function schedule(changed = true) {
      if (!active()) return;
      dirty ||= changed;
      if (!frame) frame = requestAnimationFrame(update);
    }
    const render = map ? mountMap(panel, state, signal, schedule) : mountFiles(panel, state, signal, active);
    function update() {
      frame = null;
      if (!active()) return;
      if ((layers && !layers.hidden) || (comments && !comments.hidden && stage.clientWidth < 620))
        return close();
      let bottom = stage.clientWidth <= 745 ? 98 : 58;
      if (dock && !dock.hidden && dock.getBoundingClientRect().right + 8 > panel.getBoundingClientRect().left)
        bottom = Math.max(
          bottom,
          Math.min(stage.clientHeight - 208, stage.clientHeight - dock.offsetTop + 10),
        );
      panel.style.setProperty("--overview-bottom", bottom + "px");
      if (dirty || map) render(dirty);
      dirty = false;
    }
    current = { controller, panel, opener, schedule };
    $('[data-overview-action="close"]', panel).onclick = () => close(true);
    panel.onkeydown = (event) => {
      if (event.isComposing) return;
      event.stopPropagation();
      if (event.key === "Escape" && !(event.target.type === "search" && event.target.value)) {
        event.preventDefault();
        close(true);
      }
    };
    const resize = new ResizeObserver(() => schedule(map));
    resize.observe(stage);
    if (dock) resize.observe(dock);
    const visibility = new MutationObserver(() => schedule(false));
    for (const node of [layers, comments, dock])
      if (node) visibility.observe(node, { attributeFilter: ["hidden"] });
    signal.addEventListener("abort", () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      visibility.disconnect();
    });
    update();
    if (keyboard && active()) {
      const target =
        $('.overview-map[tabindex="0"],select', panel) ?? $('[data-overview-action="close"]', panel);
      target.focus({ preventScroll: true });
    }
  }
  return {
    toggle,
    isOpen,
    refresh: () => current?.schedule(),
    dispose() {
      disposed = true;
      close();
    },
  };
}
