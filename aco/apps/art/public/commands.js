import { canSpeak } from "./talkingData.js";
import { activeMedia, modelFields, changeModel, kindOfRef } from "./mediaModels.js";
import { $, $$, api, clamp, esc, icon, isVideo, thumb, toast } from "./common.js";
import { addRef, compose, modelOptions, newDraft, resizeInput } from "./composer.js";
import { fetchLibrary, prepareItem, itemEditor } from "./library.js";
import { categories, categoryOf, kitMedia } from "./kitData.js";
import { needsKitPicker, pickKit } from "./kits.js";
import { searchText } from "./collection.js";
import { recipes } from "./recipes.js";
import { cover, favorites } from "./skills.js";
import { layerName } from "./render.js";

function commandAt(input) {
  if (input.selectionStart !== input.selectionEnd) return null;
  const prefix = input.value.slice(0, input.selectionStart);
  const m = /(?:^|[\s，、。！？：]|[\u3400-\u9fff])([/@／＠])([^/@＠／\s]{0,36})$/u.exec(prefix);
  if (!m) return null;
  return {
    slash: "/／".includes(m[1]),
    query: m[2].toLowerCase(),
    start: prefix.length - m[2].length - 1,
    end: prefix.length,
  };
}

export function commands(state, details) {
  const popup = $("#suggestions");
  let input,
    range,
    active,
    tab,
    filterTab,
    rows = [],
    sources = [],
    stamp = 0;
  const close = () => {
    stamp++;
    if (popup.matches(":popover-open")) popup.hidePopover();
    input?.removeAttribute("aria-controls");
    input?.removeAttribute("aria-activedescendant");
    input?.setAttribute("aria-expanded", "false");
    input = null;
  };
  function anchor() {
    if (!input?.isConnected) return close();
    const box = $("#compose").getBoundingClientRect();
    const above = box.top,
      below = innerHeight - box.bottom;
    const onTop = above > 345 || above > below;
    popup.style.maxHeight = Math.max(120, (onTop ? above : below) - 14) + "px";
    popup.style.left = clamp(box.left, 8, innerWidth - popup.offsetWidth - 8) + "px";
    popup.style.top =
      clamp(
        onTop ? box.top - popup.offsetHeight - 6 : box.bottom + 6,
        6,
        innerHeight - popup.offsetHeight - 6,
      ) + "px";
  }
  function highlight(index) {
    if (!rows.length) return;
    active = (index + rows.length) % rows.length;
    const list = $$(".choice-row", popup);
    list.forEach((el, i) => el.setAttribute("aria-selected", String(i === active)));
    list[active]?.scrollIntoView({ block: "nearest" });
    input.setAttribute("aria-activedescendant", "choice-" + active);
  }
  function apply(index, open = false) {
    const item = rows[index];
    if (!item || !input?.isConnected) return;
    const d = state.draft;
    const next = (input.value.slice(0, range.start) + input.value.slice(range.end)).trimStart();
    const was = input.value;
    try {
      d.prompt = next;
      if (item.talking) {
        close();
        compose(state);
        return state.actions.run("talking-command").catch((error) => toast(error.message));
      }
      if (open && item.recipe) {
        const id = item.id;
        close();
        compose(state);
        return details(id);
      }
      if (item.choice) {
        const choice = modelOptions(state).find((row) => row.id === item.id);
        if (!choice) throw Error("该模型不可用，请刷新连接设置。");
        if (choice.choice.pin) {
          const { pin, kind } = choice.choice;
          d.mediaPins = { ...d.mediaPins, [kind]: pin };
          close();
          compose(state, true);
          return;
        }
        d.beforeModel ??= {
          instanceId: d.instanceId,
          model: d.model,
          tool: d.tool,
          ratio: d.ratio,
          mediaModel: d.mediaModel,
          ...Object.fromEntries(modelFields.map((key) => [key, d[key]])),
        };
        if (d.kind !== "chat") changeModel(d, state.caps, choice.choice.mediaModel);
        Object.assign(d, choice.choice);
      } else if (item.recipe) {
        delete d.beforeModel;
        delete d.marks;
        d.kind = "chat";
        if (state.panel === "dock") state.openChat?.();
        delete d.source;
        delete d.index;
        delete d.personal;
        delete d.title;
        d.skill = { id: item.id };
      } else if (item.saved) {
        if (needsKitPicker(item.saved, d, state.doc, state.caps)) {
          close();
          compose(state);
          return pickKit(state, state.actions, item.saved).catch((error) => toast(error.message));
        }
        const data = prepareItem(item.saved, d, undefined, state.caps, state.doc);
        if (item.saved.type === "skill") {
          const { instanceId, model, mode, tool } = d;
          state.draft = { ...newDraft(), instanceId, model, mode, tool, ...data };
          if (data.kind === "chat" && state.panel === "dock") state.openChat?.();
        } else Object.assign(d, data);
      } else {
        const n = d.refs.length;
        addRef(state, item.id);
        if (n === d.refs.length && !d.refs.includes(item.id)) d.prompt = was;
      }
      close();
      compose(state, true);
    } catch (error) {
      d.prompt = was;
      toast(error.message);
    }
  }
  function paint() {
    if (!input?.isConnected) return close();
    const tabs = range.slash
      ? ["探索", "收藏", "个人"]
      : ["项目", "我的资产", "素材套件", ...(sources.some((item) => item.choice) ? ["模型"] : [])];
    const matches = (item) =>
      [item.title, item.detail, item.alias].join(" ").toLowerCase().replace(/\s+/g, "").includes(range.query);
    rows = sources.filter((item) =>
      range.slash
        ? tab === 2
          ? !!item.saved
          : tab === 1
            ? favorites().includes(item.id)
            : !item.saved
        : item.tab === tab,
    );
    if (range.query && !filterTab) {
      const onCanvas = new Set(sources.filter((item) => item.tab === 0).map((item) => item.id));
      rows = sources.filter((item) => item.tab !== 1 || !onCanvas.has(item.id));
    }
    rows = rows.filter(matches).slice(0, 180);
    if (
      !range.slash &&
      !filterTab &&
      range.query.length >= 2 &&
      state.doc &&
      !state.draft.draftJob &&
      canSpeak(state.caps) &&
      ["lip-sync", "lipsync", "talking", "口播视频", "对口型", "双人对话", "图片说话"].some((s) =>
        s.startsWith(range.query),
      )
    ) {
      rows.unshift({ talking: true, title: "口播视频", detail: "@lip-sync · 输入台词或上传音频" });
    }
    const html = rows
      .map((item, i) => {
        const preview = item.recipe
          ? cover(item.cover)
          : item.talking
            ? icon("AudioLines")
            : item.asset
              ? thumb(item.asset)
              : icon(item.choice ? "Box" : item.saved?.type === "brand" ? "Palette" : "ScrollText");
        return (
          '<div class="choice-row" role="option" id="choice-' +
          i +
          '" data-row="' +
          i +
          '"><i>' +
          preview +
          "</i><span>" +
          esc(item.title) +
          "<small>" +
          esc(item.detail) +
          "</small></span>" +
          (item.recipe ? '<button data-open="true" type="button">详情</button>' : "") +
          "</div>"
        );
      })
      .join("");
    popup.innerHTML =
      '<div class="command-head"><strong>' +
      (range.slash ? "技能" : "添加参考") +
      '</strong><div class="spacer"></div>' +
      (range.slash && state.doc?.messages.some((m) => (m.conversation ?? "default") === state.chatId)
        ? '<button class="chat-to-skill" data-action="from-chat">从对话创建</button>'
        : "") +
      (range.slash
        ? '<button data-action="save" title="创建技能" aria-label="创建技能">' +
          icon("SquarePlus", 16) +
          "</button>"
        : '<button data-action="pick" title="打开素材库" aria-label="打开素材库">' +
          icon("Images", 16) +
          "</button>") +
      '</div><header class="switch">' +
      tabs
        .map(
          (title, i) =>
            '<button data-tab="' + i + '" class="' + (tab === i ? "active" : "") + '">' + title + "</button>",
        )
        .join("") +
      '</header><div role="listbox" class="choice-list">' +
      (html || "<p>没有匹配的" + (range.slash ? "技能" : "参考") + "</p>") +
      "</div>" +
      "<footer>↑ ↓ 选择　↵ 确认　Esc 关闭</footer>";
    if (!popup.matches(":popover-open")) popup.showPopover();
    input.setAttribute("aria-controls", "suggestions");
    input.setAttribute("aria-expanded", "true");
    anchor();
    highlight(0);
  }
  async function update(el) {
    const next = commandAt(el);
    if (!next || state.draft.patch) return close();
    const fresh = input !== el || range?.slash !== next.slash || range?.start !== next.start;
    input = el;
    range = next;
    if (!fresh) return paint();
    const request = ++stamp;
    active = 0;
    tab = 0;
    filterTab = false;
    const videos =
      state.draft.kind === "chat" ||
      (state.draft.kind === "video" && activeMedia(state.draft, state.caps)?.maxReferenceVideos);
    const layers = (state.doc?.nodes || [])
      .filter((n) => (n.kind === "image" || (videos && n.kind === "video")) && !n.hidden)
      .reverse();
    sources = range.slash
      ? recipes.map((s) => ({
          id: s.id,
          title: s.title,
          detail: s.intro,
          alias: searchText(s),
          cover: s.cover,
          recipe: true,
        }))
      : layers.map((n) => ({
          id: n.asset,
          asset: n.asset,
          tab: 0,
          title: layerName(n),
          detail: "当前画布 · " + Math.round(n.w) + " × " + Math.round(n.h),
        }));
    if (!range.slash) sources.push(...modelOptions(state));
    if (!range.slash && !layers.length) tab = 1;
    paint();
    const audio =
      !next.slash && state.draft.kind === "video" && activeMedia(state.draft, state.caps)?.maxReferenceAudios;
    const [items, data, attachments] = await Promise.all([
      fetchLibrary(state).catch(() => state.library),
      next.slash ? null : api("api/assets").catch(() => null),
      audio ? api("api/attachments").catch(() => null) : null,
    ]);
    if (request !== stamp || input !== el) return;
    for (const item of items.filter((item) => item.type === (next.slash ? "skill" : "brand")))
      sources.push({
        id: item.id,
        tab: 2,
        title: item.title,
        asset: item.logo || kitMedia(item)[0]?.asset,
        detail:
          (item.type === "brand" ? categories[categoryOf(item)].name + " · " : "") + item.prompt.slice(0, 70),
        saved: item,
      });
    const assets = [
      ...(data?.assets ?? []).filter((a) => videos || !isVideo(a.id)),
      ...(attachments?.assets ?? []).filter((a) => kindOfRef(a.id) === "audio"),
    ];
    const labels = new Map((state.doc?.references ?? []).map((r) => [r.asset, r.title]));
    for (const item of items)
      for (const entry of kitMedia(item, !!audio)) {
        if (!labels.has(entry.asset)) labels.set(entry.asset, entry.name);
      }
    for (const [i, a] of assets.entries()) {
      const name = layers.find((n) => n.asset === a.id);
      const type = kindOfRef(a.id);
      sources.push({
        id: a.id,
        asset: a.id,
        tab: 1,
        title: name ? layerName(name) : labels.get(a.id) || "素材 " + (i + 1),
        detail: "我的资产" + (type === "audio" ? " · 音频 · " + a.id.split(".").at(-1).toUpperCase() : ""),
      });
    }
    paint();
  }
  function key(e) {
    const el = e.target;
    if (input === el && popup.matches(":popover-open")) {
      if (e.key === "Escape") close();
      else if (["ArrowDown", "ArrowUp"].includes(e.key)) highlight(active + (e.key === "ArrowDown" ? 1 : -1));
      else if (e.key === "Tab" && e.shiftKey) {
        tab = (tab + 1) % $$(".switch [data-tab]", popup).length;
        filterTab = true;
        paint();
      } else if ((e.key === "Enter" && !e.shiftKey) || e.key === "Tab") apply(active);
      else return false;
      return true;
    }
    const d = state.draft;
    if (e.key === "Tab" && !e.shiftKey && !el.value && el.dataset.example) {
      d.prompt = el.value = el.dataset.example;
      el.setSelectionRange(el.value.length, el.value.length);
      resizeInput(el);
      return true;
    }
    if (
      e.key === "Backspace" &&
      el.selectionStart === 0 &&
      el.selectionEnd === 0 &&
      (d.cameraMove || Object.keys(d.mediaPins ?? {}).length || d.skill || d.refs.length)
    ) {
      if (d.mediaPins && Object.keys(d.mediaPins).length) {
        delete d.mediaPins[Object.keys(d.mediaPins).at(-1)];
        compose(state);
        return true;
      }
      if (d.cameraMove) {
        delete d.cameraMove;
        compose(state);
        return true;
      }
      if (d.skill) {
        delete d.skill;
        delete d.title;
      } else {
        const removed = d.refs.pop();
        if (removed === d.autoRef) delete d.autoRef;
        if (d.tailOnly && !d.refs.some((id) => kindOfRef(id) === "image")) delete d.tailOnly;
        d.ignoreRef = true;
        delete d.patch;
      }
      compose(state, true);
      return true;
    }
    return false;
  }
  function begin(token) {
    const el = $("#prompt");
    el.focus();
    const prefix = el.value.slice(0, el.selectionStart);
    el.setRangeText(
      (prefix && !/\s$/.test(prefix) ? " " : "") + token,
      el.selectionStart,
      el.selectionEnd,
      "end",
    );
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }
  popup.onpointerdown = (e) => e.preventDefault();
  popup.onclick = (e) => {
    const action = e.target.closest("[data-action]")?.dataset.action;
    if (action) {
      const d = state.draft;
      d.prompt = (input.value.slice(0, range.start) + input.value.slice(range.end)).trimStart();
      close();
      compose(state);
      if (action === "from-chat") return state.actions.run("thread-skill").catch((err) => toast(err.message));
      if (action === "save") itemEditor(state, { type: "skill", prompt: d.prompt, kind: d.kind });
      else $("[data-act=mention]")?.click();
      return;
    }
    const target = e.target.closest("[data-tab],[data-row]");
    if (!target) return;
    if (target.dataset.tab !== undefined) {
      tab = Number(target.dataset.tab);
      filterTab = true;
      paint();
    } else apply(Number(target.dataset.row), !!e.target.closest("[data-open]"));
  };
  document.addEventListener("pointerdown", (e) => {
    if (input && !popup.contains(e.target) && e.target !== input) close();
  });
  document.addEventListener("focusin", (e) => {
    if (input && e.target !== input && !popup.contains(e.target)) close();
  });
  window.addEventListener("resize", () => {
    if (input) anchor();
  });
  return { close, begin, key, update };
}
