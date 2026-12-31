import { $, $$, api, ask, dialog, download, esc, icon, menu, storage, thumb, toast, uid } from "./common.js";
import { upload } from "./render.js";
import { cover } from "./skills.js";
import {
  calendarText,
  delegationIcons,
  delegationStatus,
  delegationSlot,
  localTime,
  nextDailyStart,
  periods,
} from "./personalModel.js";
import { projectURL } from "./session.js";

const templates = [
  [
    "每日视觉灵感雷达",
    "ScanSearch",
    159,
    "daily",
    "根据我提供的设计参考和品牌方向，整理今天值得尝试的三个视觉方向。每个方向给出构图、材质和配色建议，说明适合的应用场景。",
  ],
  [
    "每周电商竞品图追踪",
    "ShoppingBag",
    139,
    "weekly",
    "对比本周提供的竞品主图，总结信息层级、产品角度和促销文案的区别。按优先级给出三项可以测试的改进。",
  ],
  [
    "每日营销节点筹备",
    "Flag",
    151,
    "daily",
    "依据提供的营销日历，找出未来七天最适合品牌的两个节点。给出创意、渠道、尺寸与准备清单，日期缺失时先向我确认。",
  ],
  [
    "每周灵感情绪板",
    "Palette",
    133,
    "weekly",
    "围绕本周的品牌主题，整理三组风格各异的情绪板方案，列出参考素材、字体、颜色和光线。",
  ],
  [
    "小红书选题",
    "BookOpen",
    160,
    "daily",
    "根据我的品牌和目标受众，提议三个小红书选题。每个选题列出封面标题、构图和正文结构。",
  ],
  [
    "社媒选题周报",
    "MessagesSquare",
    138,
    "weekly",
    "从提供的资料中整理本周社交媒体选题，列出适配平台、配图思路、发布节奏和可核实的来源。",
  ],
];
const choices = (rows, value) =>
  rows
    .map(
      ([id, label]) => `<option value="${esc(id)}" ${value === id ? "selected" : ""}>${esc(label)}</option>`,
    )
    .join("");
const dateLabel = (stamp) => localTime(new Date(stamp)).replace("T", " ");
const button = (id, title, glyph, cls = "") =>
  `<button type="button" data-schedule="${id}" class="${cls}" aria-label="${esc(title)}">${glyph ? icon(glyph, 16) : ""}${esc(title)}</button>`;

// Keep wall-clock labels current without waking a closed app, sending prompts
// or requesting system notification permissions. Refresh when the user returns.
export function watchDates(state) {
  state.stopDates?.();
  const nav = $('.sidebar nav [data-id="schedules"]');
  if (!nav) return;
  const controller = new AbortController();
  const { signal } = controller;
  let timer,
    revision = 0,
    dates = [],
    updateList;
  const draw = () => {
    clearTimeout(timer);
    if (!nav.isConnected || signal.aborted || document.hidden) return;
    const now = new Date();
    const slots = dates.map(delegationSlot).filter(Boolean);
    const due = slots.filter((at) => at <= now).length;
    const title = due ? "设计委托 · " + due + " 项待处理" : "设计委托";
    nav.title = title;
    nav.setAttribute("aria-label", title);
    if (due) nav.dataset.due = String(due);
    else delete nav.dataset.due;
    updateList?.(now, due);
    const next = Math.min(...slots.filter((at) => at > now));
    if (Number.isFinite(next))
      timer = setTimeout(draw, Math.min(86400000, Math.max(10, next - Date.now() + 10)));
  };
  const load = async () => {
    if (document.hidden || !nav.isConnected) return;
    if (updateList) return draw();
    const n = ++revision;
    try {
      const result = await api("api/personal/dates", { signal });
      if (signal.aborted || n !== revision) return;
      dates = result.dates;
      draw();
    } catch {
      /* The rest of the sidebar also works offline. */
    }
  };
  state.updateDates = (rows, refresh) => {
    revision++;
    dates = rows;
    updateList = refresh;
    draw();
  };
  state.stopDates = () => {
    controller.abort();
    clearTimeout(timer);
    state.updateDates = null;
    state.stopDates = null;
  };
  window.addEventListener("focus", load, { signal });
  document.addEventListener("visibilitychange", load, { signal });
  if (state.page !== "schedules") void load();
}

export function renderSchedules({ root, state, actions, doc, save }) {
  const projects = state.projects.filter((p) => !p.archived);
  const agents = state.caps?.agents ?? [];
  const agentLabel = (id) =>
    !id ? "Agent" : agents.find((agent) => agent.instanceId === id)?.name || "Agent 不可用";
  function cards(all = false) {
    return `<div class="schedule-cards">${templates
      .slice(0, all ? templates.length : 3)
      .map(
        ([name, , art], index) =>
          `<button type="button" data-template="${index}"><span>${esc(name)}${icon("Plus", 16)}</span>${index === 1 ? '<i class="skill-art schedule-headphones" aria-hidden="true"></i>' : cover(art)}</button>`,
      )
      .join("")}</div>`;
  }
  let onlyDue = false;
  function updateRows(now, due) {
    if (!root.isConnected) return;
    const filter = $("[data-schedule=due]", root);
    if (!due) onlyDue = false;
    filter.hidden = !due;
    filter.setAttribute("aria-pressed", String(onlyDue));
    filter.textContent = "待处理 " + due;
    const byId = new Map(doc.tasks.map((t) => [t.id, t]));
    for (const row of $$("[data-task]", root)) {
      const task = byId.get(row.dataset.task);
      if (!task) continue;
      const pending = delegationSlot(task) <= now;
      row.classList.toggle("due", pending);
      row.hidden = onlyDue && !pending;
      $("small", row).textContent = periods[task.period] + " · " + delegationStatus(task, now);
    }
  }
  function draw() {
    root.innerHTML = `<div class="schedule-header"><h1>设计委托</h1>
      <button data-schedule="info" aria-label="设计委托说明" title="设置排期，到时手动发送给 Agent">${icon("Info", 15)}</button>
      <span class="spacer"></span><button data-schedule="due" hidden></button>${button("new", "新建委托", "", "primary")}</div>
      ${
        doc.tasks.length
          ? `<div class="schedule-rows">${doc.tasks
              .map((t) => {
                const label = delegationStatus(t);
                return `<div data-task="${t.id}">
          <button data-schedule="details">${icon(t.icon, 22)}<span><strong>${esc(t.title)}</strong><small>${periods[t.period]} · ${label}</small></span></button>
          ${button("run", "开始", "Play", "secondary")}
          <button data-schedule="more" aria-label="委托菜单">${icon("Ellipsis")}</button>
        </div>`;
              })
              .join("")}</div>`
          : ""
      }
      <section class="schedule-intro"><h2>设计委托给 Arti</h2>
        <p>提前安排设计任务，到时打开项目，确认后交给 Agent 执行。</p>${cards()}</section>`;
    state.updateDates?.(doc.tasks, updateRows);
  }

  async function storeTask(task) {
    const tasks = doc.tasks.some((t) => t.id === task.id)
      ? doc.tasks.map((t) => (t.id === task.id ? task : t))
      : [task, ...doc.tasks];
    await save({ tasks });
    if (root.isConnected) draw();
  }

  async function launch(task, trial) {
    checkAgent(task);
    if (task.project && !projects.some((p) => p.id === task.project))
      throw Error("此委托的项目已不可用，请先编辑委托。");
    if (trial && !doc.tasks.includes(task)) await storeTask(task);
    if (task.project) await actions.run("open", null, task.project);
    else await actions.newProject({ title: task.title });
    if (!state.doc || (task.project && state.doc.id !== task.project)) return;
    await actions.run("new-chat");
    const entry = { at: Date.now(), project: state.doc.id, thread: state.chatId, trial };
    prepare(task);
    try {
      await storeTask({ ...task, history: [entry, ...task.history].slice(0, 40) });
    } catch {
      toast("已填入委托，运行记录未能保存。");
    }
  }
  function checkAgent(task) {
    if (task.agent && !state.caps?.agents?.some((a) => a.instanceId === task.agent))
      throw Error("此委托的 Agent 已不可用，请先编辑委托。");
  }
  function prepare(task) {
    checkAgent(task);
    actions.direct({
      kind: "chat",
      prompt: task.prompt,
      refs: task.refs,
      ...(task.agent && { instanceId: task.agent }),
    });
    toast("已填入委托，确认后发送给 Agent。");
  }
  async function openHistory(task, entry) {
    await actions.run("open", null, entry.project);
    if (state.doc?.id !== entry.project) return;
    state.chatId = entry.thread;
    storage.set("chat-" + entry.project, entry.thread);
    if (state.doc.messages.some((m) => m.conversation === entry.thread)) state.openChat();
    else prepare(task);
  }
  function details(task) {
    const modal = dialog(
      task.title,
      `<div class="schedule-detail">
        <p>${periods[task.period]} · ${dateLabel(task.start)} · ${task.paused ? "已暂停" : "手动执行"}</p>
        <p>${esc(agentLabel(task.agent))} · ${esc(task.project ? projects.find((p) => p.id === task.project)?.title || "项目不可用" : "新建项目")}
          · ${task.budget ? "预算 " + task.budget + " 积分" : "未设置预算"}</p>
        <div>${esc(task.prompt)}</div>
        <div class="schedule-refs">${task.refs.map((id) => thumb(id)).join("")}</div>
        <h3>运行历史</h3>
        ${
          task.history
            .map(
              (
                entry,
                i,
              ) => `<button data-entry="${i}">${entry.trial ? "试运行" : "手动运行"} · ${dateLabel(entry.at)}
          <span class="spacer"></span><small>${!i ? "读取中…" : "查看项目"}</small>${icon("ChevronRight", 14)}</button>`,
            )
            .join("") || "<p>暂无运行记录</p>"
        }
      </div>`,
      button("edit", "编辑", "Pencil", "secondary") + button("run", "开始", "Play", "primary"),
    );
    const latest = task.history[0];
    if (latest) {
      const el = $("[data-entry] small", modal);
      api(projectURL(latest.project))
        .then((project) => {
          const message = project.messages.find((m) => m.conversation === latest.thread && m.job);
          el.textContent =
            {
              pending: "运行中",
              completed: "已完成",
              paused: "查询暂停",
              failed: "失败",
              stopped: "已停止",
              submitting: "提交中",
            }[message?.job.state] || "待发送";
        })
        .catch(() => {
          el.textContent = "无法读取项目";
        });
    }
    for (const el of $$("[data-entry]", modal))
      el.onclick = () => openHistory(task, task.history[el.dataset.entry]).catch((err) => toast(err.message));
    $("[data-schedule=edit]", modal).onclick = () => editor(task);
    $("[data-schedule=run]", modal).onclick = () => start(task, false);
  }
  function start(task, trial) {
    const modal = dialog(
      trial ? "试运行" : "开始委托",
      `<div class="schedule-detail"><h3>${esc(task.title)}</h3><p>${esc(task.prompt)}</p>
      <p>在${task.project ? "所选项目" : "新项目"}中准备新对话。发送前可以检查内容和模型。${trial && !doc.tasks.includes(task) ? (doc.tasks.some((t) => t.id === task.id) ? "试运行前会保存本次修改。" : "试运行时会先保存为暂停的委托。") : ""}</p></div>`,
      button("back", "返回", "", "secondary") + button("confirm", "前往项目", "ArrowRight", "primary"),
    );
    $("[data-schedule=back]", modal).onclick = () => (trial ? editor(task) : details(task));
    const confirm = $("[data-schedule=confirm]", modal);
    confirm.onclick = async () => {
      confirm.disabled = true;
      try {
        await launch(task, trial);
      } catch (error) {
        toast(error.message);
      } finally {
        confirm.disabled = false;
      }
    };
  }

  function editor(task, template) {
    const [day, time] = (task?.start || nextDailyStart("09:00")).split("T");
    const selected = task?.agent ?? state.draft.instanceId;
    const missingAgent = task?.agent && !agents.some((a) => a.instanceId === selected);
    const missingProject = task?.project && !projects.some((p) => p.id === task.project);
    const editing = task && doc.tasks.some((t) => t.id === task.id);
    const refs = [...(task?.refs ?? [])];
    const modal = dialog(
      editing ? "编辑设计委托" : "创建设计委托",
      `<form class="personal-form schedule-form">
      <div class="schedule-title">
        <button type="button" data-choose-icon aria-label="选择图标"></button>
        <input name="title" placeholder="委托名称" aria-label="委托名称" maxlength="80" required value="${esc(task?.title)}">
      </div>
      <div class="schedule-icons" hidden>${delegationIcons.map((id) => `<button type="button" data-icon="${id}" aria-label="${id}">${icon(id)}</button>`).join("")}</div>
      <div class="schedule-brief">
        <textarea name="prompt" required maxlength="3500" aria-label="指令" placeholder="描述任务要求、关注的内容和希望得到的结果">${esc(task?.prompt)}</textarea>
        <div class="schedule-refs"></div>
        <div><button type="button" data-upload title="上传参考素材" aria-label="上传参考素材">${icon("Plus")}</button>
          <input type="file" multiple hidden accept="image/png,image/jpeg,image/webp,image/gif,video/mp4,video/webm,video/quicktime,.mov">
          <label>${icon("CircleUserRound", 16)}<select name="agent" aria-label="Agent">
            ${missingAgent ? '<option value="missing" selected disabled>请重新选择 Agent</option>' : ""}
            ${choices([["", "Agent"], ...agents.map((a) => [a.instanceId, a.name])], selected)}</select></label>
        </div>
      </div>
      <label>执行时间</label>
      <div class="schedule-time">
        <select name="period" aria-label="重复频率">${choices(Object.entries(periods), task?.period ?? "daily")}</select>
        <input type="date" name="day" required value="${day}" aria-label="开始日期">
        <input type="time" name="clock" required value="${time}" aria-label="执行时间">
      </div>
      <label>任务推送至<select name="project" required aria-label="任务推送至">
        ${missingProject ? '<option value="" selected disabled>请选择可用项目</option>' : ""}
        ${choices([["new", "新建项目"], ...projects.map((p) => [p.id, p.title])], task?.project || "new")}</select></label>
      <label><span>单次积分预算 <small>当前积分以 ACO 为准</small></span>
        <input type="number" name="budget" min="0" max="999999" placeholder="预算可选" value="${task?.budget || ""}"></label>
      <small>按本机时间在侧栏提醒，需手动确认并发送。预算仅作记录，实际消耗由 ACO 决定。</small>
    </form><div class="schedule-template-picker" hidden>${cards(true)}</div>`,
      button("trial", "试运行", "Play") +
        '<span class="spacer"></span><button data-act="done" class="secondary">取消</button>' +
        button("save", editing ? "保存" : "创建", "", "primary"),
    );
    modal.dataset.panel = "delegation";
    const form = $("form", modal),
      fields = form.elements;
    const picker = $(".schedule-template-picker", modal);
    const heading = $(".dialog-head", modal);
    $("h2", heading).insertAdjacentHTML(
      "afterend",
      '<span class="spacer"></span>' + button("templates", "从模板创建", "LayoutTemplate"),
    );
    const from = $("[data-schedule=templates]", heading);
    const setPicker = (on) => {
      picker.hidden = !on;
      form.hidden = $("footer", modal).hidden = on;
      from.textContent = on ? "返回" : "从模板创建";
    };
    from.onclick = () => setPicker(picker.hidden);
    const updateDate = () => {
      fields.day.hidden = fields.period.value === "daily";
      fields.day.required = !fields.day.hidden;
    };
    fields.period.onchange = updateDate;
    const icons = $(".schedule-icons", form),
      iconBtn = $("[data-choose-icon]", form);
    const setIcon = (glyph) => {
      iconBtn.dataset.value = glyph;
      iconBtn.innerHTML = icon(glyph, 19) + icon("ChevronDown", 12);
      icons.hidden = true;
    };
    iconBtn.onclick = () => {
      icons.hidden = !icons.hidden;
    };
    for (const el of $$("[data-icon]", icons)) el.onclick = () => setIcon(el.dataset.icon);
    const fill = ([title, glyph, , period, prompt]) => {
      fields.title.value = title;
      fields.prompt.value = prompt;
      fields.period.value = period;
      setIcon(glyph);
      updateDate();
    };
    for (const el of $$("[data-template]", picker))
      el.onclick = () => {
        fill(templates[el.dataset.template]);
        setPicker(false);
      };
    setIcon(task?.icon || "Clock3");
    if (template) fill(template);
    updateDate();
    const file = $("input[type=file]", form);
    const uploadBtn = $("[data-upload]", form);
    const submit = $("[data-schedule=save]", modal);
    const trial = $("[data-schedule=trial]", modal);
    function attachments() {
      const list = $(".schedule-refs", form);
      list.innerHTML = refs
        .map(
          (id, i) =>
            `<button type="button" title="移除参考素材" data-ref="${i}">${thumb(id)}${icon("X", 12)}</button>`,
        )
        .join("");
      for (const btn of $$("[data-ref]", list))
        btn.onclick = () => {
          refs.splice(Number(btn.dataset.ref), 1);
          attachments();
        };
      uploadBtn.disabled = refs.length >= 10;
    }
    attachments();
    uploadBtn.onclick = () => file.click();
    file.onchange = async () => {
      submit.disabled = trial.disabled = uploadBtn.disabled = true;
      try {
        for (const f of file.files) {
          if (!form.isConnected || refs.length >= 10) break;
          const id = await upload(f);
          if (!refs.includes(id)) refs.push(id);
        }
      } catch (error) {
        toast(error.message);
      } finally {
        file.value = "";
        submit.disabled = trial.disabled = false;
        attachments();
      }
    };
    async function saveForm(test) {
      if (!form.reportValidity()) return;
      if (fields.agent.selectedOptions[0]?.disabled) return toast("请重新选择可用的 Agent。");
      const startTime =
        fields.period.value === "daily"
          ? task?.period === "daily" && fields.clock.value === time
            ? task.start
            : nextDailyStart(fields.clock.value)
          : fields.day.value + "T" + fields.clock.value;
      const item = {
        id: task?.id ?? uid(),
        title: fields.title.value.trim(),
        prompt: fields.prompt.value.trim(),
        refs,
        agent: fields.agent.value,
        project: fields.project.value === "new" ? "" : fields.project.value,
        icon: iconBtn.dataset.value,
        budget: Number(fields.budget.value),
        start: startTime,
        period: fields.period.value,
        paused: editing ? task.paused : test,
        history: task?.history ?? [],
      };
      if (!item.title || !item.prompt) return toast("请填写委托名称和指令。");
      if (test) return start(item, true);
      submit.disabled = trial.disabled = true;
      try {
        await storeTask(item);
        if (form.isConnected) modal.close();
      } catch (error) {
        toast(error.message);
      } finally {
        submit.disabled = trial.disabled = false;
      }
    }
    trial.onclick = () => saveForm(true);
    submit.onclick = () => saveForm(false);
    form.onsubmit = (e) => {
      e.preventDefault();
      submit.click();
    };
    fields.title.focus();
  }

  function exportCalendar(task) {
    const url = URL.createObjectURL(new Blob([calendarText(task)], { type: "text/calendar" }));
    download(url, "PAC-Art-" + task.id + ".ics");
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }

  root.onclick = async (e) => {
    const btn = e.target.closest("button");
    if (!btn) return;
    const task = doc.tasks.find((t) => t.id === btn.closest("[data-task]")?.dataset.task);
    const key = btn.dataset.schedule;
    if (key === "due") {
      onlyDue = !onlyDue;
      state.updateDates?.(doc.tasks, updateRows);
      return;
    }
    if (key === "info") {
      dialog(
        "设计委托说明",
        '<div class="schedule-detail"><p>设置任务指令、时间和目标项目，可以先试运行，查看将要发送的内容。</p>' +
          "<p>排期按本机时间显示，到期会在侧栏提示，也可导出到日历。到时点击「开始」准备对话，确认并发送后才会调用 Agent。</p>" +
          "<p>关闭 PAC Art 后不会自动执行。积分预算仅作记录，实际消耗取决于所用模型。</p></div>",
        '<button class="primary" data-act="done">知道了</button>',
      );
      return;
    }
    if (!task) return editor(null, templates[btn.dataset.template]);
    if (key === "details") return details(task);
    if (key === "run") return start(task, false);
    if (key === "more")
      menu(
        btn,
        [
          ["编辑", "Pencil", "edit"],
          ["试运行", "Play", "trial"],
          [task.paused ? "恢复排期" : "暂停", task.paused ? "Play" : "SquareStop", "toggle"],
          ["运行历史", "History", "history"],
          ["导出日历", "Download", "calendar"],
          "-",
          ["删除委托", "Trash2", "remove", "", "danger"],
        ],
        async (name) => {
          if (name === "edit") return editor(task);
          if (name === "trial") return start(task, true);
          if (name === "history") return details(task);
          if (name === "calendar") return exportCalendar(task);
          if (name === "toggle") return storeTask({ ...task, paused: !task.paused });
          if (await ask("删除委托", "关联项目与已有作品会保留。", undefined, "删除"))
            await save({ tasks: doc.tasks.filter((t) => t.id !== task.id) });
          draw();
        },
      );
  };
  draw();
}
