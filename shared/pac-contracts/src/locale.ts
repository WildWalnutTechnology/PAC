/**
 * The languages PAC shows. English is the source. "system" follows the host's language list.
 * Traditional Chinese does not fall through to Simplified Chinese.
 */

export const PAC_UI_LOCALES = [
  "en",
  "de",
  "es",
  "fr",
  "ja",
  "ko",
  "pl",
  "pt-BR",
  "ru",
  "sv",
  "zh",
] as const;

export type PacUiLocale = (typeof PAC_UI_LOCALES)[number];

export const PAC_UI_DEFAULT_LOCALE: PacUiLocale = "en";

export const PAC_UI_SYSTEM_LANGUAGE = "system";

const TRADITIONAL_CHINESE = /^zh-(hant|tw|hk|mo)\b/i;

function isPacUiLocale(value: string): value is PacUiLocale {
  return (PAC_UI_LOCALES as readonly string[]).includes(value);
}

/** Match one language tag without choosing a fallback for the caller. */
export function pacUiLocaleFromTag(tag: string | null | undefined): PacUiLocale | undefined {
  if (!tag) return undefined;
  const normalized = tag.trim().toLowerCase().replaceAll("_", "-");
  if (!normalized || normalized === "*") return undefined;
  const language = normalized.split("-")[0] ?? "";
  const base = normalized.split(/-[0-9a-z](?=-|$)/)[0] ?? normalized;
  const exact = PAC_UI_LOCALES.find((locale) => {
    const candidate = locale.toLowerCase();
    return candidate === normalized || candidate === base;
  });
  if (exact || TRADITIONAL_CHINESE.test(normalized)) return exact;
  if (language === "pt") return "pt-BR";
  return PAC_UI_LOCALES.find((locale) => locale.toLowerCase() === language);
}

/** Saved setting to a catalog locale. Unknown values and "system" follow the host languages. */
export function resolvePacUiLocale(
  language: string,
  systemLocales: readonly string[],
): PacUiLocale {
  if (isPacUiLocale(language)) return language;
  for (const tag of systemLocales) {
    const match = pacUiLocaleFromTag(tag);
    if (match) return match;
  }
  return PAC_UI_DEFAULT_LOCALE;
}

/** Accept-Language tags, highest q first. */
export function parseAcceptLanguage(header: string | null | undefined): string[] {
  if (!header) return [];
  return header
    .split(",")
    .map((part) => {
      const [tag, ...params] = part.trim().split(";");
      const qParam = params.find((item) => item.trim().toLowerCase().startsWith("q="));
      const q = qParam ? Number(qParam.trim().slice(2)) : 1;
      return { tag: tag?.trim() ?? "", q: Number.isFinite(q) ? q : 0 };
    })
    .filter((item) => item.tag.length > 0 && item.q > 0)
    .sort((left, right) => right.q - left.q)
    .map((item) => item.tag);
}

/** The catalog locale for a request. Undefined when the request names no language. */
export function pacUiLocaleFromAcceptLanguage(
  header: string | null | undefined,
): PacUiLocale | undefined {
  const tags = parseAcceptLanguage(header);
  if (tags.length === 0) return undefined;
  return resolvePacUiLocale(PAC_UI_SYSTEM_LANGUAGE, tags);
}

/** BCP 47 tag for `<html lang>`. */
export function htmlLanguageTag(locale: PacUiLocale): string {
  switch (locale) {
    case "zh":
      return "zh-Hans";
    case "en":
    case "de":
    case "es":
    case "fr":
    case "ja":
    case "ko":
    case "pl":
    case "pt-BR":
    case "ru":
    case "sv":
      return locale;
    default: {
      const unexpected: never = locale;
      return unexpected;
    }
  }
}

/** Chrome's `--lang` value. */
export function chromeLanguageTag(locale: PacUiLocale): string {
  switch (locale) {
    case "zh":
      return "zh-CN";
    case "en":
      return "en-US";
    case "pt-BR":
      return "pt-BR";
    case "de":
    case "es":
    case "fr":
    case "ja":
    case "ko":
    case "pl":
    case "ru":
    case "sv":
      return locale;
    default: {
      const unexpected: never = locale;
      return unexpected;
    }
  }
}

/** A locale name for `LANG`, when the host has generated it. */
export function posixLocale(locale: PacUiLocale): string {
  switch (locale) {
    case "en":
      return "en_US.UTF-8";
    case "zh":
      return "zh_CN.UTF-8";
    case "de":
      return "de_DE.UTF-8";
    case "es":
      return "es_ES.UTF-8";
    case "fr":
      return "fr_FR.UTF-8";
    case "ja":
      return "ja_JP.UTF-8";
    case "ko":
      return "ko_KR.UTF-8";
    case "pl":
      return "pl_PL.UTF-8";
    case "pt-BR":
      return "pt_BR.UTF-8";
    case "ru":
      return "ru_RU.UTF-8";
    case "sv":
      return "sv_SE.UTF-8";
    default: {
      const unexpected: never = locale;
      return unexpected;
    }
  }
}
