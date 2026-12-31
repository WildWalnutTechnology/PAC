import { $, button, dialog, esc, onPanelClose, toast, uid } from "./common.js";
import { ink } from "./deliverables.js";
import { createPage, MAX_PAGES } from "./pageData.js";
import { paragraphRows, textFont } from "./textLayout.js";
import { raster } from "./render.js";

const area = { x: 0, y: 0, w: 1280, h: 720 };
const serial = (n) => String(n).padStart(2, "0");
const paper = "#f7f6f0";
const black = "#202220";
let metrics;
function fitText(node, max) {
  const ctx = (metrics ??= document.createElement("canvas").getContext("2d"));
  for (let size = max; size >= 12; size -= 1) {
    node.fontSize = size;
    ctx.font = textFont(node);
    if (paragraphRows(ctx, node.text, node.w - 4).length * size * 1.26 <= node.h) break;
  }
  return node;
}

// Generate ordinary Art layers, shared by the presentation viewer, page
// editor and the editable PPTX exporter. No model-produced HTML or scripts.
export function deckSlide(deck, index) {
  const nodes = [];
  const page = deck.pages[index];
  const cover = index === 0;
  const end = !cover && index === deck.pages.length - 1 && page.points.length <= 2;
  const color = cover ? deck.accent : end ? black : paper;
  const foreground = cover || end ? ink(color) : black;
  const add = (kind, x, y, w, h, color, extra) => {
    const n = { id: uid(), kind, x, y, w, h, color, ...extra };
    nodes.push(n);
    return n;
  };
  const text = (s, x, y, w, h, size, bold = false, c = foreground) =>
    fitText(add("text", x, y, w, h, c, { text: s, bold }), size);
  add("frame", 0, 0, 1280, 720, color, { name: page.title });
  const accent = ink(deck.accent) === "#000000" ? deck.accent : paper;
  add("rect", 66, 55, 15, 15, cover ? foreground : deck.accent);
  text(page.label || deck.title, 97, 48, 960, 30, 19, true);
  text(serial(index + 1) + "    /    " + serial(deck.pages.length), 1114, 48, 120, 32, 18);
  add("rect", 66, 100, 1148, 1, foreground, { opacity: 0.34 });
  if (cover) {
    // Curves are independent solid ellipses so each can be recolored.
    const tint = foreground === "#000000" ? black : accent;
    for (let i = 0; i < 6; i++) {
      const radius = 211 - i * 27;
      const x = 987 - radius + i * 3,
        y = 369 - radius + i * 7;
      add("ellipse", x, y, radius * 2, radius * 2, tint);
      if (i < 5) add("ellipse", x + 6, y + 6, radius * 2 - 12, radius * 2 - 12, color);
    }
    text(page.title, 62, 166, 674, 278, 94, true);
    if (page.points.length) text(page.points.join("  ·  "), 68, 481, 636, 170, 31);
  } else if (end) {
    text(page.title, 62, 180, 1118, 240, 83, true);
    add("rect", 68, 472, 132, 6, deck.accent);
    page.points.forEach((p, i) => text(p, 68, 506 + i * 76, 1130, 72, 28));
  } else {
    text(page.title, 64, 137, 1138, 147, 59, true);
    const step = Math.floor(364 / Math.max(page.points.length, 1));
    page.points.forEach((line, i) => {
      const y = 302 + step * i;
      add("rect", 68, y, 1144, 1, black, { opacity: 0.22 });
      add("rect", 70, y + 16, 56, 40, deck.accent, { radius: 20 });
      text(serial(i + 1), 84, y + 23, 35, 27, 20, true, ink(deck.accent));
      text(line, 167, y + 12, 1030, step - 18, Math.min(43, step / 3.2));
    });
  }
  return { title: page.title, nodes, area, background: "auto" };
}
export function deckCard(m, deck) {
  const action = (act, glyph, name) =>
    button("deck-" + act, glyph, name, "secondary", true, 'data-id="' + m.id + '"');
  const first = deck.pages[0];
  return (
    '<section class="art-deck"><div class="deck-cover" style="background:' +
    deck.accent +
    ";color:" +
    ink(deck.accent) +
    '"><span>' +
    esc(first.label || deck.title) +
    "</span><strong>" +
    esc(first.title) +
    "</strong></div><strong>" +
    esc(deck.title) +
    "</strong><small>演示文稿 · " +
    deck.pages.length +
    ' 页</small><div class="artifact-bar">' +
    action("play", "Play", "放映") +
    action("insert", "Layers", m.job.deckPages?.length ? "查看画布" : "放入画布") +
    action("save", "Download", "可编辑 PPTX") +
    "</div></section>"
  );
}
function pagesFor(m, deck, state) {
  const doc = state.doc;
  const ids = m.job.deckPages ?? [];
  const inserted = doc.pages.filter((p) => ids.includes(p.id));
  if (!inserted.length) return deck.pages.map((_, i) => deckSlide(deck, i));
  return inserted.map((p) => {
    const current = p.id === doc.pageId ? doc : p;
    const nodes = current.nodes.filter((n) => !n.hidden);
    if (!nodes.length)
      nodes.push({
        id: uid(),
        kind: "rect",
        ...area,
        color: current.background === "auto" ? "#ffffff" : current.background,
      });
    return { title: p.title, nodes, area, background: current.background };
  });
}
export async function handleDeck(action, m, deck, state, showCanvas) {
  if (!deck || !m.job) throw Error("找不到这份演示文稿。");
  const { doc, pages, canvas, session } = state;
  if (action === "deck-insert") {
    if (state.sending || canvas.busy()) return toast("请先完成当前操作。");
    let target = doc.pages.find((p) => m.job.deckPages?.includes(p.id));
    if (!target) {
      if (doc.pages.length + deck.pages.length > MAX_PAGES)
        throw Error("当前画布没有足够的空余页，可直接导出 PPTX。");
      const slides = deck.pages.map((_, i) => deckSlide(deck, i));
      m.job.deckPages = slides.map(({ title, nodes }) => {
        const page = createPage(doc, uid);
        page.title = title;
        page.nodes = nodes;
        return page.id;
      });
      target = doc.pages.find((p) => p.id === m.job.deckPages[0]);
      pages.refresh();
      session.mark();
    }
    showCanvas();
    pages.activate(target.id);
    canvas.fit();
    return;
  }
  const slides = pagesFor(m, deck, state);
  if (action === "deck-save") {
    const { renderDesign } = await import("./exportDesign.js");
    return renderDesign({ slides, type: "pptx-text", scale: 1, title: deck.title }, () => state.doc === doc);
  }
  const modal = dialog(
    deck.title,
    '<div class="art-slides"><div class="deck-stage"></div><div class="deck-pager"><button data-dir="-1" aria-label="上一张">‹</button><output aria-live="polite"></output><button data-dir="1" aria-label="下一张">›</button></div></div>',
  );
  modal.dataset.panel = "art-deck";
  const player = $(".art-slides", modal);
  let index = 0,
    sequence = 0;
  const navigate = async (next) => {
    index = Math.max(0, Math.min(next, slides.length - 1));
    const token = ++sequence;
    const slide = slides[index];
    $("output", player).value = index + 1 + " / " + slides.length;
    $('[data-dir="-1"]', player).disabled = index === 0;
    $('[data-dir="1"]', player).disabled = index === slides.length - 1;
    try {
      const frame = await raster(slide.nodes, { area, background: slide.background });
      if (token === sequence && player.isConnected) $(".deck-stage", player).replaceChildren(frame);
    } catch (error) {
      if (token === sequence && player.isConnected) $(".deck-stage", player).textContent = error.message;
    }
  };
  player.onclick = (event) => {
    const dir = event.target.closest("[data-dir]")?.dataset.dir;
    if (dir) void navigate(index + Number(dir));
  };
  const key = (event) => {
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.stopPropagation();
      event.preventDefault();
      void navigate(index + (event.key === "ArrowLeft" ? -1 : 1));
    }
  };
  modal.addEventListener("keydown", key);
  onPanelClose(modal, player, () => {
    sequence++;
    modal.removeEventListener("keydown", key);
  });
  await navigate(0);
}
