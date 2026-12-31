// The CLI ships independently of the workspace in the ACO runtime archive.
import messages from "./messages.json" with { type: "json" };

type Locale = keyof typeof messages;
type Message = keyof typeof messages.en;

export function cliLocale(env: NodeJS.ProcessEnv): Locale {
  const preferences = [
    env.PAC_APP_LANG,
    env.LC_ALL,
    env.LC_MESSAGES,
    ...(env.LANGUAGE?.split(":") ?? []),
    env.LANG,
  ];
  for (const value of preferences) {
    const tag = value?.trim().toLowerCase().split(/[.@]/)[0]?.replaceAll("_", "-");
    if (!tag) continue;
    if (tag === "c" || tag === "posix") return "en";
    // Match PAC's supported regional aliases, including Portuguese, without
    // presenting Simplified Chinese as a Traditional Chinese translation.
    if (/^zh-(hant|tw|hk|mo)\b/.test(tag)) continue;
    const language = tag.split("-")[0];
    if (language === "pt") return "pt-BR";
    if (language && Object.hasOwn(messages, language)) return language as Locale;
  }
  return "en";
}

export const locale = cliLocale(process.env);
export const languageTag = locale === "zh" ? "zh-CN" : locale;

export function cliMessage(
  key: Message,
  args: Readonly<Record<string, string | number>> = {},
  language: Locale = locale,
): string {
  return messages[language][key].replace(/\{(\w+)\}/g, (token, name) =>
    Object.hasOwn(args, name) ? String(args[name]) : token,
  );
}

// Pi recognizes "upstream request failed" and its underscore-delimited error
// code. Keep that signal on exactly the two failures the adapter already retries.
export function upstreamFailure(code: "upstream_error" | "route_unavailable", language = locale) {
  return cliMessage(
    "upstream",
    { code: language === "en" ? code : code + ", upstream_request_failed" },
    language,
  );
}
