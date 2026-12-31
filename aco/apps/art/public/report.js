import { esc, uid, button } from "./common.js";
import { reviewInput } from "./metrics.js";
import { prose } from "./prose.js";

const fields = {
  impressions: "曝光",
  clicks: "点击",
  orders: "订单",
  cost: "花费",
  ctr: "点击率",
  cvr: "点击转化率",
  cpa: "每单成本",
  ordersPerThousand: "每千花费下单数",
};
const present = ({ total }) =>
  Object.keys(fields).filter((k) => total[k] != null && k !== "ordersPerThousand");
const charts = (data) => ["ctr", "cvr", "cpa"].filter((k) => data.total[k] != null);
function display(value, key, data) {
  if (value == null) return "—";
  if (key === "ctr" || key === "cvr") return (value * 100).toFixed(2) + "%";
  if (key === "ordersPerThousand") return value.toFixed(1) + " 单";
  if (key === "cpa" || key === "cost")
    return (
      data.currency + value.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    );
  return value.toLocaleString("zh-CN");
}
export function reportFor(m, parsed, list) {
  if (
    m.job?.recipe !== "review" ||
    m.job.stage === "lock" ||
    parsed.questions?.length ||
    !parsed.text ||
    parsed.discovery ||
    parsed.actions.length
  )
    return;
  return reviewInput(list, m);
}
export function reportCard(m, data) {
  const key = 'data-id="' + m.id + '"';
  const act = (id, glyph, label) => button("review-" + id, glyph, label, "secondary", true, key);
  return `<section class="draft-card review-card"><strong>广告投放复盘</strong>
    <small>${data.count} 行数据 · ${data.rows.length} 项素材</small>
    <div class="review-badges">${charts(data)
      .map((k) => `<span>${fields[k]}<b>${display(data.total[k], k, data)}</b></span>`)
      .join("")}</div>
    <div class="artifact-bar">${act("open", "Play", "查看看板")}${act("html", "Download", "下载 HTML")}${act("doc", "Download", "详细报告")}</div></section>`;
}
const ink = "#20332d",
  accent = "#16664f";
const chartColor = (i) => ["#16664f", "#bc663e", "#4f73a9", "#76659c", "#7a782a", "#a53b71"][i % 6];
const fraction = (n, max) => Math.min(1, (n ?? 0) / (max || 1));

// Canvas layers are a compact overview. Full tables stay available even if
// the project has too few free layers for the preview.
export function reportNodes(data, message) {
  const out = [],
    group = uid();
  const add = (kind, x, y, w, h, color, style = {}) =>
    out.push({ kind, id: uid(), group, reportOf: message, x, y, w, h, color, ...style });
  const text = (x, y, w, s, fontSize = 18, bold = false, color = ink) =>
    add("text", x, y, w, fontSize * 1.6, color, { text: s, fontSize, bold });
  const rows = data.rows.slice(0, 8);
  const keys = charts(data);
  const width = 1120,
    height = 286 + 48 * rows.length;
  add("frame", 0, 0, width, height, "#faf9f5", { name: "广告投放复盘" });
  text(38, 26, 820, "广告投放复盘", 32, true);
  text(878, 42, 212, data.count + " 行 · " + data.rows.length + " 项素材", 15);
  const totals = present(data).filter((k) => !keys.includes(k));
  const cell = 1044 / totals.length;
  totals.forEach((k, i) => {
    add("rect", 38 + cell * i, 95, cell - 10, 90, "#eaece3", { radius: 9 });
    text(52 + cell * i, 107, cell - 30, fields[k], 15);
    text(52 + cell * i, 134, cell - 30, display(data.total[k], k, data), 22, true, accent);
  });
  text(38, 213, 173, "素材", 15, true);
  const slot = 855 / Math.max(1, keys.length);
  keys.forEach((k, i) => {
    const left = 208 + i * slot,
      max = Math.max(...rows.map((r) => r[k] ?? 0));
    text(left, 213, slot - 8, fields[k], 15, true);
    rows.forEach((row, j) => {
      const y = 251 + 48 * j;
      if (i === 0) text(38, y, 158, row.label.length > 8 ? row.label.slice(0, 8) + "…" : row.label);
      const w = (slot - 120) * fraction(row[k], max);
      if (w >= 2) add("rect", left, y + 7, w, 12, chartColor(j), { radius: 3 });
      text(left + slot - 106, y, 105, display(row[k], k, data), 16, true);
    });
  });
  if (rows.length < data.rows.length)
    text(38, height - 35, 980, "此处仅列前 8 项，选中看板预览全部数据。", 14);
  return out;
}

function funnel(data) {
  if (data.total.orders == null) return "";
  return `<h2>转化链路对比</h2><div class="funnels">${data.rows
    .map(
      (row, i) => `<section><b>${esc(row.label)}</b>
    ${["impressions", "clicks", "orders"]
      .map((key) => {
        const p = row.impressions > 0 ? row[key] / row.impressions : null;
        return `<div><small>${fields[key]}</small><i><span style="background:${chartColor(i)};width:${fraction(p, 1) * 100}%"></span></i><b>${display(row[key], key, data)}${key === "impressions" ? "" : " · " + display(p, "ctr", data)}</b></div>`;
      })
      .join("")}</section>`,
    )
    .join("")}</div>
    <small>百分比按该素材的曝光次数计算。</small>`;
}

// Plot the submitted days, leaving missing samples blank. Never extrapolate
// a zero or draw a connecting line through a missing day.
function dailyTrend(data) {
  if (!data.days) return "";
  const { days, rows } = data;
  const keys = ["ctr", "cvr"].filter((key) => data.total[key] != null);
  if (!keys.length) return "";
  const series = rows.flatMap(({ label }, i) =>
    keys.map((key) => ({
      name: label + " · " + fields[key],
      color: chartColor(i),
      dash: key === "cvr",
      values: days.map((d) => d.rows.find((row) => row.label === label)?.[key]),
    })),
  );
  const width = Math.max(620, days.length * 65);
  const max = Math.max(0.01, ...series.flatMap((s) => s.values.map((v) => v ?? 0)));
  const yMax = Math.ceil((max * 100) / 4) * 4;
  const x = (i) => 68 + ((width - 104) * i) / (days.length - 1);
  const y = (v) => 180 - (156 * v * 100) / yMax;
  const grid = Array.from(
    { length: 5 },
    (_, i) =>
      `<text x="47" y="${184 - i * 39}" text-anchor="end">${(yMax * i) / 4}%</text><path stroke="#e7ebe7" d="M56 ${180 - i * 39} H${width - 12}"/>`,
  ).join("");
  const dates = days
    .map((d, i) => `<text x="${x(i)}" y="207" text-anchor="middle">${d.date.slice(5)}</text>`)
    .join("");
  const lines = series
    .map(({ values, color, dash, name }) => {
      return values
        .map((v, i) => {
          if (v == null) return "";
          const join =
            i > 0 &&
            values[i - 1] != null &&
            Date.parse(days[i].date) - Date.parse(days[i - 1].date) === 86400000;
          const path = join
            ? `<path d="M${x(i - 1)} ${y(values[i - 1])} L${x(i)} ${y(v)}" stroke="${color}" stroke-width="2" ${dash ? 'stroke-dasharray="5 5"' : ""}/>`
            : "";
          return (
            path +
            `<circle cx="${x(i)}" cy="${y(v)}" r="${dash ? 4.5 : 3}" fill="${dash ? "none" : color}" stroke="${color}"><title>${esc(name)} · ${days[i].date} · ${display(v, "ctr", data)}</title></circle>`
          );
        })
        .join("");
    })
    .join("");
  return `<h2>每日趋势</h2><div class="daily"><small>${days[0].date} 至 ${days.at(-1).date}</small>
    <div class="trend-legend">${series.map((s) => `<span><i style="border-top:2px ${s.dash ? "dashed" : "solid"} ${s.color}"></i>${esc(s.name)}</span>`).join("")}</div>
    <div class="trend-plot" tabindex="0"><svg viewBox="0 0 ${width} 222" style="min-width:${width * 0.78}px" role="img" aria-label="分素材每日百分比趋势图" fill="#5b7167" font-size="12">${grid}${dates}${lines}</svg></div>
    <details><summary>查看每日数据</summary><div class="comparison"><table><thead><tr><th>日期</th>${series.map((s) => `<th>${esc(s.name)}</th>`).join("")}</tr></thead><tbody>${days.map((d, i) => `<tr><td>${d.date}</td>${series.map((s) => `<td>${display(s.values[i], "ctr", data)}</td>`).join("")}</tr>`).join("")}</tbody></table></div></details></div>`;
}

const css = `
.pac-review{background:#faf9f5;color:#20332d;font:14px/1.65 system-ui,sans-serif;font-variant-numeric:tabular-nums;max-width:1220px;margin:auto;padding:clamp(16px,4vw,54px);border-radius:10px;overflow-wrap:anywhere;min-width:0;width:100%;text-align:left}
.pac-review *{box-sizing:border-box}
.pac-review h1{font-size:clamp(24px,3vw,38px);line-height:1.25;letter-spacing:-.035em;margin:7px 0 24px}
.pac-review h2{font-size:19px;margin:28px 0 12px}
.pac-review small{font-size:13px;color:#5b7167}
.pac-review .kpis{display:grid;gap:10px;grid-template-columns:repeat(auto-fit,minmax(min(146px,100%),1fr))}
.pac-review .kpis div{background:#eaece3;padding:12px 13px;border-radius:8px}
.pac-review .kpis b{display:block;font-size:clamp(17px,1.55vw,22px);color:#165841}
.pac-review :is(.series,.funnels){display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,max(305px,calc(50% - 8px))),1fr));gap:16px}
.pac-review .funnels section,.pac-review .daily{background:white;border:1px solid #ddded6;border-radius:10px;padding:18px;min-width:0}
.pac-review .funnels section>div{display:grid;grid-template-columns:34px 1fr auto;align-items:center;gap:10px;padding:8px 0;font-size:13px}
.pac-review .funnels i{background:#f1f1ee;border-radius:3px;height:10px;overflow:hidden}
.pac-review .funnels span{display:block;height:100%}
.pac-review .trend-legend{display:flex;gap:6px 16px;flex-wrap:wrap;font-size:12px;margin:12px 0}
.pac-review .trend-legend i{width:18px;display:inline-block;vertical-align:middle;margin-right:4px}
.pac-review .trend-plot{overflow-x:auto}
.pac-review .trend-plot svg{display:block;width:100%;height:auto}
.pac-review .daily details{margin-top:8px;padding-top:8px;font-size:13px}
.pac-review .series section{background:#fff;padding:18px;border:1px solid #ddded6;border-radius:10px}
.pac-review .series header{display:flex;justify-content:space-between;gap:10px;margin:13px 0 4px;font-size:13px}
.pac-review .series header b{white-space:nowrap}
.pac-review .series i{display:block;height:12px;background:#f1f1ee;border-radius:3px;overflow:hidden}
.pac-review .series i span{display:block;height:100%}
.pac-review .comparison{overflow:auto;max-width:100%;margin:12px 0}
.pac-review table{border-collapse:collapse;width:100%;font-size:13px;background:transparent;line-height:1.6}
.pac-review :is(td,th){text-align:right;padding:10px;background:transparent;white-space:nowrap;border:0;border-bottom:1px solid #dedfd7;color:inherit}
.pac-review :is(th,td):first-child,.pac-review .analysis :is(th,td){text-align:left}
.pac-review .analysis :is(th,td){white-space:normal;min-width:100px}
.pac-review th{background:#efefe9}
.pac-review .analysis p{white-space:pre-line;line-height:1.8;font-size:14px;margin-block:12px;color:#20332d}
.pac-review details{border-top:1px solid #dedfd7;margin-top:28px;padding-top:14px}
.pac-review summary{font-weight:650;cursor:pointer}
@media print{.pac-review{padding:0}.pac-review section,.pac-review tr{break-inside:avoid}}
`;
export function reviewBody(data, commentary) {
  const keys = present(data);
  const analysis = charts(data);
  if (data.total.ordersPerThousand != null) analysis.push("ordersPerThousand");
  return `<style>${css}</style><article class="pac-review">
  <small>创意表现　/　${data.count} 行数据　·　${data.rows.length} 项素材</small>
  <h1>广告投放复盘</h1>
  <div class="kpis">${keys.map((k) => `<div><small>${fields[k]}</small><b>${display(data.total[k], k, data)}</b></div>`).join("")}</div>
  <h2>素材对比</h2>
  <div class="series">${analysis
    .map((k) => {
      const max = Math.max(...data.rows.map((r) => r[k] ?? 0));
      return `<section><b>${k === "ordersPerThousand" && data.currency === "¥" ? "每千元花费下单数" : fields[k]}</b>${data.rows.map((row, i) => `<header><span>${esc(row.label)}</span><b>${display(row[k], k, data)}</b></header><i><span style="background:${chartColor(i)};width:${fraction(row[k], max) * 100}%"></span></i>`).join("")}</section>`;
    })
    .join("")}</div>
  ${funnel(data)}${dailyTrend(data)}
  <details open><summary>逐项数据与计算口径</summary>
  <div class="comparison" tabindex="0"><table><thead><tr><th>素材</th>${keys.map((k) => "<th>" + fields[k] + "</th>").join("")}</tr></thead>
  <tbody>${[...data.rows, data.total].map((row) => `<tr><td>${esc(row.label)}</td>${keys.map((k) => "<td>" + display(row[k], k, data) + "</td>").join("")}</tr>`).join("")}</tbody></table></div>
  <small>按素材汇总后计算。点击率 = 点击 / 曝光，点击转化率 = 订单 / 点击，每单成本 = 花费 / 订单，每千花费下单数 = 订单 × 1000 / 花费。分母为零时显示 —。</small></details>
  <details open class="analysis"><summary>Agent 分析与迭代建议</summary>${prose(commentary)}</details></article>`;
}
export function reviewFile(body) {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>广告投放复盘</title><style>*{box-sizing:border-box}body{background:#eaece3;margin:0}</style></head><body>${body}</body></html>`;
}
