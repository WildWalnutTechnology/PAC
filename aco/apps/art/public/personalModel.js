export const memoryGroups = ["基础信息", "协作方式", "审美偏好", "常用资产"];
export const defaultDaily = Object.freeze({ review: 1, research: 1 });

// Only use the current page's visible content to suggest local references.
// Never examine another agent's conversation or send project text to a search service.
export function referenceTopic(doc, examples) {
  const words = [doc.title, ...doc.nodes.filter((n) => !n.hidden).flatMap((n) => [n.name, n.text, n.prompt])]
    .filter(Boolean)
    .join("\n")
    .toLowerCase();
  if (!words.trim()) return "";
  const terms = [
    ...examples.map((work) => work.title),
    "冰淇淋",
    "海报",
    "包装",
    "广告",
    "饮品",
    "电影",
    "香水",
    "摄影",
    "绘本",
    "插画",
    "时装",
    "建筑",
    "黑胶",
    "旅行",
    "霓虹",
    "字体",
    "电商",
    "品牌",
    "视频",
  ];
  return (
    terms.find(
      (term) =>
        words.includes(term.toLowerCase()) &&
        examples.some((e) => e.title.includes(term) || e.category === term),
    ) ?? ""
  );
}
export const periods = { once: "单次", daily: "每天", weekly: "每周", monthly: "每月" };
export const delegationIcons = [
  "Clock3",
  "ScanSearch",
  "ShoppingBag",
  "Flag",
  "Palette",
  "BookOpen",
  "MessagesSquare",
  "Sparkles",
  "Images",
  "Lightbulb",
  "Clapperboard",
  "LayoutTemplate",
  "Zap",
];
export const featureNames = {
  review: "画布巡检",
  research: "设计调研",
  memory: "记忆",
  skills: "自进化技能",
  feedback: "反馈改稿",
};

// Keep memory out of project messages, which are visible to other agents.
export function memoryContext(data, instanceId) {
  if (!instanceId || data?.instanceId !== instanceId || !data.features?.memory) return;
  const notes = [];
  let length = 0;
  for (const item of data.memories) {
    if (!item.enabled) continue;
    const note = [item.group, item.text];
    const size = JSON.stringify(note).length + 1;
    if (length + size + 1 > 1800) continue;
    notes.push(note);
    length += size;
  }
  if (notes.length) return notes;
}

export function explicitMemory(prompt) {
  if (typeof prompt !== "string") return;
  return /^(?:请)?记住[：:]\s*([\s\S]+)$/.exec(prompt.trim())?.[1]?.trim() || undefined;
}

export function completedChats(doc, instanceId) {
  if (!instanceId) return [];
  return doc.messages.flatMap(({ job }) =>
    job?.kind === "chat" && job.state === "completed" && job.instanceId === instanceId ? [job] : [],
  );
}

const pad = (value) => String(value).padStart(2, "0");
export function localTime(d) {
  return (
    [d.getFullYear(), pad(d.getMonth() + 1), pad(d.getDate())].join("-") +
    "T" +
    pad(d.getHours()) +
    ":" +
    pad(d.getMinutes())
  );
}

export function nextDailyStart(clock, now = new Date()) {
  const [hours, minutes] = clock.split(":").map(Number);
  const date = new Date(now);
  date.setHours(hours, minutes, 0, 0);
  if (date <= now) date.setDate(date.getDate() + 1);
  return localTime(date);
}

// Dates in a delegation describe the wall clock in the user's calendar.
// Always advance from the original anchor to avoid a short month shifting later runs.
export function nextSlot({ start, period }, after) {
  const date = new Date(start);
  if (!Number.isFinite(+date) || !Object.hasOwn(periods, period)) return;
  if (date > after) return date;
  if (period === "once") return;
  const y = date.getFullYear(),
    m = date.getMonth(),
    d = date.getDate();
  const h = date.getHours(),
    min = date.getMinutes();
  if (period === "monthly") {
    let n = (after.getFullYear() - y) * 12 + after.getMonth() - m;
    const at = () => new Date(y, m + n, Math.min(d, new Date(y, m + n + 1, 0).getDate()), h, min);
    const current = at();
    if (current > after) return current;
    n++;
    return at();
  }
  const step = period === "daily" ? 1 : 7;
  const days =
    (Date.UTC(after.getFullYear(), after.getMonth(), after.getDate()) - Date.UTC(y, m, d)) / 86400000;
  const offset = Math.floor(days / step) * step;
  const current = new Date(y, m, d + offset, h, min);
  return current > after ? current : new Date(y, m, d + offset + step, h, min);
}

export function delegationSlot(task) {
  if (task.paused) return;
  const last = task.lastRun ?? task.history?.find((entry) => !entry.trial)?.at;
  return last === undefined ? new Date(task.start) : nextSlot(task, new Date(last));
}

export function delegationStatus(task, now = new Date()) {
  if (task.paused) return "已暂停";
  const slot = delegationSlot(task);
  if (!slot) return "已创建对话";
  return localTime(slot).replace("T", " ") + (slot <= now ? " · 待手动执行" : " · 手动执行");
}

// A floating local time keeps the same wall clock when a user imports this file.
export function calendarText(task, now = new Date()) {
  const rule = task.period === "once" ? [] : ["RRULE:FREQ=" + task.period.toUpperCase()];
  const day = Number(task.start.slice(8, 10));
  if (task.period === "monthly" && day > 28) {
    const lastDays = Array.from({ length: day - 27 }, (_, i) => i + 28);
    rule[0] += ";BYMONTHDAY=" + lastDays.join(",") + ";BYSETPOS=-1";
  }
  const title = task.title.replace(/[\\;,]/g, "\\$&").replace(/\r\n?|\n/g, "\\n");
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//PAC Art//Delegation//ZH",
    "BEGIN:VEVENT",
    "UID:" + task.id + "@pac.art",
    "DTSTAMP:" + now.toISOString().slice(0, 19).replace(/[-:]/g, "") + "Z",
    "DTSTART:" + task.start.replace(/[-:]/g, "") + "00",
    "SUMMARY:" + title,
    ...rule,
    "END:VEVENT",
    "END:VCALENDAR",
    "",
  ];
  const encoder = new TextEncoder();
  return lines
    .map((line) => {
      let out = "",
        bytes = 0;
      for (const char of line) {
        const length = encoder.encode(char).length;
        if (bytes + length > 75) {
          out += "\r\n ";
          bytes = 1;
        }
        bytes += length;
        out += char;
      }
      return out;
    })
    .join("\r\n");
}

export function commentDraft(doc) {
  const page = doc.pages?.find((p) => p.id === doc.pageId);
  const open = page?.comments?.filter((item) => !item.resolved) ?? [];
  if (!open.length) return "";
  const lines = open.map(
    (c, i) =>
      i +
      1 +
      ". (" +
      Math.round(c.x) +
      ", " +
      Math.round(c.y) +
      ") " +
      c.posts.map((post) => post.text).join(" / "),
  );
  const text =
    "整理当前页未解决的评论。先列出冲突和修改方案，保留未提及的内容，等我确认。以下是评论原文。\n" +
    lines.join("\n");
  return text.length > 4000 ? text.slice(0, 3970) + "\n（其余评论请分批处理）" : text;
}

function luminance(hex) {
  const [r, g, b] = hex
    .slice(1)
    .match(/../g)
    .map((pair) => {
      const c = parseInt(pair, 16) / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function reviewCanvas(doc) {
  const issues = [];
  const layers = doc.nodes.filter((n) => !n.hidden);
  for (const [index, node] of layers.entries()) {
    if (issues.length >= 40) break;
    const add = (reason, patch) => {
      issues.push({ id: node.id, reason, patch: node.locked ? undefined : patch });
    };
    if (node.opacity === 0) {
      add("不透明度为零，导出时看不到此图层。", { opacity: 1 });
      continue;
    }
    if (node.kind !== "text" || node.angle) continue;
    if (!node.text.trim()) {
      add("文本框中没有可见内容。");
      continue;
    }
    const size = node.fontSize ?? 48;
    if (node.h < size) add("文本框低于字号，可能裁掉文字。", { h: Math.ceil(size * 1.3) });
    if (size < 12) add("字号小于 12 px，请确认最终阅读尺寸。");
    // Check only unobstructed solid fills. Without the source pixels a photo,
    // gradient or a rotated layer cannot be treated as a flat background.
    const bg = layers
      .slice(0, index)
      .findLast(
        (n) => n.x < node.x + node.w && node.x < n.x + n.w && n.y < node.y + node.h && node.y < n.y + n.h,
      );
    if (
      bg &&
      (!["rect", "frame"].includes(bg.kind) ||
        bg.radius ||
        bg.angle ||
        (bg.opacity ?? 1) !== 1 ||
        bg.x > node.x ||
        bg.y > node.y ||
        bg.x + bg.w < node.x + node.w ||
        bg.y + bg.h < node.y + node.h)
    )
      continue;
    const fill = bg ? (bg.color ?? (bg.kind === "frame" ? "#ffffff" : "#161619")) : doc.background;
    if (!/^#[0-9a-f]{6}$/i.test(fill) || (node.opacity ?? 1) !== 1) continue;
    const a = luminance(fill),
      b = luminance(node.color ?? "#161619");
    const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    if (ratio < (size >= 24 || (node.bold && size >= 19) ? 3 : 4.5))
      add("文字与底色对比度偏低（" + ratio.toFixed(1) + "∶1）。", {
        color: a > 0.179 ? "#000000" : "#ffffff",
      });
  }
  return issues;
}
