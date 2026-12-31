import { msg } from "gt-react";
import type { CatalogApp } from "@t3tools/pac-contracts";
import type { MessageResolver } from "~/i18n/messages";

// Match the shipped description as well as the ID. An administrator may have
// replaced the text, or an installed version may describe different features.
const descriptions = [
  [
    "catalog.1password",
    {
      source:
        "1Password 密码管理器的网页版。它运行在 1Password 自己的服务器上，PAC 只放一个入口：点开后在浏览器里登录你的 1Password 账号。",
      label: msg(
        "Open the 1Password website in your browser and sign in to your account. 1Password hosts the service.",
      ),
    },
  ],
  [
    "catalog.baserow",
    {
      source: "在云电脑上管理关联表、视图和数据库。桌面窗口打开 Baserow，数据保存在本机。",
      label: msg(
        "Manage linked tables, views and databases in Baserow. Your data stays on the cloud computer.",
      ),
    },
  ],
  [
    "catalog.dify",
    {
      source:
        "Dify：可视化搭建 AI 工作流、知识库和聊天应用。十个容器，至少要 4 GB 内存；模型用你自己的密钥。",
      label: msg(
        "Build AI workflows, knowledge bases and chat apps visually. Requires ten containers, at least 4 GB of memory and your own model keys.",
      ),
    },
  ],
  [
    "catalog.excalidraw",
    {
      source: "手绘风格的白板，画草图、流程图和架构图。",
      label: msg("Draw sketches, flowcharts and architecture diagrams on a hand-drawn whiteboard."),
    },
  ],
  [
    "catalog.freshrss",
    {
      source: "订阅博客、新闻和项目动态，按主题分类阅读，自动同步新文章。",
      label: msg(
        "Follow blogs, news and project updates. Organize feeds by topic and sync new articles automatically.",
      ),
    },
  ],
  [
    "catalog.it-tools",
    {
      source:
        "开发者常用的小工具合集：编码转换、哈希、UUID、JSON 格式化、正则测试等，全部在本地运行。",
      label: msg(
        "Run developer tools locally for encoding, hashing, UUID generation, JSON formatting, regular expression testing and more.",
      ),
    },
  ],
  [
    "catalog.jupyter",
    {
      source:
        "JupyterLab：写 Python 笔记本、跑数据分析。登录由 PAC 的应用网关负责，笔记本本身不再要令牌。",
      label: msg(
        "Write Python notebooks and analyze data in JupyterLab. The PAC app gateway handles sign-in without a separate notebook token.",
      ),
    },
  ],
  [
    "catalog.libreoffice",
    {
      source:
        "LibreOffice 办公套件：表格、文档和演示，能打开和保存 Excel、Word、PPT 文件。真正的 Linux 桌面软件，在窗口里直接用。",
      label: msg(
        "Open and save Excel, Word and PowerPoint files using the LibreOffice desktop suite running on Linux.",
      ),
    },
  ],
  [
    "catalog.n8n",
    {
      source:
        "工作流自动化：把网页服务、表格、消息串成自动跑的流程。自带 PostgreSQL 存流程和执行记录。",
      label: msg(
        "Automate workflows across web services, spreadsheets and messaging apps. PostgreSQL stores workflows and run history.",
      ),
    },
  ],
  [
    "catalog.open-design",
    {
      source:
        "制作原型和幻灯片，在输入框中选择这台电脑的 CLI 和模型，默认使用 PACLI。图片和视频通过 PAC Router 生成，支持图生图、首尾帧、多素材参考和视频续写。",
      label: msg(
        "Build prototypes and slides with a local CLI and model. PACLI is the default. Generate images and videos with PAC Router using reference assets, start and end frames or video extensions.",
      ),
    },
  ],
  [
    "catalog.open-webui",
    {
      source:
        "给模型一个聊天界面：接 OpenAI 兼容接口或本机的 Ollama，带对话记录、知识库和多人账号。",
      label: msg(
        "Chat with models through an OpenAI-compatible API or local Ollama. Includes conversation history, a knowledge base and multiple user accounts.",
      ),
    },
  ],
  [
    "catalog.opentv",
    {
      source:
        "在画布上编排分镜、制作短剧和剪辑视频。首页、导演助手和文字节点可选择本机 CLI 和对应模型。导演助手优先使用 PACLI。图片和视频支持 PAC Router、多素材参考、视频续写和抽帧审片。",
      label: msg(
        "Plan storyboards, make short dramas and edit videos. Choose a local CLI and model for the director assistant and text nodes. Use PAC Router for images and videos, reference assets, video extensions and frame review.",
      ),
    },
  ],
  [
    "catalog.vaultwarden",
    {
      source:
        "密码库：兼容 Bitwarden 客户端的自托管服务，账号、密码和两步验证码存在你自己的电脑上。",
      label: msg(
        "Keep accounts, passwords and two-factor codes on your own computer in a self-hosted vault compatible with Bitwarden clients.",
      ),
    },
  ],
  [
    "pac.board",
    {
      source:
        "画板、流程图和思维笔记。Agent 可按大纲生成导图、修改主题和导出图片、XMind、FreeMind、OPML 或 Markdown。",
      label: msg(
        "Create whiteboards, flowcharts and outline notes. Agents can turn outlines into mind maps, edit topics and export images, XMind, FreeMind, OPML or Markdown files.",
      ),
    },
  ],
  [
    "pac.board",
    {
      source: "画板：白板、流程图和思维导图，Agent 可以画图形、连线、生成导图和导出图片。",
      label: msg(
        "Sketch on a whiteboard, build flowcharts and create mind maps. Agents can draw shapes, connect them and export images.",
      ),
    },
  ],
  [
    "pac.calendar",
    {
      source:
        "日历：区分我的待办和 Agent 待办，按天回顾完成记录和提交的 PR。Agent 可以按时间段读、建、改、删日程，接下来的安排显示在桌面上。",
      label: msg(
        "See your tasks and agent tasks separately. Browse completed work and pull requests by day. Agents can read, create, edit and delete calendar events. Upcoming events appear on the desktop.",
      ),
    },
  ],
  [
    "pac.calendar",
    {
      source:
        "日历：你和 Agent 共用的日程。Agent 可以按时间段读、建、改、删日程，接下来的安排显示在桌面上。",
      label: msg(
        "Manage your schedule with an agent. Agents can read, create, edit and delete events. Upcoming events appear on the desktop.",
      ),
    },
  ],
  [
    "pac.docs",
    {
      source:
        "在 PAC Docs 中共同撰写文档、讨论和跟进任务。支持块编辑、斜杠插入、表格、公式、附件、分栏、目录、查找替换、评论、修订、历史版本和 Word、Markdown 导入导出。选中文字即可询问 PAC Agent，逐条接受或拒绝修改建议。",
      label: msg(
        "Write, discuss and track tasks together in PAC Docs. Use blocks, slash commands, tables, equations, attachments, columns, a table of contents, find and replace, comments, suggestions and version history. Import and export Word and Markdown files. Select text to ask PAC Agent and accept or reject each suggested change.",
      ),
    },
  ],
  [
    "pac.docs",
    {
      source:
        "PAC Docs：和团队一起撰写文档、添加评论，随时查看历史版本。支持块菜单、斜杠插入、@日期/人/文档、公式、附件、分栏、标题折叠、目录、划词评论与全文评论、点赞、封面图标、模板、收藏、回收站、查找替换、历史版本，多人实时协同；Agent 可按内容块增删改、评论、导入导出 DOCX/Markdown。",
      label: msg(
        "Write and comment together in real time. Use templates, block menus, mentions, equations and version history. Agents can edit blocks, comment, and import or export DOCX and Markdown.",
      ),
    },
  ],
  [
    "pac.everything",
    {
      source:
        "即时搜索 PAC 桌面、文稿、下载、媒体和 Linux 应用共享文件夹。支持 Everything 搜索语法、筛选器、书签和文件列表。",
      label: msg(
        "Search your PAC desktop, documents, downloads, media and shared Linux app folders with Everything filters, bookmarks and file lists.",
      ),
    },
  ],
  [
    "pac.paper",
    {
      source:
        "PAC Design 支持 Flex 和网格自动布局、组件与插槽、响应式预览、SVG 路径编辑、PAC Router 生图、Paper 着色器、动效与视频导出，Agent 可通过 MCP 编辑和检查设计。",
      label: msg(
        "PAC Design supports automatic Flex and Grid layouts, components and slots, responsive previews, SVG path editing, image generation with PAC Router, Paper shaders, animation and video export. Agents can edit and review designs via MCP.",
      ),
    },
  ],
  [
    "pac.paper",
    {
      source:
        "PAC Design 设计画布：支持 HTML/CSS 导入与代码导出、官方 Paper 着色器、图层动效、Flex/Grid 布局、设计 Token 与实时 MCP 协作。",
      label: msg(
        "Import HTML and CSS, export code, and design with Paper shaders, layer animations, Flex and Grid layouts, design tokens and live MCP collaboration.",
      ),
    },
  ],
  [
    "pac.art",
    {
      source:
        "PAC Art · 用自己的 Agent 策划画面，按 ACO 的图像和视频设置生成素材，在无限画布中排版、改图和导出作品。",
      label: msg(
        "Plan designs with your own Agent and generate images and videos using your ACO settings. Arrange, edit and export your work on an infinite canvas.",
      ),
    },
  ],
  [
    "pac.sheets",
    {
      source:
        "在 PAC 中协作编辑表格，用公式、透视表和跨表图表分析数据。支持 536 个函数与动态数组、智能填充、彩色下拉列表、复选框、筛选视图、条件格式、迷你图、图片与附件、评论、保护范围和版本恢复。可预览 PAC 文件，导入 Excel、ODS、Numbers 和文本表格，导出 XLSX、ODS、CSV、TSV 与图片。Agent 可按范围读写、预览批量修改、筛选排序和生成报表。",
      label: msg(
        "Collaborate in PAC Sheets and analyze data with formulas, pivot tables and charts across sheets. Use 536 functions, dynamic arrays, smart fill, color-coded dropdowns, checkboxes, filter views, conditional formatting, sparklines, images, attachments, comments, protected ranges and version recovery. Preview PAC files, import Excel, ODS, Numbers and text tables, and export XLSX, ODS, CSV, TSV and images. Agents can read and write ranges, preview bulk changes, filter, sort and generate reports.",
      ),
    },
  ],
  [
    "pac.sheets",
    {
      source:
        "PAC Sheets：和团队一起编辑表格，用公式分析数据、用图表展示结果。支持 536 个函数与动态数组、数字格式、边框合并、冻结、筛选排序、条件格式、数据透视表、行列分组、下拉列表与复选框、图表、单元格图片与浮动图片、评论与 @人、单元格内局部格式、文字方向、筛选视图、查找替换、删除重复项、分列、保护范围、历史版本、模板、XLSX/CSV 导入导出、深色模式，多人同时编辑；Agent 可按范围读写、改格式、排序筛选、建图表。",
      label: msg(
        "Work together on spreadsheets with 536 functions, dynamic arrays, charts, pivot tables, filters, protected ranges and version history. Import or export XLSX and CSV. Agents can edit ranges, format cells and create charts.",
      ),
    },
  ],
  [
    "pac.slides",
    {
      source:
        "制作和放映 PowerPoint 演示文稿。编辑版式、文字、图形、图表和备注，设置切换与动画，存成 PPTX 或导出 PDF。",
      label: msg(
        "Create and present PowerPoint slides. Edit layouts, text, shapes, charts and notes, add transitions and animations, then save as PPTX or export to PDF.",
      ),
    },
  ],
  [
    "pac.vlc",
    {
      source: "播放 PAC 文件和网络串流，管理播放列表、字幕、音视频轨道、播放速度和转换任务。",
      label: msg(
        "Play files and network streams. Manage playlists, subtitles, audio and video tracks, playback speed and conversions.",
      ),
    },
  ],
] as const;

const features = new Map([
  [
    "catalog.dify",
    {
      headline: {
        source: "把 AI 工作流，\n搭在你自己的电脑上",
        label: msg("Build AI workflows on your own computer"),
      },
      body: {
        source: "Dify 一键部署到工作电脑，\n知识库和工作流都存在你的磁盘里。",
        label: msg(
          "Install Dify in one click. Store workflows and knowledge bases on your own disk.",
        ),
      },
    },
  ],
  [
    "catalog.libreoffice",
    {
      headline: {
        source: "Linux 桌面软件，也能装进 PAC",
        label: msg("Run Linux desktop apps in PAC"),
      },
      body: {
        source:
          "LibreOffice 在你的云电脑上运行，画面传到这个窗口。表格、文档、演示，一个应用都有。",
        label: msg(
          "Use LibreOffice for documents, spreadsheets and presentations right here on your cloud computer.",
        ),
      },
    },
  ],
  [
    "catalog.open-webui",
    {
      headline: {
        source: "你自己的 AI 聊天界面，\n跑在你的工作电脑上",
        label: msg("Your own AI chat on your computer"),
      },
      body: {
        source: "Open WebUI 一键部署到工作电脑，\n对话和知识库都留在你自己的磁盘里。",
        label: msg(
          "Install Open WebUI in one click. Conversations and knowledge bases stay on your own disk.",
        ),
      },
    },
  ],
]);

export function localizedEntry(entry: CatalogApp, m: MessageResolver): CatalogApp {
  const known = descriptions.find(
    ([id, copy]) => id === entry.id && copy.source === entry.description,
  )?.[1];
  const feature = features.get(entry.id);
  const description = known ? m(known.label) : entry.description;
  const featured =
    entry.featured &&
    feature &&
    entry.featured.headline === feature.headline.source &&
    entry.featured.body === feature.body.source
      ? { headline: m(feature.headline.label), body: m(feature.body.label) }
      : entry.featured;
  if (description === entry.description && featured === entry.featured) return entry;
  return { ...entry, description, ...(featured ? { featured } : {}) };
}
