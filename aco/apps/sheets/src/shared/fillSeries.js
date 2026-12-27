import { isDateFormat, serialFromParts, serialToDate } from "./format.js";

export const calendarUnits = { days: "按天填充", weekdays: "只填周一至周五", weeks: "按周填充",
  months: "按月填充", quarters: "按季度填充", years: "按年填充" };
export const dateStyle = (style) => isDateFormat(style?.nf) && /[yd]/i.test(style.nf.replace(/"[^"]*"|\[[^\]]*\]/g, ""));
const mod = (v, n) => ((v % n) + n) % n;
const monthIndex = (date) => date.getUTCFullYear() * 12 + date.getUTCMonth();
const maxDay = (m) => new Date(Date.UTC(Math.floor(m / 12), mod(m, 12) + 1, 0)).getUTCDate();
const fraction = (v) => v - Math.floor(v);
const near = (a, b) => Math.abs(a - b) < 1e-8;

function monthAt(m, day, time) {
  const y = Math.floor(m / 12);
  if (y < 1 || y > 9999) throw new Error("填充日期超出可用年份，请缩小填充范围");
  const days = y < 100 ? serialToDate(serialFromParts(y, mod(m, 12) + 2, 0)).getUTCDate() : maxDay(m);
  return serialFromParts(y, mod(m, 12) + 1, Math.min(day, days)) + time;
}

// 不读取外部节假日日历。整周只做一次加法，长序列与反向填充都是线性时间。
function weekdaysFrom(serial, count) {
  if (!count) return serial;
  const sign = Math.sign(count);
  let day = mod(serialToDate(Math.floor(serial)).getUTCDay() - 1, 7);
  if (day >= 5) {
    serial += sign > 0 ? 7 - day : 4 - day;
    day = sign > 0 ? 0 : 4;
    count -= sign;
  }
  return serial + count + 2 * Math.floor((day + count) / 5);
}

function calendarStep(v, unit, count) {
  if (unit === "days") return v + count;
  if (unit === "weeks") return v + count * 7;
  if (unit === "weekdays") return weekdaysFrom(v, count);
  const date = serialToDate(Math.floor(v)), m = monthIndex(date), d = date.getUTCDate();
  const step = unit === "years" ? 12 : unit === "quarters" ? 3 : 1;
  return monthAt(m + count * step, d === maxDay(m) ? 31 : d, fraction(v));
}

// 1 月 31 日 → 2 月 29 日遵循月末，1 月 30 日 → 2 月 29 日遵循每月 30 日。
// 每个结果都从原始日期计算，短月不会永久改变后一个月的锚点。
export function calendarSeries(nums, mode) {
  const start = nums[0], end = nums.at(-1), n = nums.length;
  if (Object.hasOwn(calendarUnits, mode)) {
    const direction = end < start ? -1 : 1;
    return (i) => i < 0 ? calendarStep(start, mode, i * direction) : calendarStep(end, mode, (i - n + 1) * direction);
  }
  if (n === 1) return (i) => start + i;
  const time = fraction(start);
  if (!nums.every((v) => near(fraction(v), time))) return null;
  const dates = nums.map((v) => serialToDate(Math.floor(v)));
  const m = monthIndex(dates[0]), step = monthIndex(dates[1]) - m;
  if (step && dates.every((date, i) => monthIndex(date) === m + i * step)) {
    const allEnds = dates.every((date) => date.getUTCDate() === maxDay(monthIndex(date)));
    const day = allEnds ? 31 : dates.reduce((a, d) => Math.max(a, d.getUTCDate()), 0);
    const at = (i) => monthAt(m + i * step, day, time);
    if (nums.every((v, i) => near(v, at(i)))) return at;
  }
  const delta = Math.round(nums[1] - start);
  if (nums.every((v, i) => near(v, start + delta * i))) return (i) => start + delta * i;
  // 只有跨过周末且每个样本都符合规律，才自动切换工作日。
  if (n >= 3 && delta && dates.every((d) => d.getUTCDay() % 6 !== 0)) {
    const work = (i) => weekdaysFrom(start, i * Math.sign(delta));
    if (nums.every((v, i) => near(v, work(i)))) return work;
  }
  return null;
}

const chinese = "一二三四五六七八九十";
const months = [...chinese, "十一", "十二"];
// 同一年度内不同季度和跨年的季度按同一间隔延续。无年份时仅循环，不凭空添加年份。
export function periodSeries(text) {
  const match = /^(?:(\d{4})(年\s*|\s*[-/.]\s*|\s*))?([Qq]|第?)(\d{1,2}|十一|十二|[一二三四五六七八九十])(季度|季|月)?$/.exec(text[0]);
  if (!match) return null;
  const [, year, sep, tag, index, suffix = ""] = match;
  const quarter = /^[Qq]$/.test(tag) || suffix.startsWith("季");
  if (!quarter && suffix !== "月") return null;
  if (/^[Qq]$/.test(tag) && suffix !== "") return null;
  const size = quarter ? 4 : 12;
  const words = months.includes(index);
  const pos = words ? months.indexOf(index) : Number(index) - 1;
  if (pos < 0 || pos >= size) return null;
  const first = Number(year ?? 0) * size + pos;
  const format = (v) => {
    const i = mod(v, size);
    const label = words ? months[i] : String(i + 1).padStart(index.startsWith("0") ? index.length : 1, "0");
    return (year ? String(Math.floor(v / size)).padStart(4, "0") + sep : "") + tag + label + suffix;
  };
  let step = 1;
  if (text.length > 1) {
    const y = year && /^(\d{4})/.exec(text[1])?.[1];
    const base = y ? Number(y) * size : 0;
    const next = Array.from({ length: size }, (_, i) => base + i).find((v) => format(v) === text[1]);
    if (next == null) return null;
    step = next - first;
    if (!year && Math.abs(step) > size / 2) step -= Math.sign(step) * size;
  }
  const at = (i) => format(first + step * i);
  return text.every((v, i) => at(i) === v) ? at : null;
}
