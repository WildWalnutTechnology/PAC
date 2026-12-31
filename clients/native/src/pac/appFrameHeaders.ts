/**
 * Allows container apps served behind Pac's app gateway (`http://<slug>.localhost:<port>/...` or
 * `/pac/app/...`) to render inside Pac's desktop and settings iframes, even when the upstream app
 * (such as Vaultwarden) sends `X-Frame-Options` or CSP `frame-ancestors 'self'`, or an older cloud
 * runtime sets `SameSite=Lax` on `<slug>.localhost` cookies.
 */
import { crossSiteAppCookie, isAppSubdomainUrl } from "@t3tools/pac-contracts";
import type * as Electron from "electron";

export const PAC_APP_FRAME_URL_PATTERNS: string[] = [
  "http://*.localhost:*/*",
  "http://127.0.0.1:*/pac/app/*",
  "http://localhost:*/pac/app/*",
  "http://[::1]:*/pac/app/*",
  "https://*/pac/app/*",
];

const FRAME_BLOCKING_HEADERS = new Set(["x-frame-options", "cross-origin-resource-policy"]);
const CSP_HEADERS = new Set(["content-security-policy", "content-security-policy-report-only"]);

export function stripCspFrameAncestors(value: string): string | null {
  const kept: string[] = [];
  for (const raw of value.split(";")) {
    const part = raw.trim();
    if (part.length === 0) continue;
    if (/^frame-ancestors(?:\s|$)/i.test(part)) {
      const comma = part.indexOf(",");
      if (comma !== -1) {
        const rest = part.slice(comma + 1).trim();
        if (rest.length > 0) kept.push(rest);
      }
      continue;
    }
    kept.push(part);
  }
  return kept.length > 0 ? kept.join("; ") : null;
}

export function sanitizeAppFrameHeaders(
  headers: Record<string, string[]> | undefined,
  options: { readonly hostOrigin?: boolean } = {},
): Record<string, string[]> | undefined {
  if (!headers) return headers;
  let changed = false;
  const next: Record<string, string[]> = {};
  for (const [key, values] of Object.entries(headers)) {
    const name = key.toLowerCase();
    if (FRAME_BLOCKING_HEADERS.has(name)) {
      changed = true;
      continue;
    }
    if (CSP_HEADERS.has(name)) {
      const cleaned = values
        .map((value) => stripCspFrameAncestors(value))
        .filter((value): value is string => value !== null);
      if (cleaned.length !== values.length || cleaned.some((value, i) => value !== values[i])) {
        changed = true;
      }
      if (cleaned.length > 0) next[key] = cleaned;
      continue;
    }
    if (options.hostOrigin && name === "set-cookie") {
      const normalized = values.map((value) => crossSiteAppCookie(value));
      if (normalized.some((value, i) => value !== values[i])) changed = true;
      next[key] = normalized;
      continue;
    }
    next[key] = values;
  }
  return changed ? next : headers;
}

export function installAppFrameHeaders(session: Electron.Session): void {
  session.webRequest.onHeadersReceived(
    { urls: PAC_APP_FRAME_URL_PATTERNS },
    (details, callback) => {
      const responseHeaders = sanitizeAppFrameHeaders(details.responseHeaders, {
        hostOrigin: isAppSubdomainUrl(details.url),
      });
      callback(responseHeaders ? { responseHeaders } : {});
    },
  );
}
