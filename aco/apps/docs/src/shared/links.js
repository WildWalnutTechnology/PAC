// 文档链接的写法和识别。浏览器链接用网关给的公网入口，应用内链接用 PAC 能点开的 pac-app: 地址。
// 两种都不含当前窗口的地址：窗口地址的路径里带着会话，不能给别人。

const ID = /^[\w-]{1,128}$/;
const BLOCK = /^[\w.-]{1,192}$/;
const THREAD = /^(?!p-)[\w-]{1,128}$/;

/** 搜索和反向链接仍分别返回块和主题 ID，只在导航时组装锚点。 */
export function blockAnchor(blockId, topicId) {
  if (!blockId || !topicId || !ID.test(topicId)) return blockId;
  const anchor = blockId + ".mind." + topicId;
  return BLOCK.test(anchor) ? anchor : blockId;
}

// 路由沿用打开文档时的第二个参数。冒号不在块 ID 字符集里，两类定位不会冲突。
export const commentAnchor = (id) => typeof id === "string" && THREAD.test(id) ? "comment:" + id : null;
export const threadAt = (anchor) => anchor?.startsWith("comment:") && THREAD.test(anchor.slice(8)) ? anchor.slice(8) : null;
export function anchorHash(anchor) {
  const thread = threadAt(anchor);
  if (thread) return "#comment-" + thread;
  return anchor && BLOCK.test(anchor) ? "#block-" + anchor : "";
}

export function readAnchor(hash) {
  if (hash.startsWith("#comment-")) return commentAnchor(decode(hash.slice(9)));
  const block = hash.startsWith("#block-") ? decode(hash.slice(7)) : "";
  return BLOCK.test(block) ? block : null;
}

/** 浏览器里打开的链接。base 是网关给的 …/pac/app/pac.docs/~guest/ */
export function webLink(base, id, blockId) {
  return `${base}?doc=${encodeURIComponent(id)}${anchorHash(blockId)}`;
}

/** 在 PAC 对话里点开的链接。 */
export function appLink(id, blockId) {
  return `pac-app:pac.docs?target=${encodeURIComponent(id + anchorHash(blockId))}`;
}

/** 对话只把 Markdown 链接显示成可点的，所以应用内链接连同标题一起复制。 */
export function appLinkText(id, title, blockId) {
  const name = (String(title ?? "").replace(/\s+/g, " ").trim() || "未命名文档").replace(/[\\[\]]/g, "\\$&");
  return `[${name}](${appLink(id, blockId)})`;
}

/** 打开目标可带正文或公开评论锚点。其他目标（如文件路径）原样返回。 */
export function splitTarget(target) {
  const at = target.indexOf("#");
  const id = target.slice(0, at);
  const blockId = at > 0 && ID.test(id) ? readAnchor(target.slice(at)) : null;
  return blockId ? { target: id, blockId } : { target, blockId: null };
}

const decode = (text) => {
  try {
    return decodeURIComponent(text);
  } catch {
    return "";
  }
};

/** 识别粘贴进来的文档链接。bases 是这台电脑自己的公网入口，别的电脑的链接不认。 */
export function readLink(input, bases = []) {
  let text = String(input ?? "").trim();
  if (!text || text.length > 2048) return null;
  text = /^\[(?:\\.|[^\]\\])*\]\((\S+)\)$/.exec(text)?.[1] ?? text;
  const ref = (id, blockId) => (ID.test(id) && (!blockId || BLOCK.test(blockId) || threadAt(blockId)) ? { id, blockId: blockId || null } : null);
  const app = /^pac-app:pac\.docs\?target=([^&#\s]+)$/.exec(text);
  if (app) {
    const { target, blockId } = splitTarget(decode(app[1]));
    return ref(target, blockId);
  }
  // 0.3.14 以前复制出来的「文档位置」
  const old = /^pac\.docs\?doc=([^&#\s]+)(?:#block-(\S+))?$/.exec(text);
  if (old) return ref(decode(old[1]), decode(old[2] ?? ""));
  if (!/^https?:\/\//i.test(text) || !URL.canParse(text)) return null;
  const url = new URL(text);
  const entry = (path) => path.replace(/~guest\/$/, "");
  const own = bases.some((base) => base && URL.canParse(base) && new URL(base).origin === url.origin && entry(new URL(base).pathname) === entry(url.pathname));
  if (!own) return null;
  const anchor = readAnchor(url.hash);
  if (!anchor && /^#(?:block|comment)-/.test(url.hash)) return null;
  return ref(url.searchParams.get("doc") ?? "", anchor);
}
