import { ui, documentError } from "./i18n.js";
// 网关下所有地址都走相对路径：用 document.baseURI 拼。
import type { PacAppSource } from "@t3tools/pac-app-sdk/browser";

export function url(path: string): string {
  return new URL(path, document.baseURI).toString();
}

export function wsUrl(path: string): string {
  return url(path).replace(/^http/, "ws");
}

const eventTypes = ["tree", "agent-edit", "inbox", "tasks"] as const;

// HTTP/1.1 has a small per-origin connection pool. Six permanent EventSources
// can block even the HTML of the next workspace tab. Elect one stream owner
// per gateway session. Each document keeps its own authenticated Yjs connection.
function openDocsEvents(endpoint: string) {
  const events = new EventTarget();
  const lifetime = new AbortController();
  let stream: EventSource | undefined;
  let channel: BroadcastChannel | undefined;
  const deliver = (type: string, data: string) => {
    events.dispatchEvent(new MessageEvent(type, { data }));
  };
  const start = () => {
    if (lifetime.signal.aborted || stream) return;
    stream = new EventSource(endpoint);
    for (const type of eventTypes) {
      stream.addEventListener(type, (event: MessageEvent) => {
        deliver(type, event.data);
        channel?.postMessage({ type, data: event.data });
      });
    }
  };
  try {
    if (navigator.locks && typeof BroadcastChannel !== "undefined") {
      const viewer = document.querySelector<HTMLMetaElement>('meta[name="pac-docs-viewer"]')?.content;
      const key = "pac.docs.events:" + endpoint + ":" + (viewer || "dev");
      channel = new BroadcastChannel(key);
      channel.onmessage = ({ data }) => {
        if (eventTypes.includes(data?.type) && typeof data.data === "string") {
          deliver(data.type, data.data);
        }
      };
      const { signal } = lifetime;
      void navigator.locks.request(key, { signal }, async () => {
        if (signal.aborted) return;
        start();
        await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
      }).catch(start);
    } else start();
  } catch {
    channel?.close();
    channel = undefined;
    start();
  }
  return {
    events,
    close() {
      lifetime.abort();
      stream?.close();
      channel?.close();
    },
  };
}

let events: ReturnType<typeof openDocsEvents> | undefined;
let subscribers = 0;

export function subscribeDocs(type: typeof eventTypes[number], listener: (event: MessageEvent) => void) {
  const stream = events ??= openDocsEvents(url("api/events"));
  stream.events.addEventListener(type, listener as EventListener);
  subscribers++;
  return () => {
    stream.events.removeEventListener(type, listener as EventListener);
    if (--subscribers === 0) {
      stream.close();
      events = undefined;
    }
  };
}

export interface DocMeta {
  isFolder?: boolean;
  /** 快捷方式：指向的文档 id（自身没有正文） */
  shortcutOf?: string;
  /** 协作者（sharing.js） */
  members?: { kind: "user" | "group"; id: string; label: string; role: "view" | "edit" | "manage" }[];
  /** 链接分享（密码不在这里） */
  share?: { link: "closed" | "org" | "anyone"; role: "view" | "edit"; hasPassword?: boolean };
  id: string;
  source?: PacAppSource;
  title: string;
  parentId: string | null;
  order: number;
  icon?: string;
  cover?: string;
  coverY?: number;
  starred?: boolean;
  viewedAt?: string;
  /** 删除确认里「仅移除访问记录」后为 true，再次打开时清除 */
  visitForgotten?: boolean;
  /** 飞书「转换为模板」：这篇文档本身是模板，出现在模板库「我的模板」 */
  isTemplate?: boolean;
  likes?: (Visitor & { at?: string })[];
  width?: "full" | "wide";
  fontSize?: "small";
  /** 章节标题自动编号 */
  headingNumbers?: boolean;
  /** 隐藏标题下的文档信息（创建者、修改时间） */
  hideInfo?: boolean;
  /** 版本管理：这是哪篇文档的版本、版本名 */
  versionOf?: string;
  versionName?: string;
  createdAt: string;
  createdBy?: Visitor;
  /** 所有者（没有时是创建者）、密级、权限设置、已授权的人、头像可见范围、打开次数（settings.tsx） */
  owner?: Visitor;
  classification?: "public" | "internal" | "confidential" | "secret";
  perms?: Partial<Record<"copy" | "export" | "comment", "all" | "owner">>;
  allow?: Partial<Record<"copy" | "export" | "comment", Visitor[]>>;
  hideAvatars?: boolean;
  visitCount?: number;
  updatedAt: string;
  updatedBy?: Visitor;
  trashedAt?: string;
  trashedBy?: Visitor;
  /** 回收站里自动彻底删除的时间（服务端按保留期算好） */
  trashExpiresAt?: string;
  descendants?: number;
  children?: number;
}

export interface SyncedSource {
  docId: string;
  title: string;
  blockId: string;
  node: any;
  blockRevision: string;
  editable: boolean;
  canCopy: boolean;
  canExport: boolean;
}

export type SearchHit = { docId: string; title: string; blockId: string | null; topicId?: string; snippet: string };

export interface Backlink {
  docId: string;
  title: string;
  icon: string | null;
  updatedAt: string;
  count: number;
  refs: { blockId: string; topicId?: string; snippet: string }[];
}

export interface Visitor {
  kind: "user" | "thread" | "bot";
  id: string;
  label: string;
  /** 会话 / Bot 跑在哪个 Harness 上（PAC 附上），如 { driver: "claudeAgent" } */
  agent?: { driver: string; instanceId?: string; name?: string };
}

export type CommentNotices = "inherit" | "all" | "involved";
type FollowState = { following: boolean; comments: CommentNotices };
export type MyTask = import("../shared/tasks.js").Task & {
  docId: string; docTitle: string; editable: boolean; revision: string; remindAt: number | null;
};

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url(path), init);
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw Object.assign(new Error(body.message ? documentError(body.message) : ui("请求失败（{0}）", res.status)), { status: res.status, code: body.error });
  }
  return (await res.json()) as T;
}

const json = (body: unknown, method = "POST") => ({
  method,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

export type ImageBox = { x: number; y: number; w: number; h: number };
export type CommentImage = { id: string; boxes: ImageBox[] };
export type CommentUpload = { file: File; boxes: ImageBox[] };
export type CommentBody = { text: string; mentions: string[]; images: CommentUpload[] };

function commentBody({ images, ...body }: CommentBody): RequestInit {
  if (!images.length) return json(body);
  const form = new FormData();
  form.set("comment", JSON.stringify({ ...body, boxes: images.map((image) => image.boxes) }));
  for (const { file } of images) form.append("image", file, "image");
  return { method: "POST", body: form };
}

// 组织外的访客只能列出链接指向的文档和它的子文档，所以要告诉服务端是从哪个链接打开的。登录用户不受影响。
const openedWith = (() => {
  const params = new URLSearchParams(typeof location === "undefined" ? "" : location.search);
  return params.get("pac_target") ?? params.get("target") ?? params.get("doc");
})();

export const api = {
  me: () => req<{ visitor: Visitor; canShare?: boolean }>("api/me"),
  myTasks: () => req<{ tasks: MyTask[] }>("api/tasks/mine").then((r) => r.tasks),
  setMyTask: (task: MyTask, done: boolean) =>
    req<{ revision: string }>(`api/docs/${task.docId}/tasks/${task.taskId}`, json({ done, expectedRevision: task.revision }, "PUT")),
  remindMe: (task: MyTask, at: number | null) =>
    req<{ remindAt: number | null }>(`api/docs/${task.docId}/tasks/${task.taskId}/reminder`,
      json({ at, previous: task.remindAt, expectedRevision: task.revision }, "PUT")),
  listDocs: () => req<{ docs: DocMeta[] }>(`api/docs${openedWith ? `?doc=${encodeURIComponent(openedWith)}` : ""}`).then((r) => r.docs),
  resolveTarget: (target: string) =>
    req<{ docId: string | null; outside: boolean }>(
      `api/open?target=${encodeURIComponent(target)}`,
    ),
  createDoc: (opts: { title?: string; isFolder?: boolean; parentId?: string | null; afterId?: string; markdown?: string; content?: unknown[] }) =>
    req<DocMeta>("api/docs", json({ ...opts, title: opts.title || ui("未命名文档") })),
  getDoc: (id: string) => req<DocMeta>(`api/docs/${id}`),
  updateDoc: (id: string, patch: Partial<DocMeta> & { afterId?: string }) =>
    req<DocMeta>(`api/docs/${id}`, json(patch, "PATCH")),
  deleteDoc: (id: string) => req(`api/docs/${id}`, { method: "DELETE" }),
  trashDoc: (id: string) => req<{ trashed: string[] }>(`api/docs/${id}/trash`, json({})),
  restoreDoc: (id: string) => req<{ restored: string[] }>(`api/docs/${id}/restore`, json({})),
  createShortcut: (id: string, parentId: string | null) => req<DocMeta>(`api/docs/${id}/shortcut`, json({ parentId })),
  duplicateDoc: (id: string) => req<DocMeta>(`api/docs/${id}/duplicate`, json({})),
  /** 用「转换为模板」的文档新建 */
  useDocTemplate: (id: string, parentId: string | null) => req<DocMeta>(`api/docs/${id}/duplicate`, json({ fromTemplate: true, parentId })),
  // private：用户关掉了「访问记录」，打开别人的文档不计入访问次数
  visitDoc: (id: string, opts: { private?: boolean } = {}) => req<DocMeta>(`api/docs/${id}/visit`, json(opts.private ? { private: true } : {})),
  forgetVisit: (id: string) => req<DocMeta>(`api/docs/${id}/visit`, json({ forget: true })),
  likeDoc: (id: string, liked: boolean) => req<DocMeta>(`api/docs/${id}/like`, json({ liked })),
  listTrash: () => req<{ docs: DocMeta[] }>("api/trash").then((r) => r.docs),
  uploadFile: async (file: File) => {
    const res = await fetch(url(`api/assets?name=${encodeURIComponent(file.name)}`), {
      method: "POST",
      headers: { "content-type": file.type || "application/octet-stream" },
      body: file,
    });
    if (!res.ok) throw new Error(res.status === 413 ? (/^(video|audio)\//.test(file.type) ? ui("音视频超过 50MB") : ui("文件超过 10MB")) : ui("上传失败"));
    return (await res.json()) as { url: string; name: string; size: number };
  },
  search: (q: string) =>
    req<{ hits: SearchHit[] }>(
      `api/search?q=${encodeURIComponent(q)}`,
    ).then((r) => r.hits),
  uploadAsset: async (file: File | Blob, type?: string) => {
    const res = await fetch(url("api/assets"), {
      method: "POST",
      headers: { "content-type": type ?? file.type ?? "application/octet-stream" },
      body: file,
    });
    if (!res.ok) throw new Error(res.status === 413 ? ui("图片超过 10MB") : ui("上传失败"));
    return (await res.json()) as { url: string; name: string };
  },
  listSnippets: () =>
    req<{ snippets: { id: string; name: string; content: any[]; createdAt: string; createdBy?: { label: string } | null }[] }>("api/snippets").then((r) => r.snippets),
  addSnippet: (name: string, content: unknown[]) => req<{ id: string }>("api/snippets", json({ name, content })),
  deleteSnippet: (id: string) => req(`api/snippets/${id}`, { method: "DELETE" }),
  listBlocks: (docId: string) =>
    req<{ blocks: { id: string; type: string; text: string }[] }>(`api/docs/${docId}/blocks`).then((r) => r.blocks),
  getBlock: (docId: string, blockId: string) =>
    req<SyncedSource>(`api/docs/${docId}/blocks/${blockId}`),
  putBlock: (docId: string, blockId: string, node: unknown, expectedBlockRevision: string) =>
    req<SyncedSource>(`api/docs/${docId}/blocks/${blockId}`, json({ node, expectedBlockRevision }, "PUT")),
  getBacklinks: (docId: string) =>
    req<{ docs: Backlink[] }>(`api/docs/${docId}/backlinks`).then((r) => r.docs),
  getDocOutline: (docId: string) =>
    req<{ outline: { blockId: string; level: number; text: string }[] }>(
      `api/docs/${docId}/outline`,
    ).then((r) => r.outline),
  listComments: (docId: string) =>
    req<{ threads: CommentThread[] }>(`api/docs/${docId}/comments`).then((r) => r.threads),
  listBoardTemplates: () => req<{ templates: BoardTemplateMeta[] }>("api/board-templates").then((r) => r.templates),
  getBoardTemplate: (id: string) => req<BoardTemplateMeta & { data: { children: any[] } }>(`api/board-templates/${id}`),
  publishBoardTemplate: (body: { name: string; description?: string; data: { children: unknown[] } }) =>
    req<BoardTemplateMeta>("api/board-templates", json(body)),
  deleteBoardTemplate: (id: string) => req(`api/board-templates/${id}`, { method: "DELETE" }),
  addComment: (docId: string, body: CommentBody & {
    blockId: string; quote?: string; elementId?: string;
    range?: { from: number; to: number }; expectedRevision?: string; suggestionId?: string;
  }) =>
    req<CommentThread>(`api/docs/${docId}/comments`, commentBody(body)),
  replyComment: (docId: string, threadId: string, body: CommentBody) =>
    req(`api/docs/${docId}/comments/${threadId}/reply`, commentBody(body)),
  reactComment: (docId: string, threadId: string, messageId: string, emoji: string, active: boolean) =>
    req(`api/docs/${docId}/comments/${threadId}/react`, json({ messageId, emoji, active })),
  removeComment: (docId: string, threadId: string, messageId: string) =>
    req(`api/docs/${docId}/comments/${threadId}/remove`, json({ messageId })),
  resolveComment: (docId: string, threadId: string, resolved: boolean) =>
    req(`api/docs/${docId}/comments/${threadId}/resolve`, json({ resolved })),
  listPrivateComments: (docId: string) =>
    req<{ threads: CommentThread[] }>(`api/docs/${docId}/private-comments`).then((r) => r.threads),
  addPrivateComment: (docId: string, body: { blockId: string; text: string; quote?: string; quoteOffset?: number }) =>
    req<CommentThread>(`api/docs/${docId}/private-comments`, json(body)),
  updatePrivateComment: (docId: string, threadId: string, op: { reply?: string; resolved?: boolean; removeMessage?: string; remove?: boolean }) =>
    req(`api/docs/${docId}/private-comments/${threadId}`, json(op, "PATCH")),
  /** 飞书 ⋯「提及的人」：哪些被 @ 的人已经通知过、通知他们 */
  getMentions: (docId: string) => req<{ notified: string[] }>(`api/docs/${docId}/mentions`).then((r) => r.notified),
  notifyMentions: (docId: string, ids: string[]) =>
    req<{ notified: string[]; sent: number }>(`api/docs/${docId}/mentions`, json({ ids })),
  getFollow: (docId: string) => req<FollowState>(`api/docs/${docId}/follow`),
  setFollow: (docId: string, following: boolean) =>
    req<FollowState>(`api/docs/${docId}/follow`, json({ following }, "PUT")).then((r) => r.following),
  setCommentNotices: (docId: string, comments: CommentNotices) =>
    req<FollowState>(`api/docs/${docId}/follow`, json({ comments }, "PUT")).then((r) => r.comments),
  listNotifications: (docId?: string) =>
    req<{ items: Notice[]; unread: number }>(`api/notifications${docId ? `?docId=${encodeURIComponent(docId)}` : ""}`),
  readNotifications: (ids?: string[]) => req<{ unread: number }>("api/notifications/read", json({ ids })),
  listVersions: (docId: string) => req<{ versions: DocVersion[] }>(`api/docs/${docId}/versions`).then((r) => r.versions),
  createVersion: (docId: string, name: string) => req<DocMeta>(`api/docs/${docId}/versions`, json({ name })),
  listTemplates: () => req<{ templates: CustomTemplate[] }>("api/templates").then((r) => r.templates),
  addTemplate: (name: string, content: unknown[]) => req<{ id: string }>("api/templates", json({ name, content })),
  removeTemplate: (id: string) => req(`api/templates/${id}`, { method: "DELETE" }),
  useTemplate: (id: string, parentId: string | null) => req<DocMeta>(`api/templates/${id}/use`, json({ parentId })),
  dict: (q: string) => req<DictResult>(`api/dict?q=${encodeURIComponent(q)}`),
  unfurl: (link: string) => req<LinkInfo>(`api/unfurl?url=${encodeURIComponent(link)}`),
  clipPage: (link: string, parentId?: string | null) => req<DocMeta>("api/clip", json({ url: link, parentId })),
  listHistory: (docId: string) =>
    req<{ versions: HistoryEntry[] }>(`api/docs/${docId}/history`).then((r) => r.versions),
  historyDoc: (docId: string, seq: number) =>
    req<{ doc: unknown }>(`api/docs/${docId}/history/${seq}`).then((r) => r.doc),
  historyDiff: (docId: string, against = "current", from?: string) =>
    req<{ diff: DiffEntry[]; orderA?: string[]; from: HistoryEntry | null; currentRevision?: string }>(
      `api/docs/${docId}/diff?against=${against}${from ? `&from=${from}` : ""}`,
    ),
  saveSnapshot: (docId: string, name?: string) =>
    req(`api/docs/${docId}/history`, json({ name })),
  restoreVersion: (docId: string, seq: number, expectedRevision: string) =>
    req(`api/docs/${docId}/history/${seq}/restore`, json({ expectedRevision })),
  importFile: async (file: File, parentId: string | null, title: string) => {
    const format = /\.(docx|doc)$/i.test(file.name) ? "docx" : "md";
    const res = await fetch(
      url(
        `api/import?format=${format}&title=${encodeURIComponent(title)}&parentId=${encodeURIComponent(parentId ?? "")}`,
      ),
      { method: "POST", body: file },
    );
    if (!res.ok) throw new Error(ui("导入失败"));
    return (await res.json()) as DocMeta;
  },
  exportUrl: (docId: string, format: "markdown" | "docx") =>
    url(`api/docs/${docId}/export?format=${format}`),
  async exportMarkdown(docId: string): Promise<string> {
    const res = await fetch(url(`api/docs/${docId}/export?format=markdown`));
    if (!res.ok) throw new Error(ui("导出失败"));
    return res.text();
  },
};

export interface CommentMsg {
  id: string;
  author: Visitor;
  text: string;
  createdAt: string;
  mentions?: string[];
  images?: CommentImage[];
  reactions?: Record<string, Visitor[]>;
}
export interface CommentThread {
  id: string;
  blockId: string;
  quote: string | null;
  resolved: boolean;
  createdAt: string;
  createdBy: Visitor;
  messages: CommentMsg[];
  /** 私有评论：只有自己看得到，不在协同文档里 */
  private?: boolean;
  quoteOffset?: number;
  suggestionId?: string;
  review?: "accepted" | "rejected";
  blockOnly?: boolean;
  /** 画板图形评论：画板块（blockId）里这个元素的 id */
  elementId?: string;
}
export interface BoardTemplateMeta {
  id: string;
  name: string;
  description?: string;
  count: number;
  preview: { x: number; y: number; w: number; h: number; fill?: string; line?: boolean }[];
  createdAt: string;
  createdBy: Visitor | null;
}
export interface DocVersion {
  id: string;
  title: string;
  versionName: string | null;
  main: boolean;
  updatedAt: string;
  createdAt: string;
  createdBy: Visitor | null;
}
export interface CustomTemplate {
  id: string;
  name: string;
  description?: string;
  preview: string[];
  createdAt: string;
  createdBy: Visitor | null;
}
export interface DictResult {
  query: string;
  english: { word: string; phonetic: string; audio: string; meanings: { pos: string; defs: { text: string; example: string }[] }[] } | null;
  wiki: { title: string; description: string; extract: string; url: string } | null;
}
export interface LinkInfo {
  url: string;
  title: string;
  description: string;
  image: string;
  siteName: string;
  icon: string;
  kind: "web" | "wechat";
}
export interface Notice {
  id: string;
  type: "update" | "comment" | "mention" | "reaction" | "task" | "review" | "request" | "granted" | "denied" | "owner" | "share";
  accepted?: boolean;
  blockId?: string;
  reason?: "assigned" | "due" | "reminder";
  due?: string | null;
  /** share 通知：被加为协作者的角色；move 申请：目标文件夹 */
  role?: "view" | "edit" | "manage";
  target?: string | null;
  targetTitle?: string;
  /** 权限申请：申请的是哪项权限、处理结果 */
  perm?: "copy" | "export" | "comment" | `role:${string}` | `move:${string}`;
  status?: "approved" | "rejected";
  docId: string;
  title: string;
  by: Visitor | null;
  /** mention：在正文里被 @（不是评论） */
  inDoc?: boolean;
  at: string;
  read: boolean;
  count?: number;
  text?: string;
  quote?: string | null;
  threadId?: string | null;
}
export interface HistoryEntry {
  seq: number;
  at: string;
  reason: "auto" | "manual" | "agent" | "restore" | "before-restore";
  name?: string;
  authors: Visitor[];
}
export interface DiffEntry {
  blockId: string;
  change: "added" | "removed" | "changed" | "moved";
  pos?: number;
  before?: string;
  after?: string;
}
