import { setMindTranslator, withMindMessages } from "@t3tools/pac-mindmap/locale";
import { appLocale, loadAppLocale } from "@t3tools/pac-app-sdk/locale";

// Load only this window's language, before building static menus.
export const { ui, uiLocale } = await loadAppLocale(
  (locale) => withMindMessages(locale, import(`./locales/${locale}.json`)),
  typeof document === "undefined" ? "zh" : appLocale(),
);
setMindTranslator(ui, uiLocale);
