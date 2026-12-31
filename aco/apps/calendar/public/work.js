// Work is grouped by local completion / submission date, never the last edit.
export function collect(items, now, key) {
  const days = new Map();
  const pending = { me: [], agent: [] };
  const seen = new Set();
  const today = key(now);
  for (const item of items) {
    if (item.prUrl) {
      if (seen.has(item.prUrl)) continue;
      seen.add(item.prUrl);
    } else if (!item.assignee) continue;
    const due = item.allDay ? item.start : key(new Date(item.start));
    const day = item.completedAt ? key(new Date(item.completedAt)) : due;
    const bucket = days.get(day) ?? { done: [], late: [], open: [] };
    days.set(day, bucket);
    if (item.prUrl || item.completedAt) bucket.done.push(item);
    else {
      pending[item.assignee].push(item);
      const overdue = item.allDay ? due < today : Date.parse(item.start) < now.getTime();
      (overdue ? bucket.late : bucket.open).push(item);
    }
  }
  return { days, pending };
}

export function parsePRs(raw) {
  const rows = JSON.parse(raw);
  if (!Array.isArray(rows) || !rows.length || rows.length > 500) throw Error();
  const unique = new Map();
  for (const { url, title, createdAt } of rows) {
    if (typeof url !== "string" || !/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/[1-9]\d*$/i.test(url)
      || typeof title !== "string" || !title.trim() || !Number.isFinite(Date.parse(createdAt))) throw Error();
    const prUrl = url.toLowerCase();
    unique.set(prUrl, { prUrl, title: title.trim().slice(0, 200), start: new Date(createdAt).toISOString() });
  }
  return [...unique.values()];
}

function el(tag, label, cls) {
  const node = document.createElement(tag);
  if (label != null) node.textContent = label;
  if (cls) node.className = cls;
  return node;
}

function button(label, action, cls = "ghost") {
  const node = el("button", label, cls);
  node.onclick = action;
  return node;
}

function shift(date, n) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + n);
}

export function createWorkView({ request, openEditor, dateKey, localDate, toast, uiLocale, reload, isPhone }) {
  const $ = id => document.getElementById(id);
  const t = (zh, en) => uiLocale.startsWith("zh") ? zh : en;
  const names = { event: t("日程", "Event"), me: t("我的待办", "My tasks"),
    agent: t("Agent 待办", "Agent tasks"), pr: t("我提交的 PR", "My PRs") };
  const done = t("已完成", "Done");
  const late = t("已逾期", "Overdue");
  const root = $("work");
  const form = $("form");
  const badge = item => item.prUrl ? "PR" : (item.completedAt ? "✓ " : "") + names[item.assignee];
  for (const [value, label] of Object.entries(names)) form.category.add(new Option(label, value));
  $("done-line").querySelector("span").textContent = done;
  function typeChanged() {
    const type = form.category.value;
    $("done-line").hidden = !["me", "agent"].includes(type);
    form.prUrl.hidden = type !== "pr";
    form.prUrl.required = type === "pr";
    form.prUrl.disabled = type !== "pr";
  }
  form.category.onchange = typeChanged;
  function prepare(form, item, category) {
    form.category.value = category ?? item?.assignee ?? (item?.prUrl ? "pr" : "event");
    form.done.checked = !!item?.completedAt;
    form.prUrl.value = item?.prUrl ?? "";
    typeChanged();
  }
  function fields(form, item) {
    const type = form.category.value;
    const task = type === "me" || type === "agent";
    if (!task && type === "event" && !item?.assignee && !item?.prUrl) return {};
    return {
      assignee: task ? type : null,
      completedAt: task && form.done.checked ? item?.completedAt ?? new Date().toISOString() : null,
      prUrl: type === "pr" ? form.prUrl.value : null,
    };
  }

  let selected = dateKey(new Date());
  let end = localDate(selected);
  let items = [];
  let sequence = 0;
  let importing = false;
  let github = [];
  let syncing = false;
  let checkedAt = 0;
  let syncLabel = "";
  const embedded = window.parent !== window;
  const interval = 15 * 60_000;

  // Keep host-only data in this view. Never copy private PRs into shared events.
  async function syncPRs(force = false) {
    if (!embedded || syncing || root.hidden || document.hidden ||
        (!force && Date.now() - checkedAt < interval)) return;
    syncing = true;
    const { port1, port2 } = new MessageChannel();
    let timer;
    try {
      const answer = await new Promise((resolve, reject) => {
        timer = setTimeout(reject, 45_000);
        port1.onmessage = ({ data }) => resolve(data);
        window.parent.postMessage({ type: "pac.calendar.authoredPRs" }, "*", [port2]);
      });
      if (!Array.isArray(answer?.rows)) throw Error();
      const rows = answer.rows;
      github = rows.length ? parsePRs(JSON.stringify(rows)) : [];
      syncLabel = answer.partial ? t("仅同步了部分 PR", "Partial PR results")
        : t("已同步", "Synced") + " " + new Date().toLocaleTimeString(uiLocale, { hour: "2-digit", minute: "2-digit" });
    } catch {
      syncLabel = github.length ? t("同步失败，显示上次结果", "Sync failed, showing previous results")
        : t("无法同步，请检查 PAC 的 GitHub 登录和项目", "Check GitHub connection and projects in PAC");
    } finally {
      clearTimeout(timer);
      port1.close();
      syncing = false;
      checkedAt = Date.now();
      if (!root.hidden && root.querySelector(".heat")) render();
    }
  }
  if (embedded) {
    window.setInterval(() => void syncPRs(true), interval);
    document.addEventListener("visibilitychange", () => void syncPRs());
    window.addEventListener("focus", () => void syncPRs());
  }
  $("to-work").textContent = t("工作", "Work");
  $("to-calendar").textContent = t("日历", "Calendar");
  function show(active, initial = false) {
    document.body.classList.toggle("working", active);
    root.hidden = !active;
    $("to-work").setAttribute("aria-pressed", String(active));
    $("to-calendar").setAttribute("aria-pressed", String(!active));
    if (active && !initial) void refresh();
  }
  $("to-work").onclick = () => show(true);
  $("to-calendar").onclick = () => show(false);

  async function refresh() {
    if (root.hidden || importing) return;
    void syncPRs();
    const id = ++sequence;
    try {
      const result = await request("api/work");
      if (sequence !== id) return;
      items = result.items;
      render();
    } catch (error) {
      if (sequence === id) root.replaceChildren(button(t("加载失败，重试", "Retry loading"), refresh));
    }
  }

  async function toggle(item, input) {
    input.disabled = true;
    try {
      await request("api/events/" + item.id, { method: "PATCH", body: JSON.stringify({
        expectedVersion: item.version, completedAt: input.checked ? new Date().toISOString() : null,
      }) });
    } catch (error) { toast(error.message); }
    await reload();
  }

  const dueKey = item => item.allDay ? item.start : dateKey(new Date(item.start));
  function row(item, overdue = false) {
    const line = el("div", null, "work-row");
    if (!item.prUrl) {
      const input = el("input");
      input.type = "checkbox";
      input.checked = !!item.completedAt;
      input.setAttribute("aria-label", done + " · " + item.title);
      input.onchange = () => toggle(item, input);
      line.append(input);
    }
    const title = item.id ? button(item.title, () => openEditor(item), "work-title")
      : el("span", item.title, "work-title");
    line.append(title);
    if (item.prUrl) {
      const link = el("a", "#" + item.prUrl.split("/").pop());
      link.href = item.prUrl;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.title = item.prUrl;
      line.append(link);
    } else {
      const due = dueKey(item) + (item.allDay ? "" : " " + new Date(item.start)
        .toLocaleTimeString(uiLocale, { hour: "2-digit", minute: "2-digit" }));
      line.append(el("small", item.completedAt ? badge(item) : (overdue ? late + " · " : "") + due,
        overdue ? "late" : ""));
    }
    return line;
  }

  function importFile() {
    const input = el("input");
    input.type = "file";
    input.accept = ".json,application/json";
    input.onchange = async () => {
      const file = input.files[0];
      if (!file || importing) return;
      importing = true;
      sequence++;
      let count = 0;
      try {
        const rows = parsePRs(await file.text());
        const current = await request("api/work");
        const existing = new Set(current.items.map(item => item.prUrl));
        for (const record of rows) {
          if (existing.has(record.prUrl)) continue;
          await request("api/events", { method: "POST", body: JSON.stringify(record) });
          count++;
        }
        toast(t("新增 PR ", "Added PRs ") + count);
      } catch (error) {
        toast(t("导入中断，请检查 JSON，已新增 ", "Check JSON. Imported ") + count);
      } finally {
        importing = false;
        await reload();
      }
    };
    input.click();
  }

  function render() {
    const now = new Date();
    const today = dateKey(now);
    const { days, pending } = collect([...items, ...github], now, dateKey);
    const start = shift(end, -175 - (end.getDay() + 6) % 7);
    const panel = el("div", null, "work-inner");
    const head = el("div", null, "work-head");
    const go = date => {
      end = date;
      selected = dateKey(end);
      render();
    };
    const forward = button("›", () => go(new Date(Math.min(+shift(end, 182), +localDate(today)))), "icon");
    forward.disabled = dateKey(end) >= today;
    forward.ariaLabel = t("后 26 周", "Next 26 weeks");
    const back = button("‹", () => go(shift(end, -182)), "icon");
    back.ariaLabel = t("前 26 周", "Previous 26 weeks");
    head.append(el("h1", t("工作回顾", "Activity")), back, forward,
      button(t("今天", "Today"), () => go(localDate(today))),
      button("+ PR", () => openEditor(null, localDate(selected), undefined, "pr"), "primary"));
    panel.append(head);
    const heat = el("div", null, "heat");
    const summary = el("div", null, "work-summary");
    const detail = el("section", null, "work-box");
    const counts = { me: 0, agent: 0, pr: 0 };
    const highlights = [];
    let active = 0;
    const cells = [];
    function select(key) {
      selected = key;
      for (const cell of cells) cell.setAttribute("aria-pressed", String(cell.dataset.day === key));
      const bucket = days.get(key);
      detail.replaceChildren(el("h2", key + " · " + t("当天记录", "Day log")));
      if (!bucket) detail.append(el("p", t("这一天暂无记录", "No activity on this day")));
      else for (const item of [...bucket.done, ...bucket.late, ...bucket.open]) {
        detail.append(row(item, bucket.late.includes(item)));
      }
    }
    for (let i = 0; i < 182; i++) {
      const date = shift(start, i);
      const key = dateKey(date);
      if (key > dateKey(end)) break;
      if (!i || (i % 7 === 0 && date.getDate() <= 7 && i >= 21 && i < 175)) {
        const label = el("small", date.toLocaleDateString(uiLocale, { month: "short" }));
        label.style.gridColumn = String(1 + i / 7);
        label.style.gridRow = "1";
        heat.append(label);
      }
      const bucket = days.get(key);
      const n = bucket?.done.length ?? 0;
      const missed = bucket?.late.length ?? 0;
      if (n) {
        active++;
        for (const item of bucket.done) {
          counts[item.assignee ?? "pr"]++;
          highlights.unshift(item.title);
        }
      }
      const cell = button("", () => select(key), "square");
      cell.style.gridColumn = String(1 + Math.floor(i / 7));
      cell.style.gridRow = String(2 + i % 7);
      cell.dataset.day = key;
      cell.dataset.level = String(Math.min(n, 4));
      cell.classList.toggle("missed", missed > 0);
      cell.title = key + " · " + t("贡献 ", "Contributions ") + n + " · " + late + " " + missed;
      cell.setAttribute("aria-label", cell.title);
      cells.push(cell);
      heat.append(cell);
    }
    summary.append(el("small", dateKey(start) + " — " + dateKey(end)),
      el("strong", t(`${active} 天有贡献 · 我完成 ${counts.me} 项 · Agent 完成 ${counts.agent} 项 · 提交 ${counts.pr} 个 PR`,
        `${active} active days · Me ${counts.me} · Agent ${counts.agent} · ${counts.pr} PRs`)));
    if (highlights.length) summary.append(el("p", t("最近完成与提交 · ", "Recent work · ") + highlights.slice(0, 3).join(" / ")));
    const chart = el("section", null, "work-box");
    const legend = el("div", null, "legend");
    legend.append(el("small", t("完成或提交  0", "Done or submitted  0")));
    for (let i = 0; i <= 4; i++) {
      const swatch = el("i", null, "square");
      swatch.dataset.level = String(i);
      legend.append(swatch);
    }
    legend.append(el("small", "4+"), el("i", null, "square missed"), el("small", late));
    chart.append(summary, heat, legend);
    if (embedded) {
      const status = el("div", null, "work-head");
      const refreshPRs = button(t("刷新", "Refresh"), () => {
        void syncPRs(true);
        refreshPRs.disabled = syncing;
        if (syncing) status.firstChild.textContent = "GitHub · " + t("同步中…", "Syncing…");
      });
      refreshPRs.disabled = syncing;
      status.append(el("small", "GitHub · " + (syncing ? t("同步中…", "Syncing…") : syncLabel)), refreshPRs);
      chart.append(status);
    }
    panel.append(chart);
    const columns = el("div", null, "work-columns");
    for (const owner of ["me", "agent"]) {
      const group = el("section", null, "work-box");
      const list = pending[owner];
      const heading = el("div", null, "work-head");
      heading.append(el("h2", names[owner] + " · " + list.length),
        button(t("＋ 新增", "＋ Add"), () => openEditor(null, localDate(selected), undefined, owner)));
      group.append(heading);
      if (!list.length) group.append(el("p", t("暂无待办", "No open tasks")));
      const due = item => item.allDay ? +localDate(item.start) : Date.parse(item.start);
      for (const item of list.sort((a, b) => due(a) - due(b))) {
        group.append(row(item, days.get(dueKey(item)).late.includes(item)));
      }
      columns.append(group);
    }
    select(selected);
    const info = el("details");
    info.append(el("summary", t("从 GitHub 导入我的 PR", "Import my PRs from GitHub")),
      el("p", t("在终端导出本人提交的 PR，选择生成的文件。按链接去重，每次最多 500 条。", "Export your PRs, then choose the JSON file. Up to 500 per import, deduplicated by URL.")),
      el("code", "gh search prs --author=@me --limit 500 --json title,url,createdAt > prs.json"),
      button(t("选择 JSON 文件", "Choose JSON file"), importFile));
    panel.append(columns, detail, info);
    root.replaceChildren(panel);
  }
  const params = new URLSearchParams(location.search);
  show(!isPhone && !params.has("pac_target") && !params.has("target"), true);
  return { prepare, fields, refresh, badge, get importing() { return importing; } };
}
