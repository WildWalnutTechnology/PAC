// 全网可看：谁能从外面进来、对外链接的地址，以及每份表格的公开链接。
// 应用网关把没有登录的人标成 guest。除了公开链接的只读接口，其他接口一律不给他们用。
import { randomBytes } from "node:crypto";
import { join } from "node:path";

import { readVisitor, VersionedStore, VISITOR_HEADER } from "@t3tools/pac-app-sdk";
import { isCreator } from "../shared/permissions.js";

/** 网关总会附上访问者。附了但认不出是登录用户、会话或 Bot 的，都按外部访客处理。 */
export function isGuest(req) {
  return !!req.headers[VISITOR_HEADER] && !readVisitor(req);
}

const header = (req, name) => (typeof req.headers[name] === "string" ? req.headers[name] : "");

function httpUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
  } catch {
    return null;
  }
}

/** 这台电脑的对外地址。旧版 ACO 不告诉应用有没有设置域名，这时 state 是 unknown。 */
export function publicAddress(req) {
  const url = httpUrl(header(req, "x-pac-guest-url"));
  let access = null;
  try {
    access = JSON.parse(header(req, "x-pac-public-access"));
  } catch {}
  const known = ["none", "pending", "error", "ready"].includes(access?.state);
  return {
    url,
    state: known ? access.state : !req.headers["x-pac-public-access"] && url ? "ready" : "unknown",
    setupUrl: known ? httpUrl(access.setupUrl) : null,
  };
}

/** 有创建者的表格由创建者决定，Agent 建的或没有记录创建者的表格，登录用户都可以决定。 */
export function mayShare(doc, visitor) {
  return visitor?.kind === "user" && (doc.createdBy?.kind !== "user" || isCreator(doc, visitor));
}

/**
 * 每份表格最多一个公开链接。单独存放，不写进表格：副本、模板和历史版本都不会带上它。
 * 停止后链接作废，再次打开会换一个新的。
 */
export class PublicLinks {
  constructor(dataDir) {
    this.store = new VersionedStore(join(dataDir, "shares"));
    this.byToken = new Map();
  }

  async init() {
    await this.store.init();
    for (const { workbook, token, by } of await this.store.list()) if (token) this.byToken.set(token, { workbook, by });
    return this;
  }

  find(token) {
    return this.byToken.get(token) ?? null;
  }

  async token(workbook) {
    return (await this.store.read(workbook))?.token ?? null;
  }

  // 独立队列覆盖磁盘和内存两步，避免与 VersionedStore 内部按原键排队的写操作互相等待。
  open(workbook, visitor) {
    return this.store.serialize(`share:${workbook}`, async () => {
      const by = { kind: visitor.kind, id: visitor.id, label: visitor.label };
      const saved = await this.store.write(workbook, null, (current) => current?.token
        ? { workbook, token: current.token, by: current.by }
        : { workbook, token: randomBytes(18).toString("base64url"), by });
      if (!this.byToken.has(saved.token)) this.byToken.set(saved.token, { workbook, by: saved.by });
      return saved.token;
    });
  }

  close(workbook) {
    return this.store.serialize(`share:${workbook}`, async () => {
      const token = await this.token(workbook);
      if (!token) return;
      await this.store.remove(workbook);
      this.byToken.delete(token);
    });
  }
}

const closedLinkMessages = {
  en: ["This link is not available", "Ask the person who shared it for a new link."],
  de: ["Dieser Link ist nicht verfügbar", "Bitte die Person, die ihn geteilt hat, um einen neuen Link."],
  es: ["Este enlace no está disponible", "Pide a la persona que lo compartió que te envíe un enlace nuevo."],
  fr: ["Ce lien n'est pas disponible", "Demandez à la personne qui l'a partagé de générer un nouveau lien."],
  ja: ["このリンクは利用できません", "共有した人に新しいリンクを依頼してください。"],
  ko: ["이 링크는 사용할 수 없습니다", "링크를 공유한 사람에게 새 링크를 요청하세요."],
  pl: ["Ten link nie jest dostępny", "Poproś osobę, która go udostępniła, o nowy link."],
  "pt-BR": ["Este link não está disponível", "Peça um novo link a quem compartilhou este."],
  ru: ["Эта ссылка недоступна", "Попросите человека, который поделился ею, создать новую ссылку."],
  sv: ["Länken är inte tillgänglig", "Be personen som delade den om en ny länk."],
  zh: ["链接无效或已停止分享", "请向分享给你的人要一个新链接。"],
};

// The guest page must work even when the application bundle cannot be loaded.
function closedLinkLocale(header) {
  let locale = "en";
  let quality = 0;
  for (const part of header.split(",")) {
    const [tag, ...params] = part.trim().toLowerCase().replaceAll("_", "-").split(";");
    const weight = params.find((p) => p.trim().startsWith("q="));
    const q = weight ? Number(weight.trim().slice(2)) : 1;
    if (!(q > quality && q <= 1) || /^zh-(hant|tw|hk|mo)\b/.test(tag)) continue;
    const language = tag.trim().split("-")[0];
    const key = language === "pt" ? "pt-BR" : language;
    if (!Object.hasOwn(closedLinkMessages, key)) continue;
    locale = key;
    quality = q;
  }
  return locale;
}

/** 没有链接、或链接已失效的访客看到的页面。 */
export function sendClosed(req, res) {
  const locale = closedLinkLocale(header(req, "accept-language"));
  const [title, hint] = closedLinkMessages[locale];
  res.writeHead(404, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
  res.end(`<!doctype html><html lang="${locale === "zh" ? "zh-Hans" : locale}"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><style>body{font-family:system-ui,-apple-system,"PingFang SC",sans-serif;display:flex;min-height:100vh;margin:0;align-items:center;justify-content:center;text-align:center;color:#18181b;background:#fafafa}h1{font-size:1.1rem;font-weight:600;margin:0 0 .5rem}p{margin:0;color:#71717a;font-size:.9rem}@media(prefers-color-scheme:dark){body{color:#fafafa;background:#18181b}}</style><main><h1>${title}</h1><p>${hint}</p></main></html>`);
}
