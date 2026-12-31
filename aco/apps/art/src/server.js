import { createServer } from "node:http";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createSseHub,
  readJsonBody,
  readVisitor,
  sendJson,
  VersionConflictError,
} from "@t3tools/pac-app-sdk";
import { icons } from "lucide";
import manifest from "../pac-app.json" with { type: "json" };
import { assetsAt, MAX_ATTACHMENT, MAX_BYTES } from "./assets.js";
import { projectsAt, problem } from "./projects.js";
import { artTools } from "./tools.js";
import { libraryAt } from "./library.js";
import { viewerAsset, decoderContext } from "./viewerAssets.js";
import { worksAt } from "./works.js";
import { personalAt } from "./personal.js";

const publicDir = fileURLToPath(new URL("../public/", import.meta.url));
const sdk = fileURLToPath(import.meta.resolve("@t3tools/pac-app-sdk/browser"));
const mime = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".wasm": "application/wasm",
  ".gz": "application/gzip",
  ".icc": "application/octet-stream",
  ".bcmap": "application/octet-stream",
  ".tflite": "application/octet-stream",
  ".binarypb": "application/octet-stream",
  ".data": "application/octet-stream",
  ".pfb": "application/octet-stream",
  ".ttf": "font/ttf",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
};
const localOwner = { kind: "user", id: "owner", label: "本地预览" };

export async function createArtServer({ dir, local = false, previewGateway }) {
  if (previewGateway && !local) throw Error("ACO preview is loopback-only.");
  const hub = createSseHub();
  const projects = await projectsAt(join(dir, "projects"), hub);
  const assets = await assetsAt(join(dir, "assets"));
  const attachments = await assetsAt(join(dir, "attachments"), true);
  const works = await worksAt(join(dir, "works"), projects, assets);
  const library = await libraryAt(join(dir, "library"), hub);
  const personal = await personalAt(join(dir, "personal"), projects);
  const mcp = artTools(manifest, projects, assets);

  async function handle(req, res) {
    const { pathname, searchParams } = new URL(req.url, "http://art.local");
    const method = req.method;
    const get = method === "GET" || method === "HEAD";
    const ok = (data) => sendJson(res, 200, data);
    res.setHeader("x-content-type-options", "nosniff");
    res.setHeader("cache-control", "no-store");
    res.setHeader("referrer-policy", "no-referrer");
    res.setHeader(
      "content-security-policy",
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; media-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'none'",
    );
    if (pathname === "/healthz") return ok({ ok: true });
    // Only the separate, opt-in development host can supply the ACO gateway.
    // Ordinary standalone sessions have no credentials or generation routes.
    if (previewGateway) {
      const host = "127.0.0.1:" + req.socket.localPort;
      const origin = "http://" + host;
      res.setHeader("x-frame-options", "DENY");
      const site = req.headers["sec-fetch-site"];
      // Opening the homepage from another tab may count as cross-site.
      // That exception never applies to local data, jobs or submissions.
      const home = get && (pathname === "/" || pathname === "/index.html");
      if (
        req.headers.host !== host ||
        (!home && site && !["same-origin", "none"].includes(site)) ||
        (!home && req.headers.origin && req.headers.origin !== origin) ||
        (!get && req.headers.origin !== origin)
      )
        throw problem(403, "请从本机 PAC Art 预览打开。");
      const match = /^\/~pac\/art(\/.*)?$/.exec(pathname);
      if (match) {
        const input = new Request(origin + pathname, {
          method,
          headers: Object.fromEntries(
            ["content-type", "x-art-kind", "x-art-model", "x-art-revision"].map((k) => [
              k,
              req.headers[k] || "",
            ]),
          ),
          ...(!get && { body: Readable.toWeb(req), duplex: "half" }),
        });
        const reply = await previewGateway.handle(input, match[1] || "");
        res.statusCode = reply.status;
        res.setHeader("content-type", reply.headers.get("content-type") || "application/octet-stream");
        if (reply.body && method !== "HEAD") await pipeline(Readable.fromWeb(reply.body), res);
        else {
          await reply.body?.cancel();
          res.end();
        }
        return;
      }
    }
    if (local && get && pathname === "/~pac/art") return ok({ standalone: true });
    if (!get && req.headers["sec-fetch-site"] === "cross-site") throw problem(403, "请从 PAC Art 操作。");
    const visitor = local ? localOwner : readVisitor(req);
    if (pathname === "/mcp") {
      if (!visitor) throw problem(403, "请通过 ACO 调用工具。", "forbidden");
      return mcp.handle(req, res);
    }

    if (pathname.startsWith("/api/")) {
      if (visitor?.kind !== "user") throw problem(403, "请从 PAC 桌面打开 PAC Art。", "forbidden");
      if (get && pathname === "/api/events") return hub.handle(req, res, "all");
      if (pathname === "/api/assets" || pathname === "/api/attachments") {
        const attachment = pathname === "/api/attachments";
        if (get) return ok({ assets: await (attachment ? attachments : assets).list() });
        if (method === "POST") {
          if (!/^application\/octet-stream(?:;|$)/i.test(req.headers["content-type"] ?? ""))
            throw problem(415, "请上传二进制素材。");
          if (Number(req.headers["content-length"]) > (attachment ? MAX_ATTACHMENT : MAX_BYTES))
            throw problem(413, attachment ? "附件不能超过 20 MB。" : "视频不能超过 96 MB。");
          return ok(await (attachment ? attachments : assets).put(req));
        }
      }
      const file = /^\/api\/(assets|attachments)\/([a-f0-9]+\.\w+)$/.exec(pathname);
      if (file && get) return (file[1] === "attachments" ? attachments : assets).serve(file[2], req, res);
      if (!get && !/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? ""))
        throw problem(415, "请使用 JSON。");
      const part = /^\/api\/personal\/(profile|arti|context|features|schedules|clips|dates)$/.exec(
        pathname,
      )?.[1];
      if (part && (get || method === "PUT")) {
        if (!get && (part === "context" || part === "features" || part === "dates"))
          throw problem(405, "此处仅支持读取设置。");
        const data = get ? undefined : await readJsonBody(req, 2 * 1024 * 1024);
        if (!get && !data) throw problem(400, "请填写保存内容。");
        return ok(await personal(visitor, part, searchParams.get("instanceId") ?? "", data));
      }
      if (pathname === "/api/works") {
        if (get) return ok({ works: await works.list(visitor, searchParams.get("project")) });
        if (method === "POST") return ok(await works.save(null, await readJsonBody(req, 8192), visitor));
      }
      const work = /^\/api\/works\/([a-zA-Z0-9_-]+)(\/remix)?$/.exec(pathname);
      if (work) {
        if (work[2] && method === "POST")
          return ok(await works.remix(work[1], (await readJsonBody(req, 512))?.version, visitor));
        if (!work[2] && get) return ok(await works.get(work[1], visitor));
        if (!work[2] && method === "PUT")
          return ok(await works.save(work[1], await readJsonBody(req, 8192), visitor));
        if (!work[2] && method === "DELETE") {
          await works.withdraw(work[1], (await readJsonBody(req, 512))?.version, visitor);
          return ok({ removed: true });
        }
      }
      if (pathname === "/api/library") {
        if (get) return ok({ items: await library.list() });
        if (method === "POST")
          return ok(await library.save(null, await readJsonBody(req, 96 * 1024), visitor));
      }
      const itemId = /^\/api\/library\/([a-zA-Z0-9_-]+)$/.exec(pathname)?.[1];
      if (itemId && (method === "PUT" || method === "DELETE")) {
        const data = await readJsonBody(req, 96 * 1024);
        if (method === "PUT") return ok(await library.save(itemId, data, visitor));
        await library.remove(itemId, data.version);
        return ok({ removed: true });
      }
      if (pathname === "/api/projects") {
        if (get) return ok({ projects: await projects.list() });
        if (method === "POST") return ok(await projects.create(await readJsonBody(req), visitor));
      }
      const projectHistory = /^\/api\/projects\/([a-zA-Z0-9_-]+)\/history$/.exec(pathname)?.[1];
      if (get && projectHistory) {
        const version = searchParams.get("version");
        return ok(
          await projects.history(
            projectHistory,
            searchParams.get("page"),
            version === null ? null : Number(version),
            searchParams.get("layer"),
          ),
        );
      }
      const id = /^\/api\/projects\/([a-zA-Z0-9_-]+)$/.exec(pathname)?.[1];
      if (id) {
        if (get) return ok(await projects.read(id));
        const body = await readJsonBody(req);
        if (method === "PUT") return ok(await projects.replace(id, body.version, body, visitor));
        if (method === "DELETE") {
          await projects.remove(id, body.version);
          return ok({ removed: true });
        }
      }
    }

    if (get && pathname === "/icons.json") {
      const names = new URL(req.url, "http://art.local").searchParams.get("names")?.split(",") ?? [];
      return ok(
        Object.fromEntries(
          names
            .slice(0, 200)
            .filter((name) => Object.hasOwn(icons, name))
            .map((name) => [name, icons[name]]),
        ),
      );
    }
    const relative = pathname === "/" ? "index.html" : pathname.slice(1);
    const viewer = viewerAsset(relative);
    const file = relative === "sdk/browser.js" ? sdk : (viewer ?? resolve(publicDir, relative));
    if (get && (file === sdk || viewer || file.startsWith(publicDir)) && mime[extname(file)]) {
      const info = await stat(file);
      if (!info.isFile()) throw problem(404, "找不到该内容。", "not_found");
      const tag = 'W/"' + info.size + "-" + info.mtimeMs + '"';
      res.setHeader("cache-control", "no-cache");
      res.setHeader("etag", tag);
      if (decoderContext(relative)) {
        // Only the dedicated decoders can compile their bundled WebAssembly.
        res.setHeader(
          "content-security-policy",
          "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'; base-uri 'none'; form-action 'none'",
        );
      }
      if (req.headers["if-none-match"] === tag) {
        res.writeHead(304);
        return res.end();
      }
      res.writeHead(200, {
        "content-type": mime[extname(file)],
        "content-length": info.size,
      });
      if (method === "HEAD") return res.end();
      return pipeline(createReadStream(file), res);
    }
    throw problem(404, "找不到该内容。", "not_found");
  }
  const server = createServer((req, res) => {
    handle(req, res).catch((error) => {
      if (res.headersSent || res.destroyed) return res.destroy();
      if (error instanceof VersionConflictError) return sendJson(res, 409, error.toJSON());
      if (error.code === "ENOENT") return sendJson(res, 404, { message: "找不到该内容。" });
      if (error.status) return sendJson(res, error.status, { error: error.code, message: error.message });
      if (error instanceof SyntaxError) return sendJson(res, 400, { message: "请求格式错误。" });
      sendJson(res, 500, { message: "暂时无法保存，请检查 ACO 存储空间。" });
    });
  });
  server.on("close", () => hub.close());
  return { server, hub };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const local = process.env.PAC_ART_LOCAL === "1";
  const { server, hub } = await createArtServer({ dir: process.env.PAC_DATA_DIR || "/data", local });
  server.listen(Number(process.env.PORT || 8080), local ? "127.0.0.1" : "0.0.0.0");
  process.on("SIGTERM", () => {
    hub.close();
    server.close();
  });
}
