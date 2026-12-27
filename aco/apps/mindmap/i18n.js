// The host loads both catalogs for one language before it mounts the editor.
// File import and export also run under Node without a browser or a host.
/** @typedef {(key: string, ...values: unknown[]) => string} Translate */
/** @type {Translate} */
export let ui = (key, ...values) =>
  key.replace(/\{(\d+)\}/g, (token, n) => Number(n) < values.length ? String(values[n]) : token);

export let listSeparator = "、";

/** @param {Translate} translate */
export function setMindTranslator(translate, locale = "zh") {
  ui = translate;
  listSeparator = locale === "zh" || locale === "ja" ? "、" : ", ";
}

/**
 * @param {string} locale
 * @param {Promise<{ default: Readonly<Record<string, string>> }>} app
 */
export async function withMindMessages(locale, app) {
  const [labels, mind] = await Promise.all([app, import(`./locales/${locale}.json`)]);
  return { default: { ...mind.default, ...labels.default } };
}
