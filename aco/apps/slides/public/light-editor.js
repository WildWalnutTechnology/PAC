import { ui } from "./i18n.js";
import { writeId } from "./binary.js";
import { glyph } from "./icons.js";
import { phone } from "./phone.js";
// This editor reads and updates the original OOXML paragraphs. Slide artwork comes from xym.
const element = (tag, text, cls) => {
  const n = document.createElement(tag);
  if (text !== undefined) n.textContent = text;
  if (cls) n.className = cls;
  return n;
};
const control = (text, run, cls) => {
  const b = element("button", text, cls);
  b.type = "button";
  b.onclick = run;
  return b;
};
export async function lightEditor({
  read,
  previewWindow,
  surface,
  initialSlide = 0,
  name,
  request,
  signal,
  state,
  notice,
  onDirty,
  advanced,
  recoverCopy,
  journal,
}) {
  const url = "api/file/" + encodeURIComponent(name);
  if (signal.aborted) throw new DOMException("Aborted", "AbortError");
  let slides = read.slides,
    revision = read.revision,
    selected = 0,
    changed = new Map(),
    nextBox = 0,
    pending = null,
    timer,
    draftTimer,
    unacked,
    retries = 0,
    presenting = false,
    conflicted = false,
    mobile;
  const root = element("div", undefined, "light-editor");
  root.dataset.light = "true";
  const pages = element("nav", undefined, "light-pages");
  pages.setAttribute("aria-label", ui("幻灯片列表"));
  const main = element("div", undefined, "light-main");
  const bar = element("div", undefined, "light-tools"),
    number = element("strong");
  number.setAttribute("aria-live", "polite");
  const page = element("div", undefined, "light-page"),
    preview = element("img"),
    previewStatus = element("div", undefined, "preview-status");
  const fields = element("section", undefined, "light-fields");
  fields.setAttribute("aria-label", ui("本页文字"));
  function pageButton(label, step) {
    const button = control("", () => select(selected + step), "light-step");
    button.setAttribute("aria-label", label);
    button.append(glyph("back"), element("span", label));
    return button;
  }
  const prev = pageButton(ui("上一页"), -1),
    next = pageButton(ui("下一页"), 1);
  const show = control(ui("放映"), () => toggleShow(!presenting)),
    full = control(
      ui("完整画布"),
      () => void Promise.resolve(advanced(selected)).catch((e) => notice(e.message)),
    );
  const add = control(ui("添加文本框"), () => {
    const key = "new:" + selected + ":" + ++nextBox;
    fields.querySelector("p")?.remove();
    writeField(key, "new", "").focus();
  });
  // Keep the keyboard open until focus moves directly to the new text box.
  add.onmousedown = (event) => event.preventDefault();
  const retryPreview = control(ui("重新加载预览"), () => renderImage());
  const previewLabel = element("span");
  previewStatus.setAttribute("role", "status");
  previewStatus.append(previewLabel, retryPreview);
  bar.append(number, prev, next, show, full);
  page.append(preview, previewStatus);
  main.append(bar, page, fields);
  root.append(pages, main);
  surface.append(root);
  let paint = 0, imageUrl;
  const previews = previewWindow(
    async (index, version, signal) => {
      const res = await request(
        url + "?" + new URLSearchParams({ page: String(index + 1), v: version }),
        { signal },
      );
      return res.blob();
    },
    () => !signal.aborted && !document.hidden && !navigator.connection?.saveData,
  );
  function releaseImage() {
    if (imageUrl) URL.revokeObjectURL(imageUrl);
    imageUrl = undefined;
  }
  async function renderImage() {
    const ticket = ++paint;
    preview.hidden = true;
    previewStatus.hidden = false;
    retryPreview.hidden = true;
    previewLabel.textContent = ui("正在生成页面预览…");
    try {
      const blob = await previews.show(selected, revision, slides.length);
      if (ticket !== paint || signal.aborted) return;
      releaseImage();
      imageUrl = URL.createObjectURL(blob);
      preview.src = imageUrl;
      preview.alt = ui("第 {0} 页，{1}", selected + 1, slides[selected].title || ui("无标题"));
      preview.hidden = false;
      previewStatus.hidden = true;
    } catch (issue) {
      if (ticket !== paint || signal.aborted) return;
      previewLabel.textContent = issue.message;
      retryPreview.hidden = false;
    }
  }
  function updateDirty() {
    onDirty(changed.size > 0);
    state(changed.size ? ui("有未保存的编辑") : ui("已保存"));
  }
  function schedule() {
    clearTimeout(timer);
    if (changed.size && !conflicted)
      timer = setTimeout(() => void save().catch(() => {}), 1800);
  }
  function edit(key, base, entry) {
    // An earlier edit may still be in flight when the user reverts the text.
    const unchanged =
      entry.field === "new" ? !entry.text.trim() : entry.text === base;
    if (unchanged && !unacked?.batch.has(key)) changed.delete(key);
    else changed.set(key, entry);
    updateDirty();
    schedule();
    clearTimeout(draftTimer);
    draftTimer = setTimeout(() => {
      if (changed.size)
        void journal.write({
          mode: "text",
          revision,
          changes: [...changed.values()],
        });
      else void journal.clear();
    }, 200);
  }
  function bindField(input, key, field) {
    const index = selected;
    input.previousElementSibling.textContent =
      field === "new" ? ui("新增文本框") : ui("段落 {0}", (field + 1));
    input.dataset.key = key;
    input.oninput = () =>
      edit(key, slides[index].fields[field], {
        slide: index + 1,
        field,
        text: input.value,
      });
  }
  function writeField(key, field, base) {
    const label = element("label");
    const input = element("textarea");
    input.rows = 1;
    input.value = changed.get(key)?.text ?? base;
    input.placeholder = ui("输入文字");
    label.append(element("span"), input);
    bindField(input, key, field);
    fields.append(label);
    return input;
  }
  function renderFields() {
    fields.replaceChildren();
    const head = element("header"),
      heading = element("h2", ui("本页文字"));
    head.append(heading, add);
    fields.append(head);
    const slide = slides[selected];
    if (!slide) return;
    slide.fields.forEach((value, i) =>
      writeField(selected + ":" + i, i, value),
    );
    for (const [key, entry] of changed) {
      if (entry.field === "new" && entry.slide === selected + 1)
        writeField(key, "new", "");
    }
    if (!slide.fields.length && !fields.querySelector("textarea"))
      fields.append(element("p", ui("这页还没有文字，可以添加文本框。")));
  }
  function setPageTitle(index) {
    const button = pages.children[index];
    const title = slides[index].title || ui("无标题");
    button.lastChild.textContent = title;
    button.setAttribute("aria-label", ui("第 {0} 页 {1}", (index + 1), title));
  }
  function revealSelection() {
    pages.children[selected]?.scrollIntoView({
      block: "nearest",
      inline: "nearest",
    });
  }
  function select(index) {
    if (index < 0 || index >= slides.length) return;
    pages.children[selected]?.removeAttribute("aria-current");
    selected = index;
    pages.children[index].setAttribute("aria-current", "page");
    number.textContent = ui("第 {0} / {1} 页", (index + 1), slides.length);
    prev.disabled = index === 0;
    next.disabled = index === slides.length - 1;
    if (!presenting) revealSelection();
    renderFields();
    mobile?.select();
    fields.scrollTop = main.scrollTop = 0;
    void renderImage();
  }
  function toggleShow(value) {
    presenting = value;
    root.classList.toggle("light-show", value);
    show.textContent = value ? ui("结束放映") : ui("放映");
    mobile?.show(value);
    if (value) {
      root.tabIndex = -1;
      root.focus();
    } else {
      show.focus();
      revealSelection();
    }
  }
  function keydown(e) {
    if (!presenting || e.altKey || e.metaKey || e.ctrlKey) return;
    const move = {
      ArrowRight: 1,
      ArrowDown: 1,
      PageDown: 1,
      " ": 1,
      ArrowLeft: -1,
      ArrowUp: -1,
      PageUp: -1,
    }[e.key];
    if (move) {
      e.preventDefault();
      select(selected + move);
    } else if (e.key === "Escape") {
      e.preventDefault();
      toggleShow(false);
    }
  }
  root.addEventListener("keydown", keydown);
  // Only a deliberate one-finger horizontal swipe on the artwork turns a page.
  // Leave scrolling, pinch zoom, the host's edge gestures and retry button alone.
  let swipe;
  page.addEventListener("pointerdown", (e) => {
    swipe =
      e.isPrimary &&
      e.pointerType === "touch" &&
      e.clientX > 20 &&
      e.clientX < window.innerWidth - 20 &&
      !e.target.closest("button")
        ? { id: e.pointerId, x: e.clientX, y: e.clientY, selected }
        : null;
  });
  page.addEventListener("pointercancel", () => {
    swipe = null;
  });
  page.addEventListener("pointerup", (e) => {
    const start = swipe;
    swipe = null;
    if (start?.id !== e.pointerId || start.selected !== selected) return;
    const dx = e.clientX - start.x;
    if (Math.abs(dx) > Math.max(40, 1.5 * Math.abs(e.clientY - start.y))) {
      select(selected + (dx < 0 ? 1 : -1));
    } else if (!presenting && Math.hypot(dx, e.clientY - start.y) < 10) {
      mobile?.pick(e);
    }
  });

  // The host resizes the iframe after focus when the software keyboard opens.
  const layout = new ResizeObserver(() => {
    if (fields.contains(document.activeElement))
      document.activeElement.scrollIntoView({
        block: "nearest",
        inline: "nearest",
      });
    else if (!presenting) revealSelection();
  });
  layout.observe(root);
  async function save() {
    clearTimeout(timer);
    if (pending) {
      await pending;
      if (changed.size && !conflicted) return save();
      return;
    }
    const batch = unacked?.batch ?? new Map(changed);
    if (!batch.size) {
      onDirty(false);
      return;
    }
    const operation = unacked?.operation ?? writeId();
    unacked = { batch, operation };
    state(ui("正在保存…"));
    const oldRevision = revision;
    void journal.write({
      mode: "text",
      revision,
      changes: [...changed.values()],
    });
    pending = (async () => {
      try {
        const out = await (
          await request(url + "?text", {
            method: "PATCH",
            headers: {
              "Content-Type": "application/json",
              "If-Match": '"' + oldRevision + '"',
              "Idempotency-Key": operation,
            },
            body: JSON.stringify({ changes: [...batch.values()] }),
            signal,
          })
        ).json();
        if (signal.aborted) return;
        ++paint;
        previews.clear();
        revision = out.revision;
        const before = slides;
        slides = out.slides;
        const additions = new Map();
        const updated = new Set();
        for (const [key, entry] of batch) {
          const now = changed.get(key);
          const index = entry.slide - 1;
          updated.add(index);
          if (entry.field === "new") {
            const field = additions.get(index) ?? before[index].fields.length;
            additions.set(index, field + 1);
            const nextKey = index + ":" + field;
            changed.delete(key);
            if (now && now.text !== entry.text)
              changed.set(nextKey, { ...now, field });
            // Retain the actual input, keyboard, IME composition and caret on save.
            const input = fields.querySelector(`textarea[data-key="${key}"]`);
            if (input) bindField(input, nextKey, field);
          } else if (now?.text === entry.text) changed.delete(key);
        }
        conflicted = false;
        retries = 0;
        unacked = null;
        updateDirty();
        for (const index of updated) setPageTitle(index);
        if (!changed.size) void journal.clear();
        else
          void journal.write({
            mode: "text",
            revision,
            changes: [...changed.values()],
          });
        if (updated.has(selected) || preview.hidden) void renderImage();
        mobile?.refresh();
      } catch (issue) {
        if (signal.aborted) return;
        conflicted = issue.status === 409;
        const retry =
          issue.status === 0 || issue.status === 429 || issue.status >= 500;
        state(
          conflicted
            ? ui("其他窗口已更新")
            : retry
              ? ui("尚未保存，将自动重试")
              : ui("尚未保存，可重试"),
        );
        onDirty(true);
        if (conflicted)
          recoverCopy({
            revision: oldRevision,
            changes: [...changed.values()],
          });
        else if (retry) {
          clearTimeout(timer);
          timer = setTimeout(
            () => void save().catch(() => {}),
            Math.min(60000, 2000 * 2 ** Math.min(retries++, 5)),
          );
        } else notice(issue.message);
        throw issue;
      } finally {
        pending = null;
      }
    })();
    await pending;
    if (changed.size && !conflicted) schedule();
  }
  const online = () => {
    if (changed.size && !conflicted) void save().catch(() => {});
  };
  window.addEventListener("online", online);
  signal.addEventListener(
    "abort",
    () => {
      clearTimeout(timer);
      clearTimeout(draftTimer);
      previews.clear();
      layout.disconnect();
      releaseImage();
      window.removeEventListener("online", online);
      root.remove();
    },
    { once: true },
  );
  function populate(index) {
    pages.replaceChildren();
    if (!slides.length) {
      number.textContent = ui("文稿中没有幻灯片");
      [prev, next, show, add].forEach((b) => (b.disabled = true));
      previewStatus.hidden = true;
    } else {
      slides.forEach((_, index) => {
        const button = control("", () => select(index));
        button.append(element("span", String(index + 1)), element("span"));
        pages.append(button);
        setPageTitle(index);
      });
      select(Math.min(index, slides.length - 1));
    }
  }
  if (phone && slides.length) {
    const { phoneEditor } = await import("./phone-editor.js");
    if (signal.aborted) throw new DOMException("Aborted", "AbortError");
    mobile = phoneEditor({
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
      read: () => ({ selected, slides, revision }),
      flush: async () => {
        await save();
        if (changed.size || pending || conflicted) throw Error(ui("请先保存本页文字。"));
        clearTimeout(draftTimer);
        return revision;
      },
      reload: async (index, expected) => {
        const updated = await (await request(url + "?text", { signal })).json();
        if (expected && updated.revision !== expected)
          throw Error(ui("文稿已在其他窗口更新，请重新打开。"));
        revision = updated.revision;
        slides = updated.slides;
        populate(index);
      },
    });
  }
  populate(initialSlide);
  state(ui("轻量编辑"));
  return {
    save,
    dirty: () => changed.size > 0,
    pending: () => Boolean(pending),
  };
}
