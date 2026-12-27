import {
  htmlLanguageTag,
  PAC_UI_DEFAULT_LOCALE,
  pacUiLocaleFromAcceptLanguage,
  WEB_ACCESS,
  type WebAccessStatus,
  type WebLogoutResult,
} from "@t3tools/pac-contracts";
import { uiMessage, type UiMessage } from "../locale/messages.ts";

import type { PacModule } from "../module.ts";

const noStore = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };

function page(request: Request, status: number, key: UiMessage): Response {
  const locale =
    pacUiLocaleFromAcceptLanguage(request.headers.get("accept-language")) ?? PAC_UI_DEFAULT_LOCALE;
  const message = uiMessage(locale, key);
  return new Response(
    `<!doctype html><html lang="${htmlLanguageTag(locale)}"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>PAC</title>` +
      `<body style="font-family:system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 1rem;line-height:1.6">` +
      `<p>${message}</p></body></html>`,
    { status, headers: { ...noStore, "Content-Type": "text/html; charset=utf-8" } },
  );
}

// Only the server's single-use link can start a local browser session.
export const webAccessModule: PacModule = {
  name: "web-access",
  routes: () => [
    {
      method: "GET",
      path: WEB_ACCESS.status,
      auth: false,
      handle: async () =>
        Response.json({ origin: null } satisfies WebAccessStatus, { headers: noStore }),
    },
    {
      method: "GET",
      path: WEB_ACCESS.signedOut,
      auth: false,
      handle: async (request) => page(request, 200, "Signed out of this cloud computer."),
    },
    {
      method: "POST",
      path: WEB_ACCESS.logout,
      auth: "browser",
      handle: async (incoming, { url, endBrowserSession }) => {
        if (!endBrowserSession || incoming.headers.get("origin") !== url.origin)
          return new Response(null, { status: 403, headers: noStore });
        const names = await endBrowserSession();
        const headers = new Headers(noStore);
        for (const name of names) {
          headers.append(
            "Set-Cookie",
            `${name}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${url.protocol === "https:" ? "; Secure" : ""}`,
          );
        }
        return Response.json({ destination: WEB_ACCESS.signedOut } satisfies WebLogoutResult, {
          headers,
        });
      },
    },
  ],
};
