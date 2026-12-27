import { ui } from "./i18n";
import { externalLink, localDestination } from "../shared/links.js";
import { copyWorkbookLink, readCellLink } from "./workbookLinks";
// 弹出层：右键菜单、筛选菜单、下拉选项、浮动对象菜单、评论卡片、链接卡片。

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { formatRange, indexToCol, refName } from "../shared/formula.js";
import { pivotAt, pivotValueAt } from "../shared/pivot.js";
import { imageAt } from "./formulaFeedback";
import { cellImageRefs } from "./imagePlacement";
import { parseSelectionAddress, uid, validationAt } from "../shared/model.js";
import { optionValue } from "./listRules";
import * as cmd from "./commands";
import type { Ctx } from "./commands";
import { I } from "./icons";
import { PivotMenu } from "./PivotMenu";
import { pivotFieldAt } from "./pivotGrouping";
import type { PanelKind } from "./Panels";
import type { FilterView, Thread, Validation } from "./types";
import { Avatar, Menu, MenuItem, Popover, confirmDialog, promptDialog, relativeTime, toast } from "./ui";
import { readableOn } from "./theme";
import { CommentBody } from "./Mention";
import { CommentInput, emptyDraft } from "./CommentInput";
import { CommentImages, CommentReactions } from "./CommentMedia";
import { shortcutLabel } from "./shortcuts";

const mac = typeof navigator !== "undefined" && /Mac/.test(navigator.platform);
const K = (s: string) => (mac ? s.replace(/Ctrl\+/g, "⌘").replace(/Shift\+/g, "⇧").replace(/Alt\+/g, "⌥") : s);

// ------------------------------------------------------------ 右键菜单

export function CellContextMenu({
  type,
  x,
  y,
  ctx,
  onClose,
  copy,
  copyImage,
  copyLink,
  viewDetails,
  cellImage,
  paste,
  openPanel,
  insertChart,
  autofit,
  startEdit,
}: {
  type: "cell" | "row" | "col" | "corner";
  x: number;
  y: number;
  ctx: Ctx;
  onClose: () => void;
  copy: (cut: boolean) => void;
  copyImage: () => void;
  copyLink: () => void;
  viewDetails: () => void;
  cellImage: { toFloating: (all: boolean) => void; download: () => void; view: () => void; remove: () => void; copy: () => void };
  paste: (mode: "all" | "values" | "formats" | "formulas" | "validation", transpose?: boolean) => void;
  openPanel: (k: PanelKind) => void;
  insertChart: () => void;
  autofit: (axis: "row" | "col", indices: number[]) => void;
  startEdit: () => void;
}) {
  const p = cmd.primary(ctx.sel);
  const rows = Math.min(p.r1, ctx.sheet.rows - 1) - p.r0 + 1;
  const cols = Math.min(p.c1, ctx.sheet.cols - 1) - p.c0 + 1;
  const ref = refName(ctx.sel.active.c, ctx.sel.active.r);
  const selectedImages = cellImageRefs(ctx, false).length;
  const hasPicture = !!(ctx.sheet.styles[ref]?.img || imageAt(ctx.layout.values, ref)?.src);
  const onePicture = hasPicture && ctx.sel.ranges.length === 1 &&
    ((p.r0 === p.r1 && p.c0 === p.c1) || ctx.layout.mergeAt(p.c0, p.r0)?.c1 === p.c1 && ctx.layout.mergeAt(p.c0, p.r0)?.r1 === p.r1);
  const hasComment = !!ctx.sheet.comments[ref];
  const hasLink = !!ctx.sheet.styles[ref]?.link;
  const ask = async (title: string, label: string, def: number, run: (n: number) => void) => {
    const v = await promptDialog({ title, label, value: String(def), validate: (s) => (/^\d+$/.test(s) && Number(s) > 0 && Number(s) <= 1000 ? null : ui("请输入 1–1000 的整数")) });
    if (v) run(Number(v));
  };
  const sizeDialog = async (axis: "row" | "col") => {
    const cur = axis === "row" ? ctx.layout.rows.size(p.r0) : ctx.layout.cols.size(p.c0);
    const v = await promptDialog({ title: axis === "row" ? ui("设置行高") : ui("设置列宽"), label: axis === "row" ? ui("行高（像素）") : ui("列宽（像素）"), value: String(cur || (axis === "row" ? 24 : 100)), validate: (s) => (/^\d+$/.test(s) && Number(s) >= 4 && Number(s) <= 2000 ? null : ui("请输入 4–2000 的整数")) });
    if (v) cmd.resize(ctx, axis, Number(v));
  };
  const indices = (axis: "row" | "col") => ctx.layout.resizeIndices(ctx.sel.ranges, axis);

  const copyItems: MenuItem[] = [
    { label: ui("复制"), icon: <I.copy />, shortcut: K("Ctrl+C"), disabled: !cmd.canCopy(ctx.ctl), onClick: () => copy(false) },
    { label: ui("复制为图片"), icon: <I.image />, disabled: !cmd.canCreateImage(ctx.ctl), onClick: onePicture ? cellImage.copy : copyImage },
    { label: ui("复制选区链接"), icon: <I.link />, onClick: copyLink },
  ];
  const pivot = type === "cell" && !ctx.ctl.isPublic && pivotAt(ctx.sheet, ctx.sel.active.c, ctx.sel.active.r);
  const details: MenuItem[] = pivot && pivotValueAt(ctx.sheet, ctx.sel.active.c, ctx.sel.active.r)
    ? [{ label: ui("查看明细"), icon: <I.search />, onClick: viewDetails }] : [];
  const clip: MenuItem[] = [
    { label: ui("剪切"), icon: <I.cut />, shortcut: K("Ctrl+X"), disabled: !cmd.canCopy(ctx.ctl), onClick: () => copy(true) },
    ...copyItems,
    { label: ui("粘贴"), icon: <I.paste />, shortcut: K("Ctrl+V"), onClick: () => paste("all") },
    {
      label: ui("选择性粘贴"),
      submenu: [
        { label: ui("仅粘贴值"), shortcut: shortcutLabel("pasteValues"), onClick: () => paste("values") },
        { label: ui("仅粘贴格式"), shortcut: shortcutLabel("pasteFormats"), onClick: () => paste("formats") },
        { label: ui("仅粘贴公式"), onClick: () => paste("formulas") },
        { label: ui("仅粘贴数据验证"), onClick: () => paste("validation") },
        "-",
        { label: ui("将行与列转置"), onClick: () => paste("all", true) },
      ],
    },
  ];

  if (!ctx.ctl.readOnly && type === "cell") {
    const { c, r } = ctx.sel.active;
    const field = pivotFieldAt(ctx, c, r);
    if (field) return <PivotMenu ctx={ctx} header={field} anchor={new DOMRect(x, y, 1, 1)} onClose={onClose}
      extra={["-", ...copyItems, "-",
        { label: ui("字段配置"), onClick: () => openPanel({ kind: "pivot", id: field.pivot.id }) },
        { label: hasComment ? ui("查看评论") : ui("添加评论"), icon: <I.comment />, onClick: () => openPanel({ kind: "comments", cell: ref, compose: !hasComment, composeSheet: ctx.sheet.id }) },
      ]} />;
  }
  if (pivot && !ctx.ctl.readOnly) {
    clip.unshift(...details, { label: ui("字段配置"), onClick: () => openPanel({ kind: "pivot", id: pivot.id }) }, "-");
  }
  let items: MenuItem[];
  if (ctx.ctl.readOnly) {
    items = [...details, ...copyItems];
    if (hasPicture) {
      items.push({ label: ui("查看大图"), icon: <I.image />, onClick: cellImage.view });
      if (cmd.canExport(ctx.ctl)) items.push({ label: ui("下载图片"), icon: <I.download />, onClick: cellImage.download });
    }
    if (hasComment) items.push({ label: ui("查看评论"), icon: <I.comment />, onClick: () => openPanel({ kind: "comments", cell: ref }) });
  } else if (type === "row") {
    items = [
      ...clip,
      "-",
      { label: ui("向上插入 {0} 行", rows), icon: <I.insertRow />, onClick: () => cmd.insertRows(ctx, "above") },
      { label: ui("向下插入 {0} 行", rows), icon: <I.insertRow />, onClick: () => cmd.insertRows(ctx, "below") },
      { label: ui("插入多行…"), onClick: () => ask(ui("插入行"), ui("在上方插入行数"), rows, (n) => cmd.insertRows(ctx, "above", n)) },
      { label: ctx.sel.ranges.length > 1 ? ui("删除所选行") : ui("删除第 {0}{1} 行", p.r0 + 1, rows > 1 ? `–${p.r0 + rows}` : ""), icon: <I.deleteRow />, danger: true, onClick: () => cmd.deleteRows(ctx) },
      { label: ui("清除内容"), icon: <I.clear />, onClick: () => cmd.clear(ctx, "content") },
      "-",
      { label: ui("隐藏行"), icon: <I.hide />, shortcut: K("Ctrl+9"), onClick: () => cmd.hide(ctx, "row") },
      { label: ui("取消隐藏行"), disabled: ctx.sheet.hiddenRows.length === 0, onClick: () => cmd.hide(ctx, "row", true) },
      { label: ui("创建行分组"), shortcut: K("Alt+Shift+→"), onClick: () => cmd.group(ctx, "row") },
      { label: ui("取消行分组"), disabled: !(ctx.sheet.groups?.rows ?? []).length, onClick: () => cmd.ungroup(ctx, "row") },
      { label: ui("设置行高…"), icon: <I.resize />, onClick: () => sizeDialog("row") },
      { label: ui("自适应行高"), onClick: () => autofit("row", indices("row")) },
      "-",
      { label: ui("冻结至第 {0} 行", p.r1 + 1), icon: <I.freeze />, onClick: () => cmd.freeze(ctx, p.r1 + 1, ctx.sheet.frozen.cols) },
      ...(ctx.sheet.frozen.rows ? [{ label: ui("取消冻结行"), onClick: () => cmd.freeze(ctx, 0, ctx.sheet.frozen.cols) } as MenuItem] : []),
    ];
  } else if (type === "col") {
    items = [
      ...clip,
      "-",
      { label: ui("向左插入 {0} 列", cols), icon: <I.insertCol />, onClick: () => cmd.insertCols(ctx, "left") },
      { label: ui("向右插入 {0} 列", cols), icon: <I.insertCol />, onClick: () => cmd.insertCols(ctx, "right") },
      { label: ui("插入多列…"), onClick: () => ask(ui("插入列"), ui("在左侧插入列数"), cols, (n) => cmd.insertCols(ctx, "left", n)) },
      { label: ctx.sel.ranges.length > 1 ? ui("删除所选列") : ui("删除 {0}{1} 列", indexToCol(p.c0), cols > 1 ? `–${indexToCol(p.c0 + cols - 1)}` : ""), icon: <I.deleteCol />, danger: true, onClick: () => cmd.deleteCols(ctx) },
      { label: ui("清除内容"), icon: <I.clear />, onClick: () => cmd.clear(ctx, "content") },
      "-",
      { label: ui("升序排序"), icon: <I.sortAsc />, onClick: () => cmd.quickSort(ctx, true) },
      { label: ui("降序排序"), icon: <I.sortDesc />, onClick: () => cmd.quickSort(ctx, false) },
      { label: cmd.filterLabel(ctx), icon: <I.filter />, onClick: () => cmd.toggleFilter(ctx) },
      "-",
      { label: ui("隐藏列"), icon: <I.hide />, shortcut: K("Ctrl+0"), onClick: () => cmd.hide(ctx, "col") },
      { label: ui("取消隐藏列"), disabled: ctx.sheet.hiddenCols.length === 0, onClick: () => cmd.hide(ctx, "col", true) },
      { label: ui("创建列分组"), shortcut: K("Alt+Shift+→"), onClick: () => cmd.group(ctx, "col") },
      { label: ui("取消列分组"), disabled: !(ctx.sheet.groups?.cols ?? []).length, onClick: () => cmd.ungroup(ctx, "col") },
      { label: ui("设置列宽…"), icon: <I.resize />, onClick: () => sizeDialog("col") },
      { label: ui("自适应列宽"), onClick: () => autofit("col", indices("col")) },
      "-",
      { label: ui("冻结至 {0} 列", indexToCol(p.c1)), icon: <I.freeze />, onClick: () => cmd.freeze(ctx, ctx.sheet.frozen.rows, p.c1 + 1) },
      ...(ctx.sheet.frozen.cols ? [{ label: ui("取消冻结列"), onClick: () => cmd.freeze(ctx, ctx.sheet.frozen.rows, 0) } as MenuItem] : []),
    ];
  } else {
    items = [
      ...clip,
      "-",
      {
        label: ui("插入"),
        icon: <I.plus />,
        submenu: [
          { label: ui("上方插入 {0} 行", rows), onClick: () => cmd.insertRows(ctx, "above") },
          { label: ui("下方插入 {0} 行", rows), onClick: () => cmd.insertRows(ctx, "below") },
          { label: ui("左侧插入 {0} 列", cols), onClick: () => cmd.insertCols(ctx, "left") },
          { label: ui("右侧插入 {0} 列", cols), onClick: () => cmd.insertCols(ctx, "right") },
          "-",
          { label: ui("插入单元格，现有单元格右移"), onClick: () => cmd.dispatch(ctx, [{ type: "insertCells", sheet: ctx.sheet.id, range: cmd.fmt(p), shift: "right" }], { requireUnchanged: true }) },
          { label: ui("插入单元格，现有单元格下移"), onClick: () => cmd.dispatch(ctx, [{ type: "insertCells", sheet: ctx.sheet.id, range: cmd.fmt(p), shift: "down" }], { requireUnchanged: true }) },
        ],
      },
      {
        label: ui("删除"),
        icon: <I.trash />,
        submenu: [
          { label: ui("删除第 {0}{1} 行", p.r0 + 1, rows > 1 ? `–${p.r0 + rows}` : ""), onClick: () => cmd.deleteRows(ctx) },
          { label: ui("删除 {0}{1} 列", indexToCol(p.c0), cols > 1 ? `–${indexToCol(p.c0 + cols - 1)}` : ""), onClick: () => cmd.deleteCols(ctx) },
          "-",
          { label: ui("删除单元格，右侧单元格左移"), onClick: () => cmd.dispatch(ctx, [{ type: "deleteCells", sheet: ctx.sheet.id, range: cmd.fmt(p), shift: "left" }], { requireUnchanged: true }) },
          { label: ui("删除单元格，下方单元格上移"), onClick: () => cmd.dispatch(ctx, [{ type: "deleteCells", sheet: ctx.sheet.id, range: cmd.fmt(p), shift: "up" }], { requireUnchanged: true }) },
        ],
      },
      {
        label: ui("清除"),
        icon: <I.clear />,
        submenu: [
          { label: ui("清除内容"), shortcut: "Delete", onClick: () => cmd.clear(ctx, "content") },
          { label: ui("清除格式"), onClick: () => cmd.clear(ctx, "format") },
          { label: ui("清除全部"), onClick: () => cmd.clear(ctx, "all") },
          { label: ui("清除评论"), disabled: !hasComment, onClick: () => cmd.clear(ctx, "comments") },
        ],
      },
      "-",
      {
        label: ui("排序"),
        icon: <I.sort />,
        submenu: [
          { label: ui("升序"), onClick: () => cmd.quickSort(ctx, true) },
          { label: ui("降序"), onClick: () => cmd.quickSort(ctx, false) },
          { label: ui("自定义排序…"), onClick: () => openPanel({ kind: "sort" }) },
        ],
      },
      { label: cmd.filterLabel(ctx), icon: <I.filter />, onClick: () => cmd.toggleFilter(ctx) },
      "-",
      { label: hasComment ? ui("查看评论") : ui("添加评论"), icon: <I.comment />, shortcut: K("Ctrl+Alt+M"), onClick: () => openPanel({ kind: "comments", cell: ref, compose: !hasComment, composeSheet: ctx.sheet.id }) },
      { label: hasLink ? ui("编辑链接") : ui("插入链接"), icon: <I.link />, shortcut: K("Ctrl+K"), onClick: () => openPanel({ kind: "link" }) },
      { label: ui("下拉列表"), icon: <I.dropdown />, onClick: () => openPanel({ kind: "validation" }) },
      { label: ui("条件格式"), icon: <I.condFormat />, onClick: () => openPanel({ kind: "condFormat" }) },
      { label: ui("删除重复项"), icon: <I.dedupe />, onClick: () => openPanel({ kind: "dedupe" }) },
      { label: ui("分列…"), icon: <I.split />, onClick: () => openPanel({ kind: "split" }) },
      { label: ui("插入图表"), icon: <I.chart />, onClick: insertChart },
      "-",
      { label: cmd.isMerged(ctx) ? ui("取消合并") : ui("合并单元格"), icon: <I.merge />, onClick: () => cmd.merge(ctx, cmd.isMerged(ctx) ? "unmerge" : "all") },
      {
        label: ui("冻结"),
        icon: <I.freeze />,
        submenu: cmd.freezeOptions(ctx),
      },
      ...(typeof ctx.sheet.cells[ref] === "string" && cmd.isNumericText(String(ctx.sheet.cells[ref])) ? [{ label: ui("转换为数字"), icon: <I.decInc />, onClick: () => cmd.convertToNumber(ctx) } as MenuItem] : []),
      { label: ui("单元格历史记录"), icon: <I.history />, onClick: () => openPanel({ kind: "cellHistory", cell: ref }) },
      ...((ctx.sheet.sparklines ?? []).some((x) => x.cell === ref)
        ? [{ label: ui("迷你图"), icon: <I.line />, submenu: [{ label: ui("编辑迷你图"), onClick: () => openPanel({ kind: "sparkline" }) }, { label: ui("删除迷你图"), onClick: () => cmd.dispatch(ctx, [{ type: "sparkline", sheet: ctx.sheet.id, action: "remove", id: (ctx.sheet.sparklines ?? []).find((x) => x.cell === ref)!.id }]) }] } as MenuItem]
        : []),
      { label: ui("设置单元格数字格式…"), icon: <I.decInc />, onClick: () => openPanel({ kind: "numberFormat" }) },
      { label: ui("设置保护范围"), icon: <I.lock />, onClick: () => openPanel({ kind: "protect", scope: "range" }) },
      ...((ctx.sheet.protectSheet || ctx.sheet.protected.length) ? [{ label: ui("查看保护设置"), icon: <I.protect />, onClick: () => openPanel({ kind: "protect" }) }] : []),
      { label: ui("编辑单元格"), shortcut: "F2", onClick: startEdit },
    ];
  }
  if (!ctx.ctl.readOnly && (hasPicture || selectedImages)) {
    const actions: MenuItem[] = [];
    if (hasPicture) actions.push({ label: ui("查看大图"), icon: <I.eye />, onClick: cellImage.view });
    if (selectedImages) actions.push({ label: ui("转为浮动图片"), icon: <I.image />, submenu: [
      { label: ui("选中的图片"), onClick: () => cellImage.toFloating(false) },
      { label: ui("当前工作表中的全部图片"), onClick: () => cellImage.toFloating(true) },
    ] });
    if (hasPicture) actions.push({ label: ui("下载图片"), icon: <I.download />, disabled: !cmd.canExport(ctx.ctl), onClick: cellImage.download });
    if (ctx.sheet.styles[ref]?.img) actions.push({ label: ui("删除图片"), icon: <I.trash />, onClick: cellImage.remove });
    items.unshift(...actions, "-");
  }
  return (
    <Popover anchor={{ x, y }} onClose={onClose}>
      <Menu items={items} onClose={onClose} width={220} />
    </Popover>
  );
}

// ------------------------------------------------------------ 下拉选项

export function DropdownPicker({ anchor, c, r, ctx, onClose, onEditOptions, initialQuery = "" }: { anchor: DOMRect; c: number; r: number; ctx: Ctx; onClose: () => void; onEditOptions: () => void; initialQuery?: string }) {
  const val = validationAt(ctx.sheet, c, r) as Validation | null;
  const [q, setQ] = useState(initialQuery);
  const [cursor, setCursor] = useState(0);
  const [offset, setOffset] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();
  const rule = val?.rule.kind === "list" ? val.rule : null;
  const options = useMemo(() => {
    const search = q.trim().toLowerCase();
    if (!rule) return [];
    return search ? rule.options.filter((o) => o.value.toLowerCase().includes(search)) : rule.options;
  }, [rule, q]);
  const index = Math.min(cursor, Math.max(0, options.length - 1));
  const rowHeight = 32;
  const start = Math.max(0, Math.floor(offset / rowHeight) - 3);
  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    const top = index * rowHeight;
    if (top < el.scrollTop) el.scrollTop = top;
    else if (top + rowHeight > el.scrollTop + el.clientHeight) el.scrollTop = top + rowHeight - el.clientHeight;
    setOffset(el.scrollTop);
  }, [index, q]);
  if (!rule) return null;
  const ref = refName(c, r);
  const cur = String(ctx.layout.values[ref] ?? "");
  const selected = new Set(rule.multiple ? cur.split(",").map((s) => s.trim()).filter(Boolean) : cur ? [cur] : []);
  const set = (label: string | null) => {
    const value = optionValue(label, ctx.sheet.styles[ref]);
    return cmd.dispatch(ctx, [{ type: "setCells", sheet: ctx.sheet.id, cells: { [ref]: value } }]);
  };
  const choose = (value: string) => {
    if (rule.multiple) {
      const next = new Set(selected);
      if (next.has(value)) next.delete(value);
      else next.add(value);
      const labels = rule.options.filter((o) => next.has(o.value)).map((o) => o.value);
      set(labels.join(",") || null);
      input.current?.focus();
    } else if (set(selected.has(value) ? null : value)) onClose();
  };
  return (
    <Popover anchor={anchor} onClose={onClose}>
      <div className="dropdown-picker" style={{ width: Math.min(380, Math.max(228, anchor.width)) }}>
        <div className="search-box">
          <I.search size={14} />
          <input
            autoFocus
            ref={input}
            placeholder={ui("搜索选项")}
            aria-label={ui("搜索选项")}
            role="combobox"
            aria-expanded="true"
            aria-controls={listId}
            aria-activedescendant={options[index] && index >= start && index < start + 18 ? `${listId}-${index}` : undefined}
            value={q}
            onChange={(e) => { setQ(e.target.value); setCursor(0); }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || !options.length) return;
              if (e.key === "Enter") {
                e.preventDefault();
                choose(options[index].value);
              } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                setCursor((index + (e.key === "ArrowDown" ? 1 : -1) + options.length) % options.length);
              }
            }}
          />
          {q && <button className="icon-btn mini" aria-label={ui("清除搜索")} onClick={() => {
            setQ("");
            setCursor(0);
            input.current?.focus();
          }}><I.close size={13} /></button>}
        </div>
        <div className="dropdown-options" role="listbox" aria-label={ui("下拉选项")} aria-multiselectable={!!rule.multiple} id={listId} ref={list} onScroll={(e) => setOffset(e.currentTarget.scrollTop)}>
          <div style={{ height: options.length * rowHeight, paddingTop: start * rowHeight }}>
            {options.slice(start, start + 18).map((o, i) => (
              <div
                key={start + i}
                role="option"
                id={`${listId}-${start + i}`}
                aria-selected={selected.has(o.value)}
                aria-posinset={start + i + 1}
                aria-setsize={options.length}
                style={{ height: rowHeight }}
                className={`dropdown-option${selected.has(o.value) ? " on" : ""}${start + i === index ? " current" : ""}`}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => { setCursor(start + i); choose(o.value); }}
              >
                {rule.multiple && <input type="checkbox" tabIndex={-1} aria-hidden readOnly checked={selected.has(o.value)} />}
                <span className={rule.noColor ? "plain-option" : "chip"} title={o.value} style={rule.noColor ? undefined : { background: o.color || "#f0f1f2", color: readableOn(o.color) ?? "#1f2329" }}>
                  {o.value}
                </span>
                {!rule.multiple && selected.has(o.value) && <I.check size={14} color="var(--primary)" />}
              </div>
            ))}
          </div>
          {!options.length && <div className="empty-hint">{ui("没有匹配的选项")}</div>}
        </div>
        <div className="menu-sep" />
        <div className="dropdown-foot">
          <button className="link-btn" onClick={onEditOptions}>{ui("编辑选项")}</button>
          {selected.size > 0 && <button className="link-btn" onClick={() => { if (set(null)) onClose(); }}>{ui("清除")}</button>}
        </div>
      </div>
    </Popover>
  );
}

// ------------------------------------------------------------ 浮动对象菜单

type ObjectMenuProps = {
  x: number; y: number; type: "chart" | "image"; count?: number;
  onClose: () => void; onEdit: () => void; onDelete: () => void; onCopy?: () => void;
  onToCell?: () => void; onAllToCell?: () => void; onDownload?: () => void; onCopyImage?: () => void;
  onView?: () => void; onClipboard?: (cut: boolean) => void;
};

export function ObjectMenu({
  x, y, type, count = 1, onClose, onEdit, onDelete, onCopy, onToCell, onAllToCell, onDownload, onCopyImage, onView, onClipboard,
}: ObjectMenuProps) {
  const items: MenuItem[] = type === "chart" ? [
    { label: ui("编辑图表"), icon: <I.chart />, onClick: onEdit },
    { label: ui("复制为图片"), icon: <I.copy />, disabled: !onCopyImage, onClick: onCopyImage },
    { label: ui("下载为图片"), icon: <I.download />, disabled: !onDownload, onClick: onDownload },
  ] : [
    { label: ui("查看大图"), icon: <I.eye />, onClick: onView },
    { label: count > 1 ? ui("选中图片转为单元格图片") : ui("转为单元格图片"), icon: <I.image />, onClick: onToCell },
    { label: ui("该工作表全部图片转为单元格图片"), onClick: onAllToCell },
    "-",
    { label: ui("下载图片"), icon: <I.download />, disabled: !onDownload, onClick: onDownload },
    { label: ui("复制为图片"), icon: <I.image />, disabled: !onCopyImage, onClick: onCopyImage },
    { label: ui("剪切"), icon: <I.cut />, shortcut: K("Ctrl+X"), disabled: !onClipboard, onClick: () => onClipboard?.(true) },
    { label: ui("复制"), icon: <I.copy />, shortcut: K("Ctrl+C"), disabled: !onClipboard, onClick: () => onClipboard?.(false) },
  ];
  items.push(
    { label: ui("创建副本"), icon: <I.copy />, disabled: !onCopy, onClick: onCopy },
    "-",
    { label: ui("删除"), icon: <I.trash />, danger: true, shortcut: "Delete", onClick: onDelete },
  );
  return (
    <Popover anchor={{ x, y }} onClose={onClose}>
      <Menu onClose={onClose} width={type === "image" ? 272 : 160} items={items} />
    </Popover>
  );
}

// ------------------------------------------------------------ 评论卡片（悬停/选中有评论的单元格时）

export function CommentCard({ anchor, thread, cellRef, ctx, onClose, onOpenPanel, pinned, onEnter, onPin }: {
  anchor: DOMRect; thread: Thread; cellRef: string; ctx: Ctx; onClose: () => void; onOpenPanel: () => void;
  pinned: boolean; onEnter: () => void; onPin: () => void;
}) {
  const [reply, setReply] = useState(emptyDraft);
  const base = { sheet: ctx.sheet.id, cell: cellRef, threadId: thread.id };
  return (
    <Popover className="comment-popover" anchor={new DOMRect(anchor.right + 6, anchor.top, 0, 0)} placement="bottom-start" offset={0} onClose={onClose} closeOnOutside={pinned}>
      <div className="comment-card" onMouseEnter={onEnter} onMouseLeave={() => !pinned && onClose()}
        onPointerDownCapture={() => !pinned && onPin()}>
        <div className="comment-head">
          <span className="muted">
            {ctx.sheet.name} · {cellRef}
          </span>
          <span className="tb-flex" />
          <button className="icon-btn mini" aria-label={ui("解决")} disabled={ctx.ctl.readOnly} data-tip={ui("解决")} onClick={() => cmd.dispatch(ctx, [{ type: "comment", ...base, action: "resolve" }], { requireUnchanged: true })}>
            <I.check size={14} />
          </button>
          <button className="icon-btn mini" aria-label={ui("在评论面板中查看")} data-tip={ui("在评论面板中查看")} onClick={onOpenPanel}>
            <I.comment size={14} />
          </button>
        </div>
        {thread.items.map((it) => (
          <div key={it.id} className="comment-item">
            <Avatar name={it.author} size={24} />
            <div className="comment-content">
              <div className="comment-meta">
                <b title={it.author}>{it.author}</b>
                <span className="muted">{relativeTime(it.at)}{it.editedAt && " " + ui("· 已编辑")}</span>
                {pinned && <span className="comment-actions"><CommentReactions ctx={ctx} {...base} item={it} picker /></span>}
              </div>
              {it.text && <div className="comment-text"><CommentBody text={it.text} targets={it.targets} /></div>}
              {!!it.images?.length && <CommentImages ctl={ctx.ctl} images={it.images} />}
              <CommentReactions ctx={ctx} {...base} item={it} />
            </div>
          </div>
        ))}
        {pinned && !ctx.ctl.readOnly && (
          <div className="comment-reply">
            <CommentInput ctl={ctx.ctl} action="回复" placeholder={ui("回复，@ 提及他人")} draft={reply} change={setReply}
              send={(text, images, targets) => {
                if (cmd.dispatch(ctx, [{ type: "comment", ...base, action: "reply", itemId: uid("m"),
                  text, images, targets, at: new Date().toISOString() }])) setReply(emptyDraft);
              }} />
          </div>
        )}
      </div>
    </Popover>
  );
}

// ------------------------------------------------------------ 链接卡片

export function LinkCard({ url, rect, ctl, onEdit, onRemove, onOpen, formula, afterPaste }: { formula: boolean; afterPaste: boolean; url: string; rect: { x: number; y: number; w: number; h: number }; ctl: Ctx["ctl"]; onEdit: () => void; onRemove: () => void; onOpen: () => void }) {
  const card = useRef<HTMLDivElement>(null);
  const match = readCellLink(url);
  const ext = match ? null : externalLink(url);
  const local = match && (!match.target || match.target === ctl.id);
  const to = local && match.position.name ? localDestination(ctl.doc, url) : null;
  const where = (local && (to?.sheet ?? ctl.sheet(match.position.sheet ?? ""))) || null;
  const range = to?.range ?? match?.position.range;
  const invalid = !ext && (!match || local && (where?.hidden || ((!where && !!match.position.sheet) || (!to && match.position.name))));
  const title = invalid ? ui("链接已失效或位置不可用") : where
    ? (match?.position.name ? match.position.name + " · " : "") + where.name + (range ? "!" + range : "")
    : match ? ui("PAC 表格{0}", (range ? " · " + range : "")) : url;
  const copy = async () => {
    if (match) {
      const position = { ...match.position };
      if (to) {
        delete position.name;
        delete position.scope;
        position.sheet = to.sheet.id;
        const area = parseSelectionAddress(to.range, to.sheet);
        if (!area) return toast(ui("原目标已失效"), "error");
        position.range = formatRange(area);
      }
      if (local && ctl.versionId) position.version ??= ctl.versionId;
      return copyWorkbookLink(match.target ?? ctl.id, position, ui("定位"));
    }
    try { await navigator.clipboard.writeText(url); toast(ui("链接已复制")); }
    catch { toast(ui("未能访问剪贴板，请手动复制"), "info"); }
  };
  useLayoutEffect(() => {
    const el = card.current, parent = el?.offsetParent;
    if (!el || !parent) return;
    const place = () => {
      const w = parent.clientWidth, h = parent.clientHeight;
      el.style.visibility = rect.x >= w || rect.y >= h || rect.x + rect.w < 0 || rect.y + rect.h < 0 ? "hidden" : "visible";
      el.style.maxWidth = Math.max(0, Math.min(360, w - 10)) + "px";
      el.style.left = Math.max(5, Math.min(rect.x, w - el.offsetWidth - 5)) + "px";
      const below = rect.y + rect.h + (afterPaste ? 36 : 4);
      el.style.top = Math.max(4, below + el.offsetHeight > h - 4 ? rect.y - el.offsetHeight - 4 : below) + "px";
    };
    place();
    const watcher = new ResizeObserver(place);
    watcher.observe(parent);
    return () => watcher.disconnect();
  }, [rect.x, rect.y, rect.w, rect.h, title, afterPaste]);
  return (
    <div ref={card} className="link-card" onMouseDown={(e) => e.stopPropagation()}>
      <I.link size={14} />
      <a
        href={ext ?? undefined} role="link" tabIndex={0}
        target="_blank" rel="noreferrer noopener" title={title}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.stopPropagation(); onOpen(); }
        }}
        onClick={(e) => { e.preventDefault(); onOpen(); }}
      >
        {title.replace(/^https?:\/\//, "")}
      </a>
      <button className="icon-btn mini" disabled={!cmd.canCopy(ctl) || !!invalid || (!!match && ctl.isPublic)} aria-label={ui("复制链接")} data-tip={ui("复制链接")} onClick={copy}>
        <I.copy size={14} />
      </button>
      <button className="icon-btn mini" disabled={ctl.readOnly} aria-label={formula ? ui("编辑公式") : ui("编辑链接")}
        data-tip={formula ? ui("编辑公式") : ui("编辑链接")} onClick={onEdit}>
        {formula ? <I.fx size={14} /> : <I.brush size={14} />}
      </button>
      {!formula && <button className="icon-btn mini" disabled={ctl.readOnly} aria-label={ui("移除链接")} data-tip={ui("移除链接")} onClick={onRemove}>
        <I.close size={14} />
      </button>}
    </div>
  );
}

// ------------------------------------------------------------ 筛选视图条

type ViewBarProps = {
  view: FilterView;
  ctx: Ctx;
  updateDraft?: (patch: Partial<FilterView>) => void;
  onSave: (view: FilterView) => void;
  onClose: () => void;
};

export function FilterViewBar({ view, ctx, updateDraft, onSave, onClose }: ViewBarProps) {
  const [name, setName] = useState(view.name);
  const [range, setRange] = useState(view.range);
  useEffect(() => setName(view.name), [view.name]);
  useEffect(() => setRange(view.range), [view.range]);
  const change = (patch: Partial<FilterView>) => {
    if (updateDraft) updateDraft(patch);
    else cmd.dispatch(ctx, [{ type: "filterView", sheet: ctx.sheet.id, action: "update", view: { id: view.id, ...patch } }], { label: ui("调整筛选视图") });
  };
  const bounds = parseSelectionAddress(range, ctx.sheet);
  const valid = !!bounds && bounds.r1 < ctx.sheet.rows && bounds.c1 < ctx.sheet.cols;
  const setBounds = (input: string) => {
    const b = parseSelectionAddress(input, ctx.sheet);
    if (!b || b.r1 >= ctx.sheet.rows || b.c1 >= ctx.sheet.cols) {
      setRange(view.range);
      return toast(ui("请选择当前工作表内的有效范围"), "error");
    }
    const next = cmd.fmt(b);
    setRange(next);
    if (next !== view.range) {
      const criteria = Object.fromEntries(Object.entries(view.criteria).filter(([col]) => Number(col) >= b.c0 && Number(col) <= b.c1));
      change({ range: next, criteria });
    }
  };
  const share = () => copyWorkbookLink(ctx.ctl.id, {
    sheet: ctx.sheet.id, view: view.id, version: ctx.ctl.versionId,
  }, ui("筛选视图"));
  const remove = async () => {
    if (!await confirmDialog({ title: ui("删除筛选视图"), message: ui("确定删除「{0}」吗？工作表数据会保留，原视图链接将失效。", view.name), okText: ui("删除"), danger: true })) return;
    if (cmd.dispatch(ctx, [{ type: "filterView", sheet: ctx.sheet.id, action: "remove", id: view.id }], { label: ui("删除筛选视图"), requireUnchanged: true })) onClose();
  };
  const close = <button className="view-btn icon" onClick={onClose} aria-label={ui("关闭筛选视图")} data-tip={ui("关闭筛选视图")}><I.close size={15} /></button>;
  if (ctx.ctl.readOnly) return (
    <div className="view-bar">
      <I.filter size={14} />
      <span>{view.name} · {view.range}</span>
      <span className="tb-flex" />
      {close}
    </div>
  );
  return (
    <div className="view-bar named-view" onMouseDown={(e) => e.stopPropagation()}>
      <I.filter size={14} />
      <span className="view-label">{ui("筛选视图")}</span>
      <input className="view-name" aria-label={ui("筛选视图名称")} value={name} onChange={(e) => setName(e.target.value)}
        onBlur={() => {
          const next = name.trim() || view.name;
          setName(next);
          if (next !== view.name) change({ name: next });
        }}
        onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) e.currentTarget.blur(); }} />
      <span className="view-sep">{ui("范围")}</span>
      <input className="view-range" aria-label={ui("筛选视图范围")} aria-invalid={!valid} value={range}
        onChange={(e) => setRange(e.target.value.toUpperCase())}
        onBlur={() => setBounds(range)}
        onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) e.currentTarget.blur(); }} />
      <button className="view-btn icon" aria-label={ui("使用当前选区")} data-tip={ui("使用当前选区")} onClick={() => setBounds(cmd.fmt(cmd.primary(ctx.sel)))}><I.gridlines size={15} /></button>
      <span className="view-hint">{updateDraft ? ui("暂未保存，关闭或刷新后清除") : ui("仅你看到筛选结果，视图设置自动保存")}</span>
      <span className="tb-flex" />
      {updateDraft ? (
        <button className="view-btn save" aria-label={ui("保存筛选视图")} disabled={!valid || !name.trim()}
          onClick={() => onSave({ ...view, name: name.trim(), range: cmd.fmt(bounds!) })}><I.save size={14} />{ui("保存")}</button>
      ) : <>
        <button className="view-btn icon" aria-label={ui("复制筛选视图链接")} data-tip={ui("复制筛选视图链接")} onClick={share}><I.share size={15} /></button>
        <button className="view-btn icon" aria-label={ui("删除筛选视图")} data-tip={ui("删除筛选视图")} onClick={remove}><I.trash size={15} /></button>
      </>}
      {close}
    </div>
  );
}
