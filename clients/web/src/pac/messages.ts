import { getLocale, mSource, type M } from "gt-react";
import { DEFAULT_LOCALE } from "../i18n/locales";

// This distribution has no hosted account catalog. The shared locale loader awaits this hook.
export function loadAccountMessages(_locale: string) {
  return Promise.resolve(null);
}

export function localizeAccountError(message: string): string {
  return message;
}

let resolve: M = mSource;

/** Synchronous PAC notifications and stores read the catalog loaded by the UI runtime. */
export function setPacMessages(messages: M): void {
  resolve = messages;
}

export const m = ((message, values) => resolve(message, values)) as M;

export function getActiveLocale(): string {
  const locale = getLocale();
  return locale === "qaa" ? DEFAULT_LOCALE : locale;
}

let names: { locale: string; collator: Intl.Collator } | undefined;

/** Sort displayed labels in the current UI language, even after a live switch. */
export function compareDisplayNames(left: string, right: string): number {
  const locale = getActiveLocale();
  if (names?.locale !== locale) names = { locale, collator: new Intl.Collator(locale) };
  return names.collator.compare(left, right);
}
