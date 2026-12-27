import { ui } from "./i18n";
import { useState } from "react";
import { type CellRect, cellHelpStyle } from "./cellHelp";
import { type FormulaIssue, formulaDescription } from "./formulaFeedback";
import { I } from "./icons";

type Props = {
  issue: FormulaIssue;
  rect: CellRect;
  avoid?: CellRect;
  size: { w: number; h: number };
  edit?: () => void;
  locate: (target: string) => void;
  focusGrid: () => void;
};

export function FormulaHint({ issue, rect, size, avoid, edit, locate, focusGrid }: Props) {
  const [closed, setClosed] = useState(false);
  const style = cellHelpStyle(rect, size, rect, avoid);
  if (closed || !style) return null;
  const target = avoid && issue.at;
  return (
    <div className="cell-help invalid-hint formula-hint" role="status" style={style}
      onPointerDown={(e) => e.stopPropagation()} onMouseDown={(e) => { e.stopPropagation(); e.preventDefault(); }}>
      <div className="row-gap">
        <strong>{issue.code === "#SPILL!" ? ui("数组无法展开") : ui("公式错误")}</strong>
        <button className="icon-btn mini" aria-label={ui("关闭公式提示")} onClick={() => { setClosed(true); focusGrid(); }}><I.close size={12} /></button>
      </div>
      <div>{formulaDescription(issue)}</div>
      <div className="row-gap">
        {target && <button className="link-btn" onClick={() => locate(target)}>{ui("定位到 {0}", target)}</button>}
        {edit && <button className="link-btn" onClick={edit}>{ui("编辑公式")}</button>}
      </div>
    </div>
  );
}
