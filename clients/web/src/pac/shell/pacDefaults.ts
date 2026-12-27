import {
  ensureClientSettingsHydrated,
  getClientSettings,
  updateClientSettings,
} from "../../hooks/useSettings";
import { isPacProduct } from "../product";

const LANGUAGE_DEFAULT_APPLIED_KEY = "pac:language-default-applied:v1";
const UPSTREAM_DEFAULT_LANGUAGE = "en";
const PAC_DEFAULT_LANGUAGE = "zh";

/**
 * PAC starts in Chinese. Applied once per browser profile and only over the untouched
 * upstream default, so a language the user picked, before or after, always stays.
 */
export function startPacProductDefaults(): void {
  if (!isPacProduct() || typeof window === "undefined") return;
  try {
    if (window.localStorage.getItem(LANGUAGE_DEFAULT_APPLIED_KEY) !== null) return;
  } catch {
    return;
  }
  void ensureClientSettingsHydrated().then(
    () => {
      try {
        window.localStorage.setItem(LANGUAGE_DEFAULT_APPLIED_KEY, "1");
      } catch {
        return;
      }
      if (getClientSettings().language === UPSTREAM_DEFAULT_LANGUAGE) {
        void updateClientSettings({ language: PAC_DEFAULT_LANGUAGE });
      }
    },
    () => undefined,
  );
}
