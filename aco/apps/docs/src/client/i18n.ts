import { setMindTranslator, withMindMessages } from "@t3tools/pac-mindmap/locale";
import { appErrorTranslator, appLocale, appVisitorLabel, loadAppLocale } from "@t3tools/pac-app-sdk/locale";

// Load only this window's language, before building static menus.
export const { ui, uiLocale } = await loadAppLocale(
  (locale) => withMindMessages(locale, import(`./locales/${locale}.json`)),
  typeof document === "undefined" ? "zh" : appLocale(),
);
setMindTranslator(ui, uiLocale);

// The Chinese panel title and action share the same text. Other languages use a noun and a verb.
export const commentsTitle = uiLocale === "zh" ? ui("评论") : ui("评论面板");

// Localize host defaults at display time. Awareness, mentions, and shared
// records retain their original labels when collaborators use different locales.
export function memberName(person: { id: string; kind?: string; label?: string | null }) {
  const { id, kind = "user", label } = person;
  return appVisitorLabel(ui, { kind, id, label: label ?? id });
}

export function peerName(user: { id?: string; name?: string; kind?: string }) {
  return memberName({ kind: user.kind, id: user.id ?? "", label: user.name ?? "" });
}

// The slash menu and saved widget preferences use the original heading keys.
export function headingKey(level: number) {
  return ["一级标题", "二级标题", "三级标题", "四级标题", "五级标题", "六级标题"][level - 1] ?? "一级标题";
}

// CSS provides the inline slash hint and the print restriction notice.
if (typeof document !== "undefined") {
  const style = document.documentElement.style;
  style.setProperty("--pac-query", JSON.stringify(ui("输入关键词")));
  style.setProperty("--pac-no-print", JSON.stringify(ui("文档所有者已禁止打印此文档")));
}

export const listSeparator = uiLocale === "zh" || uiLocale === "ja" ? "、" : ", ";

// Only classification and permission names from the server can occur here.
const diagnostic = appErrorTranslator(ui, [
  "没有这份文档：{0}",
  "你没有目标文件夹「{0}」的编辑权限",
  "没有这个私有评论 {0}",
  "没有这个评论线程 {0}",
  "网页返回 {0}",
  "文件超过 {0}MB",
  "不支持的导出格式 {0}",
  "音频内容与格式不符：{0}",
  "权限 {0} 只能是 all / owner",
  "block_not_found：没有这个内容块 {0}，请用 doc.read 重新读取",
]);

export function documentError(message: string): string {
  const restricted = /^(?:该文档密级为「(公开|内部|机密|绝密)」，)?文档所有者已限制(复制内容|创建副本、打印、导出和下载|评论)，可以向所有者申请权限$/.exec(message);
  if (!restricted) return diagnostic(message);
  const reason = restricted[1] ? ui("该文档密级为「{0}」。", ui(restricted[1])) + " " : "";
  return reason + ui("文档所有者已限制「{0}」，可以向所有者申请权限。", ui(restricted[2]));
}
