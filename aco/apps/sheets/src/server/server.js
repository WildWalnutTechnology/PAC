// 表格 (pac.sheets)：对齐飞书表格的 PAC 自研应用。一个进程提供网页界面（dist/）、
// 界面用的 JSON 接口、SSE 实时推送、/healthz 和给 Agent 用的 MCP 端点。
// 工作簿是 $PAC_DATA_DIR/workbooks 下的 JSON 文件（Docker 数据卷），历史版本在 history/。

import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { join, extname, dirname, normalize } from "node:path";
import { fileURLToPath } from "node:url";

import { createSseHub, readEditRequest, readJsonBody, readVisitor, sendJson, VersionConflictError } from "@t3tools/pac-app-sdk";
import { EDIT_BODY_BYTES } from "../shared/editSize.js";

import { refName } from "../shared/formula.js";
import { workbookTag } from "../shared/model.js";
import { WorkbookService, summary } from "./workbooks.js";
import { pendingFile, saveFile, sendFile } from "./attachments.js";
import { createSheetsMcp } from "./mcp.js";
import { templatePreviews } from "./templates.js";
import { personalId, PersonalTemplates } from "./personalTemplates.js";
import { PersonalLists } from "./personalLists.js";
import { toOds } from "./writeOds.js";
import { ODS_MIME } from "./readOds.js";
import { attachedWorkbook, importFile, previewFile } from "./fileImport.js";
import { stageImport } from "./importUploads.js";
import { prepareImports } from "../shared/imports.js";
import { networkBatch, prepareNet } from "./net.js";
import { isGuest, mayShare, publicAddress, PublicLinks, sendClosed } from "./publicAccess.js";
import { PublicViews } from "./publicView.js";
import * as F from "../shared/formula.js";

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = join(here, "..", "..");
const DIST_DIR = join(ROOT, "dist");
const PORT = Number(process.env.PORT ?? 8080);
const DATA_DIR = process.env.PAC_DATA_DIR ?? "/data";
const manifest = JSON.parse(await readFile(join(ROOT, "pac-app.json"), "utf8"));
const VERSION = manifest.version;

const events = createSseHub();
const svc = await new WorkbookService(DATA_DIR, events).init();
const links = await new PublicLinks(DATA_DIR).init();
const publicViews = new PublicViews(svc, links);
const uploads = new Map();
const templates = await new PersonalTemplates(DATA_DIR, svc).init();
const lists = await new PersonalLists(DATA_DIR, svc).init();
const mcp = createSheetsMcp(svc, manifest);

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
  ".json": "application/json",
};

async function serveStatic(res, path) {
  const rel = normalize(decodeURIComponent(path)).replace(/^([/\\])+/, "") || "index.html";
  if (rel.includes("..")) return false;
  try {
    const body = await readFile(join(DIST_DIR, rel));
    res.writeHead(200, {
      "content-type": MIME[extname(rel)] ?? "application/octet-stream",
      "cache-control": rel.startsWith("assets/") ? "public, max-age=31536000, immutable" : "no-cache",
    });
    res.end(body);
    return true;
  } catch {
    return false;
  }
}

function sendError(res, error) {
  if (error instanceof VersionConflictError) {
    const details = error.toJSON();
    if (details.latest) delete details.latest._commentUndo;
    sendJson(res, 409, { ...details, message: "这份表格刚被改过。已拿到最新版本，请重新提交。" });
    return;
  }
  const status = error.status ?? (error.code === "invalid_key" ? 400 : 500);
  if (status === 500) console.error(error);
  sendJson(res, status, { error: error.code ?? (status === 500 ? "internal" : "bad_request"), message: error.message });
}

function contentDisposition(name) {
  name = name.replace(/[\u0000-\u001f\u007f\\/:\u202a-\u202e\u2066-\u2069]/g, "_").trim().slice(0, 240).toWellFormed() || "file";
  const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/"/g, "");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

/** 内联显示的附件类型。其余类型只能下载。 */
const INLINE = /^(image\/(png|jpe?g|gif|webp|bmp)|application\/pdf|(video|audio)\/[a-z0-9.+_-]+|text\/plain)$/;
const PLAIN_TEXT = /^(text\/(plain|csv|tab-separated-values|markdown)|application\/json)$/;

// 「全网可看」的只读接口，也是外部访客唯一能用的接口。
async function servePublic(req, res, url) {
  res.setHeader("cache-control", "private, no-store");
  const [, token, sub, arg] = /^\/api\/public\/([A-Za-z0-9_-]{24})(?:\/(net|files)(?:\/([a-z0-9]{1,65}))?)?$/.exec(url.pathname) ?? [];
  const { workbook, view } = await publicViews.open(token ?? "");
  const read = req.method === "GET" || req.method === "HEAD";
  if (!sub && read) {
    if (req.headers["if-none-match"] === view.etag) {
      res.writeHead(304, { etag: view.etag });
      return res.end();
    }
    res.writeHead(200, { "content-type": "application/json; charset=utf-8", etag: view.etag });
    return res.end(req.method === "HEAD" ? undefined : view.body);
  }
  if (sub === "net" && !arg && req.method === "POST")
    return sendJson(res, 200, await publicViews.images(view, (await readJsonBody(req))?.calls), { "cache-control": "no-store" });
  if (sub === "files" && arg && read && view.files.has(arg)) {
    const meta = await svc.fileMeta(workbook, arg);
    const mime = meta.type.split(";")[0].trim().toLowerCase();
    const text = PLAIN_TEXT.test(mime);
    if (!text && !INLINE.test(mime)) return sendJson(res, 403, { error: "forbidden", message: "公开链接不能下载附件" });
    return sendFile(req, res, meta, text ? "text/plain; charset=utf-8" : mime, "inline");
  }
  return sendJson(res, 404, { error: "not_found", message: "没有这个地址" });
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://app");
  const path = url.pathname;
  const visitor = readVisitor(req);
  try {
    if (path === "/healthz") return sendJson(res, 200, { ok: true, app: "pac.sheets", version: VERSION });
    if (path.startsWith("/api/public/")) return await servePublic(req, res, url);
    if (isGuest(req)) {
      // 以下全是登录用户的接口。新加的接口也落在这里，默认不对外。
      if ((req.method !== "GET" && req.method !== "HEAD") || /^\/(api|mcp|_pac)(\/|$)/.test(path))
        return sendJson(res, 403, { error: "forbidden", message: "公开链接只能查看" });
      if (path.startsWith("/assets/") ? await serveStatic(res, path) : links.find(url.searchParams.get("share")) && await serveStatic(res, "index.html")) return;
      return sendClosed(req, res);
    }
    const probe = /^\/_pac\/edit\/([A-Za-z0-9_-]{1,128})$/.exec(path);
    if (probe) return await svc.store.probeEdit(req, res, probe[1]);
    if (path === "/mcp") return await mcp.handle(req, res);
    if (path === "/api/events") {
      const topic = url.searchParams.get("workbook") ?? "*list";
      events.handle(req, res, topic);
      svc.listenReminders(topic, res, visitor);
      return;
    }
    if (path === "/api/me") return sendJson(res, 200, { visitor });
    if (path === "/api/lists/mine" && req.method === "GET")
      return sendJson(res, 200, { lists: await lists.list(visitor) });
    const ownList = /^\/api\/lists\/mine\/([a-f0-9-]{36})$/.exec(path)?.[1];
    if (ownList) {
      if (req.method === "GET") return sendJson(res, 200, await lists.read(visitor, ownList, Number(url.searchParams.get("version"))));
      if (req.method === "PATCH") return sendJson(res, 200, await lists.rename(visitor, ownList, (await readJsonBody(req)) ?? {}));
      if (req.method === "DELETE") return sendJson(res, 200, await lists.remove(visitor, ownList, (await readJsonBody(req))?.version));
    }
    if (path === "/api/public-address" && req.method === "GET")
      return sendJson(res, 200, publicAddress(req), { "cache-control": "no-store" });
    if (path === "/api/net" && req.method === "POST") {
      const body = (await readJsonBody(req)) ?? {};
      const calls = Array.isArray(body.calls) ? body.calls.slice(0, 50) : [];
      return sendJson(res, 200, await networkBatch(calls, body.refresh === true));
    }
    if (path === "/api/templates" && req.method === "GET")
      return sendJson(res, 200, { templates: templatePreviews(url.searchParams.get("layout") === "phone", url.searchParams.get("locale")) });
    if (path === "/api/templates/mine" && req.method === "GET")
      return sendJson(res, 200, { templates: await templates.list(visitor) });
    const ownTemplate = /^\/api\/templates\/mine\/([a-z0-9_]+)$/.exec(path)?.[1];
    if (ownTemplate) {
      if (req.method === "GET") return sendJson(res, 200, await templates.preview(visitor, ownTemplate));
      if (req.method === "PATCH") {
        const input = (await readJsonBody(req)) ?? {};
        return sendJson(res, 200, await templates.rename(visitor, ownTemplate, input));
      }
      if (req.method === "DELETE") {
        await templates.remove(visitor, ownTemplate, (await readJsonBody(req))?.version);
        return sendJson(res, 200, { ok: true });
      }
    }

    if (path === "/api/workbooks" && req.method === "GET") {
      return sendJson(res, 200, {
        workbooks: await svc.list({
          view: url.searchParams.get("view") ?? "recent", query: url.searchParams.get("q") ?? "", visitor,
          includeSize: url.searchParams.get("size") === "1",
        }),
      });
    }
    const requestKey = req.headers["idempotency-key"];
    if (path === "/api/creations" && req.method === "GET") {
      const doc = await svc.creation(visitor, requestKey);
      return sendJson(res, 200, summary(doc), { "cache-control": "no-store" });
    }
    if (path === "/api/workbooks" && req.method === "POST") {
      const body = (await readJsonBody(req)) ?? {};
      const doc = await svc.creation(visitor, requestKey, (id) => personalId(body.template)
        ? templates.use(visitor, body.template, body.templateVersion, body.title, id)
        : svc.create(String(body.title ?? ""), visitor, { template: body.template, layout: body.layout, locale: body.locale }, id));
      return sendJson(res, 201, doc);
    }
    if (path === "/api/imports" && (req.method === "POST" || req.method === "DELETE")) {
      return sendJson(res, req.method === "POST" ? 201 : 200, await stageImport(req, uploads, visitor));
    }
    if (path === "/api/import-preview" && req.method === "POST") {
      const controller = new AbortController();
      const cancel = () => controller.abort();
      res.once("close", cancel);
      try {
        const result = await previewFile(req, controller.signal);
        if (!res.destroyed) sendJson(res, 200, result, { "cache-control": "private, no-store" });
      } catch (error) {
        if (!controller.signal.aborted) throw error;
      } finally {
        res.off("close", cancel);
      }
      return;
    }
    if (path === "/api/import" && req.method === "POST") {
      return sendJson(res, 201, await importFile(req, svc, visitor, requestKey, uploads));
    }

    const m = /^\/api\/workbooks\/([A-Za-z0-9._-]+)(?:\/([a-z]+))?(?:\/([A-Za-z0-9._-]+))?(?:\/([a-z]+))?$/.exec(path);
    if (m) {
      const [, id, sub, arg, sub2] = m;
      if (!sub && req.method === "GET") {
        const tag = (version) => workbookTag(id, version);
        if (req.headers["if-none-match"]) {
          const meta = await svc.metadata(id);
          if (req.headers["if-none-match"] === tag(meta.version)) {
            res.writeHead(304, { etag: tag(meta.version), "cache-control": "no-store" });
            return res.end();
          }
        }
        const doc = await svc.get(id);
        return sendJson(res, 200, doc, { etag: tag(doc.version), "cache-control": "no-store" });
      }
      if (sub === "share" && !arg && (req.method === "GET" || req.method === "PUT")) {
        const meta = await svc.metadata(id);
        if (meta.deletedAt) return sendJson(res, 404, { error: "not_found", message: "表格已移入回收站" });
        const canShare = mayShare(meta, visitor);
        if (req.method === "PUT") {
          if (!canShare) return sendJson(res, 403, { error: "forbidden", message: "仅创建者可以设置全网可看" });
          const open = (await readJsonBody(req))?.public;
          if (typeof open !== "boolean") return sendJson(res, 400, { error: "bad_request", message: "缺少分享设置" });
          const address = publicAddress(req);
          if (open && (address.state !== "ready" || !address.url))
            return sendJson(res, 409, { error: "no_public_address", message: "请先为这台电脑设置域名" });
          if (open) await links.open(id, visitor);
          else await links.close(id);
        }
        return sendJson(res, 200, { canShare, token: canShare ? await links.token(id) : null, address: publicAddress(req) }, { "cache-control": "no-store" });
      }
      if (sub === "view" && !arg && req.method === "POST") {
        await svc.recordView(id, visitor);
        return sendJson(res, 200, { ok: true });
      }
      if (sub === "source" && req.method === "GET") {
        // 权限和回收站状态必须先于版本判断。源数据只在编辑器当前会话里复用。
        const source = await svc.getImportSource(id, visitor);
        const etag = `"${id}-${source.version}"`;
        if (req.headers["if-none-match"] === etag) {
          res.writeHead(304, { etag, "cache-control": "no-store" });
          return res.end();
        }
        return sendJson(res, 200, source, { etag });
      }
      if (!sub && req.method === "DELETE") {
        const match = req.headers["if-match"];
        if (url.searchParams.get("purge") === "1") {
          await svc.purge(id, match);
          await links.close(id);
          return sendJson(res, 200, { ok: true });
        }
        const doc = await svc.trash(id, match);
        return sendJson(res, 200, { ok: true, version: doc.version });
      }
      if (!sub && req.method === "PATCH") {
        const body = (await readJsonBody(req)) ?? {};
        const patch = {};
        if ("starred" in body) patch.starred = !!body.starred;
        if ("viewed" in body) patch.viewedAt = new Date().toISOString();
        return sendJson(res, 200, summary(await svc.patchMeta(id, patch)));
      }
      if (sub === "ops" && req.method === "POST") {
        const body = (await readJsonBody(req, EDIT_BODY_BYTES)) ?? {};
        const edit = readEditRequest(req);
        // 只回传请求过的透视计算结果，原始跨表数据和完整工作簿都不随保存响应发送。
        const pivotResults = body.includePivotResults === true ? [] : undefined;
        const doc = await svc.apply(id, body.ops, body.expectedVersion, visitor, { clientId: body.clientId ?? null, edit, pivotResults });
        if (edit?.resource === id) res.setHeader("X-PAC-Edit-Id", edit.id);
        res.setHeader("X-PAC-Revision", String(doc.version));
        return sendJson(res, 200, { version: doc.version, updatedAt: doc.updatedAt, updatedBy: doc.updatedBy, pivotResults });
      }
      // 旧接口（0.1.x 界面）：按单元格写入
      if (sub === "cells" && req.method === "POST") {
        const body = (await readJsonBody(req)) ?? {};
        const doc = await svc.get(id);
        const sheet = body.sheet ? doc.sheets.find((s) => s.name === body.sheet) : doc.sheets[0];
        const next = await svc.apply(id, [{ type: "setCells", sheet: sheet?.id ?? body.sheet, cells: body.updates ?? {} }], body.expectedVersion, visitor);
        return sendJson(res, 200, next);
      }
      if (sub === "restore" && req.method === "POST") {
        const doc = await svc.restore(id, req.headers["if-match"]);
        return sendJson(res, 200, { ok: true, version: doc.version });
      }
      if (sub === "duplicate" && req.method === "POST") {
        const body = (await readJsonBody(req)) ?? {};
        const doc = await svc.creation(visitor, requestKey, (copyId) => svc.duplicate(id, visitor, url.searchParams.get("version"), body, copyId));
        return sendJson(res, 201, summary(doc));
      }
      if (sub === "template" && req.method === "POST") {
        const body = (await readJsonBody(req)) ?? {};
        const saved = await templates.save(visitor, id, url.searchParams.get("version"), body);
        return sendJson(res, body.templateId ? 200 : 201, saved);
      }
      if (sub === "lists" && !arg && req.method === "POST") {
        const body = (await readJsonBody(req)) ?? {};
        const saved = await lists.save(visitor, id, body);
        return sendJson(res, body.listId ? 200 : 201, saved);
      }
      if (sub === "presence" && req.method === "POST") {
        const body = (await readJsonBody(req)) ?? {};
        if (!body.clientId) return sendJson(res, 400, { error: "bad_request", message: "缺少 clientId" });
        if (body.leave) svc.leavePresence(id, String(body.clientId));
        else svc.touchPresence(id, String(body.clientId), visitor, body);
        return sendJson(res, 200, { users: svc.presenceOf(id) });
      }
      if (sub === "presence" && req.method === "GET") return sendJson(res, 200, { users: svc.presenceOf(id) });
      if (sub === "history" && !arg && req.method === "GET") return sendJson(res, 200, { versions: await svc.history(id) });
      if (sub === "history" && arg && !sub2 && req.method === "GET") return sendJson(res, 200, await svc.snapshot(id, arg));
      if (sub === "history" && arg && sub2 === "restore" && req.method === "POST") {
        const body = (await readJsonBody(req)) ?? {};
        if ("expectedVersion" in body && (!Number.isSafeInteger(body.expectedVersion) || body.expectedVersion < 1))
          return sendJson(res, 400, { error: "bad_request", message: "版本号无效" });
        const doc = await svc.restoreSnapshot(id, arg, visitor, body.expectedVersion);
        return sendJson(res, 200, { version: doc.version });
      }
      if (sub === "cellhistory" && arg && !sub2 && req.method === "GET") {
        const download = url.searchParams.get("download") === "1";
        if (download) await svc.getForExport(id, visitor);
        if (url.searchParams.get("copy") === "1") await svc.getImportSource(id, visitor);
        const meta = await svc.cellImage(id, arg);
        res.writeHead(200, {
          "content-type": meta.type, "content-length": meta.size,
          "content-disposition": download ? contentDisposition(arg) : "inline",
          "x-content-type-options": "nosniff", "content-security-policy": "sandbox", "cache-control": "private, no-store",
        });
        return createReadStream(meta.path).on("error", () => res.destroy()).pipe(res);
      }
      if (sub === "cellhistory" && !arg && req.method === "GET")
        return sendJson(res, 200, { entries: await svc.cellHistory(id, url.searchParams.get("sheet") ?? "", (url.searchParams.get("cell") ?? "").toUpperCase()) });
      if (sub === "versions") res.setHeader("cache-control", "private, no-store");
      if (sub === "versions" && !arg && req.method === "GET") return sendJson(res, 200, await svc.archive.list(id));
      if (sub === "versions" && !arg && req.method === "POST") {
        const body = (await readJsonBody(req)) ?? {};
        return sendJson(res, 201, await svc.archive.create(id, { name: body.name, expectedVersion: body.expectedVersion, requestId: requestKey }, visitor));
      }
      if (sub === "versions" && arg === "receipt" && !sub2 && req.method === "GET")
        return sendJson(res, 200, await svc.archive.receipt(id, requestKey, visitor));
      if (sub === "permissions" && req.method === "GET") {
        const { createdBy, settings, version } = await svc.metadata(id);
        return sendJson(res, 200, { createdBy, settings, version });
      }
      if (sub === "versions" && arg && (!sub2 || sub2 === "meta") && req.method === "GET")
        return sendJson(res, 200, await svc.archive.read(id, arg, sub2 === "meta"));
      if (sub === "versions" && arg && !sub2 && req.method === "PATCH")
        return sendJson(res, 200, await svc.archive.patch(id, arg, (await readJsonBody(req)) ?? {}));
      if (sub === "files") res.setHeader("cache-control", "private, no-store");
      if (sub === "files" && arg && ((req.method === "GET" && sub2 === "preview") || (req.method === "POST" && sub2 === "import"))) {
        // 切换或关闭附件时及时释放预览线程。已确认创建的新表仍须写完并保留回执。
        const controller = new AbortController();
        const cancel = () => controller.abort();
        if (req.method === "GET") res.once("close", cancel);
        try {
          const result = await attachedWorkbook(req, svc, visitor, id, arg, url.searchParams, controller.signal);
          if (!res.destroyed) sendJson(res, req.method === "POST" ? 201 : 200, result);
          return;
        } catch (error) {
          if (!controller.signal.aborted) throw error;
          return;
        } finally {
          res.off("close", cancel);
        }
      }
      if (sub === "files" && arg === "pending" && !sub2 && ["GET", "DELETE"].includes(req.method)) {
        return sendJson(res, 200, await pendingFile(svc, id, visitor, requestKey, req.method === "DELETE"));
      }
      if (sub === "files" && (!arg || arg === "pending") && !sub2 && req.method === "POST") {
        let name;
        try { name = decodeURIComponent(String(req.headers["x-filename"] ?? "附件")); }
        catch { return sendJson(res, 400, { message: "文件名无效" }); }
        const type = String(req.headers["content-type"] ?? "");
        const limit = (/^image\//i.test(type) ? 20 : 300) * 1024 * 1024;
        const staging = arg === "pending" ? { key: requestKey, visitor } : undefined;
        return sendJson(res, 201, await saveFile(svc, id, name, type, req, limit, staging));
      }
      if (sub === "files" && arg && !sub2 && ["GET", "HEAD"].includes(req.method)) {
        const meta = await svc.fileMeta(id, arg);
        const download = url.searchParams.get("download") === "1";
        const mime = meta.type.split(";")[0].trim().toLowerCase();
        // 文本类预览始终降为纯文本。以服务器登记的 MIME 类型为准，不能信任单元格里可编辑的文件名。
        const text = !download && url.searchParams.get("preview") === "text";
        const printable = PLAIN_TEXT.test(mime);
        if (text && !printable) return sendJson(res, 415, { message: "不支持文本预览" });
        const inline = !download && (text || INLINE.test(mime));
        if (!inline) await svc.getForExport(id, visitor);
        else if ((await svc.get(id)).deletedAt) return sendJson(res, 404, { message: "附件不存在" });
        // 多个格子可以复用同一个文件，但各自有独立的显示名。
        const name = download && url.searchParams.get("name") || meta.name;
        const type = text || mime === "text/plain" ? "text/plain; charset=utf-8" : mime;
        return sendFile(req, res, meta, inline ? type : "application/octet-stream", inline ? "inline" : contentDisposition(name));
      }
      if (sub === "export" && req.method === "GET") {
        const doc = await svc.getForExport(id, visitor, url.searchParams.get("version"));
        const format = url.searchParams.get("format") ?? "xlsx";
        const imports = await prepareImports(doc, (rid) => svc.getImportSource(rid, visitor));
        const options = { ...imports, ...(await prepareNet(doc, F.netCalls, undefined, imports)) };
        if (format === "csv" || format === "tsv") {
          const sheetId = url.searchParams.get("sheet");
          const sheet = doc.sheets.find((s) => s.id === sheetId) ?? doc.sheets[0];
          const tsv = format === "tsv";
          const { toCsv } = await import("./io.js");
          const body = toCsv(doc, sheet.id, { ...options, delimiter: tsv ? "\t" : "," });
          res.writeHead(200, {
            "content-type": (tsv ? "text/tab-separated-values" : "text/csv") + "; charset=utf-8",
            "content-disposition": contentDisposition(`${doc.title}-${sheet.name}.${format}`),
          });
          return res.end(body);
        }
        if (format === "ods") {
          const body = await toOds(doc, options);
          res.writeHead(200, {
            "content-type": ODS_MIME,
            "content-disposition": contentDisposition(`${doc.title}.ods`),
          });
          return res.end(body);
        }
        const { toXlsx } = await import("./io.js");
        const body = await toXlsx(doc, options);
        res.writeHead(200, {
          "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          "content-disposition": contentDisposition(`${doc.title}.xlsx`),
        });
        return res.end(body);
      }
    }

    if (req.method === "GET" && !path.startsWith("/api/")) {
      if (await serveStatic(res, path)) return;
      if (await serveStatic(res, "index.html")) return;
    }
    sendJson(res, 404, { error: "not_found", message: "没有这个地址" });
  } catch (error) {
    sendError(res, error);
  }
});

// 第一次运行：放一份示例表，窗口不至于是空的。
if ((await svc.list()).length === 0 && process.env.PAC_SHEETS_SEED !== "0") {
  const rows = [
    ["模型", "调用次数", "输入 tokens", "输出 tokens", "成本 (¥)", "环比"],
    ["Opus 5.5", 18240, "412.6 M", "38.1 M", 9860.4, 0.12],
    ["Sonnet 5.5", 96512, "1.84 B", "142.3 M", 6318.75, 0.04],
    ["Haiku 5.5", 402118, "2.21 B", "96.4 M", 1402.1, -0.08],
    ["Embedding", 1200000, "3.02 B", "—", 388.6, 0.02],
    ["合计", "=SUM(B2:B5)", null, null, "=SUM(E2:E5)", null],
  ];
  const { newSheet } = await import("../shared/model.js");
  const sheet = newSheet("Sheet1", "s1");
  const thin = { c: "#dee0e3", s: "thin" };
  rows.forEach((row, r) =>
    row.forEach((v, c) => {
      const ref = refName(c, r);
      if (v !== null) sheet.cells[ref] = v;
      const st = { bt: thin, bb: thin, bl: thin, br: thin };
      if (r === 0) Object.assign(st, { b: true, bg: "#e1eaff", ha: "center" });
      if (r === rows.length - 1) Object.assign(st, { b: true, bg: "#f5f6f7" });
      if (r > 0 && c === 1) st.nf = "#,##0";
      if (r > 0 && c === 4) st.nf = "¥#,##0.00";
      if (r > 0 && c === 5) st.nf = "0%";
      sheet.styles[ref] = st;
    }),
  );
  sheet.colWidths = { 0: 120, 1: 100, 2: 110, 3: 110, 4: 120, 5: 80 };
  sheet.frozen = { rows: 1, cols: 0 };
  sheet.condFormats.push({ id: "f1", range: "F2:F5", rule: { kind: "cell", op: "lt", a: 0 }, style: { fc: "#f54a45" } });
  sheet.condFormats.push({ id: "f2", range: "F2:F5", rule: { kind: "cell", op: "gt", a: 0 }, style: { fc: "#2ea121" } });
  await svc.create("11 月推理成本", null, { sheets: [sheet] });
}

server.listen(PORT, process.env.PAC_LISTEN_HOST ?? "127.0.0.1", () => console.log(`pac.sheets ${VERSION} listening on :${server.address().port}, data in ${DATA_DIR}`));

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    events.close();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  });
}
