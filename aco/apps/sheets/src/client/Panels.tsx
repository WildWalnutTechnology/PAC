import { ui, uiLocale, sheetError, listSeparator } from "./i18n";
// 右侧面板：条件格式、下拉列表、评论、历史记录、图表设置、链接、高级排序、删除重复项、分列、保护范围、自定义数字格式、快捷键。

import React, { useEffect, useMemo, useState } from "react";
import { CF_PRESET_STYLES, ICON_SETS, conditionIcon } from "../shared/condition.js";
import { canEditProtection } from "../shared/protection.js";
import { duplicateRows, MAX_DUPLICATE_ROWS } from "../shared/rows.js";
import { NUMBER_FORMATS, formatCell, parseInput } from "../shared/format.js";
import { indexToCol, quoteSheetName, refName } from "../shared/formula.js";
import { LinkPanel } from "./LinkPanel";
import { validationSource } from "../shared/namedRanges.js";
import { conditionAreas, intersects, listSourceValues, parseSelectionAddress, uid, validationAreas, validationAt } from "../shared/model.js";
import { HistoryPanel } from "./HistoryPanel";
import { accountLabel, accountsNamed, getVisitor, peopleOf } from "./Mention";
import { SHORTCUT_GROUPS, isMac, shortcutLabel } from "./shortcuts";
import { FUNCS } from "./FormulaInput";
import { VersionsPanel } from "./VersionsPanel";
import { CellHistoryPanel } from "./CellHistoryPanel";
import { ImportRangePanel } from "./ImportRangePanel";
import { NetworkPanel } from "./NetworkPanel";
import { SparklinePanel } from "./SparklinePanel";
import { RangeInput, selRange } from "./RangeInput";
import { SortKeys } from "./SortKeys";
import { PivotPanel } from "./PivotPanel";
import { LocalRecordsPanel } from "./LocalRecordsPanel";
import { listOptions } from "../shared/listCatalog.js";
import { ListOptions, OPTION_COLORS } from "./ListOptions";
import { ListPicker, OptionSource, type ListRule } from "./ListPicker";
import { firstSelections, identicalLists } from "./listRules";
import type { Op, Validation } from "./types";
import { guessSeparator, planSplit, SEPARATORS, SPLIT_TYPES, type SplitType } from "./split";
import { CommentsPanel } from "./CommentsPanel";
import { ChartPanel } from "./ChartPanel";
import { ReminderPanel } from "./ReminderPanel";
import { PhoneChart } from "./PhoneChart";
import { useCompactControls } from "./theme";
import * as cmd from "./commands";
import type { Ctx } from "./commands";
import { I } from "./icons";
import type { CondFormat, CondRule, DuplicatePreview, ListOption, Protection, Rect, Sheet, Style, Visitor } from "./types";
import { ColorPicker, Popover, confirmDialog, showDialog, toast } from "./ui";
import type { WorkbookController } from "./workbook";
import type { SavedVersion } from "./versions";

export type PanelKind =
  | { kind: "condFormat"; preset?: string }
  | { kind: "validation" }
  | { kind: "comments"; cell?: string; compose?: boolean; composeSheet?: string; itemId?: string }
  | { kind: "history"; saved?: SavedVersion }
  | { kind: "localRecords" }
  | { kind: "reminders" }
  | { kind: "chart"; id: string }
  | { kind: "link" }
  | { kind: "sort" }
  | { kind: "dedupe" }
  | { kind: "split" }
  | { kind: "protect"; scope?: "sheet" | "range" }
  | { kind: "numberFormat" }
  | { kind: "shortcuts" }
  | { kind: "pivot"; id?: string }
  | { kind: "functions" }
  | { kind: "cellHistory"; cell: string }
  | { kind: "versions" }
  | { kind: "sparkline" }
  | { kind: "network" }
  | { kind: "importRange" };

const TITLES: Record<PanelKind["kind"], string> = {
  condFormat: ui("条件格式"),
  validation: ui("数据验证"),
  comments: ui("评论"),
  history: ui("历史记录"),
  localRecords: ui("本地记录"),
  reminders: ui("我的提醒"),
  chart: ui("图表"),
  link: ui("链接"),
  sort: ui("自定义排序"),
  dedupe: ui("删除重复项"),
  split: ui("分列"),
  protect: ui("保护设置"),
  numberFormat: ui("自定义数字格式"),
  shortcuts: ui("快捷键"),
  pivot: ui("数据透视表"),
  functions: ui("全部函数"),
  cellHistory: ui("单元格历史记录"),
  versions: ui("版本管理"),
  sparkline: ui("迷你图"),
  importRange: ui("跨表引用"),
  network: ui("网络数据"),
};

type Props = {
  panel: PanelKind;
  setPanel: (p: PanelKind | null) => void;
  ctx: Ctx;
  ctl: WorkbookController;
  focusGrid: () => void;
  selectedObject: string | null;
  showProtection: boolean;
  setShowProtection: (on: boolean) => void;
  setDuplicates: (preview: DuplicatePreview | null) => void;
  onSelectCell: (sheetId: string, c: number, r: number) => void;
  onInsertFunction?: (name: string) => void;
};

export function SidePanel(p: Props) {
  const phone = useCompactControls();
  const [advancedChart, setAdvancedChart] = useState<string | null>(null);
  const close = () => {
    p.setPanel(null);
    p.focusGrid();
  };
  let body: React.ReactNode = null;
  switch (p.panel.kind) {
    case "condFormat":
      body = <CondFormatPanel ctx={p.ctx} preset={(p.panel as any).preset} />;
      break;
    case "validation":
      body = <ValidationPanel key={p.ctx.sheet.id} ctx={p.ctx} close={close} />;
      break;
    case "comments":
      body = <CommentsPanel {...p} cell={p.panel.cell} compose={p.panel.compose} composeSheet={p.panel.composeSheet} itemId={p.panel.itemId} />;
      break;
    case "history":
      return <HistoryPanel ctl={p.ctl} saved={p.panel.saved} close={() => { p.setPanel(null); requestAnimationFrame(p.focusGrid); }}
        local={() => p.setPanel({ kind: "localRecords" })} />;
    case "reminders":
      body = <ReminderPanel ctx={p.ctx} onSelect={(id, col, row) => {
        p.onSelectCell(id, col, row);
        if (phone || window.matchMedia("(max-width: 640px)").matches) close();
      }} />;
      break;
    case "localRecords":
      body = <LocalRecordsPanel ctx={p.ctx} onSelect={p.onSelectCell} onHistory={() => p.setPanel({ kind: "history" })} />;
      break;
    case "chart": {
      const id = p.panel.id;
      const chart = p.ctx.sheet.charts.find((c) => c.id === id);
      if (phone && chart && !p.ctl.readOnly && advancedChart !== id) {
        return <PhoneChart key={id} ctx={p.ctx} chart={chart} close={close} advanced={() => setAdvancedChart(id)} />;
      }
      body = <ChartPanel key={p.panel.id} ctx={p.ctx} id={p.panel.id} close={close} />;
      break;
    }
    case "link":
      body = <LinkPanel key={p.ctx.sheet.id + "!" + refName(p.ctx.sel.active.c, p.ctx.sel.active.r)} ctx={p.ctx} close={close} />;
      break;
    case "sort":
      body = <SortPanel key={p.ctx.sheet.id} ctx={p.ctx} close={close} />;
      break;
    case "dedupe":
      body = <DedupePanel key={p.ctx.sheet.id} ctx={p.ctx} close={close} setDuplicates={p.setDuplicates} />;
      break;
    case "split":
      body = <SplitPanel key={p.ctx.sheet.id} ctx={p.ctx} close={close} />;
      break;
    case "protect":
      body = <ProtectPanel key={p.ctx.sheet.id + p.panel.scope} {...p} scope={p.panel.scope} />;
      break;
    case "numberFormat":
      body = <NumberFormatPanel ctx={p.ctx} close={close} />;
      break;
    case "shortcuts":
      body = <ShortcutsPanel />;
      break;
    case "pivot":
      body = <PivotPanel key={p.ctx.sheet.id + ":" + (p.panel.id ?? "")} ctx={p.ctx} ctl={p.ctl} id={p.panel.id} close={close} />;
      break;
    case "functions":
      body = <FunctionsPanel onInsert={p.onInsertFunction} />;
      break;
    case "cellHistory":
      body = <CellHistoryPanel key={p.ctx.sheet.id + "!" + p.panel.cell} ctx={p.ctx} cell={p.panel.cell} />;
      break;
    case "versions":
      body = <VersionsPanel ctl={p.ctl} compare={(saved) => p.setPanel({ kind: "history", saved })} />;
      break;
    case "sparkline":
      body = <SparklinePanel key={p.ctx.sheet.id} ctx={p.ctx} close={close} />;
      break;
    case "network":
      body = <NetworkPanel ctx={p.ctx} onSelectCell={p.onSelectCell} />;
      break;
    case "importRange":
      body = <ImportRangePanel ctx={p.ctx} onSelectCell={p.onSelectCell} />;
      break;
  }
  return (
    <aside className={`side-panel${p.panel.kind === "split" ? " split-side" : ""}`} onMouseDown={(e) => e.stopPropagation()}>
      <div className="panel-head">
        <span>{TITLES[p.panel.kind]}</span>
        <button className="icon-btn" onClick={close} aria-label={ui("关闭")}>
          <I.close />
        </button>
      </div>
      <div className="panel-body">{body}</div>
    </aside>
  );
}

function ruleRanges(ctx: Ctx, text: string, visible: boolean) {
  const areas = conditionAreas(text);
  return visible ? cmd.visibleRanges(areas, ctx.layout.filterHidden) : areas.map(cmd.fmt);
}

function VisibleRows({ ctx, value, change }: { ctx: Ctx; value: boolean; change: (on: boolean) => void }) {
  if (!ctx.layout.filterHidden.size) return null;
  return <label className="check-row">
    <input type="checkbox" checked={value} onChange={(e) => change(e.target.checked)} />{ui("仅应用到筛选后可见的行")}
  </label>;
}

// ------------------------------------------------------------ 条件格式

const CF_KINDS: { id: string; label: string; rule: CondRule; needs?: "a" | "ab" | "n" }[] = [
  { id: "gt", label: ui("大于"), rule: { kind: "cell", op: "gt" }, needs: "a" },
  { id: "gte", label: ui("大于或等于"), rule: { kind: "cell", op: "gte" }, needs: "a" },
  { id: "lt", label: ui("小于"), rule: { kind: "cell", op: "lt" }, needs: "a" },
  { id: "lte", label: ui("小于或等于"), rule: { kind: "cell", op: "lte" }, needs: "a" },
  { id: "eq", label: ui("等于"), rule: { kind: "cell", op: "eq" }, needs: "a" },
  { id: "neq", label: ui("不等于"), rule: { kind: "cell", op: "neq" }, needs: "a" },
  { id: "between", label: ui("介于"), rule: { kind: "cell", op: "between" }, needs: "ab" },
  { id: "notBetween", label: ui("不介于"), rule: { kind: "cell", op: "notBetween" }, needs: "ab" },
  { id: "contains", label: ui("文本包含"), rule: { kind: "text", op: "contains" }, needs: "a" },
  { id: "notContains", label: ui("文本不包含"), rule: { kind: "text", op: "notContains" }, needs: "a" },
  { id: "startsWith", label: ui("文本开头是"), rule: { kind: "text", op: "startsWith" }, needs: "a" },
  { id: "endsWith", label: ui("文本结尾是"), rule: { kind: "text", op: "endsWith" }, needs: "a" },
  { id: "textEq", label: ui("文本完全匹配"), rule: { kind: "text", op: "eq" }, needs: "a" },
  { id: "empty", label: ui("为空"), rule: { kind: "empty" } },
  { id: "notEmpty", label: ui("不为空"), rule: { kind: "notEmpty" } },
  { id: "duplicate", label: ui("重复值"), rule: { kind: "duplicate" } },
  { id: "unique", label: ui("唯一值"), rule: { kind: "unique" } },
  { id: "top", label: ui("值最大的前 N 项"), rule: { kind: "top" }, needs: "n" },
  { id: "bottom", label: ui("值最小的后 N 项"), rule: { kind: "top", bottom: true }, needs: "n" },
  { id: "above", label: ui("高于平均值"), rule: { kind: "average" } },
  { id: "below", label: ui("低于平均值"), rule: { kind: "average", below: true } },
  { id: "today", label: ui("日期是今天"), rule: { kind: "date", when: "today" } },
  { id: "yesterday", label: ui("日期是昨天"), rule: { kind: "date", when: "yesterday" } },
  { id: "tomorrow", label: ui("日期是明天"), rule: { kind: "date", when: "tomorrow" } },
  { id: "last7", label: ui("日期在最近 7 天"), rule: { kind: "date", when: "last7" } },
  { id: "last30Days", label: ui("日期在最近 30 天"), rule: { kind: "date", when: "last30Days" } },
  { id: "thisWeek", label: ui("日期在本周"), rule: { kind: "date", when: "thisWeek" } },
  { id: "lastWeek", label: ui("日期在上周"), rule: { kind: "date", when: "lastWeek" } },
  { id: "nextWeek", label: ui("日期在下周"), rule: { kind: "date", when: "nextWeek" } },
  { id: "thisMonth", label: ui("日期在本月"), rule: { kind: "date", when: "thisMonth" } },
  { id: "lastMonth", label: ui("日期在上月"), rule: { kind: "date", when: "lastMonth" } },
  { id: "nextMonth", label: ui("日期在下月"), rule: { kind: "date", when: "nextMonth" } },
  { id: "formula", label: ui("自定义公式"), rule: { kind: "formula" } },
  { id: "colorScale", label: ui("色阶"), rule: { kind: "colorScale", colors: ["#f8696b", "#ffeb84", "#63be7b"] } },
  { id: "dataBar", label: ui("数据条"), rule: { kind: "dataBar", color: "#3370ff" } },
  { id: "iconSet", label: ui("图标集"), rule: { kind: "iconSet", set: "arrows3" } },
];

function kindOf(rule: CondRule) {
  if (rule.kind === "iconSet") return CF_KINDS.find((k) => k.id === "iconSet")!;
  if (rule.kind === "formula") return CF_KINDS.find((k) => k.id === "formula")!;
  return (
    CF_KINDS.find((k) => {
      if (k.rule.kind !== rule.kind) return false;
      if (rule.kind === "cell" || rule.kind === "text") return k.rule.op === rule.op;
      if (rule.kind === "top") return !!k.rule.bottom === !!rule.bottom;
      if (rule.kind === "average") return !!k.rule.below === !!rule.below;
      if (rule.kind === "date") return k.rule.when === rule.when;
      return true;
    }) ?? CF_KINDS[0]
  );
}

function describe(f: CondFormat) {
  const k = kindOf(f.rule);
  if (k.needs === "a") return `${k.label} ${f.rule.a ?? ""}`;
  if (k.needs === "ab") return ui("{0} {1} 和 {2}", k.label, f.rule.a ?? "", f.rule.b ?? "");
  if (k.needs === "n") return k.label.replace("N", String(f.rule.n ?? 10));
  return k.label;
}

const iconNames: Record<string, string> = {
  arrows3: ui("三向箭头"), arrows5: ui("五向箭头"), traffic3: ui("交通灯"), flags3: ui("旗帜"),
  stars3: ui("星级"), signs3: ui("指示符"), bars4: ui("信号强度"), circles5: ui("四分象限"),
};

function IconPreview({ name }: { name: string }) {
  const icons = ICON_SETS[name as keyof typeof ICON_SETS] ?? ICON_SETS.arrows3;
  return icons.map((_, index) => {
    const { glyph, color } = conditionIcon(name, index);
    return <span key={index} style={{ color }}>{glyph}</span>;
  });
}

function StyleSample({ style, rule }: { style: Partial<Style>; rule?: CondRule }) {
  if (rule?.kind === "iconSet") return <span className="cf-sample"><IconPreview name={rule.set ?? "arrows3"} /></span>;
  if (rule?.kind === "colorScale") return <span className="cf-sample" style={{ background: `linear-gradient(90deg, ${(rule.colors ?? []).join(",")})` }} />;
  if (rule?.kind === "dataBar") return <span className="cf-sample" style={{ background: `linear-gradient(90deg, ${rule.color} 60%, transparent 60%)` }} />;
  return (
    <span className="cf-sample" style={{ background: style.bg, color: style.fc, fontWeight: style.b ? 700 : undefined, fontStyle: style.i ? "italic" : undefined, textDecoration: style.s ? "line-through" : undefined }}>
      123
    </span>
  );
}

function CondFormatPanel({ ctx, preset }: { ctx: Ctx; preset?: string }) {
  const [scope, setScope] = useState<"sheet" | "sel">("sheet");
  const ranges = ctx.sel.ranges.map((b) => cmd.clampToSheet(ctx.sheet, b));
  const list = ctx.sheet.condFormats.filter((f) => {
    if (scope === "sheet") return true;
    try {
      return conditionAreas(f.range).some((b) => ranges.some((r) => intersects(b, r)));
    } catch {
      return false;
    }
  });
  const [dragged, setDragged] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const move = (id: string, target: CondFormat | undefined) => {
    if (!target || id === target.id) return;
    const index = ctx.sheet.condFormats.indexOf(target);
    if (index >= 0) cmd.dispatch(ctx, [{ type: "condFormat", sheet: ctx.sheet.id, action: "move", id, index }]);
  };
  const fromPreset = (id?: string) => {
    const k = CF_KINDS.find((x) => x.id === id);
    if (!k) return null;
    return { id: "", range: cmd.selectedAreas(ctx), rule: { ...k.rule }, style: CF_PRESET_STYLES[0].style };
  };
  const [editing, setEditing] = useState<CondFormat | null>(() => fromPreset(preset));
  useEffect(() => setEditing(fromPreset(preset)), [preset, ctx.sheet.id]);
  if (editing) return <CondFormatEditor key={ctx.sheet.id + (preset ?? editing.id)} ctx={ctx} initial={editing} done={() => setEditing(null)} />;
  return (
    <div className="panel-section">
      <div className="seg small">
        <button className={scope === "sheet" ? "on" : ""} onClick={() => setScope("sheet")}>{ui("整张工作表")}</button>
        <button className={scope === "sel" ? "on" : ""} onClick={() => setScope("sel")}>{ui("所选单元格")}</button>
      </div>
      <button className="btn primary block" onClick={() => setEditing(fromPreset("gt"))}>
        <I.plus size={14} /> {ui("新建规则")}
      </button>
      {list.length === 0 ? <div className="empty-hint">
        {scope === "sel" ? ui("选区内没有条件格式") : ui("当前工作表还没有条件格式。选中区域后新建规则，满足条件的单元格会自动变色。")}
      </div> : <div className="cf-list">
        {list.length > 1 && <span className="muted">{ui("上方规则优先，拖动可调整顺序")}</span>}
        {list.map((f, i) => {
          const direction = dragged && over === f.id && dragged !== f.id
            ? list.findIndex((rule) => rule.id === dragged) < i ? " after" : " before" : "";
          return (
            <div key={f.id} className={"cf-item" + direction}
              onDragOver={(e) => { if (dragged) { e.preventDefault(); e.dataTransfer.dropEffect = "move"; setOver(f.id); } }}
              onDrop={(e) => {
                if (!dragged) return;
                e.preventDefault();
                move(dragged, f);
                setDragged(null);
                setOver(null);
              }}
            >
              {list.length > 1 && <span className="drag-dot" draggable data-tip={ui("拖动调整优先级")}
                onDragStart={(e) => {
                  e.dataTransfer.setData("application/x-pac-condition", f.id);
                  e.dataTransfer.effectAllowed = "move";
                  setDragged(f.id);
                }}
                onDragEnd={() => { setDragged(null); setOver(null); }}
              ><I.dragDots size={14} /></span>}
              <button className="cf-edit" onClick={() => setEditing(f)} aria-label={ui("编辑规则 {0} {1}", describe(f), f.range)}>
                <StyleSample style={f.style} rule={f.rule} />
                <span className="cf-info">
                  <span>{describe(f)}</span>
                  <span className="muted" title={f.range}>{f.range}</span>
                </span>
              </button>
              <div className="cf-actions">
                {list.length > 1 && <>
                  <button className="icon-btn mini" aria-label={ui("提高优先级")} data-tip={ui("提高优先级")} disabled={i === 0} onClick={() => move(f.id, list[i - 1])}>
                    <I.chevronDown size={13} style={{ transform: "rotate(180deg)" }} />
                  </button>
                  <button className="icon-btn mini" aria-label={ui("降低优先级")} data-tip={ui("降低优先级")} disabled={i === list.length - 1} onClick={() => move(f.id, list[i + 1])}>
                    <I.chevronDown size={13} />
                  </button>
                </>}
                <button className="icon-btn mini" aria-label={ui("删除规则")} data-tip={ui("删除规则")} onClick={() => cmd.dispatch(ctx, [{ type: "condFormat", sheet: ctx.sheet.id, action: "remove", id: f.id }])}>
                  <I.trash size={14} />
                </button>
              </div>
            </div>
          );
        })}
      </div>}
      {ctx.sheet.condFormats.length > 0 && (
        <div className="cf-clear">
          <button className="link-btn" onClick={() => cmd.clearConditions(ctx)}>
            {ui("清除所选单元格的规则")}
          </button>
          <button className="link-btn" onClick={() => cmd.dispatch(ctx, ctx.sheet.condFormats.map((f) => ({ type: "condFormat", sheet: ctx.sheet.id, action: "remove", id: f.id })))}>
            {ui("清除整张工作表的规则")}
          </button>
        </div>
      )}
    </div>
  );
}

type Limit = { type: string; value: string };

function conditionLimits(name: string, initial?: CondRule["thresholds"]): Limit[] {
  const size = ICON_SETS[name as keyof typeof ICON_SETS]?.length ?? 3;
  return Array.from({ length: size - 1 }, (_, i) => ({
    type: initial?.[i]?.type ?? "percent",
    value: String(initial?.[i]?.value ?? Math.round(100 * (i + 1) / size)),
  }));
}

function validLimit({ type, value }: Limit) {
  if (type === "auto") return true;
  const n = Number(value);
  return value.trim() !== "" && Number.isFinite(n) && (type === "number" || (n >= 0 && n <= 100));
}

function LimitInput({ title, limit, onChange, auto = true }: { title: string; limit: Limit; onChange: (v: Limit) => void; auto?: boolean }) {
  return <div className="cf-bound">
    <span>{title}</span>
    <select className="select" aria-label={ui("{0}类型", title)} value={limit.type} onChange={(e) => onChange({ ...limit, type: e.target.value })}>
      {auto && <option value="auto">{ui("自动")}</option>}
      <option value="number">{ui("数字")}</option>
      <option value="percent">{ui("百分比")}</option>
      <option value="percentile">{ui("百分位数")}</option>
    </select>
    {limit.type !== "auto" && <input className="input" aria-label={title} inputMode="decimal"
      value={limit.value} onChange={(e) => onChange({ ...limit, value: e.target.value })} placeholder={limit.type === "number" ? ui("数值") : "0–100"} />}
  </div>;
}

function CondFormatEditor({ ctx, initial, done }: { ctx: Ctx; initial: CondFormat; done: () => void }) {
  const [range, setRange] = useState(initial.range);
  const [visible, setVisible] = useState(!initial.id);
  const [kindId, setKindId] = useState(kindOf(initial.rule).id);
  const [a, setA] = useState(String(initial.rule.a ?? ""));
  const [b, setB] = useState(String(initial.rule.b ?? ""));
  const [n, setN] = useState(String(initial.rule.n ?? 10));
  const [percent, setPercent] = useState(!!initial.rule.percent);
  const [style, setStyle] = useState<Partial<Style>>(initial.style ?? {});
  const [colors, setColors] = useState<string[]>(initial.rule.colors ?? ["#f8696b", "#ffeb84", "#63be7b"]);
  const [barColor, setBarColor] = useState(initial.rule.color ?? "#3370ff");
  const [formula, setFormula] = useState(initial.rule.formula ?? "=");
  const ir = initial.rule;
  const [iconSet, setIconSet] = useState<string>(ir.set ?? "arrows3");
  const [thresholds, setThresholds] = useState(() => conditionLimits(iconSet, ir.thresholds));
  const [iconRev, setIconRev] = useState<boolean>(!!ir.reverse);
  const [iconOnly, setIconOnly] = useState<boolean>(!!ir.iconOnly);
  const [barFill, setBarFill] = useState<string>(ir.fill ?? "gradient");
  const [negColor, setNegColor] = useState<string>(ir.negColor ?? "#f54a45");
  const [barOnly, setBarOnly] = useState<boolean>(!!ir.barOnly);
  const [min, setMin] = useState({ type: ir.minType ?? "auto", value: String(ir.minValue ?? "") });
  const [mid, setMid] = useState({ type: ir.midType ?? "auto", value: String(ir.midValue ?? "") });
  const [max, setMax] = useState({ type: ir.maxType ?? "auto", value: String(ir.maxValue ?? "") });
  const [picker, setPicker] = useState<{ el: HTMLElement; key: "fc" | "bg" | number | "bar" } | null>(null);
  const k = CF_KINDS.find((x) => x.id === kindId)!;
  const save = () => {
    let areas: string;
    try {
      areas = ruleRanges(ctx, range, visible).join(",");
      if (!areas) return toast(ui("所选范围没有可见行"), "info");
    } catch {
      return toast(ui("请输入正确的范围，多个区域可用逗号分隔"), "error");
    }
    const rule: CondRule = { ...k.rule };
    if (k.needs === "a" || k.needs === "ab") {
      if (!a.trim() || (k.needs === "ab" && !b.trim())) return toast(ui("请填写条件值"), "error");
      rule.a = rule.kind === "text" || !Number.isFinite(Number(a)) ? a : Number(a);
    }
    if (k.needs === "ab") rule.b = isNaN(Number(b)) || b === "" ? b : Number(b);
    if (k.needs === "n") {
      if (!Number.isSafeInteger(Number(n)) || Number(n) < 1 || (percent && Number(n) > 100)) return toast(percent ? ui("请输入 1 到 100 的百分比") : ui("请输入正整数"), "error");
      rule.n = Number(n);
      rule.percent = percent;
    }
    if (rule.kind === "formula") {
      if (formula.replace(/^=/, "").trim() === "") return toast(ui("请输入公式"), "error");
      rule.formula = formula.startsWith("=") ? formula : `=${formula}`;
    }
    if (rule.kind === "iconSet") {
      if (!thresholds.every(validLimit)) return toast(ui("请填写图标分界值，百分比和百分位数须为 0 到 100"), "error");
      if (thresholds.some((t, i) => i && thresholds[i - 1].type === t.type && Number(t.value) < Number(thresholds[i - 1].value))) return toast(ui("图标分界值应从小到大排列"), "error");
      rule.thresholds = thresholds.map(({ type, value }) => ({ type, value: Number(value) }));
      Object.assign(rule, { set: iconSet, reverse: iconRev, iconOnly });
    }
    if (rule.kind === "dataBar") Object.assign(rule, { fill: barFill, negColor, barOnly });
    if (rule.kind === "colorScale" || rule.kind === "dataBar") {
      const three = rule.kind === "colorScale" && colors.length === 3;
      const limits = three ? [min, mid, max] : [min, max];
      if (!limits.every(validLimit)) return toast(ui("请填写数值，百分比和百分位数须为 0 到 100"), "error");
      for (const [i, item] of limits.entries()) {
        if (item.type !== "auto" && limits.slice(i + 1).some((next) => item.type === next.type && Number(item.value) > Number(next.value))) return toast(ui("请按从小到大的顺序填写数值"), "error");
      }
      rule.minType = min.type;
      rule.maxType = max.type;
      if (min.type !== "auto") rule.minValue = Number(min.value);
      if (max.type !== "auto") rule.maxValue = Number(max.value);
      if (three && mid.type !== "auto") {
        rule.midType = mid.type;
        rule.midValue = Number(mid.value);
      }
    }
    if (rule.kind === "colorScale") rule.colors = colors;
    if (rule.kind === "dataBar") rule.color = barColor;
    if (cmd.dispatch(ctx, [{ type: "condFormat", sheet: ctx.sheet.id, action: "upsert", format: { id: initial.id || uid("f"), range: areas, rule, style } }])) done();
  };
  return (
    <div className="panel-section">
      <button className="link-btn back-link" onClick={done}>
        <I.chevronLeft size={12} /> {ui("返回规则列表")}
      </button>
      <div className="field-label">{ui("应用范围")}</div>
      <RangeInput value={range} onChange={setRange} ctx={ctx} multiple />
      <VisibleRows ctx={ctx} value={visible} change={setVisible} />
      <div className="field-label">{ui("条件")}</div>
      <select className="select" aria-label={ui("条件")} value={kindId} onChange={(e) => setKindId(e.target.value)}>
        {CF_KINDS.map((x) => (
          <option key={x.id} value={x.id}>
            {x.label}
          </option>
        ))}
      </select>
      {(k.needs === "a" || k.needs === "ab") && <input className="input" placeholder={ui("值")} value={a} onChange={(e) => setA(e.target.value)} />}
      {k.needs === "ab" && <input className="input" placeholder={ui("和")} value={b} onChange={(e) => setB(e.target.value)} />}
      {k.needs === "n" && (
        <div className="row-gap">
          <input className="input" style={{ width: 80 }} value={n} onChange={(e) => setN(e.target.value.replace(/\D/g, ""))} />
          <label className="check-row">
            <input type="checkbox" checked={percent} onChange={() => setPercent(!percent)} />
            <span>{ui("按百分比")}</span>
          </label>
        </div>
      )}
      {k.rule.kind === "formula" && (
        <>
          <input className="input mono" style={{ marginTop: 8 }} value={formula} onChange={(e) => setFormula(e.target.value)} placeholder="=AND($B2>70,$D2>80)" />
          <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>
            {ui("公式按应用范围左上角单元格来写，结果为 TRUE 的单元格套用格式。用 $ 固定行或列。")}
          </div>
        </>
      )}
      {k.rule.kind === "iconSet" && (
        <>
          <div className="field-label">{ui("图标样式")}</div>
          <div className="icon-sets">
            {Object.keys(ICON_SETS).map((key) => (
              <button key={key} className={`icon-set${iconSet === key ? " on" : ""}`} aria-label={iconNames[key]} aria-pressed={iconSet === key} onClick={() => {
                setIconSet(key);
                if (thresholds.length !== conditionLimits(key).length) setThresholds(conditionLimits(key));
              }}>
                <IconPreview name={key} />
              </button>
            ))}
          </div>
          <details className="cf-thresholds">
            <summary>{ui("设置图标分界值")}</summary>
            {thresholds.map((t, i) => <LimitInput key={i} title={ui("分界 {0}", i + 1)} limit={t} auto={false}
              onChange={(value) => setThresholds((prev) => prev.map((item, j) => j === i ? value : item))} />)}
          </details>
          <label className="check-row">
            <input type="checkbox" checked={iconRev} onChange={() => setIconRev(!iconRev)} />
            <span>{ui("反转图标次序")}</span>
          </label>
          <label className="check-row">
            <input type="checkbox" checked={iconOnly} onChange={() => setIconOnly(!iconOnly)} />
            <span>{ui("仅显示图标")}</span>
          </label>
        </>
      )}
      {k.rule.kind === "dataBar" && (
        <>
          <div className="field-label">{ui("填充方式")}</div>
          <div className="seg small">
            <button className={barFill === "solid" ? "on" : ""} onClick={() => setBarFill("solid")}>
              {ui("纯色")}
            </button>
            <button className={barFill !== "solid" ? "on" : ""} onClick={() => setBarFill("gradient")}>
              {ui("渐变")}
            </button>
          </div>
          <div className="row-gap">
            <span style={{ fontSize: 13 }}>{ui("负值颜色")}</span>
            <input type="color" value={negColor} onChange={(e) => setNegColor(e.target.value)} />
          </div>
          <label className="check-row">
            <input type="checkbox" checked={barOnly} onChange={() => setBarOnly(!barOnly)} />
            <span>{ui("仅显示数据条")}</span>
          </label>
        </>
      )}
      {(k.rule.kind === "colorScale" || k.rule.kind === "dataBar") && (
        <>
          <div className="field-label">{ui("数值范围")}</div>
          <LimitInput title={ui("最小值")} limit={min} onChange={setMin} />
          {k.rule.kind === "colorScale" && colors.length === 3 && <LimitInput title={ui("中间值")} limit={mid} onChange={setMid} />}
          <LimitInput title={ui("最大值")} limit={max} onChange={setMax} />
        </>
      )}
      {k.rule.kind === "colorScale" ? (
        <>
          <div className="field-label">{colors.length === 3 ? ui("颜色（最小值 → 中间值 → 最大值）") : ui("颜色（最小值 → 最大值）")}</div>
          <div className="row-gap">
            {colors.map((c, i) => (
              <button key={i} className="swatch big" style={{ background: c }} onClick={(e) => setPicker({ el: e.currentTarget, key: i })} />
            ))}
          </div>
          <div className="scale-presets">
            {[
              ["#f8696b", "#ffeb84", "#63be7b"],
              ["#63be7b", "#ffeb84", "#f8696b"],
              ["#ffffff", "#5b8cff"],
              ["#ffffff", "#f76964"],
              ["#ffffff", "#62d256"],
            ].map((cs, i) => (
              <button key={i} className="cf-sample" style={{ background: `linear-gradient(90deg, ${cs.join(",")})` }} onClick={() => setColors(cs)} />
            ))}
          </div>
        </>
      ) : k.rule.kind === "dataBar" ? (
        <>
          <div className="field-label">{ui("数据条颜色")}</div>
          <button className="swatch big" style={{ background: barColor }} onClick={(e) => setPicker({ el: e.currentTarget, key: "bar" })} />
        </>
      ) : k.rule.kind === "iconSet" ? null : (
        <>
          <div className="field-label">{ui("格式")}</div>
          <div className="cf-presets">
            {CF_PRESET_STYLES.map((ps: { label: string; style: Partial<Style> }) => (
              <button key={ps.label} className={`cf-preset${JSON.stringify(ps.style) === JSON.stringify(style) ? " on" : ""}`} onClick={() => setStyle(ps.style)} title={ui(ps.label)}>
                <StyleSample style={ps.style} />
              </button>
            ))}
          </div>
          <div className="row-gap">
            <button className={`tb-btn${style.b ? " active" : ""}`} onClick={() => setStyle({ ...style, b: !style.b })}>
              <I.bold />
            </button>
            <button className={`tb-btn${style.i ? " active" : ""}`} onClick={() => setStyle({ ...style, i: !style.i })}>
              <I.italic />
            </button>
            <button className={`tb-btn${style.s ? " active" : ""}`} onClick={() => setStyle({ ...style, s: !style.s })}>
              <I.strike />
            </button>
            <button className="tb-btn" onClick={(e) => setPicker({ el: e.currentTarget, key: "fc" })}>
              <span className="color-btn">
                <I.textColor />
                <i style={{ background: style.fc ?? "#1f2329" }} />
              </span>
            </button>
            <button className="tb-btn" onClick={(e) => setPicker({ el: e.currentTarget, key: "bg" })}>
              <span className="color-btn">
                <I.fill />
                <i style={{ background: style.bg ?? "#fff" }} />
              </span>
            </button>
            <StyleSample style={style} />
          </div>
        </>
      )}
      <div className="panel-foot">
        <button className="btn" onClick={done}>
          {ui("取消")}
        </button>
        <button className="btn primary" onClick={save}>
          {initial.id ? ui("保存") : ui("添加")}
        </button>
      </div>
      {picker && (
        <Popover anchor={picker.el} onClose={() => setPicker(null)}>
          <ColorPicker
            resetLabel={ui("无")}
            onReset={() => {
              if (picker.key === "fc" || picker.key === "bg") setStyle({ ...style, [picker.key]: undefined });
              setPicker(null);
            }}
            onPick={(c) => {
              if (picker.key === "fc" || picker.key === "bg") setStyle({ ...style, [picker.key]: c });
              else if (picker.key === "bar") setBarColor(c);
              else setColors(colors.map((x, i) => (i === picker.key ? c : x)));
              setPicker(null);
            }}
          />
        </Popover>
      )}
    </div>
  );
}

// ------------------------------------------------------------ 下拉列表

/** 引用数据作为选项来源：读出范围里不重复的值 */
export function optionsFromSource(ctl: WorkbookController, sheet: Sheet, source: string, prev: ListOption[] = []): ListOption[] {
  const resolved = validationSource(ctl.doc, sheet, source);
  if (!resolved) return [];
  const { target, bounds } = resolved;
  return listOptions(listSourceValues(target, ctl.valuesOf(target.id), bounds), null, prev, OPTION_COLORS);
}

function ValidationPanel({ ctx, close }: { ctx: Ctx; close: () => void }) {
  // 框选选项来源时活动单元格会移动，不能把起始规则替换成来源格子的规则。
  const [initial] = useState(() => ctx.sheet.validations);
  const [existing] = useState<Validation | null>(() => validationAt(ctx.sheet, ctx.sel.active.c, ctx.sel.active.r));
  const er: any = existing?.rule ?? {};
  const [range, setRange] = useState(() => cmd.selectedAreas(ctx));
  const [visible, setVisible] = useState(true);
  const [includeHeader, setIncludeHeader] = useState(() => !!existing && cmd.parseR(existing.range).r0 === 0);
  const wholeColumn = useMemo(() => {
    try {
      return validationAreas(ctx.sheet, range, true).some((b) => b.r0 === 0 && b.r1 > 0 && b.r1 === ctx.sheet.rows - 1);
    } catch { return false; }
  }, [range, ctx.sheet.rows]);
  const [allLike, setAllLike] = useState(false);
  const matches = useMemo(() => allLike && existing ? identicalLists(ctx.sheet, existing) : undefined, [allLike, existing, ctx.sheet.validations]);
  const [kind, setKind] = useState<string>(er.kind === "list" ? (er.multiple ? "multi" : "single") : er.kind ?? "single");
  const [source, setSource] = useState<"custom" | "range">(er.source ? "range" : "custom");
  const [sourceRange, setSourceRange] = useState<string>(er.source ?? "");
  const [options, setOptions] = useState<ListOption[]>(
    er.kind === "list"
      ? er.options
      : [
          { value: ui("选项{0}", 1), color: OPTION_COLORS[0] },
          { value: ui("选项{0}", 2), color: OPTION_COLORS[1] },
        ],
  );
  const [useColor, setUseColor] = useState(!er.noColor);
  const [showArrow, setShowArrow] = useState(!er.hideArrow);
  const [op, setOp] = useState<string>(er.op ?? (kind === "number" || kind === "date" ? "valid" : "between"));
  const [va, setVa] = useState<string>(er.a !== undefined ? String(er.kind === "date" ? serialText(er.a) : er.a) : "");
  const [vb, setVb] = useState<string>(er.b !== undefined ? String(er.kind === "date" ? serialText(er.b) : er.b) : "");
  const [decimals, setDecimals] = useState<boolean>(!er.integer);
  const [picker, setPicker] = useState<boolean>(er.picker !== false);
  const [strict, setStrict] = useState<boolean>(!existing || !!er.strict);
  const [help, setHelp] = useState<string>(er.help ?? "");
  const [listDraft, resetList] = useState(0);
  const isList = kind === "single" || kind === "multi";
  const ops = kind === "date" ? DATE_OPS : VALID_OPS;

  const canReuse = isList && (
    (!ctx.ctl.readOnly && !ctx.ctl.isPublic && getVisitor()?.kind === "user") ||
    (cmd.canCopy(ctx.ctl) && ctx.ctl.doc.sheets.some((s) => !s.hidden && s.validations.some((v) => v.rule.kind === "list")))
  );
  const reuse = (rule: ListRule) => {
    setKind(rule.multiple ? "multi" : "single");
    setOptions(rule.options);
    setSource(rule.source ? "range" : "custom");
    setSourceRange(rule.source ?? "");
    setUseColor(!rule.noColor);
    setShowArrow(!rule.hideArrow);
    setStrict(!!rule.strict);
    setHelp(rule.help ?? "");
    resetList((v) => v + 1);
  };

  const save = async (remove: boolean) => {
    if (initial !== ctx.sheet.validations && JSON.stringify(initial) !== JSON.stringify(ctx.sheet.validations)) {
      return toast(ui("数据验证已变化，请重新打开面板核对"), "info");
    }
    let ranges: string[];
    try {
      ranges = matches ? matches.map((v) => v.range) : cmd.visibleRanges(
        validationAreas(ctx.sheet, range, includeHeader), visible ? ctx.layout.filterHidden : new Set(),
      );
    } catch {
      return toast(ui("请输入正确的范围，多个区域可用逗号分隔"), "error");
    }
    if (!ranges.length) return toast(ui("所选范围没有可应用的单元格"), "info");
    const change: Op = { type: "validation", sheet: ctx.sheet.id, ranges };
    if (matches) {
      change.action = "update";
      change.ids = matches.map((v) => v.id);
    } else if (existing && ranges.length === 1 && ranges[0] === existing.range) change.id = existing.id;
    let rule: any;
    if (remove) rule = null;
    else if (kind === "checkbox") rule = { kind: "checkbox", strict, ...(er.valueType === "boolean" && { valueType: "boolean" }) };
    else if (isList) {
      const resolved = source === "range" ? validationSource(ctx.ctl.doc, ctx.sheet, sourceRange) : null;
      if (source === "range" && !resolved) return toast(ui("请输入正确的引用范围"), "error");
      if (resolved?.target.id === ctx.sheet.id && ranges.some((r) => intersects(resolved.bounds, cmd.parseR(r)))) return toast(ui("下拉列表选项引用的数据范围和应用范围不能交叉"), "error");
      if (resolved && !ctx.ctl.sourceReady(resolved.target, resolved.bounds)) return toast(ui("引用数据尚未就绪，请检查引用状态"), "info");
      const opts = resolved
        ? optionsFromSource(ctx.ctl, ctx.sheet, resolved.source, options)
        : options.filter((o) => o.value.trim()).map((o) => ({ ...o, value: o.value.trim() }));
      if (!opts.length) return toast(ui("至少需要一个选项"), "error");
      if (new Set(opts.map((o) => o.value)).size !== opts.length) return toast(ui("选项内容不能重复"), "error");
      if (opts.some((o) => o.value.includes(","))) return toast(ui("选项内容不能包含英文逗号"), "error");
      rule = { kind: "list", options: opts, multiple: kind === "multi", strict, noColor: !useColor, hideArrow: !showArrow, ...(resolved ? { source: resolved.source } : {}) };
    } else {
      const num = (x: string) => (kind === "date" ? Math.floor(Number(parseInput(x).value)) : Number(x));
      const needB = op.includes("etween");
      const valid = (v: string) => !!v.trim() && Number.isFinite(num(v));
      if (op !== "valid" && (!valid(va) || (needB && !valid(vb)))) return toast(ui("请填写正确的条件值"), "error");
      rule = { kind, op, ...(op !== "valid" ? { a: num(va), b: needB ? num(vb) : undefined } : {}), strict, ...(kind === "number" ? { integer: !decimals } : {}), ...(kind === "date" ? { picker } : {}) };
    }
    if (rule && help.trim()) rule.help = help.trim();
    change.rule = rule;
    const edits = [change];
    const cells = !remove && kind === "single" ? firstSelections(ctx.sheet, ctx.layout.values, ranges, matches) : {};
    const count = Object.keys(cells).length;
    if (count || (matches && matches.length > 1)) {
      const ok = await confirmDialog({
        title: count ? ui("改为单选列表？") : remove ? ui("移除相同的下拉列表？") : ui("同步修改下拉列表？"),
        message: <div>
          {matches && <div>{ui("本次操作会影响本工作表中 {0} 个范围，包含隐藏行。", matches.length)}</div>}
          {count > 0 && <div>{ui("{0} 个单元格已选中多项。改为单选后，每格只保留第一项。", count)}</div>}
          {remove && <div>{ui("单元格里的内容会保留。")}</div>}
        </div>,
        okText: count ? ui("保留第一项") : remove ? ui("确认移除") : ui("确认修改"),
      });
      if (!ok) return;
      if (ctx.ctl.displaySheet(ctx.sheet.id) !== ctx.sheet) return toast(ui("表格已变化，请重新核对"), "info");
      if (count) edits.push({ type: "setCells", sheet: ctx.sheet.id, cells });
    }
    const label = remove ? er.kind === "list" ? ui("移除列表") : ui("删除数据验证") : ui("设置数据验证");
    if (cmd.dispatch(ctx, edits, { requireUnchanged: true, label })) {
      toast(remove ? ui("已移除规则，单元格内容已保留") : ui("已设置数据验证"));
      close();
    }
  };

  return (
    <div className="panel-section validation-panel">
      <div className="field-label">{ui("应用范围")}</div>
      {matches ? <div className="muted">{ui("本表中 {0} 个相同设置的范围（含隐藏行）", matches.length)}</div> : <>
        <RangeInput value={range} onChange={setRange} ctx={ctx} multiple />
        {wholeColumn && <label className="check-row">
          <input type="checkbox" checked={includeHeader} onChange={(e) => setIncludeHeader(e.target.checked)} />{ui("整列应用时包含首行")}
        </label>}
        <VisibleRows ctx={ctx} value={visible} change={setVisible} />
      </>}
      <div className="field-label">{ui("验证条件")}</div>
      <select className="select" aria-label={ui("验证条件")} value={kind} onChange={(e) => {
        const next = e.target.value;
        setKind(next);
        if (["number", "date"].includes(next)) setOp("valid");
        if (next === "textLength") setOp("between");
        if (next === "checkbox") setStrict(false);
        else if (isList !== ["single", "multi"].includes(next)) setStrict(!isList);
      }}>
        <option value="single">{ui("单选")}</option>
        <option value="multi">{ui("多选")}</option>
        <option value="number">{ui("数字")}</option>
        <option value="date">{ui("日期")}</option>
        <option value="textLength">{ui("文本长度")}</option>
        <option value="checkbox">{ui("复选框")}</option>
      </select>
      {isList && (
        <>
          <div className="field-label list-tools">{ui("选项来源")}
            {canReuse && <button className="link-btn" onClick={() => showDialog((dismiss) =>
              <ListPicker ctx={ctx} close={dismiss} apply={reuse} />)}>{ui("复用已有列表")}</button>}
          </div>
          <div className="seg small">
            <button className={source === "custom" ? "on" : ""} onClick={() => setSource("custom")}>
              {ui("自定义")}
            </button>
            <button className={source === "range" ? "on" : ""} onClick={() => setSource("range")}>
              {ui("引用数据")}
            </button>
          </div>
          {source === "range" ? (
            <div className="range-input">
              <input className="input" aria-label={ui("选项引用范围")} placeholder={ui("区域名称或 Sheet2!A1:A10")} value={sourceRange} onChange={(e) => setSourceRange(e.target.value)} />
              <button className="icon-btn" data-tip={ui("框选选项来源")} aria-label={ui("框选选项来源")} onClick={() => showDialog((dismiss) =>
                <OptionSource ctx={ctx} close={dismiss} source={sourceRange} apply={setSourceRange} />)}>
                <I.gridlines size={14} />
              </button>
              <button className="link-btn" onClick={() => setSourceRange(`${quoteSheetName(ctx.sheet.name)}!${selRange(ctx)}`)}>{ui("当前选区")}</button>
            </div>
          ) : <ListOptions key={listDraft} options={options} change={setOptions} useColor={useColor} />}
          <label className="check-row">
            <input type="checkbox" checked={useColor} onChange={() => setUseColor(!useColor)} />
            <span>{ui("选项颜色")}</span>
          </label>
          <label className="check-row">
            <input type="checkbox" checked={showArrow} onChange={() => setShowArrow(!showArrow)} />
            <span>{ui("显示下拉箭头")}</span>
          </label>
        </>
      )}
      {(kind === "number" || kind === "date" || kind === "textLength") && (
        <>
          <div className="field-label">{ui("条件")}</div>
          <select className="select" value={op} onChange={(e) => setOp(e.target.value)}>
            {kind !== "textLength" && <option value="valid">{kind === "date" ? ui("是有效日期") : ui("是有效数字")}</option>}
            {ops.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
          {op !== "valid" && (
            <div className="row-gap">
              <input className="input" placeholder={kind === "date" ? "2026/1/1" : ui("值")} value={va} onChange={(e) => setVa(e.target.value)} />
              {op.includes("etween") && (
                <>
                  <span className="muted">{ui("至")}</span>
                  <input className="input" placeholder={kind === "date" ? "2026/12/31" : ui("值")} value={vb} onChange={(e) => setVb(e.target.value)} />
                </>
              )}
            </div>
          )}
          {kind === "number" && (
            <label className="check-row">
              <input type="checkbox" checked={decimals} onChange={() => setDecimals(!decimals)} />
              <span>{ui("允许输入小数")}</span>
            </label>
          )}
          {kind === "date" && (
            <label className="check-row">
              <input type="checkbox" checked={picker} onChange={() => setPicker(!picker)} />
              <span>{ui("显示日期选择按钮")}</span>
            </label>
          )}
        </>
      )}
      {kind === "checkbox" && <div className="muted">{ui("输入 1 勾选，输入 0 取消。按空格可批量切换选区中的可见复选框。用 SUM 统计勾选数。")}</div>}
      <details className="validation-more">
          <summary>{ui("输入警告与帮助")}<span>{strict ? ui("拒绝输入") : ui("允许并警告")}</span></summary>
          <div className="seg small">
            <button className={!strict ? "on" : ""} onClick={() => setStrict(false)}>
              {ui("允许输入并显示警告")}
            </button>
            <button className={strict ? "on" : ""} onClick={() => setStrict(true)}>
              {ui("拒绝输入")}
            </button>
          </div>
          <input className="input" placeholder={ui("输入提示（选中单元格时显示，可选）")} value={help} onChange={(e) => setHelp(e.target.value)} />
      </details>
      {er.kind === "list" && <label className="check-row">
        <input type="checkbox" checked={allLike} onChange={(e) => setAllLike(e.target.checked)} />
        {ui("将修改应用于所有同样设置的下拉列表")}
      </label>}
      <div className="panel-foot">
        {existing && (
          <button className="btn danger-text" onClick={() => void save(true)}>
            {er.kind === "list" ? ui("移除列表") : ui("删除")}
          </button>
        )}
        <span className="tb-flex" />
        <button className="btn primary" onClick={() => void save(false)}>
          {ui("确定")}
        </button>
      </div>
    </div>
  );
}

const VALID_OPS: [string, string][] = [
  ["between", ui("介于")],
  ["notBetween", ui("不介于")],
  ["eq", ui("等于")],
  ["neq", ui("不等于")],
  ["gt", ui("大于")],
  ["gte", ui("大于或等于")],
  ["lt", ui("小于")],
  ["lte", ui("小于或等于")],
];

const DATE_OPS: [string, string][] = VALID_OPS.map(([op, label]) => {
  switch (op) {
    case "lt": return [op, ui("早于")];
    case "lte": return [op, ui("早于或等于")];
    case "gt": return [op, ui("晚于")];
    case "gte": return [op, ui("晚于或等于")];
    default: return [op, label];
  }
});

function serialText(v: unknown) {
  return typeof v === "number" ? (formatCell(v, "yyyy/m/d") as { text: string }).text : String(v ?? "");
}

export function describeRule(rule: any): string {
  if (rule.kind === "checkbox") return ui("复选框，输入 1 或 0");
  if (rule.kind === "list") return ui("只能选择：{0}{1}", rule.options.map((o: any) => o.value).slice(0, 6).join(listSeparator), rule.options.length > 6 ? "…" : "");
  const date = rule.kind === "date";
  if (rule.op === "valid") return date ? ui("是有效日期") : ui("是有效数字");
  const label = (date ? DATE_OPS : VALID_OPS).find(([v]) => v === rule.op)?.[1] ?? "";
  const what = rule.kind === "number" ? ui("数字") : date ? ui("日期") : ui("文本长度");
  const val = (x: unknown) => date ? serialText(x) : String(x);
  return rule.op === "between" || rule.op === "notBetween"
    ? ui("{0}{1}{2}和{3}", what, label, val(rule.a), val(rule.b))
    : ui("{0}{1}{2}", what, label, val(rule.a));
}

// ------------------------------------------------------------ 高级排序

function defaultRegion(ctx: Ctx): Rect {
  let b = cmd.clampToSheet(ctx.sheet, cmd.primary(ctx.sel));
  if (b.c0 === b.c1 && b.r0 === b.r1) {
    const filter = ctx.layout.filterBounds;
    if (filter && intersects(filter, b)) return filter;
    b = cmd.currentRegion(ctx.layout, b.c0, b.r0);
  }
  if (b.r1 >= ctx.sheet.rows - 1) b = { ...b, r1: Math.max(b.r0, cmd.lastRowOf(ctx.layout.values)) };
  return b;
}

function SortPanel({ ctx, close }: { ctx: Ctx; close: () => void }) {
  const selected = useMemo(() => defaultRegion(ctx), []);
  const region = useMemo(() => {
    // 已设置筛选时，范围边界比相邻的非空格更可靠。旁边的统计公式和备注不应被一起移动。
    const filter = ctx.layout.filterBounds;
    if (filter && selected.c0 >= filter.c0 && selected.c1 <= filter.c1 &&
        selected.r0 >= filter.r0 && selected.r1 <= filter.r1) return filter;
    const b = cmd.currentRegion(ctx.layout, ctx.sel.active.c, ctx.sel.active.r);
    return { c0: Math.min(selected.c0, b.c0), c1: Math.max(selected.c1, b.c1), r0: Math.min(selected.r0, b.r0), r1: Math.max(selected.r1, b.r1) };
  }, []);
  const multi = cmd.fmt(selected) !== cmd.fmt(region);
  const [scope, setScope] = useState<"expand" | "keep">("expand");
  const [range, setRangeText] = useState(cmd.fmt(region));
  const [header, setHeader] = useState(() => cmd.guessHeader(ctx, region));
  const [visibleOnly, setVisibleOnly] = useState(false);
  const [keys, setKeys] = useState<cmd.SortKey[]>([{ col: Math.max(region.c0, Math.min(region.c1, ctx.sel.active.c)), asc: true }]);
  const area = parseSelectionAddress(range, ctx.sheet);
  const b = area ?? region;
  const setRange = (text: string) => {
    setRangeText(text);
    const next = parseSelectionAddress(text, ctx.sheet);
    if (!next) return;
    setKeys((prev) => {
      const valid = prev.filter((k) => k.col >= next.c0 && k.col <= next.c1);
      return valid.length ? valid : [{ col: next.c0, asc: prev[0]?.asc ?? true }];
    });
  };
  const hasHidden = useMemo(() => {
    for (let r = b.r0 + Number(header); r <= Math.min(b.r1, ctx.sheet.rows - 1); r++) {
      if (!ctx.layout.rows.visible(r)) return true;
    }
    return false;
  }, [ctx.layout.rows, b.r0, b.r1, header]);
  return (
    <div className="panel-section">
      {multi && (
        <>
          <div className="field-label">{ui("排序区域")}</div>
          <label className="check-row">
            <input type="radio" name="scope" checked={scope === "expand"} onChange={() => { setScope("expand"); setRange(cmd.fmt(region)); setHeader(cmd.guessHeader(ctx, region)); }} />
            <span>{ui("拓展排序范围（连同相邻数据一起排序）")}</span>
          </label>
          <label className="check-row">
            <input type="radio" name="scope" checked={scope === "keep"} onChange={() => { setScope("keep"); setRange(cmd.fmt(selected)); setHeader(cmd.guessHeader(ctx, selected)); }} />
            <span>{ui("保持所选排序范围")}</span>
          </label>
        </>
      )}
      <div className="field-label">{ui("排序范围")}</div>
      <RangeInput value={range} onChange={setRange} ctx={ctx} />
      <label className="check-row">
        <input type="checkbox" checked={header} onChange={() => setHeader(!header)} />
        <span>{ui("数据包含标题行")}</span>
      </label>
      {hasHidden && <label className="check-row">
        <input type="checkbox" checked={visibleOnly} onChange={(e) => setVisibleOnly(e.target.checked)} />
        <span>{ui("仅排序可见行，保留隐藏行位置")}</span>
      </label>}
      <SortKeys ctx={ctx} bounds={b} header={header} keys={keys} setKeys={setKeys} />
      <div className="panel-foot">
        <button className="btn" onClick={close}>
          {ui("取消")}
        </button>
        <button
          className="btn primary"
          onClick={async () => {
            if (!area || area.c1 >= ctx.sheet.cols || area.r1 >= ctx.sheet.rows) return toast(ui("请选择当前工作表内的有效范围"), "error");
            if (area.r1 - area.r0 < (header ? 2 : 1)) return toast(ui("请至少选择两行待排序数据"), "info");
            const sortKeys = keys.map((key) => key.order
              ? { ...key, order: key.order.map((v) => v.trim()).filter(Boolean) } : key);
            if (!await cmd.sortData(ctx, area, sortKeys, header, hasHidden && visibleOnly)) return;
            toast(ui("已排序"));
            close();
          }}
        >
          {ui("排序")}
        </button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------ 删除重复项

function DedupePanel({ ctx, close, setDuplicates }: { ctx: Ctx; close: () => void; setDuplicates: Props["setDuplicates"] }) {
  const { sheet, layout, ctl } = ctx;
  const region = useMemo(() => defaultRegion(ctx), []);
  const [range, setRange] = useState(cmd.fmt(region));
  const [includeFirst, setIncludeFirst] = useState(() => !cmd.guessHeader(ctx, region));
  const [includeHidden, setIncludeHidden] = useState(false);
  const [omitted, setOmitted] = useState(() => new Set<number>());
  const [query, setQuery] = useState("");
  const bounds = useMemo(() => parseSelectionAddress(range, sheet), [range, sheet]);
  const columns = useMemo(() => bounds ? Array.from({ length: bounds.c1 - bounds.c0 + 1 }, (_, i) => i + bounds.c0) : [], [bounds]);
  const selected = useMemo(() => columns.filter((c) => !omitted.has(c)), [columns, omitted]);
  const title = (c: number) => {
    const value = bounds && !includeFirst && layout.text(refName(c, bounds.r0));
    return ui("{0} 列{1}", indexToCol(c), (value ? "（" + value + "）" : ""));
  };
  const visible = query ? columns.filter((c) => title(c).toLowerCase().includes(query.trim().toLowerCase())) : columns;
  const picked = visible.filter((c) => !omitted.has(c)).length;
  const update = (cols: number[], checked: boolean) => {
    const next = new Set(omitted);
    for (const col of cols) checked ? next.delete(col) : next.add(col);
    setOmitted(next);
  };
  const result = useMemo<{
    error: string; rows?: number[]; duplicates?: number[]; excluded?: number; bounds?: Rect; preview?: DuplicatePreview;
  }>(() => {
    if (!bounds || bounds.c1 >= sheet.cols || bounds.r1 >= sheet.rows) return { error: ui("请选择当前工作表内的有效范围") };
    if (!selected.length) return { error: ui("请至少勾选一列") };
    const b = { ...bounds, r0: bounds.r0 + (includeFirst ? 0 : 1) };
    if (b.r0 > b.r1) return { error: ui("范围内没有可比较的数据") };
    const spills = ctl.spillsFor(layout.values);
    if (spills) for (const [ref, end] of spills) {
      if (intersects(cmd.parseR(ref + ":" + end), b)) return { error: ui("范围内包含数组结果，请先粘贴为值，或重新选择范围") };
    }
    try {
      const plan = duplicateRows(sheet, layout.values, b, selected, (r: number) => includeHidden || layout.rows.visible(r));
      if (!plan.rows.length) return { error: plan.excluded ? ui("没有可见记录，可勾选隐藏行与被筛选行") : ui("范围内没有数据") };
      const marked = new Set<number>();
      for (const row of plan.duplicates) for (let i = 0; i < plan.stride; i++) marked.add(row + i);
      return { ...plan, bounds: b, preview: { rows: marked, bounds: b }, error: marked.size > MAX_DUPLICATE_ROWS ? ui("每次最多删除 10,000 行，请缩小检测范围") : "" };
    } catch (e) {
      return { error: e instanceof Error ? sheetError(e.message) : ui("请检查所选范围") };
    }
  }, [bounds, selected, sheet, ctl, layout, includeFirst, includeHidden]);
  useEffect(() => {
    setDuplicates(result.preview ?? null);
    return () => setDuplicates(null);
  }, [result, setDuplicates]);
  const count = result.duplicates?.length ?? 0;
  const jump = () => {
    if (!result.duplicates?.length || !result.bounds) return;
    const r = result.duplicates.find((i) => i > ctx.sel.active.r && layout.rows.visible(i)) ?? result.duplicates.find((i) => layout.rows.visible(i));
    if (r !== undefined) ctx.setSel(cmd.single(selected[0], r));
    else toast(ui("重复项都在隐藏行中"), "info");
  };
  const remove = () => {
    if (!result.bounds || !result.rows || !count || result.error) return;
    const op = { type: "dedupe", range: cmd.fmt(result.bounds), sheet: sheet.id, rows: result.rows, duplicates: result.duplicates };
    if (!cmd.dispatch(ctx, [op], { label: ui("删除重复项"), requireUnchanged: true })) return;
    toast(ui("已删除 {0} 条重复记录，保留 {1} 条记录", count, result.rows.length - count));
    close();
  };
  return (
    <div className="panel-section dedupe-panel">
      <div className="field-label">{ui("检测范围")}</div>
      <RangeInput value={range} onChange={setRange} ctx={ctx} />
      <div className="dedupe-status" aria-live="polite">
        {result.error ? <span className="dedupe-error">{result.error}</span> : <>
          {count ? <div><span className="dedupe-swatch" />{ui("发现")} <strong>{count}</strong> {ui("条重复记录")}
            <button className="link-btn" onClick={jump}>{ui("定位重复项")}</button></div> : <div>{ui("未发现重复项")}</div>}
          <span>{ui("每组保留第一条，共保留 {0} 条", (result.rows?.length ?? 0) - count)}{result.excluded ? " · " + ui("跳过 {0} 行", result.excluded) : ""}</span>
        </>}
      </div>
      <div className="field-label">{ui("重复项设置")}</div>
      <label className="check-row">
        <input type="checkbox" checked={includeFirst} onChange={() => setIncludeFirst(!includeFirst)} />{ui("首行参与去重")}
      </label>
      <label className="check-row">
        <input type="checkbox" checked={includeHidden} onChange={() => setIncludeHidden(!includeHidden)} />{ui("隐藏行与被筛选行参与去重")}
      </label>
      <div className="field-label">{ui("勾选对象列（{0}/{1}）", selected.length, columns.length)}</div>
      {columns.length > 8 && <input className="input" type="search" placeholder={ui("搜索列名")} value={query} onChange={(e) => setQuery(e.target.value)} />}
      <label className="check-row dedupe-all">
        <input type="checkbox" ref={(el) => { if (el) el.indeterminate = picked > 0 && picked < visible.length; }}
          disabled={!visible.length} checked={!!picked && picked === visible.length} onChange={(e) => update(visible, e.target.checked)} />
        {query ? ui("全选搜索结果") : ui("全选")}
      </label>
      <div className="dedupe-columns">
        {visible.map((c) => (
          <label key={c} className="check-row" title={title(c)}>
            <input type="checkbox" checked={!omitted.has(c)} onChange={(e) => update([c], e.target.checked)} />
            <span>{title(c)}</span>
          </label>
        ))}
        {!visible.length && <p className="muted">{ui("没有匹配的列")}</p>}
      </div>
      <div className="panel-foot">
        <button className="btn" onClick={close}>{ui("取消")}</button>
        <button className="btn primary" disabled={!count || !!result.error} onClick={remove}>{ui("删除")}</button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------ 分列

function SplitPanel({ ctx, close }: { ctx: Ctx; close: () => void }) {
  const { sheet, layout, ctl } = ctx;
  const [range, setRange] = useState(() => {
    const b = cmd.clampToSheet(sheet, cmd.primary(ctx.sel));
    return cmd.fmt({ ...b, c1: b.c0 });
  });
  const [sep, setSep] = useState("auto");
  const [custom, setCustom] = useState("");
  const [collapse, setCollapse] = useState(false);
  const [types, setTypes] = useState<Record<number, SplitType>>({});
  const area = useMemo(() => parseSelectionAddress(range, sheet), [sheet, range]);
  const valid = area && area.c1 < sheet.cols && area.r1 < sheet.rows;
  const detected = useMemo(() => valid ? guessSeparator(layout.values, area, layout.filterHidden) : "", [area, layout, valid]);
  const separator = sep === "auto" ? detected : sep === "custom" ? custom : sep;
  const plan = useMemo(() => valid && separator
    ? planSplit(sheet, layout.values, area, layout.filterHidden, separator, collapse, types, ctl.spillsFor(layout.values))
    : null, [sheet, layout, ctl, area, separator, collapse, types, valid]);
  const error = !valid ? ui("请选择当前工作表内的有效范围") : area.c0 !== area.c1 ? ui("请选择单列数据")
    : !separator ? sep === "auto" ? ui("未识别到分隔符，请手动选择") : ui("请输入分隔符") : plan?.error;
  const affected = plan && area && plan.width ? { ...area, c1: area.c0 + plan.width - 1 } : null;
  const warning = [
    plan?.overwrites && ui("将覆盖右侧 {0} 个已有内容的单元格", plan.overwrites),
    plan?.formulas && ui("{0} 个公式将被分列后的值替换", plan.formulas),
  ].filter(Boolean).join(listSeparator);
  const submit = async () => {
    if (!plan || !affected || error) return;
    if (warning) {
      if (!await confirmDialog({ title: ui("确认分列"), message: ui("{0}。确定继续吗？", warning), okText: ui("继续分列") })) return;
      const current = ctl.sheet(sheet.id);
      if (current?.cells !== sheet.cells || current.styles !== sheet.styles || current.filter !== sheet.filter || current.merges !== sheet.merges) {
        return toast(ui("数据已变化，请检查最新预览后重新分列"), "info");
      }
    }
    if (!cmd.dispatch(ctx, [{ type: "setCells", sheet: sheet.id, cells: plan.cells, styles: plan.styles }], { label: ui("分列"), requireUnchanged: true })) return;
    ctx.setSel({ ranges: [affected], active: { c: affected.c0, r: affected.r0 } });
    toast(ui("已将 {0} 行数据拆分为 {1} 列", plan.rows, plan.width));
    close();
  };
  return (
    <div className="panel-section split-panel">
      <div className="field-label">{ui("分列范围")}</div>
      <RangeInput value={range} onChange={setRange} ctx={ctx} />
      <div className="field-label">{ui("分隔符")}</div>
      <div className="sep-grid">
        {([["auto", ui("自动识别")], ...SEPARATORS, ["custom", ui("自定义")]] as const).map(([value, label]) => (
          <label key={value} className="check-row">
            <input type="radio" name="sep" checked={sep === value} onChange={() => { setSep(value); setTypes({}); }} />
            {value.length === 1 && value.trim() ? `${label} (${value})` : label}
          </label>
        ))}
      </div>
      {sep === "custom" && <input className="input" aria-label={ui("自定义分隔符")} value={custom} placeholder={ui("输入分隔符")} onChange={(e) => setCustom(e.target.value)} />}
      <label className="check-row split-collapse">
        <input type="checkbox" checked={collapse} onChange={(e) => setCollapse(e.target.checked)} />
        {ui("连续分隔符视为单个处理")}
      </label>
      <div className="field-label split-head">{ui("效果预览")}
        {sep === "auto" && detected && <span>{ui("已识别：{0}", SEPARATORS.find(([v]) => v === detected)?.[1] ?? detected)}</span>}
      </div>
      {!!plan?.fields && <>
        <div className="split-preview">
          <table>
            <thead>
              <tr><th>{ui("行号")}</th>{Array.from({ length: plan.fields }, (_, i) => (
                <th key={i} className={types[i] === "skip" ? "omitted" : ""}>
                  <select aria-label={ui("第 {0} 列格式", i + 1)} value={types[i] ?? "auto"} onChange={(e) => setTypes({ ...types, [i]: e.target.value as SplitType })}>
                    {Object.entries(SPLIT_TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                  </select>
                </th>
              ))}</tr>
            </thead>
            <tbody>{plan.preview.map(({ row, fields }) => (
              <tr key={row}><th>{row + 1}</th>{fields.map((v, i) => (
                <td key={i} title={v} className={types[i] === "skip" ? "omitted" : ""}>{v}</td>
              ))}</tr>
            ))}</tbody>
          </table>
        </div>
      </>}
      <div className="panel-foot">
        <div className="split-note" role="status">
          {!!plan?.fields && <div>{ui("{0} 行 · 导入 {1} 列", plan.rows, plan.width)}{plan.rows > plan.preview.length ? " " + ui("· 仅预览前 12 行") : ""}</div>}
          {error ? <span className="split-warning">{error}</span> : warning ? <span className="split-warning">{warning}</span> : ui("跳过已筛除的行及不含分隔符的内容")}
        </div>
        <button className="btn" onClick={close}>{ui("取消")}</button>
        <button className="btn primary" disabled={!!error || !affected} onClick={submit}>{ui("分列")}</button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------ 保护范围

type ProtectionItem = Protection & { id?: string; range?: string };
type ProtectionDraft = { sheetId: string; whole: boolean; original?: ProtectionItem; range: string; note: string; editors: string[]; editorAccounts: Visitor[] };

function ProtectPanel({ ctx, ctl, scope, onSelectCell, showProtection, setShowProtection }: Props & { scope?: "range" | "sheet" }) {
  const { sheet } = ctx;
  const viewer = getVisitor();
  const mayEdit = (p?: Protection) => !ctl.readOnly && canEditProtection(ctl.doc, viewer, p);
  const [allSheets, setAllSheets] = useState(false);
  const [pick, setPick] = useState("");
  const protections = ctl.doc.sheets.flatMap((s) => [
    ...(s.protectSheet ? [{ target: s, p: s.protectSheet as ProtectionItem }] : []),
    ...s.protected.map((p) => ({ target: s, p: p as ProtectionItem })),
  ]);
  const items = protections.filter(({ target }) => allSheets || target.id === sheet.id);
  const form = (s: Sheet, whole: boolean, original?: ProtectionItem): ProtectionDraft => ({
    sheetId: s.id, whole, original, note: original?.note ?? "", editors: original?.editors ?? [],
    range: original?.range ?? cmd.selectedAreas(ctx), editorAccounts: original?.editorAccounts ?? [],
  });
  const [draft, setDraft] = useState<ProtectionDraft | null>(() => {
    if (scope === "sheet" && mayEdit(sheet.protectSheet)) return form(sheet, true, sheet.protectSheet);
    if ((scope === "range" || !items.length) && mayEdit(sheet.protectSheet)) return form(sheet, false);
    return null;
  });
  const edit = (next: ProtectionDraft | null) => {
    setPick("");
    setDraft(next);
  };
  const remove = async (target: Sheet, p: ProtectionItem) => {
    const where = ui("「{0}」", target.name) + " " + (p.range ?? ui("整张工作表"));
    if (!(await confirmDialog({ title: ui("取消保护"), message: ui("确认取消{0}的这项保护？", where), okText: ui("取消保护"), danger: true }))) return;
    const fresh = ctl.sheet(target.id);
    const actual = p.id ? fresh?.protected.find((item) => item.id === p.id) : fresh?.protectSheet;
    if (!fresh || JSON.stringify(actual) !== JSON.stringify(p)) return toast(ui("保护设置已更改，请重新查看"), "error");
    const op = p.id ? { action: "remove", id: p.id } : { action: "sheet", off: true };
    if (cmd.dispatch(ctx, [{ type: "protect", sheet: target.id, ...op }], { label: ui("取消保护"), requireUnchanged: true })) {
      edit(null);
      toast(ui("已取消保护"));
    }
  };

  const target = draft && ctl.sheet(draft.sheetId);
  if (draft && target) {
    const { original, whole, editors, editorAccounts } = draft;
    const name = pick.trim().replace(/^@/, "").trim();
    const pending = !!name && !editors.includes(name);
    const candidates = accountsNamed(ctl, name, original?.editorAccounts);
    const ambiguous = pending && candidates.length > 1;
    // 在用户选定时就固定身份。保存前对方下线、改名或同名账号上线，都不能改变已选账号。
    const withPick = (account = candidates[0]) => pending ? {
      editors: [...editors, name], editorAccounts: account ? [...editorAccounts, account] : editorAccounts,
    } : { editors, editorAccounts };
    const add = (v?: Visitor) => {
      if (pending && (!ambiguous || v)) edit({ ...draft, ...withPick(v) });
    };
    const apply = () => {
      if (ambiguous) return;
      const actual = whole ? target.protectSheet : target.protected.find((v) => v.id === original?.id);
      if (JSON.stringify(original) !== JSON.stringify(actual)) {
        toast(ui("保护设置已更改，请重新查看"), "error");
        edit(null);
        return;
      }
      const data = { ...withPick(), note: draft.note.trim() };
      const base = { type: "protect", sheet: target.id };
      const ranges = draft.range.split(/[,，]/).map((r) => parseSelectionAddress(r, target));
      if (!whole && (!ranges.every((b) => b !== null) || (original && ranges.length > 1))) {
        return toast(original ? ui("编辑已有保护时请输入一个有效范围") : ui("请输入正确的保护范围"), "error");
      }
      const refs = [...new Set(ranges.map((b) => b && cmd.fmt(b)))];
      const ops = whole ? [{ ...base, action: "sheet", ...data }]
        : original ? [{ ...base, action: "update", id: original.id, patch: { ...data, range: refs[0] } }]
        : refs.map((range) => ({ ...base, id: uid("p"), action: "add", range, ...data }));
      if (cmd.dispatch(ctx, ops, { label: ui("保护设置"), requireUnchanged: true })) {
        edit(null);
        toast(original ? ui("已更新保护设置") : whole ? ui("已保护工作表") : ui("已设置保护范围"));
      }
    };
    return (
      <div className="panel-section protection-panel">
        <button className="link-btn back-link" onClick={() => edit(null)}><I.back size={14} /> {ui("查看保护设置")}</button>
        <div className="protection-title"><I.protect size={16} />{original ? ui("编辑保护设置") : whole ? ui("保护工作表") : ui("设置保护范围")}</div>
        <div className="muted">{target.name}{whole && " " + ui("· 整张工作表")}</div>
        {!whole && <>
          <div className="field-label">{ui("保护范围")}</div>
          {target.id === sheet.id
            ? <RangeInput ctx={ctx} multiple={!original} value={draft.range} onChange={(range) => setDraft({ ...draft, range })} />
            : <input className="input" aria-label={ui("应用范围")} value={draft.range} onChange={(e) => setDraft({ ...draft, range: e.target.value.toUpperCase() })} />}
        </>}
        <div className="field-label">{ui("说明")}</div>
        <input className="input" placeholder={ui("说明（可选）")} value={draft.note} onChange={(e) => setDraft({ ...draft, note: e.target.value })} />
        <div className="field-label">{ui("可编辑的协作者")}</div>
        <div className="remind-users">
          {editors.map((u) => {
            const account = editorAccounts.find((x) => x.label === u);
            return <span key={u} className="chip" data-tip={account ? accountLabel(account) : ui("按显示名称匹配")}>{u}
              <button className="chip-x" aria-label={ui("移除 {0}", u)} onClick={() => setDraft({
                ...draft, editors: editors.filter((x) => x !== u), editorAccounts: editorAccounts.filter((x) => x.label !== u),
              })}><I.close size={11} /></button>
            </span>;
          })}
        </div>
        <div className="row-gap">
          <input className="input" list="protect-people" aria-label={ui("添加协作者")} placeholder={ui("输入协作者姓名")} value={pick}
            onChange={(e) => setPick(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) add(); }} />
          <datalist id="protect-people">
            {peopleOf(ctl).filter((p) => !editors.includes(p.name)).map((p) => <option key={p.name} value={p.name}>{p.hint}</option>)}
          </datalist>
          <button className="btn" disabled={!pending || ambiguous} onClick={() => add()}>{ui("添加")}</button>
        </div>
        {ambiguous && <div className="protection-accounts">
          <span className="muted">{ui("有多位同名协作者，请选择账号")}</span>
          {candidates.map((v) => <button key={v.kind + "/" + v.id} onClick={() => add(v)}>{v.label} · {accountLabel(v)}</button>)}
        </div>}
        <p className="muted">{ui("创建者、设置人和指定协作者可以编辑。其他人只能查看。PAC 的 Agent 工具仍可写入。")}</p>
        {withPick().editors.some((n) => !withPick().editorAccounts.some((v) => v.label === n)) && <p className="protection-warning">{ui("未识别账号的姓名会按显示名称匹配，同名协作者也可以编辑。")}</p>}
        <div className="panel-foot">
          <button className="btn" onClick={() => edit(null)}>{ui("取消")}</button>
          <button className="btn primary" disabled={ambiguous || !mayEdit(target.protectSheet) || !mayEdit(original)} onClick={apply}>{original ? ui("保存修改") : whole ? ui("保护工作表") : ui("设置保护范围")}</button>
        </div>
        {original && mayEdit(original) && <button className="link-btn protection-remove" onClick={() => remove(target, original)}>{ui("取消保护")}</button>}
      </div>
    );
  }
  return (
    <div className="panel-section protection-panel">
      <label className="check-row"><input type="checkbox" checked={showProtection} onChange={(e) => setShowProtection(e.target.checked)} />{ui("显示受保护的范围")}</label>
      {mayEdit(sheet.protectSheet) && <div className="row-gap protection-new">
        <button className="btn primary" onClick={() => edit(form(sheet, false))}><I.plus size={14} />{ui("设置保护范围")}</button>
        <button className="btn" onClick={() => edit(form(sheet, true, sheet.protectSheet))}>{sheet.protectSheet ? ui("编辑工作表保护") : ui("保护工作表")}</button>
      </div>}
      <div className="seg">
        <button className={!allSheets ? "on" : ""} onClick={() => setAllSheets(false)}>{ui("当前工作表")}</button>
        <button className={allSheets ? "on" : ""} onClick={() => setAllSheets(true)}>{ui("全部工作表")}</button>
      </div>
      <div className="cf-list">
        {!items.length && <div className="empty-hint">{ui("还没有保护设置")}</div>}
        {items.map(({ target, p }) => {
          const editable = mayEdit(target.protectSheet) && mayEdit(p);
          const label = target.name + " · " + (p.range ?? ui("整张工作表"));
          return <div key={target.id + "/" + (p.id ?? "sheet")} className="cf-item protection-row">
            <button className="cf-edit" disabled={target.hidden} data-tip={target.hidden ? ui("工作表已隐藏") : ui("定位到 {0}", label)}
              onClick={() => {
                const { c0, r0 } = cmd.parseR(p.range ?? "A1");
                onSelectCell(target.id, c0, r0);
              }}>
              <I.lock size={15} />
              <span className="cf-info">
                <span>{label}</span>
                {p.note && <span className="protection-note">{p.note}</span>}
                <span className="muted">{ui("由{0}设置", p.owner || ui("原协作者"))}{editable ? "" : " " + ui("· 仅可查看")}</span>
                {!!p.editors?.length && <span className="muted">{ui("可编辑 · {0}", p.editors.join(listSeparator))}</span>}
              </span>
            </button>
            {editable && <>
              <button className="icon-btn mini" aria-label={ui("编辑 {0}", label)} data-tip={ui("编辑")} onClick={() => edit(form(target, !p.range, p))}><I.edit size={14} /></button>
              <button className="icon-btn mini" aria-label={ui("取消保护 {0}", label)} data-tip={ui("取消保护")} onClick={() => remove(target, p)}><I.trash size={14} /></button>
            </>}
          </div>;
        })}
      </div>
    </div>
  );
}

// ------------------------------------------------------------ 自定义数字格式

function NumberFormatPanel({ ctx, close }: { ctx: Ctx; close: () => void }) {
  const ref = refName(ctx.sel.active.c, ctx.sel.active.r);
  const [nf, setNf] = useState(ctx.sheet.styles[ref]?.nf ?? "#,##0.00");
  const v = ctx.layout.values[ref];
  const sample = typeof v === "number" ? v : 1234.5678;
  let preview = "";
  try {
    preview = (formatCell(sample, nf) as { text: string }).text;
  } catch {
    preview = ui("格式不正确");
  }
  return (
    <div className="panel-section">
      <div className="field-label">{ui("格式代码")}</div>
      <input className="input mono" value={nf} onChange={(e) => setNf(e.target.value)} />
      <div className="nf-preview">
        {ui("预览：")}<b>{preview}</b>
      </div>
      <div className="field-label">{ui("常用格式")}</div>
      <div className="nf-presets">
        {(NUMBER_FORMATS as { id: string; label: string; nf: string; example: string }[])
          .filter((f) => f.nf !== "General")
          .concat([
            { id: "x1", label: ui("千分位整数"), nf: "#,##0", example: "1,235" },
            { id: "x2", label: ui("负数红色"), nf: "#,##0.00;[Red]-#,##0.00", example: "-1,234.57" },
            { id: "x3", label: ui("万元"), nf: '0.00,,"万"', example: "" },
            { id: "x4", label: ui("星期"), nf: "dddd", example: "星期六" },
            { id: "x5", label: ui("年月"), nf: "yyyy年m月", example: "2026年11月" },
          ])
          .map((f) => (
            <button key={f.id} className={`nf-preset${nf === f.nf ? " on" : ""}`} onClick={() => setNf(f.nf)}>
              <span>{ui(f.label)}</span>
              <code>{f.nf}</code>
            </button>
          ))}
      </div>
      <div className="panel-foot">
        <button className="btn" onClick={close}>
          {ui("取消")}
        </button>
        <button
          className="btn primary"
          onClick={() => {
            cmd.setStyle(ctx, { nf });
            close();
          }}
        >
          {ui("应用")}
        </button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------ 快捷键

function ShortcutsPanel() {
  return (
    <div className="panel-section shortcuts">
      {SHORTCUT_GROUPS.map(([title, items]) => (
        <div key={title}>
          <div className="field-label">{title}</div>
          {items.map(([action, label]) => (
            <div key={label} className="shortcut-row">
              <span>{label}</span>
              <kbd>{shortcutLabel(action)}</kbd>
            </div>
          ))}
        </div>
      ))}
      <div className="field-label">{ui("其他")}</div>
      {[
        [ui("单元格内换行"), isMac ? "⌥Enter" : "Alt+Enter"],
        [ui("向选区所有单元格填入"), isMac ? "⌘Enter" : "Ctrl+Enter"],
        [ui("拓展选区至数据区边缘"), isMac ? ui("⌘⇧方向键") : ui("Ctrl+Shift+方向键")],
        [ui("移到当前数据区边缘"), isMac ? ui("⌘方向键") : ui("Ctrl+方向键")],
        [ui("切换绝对/相对引用（编辑公式时）"), "F4"],
        [ui("创建行列分组 / 取消分组"), isMac ? "⌥⇧→ / ⌥⇧←" : "Alt+Shift+→ / ←"],
      ].map(([l, k]) => (
        <div key={l} className="shortcut-row">
          <span>{l}</span>
          <kbd>{k}</kbd>
        </div>
      ))}
    </div>
  );
}

function FunctionsPanel({ onInsert }: { onInsert?: (name: string) => void }) {
  const [q, setQ] = useState("");
  const [cat, setCat] = useState("");
  const cats = ["", ...Array.from(new Set(FUNCS.map((f) => f.category)))];
  const query = q.trim().toLocaleLowerCase(uiLocale);
  const list = FUNCS.filter((f) => (!cat || f.category === cat) &&
    (!query || f.name.toLowerCase().includes(query) || f.description.toLocaleLowerCase(uiLocale).includes(query)));
  return (
    <div className="panel-section">
      <div className="search-box">
        <I.search size={14} />
        <input autoFocus placeholder={ui("搜索 {0} 个函数", FUNCS.length)} value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <div className="fn-cats">
        {cats.map((c) => (
          <button key={c} className={`fn-cat${c === cat ? " on" : ""}`} onClick={() => setCat(c)}>
            {c ? ui(c) : ui("全部")}
          </button>
        ))}
      </div>
      <div className="fn-list">
        {list.slice(0, 600).map((f) => (
          <div key={f.name} className="fn-item" onClick={() => onInsert?.(f.name)} title={ui("点击插入到当前单元格")}>
            <div className="fn-head">
              <b>{f.name}</b>
              <span className="muted">{ui(f.category)}</span>
            </div>
            <code>{f.syntax}</code>
            <div className="muted">{f.description}</div>
          </div>
        ))}
        {list.length === 0 && <div className="empty-hint">{ui("没有找到函数")}</div>}
      </div>
    </div>
  );
}
