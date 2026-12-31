import { sourceRows } from "./sourceText.js";

const fields = {
  date: /^(?:日期|投放日期|date|day)$/i,
  label:
    /^(?:素材(?:名|名称|id)?|广告(?:名|名称|组)?|创意(?:名|名称)?|版本|creative(?:name|id)?|variant|ad(?:name|id)?)$/i,
  impressions: /^(?:曝光|展示|展现)(?:数|量|次数)?$|^impressions?$/i,
  clicks: /^点击(?:数|量|次数)?$|^clicks?$/i,
  orders: /^(?:下单|订单|购买|成交|转化)(?:数|量|次数)?$|^(?:conversions?|orders?|purchases?)$/i,
  cost: /^(?:广告)?(?:花费|消耗|支出|费用|成本|spend|cost|spent)(?:[(（]?(?:元|¥|￥|USD|CNY|\$)[)）]?)?$/i,
};
const ratio = (a, b) => (a != null && b > 0 ? a / b : null);
function metrics(row) {
  return {
    ...row,
    ctr: ratio(row.clicks, row.impressions),
    cvr: ratio(row.orders, row.clicks),
    cpa: ratio(row.cost, row.orders),
    ordersPerThousand: ratio(row.orders == null ? null : row.orders * 1000, row.cost),
  };
}
function parseCount(s, money) {
  const text = s?.replace(/^[¥￥$]/, "").trim();
  if (!text || !/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,4})?$/.test(text)) return;
  const n = Number(text.replaceAll(",", ""));
  if (n <= 1e10 && (money || Number.isInteger(n))) return n;
}
// Add counts first. A zero denominator is unknown, never a fabricated 0%.
// Reject incomplete columns, mixed currencies or duplicate header mappings.
export function performanceTable(prompt) {
  const blocks = prompt
    ?.trim()
    .split(/\n\s*\n/)
    .filter((t) => t.includes("\n") && /[\t,]/.test(t));
  if (blocks?.length !== 1) return;
  const raw = blocks[0];
  let source;
  try {
    source = sourceRows(raw, raw.includes("\t") ? ".tsv" : ".csv", "data");
  } catch {
    return;
  }
  const { header, items } = source;
  const columns = header.split("\t").map((k) => k.replace(/\s/g, ""));
  const indexes = {};
  for (const [key, re] of Object.entries(fields)) {
    const found = columns.flatMap((col, i) => (re.test(col) ? [i] : []));
    if (found.length > 1) return;
    if (found.length) indexes[key] = found[0];
  }
  if (!["label", "impressions", "clicks"].every((k) => k in indexes)) return;
  const money = new Set();
  const addUnit = (s) => {
    if (/元|¥|￥|cny/i.test(s)) money.add("¥");
    if (/\$|usd/i.test(s)) money.add("$");
  };
  if ("cost" in indexes) addUnit(columns[indexes.cost]);
  const map = new Map();
  const days = new Map();
  let dated = "date" in indexes;
  const total = { label: "合计" };
  for (const text of items) {
    const cells = text.split("\t");
    const label = cells[indexes.label];
    if (!label || label.length > 80 || /^(合计|总计|汇总|total|grand total)$/i.test(label)) return;
    if (!map.has(label)) map.set(label, { label });
    if (map.size > 60) return;
    const row = map.get(label);
    let daily;
    if (dated) {
      const date = cells[indexes.date]?.replaceAll("/", "-");
      if (
        !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
        !Number.isFinite(Date.parse(date)) ||
        new Date(date).toISOString().slice(0, 10) !== date
      ) {
        dated = false;
      } else {
        if (!days.has(date)) days.set(date, new Map());
        if (days.size > 31) dated = false;
        const group = days.get(date);
        if (!group.has(label)) group.set(label, { label });
        daily = group.get(label);
      }
    }
    for (const [key, index] of Object.entries(indexes)) {
      if (key === "label" || key === "date") continue;
      const n = parseCount(cells[index], key === "cost");
      if (n === undefined) return;
      if (key === "cost") addUnit(cells[index]);
      row[key] = (row[key] ?? 0) + n;
      total[key] = (total[key] ?? 0) + n;
      if (daily) daily[key] = (daily[key] ?? 0) + n;
    }
  }
  if (money.size > 1) return;
  return {
    count: items.length,
    currency: [...money][0] || "",
    total: metrics(total),
    rows: [...map.values()].map(metrics),
    ...(dated &&
      days.size > 1 &&
      map.size <= 6 && {
        days: [...days.keys()]
          .sort()
          .map((date) => ({ date, rows: [...days.get(date).values()].map(metrics) })),
      }),
  };
}

const containsTable = (prompt) => /\t|(?:^|\n)[^\n]+,[^\n]+,[^\n]+\n/.test(prompt);
export function reviewInput(list, last) {
  if (last?.job?.recipe !== "review") return;
  for (let i = list.lastIndexOf(last); i >= 0; i--) {
    const row = list[i];
    if ((row.conversation ?? "default") !== (last.conversation ?? "default") || row.job?.kind !== "chat")
      continue;
    if (row.job.recipe !== "review") break;
    const data = performanceTable(row.job.prompt);
    if (data) return data;
    if (row.job.stage === "create" || containsTable(row.job.prompt)) break;
  }
}

export function experimentOptions({ rows }) {
  const lowest = (key) => rows.filter((r) => r[key] != null).sort((a, b) => a[key] - b[key])[0];
  const first = lowest("ctr");
  if (!first) return;
  const postClick = lowest("cvr");
  const options = [];
  if (postClick) options.push("只改「" + postClick.label + "」点击后的落地页首屏");
  options.push(
    "只测「" + first.label + "」的开场文案",
    "只换「" + (postClick ?? first).label + "」的一处利益点",
  );
  return options;
}

export function reviewContext(prompt, list, parent, continuation, record = false) {
  const data =
    performanceTable(prompt) ??
    (continuation && !containsTable(prompt) ? reviewInput(list, parent) : undefined);
  const format = record
    ? "只记录用户选择的单变量试验。仅用文字列出假设、保持项、验证办法和还需收集的证据。若用户跳过，只确认保留本次复盘，不替用户选择。不要再提问或声称已修改或投放广告。"
    : continuation
      ? "按本轮交付偏好，用文字给出简洁结论、一条可验证的单变量试验、保持项和验收条件。需要详版时补齐证据与不确定性。不要再问形式或重复索取数据。"
      : "若数据和目标明确但未指定报告形式，先简短确认统计范围，只用一个 QUESTION 询问复盘报告希望以哪种形式交付，使用选项 画布可视化 HTML 看板、详细报告和一分钟复盘、两者都要。已指定形式则直接给出结论和单变量试验。";
  return {
    format:
      format +
      " 根据实际字段计算，ctr 是点击/曝光，cvr 是订单/点击，cpa 是花费/订单，ordersPerThousand 是每一千花费的订单数，均以总量之比计算。应用根据有效表格在本机制作看板，不要生成 HTML、SCREENSET、图片、视频或外链。不要从素材名推测具体画面。",
    ...(data && {
      metrics: {
        count: data.count,
        currency: data.currency,
        total: data.total,
        ...(data.rows.length <= 8 && { rows: data.rows }),
      },
    }),
  };
}
