import { ui, uiLocale } from "./i18n.js";
// @日期 胶囊：点击改日期；过期显示红色，今天显示蓝色（飞书的日期提醒样式）。

import React, { useState } from "react";
import { NodeViewWrapper, type NodeViewProps } from "@tiptap/react";
import { Popover } from "./ui.js";

const chipFormat = new Intl.DateTimeFormat(uiLocale, { month: "short", day: "numeric", timeZone: "UTC" });

function chipText(date: string | null) {
  if (!date) return ui("📅 日期");
  const parsed = new Date(date + "T00:00:00Z");
  return "📅 " + (Number.isFinite(parsed.getTime()) ? chipFormat.format(parsed) : date);
}

export function DateChipView({ node, updateAttributes, editor, selected }: NodeViewProps) {
  const [anchor, setAnchor] = useState<HTMLSpanElement | null>(null);
  const [open, setOpen] = useState(false);
  const date = node.attrs.date as string | null;
  const today = new Date();
  const t = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
  const state = !date ? "" : date < t ? "past" : date === t ? "today" : "";
  return (
    <NodeViewWrapper as="span" className={`date-chip ${state} ${selected ? "selected" : ""}`} data-date-chip={date ?? ""}>
      <span ref={setAnchor} contentEditable={false} onClick={() => editor.isEditable && setOpen(true)}>
        {chipText(date)}
      </span>
      {open && anchor && (
        <Popover anchor={anchor} onClose={() => setOpen(false)}>
          <div className="date-pop">
            <input
              type="date"
              autoFocus
              defaultValue={date ?? t}
              onChange={(e) => e.target.value && updateAttributes({ date: e.target.value })}
            />
            <button className="btn small" onClick={() => setOpen(false)}>
              {ui("完成")}
            </button>
          </div>
        </Popover>
      )}
    </NodeViewWrapper>
  );
}
