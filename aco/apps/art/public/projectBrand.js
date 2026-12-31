import { $, api, button, dialog, esc, icon, mediaURL, toast } from "./common.js";
import { activeBrand, categoryOf, kitGuide, projectLogo } from "./kitData.js";
export { activeBrand, projectLogo } from "./kitData.js";

// Snapshot the approved guide. Editing a kit in another tab must not silently
// change the references a previously configured project sends to a model.
export function brandBadge(doc, draft) {
  if (!doc?.projectBrand) return "";
  const brand = activeBrand(doc, draft);
  const logo = projectLogo(doc, draft);
  return (
    '<div class="skill-token brand-badge">' +
    (logo ? '<img src="' + mediaURL(logo) + '" alt="品牌 Logo">' : icon("Palette", 14)) +
    button("project-brand", "", brand ? brand.title : "本次不使用项目品牌", "", true) +
    button("skip-brand", brand ? "X" : "RotateCcw", brand ? "本次不使用项目品牌" : "恢复项目品牌") +
    "</div>"
  );
}
export function brandMediaPrompt(brand, prompt) {
  if (!brand || prompt.includes(brand.guide)) return prompt;
  const text = prompt + "\n\n项目品牌要求\n" + brand.guide;
  if (text.length > 4000) throw Error("加上项目品牌后描述超过 4000 字，请缩短描述或本次不使用项目品牌。");
  return text;
}

export async function editProjectBrand(state, refresh, selection) {
  const doc = state.doc;
  if (!doc || state.sending) return;
  const modal = dialog(
    "项目品牌",
    '<section class="project-brand"><span>正在读取品牌套件…</span></section>',
    (doc.projectBrand ? button("brand-unset", "Link2Off", "解除关联", "", true) : "") +
      '<span class="spacer"></span>' +
      button("brand-save", "Check", "应用到项目", "primary", true),
  );
  const pane = $(".project-brand", modal);
  const save = $('[data-act="brand-save"]', modal);
  const valid = () => modal.open && pane.isConnected && state.doc === doc;
  function apply(brand) {
    if (!valid() || state.sending) return;
    doc.projectBrand = brand;
    delete state.draft.skipProjectBrand;
    state.session.mark();
    modal.close();
    refresh();
    toast(brand ? "已将品牌要求应用到本项目。" : "已解除项目品牌。");
  }
  const remove = $('[data-act="brand-unset"]', modal);
  if (remove) remove.onclick = () => apply(null);
  save.disabled = true;
  const { items } = await api("api/library").catch(() => ({}));
  if (!valid()) return;
  const list = items?.filter((item) => item.type === "brand" && categoryOf(item) === "brand") ?? [];
  const old = doc.projectBrand;
  if (!list.length && !old) {
    pane.innerHTML =
      "<p>" +
      (items
        ? "还没有品牌套件。可在画布左上角「我的素材」创建品牌套件。"
        : "无法读取品牌套件，请稍后重试。") +
      "</p>" +
      button("manage-assets", "Shapes", "打开我的素材", "secondary", true);
    save.hidden = true;
    $('[data-act="manage-assets"]', pane).onclick = () => {
      modal.close();
      state.sources.select("kits", true).catch((e) => toast(e.message));
    };
    return;
  }
  const choices = old
    ? [
        {
          ...old,
          logo: old.logo ?? list.find((item) => item.id === old.id && item.version === old.version)?.logo,
          snapshot: true,
        },
        ...list.filter((item) => item.id !== old.id || item.version !== old.version),
      ]
    : list;
  pane.innerHTML =
    '<label>品牌套件<select aria-label="项目使用的品牌">' +
    choices
      .map(
        (b, i) =>
          '<option value="' +
          i +
          '">' +
          esc(b.title) +
          (b.snapshot ? " · 当前版本" : old?.id === b.id ? " · 最新版本" : "") +
          "</option>",
      )
      .join("") +
    "</select></label>" +
    '<div class="brand-preview"></div><p>本项目所有页面的对话和图片、视频生成都会使用这份品牌要求。可在输入框内单次停用，或用 @ 指定其他品牌。素材库修改后，可在这里更新版本。</p>';
  const select = $("select", pane);
  const preview = $(".brand-preview", pane);
  let entry;
  function change() {
    const item = choices[select.selectedIndex];
    entry = {
      id: item.id,
      version: item.version,
      title: item.title,
      guide: item.snapshot ? item.guide : kitGuide(item),
    };
    preview.innerHTML =
      "<pre>" +
      esc(entry.guide) +
      "</pre>" +
      (item.logo
        ? '<label><input type="checkbox" ' +
          (old?.logo === item.logo ? "checked" : "") +
          '><img alt="Logo" src="' +
          mediaURL(item.logo) +
          '">生图时同时引用 Logo，局部修改除外</label>'
        : "");
    save.disabled = entry.guide.length > 4000;
    if (save.disabled) toast("品牌要求过长，请先精简至 4000 字。");
  }
  if (selection)
    select.selectedIndex = Math.max(
      0,
      choices.findLastIndex((b) => b.id === selection.id),
    );
  select.onchange = change;
  save.onclick = () =>
    apply({
      ...entry,
      ...($("input", preview)?.checked ? { logo: choices[select.selectedIndex].logo } : {}),
    });
  change();
}
