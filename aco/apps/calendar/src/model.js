// 日历的数据规则：日程的字段、校验和按时间段筛选。服务端和测试共用，不依赖 HTTP。

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_TITLE = 200;
const MAX_TEXT = 4000;
const DAY_MS = 86_400_000;

export class InputError extends Error {
  constructor(message) {
    super(message);
    this.status = 400;
    this.code = "invalid_argument";
  }
}

/** "2026-11-16" for all-day events, a full ISO time otherwise. */
function normalizeTime(value, allDay, field) {
  if (typeof value !== "string" || value.trim() === "") throw new InputError(`缺少 ${field}`);
  const text = value.trim();
  if (allDay) {
    const date = DATE.test(text) ? text : text.slice(0, 10);
    if (!DATE.test(date) || Number.isNaN(Date.parse(date))) {
      throw new InputError(`${field} 要写成 2026-11-16 这样的日期`);
    }
    return date;
  }
  const at = Date.parse(text);
  if (Number.isNaN(at)) throw new InputError(`${field} 不是有效的时间：${text}`);
  return new Date(at).toISOString();
}

function optionalText(value, field, max) {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new InputError(`${field} 必须是文字`);
  const text = value.trim();
  if (text.length > max) throw new InputError(`${field} 太长了`);
  return text === "" ? undefined : text;
}

/** Start of an event in epoch ms (all-day events start at local midnight of that date). */
export function startMs(event) {
  return event.allDay ? localMidnight(event.start) : Date.parse(event.start);
}

/** End in epoch ms; an event without an end lasts an hour (all day: the whole day). */
export function endMs(event) {
  if (event.allDay) return localMidnight(event.end ?? event.start) + DAY_MS;
  return event.end ? Date.parse(event.end) : Date.parse(event.start) + 3_600_000;
}

function localMidnight(date) {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(y, m - 1, d).getTime();
}

/**
 * Checks a new event (or the merged result of an update) and returns the stored fields.
 * Throws InputError with a message the caller can show as is.
 */
export function normalizeEvent(input) {
  if (input === null || typeof input !== "object") throw new InputError("日程必须是一个对象");
  const title = optionalText(input.title, "title", MAX_TITLE);
  if (!title) throw new InputError("日程要有标题");
  const allDay = input.allDay === true;
  const start = normalizeTime(input.start, allDay, "start");
  const end =
    input.end === undefined || input.end === null || input.end === ""
      ? undefined
      : normalizeTime(input.end, allDay, "end");
  const event = {
    title,
    start,
    allDay,
    ...(end ? { end } : {}),
  };
  const location = optionalText(input.location, "location", MAX_TITLE);
  const notes = optionalText(input.notes, "notes", MAX_TEXT);
  if (input.assignee != null) {
    if (!["me", "agent"].includes(input.assignee)) throw new InputError("assignee 要写 me 或 agent");
    event.assignee = input.assignee;
    if (input.completedAt != null) event.completedAt = normalizeTime(input.completedAt, false, "completedAt");
  } else if (input.completedAt != null) {
    throw new InputError("完成待办需要指定负责人");
  }
  if (input.prUrl != null) {
    const match = typeof input.prUrl === "string" &&
      /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/([1-9]\d*)\/?(?:[?#].*)?$/i.exec(input.prUrl.trim());
    if (!match || event.assignee) throw new InputError("请单独记录 GitHub PR 链接");
    event.prUrl = ("https://github.com/" + match.slice(1, 3).join("/") + "/pull/" + match[3]).toLowerCase();
  }
  if (location) event.location = location;
  if (notes) event.notes = notes;
  if (end && endMs(event) < startMs(event)) throw new InputError("结束时间早于开始时间");
  return event;
}

const EDITABLE = ["title", "start", "end", "allDay", "location", "notes", "assignee", "completedAt", "prUrl"];

/** The current event with the fields of `patch` applied (null clears end, location, notes). */
export function mergeEvent(current, patch) {
  const merged = { ...current };
  for (const key of EDITABLE) {
    if (!(key in patch)) continue;
    if (patch[key] === null) delete merged[key];
    else merged[key] = patch[key];
  }
  return normalizeEvent(merged);
}

/** Events that overlap [from, to), soonest first. */
export function eventsBetween(events, from, to) {
  return events
    .filter((event) => endMs(event) > from && startMs(event) < to)
    .sort((a, b) => startMs(a) - startMs(b) || String(a.title).localeCompare(String(b.title)));
}

/** Parses the from/to of a listing; defaults to today and the next 30 days. */
export function listRange(input, now = Date.now()) {
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const parse = (value, fallback, field) => {
    if (value === undefined || value === null || value === "") return fallback;
    const at = Date.parse(String(value));
    if (Number.isNaN(at)) throw new InputError(`${field} 不是有效的时间`);
    return at;
  };
  const from = parse(input?.from, today.getTime(), "from");
  const to = parse(input?.to, from + 30 * DAY_MS, "to");
  if (to <= from) throw new InputError("to 要晚于 from");
  if (to - from > 400 * DAY_MS) throw new InputError("一次最多列 400 天");
  return { from, to };
}

/** What a list shows: the stored event without the store's bookkeeping beyond id/version. */
export function publicEvent(doc) {
  const { id, title, start, end, allDay, location, notes, version, updatedAt, updatedBy } = doc;
  return {
    id,
    title,
    start,
    ...(end ? { end } : {}),
    allDay: allDay === true,
    ...(location ? { location } : {}),
    ...(notes ? { notes } : {}),
    ...(doc.assignee ? { assignee: doc.assignee } : {}),
    ...(doc.completedAt ? { completedAt: doc.completedAt } : {}),
    ...(doc.prUrl ? { prUrl: doc.prUrl } : {}),
    version,
    updatedAt,
    ...(updatedBy ? { updatedBy } : {}),
  };
}
