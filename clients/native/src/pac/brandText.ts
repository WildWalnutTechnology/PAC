import { PAC_BASE_NAME } from "./product.ts";

/**
 * Use the PAC name in Electron dialogs, menus and localized messages, as in
 * `clients/web/src/pac/i18nBrand.ts`. Preserve the names of other services and
 * technical identifiers such as `T3CODE_HOME`.
 */
const APP_NAME = /T3[ -]Code|T3(?![ -](?:Connect|Chat))(?!\w|\.\w)/g;

export function brandPacDesktopText(text: string): string {
  return text.replace(APP_NAME, PAC_BASE_NAME);
}

export function brandPacDialogOptions<
  T extends {
    readonly title?: string | undefined;
    readonly message: string;
    readonly detail?: string | undefined;
  },
>(options: T): T {
  const title = options.title === undefined ? undefined : brandPacDesktopText(options.title);
  const message = brandPacDesktopText(options.message);
  const detail = options.detail === undefined ? undefined : brandPacDesktopText(options.detail);
  if (title === options.title && message === options.message && detail === options.detail) {
    return options;
  }
  return {
    ...options,
    ...(title === undefined ? {} : { title }),
    message,
    ...(detail === undefined ? {} : { detail }),
  };
}
