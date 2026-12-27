import { headingKey, memberName, ui, uiLocale } from "./i18n.js";
// "/" 插入菜单和 "@" / "[[" 提及菜单的条目。

import React from "react";
import type { Editor, Range } from "@tiptap/core";
import type { SuggestionOptions } from "@tiptap/suggestion";

import { I, HeadingIcon } from "./icons.js";
import { renderSuggestionList, filterItems, SuggestionMenuList, type MenuItem, type ListRef } from "./suggestion.js";
import { MOD, Modal } from "./ui.js";
import { createMindmapData, createMindnoteData } from "./boardSeed.js";
import { DIAGRAM_SAMPLES } from "./widgets.js";
import { openSnippetPicker, readSyncClip } from "./widgets2.js";
import { widgets3Items } from "./widgets3.js";
import { subpagesItems } from "./subpages.js";
import { insertLinkCard } from "./linkcard.js";
import { insertBoardWithTemplate } from "./boardTools.js";
import { PLANTUML_SAMPLE } from "./plantuml.js";
import { insertSheetRef } from "./sheet.js";
import { WIDGETS, removedWidgets, openWidgetCenter } from "./widgetCenter.js";
import { api } from "./api.js";
import { toast } from "./ui.js";

export interface InsertHelpers {
  uploadImage: (file: File) => Promise<string>;
  uploadFile: (file: File) => Promise<{ url: string; name: string; size: number }>;
}

function pickFile(accept: string, cb: (f: File) => Promise<void>) {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = accept;
  input.onchange = () => {
    const f = input.files?.[0];
    if (f) cb(f).catch((e) => toast(e instanceof TypeError ? ui("上传失败，请检查网络后重试") : e instanceof Error ? e.message : ui("上传失败"), "error"));
  };
  input.click();
}

const iso = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

// 插入块的命令表：斜杠菜单、块菜单"在下方添加"、空行 "+" 共用。
export function insertItems(h: InsertHelpers): MenuItem[] {
  const run = (fn: (e: Editor) => void) => (editor: Editor, range: Range) => {
    editor.chain().focus().deleteRange(range).run();
    fn(editor);
  };
  const H = (level: 1 | 2 | 3 | 4 | 5 | 6, grid: boolean): MenuItem => ({
    title: headingKey(level),
    group: "标题",
    grid,
    keywords: [`h${level}`, "heading", "bt", "biaoti"],
    icon: <HeadingIcon level={level} />,
    hint: `${MOD}+Alt+${level}`,
    command: run((e) => e.chain().setHeading({ level }).run()),
  });
  return [
    {
      title: "正文",
      group: "基础",
      keywords: ["text", "paragraph", "zw", "zhengwen"],
      icon: <I.text />,
      hint: `${MOD}+Alt+0`,
      command: run((e) => e.chain().setParagraph().run()),
    },
    H(1, true),
    H(2, true),
    H(3, true),
    {
      title: "有序列表",
      grid: true,
      keywords: ["ol", "ordered", "yxlb", "list"],
      icon: <I.ordered />,
      hint: ui("1. 空格"),
      command: run((e) => e.chain().toggleOrderedList().run()),
    },
    {
      title: "无序列表",
      grid: true,
      keywords: ["ul", "bullet", "wxlb", "list"],
      icon: <I.bullet />,
      hint: ui("- 空格"),
      command: run((e) => e.chain().toggleBulletList().run()),
    },
    {
      title: "任务",
      grid: true,
      keywords: ["todo", "task", "rw", "daiban", "待办"],
      icon: <I.task />,
      hint: ui("[] 空格"),
      command: run((e) => e.chain().toggleTaskList().run()),
    },
    {
      title: "代码块",
      grid: true,
      keywords: ["code", "dmk", "daima"],
      icon: <I.code />,
      hint: "``` " + ui("空格键"),
      command: run((e) => e.chain().toggleCodeBlock().run()),
    },
    {
      title: "引用",
      grid: true,
      keywords: ["quote", "blockquote", "yy", "yinyong"],
      icon: <I.quote />,
      hint: ui("> 空格"),
      command: run((e) => e.chain().toggleBlockquote().run()),
    },
    {
      title: "分割线",
      grid: true,
      keywords: ["hr", "divider", "fgx", "fengexian"],
      icon: <I.divider />,
      hint: "--- ",
      command: run((e) => e.chain().setHorizontalRule().run()),
    },
    {
      title: "链接",
      grid: true,
      keywords: ["link", "url", "lj", "lianjie"],
      icon: <I.link />,
      hint: `${MOD}+K`,
      command: run(() => requestAnimationFrame(() => window.dispatchEvent(new CustomEvent("pac-docs-link")))),
    },
    {
      title: "图片",
      group: "常用",
      keywords: ["image", "img", "tp", "tupian", "picture"],
      icon: <I.image />,
      command: (editor, range) => {
        editor.chain().focus().deleteRange(range).run();
        pickFile("image/*", async (file) => {
          const src = await h.uploadImage(file);
          editor.chain().focus().setImage({ src, alt: file.name }).run();
        });
      },
    },
    {
      title: "附件",
      group: "常用",
      keywords: ["file", "attachment", "fj", "fujian", "wenjian"],
      icon: <I.attach />,
      command: (editor, range) => {
        editor.chain().focus().deleteRange(range).run();
        pickFile("*/*", async (file) => {
          const up = await h.uploadFile(file);
          editor.chain().focus().insertContent({ type: "fileBlock", attrs: { src: up.url, name: file.name, size: up.size } }).run();
        });
      },
    },
    {
      title: "表格",
      group: "常用",
      keywords: ["table", "bg", "biaoge"],
      icon: <I.table />,
      command: run((e) => e.chain().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()),
    },
    {
      title: "电子表格",
      group: "常用",
      keywords: ["sheet", "spreadsheet", "excel", "dzbg", "dianzibiaoge", "biaoge", "公式", "gongshi", "计算"],
      icon: <I.table />,
      sub: ui("可计算公式的表格，支持从 Excel 粘贴"),
      command: run((e) => e.chain().insertContent({ type: "sheetBlock", attrs: { rows: 6, cols: 5 } }).run()),
    },
    {
      title: "引用表格数据",
      group: "高级",
      keywords: ["sheetref", "cell", "yybgsj", "yinyongbiaoge", "yinyong", "shuju", "单元格", "电子表格"],
      icon: <I.link />,
      sub: ui("在正文中实时显示表格里的数值"),
      command: run((e) => insertSheetRef(e)),
    },
    {
      title: "高亮块",
      group: "常用",
      keywords: ["callout", "highlight", "gl", "gaoliang"],
      icon: <I.callout />,
      command: run((e) => (e.chain() as any).setCallout({ emoji: "💡", color: "yellow" }).run()),
    },
    {
      title: "画板",
      group: "画板",
      keywords: ["board", "whiteboard", "hb", "huaban", "canvas", "baiban"],
      icon: <I.board />,
      sub: ui("从模板新建：流程图、泳道图、便签看板…"),
      // 先选模板再插入；「空白画板」等同 createWhiteboardData()。
      command: run((e) => insertBoardWithTemplate(e, e.state.selection.from)),
    },
    {
      title: "思维导图",
      group: "画板",
      keywords: ["思维脑图", "脑图", "mindmap", "mind", "swdt", "swnt", "siweidaotu", "daotu", "naotu"],
      icon: <I.mindmap />,
      sub: ui("用分支梳理思路，可切换大纲"),
      command: run((e) =>
        e.chain().insertContent({ type: "boardBlock", attrs: { mode: "mindmap", height: 460, data: createMindmapData() } }).run(),
      ),
    },
    {
      title: "思维笔记",
      group: "画板",
      keywords: ["大纲笔记", "mindnote", "outline", "swbj", "siweibiji"],
      icon: <I.bullet />,
      sub: ui("从空白大纲开始，随时切换思维导图"),
      command: run((e) =>
        e.chain().insertContent({ type: "boardBlock", attrs: { mode: "mindmap", height: 460, data: createMindnoteData() } }).run(),
      ),
    },
    {
      title: "流程图",
      group: "画板",
      keywords: ["flowchart", "flow", "lct", "liuchengtu", "mermaid", "文本绘图"],
      icon: <I.flow />,
      sub: ui("用 Mermaid 代码绘制流程图"),
      command: run((e) => insertDiagram(e, DIAGRAM_SAMPLES.flow)),
    },
    {
      title: "UML 图",
      group: "画板",
      keywords: ["uml", "sequence", "class", "sxt", "shixutu", "时序图", "类图", "mermaid"],
      icon: <I.flow />,
      sub: ui("时序图、类图等"),
      command: run((e) => insertDiagram(e, DIAGRAM_SAMPLES.sequence)),
    },
    {
      title: "文本绘图",
      group: "画板",
      keywords: ["mermaid", "diagram", "gantt", "wbht", "wenbenhuitu", "甘特图", "时间轴", "timeline"],
      icon: <I.flow />,
      sub: ui("甘特图、时间轴等 Mermaid 图表"),
      command: run((e) => insertDiagram(e, DIAGRAM_SAMPLES.gantt)),
    },
    {
      title: "PlantUML",
      group: "画板",
      keywords: ["plantuml", "uml", "puml", "sequence", "时序图", "类图", "用例图"],
      icon: <I.flow />,
      sub: ui("用 PlantUML 代码绘制 UML 图"),
      command: run((e) =>
        e.chain().insertContent({ type: "codeBlock", attrs: { language: "plantuml" }, content: [{ type: "text", text: PLANTUML_SAMPLE }] }).run(),
      ),
    },
    {
      title: "分栏",
      group: "布局",
      keywords: ["columns", "grid", "fl", "fenlan", "layout"],
      icon: <I.columns />,
      sub: ui("两栏并排排版"),
      command: run((e) =>
        e
          .chain()
          .insertContent({
            type: "columns",
            content: [
              { type: "column", content: [{ type: "paragraph" }] },
              { type: "column", content: [{ type: "paragraph" }] },
            ],
          })
          .run(),
      ),
    },
    {
      title: "三栏",
      group: "布局",
      keywords: ["columns3", "sl", "sanlan"],
      icon: <I.columns />,
      sub: ui("三栏并排排版"),
      command: run((e) =>
        e
          .chain()
          .insertContent({
            type: "columns",
            content: [0, 1, 2].map(() => ({ type: "column", content: [{ type: "paragraph" }] })),
          })
          .run(),
      ),
    },
    H(4, false),
    H(5, false),
    H(6, false),
    {
      title: "公式",
      group: "高级",
      keywords: ["math", "formula", "latex", "gs", "gongshi", "equation"],
      icon: <I.formula />,
      sub: ui("LaTeX 块级公式"),
      command: run((e) => e.chain().insertContent({ type: "mathBlock", attrs: { latex: "" } }).run()),
    },
    {
      title: "行内公式",
      group: "高级",
      keywords: ["inline math", "hngs", "hangnei"],
      icon: <I.formula />,
      command: run((e) => e.chain().insertContent({ type: "mathInline", attrs: { latex: "" } }).run()),
    },
    {
      title: "日期",
      group: "高级",
      keywords: ["date", "rq", "riqi", "today"],
      icon: <I.calendar />,
      sub: ui("插入今天的日期"),
      command: run((e) =>
        e.chain().insertContent([{ type: "dateChip", attrs: { date: iso(new Date()) } }, { type: "text", text: " " }]).run(),
      ),
    },
    {
      title: "引用文档",
      group: "高级",
      keywords: ["doc", "link", "yywd", "mention", "wendang"],
      icon: <I.docBlue />,
      sub: ui("链接到另一篇文档"),
      command: run((e) => e.chain().insertContent("[[").run()),
    },
    {
      title: "音视频",
      group: "常用",
      keywords: ["video", "audio", "media", "sp", "shipin", "yinpin", "视频", "音频"],
      icon: <I.video />,
      sub: ui("上传后在文档中直接播放"),
      command: (editor, range) => {
        editor.chain().focus().deleteRange(range).run();
        pickFile("video/*,audio/*", async (file) => {
          const up = await h.uploadFile(file);
          editor.chain().focus().insertContent({ type: "fileBlock", attrs: { src: up.url, name: file.name, size: up.size } }).run();
        });
      },
    },
    {
      title: "网页",
      group: "嵌入",
      keywords: ["embed", "iframe", "web", "url", "wy", "wangye", "qianru", "嵌入", "视频", "bilibili", "youtube", "地图", "map"],
      icon: <I.globe />,
      sub: ui("嵌入网页、视频、地图"),
      command: run((e) => e.chain().insertContent({ type: "embedBlock", attrs: { kind: "web" } }).run()),
    },
    {
      title: "链接卡片",
      group: "嵌入",
      keywords: ["link", "card", "lianjie", "ljkp", "网址", "书签", "bookmark"],
      icon: <I.link />,
      sub: ui("显示网页标题、摘要和封面"),
      command: run((e) => insertLinkCard(e)),
    },
    {
      title: "订阅号文章",
      group: "嵌入",
      keywords: ["wechat", "weixin", "gongzhonghao", "gzh", "dyh", "dingyuehao", "公众号", "微信"],
      icon: <I.doc />,
      sub: ui("插入公众号文章卡片"),
      command: run((e) => insertLinkCard(e, ui("粘贴公众号文章链接（mp.weixin.qq.com）"))),
    },
    {
      title: "Figma",
      group: "嵌入",
      keywords: ["figma", "design", "sheji", "设计稿", "墨刀", "modao", "canva", "可画"],
      icon: <I.globe />,
      sub: ui("嵌入 Figma、墨刀、Canva 设计稿"),
      command: run((e) => e.chain().insertContent({ type: "embedBlock", attrs: { kind: "web", height: 480 } }).run()),
    },
    {
      title: "CodePen",
      group: "嵌入",
      keywords: ["codepen", "juejin", "码上掘金", "airtable", "金数据"],
      icon: <I.globe />,
      sub: ui("嵌入 CodePen、码上掘金、Airtable"),
      command: run((e) => e.chain().insertContent({ type: "embedBlock", attrs: { kind: "web" } }).run()),
    },
    {
      title: "HTML 块",
      group: "小组件",
      keywords: ["html", "widget", "htmlk", "xiaozujian", "小组件", "网页代码"],
      icon: <I.code />,
      sub: ui("在沙箱中运行自定义 HTML"),
      command: run((e) => e.chain().insertContent({ type: "embedBlock", attrs: { kind: "html", height: 260 } }).run()),
    },
    {
      title: "按钮",
      group: "小组件",
      keywords: ["button", "an", "anniu", "btn"],
      icon: <I.button />,
      sub: ui("点击后打开链接"),
      command: run((e) => e.chain().insertContent({ type: "buttonBlock" }).run()),
    },
    {
      title: "倒计时",
      group: "小组件",
      keywords: ["countdown", "timer", "djs", "daojishi"],
      icon: <I.timer />,
      sub: ui("实时显示距离截止的时间"),
      command: run((e) => e.chain().insertContent({ type: "countdownBlock" }).run()),
    },
    {
      title: "同步块",
      group: "高级",
      keywords: ["synced", "sync", "tbk", "tongbukuai", "tongbu"],
      icon: <I.sync />,
      sub: ui("引用并同步其它位置的内容块"),
      command: run((e) => {
        const clip = readSyncClip();
        e.chain().insertContent({ type: "syncedBlock", attrs: clip ? { docId: clip.docId, blockId: clip.blockId } : {} }).run();
      }),
    },
    {
      title: "局部模板",
      group: "高级",
      keywords: ["snippet", "template", "jbmb", "jubumuban", "muban", "模板"],
      icon: <I.template />,
      sub: ui("插入保存过的内容片段"),
      command: (editor, range) => {
        editor.chain().focus().deleteRange(range).run();
        openSnippetPicker(editor, editor.state.selection.from);
      },
    },
    {
      title: "日程",
      group: "小组件",
      keywords: ["event", "calendar", "meeting", "rc", "richeng", "日程卡片", "会议"],
      icon: <I.event />,
      sub: ui("时间、地点、参与人，可导入日历"),
      command: run((e) => e.chain().insertContent({ type: "eventBlock" }).run()),
    },
    {
      title: "OKR",
      group: "小组件",
      keywords: ["okr", "objective", "mubiao", "目标", "关键结果"],
      icon: <I.target />,
      sub: ui("目标与关键结果、进度"),
      command: run((e) => e.chain().insertContent({ type: "okrBlock" }).run()),
    },
    {
      title: "信息收集",
      group: "小组件",
      keywords: ["form", "survey", "xxsj", "xinxishouji", "问卷", "表单", "报名"],
      icon: <I.form />,
      sub: ui("在文档里收集回答，可导出 CSV"),
      command: run((e) => e.chain().insertContent({ type: "formBlock" }).run()),
    },
    {
      title: "投票",
      group: "小组件",
      keywords: ["poll", "vote", "tp", "toupiao"],
      icon: <I.poll />,
      sub: ui("单选、多选或匿名投票"),
      command: run((e) => e.chain().insertContent({ type: "pollBlock" }).run()),
    },
    ...widgets3Items(run),
    ...subpagesItems(run),
  ];
}


function insertDiagram(editor: Editor, code: string) {
  editor.chain().insertContent({ type: "codeBlock", attrs: { language: "mermaid" }, content: [{ type: "text", text: code }] }).run();
}

// 点击行首 “+” 打开的插入菜单：和 “/” 用同一份块定义，但带一个常驻搜索框。
// Titles are also command IDs in slashLayout and saved widget preferences.
// Localize the copy for rendering and search only, after resolving the command.
function displayCommand(item: MenuItem): MenuItem {
  return {
    ...item,
    title: ui(item.title),
    group: item.group ? ui(item.group) : undefined,
    keywords: [...item.keywords, item.title],
  };
}

const phoneInsert = new Map([
  ["一级标题", "标题 1"], ["任务", "待办事项"], ["分栏", "分栏"], ["表格", "表格"],
  ["公式", "公式"], ["日程", "日程卡片"], ["附件", "附件"], ["局部模板", "局部模板"],
]);

export function PhoneInsertMenu({ items, onPick, onClose }: {
  items: MenuItem[];
  onPick: (item: MenuItem) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = React.useState("");
  const term = query.toLowerCase().trim();
  const visible = term
    ? filterItems(items.map((it) => ({ ...it, keywords: [...(it.keywords ?? []), ui(phoneInsert.get(it.title) ?? it.title), ui(it.title)] })), term)
    : [...phoneInsert.keys()].flatMap((title) => items.find((item) => item.title === title) ?? []);
  return (
    <Modal className="pd-sheet pd-insert" onClose={onClose}>
      <header className="pd-header">
        <button className="pd-circle" title={ui("关闭")} onClick={onClose}><I.close size={21} /></button>
        <strong>{ui("插入内容")}</strong>
      </header>
      <label className="pd-search">
        <I.search size={18} />
        <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={ui("搜索内容块")} />
      </label>
      <div className="pd-scroll">
        <div className="pd-rows">
          {visible.map((item) => (
            <button className="pd-button" key={item.title} onClick={() => onPick(item)}>
              <span>{item.icon}</span>
              {ui(phoneInsert.get(item.title) ?? item.title)}
              {["分栏", "表格", "附件", "局部模板"].includes(item.title) && <I.chevronRight />}
            </button>
          ))}
        </div>
        {!visible.length && <p className="pd-empty">{ui("没有匹配的内容块")}</p>}
      </div>
    </Modal>
  );
}

export function InsertMenu({
  items,
  onPick,
  onClose,
}: {
  items: MenuItem[];
  onPick: (item: MenuItem) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = React.useState("");
  const listRef = React.useRef<ListRef | null>(null);
  const filtered = filterItems(items.map(displayCommand), query);
  // 行首菜单里正文转换由块手柄提供，优先展示最常用的插入操作。
  const visible = query ? filtered : filtered.filter((item) => item.title !== ui("正文"));
  return (
    <div className="insert-menu">
      <div className="insert-search">
        <I.search size={14} />
        <input
          autoFocus
          placeholder={ui("搜索内容块")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Escape") {
              e.preventDefault();
              onClose();
              return;
            }
            const handled = listRef.current?.onKeyDown({ event: e.nativeEvent });
            if (handled) {
              e.preventDefault();
              e.stopPropagation();
            }
          }}
        />
        <button className="icon-btn touch-close" title={ui("关闭插入菜单")} onClick={onClose}><I.close /></button>
      </div>
      <SuggestionMenuList
        ref={(r) => {
          listRef.current = r;
        }}
        items={visible}
        query={query}
        empty={ui("没有匹配的内容块")}
        command={onPick}
      />
    </div>
  );
}

// ---------- 「/」菜单：飞书的分组、顺序和叫法 ----------

// 飞书里的名称
const SLASH_RENAME: Record<string, string> = {
  正文: "文本",
  分割线: "分隔线",
  附件: "视频或文件",
  局部模板: "模板",
  链接卡片: "网页卡片",
  日期: "日期提醒",
  引用文档: "云文档",
  目录: "目录导航",
  词条: "词条助手",
  排版助手: "文字排版助手",
  "AI 生图": "即梦AI",
};

// 分组和组内顺序照飞书；「文档小组件」只列已添加的，末尾是「更多小组件」。
// 飞书的多维表格、Jira、群名片、知识库动态依赖飞书自己的产品，这里没有。
export const SLASH_LAYOUT: [string, string[]][] = [
  ["基础", ["文本", "一级标题", "二级标题", "三级标题", "有序列表", "无序列表", "代码块", "引用", "分隔线", "链接"]],
  ["常用", ["任务", "图片", "视频或文件", "表格", "分栏", "三栏", "高亮块", "同步块", "公式", "行内公式", "模板", "子文档"]],
  ["按钮", ["打开超链接", "创建副本", "关注文档更新"]],
  ["数据", ["电子表格", "引用表格数据"]],
  ["绘图", ["画板", "思维导图", "思维笔记", "流程图", "UML 图", "PlantUML"]],
  ["团队协作", ["人员", "云文档", "投票", "日期提醒", "信息收集", "日程", "会议议程", "OKR"]],
  ["文档管理", ["子页面列表"]],
  ["进阶", ["网页卡片", "订阅号文章", "倒计时", "四级标题", "五级标题", "六级标题"]],
  ["文档小组件", [...WIDGETS.map((w) => w.title), "更多小组件"]],
  ["内嵌网页", ["抖音", "哔哩哔哩", "优酷视频", "爱奇艺", "即梦AI", "Figma", "墨刀", "Canva", "码上掘金", "CodePen", "飞书问卷", "金数据", "Airtable", "百度地图", "高德地图", "网页"]],
];

// 内嵌网页：每个网站一项，插入后提示粘贴该网站的链接
const EMBED_SITES: [string, string[], number?][] = [
  ["抖音", ["douyin", "dy", "tiktok", "短视频"], 640],
  ["哔哩哔哩", ["bilibili", "bzhan", "b站", "blbl"]],
  ["优酷视频", ["youku", "yk"]],
  ["爱奇艺", ["iqiyi", "aqy"]],
  ["Figma", ["figma", "design", "设计稿"], 480],
  ["墨刀", ["modao", "md", "原型"], 480],
  ["Canva", ["canva", "可画", "kehua"], 480],
  ["码上掘金", ["juejin", "msjj", "code"]],
  ["CodePen", ["codepen", "code"]],
  ["飞书问卷", ["survey", "wenjuan", "问卷", "fswj"]],
  ["金数据", ["jinshuju", "jsj", "表单"]],
  ["Airtable", ["airtable"]],
  ["百度地图", ["baidu", "map", "bddt", "地图"]],
  ["高德地图", ["amap", "gaode", "map", "gddt", "地图"]],
];

function docIdOf(editor: Editor): string {
  const ext = editor.extensionManager.extensions.find((e) => e.name === "privateComments");
  return String((ext?.options as any)?.docId ?? new URLSearchParams(location.search).get("doc") ?? "");
}

// 只在「/」菜单里出现的飞书条目
function slashExtras(): MenuItem[] {
  const run = (fn: (e: Editor) => void) => (editor: Editor, range: Range) => {
    editor.chain().focus().deleteRange(range).run();
    fn(editor);
  };
  const button = (title: string, action: string, keywords: string[], sub: string): MenuItem => ({
    title,
    keywords: ["button", "anniu", "按钮", ...keywords],
    icon: <I.button />,
    sub,
    command: run((e) => e.chain().insertContent({ type: "buttonBlock", attrs: { text: ui(title), action, color: "l-blue" } }).run()),
  });
  return [
    button("打开超链接", "link", ["link", "url", "dkcljj", "chaolianjie"], ui("点击按钮后打开指定网页")),
    button("创建副本", "copy", ["copy", "duplicate", "cjfb", "fuben"], ui("点击按钮后为当前文档创建副本")),
    button("关注文档更新", "follow", ["follow", "subscribe", "gzwdgx", "guanzhu"], ui("点击按钮后关注本文档，有更新时收到通知")),
    {
      title: "子文档",
      keywords: ["subdoc", "child", "zwd", "ziwendang", "子页面"],
      icon: <I.doc />,
      sub: ui("在当前文档下新建子文档，并在正文插入它的链接"),
      command: (editor, range) => {
        editor.chain().focus().deleteRange(range).run();
        const at = editor.state.selection.from;
        api.createDoc({ parentId: docIdOf(editor), title: "" }).then(
          (d) => {
            if (editor.isDestroyed) return;
            editor.chain().focus().insertContentAt(Math.min(at, editor.state.doc.content.size), [{ type: "docMention", attrs: { id: d.id, title: "" } }, { type: "text", text: " " }]).run();
            toast(ui("已新建子文档"));
          },
          (err) => toast(err instanceof Error ? err.message : ui("新建失败"), "error"),
        );
      },
    },
    {
      title: "人员",
      keywords: ["person", "user", "mention", "ry", "renyuan", "@"],
      icon: <I.user />,
      sub: ui("@ 提及文档协作者"),
      command: run((e) => e.chain().insertContent("@").run()),
    },
    {
      title: "会议议程",
      keywords: ["agenda", "meeting", "hyyc", "huiyi", "yicheng", "会议"],
      icon: <I.event />,
      sub: ui("插入议程表：时间、议题、负责人"),
      command: run((e) => {
        const cell = (text: string, header = false) => ({
          type: header ? "tableHeader" : "tableCell",
          content: [{ type: "paragraph", content: text ? [{ type: "text", text }] : [] }],
        });
        const row = (cells: string[], header = false) => ({ type: "tableRow", content: cells.map((c) => cell(c, header)) });
        e.chain().insertContent([
          { type: "heading", attrs: { level: 3 }, content: [{ type: "text", text: ui("会议议程") }] },
          { type: "table", content: [row([ui("时间"), ui("议题"), ui("负责人")], true), row([ui("10 分钟"), "", ""]), row([ui("20 分钟"), "", ""]), row([ui("10 分钟"), "", ""])] },
        ]).run();
      }),
    },
    ...EMBED_SITES.map(([site, kw, height]): MenuItem => ({
      title: site,
      keywords: ["embed", "qianru", "嵌入", ...kw],
      icon: <I.globe />,
      sub: ui("粘贴{0}链接，在文档中直接查看", ui(site)),
      command: run((e) => e.chain().insertContent({ type: "embedBlock", attrs: { kind: "web", title: ui(site), ...(height ? { height } : {}) } }).run()),
    })),
  ];
}

/** 按飞书「/」菜单的分组和顺序排列；没有列入布局的条目放在最后「其他」里。 */
export function slashLayout(items: MenuItem[], removed: Set<string> = new Set()): MenuItem[] {
  const byTitle = new Map<string, MenuItem>();
  for (const it of items) byTitle.set(SLASH_RENAME[it.title] ?? it.title, { ...it, title: SLASH_RENAME[it.title] ?? it.title, grid: false });
  // 飞书把音视频合并在「视频或文件」里；按钮按「执行操作」分成三项
  const used = new Set<string>(["音视频", "按钮"]);
  const out: MenuItem[] = [];
  for (const [group, titles] of SLASH_LAYOUT) {
    for (const t of titles) {
      const it = byTitle.get(t);
      if (!it || used.has(t)) continue;
      used.add(t);
      if (group === "文档小组件" && removed.has(t)) continue;
      out.push({ ...it, group });
    }
  }
  for (const [t, it] of byTitle) if (!used.has(t)) out.push({ ...it, group: "其他" });
  return out;
}

// 文档顶栏 ⋯「文档小组件 ›」：小组件中心里的条目（和「/」菜单同一份命令），插在光标处
const NO_UPLOAD: InsertHelpers = {
  uploadImage: () => Promise.reject(new Error(ui("请在正文里用「/」上传"))),
  uploadFile: () => Promise.reject(new Error(ui("请在正文里用「/」上传"))),
};
export function docWidgetItems(): MenuItem[] {
  return slashLayout([...insertItems(NO_UPLOAD), ...slashExtras()]).filter((i) => WIDGETS.some((w) => w.title === i.title));
}
export function insertAtCursor(editor: Editor, item: MenuItem) {
  if (editor.isDestroyed) return;
  const at = editor.state.selection.from;
  item.command(editor, { from: at, to: at });
}

export function createSlashSuggestion(h: InsertHelpers): Partial<SuggestionOptions<MenuItem, MenuItem>> {
  // “/” 用飞书的分组命令列表，行首加号保留图标网格。
  const base = [...insertItems(h), ...slashExtras()];
  const more: MenuItem = {
    title: "更多小组件",
    keywords: ["widget", "gdxzj", "xiaozujian", "小组件", "管理小组件"],
    icon: <I.widget />,
    sub: ui("打开小组件中心，添加或移除小组件"),
    command: (editor, range) => {
      editor.chain().focus().deleteRange(range).run();
      const all = slashLayout(base);
      openWidgetCenter(all.filter((i) => WIDGETS.some((w) => w.title === i.title)), (item) => {
        if (editor.isDestroyed) return;
        const at = editor.state.selection.from;
        item.command(editor, { from: at, to: at });
      });
    },
  };
  const items = () => slashLayout([...base, more], removedWidgets());
  // Match multi-word names such as "/Open hyperlink". A space after an
  // unrelated slash still ends the suggestion instead of capturing prose.
  const phrases = slashLayout([...base, more])
    .map((item) => ui(item.title).toLowerCase())
    .filter((title) => title.includes(" "));
  return {
    char: "/",
    allowSpaces: true,
    startOfLine: false,
    items: ({ query }) => filterItems(items().map(displayCommand), query),
    render: renderSuggestionList(ui("没有匹配的内容块"), "slash-popup", true),
    command: ({ editor, range, props }) => (props as MenuItem).command(editor, range),
    decorationClass: "slash-query",
    decorationEmptyClass: "no-query",
    allow: ({ state, range }) => {
      // 代码块里不弹
      const $from = state.doc.resolve(range.from);
      if ($from.parent.type.name === "codeBlock") return false;
      const query = state.doc.textBetween(range.from + 1, range.to).toLowerCase();
      return !/\s/u.test(query) || (!query.startsWith(" ") && phrases.some((name) => name.includes(query)));
    },
  };
}

// "@"：日期、人、文档；"[[" 只列文档。
export function createMentionSuggestion(opts: {
  char: string;
  getDocs: () => { id: string; title: string; icon?: string }[];
  getPeople: () => { id: string; label: string }[];
  docsOnly?: boolean;
}): Partial<SuggestionOptions<MenuItem, MenuItem>> {
  const docItems = (): MenuItem[] =>
    opts.getDocs().map((d) => ({
      title: d.title || ui("未命名文档"),
      group: ui("文档"),
      keywords: [d.title, d.id],
      icon: d.icon ? <span className="sg-emoji">{d.icon}</span> : <I.docBlue />,
      command: (editor, range) => {
        editor
          .chain()
          .focus()
          .deleteRange(range)
          .insertContent([{ type: "docMention", attrs: { id: d.id, title: d.title } }, { type: "text", text: " " }])
          .run();
      },
    }));
  const dateItems = (): MenuItem[] => {
    const now = new Date();
    const mk = (title: string, add: number, kw: string[]): MenuItem => {
      const d = new Date(now);
      d.setDate(d.getDate() + add);
      return {
        title,
        group: ui("日期"),
        keywords: kw,
        sub: d.toLocaleDateString(uiLocale, { month: "short", day: "numeric", weekday: "short" }),
        icon: <I.calendar />,
        command: (editor, range) =>
          editor
            .chain()
            .focus()
            .deleteRange(range)
            .insertContent([{ type: "dateChip", attrs: { date: iso(d) } }, { type: "text", text: " " }])
            .run(),
      };
    };
    return [mk(ui("今天"), 0, ["today", "jt", "jintian", "date", "rq"]), mk(ui("明天"), 1, ["tomorrow", "mt", "mingtian"]), mk(ui("后天"), 2, ["ht", "houtian"]), mk(ui("下周"), 7, ["next week", "xz", "xiazhou"])];
  };
  const peopleItems = (): MenuItem[] =>
    opts.getPeople().map((p) => ({
      title: memberName(p),
      group: ui("人员"),
      keywords: [p.label, p.id],
      icon: <span className="sg-avatar">{memberName(p).slice(0, 1)}</span>,
      command: (editor, range) =>
        editor
          .chain()
          .focus()
          .deleteRange(range)
          .insertContent([{ type: "userMention", attrs: { id: p.id, label: p.label } }, { type: "text", text: " " }])
          .run(),
    }));
  return {
    char: opts.char,
    allowSpaces: opts.docsOnly,
    items: ({ query }) => {
      const all = opts.docsOnly ? docItems() : [...peopleItems(), ...dateItems(), ...docItems()];
      return filterItems(all, query).slice(0, 40);
    },
    render: renderSuggestionList(opts.docsOnly ? ui("没有找到文档") : ui("没有找到人员、日期或文档"), "mention-popup"),
    command: ({ editor, range, props }) => (props as MenuItem).command(editor, range),
  };
}
