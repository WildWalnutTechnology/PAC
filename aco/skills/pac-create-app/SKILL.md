---
name: pac-create-app
description: Create, install, and live-iterate a personal AI-native app for PAC (Web UI + MCP server + persistent data) on the user's cloud computer so it runs in PAC's desktop, side panel, and multi-desktop Spaces.
metadata:
  pac:
    requires: [pac_app_install, pac_desktop_open, pac_app_restart]
---

# Creating an app for PAC

When the user asks to create a new personal app, dashboard, tracker, mini-tool, or collaborative canvas that should live inside their PAC cloud computer (with its own icon, side-panel window, persistent storage, and MCP tools so Agents can read and update it later), build a lightweight **Node Runner app for PAC** under `~/pac-apps/<slug>/`.

No `Dockerfile` or `docker build` is needed for the default fast path: PAC mounts your folder into a `node:24-alpine` container alongside `@t3tools/pac-app-sdk` and a persistent `/data` volume, starting in ~2 seconds.

## 1. Directory Layout (`~/pac-apps/<slug>/`)

Keep `<slug>` short, lowercase alphanumeric + hyphens (e.g. `pomodoro`, `habit-tracker`, `geo-dashboard`).
Always prefix `id` with `custom.` (e.g. `custom.pomodoro`).

```
~/pac-apps/<slug>/
├── pac-app.json        # Manifest (runner, port, health, mcp, aliases, icon)
├── server.mjs          # Node 24 ESM HTTP + MCP server using @t3tools/pac-app-sdk
└── public/
    └── index.html      # Single-file or modular UI using RELATIVE URLs only
```

## 2. Manifest (`pac-app.json`)

```json
{
  "id": "custom.<slug>",
  "version": "0.1.0",
  "description": "One-sentence summary of what this app does and when Agents should use it.",
  "ui": {
    "title": "<Display Title>",
    "icon": "sparkles",
    "entry": "/",
    "singleWindow": true,
    "aliases": ["<中文别名>", "<English alias>"]
  },
  "runtime": {
    "runner": "node",
    "entry": "server.mjs",
    "port": 8080,
    "health": "/healthz"
  },
  "mcp": {
    "endpoint": "/mcp"
  },
  "data": {
    "volumes": ["/data"]
  },
  "needs": {
    "memory_mb": 256,
    "network": "none",
    "idle_stop": "30m"
  }
}
```

- Set `"network": "egress"` **only** if the app genuinely calls external APIs; default to `"none"`.
- Pick a clean icon name if helpful (or omit to use the default glyph).
- Never use `pac.` or `catalog.` as the `id` prefix; local apps must use `custom.<slug>`.

## 3. Server (`server.mjs`)

`@t3tools/pac-app-sdk` is automatically available to `import` inside the container (mounted at `/opt/pac/node_modules/@t3tools/pac-app-sdk`), and Node 24 also ships `node:sqlite` (`DatabaseSync`) if you need relational storage.

Required endpoints:

1. `GET /healthz` → `200 OK` (`{"ok":true}`)
2. `POST /mcp` (and `GET/DELETE /mcp`) → `mcp.handle(req, res)` from `createMcpServer(...)`
3. `GET /api/events` → `createSseHub()` stream so MCP writes immediately update the live UI in the side panel
4. `GET /sdk/browser.js` → serve `${process.env.PAC_APP_SDK_DIR}/src/browser.js` as `application/javascript` so the frontend can use `createPacAppBridge`
5. Static assets from `./public/` (read fresh from disk so HTML/CSS/JS edits reflect immediately on reload)

```js
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import {
  createMcpServer,
  createSseHub,
  readJsonBody,
  readVisitor,
  sendJson,
  VersionedStore,
} from "@t3tools/pac-app-sdk";

const PORT = Number(process.env.PORT || 8080);
const DATA_DIR = process.env.PAC_DATA_DIR || "/data";
const APP_ID = process.env.PAC_APP_ID || "custom.app";
const PUBLIC_DIR = resolve("public");
const SDK_BROWSER = process.env.PAC_APP_SDK_DIR
  ? join(process.env.PAC_APP_SDK_DIR, "src", "browser.js")
  : null;

const store = await new VersionedStore(join(DATA_DIR, "items")).init();
const hub = createSseHub();

const mcp = createMcpServer({
  name: APP_ID,
  version: "0.1.0",
  instructions: `Call pac_desktop_open(appId="${APP_ID}") after updating data so the user sees changes live.`,
  tools: [
    {
      name: "items.list",
      description: "List all items.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      annotations: { readOnlyHint: true },
      handler: async () => ({ items: await store.list() }),
    },
    {
      name: "items.save",
      description: "Create or update an item.",
      inputSchema: {
        type: "object",
        properties: {
          id: { type: "string" },
          title: { type: "string" },
          expectedVersion: { type: "integer" },
        },
        required: ["id", "title"],
        additionalProperties: false,
      },
      handler: async ({ id, title, expectedVersion }, { visitor }) => {
        const saved = await store.write(
          id,
          expectedVersion,
          (prev) => ({ ...(prev ?? {}), title }),
          { updatedBy: visitor ?? undefined },
        );
        hub.publish("all", "changed", { id });
        return saved;
      },
    },
  ],
});

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
};

createServer(async (req, res) => {
  const url = new URL(req.url || "/", "http://app.local");
  const path = url.pathname;
  if (path === "/healthz") return sendJson(res, 200, { ok: true });
  if (path === "/mcp") return mcp.handle(req, res);
  if (path === "/api/events") return hub.handle(req, res, "all");
  if (path === "/sdk/browser.js" && SDK_BROWSER) {
    res.writeHead(200, { "content-type": "application/javascript; charset=utf-8" });
    return res.end(await readFile(SDK_BROWSER));
  }
  if (path === "/api/items" && req.method === "GET") {
    return sendJson(res, 200, { items: await store.list(), visitor: readVisitor(req) });
  }
  if (path === "/api/items" && req.method === "POST") {
    const body = await readJsonBody(req);
    const id = String(body.id || Date.now());
    const saved = await store.write(
      id,
      body.expectedVersion,
      (prev) => ({ ...(prev ?? {}), ...body }),
      { updatedBy: readVisitor(req) ?? undefined },
    );
    hub.publish("all", "changed", { id });
    return sendJson(res, 200, saved);
  }
  const rel = path === "/" ? "index.html" : path.replace(/^\/+/, "");
  const file = resolve(PUBLIC_DIR, rel);
  if (!file.startsWith(PUBLIC_DIR)) return sendJson(res, 403, { error: "forbidden" });
  try {
    const buf = await readFile(file);
    res.writeHead(200, { "content-type": MIME[extname(file)] || "application/octet-stream" });
    res.end(buf);
  } catch {
    res.writeHead(404);
    res.end("Not found");
  }
}).listen(PORT, "0.0.0.0");
```

## 4. Frontend Rules (CRITICAL)

1. **ONLY use relative URLs** — never `/api/...` or `/sdk/...`. PAC's gateway may embed the app under `/pac/app/<id>/~s/<session>/`, so always use `api/items`, `api/events`, `sdk/browser.js` (or `new URL("api/items", document.baseURI)`).
2. **Support Light & Dark mode cleanly** using `@media (prefers-color-scheme: dark)` and neutral PAC Paper surfaces (`#FFFFFF` / `#F7F7F7` light, `#121214` / `#1A1A1E` dark, subtle `1px` hairlines, crisp typography).
3. **Wire `@t3tools/pac-app-sdk/browser`** so the host side panel gets live context and in-place navigation:
   ```html
   <script type="module">
     import { createPacAppBridge } from "./sdk/browser.js";
     const pac = createPacAppBridge({ appId: "custom.<slug>" });
     pac.announceReady({ navigate: true });
     pac.onNavigate((target) => {
       /* switch view if applicable */
     });
     // Whenever the user opens or selects an item:
     pac.reportContext({
       target: activeId,
       title: activeTitle,
       selection: { kind: "item", ids: [activeId], summary: activeTitle },
     });
   </script>
   ```
4. **Subscribe to `new EventSource("api/events")`** so any write made by an Agent through MCP immediately updates the live UI without manual refresh.

## 5. Install, Open Live, and Iterate

1. **Before calling `pac_app_install`**, tell the user the app folder path (`~/pac-apps/<slug>`), port, network setting, and tools it exposes (`pac_app_install` asks for user approval).
2. Install:
   ```json
   pac_app_install({ "dir": "~/pac-apps/<slug>" })
   ```
   This starts the container (~2s), verifies `/healthz`, and discovers all `/mcp` tools immediately.
3. Open live beside the chat:
   ```json
   pac_desktop_open({ "appId": "custom.<slug>" })
   ```
4. **Iterating on user feedback**:
   - Edited `public/*` static files only → ask the user to reload or re-trigger SSE (no container restart needed).
   - Edited `server.mjs` (new API or new MCP tools) → call `pac_app_restart({ appId: "custom.<slug>" })` (automatically re-syncs MCP tools!).
   - Edited `pac-app.json` (new title, aliases, memory, network, or env) → call `pac_app_install({ dir: "~/pac-apps/<slug>", replace: true })` (preserves `/data`!).
5. **Troubleshooting**: call `pac_app_logs({ appId: "custom.<slug>", tail: 80 })` if startup or a tool fails.

## 6. Complex / Multi-Language Apps (Optional Dockerfile Path)

If the app needs Python, Rust, native binaries, or npm packages, write a standard `Dockerfile` in `~/pac-apps/<slug>/`, set `"runtime": { "image": "pac-local/<slug>:0.1.0", "port": 8080, "health": "/healthz" }` in `pac-app.json` (using `COPY --from=sdk` if you want `@t3tools/pac-app-sdk`), and run `pac_app_install({ dir: "~/pac-apps/<slug>" })` — PAC automatically builds the `Dockerfile` and installs it.
