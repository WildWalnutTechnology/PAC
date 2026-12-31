// The launch page sets <html lang> before running any application code.
const { appLocale, loadAppLocale } = typeof document === "undefined"
  ? await import("@t3tools/pac-app-sdk/locale")
  : await import("./pac-locale.js");

export const { ui, uiLocale } = await loadAppLocale(
  (locale) => import(`./locale-${locale}.js`),
  typeof document === "undefined" ? "zh" : appLocale(),
);

// Filenames and pasted command labels can use different Unicode forms.
export function searchText(text) {
  return text.normalize("NFC").toLocaleLowerCase(uiLocale);
}

// Run once on marked elements in index.html, before mounting any user data.
export function translateShell() {
  for (const el of document.querySelectorAll("[data-pac-i18n]")) {
    for (const attr of ["placeholder", "title", "aria-label", "alt"]) {
      if (el.hasAttribute(attr)) el.setAttribute(attr, ui(el.getAttribute(attr)));
    }
    for (const node of el.childNodes) {
      if (node.nodeType !== Node.TEXT_NODE) continue;
      const text = node.data.trim();
      if (text) node.data = node.data.replace(text, () => ui(text));
    }
  }
  delete document.documentElement.dataset.translating;
}
