// The launch page selects the locale before the editor modules are evaluated.
const tag = globalThis.document?.documentElement?.lang
export let uiLocale = tag === 'zh-Hans' ? 'zh' : tag || 'en'
let messages: Readonly<Record<string, string>> = {}

export async function loadLocale() {
  if (uiLocale === 'en') return
  try {
    messages = await import(`./locales/${uiLocale}.json`).then((m) => m.default)
  } catch {
    uiLocale = 'en'
    if (globalThis.document) document.documentElement.lang = uiLocale
  }
}

function message(key: string) {
  return Object.hasOwn(messages, key) ? messages[key] : key
}

// Keep markup in the component. Translators can reorder the named tools and shortcuts.
export function uiParts<T>(key: string, ...values: T[]) {
  return message(key).split(/\{(\d+)\}/g).map((text, i) =>
    i % 2 ? values[Number(text)] ?? '{' + text + '}' : text,
  )
}

export function ui(key: string, ...values: unknown[]) {
  return message(key).replace(/\{(\d+)\}/g, (token, n) =>
    Number(n) < values.length ? String(values[n]) : token,
  )
}
