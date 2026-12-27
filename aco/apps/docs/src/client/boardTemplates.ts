import { ui } from "./i18n.js";
// 画板模板、便签、分区：生成 Plait 元素 JSON。由 boardTools.tsx 按需动态加载（拆包）。
import { createGroup, type PlaitElement, type Point } from "@plait/core";
import { StrokeStyle } from "@plait/common";
import {
  ArrowLineMarkerType,
  ArrowLineShape,
  BasicShapes,
  SwimlaneDrawSymbols,
  createArrowLineElement,
  createDefaultSwimlane,
  createGeometryElement,
} from "@plait/draw";

export const STICKY_COLORS = [
  { name: ui("黄"), fill: "#FFF1B8" },
  { name: ui("绿"), fill: "#D9F7BE" },
  { name: ui("蓝"), fill: "#D6E4FF" },
  { name: ui("粉"), fill: "#FFD6E7" },
  { name: ui("紫"), fill: "#EFDBFF" },
  { name: ui("橙"), fill: "#FFE7BA" },
] as const;

type Style = { fill?: string; stroke?: string; strokeWidth?: number; dashed?: boolean; size?: number; color?: string; bold?: boolean; align?: "left" | "center" | "right" };

const textProps = (s: Style) => {
  const p: Record<string, unknown> = {};
  if (s.size) p["font-size"] = String(s.size);
  if (s.color) p.color = s.color;
  if (s.bold) p.bold = true;
  if (s.align) p.align = s.align;
  return p as any;
};

function shape(kind: BasicShapes, x: number, y: number, w: number, h: number, text: string, s: Style = {}): any {
  const el: any = createGeometryElement(kind, [[x, y], [x + w, y + h]], text, {
    ...(s.fill ? { fill: s.fill } : {}),
    strokeColor: s.stroke ?? "#3370FF",
    strokeWidth: s.strokeWidth ?? 2,
  }, textProps(s));
  if (s.dashed) el.strokeStyle = StrokeStyle.dashed;
  return el;
}

export const box = (x: number, y: number, w: number, h: number, text: string, s: Style = {}) =>
  shape(BasicShapes.roundRectangle, x, y, w, h, text, { fill: "#FFFFFF", ...s });

/** 自由文字（自动宽度）。 */
export function label(x: number, y: number, text: string, s: Style = {}): any {
  const size = s.size ?? 16;
  const w = Math.max(40, Math.ceil([...text].reduce((n, c) => n + (c.charCodeAt(0) > 255 ? 1 : 0.6), 0) * size) + 8);
  return createGeometryElement(BasicShapes.text, [[x, y], [x + w, y + Math.round(size * 1.6)]], text, {}, textProps({ ...s, size }));
}

/** 便签：无描边的彩色方块。 */
export function sticky(x: number, y: number, text: string, fill: string = STICKY_COLORS[0].fill, w = 180, h = 120): any {
  return shape(BasicShapes.rectangle, x, y, w, h, text, { fill, stroke: fill, strokeWidth: 1, size: 15, color: "#1F2329" });
}

/** 分区：浅底虚线框 + 左上角标题，二者编为一组以便一起移动。返回 [组, 框, 标题]。 */
export function section(x: number, y: number, w: number, h: number, title: string, fill = "#F5F6F7"): any[] {
  const group = createGroup();
  const frame = shape(BasicShapes.rectangle, x, y, w, h, "", { fill, stroke: "#BBBFC4", strokeWidth: 1, dashed: true });
  delete frame.text;
  const head = label(x + 14, y + 10, title, { size: 16, bold: true, color: "#1F2329" });
  frame.groupId = group.id;
  head.groupId = group.id;
  return [group, frame, head];
}

type Side = "left" | "right" | "top" | "bottom";
const CONN: Record<Side, [number, number]> = { left: [0, 0.5], right: [1, 0.5], top: [0.5, 0], bottom: [0.5, 1] };

function anchor(el: any, side: Side): Point {
  const [[x1, y1], [x2, y2]] = el.points;
  const [cx, cy] = CONN[side];
  return [x1 + (x2 - x1) * cx, y1 + (y2 - y1) * cy];
}

export function arrow(a: any, b: any, from: Side = "right", to: Side = "left", text?: string): any {
  return createArrowLineElement(
    ArrowLineShape.elbow,
    [anchor(a, from), anchor(b, to)],
    { boundId: a.id, connection: CONN[from], marker: ArrowLineMarkerType.none },
    { boundId: b.id, connection: CONN[to], marker: ArrowLineMarkerType.arrow },
    text ? [{ text: { children: [{ text }] } as any, position: 0.5 }] : [],
    { strokeColor: "#646A73", strokeWidth: 2 },
  );
}

// ---------- 模板 ----------

// Translated labels may contain Mermaid delimiters, e.g. CEO (Geschäftsführung).
function quoteNode(text: string) {
  return '"' + text.replaceAll('"', '#quot;') + '"';
}

const FLOW_MERMAID = `flowchart TD
  A([${quoteNode(ui("开始"))}]) --> B[${quoteNode(ui("提交申请"))}]
  B --> C{${quoteNode(ui("主管审批"))}}
  C -->|${quoteNode(ui("通过"))}| D[${quoteNode(ui("财务复核"))}]
  C -->|${quoteNode(ui("驳回"))}| E[${quoteNode(ui("修改申请"))}]
  E --> B
  D --> F([${quoteNode(ui("结束"))}])`;

const ORG_MERMAID = `flowchart TD
  CEO[${quoteNode(ui("CEO 首席执行官"))}] --> CTO[${quoteNode(ui("CTO 技术"))}]
  CEO --> COO[${quoteNode(ui("COO 运营"))}]
  CEO --> CFO[${quoteNode(ui("CFO 财务"))}]
  CTO --> FE[${quoteNode(ui("前端团队"))}]
  CTO --> BE[${quoteNode(ui("后端团队"))}]
  COO --> MK[${quoteNode(ui("市场部"))}]
  COO --> CS[${quoteNode(ui("客户成功"))}]
  CFO --> AC[${quoteNode(ui("会计部"))}]`;

export async function mermaidToElements(code: string): Promise<PlaitElement[]> {
  const { parseMermaidToDrawnix } = await import("@plait-board/mermaid-to-drawnix");
  let result;
  try {
    result = await parseMermaidToDrawnix(code);
  } catch {
    result = await parseMermaidToDrawnix(code.replace(/"/g, "'"));
  }
  if (!result?.elements?.length) throw new Error(ui("没有可转换的图形"));
  return JSON.parse(JSON.stringify(result.elements));
}

function swimlane(): any[] {
  const W = 1040, H = 540;
  const lane: any = createDefaultSwimlane(SwimlaneDrawSymbols.swimlaneHorizontalWithHeader, [[0, 0], [W, H]]);
  const names = [ui("报销审批流程"), ui("申请人"), ui("部门主管"), ui("财务")];
  let i = 0;
  for (const cell of lane.cells) {
    if (cell.text && i < names.length) cell.text = { ...cell.text, children: [{ text: names[i++] }] };
  }
  const rowH = H / 3;
  const left = 84 + 40;
  const y = (row: number) => row * rowH + (rowH - 64) / 2;
  const s1 = box(left, y(0), 150, 64, ui("填写报销单"));
  const s2 = box(left + 220, y(0), 150, 64, ui("提交发票"));
  const s3 = shape(BasicShapes.diamond, left + 220, y(1) - 8, 150, 80, ui("主管审批"), { fill: "#FFF7E8", stroke: "#FF8800" });
  const s4 = box(left + 440, y(1), 150, 64, ui("退回修改"), { stroke: "#F54A45" });
  const s5 = box(left + 440, y(2), 150, 64, ui("财务复核"));
  const s6 = box(left + 660, y(2), 150, 64, ui("打款并归档"), { fill: "#E8FFEA", stroke: "#34C724" });
  return [
    lane, s1, s2, s3, s4, s5, s6,
    arrow(s1, s2), arrow(s2, s3, "bottom", "top"), arrow(s3, s4, "right", "left", ui("驳回")),
    arrow(s3, s5, "bottom", "left", ui("通过")), arrow(s5, s6), arrow(s4, s2, "top", "right"),
  ];
}

function swot(): any[] {
  const W = 380, H = 260, G = 16;
  const quads = [
    { t: ui("S 优势 Strengths"), d: ui("内部有利因素：核心能力、资源、口碑…"), fill: "#E1EAFF", c: "#245BDB" },
    { t: ui("W 劣势 Weaknesses"), d: ui("内部不利因素：短板、成本、经验不足…"), fill: "#FEEAD2", c: "#C25700" },
    { t: ui("O 机会 Opportunities"), d: ui("外部有利因素：市场趋势、政策、新需求…"), fill: "#D9F5D6", c: "#237804" },
    { t: ui("T 威胁 Threats"), d: ui("外部不利因素：竞争对手、替代品、风险…"), fill: "#FDE2E2", c: "#C41D1D" },
  ];
  const out: any[] = [label(0, -56, ui("SWOT 分析"), { size: 26, bold: true, color: "#1F2329" })];
  quads.forEach((q, i) => {
    const x = (i % 2) * (W + G), y = Math.floor(i / 2) * (H + G);
    const bg = shape(BasicShapes.rectangle, x, y, W, H, "", { fill: q.fill, stroke: q.fill, strokeWidth: 1 });
    delete bg.text;
    out.push(bg, label(x + 18, y + 16, q.t, { size: 20, bold: true, color: q.c }));
    out.push(sticky(x + 18, y + 70, q.d, "#FFFFFF", W - 36, 80));
  });
  return out;
}

function kanban(): any[] {
  const cols = [
    { t: ui("待办"), items: [ui("整理需求清单"), ui("约用户访谈"), ui("准备评审材料")], fill: STICKY_COLORS[0].fill },
    { t: ui("进行中"), items: [ui("设计稿评审"), ui("接口联调")], fill: STICKY_COLORS[2].fill },
    { t: ui("已完成"), items: [ui("项目立项"), ui("竞品分析")], fill: STICKY_COLORS[1].fill },
  ];
  const out: any[] = [label(0, -56, ui("项目看板"), { size: 26, bold: true })];
  cols.forEach((col, i) => {
    const x = i * 320;
    out.push(...section(x, 0, 300, 520, ui("{0}（{1}）", col.t, col.items.length)));
    col.items.forEach((t, j) => out.push(sticky(x + 20, 56 + j * 140, t, col.fill, 260, 120)));
  });
  return out;
}

function brainstorm(): any[] {
  const out: any[] = [...section(0, 0, 960, 600, ui("头脑风暴：如何提升新用户留存？"), "#FAFAFA")];
  const center = shape(BasicShapes.ellipse, 380, 240, 200, 110, ui("核心问题"), { fill: "#FFFFFF", stroke: "#3370FF", size: 18, bold: true });
  out.push(center);
  const ideas = [ui("优化新手引导"), ui("首周任务奖励"), ui("个性化推荐"), ui("社群运营"), ui("流失用户召回"), ui("简化注册流程"), ui("上线帮助中心"), ui("邀请好友得会员")];
  const spots: Point[] = [[40, 70], [290, 60], [540, 60], [770, 80], [40, 400], [290, 420], [540, 420], [770, 400]];
  ideas.forEach((t, i) => out.push(sticky(spots[i][0], spots[i][1], t, STICKY_COLORS[i % STICKY_COLORS.length].fill, 160, 110)));
  return out;
}

export type BoardTemplateId = "blank" | "flow" | "swimlane" | "org" | "swot" | "kanban" | "brainstorm";

export async function buildTemplate(id: BoardTemplateId): Promise<any[]> {
  switch (id) {
    case "flow": return mermaidToElements(FLOW_MERMAID);
    case "org": return mermaidToElements(ORG_MERMAID);
    case "swimlane": return swimlane();
    case "swot": return swot();
    case "kanban": return kanban();
    case "brainstorm": return brainstorm();
    default: return [];
  }
}
