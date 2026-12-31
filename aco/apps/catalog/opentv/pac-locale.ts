import { locales, type Locale } from "./locale.ts";
import { pacDict, registerPacMessages } from "../../../shared/pac-text.ts";

const chunks = {
  "de-DE": () => import("./pac/de-DE.json"),
  "es-ES": () => import("./pac/es-ES.json"),
  "fr-FR": () => import("./pac/fr-FR.json"),
  "ja-JP": () => import("./pac/ja-JP.json"),
  "ko-KR": () => import("./pac/ko-KR.json"),
  "pl-PL": () => import("./pac/pl-PL.json"),
  "pt-BR": () => import("./pac/pt-BR.json"),
  "ru-RU": () => import("./pac/ru-RU.json"),
  "sv-SE": () => import("./pac/sv-SE.json"),
};
const loads = new Map<Locale, Promise<boolean>>();

export function loadPacLocale(locale: Locale) {
  if (locale === "en-US" || locale === "zh-CN") return;
  if (!Object.hasOwn(chunks, locale)) return;
  if (!loads.has(locale)) {
    loads.set(
      locale,
      chunks[locale]()
        .then(({ default: messages }) => {
          registerPacMessages(locale, messages);
          return true;
        })
        .catch(() => {
          // A failed language chunk must not prevent opening or editing a project.
          loads.delete(locale);
          return false;
        }),
    );
  }
  return loads.get(locale);
}

// Getters defer dictionary translation until the chosen language is ready.
// Keep all existing Chinese, Japanese and Korean entries supplied by OpenTV.
export function extendLocales<T extends { "en-US": unknown }>(base: T) {
  const result = {} as T & Record<Exclude<Locale, keyof T>, T["en-US"]>;
  for (const locale of locales) {
    Object.defineProperty(result, locale, {
      enumerable: true,
      get: () =>
        pacDict(locale, Object.hasOwn(base, locale) ? base[locale as keyof T] : base["en-US"]),
    });
  }
  return result;
}
