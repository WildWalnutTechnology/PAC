import { $, api, button, dialog, esc, thumb, toast, uid } from "./common.js";
import { bounds, layerName, raster } from "./render.js";
import { categories, categoryOf, kitMedia, newKit, section, maxSections, maxFiles } from "./kitData.js";
import { flushKits } from "./kits.js";
import { storeImage } from "./imageTools.js";

const options = (rows) =>
  rows.map(([id, title]) => '<option value="' + esc(id) + '">' + esc(title) + "</option>").join("");

export async function saveToKit(state, node) {
  const { doc } = state;
  const identity = node.asset;
  const label = layerName(node).trim().slice(0, 120) || "画布素材";
  const video = node.kind === "video";
  const vector = node.vector;
  await flushKits(state);
  if (doc !== state.doc || !doc.nodes.includes(node)) return;
  const modal = dialog(
    "保存到我的资产",
    '<div class="canvas-save-kit"><div class="save-kit-image">' +
      thumb(identity, label) +
      "</div>" +
      '<form><label>分类<select name="category">' +
      options(Object.entries(categories).map(([key, item]) => [key, item.name])) +
      "</select></label>" +
      '<label>存入套件<select name="target"></select></label>' +
      '<label>套件名称<input name="title" maxlength="70" required value="' +
      esc(label.slice(0, 70)) +
      '"></label>' +
      '<label>素材名称<input name="entry" maxlength="120" value="' +
      esc(label) +
      '" required></label>' +
      '<label class="image-loop"><input type="checkbox" name="logo">设为品牌标志</label>' +
      "<small>" +
      (vector ? "保留矢量原件，可再次下载 SVG。" : "保存原始文件，保留画布上的当前版本。") +
      "</small></form></div>",
    button("cancel-kit", "", "取消", "secondary", true) +
      button("save-kit", "Bookmark", "保存", "primary", true),
  );
  modal.dataset.panel = "canvas-save-kit";
  const form = $(".canvas-save-kit form", modal),
    save = $("[data-act=save-kit]", modal);
  const { category, target, title, entry, logo } = form.elements;
  const active = () => modal.open && form.isConnected && doc === state.doc;
  const cancel = $("[data-act=cancel-kit]", modal);
  cancel.onclick = () => modal.close();
  save.disabled = true;
  let kits;
  try {
    const { items } = await api("api/library");
    if (!active()) return;
    kits = items.filter((item) => item.type === "brand");
  } catch (error) {
    if (active()) {
      modal.close();
      toast(error.message);
    }
    return;
  }
  const chosen = () => kits.find((item) => item.id === target.value);
  function refresh() {
    const item = chosen();
    const allowed = category.value === "brand" && !video && !item?.logo;
    title.parentElement.hidden = title.disabled = !!item;
    logo.parentElement.hidden = logo.disabled = !allowed;
    logo.checked = !!(allowed && vector);
    entry.parentElement.hidden = entry.disabled = logo.checked;
  }
  category.onchange = () => {
    const rows = kits.filter((item) => categoryOf(item) === category.value);
    target.innerHTML = options([...rows.map((item) => [item.id, item.title]), ["", "新建套件"]]);
    refresh();
  };
  target.onchange = refresh;
  logo.onchange = () => {
    entry.parentElement.hidden = entry.disabled = logo.checked;
  };
  category.onchange();
  save.disabled = false;
  form.onsubmit = (e) => {
    e.preventDefault();
    save.click();
  };
  save.onclick = async () => {
    if (save.disabled || !form.reportValidity() || !active()) return;
    try {
      if (
        !doc.nodes.includes(node) ||
        identity !== node.asset ||
        JSON.stringify(node.vector) !== JSON.stringify(vector)
      )
        throw Error("原图层已更改，请重新选择。");
      const existing = chosen();
      const item = existing
        ? structuredClone(existing)
        : { ...newKit(category.value), title: title.value.trim() };
      item.kit ??= newKit(category.value).kit;
      if (!item.title || (!logo.checked && !entry.value.trim())) throw Error("请填写套件和素材名称。");
      if (kitMedia(item).some((m) => m.asset === identity)) throw Error("这份素材已在套件中。");
      const groups = item.kit.sections;
      const asLogo = !logo.disabled && logo.checked;
      if (asLogo && item.logo) throw Error("该品牌已有标志，请先在套件中更换。");
      const type = asLogo ? "logo" : video ? "video" : "image";
      let group =
        groups.find((g) => g.type === type) ?? (!asLogo && groups.find((g) => g.type === "reference"));
      if (!group) {
        if (groups.length >= maxSections) throw Error("该套件分组已满。");
        group = section(type, category.value);
        groups.push(group);
      }
      if (asLogo) {
        item.logo = identity;
        if (vector) item.logoVector = vector;
      } else {
        if (groups.reduce((sum, g) => sum + g.items.length, 0) >= maxFiles)
          throw Error("该套件已满，请选择其他套件。");
        group.items.push({ name: entry.value.trim(), asset: identity, ...(vector && { vector }) });
      }
      save.disabled = true;
      const row = await api("api/library" + (existing ? "/" + item.id : ""), {
        method: existing ? "PUT" : "POST",
        data: item,
      });
      if (!active()) return;
      state.library = [row, ...state.library.filter((m) => m.id !== row.id)];
      modal.close();
      toast("已保存到「" + row.title + "」。");
      state.kitSession?.sync().catch((e) => toast(e.message));
    } catch (error) {
      if (active()) toast(error.status === 409 ? "套件在其他窗口更新了，请关闭后重新选择。" : error.message);
    } finally {
      if (active()) save.disabled = false;
    }
  };
}

export function flattenSelection(state, selected) {
  const { canvas, doc } = state;
  const frames = selected.filter((n) => n.kind === "frame");
  const nodes = canvas
    .visible()
    .filter((n) => selected.includes(n) || frames.some((frame) => canvas.contained(frame, n)));
  if (nodes.length < 2) return toast("请至少选择两个可见图层。");
  const area = bounds(nodes);
  if (area.w > 32768 || area.h > 32768) throw Error("选区过大，请缩小选区再合并。");
  const before = JSON.stringify(doc.nodes),
    page = doc.pageId;
  const scale = Math.min(1, 4096 / Math.max(area.w, area.h));
  const keep =
    frames.length ||
    nodes.some((n) => n.locked || n.kind === "video" || n.boardOf || n.prototypeOf || n.reportOf);
  const modal = dialog(
    "合并为图片",
    '<div class="flatten-dialog">' +
      "<p>将 " +
      nodes.length +
      " 个可见图层合并为一张 " +
      Math.ceil(area.w * scale) +
      " × " +
      Math.ceil(area.h * scale) +
      " 的透明底图片。</p>" +
      (nodes.some((n) => n.kind === "video") ? "<p>视频只保留静态画面。</p>" : "") +
      '<label><input type="checkbox" checked ' +
      (keep ? "disabled" : "") +
      ">保留原图层，另存一张图片</label>" +
      "<small>" +
      (keep
        ? "选区包含画板、视频、锁定图层或关联内容，将保留原图层。"
        : "取消勾选后合并结果将替换选中图层，位于原选区最高一层。可以撤销。") +
      "</small></div>",
    button("cancel-merge", "", "取消", "secondary", true) +
      button("apply-merge", "Layers", "合并", "primary", true),
  );
  modal.dataset.panel = "flatten";
  const confirm = $("[data-act=apply-merge]", modal),
    copy = $(".flatten-dialog input", modal);
  const active = () => confirm.isConnected && modal.open && state.doc === doc;
  const unchanged = () => doc.pageId === page && JSON.stringify(doc.nodes) === before && !canvas.busy();
  $("[data-act=cancel-merge]", modal).onclick = () => modal.close();
  confirm.onclick = async () => {
    if (confirm.disabled || !active()) return;
    confirm.disabled = copy.disabled = true;
    let image;
    try {
      if (!unchanged()) throw Error("画布已更改，请重新选择。");
      if (copy.checked && doc.nodes.length >= 600) throw Error("画布已满，请先减少图层数量。");
      image = await raster(nodes, { area, scale });
      if (!active()) return;
      const asset = await storeImage(image);
      if (!active()) return;
      if (!unchanged()) throw Error("画布已更改，请重新选择。");
      const merged = { kind: "image", name: "合并图片", id: uid(), asset, ...area };
      if (keep || copy.checked) canvas.add([merged]);
      else
        canvas.mutate(() => {
          const top = nodes.at(-1);
          doc.nodes = doc.nodes.flatMap((n) => (n === top ? [merged] : nodes.includes(n) ? [] : [n]));
          canvas.select([merged.id]);
        });
      modal.close();
    } catch (error) {
      if (active()) toast(error.message);
    } finally {
      if (image) image.width = image.height = 0;
      if (active()) {
        confirm.disabled = false;
        copy.disabled = !!keep;
      }
    }
  };
}
