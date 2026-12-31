import { createServer } from "node:http";
import { createReadStream, existsSync, statSync, readFileSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { pipeline } from "node:stream/promises";
import {
  createMcpServer,
  readJsonBody,
  readVisitor,
  sendJson,
} from "@t3tools/pac-app-sdk";
import { Library, fileName, hash, failure, MAX_FILE } from "./library.js";

const manifest = JSON.parse(
  readFileSync(new URL("../pac-app.json", import.meta.url)),
);
const publicDir = fileURLToPath(new URL("../public/", import.meta.url));
const presentationType =
  "application/vnd.openxmlformats-officedocument.presentationml.presentation";
const mime = {
  ".js": "text/javascript",
  ".html": "text/html; charset=utf-8",
  ".css": "text/css",
  ".wasm": "application/wasm",
  ".ico": "image/x-icon",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".gz": "application/octet-stream",
  ".bin": "application/octet-stream",
};

async function bodyBytes(req) {
  if (Number(req.headers["content-length"]) > MAX_FILE)
    throw failure(413, "单份文稿最多支持 96 MB。");
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_FILE) throw failure(413, "单份文稿最多支持 96 MB。");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

const fileTypes = {
  ".pdf": "application/pdf",
  ".pptx": presentationType,
  ".ppt": "application/vnd.ms-powerpoint",
  ".pps": "application/vnd.ms-powerpoint",
  ".pot": "application/vnd.ms-powerpoint",
  ".pptm": "application/vnd.ms-powerpoint.presentation.macroEnabled.12",
  ".potm": "application/vnd.ms-powerpoint.template.macroEnabled.12",
  ".ppsm": "application/vnd.ms-powerpoint.slideshow.macroEnabled.12",
  ".potx":
    "application/vnd.openxmlformats-officedocument.presentationml.template",
  ".ppsx":
    "application/vnd.openxmlformats-officedocument.presentationml.slideshow",
  ".odp": "application/vnd.oasis.opendocument.presentation",
  ".otp": "application/vnd.oasis.opendocument.presentation-template",
};

function sendFile(res, name, bytes, head = false) {
  res.writeHead(200, {
    "Content-Type":
      fileTypes[extname(name).toLowerCase()] || "application/octet-stream",
    "Content-Disposition":
      "attachment; filename*=UTF-8''" + encodeURIComponent(name),
    "Content-Length": bytes.length,
    "Cache-Control": "no-store",
    ETag: '"' + hash(bytes) + '"',
  });
  res.end(head ? undefined : bytes);
}

export function makeServer(folder, data) {
  const lib = new Library(folder, data);
  // Opening the library and downloading originals need no Office parsers.
  // Load those only on their first operation, sharing the renderer per server.
  let renderPreview;
  const create = async (input) => {
    const { newPresentation, presentationLocale } = await import("./templates.js");
    const language = await presentationLocale(input?.locale);
    const base = input?.title || language.ui("未命名演示文稿");
    const name = fileName(/\.pptx$/i.test(base) ? base : base + ".pptx");
    return lib.create(name, await newPresentation(input, language));
  };
  const attachChartWorkbooks = async (bytes) =>
    (await import("./chart-workbooks.js")).attachChartWorkbooks(bytes);
  const tools = [
    [
      "presentation.list",
      "列出云电脑上的演示文稿。",
      {},
      [],
      () => ({ files: lib.list() }),
    ],
    [
      "presentation.create",
      "由标题、正文和演讲备注生成可编辑的 PPTX。",
      {
        title: { type: "string" },
        template: { enum: ["blank", "proposal", "progress", "research"] },
        locale: { type: "string" },
        slides: {
          type: "array",
          items: {
            type: "object",
            properties: {
              title: { type: "string" },
              body: { type: "string" },
              notes: { type: "string" },
            },
            required: ["title"],
          },
        },
      },
      ["title"],
      create,
    ],
    [
      "presentation.outline",
      "按放映顺序读取 PPTX 中各页文字，并返回当前版本。",
      { name: { type: "string" } },
      ["name"],
      async ({ name }) => {
        const { outline } = await import("./pptx.js");
        const bytes = lib.read(name);
        return { revision: hash(bytes), slides: outline(bytes) };
      },
    ],
    [
      "presentation.replaceText",
      "替换 PPTX 中的文字，可限定页码。保留其他页面、媒体和图表。",
      {
        name: { type: "string" },
        search: { type: "string" },
        replacement: { type: "string" },
        slide: { type: "integer", minimum: 1 },
        revision: { type: "string" },
      },
      ["name", "search", "replacement", "revision"],
      async ({ name, revision, search, replacement, slide }) => {
        const source = lib.read(name);
        if (hash(source) !== revision)
          throw failure(409, "文稿已更新，请重新读取大纲。");
        const { replaceText } = await import("./pptx.js");
        const result = await replaceText(source, search, replacement, slide);
        return {
          ...lib.save(name, result.bytes, revision),
          count: result.count,
        };
      },
    ],
  ].map(([name, description, properties, required, handler]) => ({
    name,
    description,
    inputSchema: {
      type: "object",
      properties,
      required,
      additionalProperties: false,
    },
    handler,
  }));
  const mcp = createMcpServer({
    name: manifest.id,
    version: manifest.version,
    instructions:
      '演示文稿应用（PPTX）。用 presentation.list 列出已有文稿，presentation.create 由标题与各页正文/备注生成可编辑 PPTX，presentation.outline 读取页大纲与 revision，presentation.replaceText 替换文字。创建或编辑完演示文稿后，调用 pac_desktop_open(appId="pac.slides", target="<filename>") 在对话右侧栏向用户实时打开。',
    tools,
  });
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://slides.local");
      const path = url.pathname;
      const method = req.method;
      const operation = req.headers["idempotency-key"];
      res.setHeader("X-Content-Type-Options", "nosniff");
      if (path === "/mcp") return await mcp.handle(req, res);
      if (path === "/api/recovery-key" && method === "GET")
        return sendJson(
          res,
          200,
          { key: lib.draftKey(readVisitor(req)) },
          { "Cache-Control": "private,no-store" },
        );
      if (path === "/healthz")
        return sendJson(
          res,
          existsSync(join(publicDir, "engine", "index.html")) ? 200 : 503,
          {
            app: manifest.id,
            version: manifest.version,
          },
        );
      if (path === "/api/library" && method === "GET")
        return sendJson(res, 200, {
          files: lib.list(),
          visitor: readVisitor(req)?.label || "",
          sharedPath: process.env.PAC_SLIDES_SHARED_PATH || null,
        });
      if (path === "/api/library" && method === "POST")
        return sendJson(res, 201, await create(await readJsonBody(req)));
      if (path === "/api/export" && method === "POST") {
        const name = fileName(url.searchParams.get("name"));
        if (!/\.pptx$/i.test(name))
          throw failure(400, "请使用当前文稿的 PPTX 编辑内容导出。");
        const format = url.searchParams.get("format");
        const bytes = await bodyBytes(req);
        const { validateFile } = await import("./pptx.js");
        validateFile(name, bytes);
        const { convertPresentation } = await import("./convert.js");
        const converted = await convertPresentation(
          name,
          await attachChartWorkbooks(bytes),
          format,
        );
        return sendFile(res, name.slice(0, -5) + "." + format, converted);
      }
      if (path === "/api/import" && method === "POST") {
        const name = fileName(url.searchParams.get("name"));
        const bytes = await bodyBytes(req);
        const { validateFile } = await import("./pptx.js");
        validateFile(name, bytes);
        if (url.searchParams.has("source"))
          return sendJson(
            res,
            201,
            lib.fromFile(url.searchParams.get("source"), name, bytes),
          );
        const edited = url.searchParams.has("edited");
        const content =
          edited && /\.(pptx|potx|ppsx)$/i.test(name)
            ? await attachChartWorkbooks(bytes)
            : bytes;
        const record = lib.writeOnce(
          operation,
          JSON.stringify(["import", name, edited, hash(bytes)]),
          () => lib.create(name, content),
        );
        return sendJson(res, 201, record);
      }
      if (path === "/api/trash" && method === "GET")
        return sendJson(res, 200, lib.trashed());
      if (path === "/api/restore" && method === "POST")
        return sendJson(res, 200, lib.restore((await readJsonBody(req)).id));
      if (path.startsWith("/api/file/")) {
        const name = fileName(
          decodeURIComponent(path.slice("/api/file/".length)),
        );
        const revision = req.headers["if-match"]?.replace(/^"|"$/g, "");
        if (
          url.searchParams.has("text") ||
          url.searchParams.has("textCopy") ||
          url.searchParams.has("page")
        ) {
          if (!/\.(pptx|potx|ppsx)$/i.test(name))
            throw failure(415, "请先生成 PPTX 副本。");
          const { textView, editParagraphs } = await import("./pptx.js");
          const source = lib.read(name),
            current = hash(source);
          if (method === "GET" && url.searchParams.has("text"))
            return sendJson(res, 200, {
              revision: current,
              slides: textView(source),
            });
          const copy = method === "POST" && url.searchParams.has("textCopy");
          if ((method === "PATCH" && url.searchParams.has("text")) || copy) {
            if (!revision) throw failure(428, "保存时需要当前文稿版本。");
            const { changes } = await readJsonBody(req, 2 * 1024 * 1024);
            const base =
              current === revision ? source : lib.baseRevision(name, revision);
            const next = await editParagraphs(base, changes);
            const signature = JSON.stringify([
              copy ? "copy-text" : "text",
              name,
              revision,
              hash(Buffer.from(JSON.stringify(changes ?? null))),
            ]);
            const record = lib.writeOnce(operation, signature, () =>
              copy ? lib.create(name, next) : lib.save(name, next, revision),
            );
            return sendJson(res, copy ? 201 : 200, {
              ...record,
              slides: textView(next),
            });
          }
          if (method === "GET" && url.searchParams.has("page")) {
            if (url.searchParams.get("v") !== current)
              throw failure(409, "页面已更新，请重新打开。");
            const { previewRenderer } = await import("./preview.js");
            renderPreview ??= previewRenderer();
            const png = await renderPreview(
              name,
              source,
              current,
              Number(url.searchParams.get("page")),
            );
            res.writeHead(200, {
              "Content-Type": "image/png",
              "Content-Length": png.length,
              "Cache-Control": "private,no-store",
            });
            return res.end(png);
          }
          throw failure(405, "此操作不可用。");
        }
        if (method === "GET" || method === "HEAD") {
          if (url.searchParams.has("history"))
            return sendJson(res, 200, lib.history(name));
          const bytes = url.searchParams.has("version")
            ? lib.revision(name, Number(url.searchParams.get("version")))
            : lib.read(name);
          return sendFile(res, name, bytes, method === "HEAD");
        }
        if (method === "POST" && url.searchParams.has("editableCopy")) {
          const source = lib.read(name);
          const output = /\.(pptm|ppsm|potm)$/i.test(name)
            ? await (await import("./editable-copy.js")).editableOfficeCopy(name, source)
            : await (await import("./convert.js")).convertPresentation(name, source, "pptx");
          return sendJson(
            res,
            201,
            lib.create(name.replace(/\.[^.]+$/, ".pptx"), output),
          );
        }
        if (method === "POST" && url.searchParams.has("restore")) {
          if (!revision) throw failure(428, "还原时需要当前文稿版本。");
          const bytes = lib.revision(
            name,
            Number(url.searchParams.get("restore")),
          );
          return sendJson(res, 200, lib.save(name, bytes, revision));
        }
        if (method === "PUT") {
          if (!revision) throw failure(428, "保存时需要文稿版本。");
          const bytes = await bodyBytes(req);
          const { validateFile } = await import("./pptx.js");
          validateFile(name, bytes);
          const saved =
            !url.searchParams.has("original") &&
            /\.(pptx|potx|ppsx)$/i.test(name)
              ? await attachChartWorkbooks(bytes)
              : bytes;
          return sendJson(
            res,
            200,
            lib.writeOnce(
              operation,
              JSON.stringify(["save", name, revision, hash(bytes)]),
              () => lib.save(name, saved, revision),
            ),
          );
        }
        if (method === "DELETE")
          return sendJson(res, 200, lib.remove(name, revision));
        if (method === "PATCH") {
          const body = await readJsonBody(req);
          if (typeof body.name === "string")
            return sendJson(res, 200, lib.rename(name, body.name));
          if (typeof body.starred !== "boolean")
            throw failure(400, "无效的文稿属性。");
          lib.star(name, body.starred);
          return sendJson(res, 200, { name });
        }
      }
      if (method !== "GET" && method !== "HEAD")
        throw failure(405, "此操作不可用。");
      let relative = decodeURIComponent(path).replace(/^\/+/, "");
      const assetPrefix = "_assets/" + manifest.version + "/";
      const versioned = relative.startsWith(assetPrefix);
      if (versioned) relative = relative.slice(assetPrefix.length);
      const shellAsset = versioned && /^[\w-]+\.(?:css|js|webp)$/.test(relative);
      const shellCache = shellAsset ? "public, max-age=31536000, immutable" : "private,no-cache";
      if (relative === "pac-locale.js") {
        const body = readFileSync(new URL(import.meta.resolve("@t3tools/pac-app-sdk/locale")));
        res.writeHead(200, { "Content-Type": mime[".js"], "Cache-Control": shellCache });
        return res.end(method === "HEAD" ? undefined : body);
      }
      const asset = resolve(
        publicDir,
        relative.endsWith("/") || relative === ""
          ? relative + "index.html"
          : relative,
      );
      if (
        !asset.startsWith(publicDir) ||
        relative.split("/").some((part) => part.startsWith(".")) ||
        !existsSync(asset) ||
        !statSync(asset).isFile()
      )
        throw failure(404, "找不到此页面。");
      const stat = statSync(asset);
      if (asset === join(publicDir, "index.html")) {
        const html = readFileSync(asset, "utf8").replaceAll(
          "__PAC_ASSETS__",
          assetPrefix.slice(0, -1),
        );
        res.writeHead(200, {
          "Content-Type": mime[".html"],
          "Content-Length": Buffer.byteLength(html),
          "Cache-Control": "private,no-store",
        });
        return res.end(method === "HEAD" ? undefined : html);
      }
      res.writeHead(200, {
        "Content-Type": mime[extname(asset)] || "text/plain",
        "Content-Length": stat.size,
        "Cache-Control": /-[0-9a-f]{16}/.test(asset)
          ? "public,max-age=31536000,immutable"
          : shellCache,
      });
      if (method === "HEAD") return res.end();
      await pipeline(createReadStream(asset), res);
    } catch (error) {
      if (res.headersSent || res.destroyed) return;
      const status =
        error.status ||
        (error instanceof SyntaxError || error instanceof URIError ? 400 : 500);
      if (status >= 500) console.error(error);
      sendJson(res, status, {
        message:
          status >= 500 && !error.status
            ? "云电脑暂时无法完成操作，请重试。"
            : error.message,
      });
    }
  });
  server.on("close", () => lib.db.close());
  return server;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const data = resolve(process.env.PAC_DATA_DIR || ".data");
  const library = resolve(process.env.PAC_SLIDES_DIR || join(data, "演示文稿"));
  makeServer(library, data).listen(
    Number(process.env.PORT || 8080),
    process.env.HOST || "0.0.0.0",
  );
}
