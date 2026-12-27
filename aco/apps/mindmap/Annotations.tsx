import { ui } from "./i18n.js";
import React, { useState } from "react";
import { icons, safeLink } from "./attributes.js";
import { I } from "./icons.js";
import { MOD, Popover } from "./ui.js";
import { Tool, type Popup } from "./Controls.js";
import { limits, type Note, type Topic } from "./model.js";
import type { useTopics } from "./useTopics.js";

type Options = {
  popup: Popup; item: Topic; close: () => void; update: ReturnType<typeof useTopics>["updateNote"];
};

const ink = ["#212936", "#ffffff", "#d52d46", "#d87013", "#138271", "#2478db", "#7454cd", "#c43992"];
const marker = ["#e1e6ed", "#ffb9bf", "#ffc88f", "#ffe981", "#9de4ce", "#acd9ff", "#d7c6ff", "#ffc4e4"];

export function FormatOptions({ popup, item, close, update }: Options) {
  const note = item.pacNote ?? {};
  function swatches(property: "color" | "highlight", title: string, palette: string[]) {
    return <>
      <div className="mm-caption">{title}</div>
      <div className="mm-swatches">
        <button type="button" aria-label={ui("默认{0}", title)} title={ui("默认{0}", title)} aria-pressed={!note[property]}
          onClick={() => update(item, { [property]: undefined })}><I.close size={12} /></button>
        {palette.map((color, i) => <button type="button" key={color} title={title + " " + color}
          aria-label={title + " " + (i + 1)} aria-pressed={note[property] === color} style={{ background: color }}
          onClick={() => update(item, { [property]: color })} />)}
      </div>
    </>;
  }
  return <Popover anchor={popup.anchor} onClose={close} placement="top-start">
    <div className="mm-options mm-format">
      <div className="mm-actions">
        <Tool name={ui("加粗 ({0}+B)", MOD)} icon={<I.bold />} active={!!note.bold} onClick={() => update(item, { bold: !note.bold })} />
        <Tool name={ui("斜体 ({0}+I)", MOD)} icon={<I.italic />} active={!!note.italic} onClick={() => update(item, { italic: !note.italic })} />
        <Tool name={ui("下划线 ({0}+U)", MOD)} icon={<I.underline />} active={!!note.underline} onClick={() => update(item, { underline: !note.underline })} />
        <select aria-label={ui("字号")} value={note.size ?? ""} onChange={(e) => update(item, { size: Number(e.target.value) || undefined })}>
          <option value="">{ui("默认字号")}</option>
          {Array.from(new Set([10, 12, 14, 16, 18, 20, 24, 28, 32, 36, 40, 48, note.size ?? 14])).sort((a, b) => a - b)
            .map((size) => <option key={size} value={size}>{size} px</option>)}
        </select>
      </div>
      {swatches("color", ui("文字颜色"), ink)}
      {swatches("highlight", ui("高亮颜色"), marker)}
      <div className="mm-caption">{ui("图标")}</div>
      <div className="mm-emoji">
        {icons.map((icon) => <button key={icon} type="button" aria-pressed={note.icon === icon}
          aria-label={ui("图标 {0}", icon)} onClick={() => update(item, { icon: note.icon === icon ? undefined : icon })}>{icon}</button>)}
      </div>
      <button type="button" className="mm-clear" onClick={() => update(item, {
        size: undefined, color: undefined, highlight: undefined, bold: false, italic: false, underline: false, icon: undefined,
      })}>{ui("清除文字格式和图标")}</button>
    </div>
  </Popover>;
}

export function DetailOptions({ popup, item, close, update, remember }: Options & {
  remember: (value?: Pick<Note, "description" | "link">) => void;
}) {
  const [initial] = useState(item.pacNote);
  const [description, describe] = useState(initial?.description ?? "");
  const [link, setLink] = useState(initial?.link ?? "");
  const invalid = !!link.trim() && !safeLink(link.trim());
  const conflicts = (name: "description" | "link", value: string) => {
    const before = initial?.[name] ?? "", now = item.pacNote?.[name] ?? "";
    return before !== now && value.trim() !== before && value.trim() !== now;
  };
  const conflict = conflicts("description", description) || conflicts("link", link);
  function edit(text: string, url: string) {
    describe(text);
    setLink(url);
    const changed = text.trim() !== (initial?.description ?? "") || url.trim() !== (initial?.link ?? "");
    remember(changed && (text.trim() || url.trim()) ? {
      description: text.trim() || undefined, link: url.trim() || undefined,
    } : undefined);
  }
  function dismiss() {
    remember();
    close();
  }
  const save = () => {
    if (invalid || conflict) return;
    const patch: Note = {};
    if (description.trim() !== (initial?.description ?? "") && description.trim() !== (item.pacNote?.description ?? "")) patch.description = description.trim();
    if (link.trim() !== (initial?.link ?? "") && link.trim() !== (item.pacNote?.link ?? "")) patch.link = link.trim();
    if (!Object.keys(patch).length || update(item, patch, (note) =>
      (!("description" in patch) || note.description === initial?.description) && (!("link" in patch) || note.link === initial?.link))) {
      dismiss();
    }
  };
  return <Popover anchor={popup.anchor} onClose={close} placement="top-start">
    <form className="mm-details" onSubmit={(e) => { e.preventDefault(); save(); }}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          dismiss();
        } else if ((e.ctrlKey || e.metaKey) && (e.key === "Enter" || e.key.toLowerCase() === "s")) {
          e.preventDefault();
          save();
        }
      }}>
      <label>{ui("主题描述")}
        <textarea aria-label={ui("主题描述")} placeholder={ui("补充说明、背景或下一步…")} rows={4} value={description}
          autoFocus={popup.name !== "link"} maxLength={limits.description} onChange={(e) => edit(e.target.value, link)} />
      </label>
      <label>{ui("网页链接")}
        <input aria-label={ui("网页链接")} placeholder="https://" value={link} maxLength={2048} autoFocus={popup.name === "link"}
          onChange={(e) => edit(description, e.target.value)} aria-invalid={invalid} />
      </label>
      {invalid && <span role="alert">{ui("请输入以 https:// 或 http:// 开头的网页地址")}</span>}
      {conflict && <span role="alert">{ui("其他人已修改相同内容。可先保留草稿，再与新版本对照。")}</span>}
      <div className="mm-dialog-actions">
        <button type="button" onClick={dismiss}>{ui("取消")}</button>
        {conflict ? <button type="button" className="mm-primary" onClick={close}>{ui("保留为草稿")}</button> :
          <button type="submit" className="mm-primary" disabled={invalid}>{ui("保存")}</button>}
      </div>
    </form>
  </Popover>;
}
