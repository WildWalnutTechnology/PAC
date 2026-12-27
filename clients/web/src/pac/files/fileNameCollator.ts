import { getActiveLocale } from "../messages";

const byLocale = new Map<string, Intl.Collator>();

/** The language can change while the same folder is open. */
export function fileNameCollator(sensitivity: "base" | "variant" = "base"): Intl.Collator {
  const locale = getActiveLocale();
  const key = `${locale}:${sensitivity}`;
  let collator = byLocale.get(key);
  if (!collator) {
    collator = new Intl.Collator(locale, { numeric: true, sensitivity });
    byLocale.set(key, collator);
  }
  return collator;
}
