import { $, $$, api, button, dialog, esc, icon, isVideo, mediaURL, toast } from "./common.js";
import { parseReply } from "./creative.js";
import { tileFor, searchText } from "./collection.js";
import { recipeFor, recipes } from "./recipes.js";
import { cover } from "./skills.js";
import { picture, toBlob, upload } from "./render.js";

const details = new Map([
  [114, "浅紫工具界面，留白与卡片，几何色块"],
  [115, "明亮旅行应用，图片入口和蓝绿色按钮"],
  [119, "深蓝数据面板，细线图表与紧凑信息"],
  [103, "象牙白与咖色，字母组合与纤细线稿"],
  [112, "明亮蓝黄品牌，图形符号与店铺应用"],
  [104, "柔和暖色纸品，精细字标与自然光"],
  [136, "荧光黄与黑色大字，强烈的斜向运动"],
  [139, "深色棚拍，橙金光影与产品细节"],
  [140, "镀铬立体字，冷灰样本与亮色强调"],
]);
function candidates(state, m, query, typed) {
  const skill = recipeFor(m.job.recipe);
  const words = (typed || query)
    .toLowerCase()
    .split(/[\s，、,]+/)
    .filter(Boolean);
  const catalog = recipes.map((s) => ({
    title: s.title,
    art: s.cover,
    detail: details.get(s.cover) ?? s.intro,
    alias: searchText(s),
    source: "内置作品",
  }));
  const library = state.doc.nodes
    .filter((n) => n.kind === "image" && !n.hidden)
    .map((n) => ({
      asset: n.asset,
      title: n.name || "画布图片",
      detail: n.prompt?.slice(0, 120) || n.name || "画布素材",
      source: "当前画布",
    }));
  const seen = new Set();
  return [...library, ...catalog]
    .filter((item) => {
      const key = item.asset ?? item.art;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .map((item) => {
      const name = [item.title, item.detail, item.alias].join(" ").toLowerCase();
      const matches = words.filter((w) => name.includes(w)).length;
      const rank = skill?.explore?.choices.indexOf(item.art) ?? -1;
      return {
        ...item,
        matches,
        score: matches * 3 + (rank >= 0 && !typed ? 100 - rank : item.asset ? 1 : 0),
      };
    })
    .filter((a) => !typed || a.matches)
    .sort((a, b) => b.score - a.score);
}
async function materialize(item) {
  if (item.asset) return item.asset;
  const { file, size, column, row } = tileFor(item.art);
  const img = await picture("templates/" + file + ".webp");
  const w = img.naturalWidth / size,
    h = img.naturalHeight / size;
  const padding = size > 1 ? 3 : 0;
  const c = document.createElement("canvas");
  c.width = w - 2 * padding;
  c.height = h - 2 * padding;
  c.getContext("2d").drawImage(
    img,
    column * w + padding,
    row * h + padding,
    c.width,
    c.height,
    0,
    0,
    c.width,
    c.height,
  );
  return upload(await toBlob(c, "image/webp"));
}

export function showInspiration(state, m) {
  const query = parseReply(m.text).discovery;
  if (!query || m.conversation !== state.chatId || state.sending) return;
  const modal = dialog(
    "查看图片搜索结果",
    `<div class="search-intro"><span title="${esc(query)}">本地检索 · ${esc(query)}</span>
    <label>${icon("Search", 15)}<input type="search" aria-label="查找参考" placeholder="查找参考"></label></div>
    <div class="inspo-sources"><button data-source="suggested" aria-pressed="true">推荐</button><button data-source="project">当前画布</button><button data-source="assets">我的资产</button><div class="spacer"></div>
    <label>${icon("Upload", 14)}上传图片<input type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden multiple></label></div>
    <div class="inspiration-grid"></div><div class="inspo-picks"></div>`,
    `<strong class="selected-count"></strong>${button("prev-ref", "ChevronLeft", "上一组")}${button("next-ref", "ChevronRight", "下一组")}
     <div class="spacer"></div>${button("skip-ref", "", "跳过", "secondary", true)}${button("send-ref", "", "发送", "primary", true)}`,
  );
  modal.dataset.panel = "inspiration";
  const grid = $(".inspiration-grid", modal);
  const input = $("input", modal);
  const selected = new Map();
  const send = $('[data-act="send-ref"]', modal);
  const back = $('[data-act="prev-ref"]', modal);
  const next = $('[data-act="next-ref"]', modal);
  const skip = $('[data-act="skip-ref"]', modal);
  let index = 0,
    rows = [],
    busy = false,
    source = "suggested",
    assets;
  const bar = $(".inspo-sources", modal);
  const picks = $(".inspo-picks", modal);
  const picker = $("input", bar);
  const active = () =>
    modal.open && grid.isConnected && state.doc?.messages.includes(m) && state.chatId === m.conversation;
  const key = (item) => item.asset ?? item.art;
  function render() {
    const typed = input.value.trim().toLowerCase();
    if (source === "assets") {
      rows = (assets ?? []).filter((item) => item.title.toLowerCase().includes(typed));
    } else {
      rows = candidates(state, m, query, typed).filter((item) => source !== "project" || item.asset);
    }
    for (const el of $$("[data-source]", bar)) {
      el.disabled = busy;
      el.setAttribute("aria-pressed", String(el.dataset.source === source));
    }
    picker.disabled = busy || selected.size >= 3;
    picks.innerHTML = [...selected.values()]
      .map(
        (item, i) =>
          `<button data-drop="${i}" title="移除${esc(item.title)}">${item.asset ? `<img alt="" src="${mediaURL(item.asset)}">` : cover(item.art)}${icon("X", 12)}</button>`,
      )
      .join("");
    grid.innerHTML =
      rows
        .slice(index, index + 3)
        .map(
          (
            item,
            i,
          ) => `<button data-inspo="${i}" aria-pressed="${selected.has(key(item))}" aria-label="${esc(item.title)}">
      <div>${item.asset ? `<img alt="" src="${mediaURL(item.asset)}">` : cover(item.art)}<i>${icon("Check", 15)}</i></div>
      <small>${esc(item.source)} · ${esc(item.title)}</small></button>`,
        )
        .join("") ||
      "<p>" + (busy ? "正在读取…" : typed ? "试试其他关键词" : "这里还没有图片，可以上传参考图。") + "</p>";
    $(".selected-count", modal).textContent = selected.size + " 个已选中";
    send.disabled = busy || !selected.size;
    skip.disabled = busy;
    back.disabled = index === 0 || busy;
    next.disabled = index + 3 >= rows.length || busy;
  }
  grid.onclick = (e) => {
    const btn = e.target.closest("[data-inspo]");
    if (!btn || busy) return;
    const item = rows[index + Number(btn.dataset.inspo)];
    if (selected.has(key(item))) selected.delete(key(item));
    else if (selected.size >= 3) return toast("一次可选 3 张参考。");
    else selected.set(key(item), item);
    render();
    $$("[data-inspo]", grid)[Number(btn.dataset.inspo)]?.focus();
  };
  const fromAsset = (id, i) => {
    const n = state.doc.nodes.find((row) => row.asset === id && !row.hidden);
    return {
      asset: id,
      title: n?.name || "素材 " + (i + 1),
      detail: n?.prompt?.slice(0, 120) || "用户选择的参考图",
      source: "我的资产",
    };
  };
  async function loadAssets() {
    const result = await api("api/assets");
    if (!active()) return;
    assets = result.assets.filter((a) => !isVideo(a.id)).map((a, i) => fromAsset(a.id, i));
  }
  bar.onclick = async (e) => {
    const target = e.target.closest("[data-source]");
    if (!target || busy) return;
    index = 0;
    source = target.dataset.source;
    input.value = "";
    if (source !== "assets" || assets) return render();
    busy = true;
    render();
    try {
      await loadAssets();
    } catch (err) {
      toast(err.message);
    } finally {
      busy = false;
      if (active()) render();
    }
  };
  picks.onclick = (e) => {
    const btn = e.target.closest("[data-drop]");
    if (!btn || busy) return;
    selected.delete([...selected.keys()][Number(btn.dataset.drop)]);
    render();
  };
  picker.onchange = async () => {
    const files = [...picker.files];
    picker.value = "";
    if (busy || !files.length) return;
    if (files.length + selected.size > 3) return toast("一次可选 3 张参考。");
    if (files.some((f) => !/^image\/(png|jpeg|webp|gif)$/.test(f.type) || f.size > 10 * 1024 * 1024))
      return toast("请选择 10 MB 内的 PNG、JPEG、WebP 或 GIF 图片。");
    busy = true;
    render();
    try {
      for (const file of files) {
        if (!active()) return;
        const id = await upload(file);
        if (!active()) return;
        selected.set(id, { ...fromAsset(id, selected.size), title: "上传的参考图 " + (selected.size + 1) });
      }
      index = 0;
      source = "assets";
      input.value = "";
      await loadAssets();
    } catch (error) {
      toast(error.message);
    } finally {
      busy = false;
      if (active()) render();
    }
  };
  input.oninput = () => {
    index = 0;
    render();
  };
  next.onclick = () => {
    index += 3;
    render();
  };
  back.onclick = () => {
    index -= 3;
    render();
  };
  const finish = async (skipped) => {
    if (busy || state.sending) return;
    const items = skipped ? [] : [...selected.values()];
    busy = true;
    render();
    try {
      const refs = [...new Set(await Promise.all(items.map(materialize)))];
      if (!active()) return;
      modal.close();
      const prompt =
        (skipped ? "跳过参考图，按原来的要求继续。" : "使用所选参考图，按原来的要求继续。") +
        (state.draft.prompt.trim() ? "\n" + state.draft.prompt.trim() : "");
      await state.answer(m, prompt, {
        refs,
        ignoreRef: true,
        stage: recipeFor(m.job.recipe)?.explore ? "directions" : "continue",
        skill: m.job.recipe ? { id: m.job.recipe, names: items.map((i) => i.title.slice(0, 70)) } : undefined,
        guide: skipped
          ? "本轮已跳过检索。"
          : items.map((i) => i.source + " · " + i.title + " · " + i.detail).join("\n"),
      });
    } catch (error) {
      toast(error.message);
    } finally {
      busy = false;
      if (grid.isConnected) render();
    }
  };
  send.onclick = () => finish(false);
  skip.onclick = () => finish(true);
  render();
}
