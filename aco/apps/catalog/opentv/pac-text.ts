// Pure bridge for OpenTV's shared validation messages and the browser UI.
// Without a browser reader, preserve English validation errors (pacText)
// and the original Chinese production notices (pacCopy).
import type { UiLocale } from "./ui-preferences.ts";

type Language = Exclude<UiLocale, "system">;
type Messages = Record<string, string>;
const catalogs = new Map<Language, Messages>();
const translations = new WeakMap<Messages, WeakMap<object, object>>();
let current: () => Language = () => "zh-CN";

export function bindPacLanguage(reader: () => Language) {
  current = reader;
}

export function registerPacMessages(locale: Language, messages: Messages) {
  catalogs.set(locale, messages);
}

// OpenTV ships some controls only in Chinese. Defer these pairs until render,
// including module-level lookup tables, so switching languages also updates them.
export function pacCopy(zh: string, en: string, ...values: unknown[]): string {
  return pacText(current() === "zh-CN" ? zh : en, ...values);
}

export const pacLanguage = () => current();
export const pacSeparator = () => (["zh-CN", "ja-JP"].includes(current()) ? "、" : ", ");
export const pacSpace = () => (["zh-CN", "ja-JP"].includes(current()) ? "" : " ");
export const pacStop = () => (["zh-CN", "ja-JP"].includes(current()) ? "。" : ". ");

export function pacText(source: string, ...values: unknown[]): string {
  const messages = catalogs.get(current());
  const text = messages && Object.hasOwn(messages, source) ? messages[source] : source;
  return values.length
    ? text.replace(/\{(\d+)\}/g, (slot, index) =>
        Number(index) < values.length ? String(values[Number(index)]) : slot,
      )
    : text;
}

// Only called on built-in translation dictionaries. Keep action ids, search
// tokens and other metadata unchanged. Never traverse props, API or user data.
export function pacDict<T>(locale: Language, source: T): T {
  const messages = catalogs.get(locale);
  if (!messages) return source;
  const table = messages;
  let cache = translations.get(messages);
  if (!cache) {
    cache = new WeakMap();
    translations.set(messages, cache);
  }
  const memo = cache;
  function translate(value: unknown): unknown {
    if (typeof value === "string") return Object.hasOwn(table, value) ? table[value] : value;
    if (typeof value !== "object" || value === null) return value;
    if (memo.has(value)) return memo.get(value);
    const copy = Array.isArray(value)
      ? value.map(translate)
      : Object.fromEntries(
          Object.entries(value).map(([key, item]) => [
            key,
            ["platform", "key", "locale", "id", "value", "keywords"].includes(key)
              ? item
              : translate(item),
          ]),
        );
    memo.set(value, copy);
    return copy;
  }
  return translate(source) as T;
}

export function pacCurrent<T>(source: T) {
  return pacDict(current(), source);
}
