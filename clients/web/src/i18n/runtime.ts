import { preferredSystemLanguages } from "../pac/connection/bootLanguage";
import { setPacMessages } from "../pac/messages";
import { getMessages, onLocaleChange, setLocale } from "gt-react";

import {
  ensureClientSettingsHydrated,
  getClientSettings,
  subscribeClientSettings,
} from "../hooks/useSettings";
import { DEFAULT_LOCALE, resolveWebLocaleSelection } from "./locales";

const listeners = new Set<() => void>();
let formattingLocale: string | undefined;
let requested: ReturnType<typeof resolveWebLocaleSelection> | undefined;
let pending = Promise.resolve();
let started = false;

async function activate(selection: ReturnType<typeof resolveWebLocaleSelection>): Promise<void> {
  let next = selection.formattingLocale;
  try {
    await setLocale(selection.catalogLocale);
  } catch (error) {
    if (requested !== selection) return;
    console.warn("Could not load language", selection.catalogLocale, error);
    // A failed switch keeps the working catalog. On startup a stale cookie isn't a loaded catalog.
    if (started) return;
    await setLocale(DEFAULT_LOCALE);
    next = undefined;
  }
  if (requested !== selection) return;
  // PAC: keep non-React messages in sync even on a late catalog download.
  const messages = await getMessages();
  if (requested !== selection) return;
  setPacMessages(messages);
  started = true;
  applyFormatting(next);
}

function applyFormatting(next: string | undefined) {
  if (formattingLocale === next) return;
  formattingLocale = next;
  for (const listener of listeners) listener();
}

function applyLanguageSetting(): void {
  // Not desktopBridge.getSystemLocale(): that is the regional/time locale, not the UI language.
  const selection = resolveWebLocaleSelection(
    getClientSettings().language,
    navigator.languages,
    preferredSystemLanguages(),
  );
  if (
    requested?.catalogLocale === selection.catalogLocale &&
    requested.formattingLocale === selection.formattingLocale
  )
    return;
  requested = selection;
  pending = activate(selection);
}

// PAC: subscribing after a renderer reload also restores the saved language.
let stopWatching: (() => void) | undefined;
export function startI18n(): void {
  if (stopWatching) return;
  // GT notifies the provider before setLocale resolves; the same catalog can also change region without notifying.
  const stopLocale = onLocaleChange((locale) => {
    if (requested?.catalogLocale === locale) applyFormatting(requested.formattingLocale);
  });
  // PAC: the temporary English default would fetch a second catalog on every
  // non-English launch. Resolve once after settings (including first-run defaults)
  // settle. A failed read still needs a working language for the recovery UI.
  let stopSettings: (() => void) | undefined;
  const stop = () => {
    stopLocale();
    stopSettings?.();
    window.removeEventListener("languagechange", applyLanguageSetting);
    stopWatching = undefined;
  };
  stopWatching = stop;
  const begin = () => {
    if (stopWatching !== stop) return;
    stopSettings = subscribeClientSettings(applyLanguageSetting);
    window.addEventListener("languagechange", applyLanguageSetting);
    applyLanguageSetting();
  };
  pending = ensureClientSettingsHydrated().then(begin, begin);
}
import.meta.hot?.dispose(() => stopWatching?.());

export async function whenLocaleReady(): Promise<void> {
  await ensureClientSettingsHydrated().catch(() => undefined);
  // Settings hydration can supersede the initial selection while its catalog loads.
  let current;
  do {
    current = pending;
    await current;
  } while (current !== pending);
}

export function subscribeI18n(listener: () => void): () => void {
  startI18n();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getFormattingLocale(): string | undefined {
  return formattingLocale;
}
