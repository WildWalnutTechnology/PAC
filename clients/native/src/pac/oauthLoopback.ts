// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- A one-shot loopback listener, outside Effect.
/**
 * 连接器 sign-ins for services that only accept a 127.0.0.1 redirect (Vercel, Square, …): while the
 * person signs in in their browser, the App listens on that address once, hands the full callback
 * URL to the page (which passes it to the cloud computer) and shows "you can close this tab".
 */
import * as NodeHttp from "node:http";
import { getLocale, msg } from "gt-i18n";

import { m } from "../i18n/messages.ts";
import { escapeHtml } from "../DesktopHtml.ts";

const PAGE = (
  ok: boolean,
) => `<!doctype html><html lang="${escapeHtml(getLocale())}"><head><meta charset="utf-8"><title>PAC</title>
<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;font-family:-apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;background:#fafafa;color:#1a1a1a}
.card{max-width:420px;padding:32px 36px;border-radius:16px;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.08)}h1{font-size:18px;margin:0 0 8px;color:${ok ? "#1f9d55" : "#c0392b"}}p{margin:0;font-size:14px;color:#555}</style></head>
<body><div class="card"><h1>${escapeHtml(ok ? m(msg("Back in PAC")) : m(msg("Authorization failed")))}</h1><p>${escapeHtml(ok ? m(msg("Return to PAC to finish connecting. You can close this tab.")) : m(msg("Return to PAC and try again.")))}</p></div></body></html>`;

let active: { close: () => void } | null = null;

/** Stops a listener that is still waiting (another sign-in started, or the dialog was closed). */
export function cancelOAuthLoopback(): void {
  active?.close();
  active = null;
}

/**
 * Waits for one request to `redirectUri` (http://127.0.0.1:<port>/<path>). Resolves with the full
 * URL it was called with, or null on timeout / cancel.
 */
export function catchOAuthLoopback(
  redirectUri: string,
  timeoutMs = 10 * 60_000,
): Promise<string | null> {
  cancelOAuthLoopback();
  const target = new URL(redirectUri);
  if (
    target.protocol !== "http:" ||
    (target.hostname !== "127.0.0.1" && target.hostname !== "localhost")
  )
    return Promise.reject(
      new Error(m(msg("Only a 127.0.0.1 redirect can be caught on this device."))),
    );
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (value: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      // Let the browser receive the page before the socket goes away.
      setTimeout(() => server.close(), 200);
      if (active?.close === stop) active = null;
      resolve(value);
    };
    const server = NodeHttp.createServer((request, response) => {
      const url = new URL(request.url ?? "/", `http://${target.host}`);
      if (url.pathname !== target.pathname) {
        response.writeHead(404).end();
        return;
      }
      const ok = url.searchParams.has("code");
      response
        .writeHead(ok ? 200 : 400, {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
        })
        .end(PAGE(ok));
      finish(`${target.origin}${url.pathname}${url.search}`);
    });
    const stop = () => finish(null);
    const timer = setTimeout(stop, timeoutMs);
    server.once("error", (error) => {
      clearTimeout(timer);
      settled = true;
      reject(
        new Error(
          (error as NodeJS.ErrnoException).code === "EADDRINUSE"
            ? m(
                msg`Port ${{ port: target.port || "80" }} is in use. Close the app using it, then try signing in again.`,
              )
            : String(error),
        ),
      );
    });
    server.listen(Number(target.port || 80), target.hostname);
    active = { close: stop };
  });
}
