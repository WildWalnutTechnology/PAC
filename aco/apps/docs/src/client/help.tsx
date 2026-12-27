import { ui, listSeparator } from "./i18n.js";
// 帮助中心（飞书「云文档功能更新日志」「云文档与浏览器或插件的兼容性说明」「解决 Chrome 扩展程序与文档的冲突」
// 「文档功能常见问题」「画板常见问题」）：右下角 ? →「帮助中心」；启动时检测浏览器兼容性，编辑时检测改动页面的扩展。

import React, { useEffect, useMemo, useState } from "react";
import { I } from "./icons.js";
import { Modal } from "./ui.js";
import "./help.css";

export type HelpTab = "docs" | "board" | "compat" | "changelog";
const TABS: { id: HelpTab; label: string }[] = [
  { id: "docs", label: ui("文档常见问题") },
  { id: "board", label: ui("画板常见问题") },
  { id: "compat", label: ui("浏览器兼容性") },
  { id: "changelog", label: ui("更新日志") },
];

const DOC_FAQ: [string, string][] = [
  [ui("如何只替换选中的文字？"), ui("先选中文字，按 Ctrl+Shift+H（Mac 用 ⌘⇧H），勾选「仅在选中范围内查找」。查找会临时展开折叠章节。若协作者改写了选区，请关闭后重新选择。")],
  [ui("怎么查找或复制一个章节？"), ui("点目录上的放大镜，输入标题关键词，收起的子标题也能找到。点标题前的箭头可以折叠正文。用标题左侧的块菜单选择「复制整个章节」，会连同下级标题和内容一起复制。")],
  [ui("如何查看文档里的所有任务？"), ui("点标题下的任务进度或「⋯ › 文档任务」。可按完成状态、负责人和逾期情况筛选，点任务名跳回原文。编辑模式下可以直接勾选，点任务旁的「⋯」能设置负责人和截止日期。输入 /任务 可在正文创建任务。")],
  [ui("文档会自动保存吗？"), ui("会。每次输入都会实时同步到云端，标题下方显示「已保存到云端」。离线时改动先存在本机，状态显示「已离线，改动会在重连后同步」，联网后自动上传。")],
  [ui("怎样查看分配给我的任务？"), ui("从主页或「文档任务」点「我的任务」，手机在文档库点「⋯ › 我的任务」。这里能按文档和任务名搜索，筛出今天到期、逾期或已完成的任务。点任务名打开原文，有编辑权限时可以直接勾选。")],
  [ui("怎样设置任务提醒？"), ui("在「我的任务」点任务旁的铃铛，选择时间并保存。提醒只在 PAC Docs 的通知里出现一次，改截止日期不会改变它。再点铃铛可以改期或取消。任务完成、改派或你不再能阅读原文时，提醒会取消。")],
  [ui("如何给评论附图并框选？"), ui("写公开评论时点「添加图片」，也可粘贴或拖入。点缩略图，在图上拖动框选，再点「完成标注」。也可以用方向键移动光标，按回车确定起点和终点。每条最多 4 张，共 10 MB。私有评论只支持文字。")],
  [ui("怎样找到一条讨论并请 Agent 帮忙？"), ui("在评论面板搜索原文、作者或回复，或筛选「@ 我的」「我参与的」。公开评论的「⋯」可复制讨论链接。在 PAC App 里，文档保存后可选「让 Agent 起草回复」，确认发送对话草稿后再查看建议。仅自己可见的批注不会交给 Agent。")],
  [ui("如何只收到与我相关的讨论？"), ui("在评论面板点「评论通知」，选「仅与我相关」。参与的讨论、提及和表情回应会继续提醒你。正文更新单独在「⋯ › 关注文档更新」里设置。点主页或文档的铃铛查看通知。")],
  [ui("同步块为什么不能编辑？"), ui("需要同时拥有当前文档和源文档的编辑权限。多人改动同一块时，先点「对照最新内容」，再决定保留哪一版。若同步失败，保留当前页面并点「重试」。取消同步还需要源文档的复制权限。")],
  [ui("误删了内容怎么找回？"), ui("有编辑权限时，从「⋯ › 历史记录」对照改动并恢复所选版本。预览后有新改动时，请先重新核对。恢复正文会保留评论的最新状态。删除整篇文档后，可从侧栏「回收站」恢复。")],
  [ui("为什么我不能编辑这篇文档？"), ui("可能是：① 你只有阅读权限（页面顶部会提示，可点「申请编辑权限」）；② 文档处于阅读模式（右上角模式按钮切回「编辑」）；③ 打开的是历史版本或命名版本。")],
  [ui("为什么我不能复制、导出或打印？"), ui("所有者在「权限设置」里限制了复制或导出，或文档密级为机密 / 绝密。菜单项会显示「无权限」，可以直接向所有者申请。")],
  [ui("怎样把文档发给别人？"), ui("点「分享」：添加协作者、设置链接分享范围，或复制链接；发给组织外的人可以开启「互联网上获得链接的人」并设置访问密码，也可以下载 Word / Markdown / PDF。")],
  [ui("怎样讨论一条修订？"), ui("点正文中的修订，选择「讨论修订」写下反馈。编辑者可接受或拒绝建议，讨论里会显示处理结果。处理修订后仍可继续回复。讨论结束时，再把评论标为已解决。")],
  [ui("怎么插入表格、画板、小组件？"), ui("在空行输入「/」打开插入菜单，或点行首的「+」。也可以直接粘贴 Markdown、网页链接（可转成链接卡片）和图片。")],
  [ui("支持哪些快捷键？"), ui("Markdown 语法（# 标题、- 列表、> 引用、{0} 代码块）都可以直接输入；完整列表见右下角 ?「快捷键」。", "```")],
  [ui("文档里的内容在哪里还能看到？"), ui("每篇文档都会镜像成 `~/文档` 下的 Markdown 文件，PAC 的 Agent 也可以通过 MCP 读写（写入带版本号，不会覆盖你的修改）。")],
  [ui("上传文件有大小限制吗？"), ui("图片和附件单个 10MB，音视频 50MB。")],
];

const BOARD_FAQ: [string, string][] = [
  [ui("为什么点画板里的图形没反应？"), ui("检查左上角工具栏是否选中了「选择」工具（箭头）；选中手型工具时只能拖动画布。在阅读模式下只能选中图形评论，不能修改。")],
  [ui("怎样在画板里评论某个图形？"), ui("选中图形后点右侧工具栏的「评论」。评论会挂在这个图形上，图形右上角出现标记，点标记即可查看。")],
  [ui("手机上怎么操作画板？"), ui("单指点选、拖动图形；双指拖动画布、捏合缩放。在工具栏选择便签、图形后点画布放置。")],
  [ui("怎么写思维笔记？"), ui("用 /思维笔记 从大纲开始，或输入 /思维导图。大纲中按 Enter 继续写，Tab 缩进，Shift + Tab 提升。切到导图后，Tab 新建子主题，Shift + Tab 插入父主题。")],
  [ui("画板可以导出吗？"), ui("画板菜单支持图片和 JSON。导图菜单可导入 FreeMind、Markdown 或文本，并导出 FreeMind、Markdown、PNG 和 SVG。大纲视图还可以导出大纲图片。")],
  [ui("怎样把流程图代码变成画板？"), ui("Mermaid 代码块右上角「转为画板」；也可以在画板里加载 JSON、插入图片、把 Markdown 列表转成思维导图。")],
  [ui("社区模板是什么？"), ui("在画板工具栏点「发布」，把画板（或选中的部分）发布为模板，所有人都能在「社区模板」里插入使用；只有发布者可以删除。")],
  [ui("画板内容太多变卡怎么办？"), ui("把内容拆到多个画板或分区，避免单个画板放入过多大图；关闭不用的手绘笔迹。")],
];

export interface ChangelogEntry {
  date: string;
  title: string;
  items: string[];
}
// 本应用的功能更新，新的在前。
export const CHANGELOG: ChangelogEntry[] = [
  {
    date: "2026-12-26",
    title: ui("文档问答、协作审阅与任务提醒"),
    items: [
      ui("评论可搜索、复制链接、添加表情和框选图片，也可让 Agent 起草回复"),
      ui("单条修订支持讨论，接受或拒绝后保留讨论与处理结果"),
      ui("「我的任务」汇总多篇文档里的待办，可设置个人提醒。主页通知能直接跳回讨论和任务"),
      ui("恢复历史版本和同步块写回都会核对最新修改，避免覆盖协作者的编辑"),
      ui("目录支持搜索和折叠子标题。查找、评论和任务能定位到收起的正文，替换可以限定选区"),
      ui("文档任务集中显示完成情况、负责人和截止日期，勾选后与正文同步"),
      ui("Markdown 和 Word 导出保留待审文字的原文，接受后才使用新文字"),
    ],
  },
  {
    date: "2026-12-25",
    title: ui("分享链接与复制"),
    items: [
      ui("「复制链接」给出能在浏览器打开的地址，并可显示二维码；还没有域名时，可复制在 PAC 对话里点开的链接"),
      ui("没有公开的文档，从浏览器打开链接时可以登录 PAC 查看"),
      ui("正文、表格、任务、高亮块、代码和图片复制到 Word、邮件等应用时保留样式；纯文本按行排列，表格可直接贴进 Excel"),
      ui("图片可以复制图片本身；粘贴带内嵌图片的内容时自动上传"),
      ui("阅读时全选只选正文；限制复制的文档，块菜单和代码块的复制也会提示无权限"),
      ui("粘贴文档链接自动显示为文档标题"),
    ],
  },
  {
    date: "2026-12-13",
    title: ui("分享与权限"),
    items: [
      ui("协作者（人和用户组）、链接分享（组织内 / 互联网）与访问密码、停止分享；文件夹的设置应用到子文档"),
      ui("所有者与批量转移、密级与水印、复制 / 导出 / 评论权限、申请权限与申请移动"),
      ui("敏感信息提示、存储空间管理、文档打开方式、快捷方式"),
    ],
  },
  {
    date: "2026-12-13",
    title: ui("画板与 AI"),
    items: [
      ui("画板图形评论、社区模板、移动端触屏操作"),
      ui("AI 速览、翻译、快译、AI 生图由 PAC Agent 完成并实时写回"),
      ui("词典、版本管理、剪存、网页链接卡片、子页面列表、自定义模板"),
    ],
  },
  {
    date: "2026-12-13",
    title: ui("协作与编辑"),
    items: [
      ui("修订模式（文字、格式、整块增删都可接受 / 拒绝）、私有评论、关注与通知"),
      ui("离线编辑、历史记录对比与还原、演示模式、双向链接"),
      ui("帮助中心：常见问题、浏览器兼容性与扩展检测、更新日志"),
    ],
  },
];

// ---------- 兼容性 ----------

export interface CompatResult {
  browser: string;
  version: number | null;
  supported: boolean;
  missing: string[];
}

// 飞书要求 Chrome / Edge 88+、Safari 14+、Firefox 78+；这里按功能检测，缺功能就提示。
export function checkCompat(): CompatResult {
  const ua = navigator.userAgent;
  const m = ua.match(/(Edg|Chrome|Firefox|Version)\/(\d+)/);
  const name = /Edg\//.test(ua) ? "Edge" : /Chrome\//.test(ua) ? "Chrome" : /Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : ui("未知浏览器");
  const version = m ? Number(m[2]) : null;
  const need: [string, () => boolean][] = [
    ["ResizeObserver", () => typeof ResizeObserver === "function"],
    ["structuredClone", () => typeof structuredClone === "function"],
    ["WebSocket", () => typeof WebSocket === "function"],
    ["IndexedDB / localStorage", () => { try { return typeof localStorage !== "undefined"; } catch { return false; } }],
    ["CSS :has()", () => typeof CSS !== "undefined" && CSS.supports?.("selector(:has(a))") === true],
    ["Array.prototype.at", () => typeof [].at === "function"],
  ];
  const missing = need.filter(([, ok]) => { try { return !ok(); } catch { return true; } }).map(([n]) => n);
  return { browser: name, version, supported: missing.length === 0, missing };
}

// ---------- 扩展冲突 ----------

const EXTENSIONS: { name: string; test: (root: HTMLElement) => boolean }[] = [
  { name: "Grammarly", test: (r) => !!document.querySelector("grammarly-desktop-integration, grammarly-extension") || r.hasAttribute("data-gramm") || !!r.querySelector("[data-gramm]") },
  { name: "LanguageTool", test: (r) => !!r.querySelector("[data-lt-tmp-id], lt-highlighter") || !!document.querySelector("lt-toolbar") },
  { name: ui("网页翻译（Google 翻译 / 沉浸式翻译等）"), test: (r) => document.documentElement.classList.contains("translated-ltr") || document.documentElement.classList.contains("translated-rtl") || !!r.querySelector("font[style*='vertical-align'], .immersive-translate-target-wrapper, [data-immersive-translate-walked]") },
  { name: ui("暗色模式扩展（Dark Reader 等）"), test: () => document.documentElement.hasAttribute("data-darkreader-scheme") || !!document.querySelector("style.darkreader") },
];

export function detectExtensions(root: HTMLElement | null): string[] {
  if (!root) return [];
  return EXTENSIONS.filter((e) => { try { return e.test(root); } catch { return false; } }).map((e) => e.name);
}

/** 编辑区被扩展改动时提示一次（飞书「解决 Chrome 扩展程序与文档的冲突」） */
export function useExtensionWatch(root: HTMLElement | null) {
  const [found, setFound] = useState<string[]>([]);
  useEffect(() => {
    if (!root) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const hit = detectExtensions(root);
        setFound((prev) => (hit.join() === prev.join() ? prev : hit));
      }, 300);
    };
    check();
    const mo = new MutationObserver(check);
    mo.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-gramm", "data-lt-tmp-id", "class"] });
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "data-darkreader-scheme"] });
    return () => {
      mo.disconnect();
      clearTimeout(timer);
    };
  }, [root]);
  return found;
}

export function ExtensionBanner({ names, onHelp, onClose }: { names: string[]; onHelp: () => void; onClose: () => void }) {
  if (!names.length) return null;
  return (
    <div className="help-banner warn" data-testid="extension-banner">
      <I.help size={14} />
      <span>{ui("检测到 {0} 正在修改编辑区，可能导致输入错乱或内容丢失。建议在此网站停用该扩展。", names.join(listSeparator))}</span>
      <button className="link-btn" onClick={onHelp}>{ui("查看解决办法")}</button>
      <button className="help-banner-close" aria-label={ui("关闭")} onClick={onClose}>✕</button>
    </div>
  );
}

export function CompatBanner({ onHelp }: { onHelp: () => void }) {
  const [res] = useState(checkCompat);
  const [closed, setClosed] = useState(() => {
    try { return sessionStorage.getItem("docs-compat-closed") === "1"; } catch { return false; }
  });
  if (res.supported || closed) return null;
  return (
    <div className="help-banner warn" data-testid="compat-banner">
      <I.help size={14} />
      <span>{ui("当前浏览器（{0}）版本较低，部分功能可能无法使用。建议升级到最新版 Chrome、Edge、Safari 或 Firefox。", [res.browser, res.version].filter(Boolean).join(" "))}</span>
      <button className="link-btn" onClick={onHelp}>{ui("详情")}</button>
      <button className="help-banner-close" aria-label={ui("关闭")} onClick={() => { setClosed(true); try { sessionStorage.setItem("docs-compat-closed", "1"); } catch {} }}>✕</button>
    </div>
  );
}

// ---------- 帮助中心 ----------

function Faq({ items, query }: { items: [string, string][]; query: string }) {
  const [open, setOpen] = useState<number | null>(0);
  const list = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.map((x, i) => [x, i] as const).filter(([[qq, a]]) => !q || qq.toLowerCase().includes(q) || a.toLowerCase().includes(q));
  }, [items, query]);
  if (!list.length) return <div className="muted help-empty">{ui("没有找到相关问题")}</div>;
  return (
    <div className="help-faq">
      {list.map(([[q, a], i]) => (
        <div key={i} className={`help-q ${open === i ? "open" : ""}`}>
          <button className="help-q-title" onClick={() => setOpen(open === i ? null : i)}>
            <span>{q}</span>
            <I.chevronDown size={12} />
          </button>
          {open === i && <div className="help-a">{a}</div>}
        </div>
      ))}
    </div>
  );
}

export function HelpCenter({ initial = "docs", onClose, extensions = [] }: { initial?: HelpTab; onClose: () => void; extensions?: string[] }) {
  const [tab, setTab] = useState<HelpTab>(initial);
  const [query, setQuery] = useState("");
  const compat = useMemo(checkCompat, []);
  return (
    <Modal title={ui("帮助中心")} onClose={onClose} width={620} className="help-center">
      <div className="help-tabs" role="tablist">
        {TABS.map((t) => (
          <button key={t.id} role="tab" aria-selected={tab === t.id} className={tab === t.id ? "active" : ""} onClick={() => { setTab(t.id); setQuery(""); }}>{t.label}</button>
        ))}
      </div>
      {(tab === "docs" || tab === "board") && (
        <>
          <input className="help-search" placeholder={ui("搜索问题")} value={query} onChange={(e) => setQuery(e.target.value)} />
          <Faq key={tab} items={tab === "docs" ? DOC_FAQ : BOARD_FAQ} query={query} />
        </>
      )}
      {tab === "compat" && (
        <div className="help-compat" data-testid="help-compat">
          <div className={`help-compat-status ${compat.supported ? "ok" : "bad"}`}>
            {compat.supported ? "✓" : "!"} {ui("当前浏览器：{0}", [compat.browser, compat.version].filter(Boolean).join(" "))} · {compat.supported ? ui("所有功能可用") : ui("缺少：{0}", compat.missing.join(listSeparator))}
          </div>
          <h4>{ui("支持的浏览器")}</h4>
          <ul>
            <li>{ui("Chrome / Edge 88 及以上")}</li>
            <li>{ui("Safari 14 及以上（macOS、iOS、iPadOS）")}</li>
            <li>{ui("Firefox 78 及以上")}</li>
            <li>{ui("PAC App 内置窗口")}</li>
          </ul>
          <h4>{ui("浏览器扩展")}</h4>
          <p>{ui("语法检查（Grammarly、LanguageTool）、网页翻译、暗色模式等扩展会直接改写编辑区的内容，可能导致输入错乱、光标跳动或内容丢失。")}</p>
          <div className={`help-compat-status ${extensions.length ? "bad" : "ok"}`} data-testid="help-extensions">
            {extensions.length ? ui("! 检测到：{0}", extensions.join(listSeparator)) : ui("✓ 当前页面没有检测到改写编辑区的扩展")}
          </div>
          <p>{ui("解决办法：在浏览器扩展管理里，把这些扩展设置为「在此网站上停用」，或使用无痕窗口打开文档；网页翻译请改用文档 ⋯「翻译」。")}</p>
        </div>
      )}
      {tab === "changelog" && (
        <div className="help-changelog" data-testid="help-changelog">
          {CHANGELOG.map((e) => (
            <div key={e.title} className="help-log">
              <div className="help-log-head"><span className="help-log-date">{e.date}</span><b>{e.title}</b></div>
              <ul>{e.items.map((x, i) => <li key={i}>{x}</li>)}</ul>
            </div>
          ))}
        </div>
      )}
    </Modal>
  );
}
