import { ui } from "./i18n";
import { useState } from "react";
import { formatValue } from "../shared/format.js";
import { I } from "./icons";
import { inputChanged } from "./inputChanges";
import type { Sheet } from "./types";
import { Dialog, toast } from "./ui";
import "./inputConflict.css";

type Props = {
  before: Sheet;
  latest: Sheet | undefined;
  cell: string;
  text: string;
  copy: boolean;
  onContinue: () => void;
  onDiscard: () => void;
  onReplace: (reviewed: Sheet) => void;
};

function stored(sheet: Sheet, key: string) {
  if (sheet.styles[key]?.img) return ui("单元格图片");
  const v = sheet.cells[key];
  if (v == null || v === "") return <span className="muted">{ui("空白")}</span>;
  if (typeof v === "number") return formatValue(v, sheet.styles[key]?.nf);
  return typeof v === "boolean" ? String(v).toUpperCase() : v;
}

export function InputConflict({ before, latest, cell, text, copy, onContinue, onDiscard, onReplace }: Props) {
  const [reviewed, setReviewed] = useState(latest);
  const stale = latest && (!reviewed || inputChanged(reviewed, latest, cell));
  const withImage = latest?.styles[cell]?.img;
  const copyInput = async () => {
    try {
      await navigator.clipboard.writeText(text);
      toast(ui("已复制我的输入"));
    } catch {
      toast(ui("复制失败，请选中文字后复制"), "error");
    }
  };
  return (
    <Dialog title={latest ? ui("单元格已被修改") : ui("原工作表已删除")} width={480} onClose={onContinue}
      footer={<div className="dialog-foot conflict-actions">
        <button className="btn" autoFocus onClick={onContinue}>{ui("继续编辑")}</button>
        <button className="btn" disabled={!!stale} onClick={onDiscard}>{latest ? ui("使用最新内容") : ui("放弃草稿")}</button>
        {latest && (stale ? <button className="btn primary" onClick={() => setReviewed(latest)}>{ui("更新对照")}</button> :
          reviewed && !withImage && <button className="btn primary" onClick={() => onReplace(reviewed)}>{ui("写入我的内容")}</button>)}
      </div>}>
      <div className="input-conflict" onCopy={(event) => { if (!copy) event.preventDefault(); }}>
        <div className="conflict-description">
          <strong>{latest?.name ?? before.name}!{cell}</strong>
          {latest ? " " + ui("在你编辑时发生了变化。请核对后再决定保留哪一份。") : " " + ui("草稿仍在本窗口，可先保留文字。")}
        </div>
        <dl>
          <div><dt>{ui("编辑前")}</dt><dd>{stored(before, cell)}</dd></div>
          {reviewed && latest && <div><dt>{ui("最新内容")}</dt><dd>{stored(reviewed, cell)}</dd></div>}
          <div className="conflict-mine"><dt>{ui("我的输入")}</dt><dd>{text || <span className="muted">{ui("清空单元格")}</span>}</dd>
            {copy && text && <button className="icon-btn mini" aria-label={ui("复制我的输入")} title={ui("复制我的输入")} onClick={copyInput}><I.copy size={15} /></button>}
          </div>
        </dl>
        {stale && <div role="alert">{ui("单元格又有变化，请先更新对照。")}</div>}
        {latest && !stale && withImage && <div role="alert">{ui("该位置已有图片，请选择其他单元格输入。")}</div>}
        {latest && !stale && !withImage && before.cells[cell] === latest.cells[cell] &&
          <div role="alert">{ui("此处的格式、合并范围或提醒已改变。")}</div>}
      </div>
    </Dialog>
  );
}
