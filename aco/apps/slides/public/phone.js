import { searchText, ui, uiLocale } from "./i18n.js";
import { isSlidesPhone } from "./phone-layout.js";
import { glyph } from "./icons.js";

// Keep the same device layout through rotations and software keyboard resizes.
export const phone = isSlidesPhone();
export function announcePhoneNavigation() {
  if (!phone) return;
  document.documentElement.dataset.phone = "";
  if (parent === window) {
    const viewport = window.visualViewport;
    const sync = () => {
      if (!viewport || viewport.scale !== 1) return;
      document.documentElement.style.setProperty("--ppt-top", viewport.offsetTop + "px");
      document.documentElement.style.setProperty("--ppt-height", viewport.height + "px");
    };
    sync();
    viewport?.addEventListener("resize", sync);
    viewport?.addEventListener("scroll", sync);
    return;
  }
  const notify = (active) =>
    parent.postMessage({ type: "pac.app.phoneNavigation", appId: "pac.slides", active }, "*");
  notify(true);
  addEventListener("pagehide", () => notify(false));
  addEventListener("pageshow", (e) => {
    if (e.persisted) notify(true);
  });
}

export function el(tag, cls = "", text) {
  const item = document.createElement(tag);
  if (cls) item.className = cls;
  if (text !== undefined) item.textContent = text;
  return item;
}
export function action(icon, label, run, cls = "", showLabel = false) {
  const button = el("button", cls);
  button.type = "button";
  button.setAttribute("aria-label", label);
  if (icon) button.append(glyph(icon));
  if (showLabel || !icon) button.append(el("span", "", label));
  button.onclick = run;
  return button;
}
export function circle(icon, label, run) {
  return action(icon, label, run, "ppt-circle");
}

function home() {
  if (parent !== window) parent.postMessage({ type: "pac.app.home", appId: "pac.slides" }, "*");
  else if (history.length > 1) history.back();
  else window.close();
}
function templateThumb(type, title) {
  const art = el("span", "ppt-template ppt-" + type);
  art.setAttribute("aria-hidden", "true");
  if (type === "blank") art.append(glyph("plus"));
  else {
    art.append(el("b", "", title));
    for (let i = 0; i < (type === "progress" ? 4 : 5); i++) {
      const part = el("i");
      part.style.setProperty("--i", i);
      art.append(part);
    }
  }
  return art;
}

const $ = (id) => document.getElementById(id);
export function phoneLibrary({ titles, open, menu, create, changeView, reportError, request }) {
  const host = el("section", "ppt-library");
  const top = el("header", "ppt-row");
  const heading = el("h1", "", "PAC PPT");
  const search = el("input", "ppt-search");
  search.type = "search";
  search.placeholder = ui("搜索文稿");
  search.setAttribute("aria-label", search.placeholder);
  search.enterKeyHint = "search";
  const searchBox = el("div", "ppt-search-box");
  const reset = action("close", ui("取消搜索"), () => {
    search.value = "";
    search.blur();
    search.oninput();
  });
  searchBox.append(glyph("search"), search, reset);
  const scroller = el("div", "ppt-scroll");
  const main = el("div", "ppt-results");
  const segments = el("div", "ppt-segments");
  segments.setAttribute("role", "group");
  segments.setAttribute("aria-label", ui("文稿导航"));
  const state = $("library-status");
  const list = $("rows");
  const loading = el("div", "ppt-loading");
  loading.setAttribute("role", "status");
  loading.setAttribute("aria-label", ui("正在加载文稿"));
  loading.append(el("span"), el("span"));
  let phase = "loading",
    tab = "recent",
    files = [],
    selected = "all",
    controller,
    previous = "recent";
  // Keep opened titles in memory only. Never write filenames to browser storage.
  const visits = new Map();
  new MutationObserver(() => {
    if (!$("library").hidden) return;
    controller?.abort();
    const name = new URL(location.href).searchParams.get("deck");
    if (name) visits.set(name, Date.now());
  }).observe($("library"), { attributes: true, attributeFilter: ["hidden"] });
  const labels = { recent: ui("最近"), all: ui("文稿库"), stars: uiLocale === "zh" ? ui("收藏") : ui("已收藏"), trash: ui("回收站") };
  const positions = new Map();
  let savedQuery = "";
  function select(next) {
    if (tab === next) return;
    positions.set(tab, scroller.scrollTop);
    if (next === "templates") {
      previous = tab;
      savedQuery = search.value;
    }
    const returning = tab === "templates" && next === previous;
    search.value = returning ? savedQuery : "";
    $("search").value = search.value;
    tab = next;
    const target = next === "recent" ? "all" : next;
    if (next === "templates") render();
    else if (target !== selected) changeView(target);
    else $("search").dispatchEvent(new Event("input"));
    scroller.scrollTop = positions.get(next) || 0;
  }
  function back() {
    if (search.value) reset.click();
    else if (tab === "templates") select(previous);
    else if (tab !== "recent") select("recent");
    else home();
  }
  const exit = action("back", ui("返回"), back);
  const createButton = action("plus", ui("新建文稿"), () => select("templates"), "ppt-create", true);
  createButton.lastElementChild.textContent = ui("新建");
  const upload = action("open", ui("打开文件"), () => $("upload").click());
  top.append(exit, heading, upload, createButton);
  for (const [key, label] of Object.entries(labels)) {
    const item = action(null, label, () => select(key));
    item.dataset.tab = key;
    segments.append(item);
  }
  function template(type) {
    const title = type === "blank" ? ui("空白演示文稿") : titles[type];
    const button = action(
      null,
      title,
      async () => {
        button.disabled = true;
        try {
          await create(type);
          select("recent");
        } catch (issue) {
          reportError(issue);
        } finally {
          button.disabled = false;
        }
      },
      "ppt-template-row",
    );
    const label = button.firstChild;
    button.prepend(templateThumb(type, title));
    label.append(el("small", "", type === "blank" ? "16 : 9" : ui("9 种版式")));
    if (type !== "blank") button.append(glyph("next"));
    return button;
  }
  async function cover(file, frame, count, signal) {
    if ($("library").hidden || !/\.(pptx|ppsx|potx)$/i.test(file.name)) return;
    try {
      const path = "api/file/" + encodeURIComponent(file.name);
      const { readDeck } = await import("./phone-deck.js");
      if (file.size <= 2 * 1024 * 1024) {
        const deck = readDeck(await (await request(path, { signal })).arrayBuffer());
        const slide = deck.view(0);
        count.textContent = " " + ui("· {0} 张幻灯片", deck.length);
        if (slide && !slide.complex) {
          frame.replaceChildren(slide.art());
          return;
        }
      }
      const { revision, slides } = await (await request(path + "?text", { signal })).json();
      count.textContent = " " + ui("· {0} 张幻灯片", slides.length);
      if (!slides.length) return;
      const img = el("img");
      const image = await (await request(path + "?page=1&v=" + revision, { signal })).blob();
      if (signal.aborted) return;
      img.src = URL.createObjectURL(image);
      signal.addEventListener("abort", () => URL.revokeObjectURL(img.src), { once: true });
      img.alt = "";
      frame.replaceChildren(img);
    } catch {
      // A legacy file, offline computer or unavailable renderer still has a working file action.
    }
  }
  function recent(file, index) {
    const card = el("article", "ppt-file");
    const label = file.name.replace(/\.[^.]+$/, "");
    const openFile = action(null, label, () => open(file.name));
    const frame = el("span", "ppt-thumb");
    frame.append(glyph("slides"));
    const info = el("span", "ppt-file-info");
    info.append(openFile.firstChild);
    openFile.append(frame, info);
    openFile.title = file.name;
    const meta = el("small");
    const time = new Date(visits.get(file.name) ?? file.modified);
    meta.textContent =
      (time.toDateString() === new Date().toDateString()
        ? ui("今天")
        : time.toLocaleDateString(uiLocale, { month: "short", day: "numeric" })) +
      " " +
      time.toLocaleTimeString(uiLocale, { hour: "2-digit", minute: "2-digit", hour12: false });
    const count = el("span");
    meta.append(count);
    if (file.starred) meta.prepend(glyph("star"));
    info.append(meta);
    card.append(openFile);
    card.append(action("more", ui("{0} 的更多操作", label), () => menu(file)));
    if (index < 5) void cover(file, frame, count, controller.signal);
    return card;
  }
  function render() {
    controller?.abort();
    controller = new AbortController();
    const templates = tab === "templates";
    const query = searchText(search.value.trim());
    const matches = (name) => searchText(name).includes(query);
    reset.hidden = !search.value;
    createButton.hidden = templates;
    heading.textContent = templates ? ui("新建文稿") : "PAC PPT";
    exit.setAttribute("aria-label", templates ? ui("关闭") : ui("返回"));
    search.placeholder = templates ? ui("搜索模板") : tab === "trash" ? ui("搜索回收站") : ui("搜索文稿");
    search.setAttribute("aria-label", search.placeholder);
    segments.hidden = templates;
    for (const item of segments.children)
      item.setAttribute("aria-pressed", String(item.dataset.tab === tab));
    main.replaceChildren();
    if (templates) {
      if (matches(ui("空白演示文稿"))) main.append(template("blank"));
      const kinds = ["proposal", "progress", "research"].filter((key) => matches(titles[key]));
      if (kinds.length) main.append(el("h2", "", ui("精选模板")), ...kinds.map(template));
      if (!main.children.length) main.append(el("p", "empty", ui("没有匹配的模板")));
      return;
    }
    if (phase === "loading") main.append(loading);
    if (phase !== "ready") return;
    if (tab !== "recent") {
      main.append(list);
      return;
    }
    const shown = files
      .filter((f) => matches(f.name))
      .sort((left, right) =>
        (visits.get(right.name) ?? right.modified) - (visits.get(left.name) ?? left.modified));
    if (!shown.length) {
      const empty = el("div", "empty");
      empty.setAttribute("role", "status");
      empty.append(glyph(query ? "search" : "slides"), el("span", "", query ? ui("没有匹配的文稿") : ui("还没有演示文稿")));
      if (!query) empty.append(action(null, ui("从模板新建"), () => select("templates")));
      main.append(empty);
      return;
    }
    const cards = el("section", "ppt-cards");
    cards.setAttribute("aria-label", query ? ui("搜索结果") : ui("最近文稿"));
    cards.append(...(query ? shown : shown.slice(0, 5)).map(recent));
    main.append(cards);
    if (!query && shown.length > 5) main.append(action(null, ui("查看全部"), () => select("all"), "ppt-all"));
  }
  search.oninput = () => {
    $("search").value = search.value;
    if (tab === "recent" || tab === "templates") render();
    else $("search").dispatchEvent(new Event("input"));
  };
  search.onkeydown = (event) => {
    if (event.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      reset.click();
    } else if (event.key === "Enter") search.blur();
  };
  scroller.append(searchBox, segments, state, main);
  host.append(top, scroller);
  $("library").append(host);
  return (rows, view, nextPhase) => {
    phase = nextPhase;
    files = rows;
    selected = view;
    render();
  };
}
