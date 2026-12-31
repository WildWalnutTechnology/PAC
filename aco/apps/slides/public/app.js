import { searchText, ui, uiLocale, translateShell } from "./i18n.js";
import { glyph } from "./icons.js";
import { announcePhoneNavigation, phone, phoneLibrary } from "./phone.js";
import { downloadBlob, editor, json, preferLightEditor, request } from "./editor.js";
translateShell();
document.documentElement.dataset.started = "true";

const $ = (id) => document.getElementById(id);
for (const element of document.querySelectorAll("[data-icon]"))
  element.append(glyph(element.dataset.icon));
const names = { all: ui("全部文稿"), stars: ui("已收藏"), trash: ui("回收站") };
const titles = {
  blank: ui("未命名演示文稿"),
  proposal: ui("设计提案"),
  progress: ui("项目进展"),
  research: ui("研究简报"),
};
let view = "all",
  files = [],
  trash = [],
  author = "",
  sharedPath = null,
  phonePhase = "loading",
  noticeTimer;
const fmt = new Intl.DateTimeFormat(uiLocale, {
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});
const sizeText = (size) =>
  size < 1024 * 1024
    ? Math.max(1, Math.round(size / 1024)) + " KB"
    : (size / 1024 / 1024).toFixed(1) + " MB";
const route = (name) => "api/file/" + encodeURIComponent(name);

function notice(text) {
  clearTimeout(noticeTimer);
  $("notice").textContent = text;
  $("notice").hidden = false;
  noticeTimer = setTimeout(() => {
    $("notice").hidden = true;
  }, 4200);
}
function error(issue) {
  const message = issue.message || String(issue);
  if (phone && !$("library").hidden && !$("library-status").hidden &&
      $("library-status").firstElementChild.textContent === message) return;
  if (!$("dialog").open) return notice(message);
  const alert = $("dialog-error");
  alert.textContent = message;
  alert.hidden = false;
}
const closeModal = () => $("dialog").close();
function button(label, action, className = "") {
  const element = document.createElement("button");
  element.type = "button";
  element.className = className;
  element.textContent = label;
  element.onclick = async () => {
    element.disabled = true;
    try {
      await action();
    } catch (issue) {
      error(issue);
    } finally {
      element.disabled = false;
    }
  };
  return element;
}
function modal(title, content, actions = []) {
  $("dialog-error").hidden = true;
  $("dialog-title").textContent = title;
  $("dialog-body").replaceChildren(
    typeof content === "string" ? document.createTextNode(content) : content,
  );
  $("dialog-actions").replaceChildren(
    ...actions.map(([label, action, primary]) =>
      button(
        label,
        async () => {
          closeModal();
          await action();
        },
        primary ? "primary" : "",
      ),
    ),
  );
  if (!$("dialog").open) $("dialog").showModal();
}
$("close").onclick = closeModal;
$("dialog").addEventListener("click", (event) => {
  if (event.target === $("dialog")) closeModal();
});
$("dialog-form").onsubmit = (event) => {
  event.preventDefault();
  $("dialog-actions").querySelector(".primary")?.click();
};
const studio = editor({
  notice,
  error,
  modal,
  closeModal,
  backToLibrary: () => {
    if (phone) reportPacContext("");
    return refresh().catch(error);
  },
  author: () => author,
});

// Keep the revision that was taken out for desktop editing. A later upload cannot overwrite a parallel edit.
const checkoutKey = (name) =>
  "pac-slides-checkout/" +
  new URL(".", location.href).pathname.replace(/~s\/[^/]+\//, "") +
  "/" +
  name;
function rememberRevision(name, revision) {
  try {
    if (revision) sessionStorage.setItem(checkoutKey(name), revision);
    else sessionStorage.removeItem(checkoutKey(name));
  } catch {}
}
async function downloadOriginal(name) {
  const response = await request(route(name));
  rememberRevision(name, response.headers.get("ETag"));
  downloadBlob(name, await response.blob());
}
async function uploadVersion(name) {
  let revision;
  try {
    revision = sessionStorage.getItem(checkoutKey(name));
  } catch {}
  if (!revision) {
    const response = await request(route(name), { method: "HEAD" });
    revision = response.headers.get("ETag");
  }
  const root = document.createElement("div");
  root.className = "command-fields";
  const label = document.createElement("label");
  label.textContent = ui("选择编辑后的 {0}", name);
  const picker = document.createElement("input");
  picker.type = "file";
  picker.accept = name.slice(name.lastIndexOf("."));
  label.append(picker);
  root.append(label);
  const submit = button(
    ui("保存新版本"),
    async () => {
      const file = picker.files[0];
      if (!file) {
        picker.click();
        return;
      }
      if (
        file.name.split(".").pop().toLowerCase() !==
        name.split(".").pop().toLowerCase()
      )
        throw Error(ui("请选择相同格式的演示文稿。"));
      try {
        await request(route(name) + "?original=1", {
          method: "PUT",
          headers: { "If-Match": revision },
          body: file,
        });
      } catch (issue) {
        if (issue.status !== 409) throw issue;
        modal(
          ui("文稿已在别处更新"),
          ui("可以把这次修改另存为副本，两个版本都将保留。"),
          [
            [ui("取消"), () => {}],
            [
              ui("另存为副本"),
              async () => {
                const r = await importBlob(name, file, false);
                await refresh();
                notice(ui("已保存 {0}", r.name));
              },
              true,
            ],
          ],
        );
        return;
      }
      rememberRevision(name, null);
      closeModal();
      await refresh();
      notice(ui("已更新 {0}", name));
    },
    "primary field-submit",
  );
  root.append(submit);
  modal(ui("上传新版本"), root);
}
function reportPacContext(name) {
  if (parent === window) return;
  parent.postMessage(
    {
      type: "pac.app.context",
      appId: "pac.slides",
      ...(name ? { target: name, title: name.replace(/\.pptx$/i, "") } : {}),
    },
    "*",
  );
}
function openDocument(name) {
  reportPacContext(name);
  if (/\.(pptm|potm|ppsm|ppt|pps|pot|odp|otp)$/i.test(name)) {
    const macros = /\.(pptm|potm|ppsm)$/i.test(name);
    const actions = [[ui("下载原件"), () => downloadOriginal(name)]];
    if (/\.(ppt|pot|pps)$/i.test(name))
      actions.push([ui("直接打开旧稿"), () => studio.open(name)]);
    actions.push([
      ui("编辑 PPTX 副本"),
      async () => {
        notice(ui("正在准备可编辑副本…"));
        const copy = await json(route(name) + "?editableCopy", "POST");
        await refresh();
        studio.open(copy.name);
      },
      true,
    ]);
    modal(
      macros ? ui("打开含宏的文稿") : ui("打开演示文稿"),
      macros
        ? ui("可编辑幻灯片的 PPTX 副本。原件及其 VBA 项目保存在文稿库。")
        : ui("云电脑会生成可编辑的 PPTX 副本。原文件保存在文稿库。"),
      actions,
    );
  } else studio.open(name);
}

function fileMenu(file) {
  const options = document.createElement("div");
  options.className = "file-options";
  if (phone) {
    const details = document.createElement("small");
    details.textContent = ui("{0} · {1} 修改", sizeText(file.size), fmt.format(file.modified));
    options.append(details);
  }
  const action = (icon, label, fn) => {
    const item = button(label, async () => {
      closeModal();
      await fn();
    }, phone && icon === "trash" ? "destructive" : "");
    if (phone) item.prepend(glyph(icon));
    options.append(item);
  };
  if (phone) action("star", file.starred ? ui("取消收藏") : ui("收藏"), async () => {
    await json(route(file.name), "PATCH", { starred: !file.starred });
    await refresh();
  });
  if (/\.(pptx|potx|ppsx)$/i.test(file.name)) {
    const compact = preferLightEditor(file.name);
    action("layout", compact ? ui("使用完整画布") : ui("使用轻量编辑"), () => studio.open(file.name, !compact));
  }
  action("text", ui("重命名"), () => {
    const label = document.createElement("label");
    label.textContent = ui("文稿名称");
    const input = document.createElement("input");
    input.value = file.name.replace(/\.[^.]+$/, "");
    label.append(input);
    modal(ui("重命名"), label, [
      [ui("取消"), () => {}],
      [
        ui("保存"),
        async () => {
          await json(route(file.name), "PATCH", {
            name:
              input.value.trim() + file.name.slice(file.name.lastIndexOf(".")),
          });
          await refresh();
        },
        true,
      ],
    ]);
    input.select();
  });
  action("copy", ui("创建副本"), async () => {
    const blob = await (await request(route(file.name))).blob();
    await importBlob(file.name, blob, false);
    await refresh();
  });
  action("download", ui("下载原件"), () => downloadOriginal(file.name));
  action("rise", ui("上传新版本"), () => uploadVersion(file.name));
  action("recent", ui("历史版本"), async () => {
    const [history, current] = await Promise.all([
      json(route(file.name) + "?history", "GET"),
      request(route(file.name), { method: "HEAD" }),
    ]);
    const list = document.createElement("div");
    list.className = "versions";
    for (const v of history) {
      const row = document.createElement("div");
      row.className = "version-row";
      const label = document.createElement("span");
      label.textContent = fmt.format(v.saved) + "　" + sizeText(v.size);
      row.append(
        label,
        button(ui("下载"), async () =>
          downloadBlob(
            file.name,
            await (await request(route(file.name) + "?version=" + v.id)).blob(),
          ),
        ),
        button(ui("还原"), async () => {
          await request(route(file.name) + "?restore=" + v.id, {
            method: "POST",
            headers: { "If-Match": current.headers.get("ETag") },
          });
          closeModal();
          await refresh();
          notice(ui("已还原，之前的内容仍在历史版本中。"));
        }),
      );
      list.append(row);
    }
    modal(
      ui("历史版本"),
      history.length ? list : ui("首次保存更改后，原版文稿会出现在这里。"),
    );
  });
  action("trash", ui("移到回收站"), () =>
    modal(ui("移到回收站"), file.name, [
      [ui("取消"), () => {}],
      [
        ui("移到回收站"),
        async () => {
          const response = await request(route(file.name));
          const revision = response.headers.get("ETag");
          await response.body?.cancel();
          await request(route(file.name), {
            method: "DELETE",
            headers: { "If-Match": revision },
          });
          await refresh();
        },
        true,
      ],
    ]),
  );
  modal(file.name, options);
}

function iconButton(icon, label, action, extra = "") {
  const b = button("", action, "quiet " + extra);
  b.append(glyph(icon));
  b.title = label;
  b.setAttribute("aria-label", label);
  return b;
}
// The phone library moves this node out of the document while browsing templates or recent files.
const libraryRows = $("rows");
function render() {
  const q = searchText($("search").value.trim());
  const rows = (view === "trash" ? trash : files).filter(
    (item) => (view !== "stars" || item.starred) && searchText(item.name).includes(q),
  );
  $("heading").textContent = names[view];
  $("new").hidden = view !== "all";
  $("files-title").textContent =
    view === "trash"
      ? ui("已移除的文稿")
      : view === "stars"
        ? ui("收藏的文稿")
        : ui("最近修改");
  document.querySelectorAll("nav button").forEach((b) => {
    if (b.dataset.view === view) b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
  });
  const result = document.createDocumentFragment();
  for (const file of rows) {
    const row = document.createElement("div");
    row.className = "row";
    if (view === "trash") {
      const title = document.createElement("span");
      title.className = "file-label";
      title.textContent = file.name;
      row.append(
        title,
        button(ui("恢复"), async () => {
          const r = await json("api/restore", "POST", { id: file.id });
          await refresh();
          notice(ui("已恢复 {0}", r.name));
        }),
      );
    } else {
      const open = button("", () => openDocument(file.name), "file-open");
      open.title = file.name;
      const title = document.createElement("span");
      title.textContent = file.name;
      open.append(glyph("slides"), title);
      const size = document.createElement("span");
      size.className = "file-size";
      size.textContent = sizeText(file.size);
      const time = document.createElement("time");
      time.dateTime = new Date(file.modified).toISOString();
      time.textContent = fmt.format(file.modified);
      const star = iconButton(
        "star",
        file.starred ? ui("取消收藏") : ui("收藏"),
        async () => {
          await json(route(file.name), "PATCH", { starred: !file.starred });
          await refresh();
        },
        file.starred ? "starred" : "",
      );
      star.setAttribute("aria-pressed", String(file.starred));
      const more = iconButton("more", phone ? ui("{0} 的更多操作", file.name) : ui("更多操作"), () => fileMenu(file));
      if (phone) {
        const info = document.createElement("span");
        info.className = "ppt-file-info";
        const meta = document.createElement("small");
        meta.append(time, " · ", size);
        info.append(title, meta);
        open.append(info);
        row.append(open, star, more);
      } else row.append(open, size, time, star, more);
    }
    result.append(row);
  }
  if (!rows.length && loaded.has(listForView())) {
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.append(
      glyph(
        q
          ? "search"
          : view === "trash"
            ? "trash"
            : view === "stars"
              ? "star"
              : "slides",
      ),
      document.createTextNode(
        q
          ? ui("没有匹配的文稿")
          : view === "trash"
            ? ui("回收站为空")
            : view === "stars"
              ? ui("还没有收藏的文稿")
              : phone ? ui("暂无文稿") : ui("选择上方模板新建，或打开已有的 PPT 文件"),
      ),
    );
    result.append(empty);
  }
  libraryRows.replaceChildren(result);
  renderPhone?.(files, view, phonePhase);
}
// All and Favorites are filters of the same list. Only navigation may join
// an existing read. A mutation or retry must always see a newer response.
const reading = new Map();
const loaded = new Set();
const listForView = () => (view === "trash" ? "trash" : "library");
async function refresh(navigation = false, list = listForView()) {
  if (navigation && reading.has(list)) return;
  const request = json("api/" + list, "GET");
  reading.set(list, request);
  if (phone && phonePhase !== "ready") {
    phonePhase = "loading";
    $("library-status").hidden = true;
    renderPhone(files, view, phonePhase);
  }
  try {
    const response = await request;
    if (reading.get(list) !== request) return;
    if (list === "trash") trash = response;
    else {
      files = response.files;
      author = response.visitor;
      sharedPath = response.sharedPath;
    }
    loaded.add(list);
    if (list === listForView()) {
      phonePhase = "ready";
      $("library-status").hidden = true;
      render();
    }
  } catch (issue) {
    if (reading.get(list) !== request) return;
    if (list === listForView()) {
      if (phone) {
        phonePhase = "failed";
        renderPhone(files, view, phonePhase);
      }
      $("library-status").firstElementChild.textContent = issue.message;
      $("library-status").hidden = false;
      throw issue;
    }
    if (!navigation) throw issue;
  } finally {
    if (reading.get(list) === request) reading.delete(list);
  }
}
let launchPending = true,
  launchRequest;
function reconnect() {
  if (!launchPending) return refresh();
  launchRequest ??= openLaunchTarget().finally(() => {
    launchRequest = null;
  });
  return launchRequest;
}
$("reload-library").onclick = () => reconnect().catch(error);
window.addEventListener("online", () => {
  if (!studio.active()) void reconnect().catch(error);
});
for (const b of document.querySelectorAll("[data-view]"))
  b.onclick = () => {
    if (phone && view !== b.dataset.view) phonePhase = "loading";
    view = b.dataset.view;
    $("search").value = "";
    $("library-status").hidden = true;
    render();
    refresh(true).catch(error);
  };
$("search").oninput = render;
async function create(template) {
  const record = await json("api/library", "POST", {
    template,
    title: titles[template],
    locale: uiLocale,
  });
  studio.open(record.name);
}
const renderPhone = phone
  ? phoneLibrary({
      titles,
      open: openDocument,
      menu: fileMenu,
      create,
      reportError: error,
      request,
      changeView: (next) => document.querySelector('[data-view="' + next + '"]').click(),
    })
  : null;
for (const b of document.querySelectorAll("[data-template]"))
  b.onclick = async () => {
    if (b.disabled) return;
    b.disabled = true;
    try {
      await create(b.dataset.template);
    } catch (issue) {
      error(issue);
    } finally {
      b.disabled = false;
    }
  };
async function importBlob(name, file, open = true, source = "") {
  const params = new URLSearchParams({ name });
  if (source) params.set("source", source);
  const record = await (
    await request("api/import?" + params, { method: "POST", body: file })
  ).json();
  if (open) openDocument(record.name);
  return record;
}
$("import").onclick = () => $("upload").click();
$("upload").onchange = async () => {
  const file = $("upload").files[0];
  $("upload").value = "";
  if (!file) return;
  try {
    await importBlob(file.name, file);
  } catch (issue) {
    error(issue);
  }
};
$("library").addEventListener("dragover", (e) => {
  if (e.dataTransfer.types.includes("Files")) e.preventDefault();
});
$("library").addEventListener("drop", (e) => {
  const file = e.dataTransfer.files[0];
  if (file) {
    e.preventDefault();
    void importBlob(file.name, file).catch(error);
  }
});

function fromPac() {
  return new Promise((resolve, reject) => {
    if (parent === window)
      return reject(
        new Error(ui("请通过 PAC 文件页打开文稿，或选择「打开文件」导入。")),
      );
    const channel = new MessageChannel();
    const timer = setTimeout(() => {
      channel.port1.close();
      reject(new Error(ui("无法取得所选文件，请通过「打开文件」导入。")));
    }, 120000);
    channel.port1.onmessage = (e) => {
      clearTimeout(timer);
      channel.port1.close();
      if (e.data instanceof Blob) resolve(e.data);
      else reject(new Error(ui("请在 PAC 文件页重新选择这份文稿。")));
    };
    parent.postMessage("pac.slides.read-open-file", "*", [channel.port2]);
  });
}
async function openLaunchTarget() {
  await refresh(false, "library");
  const params = new URL(location.href).searchParams;
  const deep = params.get("deck"),
    target = params.get("pac_target") || params.get("target");
  if (deep) openDocument(deep);
  else if (target) {
    const rel = target.replace(/^~\//, "");
    if (
      sharedPath &&
      rel.startsWith(sharedPath + "/") &&
      !rel.slice(sharedPath.length + 1).includes("/") &&
      files.some((f) => f.name === rel.split("/").pop())
    )
      openDocument(rel.split("/").pop());
    else if (!rel.includes("/") && files.some((f) => f.name === rel))
      openDocument(rel);
    else {
      const status = $("library-status");
      status.firstElementChild.textContent = ui("正在从 PAC 读取所选文稿…");
      status.hidden = false;
      try {
        const blob = await fromPac();
        await importBlob(rel.split("/").pop(), blob, true, rel);
        status.hidden = true;
        notice(ui("已打开所选文件的文稿库副本"));
      } catch (issue) {
        status.firstElementChild.textContent = issue.message;
        throw issue;
      }
    }
  }
  launchPending = false;
}
if (parent !== window) {
  window.addEventListener("message", (event) => {
    if (event.source !== parent) return;
    const data = event.data;
    if (!data || typeof data !== "object" || data.type !== "pac.app.navigate") return;
    if (typeof data.target === "string" && data.target) {
      openDocument(data.target);
    } else if (phone && studio.active()) {
      $("back").click();
    } else {
      reportPacContext("");
    }
  });
  parent.postMessage({ type: "pac.app.ready", appId: "pac.slides", navigate: true }, "*");
}
announcePhoneNavigation();
await reconnect().catch(error);
