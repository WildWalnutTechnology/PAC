import { $, ask, clamp, esc, icon, menu, toast, uid } from "./common.js";
import { createPage, deletePage, switchPage, MAX_COMMENTS, MAX_POSTS, POST_LENGTH } from "./pageData.js";

function control(action, glyph, label) {
  return `<button type="button" data-page-action="${action}" aria-label="${esc(label)}"
    title="${esc(label)}">${icon(glyph, 16)}</button>`;
}

export function mountPages(state) {
  const { doc, canvas, session } = state;
  const tabs = $("#page-tabs");
  const controller = new AbortController();
  const { signal } = controller;
  tabs.innerHTML =
    '<div class="art-tablist" role="tablist" aria-label="画布标签"></div>' +
    control("new", "Plus", "新建标签页");
  const list = $(".art-tablist", tabs);
  const get = (id) => doc.pages.find((p) => p.id === id);
  const activeTab = () => $('[aria-selected="true"]', list);
  const comments = mountComments(state, signal, activate);
  function scrollEdges() {
    list.classList.toggle("more-left", list.scrollLeft > 1);
    list.classList.toggle("more-right", list.scrollWidth - list.clientWidth - list.scrollLeft > 1);
  }
  const tabResize = new ResizeObserver(scrollEdges);
  tabResize.observe(list);
  signal.addEventListener("abort", () => tabResize.disconnect());
  list.addEventListener("scroll", scrollEdges, { signal });
  list.addEventListener(
    "wheel",
    (e) => {
      if (e.deltaX || e.shiftKey || e.ctrlKey || e.metaKey || list.scrollWidth <= list.clientWidth) return;
      e.preventDefault();
      list.scrollLeft += e.deltaY * (e.deltaMode === 1 ? 16 : 1);
    },
    { passive: false, signal },
  );

  function drawTabs() {
    list.innerHTML = doc.pages
      .map(
        (p) => `
      <button type="button" role="tab" draggable="true" data-page="${esc(p.id)}" title="${esc(p.title)}"
        aria-selected="${doc.pageId === p.id}" tabindex="${doc.pageId === p.id ? 0 : -1}">
        ${icon("Frame", 14)}<span>${esc(p.title)}</span>
      </button>`,
      )
      .join("");
    activeTab()?.scrollIntoView({ block: "nearest", inline: "nearest" });
    scrollEdges();
  }
  function available() {
    if (signal.aborted || state.doc !== doc) return false;
    if (state.sending || canvas.busy()) {
      toast("请等当前操作完成后再切换页面。");
      return false;
    }
    return true;
  }
  function switched() {
    $("#prototype-view")?.remove();
    $("#inline-edit").hidden = true;
    canvas.activatePage();
    state.onPage?.();
    comments.refresh();
    for (const tab of list.children) {
      const selected = tab.dataset.page === doc.pageId;
      tab.setAttribute("aria-selected", String(selected));
      tab.tabIndex = selected ? 0 : -1;
    }
    activeTab()?.scrollIntoView({ block: "nearest", inline: "nearest" });
    session.mark();
  }
  function activate(id) {
    if (id === doc.pageId) return true;
    if (!available() || !switchPage(doc, id)) return false;
    switched();
    return true;
  }
  function add(source) {
    if (!available()) return;
    try {
      const page = createPage(doc, uid, source);
      switchPage(doc, page.id);
      drawTabs();
      switched();
      return true;
    } catch (error) {
      toast(error.message);
    }
  }
  async function remove(page) {
    if (doc.pages.length === 1) return toast("至少保留一个页面。");
    const confirmed = await ask(
      "删除页面",
      "将删除「" + page.title + "」上的图层和评论。此操作无法撤销。",
      undefined,
      "删除",
    );
    if (!confirmed || !available() || !doc.pages.includes(page)) return;
    const previous = doc.pageId;
    try {
      deletePage(doc, page.id);
      canvas.forgetPage(page.id);
      drawTabs();
      if (previous !== doc.pageId) switched();
      else {
        comments.refresh();
        session.mark();
      }
    } catch (error) {
      toast(error.message);
    }
  }
  function rename(tab) {
    const page = get(tab.dataset.page);
    if (!page || !tab.isConnected) return;
    const input = document.createElement("input");
    input.type = "text";
    input.setAttribute("aria-label", "页面名称");
    input.maxLength = 120;
    input.value = page.title;
    input.className = "art-tab-name";
    tab.replaceWith(input);
    input.focus({ preventScroll: true });
    input.select();
    input.onkeydown = (e) => {
      if (e.isComposing) return;
      if (e.key === "Escape") input.value = page.title;
      if (e.key === "Enter" || e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        input.blur();
        activeTab()?.focus();
      }
    };
    input.onblur = () => {
      if (!doc.pages.includes(page) || signal.aborted) return;
      const name = input.value.trim();
      if (name && name !== page.title) {
        page.title = name;
        tab.title = name;
        $("span", tab).textContent = name;
        session.mark();
        comments.refreshList();
      }
      input.replaceWith(tab);
    };
  }
  function options(tab, anchor = tab) {
    const page = get(tab.dataset.page);
    menu(
      anchor,
      [
        ["重命名", "Pencil", "name"],
        ["复制页面", "Copy", "duplicate", "⌥ + 点击"],
        ["删除", "Trash2", "remove", "", "danger"],
      ],
      (action) => (action === "name" ? rename(tab) : action === "duplicate" ? add(page) : remove(page)),
    );
  }
  tabs.addEventListener(
    "click",
    (e) => {
      const tab = e.target.closest("[data-page]");
      if (e.target.closest('[data-page-action="new"]')) return add();
      if (tab) {
        if (e.altKey) add(get(tab.dataset.page));
        else activate(tab.dataset.page);
      }
    },
    { signal },
  );
  list.addEventListener(
    "dblclick",
    (e) => {
      const tab = e.target.closest("[data-page]");
      if (tab) rename(tab);
    },
    { signal },
  );
  list.addEventListener(
    "contextmenu",
    (e) => {
      const tab = e.target.closest("[data-page]");
      if (!tab) return;
      e.preventDefault();
      options(tab, { left: e.clientX, top: e.clientY, bottom: e.clientY });
    },
    { signal },
  );
  list.addEventListener(
    "keydown",
    (e) => {
      const tab = e.target.closest("[data-page]");
      if (!tab) return;
      const page = get(tab.dataset.page);
      const index = doc.pages.indexOf(page);
      const count = doc.pages.length;
      const next = {
        ArrowLeft: (index + count - 1) % count,
        ArrowRight: (index + 1) % count,
        Home: 0,
        End: count - 1,
      }[e.key];
      if (next !== undefined) {
        activate(doc.pages[next].id);
        activeTab()?.focus();
      } else if (e.key === "F2") rename(tab);
      else if (e.key === "Delete" || e.key === "Backspace") void remove(page);
      else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "d") add(page);
      else if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) options(tab);
      else return;
      e.preventDefault();
      e.stopPropagation();
    },
    { signal },
  );
  let dragged;
  list.addEventListener(
    "dragstart",
    (e) => {
      dragged = get(e.target.closest("[data-page]")?.dataset.page);
      if (dragged) e.dataTransfer.effectAllowed = "move";
    },
    { signal },
  );
  list.addEventListener(
    "dragover",
    (e) => {
      if (dragged) e.preventDefault();
    },
    { signal },
  );
  list.addEventListener(
    "drop",
    (e) => {
      const target = get(e.target.closest("[data-page]")?.dataset.page);
      if (!dragged || !doc.pages.includes(dragged) || !target || dragged === target) return;
      e.preventDefault();
      const index = doc.pages.indexOf(target);
      doc.pages.splice(doc.pages.indexOf(dragged), 1);
      doc.pages.splice(index, 0, dragged);
      session.mark();
      drawTabs();
      dragged = null;
    },
    { signal },
  );
  list.addEventListener(
    "dragend",
    () => {
      dragged = null;
    },
    { signal },
  );
  drawTabs();
  return {
    activate,
    copyVersion: (snapshot, title) => add({ ...snapshot, id: "", title }),
    toggleComments: comments.toggleComments,
    toggleList: comments.toggleList,
    refresh() {
      drawTabs();
      comments.refresh();
    },
    dispose() {
      controller.abort();
    },
  };
}

function mountComments(state, signal, activate) {
  const { doc, canvas, session } = state;
  const view = $("#viewport"),
    stage = $("#stage"),
    world = $("#world");
  const pins = document.createElement("div");
  const panel = document.createElement("aside");
  const editor = document.createElement("section");
  pins.id = "page-pins";
  panel.id = "page-comments";
  panel.setAttribute("aria-label", "评论");
  editor.id = "comment-thread";
  editor.setAttribute("aria-label", "画布评论");
  editor.hidden = panel.hidden = true;
  view.append(pins);
  stage.append(panel, editor);
  let thread,
    editing,
    filter = 0;
  const filters = ["全部评论", "未解决", "已解决"];
  const drafts = new Map();
  const current = () => doc.pages.find((p) => p.id === doc.pageId);
  const date = new Intl.DateTimeFormat("zh-CN", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
  const draftKey = () => doc.pageId + "/" + (thread?.posts.length ? thread.id : "new");
  const rows = () =>
    doc.pages
      .flatMap((page) => page.comments.map((item) => ({ page, item })))
      .filter(({ item }) => !filter || item.resolved === (filter === 2))
      .sort((a, b) => b.item.posts.at(-1).at - a.item.posts.at(-1).at);

  function refreshList() {
    if (panel.hidden) return;
    const previous = $(".comment-rows", panel)?.scrollTop ?? 0;
    const content = rows()
      .map(
        ({ page, item }) => `
      <button type="button" data-comment="${esc(item.id)}" data-owner="${esc(page.id)}" aria-pressed="${item === thread}">
        <small>${icon(item.resolved ? "CheckCircle2" : "MessageCircle", 14)}
          <span>${esc(page.title)}</span><time>${date.format(item.posts.at(-1).at)}</time>
        </small>
        <span>${esc(item.posts[0].text)}</span>
        ${item.posts.length > 1 ? `<small>${item.posts.length - 1} 条回复</small>` : ""}
      </button>`,
      )
      .join("");
    panel.innerHTML = `
      <header><strong>评论</strong><span class="spacer"></span>
        <button type="button" data-page-action="filter" title="${filters[filter]}">
          ${filters[filter]}${icon("ChevronDown", 12)}
        </button>
        ${control("close-list", "X", "关闭评论列表")}
      </header>
      <div class="comment-rows">${content || "<p>暂无评论</p>"}</div>`;
    $(".comment-rows", panel).scrollTop = previous;
  }

  function position() {
    if (!pins.childElementCount) return;
    pins.style.transform = world.style.transform;
    pins.style.setProperty("--inverse", world.style.getPropertyValue("--inverse") || 1);
    if (editor.hidden) return;
    const pin = $('[aria-pressed="true"]', pins);
    if (!pin) return;
    const rect = pin.getBoundingClientRect(),
      root = stage.getBoundingClientRect();
    const right = root.width - (panel.hidden ? 0 : panel.offsetWidth);
    const x = rect.right - root.left + 8;
    const y = rect.top - root.top;
    const left = x + editor.offsetWidth < right ? x : rect.left - root.left - editor.offsetWidth - 8;
    editor.style.left = clamp(left, 8, Math.max(8, right - editor.offsetWidth - 8)) + "px";
    editor.style.top =
      clamp(y, view.offsetTop + 8, Math.max(view.offsetTop + 8, root.height - editor.offsetHeight - 8)) +
      "px";
  }
  function drawPins() {
    const items = current().comments.filter((item) => !item.resolved || thread === item);
    if (thread && !thread.posts.length) items.push(thread);
    pins.innerHTML = items
      .map(
        (item) => `
      <button type="button" class="comment-pin" data-comment="${esc(item.id)}"
        aria-pressed="${thread === item}" aria-label="评论 ${esc(item.posts[0]?.text.slice(0, 48) || "草稿")}"
        title="${esc(item.posts[0]?.text.slice(0, 120) || "添加评论")}"
        style="left:${item.x}px;top:${item.y}px">${icon(item.resolved ? "Check" : "MessageCircle", 15)}
      </button>`,
      )
      .join("");
    position();
  }
  function close() {
    thread = editing = null;
    editor.hidden = true;
    editor.replaceChildren();
    drawPins();
    refreshList();
  }
  function show(item, edit) {
    thread = item;
    editing = edit;
    editor.hidden = false;
    const resolve = item.resolved
      ? control("resolve", "RotateCcw", "重新打开")
      : control("resolve", "CheckCircle2", "标记为已解决");
    const messages = item.posts
      .map(
        (post) => `
      <article data-post="${esc(post.id)}">
        <header><strong>我</strong><time>${date.format(post.at)}</time>
          <span class="spacer"></span>${control("more", "Ellipsis", "评论选项")}
        </header>
        <p>${esc(post.text)}</p>
      </article>`,
      )
      .join("");
    editor.innerHTML = `
      <header>
        <strong>${editing ? "编辑评论" : item.resolved ? "已解决" : "评论"}</strong>
        <span class="spacer"></span>${item.posts.length ? resolve : ""}${control("close", "X", "关闭评论")}
      </header>
      <div class="comment-posts">${messages}</div>
      <footer>
        <textarea rows="2" maxlength="${POST_LENGTH}" aria-label="评论内容"
          placeholder="${item.posts.length ? "回复…" : "添加评论…"}"></textarea>
        ${control("send", "ArrowUp", editing ? "保存修改" : "发送评论")}
      </footer>`;
    const field = $("textarea", editor);
    const send = $('[data-page-action="send"]', editor);
    field.value = editing ? editing.text : (drafts.get(draftKey()) ?? "");
    send.disabled = !field.value.trim();
    field.oninput = () => {
      send.disabled = !field.value.trim();
      if (!editing) drafts.set(draftKey(), field.value);
    };
    field.onkeydown = (e) => {
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        send.click();
      }
    };
    drawPins();
    refreshList();
    const posts = $(".comment-posts", editor);
    posts.scrollTop = posts.scrollHeight;
    field.focus({ preventScroll: true });
  }
  function save() {
    const text = $("textarea", editor).value.trim();
    if (!thread || !text) return;
    if (editing) editing.text = text;
    else {
      if (thread.posts.length >= MAX_POSTS) return toast("此评论已达到回复上限。");
      if (!thread.posts.length && current().comments.length >= MAX_COMMENTS)
        return toast("本页评论数量已达上限。");
      drafts.delete(draftKey());
      if (!thread.posts.length) current().comments.push(thread);
      thread.posts.push({ id: uid(), text, at: Date.now() });
      thread.resolved = false;
    }
    session.mark();
    show(thread);
  }
  function toggleList() {
    panel.hidden = !panel.hidden;
    const button = $('[data-act="comment-list"]');
    button?.setAttribute("aria-expanded", String(!panel.hidden));
    button?.classList.toggle("active", !panel.hidden);
    refreshList();
    position();
  }
  function toggleComments() {
    close();
    const next = view.dataset.tool === "comment" ? "select" : "comment";
    canvas.setTool(next);
    if (next === "comment" && panel.hidden && stage.clientWidth >= 650) toggleList();
    if (next === "select" && !panel.hidden) toggleList();
  }
  panel.onclick = (e) => {
    const button = e.target.closest("button");
    if (!button) return;
    if (button.dataset.pageAction === "close-list") return toggleList();
    if (button.dataset.pageAction === "filter")
      return menu(
        button,
        filters.map((label, i) => [label, "", i, filter === i]),
        (i) => {
          filter = i;
          refreshList();
        },
      );
    const { owner, comment } = button.dataset;
    if (!activate(owner)) return;
    const item = current().comments.find((c) => c.id === comment);
    if (!item) return;
    if (stage.clientWidth < 650) toggleList();
    canvas.centerPoint(item, panel.hidden ? 0 : panel.offsetWidth / 2);
    show(item);
  };
  editor.onclick = (e) => {
    const button = e.target.closest("button");
    const action = button?.dataset.pageAction;
    if (action === "close") return close();
    if (action === "send") return save();
    if (action === "resolve") {
      thread.resolved = !thread.resolved;
      session.mark();
      return close();
    }
    if (action !== "more") return;
    const original = thread;
    const post = thread.posts.find((p) => p.id === button.closest("[data-post]").dataset.post);
    const first = post === thread.posts[0];
    menu(
      button,
      [
        ["编辑", "Pencil", "edit"],
        ["删除", "Trash2", "delete", "", "danger"],
      ],
      async (name) => {
        if (thread !== original || signal.aborted) return;
        if (name === "edit") return show(thread, post);
        const accepted = await ask(
          first ? "删除评论" : "删除回复",
          first ? "将同时删除所有回复。" : "删除后无法恢复。",
          undefined,
          "删除",
        );
        if (!accepted || thread !== original || signal.aborted) return;
        if (first) {
          current().comments = current().comments.filter((item) => item !== thread);
          drafts.delete(draftKey());
          close();
        } else {
          thread.posts = thread.posts.filter((item) => item !== post);
          show(thread);
        }
        session.mark();
      },
    );
  };
  pins.onpointerdown = (e) => e.stopPropagation();
  pins.onclick = (e) => {
    const id = e.target.closest("[data-comment]")?.dataset.comment;
    const item = current().comments.find((c) => c.id === id);
    if (item && item !== thread) show(item);
    else close();
  };
  view.addEventListener("camera-change", position, { signal });
  view.addEventListener(
    "comment-point",
    (e) => {
      if (!editor.hidden) return close();
      show({ ...e.detail, id: uid(), posts: [], resolved: false });
    },
    { signal },
  );
  document.addEventListener(
    "pointerdown",
    (e) => {
      if (
        !editor.hidden &&
        !e.target.closest("#page-pins,#comment-thread,#page-comments,#menu,dialog") &&
        (!e.target.closest("#viewport") || view.dataset.tool !== "comment")
      )
        close();
    },
    { capture: true, signal },
  );
  document.addEventListener(
    "keydown",
    (e) => {
      if (
        e.isComposing ||
        $("dialog[open], :popover-open") ||
        (e.target.closest("input,textarea,select,[contenteditable],#questions") && !editor.contains(e.target))
      )
        return;
      if (e.key === "Escape" && (!editor.hidden || view.dataset.tool === "comment" || !panel.hidden)) {
        e.preventDefault();
        e.stopPropagation();
        if (!editor.hidden) close();
        else if (view.dataset.tool === "comment") toggleComments();
        else toggleList();
      } else if (
        e.key.toLowerCase() === "c" &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey &&
        !e.target.closest("input,textarea,select,[contenteditable]")
      ) {
        e.preventDefault();
        toggleComments();
      }
    },
    { capture: true, signal },
  );
  const resize = new ResizeObserver(position);
  resize.observe(view);
  resize.observe(editor);
  signal.addEventListener("abort", () => {
    resize.disconnect();
    pins.remove();
    panel.remove();
    editor.remove();
  });
  drawPins();
  return { toggleComments, toggleList, refresh: close, refreshList };
}
