import { searchText, ui, uiLocale } from "./i18n.js";
import { writeId } from "./binary.js";
import { downloadBlob } from "./editor.js";
import { action, circle, el } from "./phone.js";
import { glyph } from "./icons.js";
import { readDeck } from "./phone-deck.js";

const $ = (id) => document.getElementById(id);
const stem = (name) => name.replace(/\.[^.]+$/, "");
const formats = [
  "blank",
  "title",
  "obj",
  "secHead",
  "twoObj",
  "twoTxTwoObj",
  "titleOnly",
  "objTx",
  "picTx",
];
const Chinese = [
  ui("空白"),
  ui("标题幻灯片"),
  ui("标题和内容"),
  ui("节标题"),
  ui("两栏内容"),
  ui("比较"),
  ui("仅标题"),
  ui("内容与标题"),
  ui("图片与标题"),
];
const types = {
  text: ui("文本框"),
  picture: ui("图片"),
  shapes: ui("形状"),
  table: ui("表格"),
  chart: ui("图表"),
  link: ui("链接"),
};
const effects = {
  entr: [ui("进入"), ui("无"), ui("淡入"), ui("浮入"), ui("飞入")],
  emph: [ui("强调"), ui("无"), ui("旋转"), ui("右转"), ui("左转")],
  exit: [ui("退出"), ui("无"), ui("淡出"), ui("浮出"), ui("飞出")],
  transition: [ui("切换"), ui("无"), ui("淡化"), ui("推进"), ui("擦除")],
};
function textField(title, value = "", type = "text") {
  const label = el("label", "ppt-field", title);
  const input = el(type === "long" ? "textarea" : "input");
  if (type === "long") input.rows = 4;
  else input.type = type;
  input.value = value;
  label.append(input);
  return { label, input };
}
function choice(title, options, value) {
  const label = el("label", "ppt-field", title);
  const input = el("select");
  for (const [key, caption] of Object.entries(options)) input.append(new Option(caption, key));
  input.value = value;
  label.append(input);
  return { label, input };
}
function row(icon, label, run, detail) {
  const item = action(icon, label, run, "ppt-menu-item", true);
  if (detail) item.append(el("small", "", detail));
  item.append(glyph("next"));
  return item;
}
function group(...items) {
  const block = el("div", "ppt-group");
  block.append(...items);
  return block;
}
function checkNumber(input, min, max) {
  const value = input.valueAsNumber;
  if (!Number.isFinite(value) || value < min || value > max)
    throw Error(ui("请输入 {0} 到 {1} 之间的数值。", min, max));
  return value;
}

// Phone chrome wraps the light editor, which owns the text queue, recovery and page gestures.
export function phoneEditor({
  root,
  main,
  page,
  pages,
  fields,
  bar,
  prev,
  next,
  number,
  show,
  add,
  full,
  select,
  name,
  signal,
  url,
  request,
  state,
  journal,
  notice,
  read,
  flush,
  reload,
}) {
  const chrome = document.querySelector(".editor-bar");
  const position = el("span", "ppt-position");
  position.setAttribute("role", "status");
  const toolbar = el("div", "ppt-toolbar");
  toolbar.setAttribute("role", "toolbar");
  toolbar.setAttribute("aria-label", ui("幻灯片工具"));
  const notes = el("div", "ppt-notes");
  const underlay = el("div", "ppt-fallback");
  const selection = el("div", "ppt-selection");
  selection.append(el("i"), el("i"));
  const dialog = el("dialog", "ppt-sheet");
  const error = el("p", "ppt-error");
  error.setAttribute("role", "alert");
  const undo = circle("undo", ui("撤销"), () => step(-1));
  const redo = circle("redo", ui("重做"), () => step(1));
  const recent = [],
    future = [];
  let snapshot,
    cached,
    loading,
    active,
    locked = false,
    textPanel = false,
    savedBytes;
  const visibleThumbs = new Set();
  const pageObserver = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const button = entry.target;
        if (!entry.isIntersecting) {
          visibleThumbs.delete(button);
          button.lastElementChild.replaceChildren();
          continue;
        }
        visibleThumbs.add(button);
        thumbnail(button);
      }
    },
    { root: pages, rootMargin: "125%" },
  );
  const more = circle("more", ui("更多操作"), openMenu);
  const activeView = () => cached?.view(read().selected);
  const currentObject = () => activeView()?.objects.find((object) => object.id === active);
  const title = stem(name);
  $("doc-name").textContent = title;
  chrome.append(position, more);
  main.append(notes);
  root.append(toolbar);
  page.prepend(underlay);
  page.append(selection);
  document.body.append(dialog);
  root.dataset.ppt = "";
  const search = action("search", ui("查找"), find);
  bar.prepend(undo, redo, search, action("text", ui("本页文字"), () => editText()));
  show.classList.add("ppt-play");
  full.classList.add("ppt-advanced");
  prev.classList.add("ppt-prev");
  next.classList.add("ppt-next");
  number.classList.add("ppt-counter");
  function showing(value) {
    show.setAttribute("aria-label", value ? ui("结束放映") : ui("播放"));
    if (!value) show.replaceChildren(glyph("play"), el("span", "", ui("播放")));
  }
  showing(false);
  for (const [icon, name, caption, run] of [
    ["plus", ui("新建幻灯片"), ui("新页"), () => layout(true)],
    ["layout", ui("更改版式"), ui("版式"), () => layout(false)],
    ["paint", ui("文字格式"), ui("格式"), format],
    ["shapes", ui("插入"), ui("插入"), insert],
    ["effects", ui("动画与切换"), ui("动画"), animation],
    ["export", ui("保存与导出"), ui("导出"), exportSheet],
  ]) {
    const item = action(icon, name, run);
    item.append(el("span", "", caption));
    toolbar.append(item);
  }
  // Keep the actual controls so a nested chooser can return to unsaved settings.
  const panels = [];
  function close() {
    if (locked) return;
    panels.length = 0;
    if (textPanel) {
      main.append(fields);
      textPanel = false;
    }
    if (dialog.open) dialog.close();
  }
  function back() {
    if (locked) return;
    const previous = panels.pop();
    if (!previous) return close();
    if (textPanel) {
      main.append(fields);
      textPanel = false;
    }
    error.textContent = "";
    previous.node.querySelector(".ppt-sheet-body").before(error);
    dialog.replaceChildren(previous.node);
    dialog.dataset.panel = previous.kind;
    dialog.setAttribute("aria-label", previous.title);
    dialog.scrollTop = previous.scroll;
    previous.trigger?.focus({ preventScroll: true });
  }
  dialog.addEventListener("cancel", (e) => {
    e.preventDefault();
    back();
  });
  dialog.onclick = (e) => {
    if (e.target === dialog) close();
  };
  signal.addEventListener(
    "abort",
    () => {
      dialog.remove();
      more.remove();
      position.remove();
      observer.disconnect();
      pageObserver.disconnect();
    },
    { once: true },
  );
  const observer = new MutationObserver(() => {
    const status = $("state").textContent;
    position.textContent = /已保存|轻量编辑|已打开|正在打开/.test(status)
      ? read().selected + 1 + " / " + read().slides.length
      : status;
  });
  observer.observe($("state"), { childList: true, subtree: true });
  // Group typing into a single undo step until the text queue commits its revision.
  fields.addEventListener(
    "input",
    () => {
      if (!savedBytes || read().revision !== snapshot) return;
      remember(recent, { bytes: savedBytes, index: read().selected });
      savedBytes = null;
      future.length = 0;
      undo.disabled = false;
      redo.disabled = true;
    },
    { signal },
  );
  function sheet(title, kind, confirm) {
    if (dialog.open) panels.push({
      node: dialog.firstElementChild,
      kind: dialog.dataset.panel,
      title: dialog.getAttribute("aria-label"),
      scroll: dialog.scrollTop,
      trigger: dialog.contains(document.activeElement) ? document.activeElement : null,
    });
    if (textPanel) {
      main.append(fields);
      textPanel = false;
    }
    const section = el("section", "ppt-sheet-content");
    const head = el("header", "ppt-row");
    const content = el("div", "ppt-sheet-body");
    const cancel = panels.length ? circle("back", ui("返回上一级"), back) : circle("close", ui("关闭"), close);
    head.append(
      cancel,
      el("strong", "", title),
      el("span", "ppt-space"),
    );
    error.textContent = "";
    section.append(head, error, content);
    if (confirm) {
      const actions = el("footer", "ppt-sheet-actions");
      actions.append(
        action(null, ui("取消"), back),
        action(null, ui("完成"), () => task(confirm)),
      );
      section.append(actions);
    }
    dialog.replaceChildren(section);
    dialog.dataset.panel = kind;
    dialog.setAttribute("aria-label", title);
    if (!dialog.open) dialog.showModal();
    else cancel.focus({ preventScroll: true });
    dialog.scrollTop = 0;
    return content;
  }
  async function task(run) {
    if (locked) return;
    locked = true;
    dialog.setAttribute("aria-busy", "true");
    error.textContent = "";
    try {
      await run();
      if (!signal.aborted) {
        locked = false;
        close();
      }
    } catch (issue) {
      if (signal.aborted) return;
      if (dialog.open) error.textContent = issue.message;
      else notice(issue.message);
    } finally {
      locked = false;
      dialog.removeAttribute("aria-busy");
    }
  }
  // Do not edit a stale download if another tab committed while the phone was reading it.
  async function source(revision, limit = true) {
    const response = await request(url, { signal });
    if (response.headers.get("ETag")?.replaceAll('"', "") !== revision) {
      await response.body?.cancel();
      throw Error(ui("文稿已在其他窗口更新，请重新打开。"));
    }
    if (limit && Number(response.headers.get("Content-Length")) > 24 * 1024 * 1024) {
      await response.body?.cancel();
      throw Error(ui("大文稿请在完整画布中调整对象。"));
    }
    return new Uint8Array(await response.arrayBuffer());
  }
  function refresh() {
    const { revision } = read();
    if (snapshot === revision) return loading;
    snapshot = revision;
    savedBytes = null;
    loading = source(revision)
      .then((bytes) => {
        if (signal.aborted || revision !== read().revision) return;
        cached = readDeck(bytes);
        savedBytes = bytes;
        paint();
      })
      .catch(() => {
        if (revision !== read().revision || signal.aborted) return;
        cached = null;
        paint();
      });
    return loading;
  }
  function mark() {
    const target = currentObject();
    selection.hidden = !target;
    if (target) Object.assign(selection.style, target.rect);
  }
  function paint() {
    const { selected, slides } = read();
    const view = activeView();
    underlay.replaceChildren();
    if (view) {
      underlay.append(view.art());
      page.dataset.fallback = "";
    } else delete page.dataset.fallback;
    mark();
    const caption = action(
      "next",
      ui("演讲者备注"),
      () => {
        if (!activeView()) return notice(ui("请等文稿加载完成，或在完整画布中编辑备注。"));
        const value = textField(ui("演讲者备注"), activeView().notes, "long");
        const contents = sheet(ui("演讲者备注"), "text", () =>
          apply({ kind: "notes", text: value.input.value }),
        );
        contents.append(value.label);
        value.input.focus();
      },
      "ppt-note",
      true,
    );
    caption.append(el("p", "", view?.notes || ui("轻点添加备注")));
    notes.replaceChildren(caption);
    undo.disabled = !recent.length;
    redo.disabled = !future.length;
    for (const button of visibleThumbs) thumbnail(button);
  }
  function thumbnail(button) {
    if (!button.isConnected) return;
    const i = Number(button.dataset.index);
    const thumb = button.lastElementChild;
    const title = read().slides[i]?.title || ui("无标题");
    try {
      const art = cached?.view(i);
      thumb.replaceChildren(art ? art.art() : el("span", "", title));
    } catch {
      thumb.replaceChildren(el("span", "", title));
    }
  }
  function selectionChanged() {
    const { selected, slides, revision } = read();
    if (pages.firstElementChild?.dataset.index === undefined) {
      visibleThumbs.clear();
      pageObserver.disconnect();
      Array.from(pages.children).forEach((button, i) => {
        button.dataset.index = String(i);
        pageObserver.observe(button);
      });
    }
    position.textContent = selected + 1 + " / " + slides.length;
    active = null;
    if (snapshot !== revision) cached = null;
    paint();
    void refresh();
  }
  function pick(e) {
    if (!activeView()) return;
    const rect = underlay.firstElementChild.getBoundingClientRect();
    const x = (100 * (e.clientX - rect.x)) / rect.width,
      y = (100 * (e.clientY - rect.y)) / rect.height;
    const object = activeView().objects.findLast(
      ({ rect }) =>
        x >= parseFloat(rect.left) &&
        x <= parseFloat(rect.left) + parseFloat(rect.width) &&
        y >= parseFloat(rect.top) &&
        y <= parseFloat(rect.top) + parseFloat(rect.height),
    );
    if (object && object.id === active && object.field >= 0) editText(object.field);
    active = object?.id;
    mark();
  }
  page.addEventListener("click", (e) => {
    if (
      (e.pointerType === "mouse" || e.pointerType === "pen") &&
      !root.classList.contains("light-show") &&
      !e.target.closest("button")
    )
      pick(e);
  });
  function remember(list, item) {
    list.push(item);
    while (
      list.length > 12 ||
      list.reduce((sum, item) => sum + item.bytes.length, 0) > 24 * 1024 * 1024
    )
      list.shift();
  }
  async function change(transform, undoDirection = 0) {
    const revision = await flush();
    const before = await source(revision);
    const current = read().selected;
    const result = transform(before, current);
    const bytes = result.bytes;
    const operation = writeId();
    state(ui("正在保存…"));
    await journal.write({ mode: "full", name }, bytes);
    try {
      const persist = () =>
        request(url, {
          method: "PUT",
          signal,
          headers: { "If-Match": '"' + revision + '"', "Idempotency-Key": operation },
          body: bytes,
        });
      // Retry a lost acknowledgement with the same operation to avoid duplicate revisions.
      const response = await persist().catch((issue) => {
        if (issue.status !== 0 || signal.aborted) throw issue;
        return persist();
      });
      const record = await response.json();
      await journal.clear();
      if (undoDirection < 0) recent.pop();
      else if (undoDirection > 0) future.pop();
      else future.length = 0;
      remember(undoDirection < 0 ? future : recent, { bytes: before, index: current });
      await reload(result.index, record.revision);
      state(ui("已保存"));
    } catch (issue) {
      state(ui("未保存，请重试"));
      throw issue;
    }
  }
  function apply(op) {
    return change((before, index) => ({
      bytes: readDeck(before).modify(index, op),
      index: index + (op.kind === "slide" ? 1 : 0),
    }));
  }
  function step(direction) {
    const entry = (direction < 0 ? recent : future).at(-1);
    if (!entry) return;
    sheet(direction < 0 ? ui("撤销") : ui("重做"), "small", () => change(() => entry, direction)).append(
      el("p", "", direction < 0 ? ui("将恢复到上一步的文稿版本。") : ui("将恢复到下一步的文稿版本。")),
    );
  }
  function openMenu() {
    const body = sheet(ui("更多操作"), "small");
    body.append(
      group(
        row("text", ui("编辑本页文字"), () => editText()),
        row("save", ui("保存"), () =>
          task(async () => {
            await flush();
            notice(ui("已保存"));
          }),
        ),
        row("export", ui("保存与导出"), exportSheet),
        row("slides", ui("完整画布"), () => {
          close();
          full.click();
        }),
      ),
    );
  }
  function editText(index, append = false) {
    const body = sheet(ui("本页文字"), "text", () => flush());
    textPanel = true;
    body.append(fields);
    if (append) add.click();
    else fields.querySelectorAll("textarea")[index ?? 0]?.focus();
  }
  function find() {
    const body = sheet(ui("查找"), "text");
    const query = textField(ui("查找文字"), "", "search");
    const results = group();
    body.append(query.label, results);
    query.input.enterKeyHint = "search";
    query.input.onkeydown = (event) => {
      if (!event.isComposing && event.key === "Enter") query.input.blur();
    };
    query.input.oninput = () => {
      const term = searchText(query.input.value.trim());
      results.replaceChildren();
      read().slides.forEach((slide, i) => {
        if (![slide.title, ...slide.fields].some((f) => searchText(f).includes(term))) return;
        results.append(
          row(
            "search",
            slide.title || ui("无标题幻灯片"),
            () => {
              close();
              select(i);
            },
            String(i + 1),
          ),
        );
      });
      if (!results.children.length) results.append(el("p", "empty", ui("没有匹配的文字")));
    };
    query.input.oninput();
    query.input.focus();
  }
  function format() {
    const target = currentObject() || activeView()?.objects.find((item) => item.field >= 0);
    if (!target) return editText();
    active = target.id;
    mark();
    const run = target.shape.getElementsByTagNameNS("*", "rPr")[0];
    const size = textField(ui("字号"), Number(run?.getAttribute("sz")) / 100 || 24, "number");
    const bold = choice(
      ui("字重"),
      { normal: ui("常规"), heavy: ui("粗体") },
      run?.getAttribute("b") === "1" ? "heavy" : "normal",
    );
    const color = textField(
      ui("颜色"),
      "#" + (run?.getElementsByTagNameNS("*", "srgbClr")[0]?.getAttribute("val") || "121214"),
      "color",
    );
    const body = sheet(ui("文字格式"), "small", () =>
      apply({
        kind: "format",
        id: active,
        size: checkNumber(size.input, 1, 400),
        bold: bold.input.value === "heavy",
        color: color.input.value.slice(1),
      }),
    );
    body.append(
      group(size.label, bold.label, color.label),
      group(row("text", ui("编辑文字"), () => editText(target.field))),
    );
  }
  function layout(insert) {
    const layouts = cached?.layouts || [];
    if (!layouts.length) return notice(ui("没有可用版式，请在完整画布中编辑。"));
    let path = activeView()?.layout || layouts[0].path;
    const body = sheet(insert ? ui("新建幻灯片") : ui("幻灯片版式"), insert ? "slide" : "layout", () =>
      apply({ kind: insert ? "slide" : "layout", path }),
    );
    const cards = el("div", "ppt-layouts");
    const ordered = layouts
      .slice()
      .sort(
        (a, b) =>
          (formats.indexOf(a.type) < 0 ? 100 : formats.indexOf(a.type)) -
          (formats.indexOf(b.type) < 0 ? 100 : formats.indexOf(b.type)),
      );
    for (const model of ordered) {
      const index = formats.indexOf(model.type);
      const card = action(null, index < 0 ? model.name || ui("其他版式") : Chinese[index], () => {
        path = model.path;
        for (const item of cards.children) item.setAttribute("aria-pressed", String(item === card));
      });
      card.setAttribute("aria-pressed", String(path === model.path));
      const thumb = el("span", "ppt-layout");
      thumb.dataset.type = model.type;
      thumb.append(el("b"), el("i"), el("i"), el("i"));
      if (model.type === "picTx") thumb.append(glyph("picture"));
      card.prepend(thumb);
      cards.append(card);
    }
    body.append(cards);
  }

  function insert() {
    const body = sheet(ui("插入"), "insert");
    const grid = el("div", "ppt-inserts");
    for (const [icon, label] of Object.entries(types))
      grid.append(action(icon, label, () => insertObject(icon), "", true));
    body.append(
      grid,
      group(
        row("library", ui("新建幻灯片"), () => layout(true)),
        row("layout", ui("更改版式"), () => layout(false)),
      ),
    );
  }
  function insertObject(kind) {
    if (kind === "text") return editText(null, true);
    let options;
    const body = sheet(types[kind], "small", async () => apply({ kind, ...(await options()) }));
    if (kind === "link") {
      const address = textField(ui("链接"), "https://", "url");
      const label = textField(ui("显示文字"));
      body.append(group(address.label, label.label));
      options = () => ({ url: address.input.value, label: label.input.value });
    } else if (kind === "picture") {
      const input = el("input");
      input.type = "file";
      input.accept = "image/jpeg,image/png";
      const label = el("label", "ppt-field", ui("选择图片"));
      label.append(input);
      body.append(label);
      options = async () => {
        const file = input.files[0];
        if (!file || file.size > 8 * 1024 * 1024)
          throw Error(ui("请选择不超过 8 MB 的 PNG 或 JPEG 图片。"));
        if (!["image/jpeg", "image/png"].includes(file.type))
          throw Error(ui("请选择 PNG 或 JPEG 图片。"));
        const bitmap = await createImageBitmap(file);
        const ratio = bitmap.width / bitmap.height;
        bitmap.close();
        return { data: new Uint8Array(await file.arrayBuffer()), ratio };
      };
      input.click();
    } else if (kind === "shapes") {
      const shape = choice(
        ui("形状"),
        { rect: ui("矩形"), roundRect: ui("圆角矩形"), ellipse: ui("椭圆") },
        "roundRect",
      );
      const fill = textField(ui("填充颜色"), "#f05b23", "color");
      body.append(group(shape.label, fill.label));
      options = () => ({ shape: shape.input.value, fill: fill.input.value.slice(1) });
    } else {
      const table = kind === "table";
      const cells = textField(table ? ui("表格数据") : ui("图表数据"), "", "long");
      cells.input.placeholder = table ? ui("项目，状态\n设计，已完成") : ui("一季度，10\n二季度，15");
      body.append(
        cells.label,
        el(
          "p",
          "ppt-hint",
          table
            ? ui("每行代表一行表格，用逗号或制表符分隔单元格。")
            : ui("每行填写类别和数值，用逗号或制表符分隔。"),
        ),
      );
      options = () => {
        const rows = cells.input.value
          .trim()
          .split(/\r?\n/)
          .map((line) => line.split(/[,，\t]/).map((cell) => cell.trim()));
        if (
          !cells.input.value.trim() ||
          rows.length > 100 ||
          rows[0].length > 20 ||
          rows.some(
            (line) =>
              line.length !== rows[0].length ||
              (!table &&
                (line.length !== 2 || !line[0] || !line[1] || !Number.isFinite(Number(line[1])))),
          )
        )
          throw Error(ui("请检查每行的列数和内容。最多支持 100 行、20 列。"));
        return { rows };
      };
    }
  }
  function animation() {
    const view = activeView();
    if (!view) return notice(ui("请等文稿加载完成，或在完整画布中设置动画。"));
    const target = currentObject() || view.objects.find((item) => item.field >= 0);
    if (target) {
      active = target.id;
      mark();
    }
    let kind = target ? "entr" : "transition",
      effect = "fade";
    const start = choice(
      ui("开始方式"),
      { clickEffect: ui("单击时"), withEffect: ui("与上一动画同时"), afterEffect: ui("上一动画之后") },
      "clickEffect",
    );
    const duration = textField(ui("持续时间"), 0.5, "number");
    const delay = textField(ui("延迟"), 0, "number");
    for (const field of [duration, delay]) {
      field.input.step = "0.1";
      field.input.min = 0;
      field.input.max = 60;
      field.label.append(ui("秒"), glyph("next"));
    }
    const body = sheet(ui("动画与切换"), "animation", () =>
      apply({
        kind: "effects",
        id: active,
        group: kind,
        name: effect,
        start: start.input.value,
        duration: checkNumber(duration.input, 0.1, 60),
        delay: checkNumber(delay.input, 0, 60),
      }),
    );
    const frame = el("div", "ppt-effect-frame");
    const art = view.art();
    frame.append(art);
    const outline = selection.cloneNode(true);
    outline.className = "ppt-selection";
    frame.append(outline);
    const categories = el("div", "ppt-segments");
    const choices = el("div", "ppt-effects");
    function choose(key) {
      kind = key;
      const saved = view.settings(key, active);
      effect = saved?.effect || "fade";
      start.input.value = saved?.start || "clickEffect";
      duration.input.value = saved?.duration ?? 0.5;
      delay.input.value = saved?.delay ?? 0;
      paintChoices();
    }
    function paintChoices() {
      outline.hidden = kind === "transition" || !target;
      start.label.hidden = kind === "transition";
      delay.label.firstChild.textContent = kind === "transition" ? ui("自动换片") : ui("延迟");
      categories.replaceChildren(
        ...Object.entries(effects).map(([key, labels]) => {
          const item = action(null, labels[0], () => choose(key));
          item.setAttribute("aria-pressed", String(kind === key));
          item.disabled = !target && key !== "transition";
          return item;
        }),
      );
      choices.replaceChildren(
        ...["none", "fade", "rise", "fly"].map((key, i) => {
          const item = action(
            key,
            effects[kind][i + 1],
            () => {
              effect = key;
              paintChoices();
            },
            "",
            true,
          );
          item.setAttribute("aria-pressed", String(effect === key));
          return item;
        }),
      );
    }
    const preview = action(
      "play",
      ui("播放预览"),
      () => {
        if (effect === "none") return;
        const item = kind === "transition" ? art : art.children[view.objects.indexOf(target)];
        const stop =
          effect === "fade"
            ? { opacity: 0 }
            : {
                transform: "translate(" + (effect === "fly" ? "-110%" : "0") + ",100%)",
                opacity: 0,
              };
        const frames =
          kind === "emph"
            ? [
                { rotate: "0deg" },
                { rotate: (effect === "fade" ? 360 : effect === "rise" ? 90 : -90) + "deg" },
              ]
            : kind === "exit"
              ? [{}, stop]
              : [stop, {}];
        item?.animate(frames, {
          duration: Math.max(100, Math.min(60000, duration.input.valueAsNumber * 1000 || 500)),
          delay: Math.min(60000, Math.max(0, delay.input.valueAsNumber * 1000 || 0)),
          easing: "ease-out",
        });
      },
      "ppt-preview",
      true,
    );
    body.append(
      frame,
      categories,
      choices,
      group(start.label, duration.label, delay.label),
      preview,
    );
    choose(kind);
  }
  async function exportPdf(print = false) {
    const revision = await flush();
    const bytes = await source(revision, false);
    const query = new URLSearchParams({ format: "pdf", name: title + ".pptx" });
    const blob = await (
      await request("api/export?" + query, { method: "POST", body: bytes, signal })
    ).blob();
    if (!print) return downloadBlob(title + ".pdf", blob);
    if (typeof window.__pacPrintDocument === "function") {
      // Older servers return the converted PDF as application/octet-stream.
      const pdf = blob.slice(0, blob.size, "application/pdf");
      return window.__pacPrintDocument(pdf, title + ".pdf", "print");
    }
    const frame = el("iframe");
    frame.title = ui("打印预览");
    frame.style.position = "fixed";
    frame.style.top = "-200vh";
    frame.src = URL.createObjectURL(blob);
    const cleanup = () => {
      frame.remove();
      URL.revokeObjectURL(frame.src);
    };
    frame.onload = () => {
      try {
        frame.contentWindow.print();
      } catch {
        downloadBlob(title + ".pdf", blob);
      }
      setTimeout(cleanup, 60000);
    };
    document.body.append(frame);
  }
  function exportSheet() {
    const body = sheet(ui("保存与导出"), "export");
    const info = el("div", "ppt-doc");
    const icon = el("img");
    icon.src = new URL("./slides.webp", import.meta.url).href;
    icon.alt = "";
    const summary = el("div", "", title);
    summary.append(el("small", "", ui("{0} 张幻灯片 · {1}", read().slides.length, name.split(".").at(-1).toUpperCase())));
    info.append(icon, summary);
    const ext = name.split(".").at(-1).toUpperCase();
    body.append(
      info,
      group(
        row(
          "library",
          ui("保存为 PowerPoint"),
          () =>
            task(async () => {
              await flush();
              $("download").click();
            }),
          ext,
        ),
        row("document", ui("导出 PDF"), () => task(() => exportPdf()), "PDF"),
        row("print", ui("打印"), () => task(() => exportPdf(true))),
      ),
      group(
        row("recent", ui("历史版本"), historySheet),
        row("copy", ui("另存为副本"), () =>
          task(async () => {
            const revision = await flush();
            const bytes = await source(revision, false);
            const record = await (
              await request("api/import?name=" + encodeURIComponent(name), {
                method: "POST",
                headers: { "Idempotency-Key": writeId() },
                body: bytes,
                signal,
              })
            ).json();
            notice(ui("已另存为 {0}", record.name));
          }),
        ),
      ),
    );
  }
  async function historySheet() {
    const body = sheet(ui("历史版本"), "small");
    const progress = el("p", "empty", ui("正在加载历史版本…"));
    progress.setAttribute("role", "status");
    body.append(progress);
    try {
      const rows = await (await request(url + "?history", { signal })).json();
      progress.remove();
      if (!rows.length) body.append(el("p", "empty", ui("首次保存更改后，原版文稿会出现在这里。")));
      else
        body.append(
          group(
            ...rows.map((record) =>
              row("download", new Date(record.saved).toLocaleString(uiLocale), () =>
                task(async () =>
                  downloadBlob(
                    name,
                    await (await request(url + "?version=" + record.id, { signal })).blob(),
                  ),
                ),
              ),
            ),
          ),
        );
    } catch (issue) {
      progress.remove();
      if (!signal.aborted && dialog.open && dialog.contains(body)) error.textContent = issue.message;
    }
  }
  return { select: selectionChanged, refresh, show: showing, pick };
}
