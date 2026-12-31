import { $, api, button, dialog, esc, icon, isVideo, mediaURL, toast } from "./common.js";
import { bounds, layerName, raster, toBlob, upload } from "./render.js";
import { highlightMedia, mountShowcase, workUrl } from "./showcase.js";

const path = "api/works";
const visibility = (value) => `<select aria-label="作品可见范围">
  <option value="private" ${value === "private" ? "selected" : ""}>仅我可见</option>
  <option value="workspace" ${value === "workspace" ? "selected" : ""}>工作区可见</option>
</select>`;
const videoHint = "视频会包含整段画面和原音轨。";
const notify = (err) => toast(err.message || "请稍后重试。");
function counter(text, limit) {
  return text.length + "/" + limit;
}
function restrictTitle(text) {
  return Array.from(text).reduce((s, c) => (s.length + c.length <= 20 ? s + c : s), "");
}
async function copyLink(input) {
  try {
    await navigator.clipboard.writeText(input.value);
    toast("链接已复制");
  } catch {
    input.focus();
    input.select();
    toast("请按 ⌘C 或 Ctrl+C 复制链接。");
  }
}

export async function shareProject(state, run) {
  const doc = state.doc;
  const page = doc.pageId;
  const open = () => doc === state.doc && page === doc.pageId;
  const projectLink = new URL(location.pathname, location.origin);
  projectLink.searchParams.set("pac_target", doc.id);
  projectLink.searchParams.set("art_page", page);
  const box = dialog("分享", "<p>正在读取分享设置…</p>");
  box.dataset.panel = "art-share";
  const current = () => open() && box.open && box.dataset.panel === "art-share";
  let work;
  async function load() {
    const result = await api(path + "?project=" + encodeURIComponent(doc.id));
    work = result.works.find((item) => item.page === page);
  }
  try {
    await load();
  } catch (e) {
    if (current()) box.close();
    throw e;
  }
  if (!current()) return;
  function draw(tab = "share") {
    if (!open()) return;
    const isShare = tab === "share";
    const shared = work?.visibility === "workspace";
    const link = work ? workUrl(work.id) : projectLink.href;
    const ui = dialog(
      "分享",
      `<div class="art-share-tabs" role="tablist" aria-label="分享方式">
        <button role="tab" data-tab="share" aria-selected="${isShare}">分享</button>
        <button role="tab" data-tab="publish" aria-selected="${!isShare}">发布</button></div>
      ${
        isShare
          ? `<div class="art-share-link"><input aria-label="分享链接" readonly value="${esc(link)}"></div>
      <div class="work-access">${icon(shared ? "UsersRound" : "Lock", 16)}${visibility(work?.visibility || "private")}
        <span class="spacer"></span>${button("copy-link", "Link2", "复制链接", "primary", true)}</div>
      <p>${work ? (shared ? "只有已获授权的 PAC Art 工作区用户能查看选中的作品亮点。" : "作品仅作者可见。") : "这是当前页面的项目链接。复制链接不会授予访问权限。"}</p>
      <div class="work-options">${work ? '<a href="' + esc(link) + '" target="_blank" rel="noopener">查看只读作品</a>' : ""}
        <button data-act="export-copy">${icon("Download", 14)}导出作品</button></div>`
          : `<div class="publish-invite">${work ? highlightMedia(work.highlights[work.cover]) : icon("GalleryHorizontalEnd", 38)}
          <h3>${work ? esc(work.title) : "发布到作品集"}</h3>
          <p>${work ? "已固定 " + work.highlights.length + " 个亮点" : "选择封面和亮点以发布"}</p></div>
        <div class="work-options">${work ? "<button data-withdraw>撤回作品</button>" : ""}
          <button data-publish class="primary">${work ? "编辑发布" : "去发布"}</button></div>`
      }`,
    );
    ui.dataset.panel = "art-share";
    for (const btn of ui.querySelectorAll("[role=tab]")) {
      btn.onclick = () => {
        draw(btn.dataset.tab);
        $("[role=tab][aria-selected=true]", ui).focus();
      };
      btn.onkeydown = (e) => {
        if (["ArrowLeft", "ArrowRight"].includes(e.key)) {
          e.preventDefault();
          $("[role=tab][aria-selected=false]", ui).click();
        }
      };
    }
    const editor = (scope) =>
      editWork(state, work, scope, (saved) => {
        if (saved) work = saved;
        draw(saved ? "share" : "publish");
      });
    if (!isShare) {
      $("[data-publish]", ui).onclick = () => editor(work?.visibility || "workspace");
      const remove = $("[data-withdraw]", ui);
      if (remove)
        remove.onclick = async () => {
          if (!remove.dataset.ready) {
            remove.dataset.ready = "yes";
            remove.textContent = "确认撤回并停用链接";
            return;
          }
          remove.disabled = true;
          try {
            await api(path + "/" + work.id, { method: "DELETE", data: { version: work.version } });
            work = null;
            if (current()) draw("publish");
            toast("作品已撤回，源项目已保留。");
          } catch (e) {
            notify(e);
            remove.disabled = false;
          }
        };
      return;
    }
    const input = $("[aria-label=分享链接]", ui);
    input.onclick = () => input.select();
    $('[data-act="export-copy"]', ui).onclick = () => {
      ui.close();
      run("export").catch(notify);
    };
    $('[data-act="copy-link"]', ui).onclick = async () => {
      try {
        await state.session.flush();
        if (!current()) return;
        await copyLink(input);
      } catch (e) {
        notify(e);
      }
    };
    const scope = $("select", ui);
    scope.onchange = async () => {
      if (!work || scope.value === "workspace") return editor(scope.value);
      scope.disabled = true;
      try {
        await state.session.flush();
        if (!current()) return;
        work = await api(path + "/" + work.id, {
          method: "PUT",
          data: { ...work, sourceVersion: doc.version, visibility: "private" },
        });
        if (current()) draw();
      } catch (e) {
        notify(e);
        if (current()) draw();
      }
    };
  }
  draw();
}

// Only render deliberate selections. A rasterized image seals the user's crop
// and hides source metadata. Video is always described as the full clip.
function candidates(state) {
  const list = structuredClone(state.canvas.visible());
  const selected = state.canvas.picked().map((n) => n.id);
  const result = [];
  const still = list.filter((n) => n.kind !== "video");
  if (still.length > 1) result.push({ name: "当前页面", nodes: still, area: bounds(still) });
  if (selected.length > 1) {
    const picked = still.filter((n) => selected.includes(n.id));
    if (picked.length && picked.length !== still.length)
      result.unshift({ name: "选中图层", nodes: picked, area: bounds(picked) });
  }
  const each = list.map((n) => {
    const group =
      n.kind === "frame"
        ? list.filter((item) => item.kind !== "video" && (item === n || state.canvas.contained(n, item)))
        : [n];
    return {
      name: layerName(n),
      id: n.id,
      nodes: group,
      area: bounds([n]),
      ...(n.kind === "video" && { asset: n.asset }),
    };
  });
  if (selected.length === 1) {
    const i = each.findIndex((x) => x.id === selected[0]);
    if (i >= 0) result.unshift(...each.splice(i, 1));
  }
  return [...result, ...each];
}
async function materialize(item, max) {
  if (item.blob || item.asset) return item;
  const { nodes, area } = item;
  const surface = await raster(nodes, { area, scale: Math.min(1, max / Math.max(1, area.w, area.h)) });
  const blob = await toBlob(surface, "image/webp");
  return { blob, w: surface.width, h: surface.height };
}

function editWork(state, work, scope, back) {
  const doc = state.doc,
    page = doc.pageId;
  const choices = candidates(state);
  const selected =
    work?.highlights.map((h, i) => ({ ...h, name: "已发布 " + (i + 1) })) || choices.slice(0, 1);
  const draft = {
    title: work?.title ?? restrictTitle(doc.title),
    description: work?.description || "",
    visibility: scope,
    remix: work?.remix ?? true,
    cover: work?.cover || 0,
  };
  const urls = new Set();
  const urlFor = (blob) => {
    const link = URL.createObjectURL(blob);
    urls.add(link);
    return link;
  };
  let cursor = 0,
    busy = false,
    closed = false;
  const alive = () => !closed && state.doc === doc && doc.pageId === page && modal.open;
  const modal = $("#modal");
  function release() {
    for (const url of urls) URL.revokeObjectURL(url);
    urls.clear();
    closed = true;
    modal.removeEventListener("close", release);
  }
  modal.addEventListener("close", release, { once: true });
  async function thumb(item) {
    if (item.src) return item;
    if (item.asset) {
      item.src = mediaURL(item.asset);
      return item;
    }
    const data = await materialize(item, 460);
    if (alive() && !item.src) item.src = urlFor(data.blob);
    return item;
  }
  function render() {
    dialog(
      "发布",
      `<div class="publish-layout">
      <section class="publish-art"><div class="publish-hero" aria-label="封面预览"></div>
      <div class="publish-side-head"><strong>固定亮点</strong><output aria-live="polite"></output></div>
      <p>选择亮点，点击缩略图设为封面。亮点将展示在作品集页面。</p>
      <div class="publish-picked"></div>
      <div class="publish-side-head"><strong>从画布选择</strong>
        <span class="spacer"></span><button data-prev aria-label="上一组">${icon("ChevronLeft", 16)}</button>
        <button data-next aria-label="下一组">${icon("ChevronRight", 16)}</button></div>
      <div class="publish-grid"></div></section>
      <section class="publish-info">
        <label>标题 <output></output><input class="full-input" name="title" maxlength="20" value="${esc(draft.title)}" aria-label="标题"></label>
        <label>描述 <output></output><textarea class="full-input" name="description" maxlength="50" placeholder="简要描述你的作品" rows="4">${esc(draft.description)}</textarea></label>
        <h3>权限设置</h3><div class="work-access">${visibility(draft.visibility)}</div>
        <label class="publish-remix">允许他人二次创作<input type="checkbox" ${draft.remix ? "checked" : ""}></label>
        <p class="publish-note"></p><div class="publish-error" role="alert"></div>
      </section></div>`,
      `<button data-back class="secondary">返回</button><span class="spacer"></span>
        <button data-preview class="secondary">预览</button><button data-confirm class="primary">${work ? "更新发布" : "发布"}</button>`,
    );
    modal.dataset.panel = "art-publish";
    const spec = $(".publish-info", modal);
    for (const field of spec.querySelectorAll("[maxlength]")) {
      field.oninput = () => {
        draft[field.name] = field.value;
        $("output", field.parentElement).textContent = counter(field.value, field.maxLength);
        validate();
      };
      field.oninput();
    }
    $("select", spec).onchange = (e) => {
      draft.visibility = e.target.value;
      validate();
    };
    $("[type=checkbox]", spec).onchange = (e) => {
      draft.remix = e.target.checked;
    };
    $("[data-back]", modal).onclick = () => {
      release();
      back();
    };
    $("[data-prev]", modal).onclick = () => {
      cursor = Math.max(0, cursor - 8);
      gallery();
    };
    $("[data-next]", modal).onclick = () => {
      cursor += 8;
      gallery();
    };
    $("[data-preview]", modal).onclick = () => submit(false);
    $("[data-confirm]", modal).onclick = () => submit(true);
    gallery();
    picked();
  }
  function validate() {
    const disabled = busy || !draft.title.trim() || !selected.length || selected.some((s) => s.broken);
    for (const b of modal.querySelectorAll("[data-preview],[data-confirm]")) b.disabled = disabled;
    $(".publish-note", modal).textContent =
      (draft.visibility === "workspace" ? "仅限已获授权的工作区用户查看。" : "作品仅你可见。") +
      "不包含对话、提示词或未选择的页面。" +
      (selected.some((h) => h.asset && isVideo(h.asset)) ? videoHint : "");
  }
  function picture(host, item) {
    thumb(item)
      .then((h) => {
        if (host.isConnected && alive()) host.innerHTML = highlightMedia(h);
      })
      .catch(() => {
        if (host.isConnected && alive()) {
          host.textContent = "无法读取";
          item.broken = true;
          if ($(".publish-note", modal)) validate();
        }
      });
  }
  function gallery() {
    const grid = $(".publish-grid", modal);
    grid.replaceChildren();
    $("[data-prev]", modal).disabled = cursor === 0;
    $("[data-next]", modal).disabled = cursor + 8 >= choices.length;
    if (!choices.length) grid.textContent = "当前页面还没有可发布的内容。";
    for (const item of choices.slice(cursor, cursor + 8)) {
      const b = document.createElement("button");
      b.setAttribute("aria-label", item.name);
      b.title = item.name;
      b.setAttribute("aria-pressed", String(selected.includes(item)));
      b.innerHTML = "<i></i><span>" + esc(item.name) + "</span>";
      grid.append(b);
      picture($("i", b), item);
      b.onclick = () => {
        if (busy) return;
        const index = selected.indexOf(item);
        if (index >= 0) return drop(index);
        if (selected.length >= 12) return toast("最多固定 12 个亮点。");
        selected.push(item);
        picked();
        gallery();
      };
    }
  }
  function drop(i) {
    if (busy) return;
    selected.splice(i, 1);
    if (draft.cover >= i) draft.cover = Math.max(0, draft.cover - 1);
    picked();
    gallery();
  }
  function picked() {
    const target = $(".publish-picked", modal);
    const hero = $(".publish-hero", modal);
    hero.textContent = "预览";
    target.replaceChildren();
    $(".publish-side-head output", modal).textContent = selected.length + " / 12";
    if (selected.length) {
      const frame = document.createElement("div");
      hero.replaceChildren(frame);
      picture(frame, selected[draft.cover]);
    }
    selected.forEach((h, i) => {
      const cell = document.createElement("div");
      cell.innerHTML = `<button aria-label="设为封面 ${i + 1}" aria-pressed="${draft.cover === i}"><i></i>${draft.cover === i ? "<span>封面</span>" : ""}</button>
        <button aria-label="移除亮点 ${i + 1}">${icon("X", 12)}</button>`;
      target.append(cell);
      picture($("i", cell), h);
      cell.firstElementChild.onclick = () => {
        if (!busy) {
          draft.cover = i;
          picked();
        }
      };
      cell.lastElementChild.onclick = () => drop(i);
    });
    validate();
  }
  async function submit(publish) {
    if (busy || !alive()) return;
    busy = true;
    validate();
    const root = $(".publish-layout", modal);
    root.inert = true;
    $("[data-back]", modal).disabled = true;
    const main = $(publish ? "[data-confirm]" : "[data-preview]", modal);
    const label = main.textContent;
    main.textContent = publish ? "正在发布…" : "正在准备…";
    try {
      await state.session.flush();
      if (!alive()) return;
      const sourceVersion = doc.version;
      const highlights = [];
      for (const item of selected) {
        if (!alive()) return;
        if (item.asset) {
          highlights.push({
            asset: item.asset,
            w: item.w || Math.max(1, Math.round(item.area.w)),
            h: item.h || Math.max(1, Math.round(item.area.h)),
          });
        } else {
          item.full ||= await materialize(item, 2560);
          if (!alive()) return;
          const { blob, w, h } = item.full;
          if (publish) highlights.push({ asset: await upload(blob), w, h });
          else {
            item.preview ||= urlFor(blob);
            highlights.push({ src: item.preview, blob, w, h, asset: "preview.webp" });
          }
        }
      }
      if (!alive()) return;
      if (!publish) {
        dialog(
          "预览",
          '<section class="publish-preview"></section>',
          '<button class="primary" data-return>返回编辑</button>',
        );
        modal.dataset.panel = "art-preview";
        mountShowcase($(".publish-preview", modal), { ...draft, highlights }, true);
        $("[data-return]", modal).onclick = render;
        return;
      }
      if (sourceVersion !== doc.version) throw Error("画布已更新，请重新打开发布面板。");
      const saved = await api(work ? path + "/" + work.id : path, {
        method: work ? "PUT" : "POST",
        data: { ...draft, highlights, version: work?.version || 0, sourceVersion, project: doc.id, page },
      });
      if (!alive()) return;
      release();
      back(saved);
      toast("作品已保存到个人主页。");
    } catch (e) {
      if (alive() && root.isConnected) $(".publish-error", modal).textContent = e.message;
    } finally {
      busy = false;
      if (alive() && root.isConnected) {
        root.inert = false;
        $("[data-back]", modal).disabled = false;
        main.textContent = label;
        validate();
      }
    }
  }
  render();
}
