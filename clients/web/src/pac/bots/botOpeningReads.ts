// Packaged PAC desktop and native iOS/iPad hosts serve the shell locally while
// the session document comes across the tunnel or relay. Fetch the first chat,
// session and model list in parallel with the iframe document.
function isTrustedOpeningHostOrigin(origin: string): boolean {
  if (origin === "t3code://app") return true;
  return (
    typeof window !== "undefined" &&
    window.__pacFormFactor !== undefined &&
    /^http:\/\/127\.0\.0\.1:\d+$/u.test(origin)
  );
}

export function startBotOpeningReads(frame: HTMLIFrameElement, url: URL, closed: AbortSignal) {
  if (
    !isTrustedOpeningHostOrigin(location.origin) ||
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    (location.origin === "t3code://app" && url.hostname !== "127.0.0.1") ||
    !/^\/pac\/omb\/~s\/[\w-]+\/$/u.test(url.pathname)
  )
    return;

  // oxlint-disable-next-line effecttsgo/crypto-random-uuid -- This runs before the renderer runtime loads in the secure native shell context.
  const nonce = crypto.randomUUID();
  url.searchParams.set("pacStart", nonce);
  if (location.origin !== "t3code://app") {
    url.searchParams.set("pacHost", location.origin);
  }
  const bot = url.searchParams.get("bot") || url.searchParams.get("pacResume");
  const snapshot = "/api/bots?messages=32&tail=2" + (bot ? "&open=" + encodeURIComponent(bot) : "");
  const signal = AbortSignal.any([closed, AbortSignal.timeout(5_000)]);
  // Only the path session authenticates these GETs. Never forward an outer
  // credential, a cookie, a redirect, or a path requested by the child.
  const read = (path: string) =>
    fetch(new URL(path.slice(1), url), {
      signal,
      cache: "no-store",
      credentials: "omit",
      redirect: "error",
      referrerPolicy: "no-referrer",
    })
      .then((response) =>
        response.status === 200 &&
        response.headers.get("content-type")?.includes("application/json")
          ? response.arrayBuffer()
          : null,
      )
      .catch(() => null);
  // Queue the document first so it can start parsing while these bodies arrive.
  const navigating = new Promise<void>((resolve) => window.setTimeout(resolve, 0));
  const reads = new Map(
    [snapshot, "/api/auth/session", "/api/instances"].map((path) => [
      path,
      navigating.then(() => read(path)),
    ]),
  );
  const receive = (event: MessageEvent) => {
    const port = event.ports[0];
    if (
      !port ||
      event.source !== frame.contentWindow ||
      event.origin !== url.origin ||
      event.data?.source !== "pac-opening" ||
      event.data.nonce !== nonce
    )
      return;
    const path = event.data.path;
    const pending = reads.get(path);
    reads.delete(path);
    if (!reads.size) window.removeEventListener("message", receive);
    if (!pending) {
      port.postMessage(null);
      port.close();
      return;
    }
    port.postMessage("pending");
    // Reply to the requesting document, even if the frame later navigates.
    void pending.then((body) => {
      if (body && !signal.aborted) port.postMessage(body, [body]);
      else port.postMessage(null);
      port.close();
    });
  };
  window.addEventListener("message", receive, { signal });
}
