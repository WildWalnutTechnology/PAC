import { deckCard, handleDeck } from "./deck.js";
import { $, button, download, esc, icon, toast, uid } from "./common.js";
import { recipeFor } from "./recipes.js";
import { parseReply } from "./creative.js";
import { ink, tokens } from "./deliverables.js";
import { itemEditor } from "./library.js";
import { shotCards, filmAction } from "./film.js";
import { reportCard, reportFor, reviewBody, reviewFile } from "./report.js";

export function fileFromText(text, type, name) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  download(url, name);
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

export function prototypeFor(m, proto) {
  return proto && { ...proto, web: !!recipeFor(m.job?.recipe)?.web };
}
export function artifactCards(m, parsed, list) {
  const report = reportFor(m, parsed, list);
  const { palette: p, prototype: proto, shots, discovery } = parsed;
  const key = 'data-id="' + m.id + '"';
  const tool = (act, glyph, label) => button(act, glyph, label, "secondary", true, key);
  const palette = p
    ? `<section class="palette-card"><strong>${esc(p.title)}</strong><span>${esc(p.ratio)}</span>
   <div class="color-band">${p.colors.map((c) => `<i style="background:${c.hex};flex:${p.layout === "weighted" ? c.weight : 1}"></i>`).join("")}</div>
   ${p.colors.map((c, i) => `<button data-act="swatch-copy" ${key} data-index="${i}" title="复制 ${c.hex}"><i style="background:${c.hex}"></i><strong>${esc(c.name)}</strong><code>${c.hex}</code><span>${esc(c.use)}</span>${icon("Copy", 13)}</button>`).join("")}
   <div class="artifact-bar">${tool("swatch-place", "Layers", "放入画布")}${tool("swatch-css", "Copy", "复制 CSS")}${tool("swatch-save", "Bookmark", "存为品牌")}</div></section>`
    : "";
  const prototype = proto
    ? `<section class="prototype-card"><div style="--accent:${proto.accent};background:${proto.background};color:${ink(proto.background)}">
     <small>${esc(proto.pages[0].subtitle)}</small><strong>${esc(proto.pages[0].title)}</strong>
     ${proto.pages[0].items
       .slice(0, 3)
       .map((t) => `<span>${esc(t)}</span>`)
       .join(
         "",
       )}<i></i></div><strong>${esc(proto.title)}</strong><small>可点击原型 · ${proto.pages.length} 个页面</small>
     <div class="artifact-bar">${tool("screen-play", "Play", "打开原型")}${tool("screen-place", "Layers", "放入画布")}${tool("screen-save", "Download", "下载 HTML")}</div></section>`
    : "";
  const draft = parsed.skillDraft;
  const skill = draft
    ? `<section class="draft-card">
      <header>${icon("ScrollText")}<strong>${esc(draft.title)}</strong><small>个人技能草稿</small></header>
      <p>${esc(draft.description)}</p><details><summary>查看完整步骤</summary><div>${esc(draft.prompt)}</div></details>
      ${draft.example ? `<blockquote>${esc(draft.example)}</blockquote>` : ""}
      <div class="artifact-bar">${tool("draft-example", "Play", "试用草稿")}${tool("draft-download", "Download", "导出技能")}</div>
      <section class="draft-confirm"><strong>按这份草稿创建技能吗？</strong>
        <div class="artifact-bar">${tool("draft-save", "Check", "按这版创建")}${tool("draft-revise", "Pencil", "修改草稿")}${tool("draft-defer", "Clock3", "先不创建")}</div>
        <small>仅在你保存后加入个人技能库。</small></section></section>`
    : "";
  return (
    (report ? reportCard(m, report) : "") +
    (parsed.deck ? deckCard(m, parsed.deck) : "") +
    skill +
    (discovery
      ? `<button class="discover-card" data-act="discover" ${key}>${icon("ScanSearch")}<span>查看图片搜索结果<small>本地作品与画布 · ${esc(discovery)}</small></span>${icon("ChevronRight")}</button>`
      : "") +
    palette +
    prototype +
    (shots?.length ? shotCards(m, shots) : "") +
    (m.job?.state === "completed" &&
    m.job.recipe !== "review" &&
    ["lock", "handoff", "prototype"].includes(m.job.stage)
      ? `<div class="artifact-bar">${tool("deliver-doc", "Download", "下载交接文档")}${tool("deliver-skill", "ScrollText", "保存为技能")}</div>`
      : "")
  );
}

// Retain the supplied sRGB codes in real layers. Reserve sufficient label space
// even for a small weighted swatch or a narrow portrait canvas.
export function paletteNodes(p) {
  const [a, b] = p.ratio.split(":").map(Number);
  const count = p.colors.length;
  const h = Math.max(1080, 154 * count + 150, (960 * b) / a);
  const w = Math.round((h * a) / b);
  const pad = Math.round(w * 0.052);
  const group = uid();
  const out = [];
  function add(kind, x, y, width, height, color, extra = {}) {
    out.push({
      id: uid(),
      kind,
      x,
      y,
      w: width,
      h: height,
      color,
      ...(kind !== "frame" && { group }),
      ...extra,
    });
  }
  add("frame", 0, 0, w, h, "#fbfaf7", { name: p.title });
  add("text", pad, 44, w - 2 * pad, 70, "#242424", {
    text: p.title,
    bold: true,
    fontSize: Math.min(40, Math.max(14, (w - 2 * pad) / p.title.length)),
  });
  const start = 133,
    available = h - start - 44;
  const full = p.layout === "equal" || p.layout === "weighted";
  const width = full ? w : w - 2 * pad;
  const x = full ? 0 : pad;
  const total = p.colors.reduce((sum, c) => sum + c.weight, 0);
  let y = start;
  for (const [index, c] of p.colors.entries()) {
    const span =
      p.layout === "weighted" ? 112 + ((available - 112 * count) * c.weight) / total : available / count;
    const height = span - (full ? 0 : 12);
    const color = ink(c.hex);
    const size = Math.min(32, Math.floor(height * 0.23));
    const name = c.name + "   " + c.hex;
    const inset = 30;
    if (p.layout === "geometry") {
      add(index % 2 ? "ellipse" : "rect", x + width * 0.6, y, width * 0.4, height, c.hex, { name: c.name });
    } else
      add("rect", x, y, width, height, c.hex, {
        name: c.name,
        radius: p.layout === "cards" ? Math.min(28, height * 0.16) : 0,
      });
    const titleWidth = p.layout === "geometry" ? width * 0.56 : width;
    const fg = p.layout === "geometry" ? "#161619" : color;
    add("text", x + inset, y + height / 2 - size * 1.2, titleWidth - inset * 2, size * 1.45, fg, {
      text: name,
      bold: true,
      fontSize: Math.min(size, (titleWidth - inset * 2) / name.length),
    });
    if (c.use)
      add("text", x + inset, y + height / 2 + 6, titleWidth - inset * 2, height / 2 - 8, fg, {
        text: c.use,
        fontSize: Math.min(size * 0.76, Math.max(12, ((titleWidth - inset * 2) * 1.65) / c.use.length)),
      });
    y += span;
  }
  return out;
}

const quickEntry = /快速记录|新增记录|添加任务|新增待办|quick (?:entry|capture|add)/i;
const taskMark = /^[○◯☑☐✓✔]\s*/u;
const clockItem = /^((?:[01]\d|2[0-3]):[0-5]\d)(?:\s*[-–—~至]\s*(\d{1,2}:\d{2}))?\s+(.+)/;
function phoneRow(text, i, page, web) {
  const schedule = clockItem.exec(text);
  if (!web && schedule)
    return `<div class="proto-item proto-slot"><time>${esc(schedule[1])}</time><span>${esc(schedule[3])}${schedule[2] ? `<small>${esc(schedule[1])} – ${esc(schedule[2])}</small>` : ""}</span></div>`;
  if (taskMark.test(text)) {
    const name = text.slice(1).trim();
    const at = page.items.find((s) => clockItem.exec(s)?.[3] === name);
    return `<div class="proto-item proto-task"><label><input type="checkbox" aria-label="${esc(name)}" ${/^[☑✓✔]/u.test(text) ? "checked" : ""}><span>${esc(name)}${at ? `<small>${esc(at.slice(0, 5))}</small>` : ""}</span></label></div>`;
  }
  if (!web && /^(?:.*时间轴|今日.{0,6}事|待办清单|今天|待办事项|日程|Agenda|Timeline|Today)$/i.test(text))
    return `<div class="proto-item proto-heading">${esc(text)}</div>`;
  const price = /^(.{1,40}?)\s*([¥￥$]\s*\d[.,\d]*)(.*)$/.exec(text);
  if (web && price)
    return `<div class="proto-item proto-price"><span>${esc(price[1])}<small>${esc(price[3])}</small></span><b>${esc(price[2])}</b></div>`;
  return `<div class="proto-item">${esc(text)}<em>${String(i + 1).padStart(2, "0")}</em></div>`;
}

function phoneContent(page, exporting, web) {
  return `<div class="proto-status"><b>${web ? "●　●　●" : "9:41"}</b><span>${web ? esc(page.title) : "● ● ●"}</span></div><div class="proto-main">
    <small>${esc(page.subtitle)}</small><h1>${esc(page.title)}</h1>
    ${page.items.map((t, i) => phoneRow(t, i, page, web)).join("")}</div>
    <nav>${page.links.map((link) => (exporting ? `<a href="#page-${link.to}">${esc(link.name)}</a>` : `<button data-target="${link.to}">${esc(link.name)}</button>`)).join("")}</nav>`;
}
function phoneStyles(proto) {
  return `.proto-phone{position:relative;--pro-bg:${proto.background};--pro-accent:${proto.accent};--pro-tint:${ink(proto.accent)};height:min(734px,77dvh);width:min(355px,85vw);background:${proto.background};color:${ink(proto.background)};display:flex;flex-direction:column;overflow:hidden;border-radius:32px;border:6px solid #161618;box-shadow:0 20px 50px #0002;font:15px/1.45 system-ui,sans-serif;overflow-wrap:anywhere}
  .proto-status{display:flex;justify-content:space-between;font-size:12px;padding:14px 22px}
  .proto-main{flex:1;overflow:auto;padding:14px 20px 28px}
  .proto-item em{white-space:nowrap;flex:none}
  .proto-main small,.proto-item em{color:inherit;opacity:.75;font-style:normal;font-size:12px}
  .proto-main h1{font-size:29px;line-height:1.28;letter-spacing:-.04em;margin:8px 0 24px}
  .proto-item{display:flex;align-items:center;justify-content:space-between;gap:12px;border-bottom:1px solid color-mix(in srgb,currentColor 14%,transparent);padding:13px 0}
  .proto-phone .proto-task{margin-bottom:8px;padding:12px 14px;border-radius:12px;border:1px solid #8883;background:color-mix(in srgb,currentColor 6%,transparent)}
  .proto-phone .proto-task label{display:flex;align-items:center;gap:12px;cursor:pointer;width:100%}
  .proto-phone .proto-task input{appearance:auto;accent-color:var(--pro-accent);width:18px;height:18px;flex:none;margin:0}
  .proto-phone .proto-task label:has(:checked)>span{text-decoration:line-through;opacity:.7}
  .proto-task small,.proto-slot small,.proto-price small{display:block;opacity:.65;margin-top:3px;font-variant-numeric:tabular-nums}
  .proto-phone .proto-heading{margin-top:10px;font-weight:600;padding:7px 0;border:0}
  .proto-phone .proto-slot{align-items:flex-start;gap:10px;padding:9px 0;border:0;border-top:1px solid #8884}
  .proto-slot time{width:46px;font-variant-numeric:tabular-nums;font-size:12px;opacity:.8}
  .proto-slot span{flex:1;background:color-mix(in srgb,var(--pro-accent) 18%,var(--pro-bg));border-inline-start:3px solid var(--pro-accent);border-radius:8px;padding:10px 12px;font-size:14px}
  .proto-price b{font-size:18px;white-space:nowrap}
  .proto-phone nav{display:grid;padding:12px 18px 20px;gap:6px;max-height:38%;overflow:auto}
  .proto-phone nav>*{display:flex;justify-content:center;align-items:center;padding:10px;min-height:44px;text-decoration:none;border-radius:12px;color:inherit;font-size:14px;line-height:1.4;font-weight:600;text-align:center;white-space:normal}
  .proto-phone nav>*:first-child{background:var(--pro-accent);color:var(--pro-tint)}
  .proto-phone nav>*:hover{opacity:.78}
  ${
    proto.web
      ? `
    .proto-stage .proto-phone,.proto-phone{width:100%;max-width:1080px;min-width:0;border:1px solid #8884;border-radius:12px;flex:1}
    .proto-phone .proto-status{padding:9px 18px;background:#8881}
    .proto-phone nav{order:-1;display:flex;flex-wrap:wrap;padding:16px 20px;justify-content:flex-end;border-bottom:1px solid #8883}
    .proto-phone .proto-status{order:-2}
    .proto-phone nav>*{padding:8px 12px;min-height:32px}
    .proto-phone .proto-main{display:grid;align-content:start;padding:6%;gap:14px;grid-template-columns:repeat(auto-fit,minmax(min(200px,100%),1fr))}
    .proto-main>:not(.proto-item){grid-column:1/-1}
    .proto-phone .proto-main h1{font-size:clamp(26px,4.2vw,54px);max-width:800px}
    .proto-phone .proto-item{padding:22px 15px;background:#8881;min-height:100px;border:1px solid #8883;border-radius:14px}
    @media(max-width:640px){.proto-stage .proto-phone{flex:none;border-radius:12px;border-width:1px}}
  `
      : ""
  }`;
}
export function prototypeFile(proto) {
  // Internal fragments and :target make the standalone prototype navigable
  // offline without scripts, network requests, or model-generated markup.
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>${esc(proto.title)}</title><style>*{box-sizing:border-box}body{margin:0;min-height:100dvh;display:grid;place-content:center;background:#e8e8eb}
     ${phoneStyles(proto)} .proto-phone{display:none;height:min(760px,96dvh);${proto.web ? "width:95vw;max-width:1320px" : ""}}.proto-phone:target,body:not(:has(:target)) .proto-phone:first-child{display:flex}
     @media(max-width:480px){.proto-phone{width:100vw;height:100dvh;border:none;border-radius:0}}</style></head><body>${proto.pages.map((page, i) => `<main id="page-${i + 1}" class="proto-phone">${phoneContent(page, true, proto.web)}</main>`).join("")}</body></html>`;
}

export function prototypeNodes(p, source) {
  const out = [];
  for (const [index, page] of p.pages.entries()) {
    const columns = p.web
      ? Math.min(4, Math.ceil(Math.sqrt(p.pages.length)))
      : Math.min(6, Math.ceil(Math.sqrt(p.pages.length * 3)));
    const x0 = (index % columns) * (p.web ? 1172 : 442);
    const y0 = Math.floor(index / columns) * 912;
    const group = uid();
    const w = p.web ? 1120 : 390,
      h = 844;
    const fg = ink(p.background);
    const node = (kind, x, y, w, h, color, style = {}) =>
      out.push({
        id: uid(),
        group,
        prototypeOf: source,
        prototypePage: index + 1,
        kind,
        x: x0 + x,
        y: y0 + y,
        w,
        h,
        color,
        ...style,
      });
    const text = (x, y, w, h, color, text, size, bold = false, align = "left") =>
      node("text", x, y, w, h, color, { text, fontSize: size, bold, align });
    node("frame", 0, 0, w, h, p.background, { name: index + 1 + " · " + page.title });
    if (p.web) {
      text(36, 30, 1048, 38, fg, p.title, 20, true);
      page.links.forEach((link, i) => {
        const slot = 1048 / page.links.length;
        if (!i) node("rect", 36, 84, Math.min(300, slot - 8), 48, p.accent, { radius: 10 });
        text(
          36 + i * slot,
          97,
          Math.min(300, slot - 8),
          30,
          i ? fg : ink(p.accent),
          link.name,
          16,
          true,
          "center",
        );
      });
      text(36, 184, 1048, 36, fg, page.subtitle, 18);
      text(36, 236, 1048, 104, fg, page.title, 42, true);
      page.items.forEach((s, i) => {
        const x = 36 + (i % 3) * 354,
          y = 360 + Math.floor(i / 3) * 113;
        node("rect", x, y, 337, 96, fg, { opacity: 0.07, radius: 12 });
        text(x + 18, y + 22, 301, 65, fg, s, 17);
      });
      continue;
    }
    text(24, 18, 340, 23, fg, "9:41", 14, true);
    text(24, 64, 342, 34, fg, page.subtitle, 13);
    text(24, 105, 342, 72, fg, page.title, 26, true);
    const bottom = h - 18 - 54 * page.links.length;
    const step = Math.min(74, (bottom - 186) / Math.max(1, page.items.length));
    page.items.forEach((s, i) => {
      const top = 174 + step * i;
      text(24, top, 304, step - 4, fg, s, Math.min(16, step * 0.52));
      text(330, top, 36, step - 4, fg, String(i + 1).padStart(2, "0"), 12, false, "right");
      node("rect", 24, top + step - 6, 342, 1, fg, { opacity: 0.16 });
    });
    page.links.forEach((link, i) => {
      const top = bottom + 54 * i;
      if (!i) node("rect", 20, top, 350, 46, p.accent, { radius: 12 });
      text(28, top + 12, 334, 30, i ? fg : ink(p.accent), link.name, 16, true, "center");
    });
  }
  return out;
}

function artifactPreview(source, title, panel, extra, body) {
  const prior = $("#prototype-view");
  const full = prior?.hasAttribute("data-full") ?? false;
  prior?.remove();
  const modal = document.createElement("dialog");
  modal.id = "prototype-view";
  modal.setAttribute("aria-label", title);
  modal.dataset.panel = panel;
  modal.dataset.chat = source.conversation ?? "default";
  modal.innerHTML = `<div class="dialog-head"><h2>${esc(title)}</h2>${extra}
      <span class="spacer"></span>
      ${button("proto-full", "Maximize", "全屏", "secondary", true)}
      ${button("proto-save", "Download", "下载 HTML", "primary", true)}
      ${button("close", "X", "关闭预览")}</div>
    ${body}`;
  $("#stage").append(modal);
  function fullscreen(value) {
    modal.toggleAttribute("data-full", value);
    const btn = $("[data-act=proto-full]", modal);
    btn.innerHTML =
      icon(value ? "Minimize" : "Maximize") + "<span>" + (value ? "退出全屏" : "全屏") + "</span>";
    btn.title = value ? "退出全屏" : "全屏";
    btn.setAttribute("aria-label", btn.title);
  }
  $("[data-act=close]", modal).onclick = () => modal.remove();
  $("[data-act=proto-full]", modal).onclick = () => fullscreen(!modal.hasAttribute("data-full"));
  modal.addEventListener("close", () => modal.remove(), { once: true });
  fullscreen(full);
  modal.show();
  return { modal, fullscreen };
}

const simulations = ["默认", "加载中", "空白", "错误", "保存中", "成功提示"];

function playPrototype(p, initial = 1, state, source, direct) {
  const chatId = source.conversation ?? "default";
  const entryIndex = p.web ? -1 : p.pages.findIndex((page) => quickEntry.test(page.title));
  const versions = state.doc.messages.filter(
    (m) =>
      (m.conversation ?? "default") === chatId &&
      m.job?.kind === "chat" &&
      m.job.state === "completed" &&
      /\bSCREENSET\s*\|/i.test(m.text) &&
      parseReply(m.text).prototype,
  );
  const options = (list, key) =>
    list.map((name, i) => `<button data-${key}="${i}">${esc(name)}</button>`).join("");
  const versionMenu =
    versions.length < 2
      ? ""
      : `<select aria-label="原型版本">${versions
          .map(
            (row, j) =>
              `<option value="${j}"${row.id === source.id ? " selected" : ""}>版本 ${j + 1}</option>`,
          )
          .join("")}</select>`;
  const { modal, fullscreen } = artifactPreview(
    source,
    p.title,
    p.web ? "web-prototype" : "prototype",
    versionMenu,
    `
<div class="dialog-body"><style>${phoneStyles(p)}</style>
      <div class="proto-stage"><section class="proto-phone"></section>
      <section class="proto-panel"><strong>状态控制台</strong><small>仅供演示，不属于应用界面</small>
      <h4>页面</h4><div>${options(
        p.pages.map((page, i) => i + 1 + " " + page.title),
        "page",
      )}</div>
      <h4>页面状态</h4><div>${options(simulations, "simulation")}</div>
      ${entryIndex >= 0 ? `<h4>快速记录状态</h4><div><button data-sheet>打开面板</button><button data-conflict>时段冲突</button></div>` : ""}
      <h4>重置</h4><div><button data-reset>恢复初始状态</button></div>
      <small>根据设计稿模拟状态，操作不会写入真实数据。</small></section></div></div>
    <footer>${button("proto-home", "House", "首页")}<span class="screen-index"></span><div class="spacer"></div>
    ${button("proto-edit", "Sparkles", "让 Agent 改这一页", "secondary", true)}</footer>`,
  );
  const showVersion = (row) => {
    const next = parseReply(row.text).prototype;
    if (!next) return;
    const idx = next.pages.findIndex((page) => page.title === p.pages[current - 1].title);
    playPrototype(prototypeFor(row, next), idx === -1 ? current : idx + 1, state, row, direct);
  };
  const select = $("select", modal);
  if (select) select.onchange = () => showVersion(versions[select.selectedIndex]);
  const edit = $("[data-act=proto-edit]", modal);
  edit.hidden = !direct || modal.dataset.chat !== state.chatId;
  edit.onclick = () => {
    if (state.sending) return;
    if (state.draft.prompt.trim() || state.draft.refs.length || state.draft.skill)
      return toast("请先发送或清空当前草稿。");
    const n = underlay?.i ?? current;
    fullscreen(false);
    if (innerWidth <= 760) modal.remove();
    direct({
      kind: "chat",
      stage: "prototype",
      answerTo: source.id,
      ...(source.job.recipe && { skill: { id: source.job.recipe } }),
      prototypePage: n,
      ignoreRef: true,
      refs: [],
      prompt: `保留其余页面和跳转，修改交互原型第 ${n} 页「${p.pages[n - 1].title}」${mode && !underlay ? "的" + simulations[mode] + "状态" : ""}，`,
    });
  };
  modal.addEventListener("prototype-ready", (event) => {
    if (
      event.detail.conversation === modal.dataset.chat &&
      !underlay &&
      event.detail.job.stage === "prototype"
    )
      showVersion(event.detail);
  });
  const phone = $(".proto-phone", modal);
  const control = $(".proto-panel", modal);
  control.style.setProperty("--pro-accent", p.accent);
  control.style.setProperty("--pro-tint", ink(p.accent));
  const pages = structuredClone(p.pages);
  const time = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
  const checked = new Map();
  let current = 1,
    mode = 0,
    underlay;
  function reset() {
    pages.splice(0, pages.length, ...structuredClone(p.pages));
    checked.clear();
    go(1);
  }
  function openSheet(i, conflict = false) {
    const page = pages[i - 1];
    if (p.web || !quickEntry.test(page.title)) return go(i);
    if (underlay) go(current, mode);
    const value =
      page.items.findLast(
        (t) => !time.test(t) && !/^(时间|日期|标题|记录一件事|内容|事项|备注|time|title)$/i.test(t),
      ) ?? "";
    const when = page.items.find((t) => time.test(t));
    const panel = document.createElement("section");
    panel.className = "proto-sheet";
    panel.setAttribute("aria-label", page.title);
    panel.innerHTML = `<div class="sheet-veil" data-back></div><div class="entry-form"><i></i>
       <h2>${esc(page.title)}</h2><label>内容<textarea maxlength="100" rows="2" aria-label="记录内容">${esc(value)}</textarea></label>
       ${when ? `<label>时间<input aria-label="记录时间" type="time" value="${esc(when)}"></label>` : ""}
       ${conflict ? '<div role="status" class="proto-conflict">这个时段已有其他安排，请调整时间或继续保存。</div>' : ""}
       <nav>${page.links.map((link, k) => `<button data-commit="${k}">${esc(link.name)}</button>`).join("")}
       ${page.links.some((l) => /取消|返回|cancel|back/i.test(l.name)) ? "" : "<button data-back>取消</button>"}</nav></div>`;
    underlay = { i, value, when, panel };
    phone.append(panel);
    for (const child of phone.children) if (child !== panel) child.inert = true;
    $("textarea", panel).focus({ preventScroll: true });
  }
  function finishEntry(k) {
    const { i, panel, value, when } = underlay;
    const link = pages[i - 1].links[k];
    if (!link || /取消|返回|cancel|back/i.test(link.name)) return go(current, mode);
    const text = $("textarea", panel).value.trim();
    const at = $("input", panel)?.value;
    if (!text) return $("textarea", panel).focus();
    for (const [n, page] of pages.entries()) {
      if (n === current - 1) continue;
      page.items = page.items.map((t) => {
        const modified = when && at ? t.replaceAll(when, () => at) : t;
        return value ? modified.replaceAll(value, () => text) : modified;
      });
    }
    const dest = pages[link.to - 1];
    if (!dest.items.some((t) => t.includes(text))) dest.items.unshift([at, text].filter(Boolean).join("  "));
    go(link.to);
  }
  function go(i, simulation = 0) {
    const page = pages[i - 1];
    if (!page) return;
    current = i;
    mode = simulation;
    underlay = undefined;
    phone.innerHTML = phoneContent(page, false, p.web);
    const main = $(".proto-main", phone);
    for (const input of main.querySelectorAll("input[type=checkbox]")) {
      const name = input.getAttribute("aria-label");
      input.checked = checked.get(name) ?? input.checked;
      input.onchange = () => checked.set(name, input.checked);
    }
    if (simulation > 0 && simulation < 4) {
      main.querySelectorAll(".proto-item").forEach((el) => el.remove());
      main.insertAdjacentHTML(
        "beforeend",
        simulation === 1
          ? '<div class="proto-progress" aria-label="加载中"><i></i><i></i><i></i></div>'
          : `<div class="proto-empty">${icon(simulation === 2 ? "Inbox" : "CircleAlert", 30)}<b>${simulation === 2 ? "这里还没有内容" : "加载失败"}</b>
       <button data-retry>${simulation === 2 ? "查看示例" : "重新加载"}</button></div>`,
      );
    } else if (simulation >= 4) {
      main.insertAdjacentHTML(
        "afterbegin",
        `<div class="proto-notice" role="status">${simulation === 4 ? "正在保存…" : "已保存"}</div>`,
      );
      if (simulation === 4) $("nav button", phone).disabled = true;
    }
    for (const el of control.querySelectorAll("[data-page],[data-simulation]")) {
      el.setAttribute(
        "aria-pressed",
        String(
          el.hasAttribute("data-page")
            ? Number(el.dataset.page) + 1 === i
            : Number(el.dataset.simulation) === simulation,
        ),
      );
    }
    $(".screen-index", modal).textContent = i + " / " + p.pages.length + " · " + page.title;
  }
  phone.onclick = (e) => {
    const target = e.target.closest("[data-target]");
    const entry = e.target.closest("[data-commit]");
    if (underlay && entry) return finishEntry(Number(entry.dataset.commit));
    if (underlay && e.target.closest("[data-back]")) return go(current, mode);
    if (target) openSheet(Number(target.dataset.target));
    if (e.target.closest("[data-retry]")) go(current);
  };
  control.onclick = (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.hasAttribute("data-reset")) reset();
    else if (b.hasAttribute("data-sheet") || b.hasAttribute("data-conflict"))
      openSheet(entryIndex + 1, b.hasAttribute("data-conflict"));
    else if (b.hasAttribute("data-page")) go(Number(b.dataset.page) + 1);
    else go(current, Number(b.dataset.simulation));
  };
  $('[data-act="proto-home"]', modal).onclick = () => go(1);
  $('[data-act="proto-save"]', modal).onclick = () =>
    fileFromText(prototypeFile(p), "text/html", "PAC-Art.html");
  go(p.pages[initial - 1] ? initial : 1);
}

function handoff(doc, m) {
  const history = doc.messages
    .slice(0, doc.messages.indexOf(m) + 1)
    .filter((row) => (row.conversation ?? "default") === (m.conversation ?? "default"));
  const content = history
    .filter((row) => row.role === "assistant" && row.job?.state === "completed")
    .map((row) => {
      if (row.result)
        return (
          "### " + (doc.nodes.find((n) => n.asset === row.result)?.name || "生成结果") + "\n\n" + row.text
        );
      const parsed = parseReply(row.text);
      return [
        "## " + (row.skill || "设计说明"),
        row.job?.guide,
        parsed.text,
        ...(parsed.palette
          ? [
              parsed.palette.colors.map((c) => c.name + " · " + c.hex + " · " + c.use).join("\n\n"),
              tokens(parsed.palette),
            ]
          : []),
        ...(parsed.shots ?? []).map(
          (s) => s.start + "–" + s.end + " s · " + s.description + " " + s.subtitle,
        ),
        ...parsed.actions
          .filter((a) => a.prompt)
          .map((a) => "### 方案 · " + (a.label || a.kind) + " · " + a.ratio + "\n\n" + a.prompt),
        ...(parsed.prototype?.pages ?? []).map(
          (p) =>
            "### " +
            p.title +
            "\n\n" +
            p.items.join(" · ") +
            "\n\n" +
            p.links.map((l) => l.name + " → " + l.to).join(" / "),
        ),
      ]
        .filter(Boolean)
        .join("\n\n");
    });
  return ["# " + doc.title, ...content].join("\n\n") + "\n";
}

export const isArtifact = (action) => /^(deck-|swatch-|screen-|deliver-|film-|draft-|review-)/.test(action);
export async function artifactAction(action, state, m, i, showCanvas, direct) {
  const parsed = parseReply(m.text);
  parsed.prototype = prototypeFor(m, parsed.prototype);
  const p = parsed.palette;
  const draft = parsed.skillDraft;
  if (action.startsWith("deck-")) return handleDeck(action, m, parsed.deck, state, showCanvas);
  if (action.startsWith("review-")) {
    const data = reportFor(m, parsed, state.doc.messages);
    if (!data) return toast("找不到对应的投放数据。");
    const body = reviewBody(data, parsed.text);
    const save = () => fileFromText(reviewFile(body), "text/html", "PAC-Art-review.html");
    if (action === "review-html") return save();
    if (action === "review-doc")
      return fileFromText(parsed.text, "text/markdown;charset=utf-8", "PAC-Art-review.md");
    showCanvas?.();
    const { modal } = artifactPreview(
      m,
      "广告投放复盘",
      "review",
      "",
      '<div class="dialog-body">' + body + "</div>",
    );
    $("[data-act=proto-save]", modal).onclick = save;
    return;
  }
  if (action === "draft-download" && draft)
    return fileFromText(JSON.stringify(draft, null, 2), "application/json", "PAC-Art-skill.json");
  if (action === "draft-save" && draft) return itemEditor(state, { type: "skill", ...draft });
  if (action === "draft-defer") return toast("已保留在对话里，没有创建技能。");
  if (action === "draft-revise" && draft)
    return direct({
      kind: "chat",
      skill: { id: "skill-creator" },
      refs: m.refs ?? [],
      answerTo: m.id,
      prompt: "请保留其余步骤，修改这份草稿的",
    });
  if (action === "swatch-copy" || action === "swatch-css") {
    const value = action === "swatch-css" ? tokens(p) : p.colors[i].hex;
    await navigator.clipboard.writeText(value);
    return toast("已复制" + (action === "swatch-css" ? " CSS 变量" : " " + value));
  }
  if (action === "swatch-save") {
    if (p.colors.length > 6) toast("品牌色栏保留前 6 色，完整颜色表已放入说明。");
    return itemEditor(state, {
      type: "brand",
      title: p.title,
      palette: p.colors.slice(0, 6).map((c) => c.hex),
      prompt: p.colors.map((c) => c.hex + " " + c.name + " · " + c.use).join("\n"),
    });
  }
  if (action === "swatch-place") {
    const nodes = paletteNodes(p);
    if (nodes.length + state.doc.nodes.length > 600) throw Error("画布空间不足，请先整理图层。");
    showCanvas();
    state.canvas.add(nodes);
    state.canvas.select([]);
    return;
  }
  if (action === "screen-place") {
    const nodes = prototypeNodes(parsed.prototype, m.id);
    if (nodes.length + state.doc.nodes.length > 600) throw Error("画布空间不足，请先整理图层。");
    showCanvas();
    state.canvas.add(nodes);
    state.canvas.select([]);
    return;
  }
  if (action === "screen-play") {
    showCanvas?.();
    return playPrototype(parsed.prototype, i, state, m, direct);
  }
  if (action === "screen-save")
    return fileFromText(prototypeFile(parsed.prototype), "text/html", "PAC-Art.html");
  if (action === "deliver-doc")
    return fileFromText(handoff(state.doc, m), "text/markdown;charset=utf-8", "PAC-Art.md");
  if (action === "deliver-skill")
    return itemEditor(state, {
      type: "skill",
      title: state.doc.title.slice(0, 70),
      kind: "chat",
      prompt: parsed.text.slice(0, 3500),
    });
  if (action.startsWith("film-"))
    return filmAction(action, state, m, i, parsed, showCanvas, direct, fileFromText);
}
