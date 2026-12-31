import { $, $$, button, clamp, dialog, download, esc, icon, onPanelClose } from "./common.js";
import { brandText, brandPixels, brandSuggestions } from "./brandBookData.js";
import { attachment, extractPdfText, loadPdf, maxFileSize } from "./pdfDocument.js";
import { toBlob } from "./render.js";
import { readTextLines } from "./textRecognition.js";

function contents(item, file) {
  const title = item.title === "未命名" && file ? file.name.replace(/\.pdf$/i, "").slice(0, 70) : item.title;
  return (
    '<section class="book-review"><div class="book-reader">' +
    '<div class="book-page"><div hidden><canvas></canvas><i hidden></i></div><p role="status">正在读取 PDF…</p></div>' +
    '<div class="book-nav"><button data-prev aria-label="上一页">' +
    icon("ChevronLeft", 16) +
    "</button>" +
    '<input name="page" type="number" min="1" value="1" aria-label="品牌手册页码"><span data-total></span>' +
    '<button data-next aria-label="下一页">' +
    icon("ChevronRight", 16) +
    "</button>" +
    "<button data-more hidden>继续解析</button><button data-scan hidden>识别本页文字</button></div>" +
    "<small data-progress></small></div>" +
    '<div class="book-fields"><label>套件名称<input name="title" maxlength="70" value="' +
    esc(title) +
    '" required></label>' +
    '<div><h3>品牌配色 <small data-count></small></h3><div class="book-swatches"></div></div>' +
    '<div><h3>字体</h3><div class="book-fonts"></div></div>' +
    '<label>追加到设计指南<textarea name="guide" rows="4" placeholder="检查提取的文字，可直接编辑或清空"></textarea></label>' +
    "<small data-info></small>" +
    (item.logo
      ? "<small>已保留套件中的品牌标志。</small>"
      : '<label class="book-check"><input type="checkbox" name="logo">将本页选区设为品牌标志</label><small>在左侧拖动框选标志，切换页面可重选。</small>') +
    (file
      ? '<label class="book-check"><input type="checkbox" name="keep" checked>在参考素材中保存 PDF 原件</label>'
      : "") +
    "<small>保留原有内容，勾选项会用于后续设计。请先核对文档中的要求。</small>" +
    '<p class="danger" role="alert"></p></div></section>'
  );
}

function regionPicker(wrapper, field) {
  const area = $("i", wrapper);
  let box, start, previous;
  const update = () => {
    if (!field) return;
    area.hidden = !field.checked;
    const [a, b, c, d] = box;
    Object.assign(area.style, {
      left: a * 100 + "%",
      top: b * 100 + "%",
      width: (c - a) * 100 + "%",
      height: (d - b) * 100 + "%",
    });
  };
  if (field) {
    field.onchange = update;
    const at = (e) => {
      const r = wrapper.getBoundingClientRect();
      return [clamp((e.clientX - r.left) / r.width, 0, 1), clamp((e.clientY - r.top) / r.height, 0, 1)];
    };
    wrapper.onpointerdown = (e) => {
      if (e.button || !e.isPrimary || field.disabled || !box) return;
      e.preventDefault();
      wrapper.setPointerCapture(e.pointerId);
      start = at(e);
      previous = box;
    };
    wrapper.onpointermove = (e) => {
      if (!start || !wrapper.hasPointerCapture(e.pointerId)) return;
      const [x, y] = at(e),
        [a, b] = start;
      field.checked = true;
      box = [Math.min(x, a), Math.min(y, b), Math.max(x, a), Math.max(y, b)];
      update();
    };
    wrapper.onlostpointercapture = () => {
      if (!start) return;
      if (box[2] - box[0] < 0.01 || box[3] - box[1] < 0.01) box = previous;
      start = null;
      update();
    };
  }
  return {
    set(value) {
      box = value;
      update();
    },
    get: () => box,
  };
}

export async function reviewBrandBook(source, item, commit) {
  const file = source instanceof File ? source : null;
  if (file?.size > maxFileSize) throw Error("PDF 文件不能超过 20 MB。");
  const modal = dialog(
    "解析品牌手册",
    contents(item, file),
    button(
      "book-original",
      file ? "Bookmark" : "Download",
      file ? "只保存原件" : "下载原件",
      "secondary",
      true,
    ) +
      '<span class="spacer"></span>' +
      button("book-cancel", "", "取消", "secondary", true) +
      button("book-apply", "Check", "应用到套件", "primary", true),
  );
  modal.dataset.panel = "brand-book";
  const panel = $(".book-review", modal),
    paper = $(".book-page>div", panel),
    stage = $("canvas", panel);
  const message = $("[role=status]", panel),
    error = $("[role=alert]", panel),
    progress = $("[data-progress]", panel);
  const next = $("[data-next]", panel),
    prev = $("[data-prev]", panel),
    number = $("[name=page]", panel);
  const more = $("[data-more]", panel),
    scan = $("[data-scan]", panel),
    guide = $("[name=guide]", panel),
    title = $("[name=title]", panel);
  const logo = $("[name=logo]", panel),
    keep = $("[name=keep]", panel),
    region = regionPicker(paper, logo);
  const apply = $("[data-act=book-apply]", modal),
    original = $("[data-act=book-original]", modal);
  const signaler = new AbortController(),
    { signal } = signaler;
  const active = () => modal.open && panel.isConnected && !signal.aborted;
  const done = new Promise((resolve) =>
    onPanelClose(modal, panel, () => {
      signaler.abort();
      render?.cancel();
      void task?.destroy().catch(() => {});
      stage.width = stage.height = 0;
      resolve();
    }),
  );
  const currentColors = new Set(item.palette.map((c) => c.toLowerCase()));
  const currentFonts = new Set(
    item.kit.sections
      .filter((g) => g.type === "font")
      .flatMap((g) => g.items.map((f) => f.name.toLowerCase())),
  );
  const room = Math.max(0, 3500 - item.prompt.length - (item.prompt ? 1 : 0));
  guide.maxLength = room;
  const pages = new Map(),
    selected = new Set(),
    fonts = new Set(),
    seen = new Set();
  let task,
    pdf,
    render,
    busy = false,
    saving = false,
    cursor = 1,
    through = 0,
    userGuide = false;
  const textStatus = () => {
    $("[data-info]", panel).textContent = room
      ? "还可追加 " + (room - guide.value.length) + " 字。超出上限的部分不会加入。"
      : "设计指南已满，保留原文。";
  };
  guide.oninput = () => {
    userGuide = true;
    textStatus();
  };
  const toggle = () => {
    for (const el of $$("input,textarea,button", panel)) el.disabled = busy || !pdf;
    guide.disabled = guide.disabled || !room;
    prev.disabled = prev.disabled || cursor <= 1;
    next.disabled = next.disabled || cursor >= pdf?.numPages;
    more.hidden = !pdf || through >= pdf.numPages;
    scan.hidden = !pdf || !pages.get(cursor) || !!pages.get(cursor).text;
    apply.disabled = busy || !pdf || !pages.size;
    original.disabled = busy;
    if (logo) logo.disabled = logo.disabled || paper.hidden;
  };
  const fail = (text) => {
    error.textContent = text;
    error.scrollIntoView({ block: "nearest" });
  };
  const setBusy = (value) => {
    busy = value;
    if (value) error.textContent = "";
    toggle();
  };
  const refresh = () => {
    const suggestions = brandSuggestions([...pages.entries()].sort(([a], [b]) => a - b).map(([, p]) => p));
    for (const color of suggestions.colors)
      if (!seen.has(color)) {
        if (
          (suggestions.declared.has(color) || !suggestions.declared.size) &&
          !currentColors.has(color) &&
          selected.size + currentColors.size < 6
        )
          selected.add(color);
        seen.add(color);
      }
    for (const family of suggestions.fonts)
      if (!seen.has(family)) {
        if (!currentFonts.has(family.toLowerCase())) fonts.add(family);
        seen.add(family);
      }
    const colors = [...new Set([...currentColors, ...suggestions.colors, ...selected])];
    const allFonts = [...new Set([...suggestions.fonts, ...fonts])];
    const show = () => {
      $("[data-count]", panel).textContent = selected.size + currentColors.size + " / 6";
      for (const el of $$("[data-color]", panel)) {
        const color = el.dataset.color;
        el.setAttribute("aria-pressed", currentColors.has(color) || selected.has(color) ? "true" : "false");
      }
      for (const el of $$("[data-family]", panel)) {
        const family = el.dataset.family;
        el.setAttribute(
          "aria-pressed",
          currentFonts.has(family.toLowerCase()) || fonts.has(family) ? "true" : "false",
        );
      }
    };
    $(".book-swatches", panel).innerHTML =
      colors
        .map((c) => {
          const origin = currentColors.has(c)
            ? "已在套件中"
            : suggestions.declared.has(c)
              ? "手册色值"
              : "页面取样";
          return (
            '<button data-color="' +
            c +
            '" aria-label="' +
            c +
            '" title="' +
            origin +
            " · " +
            c +
            '" style="--book-color:' +
            c +
            '">' +
            icon("Check", 13) +
            "</button>"
          );
        })
        .join("") || "<small>未找到配色</small>";
    $(".book-fonts", panel).innerHTML =
      allFonts
        .map((f) => '<button data-family="' + esc(f) + '">' + esc(f) + icon("Check", 13) + "</button>")
        .join("") || "<small>未找到标注的字体名称</small>";
    for (const el of $$("[data-color],[data-family]", panel))
      el.onclick = () => {
        const { color, family } = el.dataset;
        if ((color && currentColors.has(color)) || (family && currentFonts.has(family.toLowerCase())))
          return fail("套件中已有此项，移除请在套件中操作。");
        const values = color ? selected : fonts,
          key = color || family;
        if (values.has(key)) values.delete(key);
        else {
          if (color && selected.size + currentColors.size >= 6)
            return fail("最多保留 6 种配色，请先取消一项。");
          values.add(key);
        }
        error.textContent = "";
        show();
      };
    if (!userGuide) {
      const existing = new Set(item.prompt.split("\n").map((line) => line.trim()));
      guide.value = suggestions.guide
        .split("\n")
        .filter((line) => !existing.has(line))
        .join("\n")
        .slice(0, room);
    }
    textStatus();
    show();
  };

  async function readPage(id, canvas, edge, analyze) {
    const page = await pdf.getPage(id);
    try {
      signal.throwIfAborted();
      const size = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: edge / Math.max(size.width, size.height) });
      canvas.width = Math.max(1, Math.ceil(viewport.width));
      canvas.height = Math.max(1, Math.ceil(viewport.height));
      const ctx = canvas.getContext("2d", { willReadFrequently: analyze });
      render = page.render({ canvasContext: ctx, viewport, annotationMode: 0 });
      await render.promise;
      signal.throwIfAborted();
      if (!analyze) return;
      const content = brandText(await extractPdfText(page));
      const { width: w, height: h } = canvas;
      const { colors, box } = brandPixels(ctx.getImageData(0, 0, w, h).data, w, h);
      pages.set(id, { ...content, text: content.text.slice(0, 3500), sampled: colors, box });
    } finally {
      render = null;
      page.cleanup();
    }
  }
  async function display(id) {
    cursor = clamp(Math.round(Number(id)) || cursor, 1, pdf.numPages);
    number.value = cursor;
    paper.hidden = true;
    message.hidden = false;
    message.textContent = "正在显示第 " + cursor + " 页…";
    if (!pages.has(cursor)) await readPage(cursor, stage, 260, true);
    await readPage(cursor, stage, 1220, false);
    if (!active()) return;
    paper.hidden = false;
    message.hidden = true;
    if (logo) logo.checked = false;
    region.set(pages.get(cursor).box);
  }
  async function scanPages() {
    const limit = Math.min(pdf.numPages, through + 12);
    const buffer = document.createElement("canvas");
    const skipped = [];
    try {
      while (through < limit && active()) {
        const id = ++through;
        if (pages.has(id)) continue;
        progress.textContent = "正在解析第 " + id + " / " + pdf.numPages + " 页";
        try {
          await readPage(id, buffer, 260, true);
        } catch {
          skipped.push(id);
        }
      }
    } finally {
      buffer.width = buffer.height = 0;
    }
    if (!active()) return;
    progress.textContent =
      "已解析 " +
      pages.size +
      " / " +
      pdf.numPages +
      " 页" +
      (skipped.length ? "，未读取第 " + skipped.join("、") + " 页" : "");
  }
  async function work(fn) {
    if (!active() || busy) return;
    setBusy(true);
    try {
      await fn();
      if (active()) refresh();
    } catch (e) {
      if (active()) {
        if (paper.hidden) {
          message.hidden = false;
          message.textContent =
            e?.name === "PasswordException"
              ? "请先解锁 PDF。"
              : "无法显示此页，请确认文件完整或尝试其他页面。";
        } else fail(e.message);
      }
    } finally {
      if (active()) setBusy(false);
    }
  }
  async function applyChanges(originalOnly) {
    if (!active() || saving || busy) return;
    if (!originalOnly && !title.reportValidity()) return;
    saving = true;
    setBusy(true);
    const changes = {
      keep: file && (originalOnly || keep.checked),
      colors: originalOnly ? [] : [...selected],
      fonts: originalOnly ? [] : [...fonts],
      title: originalOnly ? item.title : title.value.trim(),
      guide: originalOnly ? "" : guide.value.trim(),
    };
    try {
      if (!changes.title) throw Error("请填写套件名称。");
      if (!originalOnly && logo?.checked && !paper.hidden) {
        const [a, b, c, d] = region.get();
        const output = document.createElement("canvas"),
          crop = document.createElement("canvas");
        try {
          await readPage(cursor, output, 2048, false);
          const { width: w, height: h } = output;
          crop.width = Math.max(1, Math.round((c - a) * w));
          crop.height = Math.max(1, Math.round((d - b) * h));
          crop
            .getContext("2d")
            .drawImage(output, a * w, b * h, (c - a) * w, (d - b) * h, 0, 0, crop.width, crop.height);
          changes.logo = await toBlob(crop);
        } finally {
          output.width = output.height = crop.width = crop.height = 0;
        }
      }
      if (!active()) return;
      if (
        !changes.keep &&
        !changes.logo &&
        !changes.colors.length &&
        !changes.fonts.length &&
        !changes.guide &&
        changes.title === item.title
      )
        throw Error("请选择要加入套件的内容。");
      await commit(changes, signal);
      if (active()) modal.close();
    } catch (e) {
      if (active()) {
        saving = false;
        setBusy(false);
        fail(e.message);
      }
    }
  }
  $("[data-act=book-cancel]", modal).onclick = () => modal.close();
  prev.onclick = () => work(() => display(cursor - 1));
  next.onclick = () => work(() => display(cursor + 1));
  number.onchange = () => work(() => display(number.value));
  number.onkeydown = (e) => {
    if (e.key === "Enter") number.blur();
  };
  more.onclick = () => work(scanPages);
  scan.onclick = () =>
    work(async () => {
      const previous = progress.textContent;
      try {
        const lines = await readTextLines(stage, "both", signal, (n) => {
          progress.textContent = "识别本页文字 · " + n + "%";
        });
        const text = lines
          .map((l) => l.value)
          .join("\n")
          .trim();
        if (!text) throw Error("没有识别到文字，可手动填写设计指南。");
        const page = pages.get(cursor);
        Object.assign(page, brandText(text));
        if (userGuide) guide.value = [guide.value, text].filter(Boolean).join("\n").slice(0, room);
      } finally {
        progress.textContent = previous;
      }
    });
  original.onclick = () =>
    file ? applyChanges(true) : download(attachment(source.asset), source.name + ".pdf");
  apply.onclick = () => applyChanges(false);
  void work(async () => {
    task = await loadPdf(file || source.asset, signal);
    pdf = await task.promise;
    signal.throwIfAborted();
    number.max = pdf.numPages;
    $("[data-total]", panel).textContent = "/ " + pdf.numPages;
    await scanPages();
    if (!active()) return;
    await display(pages.keys().next().value ?? 1);
  });
  return done;
}
