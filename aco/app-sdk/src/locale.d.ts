export type AppLocale =
  | "en"
  | "de"
  | "es"
  | "fr"
  | "ja"
  | "ko"
  | "pl"
  | "pt-BR"
  | "ru"
  | "sv"
  | "zh";
export function appLocale(tag?: string): AppLocale;
export function appTranslator(
  messages: Readonly<Record<string, string>>,
): (key: string, ...values: unknown[]) => string;
export function appVisitorLabel(
  ui: ReturnType<typeof appTranslator>,
  visitor: { kind: string; id: string; label: string },
): string;
export function appErrorTranslator(
  ui: ReturnType<typeof appTranslator>,
  templates: readonly string[],
): (message: string) => string;
export function fileTime(
  locale: AppLocale,
  iso?: string | null,
  compact?: boolean,
  now?: Date,
): string;
export function loadAppLocale(
  load: (
    locale: Exclude<AppLocale, "zh">,
  ) => Promise<{ default: Readonly<Record<string, string>> }>,
  requested?: AppLocale,
): Promise<{ uiLocale: AppLocale; ui: ReturnType<typeof appTranslator> }>;
