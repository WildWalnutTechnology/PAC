import { ui } from "./i18n.js";
import React from "react";
import { I } from "./icons.js";
import { MOD, type MenuEntry } from "./ui.js";
import type { useTopics } from "./useTopics.js";
import type { useExchange } from "./useExchange.js";
import type { MindHost } from "./MindEditor.js";
import type { Popup } from "./Controls.js";
import type { Box } from "./layout.js";
import type { Topic } from "./model.js";
import type { useRelations } from "./RelationLayer.js";

export function topicActions({ box, topics, host, exchange, list, readOnly, open, zoomInto, comment, links }: {
  links: ReturnType<typeof useRelations>;
  box: Box; topics: ReturnType<typeof useTopics>; exchange: ReturnType<typeof useExchange>;
  host: MindHost; list: boolean; readOnly: boolean; open: (name: Popup["name"]) => void;
  zoomInto: (item: Topic) => void; comment: () => void;
}): MenuEntry[] {
  const { item } = box;
  const note = item.pacNote;
  const actions: MenuEntry[] = [];
  const { current } = topics.multi;
  if (current) {
    actions.push({ label: ui("全选可见主题"), icon: <I.selectAll />, hint: MOD + " + A", onClick: topics.multi.all });
    if (!readOnly) {
      if (current.items.length === 2) actions.push({ label: ui("关联所选主题"), icon: <I.relation />,
        onClick: () => links.connect(current.items[0].id, current.items[1].id) });
      actions.push(
        { label: ui("批量设置文字样式和图标"), icon: <I.textColor />, onClick: () => open("format") },
        { label: current.common.done ? ui("批量取消完成") : ui("批量标记完成"), icon: <I.task />,
          onClick: () => topics.multi.update({ done: !current.common.done }) },
      );
      if (current.groupable) actions.push({ label: ui("插入共同父主题"), icon: <I.branch />, hint: MOD + " + Enter", onClick: topics.multi.group });
    }
    actions.push({ label: ui("复制所选分支"), icon: <I.copy />, hint: MOD + " + C",
      onClick: () => { if (host.allowCopy?.() !== false) void topics.multi.copy(list); } });
    if (!readOnly && current.movable) actions.push({ label: ui("删除所选分支"), icon: <I.trash />, hint: "Delete",
      danger: true, onClick: topics.multi.requestDelete });
    actions.push("-", { label: ui("退出多选"), icon: <I.close />, hint: "Esc", onClick: topics.multi.exit });
    return actions;
  }
  actions.push({ label: ui("多选主题"), icon: <I.selectAll />, hint: ui("{0} + 单击", MOD), onClick: () => topics.multi.choose(box, false, true) });
  if (links.count(item.id)) actions.push({ label: ui("查看关联主题"), icon: <I.relation />, onClick: () => links.list(item.id) });
  if (!readOnly) {
    actions.push(
      { label: ui("编辑主题"), icon: <I.edit />, hint: "F2", onClick: () => topics.edit(item) },
      { label: ui("添加子主题"), icon: <I.branch />, hint: list ? undefined : "Tab", onClick: () => topics.add(item, "child") },
      { label: ui("添加关联线"), icon: <I.relation />, hint: ui("Alt + 拖动"), onClick: () => links.connect(item.id) },
    );
    if (box.parent) actions.push(
      { label: ui("添加同级主题"), icon: <I.plus />, hint: "Enter", onClick: () => topics.add(item, "sibling") },
      { label: ui("在上方添加同级主题"), icon: <I.plus />, onClick: () => topics.add(item, "before") },
      { label: ui("插入父主题"), icon: <I.indent />, hint: list ? MOD + " + Enter" : "Shift + Tab", onClick: () => topics.add(item, "parent") },
    );
    if (box.depth > 1) actions.push({ label: ui("提升一级"), icon: <I.outdent />, hint: list ? "Shift + Tab" : "Alt + ←", onClick: () => topics.reorder(item, "out") });
    actions.push("-",
      { label: ui("文字样式和图标"), icon: <I.textColor />, onClick: () => open("format") },
      { label: note?.description ? ui("编辑描述") : ui("添加描述"), icon: <I.quote />, onClick: () => open("detail") },
      { label: note?.link ? ui("编辑链接") : ui("添加链接"), icon: <I.link />, hint: MOD + " + K", onClick: () => open("link") },
      { label: note?.picture ? ui("替换图片") : ui("添加图片"), icon: <I.image />, onClick: () => exchange.choosePicture(item) },
      { label: note?.done ? ui("取消完成") : ui("标记完成"), icon: <I.task />, onClick: () => topics.updateNote(item, { done: !note?.done }) },
    );
  }
  if (note?.picture) {
    actions.push(
      { label: ui("放大查看图片"), icon: <I.expand />, onClick: () => exchange.view(item.id) },
      { label: ui("复制图片"), icon: <I.copy />, onClick: () => void exchange.copyImage(item) },
    );
    if (!readOnly) actions.push(
      { label: ui("剪切图片"), icon: <I.cut />, onClick: () => void exchange.copyImage(item, true) },
      { label: ui("删除图片"), icon: <I.trash />, onClick: () => exchange.removeImage(item) },
    );
  }
  if (host.comment) actions.push({ label: ui("添加评论"), icon: <I.comment />, onClick: comment });
  if (box.parent) actions.push({ label: ui("聚焦此主题"), icon: <I.target />, onClick: () => zoomInto(item) });
  if (item.children.length) actions.push({
    label: box.collapsed ? ui("展开分支") : ui("收起分支"), hint: "/", icon: <I.fold />, onClick: () => topics.toggle(box),
  });
  if (actions.length) actions.push("-");
  if (host.copyLink) actions.push({ label: ui("复制主题链接"), icon: <I.link />,
    onClick: () => { if (host.allowCopy?.() !== false) void topics.copyText(host.copyLink!(item), ui("已复制主题链接")); } });
  actions.push({ label: list ? ui("复制大纲") : ui("复制分支"), icon: <I.copy />, hint: MOD + " + C", onClick: () => exchange.copy(item) });
  if (!readOnly) {
    if (box.parent) actions.push({ label: ui("剪切分支"), icon: <I.cut />, hint: MOD + " + X", onClick: () => exchange.copy(item, true) });
    actions.push({ label: ui("粘贴为子主题"), icon: <I.doc />, hint: MOD + " + V",
      onClick: () => open("paste") });
    if (box.parent) actions.push(
      { label: ui("复制为新分支"), icon: <I.doc />, hint: MOD + " + D", onClick: () => topics.clone(item) },
      "-",
      { label: ui("删除分支"), icon: <I.trash />, danger: true, hint: "Delete", onClick: () => topics.erase(item) },
    );
  }
  return actions;
}

export function mapActions({ topics, exchange, readOnly, list, narrow, adaptive, toggleAdaptive, search, replace, openBoard, fit, center, selectArea }: {
  topics: ReturnType<typeof useTopics>; exchange: ReturnType<typeof useExchange>;
  readOnly: boolean; list: boolean; narrow: boolean; adaptive: boolean; toggleAdaptive: () => void;
  search: () => void; replace: () => void; openBoard?: () => void; fit: () => void; center: () => void; selectArea: () => void;
}) {
  const fold = (level: number) => { topics.fold(level); fit(); };
  const canvas: MenuEntry[] = [
    { label: ui("展开全部分支"), icon: <I.mindmap />, onClick: () => fold(Infinity) },
    { label: ui("收起至一级主题"), icon: <I.fold />, onClick: () => fold(1) },
    { label: ui("收起至二级主题"), icon: <I.fold />, onClick: () => fold(2) },
    { label: topics.hideDone ? ui("显示已完成分支") : ui("隐藏已完成分支"), icon: <I.task />, onClick: () => topics.setHideDone(!topics.hideDone) },
  ];
  if (!list) canvas.unshift(
    { label: ui("框选主题"), icon: <I.selectAll />, hint: ui("Shift + 拖动"), onClick: selectArea },
    { label: ui("适应画布"), icon: <I.fit />, hint: "0", onClick: fit },
    { label: ui("回到中心主题"), icon: <I.target />, onClick: center },
  );
  if (narrow && !list) canvas.push({ label: ui("窄屏自动排布"), checked: adaptive, icon: <I.width />, onClick: toggleAdaptive });
  const more: MenuEntry[] = [
    { label: ui("查找主题和描述"), icon: <I.search />, hint: MOD + " + F", onClick: search },
    ...canvas, "-",
    { label: topics.path.length ? ui("复制聚焦分支大纲") : ui("复制完整大纲"), icon: <I.copy />, onClick: () => exchange.outline(topics.branch) },
  ];
  if (!readOnly) more.splice(1, 0, { label: ui("查找和替换"), icon: <I.edit />, hint: MOD === "⌘" ? "⌘ + ⌥ + F" : "Ctrl + H", onClick: replace });
  if (!readOnly) more.push(
    { label: ui("使用模板"), icon: <I.template />, onClick: exchange.templates },
    { label: ui("导入文件"), icon: <I.upload />, hint: ui("XMind / MM / OPML / 大纲"), onClick: exchange.openFile },
  );
  if (list) more.push({ label: ui("导出大纲图片"), icon: <I.image />, hint: ".png", onClick: () => exchange.save("outline") });
  more.push(
    { label: ui("导出 XMind"), icon: <I.download />, hint: ".xmind", onClick: () => exchange.save("xmind") },
    { label: ui("导出 FreeMind"), icon: <I.download />, hint: ".mm", onClick: () => exchange.save("mm") },
    { label: ui("导出 OPML 大纲"), icon: <I.download />, hint: ".opml", onClick: () => exchange.save("opml") },
    { label: ui("导出 Markdown 大纲"), icon: <I.download />, hint: ".md", onClick: () => exchange.save("md") },
    { label: ui("导出 PNG 图片"), icon: <I.image />, onClick: () => exchange.save("png") },
    { label: ui("导出 SVG 矢量图"), icon: <I.download />, onClick: () => exchange.save("svg") },
  );
  if (!readOnly && openBoard) more.push("-", { label: ui("在画板中编辑"), icon: <I.board />, onClick: openBoard });
  return { canvas, more };
}
