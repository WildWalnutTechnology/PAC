import { $, $$, api, ask, button, dialog, esc, icon, menu, thumb, toast, uid } from "./common.js";
import {
  completedChats,
  defaultDaily,
  memoryGroups,
  featureNames,
  referenceTopic,
  reviewCanvas,
  commentDraft,
  explicitMemory,
} from "./personalModel.js";
import { layerName } from "./render.js";
import { works } from "./creative.js";
import { projectURL } from "./session.js";
import { recipeFor } from "./recipes.js";
import { itemEditor } from "./library.js";

const features = {
  review: ["Scan", "画布巡检", "查看文字、配色与图层可见性，发现问题时在画布上提醒你。"],
  research: ["ScanSearch", "设计调研", "从灵感采集和本地作品中查找参考，整理构图、用色和风格方向。"],
  memory: ["Brain", "自动更新记忆", "在对话中用“记住：”保存偏好。开启后，新任务也能使用已启用的记忆。"],
  skills: ["ScrollText", "自进化技能", "从多个项目重复使用的工作流程中找出可复用的技能。"],
  feedback: ["MessagesSquare", "反馈改稿", "把未解决的评论整理成改稿要求，确认后再交给 Agent。"],
};
const endpoint = (id, part = "arti") => "api/personal/" + part + "?instanceId=" + encodeURIComponent(id);
export const artiPortrait = `<svg width="76" height="76" viewBox="0 0 24 24" shape-rendering="crispEdges" aria-hidden="true">
  <path fill="#181819" d="M5 3h14v1h2v2h1v2h1v7h-1v2h-2v1h-2v1h-7v1H9v1H7v1H4v-2h1v-3H3v-2H2V8h1V6h1V4h1z"/>
  <path fill="#fff" d="M6 4h12v1h2v2h1v2h1v5h-1v2h-2v1h-2v1h-7v1H8v1H6v-4H4v-2H3V9h1V7h1V5h1z"/>
  <path fill="#181819" d="M9 9h2v4H9zm6 0h2v4h-2z"/>
</svg>`;
const agentFor = (state) =>
  state.caps?.agents?.find((a) => a.instanceId === state.draft.instanceId)?.instanceId ?? "";
const cancelled = (error) => toast(error.message);
const tabs = ["记忆", "自进化技能", "进化日志"];
const inputOptions = (values, selected) =>
  values.map((label) => `<option ${label === selected ? "selected" : ""}>${esc(label)}</option>`).join("");

export async function personalContext(instanceId) {
  if (!instanceId) return;
  try {
    const { preferences } = await api(endpoint(instanceId, "context"), { signal: AbortSignal.timeout(2500) });
    return preferences;
  } catch {
    return undefined;
  }
}

// Called only on a receipt for a locally submitted request. A shared project
// update, imported transcript or model response cannot create a private memory.
export async function rememberRequest(instanceId, prompt) {
  if (!instanceId) return;
  const text = explicitMemory(prompt);
  if (!text) return;
  try {
    const target = endpoint(instanceId);
    const data = await api(target);
    if (!data.features.memory || data.memories.some((m) => m.text === text)) return;
    if (text.length > 600) return toast("记忆未保存。请分成 600 字以内的内容。");
    const row = { id: uid(), group: "协作方式", text, enabled: true };
    await api(target, { method: "PUT", data: { ...data, memories: [row, ...data.memories] } });
    toast("已添加到当前 Agent 的记忆。");
  } catch (error) {
    toast("记忆未保存。" + error.message);
  }
}

export function renderArti({ root, state, actions, doc, save, instance }) {
  let active = 0;
  const projects = state.projects.filter((p) => !p.archived);
  const agentName = instance?.name ?? "本地预览";
  function learned() {
    if (active === 2)
      return doc.events.length
        ? `<div class="arti-items">${doc.events
            .map(
              (e) =>
                `<div>${icon("History", 16)}<span>${esc(e.action)}</span><small>${new Date(e.at).toLocaleString("zh-CN")}</small></div>`,
            )
            .join("")}</div>`
        : '<div class="arti-none">暂无进化日志</div>';
    if (active === 1) {
      if (!doc.features.skills) return '<div class="arti-none">自进化技能已关闭</div>';
      if (!instance) return '<div class="arti-none">连接 Agent 后可以学习该 Agent 的过往项目</div>';
      const matches = (doc.discoveries?.matches ?? []).filter(([id]) => recipeFor(id));
      const summary = doc.discoveries
        ? `已查看 ${doc.discoveries.checked} 个项目，找到 ${matches.length} 个常用技能`
        : "查看最近 24 个项目，找出至少在 4 个项目中使用过的技能";
      return `<div class="arti-items">
        <div><span>${summary}</span>${doc.discoveries ? '<button data-arti="clear">清除记录</button>' : ""}
          <button data-arti="scan" class="secondary">学习过往项目</button></div>
        ${matches
          .map(
            ([id, n]) => `<div><span>${esc(recipeFor(id).title)}<small> · ${n} 个项目</small></span>
          <button data-act="recipe" data-id="${esc(id)}">使用</button>
          <button class="secondary" data-arti="reuse" data-key="${esc(id)}">保存为个人技能</button></div>`,
          )
          .join("")}</div>`;
    }
    if (!doc.memories.length)
      return '<div class="arti-none">暂无记忆<button class="secondary" data-arti="add">去完善</button></div>';
    return `<div class="arti-items">
      ${memoryGroups
        .map((group) => {
          const list = doc.memories.filter((m) => m.group === group);
          return list.length
            ? `<h3>${group}</h3>${list
                .map(
                  (m) =>
                    `<div data-note="${m.id}"><span>${esc(m.text)}</span>${m.enabled ? "" : "<small>仅保存</small>"}
          <button data-arti="note" aria-label="记忆选项">${icon("Ellipsis", 16)}</button></div>`,
                )
                .join("")}`
            : "";
        })
        .join("")}</div>`;
  }
  function draw() {
    const daily = doc.daily ?? defaultDaily;
    root.innerHTML = `<section class="arti-header">
      <div class="arti-overview">
        <div class="arti-avatar">${artiPortrait}</div>
        <div><h1>Arti <small title="本地学习进度 · 保存 5 条记忆后升至 Lv.2">Lv.${doc.memories.length >= 5 ? 2 : 1}</small></h1>
          <p title="${esc(agentName)} · ${doc.memories.length} 条记忆">你的个人设计助理，与你一起创作、成长。</p></div>
      </div>
      <button data-arti="tell"><i>${icon("MessageCircle", 18)}</i><span><strong>说说你自己</strong>
        <small>告诉我你的工作、协作习惯和设计偏好</small></span>${icon("ChevronRight", 16)}</button>
      <button data-arti="learn"><i>${icon("FolderOpen", 18)}</i><span><strong>学习过往项目</strong>
        <small>选择项目，确认要保存的记忆</small></span>${icon("ChevronRight", 16)}</button>
    </section>
    <section class="arti-section"><h2>我能主动做的</h2>
      <div class="arti-features">${Object.entries(features)
        .map(
          ([key, [glyph, name, description]]) =>
            `<article><div>
          <button data-arti="feature" data-key="${key}" aria-label="${name}">
            <i>${icon(glyph, 19)}</i><span><strong>${name}</strong><small>${description}</small></span>
          </button>
          ${Object.hasOwn(defaultDaily, key) ? `<button data-arti="frequency" data-key="${key}" aria-label="${name}，每日触发 ${daily[key]} 次">${icon("Clock3", 13)}每日触发 ${daily[key]} 次${icon("ChevronRight", 13)}</button>` : ""}
          </div>
          <button data-arti="toggle" data-key="${key}" aria-label="${name}" role="switch" aria-checked="${doc.features[key]}"></button>
        </article>`,
        )
        .join("")}</div>
    </section>
    <section class="arti-section"><h2>我学会的</h2>
      <div class="personal-tabs">${tabs
        .map(
          (name, i) =>
            `<button data-arti="tab" data-key="${i}" aria-pressed="${active === i}">${name}</button>`,
        )
        .join("")}
        <span class="spacer"></span>${active === 0 ? '<button data-arti="add" aria-label="添加记忆">' + icon("Plus") + "</button>" : ""}
      </div>
      <div class="arti-learned">${learned()}</div>
    </section>`;
  }
  async function update(next) {
    await save(next);
    draw();
  }

  function editFrequency(key) {
    const daily = doc.daily ?? defaultDaily;
    const modal = dialog(
      "修改触发次数",
      `<div class="arti-frequency">
        <label for="arti-limit">${featureNames[key]}<output for="arti-limit"></output></label>
        <input id="arti-limit" type="range" min="0" max="8" step="1" value="${daily[key]}" aria-label="${featureNames[key]}每日触发次数">
        <div aria-hidden="true">${Array.from({ length: 9 }, (_, n) => `<span>${n}</span>`).join("")}</div>
        <p>仅在打开项目时主动提示，按本机日期计算。设为 0 可关闭主动提示，手动使用不计次数。</p>
      </div>`,
      '<button class="secondary" data-act="done">取消</button><button class="primary" data-save-frequency>确定</button>',
    );
    modal.dataset.panel = "arti-frequency";
    const field = $("#arti-limit", modal);
    const submit = $("[data-save-frequency]", modal);
    const display = () => {
      const value = `每日触发 ${field.value} 次`;
      $("output", modal).textContent = value;
      field.setAttribute("aria-valuetext", value);
    };
    field.oninput = display;
    display();
    field.focus();
    submit.onclick = async () => {
      field.disabled = submit.disabled = true;
      try {
        if (field.valueAsNumber !== daily[key])
          await update({ daily: { ...daily, [key]: field.valueAsNumber } });
        if (submit.isConnected) {
          modal.close();
          $(`[data-arti=frequency][data-key=${key}]`, root)?.focus({ preventScroll: true });
        }
      } catch (error) {
        cancelled(error);
      } finally {
        field.disabled = submit.disabled = false;
      }
    };
  }

  function editMemory(item = {}, title = "添加记忆") {
    const modal = dialog(
      title,
      `<form class="personal-form">
      <label>分类<select name="group">${inputOptions(memoryGroups, item.group)}</select></label>
      <label>记忆<textarea class="full-input" name="note" rows="5" required maxlength="600"
        placeholder="例如，先给我三个不同方向，确认后再延展">${esc(item.text)}</textarea></label>
      <div><button type="button" class="secondary" data-file>${icon("Upload", 15)} 导入文本</button>
        <input type="file" accept=".md,.txt" hidden></div>
      <label class="arti-enabled"><input type="checkbox" name="enabled" ${item.enabled !== false ? "checked" : ""}>在其他项目中使用</label>
      <p>仅供 ${esc(agentName)} 使用。${instance ? "优先使用近期启用的记忆，每次最多约 1800 字。停用后，新任务不再附加这条记忆。" : "本地记忆不会传给已连接的 Agent。"}</p>
      </form>`,
      '<button class="secondary" data-act="done">取消</button><button class="primary" data-submit>保存</button>',
    );
    const form = $("form", modal),
      submit = $("[data-submit]", modal);
    const { note, enabled, group } = form.elements;
    const file = $("input[type=file]", form);
    $("[data-file]", form).onclick = () => file.click();
    file.onchange = async () => {
      const f = file.files[0];
      if (!f) return;
      file.value = "";
      if (!/\.(txt|md)$/i.test(f.name) || f.size > 65536)
        return toast("请选择 64 KB 以内的 TXT 或 Markdown 文件。");
      try {
        const source = (await f.text()).trim();
        if (source.length > 600) return toast("每条记忆最多 600 字，请分段粘贴。");
        note.value = source;
        note.focus();
      } catch {
        toast("无法读取文件。");
      }
    };
    submit.onclick = async () => {
      if (!form.reportValidity() || !note.value.trim()) return note.focus();
      const row = {
        id: item.id || uid(),
        group: group.value,
        text: note.value.trim(),
        enabled: enabled.checked,
      };
      submit.disabled = true;
      try {
        active = 0;
        await update({ memories: [row, ...doc.memories.filter((m) => m.id !== row.id)] });
        if (form.isConnected) modal.close();
        toast("记忆已保存。");
      } catch (error) {
        cancelled(error);
      } finally {
        submit.disabled = false;
      }
    };
    form.onsubmit = (e) => {
      e.preventDefault();
      submit.click();
    };
    note.focus();
  }

  function chooseProject(key) {
    if (!projects.length) {
      dialog(
        featureNames[key] || "学习过往项目",
        "<p>创建项目后即可使用此功能。</p>",
        button("new", "Plus", "新建项目", "primary", true),
      );
      return;
    }
    const modal = dialog(
      featureNames[key] || "学习过往项目",
      `<div class="arti-projects">
      ${projects.map((p) => `<button data-project="${esc(p.id)}">${icon("Folder", 17)}<span>${esc(p.title)}</span>${icon("ChevronRight", 14)}</button>`).join("")}
    </div>`,
    );
    for (const el of $$("[data-project]", modal))
      el.onclick = async () => {
        const id = el.dataset.project;
        el.disabled = true;
        try {
          if (key !== "learn") {
            await actions.run("open", null, id);
            if (state.doc?.id === id) await perform(state, actions, key);
            return;
          }
          const project = await api(projectURL(id));
          if (!el.isConnected || !modal.open) return;
          const match = completedChats(project, doc.instanceId).at(-1);
          const colors = [
            ...new Set(project.nodes.filter((n) => !n.hidden && n.color).map((n) => n.color)),
          ].slice(0, 6);
          const draft = match?.prompt || (colors.length ? "常用配色 " + colors.join("、") : "");
          editMemory(
            { group: colors.length && !match ? "审美偏好" : "协作方式", text: draft.slice(0, 600) },
            "确认项目记忆",
          );
        } catch (error) {
          cancelled(error);
        } finally {
          el.disabled = false;
        }
      };
  }
  root.onclick = async (event) => {
    const btn = event.target.closest("[data-arti]");
    if (!btn) return;
    const { arti, key } = btn.dataset;
    try {
      if (arti === "frequency") return editFrequency(key);
      if (arti === "toggle") {
        const next = !doc.features[key];
        btn.disabled = true;
        await save({ features: { ...doc.features, [key]: next } });
        draw();
        $("[data-arti=toggle][data-key=" + key + "]", root)?.focus({ preventScroll: true });
        return;
      }
      if (arti === "feature") {
        if (key === "memory" || key === "skills") {
          active = key === "skills" ? 1 : 0;
          draw();
          $(".arti-learned", root).scrollIntoView({ block: "nearest" });
          return;
        }
        if (!doc.features[key]) return toast("请先开启" + featureNames[key] + "。");
        return chooseProject(key);
      }
      if (arti === "learn") return chooseProject("learn");
      if (arti === "scan") {
        btn.disabled = true;
        btn.textContent = "正在读取…";
        return await update({ learn: true });
      }
      if (arti === "clear") {
        if (await ask("清除学习记录", "已保存的个人技能和原项目将保留。", undefined, "清除"))
          await update({ forgetSkills: true });
        return;
      }
      if (arti === "reuse") {
        const recipe = recipeFor(key);
        return itemEditor(state, {
          type: "skill",
          kind: "chat",
          title: recipe.title,
          prompt: recipe.instruction || recipe.intro,
        });
      }
      if (arti === "tab") {
        active = Number(key);
        draw();
        $("[data-arti=tab][data-key='" + key + "']", root)?.focus({ preventScroll: true });
        return;
      }
      if (arti === "tell" || arti === "add")
        return editMemory({}, arti === "tell" ? "说说你自己" : "添加记忆");
      if (arti === "note") {
        const id = btn.closest("[data-note]").dataset.note;
        const item = doc.memories.find((m) => m.id === id);
        menu(
          btn,
          [
            ["编辑", "Pencil", "edit"],
            [item.enabled ? "仅保存" : "跨项目使用", "Layers", "toggle"],
            "-",
            ["删除", "Trash2", "remove", "", "danger"],
          ],
          async (action) => {
            if (action === "edit") return editMemory(item, "编辑记忆");
            if (action === "toggle")
              return update({
                memories: doc.memories.map((m) => (m.id === id ? { ...m, enabled: !m.enabled } : m)),
              });
            if (await ask("删除记忆", "以后的对话将不再附加这条记忆。", undefined, "删除"))
              await update({ memories: doc.memories.filter((m) => m.id !== id) });
          },
        );
      }
    } catch (err) {
      btn.disabled = false;
      if (arti === "scan") draw();
      cancelled(err);
    }
  };
  draw();
}

function showReview(state) {
  const { doc, canvas } = state;
  const pageId = doc.pageId;
  const issues = reviewCanvas(doc);
  const modal = dialog(
    "画布巡检",
    `<div class="arti-check">
    <p>本页 ${canvas.visible().length} 个可见图层。检查文字框、字号、纯色背景上的对比度和不透明度。</p>
    ${
      issues
        .map(({ id, reason, patch }, i) => {
          const layer = doc.nodes.find((n) => n.id === id);
          const suggestion = patch?.color || (patch?.h ? "高度 " + patch.h + " px" : "不透明度 100%");
          return `<article><strong>${esc(layerName(layer))}</strong><p>${esc(reason)}</p>
        <div><button class="secondary" data-locate="${i}">定位</button>
        ${patch ? `<button class="primary" data-fix="${i}">应用 · ${esc(suggestion)}</button>` : ""}</div></article>`;
        })
        .join("") || '<div class="arti-none">没有发现上述问题</div>'
    }
    </div>`,
  );
  for (const el of $$("button[data-locate],button[data-fix]", modal))
    el.onclick = () => {
      const issue = issues[el.dataset.fix ?? el.dataset.locate];
      const current =
        state.doc === doc &&
        doc.pageId === pageId &&
        !canvas.busy() &&
        reviewCanvas(doc).find(
          (entry) =>
            entry.id === issue.id &&
            entry.reason === issue.reason &&
            JSON.stringify(entry.patch) === JSON.stringify(issue.patch),
        );
      if (!current) return toast("画布已有变化，请重新巡检。");
      modal.close();
      canvas.select([current.id], true);
      if (el.dataset.fix && current.patch) {
        canvas.patch(current.patch);
        toast("已应用修改，可撤销。");
      }
    };
}
function showResearch(state, actions, topic = "") {
  const modal = dialog(
    "设计调研",
    `<div class="arti-check">
    <input class="full-input" type="search" placeholder="搜索本地灵感，例如品牌、海报、包装" aria-label="调研主题">
    <div class="arti-results"></div></div>`,
  );
  const input = $("input", modal),
    panel = $(".arti-results", modal);
  input.value = topic;
  let sources = works;
  let limit = 30;
  function draw() {
    const query = input.value
      .trim()
      .toLowerCase()
      .split(/[\s、，,]+/);
    const list = sources.filter((w) =>
      query.some((q) => (w.title + w.category + w.prompt).toLowerCase().includes(q)),
    );
    panel.innerHTML =
      list
        .slice(0, limit)
        .map(
          (w, i) => `<article>
      ${w.src ? `<img loading="lazy" src="${esc(w.src)}" alt="${esc(w.title)}">` : w.asset ? thumb(w.asset) : icon("Link2", 26)}
      <div><h3>${esc(w.title)}</h3><p>${esc(w.prompt)}</p>
      <div><button class="secondary" data-source="${i}">加入到对话</button>${w.key || w.asset ? button(w.asset ? "place" : "place-example", "Plus", "加入画布", "", true, `data-id="${esc(w.asset || w.key)}"`) : ""}</div>
      </div></article>`,
        )
        .join("") || '<div class="arti-none">没有匹配的本地作品</div>';
    if (list.length > limit) {
      panel.insertAdjacentHTML("beforeend", "<button data-more>加载更多</button>");
      $("[data-more]", panel).onclick = () => {
        limit += 30;
        draw();
      };
    }
    for (const btn of $$("[data-source]", panel))
      btn.onclick = () => {
        const work = list[Number(btn.dataset.source)];
        const refs = [...(state.draft.refs ?? [])];
        if (work.asset && !refs.includes(work.asset)) refs.push(work.asset);
        if (refs.length > 10) return toast("请先移除部分参考素材。");
        const draft = [
          state.draft.prompt,
          "参考「" + work.title + "」的方向，分析如何用于本项目。\n" + work.prompt,
        ]
          .filter(Boolean)
          .join("\n\n");
        if (draft.length > 4000) return toast("请先缩短创作描述。");
        modal.close();
        actions.direct({ ...state.draft, kind: "chat", prompt: draft, refs });
      };
  }
  input.oninput = () => {
    limit = 30;
    draw();
  };
  draw();
  input.focus();
  api("api/personal/clips")
    .then(({ clips }) => {
      if (!panel.isConnected || !modal.open || !clips.length) return;
      const saved = clips.map(({ title, source, board, url, asset }) => ({
        title,
        asset,
        category: board,
        prompt: [source === "pinterest" ? "Pinterest" : "灵感采集", board, url].filter(Boolean).join(" · "),
      }));
      sources = [...works, ...saved];
      draw();
    })
    .catch(() => {
      if (panel.isConnected && modal.open) toast("暂时读不到灵感采集，仍可查看本地作品。");
    });
}
async function perform(state, actions, key, topic) {
  if (!state.doc) return;
  if (key === "review") return showReview(state);
  if (key === "research") return showResearch(state, actions, topic);
  if (key === "feedback") {
    const { doc, draft } = state;
    const pageId = doc.pageId;
    const text = commentDraft(doc);
    if (!text) return toast("当前页没有待处理的评论。");
    if (
      (draft.prompt || draft.refs?.length || draft.skill || draft.personal) &&
      !(await ask("新建改稿对话", "当前未发送的草稿和参考素材将被替换。", undefined, "继续"))
    )
      return;
    if (state.doc !== doc || doc.pageId !== pageId || commentDraft(doc) !== text)
      return toast("画布或评论已更新，请重新整理。");
    await actions.run("new-chat");
    return actions.direct({ kind: "chat", prompt: text, refs: [] });
  }
}

const activeTips = new WeakMap();

export async function showAssistant(state, anchor, actions) {
  const id = agentFor(state);
  const { features: enabled } = await api(endpoint(id, "features"));
  if (!anchor.isConnected || agentFor(state) !== id) return;
  menu(
    anchor,
    [
      enabled.review && [
        "画布巡检",
        "Scan",
        "review",
        anchor.dataset.review && anchor.dataset.review + " 处",
      ],
      enabled.research && ["设计调研", "ScanSearch", "research", anchor.dataset.research],
      enabled.feedback && ["反馈改稿", "MessagesSquare", "feedback"],
      (enabled.review || enabled.research || enabled.feedback) && "-",
      ["设计委托", "Clock3", "schedules"],
      ["Arti 与记忆", "Bot", "arti"],
    ],
    (key) => {
      if (["schedules", "arti"].includes(key)) return actions.page(key);
      const topic = activeTips.get(anchor)?.(key);
      return perform(state, actions, key, topic);
    },
  );
}

export function watchReview(state) {
  const { doc } = state;
  const button = $('[data-act="arti"]');
  const marker = $("#save");
  if (!marker || !button) return () => {};
  const panel = document.createElement("div");
  panel.className = "arti-notices";
  panel.setAttribute("aria-live", "polite");
  panel.hidden = true;
  button.after(panel);
  let timer, preferences, scope, pageId;
  let stopped = false;
  let queue = Promise.resolve();
  const attempted = new Set();
  const shown = new Set();
  const active = () => !stopped && state.doc === doc && marker.isConnected && button.isConnected;
  const visible = () =>
    active() &&
    document.visibilityState !== "hidden" &&
    !$("#modal")?.open &&
    !state.canvas.busy() &&
    (button.checkVisibility?.() ?? true);
  function hide(name) {
    const value = button.dataset[name];
    delete button.dataset[name];
    shown.delete(name);
    panel.querySelector(`[data-arti-tip="${name}"]`)?.remove();
    panel.hidden = !shown.size;
    return value;
  }
  function clear() {
    hide("review");
    hide("research");
  }
  activeTips.set(button, hide);
  function show(name, value) {
    if (button.dataset[name] === String(value)) return;
    hide(name);
    button.dataset[name] = value;
    shown.add(name);
    panel.hidden = false;
    const hint = document.createElement("button");
    hint.dataset.artiTip = name;
    hint.textContent = name === "review" ? `${value} 处待检查` : `${value}参考`;
    hint.title = featureNames[name];
    hint.onclick = () => {
      const topic = hide(name);
      if (active()) perform(state, state.actions, name, topic).catch(cancelled);
    };
    panel.prepend(hint);
  }
  panel.innerHTML = `<button aria-label="关闭主动提示">${icon("X", 12)}</button>`;
  $("button", panel).onclick = clear;
  async function check() {
    if (!visible()) return;
    if (pageId !== doc.pageId) {
      clear();
      pageId = doc.pageId;
    }
    const id = agentFor(state);
    const current = JSON.stringify([id, new Date().toDateString()]);
    if (scope !== current) {
      clear();
      attempted.clear();
      preferences = null;
      scope = current;
    }
    if (!preferences)
      preferences = await api(endpoint(id, "features"), { signal: AbortSignal.timeout(5000) });
    if (!visible() || id !== agentFor(state) || preferences?.instanceId !== id) return;
    const candidates = {};
    for (const name of Object.keys(defaultDaily)) {
      if (!preferences.features[name] || preferences.daily?.[name] === 0) {
        hide(name);
        continue;
      }
      if (attempted.has(name) && !shown.has(name)) continue;
      const value = name === "review" ? reviewCanvas(doc).length : referenceTopic(doc, works);
      if (!value) hide(name);
      else if (shown.has(name)) show(name, value);
      else candidates[name] = value;
    }
    const requestTips = Object.keys(candidates);
    if (!requestTips.length) return;
    const page = doc.pageId;
    const { granted } = await api(endpoint(id), {
      method: "PUT",
      data: { instanceId: id, requestTips, offset: new Date().getTimezoneOffset() },
      signal: AbortSignal.timeout(5000),
    });
    if (!active() || id !== agentFor(state)) return;
    for (const name of requestTips) attempted.add(name);
    if (!visible() || page !== doc.pageId) return;
    for (const name of granted) show(name, candidates[name]);
  }
  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(() => {
      queue = queue.then(check).catch(() => {
        preferences = null;
      });
    }, 450);
  }
  function refresh() {
    preferences = null;
    schedule();
  }
  const observer = new MutationObserver(schedule);
  observer.observe(marker, { attributes: true, attributeFilter: ["title"] });
  const compose = $("#compose");
  if (compose) observer.observe(compose, { childList: true });
  const modal = $("#modal");
  if (modal) observer.observe(modal, { attributes: true, attributeFilter: ["open"] });
  const studio = $("#studio");
  if (studio) observer.observe(studio, { attributes: true, attributeFilter: ["data-panel"] });
  window.addEventListener("focus", refresh);
  document.addEventListener("visibilitychange", refresh);
  schedule();
  return () => {
    stopped = true;
    clearTimeout(timer);
    window.removeEventListener("focus", refresh);
    document.removeEventListener("visibilitychange", refresh);
    observer.disconnect();
    activeTips.delete(button);
    clear();
    panel.remove();
  };
}
