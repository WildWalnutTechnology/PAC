import { ui, uiLocale } from "./i18n.js";
// 静态数据：表情、封面、色板、模板。

import type React from "react";

export const EMOJI_GROUPS: { name: string; list: string[] }[] = [
  {
    name: ui("常用"),
    list: ["📄", "📝", "📌", "📎", "📚", "📖", "📒", "📕", "📗", "📘", "📙", "🗂️", "📁", "🗃️", "📊", "📈", "📉", "🧾", "📋", "🗓️", "📅", "⏰", "💡", "🔥", "⭐", "✅", "❗", "❓", "⚠️", "🚀", "🎯", "🏆"],
  },
  {
    name: ui("表情"),
    list: ["😀", "😃", "😄", "😁", "😆", "😅", "🤣", "😂", "🙂", "😉", "😊", "😇", "🥰", "😍", "🤩", "😘", "😋", "😛", "🤔", "🤨", "😐", "😶", "🙄", "😏", "😴", "😎", "🤓", "🧐", "😕", "😟", "😮", "😲", "😳", "🥺", "😢", "😭", "😤", "😡", "🤯", "🥳"],
  },
  {
    name: ui("手势"),
    list: ["👍", "👎", "👌", "✌️", "🤞", "🤟", "🤘", "👏", "🙌", "👐", "🤝", "🙏", "💪", "👀", "🧠", "❤️", "🧡", "💛", "💚", "💙", "💜", "🖤", "🤍", "💯"],
  },
  {
    name: ui("物品"),
    list: ["💻", "🖥️", "⌨️", "🖱️", "📱", "☎️", "📷", "🎥", "🔍", "🔒", "🔑", "🔧", "🔨", "⚙️", "🧪", "🧬", "🧭", "📦", "🎁", "🎈", "🎉", "🎨", "🎬", "🎵", "🎮", "🧩", "☕", "🍵", "🍰", "🍎"],
  },
  {
    name: ui("自然"),
    list: ["🌱", "🌿", "🍀", "🌲", "🌳", "🌴", "🌵", "🌷", "🌸", "🌹", "🌻", "🌼", "🍁", "🍂", "🌍", "🌙", "☀️", "⛅", "🌈", "❄️", "🌊", "🐱", "🐶", "🦊", "🐼", "🐧", "🐝", "🦋", "🐳", "🐞"],
  },
  {
    name: ui("符号"),
    list: ["✔️", "❌", "⭕", "🔴", "🟠", "🟡", "🟢", "🔵", "🟣", "⚫", "⚪", "🟥", "🟧", "🟨", "🟩", "🟦", "🟪", "⬛", "🔶", "🔷", "➡️", "⬅️", "⬆️", "⬇️", "🔁", "➕", "➖", "✳️", "♻️", "🆕", "🆗", "🔔"],
  },
];

// 文档只保存稳定的图名，构建后由 Vite 解析带哈希的完整图和缩略图地址。
export const COVER_ART = [
  { id: "flight", title: ui("云间纸飞机") },
  { id: "coast", title: ui("松林海湾") },
  { id: "forms", title: ui("棱镜光影") },
  { id: "summit", title: ui("日照雪山") },
  { id: "orbit", title: ui("星环漫游") },
  { id: "reading", title: ui("午后书桌") },
  { id: "dusk", title: ui("暮色湖畔") },
].map(({ id, title }) => ({
  cover: `art:${id}`,
  title,
  image: new URL(`./covers/${id}.webp`, import.meta.url).href,
  thumbnail: new URL(`./covers/${id}-small.webp`, import.meta.url).href,
}));

export const COVER_PRESETS = [
  "linear-gradient(120deg, #a1c4fd 0%, #c2e9fb 100%)",
  "linear-gradient(120deg, #84fab0 0%, #8fd3f4 100%)",
  "linear-gradient(120deg, #fccb90 0%, #d57eeb 100%)",
  "linear-gradient(120deg, #f6d365 0%, #fda085 100%)",
  "linear-gradient(120deg, #e0c3fc 0%, #8ec5fc 100%)",
  "linear-gradient(120deg, #43e97b 0%, #38f9d7 100%)",
  "linear-gradient(120deg, #fa709a 0%, #fee140 100%)",
  "linear-gradient(120deg, #30cfd0 0%, #330867 100%)",
  "linear-gradient(120deg, #667eea 0%, #764ba2 100%)",
  "linear-gradient(120deg, #ff9a9e 0%, #fecfef 100%)",
  "linear-gradient(120deg, #3370ff 0%, #61c1ff 100%)",
  "linear-gradient(160deg, #1f2329 0%, #4e5969 100%)",
];

export function coverStyle(cover?: string, y = 50, size: "image" | "thumbnail" = "image"): React.CSSProperties | null {
  if (!cover) return null;
  const m = cover.match(/^gradient:(\d+)$/);
  if (m) return { background: COVER_PRESETS[Number(m[1]) % COVER_PRESETS.length] };
  const src = cover.startsWith("art:") ? COVER_ART.find((item) => item.cover === cover)?.[size] : cover;
  if (!src) return { background: COVER_PRESETS[0] };
  return { backgroundImage: `url("${src}")`, backgroundSize: "cover", backgroundPosition: `center ${y}%` };
}

// 飞书色板：字体颜色 7 + 背景 2 行×7。
export const FONT_COLORS = [
  { name: ui("灰色"), value: "#8f959e" },
  { name: ui("红色"), value: "#f54a45" },
  { name: ui("橙色"), value: "#ff8800" },
  { name: ui("黄色"), value: "#dc9b04" },
  { name: ui("绿色"), value: "#2ea121" },
  { name: ui("蓝色"), value: "#245bdb" },
  { name: ui("紫色"), value: "#6425d0" },
];
export const BG_COLORS_LIGHT = [
  { name: ui("浅灰"), value: "#eff0f1" },
  { name: ui("浅红"), value: "#fde2e2" },
  { name: ui("浅橙"), value: "#feead2" },
  { name: ui("浅黄"), value: "#ffffcc" },
  { name: ui("浅绿"), value: "#d9f5d6" },
  { name: ui("浅蓝"), value: "#e1eaff" },
  { name: ui("浅紫"), value: "#ece2fe" },
];
export const BG_COLORS_DARK = [
  { name: ui("灰"), value: "#bbbfc4" },
  { name: ui("红"), value: "#fbbfbc" },
  { name: ui("橙"), value: "#fed4a4" },
  { name: ui("黄"), value: "#f8e6ab" },
  { name: ui("绿"), value: "#b7edb1" },
  { name: ui("蓝"), value: "#bacefd" },
  { name: ui("紫"), value: "#cdb2fa" },
];

export const CALLOUT_COLORS = ["yellow", "orange", "red", "green", "blue", "purple", "gray"] as const;

export const CODE_LANGS: [string, string][] = [
  ["plaintext", ui("纯文本")],
  ["bash", "Bash"],
  ["c", "C"],
  ["cpp", "C++"],
  ["csharp", "C#"],
  ["css", "CSS"],
  ["diff", "Diff"],
  ["go", "Go"],
  ["xml", "HTML/XML"],
  ["java", "Java"],
  ["javascript", "JavaScript"],
  ["json", "JSON"],
  ["kotlin", "Kotlin"],
  ["lua", "Lua"],
  ["makefile", "Makefile"],
  ["markdown", "Markdown"],
  ["mermaid", ui("Mermaid 绘图")],
  ["plantuml", "PlantUML"],
  ["objectivec", "Objective-C"],
  ["perl", "Perl"],
  ["php", "PHP"],
  ["python", "Python"],
  ["r", "R"],
  ["ruby", "Ruby"],
  ["rust", "Rust"],
  ["scss", "SCSS"],
  ["shell", "Shell"],
  ["sql", "SQL"],
  ["swift", "Swift"],
  ["typescript", "TypeScript"],
  ["yaml", "YAML"],
];

const colon = uiLocale === "zh" || uiLocale === "ja" ? "：" : uiLocale === "fr" ? " : " : ": ";
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

export interface Template {
  id: string;
  name: string;
  desc: string;
  icon: string;
  cover?: string;
  markdown: () => string;
}

export const TEMPLATES: Template[] = [
  {
    id: "blank",
    name: ui("空白文档"),
    desc: ui("从零开始"),
    icon: "📄",
    markdown: () => "",
  },
  {
    id: "meeting",
    name: ui("会议纪要"),
    desc: ui("议程、讨论、结论与待办"),
    icon: "🗓️",
    cover: "art:flight",
    markdown: () => `:::callout{emoji="📅" color="blue"}
**${ui("会议时间")}**${colon}${today()}　**${ui("地点")}**${colon}　**${ui("记录人")}**${colon}
:::

## ${ui("参会人")}

-

## ${ui("会议议程")}

1.
2.

## ${ui("讨论内容")}

### ${ui("议题一")}



### ${ui("议题二")}



## ${ui("会议结论")}

-

## ${ui("待办事项")}

- [ ] ${ui("事项一（负责人 / 截止时间）")}
- [ ] ${ui("事项二（负责人 / 截止时间）")}
`,
  },
  {
    id: "weekly",
    name: ui("周报"),
    desc: ui("本周进展、问题与下周计划"),
    icon: "📊",
    cover: "art:coast",
    markdown: () => `:::callout{emoji="💡" color="green"}
${ui("汇报周期：{0} 所在周", today())}
:::

## ${ui("本周完成")}

| ${ui("事项")} | ${ui("进展")} | ${ui("备注")} |
| --- | --- | --- |
|  |  |  |
|  |  |  |

## ${ui("遇到的问题与风险")}

-

## ${ui("下周计划")}

- [ ]
- [ ]

## ${ui("需要的支持")}

-
`,
  },
  {
    id: "prd",
    name: ui("产品需求文档"),
    desc: ui("背景、目标、需求与验收标准"),
    icon: "🎯",
    cover: "art:forms",
    markdown: () => `| ${ui("文档状态")} | ${ui("负责人")} | ${ui("更新时间")} |
| --- | --- | --- |
| ${ui("草稿")} |  | ${today()} |

## ${ui("一、背景")}

:::callout{emoji="❓" color="yellow"}
${ui("为什么要做这件事？现状有什么问题？")}
:::

## ${ui("二、目标")}

- **${ui("业务目标")}**${colon}
- **${ui("用户目标")}**${colon}

## ${ui("三、需求说明")}

### ${ui("3.1 用户场景")}



### ${ui("3.2 功能清单")}

| ${ui("模块")} | ${ui("功能")} | ${ui("优先级")} | ${ui("说明")} |
| --- | --- | --- | --- |
|  |  | P0 |  |
|  |  | P1 |  |

## ${ui("四、验收标准")}

- [ ]
- [ ]

## ${ui("五、上线计划")}

1.
`,
  },
  {
    id: "project",
    name: ui("项目计划"),
    desc: ui("里程碑、分工与风险"),
    icon: "🚀",
    cover: "art:summit",
    markdown: () => `## ${ui("项目概述")}

:::callout{emoji="🎯" color="blue"}
${ui("一句话描述项目目标与预期收益。")}
:::

## ${ui("里程碑")}

| ${ui("阶段")} | ${ui("内容")} | ${ui("负责人")} | ${ui("截止日期")} | ${ui("状态")} |
| --- | --- | --- | --- | --- |
| M1 |  |  |  | ${ui("未开始")} |
| M2 |  |  |  | ${ui("未开始")} |
| M3 |  |  |  | ${ui("未开始")} |

## ${ui("分工")}

- **${ui("产品")}**${colon}
- **${ui("设计")}**${colon}
- **${ui("研发")}**${colon}
- **${ui("测试")}**${colon}

## ${ui("风险与对策")}

| ${ui("风险")} | ${ui("影响")} | ${ui("对策")} |
| --- | --- | --- |
|  |  |  |

## ${ui("参考资料")}

-
`,
  },
  {
    id: "okr",
    name: "OKR",
    desc: ui("目标与关键结果"),
    icon: "🏆",
    cover: "art:orbit",
    markdown: () => `## O1${colon}

- **KR1**${colon}
- **KR2**${colon}
- **KR3**${colon}

## O2${colon}

- **KR1**${colon}
- **KR2**${colon}

---

:::callout{emoji="📌" color="orange"}
${ui("每周更新进度，月底复盘。")}
:::
`,
  },
  {
    id: "reading",
    name: ui("读书笔记"),
    desc: ui("摘录、思考与行动"),
    icon: "📚",
    cover: "art:reading",
    markdown: () => `| ${ui("书名")} | ${ui("作者")} | ${ui("阅读日期")} |
| --- | --- | --- |
|  |  | ${today()} |

## ${ui("核心观点")}

>

## ${ui("精彩摘录")}

-

## ${ui("我的思考")}



## ${ui("行动清单")}

- [ ]
`,
  },
  {
    id: "retro",
    name: ui("复盘总结"),
    desc: ui("回顾目标、评估结果、分析原因"),
    icon: "🔁",
    cover: "art:dusk",
    markdown: () => `## ${ui("回顾目标")}



## ${ui("评估结果")}

| ${ui("亮点")} | ${ui("不足")} |
| --- | --- |
|  |  |

## ${ui("分析原因")}



## ${ui("总结经验")}

:::callout{emoji="💡" color="yellow"}
${ui("下次我们会继续做 / 停止做 / 开始做：")}
:::

-
`,
  },
  {
    id: "daily",
    name: ui("日报"),
    desc: ui("今日完成、明日计划与需要协助"),
    icon: "📝",
    cover: "art:coast",
    markdown: () => `**${ui("日期")}**${colon}${today()}

## ${ui("今日完成")}

- [x]

## ${ui("明日计划")}

- [ ]

## ${ui("需要协助")}

-
`,
  },
  {
    id: "techspec",
    name: ui("技术方案"),
    desc: ui("背景、方案设计、接口与上线计划"),
    icon: "🛠️",
    cover: "art:forms",
    markdown: () => `| ${ui("作者")} | ${ui("评审人")} | ${ui("状态")} | ${ui("更新时间")} |
| --- | --- | --- | --- |
|  |  | ${ui("设计中")} | ${today()} |

## ${ui("背景与目标")}



## ${ui("方案设计")}

### ${ui("整体架构")}



### ${ui("核心流程")}



## ${ui("接口与数据")}

| ${ui("接口")} | ${ui("说明")} | ${ui("请求")} | ${ui("响应")} |
| --- | --- | --- | --- |
|  |  |  |  |

## ${ui("风险与备选方案")}

-

## ${ui("上线计划")}

- [ ] ${ui("开发")}
- [ ] ${ui("测试")}
- [ ] ${ui("灰度")}
- [ ] ${ui("全量")}
`,
  },
  {
    id: "postmortem",
    name: ui("故障复盘"),
    desc: ui("影响、时间线、根因与改进措施"),
    icon: "🚨",
    cover: "art:dusk",
    markdown: () => `:::callout{emoji="⚠️" color="red"}
**${ui("故障等级")}**${colon}　**${ui("影响范围")}**${colon}　**${ui("持续时间")}**${colon}
:::

## ${ui("故障时间线")}

| ${ui("时间")} | ${ui("事件")} |
| --- | --- |
|  | ${ui("发现问题")} |
|  | ${ui("定位原因")} |
|  | ${ui("恢复服务")} |

## ${ui("根因分析")}



## ${ui("改进措施")}

- [ ] ${ui("措施一（负责人 / 截止时间）")}
`,
  },
  {
    id: "design-review",
    name: ui("设计评审"),
    desc: ui("设计目标、方案说明与评审意见"),
    icon: "🎨",
    cover: "art:flight",
    markdown: () => `## ${ui("设计目标")}



## ${ui("用户与场景")}



## ${ui("方案说明")}



## ${ui("评审意见")}

| ${ui("意见")} | ${ui("提出人")} | ${ui("结论")} |
| --- | --- | --- |
|  |  | ${ui("待定")} |
`,
  },
  {
    id: "campaign",
    name: ui("活动策划"),
    desc: ui("活动目标、玩法、排期与预算"),
    icon: "🎉",
    cover: "art:coast",
    markdown: () => `## ${ui("活动目标")}



## ${ui("目标用户")}



## ${ui("活动玩法")}



## ${ui("排期")}

| ${ui("阶段")} | ${ui("时间")} | ${ui("负责人")} |
| --- | --- | --- |
| ${ui("预热")} |  |  |
| ${ui("正式")} |  |  |
| ${ui("复盘")} |  |  |

## ${ui("预算")}

| ${ui("项目")} | ${ui("金额")} |
| --- | --- |
|  |  |
`,
  },
  {
    id: "competitor",
    name: ui("竞品分析"),
    desc: ui("市场格局、功能对比与结论"),
    icon: "🔍",
    cover: "art:forms",
    markdown: () => `## ${ui("分析目的")}



## ${ui("市场格局")}



## ${ui("功能对比")}

| ${ui("维度")} | ${ui("我们")} | ${ui("竞品 A")} | ${ui("竞品 B")} |
| --- | --- | --- | --- |
|  |  |  |  |

## ${ui("结论与建议")}

-
`,
  },
  {
    id: "client-visit",
    name: ui("客户拜访记录"),
    desc: ui("客户信息、沟通要点与跟进事项"),
    icon: "🤝",
    cover: "art:flight",
    markdown: () => `| ${ui("客户")} | ${ui("拜访日期")} | ${ui("参与人")} |
| --- | --- | --- |
|  | ${today()} |  |

## ${ui("客户需求")}



## ${ui("沟通要点")}

-

## ${ui("跟进事项")}

- [ ]
`,
  },
  {
    id: "interview",
    name: ui("面试评估"),
    desc: ui("候选人信息、考察维度与面试结论"),
    icon: "🧑‍💼",
    cover: "art:dusk",
    markdown: () => `| ${ui("候选人")} | ${ui("应聘岗位")} | ${ui("面试官")} | ${ui("日期")} |
| --- | --- | --- | --- |
|  |  |  | ${today()} |

## ${ui("考察维度")}

| ${ui("维度")} | ${ui("评分（1–5）")} | ${ui("说明")} |
| --- | --- | --- |
| ${ui("专业能力")} |  |  |
| ${ui("沟通协作")} |  |  |
| ${ui("学习能力")} |  |  |

## ${ui("面试结论")}

- [ ] ${ui("通过")}
- [ ] ${ui("待定")}
- [ ] ${ui("不通过")}
`,
  },
  {
    id: "onboarding",
    name: ui("新人入职指南"),
    desc: ui("团队介绍、入职清单与常用资料"),
    icon: "👋",
    cover: "art:coast",
    markdown: () => `:::callout{emoji="👋" color="blue"}
${ui("欢迎加入！这份指南帮你尽快熟悉团队。")}
:::

## ${ui("团队介绍")}



## ${ui("入职清单")}

- [ ] ${ui("领取设备与账号")}
- [ ] ${ui("阅读团队文档")}
- [ ] ${ui("与导师见面")}

## ${ui("常用资料")}

-
`,
  },
  {
    id: "notice",
    name: ui("通知公告"),
    desc: ui("通知事项、时间地点与联系人"),
    icon: "📢",
    cover: "art:forms",
    markdown: () => `:::callout{emoji="📢" color="orange"}
**${ui("发布日期")}**${colon}${today()}
:::

## ${ui("通知事项")}



## ${ui("时间与地点")}



## ${ui("联系人")}


`,
  },
  {
    id: "todo",
    name: ui("个人待办"),
    desc: ui("按重要紧急程度整理你的任务"),
    icon: "✅",
    cover: "art:flight",
    markdown: () => `## ${ui("重要且紧急")}

- [ ]

## ${ui("重要不紧急")}

- [ ]

## ${ui("紧急不重要")}

- [ ]

## ${ui("不重要不紧急")}

- [ ]
`,
  },
];

/** 飞书模板库的分类（顺序同飞书）。「我的模板」「推荐」在弹窗里单独处理。 */
export const TEMPLATE_GROUPS: [string, string[]][] = [
  ["最新", ["daily", "techspec", "campaign", "interview", "todo"]],
  ["热门模板", ["meeting", "weekly", "prd", "okr", "project"]],
  ["项目管理", ["project", "retro"]],
  ["周报日报", ["weekly", "daily"]],
  ["会议", ["meeting"]],
  ["OKR", ["okr"]],
  ["研发", ["techspec", "postmortem"]],
  ["产品", ["prd"]],
  ["设计", ["design-review"]],
  ["运营", ["campaign"]],
  ["市场", ["competitor"]],
  ["销售", ["client-visit"]],
  ["HR", ["interview", "onboarding"]],
  ["行政", ["notice"]],
  ["个人", ["reading", "todo"]],
  ["其他", ["blank"]],
];
