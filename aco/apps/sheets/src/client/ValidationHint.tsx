import { ui } from "./i18n";
import { useState } from "react";
import { checkValidation } from "../shared/model.js";
import * as cmd from "./commands";
import { I } from "./icons";
import { type CellRect, cellHelpStyle } from "./cellHelp";
import { multiSelectionPlan } from "./listRules";
import type { Rule, Value } from "./types";
import { toast } from "./ui";

type Props = {
  ctx: cmd.Ctx;
  rect: CellRect;
  corner: CellRect;
  size: { w: number; h: number };
  rule: Rule & { help?: string };
  value: Value;
};

export function ValidationHint({ ctx, rect, corner, size, rule, value }: Props) {
  const [closed, setClosed] = useState(false);
  const invalid = !checkValidation(rule, value);
  const style = cellHelpStyle(rect, size, corner);
  if (closed || !(invalid || rule.help) || !style) return null;
  const multi = !ctx.ctl.readOnly && invalid && rule.kind === "list" && !rule.multiple &&
    typeof value === "string" && value.includes(",");
  const convert = () => {
    const { ops, count, skipped } = multiSelectionPlan(ctx.sheet, ctx.layout.values,
      ctx.sel.ranges.map((r) => cmd.clampToSheet(ctx.sheet, r)), ctx.layout.filterHidden);
    if (!count) return toast(ui("选项无法匹配，请核对英文逗号两侧的内容"), "info");
    if (cmd.dispatch(ctx, ops, { requireUnchanged: true, label: ui("转换为下拉多选") })) {
      toast(skipped ? ui("已转换 {0} 个单元格，{1} 个未匹配，已保留原文", count, skipped) : ui("已转换 {0} 个单元格", count));
    }
  };
  return <div className={invalid ? "cell-help invalid-hint" : "cell-help"} role="status"
    style={style}>
    {invalid && <>
      <div className="row-gap">
        <strong>{ui("数据无效")}</strong>
        <button className="icon-btn mini" aria-label={ui("关闭数据验证提示")} onClick={() => setClosed(true)}><I.close size={12} /></button>
      </div>
      <div>{rule.kind === "list" ? ui("内容与下拉列表中的选项不匹配") :
        rule.kind === "checkbox" ? ui("请输入 1 勾选或 0 取消勾选") : ui("内容不符合此单元格的数据验证规则")}</div>
    </>}
    {rule.help && <div>{rule.help}</div>}
    {multi && <button className="link-btn" onMouseDown={(e) => e.preventDefault()} onClick={convert}>{ui("转换为下拉多选")}</button>}
  </div>;
}
