import { $, $$, button, dialog, esc, icon, isVideo, thumb, menu, storage, toast } from "./common.js";
import { drawLibrary, fetchLibrary, itemEditor } from "./library.js";
import { groups, recipes, recipeFor, skillPrompt } from "./recipes.js";
import { upload } from "./render.js";
import { enableSources } from "./sourceText.js";
import { searchText, slotsFor, tileFor } from "./collection.js";

export const favorites = () => storage.get("skill-bookmarks", []);
function bookmark(id) {
  const old = favorites();
  storage.set("skill-bookmarks", old.includes(id) ? old.filter((key) => key !== id) : [...old, id]);
}
export function cover(value) {
  const { file, size, column, row } = tileFor(value);
  const cell =
    size > 1
      ? "background-size:" +
        size * 101 +
        "% " +
        size * 101 +
        "%;background-position:" +
        (column * 100) / (size - 1) +
        "% " +
        (row * 100) / (size - 1) +
        "%"
      : "";
  return (
    '<i aria-hidden="true" class="skill-art" style="background-image:url(templates/' +
    file +
    ".webp);" +
    cell +
    '"></i>'
  );
}
function bookmarkIcon(id, detail = false) {
  const active = favorites().includes(id);
  return button(
    "favorite-skill",
    active ? "BookmarkCheck" : "Bookmark",
    active ? "取消收藏" : "收藏技能",
    detail ? "secondary" : "save-recipe",
    detail,
    'data-id="' + id + '" aria-pressed="' + active + '"',
  );
}
function tile(skill) {
  return (
    '<article class="skill-tile"><button data-act="recipe" data-id="' +
    skill.id +
    '" aria-label="' +
    skill.title +
    '">' +
    '<div class="skill-picture">' +
    cover(skill.cover) +
    '<i class="kind">' +
    icon(skill.output === "video" ? "Video" : skill.output === "text" ? "ScrollText" : "Image", 13) +
    '</i><span class="try-skill">试用此技能</span></div><strong>' +
    skill.title +
    "</strong><p>" +
    skill.intro +
    '</p><small><img src="mark.webp" alt=""> PAC Art <b>·</b> ' +
    skill.variants.length +
    " 个模板</small></button>" +
    bookmarkIcon(skill.id) +
    "</article>"
  );
}

// Import metadata as plain text. Never interpret YAML tags, commands, files or URLs.
function markdownSkill(source) {
  const text = source.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const meta = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(text);
  if (!meta) return { prompt: text };
  const value = (key) =>
    meta[1]
      .split("\n")
      .find((s) => s.startsWith(key + ":"))
      ?.slice(key.length + 1)
      .trim()
      .replace(/^["']|["']$/g, "");
  return {
    title: value("name") || value("title"),
    kind: value("kind"),
    prompt: text.slice(meta[0].length).trim() || value("description"),
  };
}

export async function catalog(state) {
  const root = $("#skill-browser");
  const options = (state.skills ??= { tab: 0, group: groups[0], search: "", output: "" });
  const tabs = ["探索", "收藏", "个人"];
  root.innerHTML =
    '<div class="skill-nav"><div class="switch">' +
    tabs.map((label, i) => '<button data-tab="' + i + '">' + label + "</button>").join("") +
    '</div><div class="spacer"></div>' +
    '<label class="skill-search">' +
    icon("Search", 16) +
    '<input type="search" placeholder="搜索技能" aria-label="搜索技能" value="' +
    esc(options.search) +
    '"></label>' +
    button("skill-filter", "SlidersHorizontal", "筛选技能") +
    '</div><div class="skill-groups"></div><div class="skill-grid"></div><div id="saved-list" hidden></div>' +
    '<input id="import-skill" type="file" accept=".md,.txt,.json" hidden>';
  function render() {
    if (!root.isConnected) return;
    const personal = options.tab === 2;
    const query = options.search.trim().toLowerCase();
    const f = $("[data-act=skill-filter]", root);
    f.classList.toggle("on", !!options.output || !!options.collection);
    f.hidden = personal;
    $$("[data-tab]", root).forEach((el, i) => el.classList.toggle("active", options.tab === i));
    const bar = $(".skill-groups", root);
    bar.hidden = options.tab !== 0;
    bar.innerHTML = groups
      .map(
        (g) =>
          '<button data-group="' +
          g +
          '" class="' +
          (g === options.group ? "on" : "") +
          '">' +
          (g === "代码影片" ? "代码成片" : g) +
          "</button>",
      )
      .join("");
    const grid = $(".skill-grid", root);
    grid.hidden = personal;
    $("#saved-list", root).hidden = !personal;
    if (personal) return drawLibrary(state);
    const list = recipes.filter(
      (skill) =>
        (options.tab === 1
          ? favorites().includes(skill.id)
          : options.group === groups[0] || skill.channels.includes(options.group)) &&
        (!options.output || options.output === skill.output) &&
        (!options.collection || !!skill.curated === (options.collection === "curated")) &&
        searchText(skill).replace(/\s+/g, "").includes(query.replace(/\s+/g, "")),
    );
    grid.innerHTML =
      list.map(tile).join("") ||
      '<p class="skill-empty">' +
        (options.tab === 1 && !favorites().length
          ? "收藏常用技能，输入 / 就能找到它们。"
          : "未找到匹配技能，试试其他关键词或分类。") +
        "</p>";
  }
  root.onclick = (e) => {
    const el = e.target.closest("button");
    if (!el) return;
    if (el.dataset.tab !== undefined) options.tab = Number(el.dataset.tab);
    else if (el.dataset.group) options.group = el.dataset.group;
    else if (el.dataset.act === "favorite-skill") bookmark(el.dataset.id);
    else if (el.dataset.act === "skill-filter")
      return menu(
        el,
        [
          ["全部", "Layers", ""],
          ["图片", "Image", "image"],
          ["视频", "Video", "video"],
          ["文本", "ScrollText", "text"],
        ]
          .map((row) => [...row, options.output === row[2]])
          .concat([
            "-",
            ["全部技能", "Layers", "all", !options.collection],
            ["精选技能", "Star", "curated", options.collection === "curated"],
            ["扩展技能", "Plus", "extended", options.collection === "extended"],
          ]),
        (value) => {
          if (value === "all") options.collection = "";
          else if (["curated", "extended"].includes(value)) options.collection = value;
          else options.output = value;
          render();
        },
      );
    else return;
    e.stopPropagation();
    render();
  };
  $(".skill-search input", root).oninput = (e) => {
    options.search = e.target.value;
    render();
  };
  root.addEventListener("refresh-skills", render);
  const file = $("#import-skill", root);
  const more = $("[data-act=skill-more]");
  more.onclick = () =>
    menu(
      more,
      [
        ["手动编写", "Pencil", "new"],
        ["导入技能", "Upload", "import"],
      ],
      (name) => {
        if (name === "new") itemEditor(state, { type: "skill" });
        else {
          file.value = "";
          file.click();
        }
      },
    );
  file.onchange = async () => {
    const data = file.files[0];
    if (!data) return;
    try {
      if (data.size > 32768) throw Error("请选择 32 KB 以内的 Markdown、纯文本或 JSON 技能。");
      const body = await data.text();
      const item = /\.json$/i.test(data.name) ? JSON.parse(body) : markdownSkill(body);
      if (!root.isConnected) return;
      if (
        !item ||
        typeof item.prompt !== "string" ||
        !item.prompt.trim() ||
        item.prompt.length > 3500 ||
        item.prompt.includes("\0")
      )
        throw Error("创作要求应为 1 到 3500 字的文本。");
      itemEditor(state, {
        type: "skill",
        title: String(item.title || data.name.replace(/\.\w+$/, "")).slice(0, 70),
        kind: ["image", "video"].includes(item.kind) ? item.kind : "chat",
        prompt: item.prompt.trim(),
      });
      toast("仅导入文字，请核对创作要求后保存。");
    } catch (error) {
      toast(error instanceof SyntaxError ? "JSON 应包含 title 和 prompt 字段。" : error.message);
    }
  };
  render();
  await fetchLibrary(state);
  render();
}

export function showRecipe(id, start, draft) {
  const skill = recipeFor(id);
  if (!skill) throw Error("找不到这个技能。");
  const [name, tip, , form, placeholder] = skill.labels;
  const old = draft?.skill?.id === id ? draft.skill : null;
  let current = old?.variant ?? 0;
  const input = draft?.prompt ?? "";
  const style = old?.style && input.endsWith("\n\n" + old.style) ? old.style : "";
  const description = style ? input.slice(0, -style.length - 2) : input;
  const showcase = skill.showcase;
  const examples = showcase ? [skill.cover, 111, 112, 103] : [];
  const variants = showcase
    ? `<h3>效果示例</h3><div class="skill-showcase">${cover(examples[0])}</div><div class="sample-rail">${examples.map((v, i) => `<button type="button" data-sample="${i}" aria-label="示例 ${i + 1}" aria-pressed="${i === 0}">${cover(v)}</button>`).join("")}</div>`
    : `<small>${skill.variants.length} 个模板</small><h3>模板</h3><div class="variants">${skill.variants
        .map(
          (v, i) =>
            `<button type="button" data-variant="${i}"><div>${cover(v.image)}<i>${icon("Check", 13)}</i></div>${esc(v.name)}</button>`,
        )
        .join("")}</div>`;
  const required = " <b>*</b>";
  const modal = dialog(
    skill.title,
    `<section class="skill-details"><h2>${esc(skill.title)}</h2>
    <div class="skill-by"><img alt="" src="mark.webp">PAC Art<div class="spacer"></div>${bookmarkIcon(id, true)}</div>
    <p>${esc(skill.intro)}</p>${variants}</section>
    <form class="skill-brief"><h2>开始制作</h2><div class="brief-fields">
    ${showcase ? "" : '<span>当前模板</span><div class="chosen-variant"></div>'}
    <div class="first-files"></div>
    <label>${esc(name)}${skill.optional ? "" : required}<textarea name="brief" rows="${showcase ? 2 : 3}" maxlength="3200" ${skill.optional ? "" : "required"} placeholder="${esc(tip)}">${esc(description)}</textarea></label>
    <div class="other-files"></div>
    ${skill.extra ? `<label>${skill.extra}<textarea name="extra" rows="2" maxlength="500" placeholder="补充希望保留或避免的内容。"></textarea></label>` : ""}
    <label ${showcase ? "hidden" : ""}>${esc(skill.extra ? "视觉呈现方式" : form)}<textarea name="style" rows="2" maxlength="700" placeholder="${esc(placeholder)}">${esc(style)}</textarea></label></div>
    <button class="primary" type="submit" disabled>开始制作</button></form>`,
  );
  modal.dataset.panel = "recipe";
  const details = $(".skill-details", modal);
  const brief = $(".skill-brief", modal);
  const btn = $("button[type=submit]", brief);
  const slots = () => slotsFor(skill, current);
  const groups = Array.from(
    { length: Math.max(1, ...skill.variants.map((_, i) => slotsFor(skill, i).length)) },
    () => [],
  );
  const existing = draft?.refs ?? [];
  // Frame transport is first/last, while the form asks for the final still first.
  for (const [i, id] of existing.entries()) {
    const slot = slots().findIndex(
      (s, j) =>
        groups[j].length < s.max &&
        (s.role === "video") === isVideo(id) &&
        (old?.roles?.[i] ? s.role === old.roles[i] : !(s.role === "end" && existing.length === 2 && i === 0)),
    );
    if (slot >= 0) groups[slot].push(id);
  }
  let uploading = false;
  const assigned = () =>
    slots()
      .flatMap((slot, i) => groups[i].map((asset) => ({ slot, asset })))
      .sort((a, b) => Number(b.slot.role === "start") - Number(a.slot.role === "start"));
  function update() {
    const typed = brief.elements.brief.value.trim();
    const missing = slots().some((s, i) => s.required && !groups[i].length);
    btn.disabled =
      uploading ||
      !!$(".brief-source section:not([hidden])", brief) ||
      missing ||
      (!typed && (!skill.optional || !assigned().length));
    btn.textContent = uploading ? "正在上传…" : "开始制作";
  }
  function field(slot, index) {
    const files = groups[index];
    const clip = slot.role === "video";
    const accept = clip
      ? "video/mp4,video/webm,video/quicktime,.mov"
      : "image/png,image/jpeg,image/webp,image/gif";
    const limit = clip
      ? "最多 " + slot.max + " 段 MP4、MOV 或 WebM，每段最多 96 MB"
      : "最多上传 " + slot.max + " 张，每张不超过 10 MB";
    return `<section class="brief-slot" data-slot="${index}"><span>${esc(slot.name)}${slot.required ? required : ""}</span>
      <div class="brief-images">${files.map((ref, i) => `<div>${thumb(ref, slot.name + " " + (i + 1))}${button("unpin", "X", "移除参考素材", "", false, 'data-index="' + i + '"')}</div>`).join("")}</div>
      <label class="add-brief" tabindex="0" ${files.length >= slot.max ? "hidden" : ""}>${icon("Plus", 22)}点击或拖拽上传<input type="file" ${slot.max > 1 ? "multiple" : ""} hidden accept="${accept}" aria-label="${esc(slot.name)}"></label><small>${limit}${id === "review" ? "，视频与图片合计最多 9 项" : ""}</small></section>`;
  }
  function paint() {
    const before = skill.optional || skill.extra;
    const fields = slots().map(field);
    $(".first-files", brief).innerHTML = before ? fields.shift() : "";
    $(".other-files", brief).innerHTML = fields.join("");
    for (const section of $$(".brief-slot", brief)) {
      const index = Number(section.dataset.slot);
      const drop = $(".add-brief", section);
      const picker = $("input", drop);
      picker.onchange = () => {
        const files = [...picker.files];
        picker.value = "";
        void add(files, index);
      };
      drop.onkeydown = (e) => {
        if (["Enter", " "].includes(e.key)) {
          e.preventDefault();
          picker.click();
        }
      };
      drop.ondragover = (e) => {
        e.preventDefault();
        drop.classList.add("over");
      };
      drop.ondragleave = () => drop.classList.remove("over");
      drop.ondrop = (e) => {
        e.preventDefault();
        e.stopPropagation();
        drop.classList.remove("over");
        void add([...e.dataTransfer.files], index);
      };
      $(".brief-images", section).onclick = (e) => {
        const remove = e.target.closest("button");
        if (!remove) return;
        e.preventDefault();
        e.stopPropagation();
        groups[index].splice(Number(remove.dataset.index), 1);
        paint();
      };
    }
    update();
  }
  function select(index) {
    if (uploading) return;
    current = index;
    const v = skill.variants[index];
    if (!showcase)
      $(".chosen-variant", brief).innerHTML =
        cover(v.image) + "<strong>" + esc(v.name) + "</strong><small>在左侧选择</small>";
    $$("[data-variant]", details).forEach((el, i) => el.setAttribute("aria-pressed", String(i === index)));
    paint();
  }
  details.onclick = (e) => {
    const el = e.target.closest("button");
    if (!el) return;
    if (el.dataset.variant !== undefined) select(Number(el.dataset.variant));
    else if (el.dataset.sample !== undefined) {
      $(".skill-showcase", details).innerHTML = cover(examples[Number(el.dataset.sample)]);
      $$("[data-sample]", details).forEach((b) => b.setAttribute("aria-pressed", String(b === el)));
    } else if (el.dataset.act === "favorite-skill") {
      e.stopPropagation();
      bookmark(id);
      el.outerHTML = bookmarkIcon(id, true);
      $("#skill-browser")?.dispatchEvent(new Event("refresh-skills"));
    }
  };
  enableSources(brief, skill.notes, update, toast);
  select(current);
  brief.oninput = update;
  async function add(files, index) {
    if (uploading || !files.length) return;
    const slot = slots()[index];
    const clip = slot.role === "video";
    uploading = true;
    update();
    try {
      if (files.length + groups[index].length > slot.max || files.length + assigned().length > 9)
        throw Error("超出素材数量限制。");
      for (const file of files) {
        if (!brief.isConnected || !modal.open) return;
        if (
          clip
            ? !/^video\/(mp4|webm|quicktime)$/.test(file.type)
            : !/^image\/(png|jpeg|webp|gif)$/.test(file.type) || file.size > 10 * 1024 * 1024
        )
          throw Error(clip ? "请选择 MP4、MOV 或 WebM 视频。" : "请选择 10 MB 内的 PNG、JPEG、WebP 或 GIF。");
        const asset = await upload(file);
        if (!groups[index].includes(asset)) groups[index].push(asset);
        paint();
      }
    } catch (error) {
      toast(error.message);
    } finally {
      uploading = false;
      update();
    }
  }
  brief.onsubmit = async (e) => {
    e.preventDefault();
    if (btn.disabled) return;
    try {
      const files = assigned();
      const style = brief.elements.style.value.trim();
      const description = brief.elements.brief.value.trim() || "请根据提供的素材制作" + skill.title + "。";
      const prompt = [description, brief.elements.extra?.value.trim(), style].filter(Boolean).join("\n\n");
      skillPrompt(skill, current, prompt, "");
      btn.disabled = true;
      modal.close();
      await start({
        kind: "chat",
        refs: files.map((f) => f.asset),
        prompt,
        skill: {
          id,
          variant: current,
          style,
          roles: files.map((f) => f.slot.role),
          names: files.map((f) => f.slot.name),
        },
        title: description.slice(0, 22) + " · " + skill.title,
      });
    } catch (error) {
      toast(error.message);
      update();
    }
  };
}
