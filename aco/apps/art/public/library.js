import {
  $,
  $$,
  api,
  ask,
  button,
  dialog,
  esc,
  icon,
  isVideo,
  mediaURL,
  menu,
  select,
  toast,
} from "./common.js";
import { modes } from "./composer.js";
import { categoryOf, kitGuide, kitMedia, kitReferences, canUseKitFiles } from "./kitData.js";
import { isAudio } from "./assetTypes.js";
import { kindOfRef } from "./mediaModels.js";
import { sampleImage, upload } from "./render.js";

const nameOf = (type) => (type === "brand" ? "品牌资料" : "设计技能");
const palette = (values) =>
  '<div class="palette">' +
  values.map((color) => '<i style="background:' + color + '"></i>').join("") +
  "</div>";
function logo(item) {
  const image = item.logo || kitMedia(item).find((m) => !isVideo(m.asset))?.asset;
  return image
    ? '<img src="' + mediaURL(image) + '" alt="">'
    : icon(item.type === "brand" ? "Palette" : modes[item.kind][1], 18);
}
export async function fetchLibrary(state) {
  const { items } = await api("api/library");
  state.library = items;
  return items;
}
export function drawLibrary(state) {
  const el = $("#saved-list");
  if (!el) return;
  const type = state.page === "brand" ? "brand" : "skill";
  const items = state.library.filter(
    (item) =>
      item.type === type &&
      (type !== "brand" || categoryOf(item) === "brand") &&
      (type !== "skill" ||
        (item.title + " " + item.prompt)
          .toLowerCase()
          .includes((state.skills?.search || "").trim().toLowerCase())),
  );
  el.innerHTML =
    '<div class="saved-grid">' +
    items
      .map((item) => {
        const key = 'data-id="' + item.id + '"';
        return (
          '<article><header><div class="saved-logo">' +
          logo(item) +
          "</div><strong>" +
          esc(item.title) +
          "</strong>" +
          button("item-options", "Ellipsis", "更多选项", "", false, key) +
          "</header><p>" +
          esc(item.prompt) +
          "</p><footer>" +
          (item.type === "brand" ? palette(item.palette) : "<small>" + modes[item.kind][0] + "</small>") +
          button("apply-item", "ArrowUpRight", "使用", "secondary", true, key) +
          "</footer></article>"
        );
      })
      .join("") +
    '<button class="add-item" data-act="new-item" data-id="' +
    type +
    '">' +
    icon("Plus", 20) +
    "<strong>新建" +
    nameOf(type) +
    "</strong><small>" +
    (type === "brand" ? "保存标志、配色与视觉风格" : "反复使用一套创作要求") +
    "</small></button></div>";
}
export function savedChoices(state) {
  if (!state.library.length) return "";
  return (
    '<h3>设计技能与素材套件</h3><div class="saved-choices">' +
    state.library
      .map(
        (item) =>
          '<button data-act="apply-item" data-id="' +
          item.id +
          '">' +
          logo(item) +
          "<span>" +
          esc(item.title) +
          "</span></button>",
      )
      .join("") +
    "</div>"
  );
}
export function itemEditor(state, record) {
  const isBrand = record.type === "brand";
  const colors = record.palette || ["#182b37", "#eeeadd", "#ff8343"];
  const field =
    '<label>名称<input class="full-input" name="title" maxlength="70" required placeholder="' +
    (isBrand ? "品牌名称" : "例如 产品宣传海报") +
    '" value="' +
    esc(record.title) +
    '"></label>';
  const brandFields =
    '<div class="brand-row"><label class="upload-logo"><input type="file" name="logo" hidden accept="image/png,image/jpeg,image/webp,image/gif">' +
    '<span class="saved-logo">' +
    (record.logo ? logo(record) : icon("Upload", 18)) +
    "</span>上传标志</label>" +
    button("clear-logo", "X", "移除标志", "", false, record.logo ? "" : "hidden") +
    button("logo-colors", "Pipette", "从标志提取配色", "", false, record.logo ? "" : "hidden") +
    '<div class="spacer"></div><div class="brand-colors"></div>' +
    button("add-color", "Plus", "添加颜色") +
    "</div>";
  const kindField = select(
    "itemKind",
    Object.entries(modes).map(([kind, [name]]) => [kind, name]),
    record.kind ?? "chat",
    "创作模式",
  );
  const modal = dialog(
    (record.id ? "编辑" : "新建") + nameOf(record.type),
    '<form class="item-form">' +
      field +
      (isBrand ? brandFields : "<label>创作模式" + kindField + "</label>") +
      "<label>" +
      (isBrand ? "视觉规范" : "创作要求") +
      '<textarea class="full-input" name="prompt" rows="6" required maxlength="3500" placeholder="' +
      (isBrand
        ? "描述字体、风格、画面偏好和需要避开的元素…"
        : "写下常用的设计流程、构图和交付要求。使用时可继续修改。") +
      '">' +
      esc(record.prompt) +
      "</textarea></label></form>",
    button("done", "", "取消", "secondary", true) + button("save-item", "Check", "保存", "primary", true),
  );
  const form = $("form", modal);
  let logoId = record.logo,
    logoURL;
  const cleanup = () => {
    if (logoURL) URL.revokeObjectURL(logoURL);
  };
  modal.addEventListener("close", cleanup, { once: true });
  if (isBrand) {
    const picker = $("input[name=logo]", form),
      clear = $("[data-act=clear-logo]", form),
      extract = $("[data-act=logo-colors]", form);
    const clearLogo = () => {
      cleanup();
      logoId = undefined;
      picker.value = "";
      clear.hidden = extract.hidden = true;
      $(".saved-logo", form).innerHTML = icon("Upload");
    };
    clear.onclick = clearLogo;
    picker.onchange = () => {
      if (!picker.files[0]) return;
      cleanup();
      logoURL = URL.createObjectURL(picker.files[0]);
      $(".saved-logo", form).innerHTML = '<img alt="品牌标志" src="' + esc(logoURL) + '">';
      clear.hidden = extract.hidden = false;
    };
    const add = $("[data-act=add-color]", form);
    const append = (value) => {
      const group = $(".brand-colors", form);
      const label = document.createElement("label");
      label.innerHTML =
        '<input type="color" aria-label="品牌颜色" value="' +
        value +
        '">' +
        button("remove-color", "X", "移除颜色");
      $("button", label).onclick = () => {
        label.remove();
        add.disabled = false;
      };
      group.append(label);
      add.disabled = group.children.length >= 6;
    };
    add.onclick = () => append("#151515");
    colors.forEach(append);
    extract.onclick = async () => {
      const src = logoURL || mediaURL(logoId);
      extract.disabled = true;
      try {
        const { palette } = await sampleImage(src);
        if (!extract.isConnected || src !== (logoURL || mediaURL(logoId))) return;
        if (!palette.length) return toast("标志没有可提取的颜色。");
        $(".brand-colors", form).replaceChildren();
        palette.forEach(append);
      } catch {
        toast("无法读取标志，请检查图片格式。");
      } finally {
        extract.disabled = false;
      }
    };
  }
  const save = $("[data-act=save-item]", modal);
  save.onclick = async () => {
    if (!form.reportValidity()) return;
    save.disabled = true;
    try {
      const data = {
        type: record.type,
        title: form.elements.title.value.trim(),
        prompt: form.elements.prompt.value.trim(),
      };
      if (isBrand) {
        const file = form.elements.logo.files[0];
        if (file) logoId = await upload(file);
        if (logoId && isVideo(logoId)) throw Error("品牌标志请选择图片。");
        data.logo = logoId;
        data.palette = $$("input[type=color]", form).map((el) => el.value);
      } else data.kind = $("select", form).value;
      if (record.id) data.version = record.version;
      const url = "api/library" + (record.id ? "/" + record.id : "");
      await api(url, { method: record.id ? "PUT" : "POST", data });
      if (save.isConnected) modal.close();
      await fetchLibrary(state);
      if (state.page === "skills" && state.skills && !isBrand) {
        Object.assign(state.skills, { tab: 2, search: "" });
        const input = $(".skill-search input");
        if (input) input.value = "";
        $("#skill-browser")?.dispatchEvent(new Event("refresh-skills"));
      } else drawLibrary(state);
      toast(nameOf(data.type) + (isBrand ? "已保存，可通过 @ 引用。" : "已保存，输入 / 查找。"));
    } catch (error) {
      toast(error.status === 409 ? "资料已有更新，请关闭后重新编辑。" : error.message);
    } finally {
      save.disabled = false;
    }
  };
  form.onsubmit = (e) => {
    e.preventDefault();
    save.click();
  };
  form.elements.title.focus();
}
export function itemOptions(state, anchor, item) {
  menu(
    anchor,
    [
      ["编辑", "Pencil", "edit"],
      ["删除", "Trash2", "remove", "", "danger"],
    ],
    async (action) => {
      if (action === "edit") return itemEditor(state, item);
      if (
        !(await ask(
          "删除" + nameOf(item.type),
          "删除「" + item.title + "」不会改变已有项目。",
          undefined,
          "删除",
        ))
      )
        return;
      await api("api/library/" + item.id, { method: "DELETE", data: { version: item.version } });
      await fetchLibrary(state);
      drawLibrary(state);
    },
  );
}
export function prepareItem(item, draft, media, caps, doc) {
  if (!item) throw Error("找不到这条资料，请刷新后重试。");
  const brand = item.type === "brand";
  const guide = brand ? kitGuide(item) : item.prompt;
  const prompt = [guide, draft.prompt].filter(Boolean).join("\n\n");
  if (prompt.length > 4000) throw Error("合并后的创作要求超过 4000 字，请先缩短描述。");
  const kind = brand ? draft.kind : item.kind;
  const context = brand && categoryOf(item) === "brand" ? null : doc;
  const target = brand ? draft : { kind, refs: draft.refs };
  const available = kitReferences(item, target, context, caps).map((m) => m.asset);
  if (media?.some((id) => !available.includes(id))) throw Error("请重新选择套件中的参考素材。");
  const extra = media ?? available.filter((id) => !isAudio(id));
  const refs = [...draft.refs, ...new Set(extra)];
  if (kind === "image" && refs.some(isVideo)) throw Error("请先从视频中选取参考帧。");
  if (!canUseKitFiles(target, context, caps, extra))
    throw Error("当前模型不支持这组参考素材，请调整类型或数量。");
  if (!brand) return { kind, refs, prompt, personal: item.title };
  const next = {
    ...draft,
    kind,
    refs,
    prompt,
    ...(categoryOf(item) === "brand" && { skipProjectBrand: true }),
  };
  if (kind === "video" && draft.tailOnly) {
    const images = refs.flatMap((asset, index) => (kindOfRef(asset) === "image" ? [index] : []));
    if (images.length === 2) {
      const [first, last] = images;
      [refs[first], refs[last]] = [refs[last], refs[first]];
      delete next.tailOnly;
    }
  }
  return next;
}
