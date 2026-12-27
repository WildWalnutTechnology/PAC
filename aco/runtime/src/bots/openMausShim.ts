/**
 * Runs in the OpenMausBot page before its own bundle. That app addresses its server with
 * root-absolute paths (`/api/...`); inside PAC it is served below a session prefix, so those
 * addresses are re-rooted here instead of in a fork of the app. It also tells the PAC shell which
 * conversation is open, since the app keeps that out of the address bar.
 */
export const OPEN_MAUS_SHIM = String.raw`(() => {
  const base = new URL(".", location.href).pathname.replace(/\/$/, "");
  const owned = /^\/(?:api(?:[/?#]|$)|\.well-known\/openmausbot\/|app-icon|apple-touch-icon|manifest\.webmanifest|novnc-NOTICE\.txt)/;
  const map = (value) => {
    if (value == null || value === "") return value;
    let url;
    try {
      url = new URL(String(value), location.href);
    } catch {
      return value;
    }
    const socket = /^wss?:$/.test(url.protocol) && url.host === location.host;
    if (url.origin !== location.origin && !socket) return value;
    if (!owned.test(url.pathname) || url.pathname.startsWith(base + "/")) return value;
    url.pathname = base + url.pathname;
    return url.href;
  };
  const tell = (message) => {
    if (window.parent !== window) window.parent.postMessage({ source: "pac-omb", ...message }, "*");
  };
  const nativeFetch = window.fetch;
  window.fetch = function (input, init) {
    const from = input instanceof Request ? input.url : input;
    const to = map(from);
    const sent =
      input instanceof Request
        ? nativeFetch.call(this, to === from ? input : new Request(to, input), init)
        : nativeFetch.call(this, to, init);
    // PAC ended this page's session (it expires, and a server restart drops it). The shell
    // opens a new one; the app itself has no sign-in to fall back to here.
    if (to !== from || String(to).includes(base + "/api/"))
      sent.then((response) => {
        if (response.status === 401) tell({ type: "expired" });
      }, () => undefined);
    return sent;
  };
  const open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    return open.call(this, method, map(url), ...rest);
  };
  for (const name of ["EventSource", "WebSocket"]) {
    const Native = window[name];
    if (!Native) continue;
    window[name] = new Proxy(Native, {
      construct: (target, [url, ...rest]) => new target(map(url), ...rest),
    });
  }
  if (navigator.sendBeacon) {
    const beacon = navigator.sendBeacon.bind(navigator);
    navigator.sendBeacon = (url, data) => beacon(map(url), data);
  }
  const attrs = new Set(["src", "href", "poster"]);
  const setAttribute = Element.prototype.setAttribute;
  Element.prototype.setAttribute = function (name, value) {
    return setAttribute.call(this, name, attrs.has(String(name).toLowerCase()) ? map(value) : value);
  };
  const reroot = (proto, prop) => {
    const d = proto && Object.getOwnPropertyDescriptor(proto, prop);
    if (!d || !d.set) return;
    Object.defineProperty(proto, prop, {
      ...d,
      set(value) {
        d.set.call(this, map(value));
      },
    });
  };
  for (const [ctor, prop] of [
    ["HTMLImageElement", "src"],
    ["HTMLMediaElement", "src"],
    ["HTMLSourceElement", "src"],
    ["HTMLIFrameElement", "src"],
    ["HTMLEmbedElement", "src"],
    ["HTMLVideoElement", "poster"],
    ["HTMLAnchorElement", "href"],
    ["HTMLLinkElement", "href"],
  ])
    reroot(window[ctor] && window[ctor].prototype, prop);
  const windowOpen = window.open;
  window.open = function (url, ...rest) {
    return windowOpen.call(this, map(url), ...rest);
  };

  // The PAC shell and this page can be different origins (desktop and tablet shells), so the
  // open conversation travels by message. The app stores it under this key on every switch.
  const LAST = "openmausbot.lastConversation.v1";
  const setItem = Storage.prototype.setItem;
  Storage.prototype.setItem = function (key, value) {
    setItem.call(this, key, value);
    if (this === window.localStorage && key === LAST) tell({ type: "conversation", value: String(value) });
  };
  // The app's "system" look follows the device. Inside PAC it follows the App's own light or
  // dark setting, which the shell passes in the address and on every later change.
  const appearance = new URLSearchParams(location.search);
  let theme = appearance.get("pacTheme");
  if (theme !== "dark" && theme !== "light") theme = null;
  const setAvatarStyle = (value) => {
    if (value !== "card" && value !== "3d") return;
    if (document.documentElement.dataset.pacAvatarStyle === value) return;
    document.documentElement.dataset.pacAvatarStyle = value;
    window.dispatchEvent(new Event("pac-avatar-style"));
  };
  setAvatarStyle(appearance.get("pacAvatarStyle"));
  const nativeMatch = window.matchMedia && window.matchMedia.bind(window);
  const queries = new Map();
  const scheme = (wanted) => {
    let query = queries.get(wanted);
    if (query) return query;
    const watchers = new Set();
    query = {
      media: "(prefers-color-scheme: " + wanted + ")",
      onchange: null,
      get matches() {
        return theme === wanted;
      },
      addEventListener: (type, fn) => void (type === "change" && fn && watchers.add(fn)),
      removeEventListener: (type, fn) => void watchers.delete(fn),
      addListener: (fn) => void (fn && watchers.add(fn)),
      removeListener: (fn) => void watchers.delete(fn),
      dispatchEvent: () => true,
      changed() {
        const event = { matches: theme === wanted, media: query.media };
        for (const fn of [...watchers, query.onchange]) {
          try {
            if (typeof fn === "function") fn.call(query, event);
            else if (fn && typeof fn.handleEvent === "function") fn.handleEvent(event);
          } catch {}
        }
      },
    };
    queries.set(wanted, query);
    return query;
  };
  if (nativeMatch)
    window.matchMedia = (text) => {
      const wanted = /^\(\s*prefers-color-scheme\s*:\s*(dark|light)\s*\)$/.exec(String(text).trim());
      return theme && wanted ? scheme(wanted[1]) : nativeMatch(text);
    };
  window.addEventListener("message", (event) => {
    if (event.source !== window.parent || window.parent === window) return;
    const data = event.data;
    if (!data || data.source !== "pac" || data.type !== "theme") return;
    setAvatarStyle(data.avatarStyle);
    if ((data.value !== "dark" && data.value !== "light") || data.value === theme) return;
    const first = theme === null;
    theme = data.value;
    // Queries made before the first value belong to the browser and cannot be redirected.
    if (first) location.reload();
    else for (const query of queries.values()) query.changed();
  });
  window.addEventListener("DOMContentLoaded", () => tell({ type: "ready" }));
  let title = "";
  setInterval(() => {
    if (document.title === title) return;
    title = document.title;
    tell({ type: "title", value: title });
  }, 1500);
})();`;

/**
 * Entry points PAC does not offer inside the app: voice (calls and dictation), AI avatar
 * generation, the upstream connected-apps and skill catalogues, and the Bot's own screen. PAC
 * supplies tools, skills and the desktop itself. The selectors are upstream's own markers for
 * these controls.
 */
export const OPEN_MAUS_STYLE = [
  "[data-call-button]",
  '[data-composer-end="mic"]',
  '[data-avatar-tab="generate"]',
  "[data-mausbot-welcome-generate]",
  '[data-panel-row="voice"]',
  '[data-panel-row="where"]',
  '[data-sidebar-nav="apps"]',
  '[data-sidebar-nav="skills"]',
  '[data-tour="computer"]',
]
  .join(",")
  .concat("{display:none!important}");
