// The launch page chooses a language before loading the application. A window
// keeps that language for its lifetime, including when another user opens it.
const languages = ["en", "de", "es", "fr", "ja", "ko", "pl", "pt-BR", "ru", "sv", "zh"];

export function appLocale(tag = globalThis.document?.documentElement?.lang) {
  const normalized = typeof tag === "string" ? tag.trim().toLowerCase().replaceAll("_", "-") : "";
  if (!/^[a-z]{2}(?:-[a-z0-9]{1,8})*$/.test(normalized)) return "en";
  if (/^zh-(?:hant|tw|hk|mo)\b/.test(normalized)) return "en";
  const language = normalized.split("-")[0];
  if (language === "pt") return "pt-BR";
  return languages.includes(language) ? language : "en";
}

/** Only look up static UI messages. Insert names and other data once, as plain text. */
export function appTranslator(messages) {
  return (key, ...values) => {
    const pattern = Object.hasOwn(messages, key) ? messages[key] : key;
    if (!values.length) return pattern;
    return pattern.replace(/\{(\d+)\}/g, (token, n) =>
      Number(n) < values.length ? String(values[n]) : token,
    );
  };
}

// Translate the built-in display names only. Keep identities, lookup keys and
// mentions in their original form, even when a user has chosen a name like “你”.
export function appVisitorLabel(ui, visitor) {
  const { kind, id, label } = visitor;
  if (kind === "user" && id === "owner" && label === "你") return ui("你");
  if ((kind === "guest" || (kind === "user" && id === "local")) && label === "访客")
    return ui("访客");
  return label;
}

// Older hosts send plain text. Match only known diagnostics with one value,
// anchored at both ends. The value (often a file name) is never translated.
export function appErrorTranslator(ui, templates) {
  const patterns = templates.map((key) => {
    const [start, end, extra] = key.split("{0}");
    if (end === undefined || extra !== undefined || (!start && !end))
      throw new TypeError("Expected a diagnostic with exactly one value");
    return { key, start, end };
  });
  return (message) => {
    if (typeof message !== "string") return String(message);
    for (const { key, start, end } of patterns) {
      const last = message.length - end.length;
      if (last >= start.length && message.startsWith(start) && message.endsWith(end))
        return ui(key, message.slice(start.length, last));
    }
    return ui(message);
  };
}

/** Chinese-source apps load one catalog. Fall back to English if a chunk went away during an update. */
export async function loadAppLocale(load, requested = appLocale()) {
  const source = "zh";
  const chosen = appLocale(requested);
  let uiLocale = source;
  let messages = {};
  if (chosen !== source) {
    for (const locale of new Set([chosen, "en"])) {
      try {
        const catalog = (await load(locale)).default;
        if (!catalog || typeof catalog !== "object" || Array.isArray(catalog)) continue;
        messages = catalog;
        uiLocale = locale;
        break;
      } catch {
        // Missing or stale catalog. Opening the user's document must still work offline.
      }
    }
  }
  if (globalThis.document) document.documentElement.lang = uiLocale === "zh" ? "zh-Hans" : uiLocale;
  return { uiLocale, ui: appTranslator(messages) };
}

/** Time shown on file lists. Use local calendar days, including across a DST boundary. */
export function fileTime(locale, iso, compact = false, now = new Date()) {
  if (!iso) return "";
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return "";
  const seconds = Math.max(0, (now - date) / 1000);
  const relative = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  if (seconds < 60) return relative.format(0, "second");
  if (seconds < 3600) return relative.format(-Math.floor(seconds / 60), "minute");
  if (compact) {
    if (seconds < 86400) return relative.format(-Math.floor(seconds / 3600), "hour");
    if (seconds < 2592000) return relative.format(-Math.floor(seconds / 86400), "day");
    return date.toLocaleDateString(locale);
  }
  const time = date.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  if (date.toDateString() === now.toDateString()) return relative.format(0, "day") + " " + time;
  if (date.toDateString() === yesterday.toDateString())
    return relative.format(-1, "day") + " " + time;
  const sameYear = date.getFullYear() === now.getFullYear();
  return date.toLocaleString(locale, {
    month: "short",
    day: "numeric",
    ...(sameYear ? { hour: "2-digit", minute: "2-digit" } : { year: "numeric" }),
  });
}
