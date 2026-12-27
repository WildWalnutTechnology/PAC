import { ui } from "./i18n.js";
// 文档小组件中心（飞书「/ › 更多小组件」）：卡片列出全部小组件，「添加」后出现在 / 菜单的「文档小组件」分组；
// 「管理小组件」列出已添加的，可移除。选择记在本机。点卡片直接插入到光标处。

import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import type { Editor } from "@tiptap/core";

import { I } from "./icons.js";
import { Modal, toast } from "./ui.js";
import type { MenuItem } from "./suggestion.js";
import "./widgetCenter.css";

export interface WidgetDef {
  title: string; // 对应插入菜单里的条目
  desc: string;
  preview: string; // 卡片上方的示意（CSS 类名）
}

// 和飞书小组件中心同样的顺序与说明
export const WIDGETS: WidgetDef[] = [
  { title: "词条助手", desc: ui("集中查看管理全文词条，正文中悬停看释义"), preview: "glossary" },
  { title: "文本绘图", desc: ui("利用 Mermaid 绘图工具，快速创建基于文本代码的图表"), preview: "diagram" },
  { title: "时间轴", desc: ui("图形化表达事件的发展进程"), preview: "timeline" },
  { title: "HTML 块", desc: ui("在文档里浏览运行 HTML 代码"), preview: "html" },
  { title: "批量设置格式", desc: ui("选中一类内容块后快速统一设置格式"), preview: "batch" },
  { title: "文字排版助手", desc: ui("检测文档内格式问题并一键优化"), preview: "typeset" },
  { title: "目录导航", desc: ui("在正文插入可筛选层级的目录"), preview: "toc" },
  { title: "快译", desc: ui("交给 PAC Agent 实时翻译选中文本或全文"), preview: "translate" },
];

const KEY = "docs-widgets-removed";

export function removedWidgets(): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(KEY) ?? "[]"));
  } catch {
    return new Set();
  }
}

function saveRemoved(set: Set<string>) {
  try {
    localStorage.setItem(KEY, JSON.stringify([...set]));
  } catch {}
}

function WidgetCenter({ items, onPick, onClose, initialManage = false }: { items: MenuItem[]; onPick: (item: MenuItem) => void; onClose: () => void; initialManage?: boolean }) {
  const [removed, setRemoved] = useState(removedWidgets);
  const [manage, setManage] = useState(initialManage);
  const byTitle = new Map(items.map((i) => [i.title, i]));
  const toggle = (title: string, add: boolean) => {
    const next = new Set(removed);
    if (add) next.delete(title);
    else next.add(title);
    saveRemoved(next);
    setRemoved(next);
    toast(add ? ui("已添加「{0}」，可在 / 菜单的「文档小组件」中使用", ui(title)) : ui("已移除「{0}」", ui(title)));
  };
  const list = WIDGETS.filter((w) => byTitle.has(w.title));
  return (
    <Modal
      onClose={onClose}
      width={manage ? 740 : 760}
      className="wc-modal"
    >
      <div className="wc" data-testid="widget-center">
        {manage ? (
          <>
            <div className="wc-top">
              <button className="btn text" onClick={() => setManage(false)}><I.chevronLeft size={14} /> {ui("返回")}</button>
              <button className="icon-btn" onClick={onClose} aria-label={ui("关闭")}><I.close size={16} /></button>
            </div>
            <div className="wc-manage">
              {list.filter((w) => !removed.has(w.title)).map((w) => (
                <div key={w.title} className="wc-row">
                  <span className="wc-icon">{byTitle.get(w.title)?.icon}</span>
                  <span className="wc-row-main">
                    <span className="wc-name">{ui(w.title)}</span>
                    <span className="wc-desc">{w.desc}</span>
                    <span className="wc-by">{ui("由 PAC Docs 提供")}</span>
                  </span>
                  <button className="btn" onClick={() => toggle(w.title, false)}>{ui("移除")}</button>
                </div>
              ))}
              {list.every((w) => removed.has(w.title)) && <div className="muted wc-empty">{ui("还没有添加小组件")}</div>}
            </div>
          </>
        ) : (
          <>
            <div className="wc-top">
              <button className="btn text wc-manage-btn" onClick={() => setManage(true)}><I.manage size={14} /> {ui("管理小组件")}</button>
              <button className="icon-btn" onClick={onClose} aria-label={ui("关闭")}><I.close size={16} /></button>
            </div>
            <div className="wc-title"><I.widget size={26} /> {ui("文档小组件")}</div>
            <div className="wc-section">{ui("发现")}</div>
            <div className="wc-grid">
              {list.map((w) => {
                const added = !removed.has(w.title);
                const item = byTitle.get(w.title)!;
                return (
                  <div key={w.title} className="wc-card" data-widget={w.title}>
                    <button className={`wc-preview p-${w.preview}`} title={ui("插入{0}", ui(w.title))} onClick={() => { onClose(); onPick(item); }}>
                      <span /><span /><span />
                    </button>
                    <div className="wc-card-body">
                      <div className="wc-card-head">
                        <span className="wc-icon">{item.icon}</span>
                        <span className="wc-name">{ui(w.title)}</span>
                        {added ? (
                          <span className="wc-added">{ui("已添加")}</span>
                        ) : (
                          <button className="wc-add" onClick={() => toggle(w.title, true)}>
                            <I.plus size={12} /> {ui("添加")}
                          </button>
                        )}
                      </div>
                      <div className="wc-desc">{w.desc}</div>
                      <div className="wc-by">{ui("由 PAC Docs 提供")}</div>
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}

/** opts.manage：直接打开「管理小组件」（飞书 ⋯ 文档小组件 › 管理小组件） */
export function openWidgetCenter(items: MenuItem[], onPick: (item: MenuItem) => void, opts: { manage?: boolean } = {}) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  const close = () => {
    root.unmount();
    host.remove();
  };
  root.render(<WidgetCenter items={items} onPick={onPick} onClose={close} initialManage={opts.manage} />);
}

export function isEditorReady(editor: Editor | null | undefined): editor is Editor {
  return !!editor && !editor.isDestroyed;
}
