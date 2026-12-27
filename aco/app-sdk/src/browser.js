// Browser-safe bridge for PAC desktop apps embedded inside PAC App iframes.
// Zero dependencies; safe in browsers and SSR/tests.

/** Keep only an app-local object reference. Never accept a URL, path or navigation command. */
export function appSource(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { appId, id, revision, sheetId, range } = value;
  const validId = (v) => typeof v === "string" && /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}$/.test(v);
  if (!["pac.docs", "pac.sheets", "pac.calendar"].includes(appId) || !validId(id)) return null;
  if (revision !== undefined) {
    if (appId === "pac.docs") {
      if (typeof revision !== "string" || !/^[a-f0-9]{64}$/.test(revision)) return null;
    } else if (!Number.isSafeInteger(revision) || revision < 1) return null;
  }
  if (sheetId !== undefined && (appId !== "pac.sheets" || !validId(sheetId))) return null;
  if (
    range !== undefined &&
    (!sheetId ||
      typeof range !== "string" ||
      !/^[A-Z]{1,3}[1-9]\d{0,6}(?::[A-Z]{1,3}[1-9]\d{0,6})?$/.test(range))
  )
    return null;
  return {
    appId,
    id,
    ...(revision === undefined ? {} : { revision }),
    ...(sheetId ? { sheetId } : {}),
    ...(range ? { range } : {}),
  };
}

/**
 * Creates a postMessage bridge between an embedded PAC App and its PAC host window.
 * Pass debounceMs: 0 to publish immediately, including when clearing a context before disposal.
 */
export function createPacAppBridge({ appId, debounceMs = 400 } = {}) {
  let timer = null;
  let lastPayload = null;
  const navigateListeners = new Set();

  const post = (payload) => {
    if (typeof window === "undefined" || !window.parent || window.parent === window) return false;
    window.parent.postMessage(payload, "*");
    return true;
  };

  const onMessage = (event) => {
    if (typeof window === "undefined" || event.source !== window.parent) return;
    const data = event.data;
    if (!data || typeof data !== "object" || data.type !== "pac.app.navigate") return;
    const target = typeof data.target === "string" ? data.target : null;
    for (const listener of navigateListeners) {
      try {
        listener(target);
      } catch {
        // isolate listener errors
      }
    }
  };

  if (typeof window !== "undefined") {
    window.addEventListener("message", onMessage);
  }

  return {
    announceReady(options = {}) {
      return post({
        type: "pac.app.ready",
        ...(appId ? { appId } : {}),
        ...(options.navigate ? { navigate: true } : {}),
      });
    },

    reportContext(context = {}) {
      if (!appId && !context.appId) return;
      const payload = {
        type: "pac.app.context",
        appId: context.appId || appId,
        ...(context.target ? { target: String(context.target) } : {}),
        ...(context.title ? { title: String(context.title) } : {}),
        ...(context.page ? { page: String(context.page) } : {}),
        ...(context.url ? { url: String(context.url) } : {}),
        ...(context.selection ? { selection: context.selection } : {}),
      };
      const serialized = JSON.stringify(payload);
      if (timer !== null) clearTimeout(timer);
      timer = null;
      if (serialized === lastPayload) return;
      if (debounceMs === 0) {
        lastPayload = serialized;
        post(payload);
        return;
      }
      timer = setTimeout(() => {
        timer = null;
        lastPayload = serialized;
        post(payload);
      }, debounceMs);
    },

    askAgent(input = {}) {
      return post({
        type: "pac.app.askAgent",
        ...(appId ? { appId } : {}),
        ...(input.prompt ? { prompt: String(input.prompt) } : {}),
        ...(input.target ? { target: String(input.target) } : {}),
        ...(input.title ? { title: String(input.title) } : {}),
        ...(input.selection ? { selection: input.selection } : {}),
      });
    },

    openSource(input) {
      const target = appSource(input);
      if (!target || typeof navigator === "undefined" || !navigator.userActivation?.isActive)
        return false;
      return post({ type: "pac:open-source", target });
    },

    requestExternalMcp() {
      return post({
        type: "pac.app.externalMcp",
        ...(appId ? { appId } : {}),
      });
    },

    onNavigate(listener) {
      navigateListeners.add(listener);
      return () => navigateListeners.delete(listener);
    },

    dispose() {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      navigateListeners.clear();
      if (typeof window !== "undefined") {
        window.removeEventListener("message", onMessage);
      }
    },
  };
}

/**
 * A PAC frame URL can contain a bearer session in its path, and can point at a
 * device-local tunnel. Use an app-relative reference there. A standalone site
 * can use its HTTPS entry, without forwarding any location query or fragment.
 */
export function appLinkBase(appId, page = window) {
  const { protocol, hostname, origin, pathname } = page.location;
  if (
    page.parent !== page ||
    protocol !== "https:" ||
    /(?:^|\.)localhost\.?$|^127\.|^\[::1\]$|^0\.0\.0\.0$/i.test(hostname) ||
    /\/(?:pac\/app|~s)(?:\/|$)/i.test(pathname)
  ) return appId;
  return origin + pathname;
}

// Print a detached copy of the document only. The host NEVER visits an app URL,
// fetches an attachment or receives cookies, scripts or form contents.
export function printOnDevice(root, { name, mode, css, title, omit, paper }) {
  const send = globalThis.window?.__pacPrintDocument;
  if (typeof send !== "function") return false;
  if (!root || !name || (mode !== "print" && mode !== "pdf")) {
    throw new Error("Invalid print document");
  }

  const document = root.ownerDocument;
  const detached = document.implementation.createHTMLDocument("");
  const copy = detached.importNode(root, true);
  const targets = copy.querySelectorAll("img, canvas");
  if (omit) copy.querySelectorAll(omit).forEach((node) => node.remove());
  copy.querySelectorAll(
    "script, style, link, meta, base, iframe, object, embed, form, input, textarea, select, button, source, template, [hidden]",
  ).forEach((node) => node.remove());
  root.querySelectorAll("img, canvas").forEach((source, index) => {
    const target = targets[index];
    if (!copy.contains(target)) return;
    const width = source.naturalWidth ?? source.width;
    const height = source.naturalHeight ?? source.height;
    if (!width || !height) throw new Error("Print image is not ready");
    const canvas = document.createElement("canvas");
    const scale = Math.min(1, 2048 / Math.max(width, height));
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    try {
      canvas.getContext("2d").drawImage(source, 0, 0, canvas.width, canvas.height);
      const image = detached.createElement("img");
      image.src = canvas.toDataURL("image/png");
      image.alt = target.getAttribute("alt") || "";
      image.style.cssText = target.style.cssText;
      image.className = target.className;
      target.replaceWith(image);
    } finally {
      canvas.width = canvas.height = 0;
    }
  });
  for (const node of [copy, ...copy.querySelectorAll("*")]) {
    for (const key of node.getAttributeNames()) {
      if (/^(?:on|data-)|^(?:href|xlink:href|srcset|contenteditable|poster|action|srcdoc|nonce)$/i.test(key) ||
          (key === "src" && node.localName !== "img")) node.removeAttribute(key);
    }
  }
  if (title) {
    const heading = detached.createElement("h1");
    heading.textContent = title;
    detached.body.append(heading);
  }
  detached.body.append(copy);
  const html = "<style>" + css + "</style>" + detached.body.innerHTML;
  const file = new Blob([JSON.stringify({
    html,
    width: paper?.width ?? 794,
    height: paper?.height ?? 1123,
    margin: paper ? 0 : 48,
  })], { type: "application/vnd.pac.print+json" });
  if (file.size > 16 * 1024 * 1024) throw new Error("Print document is too large");
  send(file, name + ".pdf", mode);
  return true;
}
