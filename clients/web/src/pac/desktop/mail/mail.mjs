// The installed trial and the native PAC desktop use the same DOM. Only the transport differs.
// Lucide outlines, each joined into one path. "unread" adds a dot to its mail icon.
const paths = {
  mail: "M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z M22 7l-8.991 5.727a2 2 0 0 1-2.009 0L2 7",
  unread:
    "M22 10.5V18a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h10.5 M2 7l8.991 5.727a2 2 0 0 0 2.009 0L17 10.2 M20.5 5.5a1 1 0 1 1-2 0 1 1 0 0 1 2 0z M21.5 5.5a2 2 0 1 1-4 0 2 2 0 0 1 4 0z",
  read: "M21.2 8.4c.5.38.8.97.8 1.6v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V10a2 2 0 0 1 .8-1.6l8-6a2 2 0 0 1 2.4 0l8 6Z M22 10l-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 10",
  inbox:
    "M22 12h-6l-2 3h-4l-2-3H2 M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z",
  send: "M14.536 21.686a.5.5 0 0 0 .937-.024l6.5-19a.496.496 0 0 0-.635-.635l-19 6.5a.5.5 0 0 0-.024.937l7.93 3.18a2 2 0 0 1 1.112 1.11z M21.854 2.147l-10.94 10.939",
  pen: "M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7 M18.375 2.625a1 1 0 0 1 3 3l-9.013 9.014a2 2 0 0 1-.853.505l-2.873.84a.5.5 0 0 1-.62-.62l.84-2.873a2 2 0 0 1 .506-.852z",
  sync: "M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8 M3 3v5h5",
  copy: "M10 8h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2z M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2",
  search: "M21 21l-4.34-4.34 M19 11a8 8 0 1 1-16 0 8 8 0 0 1 16 0z",
  filter: "M2 5h20 M6 12h12 M9 19h6",
  clip: "M16 6l-8.414 8.586a2 2 0 0 0 2.829 2.829l8.414-8.586a4 4 0 1 0-5.657-5.657l-8.379 8.551a6 6 0 1 0 8.485 8.485l8.379-8.551",
  back: "M12 19l-7-7 7-7 M19 12H5",
  prev: "M15 18l-6-6 6-6",
  next: "M9 18l6-6-6-6",
  reply: "M20 18v-2a4 4 0 0 0-4-4H4 M9 17l-5-5 5-5",
  trash:
    "M10 11v6 M14 11v6 M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6 M3 6h18 M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2",
  x: "M18 6 6 18 M6 6l12 12",
  down: "M12 15V3 M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4 M7 10l5 5 5-5",
};
function el(tag, name, text) {
  const item = document.createElement(tag);
  if (name) item.className = name;
  if (text != null) item.textContent = String(text);
  return item;
}
function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const path = document.createElementNS(svg.namespaceURI, "path");
  path.setAttribute("d", paths[name]);
  for (const [attr, value] of Object.entries({
    viewBox: "0 0 24 24",
    "aria-hidden": "true",
    fill: "none",
    stroke: "currentColor",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
    "stroke-width": "1.75",
  }))
    svg.setAttribute(attr, value);
  svg.append(path);
  return svg;
}
function btn(label, glyph, run, style = "") {
  const b = el("button", style);
  b.type = "button";
  b.title = label;
  b.setAttribute("aria-label", label);
  if (glyph) b.append(icon(glyph));
  if (!b.classList.contains("icon")) b.append(el("span", "trunc", label));
  b.onclick = run;
  return b;
}
function tick(label, run) {
  const hit = el("label", "tick"),
    box = el("input");
  box.type = "checkbox";
  box.dataset.act = "pick";
  box.setAttribute("aria-label", label);
  box.onchange = () => run(box.checked);
  hit.append(box);
  return hit;
}
function blank(label, glyph = "mail", detail = "") {
  const box = el("div", "blank");
  box.append(icon(glyph));
  if (label) box.append(el("strong", "", label));
  if (detail) box.append(el("span", "", detail));
  return box;
}
function size(n) {
  if (n < 1024) return n + " B";
  return n < 1048576 ? Math.ceil(n / 1024) + " KB" : (n / 1048576).toFixed(1) + " MB";
}
function fileData(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve({ name: file.name, data: String(reader.result).split(",")[1] });
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}
const clean = (value) =>
  String(value ?? "").replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, " ");

export function mountMail(host, options) {
  const { css, call, locale = "zh-CN", onSelect } = options;
  const zh = locale.toLowerCase().startsWith("zh");
  const t = (cn, en) => (zh ? cn : en);
  const root = host.shadowRoot || host.attachShadow({ mode: "open" });
  const style = el("style", "", css);
  const shell = el("section", "shell");
  root.replaceChildren(style, shell);
  const life = new AbortController();
  const listen = { signal: life.signal };
  const api = (action, args = {}) => call({ ...args, action }, life.signal);
  const inboxText = t("收件箱", "Inbox"),
    sentText = t("已发送", "Sent");
  const refreshText = t("刷新", "Refresh"),
    newText = t("写信", "Compose");
  const unreadText = t("只看未读", "Unread only"),
    cancelText = t("取消", "Cancel");
  const loading = t("正在加载…", "Loading…"),
    noSubject = t("无主题", "No subject");
  const fallback = t("暂时无法连接邮箱，请刷新重试", "Mail unavailable. Refresh to try again.");
  const markText = (item) =>
    item.unread ? t("标为已读", "Mark as read") : t("标为未读", "Mark as unread");
  const deleteText = t("删除", "Delete");
  // The label fades in late, so a quick answer does not flash it.
  const waiting = () => {
    const box = blank(loading);
    box.classList.add("wait");
    return box;
  };
  let status = {},
    folder = "inbox",
    unread = false,
    items = [],
    cursor = null,
    listQuery = "",
    picked = new Set();
  let current = null,
    draft = null,
    listRev = 0,
    readRev = 0,
    resume = 0,
    loadingList = false,
    working = false;
  let polling,
    typing,
    hideToast,
    active = true,
    pendingTarget = options.target;

  const side = el("aside", "side"),
    account = el("div", "account"),
    face = el("span", "face"),
    owner = el("div", "owner");
  const accountName = el("strong", "trunc", "PAC Mail"),
    address = el("div", "address"),
    addressText = el("span", "trunc");
  face.setAttribute("aria-hidden", "true");
  const copy = btn(
    t("复制邮箱地址", "Copy address"),
    "copy",
    async () => {
      try {
        await navigator.clipboard.writeText(status.address);
        notify(t("已复制邮箱地址", "Address copied"));
      } catch {
        notify(status.address);
      }
    },
    "icon",
  );
  address.append(addressText, copy);
  owner.append(accountName, address);
  account.append(face, owner);
  const compose = btn(newText, "pen", () => startDraft(null), "primary");
  compose.disabled = true;
  const nav = el("nav", "nav"),
    count = el("span", "count");
  const inbox = btn(inboxText, "inbox", () => change("inbox"));
  const sent = btn(sentText, "send", () => change("sent"));
  inbox.append(count);
  nav.append(inbox, sent);
  side.append(account, compose, el("p", "label", t("邮箱", "Mail")), nav);
  const quota = el("div", "quota");

  const top = el("div", "top"),
    searchBox = el("label", "search"),
    search = el("input"),
    state = el("div", "status", loading);
  search.type = "search";
  search.maxLength = 100;
  search.placeholder = t("搜索主题或地址", "Search subject or address");
  search.setAttribute("aria-label", search.placeholder);
  search.oninput = () => {
    clearTimeout(typing);
    listRev++;
    typing = setTimeout(() => refresh("reset"), 250);
  };
  searchBox.append(icon("search"), search);
  top.append(searchBox);

  const head = el("div", "head"),
    title = el("h2", "trunc", inboxText);
  const reload = btn(refreshText, "sync", () => refresh("reset"), "icon");
  const prev = btn(t("上一封", "Previous message"), "prev", () => step(-1), "icon step");
  const next = btn(t("下一封", "Next message"), "next", () => step(1), "icon step");
  head.append(title, reload, el("span", "grow"), prev, next);

  const tools = el("div", "tools"),
    pickedText = el("span", "grow trunc");
  pickedText.setAttribute("role", "status");
  const all = tick(t("全选", "Select all"), (on) => {
    picked = new Set(on ? items.map((m) => m.id) : []);
    syncPicks();
  });
  const markRead = btn(
    t("将所选标为已读", "Mark selected as read"),
    "read",
    () => markPicked(false),
    "icon",
  );
  const markUnread = btn(
    t("将所选标为未读", "Mark selected as unread"),
    "unread",
    () => markPicked(true),
    "icon",
  );
  const removePicked = btn(
    t("删除所选", "Delete selected"),
    "trash",
    () => erase(items.filter((m) => picked.has(m.id))),
    "icon danger",
  );
  const filter = btn(unreadText, "filter", () => change("inbox", !unread, true), "icon");
  tools.append(all, pickedText, markRead, markUnread, removePicked, filter);

  const rows = el("div", "rows"),
    pane = el("section", "pane");
  rows.setAttribute("role", "list");
  const more = btn(t("加载更多", "Load more"), "", () => refresh("append"), "more");
  const rowCache = new Map();
  const bubble = el("div", "bubble");
  bubble.setAttribute("role", "status");
  bubble.hidden = true;
  const modal = el("dialog", "confirm");
  shell.append(side, quota, top, state, head, tools, rows, pane, bubble, modal);

  function notify(text) {
    bubble.textContent = text;
    bubble.hidden = false;
    clearTimeout(hideToast);
    hideToast = setTimeout(() => {
      bubble.hidden = true;
    }, 4200);
  }
  function confirmAction(question, detail, label, danger = true) {
    if (modal.open) return Promise.resolve(false);
    const actions = el("div", "confirm-bar");
    const cancel = btn(cancelText, "", () => modal.close("cancel"), "outline");
    const accept = btn(label, "", () => modal.close("yes"), danger ? "destroy" : "primary");
    actions.append(cancel, accept);
    modal.replaceChildren(el("strong", "", question), el("p", "", detail), actions);
    modal.setAttribute("aria-label", question);
    modal.returnValue = "";
    return new Promise((resolve) => {
      modal.onclose = () => resolve(modal.returnValue === "yes" && !life.signal.aborted);
      modal.showModal();
      cancel.focus();
    });
  }
  function moment(at, short = false) {
    const d = new Date(at),
      now = new Date();
    const sameDay = d.toDateString() === now.toDateString();
    const format =
      short && !sameDay
        ? {
            month: "short",
            day: "numeric",
            ...(d.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}),
          }
        : { ...(!short ? { dateStyle: "medium" } : {}), timeStyle: "short", hour12: false };
    return d.toLocaleString(locale, format);
  }
  // The pilot can still read stored mail during an outage of its separate SMTP receiver.
  // A missing owner or a denial reason always locks the view.
  const canRead = () =>
    !!status.address &&
    !status.reason &&
    (status.canReceive === true || (status.ready === false && status.canReceive === false));
  function updateBar() {
    const { address: mine, canSend, canReceive, reason, remaining, bytes, maxBytes } = status;
    const local = mine?.split("@")[0];
    face.replaceChildren(local ? Array.from(local)[0].toUpperCase() : icon("mail"));
    accountName.textContent = local || "PAC Mail";
    addressText.textContent = mine || "";
    account.title = mine || "";
    copy.title = [copy.getAttribute("aria-label"), mine].filter(Boolean).join(" · ");
    address.hidden = !mine;
    compose.disabled = !canSend || remaining === 0 || !!draft;
    const reasons = {
      shared_computer: t("共享期间已暂停访问", "Paused while shared"),
      routing_pending: t("正在启用收件地址", "Activating mailbox"),
      routing_conflict: t(
        "该地址已有其他收件规则，请联系管理员",
        "An existing mail route needs review",
      ),
      routing_unconfigured: t("等待管理员启用收件服务", "Waiting for mail routing setup"),
      address_unavailable: t("请核对这台电脑的专属域名", "Check this computer’s domain"),
      not_configured: t("邮箱服务尚未启用", "Mail service is not enabled"),
    };
    state.textContent =
      reasons[reason] ||
      (canReceive && canSend
        ? t("收发正常", "Send and receive enabled")
        : canReceive
          ? t("仅收信", "Receive only")
          : t("暂时离线", "Offline"));
    state.className = "status " + (canReceive && canSend ? "ok" : "warn");
    count.hidden = !status.unread || !canRead();
    count.textContent = String(status.unread ?? 0);
    inbox.title = status.unread
      ? inboxText + t(" · " + status.unread + " 封未读", " · " + status.unread + " unread")
      : inboxText;
    quota.replaceChildren();
    if (Number.isFinite(remaining))
      quota.append(
        el("span", "", t("可发给 " + remaining + " 位收件人", remaining + " recipients left")),
      );
    if (maxBytes) {
      const used = el("i", "used");
      used.style.setProperty("--used", Math.min(100, (bytes / maxBytes) * 100) + "%");
      quota.append(el("span", "", size(bytes) + " / " + size(maxBytes)), used);
    }
    quota.hidden = !quota.childNodes.length;
    for (const b of [inbox, sent, filter, search]) b.disabled = !canRead();
  }
  function tabState() {
    for (const [button, name] of [
      [inbox, "inbox"],
      [sent, "sent"],
    ]) {
      if (folder === name) button.setAttribute("aria-current", "page");
      else button.removeAttribute("aria-current");
    }
    title.textContent = folder === "sent" ? sentText : inboxText;
    filter.setAttribute("aria-pressed", String(unread));
    filter.hidden = folder === "sent";
  }
  function clearDetail(label = items.length ? t("选择一封邮件", "Select a message") : "") {
    readRev++;
    current = null;
    shell.dataset.detail = "false";
    options.onDetail?.(false);
    pane.replaceChildren(blank(label, "mail"));
    highlight();
  }
  function highlight() {
    for (const row of rows.querySelectorAll(".row"))
      row
        .querySelector(".open")
        .setAttribute("aria-current", String(row.dataset.id === current?.id && !draft));
    const at = items.findIndex((m) => m.id === current?.id);
    prev.disabled = at < 1;
    next.disabled = at >= items.length - 1 && !cursor;
  }
  function syncPicks() {
    const chosen = items.filter((m) => picked.has(m.id));
    const box = all.firstChild;
    box.checked = chosen.length > 0 && chosen.length === items.length;
    box.indeterminate = chosen.length > 0 && !box.checked;
    box.disabled = !items.length || working;
    pickedText.textContent = chosen.length
      ? t("已选 " + chosen.length + " 封", chosen.length + " selected")
      : unread
        ? unreadText
        : "";
    const received = folder === "inbox";
    markRead.hidden = !received || !chosen.some((m) => m.unread);
    markUnread.hidden = !received || !chosen.some((m) => !m.unread);
    removePicked.hidden = !chosen.length;
    for (const b of [markRead, markUnread, removePicked]) b.disabled = working;
    for (const row of rows.querySelectorAll(".row")) {
      const on = picked.has(row.dataset.id);
      row.classList.toggle("picked", on);
      row.querySelector("[data-act=pick]").checked = on;
    }
  }
  function markButton(item) {
    const run = () => each([item], () => setUnread(item, !item.unread));
    const b = btn(markText(item), item.unread ? "read" : "unread", run, "icon");
    b.dataset.act = "mark";
    return b;
  }
  function deleteButton(item) {
    const b = btn(deleteText, "trash", () => erase([item]), "icon danger");
    b.dataset.act = "delete";
    return b;
  }
  // Touch screens have no quick actions. There the message itself keeps the focus.
  function focusRow(row, act, options) {
    for (const name of ["open", act]) row?.querySelector(`[data-act="${name}"]`)?.focus(options);
  }
  function rowFor(item) {
    const row = el("div", item.unread ? "row new" : "row");
    row.dataset.id = item.id;
    row.setAttribute("role", "listitem");
    const others = item.to.length - 1;
    const who =
      folder === "sent"
        ? clean(item.to[0]) + (others > 0 ? " +" + others : "")
        : clean(item.fromName || item.from);
    const subject = clean(item.subject) || noSubject,
      label = who + " · " + subject;
    const pick = tick(t("选择 ", "Select ") + label, (on) => {
      if (on) picked.add(item.id);
      else picked.delete(item.id);
      syncPicks();
    });
    const link = el("button", "open");
    link.type = "button";
    link.dataset.act = "open";
    link.title = label;
    link.setAttribute("aria-label", (item.unread ? t("未读 · ", "Unread · ") : "") + label);
    link.append(el("span", "who", who), el("span", "sep", " · "), el("span", "subject", subject));
    link.onclick = () => open(item.id);
    const when = el("time", "", moment(item.at, true));
    when.title = moment(item.at);
    const quick = el("div", "quick");
    quick.append(deleteButton(item));
    if (folder === "inbox") quick.append(markButton(item));
    for (const b of quick.children) b.setAttribute("aria-label", b.title + t("：", ": ") + label);
    row.append(pick, link);
    if (item.attachments) row.append(icon("clip"));
    row.append(when, quick);
    return row;
  }
  // Unchanged rows keep their DOM, so polling does not drop the focus, the hover or the scroll position.
  function renderRows(reset = false) {
    const nodes = items.map((item) => {
      const key = JSON.stringify([folder, item, moment(item.at, true)]);
      let entry = rowCache.get(item.id);
      if (entry?.key !== key) rowCache.set(item.id, (entry = { key, row: rowFor(item) }));
      return entry.row;
    });
    const kept = new Set(items.map((m) => m.id));
    for (const id of rowCache.keys()) if (!kept.has(id)) rowCache.delete(id);
    if (cursor) nodes.push(more);
    else if (!items.length)
      nodes.push(
        blank(
          search.value || unread
            ? t("没有匹配的邮件", "No matches")
            : folder === "sent"
              ? t("还没有发过邮件", "No sent messages")
              : t("暂时没有来信", "No mail yet"),
          folder === "sent" ? "send" : "inbox",
        ),
      );
    const { act } = root.activeElement?.dataset ?? {},
      from = root.activeElement?.closest(".row"),
      shown = [...rows.children],
      at = shown.indexOf(from);
    for (const node of shown) if (!nodes.includes(node)) node.remove();
    nodes.forEach((node, i) => {
      if (rows.children[i] !== node) rows.insertBefore(node, rows.children[i] ?? null);
    });
    // A redrawn row takes its focus back. A removed one passes it to the next row.
    if (at >= 0 && !from.isConnected) {
      const same = nodes.find((node) => node.dataset.id === from.dataset.id);
      focusRow(same ?? nodes[Math.min(at, items.length - 1)], same ? act : "open", {
        preventScroll: true,
      });
    }
    if (reset) rows.scrollTop = 0;
    if (!current && !draft) clearDetail();
    highlight();
    syncPicks();
  }
  async function setUnread({ id }, value) {
    await api("mark", { address: status.address, id, unread: value });
    const listed = items.find((m) => m.id === id);
    if (listed) {
      if (unread && !value) {
        items = items.filter((m) => m.id !== id);
        picked.delete(id);
      } else listed.unread = value;
      renderRows();
    }
    if (current?.id === id && current.folder && !draft) {
      current.unread = value;
      show(current);
    }
  }
  // One message at a time. Stops at the first error or when the mailbox changes hands.
  async function each(chosen, run) {
    if (working || !chosen.length) return;
    const mailbox = status.address;
    working = true;
    listRev++; // Drop a background answer that predates the change.
    syncPicks();
    let done = 0;
    try {
      for (const item of chosen) {
        await run(item);
        if (life.signal.aborted || mailbox !== status.address) return;
        done++;
      }
    } catch (error) {
      notify(
        (chosen.length > 1
          ? t("已完成 " + done + " 封，其余未处理。", done + " done, the rest were left as is. ")
          : "") + (error.message || fallback),
      );
    } finally {
      working = false;
      if (!life.signal.aborted) await refresh("sync");
    }
  }
  const markPicked = (value) =>
    each(
      items.filter((m) => picked.has(m.id) && m.unread !== value),
      (item) => setUnread(item, value),
    );
  async function erase(chosen) {
    if (working || !chosen.length) return;
    const mailbox = status.address;
    const many = chosen.length > 1;
    const ok = await confirmAction(
      many
        ? t(
            "永久删除所选的 " + chosen.length + " 封邮件？",
            "Permanently delete " + chosen.length + " messages?",
          )
        : t("永久删除这封邮件？", "Permanently delete this message?"),
      (many ? "" : (clean(chosen[0].subject) || noSubject) + "\n") +
        t("附件会一并删除，无法恢复。", "Attachments are deleted too. This cannot be undone."),
      t("永久删除", "Delete forever"),
    );
    if (!ok || mailbox !== status.address) return;
    await each(chosen, async ({ id }) => {
      await api("delete", { address: mailbox, id });
      const at = items.findIndex((m) => m.id === id);
      if (current?.id === id) {
        resume = Math.max(at, 0);
        if (draft) current = null;
        else clearDetail();
      }
      picked.delete(id);
      if (at < 0) return;
      items = items.filter((m) => m.id !== id);
      renderRows();
    });
  }
  function lock(reason) {
    if (modal.open) modal.close("cancel");
    modal.replaceChildren();
    bubble.hidden = true;
    bubble.textContent = "";
    items = [];
    cursor = null;
    draft = null;
    picked.clear();
    rowCache.clear();
    search.value = "";
    clearDetail();
    rows.replaceChildren(blank(reason, "inbox", t("可在上方刷新重试", "Use refresh to retry")));
    status = {};
    updateBar();
    syncPicks();
  }
  // "poll" runs in the background and "sync" follows an action. Both keep the reader's place.
  // "reset" starts over at the first page and "append" adds the next one.
  async function refresh(mode = "poll") {
    const poll = mode === "poll";
    if (life.signal.aborted) return;
    if (poll && (loadingList || working || !active || document.hidden)) return;
    const rev = ++listRev;
    loadingList = true;
    reload.disabled = true;
    more.disabled = true;
    rows.setAttribute("aria-busy", "true");
    try {
      const before = status.address;
      const latest = await api("status");
      if (rev !== listRev) return;
      if (before && before !== latest.address) lock(t("邮箱已更换", "Mailbox changed"));
      status = latest;
      updateBar();
      if (!canRead()) {
        const reason = state.textContent;
        lock(reason);
        status = latest;
        updateBar();
        return;
      }
      // Recheck access while composing without replacing a live draft.
      if (draft && poll) return;
      const query = search.value.trim();
      const reset = mode === "reset" || query !== listQuery;
      const append = !reset && mode === "append";
      const { messages, nextCursor } = await api("list", {
        folder,
        unreadOnly: unread,
        limit: 30,
        ...(query ? { query } : {}),
        ...(append && cursor ? { cursor } : {}),
      });
      if (rev !== listRev) return;
      listQuery = query;
      const wasListed = items.some((m) => m.id === current?.id);
      // The cursor is a fixed position, so pages loaded earlier can stay below a fresh first page.
      const last = nextCursor && !reset ? messages.at(-1)?.id : null;
      const seam = last ? items.findIndex((m) => m.id === last) : -1;
      const tail = seam < 0 ? [] : items.slice(seam + 1);
      items = append ? items.concat(messages) : messages.concat(tail);
      if (!tail.length) cursor = nextCursor;
      const listed = new Set(items.map((m) => m.id));
      for (const id of picked) if (!listed.has(id)) picked.delete(id);
      renderRows(reset);
      if (current && !draft) {
        const updated = items.find((m) => m.id === current.id);
        // A local mark can detach the open message until the user starts a new search.
        if ((reset || wasListed) && !updated && !append) clearDetail();
        else if (
          current.folder &&
          updated &&
          (updated.unread !== current.unread || updated.state !== current.state)
        ) {
          Object.assign(current, { unread: updated.unread, state: updated.state });
          show(current);
        }
      }
      if (pendingTarget && !draft) {
        const target = pendingTarget;
        pendingTarget = undefined;
        await open(target);
      } else if (
        !current &&
        !draft &&
        items.length &&
        !options.onDetail &&
        host.clientWidth > 680 &&
        !append
      )
        await open(items[Math.min(resume, items.length - 1)].id, true);
      resume = 0;
    } catch (error) {
      if (rev !== listRev || life.signal.aborted) return;
      if ([401, 403, 409].includes(error.status) || !status.address)
        lock(error.message || fallback);
      else {
        state.textContent = fallback;
        state.className = "status warn";
        compose.disabled = true;
        if (!items.length) rows.replaceChildren(blank(fallback));
        if (!poll) notify(error.message || fallback);
      }
    } finally {
      if (rev === listRev) {
        loadingList = false;
        reload.disabled = false;
        more.disabled = false;
        rows.setAttribute("aria-busy", "false");
      }
    }
  }
  async function abandon() {
    if (!draft) return true;
    if (draft.busy) return false;
    if (
      draft.dirty &&
      !(await confirmAction(
        t("放弃正在编辑的邮件？", "Discard this draft?"),
        t("已写的内容不会保存。", "What you wrote will not be saved."),
        t("放弃草稿", "Discard"),
      ))
    )
      return false;
    draft = null;
    updateBar();
    return true;
  }
  async function change(to, only = false, keepQuery = false) {
    if (!(await abandon())) return;
    folder = to;
    unread = only;
    if (!keepQuery) search.value = "";
    clearTimeout(typing);
    items = [];
    cursor = null;
    resume = 0;
    picked.clear();
    clearDetail();
    tabState();
    syncPicks();
    rows.replaceChildren(waiting());
    await refresh("reset");
  }
  async function step(by) {
    const at = items.findIndex((m) => m.id === current?.id);
    if (by > 0 && at === items.length - 1 && cursor) await refresh("append");
    const item = items[at + by];
    if (!item) return;
    await open(item.id);
    rowCache.get(item.id)?.row.scrollIntoView({ block: "nearest" });
  }
  async function open(id, preview = false) {
    if (typeof id !== "string" || !/^[a-f0-9]{32}$/.test(id) || life.signal.aborted) return;
    if (!canRead()) {
      pendingTarget = id;
      return;
    }
    if (draft && !(await abandon())) return;
    const rev = ++readRev;
    current = { id };
    highlight();
    shell.dataset.detail = "true";
    if (options.onDetail) {
      const actions = el("div", "actions");
      actions.append(backButton());
      pane.replaceChildren(actions, waiting());
      options.onDetail(true);
    } else pane.replaceChildren(waiting());
    try {
      const item = await api("read", { id, limit: 30000 });
      if (rev !== readRev || life.signal.aborted) return;
      current = item;
      show(item);
      if (!preview) onSelect?.(id);
    } catch (error) {
      if (rev !== readRev) return;
      clearDetail(error.message || fallback);
      notify(error.message || fallback);
    }
  }
  async function download(item, file, button) {
    button.disabled = true;
    try {
      const value = await api("attachment", { id: item.id, index: file.index });
      if (life.signal.aborted || current !== item) return;
      const bytes = Uint8Array.from(atob(value.data), (c) => c.charCodeAt(0));
      if (bytes.length !== file.size) throw Error(fallback);
      const url = URL.createObjectURL(new Blob([bytes], { type: "application/octet-stream" }));
      const a = el("a");
      a.href = url;
      a.download = clean(file.name).replace(/[\\/]/g, "_").replace(/^\.+/, "") || "attachment";
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    } catch (error) {
      notify(error.message || fallback);
    } finally {
      button.disabled = false;
    }
  }
  async function cancelDraft() {
    if (!(await abandon())) return;
    if (current?.folder) show(current);
    else clearDetail();
  }
  function backButton() {
    return btn(t("返回列表", "Back"), "back", back, "icon back");
  }
  function back() {
    const row = rowCache.get(current?.id)?.row;
    clearDetail();
    focusRow(row, "open", { preventScroll: true });
  }
  function show(item) {
    // Drawn again when its state changes, so keep the place and the focus.
    const scroll = pane.querySelector(".reader")?.scrollTop ?? 0,
      held = pane.contains(root.activeElement) && root.activeElement.dataset.act;
    const received = item.folder === "inbox";
    const actions = el("div", "actions");
    actions.append(backButton());
    if (received) actions.append(markButton(item));
    actions.append(deleteButton(item), el("span", "grow"));
    if (received) {
      const reply = btn(t("回复", "Reply"), "reply", () => startDraft(item), "outline");
      reply.disabled = !item.replyTo || !status.canSend || status.remaining === 0;
      actions.append(reply);
    }
    const reader = el("div", "reader"),
      article = el("article"),
      meta = el("dl", "meta");
    const line = (label, ...value) => {
      const detail = el("dd");
      detail.append(...value);
      meta.append(el("dt", "", label), detail);
    };
    const name = clean(item.fromName || item.from || "?");
    line(
      t("发件人", "From"),
      el("b", "", name),
      ...(item.fromName && item.fromName !== item.from
        ? [" ", el("span", "muted", clean(item.from))]
        : []),
    );
    line(t("收件人", "To"), item.to.map(clean).join(", "));
    line(t("时间", "Date"), el("time", "", moment(item.at)));
    article.append(el("h1", "title", clean(item.subject) || noSubject), meta);
    if (received && item.replyTo && item.replyTo !== item.from)
      article.append(
        el(
          "p",
          "warning",
          t("回复地址与发件人不同 · ", "Different reply address · ") + clean(item.replyTo),
        ),
      );
    const message = el("div", "message", item.text);
    message.dir = "auto";
    article.append(message);
    if (item.nextOffset != null) {
      const rest = btn(
        t("继续阅读", "Read more"),
        "",
        async () => {
          rest.disabled = true;
          try {
            const part = await api("read", { id: item.id, offset: item.nextOffset, limit: 30000 });
            if (current !== item) return;
            message.append(document.createTextNode(part.text));
            item.text += part.text;
            item.nextOffset = part.nextOffset;
            if (item.nextOffset == null) rest.remove();
          } catch (error) {
            notify(error.message || fallback);
          } finally {
            rest.disabled = false;
          }
        },
        "more",
      );
      article.append(rest);
    }
    if (item.attachments.length) {
      const files = el("div", "attachments");
      for (const file of item.attachments) {
        const button = btn(clean(file.name), "clip", () => download(item, file, button), "file");
        button.append(el("small", "", size(file.size)), icon("down"));
        files.append(button);
      }
      article.append(files);
    }
    if (!received)
      article.append(
        el(
          "p",
          "receipt",
          item.state === "queued"
            ? t(
                "已提交至发件服务器。此状态不代表收件人已收到。",
                "Submitted to the mail server. Delivery is not confirmed.",
              )
            : t("投递结果待确认，请勿重复发送。", "Delivery is unconfirmed. Do not send again."),
        ),
      );
    reader.append(article);
    pane.replaceChildren(actions, reader);
    reader.scrollTop = scroll;
    if (held) actions.querySelector(`[data-act="${held}"]`)?.focus();
    highlight();
  }
  function startDraft(original) {
    if (draft || !status.canSend || status.remaining === 0) return;
    const work = (draft = {
      dirty: false,
      busy: false,
      files: [],
      address: status.address,
      requestId: crypto.randomUUID(),
    });
    readRev++;
    if (!current?.folder) current = null;
    shell.dataset.detail = "true";
    highlight();
    updateBar();
    const actions = el("div", "actions");
    actions.append(
      el("h1", "grow trunc", original ? t("回复邮件", "Reply") : t("写邮件", "New message")),
    );
    const cancel = btn(cancelText, "x", cancelDraft);
    actions.append(cancel);
    const form = el("form", "draft");
    const field = (name, hint, value, readonly) => {
      const line = el("label", "line"),
        input = el("input");
      input.placeholder = hint;
      input.value = value;
      input.readOnly = readonly;
      input.required = true;
      input.autocomplete = "off";
      line.append(el("span", "", name), input);
      form.append(line);
      return input;
    };
    const to = field(
      t("收件人", "To"),
      t("多个地址用逗号分隔", "Separate addresses with commas"),
      original?.replyTo || "",
      !!original,
    );
    const subject = field(
      t("主题", "Subject"),
      t("填写邮件主题", "Subject"),
      original
        ? /^re:/i.test(original.subject)
          ? original.subject
          : "Re: " + original.subject
        : "",
      !!original,
    );
    subject.maxLength = 200;
    if (original && original.replyTo !== original.from)
      form.append(
        el(
          "p",
          "note",
          t(
            "回复地址与原发件人不同，发送前请核对。",
            "Reply address differs from sender. Verify it before sending.",
          ),
        ),
      );
    const message = el("textarea");
    message.placeholder = t("写下邮件正文…", "Write your message…");
    message.setAttribute("aria-label", t("正文", "Message"));
    message.maxLength = 50000;
    message.required = true;
    const files = el("div", "attachments"),
      foot = el("div", "foot"),
      picker = el("input");
    const note = el("p", "note");
    note.setAttribute("role", "alert");
    picker.type = "file";
    picker.multiple = true;
    const submit = btn(t("发送", "Send"), "send", null, "primary");
    submit.type = "submit";
    const attach = btn(t("添加附件", "Attach"), "clip", () => picker.click(), "outline");
    function changed() {
      work.dirty = true;
      note.textContent = "";
    }
    function displayFiles() {
      files.replaceChildren();
      for (const file of work.files) {
        const button = btn(
          clean(file.name),
          "clip",
          () => {
            if (work.busy) return;
            work.files = work.files.filter((other) => other !== file);
            displayFiles();
            changed();
          },
          "file",
        );
        button.title = t("移除 ", "Remove ") + file.name;
        button.append(el("small", "", size(file.size)), icon("x"));
        files.append(button);
      }
    }
    picker.onchange = () => {
      const chosen = work.files.concat([...picker.files]);
      picker.value = "";
      if (chosen.length > 5 || chosen.reduce((sum, file) => sum + file.size, 0) > 4194304) {
        note.textContent = t(
          "最多添加 5 个附件，合计不能超过 4 MiB。",
          "Up to 5 attachments, 4 MiB total.",
        );
        return;
      }
      work.files = chosen;
      displayFiles();
      changed();
    };
    foot.append(picker, submit, attach, el("span", "muted", "4 MiB"));
    form.append(message, files, note, foot);
    form.oninput = changed;
    form.onsubmit = async (event) => {
      event.preventDefault();
      if (work.busy || draft !== work) return;
      if (!status.canSend || status.remaining === 0) {
        note.textContent = t(
          "暂时无法发信。请保留草稿，刷新后再试。",
          "Sending paused. Keep your draft and refresh.",
        );
        return;
      }
      const recipients = to.value
        .trim()
        .split(/[,，;；\s]+/)
        .filter(Boolean);
      if (
        !recipients.length ||
        recipients.length > 10 ||
        recipients.some((v) => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v))
      ) {
        note.textContent = t(
          "请核对收件地址，每封最多 10 位。",
          "Check the addresses. Up to 10 recipients.",
        );
        return;
      }
      if (!subject.value.trim() || !message.value.trim()) {
        note.textContent = t("请输入主题和正文。", "Enter a subject and message.");
        return;
      }
      if (
        !(await confirmAction(
          t("确认发送给以下地址？", "Send to these addresses?"),
          recipients.join("\n"),
          t("确认发送", "Send"),
          false,
        )) ||
        work !== draft
      )
        return;
      work.busy = true;
      note.textContent = t("正在提交…", "Submitting…");
      for (const control of [submit, attach, cancel, to, subject, message]) control.disabled = true;
      try {
        const attachments = await Promise.all(work.files.map(fileData));
        if (work !== draft || life.signal.aborted) return;
        const receipt = await api(original ? "reply" : "send", {
          ...(original
            ? { to: original.replyTo, id: original.id }
            : { to: recipients, subject: subject.value.trim() }),
          text: message.value,
          address: work.address,
          requestId: work.requestId,
          attachments,
        });
        if (receipt.state !== "queued" || receipt.requestId !== work.requestId)
          throw Error(fallback);
        if (work !== draft || life.signal.aborted) return;
        draft = null;
        notify(t("邮件已提交，可在已发送中查看", "Submitted. See Sent for details."));
        pendingTarget = receipt.id;
        await change("sent");
      } catch (error) {
        note.textContent =
          (error.message || fallback) +
          " " +
          t("若结果不明，请先检查已发送。", "If unsure, check Sent before retrying.");
      } finally {
        work.busy = false;
        for (const control of [submit, attach, cancel, to, subject, message])
          control.disabled = false;
      }
    };
    pane.replaceChildren(actions, form);
    options.onDetail?.(true);
    (original ? message : to).focus();
  }
  function visibility() {
    clearInterval(polling);
    if (!document.hidden && active) {
      refresh();
      polling = setInterval(() => refresh(), 45000);
    }
  }
  document.addEventListener("visibilitychange", visibility, listen);
  rows.addEventListener("keydown", (e) => {
    const by = { ArrowDown: "nextElementSibling", ArrowUp: "previousElementSibling" }[e.key];
    const to = by && e.target.closest(".row")?.[by];
    if (!to?.dataset.id || e.altKey || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    focusRow(to, e.target.dataset.act);
  });
  host.addEventListener(
    "keydown",
    (e) => {
      if (
        e.key === "Escape" &&
        !draft &&
        !modal.open &&
        current &&
        (options.onDetail || host.clientWidth <= 680)
      ) {
        e.stopPropagation();
        back();
      }
    },
    listen,
  );
  updateBar();
  state.textContent = loading;
  tabState();
  clearDetail();
  syncPicks();
  rows.append(waiting());
  visibility();
  return {
    open,
    back() {
      if (modal.open) modal.close("cancel");
      else if (draft) void cancelDraft();
      else if (current) back();
    },
    refresh: () => refresh(),
    setActive(value) {
      if (active === value) return;
      active = value;
      visibility();
    },
    setTheme(theme) {
      shell.className = "shell " + (theme === "dark" || theme === "light" ? theme : "");
    },
    destroy() {
      if (modal.open) modal.close();
      listRev++;
      readRev++;
      clearTimeout(typing);
      clearTimeout(hideToast);
      clearInterval(polling);
      life.abort();
      root.replaceChildren();
    },
  };
}
