import { msg, type M, type Msg } from "gt-react";

export interface BotRolePreset {
  readonly id: string;
  readonly label: string | Msg;
  readonly suggestedName: string | Msg;
  readonly portraitSpec: string;
  readonly group?: "routine" | "engineering" | "external";
  readonly keywords: readonly string[];
}

export const BOT_ROLE_PRESETS: readonly BotRolePreset[] = [
  {
    id: "pm",
    label: msg("Product manager"),
    suggestedName: msg("Product assistant"),
    portraitSpec: "portrait:org_pm:0",
    group: "routine",
    keywords: ["产品", "pm", "product", "需求", "规划"],
  },
  {
    id: "eng",
    label: msg("Engineer"),
    suggestedName: msg("Coding assistant"),
    portraitSpec: "portrait:coder:0",
    group: "engineering",
    keywords: [
      "工程",
      "开发",
      "程序",
      "前端",
      "后端",
      "全栈",
      "代码",
      "测试",
      "qa",
      "dev",
      "engineer",
      "code",
      "bug",
    ],
  },
  {
    id: "designer",
    label: msg("Designer"),
    suggestedName: msg("Design assistant"),
    portraitSpec: "portrait:designer:0",
    group: "engineering",
    keywords: ["设计", "ui", "ux", "视觉", "交互", "美术", "design"],
  },
  {
    id: "data",
    label: msg("Data analyst"),
    suggestedName: msg("Data assistant"),
    portraitSpec: "portrait:org_data:0",
    group: "routine",
    keywords: ["数据", "分析", "bi", "算法", "统计", "data", "analyst", "analyze"],
  },
  {
    id: "operation",
    label: msg("Operations"),
    suggestedName: msg("Operations assistant"),
    portraitSpec: "portrait:org_operation:0",
    group: "routine",
    keywords: ["operations", "运营", "社媒", "小红书", "公众号", "增长", "社区", "ops"],
  },
  {
    id: "editor",
    label: msg("Content editor"),
    suggestedName: msg("Writing assistant"),
    portraitSpec: "portrait:editor:0",
    group: "routine",
    keywords: [
      "编辑",
      "文案",
      "写作",
      "内容",
      "调研",
      "文章",
      "简报",
      "日报",
      "周报",
      "新闻",
      "editor",
      "write",
      "briefing",
      "digest",
      "news",
    ],
  },
  {
    id: "assistant",
    label: msg("Personal assistant"),
    suggestedName: msg("My assistant"),
    portraitSpec: "portrait:org_assistant:0",
    group: "routine",
    keywords: ["助理", "秘书", "管家", "日程", "事务", "assistant", "secretary"],
  },
  {
    id: "mkt",
    label: msg("Marketing"),
    suggestedName: msg("Marketing assistant"),
    portraitSpec: "portrait:org_mkt:0",
    group: "external",
    keywords: ["市场", "营销", "品牌", "推广", "公关", "mkt", "marketing"],
  },
  {
    id: "hr",
    label: msg("HR"),
    suggestedName: msg("HR assistant"),
    portraitSpec: "portrait:org_hr:0",
    group: "routine",
    keywords: ["人事", "hr", "招聘", "行政", "团队"],
  },
  {
    id: "finance",
    label: msg("Finance and legal"),
    suggestedName: msg("Finance and legal assistant"),
    portraitSpec: "portrait:org_finlegal:0",
    group: "routine",
    keywords: ["财务", "法务", "理财", "法律", "合同", "审计", "finance", "legal"],
  },
] as const;

export function matchRolePreset(input: string, resolve: M): BotRolePreset | null {
  const normalized = input.trim().toLowerCase();
  if (!normalized) return null;
  const words = normalized.match(/[a-z]+/g);
  for (const preset of BOT_ROLE_PRESETS) {
    if (
      resolve(preset.label).toLowerCase() === normalized ||
      preset.keywords.some((kw) =>
        /^[a-z]{2,3}$/.test(kw) ? words?.includes(kw) : normalized.includes(kw),
      )
    ) {
      return preset;
    }
  }
  return null;
}
