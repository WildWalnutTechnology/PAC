// The launch page sets <html lang> before running any application code.
const { appErrorTranslator, appLocale, loadAppLocale } = typeof document === "undefined"
  ? await import("@t3tools/pac-app-sdk/locale")
  : await import("./pac-locale.js");

export const { ui, uiLocale } = await loadAppLocale(
  (locale) => import(`./locale-${locale}.js`),
  typeof document === "undefined" ? "zh" : appLocale(),
);

const eventError = appErrorTranslator(ui, ["没有这个日程：{0}"]);
const fields = {
  title: ui("标题"),
  location: ui("地点"),
  notes: ui("备注"),
  start: ui("开始"),
  end: ui("结束"),
  from: ui("开始"),
  to: ui("结束"),
};

export function calendarError(message) {
  if (typeof message !== "string") return String(message);
  for (const [field, label] of Object.entries(fields)) {
    if (message === "缺少 " + field) return ui("缺少 {0}", label);
    if (message === field + " 太长了") return ui("{0} 太长了", label);
    if (message === field + " 必须是文字") return ui("{0} 必须是文字", label);
    if (message === field + " 要写成 2026-11-16 这样的日期")
      return ui("{0} 要写成 2026-11-16 这样的日期", label);
    if (message === field + " 不是有效的时间") return ui("{0} 不是有效的时间", label);
    const prefix = field + " 不是有效的时间：";
    if (message.startsWith(prefix))
      return ui("{0} 不是有效的时间：{1}", label, message.slice(prefix.length));
  }
  return eventError(message);
}

// Run once on marked elements in index.html, before mounting any user data.
export function translateShell() {
  for (const el of document.querySelectorAll("[data-pac-i18n]")) {
    for (const attr of ["placeholder", "title", "aria-label", "alt"]) {
      if (el.hasAttribute(attr)) el.setAttribute(attr, ui(el.getAttribute(attr)));
    }
    for (const node of el.childNodes) {
      if (node.nodeType !== Node.TEXT_NODE) continue;
      const text = node.data.trim();
      if (text) node.data = node.data.replace(text, () => ui(text));
    }
  }
  delete document.documentElement.dataset.translating;
}
