import { initializeGT } from "gt-react";

import { isPacProduct } from "../pac/product";
import { loadAccountMessages } from "../pac/messages";
import { loadOptionalChunk } from "../lib/chunkReloadGuard";
import { DEFAULT_LOCALE, SUPPORTED_LOCALES } from "./locales";

// PAC: GT skips its default locale, which would leave the original name in English. A private
// source language makes English load en.json and pass through the same rebranding as the rest.
// Not a private-use subtag ("en-x-…"): GT then says no locale needs translating, and every <T>
// renders its English source.
const PAC_SOURCE_LOCALE = "qaa";

// English is the source text, so it never loads a chunk (outside PAC).
async function loadTranslations(locale: string): Promise<unknown> {
  if (locale === DEFAULT_LOCALE && !isPacProduct()) return {};
  // PAC: connection failures can precede the management UI. Load just the account
  // diagnostics alongside GT. A missing optional chunk must not break a language switch.
  const [module]: [{ default: unknown }, unknown] = await Promise.all([
    loadOptionalChunk(() => import(`./translations/${locale}.json`)),
    isPacProduct() ? loadOptionalChunk(() => loadAccountMessages(locale)).catch(() => null) : null,
  ]);
  // PAC: load the catalog adapter here so tests can mock it.
  const { pacBrandCatalog } = await import("../pac/i18nBrand");
  return isPacProduct() ? pacBrandCatalog(module.default) : module.default;
}

/** Sets up GT's singletons. `<I18nProvider>` names the locale and GT loads its catalog. */
export function initializeI18n(): void {
  const pac = isPacProduct();
  initializeGT({
    defaultLocale: pac ? PAC_SOURCE_LOCALE : DEFAULT_LOCALE,
    locales: pac ? [PAC_SOURCE_LOCALE, ...SUPPORTED_LOCALES] : [...SUPPORTED_LOCALES],
    loadTranslations,
  });
}

initializeI18n();
