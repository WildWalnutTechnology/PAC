import { calendarError, ui, uiLocale, translateShell } from "./i18n.js";
// Relative URLs: the app may be served at the root of <app>.localhost or under the gateway's
// path form /pac/app/<id>/.
import { createPhoneCalendar, isPhoneCalendar } from "./phone.js";
import { createPacAppBridge } from "./pac-bridge.js";
import { createWorkView } from "./work.js";
translateShell();
const host = window.parent !== window ? createPacAppBridge({ appId: "pac.calendar" }) : null;
const api = (path) => new URL(path, document.baseURI).toString();
const $ = (id) => document.getElementById(id);

const weekday = new Intl.DateTimeFormat(uiLocale, { weekday: "narrow" });
const WEEKDAYS = Array.from({ length: 7 }, (_, n) => weekday.format(new Date(2024, 0, 1 + n)));
const isPhone = isPhoneCalendar(
  navigator.userAgent,
  matchMedia("(any-pointer: coarse)").matches,
  new URLSearchParams(location.search).get("pac_layout"),
  typeof screen === "undefined" ? Infinity : Math.min(screen.width, screen.height),
);
const compact = isPhone ? matchMedia("all") : matchMedia(
  "(any-pointer: coarse) and (max-width: 767px), (any-pointer: coarse) and (max-height: 450px)",
);

const state = {
  /** First day of the month on screen. */
  month: startOfMonth(new Date()),
  selectedDay: new Date(),
  showUpcoming: false,
  events: [],
  upcoming: [],
  editing: null,
};

function startOfMonth(date) {
  return new Date(date.getFullYear(), date.getMonth(), 1);
}

function localDate(key) {
  const [year, month, day] = key.split("-").map(Number);
  return new Date(year, month - 1, day);
}

const pad = (n) => String(n).padStart(2, "0");
const dateKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const localInput = (d) => `${dateKey(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
const dayLabel = (d) => d.toLocaleDateString(uiLocale, { month: "short", day: "numeric" });
const nextDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1);

function eventStart(event) {
  return event.allDay ? localDate(event.start) : new Date(event.start);
}
function eventEnd(event) {
  if (event.allDay) return nextDay(localDate(event.end ?? event.start));
  return event.end ? new Date(event.end) : new Date(new Date(event.start).getTime() + 3_600_000);
}
const timeLabel = (date) => date.toLocaleTimeString(uiLocale, { hour: "2-digit", minute: "2-digit" });

function eventLabel(event, selected) {
  const start = eventStart(event);
  const sameDay = selected && dateKey(start) === dateKey(state.selectedDay);
  const prefix = sameDay ? "" : dayLabel(start) + " ";
  if (event.allDay) {
    if (compact.matches && event.end && event.end !== event.start) {
      const end = localDate(event.end);
      return ui("{0} – {1} 全天", dayLabel(start), dayLabel(end));
    }
    return prefix + ui("全天");
  }
  const from = prefix + timeLabel(start);
  if (!compact.matches || !event.end) return from;
  const end = eventEnd(event);
  const endDate = dateKey(end) === dateKey(start) ? "" : dayLabel(end) + " ";
  return `${from} – ${endDate}${timeLabel(end)}`;
}

function overlapsDay(day) {
  const start = new Date(day.getFullYear(), day.getMonth(), day.getDate());
  const end = nextDay(day);
  return (event) => eventEnd(event) > start && eventStart(event) < end;
}

function toast(text) {
  const el = $("toast");
  el.textContent = text;
  el.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (el.hidden = true), 3200);
}

function syncStatus(message) {
  $("sync").textContent = message;
  phone?.updateSync(message);
}

function syncError(error) {
  syncStatus(ui("没有连上"));
  toast(error.message);
}

function editorError(error) {
  $("form-error").textContent = error.message;
  $("form-error").hidden = false;
  $("form-error").scrollIntoView({ block: "nearest" });
}

async function request(path, init) {
  const res = await fetch(api(path), {
    ...init,
    headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok)
    throw Object.assign(new Error(body.message ? calendarError(body.message) : ui("请求失败（{0}）", res.status)), { status: res.status, body });
  return body;
}

/** Fetch six weeks so changing layouts doesn't require a second request. */
function gridDays(month, trim = false) {
  const first = new Date(month);
  const offset = (first.getDay() + 6) % 7;
  const start = new Date(first.getFullYear(), first.getMonth(), 1 - offset);
  const last = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  return Array.from(
    { length: trim ? Math.ceil((offset + last) / 7) * 7 : 42 },
    (_, i) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + i),
  );
}

let latestLoad = 0;
async function load() {
  const sequence = ++latestLoad;
  void work.refresh();
  phone?.loadStatus("loading");
  try {
    await loadEvents(sequence);
  } catch (error) {
    if (phone) {
      if (sequence !== latestLoad) return;
      phone.loadStatus("failed");
      syncStatus(ui("没有连上"));
      return;
    }
    throw error;
  }
}

async function loadEvents(sequence) {
  const days = gridDays(state.month);
  const from = days[0];
  const to = nextDay(days[41]);
  const now = new Date();
  const [range, upcoming] = await Promise.all([
    request(`api/events?calendar=1&from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(to.toISOString())}`),
    request(`api/events?calendar=1&from=${encodeURIComponent(now.toISOString())}&limit=12`),
  ]);
  if (sequence !== latestLoad) return;
  if (phone) {
    if (!Array.isArray(range.events) || !Array.isArray(upcoming.events)) throw new Error(ui("无法读取日程"));
    state.loadedMonth = state.month.getTime();
    phone.loadStatus("loaded");
  }
  state.events = range.events;
  state.upcoming = upcoming.events;
  if (phone) await phone.refreshDetail();
  if (sequence !== latestLoad) return;
  render();
  syncStatus(ui("已同步"));
}

function render() {
  if (phone) return phone.render();
  $("month").textContent = state.month.toLocaleDateString(uiLocale, {
    year: "numeric",
    month: "long",
  });
  $("weekdays").replaceChildren(
    ...WEEKDAYS.map((name) => Object.assign(document.createElement("span"), { textContent: name })),
  );
  const today = dateKey(new Date());
  const days = gridDays(state.month, compact.matches);
  const cells = days.map((day) => {
    const events = state.events.filter(overlapsDay(day));
    const cell = document.createElement("div");
    cell.className = "cell";
    if (day.getMonth() !== state.month.getMonth()) cell.classList.add("other");
    if (dateKey(day) === today) cell.classList.add("today");
    const head = document.createElement("button");
    head.className = "day";
    const number = document.createElement("span");
    number.textContent = String(day.getDate());
    head.append(number);
    cell.append(head);
    if (compact.matches) {
      head.dataset.date = dateKey(day);
      head.setAttribute("aria-label", ui("{0}，日程数：{1}", dayLabel(day), events.length));
      if (dateKey(day) === today) head.setAttribute("aria-current", "date");
      if (events.length) cell.classList.add("has-events");
      head.addEventListener("click", () => selectDay(day));
      return cell;
    }
    head.title = ui("在这天新建日程");
    head.addEventListener("click", () => openEditor(null, day));
    for (const event of events) {
      const chip = document.createElement("button");
      chip.className = event.allDay ? "chip all-day" : "chip";
      chip.textContent = event.allDay ? event.title : `${timeLabel(eventStart(event))} ${event.title}`;
      if (event.assignee || event.prUrl) chip.textContent = work.badge(event) + " " + chip.textContent;
      chip.addEventListener("click", () => openEditor(event));
      cell.append(chip);
    }
    return cell;
  });
  $("grid").replaceChildren(...cells);
  renderAgenda();
}

function renderAgenda() {
  const day = state.selectedDay;
  const selected = compact.matches && !state.showUpcoming;
  if (compact.matches) {
    const key = dateKey(day);
    for (const button of $("grid").querySelectorAll(".day")) {
      button.setAttribute("aria-pressed", String(selected && button.dataset.date === key));
    }
    $("selected-day").textContent = day.toLocaleDateString(uiLocale, {
      month: "short", day: "numeric", weekday: "short",
    });
    $("selected-day").setAttribute("aria-pressed", String(selected));
    $("show-upcoming").setAttribute("aria-pressed", String(!selected));
  }
  const events = selected ? state.events.filter(overlapsDay(day)) : state.upcoming;
  const list = events.map((event) => {
    const item = document.createElement("li");
    const row = document.createElement("button");
    row.className = "event-row";
    row.addEventListener("click", () => openEditor(event));
    const when = document.createElement("span");
    when.className = "when";
    when.textContent = eventLabel(event, selected);
    const title = document.createElement("span");
    title.className = "title";
    title.textContent = event.title;
    row.append(when, title);
    if (compact.matches && event.location) {
      const location = document.createElement("span");
      location.className = "location";
      location.textContent = event.location;
      row.append(location);
    }
    if (event.updatedBy && event.updatedBy.kind !== "user") {
      const by = document.createElement("span");
      by.className = "by";
      by.textContent = ui("由 {0} 修改", event.updatedBy.label ?? "Agent");
      row.append(by);
    }
    item.append(row);
    return item;
  });
  if (list.length === 0) {
    const empty = document.createElement("li");
    empty.className = "empty";
    empty.textContent = selected ? ui("当天没有日程") : ui("没有接下来的日程");
    if (selected) {
      const add = document.createElement("button");
      add.textContent = ui("添加当天日程");
      add.addEventListener("click", () => openEditor(null, day));
      empty.append(add);
    }
    list.push(empty);
  }
  $("upcoming").replaceChildren(...list);
}

function selectDay(day, refresh = false) {
  const month = startOfMonth(day);
  const changed = state.month.getTime() !== month.getTime();
  state.selectedDay = day;
  state.showUpcoming = false;
  if (changed || phone) {
    state.month = month;
    render();
  } else {
    renderAgenda();
  }
  $("upcoming").scrollTop = 0;
  if (changed || refresh) void load().catch(syncError);
}

function moveMonth(offset) {
  const year = state.month.getFullYear();
  const month = state.month.getMonth() + offset;
  const last = new Date(year, month + 1, 0).getDate();
  selectDay(new Date(year, month, Math.min(state.selectedDay.getDate(), last)));
}

function fitEditor() {
  const viewport = window.visualViewport;
  const editor = $("editor");
  if (!viewport || !editor.open || !compact.matches) return;
  editor.style.setProperty("--editor-top", `${viewport.offsetTop}px`);
  editor.style.setProperty("--editor-height", `${viewport.height}px`);
  if (document.activeElement?.matches("input, textarea")) {
    document.activeElement.scrollIntoView({ block: "nearest" });
  }
}

let editorSession = 0;
function openEditor(event, day, selectedHour, category) {
  editorSession++;
  state.editing = event;
  const form = $("form");
  form.reset();
  work.prepare(form, event, category);
  $("form-error").hidden = true;
  $("editor-title").textContent = event ? ui("编辑日程") : ui("新建日程");
  $("delete").hidden = !event;
  $("delete").disabled = $("save").disabled = false;
  $("ask").hidden = !host || !event;
  $("ask").disabled = false;
  const start = event ? eventStart(event) : new Date(day ?? Date.now());
  if (!event) {
    const now = new Date();
    const today = compact.matches && dateKey(start) === dateKey(now);
    const hour = today ? Math.min(now.getHours() + 1, 23) : 9;
    start.setHours(selectedHour ?? (day ? hour : now.getHours() + 1), 0, 0, 0);
  }
  const end = event ? eventEnd(event) : new Date(start.getTime() + 3_600_000);
  form.title.value = event?.title ?? "";
  form.allDay.checked = event?.allDay === true || !!category;
  form.start.type = form.end.type = form.allDay.checked ? "date" : "datetime-local";
  form.start.value = form.allDay.checked ? event?.start ?? dateKey(start) : localInput(start);
  form.end.value = category ? "" : event?.allDay ? (event.end ?? "") : event?.end || !event ? localInput(end) : "";
  form.start.dataset.time = "09:00";
  form.end.dataset.time = "10:00";
  form.location.value = event?.location ?? "";
  form.notes.value = event?.notes ?? "";
  host?.reportContext(event ? {
    target: event.id,
    selection: { kind: "calendar-event", ids: [event.id], revision: event.version },
  } : {});
  phone?.displayDates();
  $("editor").showModal();
  $("editor").querySelector(".editor-fields").scrollTop = 0;
  if (phone && event) $("editor-title").focus();
  else if (!compact.matches || !event) form.title.focus();
  fitEditor();
}

function changeAllDay() {
  const form = $("form");
  for (const field of [form.start, form.end]) {
    const [date, time] = field.value.split("T");
    if (time) field.dataset.time = time;
    field.type = form.allDay.checked ? "date" : "datetime-local";
    if (date) field.value = form.allDay.checked ? date : `${date}T${field.dataset.time}`;
  }
}

function formBody() {
  const form = $("form");
  const allDay = form.allDay.checked;
  const time = (value) => {
    if (!value) return null;
    return allDay ? value.slice(0, 10) : new Date(value).toISOString();
  };
  return {
    ...work.fields(form, state.editing),
    title: form.title.value,
    allDay,
    start: time(form.start.value),
    end: time(form.end.value),
    location: form.location.value || null,
    notes: form.notes.value || null,
  };
}

function save(event) {
  event.preventDefault();
  if (phone && !phone.validateEditor()) return;
  const body = formBody();
  if (state.editing) {
    return writeEvent(`api/events/${state.editing.id}`, {
      method: "PATCH",
      body: JSON.stringify({ ...body, expectedVersion: state.editing.version }),
    });
  }
  const { end, location, notes, ...rest } = body;
  return writeEvent("api/events", {
    method: "POST",
    body: JSON.stringify({
      ...rest,
      ...(end ? { end } : {}),
      ...(location ? { location } : {}),
      ...(notes ? { notes } : {}),
    }),
  });
}

function remove() {
  const event = state.editing;
  if (!event) return;
  return writeEvent(`api/events/${event.id}?expectedVersion=${event.version}`, { method: "DELETE" });
}

async function writeEvent(path, init) {
  if ($("save").disabled) return;
  const session = editorSession;
  const editor = $("editor");
  $("delete").disabled = $("save").disabled = true;
  try {
    const saved = await request(path, init);
    // A slow save can finish after the user closed the editor and opened a new draft.
    if (session === editorSession && editor.open) {
      if (compact.matches && !saved.deleted) {
        const moved = !state.showUpcoming && !overlapsDay(state.selectedDay)(saved);
        if (!state.editing || moved) {
          state.selectedDay = eventStart(saved);
          state.month = startOfMonth(state.selectedDay);
          state.showUpcoming = false;
        }
      }
      phone?.saved(saved);
      editor.close();
    }
  } catch (error) {
    if (session !== editorSession || !editor.open) return toast(error.message);
    if (error.status !== 409) {
      editorError(error);
      return;
    }
    if (phone) {
      editorError(new Error(ui("这条日程刚被改过。请先复制要保留的修改，再取消编辑查看最新日程。")));
      return;
    }
    editor.close();
    toast(ui("这条日程刚被改过，已显示最新内容。"));
  } finally {
    if (session === editorSession) $("delete").disabled = $("save").disabled = false;
  }
  await load().catch(syncError);
}

function follow() {
  const source = new EventSource(api("api/stream"));
  source.addEventListener("open", () => syncStatus(ui("已同步")));
  source.addEventListener("error", () => syncStatus(ui("正在重新连接…")));
  for (const kind of ["created", "updated", "deleted"]) {
    source.addEventListener(kind, () => {
      if (work.importing) return;
      if ($("editor").open) host?.reportContext({});
      void load().catch(() => undefined);
    });
  }
}

function updateLayout() {
  document.documentElement.toggleAttribute("data-pac-compact", compact.matches);
  render();
  fitEditor();
}

compact.addEventListener("change", updateLayout);
window.visualViewport?.addEventListener("resize", fitEditor);
window.visualViewport?.addEventListener("scroll", fitEditor);
$("prev").addEventListener("click", () => moveMonth(-1));
$("next").addEventListener("click", () => moveMonth(1));
$("today").addEventListener("click", () => selectDay(new Date(), true));
$("selected-day").addEventListener("click", () => selectDay(state.selectedDay));
$("show-upcoming").addEventListener("click", () => {
  state.showUpcoming = true;
  renderAgenda();
  $("upcoming").scrollTop = 0;
});
$("new").addEventListener("click", () => {
  openEditor(null, compact.matches && !state.showUpcoming ? state.selectedDay : undefined);
});
$("form").allDay.addEventListener("change", changeAllDay);
// Only share a saved reference. A live edit in another window must not retarget this request.
$("form").addEventListener("input", () => { $("ask").disabled = true; });
async function askEvent(event, isCurrent) {
  const current = await request(`api/events/${event.id}`);
  if (!isCurrent()) return;
  if (current.version !== event.version) {
    $("ask").disabled = true;
    throw new Error(ui("日程已更新，请重新打开后再询问"));
  }
  host.askAgent({
    target: event.id,
    selection: { kind: "calendar-event", ids: [event.id], revision: event.version },
    prompt: ui("请用 {0} 按 id 读取这条日程，先核对版本。版本有变化时请先向我确认。", "events.list"),
  });
}
$("ask").addEventListener("click", async () => {
  const event = state.editing;
  if (!host || !event || $("ask").disabled) return;
  try {
    await askEvent(event, () => state.editing === event && !$("ask").disabled && $("editor").open);
  } catch (error) {
    if (state.editing === event && $("editor").open) editorError(error);
  }
});
$("cancel").addEventListener("click", () => $("editor").close());
$("delete").addEventListener("click", () => {
  if (compact.matches) $("confirm-delete").showModal();
  else void remove();
});
$("remove").addEventListener("click", () => {
  if (phone) return void phone.removeDetail();
  $("confirm-delete").close();
  void remove();
});
$("form").addEventListener("submit", (event) => void save(event));

$("editor").addEventListener("close", () => {
  host?.reportContext({});
  phone?.restoreDetail();
});
async function openInitialEvent() {
  const params = new URLSearchParams(location.search);
  const target = params.get("pac_target") ?? params.get("target");
  if (!target) return;
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(target)) return toast(ui("无法打开这条日程。"));
  try {
    const item = await request(`api/events/${encodeURIComponent(target)}`);
    if (item.id !== target || $("editor").open) return;
    state.selectedDay = eventStart(item);
    state.month = startOfMonth(state.selectedDay);
    if (phone) phone.showDetail(item);
    else openEditor(item);
    await load();
  } catch (error) {
    toast(error.status === 404 ? ui("这条日程已取消或不存在。") : error.message);
  }
}
const work = createWorkView({ request, openEditor, dateKey, localDate, toast, uiLocale,
  reload: () => load().catch(syncError), isPhone });
const phone = isPhone ? createPhoneCalendar({
  host, state, request, toast, openEditor, selectDay, moveMonth, askEvent,
  refresh: () => void load().catch(syncError),
  dates: {
    weekdays: WEEKDAYS, dateKey, gridDays, localDate, timeLabel, nextDay, eventStart, eventEnd, overlapsDay,
  },
}) : null;
updateLayout();
load().then(openInitialEvent).catch(syncError).finally(() => phone?.initialVisitComplete());
follow();
