import {
  appFailureTemplate,
  pacUiLocaleFromAcceptLanguage,
  type PacError,
  type PacUiLocale,
} from "@t3tools/pac-contracts";
import translations from "./errorMessages.json" with { type: "json" };

interface ErrorLine {
  readonly key: string;
  readonly values: readonly string[];
}

export interface ErrorTemplate {
  readonly lines: readonly (string | ErrorLine)[];
  readonly original: string;
}

// Keep paths, names and device diagnostics separate from the translation key.
// A value can itself contain braces, dollar signs or a different language.
export function errorText(parts: TemplateStringsArray, ...args: unknown[]): ErrorTemplate {
  const values = args.map(String);
  let key = parts[0]!;
  let original = key;
  for (const [i, value] of values.entries()) {
    const suffix = parts[i + 1]!;
    key += "{" + i + "}" + suffix;
    original += value + suffix;
  }
  return { lines: [{ key, values }], original };
}

// Keep warning boundaries explicit. A path can contain a newline or look
// exactly like the next warning, so splitting the finished string is unsafe.
export function errorLines(messages: readonly (string | ErrorTemplate)[]): ErrorTemplate {
  return {
    lines: messages.flatMap((message) => (typeof message === "string" ? [message] : message.lines)),
    original: messages
      .map((message) => (typeof message === "string" ? message : message.original))
      .join("\n"),
  };
}

// Only our own pacError responses have a body here. Never read or rewrite an
// app's proxied response, even if its status and JSON look like a PAC error.
const failures = new WeakMap<Response, { body: PacError; text: string | ErrorTemplate }>();

export function rememberFailure(response: Response, body: PacError, text: string | ErrorTemplate) {
  failures.set(response, { body, text });
  return response;
}

const catalog: Record<string, Record<PacUiLocale, string>> = translations;

function translateLine(locale: PacUiLocale, line: string | ErrorLine) {
  const key = typeof line === "string" ? line : line.key;
  if (!Object.hasOwn(catalog, key)) return undefined;
  const pattern = catalog[key]?.[locale];
  if (!pattern) return undefined;
  return typeof line === "string"
    ? pattern
    : pattern.replace(/\{(\d+)\}/g, (token, index) => line.values[Number(index)] ?? token);
}

export function localizedAppFailure(locale: PacUiLocale, message: string) {
  const line = appFailureTemplate(message);
  return line && translateLine(locale, line);
}

export function localizeFailure(
  response: Response,
  acceptLanguage: string | null | undefined,
  pathname: string,
): Response {
  if (pathname.startsWith("/pac/cli/") || pathname.startsWith("/pac/dev/")) return response;
  const failure = failures.get(response);
  if (!failure) return response;
  const locale = pacUiLocaleFromAcceptLanguage(acceptLanguage);
  if (!locale) return response;
  const { body, text } = failure;
  const translated: string[] = [];
  for (const line of typeof text === "string" ? [text] : text.lines) {
    // A diagnostic can contain literal braces that happen to look like one of our keys.
    if (typeof line === "string" && /\{\d+\}/.test(line)) return response;
    const value = translateLine(locale, line);
    if (!value) return response;
    translated.push(value);
  }
  const localizedMessage = translated.join("\n");
  if (localizedMessage === body.message) return response;
  const headers = new Headers(response.headers);
  headers.append("vary", "Accept-Language");
  return new Response(JSON.stringify({ ...body, localizedMessage }), {
    status: response.status,
    headers,
  });
}
