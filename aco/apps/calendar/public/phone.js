import { ui, uiLocale } from "./i18n.js";
// Pa3 40.01–07. The phone owns its navigation. A narrow Mac or iPad window keeps
// its desktop/compact calendar, even when the app is embedded as a split view.
export function isPhoneCalendar(userAgent, coarse, layout, shortSide) {
  if (/iPad/i.test(userAgent)) return false;
  if (layout === "phone" || /PAC-iPhone\//i.test(userAgent)) return true;
  if (/Macintosh|Windows NT|CrOS|X11/i.test(userAgent)) return false;
  return /iPhone|iPod/i.test(userAgent) || (coarse && shortSide > 0 && shortSide <= 500);
}

const HOUR = 67;
const colors = ["blue", "green", "orange", "violet"];
const icons = {
  back: "M14.5 5 7.5 12l7 7",
  previous: "m15 6-6 6 6 6",
  next: "m9 6 6 6-6 6",
  month: "M4 4h16q2 0 2 2v14q0 2-2 2H4q-2 0-2-2V6q0-2 2-2M7 2v4m10-4v4M2 9h20M7 13h.1m4.9 0h.1m4.9 0h.1M7 17h.1m4.9 0h.1m4.9 0h.1",
  day: "M4 4h16q2 0 2 2v14q0 2-2 2H4q-2 0-2-2V6q0-2 2-2M7 2v4m10-4v4M2 9h20M7 13h10M7 17h6",
  upcoming: "M3 5h.1M8 5h13M3 12h.1M8 12h13M3 19h.1M8 19h13",
  add: "M12 4v16M4 12h16",
  refresh: "M20 3v5h-5M4 21v-5h5M20 8A8.8 8.8 0 0 0 3.5 10M4 16A8.8 8.8 0 0 0 20.5 14",
  location: "M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0M15 10a3 3 0 1 1-6 0 3 3 0 1 1 6 0",
  ask: "M4 16.2a9 9 0 1 1 3.8 3.8L3 21z",
  cancel: "M6 6l12 12M6 18 18 6",
  search: "M18 10a8 8 0 1 1-16 0 8 8 0 1 1 16 0m-2 6 5 5",
};

function icon(name) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", icons[name]);
  svg.append(path);
  return svg;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function button(className, label, onClick, glyph) {
  const node = el("button", className, glyph ? null : label);
  node.type = "button";
  if (glyph) {
    node.setAttribute("aria-label", label);
    node.append(icon(glyph));
  }
  node.addEventListener("click", onClick);
  return node;
}

// The event schema does not store colors. Keep one accent per ID across all views.
function color(event) {
  let hash = 0;
  for (const ch of event.id) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return colors[hash % colors.length];
}

function minutes(date) {
  return date.getHours() * 60 + date.getMinutes();
}

// A 24px current-time badge obscures the nearby hour label, including across
// the hour boundary. Keep the underlying hour button and its accessible name.
export function coveredHour(minute) {
  const hour = Math.round(minute / 60);
  return hour < 24 && Math.abs(minute / 60 - hour) * HOUR < 24 ? hour : null;
}

// Lay out each connected group independently so simultaneous appointments remain
// tappable, including short events whose visible minimum is longer than their slot.
export function timelineLayout(items) {
  const slots = [];
  const active = [];
  let groupStart = 0;
  let groupWidth = 0;
  function finishGroup() {
    for (let i = groupStart; i < slots.length; i++) slots[i].columns = groupWidth;
    groupStart = slots.length;
    groupWidth = 0;
  }
  for (const { start, end, event } of items) {
    const top = (start / 60) * HOUR;
    const height = Math.max(44, ((end - start) / 60) * HOUR);
    if (active.every((bottom) => bottom <= top)) {
      finishGroup();
      active.length = 0;
    }
    const free = active.findIndex((bottom) => bottom <= top);
    const lane = free < 0 ? active.length : free;
    active[lane] = top + height;
    groupWidth = Math.max(groupWidth, lane + 1);
    slots.push({ event, lane, top, height, columns: 1 });
  }
  finishGroup();
  return slots;
}

export function searchEvents(events, query, month, { eventStart, eventEnd }) {
  const term = query.trim().toLocaleLowerCase();
  const until = new Date(month.getFullYear(), month.getMonth() + 1, 1);
  return events.filter((event) => eventStart(event) < until && eventEnd(event) > month &&
    [event.title, event.location, event.notes].some((text) => text?.toLocaleLowerCase().includes(term)));
}

export function durationLabel(start, end, allDay) {
  if (!start || !end) return "";
  const duration = Date.parse(end) - Date.parse(start);
  if (duration < 0 || (!allDay && !duration)) return ui("结束时间应在开始时间之后");
  // Date-only strings are parsed at UTC midnight, independently of daylight saving.
  const unitLabel = (unit, value) => new Intl.NumberFormat(uiLocale, {
    style: "unit", unit, unitDisplay: "long",
  }).format(value);
  if (allDay && uiLocale !== "zh") return unitLabel("day", duration / 86_400_000 + 1);
  if (allDay) return `共 ${duration / 86_400_000 + 1} 天`;
  const minutes = Math.round(duration / 60_000);
  const hours = Math.floor(minutes / 60);
  if (uiLocale !== "zh") {
    return [hours && unitLabel("hour", hours), minutes % 60 && unitLabel("minute", minutes % 60)].filter(Boolean).join(" ");
  }
  return [hours && `${hours} 小时`, minutes % 60 && `${minutes % 60} 分钟`].filter(Boolean).join(" ");
}

export function createPhoneCalendar({
  state, host, dates, selectDay, moveMonth, openEditor, refresh, request, toast, askEvent,
}) {
  const { weekdays, dateKey, nextDay, gridDays, overlapsDay, timeLabel, eventStart, eventEnd } = dates;
  const $ = (id) => document.getElementById(id);
  const dayLabel = (date) => date.toLocaleDateString(uiLocale, { month: "short", day: "numeric" });
  const fullLabel = (date) => date.toLocaleDateString(uiLocale, {
    month: "short", day: "numeric", weekday: "long",
  });
  const root = el("div", "phone-calendar");
  const header = el("header", "calendar-header");
  const notice = button("calendar-notice", "", refresh);
  notice.hidden = true;
  const strip = el("div", "calendar-strip");
  const content = el("main", "calendar-scroll");
  content.tabIndex = 0;
  content.setAttribute("aria-label", ui("日程"));
  const nav = el("nav", "calendar-nav");
  nav.setAttribute("aria-label", ui("日历视图"));
  const searchBar = el("div", "calendar-search");
  const query = el("input");
  query.type = "search";
  query.placeholder = ui("搜索标题、地点或备注");
  query.setAttribute("aria-label", query.placeholder);
  query.enterKeyHint = "search";
  const clear = button("", ui("清除搜索"), () => {
    query.value = "";
    renderResults();
    query.focus();
  }, "cancel");
  query.addEventListener("input", renderResults);
  query.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    if (event.key === "Enter") query.blur();
    if (event.key === "Escape") {
      event.preventDefault();
      back();
    }
  });
  searchBar.append(icon("search"), query, clear);
  root.append(header, notice, searchBar, strip, content, nav);
  document.body.prepend(root);
  document.documentElement.setAttribute("data-phone-calendar", host ? "embedded" : "standalone");

  let view = "month";
  let searching = false;
  let sourceScroll = 0;
  let detail = null;
  let previousScreen = "";
  let restoreScroll = 0;
  let clock = null;
  let pendingRemoval = null;
  const confirm = $("confirm-delete");
  let ready = false;
  let opened = false;
  let loadFailed = false;
  const hasMonth = () => state.loadedMonth === state.month.getTime();

  function announceReady() {
    if (ready || !opened || (!hasMonth() && !loadFailed && !detail)) return;
    ready = true;
    announce(true);
  }

  const announce = (active) => {
    if (!host || !ready) return;
    window.parent.postMessage({ type: "pac.app.phoneNavigation", appId: "pac.calendar", active }, "*");
    if (active) host.announceReady();
  };
  addEventListener("pagehide", () => announce(false));
  addEventListener("pageshow", (event) => { if (event.persisted) announce(true); });

  function back() {
    if (detail) {
      detail = null;
      host?.reportContext({});
      render();
      content.scrollTop = restoreScroll;
    } else if (searching) {
      searching = false;
      render();
      content.scrollTop = sourceScroll;
    } else if (host) {
      window.parent.postMessage({ type: "pac.app.home", appId: "pac.calendar" }, "*");
    } else if (history.length > 1) history.back();
    else {
      view = "month";
      selectDay(new Date(), true);
    }
  }

  function showDetail(event) {
    if (!detail) restoreScroll = content.scrollTop;
    query.blur();
    detail = event;
    render();
  }

  function renderHeader() {
    const previous = button("calendar-glass", ui("返回"), back, "back");
    if (detail) {
      header.replaceChildren(previous, el("strong", "", ui("日程")),
        button("calendar-text", ui("编辑"), () => openEditor(detail)));
      return;
    }
    if (searching) {
      header.replaceChildren(previous, el("strong", "", monthName() + (uiLocale === "zh" ? "" : " · ") + ui("日程")));
      return;
    }
    const actions = el("div", "calendar-glass");
    if (view === "upcoming") {
      actions.append(button("", ui("刷新"), refresh, "refresh"));
    } else {
      actions.append(button("", ui("今天"), () => {
        previousScreen = "";
        selectDay(new Date(), true);
      }));
    }
    actions.append(button("work-entry", document.getElementById("to-work").textContent,
      () => document.getElementById("to-work").click()));
    actions.append(button("", ui("搜索日程"), () => {
      sourceScroll = content.scrollTop;
      searching = true;
      query.value = "";
      render();
      query.focus();
    }, "search"));
    const add = button("calendar-add", ui("新建日程"), () => {
      openEditor(null, state.showUpcoming ? undefined : state.selectedDay);
    }, "add");
    header.replaceChildren(previous, actions, add);
  }

  function monthName() {
    return state.month.toLocaleDateString(uiLocale, { year: "numeric", month: "long" });
  }

  function moveWeek(direction) {
    const next = new Date(state.selectedDay);
    next.setDate(next.getDate() + direction * 7);
    selectDay(next);
  }

  function heading() {
    const group = el("div", "calendar-heading");
    if (view === "upcoming") {
      group.append(el("h1", "", ui("接下来")));
      return group;
    }
    const week = view === "day";
    const move = week ? moveWeek : moveMonth;
    const arrows = el("div", "calendar-arrows");
    arrows.append(
      button("", week ? ui("上一周") : ui("上个月"), () => move(-1), "previous"),
      button("", week ? ui("下一周") : ui("下个月"), () => move(1), "next"),
    );
    group.append(el("h1", "", week ? dayLabel(state.selectedDay) : monthName()), arrows);
    return group;
  }

  function renderNav() {
    nav.hidden = Boolean(detail || searching);
    if (nav.hidden) return;
    const tabs = el("div", "calendar-glass");
    for (const [name, label] of [["month", ui("月历")], ["day", ui("单日")], ["upcoming", ui("接下来")]]) {
      const tab = button("", label, () => {
        view = name;
        state.showUpcoming = view === "upcoming";
        render();
        if (state.showUpcoming) refresh();
      }, name);
      tab.append(label);
      tab.setAttribute("aria-pressed", String(name === view));
      tabs.append(tab);
    }
    nav.replaceChildren(tabs);
  }

  function dayGrid(week) {
    const today = dateKey(new Date());
    const selected = dateKey(state.selectedDay);
    const days = gridDays(state.month, true);
    const start = week ? Math.floor(days.findIndex((day) => dateKey(day) === selected) / 7) * 7 : 0;
    const grid = el("section", week ? "calendar-week" : "calendar-month");
    grid.setAttribute("aria-label", week ? ui("本周") : ui("月历"));
    for (const name of weekdays) grid.append(el("span", "", name));
    for (const day of week ? days.slice(start, start + 7) : days) {
      const key = dateKey(day);
      const events = hasMonth() ? state.events.filter(overlapsDay(day)) : [];
      const control = button("", "", () => selectDay(day));
      control.setAttribute("aria-label", hasMonth() ? ui("{0}，日程数：{1}", dayLabel(day), events.length) : dayLabel(day));
      control.setAttribute("aria-pressed", String(key === selected));
      if (key === today) control.setAttribute("aria-current", "date");
      if (day.getMonth() !== state.month.getMonth()) control.className = "adjacent";
      control.append(el("span", "", String(day.getDate())));
      const dots = el("div");
      for (const event of events.slice(0, 3)) {
        const dot = el("i");
        dot.dataset.color = color(event);
        dots.append(dot);
      }
      control.append(dots);
      grid.append(control);
    }
    return grid;
  }

  function timing(event) {
    const start = eventStart(event);
    if (event.allDay) {
      return event.end && event.start !== event.end
        ? ui("{0} – {1} 全天", dayLabel(start), dayLabel(dates.localDate(event.end))) : ui("全天");
    }
    const end = eventEnd(event);
    const prefix = dateKey(end) === dateKey(start) ? "" : dayLabel(end) + " ";
    return timeLabel(start) + (event.end ? ` – ${prefix}${timeLabel(end)}` : "");
  }

  function eventRow(event) {
    const row = button("calendar-entry", "", () => showDetail(event));
    row.dataset.color = color(event);
    const labels = el("div");
    labels.append(el("strong", "", event.title));
    const by = event.updatedBy;
    const bot = by?.kind === "bot" ? by.label : null;
    const caption = event.location || (bot ? (event.version === 1 ? ui("{0} 的日程", bot) : ui("{0} 修改的日程", bot)) : "");
    if (caption) labels.append(el("span", "", caption));
    const times = el("div");
    const start = eventStart(event);
    const end = eventEnd(event);
    times.append(el("time", "", event.allDay ? ui("全天") : timeLabel(start)));
    if (event.end && !event.allDay) {
      times.append(el("span", "", (dateKey(start) === dateKey(end) ? "" : dayLabel(end) + " ") + timeLabel(end)));
    }
    row.append(labels, times);
    return row;
  }

  function renderMonth() {
    content.append(heading(), dayGrid(false));
    if (!hasMonth()) return;
    const agenda = el("section", "calendar-agenda");
    const events = state.events.filter(overlapsDay(state.selectedDay));
    const summary = button("agenda-summary", "", () => {
      view = "day";
      render();
    });
    summary.append(
      el("strong", "", dateKey(state.selectedDay) === dateKey(new Date()) ? ui("今天") : fullLabel(state.selectedDay)),
      el("span", "", events.length ? ui("{0} 项日程", events.length) : ui("暂无日程")),
      icon("next"),
    );
    agenda.append(summary, ...events.map(eventRow));
    if (!events.length) {
      const add = button("agenda-add", ui("添加日程"), () => openEditor(null, state.selectedDay));
      add.setAttribute("aria-label", ui("为{0}添加日程", dayLabel(state.selectedDay)));
      add.prepend(icon("add"));
      agenda.append(add);
    }
    content.append(agenda);
  }

  function renderResults() {
    clear.hidden = !query.value;
    content.replaceChildren();
    if (!hasMonth()) return;
    const matches = searchEvents(state.events, query.value, state.month, dates);
    if (!matches.length) {
      const empty = el("p", "calendar-empty", query.value.trim() ? ui("这个月没有匹配的日程") : ui("这个月暂无日程"));
      empty.setAttribute("role", "status");
      content.append(empty);
      return;
    }
    groupedEvents(matches);
  }

  function renderUpcoming() {
    content.append(heading());
    if (state.loadedMonth == null) return;
    if (!state.upcoming.length) content.append(el("p", "calendar-empty", ui("没有接下来的日程")));
    else groupedEvents(state.upcoming);
  }

  function groupedEvents(events) {
    const now = new Date();
    let lastKey = "";
    for (const event of events) {
      const start = eventStart(event);
      const key = dateKey(start);
      if (key !== lastKey) {
        const prefix = key === dateKey(now) ? ui("今天") : key === dateKey(nextDay(now)) ? ui("明天") : start.toLocaleDateString(uiLocale, { weekday: "short" });
        content.append(el("h2", "upcoming-group", `${prefix} · ${dayLabel(start)}`));
        lastKey = key;
      }
      content.append(eventRow(event));
    }
  }

  function renderDay(resetScroll) {
    const day = state.selectedDay;
    strip.append(heading(), dayGrid(true));
    if (!hasMonth()) return;
    const events = state.events.filter(overlapsDay(day));
    const allDay = events.filter((event) => event.allDay);
    if (allDay.length) {
      const list = el("section", "all-day-list");
      list.append(...allDay.map(eventRow));
      strip.append(list);
    }

    const dayStart = new Date(day.getFullYear(), day.getMonth(), day.getDate());
    const dayEnd = nextDay(day);
    const slots = timelineLayout(events.filter((event) => !event.allDay).map((event) => {
      const start = eventStart(event);
      const end = eventEnd(event);
      return {
        event,
        start: start < dayStart ? 0 : minutes(start),
        end: end >= dayEnd ? 1440 : minutes(end),
      };
    }));
    const timeline = el("section", "calendar-timeline");
    timeline.setAttribute("aria-label", ui("当天时间轴"));
    timeline.style.setProperty("--hour", HOUR + "px");
    const columns = Math.max(1, ...slots.map((item) => item.columns));
    if (columns > 1) timeline.style.minWidth = 72 + columns * 90 + "px";
    const hourLabels = [];
    for (let hour = 0; hour < 24; hour++) {
      const time = String(hour).padStart(2, "0") + ":00";
      const control = button("timeline-hour", "", () => openEditor(null, day, hour));
      control.setAttribute("aria-label", time + " " + ui("新建日程"));
      const label = el("span", "", time);
      hourLabels.push(label);
      control.append(label);
      timeline.append(control);
    }
    const appointments = el("div", "timeline-events");
    for (const { event, top, height, lane, columns } of slots) {
      const slot = button("timeline-event", "", () => showDetail(event));
      slot.setAttribute("aria-label", event.title + (uiLocale === "zh" ? "，" : ", ") + timing(event));
      slot.dataset.color = color(event);
      slot.style.top = top + "px";
      slot.style.height = height + "px";
      slot.style.left = (lane / columns) * 100 + "%";
      slot.style.width = `calc(${100 / columns}% - ${columns > 1 ? 3 : 0}px)`;
      const compact = height < 58;
      const caption = compact && event.location ? ` · ${event.location}` : "";
      slot.append(el("strong", "", event.title + caption));
      if (columns > 1) slot.dataset.overlap = "";
      if (!compact) {
        const range = timing(event);
        slot.append(el("time", "", columns > 1 ? range.replace(" – ", "–") : range));
      }
      appointments.append(slot);
    }
    // Draw the minute marker underneath ongoing appointments, never through text.
    const nowLine = el("time", "timeline-now");
    timeline.append(nowLine, appointments);
    content.append(timeline);
    function updateTime() {
      const now = new Date();
      nowLine.hidden = dateKey(now) !== dateKey(day);
      nowLine.textContent = timeLabel(now);
      nowLine.style.top = (minutes(now) / 60) * HOUR + "px";
      const covered = nowLine.hidden ? null : coveredHour(minutes(now));
      hourLabels.forEach((label, hour) => { label.hidden = hour === covered; });
    }
    updateTime();
    clock = setInterval(updateTime, 30_000);
    if (resetScroll) {
      // Leave two hours of context when there is room, and keep the first
      // appointment above the bottom navigation in a short landscape window.
      const first = slots[0];
      if (!first) content.scrollTop = 8 * HOUR;
      else {
        const visible = content.clientHeight - nav.offsetHeight - 50;
        const context = Math.max(0, visible - Math.min(first.height, HOUR));
        const fromHour = Math.max(0, Math.floor(first.top / HOUR) - 2);
        content.scrollTop = Math.max(fromHour * HOUR, first.top - context);
      }
    }
  }

  const shortViewport = matchMedia("(max-height: 490px)");
  shortViewport.addEventListener("change", () => {
    if (view === "day" && !detail && !$("editor").open) {
      previousScreen = "";
      render();
    }
  });

  // Move between weeks without adding another toolbar to the time axis.
  let swipe = null;
  strip.addEventListener("touchstart", (e) => {
    swipe = e.touches.length === 1 ? e.touches[0] : null;
  }, { passive: true });
  strip.addEventListener("touchend", (e) => {
    if (!swipe) return;
    const delta = e.changedTouches[0].clientX - swipe.clientX;
    const vertical = Math.abs(e.changedTouches[0].clientY - swipe.clientY);
    swipe = null;
    if (Math.abs(delta) < 48 || Math.abs(delta) < vertical * 2) return;
    moveWeek(delta < 0 ? 1 : -1);
  }, { passive: true });

  function renderDetail(event) {
    const summary = el("section", "detail-title");
    summary.dataset.color = color(event);
    summary.append(
      el("h1", "", event.title),
      el("p", "", fullLabel(eventStart(event))),
      el("time", "", timing(event)),
    );
    content.append(summary);
    if (event.location) {
      const location = el("div", "detail-location");
      location.append(icon("location"), event.location);
      content.append(location);
    }
    if (event.notes) {
      const notes = el("section", "detail-notes");
      notes.append(el("h2", "", ui("备注")), el("p", "", event.notes));
      content.append(notes);
    }

    const by = event.updatedBy;
    if (by || event.updatedAt) {
      const author = el("div", "detail-source");
      if (by) {
        const name = by.label || (by.kind === "user" ? ui("你") : ui("助手"));
        author.append(el("span", "", Array.from(name)[0]), el("strong", "", ui("{0} 修改了日程", name)));
      }
      if (event.updatedAt) {
        const date = new Date(event.updatedAt);
        const prefix = dateKey(date) === dateKey(new Date()) ? ui("今天") : dayLabel(date);
        const timestamp = prefix + " " + timeLabel(date);
        author.append(el("time", "", by ? timestamp : ui("修改于 {0}", timestamp)));
      }
      content.append(author);
    }

    const actions = el("div", "detail-actions");
    if (host) {
      const ask = button("", ui("询问助手"), async () => {
        ask.disabled = true;
        try {
          await askEvent(event, () => detail === event && !$("editor").open && !confirm.open);
        } catch (error) {
          if (detail === event) {
            toast(error.message);
            refresh();
          }
        } finally {
          ask.disabled = false;
        }
      });
      ask.prepend(icon("ask"));
      actions.append(ask);
    }
    const remove = button("detail-remove", ui("删除日程"), () => {
      pendingRemoval = event;
      const time = event.allDay ? ui("全天") : timeLabel(eventStart(event));
      confirm.querySelector("p").textContent = `${event.title} · ${dayLabel(eventStart(event))} ${time}`;
      confirm.showModal();
    });
    actions.append(remove);
    content.append(actions);
    if (!$("editor").open) {
      host?.reportContext({
        target: event.id,
        selection: { kind: "calendar-event", ids: [event.id], revision: event.version },
      });
    }
  }

  confirm.addEventListener("close", () => {
    pendingRemoval = null;
    restoreDetail();
  });

  async function removeDetail() {
    const event = pendingRemoval;
    if (!event || $("remove").disabled) return;
    const cancel = confirm.querySelector(".ghost");
    cancel.disabled = $("remove").disabled = true;
    try {
      await request(`api/events/${event.id}?expectedVersion=${event.version}`, { method: "DELETE" });
      if (detail === event) back();
    } catch (error) {
      if (error.status === 404 && detail === event) back();
      toast(error.status === 409 ? ui("这条日程刚被改过，请核对后再删除。") : error.message);
    } finally {
      cancel.disabled = $("remove").disabled = false;
      confirm.close();
      refresh();
    }
  }
  confirm.addEventListener("cancel", (event) => {
    if ($("remove").disabled) event.preventDefault();
  });

  function render() {
    const page = detail ? "detail" : searching ? "search" : view;
    const waiting = !detail && (page === "upcoming" ? state.loadedMonth == null : !hasMonth());
    const screen = detail ? detail.id : page === "day" ? page + dateKey(state.selectedDay) + waiting : page;
    const scroll = content.scrollTop;
    const reset = previousScreen !== screen;
    previousScreen = screen;
    clearInterval(clock);
    root.dataset.view = page;
    searchBar.hidden = page !== "search";
    renderHeader();
    renderNav();
    strip.replaceChildren();
    content.replaceChildren();
    if (detail) renderDetail(detail);
    else if (searching) renderResults();
    else if (view === "day") renderDay(reset);
    else if (view === "upcoming") renderUpcoming();
    else renderMonth();
    content.setAttribute("aria-busy", String(waiting && !loadFailed));
    if (waiting && !loadFailed) {
      const status = el("p", "calendar-empty", ui("正在读取日程…"));
      status.setAttribute("role", "status");
      content.append(status);
    }
    if (!reset || page !== "day") content.scrollTop = reset ? 0 : scroll;
    announceReady();
  }

  async function refreshDetail() {
    const event = detail;
    if (!event || $("editor").open || confirm.open) return;
    const current = [...state.events, ...state.upcoming].find((item) => item.id === event.id);
    // A moved event can disappear from the displayed month without being deleted.
    try {
      const fresh = current ?? await request(`api/events/${event.id}`);
      if (detail === event && fresh.version >= event.version && !$("editor").open && !confirm.open) {
        detail = fresh;
      }
    } catch (error) {
      if (error.status !== 404) throw error;
      if (detail === event && !$("editor").open && !confirm.open) {
        back();
        toast(ui("这条日程已取消或不存在。"));
      }
    }
  }

  function restoreDetail() {
    if (!detail) return;
    void refreshDetail().then(render).catch((error) => toast(error.message));
  }

  const form = $("form");
  const duration = el("p", "calendar-duration");
  duration.setAttribute("role", "status");
  form.querySelector(".row").after(duration);
  function displayDates() {
    duration.textContent = durationLabel(form.start.value, form.end.value, form.allDay.checked);
    duration.classList.toggle("invalid", duration.textContent === ui("结束时间应在开始时间之后"));
    for (const input of [form.start, form.end]) {
      const [date, time] = input.value.split("T");
      const value = date ? dates.localDate(date) : null;
      const display = value?.toLocaleDateString(uiLocale, {
        month: "short", day: "numeric",
        year: value.getFullYear() !== new Date().getFullYear() ? "numeric" : undefined,
      });
      input.parentElement.dataset.display = display
        ? display + (time ? "  " + time.slice(0, 5) : "") : ui("未设置");
    }
  }
  function validateEditor() {
    const target = !form.title.value.trim() ? form.title : duration.classList.contains("invalid") ? form.end : null;
    if (!target) return true;
    target.setCustomValidity(target === form.title ? ui("请输入日程标题") : duration.textContent);
    target.reportValidity();
    target.setCustomValidity("");
    return false;
  }
  form.addEventListener("input", () => {
    $("form-error").hidden = true;
    displayDates();
  });
  form.addEventListener("change", displayDates);
  // Preserve the visual order for keyboard navigation and screen readers.
  form.title.closest("label").after(form.location.closest("label"));
  form.title.placeholder = ui("标题");
  form.location.placeholder = ui("地点");
  form.prepend($("editor-title"));
  $("remove").textContent = ui("删除日程");
  return {
    render, showDetail, refreshDetail, restoreDetail, removeDetail, displayDates, validateEditor,
    initialVisitComplete() {
      opened = true;
      announceReady();
    },
    loadStatus(status) {
      if (status === "loading") {
        if (!notice.hidden) {
          notice.disabled = true;
          notice.textContent = ui("正在重新连接…");
        }
        return;
      }
      notice.disabled = false;
      loadFailed = status === "failed";
      if (loadFailed) render();
    },
    updateSync(message) {
      if (notice.disabled) return;
      if (loadFailed) message = ui("无法读取日程");
      notice.hidden = message === ui("已同步") || message === ui("正在连接…");
      notice.textContent = message + " · " + ui("重试");
    },
    saved(event) {
      if (detail?.id === event.id) detail = event;
      if (view === "upcoming" && !state.showUpcoming) view = "month";
    },
  };
}
